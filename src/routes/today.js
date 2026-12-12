'use strict';
// "Today" (menu item under Dashboard): everything that needs doing for a chosen day, in three columns:
//   overdue  – due before that day and still open
//   today    – due that day
//   upcoming – the next day (get ready)
// Each section only shows when the person's role can see that area (Settings → Roles & access), and Sales / Teachers
// see only their own records. Nothing is stored: every item is worked out from the records each time.
const { bad, isValidDate, today, nowParts, addDays, addMinutes, daysBetween, MONTHS, inr } = require('../util');
const { nowMs } = require('../onboarding');
const RISK = require('../at-risk');

const PAUSED_DAYS = 7;
/** Filter groups on the Today page, in the order the chips show. */
const GROUPS = [['classes', 'Classes'], ['setup', 'Admissions'], ['calls', 'Calls'], ['demos', 'Demos'], ['fees', 'Fees'], ['students', 'Students to check'], ['wellwishers', 'Well-wishers'], ['plans', 'Plans'], ['leave', 'Leave']];
const GROUP_OF = { class: 'classes', live: 'classes', call: 'calls', demo: 'demos', fee: 'fees', course: 'students', paused: 'students', risk: 'students', ww: 'wellwishers', plan: 'plans', feereq: 'fees' };
const groupOf = i => GROUP_OF[i.kind] || (i.action && i.action.type === 'leave' ? 'leave' : 'setup');
/** Now in IST 'YYYY-MM-DDTHH:MM' (tests pin it with NOW_OVERRIDE, or the day with TODAY_OVERRIDE). */
function nowIst() {
  if (process.env.NOW_OVERRIDE) return new Date(nowMs() + 330 * 60000).toISOString().slice(0, 16);
  return `${today()}T${nowParts().time}`;
}
const dd = d => (d ? `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}` : '');

