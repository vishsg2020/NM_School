'use strict';
// Admissions, enrollments (fee plan, evaluation, study material, renewals, pause / restart / terminate) and the slot check.
const { audit, history } = require('../audit');
const { isUniqueViolation } = require('../db');
const { COURSES } = require('./candidates');
const { bad, notFound, forbidden, conflict, unprocessable, str, int, oneOf, isValidDate, today, idParam, projectDates, addMinutes, inr } = require('../util');
const addMonths = (d, m) => { const [y, mo, da] = d.split('-').map(Number); const t = new Date(Date.UTC(y, mo - 1 + m, 1)); const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(da, last)).padStart(2, '0')}`; };
const { isGroup, GROUP_CAP } = require('../util');
const { notify } = require('../notify');
const { PRETEST_MINUTES } = require('./candidates');
const { closedDates, refreshEndDate, plannedEndDate } = require('../school-rules');
const { endDateOf, DAY, DURATION, parseSlot, parseIdentity, readOptions, saveOptions, announceMaterial, MODES, moneySummary, parsePayment, feeMismatchMessage, ENROLL_SELECT, teacherSafe, readPlan, stageOf, MAX_INSTALMENTS, teacherOkFor, saveTeacherOk } = require('../admission-helpers');

module.exports = (app, { db, access }) => {
  const { perm } = access;
  const paymentsOf = (id, t = db) => t.all(`SELECT * FROM payments WHERE enrollment_id = ? ORDER BY inst_no NULLS LAST, id`, [id]);
  const enrollmentById = (id, t = db) => t.get(`${ENROLL_SELECT} WHERE e.id = ?`, [id]);

  // Students with a Confirmed assessment and no enrollment yet.
  app.get('/api/admissions/pending', perm('admissions'), async (_req, res) => {
    res.json(await db.all(`
      SELECT s.id AS student_id, s.student_code, s.aadhaar_last4, c.id AS candidate_id, c.lead_id, c.student_name, c.parent_name, c.age, c.location,
             r.name AS sales_rep_name, c.sales_rep_id, pr.recommended_course, pr.submitted_at, pr.recommendation,
             t.name AS pretest_teacher_name, c.address,
             c.pref_days, c.pref_time, c.wanted_mode, c.family_tz, gp.format AS plan_format, gp.teacher_id AS plan_teacher_id, gp.slot_days AS plan_days, gp.slot_time AS plan_time, pr.teacher_id AS demo_teacher_id, NULL AS first_date
      FROM students s JOIN candidates c ON c.id = s.candidate_id
      LEFT JOIN group_plans gp ON gp.id = c.group_plan_id
      JOIN pretest_results pr ON pr.candidate_id = c.id AND pr.admission_status = 'Confirmed'
      JOIN users r ON r.id = c.sales_rep_id
      JOIN teachers t ON t.id = pr.teacher_id
      WHERE NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.student_id = s.id)
      UNION ALL
      -- Direct admissions (PT-03): no demo, no Student yet; the admission creates it.
      SELECT NULL, NULL, NULL, c.id, c.lead_id, c.student_name, c.parent_name, c.age, c.location,
             r.name, c.sales_rep_id, NULL, c.target_at, 'Direct admission', NULL, c.address,
             c.pref_days, c.pref_time, c.wanted_mode, c.family_tz, gp.format, gp.teacher_id, gp.slot_days, gp.slot_time, c.pretest_teacher_id, substr(c.target_at, 1, 10)
      FROM candidates c JOIN users r ON r.id = c.sales_rep_id LEFT JOIN group_plans gp ON gp.id = c.group_plan_id
      WHERE c.onboarding = 'direct' AND c.status = 'Direct Admission'
        AND NOT EXISTS (SELECT 1 FROM students s2 JOIN enrollments e2 ON e2.student_id = s2.id WHERE s2.candidate_id = c.id)
      ORDER BY 13`));
  });

  app.post('/api/admissions', perm('admissions'), async (req, res) => {
    const b = req.body;
    const key = str(b.idempotency_key, { max: 80, name: 'Request key' });
    const replay = async () => {
      const prior = key && (await db.get('SELECT id FROM enrollments WHERE idempotency_key = ?', [key]));
      return prior ? { ...(await enrollmentById(prior.id)), payments: await paymentsOf(prior.id), replayed: true } : null;
    };
    const earlier = await replay();
    if (earlier) return res.status(200).json(earlier);

    // A Direct admission (PT-03) has no demo result and no Student yet: it is created with the admission.
    let studentId = b.student_id ? int(b.student_id, { min: 1, name: 'Student' }) : null;
    let st;
    if (studentId) {
      st = await db.get(`SELECT s.*, c.lead_id, c.sales_rep_id, c.onboarding, c.id AS cand_id, pr.admission_status FROM students s
        JOIN candidates c ON c.id = s.candidate_id LEFT JOIN pretest_results pr ON pr.candidate_id = c.id WHERE s.id = ?`, [studentId]);
      if (!st) throw notFound('Student');
    } else {
      const candId = int(b.candidate_id, { min: 1, required: true, name: 'Candidate' });
      st = await db.get(`SELECT c.lead_id, c.sales_rep_id, c.onboarding, c.id AS cand_id, c.status AS cand_status, NULL AS admission_status FROM candidates c WHERE c.id = ?`, [candId]);
      if (!st) throw notFound('Candidate');
      if (st.onboarding !== 'direct') throw bad('Only a Direct admission can be admitted without a demo result');
      if (st.cand_status === 'Cancelled') throw bad('This candidate is cancelled');
      const existing = await db.get('SELECT id FROM students WHERE candidate_id = ?', [candId]);
      if (existing) studentId = existing.id;
    }
    if (st.admission_status !== 'Confirmed' && st.onboarding !== 'direct') throw bad('Admission requires a Confirmed demo result (or a Direct admission)');

    const e = {
      student_id: studentId,
      course: oneOf(b.course, COURSES, { required: true, name: 'Course' }),
      class_mode: oneOf(b.class_mode, MODES, { required: true, name: 'Class mode' }),
      total_classes: int(b.total_classes, { min: 1, max: 1000, required: true, name: 'Total classes' }),
      teacher_id: int(b.teacher_id, { min: 1, required: true, name: 'Teaching teacher' }),
      start_date: str(b.start_date, { required: true, name: 'Start date', max: 10 }),
      total_fee: int(b.total_fee, { min: 0, max: 10_000_000, required: true, name: 'Total course fee' }),
      notes: str(b.notes, { name: 'Notes', max: 2000 }),
      ...parseSlot(b, { required: true }),
    };
    if (!isValidDate(e.start_date)) throw bad('Start date is not valid', { field: 'Start date' });
    e.end_date = await endDateOf(db, e);
    const identity = await parseIdentity(db, { ...b, aadhaar: undefined }, studentId || 0); // Aadhaar is no longer asked at admission
    const opts = readOptions(b, e.total_fee);
    if (st.onboarding === 'direct' && !(studentId && await db.get('SELECT 1 AS x FROM enrollments WHERE student_id = ?', [studentId]))) opts.evaluation = 'pending';
    const t = await db.get('SELECT * FROM teachers WHERE id = ?', [e.teacher_id]);
    if (!t) throw bad('Teaching teacher not found');
    if (!t.active) throw bad('Teaching teacher is inactive');
    if (e.class_mode === '1:1' && !t.supports_1to1) throw bad(`${t.name} is not configured for 1:1 classes`);
    if (isGroup(e.class_mode) && !t.supports_3to1) throw bad(`${t.name} is not configured for group classes (3:1 / 10:1)`);

    // One payment (optionally with the 5% full-payment discount) or 2–4 instalments; they must add up to the fee.
    const plan = readPlan(b, e.total_fee);
    e.total_fee = plan.fee; e.full_pay_discount = plan.discount;
    if (studentId && await db.get(`SELECT 1 AS x FROM enrollments WHERE student_id = ? AND status = 'Active'`, [studentId])) {
      throw conflict('This student already has an active enrollment', { code: 'ALREADY_ENROLLED' });
    }

    let id; let afterSave = null;
    try {
      id = await db.tx(async tx => {
        if (!studentId) studentId = (await tx.get('INSERT INTO students (candidate_id) VALUES (?) RETURNING id', [st.cand_id])).id;
        e.student_id = studentId;
        const r = await tx.get(`INSERT INTO enrollments (student_id, course, class_mode, total_classes, teacher_id, start_date,
          admission_date, total_fee, lead_id, sales_rep_id, notes, slot_days, slot_time, end_date, idempotency_key, created_by)
          VALUES (@student_id, @course, @class_mode, @total_classes, @teacher_id, @start_date, @admission_date, @total_fee,
          @lead_id, @sales_rep_id, @notes, @slot_days, @slot_time, @end_date, @key, @by) RETURNING id`, {
          ...e, admission_date: today(), lead_id: st.lead_id, sales_rep_id: st.sales_rep_id, key, by: req.user.id,
        });
        for (const p of plan.rows) {
          await tx.run(`INSERT INTO payments (enrollment_id, stage, amount, status, date, method, reference, inst_no, inst_of)
            VALUES (@eid, @stage, @amount, @status, @date, @method, @reference, @inst_no, @inst_of)`, { ...p, eid: r.id });
        }
        if (plan.discount) await tx.run('UPDATE enrollments SET full_pay_discount = ? WHERE id = ?', [plan.discount, r.id]);
        if (Object.keys(identity).length) {
          const sets = Object.keys(identity).map(k => `${k} = @${k}`).join(', ');
          await tx.run(`UPDATE students SET ${sets} WHERE id = @id`, { ...identity, id: studentId });
        }
        await saveOptions(tx, r.id, opts);
        const studentName = (await tx.get('SELECT student_name FROM candidates WHERE id = ?', [st.cand_id]))?.student_name;
        await saveTeacherOk(tx, r.id, teacherOkFor(t, e.slot_days, req.user), { user: req.user, teacher: t, studentName, slotDays: e.slot_days });
        if (opts.material_address) {
          await tx.run(`UPDATE candidates SET address = COALESCE(address, ?) WHERE id = ?`, [opts.material_address, st.cand_id]);
          afterSave = await announceMaterial(tx, db, req.user, r.id, opts.material_address);
        }
        if (st.onboarding === 'direct') await tx.run(`UPDATE candidates SET arranged_at = COALESCE(arranged_at, now_iso()), arranged_by = COALESCE(arranged_by, ?) WHERE id = ?`, [req.user.id, st.cand_id]);
        await audit(tx, req.user, 'enrollment', r.id, 'admitted', null, { ...e, ...identity, ...opts, plan: plan.rows });
        // The demo teacher hands over to the course teacher when they are not the same person.
        const demoT = await tx.get('SELECT pretest_teacher_id FROM candidates WHERE id = ?', [st.cand_id]);
        if (demoT) await require('../handover').open(tx, { enrollmentId: r.id, from: demoT.pretest_teacher_id, to: e.teacher_id, kind: 'demo', user: req.user });
        return r.id;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const again = await replay();
        if (again) return res.status(200).json(again);
        throw conflict('This student already has an active enrollment', { code: 'ALREADY_ENROLLED' });
      }
      throw err;
    }
    if (afterSave) await afterSave();
    // Held on Google Meet: make the course's class link now (a failure doesn't stop the admission).
    const meet = await require('../course-meet').ensureCourseMeet(db, id, { user: req.user }).then(() => null).catch(e => e.message);
    res.status(201).json({ ...(await enrollmentById(id)), payments: await paymentsOf(id), meet_error: meet });
  });

  // ---------- Evaluation class of a Direct admission (PT-03) ----------
  // The teacher records the level and the classes needed after the first class; the Manager applies it.
  app.put('/api/enrollments/:id/evaluation', perm('classes'), async (req, res) => {
    const e = await db.get('SELECT * FROM enrollments WHERE id = ?', [idParam(req.params.id)]);
    if (!e || (req.user.role === 'teacher' && e.teacher_id !== req.user.teacher_id)) throw notFound('Enrollment');
    if (!e.evaluation || e.evaluation === 'done') throw bad('This course has no evaluation waiting');
    const v = { eval_course: oneOf(req.body.course, COURSES, { required: true, name: 'Level after evaluation' }),
      eval_classes: int(req.body.classes, { min: 1, max: 1000, required: true, name: 'Classes needed' }),
      eval_notes: str(req.body.notes, { name: 'Notes', max: 1000 }) };
    await db.tx(async t => {
      await t.run(`UPDATE enrollments SET evaluation = 'submitted', eval_course = @eval_course, eval_classes = @eval_classes, eval_notes = @eval_notes,
        evaluated_by = @by, evaluated_at = now_iso(), updated_at = now_iso() WHERE id = @id`, { ...v, by: req.user.id, id: e.id });
      await audit(t, req.user, 'enrollment', e.id, 'evaluated', null, v);
      const managers = await t.all(`SELECT id FROM users WHERE role IN ('manager','admin') AND active = 1`);
      const s = await t.get(`SELECT c.student_name, st.id AS student_id FROM students st JOIN candidates c ON c.id = st.candidate_id WHERE st.id = ?`, [e.student_id]);
      await notify(t, managers.map(m => m.id), { kind: 'evaluation', title: `Evaluation done: ${s.student_name}`,
        body: `${v.eval_course}, ${v.eval_classes} classes${v.eval_notes ? ' · ' + v.eval_notes : ''}`, link: `#/student/${s.student_id}` }, req.user.id);
    });
    res.json(await enrollmentById(e.id));
  });
  app.post('/api/enrollments/:id/evaluation/apply', perm('admissions'), async (req, res) => {
    const e = await db.get('SELECT * FROM enrollments WHERE id = ?', [idParam(req.params.id)]);
    if (!e) throw notFound('Enrollment');
    if (e.evaluation !== 'submitted') throw bad('The teacher has not recorded the evaluation yet');
    const course = oneOf(req.body.course || e.eval_course, COURSES, { required: true, name: 'Course' });
    const total = int(req.body.total_classes ?? e.eval_classes, { min: 1, max: 1000, required: true, name: 'Total classes' });
    if (total < e.completed_classes) throw bad(`Total classes cannot be less than the ${e.completed_classes} already completed`);
    await db.tx(async t => {
      await t.run(`UPDATE enrollments SET course = ?, total_classes = ?, evaluation = 'done', updated_at = now_iso() WHERE id = ?`, [course, total, e.id]);
      await refreshEndDate(t, e.id);
      await audit(t, req.user, 'enrollment', e.id, 'evaluation_applied', { course: e.course, total_classes: e.total_classes }, { course, total_classes: total });
    });
    res.json(await enrollmentById(e.id));
  });

  // ---------- Study material to send (PT-03) ----------
  app.get('/api/study-material', perm('admissions'), async (req, res) => {
    const status = oneOf(req.query.status || 'Pending', ['Pending', 'Sent'], { name: 'Status' });
    res.json(await db.all(`${ENROLL_SELECT} WHERE e.material_status = ? ORDER BY e.admission_date, e.id`, [status]));
  });
  app.patch('/api/enrollments/:id/material', perm('admissions'), async (req, res) => {
    const e = await db.get('SELECT * FROM enrollments WHERE id = ?', [idParam(req.params.id)]);
    if (!e || !e.material_status) throw notFound('Study material');
    const v = { material_status: oneOf(req.body.status, ['Pending', 'Sent'], { required: true, name: 'Status' }),
      material_ref: str(req.body.reference, { name: 'Courier / tracking', max: 120 }),
      material_address: req.body.address !== undefined ? str(req.body.address, { required: true, name: 'Postal address', max: 300 }) : e.material_address };
    await db.tx(async t => {
      await t.run(`UPDATE enrollments SET material_status = @material_status, material_ref = @material_ref, material_address = @material_address,
        material_sent_at = ${v.material_status === 'Sent' ? 'now_iso()' : 'NULL'}, updated_at = now_iso() WHERE id = @id`, { ...v, id: e.id });
      await audit(t, req.user, 'enrollment', e.id, 'study_material', { material_status: e.material_status }, v);
    });
    res.json(await enrollmentById(e.id));
  });

  // ---------- Enrollments ----------
  app.get('/api/enrollments', perm('students'), async (req, res) => {
    const q = req.query; const where = []; const p = {};
    if (req.user.role === 'teacher') { where.push('e.teacher_id = @me'); p.me = req.user.teacher_id; }
    if (q.status) { where.push('e.status = @status'); p.status = q.status; }
    if (q.teacher && req.user.role === 'manager') { where.push('e.teacher_id = @tid'); p.tid = idParam(q.teacher); }
    if (q.course) { where.push('e.course = @course'); p.course = q.course; }
    if (q.mode) { where.push('e.class_mode = @mode'); p.mode = q.mode; }
    if (q.sales_rep && req.user.role === 'manager') { where.push('e.sales_rep_id = @rep'); p.rep = idParam(q.sales_rep); }
    if (q.month && /^\d{4}-\d{2}$/.test(q.month)) { where.push('substr(e.admission_date,1,7) = @month'); p.month = q.month; }
    if (q.q) { where.push('(c.student_name ILIKE @q OR c.lead_id ILIKE @q OR c.parent_name ILIKE @q)'); p.q = `%${q.q}%`; }
    let rows = await db.all(`${ENROLL_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY e.id DESC`, p);
    if (req.user.role === 'teacher') rows = rows.map(teacherSafe);
    else {
      const ids = rows.map(r => r.id);
      const pays = ids.length ? await db.all('SELECT * FROM payments WHERE enrollment_id = ANY(?::int[])', [ids]) : [];
      rows = rows.map(r => ({ ...r, money: moneySummary(r.total_fee, pays.filter(x => x.enrollment_id === r.id)) }));
    }
    res.json(rows);
  });

  app.get('/api/enrollments/:id', perm('students'), async (req, res) => {
    const e = await enrollmentById(idParam(req.params.id));
    if (!e || (req.user.role === 'teacher' && e.teacher_id !== req.user.teacher_id)) throw notFound('Enrollment');
    if (req.user.role === 'teacher') return res.json(teacherSafe(e));
    const payments = await paymentsOf(e.id);
    res.json({ ...e, payments, money: moneySummary(e.total_fee, payments), history: await history(db, 'enrollment', e.id) });
  });

  app.patch('/api/enrollments/:id', perm('admissions'), async (req, res) => {
    const before = await db.get('SELECT * FROM enrollments WHERE id = ?', [idParam(req.params.id)]);
    if (!before) throw notFound('Enrollment');
    const b = req.body; const e = { ...before };
    if (b.teacher_id !== undefined) {
      e.teacher_id = int(b.teacher_id, { min: 1, required: true, name: 'Teaching teacher' });
      const t = await db.get('SELECT * FROM teachers WHERE id = ?', [e.teacher_id]);
      if (!t || !t.active) throw bad('Teaching teacher must be active');
      if ((e.class_mode === '1:1' && !t.supports_1to1) || (isGroup(e.class_mode) && !t.supports_3to1)) throw bad(`${t.name} is not configured for ${e.class_mode}`);
    }
    if (b.total_classes !== undefined) {
      e.total_classes = int(b.total_classes, { min: 1, max: 1000, required: true, name: 'Total classes' });
      if (e.total_classes < before.completed_classes) throw bad(`Total classes cannot be less than the ${before.completed_classes} already completed`);
    }
    if (b.status !== undefined) {
      e.status = oneOf(b.status, ['Active', 'Upcoming', 'Completed', 'Paused', 'Cancelled', 'Terminated'], { required: true, name: 'Status' });
      if (e.status === 'Active' && before.status !== 'Active' &&
          (await db.get(`SELECT 1 AS x FROM enrollments WHERE student_id = ? AND status='Active' AND id <> ?`, [before.student_id, before.id])))
        throw conflict('This student already has another active enrollment');
    }
    if (b.start_date !== undefined) {
      e.start_date = str(b.start_date, { required: true, name: 'Start date', max: 10 });
      if (!isValidDate(e.start_date)) throw bad('Start date is not valid');
    }
    if (b.notes !== undefined) e.notes = str(b.notes, { name: 'Notes', max: 2000 });
    if (b.slot_days !== undefined || b.slot_time !== undefined) Object.assign(e, parseSlot({ slot_days: b.slot_days ?? before.slot_days, slot_time: b.slot_time ?? before.slot_time }, { required: false }));
    e.end_date = await endDateOf(db, e);
    await db.tx(async tx => {
      // Guarded update: completed_classes may have changed since we read it.
      const r = await tx.run(`UPDATE enrollments SET teacher_id=@teacher_id, total_classes=@total_classes, status=@status,
        start_date=@start_date, notes=@notes, slot_days=@slot_days, slot_time=@slot_time, end_date=@end_date,
        updated_at=now_iso() WHERE id=@id AND completed_classes <= @total_classes`, e);
      if (!r.rowCount) throw bad('Total classes cannot be less than the classes already completed');
      e.end_date = await refreshEndDate(tx, before.id);
      await audit(tx, req.user, 'enrollment', before.id, 'updated', before, e, str(b.reason, { max: 500 }));
      if (e.teacher_id !== before.teacher_id) await require('../handover').open(tx, { enrollmentId: before.id, from: before.teacher_id, to: e.teacher_id, kind: 'change', user: req.user });
      if (e.teacher_id !== before.teacher_id || e.slot_days !== before.slot_days) {
        const nt = await tx.get('SELECT * FROM teachers WHERE id = ?', [e.teacher_id]);
        const nm = (await tx.get('SELECT c.student_name FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.id = ?', [before.student_id]))?.student_name;
        const ok = teacherOkFor(nt, e.slot_days, req.user, before);
        if (ok.teacher_ok !== before.teacher_ok || ok.teacher_ok === 'waiting') await saveTeacherOk(tx, before.id, ok, { user: req.user, teacher: nt, studentName: nm, slotDays: e.slot_days });
      }
    });
    res.json(await enrollmentById(before.id));
  });

  // Admin: approve a Regular teacher on a short week (1-3 days). Classes can be booked from then on.
  app.post('/api/enrollments/:id/teacher-ok', perm('admissions'), async (req, res) => {
    if (req.user.access_role !== 'admin') throw forbidden('Only the Admin can approve this');
    const e = await db.get('SELECT * FROM enrollments WHERE id = ?', [idParam(req.params.id)]);
    if (!e) throw notFound('Enrollment');
    if (e.teacher_ok !== 'waiting') throw bad('Nothing is waiting for approval on this course');
    await db.tx(async tx => {
      await tx.run(`UPDATE enrollments SET teacher_ok = 'approved', teacher_ok_by = ?, teacher_ok_at = now_iso(), updated_at = now_iso() WHERE id = ?`, [req.user.id, e.id]);
      await audit(tx, req.user, 'enrollment', e.id, 'teacher_approved', { teacher_ok: 'waiting' }, { teacher_ok: 'approved', teacher_id: e.teacher_id, slot_days: e.slot_days });
      if (e.teacher_ok_asked_by) await notify(tx, [e.teacher_ok_asked_by], { kind: 'teacher_ok', title: 'Teacher approved: classes can be booked',
        body: 'The Admin approved the Regular teacher. Book the classes from the student page.', link: `#/student/${e.student_id}` }, req.user.id);
    });
    res.json(await enrollmentById(e.id));
  });

  // Changing money goes through one endpoint so the instalments always add up to the fee. A plan of 1–4 rows
  // ({ plan: [{ amount, date }] }) or the older { advance_amount, final_amount }. Paid rows keep their amounts; Pending
  // rows past the new count are removed; new rows are added a month after the one before.
  app.put('/api/enrollments/:id/fee-plan', perm('admissions'), async (req, res) => {
    const e = await db.get('SELECT * FROM enrollments WHERE id = ?', [idParam(req.params.id)]);
    if (!e) throw notFound('Enrollment');
    const b = req.body;
    const fee = int(b.total_fee, { min: 0, max: 10_000_000, required: true, name: 'Total course fee' });
    const reason = str(b.reason, { required: true, name: 'Reason for change', max: 500 });
    const current = await db.all(`SELECT * FROM payments WHERE enrollment_id = ? AND stage <> 'Extra' ORDER BY inst_no NULLS LAST, id`, [e.id]);
    let want;
    if (b.plan !== undefined) {
      if (!Array.isArray(b.plan) || b.plan.length < 1 || b.plan.length > MAX_INSTALMENTS) throw bad('Choose one payment or 2 to 4 instalments', { field: 'Payment plan' });
      want = b.plan.map((x, k) => {
        const amount = int(x && x.amount, { min: 0, max: 10_000_000, required: true, name: `Instalment ${k + 1} amount` });
        const date = x && x.date ? str(x.date, { max: 10, name: `Instalment ${k + 1} date` }) : null;
        if (date && !isValidDate(date)) throw bad(`Instalment ${k + 1}: the due date is not valid`, { field: `Instalment ${k + 1} date` });
        return { amount, date };
      });
      if (want.length > 1 && want.some(x => x.amount <= 0)) throw bad('Each instalment needs an amount', { field: 'Payment plan' });
      const sum = want.reduce((t, x) => t + x.amount, 0);
      if (sum !== fee) throw unprocessable(`${want.map(x => inr(x.amount)).join(' + ')} = ${inr(sum)}, which is ${inr(Math.abs(fee - sum))} ${sum < fee ? 'less' : 'more'} than the course fee of ${inr(fee)}. Adjust the amounts so they add up exactly.`, { code: 'FEE_MISMATCH', difference: fee - sum });
    } else {
      const adv = int(b.advance_amount, { min: 0, max: 10_000_000, required: true, name: 'Advance amount' });
      const fin = int(b.final_amount, { min: 0, max: 10_000_000, required: true, name: 'Final amount' });
      if (adv + fin !== fee) throw unprocessable(feeMismatchMessage(fee, adv, fin), { code: 'FEE_MISMATCH', difference: fee - adv - fin });
      want = fin > 0 || current.length > 1 ? [{ amount: adv }, { amount: fin }] : [{ amount: adv }];
    }
    const n = want.length;
    const label = (k, of) => (of > 1 ? `Instalment ${k + 1}` : 'The payment');
    current.forEach((p, k) => {
      if (p.status === 'Pending') return;
      if (k >= n) throw bad(`${label(k, current.length)} is already ${p.status}, so the plan can't have fewer than ${k + 1} payments`);
      if (want[k].amount !== p.amount) throw bad(`${label(k, current.length)} is already marked ${p.status} (${inr(p.amount)}); change its status to Pending first if the received amount was wrong`);
    });
    await db.tx(async tx => {
      await tx.all(`SELECT id FROM payments WHERE enrollment_id = ? AND stage <> 'Extra' FOR UPDATE`, [e.id]);
      await tx.run('UPDATE enrollments SET total_fee = ?, full_pay_discount = CASE WHEN ? > 1 THEN NULL ELSE full_pay_discount END, updated_at=now_iso() WHERE id = ?', [fee, n, e.id]);
      if (fee !== e.total_fee) await audit(tx, req.user, 'enrollment', e.id, 'fee_changed', { total_fee: e.total_fee }, { total_fee: fee }, reason);
      for (const p of current.slice(n)) {
        await tx.run('DELETE FROM payments WHERE id = ?', [p.id]);
        await audit(tx, req.user, 'payment', p.id, 'removed', { amount: p.amount, date: p.date }, null, reason);
      }
      // Stages move with the count (first 'Advance', last 'Final'): clear them first so the one-Advance/one-Final rule holds.
      await tx.run(`UPDATE payments SET stage = 'Instalment', inst_no = NULL WHERE enrollment_id = ? AND stage <> 'Extra'`, [e.id]);
      let prevDue = null;
      for (let k = 0; k < n; k++) {
        const p = current[k]; const w = want[k];
        if (p) {
          const date = p.status === 'Pending' && w.date ? w.date : p.date;
          await tx.run(`UPDATE payments SET amount = ?, date = ?, stage = ?, inst_no = ?, inst_of = ?, updated_at = now_iso() WHERE id = ?`, [w.amount, date, stageOf(k + 1, n), k + 1, n, p.id]);
          if (w.amount !== p.amount || date !== p.date) await audit(tx, req.user, 'payment', p.id, 'amount_changed', { amount: p.amount, date: p.date }, { amount: w.amount, date }, reason);
          prevDue = date;
        } else {
          const date = w.date || (prevDue ? addMonths(prevDue, 1) : addMinutes(`${today()}T00:00`, 14 * 1440).slice(0, 10));
          const x = await tx.get(`INSERT INTO payments (enrollment_id, stage, amount, status, date, inst_no, inst_of) VALUES (?, ?, ?, 'Pending', ?, ?, ?) RETURNING id`, [e.id, stageOf(k + 1, n), w.amount, date, k + 1, n]);
          await audit(tx, req.user, 'payment', x.id, 'created', null, { stage: stageOf(k + 1, n), amount: w.amount, date }, reason);
          prevDue = date;
        }
      }
    });
    const payments = await paymentsOf(e.id);
    res.json({ payments, money: moneySummary(fee, payments) });
  });

  // ---------- Renewals ----------
  /** Teacher must be active and set up for the class mode. */
  async function checkTeacher(teacherId, mode) {
    const t = await db.get('SELECT * FROM teachers WHERE id = ?', [teacherId]);
    if (!t) throw bad('Teaching teacher not found');
    if (!t.active) throw bad('Teaching teacher is inactive');
    if (mode === '1:1' && !t.supports_1to1) throw bad(`${t.name} is not configured for 1:1 classes`);
    if (isGroup(mode) && !t.supports_3to1) throw bad(`${t.name} is not configured for group classes (3:1 / 10:1)`);
  }

  // The next course for a student. Saved as 'Upcoming' while the current course still has classes left;
  // it becomes Active automatically when the current course's last class is completed.
  app.post('/api/enrollments/:id/renew', perm('admissions'), async (req, res) => {
    const b = req.body;
    const key = str(b.idempotency_key, { max: 80, name: 'Request key' });
    const replay = async () => {
      const prior = key && (await db.get('SELECT id FROM enrollments WHERE idempotency_key = ?', [key]));
      return prior ? { ...(await enrollmentById(prior.id)), payments: await paymentsOf(prior.id), replayed: true } : null;
    };
    const earlier = await replay();
    if (earlier) return res.status(200).json(earlier);
    const prev = await db.get('SELECT * FROM enrollments WHERE id = ?', [idParam(req.params.id)]);
    if (!prev) throw notFound('Enrollment');
    if (!['Active', 'Completed'].includes(prev.status)) throw bad(`This course is ${prev.status}; only an Active or Completed course can be renewed`);
    if (await db.get('SELECT 1 AS x FROM enrollments WHERE renewal_of = ?', [prev.id])) throw conflict('This course has already been renewed', { code: 'ALREADY_RENEWED' });

    const e = {
      student_id: prev.student_id,
      course: oneOf(b.course, COURSES, { required: true, name: 'Course' }),
      class_mode: oneOf(b.class_mode, MODES, { required: true, name: 'Class mode' }),
      total_classes: int(b.total_classes, { min: 1, max: 1000, required: true, name: 'Total classes' }),
      teacher_id: int(b.teacher_id, { min: 1, required: true, name: 'Teaching teacher' }),
      start_date: str(b.start_date, { required: true, name: 'Start date', max: 10 }),
      total_fee: int(b.total_fee, { min: 0, max: 10_000_000, required: true, name: 'Total course fee' }),
      notes: str(b.notes, { name: 'Notes', max: 2000 }),
      ...parseSlot(b, { required: true }),
    };
    if (!isValidDate(e.start_date)) throw bad('Start date is not valid', { field: 'Start date' });
    e.end_date = await endDateOf(db, e);
    await checkTeacher(e.teacher_id, e.class_mode);
    const baseFee = e.total_fee;
    const plan = readPlan(b, e.total_fee);
    e.total_fee = plan.fee;
    const finished = prev.status === 'Completed' || prev.completed_classes >= prev.total_classes;
    let id;
    try {
      id = await db.tx(async tx => {
        if (finished && prev.status === 'Active') {
          await tx.run(`UPDATE enrollments SET status = 'Completed', updated_at = now_iso() WHERE id = ?`, [prev.id]);
          await audit(tx, req.user, 'enrollment', prev.id, 'completed', { status: 'Active' }, { status: 'Completed' }, 'Renewed after the last class');
        }
        const r = await tx.get(`INSERT INTO enrollments (student_id, course, class_mode, total_classes, teacher_id, start_date,
          admission_date, total_fee, lead_id, sales_rep_id, notes, slot_days, slot_time, end_date, idempotency_key, created_by, status, renewal_of)
          VALUES (@student_id, @course, @class_mode, @total_classes, @teacher_id, @start_date, @admission_date, @total_fee,
          @lead_id, @sales_rep_id, @notes, @slot_days, @slot_time, @end_date, @key, @by, @status, @renewal_of) RETURNING id`, {
          ...e, admission_date: today(), lead_id: prev.lead_id, sales_rep_id: prev.sales_rep_id, key, by: req.user.id,
          status: finished ? 'Active' : 'Upcoming', renewal_of: prev.id,
        });
        for (const p of plan.rows) {
          await tx.run(`INSERT INTO payments (enrollment_id, stage, amount, status, date, method, reference, inst_no, inst_of)
            VALUES (@eid, @stage, @amount, @status, @date, @method, @reference, @inst_no, @inst_of)`, { ...p, eid: r.id });
        }
        if (plan.discount) await tx.run('UPDATE enrollments SET full_pay_discount = ? WHERE id = ?', [plan.discount, r.id]);
        const ropts = readOptions(req.body, baseFee);
        if (!ropts.platform && prev.platform) ropts.platform = prev.platform; // classes held the same way unless changed
        await saveOptions(tx, r.id, ropts);
        const rt = await tx.get('SELECT * FROM teachers WHERE id = ?', [e.teacher_id]);
        const rname = (await tx.get('SELECT c.student_name FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.id = ?', [prev.student_id]))?.student_name;
        await saveTeacherOk(tx, r.id, teacherOkFor(rt, e.slot_days, req.user), { user: req.user, teacher: rt, studentName: rname, slotDays: e.slot_days });
        await audit(tx, req.user, 'enrollment', r.id, 'renewed', null, { ...e, ...ropts, renewal_of: prev.id, plan: plan.rows });
        await audit(tx, req.user, 'enrollment', prev.id, 'renewal_added', null, { renewal_id: r.id, course: e.course });
        await require('../awards').renewalAward(tx, r.id, prev.teacher_id, req.user); // when switched on in Settings → Targets & awards
        await require('../handover').open(tx, { enrollmentId: r.id, from: prev.teacher_id, to: e.teacher_id, kind: 'renewal', user: req.user });
        return r.id;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const again = await replay();
        if (again) return res.status(200).json(again);
        throw conflict('This course has already been renewed, or the student already has another active course', { code: 'ALREADY_RENEWED' });
      }
      throw err;
    }
    // Held on Google Meet: make the course's class link now (a failure doesn't stop the admission).
    const meet = await require('../course-meet').ensureCourseMeet(db, id, { user: req.user }).then(() => null).catch(e => e.message);
    res.status(201).json({ ...(await enrollmentById(id)), payments: await paymentsOf(id), meet_error: meet });
  });

  // Start an Upcoming renewal now (e.g. the family wants to move on early). The current course is marked Completed.
  app.post('/api/enrollments/:id/start', perm('admissions'), async (req, res) => {
    const e = await db.get('SELECT * FROM enrollments WHERE id = ?', [idParam(req.params.id)]);
    if (!e) throw notFound('Enrollment');
    if (e.status !== 'Upcoming') throw bad('Only an Upcoming course can be started');
    const reason = str(req.body?.reason, { name: 'Reason', max: 500 });
    await db.tx(async tx => {
      const prev = e.renewal_of ? await tx.get('SELECT * FROM enrollments WHERE id = ? FOR UPDATE', [e.renewal_of]) : null;
      if (prev && prev.status === 'Active') {
        await tx.run(`UPDATE enrollments SET status = 'Completed', updated_at = now_iso() WHERE id = ?`, [prev.id]);
        await audit(tx, req.user, 'enrollment', prev.id, 'completed', { status: 'Active' }, { status: 'Completed' }, reason || 'Next course started early');
      }
      await tx.run(`UPDATE enrollments SET status = 'Active', updated_at = now_iso() WHERE id = ?`, [e.id]);
      await audit(tx, req.user, 'enrollment', e.id, 'started', { status: 'Upcoming' }, { status: 'Active' }, reason);
    });
    res.json(await enrollmentById(e.id));
  });

  // ---------- ST-07: pause, restart, terminate a course (Manager) ----------
  // Scheduled classes that have not happened yet are removed from the pause / after the last day (none are used up).
  const futureClasses = (t, id, fromDate, inclusive = true) => t.all(`SELECT id, class_code, scheduled_at FROM classes
    WHERE enrollment_id = ? AND status = 'Scheduled' AND counted = 0 AND substr(scheduled_at,1,10) ${inclusive ? '>=' : '>'} ? ORDER BY scheduled_at`, [id, fromDate]);
  const loadForUpdate = async (t, id) => {
    const e = await t.get('SELECT * FROM enrollments WHERE id = ? FOR UPDATE', [id]);
    if (!e) throw notFound('Enrollment');
    return e;
  };
  const dateParam = (v, name) => { const d = str(v, { required: true, name, max: 10 }); if (!isValidDate(d)) throw bad(`${name} is not valid`, { field: name }); return d; };
  const previewOnly = req => req.query.preview === '1';
  class Preview extends Error { constructor(data) { super('preview'); this.data = data; } }
  const run = async (req, res, fn) => {
    try { res.json(await db.tx(t => fn(t, previewOnly(req)))); } catch (e) { if (e instanceof Preview) res.json({ preview: true, ...e.data }); else throw e; }
  };

  app.post('/api/enrollments/:id/pause', perm('students', { manager: true }), (req, res) => run(req, res, async (t, preview) => {
    const e = await loadForUpdate(t, idParam(req.params.id));
    if (e.status !== 'Active') throw bad(`This course is ${e.status}; only an Active course can be paused`);
    const from = dateParam(req.body.from, 'Pause from');
    if (from < e.start_date) throw bad('The pause cannot start before the course starts', { field: 'Pause from' });
    const remove = await futureClasses(t, e.id, from);
    if (preview) throw new Preview({ classes_removed: remove.length, first: remove[0]?.scheduled_at || null });
    const reason = str(req.body.reason, { required: true, name: 'Reason', max: 500 });
    if (remove.length) await t.run('DELETE FROM classes WHERE id = ANY(?::int[])', [remove.map(c => c.id)]);
    await t.run('INSERT INTO enrollment_pauses (enrollment_id, paused_from, reason, paused_by) VALUES (?, ?, ?, ?)', [e.id, from, reason, req.user.id]);
    await t.run(`UPDATE enrollments SET status = 'Paused', updated_at = now_iso() WHERE id = ?`, [e.id]);
    await refreshEndDate(t, e.id);
    await audit(t, req.user, 'enrollment', e.id, 'paused', { status: e.status, end_date: e.end_date },
      { status: 'Paused', paused_from: from, classes_removed: remove.map(c => c.class_code) }, reason);
    return { ...(await enrollmentById(e.id, t)), classes_removed: remove.length };
  }));

  app.post('/api/enrollments/:id/restart', perm('students', { manager: true }), (req, res) => run(req, res, async (t, preview) => {
    const e = await loadForUpdate(t, idParam(req.params.id));
    if (e.status !== 'Paused') throw bad(`This course is ${e.status}; only a Paused course can be restarted`);
    const pause = await t.get('SELECT * FROM enrollment_pauses WHERE enrollment_id = ? AND restarted_on IS NULL', [e.id]);
    const on = dateParam(req.body.on, 'Restart on');
    if (pause && on < pause.paused_from) throw bad('The restart date is before the pause started', { field: 'Restart on' });
    const slot = req.body.slot_days !== undefined || req.body.slot_time !== undefined ? parseSlot(req.body, { required: true }) : { slot_days: e.slot_days, slot_time: e.slot_time };
    const next = { ...e, ...slot };
    const end = await plannedEndDate(t, next, { restartOn: on });
    const left = e.total_classes - e.completed_classes;
    if (preview) throw new Preview({ classes_left: left, end_date: end, previous_end_date: e.end_date });
    const other = await t.get(`SELECT id FROM enrollments WHERE student_id = ? AND status = 'Active' AND id <> ?`, [e.student_id, e.id]);
    if (other) throw conflict('This student already has another active course. Finish or pause that one first.');
    if (pause) await t.run('UPDATE enrollment_pauses SET restarted_on = ?, restarted_by = ? WHERE id = ?', [on, req.user.id, pause.id]);
    await t.run(`UPDATE enrollments SET status = 'Active', slot_days = @slot_days, slot_time = @slot_time, updated_at = now_iso() WHERE id = @id`, { ...slot, id: e.id });
    const newEnd = await refreshEndDate(t, e.id);
    await audit(t, req.user, 'enrollment', e.id, 'restarted', { status: 'Paused', end_date: e.end_date, slot_days: e.slot_days, slot_time: e.slot_time },
      { status: 'Active', restarted_on: on, end_date: newEnd, ...slot }, str(req.body.reason, { max: 500 }));
    return enrollmentById(e.id, t);
  }));

  app.post('/api/enrollments/:id/terminate', perm('students', { manager: true }), (req, res) => run(req, res, async (t, preview) => {
    const e = await loadForUpdate(t, idParam(req.params.id));
    if (!['Active', 'Paused', 'Upcoming'].includes(e.status)) throw bad(`This course is ${e.status}; only an Active, Paused or Upcoming course can be terminated`);
    const last = dateParam(req.body.last_day, 'Last day');
    const remove = await futureClasses(t, e.id, last, false);
    const pending = await t.all(`SELECT id, stage, amount, date FROM payments WHERE enrollment_id = ? AND status = 'Pending' ORDER BY id`, [e.id]);
    if (preview) throw new Preview({ classes_removed: remove.length, pending: pending.map(p => ({ stage: p.stage, amount: p.amount })) });
    const reason = str(req.body.reason, { required: true, name: 'Reason', max: 500 });
    if (remove.length) await t.run('DELETE FROM classes WHERE id = ANY(?::int[])', [remove.map(c => c.id)]);
    await t.run('UPDATE enrollment_pauses SET restarted_on = ? WHERE enrollment_id = ? AND restarted_on IS NULL AND paused_from <= ?', [last, e.id, last]);
    await t.run(`UPDATE enrollments SET status = 'Terminated', terminated_on = ?, termination_reason = ?, end_date = ?, updated_at = now_iso() WHERE id = ?`, [last, reason, last, e.id]);
    await audit(t, req.user, 'enrollment', e.id, 'terminated', { status: e.status, end_date: e.end_date },
      { status: 'Terminated', last_day: last, classes_removed: remove.map(c => c.class_code), pending_fees: pending.length }, reason);
    return { ...(await enrollmentById(e.id, t)), classes_removed: remove.length };
  }));

  // Pending fee of a terminated course: the Manager can waive it (no longer pending or outstanding).
  app.post('/api/admissions/slot-check', perm('admissions'), async (req, res) => {
    const b = req.body;
    const teacherId = int(b.teacher_id, { min: 1, required: true, name: 'Teaching teacher' });
    const mode = oneOf(b.class_mode || '1:1', MODES, { name: 'Class mode' });
    const slot = parseSlot(b, { required: true });
    const start = str(b.start_date, { required: true, name: 'Start date', max: 10 });
    if (!isValidDate(start)) throw bad('Start date is not valid');
    const total = int(b.total_classes, { min: 1, max: 1000, required: true, name: 'Total classes' });
    const excludeEnrollment = b.enrollment_id ? idParam(b.enrollment_id) : 0;
    const teacher = await db.get('SELECT id, name FROM teachers WHERE id = ?', [teacherId]);
    if (!teacher) throw notFound('Teacher');
    const days = slot.slot_days.split(',').map(Number);
    const dates = projectDates(start, days, total, await closedDates(db));
    const end = dates.at(-1);
    const minutes = DURATION[mode];
    const st = slot.slot_time; const et = addMinutes(`2000-01-01T${st}`, minutes).slice(11);
    const overlap = (a1, a2, b1, b2) => a1 < b2 && b1 < a2;
    const warnings = []; const info = [];

    // 1. Other active students with the same teacher in an overlapping weekly slot.
    const others = await db.all(`SELECT e.id, e.class_mode, e.slot_days, e.slot_time, e.start_date, e.end_date, c.student_name
      FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
      WHERE e.teacher_id = ? AND e.status = 'Active' AND e.slot_days IS NOT NULL AND e.id <> ?`, [teacherId, excludeEnrollment]);
    const group = [];
    for (const o of others) {
      const od = o.slot_days.split(',').map(Number).filter(d => days.includes(d));
      const oet = addMinutes(`2000-01-01T${o.slot_time}`, DURATION[o.class_mode]).slice(11);
      if (!od.length || !overlap(st, et, o.slot_time, oet) || (o.end_date && o.end_date < start) || o.start_date > end) continue;
      if (isGroup(mode) && o.class_mode === mode && o.slot_time === st) { group.push(o); continue; }
      warnings.push(`${teacher.name} already teaches ${o.student_name} on ${od.map(d => DAY[d]).join('/')} at ${o.slot_time} (${o.class_mode})`);
    }
    if (group.length >= GROUP_CAP[mode]) warnings.push(`The ${mode} group at ${st} already has ${group.length} students (${group.map(g => g.student_name).join(', ')})`);
    else if (group.length) info.push(`Joins the ${mode} group with ${group.map(g => g.student_name).join(', ')} (${group.length + 1}/${GROUP_CAP[mode]})`);

    // 2. Booked classes and pre-tests on the projected dates.
    if (dates.length) {
      const booked = await db.all(`SELECT cl.scheduled_at, cl.duration_min, cl.format, c.student_name, e.id AS enrollment_id
        FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
        WHERE cl.teacher_id = ? AND substr(cl.scheduled_at,1,10) = ANY(?::text[]) AND cl.status NOT IN ('Cancelled','Rescheduled') AND e.id <> ?`,
      [teacherId, dates, excludeEnrollment]);
      const clash = booked.filter(c => overlap(st, et, c.scheduled_at.slice(11), addMinutes(c.scheduled_at, c.duration_min).slice(11))
        && !(isGroup(mode) && c.format === mode && c.scheduled_at.slice(11) === st && group.some(g => g.id === c.enrollment_id)));
      if (clash.length) warnings.push(`${clash.length} booked class${clash.length === 1 ? '' : 'es'} at that time, first: ${clash[0].student_name} on ${clash[0].scheduled_at.slice(0, 10)}`);
      const pre = await db.all(`SELECT pretest_at, student_name FROM candidates WHERE pretest_teacher_id = ? AND substr(pretest_at,1,10) = ANY(?::text[]) AND status <> 'Cancelled'`, [teacherId, dates]);
      const pclash = pre.filter(p => overlap(st, et, p.pretest_at.slice(11), addMinutes(p.pretest_at, PRETEST_MINUTES).slice(11)));
      if (pclash.length) warnings.push(`${pclash.length} pre-test${pclash.length === 1 ? '' : 's'} at that time, first: ${pclash[0].student_name} on ${pclash[0].pretest_at.slice(0, 10)}`);
    }
    // 3. Working hours.
    const hours = await db.all('SELECT weekday, start_time, end_time FROM teacher_hours WHERE teacher_id = ?', [teacherId]);
    const outside = days.filter(d => !hours.some(h => h.weekday === d && h.start_time <= st && et <= h.end_time));
    if (outside.length) warnings.push(`${outside.map(d => DAY[d]).join('/')} ${st}–${et} is outside ${teacher.name}'s working hours`);

    res.json({ teacher: teacher.name, end_date: end || null, classes: dates.length, warnings, info });
  });
};

module.exports.moneySummary = moneySummary;
