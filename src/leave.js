'use strict';
// Teacher leave and academy holidays (round 2).
//
// Leave: the classes a leave hits are grouped per student (1:1) or per group session (3:1 / 10:1). Each family gets a
// link (PIN = last 4 digits of their phone) to choose: a class with a substitute teacher, or move the classes to after
// the course ends. One answer per link. Group classes are decided by the Manager. If nobody answers by 3 hours before
// the first affected class, the case's default is applied (substitute if one is free, otherwise move).
// Holidays: classes on a closed holiday move to the end of each course, or are cancelled without make-up.
const crypto = require('crypto');
const { linkToken } = require('./demo-context');
const { audit } = require('./audit');
const { notify } = require('./notify');
const { refreshEndDate, closedDates } = require('./school-rules');
const { weekdayOf, minutesOf, isGroup, normPhone, today, bad, conflict, addDays } = require('./util');
const { nowMs } = require('./onboarding');
const tz = require('./tz');

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HALF_DAY_SPLIT = 13 * 60; // first_half = classes starting before 1:00 PM IST, unless the leave says otherwise
const RE_HM = /^([01]\d|2[0-3]):[0-5]\d$/;
/** The split for a leave row: its own half_split ('HH:MM', from NM Office) or 13:00. */
const splitOf = l => (l && RE_HM.test(l.half_split || '') ? minutesOf(l.half_split) : HALF_DAY_SPLIT);
/** A valid 'HH:MM' from NM Office, or null. */
const readSplit = v => (RE_HM.test(String(v || '')) ? String(v) : null);
const DEFAULT_LEAD_MIN = 180;   // apply the default 3 hours before the first affected class
const MAX_PIN_FAILS = 5;
const nowIst = () => new Date(nowMs() + 330 * 60000).toISOString().slice(0, 16);

/** Does a leave row cover a class starting at 'YYYY-MM-DDTHH:MM'? */
function covers(l, at) {
  const d = at.slice(0, 10);
  if (d < l.date_from || d > l.date_to) return false;
  if (l.day_part === 'first_half') return minutesOf(at.slice(11)) < splitOf(l);
  if (l.day_part === 'second_half') return minutesOf(at.slice(11)) >= splitOf(l);
  return true;
}

/** Leave rows (approved, pending, unavailable) overlapping dates [from, to]. */
const leaveBetween = (h, from, to, teacherId = null) => h.all(`SELECT l.*, t.name AS teacher_name FROM teacher_leave l JOIN teachers t ON t.id = l.teacher_id
  WHERE l.date_to >= ? AND l.date_from <= ? ${teacherId ? 'AND l.teacher_id = ?' : ''} ORDER BY l.date_from`, teacherId ? [from, to, teacherId] : [from, to]);

/** Warnings (never blocking) for booking a teacher at a time: holidays and leave. */
async function bookingWarnings(h, teacherId, at, teacherName = 'The teacher') {
  const out = [];
  const d = at.slice(0, 10);
  const hol = await h.get(`SELECT h.name, hd.decision FROM holidays h LEFT JOIN holiday_decisions hd ON hd.date = h.date WHERE h.date = ? ORDER BY h.source LIMIT 1`, [d]);
  if (hol) out.push(hol.decision === 'closed' ? `${d} is an academy holiday (${hol.name}); classes are closed that day` : `${d} is a holiday (${hol.name})`);
  for (const l of await leaveBetween(h, d, d, teacherId)) {
    if (!covers(l, at)) continue;
    if (l.kind === 'unavailable') out.push(`${teacherName} has marked ${d} as unavailable`);
    else if (l.status === 'pending') out.push(`${teacherName} has asked for leave on ${d} (not approved yet)`);
    else out.push(`${teacherName} is on leave on ${d}`);
  }
  return out;
}

