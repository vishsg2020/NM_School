'use strict';
// Students: list (filters incl. at risk), profile, identity details, course Meet link.
const { audit } = require('../audit');
const { bad, notFound, int, isValidDate, idParam, bool } = require('../util');
const { missedSummary } = require('../school-rules');
const RISK = require('../at-risk');
const { STUDENT_SORTS, parseIdentity, MODES, moneySummary, ENROLL_SELECT, teacherSafe } = require('../admission-helpers');

module.exports = (app, { db, access }) => {
  const { perm, requireAdmin: admin } = access;
  const paymentsOf = (id, t = db) => t.all(`SELECT * FROM payments WHERE enrollment_id = ? ORDER BY inst_no NULLS LAST, id`, [id]);

  // ---------- Students ----------
  app.get('/api/students', perm('students'), async (req, res) => {
    const q = req.query; const where = []; const p = {};
    if (req.user.role === 'teacher') { where.push('EXISTS (SELECT 1 FROM enrollments x WHERE x.student_id = s.id AND x.teacher_id = @me)'); p.me = req.user.teacher_id; }
    if (req.user.access_role === 'sales') { where.push(require('../sales-scope').OWN_SQL); p.me = req.user.id; } // Sales: their own students
    // Removed (archived) students are hidden unless asked for (PT-03).
    if (q.status === 'archived') where.push('s.archived_at IS NOT NULL'); else where.push('s.archived_at IS NULL');
    if (q.status === 'flagged') where.push('s.flagged_at IS NOT NULL');
    if (q.status === 'events') where.push("s.events_optin = 'yes'"); // asked to hear about events and workshops
    let risk = null; // At risk: 2+ signs or flagged (Manager only); the signs go back with each row.
    if (q.status === 'risk' && req.user.role === 'manager') {
      risk = new Map((await RISK.compute(db)).filter(x => x.at_risk).map(x => [x.student_id, x]));
      where.push(risk.size ? `s.id IN (${[...risk.keys()].map(Number).join(',')})` : 'false');
    }
    if (q.q) { where.push('(c.student_name ILIKE @q OR c.parent_name ILIKE @q OR c.lead_id ILIKE @q OR s.student_code ILIKE @q)'); p.q = `%${q.q}%`; }
    if (q.status === 'awaiting') where.push('NOT EXISTS (SELECT 1 FROM enrollments x WHERE x.student_id = s.id)');
    if (q.status === 'unregistered') where.push(`s.registered_at IS NULL AND EXISTS (SELECT 1 FROM enrollments x WHERE x.student_id = s.id AND x.status IN ('Active','Upcoming','Paused'))`); // family hasn't registered yet
    if (q.status === 'enrolled') where.push('EXISTS (SELECT 1 FROM enrollments x WHERE x.student_id = s.id)');
    if (q.admitted && /^\d{4}-\d{2}$/.test(q.admitted)) { where.push('EXISTS (SELECT 1 FROM enrollments x WHERE x.student_id = s.id AND x.renewal_of IS NULL AND substr(x.admission_date,1,7) = @adm)'); p.adm = q.admitted; }
    // Finishing soon: an Active course with 3 or fewer classes left and no renewal saved yet.
    if (q.status === 'finishing') where.push(`EXISTS (SELECT 1 FROM enrollments x WHERE x.student_id = s.id AND x.status = 'Active' AND x.total_classes - x.completed_classes <= 3
      AND NOT EXISTS (SELECT 1 FROM enrollments y WHERE y.renewal_of = x.id))`);
    if (q.status === 'renewed') where.push('EXISTS (SELECT 1 FROM enrollments x WHERE x.student_id = s.id AND x.renewal_of IS NOT NULL)');
    if (q.renewed && /^\d{4}-\d{2}$/.test(q.renewed)) { where.push('EXISTS (SELECT 1 FROM enrollments x WHERE x.student_id = s.id AND x.renewal_of IS NOT NULL AND substr(x.admission_date,1,7) = @ren)'); p.ren = q.renewed; }
    if (q.status === 'active') where.push(`EXISTS (SELECT 1 FROM enrollments x WHERE x.student_id = s.id AND x.status='Active')`);
    // Links from the dashboard charts: students with an admission in these dates / for this teacher, rep or format.
    const ex = [];
    if (q.admitted_from && isValidDate(q.admitted_from)) { ex.push('x.admission_date >= @af'); p.af = q.admitted_from; }
    if (q.admitted_from || q.admitted_to) ex.push('x.renewal_of IS NULL'); // renewals are counted separately from admissions
    if (q.admitted_to && isValidDate(q.admitted_to)) { ex.push('x.admission_date <= @at'); p.at = q.admitted_to; }
    if (q.teacher && req.user.role === 'manager') { ex.push('x.teacher_id = @xt'); p.xt = idParam(q.teacher); }
    if (q.sales_rep && req.user.role === 'manager') { ex.push('x.sales_rep_id = @xr'); p.xr = idParam(q.sales_rep); }
    if (MODES.includes(q.format)) { ex.push('x.class_mode = @xf'); p.xf = q.format; }
    if (ex.length) where.push(`EXISTS (SELECT 1 FROM enrollments x WHERE x.student_id = s.id AND ${ex.join(' AND ')})`);
    const rows = await db.all(`
      SELECT s.id, s.student_code, s.created_at, s.flagged_at, s.flag_note, s.archived_at, c.id AS candidate_id, c.lead_id, c.student_name, c.parent_name, c.age, c.location,
             ${req.user.role === 'manager' ? 'c.phone,' : ''} r.name AS sales_rep_name,
             e.id AS enrollment_id, e.course, e.class_mode, e.status AS enrollment_status, t.name AS teacher_name,
             e.total_classes, e.completed_classes, (e.total_classes - e.completed_classes) AS remaining_classes,
             e.admission_date, e.end_date, e.next_level, e.id AS enrollment_id_current, e.graduated_at,
             (SELECT y.id FROM enrollments y WHERE y.renewal_of = e.id) AS renewal_id
      FROM students s JOIN candidates c ON c.id = s.candidate_id JOIN users r ON r.id = c.sales_rep_id
      LEFT JOIN enrollments e ON e.id = (SELECT x.id FROM enrollments x WHERE x.student_id = s.id ORDER BY (x.status='Active') DESC, x.id DESC LIMIT 1)
      LEFT JOIN teachers t ON t.id = e.teacher_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${STUDENT_SORTS[q.sort] || STUDENT_SORTS.newest}`, p);
    // Ready to graduate: an active course with every class done, or past its end date.
    const { isReady } = require('./graduation');
    for (const r of rows) r.ready_to_graduate = r.enrollment_status === 'Active' && !r.graduated_at && isReady(r);
    if (risk) for (const r of rows) { const x = risk.get(r.id); Object.assign(r, { risk_signs: x.signs, risk_checked_at: x.checked_at, risk_check_note: x.check_note, risk_checked_by: x.checked_by }); }
    res.json(rows);
  });

  app.get('/api/students/:id', perm('students'), async (req, res) => {
    const s = await db.get(`SELECT c.*, c.id AS candidate_id, s.id AS id, s.student_code, s.aadhaar_last4, s.created_at AS student_created_at, r.name AS sales_rep_name,
        s.flagged_at, s.flag_note, fu.name AS flagged_by_name, s.archived_at, s.archive_reason, au.name AS archived_by_name, (s.monitor_token IS NOT NULL) AS has_monitor_link
      FROM students s JOIN candidates c ON c.id = s.candidate_id JOIN users r ON r.id = c.sales_rep_id
      LEFT JOIN users fu ON fu.id = s.flagged_by LEFT JOIN users au ON au.id = s.archived_by WHERE s.id = ?`, [idParam(req.params.id)]);
    if (!s) throw notFound('Student');
    let enrollments = await db.all(`${ENROLL_SELECT} WHERE e.student_id = ? ORDER BY e.id DESC`, [s.id]);
    if (req.user.role === 'teacher') {
      enrollments = enrollments.filter(e => e.teacher_id === req.user.teacher_id);
      if (!enrollments.length) throw notFound('Student');
      enrollments = enrollments.map(teacherSafe);
      for (const k of ['flagged_at', 'flag_note', 'flagged_by_name', 'archive_reason', 'archived_by_name', 'has_monitor_link', 'address']) delete s[k];
      delete s.phone; delete s.phone_norm; delete s.student_phone; delete s.aadhaar_last4;
    } else {
      for (const e of enrollments) { e.payments = await paymentsOf(e.id); e.money = moneySummary(e.total_fee, e.payments); }
    }
    const pauses = enrollments.length ? await db.all('SELECT * FROM enrollment_pauses WHERE enrollment_id = ANY(?::int[]) ORDER BY id', [enrollments.map(e => e.id)]) : [];
    for (const e of enrollments) { e.pauses = pauses.filter(p => p.enrollment_id === e.id).map(({ paused_by, restarted_by, ...p }) => p); e.pause = e.pauses.find(p => !p.restarted_on) || null; }
    const allClasses = enrollments.length ? await db.all(`SELECT id, class_code, enrollment_id, scheduled_at, status, absence_notice FROM classes WHERE enrollment_id = ANY(?::int[])`, [enrollments.map(e => e.id)]) : [];
    for (const e of enrollments) {
      const m = missedSummary(e.total_fee !== undefined ? e : { ...e, total_fee: 0 }, allClasses.filter(c => c.enrollment_id === e.id), (e.payments || []).filter(p => p.stage === 'Extra'));
      if (req.user.role === 'teacher') { delete m.rate; m.rows.forEach(r => { delete r.charge; }); }
      e.missed = m;
    }
    delete s.idempotency_key;
    const result = await db.get(`SELECT pr.*, t.name AS teacher_name FROM pretest_results pr JOIN teachers t ON t.id = pr.teacher_id WHERE candidate_id = ?`, [s.candidate_id]);
    const ids = enrollments.map(e => e.id);
    const classes = ids.length ? await db.all(`SELECT cl.*, t.name AS teacher_name FROM classes cl JOIN teachers t ON t.id = cl.teacher_id
      WHERE cl.enrollment_id = ANY(?::int[]) ORDER BY cl.scheduled_at DESC LIMIT 200`, [ids]) : [];
    const files = await db.all(`SELECT id, kind FROM pretest_files WHERE candidate_id = ? AND kind IN ('student_photo','id_proof') ORDER BY id DESC`, [s.candidate_id]);
    s.photo_file_id = files.find(f => f.kind === 'student_photo')?.id ?? null;
    s.device_check = await require('./device-check').forCandidate(db, s.candidate_id);
    if (s.device_check && req.user.role !== 'manager') delete s.device_check.token;
    // Well-wisher: the labels for the Admin and Manager; for the teacher only whether a "Happy family" note is in.
    const ww = await db.get('SELECT labels FROM well_wishers WHERE student_id = ?', [s.id]);
    if (req.user.role === 'manager') s.well_wisher = ww ? { labels: ww.labels.split(',').filter(Boolean) } : null;
    if (req.user.role === 'teacher') s.happy_family = ww ? 'yes' : (await db.get(`SELECT 1 AS x FROM well_wisher_suggestions WHERE student_id = ? AND status = 'Waiting'`, [s.id])) ? 'sent' : null;
    s.id_proof_file_id = req.user.role === 'manager' ? (files.find(f => f.kind === 'id_proof')?.id ?? null) : null;
    await require('../billing').issueReceipts(db, {}).catch(() => {});
    const rzp = require('../razorpay'); const live = (await require('../billing').liveState(db)).live;
    const pay_links = req.user.role === 'manager' && rzp.configured() && (live || req.user.access_role === 'admin');
    if (req.user.role === 'manager') { // receipt numbers may have just been issued
      for (const e of enrollments) if (e.payments) for (const p of e.payments) if (p.status === 'Paid' && !p.receipt_no) p.receipt_no = (await db.get('SELECT receipt_no FROM payments WHERE id = ?', [p.id]) || {}).receipt_no;
    }
    if (pay_links) { // the open payment link under each pending fee (made once, shown until paid or expired)
      const pend = enrollments.flatMap(e => (e.payments || []).filter(p => p.status === 'Pending').map(p => p.id));
      const links = await require('../paylinks').openLinks(db, pend);
      for (const e of enrollments) for (const p of e.payments || []) if (links[p.id]) p.link = links[p.id];
    }
    if (req.user.role !== 'teacher') { // a fee change waiting for the Admin pauses Send link to pay for that fee
      for (const e of enrollments) for (const p of e.payments || []) {
        if (p.status === 'Pending') p.fee_request_id = (await require('./fee-requests').waitingFor(db, p.id) || {}).id || null;
      }
    }
    const rs = await require('../reminders').schedule(db).catch(() => null);
    res.json({ ...s, result, enrollments, classes, pay_links, pay_live: live, fee_reminder: rs && rs.enabled ? { before: rs.before, email: rs.email } : null });
  });

  // Manager edits the student's ID / Aadhaar later (photos use the file upload).
  app.patch('/api/students/:id', perm('students', { manager: true }), async (req, res) => {
    const st = await db.get('SELECT * FROM students WHERE id = ?', [idParam(req.params.id)]);
    if (!st) throw notFound('Student');
    const identity = await parseIdentity(db, req.body, st.id);
    if (Object.keys(identity).length) {
      await db.tx(async tx => {
        await tx.run(`UPDATE students SET ${Object.keys(identity).map(k => `${k} = @${k}`).join(', ')} WHERE id = @id`, { ...identity, id: st.id });
        await audit(tx, req.user, 'student', st.id, 'updated', { student_code: st.student_code, aadhaar_last4: st.aadhaar_last4 }, identity);
      });
    }
    res.json(await db.get('SELECT id, student_code, aadhaar_last4 FROM students WHERE id = ?', [st.id]));
  });

  // Warn (never block) when the teacher already has something in the preferred weekly slot.
  // Class link for regular classes (Google Meet). renew: a new link for the course (and its group).
  app.post('/api/enrollments/:id/meet', perm('students', { level: 'edit', manager: true }), async (req, res) => {
    const id = idParam(req.params.id);
    try { res.json(await require('../course-meet').ensureCourseMeet(db, id, { renew: bool(req.body.renew), user: req.user })); }
    catch (e) { throw bad(e.message); }
  });
};
