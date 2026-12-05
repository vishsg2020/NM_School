'use strict';
// Shared by the admissions, payments and students routes: input readers, money rules, the enrollment query.
const { bad, conflict, unprocessable, str, int, oneOf, isValidDate, isValidTime, today, inr, isValidAadhaar } = require('./util');
const { notify } = require('./notify');
const { emailHooks } = require('./email');
const { endDateFor, closedDates } = require('./school-rules');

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

// ---------- Fee plan: one payment or 2–4 instalments ----------
const FULL_PAY_PERCENT = 5;
const MAX_INSTALMENTS = 4;
/** Stage of instalment i of n: the first stays 'Advance' and the last 'Final' (older courses read the same). */
const stageOf = (i, n) => (i === 1 ? 'Advance' : i === n ? 'Final' : 'Instalment');
/** What a fee row is called: "Instalment 2 of 3", "Course fee" (one payment) or "Extra class". */
function feeName(p) {
  if (!p) return '';
  if (p.stage === 'Extra') return 'Extra class';
  if (p.inst_of > 1 && p.inst_no) return `Instalment ${p.inst_no} of ${p.inst_of}`;
  return 'Course fee';
}
const inrPlain = inr;

/**
 * The payment plan of an admission or renewal. New form: { plan: [{amount,status,date,method,reference}, …] (1–4),
 * full_payment: true|false }. Older callers send { advance, final } (Final ₹0 with an Advance = paid in full).
 * Returns { rows (with stage, inst_no, inst_of), fee (after the 5%), discount }.
 */
function readPlan(b, totalFee) {
  if (b.plan !== undefined) {
    if (!Array.isArray(b.plan) || b.plan.length < 1 || b.plan.length > MAX_INSTALMENTS) throw bad('Choose one payment or 2 to 4 instalments', { field: 'Payment plan' });
    const n = b.plan.length;
    let fee = totalFee; let discount = null;
    if (b.full_payment) {
      if (n !== 1) throw bad(`The ${FULL_PAY_PERCENT}% full payment discount is only for a single payment`, { field: 'Payment plan' });
      discount = Math.round((totalFee * FULL_PAY_PERCENT) / 100); fee = totalFee - discount;
    }
    const rows = b.plan.map((p, k) => ({ ...parsePayment(p, n === 1 ? 'Payment' : `Instalment ${k + 1}`), stage: stageOf(k + 1, n), inst_no: k + 1, inst_of: n }));
    rows.forEach((r, k) => { if (k > 0 && r.status === 'Paid') throw bad(`Instalment ${k + 1}: only the first instalment can be marked paid now`, { field: `Instalment ${k + 1} status` }); });
    const sum = rows.reduce((s, r) => s + r.amount, 0);
    if (sum !== fee) {
      throw unprocessable(`${rows.map(r => inrPlain(r.amount)).join(' + ')} = ${inrPlain(sum)}, which is ${inrPlain(Math.abs(fee - sum))} ${sum < fee ? 'less' : 'more'} than the course fee of ${inrPlain(fee)}. Adjust the amounts so they add up exactly.`,
        { code: 'FEE_MISMATCH', difference: fee - sum });
    }
    if (n > 1 && rows.some(r => r.amount <= 0)) throw bad('Each instalment needs an amount', { field: 'Payment plan' });
    return { rows, fee, discount };
  }
  const adv = parsePayment(b.advance, 'Advance');
  const fin = parsePayment(b.final, 'Final');
  if (adv.amount + fin.amount !== totalFee) {
    throw unprocessable(feeMismatchMessage(totalFee, adv.amount, fin.amount), { code: 'FEE_MISMATCH', difference: totalFee - (adv.amount + fin.amount) });
  }
  const rows = fin.amount === 0 && adv.amount > 0 ? [adv] : [adv, fin]; // paid in full now: no ₹0 balance row
  rows.forEach((r, k) => { r.inst_no = k + 1; r.inst_of = rows.length; });
  return { rows, fee: totalFee, discount: null };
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


// ---------- Regular teacher on a short week ----------
// 1-3 class days a week should go to a Freelance teacher. A Regular teacher there needs the Admin's approval:
// the Admin's own save is the approval; anyone else's save waits ('waiting') and no classes can be booked until then.
const SHORT_WEEK_MAX = 3;
const dayCount = slotDays => String(slotDays || '').split(',').filter(x => x !== '').length;
const isShortWeek = slotDays => { const n = dayCount(slotDays); return n >= 1 && n <= SHORT_WEEK_MAX; };
const needsTeacherOk = (teacher, slotDays) => !!teacher && teacher.employment_type === 'Regular' && isShortWeek(slotDays);
/** The teacher_ok columns for a save: null when not needed, approved for the Admin, else waiting. */
function teacherOkFor(teacher, slotDays, user, before) {
  if (!needsTeacherOk(teacher, slotDays)) return { teacher_ok: null, teacher_ok_asked_by: null, teacher_ok_by: null, teacher_ok_at: null };
  // Already approved for this teacher and the same number of days: stays approved.
  if (before && before.teacher_ok === 'approved' && before.teacher_id === teacher.id && dayCount(before.slot_days) === dayCount(slotDays))
    return { teacher_ok: 'approved', teacher_ok_asked_by: before.teacher_ok_asked_by, teacher_ok_by: before.teacher_ok_by, teacher_ok_at: before.teacher_ok_at };
  if (user.access_role === 'admin') return { teacher_ok: 'approved', teacher_ok_asked_by: user.id, teacher_ok_by: user.id, teacher_ok_at: new Date().toISOString() };
  return { teacher_ok: 'waiting', teacher_ok_asked_by: user.id, teacher_ok_by: null, teacher_ok_at: null };
}
async function saveTeacherOk(tx, enrollmentId, ok, { user, teacher, studentName, slotDays }) {
  await tx.run(`UPDATE enrollments SET teacher_ok = @teacher_ok, teacher_ok_asked_by = @teacher_ok_asked_by, teacher_ok_by = @teacher_ok_by,
    teacher_ok_at = @teacher_ok_at WHERE id = @id`, { ...ok, id: enrollmentId });
  if (ok.teacher_ok !== 'waiting') return;
  const admins = (await tx.all(`SELECT id FROM users WHERE role = 'admin' AND active = 1`)).map(x => x.id);
  const sid = await tx.get('SELECT student_id FROM enrollments WHERE id = ?', [enrollmentId]);
  await notify(tx, admins, { kind: 'teacher_ok', title: `Approval needed: ${studentName || 'a student'}`,
    body: `${teacher.name} is a Regular teacher for ${dayCount(slotDays)} day${dayCount(slotDays) === 1 ? '' : 's'} a week. Classes are on hold until you approve.`,
    link: `#/student/${sid.student_id}` }, user.id);
}

module.exports = {
  SHORT_WEEK_MAX, isShortWeek, needsTeacherOk, teacherOkFor, saveTeacherOk, dayCount,
  endDateOf, STUDENT_SORTS, DAY, DURATION, parseSlot, parseIdentity, METHODS, PLATFORMS, readOptions, saveOptions, announceMaterial, MODES, moneySummary, parsePayment, checkPaymentRules, feeMismatchMessage, ENROLL_SELECT, teacherSafe,
  readPlan, stageOf, feeName, FULL_PAY_PERCENT, MAX_INSTALMENTS,
};