/** Scheduled classes of a teacher hit by a leave (from now on). */
async function affectedClasses(h, { teacherId, from, to, dayPart = 'full', split = null }) {
  const rows = await h.all(`SELECT cl.id, cl.scheduled_at, cl.duration_min, cl.format, cl.enrollment_id, e.student_id, e.course, e.class_mode,
      e.slot_time, c.student_name, c.first_name, c.phone, c.family_tz
    FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
    WHERE cl.teacher_id = ? AND cl.status = 'Scheduled' AND cl.counted = 0 AND substr(cl.scheduled_at,1,10) BETWEEN ? AND ? AND cl.scheduled_at > ?
    ORDER BY cl.scheduled_at`, [teacherId, from, to, nowIst()]);
  return rows.filter(r => covers({ date_from: from, date_to: to, day_part: dayPart, half_split: split }, r.scheduled_at));
}

/** Group the affected classes: one choice per 1:1 student, one per group session time (3:1 / 10:1). */
function groupChoices(rows) {
  const map = new Map();
  for (const r of rows) {
    const key = isGroup(r.format) ? `g|${r.format}|${r.scheduled_at.slice(11)}` : `e|${r.enrollment_id}`;
    if (!map.has(key)) map.set(key, { key, is_group: isGroup(r.format), format: r.format, course: r.course, enrollment_id: isGroup(r.format) ? null : r.enrollment_id, classes: [], names: new Set() });
    const g = map.get(key); g.classes.push(r); g.names.add(r.student_name);
  }
  return [...map.values()].map(g => ({
    ...g,
    label: g.is_group ? `${g.format} group · ${[...g.names].join(', ')}` : g.classes[0].student_name,
    first_at: g.classes.map(c => c.scheduled_at).sort()[0],
    sessions: [...new Set(g.classes.map(c => c.scheduled_at))].sort(),
  }));
}

/** Best substitute free at every session of a choice (not on leave, same class type, teaches the level). */
async function findSubstitute(h, choice, { exclude, taken = new Set() }) {
  const slots = require('./slots');
  const dates = [...new Set(choice.sessions.map(s => s.slice(0, 10)))];
  const model = await slots.loadModel(h, { dates, withDemos: true });
  const closed = await closedDates(h);
  const leave = await leaveBetween(h, dates[0], dates[dates.length - 1]);
  const ratings = Object.fromEntries((await h.all(`SELECT teacher_id, AVG(rating)::float AS r FROM feedback WHERE rating IS NOT NULL GROUP BY teacher_id`)).map(r => [r.teacher_id, r.r]));
  const out = [];
  for (const t of model.teachers) {
    if (t.id === exclude) continue;
    if (choice.course && t.levels && !t.levels.split(',').includes(choice.course)) continue;
    const ok = choice.sessions.every(at => !closed.has(at.slice(0, 10)) && !taken.has(`${t.id}|${at}`)
      && slots.stateAt(model, t, weekdayOf(at), minutesOf(at.slice(11)), choice.format) === 'free'
      && !leave.some(l => l.teacher_id === t.id && l.status === 'approved' && covers(l, at)));
    if (ok) out.push({ id: t.id, name: t.name, load: slots.weeklyLoad(model, t.id), rating: ratings[t.id] || 0 });
  }
  out.sort((a, b) => a.load - b.load || b.rating - a.rating || a.name.localeCompare(b.name));
  return out;
}

/** Works out the choices for a leave (no writes). */
async function planLeave(h, { teacherId, from, to, dayPart, split = null }) {
  const choices = groupChoices(await affectedClasses(h, { teacherId, from, to, dayPart, split }));
  const taken = new Set();
  for (const c of choices) {
    const subs = await findSubstitute(h, c, { exclude: teacherId, taken });
    c.substitute = subs[0] || null; c.alternatives = subs.slice(0, 5);
    if (c.substitute) c.sessions.forEach(at => taken.add(`${c.substitute.id}|${at}`));
  }
  return choices;
}

