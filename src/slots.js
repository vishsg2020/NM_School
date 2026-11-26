'use strict';
// Free class times, suggested teachers and suggested groups (round 1).
//
// A teacher is "free" at a weekly time when, on every chosen weekday, the time is inside their working hours (and inside
// one of their availability slots for that class mode, if they set slots) and does not overlap anything they already
// teach: running courses (weekly slot), classes booked in the next two weeks, and planned groups.
// A group (3:1 / 10:1) running at exactly that time with room left is a "seat", not a free teacher.
const { today, addMinutes, weekdayOf, minutesOf, isGroup, GROUP_CAP } = require('./util');

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DURATION = { '1:1': 30, '3:1': 40, '10:1': 40 };
const WINDOW_DAYS = 14;
const pad = n => String(n).padStart(2, '0');
const hm = m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const addDays = (d, n) => addMinutes(`${d}T00:00`, n * 1440).slice(0, 10);
const csv = s => (s ? String(s).split(',').map(Number) : []);
const supports = (t, fmt) => (isGroup(fmt) ? !!t.supports_3to1 : !!t.supports_1to1);
const teaches = (t, course) => !course || !t.levels || t.levels.split(',').includes(course);

/**
 * Everything the checks need, loaded once.
 * dates: the calendar dates whose one-off bookings count (default: the next two weeks). withDemos: count demos too.
 */
async function loadModel(db, { dates = null, withDemos = false } = {}) {
  const from = today();
  const days = dates || Array.from({ length: WINDOW_DAYS }, (_, i) => addDays(from, i + 1));
  const teachers = await db.all('SELECT id, name, supports_1to1, supports_3to1, levels FROM teachers WHERE active = 1 ORDER BY name');
  const hours = await db.all('SELECT teacher_id, weekday, start_time, end_time FROM teacher_hours');
  const slots = await db.all('SELECT teacher_id, weekday, start_time, end_time, format FROM teacher_slots');
  const enrollments = await db.all(`SELECT e.id, e.student_id, e.teacher_id, e.class_mode, e.course, e.slot_days, e.slot_time, e.start_date, e.end_date, c.student_name
    FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
    WHERE e.status IN ('Active', 'Upcoming') AND e.slot_days IS NOT NULL AND e.slot_time IS NOT NULL AND s.archived_at IS NULL`);
  const classes = await db.all(`SELECT cl.teacher_id, cl.scheduled_at, cl.duration_min, cl.format, e.student_id, e.course, c.student_name
    FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
    WHERE substr(cl.scheduled_at,1,10) = ANY(?::text[]) AND cl.status NOT IN ('Cancelled','Rescheduled')`, [days]);
  const plans = await db.all(`SELECT g.*, t.name AS teacher_name,
      (SELECT string_agg(c.id::text || ':' || c.student_name, '|' ORDER BY c.student_name) FROM candidates c
        WHERE c.group_plan_id = g.id AND c.status <> 'Cancelled' AND NOT EXISTS (SELECT 1 FROM students s JOIN enrollments e ON e.student_id = s.id WHERE s.candidate_id = c.id)) AS members
    FROM group_plans g JOIN teachers t ON t.id = g.teacher_id ORDER BY g.id`);
  const demos = withDemos ? await db.all(`SELECT pretest_teacher_id AS teacher_id, pretest_at, student_name FROM candidates
    WHERE pretest_teacher_id IS NOT NULL AND pretest_at IS NOT NULL AND status = 'Scheduled' AND substr(pretest_at,1,10) = ANY(?::text[])`, [days]) : [];

  // Weekly commitments per teacher: busy[teacherId][weekday] = [{ s, e, format, course, key, students: Map }].
  const busy = {};
  const lastDate = days[days.length - 1]; const firstDate = days[0];
  const weekdays = new Set(days.map(weekdayOf));
  const add = (teacherId, wd, startMin, minutes, format, course, who, kind = 'class') => {
    if (!weekdays.has(wd)) return;
    const list = ((busy[teacherId] ||= {})[wd] ||= []);
    const key = isGroup(format) ? `${teacherId}|${wd}|${startMin}|${format}` : null;
    let it = key && list.find(x => x.key === key);
    if (!it) { it = { s: startMin, e: startMin + minutes, format, course, key, kind, students: new Map() }; list.push(it); }
    if (who) it.students.set(who.id, who.name);
    if (kind === 'class') it.kind = 'class'; // a planned group that also has running classes counts as running
    if (!it.course && course) it.course = course;
  };
  for (const e of enrollments) {
    if (e.end_date && e.end_date < firstDate) continue;
    if (e.start_date > lastDate) continue;
    for (const wd of csv(e.slot_days)) add(e.teacher_id, wd, minutesOf(e.slot_time), DURATION[e.class_mode], e.class_mode, e.course, { id: 's' + e.student_id, name: e.student_name });
  }
  for (const c of classes) add(c.teacher_id, weekdayOf(c.scheduled_at), minutesOf(c.scheduled_at.slice(11)), c.duration_min, c.format, c.course, { id: 's' + c.student_id, name: c.student_name });
  for (const g of plans) {
    const members = g.members ? g.members.split('|').map(x => { const i = x.indexOf(':'); return { id: 'c' + x.slice(0, i), name: x.slice(i + 1) }; }) : [];
    g.member_list = members.map(m => ({ id: Number(m.id.slice(1)), name: m.name }));
    for (const wd of csv(g.slot_days)) {
      if (!members.length) add(g.teacher_id, wd, minutesOf(g.slot_time), DURATION[g.format], g.format, g.course, null, 'plan');
      for (const m of members) add(g.teacher_id, wd, minutesOf(g.slot_time), DURATION[g.format], g.format, g.course, m, 'plan');
    }
  }
  for (const d of demos) add(d.teacher_id, weekdayOf(d.pretest_at), minutesOf(d.pretest_at.slice(11)), 30, '1:1', null, { id: 'd' + d.pretest_at, name: d.student_name }, 'demo');
  return { teachers, hours, slots, busy, plans };
}

