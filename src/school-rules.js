'use strict';
// Rules shared by admissions, classes and the student page: end dates with make-up classes, and missed-class charges.
const { projectDates } = require('./util');

// Missed classes that need a make-up at the end of the course (the package class was not used).
const MAKEUP_STATUSES = ['Student Absent', 'Teacher Absent'];
// Terms on the parent page: up to 2 misses without notice are free per course; each further one is chargeable.
const FREE_MISSES = 2;

/**
 * End date of the course: the weekly slot projected for the package plus one make-up per missed or moved class,
 * skipping closed holidays (skip). lost = holiday classes cancelled without make-up.
 */
function endDateFor(e, makeups = 0, skip = null, lost = 0) {
  if (!e.slot_days || !e.start_date) return null;
  return projectDates(e.start_date, e.slot_days.split(',').map(Number), Math.max(e.total_classes + makeups - lost, 0), skip).at(-1) || null;
}

/** Dates the academy is closed (holidays decided as closed). */
async function closedDates(h) {
  return new Set((await h.all(`SELECT date FROM holiday_decisions WHERE decision = 'closed'`)).map(r => r.date));
}

/** Recalculates and saves an enrollment's end date (call inside the transaction that changed its classes). */
async function refreshEndDate(t, enrollmentId) {
  const e = await t.get('SELECT id, slot_days, start_date, total_classes, end_date FROM enrollments WHERE id = ?', [enrollmentId]);
  if (!e) return null;
  const end = await plannedEndDate(t, e);
  if (end !== e.end_date) await t.run('UPDATE enrollments SET end_date = ?, updated_at = now_iso() WHERE id = ?', [end, e.id]);
  return end;
}

/**
 * Planned end date, allowing for pauses (ST-07):
 *  - still paused → no end date (it is worked out on restart);
 *  - restarted → the classes not yet completed before the restart, plus make-ups for classes missed since, projected
 *    on the weekly slot from the restart date;
 *  - never paused → the package plus one make-up per missed class, from the start date.
 */
async function plannedEndDate(t, e, { restartOn = null } = {}) {
  const pauses = await t.all('SELECT paused_from, restarted_on FROM enrollment_pauses WHERE enrollment_id = ? ORDER BY id', [e.id]);
  const last = pauses.at(-1);
  if (last && !last.restarted_on && !restartOn) return null;
  const from = restartOn || (last && last.restarted_on);
  const skip = await closedDates(t);
  // Make-ups: missed classes and classes moved for a teacher's leave. Lost: holiday classes cancelled without make-up.
  const MISSED = `(status IN ('Student Absent','Teacher Absent') OR moved_for = 'leave')`;
  if (!from) {
    const r = await t.get(`SELECT (SELECT COUNT(*) FROM classes WHERE enrollment_id = @id AND ${MISSED}) AS n,
      (SELECT COUNT(*) FROM classes WHERE enrollment_id = @id AND moved_for = 'lost') AS lost`, { id: e.id });
    return endDateFor(e, r.n, skip, r.lost);
  }
  const r = await t.get(`SELECT
      (SELECT COUNT(*) FROM classes WHERE enrollment_id = @id AND counted = 1 AND substr(scheduled_at,1,10) < @from) AS done_before,
      (SELECT COUNT(*) FROM classes WHERE enrollment_id = @id AND ${MISSED} AND substr(scheduled_at,1,10) >= @from) AS missed_after,
      (SELECT COUNT(*) FROM classes WHERE enrollment_id = @id AND moved_for = 'lost' AND substr(scheduled_at,1,10) >= @from) AS lost_after`,
  { id: e.id, from });
  return endDateFor({ ...e, start_date: from, total_classes: Math.max(e.total_classes - r.done_before, 0) }, r.missed_after, skip, r.lost_after);
}

/** Per-class rate for extra-class charges: total fee ÷ classes, whole rupees. */
const perClassRate = e => (e.total_classes ? Math.round(e.total_fee / e.total_classes) : 0);

/**
 * Missed-class summary for one enrollment.
 * classes: that enrollment's class rows; extras: its 'Extra' payments (with class_id).
 */
function missedSummary(e, classes, extras = []) {
  const absent = classes.filter(c => c.status === 'Student Absent').sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at) || a.id - b.id);
  let free = 0;
  const rows = absent.map(c => {
    let kind;
    if (c.absence_notice === 'Yes' || c.absence_notice === null || c.absence_notice === undefined) kind = c.absence_notice === 'Yes' ? 'notice' : 'unrecorded';
    else if (free < FREE_MISSES) { free++; kind = 'free'; }
    else kind = 'chargeable';
    const charge = extras.find(p => p.class_id === c.id) || null;
    return { class_id: c.id, class_code: c.class_code, scheduled_at: c.scheduled_at, kind, free_number: kind === 'free' ? free : null,
      charge: charge && { id: charge.id, amount: charge.amount, status: charge.status, date: charge.date } };
  });
  const chargeable = rows.filter(r => r.kind === 'chargeable');
  return {
    student_absent: absent.length,
    with_notice: rows.filter(r => r.kind === 'notice').length,
    without_notice: rows.filter(r => r.kind === 'free' || r.kind === 'chargeable').length,
    not_recorded: rows.filter(r => r.kind === 'unrecorded').length,
    free_allowed: FREE_MISSES, free_used: free,
    chargeable: chargeable.length,
    unbilled: chargeable.filter(r => !r.charge).map(r => r.class_id),
    teacher_absent: classes.filter(c => c.status === 'Teacher Absent').length,
    rate: perClassRate(e),
    rows,
  };
}

module.exports = { MAKEUP_STATUSES, FREE_MISSES, endDateFor, closedDates, refreshEndDate, plannedEndDate, perClassRate, missedSummary };

/**
 * When a course's last class is completed and a renewal is waiting ('Upcoming'), the finished course becomes
 * Completed and the renewal becomes Active. Runs inside the class-completion transaction.
 */
async function activateRenewal(t, prevId, user, audit) {
  const prev = await t.get('SELECT * FROM enrollments WHERE id = ? FOR UPDATE', [prevId]);
  if (!prev || prev.completed_classes < prev.total_classes) return null;
  const next = await t.get(`SELECT * FROM enrollments WHERE renewal_of = ? AND status = 'Upcoming' FOR UPDATE`, [prevId]);
  if (!next) return null;
  if (prev.status === 'Active') {
    await t.run(`UPDATE enrollments SET status = 'Completed', updated_at = now_iso() WHERE id = ?`, [prev.id]);
    await audit(t, user, 'enrollment', prev.id, 'completed', { status: prev.status }, { status: 'Completed' }, 'Last class completed; renewal started');
  }
  await t.run(`UPDATE enrollments SET status = 'Active', updated_at = now_iso() WHERE id = ?`, [next.id]);
  await audit(t, user, 'enrollment', next.id, 'started', { status: 'Upcoming' }, { status: 'Active' }, 'Previous course finished');
  return next.id;
}
module.exports.activateRenewal = activateRenewal;
