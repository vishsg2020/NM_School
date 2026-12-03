'use strict';
// Teacher hours shared by registration, My hours and the Manager's approvals: tidy a list of weekly times, total the
// minutes per day, the Regular-teacher rule (each working day at least 6 hours, any number of pieces), and which
// times already have classes booked (from today on).
const { bad, int, isValidTime, today } = require('./util');

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const REGULAR_MIN = 360; // minutes a day
const PERIODS = { morning: ['06:00', '12:00'], afternoon: ['12:00', '17:00'], evening: ['17:00', '22:00'] };
const mins = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const t12 = t => { const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const label = w => `${DAY[w.weekday]} ${t12(w.start_time)}–${t12(w.end_time)}`;

/** Checks a list of {weekday, start_time, end_time} and joins times that touch or overlap on the same day. */
function tidy(list, name = 'Hours') {
  if (!Array.isArray(list)) throw bad(`${name}: send a list of times`);
  if (list.length > 200) throw bad(`${name}: too many times`);
  const rows = list.map((w, i) => {
    const weekday = int(w.weekday, { min: 0, max: 6, required: true, name: `${name} ${i + 1}: day` });
    if (!isValidTime(w.start_time) || !isValidTime(w.end_time)) throw bad(`${name} ${i + 1}: times as HH:MM`);
    if (w.start_time >= w.end_time) throw bad(`${name}: ${DAY[weekday]} ${w.start_time}–${w.end_time} ends before it starts`);
    return { weekday, s: mins(w.start_time), e: mins(w.end_time) };
  }).sort((a, b) => a.weekday - b.weekday || a.s - b.s);
  const out = [];
  for (const r of rows) {
    const last = out[out.length - 1];
    if (last && last.weekday === r.weekday && r.s <= last.e) last.e = Math.max(last.e, r.e);
    else out.push({ ...r });
  }
  return out.map(r => ({ weekday: r.weekday, start_time: hhmm(r.s), end_time: hhmm(r.e) }));
}

/** Minutes per weekday. */
function perDay(hours) {
  const d = [0, 0, 0, 0, 0, 0, 0];
  for (const h of hours) d[h.weekday] += mins(h.end_time) - mins(h.start_time);
  return d;
}

/** Regular teachers: every day with any hours has at least 6 hours. Returns the short days (empty when fine). */
function shortDays(hours) {
  return perDay(hours).map((m, wd) => ({ weekday: wd, minutes: m })).filter(x => x.minutes > 0 && x.minutes < REGULAR_MIN);
}
function checkRegular(hours, employment) {
  if (employment !== 'Regular') return;
  if (!hours.length) throw bad('Regular teachers: add your working hours (at least 6 hours on each working day)', { field: 'Hours' });
  const s = shortDays(hours);
  if (s.length) throw bad(`Regular teachers need at least 6 hours on each working day: ${s.map(x => `${DAY[x.weekday]} has ${+(x.minutes / 60).toFixed(1)} h`).join(', ')}`, { field: 'Hours' });
}

/** Booked classes (Scheduled, from today on) of a teacher, as {weekday, s, e} in minutes. */
async function bookedClasses(db, teacherId) {
  const rows = await db.all(`SELECT scheduled_at, duration_min FROM classes WHERE teacher_id = ? AND status = 'Scheduled' AND scheduled_at >= ?`, [teacherId, `${today()}T00:00`]);
  return rows.map(c => {
    const wd = new Date(c.scheduled_at.slice(0, 10) + 'T00:00:00Z').getUTCDay();
    const s = mins(c.scheduled_at.slice(11, 16));
    return { weekday: wd, s, e: s + c.duration_min };
  });
}
const bookedIn = (booked, w) => booked.filter(c => c.weekday === w.weekday && c.s < mins(w.end_time) && mins(w.start_time) < c.e).length;

module.exports = { DAY, PERIODS, REGULAR_MIN, mins, hhmm, t12, label, tidy, perDay, shortDays, checkRegular, bookedClasses, bookedIn };