module.exports = (app, { db, access }) => {
  const { perm } = access;

  async function build(user, day) {
    const p = await access.permsFor(user.access_role);
    const can = a => p[a] && p[a] !== 'none';
    const mgr = user.role === 'manager'; const sales = user.role === 'sales'; const teacher = user.role === 'teacher';
    const now = nowIst(); const t = today(); const next = addDays(day, 1);
    const bucket = d => (d < day ? 'overdue' : d === day ? 'today' : 'upcoming');
    const items = [];
    const add = (bkt, x) => { if (bkt) items.push({ bucket: bkt, ...x }); };
    const also = {};

    // ---- Classes to update: the class time has passed and nobody has said what happened.
    if (can('classes') && (mgr || teacher)) {
      const rows = await db.all(`SELECT cl.id, cl.scheduled_at, cl.format, cl.teacher_id, t.name AS teacher_name, e.course, c.student_name
        FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
        JOIN teachers t ON t.id = cl.teacher_id
        WHERE cl.status = 'Scheduled' AND cl.scheduled_at < @now AND substr(cl.scheduled_at,1,10) <= @day ${teacher ? 'AND cl.teacher_id = @tid' : ''}
        ORDER BY cl.scheduled_at, c.student_name`, { now, day, tid: user.teacher_id || -1 });
      // A group (3:1 / 10:1) is one session for the teacher: one card, all the students.
      const groups = new Map();
      for (const r of rows) {
        const key = r.format === '1:1' ? `c${r.id}` : `g${r.teacher_id}|${r.scheduled_at}|${r.format}`;
        if (!groups.has(key)) groups.set(key, { ...r, names: [] });
        groups.get(key).names.push(r.student_name);
      }
      // Earlier days: one card per teacher ("Classes to update · 4", Update all → Past classes to update).
      // The chosen day's classes keep a card each (just finished, usually updated in a moment).
      const byTeacher = new Map();
      for (const g of groups.values()) {
        const group = g.format !== '1:1';
        const name = group ? `Batch of ${g.format === '3:1' ? 3 : 10} (${g.names.join(', ')})` : `${g.student_name} · ${g.course} ${g.format}`;
        if (g.scheduled_at.slice(0, 10) < day) {
          if (!byTeacher.has(g.teacher_id)) byTeacher.set(g.teacher_id, { teacher: g.teacher_name, list: [] });
          byTeacher.get(g.teacher_id).list.push({ at: g.scheduled_at, name: group ? `Batch of ${g.format === '3:1' ? 3 : 10}` : String(g.student_name).split(' ')[0], id: g.id });
          continue;
        }
        add(bucket(g.scheduled_at.slice(0, 10)), { kind: 'class', label: 'Class to update', at: g.scheduled_at, title: name, sub: g.teacher_name, action: { type: 'class', id: g.id } });
      }
      for (const [tid, x] of byTeacher) {
        if (x.list.length === 1) { const c = x.list[0]; add('overdue', { kind: 'class', label: 'Class to update', at: c.at, title: c.name, sub: x.teacher, action: { type: 'class', id: c.id } }); continue; }
        const names = [...new Set(x.list.map(c => c.name))];
        add('overdue', { kind: 'class', label: `Classes to update · ${x.list.length}`, at: x.list[0].at, oldest: true,
          title: teacher ? 'Your earlier classes' : x.teacher, sub: names.slice(0, 4).join(', ') + (names.length > 4 ? ` +${names.length - 4} more` : ''),
          count: x.list.length, action: { type: 'past', id: tid, label: `Update all ${x.list.length}`, primary: true } });
      }
    }

    // ---- Fees to collect: pending fees due on or before the day (and the next day, to get ready).
    if (can('payments') && mgr) {
      const rows = await db.all(`SELECT p.id, p.stage, p.inst_no, p.inst_of, p.amount, p.date, p.status, p.method, p.reference, c.student_name, s.id AS student_id,
          (SELECT MAX(f.created_at) FROM payment_followups f WHERE f.payment_id = p.id AND f.kind = 'reminder') AS reminded_at,
          (SELECT f.next_date FROM payment_followups f WHERE f.payment_id = p.id AND f.next_date IS NOT NULL ORDER BY f.id DESC LIMIT 1) AS promised
        FROM payments p JOIN enrollments e ON e.id = p.enrollment_id JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
        WHERE p.status = 'Pending' AND p.date <= @next ORDER BY p.date, c.student_name`, { next });
      for (const r of rows) {
        const late = r.date < day ? daysBetween(r.date, day) : 0;
        add(bucket(r.date), {
          kind: 'fee', label: late ? 'Fee overdue' : 'Fee due', at: r.date, late: late ? `${late} day${late === 1 ? '' : 's'}` : null,
          amount: r.amount, title: `${r.student_name} · ${require('../admission-helpers').feeName(r)}`,
          sub: [r.promised ? `promised ${dd(r.promised)}` : null, r.reminded_at ? `reminder sent ${dd(r.reminded_at.slice(0, 10))}` : null].filter(Boolean).join(' · '),
          action: { type: 'fee', id: r.id, student_id: r.student_id, payment: { id: r.id, stage: r.stage, inst_no: r.inst_no, inst_of: r.inst_of, amount: r.amount, status: r.status, date: r.date, method: r.method, reference: r.reference, student_name: r.student_name } },
        });
      }
    }

    // ---- Demos to sort out: no teacher or time not confirmed (that day and the next), and demos done with no result.
    if (can('pretests') || (teacher && can('results'))) {
      const scope = sales ? 'AND c.sales_rep_id = @me' : teacher ? 'AND c.pretest_teacher_id = @tid' : '';
      const rows = await db.all(`SELECT c.id, c.student_name, c.pretest_at, c.pretest_teacher_id, c.time_confirmation, c.family_tz, t.name AS teacher_name,
          u.name AS rep_name, (SELECT 1 FROM pretest_results r WHERE r.candidate_id = c.id) AS has_result
        FROM candidates c LEFT JOIN teachers t ON t.id = c.pretest_teacher_id LEFT JOIN users u ON u.id = c.sales_rep_id
        WHERE c.onboarding = 'demo' AND c.pretest_at IS NOT NULL AND c.status NOT IN ('Cancelled', 'Completed')
          AND substr(c.pretest_at,1,10) <= @next ${scope} ORDER BY c.pretest_at`, { next, me: user.id, tid: user.teacher_id || -1 });
      for (const r of rows) {
        if (r.has_result) continue;
        const d = r.pretest_at.slice(0, 10);
        const who = r.teacher_name ? `Teacher: ${r.teacher_name}` : `Sales: ${r.rep_name || '—'}`;
        if (r.pretest_at < now && r.pretest_teacher_id) {
          add(bucket(d), { kind: 'demo', label: 'Demo result', at: r.pretest_at, title: r.student_name, sub: who, action: { type: 'candidate', id: r.id, label: teacher ? 'Record result' : 'Open' } });
        } else if (!teacher && !r.pretest_teacher_id && (mgr || sales)) {
          add(bucket(d), { kind: 'demo', label: 'Demo, no teacher', at: r.pretest_at, title: r.student_name, sub: `Sales: ${r.rep_name || '—'}`, tz: r.family_tz,
            action: { type: 'candidate', id: r.id, label: mgr ? 'Assign teacher' : 'Open', primary: mgr } });
        } else if (!teacher && r.time_confirmation !== 'Confirmed' && d >= day) {
          add(bucket(d), { kind: 'demo', label: 'Demo, time not confirmed', at: r.pretest_at, title: r.student_name, sub: who, tz: r.family_tz, action: { type: 'candidate', id: r.id, label: 'Open' } });
        }
      }
    }

    // ---- Calls to make: "Call later" leads whose call-back time has come, not called since.
    if (can('calls') && (mgr || sales)) {
      const rows = await db.all(`SELECT l.id, l.name, l.phone, l.hot, u.name AS rep_name, lc.callback_at, lc.response, lc.notes
        FROM leads l LEFT JOIN users u ON u.id = l.assigned_rep_id
        JOIN LATERAL (SELECT response, callback_at, notes FROM lead_calls WHERE lead_id = l.id ORDER BY called_at DESC, id DESC LIMIT 1) lc ON true
        WHERE (lc.response = 'Call Later' OR (lc.response IN ('Interested', 'Interested – Price Issue', 'Sent More Info') AND lc.callback_at IS NOT NULL))
          AND COALESCE(substr(lc.callback_at,1,10), '0000') <= @next
          AND NOT EXISTS (SELECT 1 FROM students s JOIN enrollments e ON e.student_id = s.id WHERE s.candidate_id = l.candidate_id)
          ${sales ? 'AND (l.assigned_rep_id = @me OR l.assigned_rep_id IS NULL)' : ''}
        ORDER BY l.hot DESC, lc.callback_at NULLS FIRST`, { next, me: user.id });
      for (const r of rows) {
        const d = r.callback_at ? r.callback_at.slice(0, 10) : day;
        const late = d < day ? daysBetween(d, day) : 0;
        const follow = r.response !== 'Call Later';
        add(bucket(d), { kind: 'call', label: follow ? 'Follow-up call' : 'Call back', at: r.callback_at || null, late: late ? `${late} day${late === 1 ? '' : 's'}` : null,
          title: `${r.hot ? '🔥 ' : ''}${r.phone}${r.name ? ' · ' + r.name : ''}`, sub: [follow ? r.response : null, r.notes ? r.notes.slice(0, 60) : null, `Rep: ${r.rep_name || 'unassigned'}`].filter(Boolean).join(' · '),
          action: { type: 'lead', id: r.id } });
      }
    }

    // ---- Courses finishing: last class that day, or 3 or fewer left (and no renewal yet).
    if (can('students') && (mgr || teacher)) {
      const rows = await db.all(`SELECT e.id, e.course, e.class_mode, e.next_level, e.total_classes - e.completed_classes AS left_n, s.id AS student_id, c.student_name,
          (SELECT MAX(substr(scheduled_at,1,10)) FROM classes WHERE enrollment_id = e.id AND status NOT IN ('Cancelled','Rescheduled')) AS last_day
        FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
        WHERE e.status = 'Active' AND e.total_classes - e.completed_classes BETWEEN 1 AND 3 AND NOT EXISTS (SELECT 1 FROM enrollments y WHERE y.renewal_of = e.id)
          ${teacher ? 'AND e.teacher_id = @tid' : ''}`, { tid: user.teacher_id || -1 });
      for (const r of rows) {
        const lastToday = r.last_day === day;
        if (r.last_day && r.last_day < day && !lastToday) { /* finished classes, last not recorded: shows under classes to update */ }
        add(lastToday ? 'today' : 'upcoming', { kind: 'course', label: lastToday ? 'Last class' : `${r.left_n} class${r.left_n === 1 ? '' : 'es'} left`,
          at: lastToday ? day : r.last_day, title: `${r.student_name} · ${r.course} ${r.class_mode}`,
          sub: [r.next_level ? `Teacher recommends: ${r.next_level}` : null, !lastToday && r.last_day ? `ends ${dd(r.last_day)}` : null].filter(Boolean).join(' · '),
          action: { type: 'student', id: r.student_id, label: mgr ? 'Renew' : 'Open', primary: mgr } });
      }
    }

    // ---- Course completed: send the course-complete message (KVS coupon, community, events), for two weeks.
    if (can('students') && mgr) {
      const rows = await db.all(`SELECT e.id, e.course, e.class_mode, s.id AS student_id, c.student_name, d.done
        FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
        JOIN LATERAL (SELECT MAX(substr(scheduled_at,1,10)) AS done FROM classes WHERE enrollment_id = e.id AND status = 'Completed') d ON true
        WHERE e.complete_msg_at IS NULL AND e.completed_classes >= e.total_classes AND e.total_classes > 0
          AND d.done BETWEEN @from AND @day`, { from: addDays(day, -14), day });
      for (const r of rows) add(bucket(r.done), { kind: 'course', label: 'Course completed', at: r.done, title: `${r.student_name} · ${r.course} ${r.class_mode}`,
        sub: 'send the coupon and community invite', action: { type: 'student', id: r.student_id, label: 'Send message', primary: true } });
    }

    // ---- Ready to graduate (all classes done or past the end date), and post-tests planned.
    if (can('students') && (mgr || teacher)) {
      const rows = await db.all(`SELECT e.id, e.course, e.class_mode, e.end_date, s.id AS student_id, c.student_name
        FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
        WHERE e.status = 'Active' AND e.graduated_at IS NULL AND e.total_classes > 0 AND s.archived_at IS NULL
          AND (e.completed_classes >= e.total_classes OR (e.end_date IS NOT NULL AND e.end_date < @day))
          ${teacher ? 'AND e.teacher_id = @tid' : ''}`, { day, tid: user.teacher_id || -1 });
      for (const r of rows) add('today', { kind: 'course', label: 'Ready to graduate', title: `${r.student_name} · ${r.course} ${r.class_mode}`,
        sub: 'mark as graduated, then the post-test', action: { type: 'student', id: r.student_id, label: 'Open', primary: true } });
      const pts = await db.all(`SELECT p.scheduled_at, e.course, s.id AS student_id, c.student_name, t.name AS teacher_name
        FROM post_tests p JOIN enrollments e ON e.id = p.enrollment_id JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
        LEFT JOIN teachers t ON t.id = p.teacher_id
        WHERE p.status = 'Scheduled' AND p.scheduled_at IS NOT NULL AND substr(p.scheduled_at,1,10) <= @next ${teacher ? 'AND p.teacher_id = @tid' : ''}`,
      { next, tid: user.teacher_id || -1 });
      for (const r of pts) add(bucket(r.scheduled_at.slice(0, 10)), { kind: 'course', label: 'Post-test', at: r.scheduled_at, title: `${r.student_name} · ${r.course}`,
        sub: r.teacher_name || '', action: { type: 'student', id: r.student_id, label: 'Add result' } });
    }

    // ---- Paused for more than a week.
    if (can('students') && mgr) {
      const rows = await db.all(`SELECT e.id, e.course, e.class_mode, s.id AS student_id, c.student_name, ep.paused_from, ep.reason
        FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
        JOIN LATERAL (SELECT paused_from, reason FROM enrollment_pauses WHERE enrollment_id = e.id AND restarted_on IS NULL ORDER BY id DESC LIMIT 1) ep ON true
        WHERE e.status = 'Paused' AND ep.paused_from <= @cut`, { cut: addDays(day, -PAUSED_DAYS - 1) });
      for (const r of rows) {
        const n = daysBetween(r.paused_from, day);
        add('overdue', { kind: 'paused', label: 'Paused', late: `${n} days`, at: r.paused_from, title: `${r.student_name} · ${r.course} ${r.class_mode}`,
          sub: `since ${dd(r.paused_from)} · "${r.reason}"`, action: { type: 'student', id: r.student_id, label: 'Restart', primary: true } });
      }
    }

    // ---- At risk of leaving: 2+ signs or flagged; hidden 14 days after "Called the family" unless a new sign appears.
    if (can('students') && mgr && day === t) {
      for (const r of (await RISK.compute(db)).filter(x => x.at_risk && !x.hidden)) {
        add('overdue', { kind: 'risk', label: 'At risk', title: `${r.student_name}${r.course ? ' · ' + r.course : ''}`,
          sub: r.signs.map(x => x.text).join(' · ') + (r.checked_at ? ` · last called ${dd(r.checked_at.slice(0, 10))}` : ''),
          action: { type: 'risk', id: r.student_id, name: r.student_name } });
      }
    }

    // ---- Also waiting: admissions to set up, families who haven't answered a leave link, study material to send.
    if (can('admissions') && mgr) {
      const rows = await db.all(`SELECT c.id, c.student_name, c.onboarding, pr.submitted_at
        FROM candidates c LEFT JOIN pretest_results pr ON pr.candidate_id = c.id LEFT JOIN students s ON s.candidate_id = c.id
        WHERE NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.student_id = s.id) AND c.status NOT IN ('Cancelled')
          AND ((pr.admission_status = 'Confirmed' AND s.id IS NOT NULL) OR (c.onboarding = 'direct' AND c.status = 'Direct Admission'))`);
      for (const r of rows) add('today', { kind: 'other', label: 'Admission to set up', title: r.student_name,
        sub: r.onboarding === 'direct' ? 'Direct admission' : `Demo confirmed ${dd(String(r.submitted_at || '').slice(0, 10))}`, action: { type: 'candidate', id: r.id, label: 'Set up', primary: true } });
      // Admin: a Regular teacher on a course of 1-3 days a week, waiting for approval (classes on hold until then).
      if (user.access_role === 'admin') {
        const wait = await db.all(`SELECT e.id, e.student_id, e.course, e.class_mode, e.total_classes, e.slot_days, e.slot_time, e.created_at, t.name AS teacher_name,
            c.student_name, u.name AS asked_by FROM enrollments e JOIN teachers t ON t.id = e.teacher_id JOIN students s ON s.id = e.student_id
            JOIN candidates c ON c.id = s.candidate_id LEFT JOIN users u ON u.id = e.teacher_ok_asked_by
          WHERE e.teacher_ok = 'waiting' AND e.status IN ('Active', 'Upcoming') ORDER BY e.id`);
        const DN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        for (const r of wait) {
          const days = String(r.slot_days || '').split(',').filter(x => x !== '').map(Number);
          add('overdue', { kind: 'other', label: 'Approval needed', title: `${r.student_name} · Regular teacher for ${days.length} day${days.length === 1 ? '' : 's'} a week`,
            sub: `${r.teacher_name} (Regular) · ${days.map(d => DN[d]).join(', ')} ${r.slot_time ? (([hh, mm]) => `${hh % 12 || 12}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`)(r.slot_time.split(':').map(Number)) : ''} · ${r.total_classes} classes · classes on hold${r.asked_by ? ` · sent by ${r.asked_by}` : ''}`,
            action: { type: 'teacher_ok', id: r.id, student: r.student_id, name: r.student_name } });
        }
      }
      // Manager and Admin: a teacher's profile change to approve (photo, About, what they teach, website card).
      if (can('teachers')) {
        const { PART } = require('./teacher-profile');
        const pr = await db.all(`SELECT r.id, r.section, r.changes, r.created_at, t.name AS teacher_name FROM teacher_profile_requests r JOIN teachers t ON t.id = r.teacher_id
          WHERE r.status = 'Waiting' ORDER BY r.created_at`);
        for (const r of pr) {
          let keys = []; try { keys = Object.keys(JSON.parse(r.changes || '{}')); } catch { /* photo */ }
          add('today', { kind: 'other', label: 'Profile change', title: r.teacher_name,
            sub: `${PART[r.section]}${keys.length ? `: ${keys.length} change${keys.length === 1 ? '' : 's'}` : ''}`, action: { type: 'profile', id: r.id, label: 'Review', primary: true } });
        }
      }
      // Study books not sent and classes start within a week (or have started): the books should be there for class 1.
      const td = today(); const soon = addDays(td, 7);
      const books = await db.all(`SELECT e.id, e.student_id, e.course, e.class_mode, e.start_date, e.material_address, c.student_name,
          (SELECT MIN(cl.scheduled_at) FROM classes cl WHERE cl.enrollment_id = e.id AND cl.status <> 'Cancelled') AS first_at
        FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
        WHERE e.material_status = 'Pending' AND s.archived_at IS NULL AND e.status IN ('Active', 'Upcoming') AND e.start_date <= ? ORDER BY e.start_date, e.id`, [soon]);
      for (const r of books) {
        const first = String(r.first_at || r.start_date || '').slice(0, 10);
        const days = Math.round((Date.parse(first) - Date.parse(td)) / 864e5);
        const place = String(r.material_address || '').split(/[,\n]/).map(x => x.trim()).filter(Boolean).slice(-2).join(', ');
        add(days < 0 ? 'overdue' : 'today', { kind: 'other', label: 'Books not sent', title: `${r.student_name} · ${r.course} ${r.class_mode}`,
          sub: `${days < 0 ? `Classes started ${dd(first)}` : days === 0 ? 'Class 1 is today' : `Class 1 on ${dd(first)} · in ${days} day${days === 1 ? '' : 's'}`}${place ? ` · ${place}` : ''}`,
          action: { type: 'material', id: r.id, student: r.student_id, name: r.student_name, address: r.material_address, label: 'Mark sent', primary: true } });
      }
      // Not on Today (only important items): study material to send and families not yet registered are counted
      // for a line under the board; they stay on the student pages and in Students → Family not registered.
      also.material = (await db.get(`SELECT COUNT(*)::int AS n FROM enrollments e JOIN students s ON s.id = e.student_id WHERE e.material_status = 'Pending' AND s.archived_at IS NULL`)).n;
      also.unregistered = (await db.get(`SELECT COUNT(DISTINCT s.id)::int AS n FROM students s JOIN enrollments e ON e.student_id = s.id
        WHERE s.archived_at IS NULL AND s.registered_at IS NULL AND e.status IN ('Active','Upcoming','Paused')`)).n;
    }
    if (can('leave') && mgr) {
      const rows = await db.all(`SELECT k.id, t.name AS teacher_name, k.date_from, k.date_to, MIN(ch.first_at) AS first_at, COUNT(*)::int AS n
        FROM leave_choices ch JOIN leave_cases k ON k.id = ch.case_id JOIN teachers t ON t.id = k.teacher_id
        WHERE ch.answer IS NULL AND ch.token IS NOT NULL AND k.status = 'open' AND ch.first_at >= @now
        GROUP BY k.id, t.name, k.date_from, k.date_to`, { now });
      for (const r of rows) add(r.first_at.slice(0, 10) <= next ? 'today' : 'upcoming', { kind: 'other', label: 'Leave: no answer yet', at: r.first_at,
        title: `${r.n} famil${r.n === 1 ? 'y hasn\'t' : 'ies haven\'t'} answered`, sub: `${r.teacher_name} off ${dd(r.date_from)}${r.date_to !== r.date_from ? ' – ' + dd(r.date_to) : ''}`,
        action: { type: 'leave', id: r.id } });
    }

    // Class day (Manager): a class the teacher hasn't started 5 minutes after its time, and setup checks skipped or failed today.
    if (mgr && can('classes') && day === t) {
      const NO_START = 5;
      const late = await db.all(`SELECT MIN(cl.id) AS id, cl.scheduled_at, MAX(cl.duration_min) AS duration_min, t.name AS teacher_name,
          string_agg(c.student_name, ', ' ORDER BY c.student_name) AS names
        FROM classes cl JOIN teachers t ON t.id = cl.teacher_id JOIN enrollments e ON e.id = cl.enrollment_id
        JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
        WHERE cl.status = 'Scheduled' AND cl.teacher_started_at IS NULL AND cl.scheduled_at >= @from AND cl.scheduled_at <= @cut
        GROUP BY cl.teacher_id, t.name, cl.scheduled_at`, { from: `${t}T00:00`, cut: addMinutes(now, -NO_START) });
      for (const r of late) {
        if (addMinutes(r.scheduled_at.slice(0, 16), r.duration_min) <= now) continue; // over: "Class to update" takes it from here
        add('today', { kind: 'live', label: 'Class not started', at: r.scheduled_at, title: `${r.teacher_name} hasn't started the class`,
          sub: `${r.names} · ${NO_START}+ minutes after the time`, action: { type: 'class', id: r.id, label: 'Open' } });
      }
      const checks = await db.all(`SELECT DISTINCT ON (sc.teacher_id) sc.teacher_id, sc.result, sc.reason, sc.details, sc.checked_at, t.name AS teacher_name
        FROM setup_checks sc JOIN teachers t ON t.id = sc.teacher_id WHERE sc.day = ? ORDER BY sc.teacher_id, sc.id DESC`, [t]);
      for (const c of checks.filter(x => x.result === 'skipped' || x.result === 'fail')) {
        let d = {}; try { d = JSON.parse(c.details || '{}'); } catch { d = {}; }
        const why = c.result === 'skipped' ? `Reason: ${c.reason || '—'}`
          : ['camera', 'mic', 'speaker'].filter(k => d[k] && d[k] !== 'ok').map(k => ({ camera: 'camera', mic: 'microphone', speaker: 'sound' }[k])).concat(Number(d.mbps) < 1 ? ['internet'] : []).join(', ') || 'see the teacher';
        add('today', { kind: 'live', label: c.result === 'skipped' ? 'Setup check skipped' : 'Setup check failed', at: `${t}T${new Date(Date.parse(c.checked_at) + 330 * 60000).toISOString().slice(11, 16)}`,
          title: c.teacher_name, sub: c.result === 'skipped' ? why : `Problem with: ${why}`, action: { type: 'teachers', id: c.teacher_id, label: 'Teachers' } });
      }
    }

    // Well-wishers: things to share still to finish, and teachers' happy-family suggestions (Admin and Manager).
    if (can('students') && mgr && day === t) {
      for (const x of await require('./well-wishers').todayCards(db)) add(x.bucket, x);
    }

    // Fee change requests from Sales waiting for the Admin.
    if (user.access_role === 'admin' && day === t) {
      const reqs = await db.all(`SELECT r.id, r.scope, r.old_amount, r.new_amount, r.old_total, r.new_total, r.reason, r.requested_at, c.student_name, p.stage, p.inst_no, p.inst_of, u.name AS by_name
        FROM fee_change_requests r JOIN enrollments e ON e.id = r.enrollment_id JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
        LEFT JOIN payments p ON p.id = r.payment_id LEFT JOIN users u ON u.id = r.requested_by WHERE r.status = 'Pending' ORDER BY r.requested_at`);
      for (const r of reqs) {
        const what = r.scope === 'course' ? `course fee ${inr(r.old_total)} → ${inr(r.new_total)}` : `${r.stage === 'Extra' ? 'extra-class charge' : r.inst_of > 1 ? `instalment ${r.inst_no} of ${r.inst_of}` : 'fee'}: ${inr(r.old_amount)} → ${inr(r.new_amount)}`;
        add('today', { kind: 'feereq', label: 'Fee change', title: `${r.student_name} · ${what}`, sub: `“${r.reason}” · from ${r.by_name || 'someone'}`, action: { type: 'feereq', id: r.id } });
      }
    }

    // Plans from the Business page's Advisor that this person owns (any role).
    if (day === t) for (const x of await require('./business').todayCards(db, user.id, t)) add(x.bucket, x);

    // Groups this person can have cards in (the same checks as the sections above), for the filter chips.
    const has = { classes: can('classes') && (mgr || teacher), setup: can('admissions') && mgr, calls: can('calls') && (mgr || sales),
      demos: can('pretests') || (teacher && can('results')), fees: can('payments') && mgr, students: can('students') && (mgr || teacher), wellwishers: can('students') && mgr, plans: items.some(i => i.kind === 'plan'), leave: can('leave') && mgr };
    for (const i of items) i.group = groupOf(i);
    const groups = GROUPS.filter(([k]) => has[k]).map(([key, label]) => ({ key, label, count: items.filter(i => i.group === key).length }));

    const order = { overdue: 0, today: 1, upcoming: 2 };
    items.sort((a, b) => order[a.bucket] - order[b.bucket] || String(a.at || '').localeCompare(String(b.at || '')));
    const counts = { overdue: 0, today: 0, upcoming: 0 }; const kinds = {};
    for (const i of items) { counts[i.bucket]++; kinds[i.kind] = (kinds[i.kind] || 0) + 1; }
    return { day, today: t, next, now, counts, kinds, groups, items, also };
  }

  app.get('/api/today', perm('dashboard'), async (req, res) => {
    const day = req.query.date ? String(req.query.date) : today();
    if (!isValidDate(day)) throw bad('Date is not valid');
    const r = await build(req.user, day);
    if (req.query.count) return res.json({ count: r.counts.overdue + r.counts.today });
    res.json(r);
  });
};