const managers = async h => (await h.all(`SELECT id FROM users WHERE role IN ('admin', 'manager') AND active = 1`)).map(r => r.id);

/** Creates the case and its choices (one link per 1:1 student). */
async function createCase(t, { teacherId, from, to, dayPart = 'full', split = null, source = 'school', leaveId = null, officeId = null, defaultAction = 'substitute', user = null }) {
  const choices = await planLeave(t, { teacherId, from, to, dayPart, split });
  const k = await t.get(`INSERT INTO leave_cases (teacher_id, date_from, date_to, day_part, half_split, source, leave_id, office_id, default_action, status, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING id`, [teacherId, from, to, dayPart, split, source, leaveId, officeId, defaultAction, choices.length ? 'open' : 'done', user ? user.id : null]);
  for (const c of choices) await insertChoice(t, k.id, c);
  // Each 1:1 family gets "please choose" on their phone (sent after the transaction).
  await require('./push').leaveChoices(t, k.id);
  return { id: k.id, choices: choices.length };
}
async function insertChoice(t, caseId, c) {
  await t.run(`INSERT INTO leave_choices (case_id, enrollment_id, is_group, label, class_ids, first_at, substitute_id, token)
    VALUES (?,?,?,?,?,?,?,?)`, [caseId, c.enrollment_id, c.is_group ? 1 : 0, c.label, c.classes.map(x => x.id).join(','), c.first_at,
    c.substitute ? c.substitute.id : null, c.is_group ? null : linkToken(crypto.randomBytes(9).toString('base64url'))]);
}

/** Adds one class after the enrollment's last class, on its weekly days, skipping closed days and the teacher's leave. */
async function appendMakeup(t, enrollmentId, original, user) {
  const { checkSlot } = require('./routes/classes');
  const e = await t.get('SELECT * FROM enrollments WHERE id = ?', [enrollmentId]);
  const teacher = await t.get('SELECT * FROM teachers WHERE id = ?', [e.teacher_id]);
  const days = e.slot_days ? e.slot_days.split(',').map(Number) : [weekdayOf(original.scheduled_at)];
  const time = e.slot_time || original.scheduled_at.slice(11, 16);
  const last = (await t.get(`SELECT MAX(scheduled_at) AS m FROM classes WHERE enrollment_id = ? AND status NOT IN ('Cancelled','Rescheduled')`, [e.id])).m;
  const closed = await closedDates(t);
  let d = addDays([last ? last.slice(0, 10) : null, today(), original.scheduled_at.slice(0, 10)].filter(Boolean).sort().at(-1), 1);
  const leave = await leaveBetween(t, d, addDays(d, 400), e.teacher_id);
  for (let i = 0; i < 400; i++, d = addDays(d, 1)) {
    if (!days.includes(weekdayOf(d)) || closed.has(d)) continue;
    const at = `${d}T${time}`;
    if (leave.some(l => l.status === 'approved' && covers(l, at))) continue;
    const r = await checkSlot(t, { enrollment: e, teacher, start: at, duration: original.duration_min });
    if (r.errors.length) continue;
    const x = await t.get(`INSERT INTO classes (enrollment_id, teacher_id, format, scheduled_at, duration_min, created_by, makeup_of)
      VALUES (?,?,?,?,?,?,?) RETURNING id`, [e.id, teacher.id, e.class_mode, at, original.duration_min, user ? user.id : original.created_by, original.id]);
    return { id: x.id, at };
  }
  return null;
}

