'use strict';
// Fee plan: one payment (with the 5% full-payment discount, staff's choice) or 2–4 instalments, each with its own due
// date; "Edit fee plan" changes the count, amounts and dates; paid instalments keep their amounts. Instalment 1 stays
// 'Advance' and the last 'Final' so older courses and reports read the same; rows are named "Instalment 2 of 3".
const h = require('./harness');
const { assert, ctx, M, S } = h;
const test = h.sharedTest(() => {}, () => {});

test('Fee plan: 2–4 instalments, 5% full payment, edit the plan, names everywhere', async () => {
  const { db, salesId } = ctx;
  const T = (await M.post('/api/teachers', { name: 'Ina Instalments', supports_1to1: true, hours: [1, 3, 5].map(d => ({ weekday: d, start_time: '15:00', end_time: '21:00' })) })).data.id;
  const cand = async (first, phone) => (await S.post('/api/candidates', { last_name: 'Plan', first_name: first, age: 30, phone, sales_rep_id: salesId, onboarding: 'direct', target_at: '2026-10-16T17:00' })).data;
  const base = (cid, key) => ({ candidate_id: cid, course: 'Starter', class_mode: '1:1', teacher_id: T, start_date: '2026-10-19', slot_days: [1, 3, 5], slot_time: '17:00', total_classes: 25, total_fee: 5625, idempotency_key: key });
  const paidNow = { status: 'Paid', date: '2026-10-15', method: 'UPI', reference: 'U1' };

  // Three instalments, the first paid now.
  const c1 = await cand('Tara', '+971 50 111 2201');
  let r = await M.post('/api/admissions', { ...base(c1.id, 'fp-3'), plan: [{ amount: 1875, ...paidNow }, { amount: 1875, status: 'Pending', date: '2026-11-19' }, { amount: 1875, status: 'Pending', date: '2026-12-19' }] });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  let pays = r.data.payments;
  assert.deepEqual(pays.map(p => [p.stage, p.inst_no, p.inst_of, p.status, p.date]), [['Advance', 1, 3, 'Paid', '2026-10-15'], ['Instalment', 2, 3, 'Pending', '2026-11-19'], ['Final', 3, 3, 'Pending', '2026-12-19']]);
  const e1 = r.data.id;

  // They must add up; only the first can be paid now; at most 4.
  const c2 = await cand('Uma', '+971 50 111 2202');
  r = await M.post('/api/admissions', { ...base(c2.id, 'fp-bad'), plan: [{ amount: 2000, ...paidNow }, { amount: 2000, status: 'Pending', date: '2026-11-19' }] });
  assert.equal(r.status, 422); assert.equal(r.data.code, 'FEE_MISMATCH'); assert.match(r.data.error, /₹2,000 \+ ₹2,000 = ₹4,000/);
  r = await M.post('/api/admissions', { ...base(c2.id, 'fp-bad2'), plan: [{ amount: 2625, status: 'Pending', date: '2026-10-20' }, { amount: 3000, ...paidNow }] });
  assert.equal(r.status, 400); assert.match(r.data.error, /only the first instalment/);
  r = await M.post('/api/admissions', { ...base(c2.id, 'fp-bad3'), plan: Array.from({ length: 5 }, () => ({ amount: 1125, status: 'Pending', date: '2026-11-01' })) });
  assert.equal(r.status, 400);

  // One payment with the 5% full-payment discount: the fee is 95%; not with instalments.
  r = await M.post('/api/admissions', { ...base(c2.id, 'fp-5a'), full_payment: true, plan: [{ amount: 2813, ...paidNow }, { amount: 2531, status: 'Pending', date: '2026-11-19' }] });
  assert.equal(r.status, 400); assert.match(r.data.error, /only for a single payment/);
  r = await M.post('/api/admissions', { ...base(c2.id, 'fp-5'), full_payment: true, plan: [{ amount: 5344, ...paidNow }] });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.total_fee, 5344); assert.equal(r.data.full_pay_discount, 281);
  assert.deepEqual(r.data.payments.map(p => [p.stage, p.inst_no, p.inst_of, p.amount]), [['Advance', 1, 1, 5344]]);

  // Edit fee plan: 3 → 4 (paid first kept, new one a month after the last), then → 2; the paid amount can't change.
  r = await M.put(`/api/enrollments/${e1}/fee-plan`, { total_fee: 5625, reason: 'x', plan: [{ amount: 1875 }, { amount: 1250 }, { amount: 1250 }, { amount: 1250 }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  pays = r.data.payments.filter(p => p.stage !== 'Extra');
  assert.deepEqual(pays.map(p => [p.stage, p.inst_no, p.inst_of, p.amount]), [['Advance', 1, 4, 1875], ['Instalment', 2, 4, 1250], ['Instalment', 3, 4, 1250], ['Final', 4, 4, 1250]]);
  assert.equal(pays[3].date, '2027-01-19');
  r = await M.put(`/api/enrollments/${e1}/fee-plan`, { total_fee: 5625, reason: 'x', plan: [{ amount: 1875 }, { amount: 3750, date: '2026-11-30' }] });
  assert.equal(r.status, 200);
  pays = r.data.payments.filter(p => p.stage !== 'Extra');
  assert.deepEqual(pays.map(p => [p.stage, p.inst_no, p.inst_of, p.amount, p.date]), [['Advance', 1, 2, 1875, '2026-10-15'], ['Final', 2, 2, 3750, '2026-11-30']]);
  assert.equal((await M.put(`/api/enrollments/${e1}/fee-plan`, { total_fee: 5625, reason: 'x', plan: [{ amount: 1000 }, { amount: 4625 }] })).status, 400);
  assert.equal((await M.put(`/api/enrollments/${e1}/fee-plan`, { total_fee: 5625, reason: 'x', plan: [{ amount: 1875 }, { amount: 1000 }] })).status, 422);

  // Names: the family page, Today and the payments list say "Instalment 2 of 2".
  const sid = (await db.get('SELECT student_id FROM enrollments WHERE id = ?', [e1])).student_id;
  const prof = (await M.get(`/api/students/${sid}`)).data;
  assert.ok(prof.fee_reminder && prof.fee_reminder.before >= 0);
  const list = (await M.get(`/api/payments?student=${sid}`)).data;
  const rows = list.rows || list;
  assert.ok(rows.some(p => p.inst_no === 2 && p.inst_of === 2));
  assert.equal((await M.get(`/api/payments?student=${sid}&stage=fee`)).status, 200);
  const { feeName } = require('../../src/admission-helpers');
  assert.equal(feeName({ stage: 'Final', inst_no: 2, inst_of: 2 }), 'Instalment 2 of 2');
  assert.equal(feeName({ stage: 'Advance', inst_no: 1, inst_of: 1 }), 'Course fee');
  assert.equal(feeName({ stage: 'Extra' }), 'Extra class');
});
