'use strict';
const { audit, history } = require('../audit');
const { isUniqueViolation } = require('../db');
const { COURSES } = require('./candidates');
const {
  bad, notFound, conflict, unprocessable, str, int, oneOf, isValidDate, isValidTime, today, inr, idParam,
  projectDates, isValidAadhaar, addMinutes, weekdayOf, bool,
} = require('../util');
const { isGroup, GROUP_CAP } = require('../util');
const { notify } = require('../notify');
const { emailHooks } = require('../email');
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const { PRETEST_MINUTES } = require('./candidates');
const { endDateFor, closedDates, refreshEndDate, plannedEndDate, missedSummary } = require('../school-rules');
const RISK = require('../at-risk');

// Student list sort options (ST-01). Newest admission first by default.
const STUDENT_SORTS = {
  newest: 'COALESCE(e.admission_date, substr(s.created_at,1,10)) DESC, s.id DESC',
  oldest: 'COALESCE(e.admission_date, substr(s.created_at,1,10)) ASC, s.id ASC',
  name: 'c.student_name ASC, s.id',
  remaining: '(e.total_classes - e.completed_classes) ASC NULLS LAST, c.student_name',
  end_date: 'e.end_date ASC NULLS LAST, c.student_name',
  teacher: 't.name ASC NULLS LAST, c.student_name',
};
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DURATION = { '1:1': 30, '3:1': 40, '10:1': 40 };

/** Preferred weekly slot: { slot_days: '1,3,5', slot_time: '17:00' } from the request. */
function parseSlot(b, { required }) {
  const raw = Array.isArray(b.slot_days) ? b.slot_days : String(b.slot_days ?? '').split(',').filter(x => x !== '');
  const days = [...new Set(raw.map(Number))].filter(d => Number.isInteger(d) && d >= 0 && d <= 6).sort();
  if (raw.length && days.length !== new Set(raw.map(String)).size) throw bad('Preferred days are not valid', { field: 'Days' });
  if (required && !days.length) throw bad('Choose at least one preferred day', { field: 'Days' });
  const time = str(b.slot_time, { required, name: 'Time (IST)', max: 5 });
  if (time && !isValidTime(time)) throw bad('Preferred time is not valid', { field: 'Time (IST)' });
  return { slot_days: days.length ? days.join(',') : null, slot_time: time };
}
// Make-up classes are added by refreshEndDate once classes are missed or moved; closed holidays are skipped.
const endDateOf = async (db, e) => endDateFor(e, 0, await closedDates(db));

/** Student ID typed by the Manager, and Aadhaar reduced to its last four digits. */
async function parseIdentity(db, b, studentId) {
  const out = {};
  if (b.student_code !== undefined && b.student_code !== null && String(b.student_code).trim() !== '') {
    out.student_code = str(b.student_code, { name: 'Student ID', max: 30 });
    if (!/^[A-Za-z0-9][A-Za-z0-9_\-/]*$/.test(out.student_code)) throw bad('Student ID may contain letters, numbers, - _ / only', { field: 'Student ID' });
    if (await db.get('SELECT 1 AS x FROM students WHERE lower(student_code) = lower(?) AND id <> ?', [out.student_code, studentId]))
      throw conflict(`Student ID ${out.student_code} is already used`, { field: 'Student ID' });
  }
  if (b.aadhaar !== undefined) {
    const digits = String(b.aadhaar ?? '').replace(/\s|-/g, '');
    if (!digits) out.aadhaar_last4 = null;
    else if (/^[0-9]{4}$/.test(digits) && b.aadhaar_keep_last4) out.aadhaar_last4 = digits; // unchanged value shown as XXXX XXXX 1234
    else if (!isValidAadhaar(digits)) throw bad('This is not a valid Aadhaar number. Check the 12 digits.', { field: 'Aadhaar number' });
    else out.aadhaar_last4 = digits.slice(-4); // the full number is never stored
  }
  return out;
}