/** Cancels classes for a reason and (for moves) adds make-ups at the end; refreshes end dates. Returns new end dates. */
async function moveClasses(t, classIds, movedFor, user, { makeup = true } = {}) {
  const ends = {}; const enrollments = new Set();
  for (const id of classIds) {
    const cl = await t.get(`SELECT * FROM classes WHERE id = ? FOR UPDATE`, [id]);
    if (!cl || cl.status !== 'Scheduled' || cl.counted) continue;
    await t.run(`UPDATE classes SET status = 'Cancelled', moved_for = ?, updated_at = now_iso() WHERE id = ?`, [movedFor, id]);
    enrollments.add(cl.enrollment_id);
    const m = makeup ? await appendMakeup(t, cl.enrollment_id, cl, user) : null;
    await audit(t, user, 'class', id, movedFor === 'lost' ? 'cancelled_no_makeup' : 'moved_to_end', { scheduled_at: cl.scheduled_at }, m ? { makeup_at: m.at } : null,
      movedFor === 'leave' ? 'Teacher on leave' : 'Academy holiday');
  }
  for (const eid of enrollments) ends[eid] = await refreshEndDate(t, eid);
  return ends;
}

/** Applies an answer to a choice (inside a transaction; the choice row is locked by the caller). */
async function applyChoice(t, choice, answer, by, user = null, { substituteId } = {}) {
  const k = await t.get('SELECT * FROM leave_cases WHERE id = ?', [choice.case_id]);
  const ids = choice.class_ids.split(',').map(Number);
  let note = ''; let final = answer;
  if (answer === 'substitute') {
    const sid = substituteId || choice.substitute_id;
    const sessions = (await t.all(`SELECT DISTINCT scheduled_at FROM classes WHERE id = ANY(?::int[]) AND status = 'Scheduled'`, [ids])).map(r => r.scheduled_at).sort();
    const rows = await t.all(`SELECT format, course FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id WHERE cl.id = ANY(?::int[]) LIMIT 1`, [ids]);
    const free = sid && sessions.length ? (await findSubstitute(t, { sessions, format: rows[0].format, course: rows[0].course }, { exclude: k.teacher_id })).some(s => s.id === Number(sid)) : false;
    if (free) {
      const sub = await t.get('SELECT name FROM teachers WHERE id = ?', [sid]);
      await t.run(`UPDATE classes SET teacher_id = ?, updated_at = now_iso() WHERE id = ANY(?::int[]) AND status = 'Scheduled'`, [sid, ids]);
      for (const id of ids) await audit(t, user, 'class', id, 'substitute', { teacher_id: k.teacher_id }, { teacher_id: Number(sid) }, 'Teacher on leave');
      note = `With ${sub.name} (substitute)`;
      await t.run('UPDATE leave_choices SET substitute_id = ? WHERE id = ?', [sid, choice.id]);
    } else {
      final = 'move';
      note = 'The substitute was no longer free, so the classes were moved. ';
      await notify(t, await managers(t), { kind: 'leave_fallback', title: `Substitute not free: ${choice.label}`, body: 'The classes were moved to the end of the course instead.', link: `#/leave?case=${k.id}` });
    }
  }
  if (final === 'move' || final === 'cancel') {
    const ends = await moveClasses(t, ids, final === 'move' ? 'leave' : 'lost', user, { makeup: final === 'move' });
    const end = Object.values(ends)[0];
    note += final === 'move' ? `Moved to the end of the course${end ? `; new end date ${end}` : ''}` : 'Cancelled without make-up';
  }
  await t.run(`UPDATE leave_choices SET answer = ?, answered_by = ?, answered_at = now_iso(), result_note = ? WHERE id = ?`, [final, by, note, choice.id]);
  await audit(t, user, 'leave_case', k.id, 'answered', null, { choice: choice.label, answer: final, by });
  const open = (await t.get('SELECT COUNT(*)::int n FROM leave_choices WHERE case_id = ? AND answer IS NULL', [k.id])).n;
  if (!open && k.status === 'open') await t.run(`UPDATE leave_cases SET status = 'done' WHERE id = ?`, [k.id]);
  return { answer: final, note };
}