/** Is the teacher working (hours, and slots if they set any) for [s, e) on weekday wd, for this format? */
function works(model, t, wd, s, e, format) {
  if (!supports(t, format)) return false;
  const inside = r => minutesOf(r.start_time) <= s && e <= minutesOf(r.end_time);
  if (!model.hours.some(h => h.teacher_id === t.id && h.weekday === wd && inside(h))) return false;
  const mine = model.slots.filter(x => x.teacher_id === t.id);
  if (!mine.length) return true;
  return mine.some(x => x.weekday === wd && inside(x) && (x.format === 'Any' || x.format === format));
}

/**
 * One teacher at one weekly time on one weekday:
 * 'off' (not working), 'busy', 'free', or { seat: group } (a group of this format starts exactly then with room left).
 */
function stateAt(model, t, wd, s, format) {
  const e = s + DURATION[format];
  const items = ((model.busy[t.id] || {})[wd] || []).filter(x => x.s < e && s < x.e);
  if (!works(model, t, wd, s, e, format)) {
    // A teacher already running a group at this time is still "working" for that group.
    if (!items.length) return 'off';
  }
  if (!items.length) return 'free';
  if (isGroup(format) && items.length === 1 && items[0].key && items[0].format === format && items[0].s === s && items[0].students.size < GROUP_CAP[format]) return { seat: items[0] };
  return 'busy';
}

const partOfDay = m => (m < 12 * 60 ? 'Morning' : m < 16 * 60 ? 'Afternoon' : 'Evening');

/** Free class times for a weekly plan: days (weekday numbers), format. One row per hour that any teacher works. */
async function freeTimes(db, { days, format, course = null, step = 60 }) {
  const model = await loadModel(db);
  const rows = [];
  for (let s = 5 * 60; s + DURATION[format] <= 23 * 60; s += step) {
    const free = []; const seats = new Map(); let anyone = false;
    for (const t of model.teachers) {
      const states = days.map(wd => stateAt(model, t, wd, s, format));
      if (states.every(x => x !== 'off')) anyone = true;
      if (states.every(x => x === 'free')) { free.push({ id: t.id, name: t.name, teaches: teaches(t, course) }); continue; }
      if (isGroup(format) && states.every(x => x && x.seat)) {
        const g = states[0].seat; const filled = Math.max(...states.map(x => x.seat.students.size));
        const k = `${t.id}|${g.course || ''}`;
        if (!seats.has(k)) seats.set(k, { teacher_id: t.id, teacher_name: t.name, course: g.course, filled, cap: GROUP_CAP[format], planned: g.kind === 'plan', students: [...g.students.values()] });
      }
    }
    if (!anyone && !free.length && !seats.size) continue;
    free.sort((a, b) => Number(b.teaches) - Number(a.teaches) || a.name.localeCompare(b.name));
    rows.push({ time: hm(s), part: partOfDay(s), teachers: free, seats: [...seats.values()] });
  }
  return rows;
}

