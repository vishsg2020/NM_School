'use strict';
// Teacher handover (see db/migrations/0037): opened when a student's teacher changes; Start class stays locked for the
// new teacher until the old teacher has handed over and the new teacher has received it (or the Manager unlocks it).
const { audit } = require('./audit');
const { notify } = require('./notify');
const { teacherUser } = require('./awards');

const OPEN = ['note', 'receipt'];

const managers = db => db.all(`SELECT id FROM users WHERE role IN ('admin', 'manager') AND active = 1`).then(r => r.map(x => x.id));
const nameOf = async (db, teacherId) => (await db.get('SELECT name FROM teachers WHERE id = ?', [teacherId]) || {}).name || 'the teacher';

/** Who the handover is about: the student's name and page. */
async function about(db, enrollmentId) {
  return db.get(`SELECT e.id, e.course, e.class_mode, s.id AS student_id, c.student_name FROM enrollments e JOIN students s ON s.id = e.student_id
    JOIN candidates c ON c.id = s.candidate_id WHERE e.id = ?`, [enrollmentId]);
}

/**
 * Opens a handover from one teacher to another for a course (nothing when they are the same or one is missing).
 * An open handover for the same course is replaced. Inside the caller's transaction.
 */
async function open(t, { enrollmentId, from, to, kind, user }) {
  if (!from || !to || Number(from) === Number(to)) return null;
  const prev = await t.get(`SELECT id FROM teacher_handovers WHERE enrollment_id = ? AND status IN ('note', 'receipt')`, [enrollmentId]);
  if (prev) await t.run(`UPDATE teacher_handovers SET status = 'replaced' WHERE id = ?`, [prev.id]);
  const h = await t.get(`INSERT INTO teacher_handovers (enrollment_id, kind, from_teacher_id, to_teacher_id, created_by) VALUES (?, ?, ?, ?, ?) RETURNING id`,
    [enrollmentId, kind, from, to, user ? user.id : null]);
  await audit(t, user, 'enrollment', enrollmentId, 'handover_opened', null, { handover_id: h.id, kind, from_teacher_id: from, to_teacher_id: to });
  const a = await about(t, enrollmentId); const first = String(a.student_name).split(' ')[0];
  const toName = await nameOf(t, to);
  await notify(t, [await teacherUser(t, from)], { kind: 'handover', title: `Hand over ${first} to ${toName}`,
    body: `${toName} is taking ${a.student_name}'s ${a.course} classes. Write a short handover note so ${toName} can start.`, link: '#/today' }, user && user.id);
  return h.id;
}

/** The open handover that locks Start class for this teacher on this course, or null. */
async function lockFor(db, enrollmentId, teacherId) {
  return db.get(`SELECT h.*, f.name AS from_name FROM teacher_handovers h JOIN teachers f ON f.id = h.from_teacher_id
    WHERE h.enrollment_id = ? AND h.to_teacher_id = ? AND h.status IN ('note', 'receipt')`, [enrollmentId, teacherId]);
}

/** The day before the new teacher's first class: remind whoever still has to act (once). Run by the 15-minute job. */
async function remindDue(db, nowIst) {
  const until = new Date(Date.parse(`${nowIst}:00+05:30`) + 24 * 3600e3 + 330 * 60000).toISOString().slice(0, 16);
  const rows = await db.all(`SELECT h.*, MIN(cl.scheduled_at) AS first_at FROM teacher_handovers h
      JOIN classes cl ON cl.enrollment_id = h.enrollment_id AND cl.teacher_id = h.to_teacher_id AND cl.status = 'Scheduled' AND cl.scheduled_at >= ?
    WHERE h.status IN ('note', 'receipt') AND h.auto_reminded = 0 GROUP BY h.id HAVING MIN(cl.scheduled_at) <= ?`, [nowIst, until]);
  let n = 0;
  for (const h of rows) {
    await db.tx(async t => {
      await t.run('UPDATE teacher_handovers SET auto_reminded = 1, reminded_at = now_iso() WHERE id = ?', [h.id]);
      n += await remind(t, h, null);
    });
  }
  return n;
}

/** A reminder to whoever has to act next (and the Managers, for the automatic one). */
async function remind(t, h, user) {
  const a = await about(t, h.enrollment_id); const first = String(a.student_name).split(' ')[0];
  const fromName = await nameOf(t, h.from_teacher_id); const toName = await nameOf(t, h.to_teacher_id);
  const first_at = (await t.get(`SELECT MIN(scheduled_at) AS at FROM classes WHERE enrollment_id = ? AND teacher_id = ? AND status = 'Scheduled'`, [h.enrollment_id, h.to_teacher_id]) || {}).at;
  const when = first_at ? ` First class ${first_at.slice(0, 10)} ${first_at.slice(11, 16)} IST.` : '';
  let sent = 0;
  if (h.status === 'note') {
    sent += await notify(t, [await teacherUser(t, h.from_teacher_id)], { kind: 'handover', title: `Reminder: hand over ${first} to ${toName}`,
      body: `${toName} can't start ${first}'s class until you hand over.${when}`, link: '#/today' }, user && user.id);
  } else {
    sent += await notify(t, [await teacherUser(t, h.to_teacher_id)], { kind: 'handover', title: `Reminder: read ${fromName}'s handover for ${first}`,
      body: `Tap Received before ${first}'s first class.${when}`, link: '#/today' }, user && user.id);
  }
  if (!user) {
    sent += await notify(t, await managers(t), { kind: 'handover', title: `Handover not finished: ${a.student_name}`,
      body: `${fromName} → ${toName}: ${h.status === 'note' ? 'not handed over yet' : 'not received yet'}.${when}`, link: `#/student/${a.student_id}` }, null);
  }
  return sent;
}

module.exports = { OPEN, open, lockFor, remind, remindDue, about, managers, nameOf };