/** Defaults for choices nobody answered by 3 hours before their first class. Safe to call often. */
async function applyDefaults(db) {
  const cutoff = new Date(nowMs() + (330 + DEFAULT_LEAD_MIN) * 60000).toISOString().slice(0, 16);
  const due = await db.all(`SELECT ch.id FROM leave_choices ch JOIN leave_cases k ON k.id = ch.case_id
    WHERE ch.answer IS NULL AND k.status IN ('open', 'changed') AND ch.first_at <= ?`, [cutoff]);
  let n = 0;
  for (const { id } of due) {
    await db.tx(async t => {
      const ch = await t.get('SELECT * FROM leave_choices WHERE id = ? FOR UPDATE', [id]);
      if (!ch || ch.answer) return;
      const k = await t.get('SELECT default_action FROM leave_cases WHERE id = ?', [ch.case_id]);
      const action = k.default_action === 'substitute' && ch.substitute_id ? 'substitute' : 'move';
      await applyChoice(t, ch, action, 'default');
      n++;
    });
  }
  return n;
}

/** Public page data for a family link. */
async function publicView(db, token) {
  const ch = await db.get(`SELECT ch.*, k.teacher_id, k.date_from, k.date_to, k.status AS case_status, t.name AS teacher_name, st.name AS substitute_name
    FROM leave_choices ch JOIN leave_cases k ON k.id = ch.case_id JOIN teachers t ON t.id = k.teacher_id LEFT JOIN teachers st ON st.id = ch.substitute_id
    WHERE ch.token = ?`, [String(token || '').slice(0, 40)]);
  if (!ch) return null;
  const e = await db.get(`SELECT e.*, c.first_name, c.student_name, c.family_tz FROM enrollments e JOIN students s ON s.id = e.student_id
    JOIN candidates c ON c.id = s.candidate_id WHERE e.id = ?`, [ch.enrollment_id]);
  const classes = await db.all(`SELECT scheduled_at FROM classes WHERE id = ANY(?::int[]) ORDER BY scheduled_at`, [ch.class_ids.split(',').map(Number)]);
  // New end date if moved: the planned end with these classes added as make-ups.
  const { endDateFor } = require('./school-rules');
  const closed = await closedDates(db);
  const moved = (await db.get(`SELECT COUNT(*)::int n FROM classes WHERE enrollment_id = ? AND (status IN ('Student Absent','Teacher Absent') OR moved_for = 'leave')`, [e.id])).n;
  const lost = (await db.get(`SELECT COUNT(*)::int n FROM classes WHERE enrollment_id = ? AND moved_for = 'lost'`, [e.id])).n;
  const newEnd = ch.answer ? e.end_date : endDateFor(e, moved + classes.length, closed, lost);
  return {
    student: e.first_name || e.student_name.split(' ')[0], teacher: ch.teacher_name, from: ch.date_from, to: ch.date_to,
    classes: classes.map(c => ({ at: c.scheduled_at, local: tz.familyLabel(c.scheduled_at, e.family_tz) || null })),
    substitute: ch.substitute_name || null, end_date: e.end_date, new_end_date: newEnd,
    answered: ch.answer ? { answer: ch.answer, note: ch.result_note, at: ch.answered_at } : null,
    closed: !ch.answer && ch.case_status === 'cancelled', locked: ch.pin_fails >= MAX_PIN_FAILS,
  };
}

