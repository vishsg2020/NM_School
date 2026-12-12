'use strict';
// Sales team: their own students only (Dec 2026). A student is a rep's own when the rep brought the lead
// (candidates.sales_rep_id) or made one of the student's admissions (enrollments.sales_rep_id).
// One guard for every /api/students/:id, /api/enrollments/:id and /api/payments/:id request from a Sales login,
// so each route does not have to check it; lists add OWN_SQL themselves.
const { notFound } = require('./util');

/** SQL condition (aliases s = students, c = candidates; parameter @me = the rep's user id). */
const OWN_SQL = '(c.sales_rep_id = @me OR EXISTS (SELECT 1 FROM enrollments xo WHERE xo.student_id = s.id AND xo.sales_rep_id = @me))';

async function isOwnStudent(db, studentId, userId) {
  return !!(await db.get(`SELECT 1 AS x FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.id = @sid AND ${OWN_SQL}`, { sid: studentId, me: userId }));
}

const RX = /^\/api\/(students|enrollments|payments)\/(\d+)(?:\/|$)/;
function guard(db) {
  return async (req, _res, next) => {
    try {
      if (!req.user || req.user.access_role !== 'sales') return next();
      const m = RX.exec(req.path);
      if (!m) return next();
      const id = Number(m[2]);
      let sid = id;
      if (m[1] === 'enrollments') sid = (await db.get('SELECT student_id FROM enrollments WHERE id = ?', [id]) || {}).student_id;
      if (m[1] === 'payments') sid = (await db.get('SELECT e.student_id FROM payments p JOIN enrollments e ON e.id = p.enrollment_id WHERE p.id = ?', [id]) || {}).student_id;
      if (!sid || !(await isOwnStudent(db, sid, req.user.id))) throw notFound(m[1] === 'payments' ? 'Payment' : 'Student');
      next();
    } catch (e) { next(e); }
  };
}

module.exports = { OWN_SQL, isOwnStudent, guard };