const METHODS = ['UPI', 'Bank Transfer', 'Cash', 'Card', 'Razorpay', 'Other'];
const PLATFORMS = ['Google Meet', 'WhatsApp call', 'Botim', 'Other'];

/**
 * PT-03 admission options: how classes are held, discount / special price, study material.
 * The fee charged stays total_fee; the rate-card fee and the reason are kept so reports can show the discount.
 */
function readOptions(b, totalFee) {
  const o = {};
  if (b.platform !== undefined) {
    const p = oneOf(b.platform, PLATFORMS, { required: true, name: 'Class held on' });
    const other = str(b.platform_other, { name: 'App name', max: 40 });
    if (p === 'Other' && !other) throw bad('Type the app used for classes', { field: 'App name' });
    o.platform = p === 'Other' ? `Other: ${other}` : p;
  }
  o.price_type = oneOf(b.price_type || 'standard', ['standard', 'discount', 'special'], { name: 'Price' });
  o.rate_card_fee = b.rate_card_fee === undefined || b.rate_card_fee === '' || b.rate_card_fee === null ? null : int(b.rate_card_fee, { min: 0, max: 10_000_000, name: 'Rate card fee' });
  o.discount_kind = null; o.discount_value = null; o.price_reason = null;
  if (o.price_type !== 'standard') {
    o.price_reason = str(b.price_reason, { required: true, name: 'Reason', max: 300 });
    if (o.price_type === 'discount') {
      o.discount_kind = oneOf(b.discount_kind, ['percent', 'amount'], { required: true, name: 'Discount type' });
      o.discount_value = int(b.discount_value, { min: 1, max: o.discount_kind === 'percent' ? 100 : 10_000_000, required: true, name: 'Discount' });
      if (o.rate_card_fee !== null) {
        const expect = o.discount_kind === 'percent' ? Math.round(o.rate_card_fee * (100 - o.discount_value) / 100) : o.rate_card_fee - o.discount_value;
        if (Math.max(expect, 0) !== totalFee) throw bad(`With this discount the fee should be ₹${Math.max(expect, 0)}`, { field: 'Total course fee (₹)' });
      }
    }
  }
  if (b.send_material) {
    o.material_status = 'Pending';
    o.material_address = str(b.material_address, { required: true, name: 'Postal address', max: 300 });
  }
  return o;
}
async function saveOptions(t, id, o) {
  const keys = Object.keys(o); if (!keys.length) return;
  await t.run(`UPDATE enrollments SET ${keys.map(k => `${k} = @${k}`).join(', ')} WHERE id = @id`, { ...o, id });
}
/** Study material: tell the Managers (bell, and email when it is switched on). */
async function announceMaterial(t, db, user, enrollmentId, address) {
  const s = await t.get(`SELECT st.student_code, c.student_name FROM enrollments e JOIN students st ON st.id = e.student_id JOIN candidates c ON c.id = st.candidate_id WHERE e.id = ?`, [enrollmentId]);
  const managers = await t.all(`SELECT id, email FROM users WHERE role IN ('manager','admin') AND active = 1`);
  await notify(t, managers.map(m => m.id), { kind: 'study_material', title: `Send study material: ${s.student_name}`, body: address, link: '#/students?material=Pending' }, user.id);
  return () => emailHooks(db).studyMaterial(s, address, managers).catch(() => {});
}
const MODES = ['1:1', '3:1', '10:1'];