/** Sessions a teacher has each week (a group counts once). */
function weeklyLoad(model, teacherId) {
  return Object.values(model.busy[teacherId] || {}).reduce((n, list) => n + list.filter(x => x.kind !== 'demo').length, 0);
}

/**
 * Teachers ranked for a time: free on all the days first, then a group seat (for 3:1 / 10:1), then teaches the level,
 * then the lightest week, then the best feedback.
 * date: rank for one date only (a demo); then one-off bookings and demos on that date count.
 */
async function suggestTeachers(db, { days, time, format, course = null, date = null, limit = 5 }) {
  const model = await loadModel(db, date ? { dates: [date], withDemos: true } : {});
  const ratings = Object.fromEntries((await db.all(`SELECT teacher_id, ROUND(AVG(rating)::numeric, 1)::float AS r, COUNT(*)::int AS n FROM feedback
    WHERE submitted_at IS NOT NULL AND rating IS NOT NULL GROUP BY teacher_id`)).map(r => [r.teacher_id, r]));
  const s = minutesOf(time); const out = [];
  // One date (a demo): closed holidays and approved leave count too.
  let onLeave = () => false;
  if (date) {
    const leave = require('./leave');
    if ((await db.get(`SELECT 1 AS x FROM holiday_decisions WHERE date = ? AND decision = 'closed'`, [date]))) return [];
    const rows = (await leave.leaveBetween(db, date, date)).filter(l => l.status === 'approved');
    onLeave = t => rows.some(l => l.teacher_id === t.id && leave.covers(l, `${date}T${time}`));
  }
  for (const t of model.teachers) {
    if (onLeave(t)) continue;
    const states = days.map(wd => stateAt(model, t, wd, s, format));
    const freeDays = days.filter((_, i) => states[i] === 'free');
    const seatDays = days.filter((_, i) => states[i] && states[i].seat);
    const usable = freeDays.length + seatDays.length;
    if (!usable) continue;
    const seat = seatDays.length ? states.find(x => x && x.seat).seat : null;
    out.push({
      id: t.id, name: t.name, free_days: freeDays.map(d => DAY[d]), all_free: usable === days.length,
      seat: seat ? { filled: Math.max(...states.filter(x => x && x.seat).map(x => x.seat.students.size)), cap: GROUP_CAP[format], students: [...seat.students.values()], planned: seat.kind === 'plan' } : null,
      missing_days: days.filter((_, i) => states[i] !== 'free' && !(states[i] && states[i].seat)).map(d => DAY[d]),
      teaches: teaches(t, course), levels: t.levels ? t.levels.split(',') : null,
      weekly_load: weeklyLoad(model, t.id), rating: ratings[t.id] ? ratings[t.id].r : null,
    });
  }
  out.sort((a, b) => Number(b.all_free) - Number(a.all_free) || Number(!!b.seat) - Number(!!a.seat) || Number(b.teaches) - Number(a.teaches)
    || a.weekly_load - b.weekly_load || (b.rating || 0) - (a.rating || 0) || a.name.localeCompare(b.name));
  return out.slice(0, limit);
}

/** Candidates still waiting for classes (no course yet, not cancelled / not interested / removed). */
async function waitingCandidates(db) {
  return db.all(`SELECT c.id, c.lead_id, c.student_name, c.status, c.onboarding, c.pref_days, c.pref_time, c.wanted_mode, c.family_tz, c.group_plan_id,
      pr.recommended_course AS course
    FROM candidates c LEFT JOIN pretest_results pr ON pr.candidate_id = c.id
    WHERE c.status <> 'Cancelled' AND COALESCE(pr.admission_status, '') <> 'Not Interested'
      AND NOT EXISTS (SELECT 1 FROM students s JOIN enrollments e ON e.student_id = s.id WHERE s.candidate_id = c.id)
      AND NOT EXISTS (SELECT 1 FROM students s WHERE s.candidate_id = c.id AND s.archived_at IS NOT NULL)`);
}

