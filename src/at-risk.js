'use strict';
// At-risk students: signs worked out from the records each time (nothing to fill in).
// A student is at risk with `min_signs` or more signs, or when flagged. "Called the family" hides them for 14 days
// unless a new sign appears.
const { today, addMinutes, int } = require('./util');

const KEY = 'at_risk';
const DEFAULTS = { misses: 2, weeks: 4, fee_days: 7, paused_days: 14, min_signs: 2 };
const QUIET_DAYS = 14;
const addDays = (d, n) => addMinutes(`${d}T00:00`, n * 1440).slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);

async function settings(db) {
  const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [KEY]);
  let v = {}; try { v = r && r.value ? JSON.parse(r.value) : {}; } catch { v = {}; }
  return { ...DEFAULTS, ...v };
}
function readSettings(b) {
  return {
    misses: int(b.misses, { min: 1, max: 20, required: true, name: 'Missed classes' }),
    weeks: int(b.weeks, { min: 1, max: 26, required: true, name: 'In the last (weeks)' }),
    fee_days: int(b.fee_days, { min: 1, max: 90, required: true, name: 'Fee overdue (days)' }),
    paused_days: int(b.paused_days, { min: 1, max: 180, required: true, name: 'Paused (days)' }),
    min_signs: int(b.min_signs, { min: 1, max: 5, required: true, name: 'Signs needed' }),
  };
}

/** Every student with at least one sign: [{ student_id, student_name, course, class_mode, teacher_name, signs: [{key, text}], at_risk, hidden, ... }]. */
async function compute(db, { studentId = null } = {}) {
  const s = await settings(db); const t = today();
  const one = studentId ? 'AND s.id = @sid' : '';
  const base = `FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.archived_at IS NULL
    AND EXISTS (SELECT 1 FROM enrollments x WHERE x.student_id = s.id AND x.status IN ('Active','Paused','Upcoming')) ${one}`;
  const p = { sid: studentId, since: addDays(t, -7 * s.weeks), late: addDays(t, -s.fee_days), paused: addDays(t, -s.paused_days), fb: addDays(t, -60), t };
  const rows = await db.all(`SELECT s.id, c.student_name, s.flagged_at, s.flag_note, s.risk_checked_at, s.risk_check_note, s.risk_signs, u.name AS risk_checked_by_name,
      (SELECT COUNT(*)::int FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id WHERE e.student_id = s.id AND cl.status = 'Student Absent' AND substr(cl.scheduled_at,1,10) >= @since AND substr(cl.scheduled_at,1,10) <= @t) AS misses,
      (SELECT MIN(pm.date) FROM payments pm JOIN enrollments e ON e.id = pm.enrollment_id WHERE e.student_id = s.id AND pm.status = 'Pending' AND pm.date < @late) AS fee_since,
      (SELECT MIN(f.rating) FROM feedback f JOIN enrollments e ON e.id = f.enrollment_id WHERE e.student_id = s.id AND f.kind = 'class' AND f.rating <= 2 AND substr(f.submitted_at,1,10) >= @fb) AS low_rating,
      (SELECT MIN(f.nps) FROM feedback f JOIN enrollments e ON e.id = f.enrollment_id WHERE e.student_id = s.id AND f.kind = 'course' AND f.nps <= 6 AND substr(f.submitted_at,1,10) >= @fb) AS low_nps,
      (SELECT MIN(e.total_classes - e.completed_classes) FROM enrollments e WHERE e.student_id = s.id AND e.status = 'Active' AND e.total_classes - e.completed_classes BETWEEN 1 AND 3
         AND NOT EXISTS (SELECT 1 FROM enrollments y WHERE y.renewal_of = e.id)) AS left_n,
      (SELECT f.continue_choice FROM feedback f JOIN enrollments e ON e.id = f.enrollment_id WHERE e.student_id = s.id AND f.kind = 'course' AND f.continue_choice IN ('Maybe','No')
         AND NOT EXISTS (SELECT 1 FROM enrollments y WHERE y.renewal_of = e.id) ORDER BY f.submitted_at DESC LIMIT 1) AS cont,
      (SELECT MIN(ep.paused_from) FROM enrollments e JOIN enrollment_pauses ep ON ep.enrollment_id = e.id AND ep.restarted_on IS NULL WHERE e.student_id = s.id AND e.status = 'Paused' AND ep.paused_from <= @paused) AS paused_from,
      (SELECT e.course || ' ' || e.class_mode || '|' || tt.name FROM enrollments e JOIN teachers tt ON tt.id = e.teacher_id WHERE e.student_id = s.id AND e.status IN ('Active','Paused','Upcoming') ORDER BY e.id DESC LIMIT 1) AS course_teacher
    ${base.replace('FROM students s JOIN candidates c ON c.id = s.candidate_id', 'FROM students s JOIN candidates c ON c.id = s.candidate_id LEFT JOIN users u ON u.id = s.risk_checked_by')}`, p);
  const out = [];
  for (const r of rows) {
    const signs = [];
    if (r.misses >= s.misses) signs.push({ key: 'misses', text: `${r.misses} missed in ${s.weeks} weeks` });
    if (r.fee_since) signs.push({ key: 'fee', text: `fee ${daysBetween(r.fee_since, t)} days overdue` });
    if (r.low_rating) signs.push({ key: 'unhappy', text: `rated a class ${r.low_rating}★` });
    else if (r.low_nps !== null && r.low_nps !== undefined) signs.push({ key: 'unhappy', text: `would recommend ${r.low_nps}/10` });
    if (r.left_n) signs.push({ key: 'leaving', text: `${r.left_n} class${r.left_n === 1 ? '' : 'es'} left, not renewed` });
    else if (r.cont) signs.push({ key: 'leaving', text: r.cont === 'No' ? 'said "no" to continuing' : 'said "maybe" about continuing' });
    if (r.paused_from) signs.push({ key: 'paused', text: `paused ${daysBetween(r.paused_from, t)} days` });
    if (r.flagged_at) signs.push({ key: 'flagged', text: '⚑ flagged' + (r.flag_note ? `: ${r.flag_note}` : '') });
    if (!signs.length) continue;
    const atRisk = !!r.flagged_at || signs.filter(x => x.key !== 'flagged').length >= s.min_signs;
    const seen = new Set(String(r.risk_signs || '').split(',').filter(Boolean));
    const quiet = r.risk_checked_at && r.risk_checked_at.slice(0, 10) >= addDays(t, -QUIET_DAYS);
    const hidden = !!(quiet && signs.every(x => seen.has(x.key)));
    const [course, teacher] = String(r.course_teacher || '|').split('|');
    out.push({ student_id: r.id, student_name: r.student_name, course, teacher_name: teacher, signs, at_risk: atRisk, hidden,
      checked_at: r.risk_checked_at, check_note: r.risk_check_note, checked_by: r.risk_checked_by_name || null });
  }
  return out.sort((a, b) => b.signs.length - a.signs.length || a.student_name.localeCompare(b.student_name));
}

module.exports = { KEY, DEFAULTS, QUIET_DAYS, settings, readSettings, compute };