/** Money summary for one enrollment, derived from payment rows only. */
function moneySummary(fee, payments, onDate = today()) {
  const paid = payments.filter(p => p.status === 'Paid').reduce((s, p) => s + p.amount, 0);
  const pending = payments.filter(p => p.status === 'Pending').reduce((s, p) => s + p.amount, 0);
  const overdue = payments.filter(p => p.status === 'Pending' && p.date < onDate).reduce((s, p) => s + p.amount, 0);
  // Extra-class charges are owed on top of the course fee.
  const extra = payments.filter(p => p.stage === 'Extra').reduce((s, p) => s + p.amount, 0);
  // A waived fee (terminated course) is no longer owed.
  const waived = payments.filter(p => p.status === 'Waived').reduce((s, p) => s + p.amount, 0);
  const out = { total_fee: fee, total_paid: paid, outstanding: fee + extra - paid - waived, pending_amount: pending, overdue_amount: overdue };
  if (extra) out.extra_charges = extra;
  if (waived) out.waived = waived;
  return out;
}

function parsePayment(p, stage) {
  if (!p || typeof p !== 'object') throw bad(`${stage} payment details are required`);
  const out = {
    stage,
    amount: int(p.amount, { min: 0, max: 10_000_000, required: true, name: `${stage} amount` }),
    status: oneOf(p.status, ['Paid', 'Pending'], { required: true, name: `${stage} status` }),
    date: str(p.date, { name: `${stage} date`, max: 10 }),
    method: oneOf(p.method || null, METHODS, { name: `${stage} method` }),
    reference: str(p.reference, { name: `${stage} reference`, max: 100 }),
  };
  checkPaymentRules(out, stage);
  return out;
}

function checkPaymentRules(p, stage) {
  const label = p.status === 'Paid' ? 'received date' : 'due date';
  if (!p.date) throw bad(`${stage}: ${label} is required`, { field: `${stage} date` });
  if (!isValidDate(p.date)) throw bad(`${stage}: ${label} is not a valid date`, { field: `${stage} date` });
  if (p.status === 'Paid') {
    if (p.date > today()) throw bad(`${stage}: received date cannot be in the future`, { field: `${stage} date` });
    if (!p.method) throw bad(`${stage}: payment method is required for a Paid payment`, { field: `${stage} method` });
  }
}

function feeMismatchMessage(total, adv, fin) {
  const sum = adv + fin;
  const diff = Math.abs(total - sum);
  return `Advance ${inr(adv)} + Final ${inr(fin)} = ${inr(sum)}, which is ${inr(diff)} ${sum < total ? 'less' : 'more'} than the Total Course Fee of ${inr(total)}. Adjust the amounts so they add up exactly.`;
}

const ENROLL_SELECT = `
  SELECT e.*, c.student_name, c.parent_name, c.phone, c.id AS candidate_id, t.name AS teacher_name,
         r.name AS sales_rep_name, (e.total_classes - e.completed_classes) AS remaining_classes
  FROM enrollments e
  JOIN students s ON s.id = e.student_id
  JOIN candidates c ON c.id = s.candidate_id
  JOIN teachers t ON t.id = e.teacher_id
  JOIN users r ON r.id = e.sales_rep_id`;

function teacherSafe(e) {
  const { total_fee, phone, idempotency_key, rate_card_fee, discount_kind, discount_value, price_reason, price_type, material_address, material_ref, ...rest } = e;
  return rest;
}