/**
 * Suggested groups: waiting candidates who want the same class mode (3:1 / 10:1) on the same days, at times within 30
 * minutes, and the same level (an untested level fits any). Two or more make a suggestion, up to the group's size.
 */
async function suggestedGroups(db) {
  const waiting = (await waitingCandidates(db)).filter(c => isGroup(c.wanted_mode) && c.pref_days && c.pref_time && !c.group_plan_id);
  const dismissed = new Set((await db.all('SELECT key FROM group_dismissals')).map(r => r.key));
  const buckets = {};
  for (const c of waiting) (buckets[`${c.wanted_mode}|${c.pref_days}`] ||= []).push(c);
  const groups = [];
  for (const [k, list] of Object.entries(buckets)) {
    const [format, daysCsv] = k.split('|');
    list.sort((a, b) => a.pref_time.localeCompare(b.pref_time) || a.id - b.id);
    const left = [...list];
    while (left.length > 1) {
      const first = left.shift(); const members = [first]; let course = first.course;
      for (let i = 0; i < left.length && members.length < GROUP_CAP[format];) {
        const c = left[i];
        const near = minutesOf(c.pref_time) - minutesOf(first.pref_time) <= 30;
        if (!near) break;
        if (!course || !c.course || c.course === course) { members.push(c); course = course || c.course; left.splice(i, 1); } else i++;
      }
      if (members.length < 2) continue;
      const key = members.map(m => m.id).sort((a, b) => a - b).join(',');
      if (dismissed.has(key)) continue;
      groups.push({ key, format, course: course || null, slot_days: daysCsv, days: csv(daysCsv).sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(d => DAY[d]), slot_time: first.pref_time, members, full: members.length >= GROUP_CAP[format] });
    }
  }
  for (const g of groups) {
    g.teachers = (await suggestTeachers(db, { days: csv(g.slot_days), time: g.slot_time, format: g.format, course: g.course, limit: 3 }))
      .filter(t => t.all_free && !t.seat).map(t => ({ id: t.id, name: t.name, teaches: t.teaches }));
  }
  groups.sort((a, b) => b.members.length - a.members.length || a.slot_time.localeCompare(b.slot_time));
  return groups;
}

/** Groups with room: running groups (from courses and booked classes) and planned groups. */
async function openSeats(db) {
  const model = await loadModel(db);
  const byKey = new Map();
  for (const [tid, perDay] of Object.entries(model.busy)) {
    for (const [wd, list] of Object.entries(perDay)) {
      for (const x of list) {
        if (!x.key || x.kind === 'demo') continue;
        const k = `${tid}|${x.s}|${x.format}|${x.course || ''}`;
        const g = byKey.get(k) || { teacher_id: Number(tid), format: x.format, course: x.course, time: hm(x.s), days: [], filled: 0, students: new Set(), planned: x.kind === 'plan' };
        g.days.push(Number(wd)); g.filled = Math.max(g.filled, x.students.size); x.students.forEach(n => g.students.add(n));
        if (x.kind !== 'plan') g.planned = false;
        byKey.set(k, g);
      }
    }
  }
  const names = Object.fromEntries(model.teachers.map(t => [t.id, t.name]));
  const plans = Object.fromEntries(model.plans.map(p => [`${p.teacher_id}|${minutesOf(p.slot_time)}|${p.format}|${p.course || ''}`, p]));
  return [...byKey.entries()].map(([k, g]) => ({ ...g, plan_id: plans[k] ? plans[k].id : null, teacher_name: names[g.teacher_id] || '—', cap: GROUP_CAP[g.format],
    days: g.days.sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(d => DAY[d]), students: [...g.students] }))
    .filter(g => g.filled < g.cap)
    .sort((a, b) => a.time.localeCompare(b.time) || a.teacher_name.localeCompare(b.teacher_name));
}

module.exports = { DAY, DURATION, loadModel, stateAt, weeklyLoad, freeTimes, suggestTeachers, suggestedGroups, openSeats, waitingCandidates };