/** A family answers (PIN = last 4 digits of the phone on file). */
async function familyAnswer(db, token, { pin, answer }) {
  return db.tx(async t => {
    const ch = await t.get('SELECT * FROM leave_choices WHERE token = ? FOR UPDATE', [String(token || '').slice(0, 40)]);
    if (!ch) return null;
    const k = await t.get('SELECT * FROM leave_cases WHERE id = ?', [ch.case_id]);
    if (ch.answer) throw conflict('This link has already been answered');
    if (k.status === 'cancelled') throw conflict('The leave was cancelled; classes go ahead as usual');
    if (ch.pin_fails >= MAX_PIN_FAILS) throw Object.assign(bad('Too many wrong PINs. Please message us on WhatsApp.'), { status: 423 });
    if (!['substitute', 'move'].includes(answer)) throw bad('Choose one of the two options');
    if (answer === 'substitute' && !ch.substitute_id) throw bad('No other teacher is free for these classes; please choose to move them');
    const phone = await t.get(`SELECT c.phone FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id WHERE e.id = ?`, [ch.enrollment_id]);
    if (!/^\d{4}$/.test(String(pin || '')) || normPhone(phone.phone).slice(-4) !== String(pin)) {
      await t.run('UPDATE leave_choices SET pin_fails = pin_fails + 1 WHERE id = ?', [ch.id]);
      const left = MAX_PIN_FAILS - ch.pin_fails - 1;
      return { pinError: left > 0 ? `The PIN does not match. ${left} tr${left === 1 ? 'y' : 'ies'} left.` : 'Too many wrong PINs. Please message us on WhatsApp.' };
    }
    const r = await applyChoice(t, ch, answer, 'family');
    await notify(t, await managers(t), { kind: 'leave_answer', title: `${ch.label}: ${r.answer === 'substitute' ? 'substitute' : 'move'}`, body: r.note, link: `#/leave?case=${k.id}` });
    return r;
  });
}

// ---------- Holidays ----------
async function holidayClasses(h, date) {
  return h.all(`SELECT cl.id, cl.enrollment_id, cl.teacher_id FROM classes cl WHERE substr(cl.scheduled_at,1,10) = ? AND cl.status = 'Scheduled' AND cl.counted = 0`, [date]);
}
/** Decide a holiday date: closed (move / cancel the classes that day) or open (classes run). */
async function decideHoliday(t, date, { decision, handling }, user) {
  const before = await t.get('SELECT * FROM holiday_decisions WHERE date = ?', [date]);
  let classes = 0;
  if (decision === 'closed') {
    await t.run(`INSERT INTO holiday_decisions (date, decision, handling, decided_by) VALUES (?, 'closed', ?, ?)
      ON CONFLICT (date) DO UPDATE SET decision = 'closed', handling = EXCLUDED.handling, decided_by = EXCLUDED.decided_by, decided_at = now_iso()`, [date, handling, user ? user.id : null]);
    const rows = await holidayClasses(t, date);
    await moveClasses(t, rows.map(r => r.id), handling === 'move' ? 'holiday' : 'lost', user, { makeup: handling === 'move' });
    classes = rows.length;
    await t.run('UPDATE holiday_decisions SET classes = classes + ? WHERE date = ?', [classes, date]);
  } else {
    await t.run(`INSERT INTO holiday_decisions (date, decision, handling, decided_by) VALUES (?, 'open', NULL, ?)
      ON CONFLICT (date) DO UPDATE SET decision = 'open', handling = NULL, decided_by = EXCLUDED.decided_by, decided_at = now_iso()`, [date, user ? user.id : null]);
  }
  await audit(t, user, 'holiday', 0, 'decided', before, { date, decision, handling, classes });
  // End dates of courses that run over this date change when it opens or closes.
  if ((before && before.decision) !== decision) {
    const running = await t.all(`SELECT id FROM enrollments WHERE status IN ('Active','Upcoming','Paused') AND slot_days IS NOT NULL AND start_date <= ? AND (end_date IS NULL OR end_date >= ?)`, [date, addDays(date, -1)]);
    for (const r of running) await refreshEndDate(t, r.id);
  }
  return { classes };
}

module.exports = {
  DAY, HALF_DAY_SPLIT, splitOf, readSplit, DEFAULT_LEAD_MIN, MAX_PIN_FAILS, covers, leaveBetween, bookingWarnings, affectedClasses, planLeave, createCase, insertChoice,
  groupChoices, findSubstitute, appendMakeup, moveClasses, applyChoice, applyDefaults, publicView, familyAnswer, holidayClasses, decideHoliday, managers, nowIst,
};