module.exports = (app, { db , access }) => {
  const { perm, requireAdmin: admin } = access;
  const paymentsOf = (id, t = db) => t.all(`SELECT * FROM payments WHERE enrollment_id = ? ORDER BY CASE stage WHEN 'Advance' THEN 0 WHEN 'Final' THEN 1 ELSE 2 END, id`, [id]);
  const enrollmentById = (id, t = db) => t.get(`${ENROLL_SELECT} WHERE e.id = ?`, [id]);

  // Students with a Confirmed assessment and no enrollment yet.
  app.get('/api/admissions/pending', perm('admissions'), async (_req, res) => {
    res.json(await db.all(`
      SELECT s.id AS student_id, s.student_code, s.aadhaar_last4, c.id AS candidate_id, c.lead_id, c.student_name, c.parent_name, c.age, c.location,
             r.name AS sales_rep_name, c.sales_rep_id, pr.recommended_course, pr.submitted_at, pr.recommendation,
             t.name AS pretest_teacher_name, c.address,
             c.pref_days, c.pref_time, c.wanted_mode, c.family_tz, gp.format AS plan_format, gp.teacher_id AS plan_teacher_id, gp.slot_days AS plan_days, gp.slot_time AS plan_time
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
             c.pref_days, c.pref_time, c.wanted_mode, c.family_tz, gp.format, gp.teacher_id, gp.slot_days, gp.slot_time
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

    const adv = parsePayment(b.advance, 'Advance');
    const fin = parsePayment(b.final, 'Final');
    // Rule: validate the split only at submit time, and only on a real mismatch.
    if (adv.amount + fin.amount !== e.total_fee) {
      throw unprocessable(feeMismatchMessage(e.total_fee, adv.amount, fin.amount), {
        code: 'FEE_MISMATCH', difference: e.total_fee - (adv.amount + fin.amount),
      });
    }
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
        for (const p of [adv, fin]) {
          if (p.stage === 'Final' && p.amount === 0 && adv.amount > 0) continue; // paid in full now: no ₹0 balance row
          await tx.run(`INSERT INTO payments (enrollment_id, stage, amount, status, date, method, reference)
            VALUES (@eid, @stage, @amount, @status, @date, @method, @reference)`, { ...p, eid: r.id });
        }
        if (Object.keys(identity).length) {
          const sets = Object.keys(identity).map(k => `${k} = @${k}`).join(', ');
          await tx.run(`UPDATE students SET ${sets} WHERE id = @id`, { ...identity, id: studentId });
        }
        await saveOptions(tx, r.id, opts);
        if (opts.material_address) {
          await tx.run(`UPDATE candidates SET address = COALESCE(address, ?) WHERE id = ?`, [opts.material_address, st.cand_id]);
          afterSave = await announceMaterial(tx, db, req.user, r.id, opts.material_address);
        }
        if (st.onboarding === 'direct') await tx.run(`UPDATE candidates SET arranged_at = COALESCE(arranged_at, now_iso()), arranged_by = COALESCE(arranged_by, ?) WHERE id = ?`, [req.user.id, st.cand_id]);
        await audit(tx, req.user, 'enrollment', r.id, 'admitted', null, { ...e, ...identity, ...opts, advance: adv, final: fin });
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
    });
    res.json(await enrollmentById(before.id));
  });

  // Changing money amounts goes through one endpoint so Advance + Final always equals the fee.
  app.put('/api/enrollments/:id/fee-plan', perm('admissions'), async (req, res) => {
    const e = await db.get('SELECT * FROM enrollments WHERE id = ?', [idParam(req.params.id)]);
    if (!e) throw notFound('Enrollment');
    const b = req.body;
    const fee = int(b.total_fee, { min: 0, max: 10_000_000, required: true, name: 'Total course fee' });
    const adv = int(b.advance_amount, { min: 0, max: 10_000_000, required: true, name: 'Advance amount' });
    const fin = int(b.final_amount, { min: 0, max: 10_000_000, required: true, name: 'Final amount' });
    const reason = str(b.reason, { required: true, name: 'Reason for change', max: 500 });
    if (adv + fin !== fee) throw unprocessable(feeMismatchMessage(fee, adv, fin), { code: 'FEE_MISMATCH', difference: fee - adv - fin });
    await db.tx(async tx => {
      const pays = await tx.all(`SELECT * FROM payments WHERE enrollment_id = ? AND stage IN ('Advance','Final') ORDER BY id FOR UPDATE`, [e.id]);
      for (const p of pays) {
        const amt = p.stage === 'Advance' ? adv : fin;
        if (p.status === 'Paid' && p.amount !== amt) throw bad(`${p.stage} is already marked Paid; change its status to Pending first if the received amount was wrong`);
      }
      await tx.run('UPDATE enrollments SET total_fee = ?, updated_at=now_iso() WHERE id = ?', [fee, e.id]);
      await audit(tx, req.user, 'enrollment', e.id, 'fee_changed', { total_fee: e.total_fee }, { total_fee: fee }, reason);
      for (const p of pays) {
        const amt = p.stage === 'Advance' ? adv : fin;
        if (amt !== p.amount) {
          await tx.run('UPDATE payments SET amount = ?, updated_at=now_iso() WHERE id = ?', [amt, p.id]);
          await audit(tx, req.user, 'payment', p.id, 'amount_changed', { amount: p.amount }, { amount: amt }, reason);
        }
      }
      // Paid in full at admission (no Final row): a balance added later gets its own Final payment.
      if (fin > 0 && !pays.some(p => p.stage === 'Final')) {
        const x = await tx.get(`INSERT INTO payments (enrollment_id, stage, amount, status, date) VALUES (?, 'Final', ?, 'Pending', ?) RETURNING id`, [e.id, fin, addMinutes(`${today()}T00:00`, 14 * 1440).slice(0, 10)]);
        await audit(tx, req.user, 'payment', x.id, 'created', null, { stage: 'Final', amount: fin }, reason);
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
    const adv = parsePayment(b.advance, 'Advance');
    const fin = parsePayment(b.final, 'Final');
    if (adv.amount + fin.amount !== e.total_fee) {
      throw unprocessable(feeMismatchMessage(e.total_fee, adv.amount, fin.amount), { code: 'FEE_MISMATCH', difference: e.total_fee - (adv.amount + fin.amount) });
    }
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
        for (const p of [adv, fin]) {
          if (p.stage === 'Final' && p.amount === 0 && adv.amount > 0) continue; // paid in full now: no ₹0 balance row
          await tx.run(`INSERT INTO payments (enrollment_id, stage, amount, status, date, method, reference)
            VALUES (@eid, @stage, @amount, @status, @date, @method, @reference)`, { ...p, eid: r.id });
        }
        const ropts = readOptions(req.body, e.total_fee);
        if (!ropts.platform && prev.platform) ropts.platform = prev.platform; // classes held the same way unless changed
        await saveOptions(tx, r.id, ropts);
        await audit(tx, req.user, 'enrollment', r.id, 'renewed', null, { ...e, ...ropts, renewal_of: prev.id, advance: adv, final: fin });
        await audit(tx, req.user, 'enrollment', prev.id, 'renewal_added', null, { renewal_id: r.id, course: e.course });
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
  app.post('/api/payments/:id/waive', perm('payments'), async (req, res) => {
    const before = await db.get('SELECT p.*, e.status AS enrollment_status FROM payments p JOIN enrollments e ON e.id = p.enrollment_id WHERE p.id = ?', [idParam(req.params.id)]);
    if (!before) throw notFound('Payment');
    if (before.enrollment_status !== 'Terminated') throw bad('Only fees of a terminated course can be waived');
    if (before.status !== 'Pending') throw bad(`This payment is ${before.status}`);
    const reason = str(req.body.reason, { required: true, name: 'Reason', max: 500 });
    await db.tx(async t => {
      await t.run(`UPDATE payments SET status = 'Waived', updated_at = now_iso() WHERE id = ?`, [before.id]);
      await audit(t, req.user, 'payment', before.id, 'waived', { status: 'Pending' }, { status: 'Waived' }, reason);
    });
    await require('../paylinks').closeLinks(db, idParam(req.params.id));
    res.json(await db.get('SELECT * FROM payments WHERE id = ?', [before.id]));
  });

  // ---------- Missed classes: extra-class charges ----------
  app.post('/api/enrollments/:id/extra-charges', perm('payments'), async (req, res) => {
    const e = await db.get('SELECT * FROM enrollments WHERE id = ?', [idParam(req.params.id)]);
    if (!e) throw notFound('Enrollment');
    const amount = int(req.body.amount, { min: 1, max: 1_000_000, required: true, name: 'Amount per class' });
    const due = str(req.body.due_date, { required: true, name: 'Due date', max: 10 });
    if (!isValidDate(due)) throw bad('Due date is not valid', { field: 'Due date' });
    const created = await db.tx(async tx => {
      await tx.get('SELECT id FROM enrollments WHERE id = ? FOR UPDATE', [e.id]); // one charge run at a time
      const classes = await tx.all('SELECT id, class_code, scheduled_at, status, absence_notice FROM classes WHERE enrollment_id = ?', [e.id]);
      const extras = await tx.all(`SELECT * FROM payments WHERE enrollment_id = ? AND stage = 'Extra'`, [e.id]);
      const m = missedSummary(e, classes, extras);
      let ids = m.unbilled;
      if (Array.isArray(req.body.class_ids)) ids = ids.filter(x => req.body.class_ids.map(Number).includes(x));
      if (!ids.length) throw bad('There are no chargeable missed classes left to bill');
      const out = [];
      for (const cid of ids) {
        const r = await tx.get(`INSERT INTO payments (enrollment_id, stage, amount, status, date, class_id) VALUES (?, 'Extra', ?, 'Pending', ?, ?) RETURNING id`, [e.id, amount, due, cid]);
        out.push(r.id);
      }
      await audit(tx, req.user, 'enrollment', e.id, 'extra_charges_added', null,
        { classes: ids.map(x => classes.find(c => c.id === x).class_code), amount_per_class: amount, due_date: due }, str(req.body.reason, { max: 500 }));
      return out;
    });
    res.status(201).json({ created: created.length, payments: await paymentsOf(e.id) });
  });

  // ---------- Payments ----------
  app.get('/api/payments', perm('payments'), async (req, res) => {
    await require('../billing').issueReceipts(db).catch(() => {}); // receipts for fees paid since the last look
    const q = req.query; const where = []; const p = { today: today() };
    if (['Paid', 'Pending', 'Waived'].includes(q.status)) { where.push('p.status = @status'); p.status = q.status; }
    if (q.status === 'Overdue') where.push(`p.status = 'Pending' AND p.date < @today`);
    // To chase: overdue, or due within the next 7 days.
    if (q.status === 'chase') { where.push(`p.status = 'Pending' AND p.date <= @soon`); p.soon = addDays(p.today, 7); }
    if (['Advance', 'Final', 'Extra'].includes(q.stage)) { where.push('p.stage = @stage'); p.stage = q.stage; }
    if (q.student) { where.push('e.student_id = @sid'); p.sid = idParam(q.student); }
    if (q.enrollment) { where.push('e.id = @eid'); p.eid = idParam(q.enrollment); }
    if (q.date_from && isValidDate(q.date_from)) { where.push('p.date >= @df'); p.df = q.date_from; }
    if (q.date_to && isValidDate(q.date_to)) { where.push('p.date <= @dt'); p.dt = q.date_to; }
    if (q.sales_rep) { where.push('e.sales_rep_id = @rep'); p.rep = idParam(q.sales_rep); }
    if (q.teacher) { where.push('e.teacher_id = @tid'); p.tid = idParam(q.teacher); }
    if (MODES.includes(q.format)) { where.push('e.class_mode = @fmt'); p.fmt = q.format; }
    if (q.q) { where.push('(c.student_name ILIKE @q OR c.lead_id ILIKE @q OR p.reference ILIKE @q)'); p.q = `%${q.q}%`; }
    const rows = await db.all(`
      SELECT p.*, e.student_id, e.course, e.total_fee, e.lead_id, c.student_name, c.parent_name, c.phone,
             r.name AS sales_rep_name, (p.status = 'Pending' AND p.date < @today) AS overdue,
             (SELECT COUNT(*) FROM payment_followups f WHERE f.payment_id = p.id AND f.kind = 'reminder') AS reminders,
             (SELECT MAX(f.created_at) FROM payment_followups f WHERE f.payment_id = p.id AND f.kind = 'reminder') AS last_reminder_at,
             (SELECT f.note FROM payment_followups f WHERE f.payment_id = p.id AND f.kind = 'note' ORDER BY f.id DESC LIMIT 1) AS last_note,
             (SELECT f.next_date FROM payment_followups f WHERE f.payment_id = p.id AND f.next_date IS NOT NULL ORDER BY f.id DESC LIMIT 1) AS next_date
      FROM payments p JOIN enrollments e ON e.id = p.enrollment_id
      JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
      JOIN users r ON r.id = e.sales_rep_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY (p.status = 'Pending') DESC, p.date ASC, p.id`, p);
    const totals = {
      paid: rows.filter(r => r.status === 'Paid').reduce((s, r) => s + r.amount, 0),
      pending: rows.filter(r => r.status === 'Pending').reduce((s, r) => s + r.amount, 0),
      overdue: rows.filter(r => r.overdue).reduce((s, r) => s + r.amount, 0),
      count: rows.length,
    };
    // Headline figures (PY-01): received follows the date range only; pending/overdue are everything still open.
    const rng = []; const rp = { today: p.today };
    if (p.df) { rng.push('date >= @df'); rp.df = p.df; }
    if (p.dt) { rng.push('date <= @dt'); rp.dt = p.dt; }
    const summary = await db.get(`SELECT
        (SELECT COUNT(DISTINCT student_id) FROM enrollments) AS students,
        (SELECT COALESCE(SUM(amount),0) FROM payments WHERE status='Paid' ${rng.length ? 'AND ' + rng.join(' AND ') : ''}) AS received,
        (SELECT COUNT(*) FROM payments WHERE status='Paid' ${rng.length ? 'AND ' + rng.join(' AND ') : ''}) AS received_count,
        (SELECT COALESCE(SUM(amount),0) FROM payments WHERE status='Pending') AS pending,
        (SELECT COUNT(*) FROM payments WHERE status='Pending') AS pending_count,
        (SELECT COALESCE(SUM(amount),0) FROM payments WHERE status='Pending' AND date < @today) AS overdue,
        (SELECT COUNT(*) FROM payments WHERE status='Pending' AND date < @today) AS overdue_count`, rp);
    res.json({ rows, totals, summary, today: p.today });
  });

  app.patch('/api/payments/:id', perm('payments'), async (req, res) => {
    const before = await db.get('SELECT * FROM payments WHERE id = ?', [idParam(req.params.id)]);
    if (!before) throw notFound('Payment');
    const b = req.body; const p = { ...before };
    if (b.amount !== undefined && Number(b.amount) !== before.amount) {
      if (before.stage !== 'Extra') throw bad('Change amounts with “Edit fee plan” so Advance + Final stays equal to the course fee');
      if (before.status === 'Paid') throw bad('This charge is already Paid; change it to Pending first');
      p.amount = int(b.amount, { min: 1, max: 1_000_000, required: true, name: 'Amount' });
    }
    if (b.status !== undefined) p.status = oneOf(b.status, ['Paid', 'Pending'], { required: true, name: 'Status' });
    if (b.date !== undefined) p.date = str(b.date, { name: 'Date', max: 10 });
    if (b.method !== undefined) p.method = oneOf(b.method || null, METHODS, { name: 'Method' });
    if (b.reference !== undefined) p.reference = str(b.reference, { name: 'Reference', max: 100 });
    checkPaymentRules(p, p.stage);
    const reason = str(b.reason, { name: 'Reason', max: 500 });
    if (before.status === 'Paid' && p.status === 'Pending' && !reason) throw bad('Give a reason when reverting a Paid payment to Pending', { field: 'Reason' });
    await db.tx(async tx => {
      await tx.run(`UPDATE payments SET amount=@amount, status=@status, date=@date, method=@method, reference=@reference, updated_at=now_iso() WHERE id=@id`, p);
      // A Paid fee put back to Pending: its receipt is cancelled (the number is not reused; the history keeps it).
      if (before.status === 'Paid' && p.status === 'Pending' && before.receipt_no)
        await tx.run('UPDATE payments SET receipt_no = NULL, receipt_token = NULL, receipt_at = NULL, gst_percent = NULL, gst_amount = NULL, gst_mode = NULL WHERE id = ?', [p.id]);
      await audit(tx, req.user, 'payment', p.id, before.status !== p.status ? `status_${p.status.toLowerCase()}` : 'updated', before, p, reason);
    });
    if (p.status !== 'Pending') { await require('../paylinks').closeLinks(db, p.id); await require('../billing').issueReceipts(db, { paymentId: p.id }); }
    res.json(await db.get('SELECT * FROM payments WHERE id = ?', [p.id]));
  });

  // An extra-class charge entered by mistake can be removed while it is still Pending.
  app.delete('/api/payments/:id', perm('payments'), async (req, res) => {
    const before = await db.get('SELECT * FROM payments WHERE id = ?', [idParam(req.params.id)]);
    if (!before) throw notFound('Payment');
    if (before.stage !== 'Extra') throw bad('Only extra-class charges can be removed');
    if (before.status !== 'Pending') throw bad('This charge is already Paid; change it to Pending first');
    const reason = str(req.body?.reason, { required: true, name: 'Reason', max: 500 });
    await db.tx(async tx => {
      await tx.run('DELETE FROM payment_followups WHERE payment_id = ?', [before.id]);
      await tx.run('DELETE FROM payments WHERE id = ?', [before.id]);
      await audit(tx, req.user, 'enrollment', before.enrollment_id, 'extra_charge_removed', before, null, reason);
    });
    res.json({ ok: true });
  });

  app.get('/api/payments/:id/history', perm('payments'), async (req, res) => {
    res.json(await history(db, 'payment', idParam(req.params.id)));
  });

  // ---------- Students ----------
  app.get('/api/students', perm('students'), async (req, res) => {
    const q = req.query; const where = []; const p = {};
    if (req.user.role === 'teacher') { where.push('EXISTS (SELECT 1 FROM enrollments x WHERE x.student_id = s.id AND x.teacher_id = @me)'); p.me = req.user.teacher_id; }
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
             e.admission_date, e.end_date, e.next_level, e.id AS enrollment_id_current,
             (SELECT y.id FROM enrollments y WHERE y.renewal_of = e.id) AS renewal_id
      FROM students s JOIN candidates c ON c.id = s.candidate_id JOIN users r ON r.id = c.sales_rep_id
      LEFT JOIN enrollments e ON e.id = (SELECT x.id FROM enrollments x WHERE x.student_id = s.id ORDER BY (x.status='Active') DESC, x.id DESC LIMIT 1)
      LEFT JOIN teachers t ON t.id = e.teacher_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${STUDENT_SORTS[q.sort] || STUDENT_SORTS.newest}`, p);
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
    s.id_proof_file_id = req.user.role === 'manager' ? (files.find(f => f.kind === 'id_proof')?.id ?? null) : null;
    await require('../billing').issueReceipts(db, {}).catch(() => {});
    const rzp = require('../razorpay'); const live = (await require('../billing').liveState(db)).live;
    const pay_links = req.user.role === 'manager' && rzp.configured() && (live || req.user.access_role === 'admin');
    if (req.user.role === 'manager') { // receipt numbers may have just been issued
      for (const e of enrollments) if (e.payments) for (const p of e.payments) if (p.status === 'Paid' && !p.receipt_no) p.receipt_no = (await db.get('SELECT receipt_no FROM payments WHERE id = ?', [p.id]) || {}).receipt_no;
    }
    res.json({ ...s, result, enrollments, classes, pay_links, pay_live: live });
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
