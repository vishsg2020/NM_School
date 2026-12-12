'use strict';
// Dec 2026: fee change requests (Sales ask, the Admin approves or declines), the Business page's Fees earned /
// Fees received switch, and freelance pay by half-month.
const h = require('./harness');
const { assert, ctx, M, S, T1, anon } = h;
const test = h.sharedTest(() => {}, () => {});

test('Fee change requests: Sales ask, links wait, the Admin approves or declines', async () => {
  const { db, salesId } = ctx;
  const mine = (await S.get('/api/payments')).data.rows.filter(x => x.status === 'Pending' && x.stage !== 'Extra' && x.amount >= 1000);
  assert.ok(mine.length, 'the rep has a pending fee');
  const fee = mine[0];
  const before = await db.get('SELECT total_fee FROM enrollments WHERE id = ?', [fee.enrollment_id]);

  // Checks.
  assert.equal((await S.post(`/api/payments/${fee.id}/fee-change`, { scope: 'fee', amount: fee.amount, reason: 'x' })).status, 400, 'same amount');
  assert.equal((await S.post(`/api/payments/${fee.id}/fee-change`, { scope: 'fee', amount: fee.amount - 100 })).status, 400, 'needs a reason');
  assert.equal((await anon.post(`/api/payments/${fee.id}/fee-change`, { scope: 'fee', amount: 1, reason: 'x' })).status, 401);
  assert.equal((await T1.post(`/api/payments/${fee.id}/fee-change`, { scope: 'fee', amount: 1, reason: 'x' })).status, 403);
  const ownIds = new Set((await S.get('/api/payments')).data.rows.map(x => x.id));
  const theirs = (await M.get('/api/payments')).data.rows.find(x => x.status === 'Pending' && !ownIds.has(x.id));
  if (theirs) assert.equal((await S.post(`/api/payments/${theirs.id}/fee-change`, { scope: 'fee', amount: 1, reason: 'x' })).status, 404, 'not another rep’s student');

  // Ask: this fee only.
  let r = await S.post(`/api/payments/${fee.id}/fee-change`, { scope: 'fee', amount: fee.amount - 300, reason: 'Diwali offer was not applied' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const reqId = r.data.request.id;
  assert.equal(r.data.request.new_total, before.total_fee - 300);
  assert.match(r.data.whatsapp.text, /Fee change request/); assert.match(r.data.whatsapp.text, new RegExp(`#/fee-requests/${reqId}`));
  assert.equal(r.data.whatsapp.phone, '+91 96452 09001', 'the default Admin number');
  assert.equal((await S.post(`/api/payments/${fee.id}/fee-change`, { scope: 'fee', amount: 5, reason: 'again' })).status, 409, 'one at a time');
  // While it waits: no reminder or link for that fee; the lists say so; the Admin sees it on Today and in the bell.
  assert.equal((await S.post(`/api/payments/${fee.id}/reminder-message`, {})).status, 400);
  assert.equal((await S.post(`/api/payments/${fee.id}/link`, {})).status, 400);
  assert.equal((await S.get('/api/payments')).data.rows.find(x => x.id === fee.id).fee_request_id, reqId);
  const today = (await M.get('/api/today')).data;
  assert.ok(today.items.some(i => i.kind === 'feereq' && i.action.id === reqId));
  assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE kind = 'fee_request' AND link = ?`, [`#/fee-requests/${reqId}`]));
  // Only the Admin decides; the rep can open their own request.
  assert.equal((await S.post(`/api/fee-requests/${reqId}/approve`, {})).status, 403);
  assert.equal((await S.get('/api/fee-requests')).status, 403);
  assert.equal((await S.get(`/api/fee-requests/${reqId}`)).status, 200);
  assert.equal((await M.post(`/api/fee-requests/${reqId}/decline`, {})).status, 400, 'a decline needs a reason');
  // Approve a different amount than asked.
  r = await M.post(`/api/fee-requests/${reqId}/approve`, { amount: fee.amount - 200, note: 'Offer was ₹200 off' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.status, 'Approved'); assert.equal(r.data.approved_amount, fee.amount - 200);
  assert.equal((await db.get('SELECT amount FROM payments WHERE id = ?', [fee.id])).amount, fee.amount - 200);
  assert.equal((await db.get('SELECT total_fee FROM enrollments WHERE id = ?', [fee.enrollment_id])).total_fee, before.total_fee - 200);
  assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE user_id = ? AND kind = 'fee_request' AND title LIKE 'Fee change approved%'`, [salesId]), 'the rep is told');
  assert.equal((await M.post(`/api/fee-requests/${reqId}/approve`, {})).status, 400, 'decided once');
  assert.equal((await S.post(`/api/payments/${fee.id}/reminder-message`, {})).status, 200, 'reminders work again');

  // The whole course fee: the unpaid part is split over the pending instalments.
  const e = await db.get('SELECT total_fee FROM enrollments WHERE id = ?', [fee.enrollment_id]);
  const rows = await db.all(`SELECT amount, status FROM payments WHERE enrollment_id = ? AND stage <> 'Extra'`, [fee.enrollment_id]);
  const paid = rows.filter(x => x.status !== 'Pending').reduce((t, x) => t + x.amount, 0);
  const open = rows.filter(x => x.status === 'Pending').length;
  assert.equal((await S.post(`/api/payments/${fee.id}/fee-change`, { scope: 'course', total: paid + open - 1, reason: 'x' })).status, 400, 'not below what is paid');
  r = await S.post(`/api/payments/${fee.id}/fee-change`, { scope: 'course', total: e.total_fee + 1001, reason: 'Moved to the longer package' });
  assert.equal(r.status, 201);
  r = await M.post(`/api/fee-requests/${r.data.request.id}/approve`, {});
  assert.equal(r.status, 200);
  const after = await db.all(`SELECT amount, status FROM payments WHERE enrollment_id = ? AND stage <> 'Extra' ORDER BY inst_no`, [fee.enrollment_id]);
  assert.equal(after.reduce((t, x) => t + x.amount, 0), e.total_fee + 1001, 'instalments add up to the new course fee');
  const pend = after.filter(x => x.status === 'Pending').map(x => x.amount);
  assert.ok(Math.max(...pend) - Math.min(...pend) <= pend.length, 'split equally');

  // Declined and withdrawn requests change nothing.
  r = await S.post(`/api/payments/${fee.id}/fee-change`, { scope: 'fee', amount: 100, reason: 'Hardship' });
  assert.equal((await M.post(`/api/fee-requests/${r.data.request.id}/decline`, { note: 'Not possible' })).data.status, 'Declined');
  r = await S.post(`/api/payments/${fee.id}/fee-change`, { scope: 'fee', amount: 100, reason: 'Typo' });
  assert.equal((await S.post(`/api/fee-requests/${r.data.request.id}/withdraw`)).data.status, 'Withdrawn');
  assert.notEqual((await db.get('SELECT amount FROM payments WHERE id = ?', [fee.id])).amount, 100);
  assert.ok((await M.get('/api/fee-requests')).data.length >= 4);

  // The Admin's number is a setting.
  assert.equal((await M.put('/api/settings/reminders', { template: '', payment_details: '', admin_whatsapp: '+971 50 111 2222' })).status, 200);
  r = await S.post(`/api/payments/${fee.id}/fee-change`, { scope: 'fee', amount: 100, reason: 'Check number' });
  assert.equal(r.data.whatsapp.phone, '+971 50 111 2222');
  await S.post(`/api/fee-requests/${r.data.request.id}/withdraw`);
});

test('Business: Fees earned or Fees received; freelance pay by half-month', async () => {
  const { db } = ctx;
  // The switch: everything follows the chosen income.
  const earned = (await M.get('/api/business?month=2026-10')).data.overview;
  const received = (await M.get('/api/business?month=2026-10&basis=received')).data.overview;
  assert.equal(earned.basis, 'earned'); assert.equal(received.basis, 'received');
  assert.equal(earned.money.income, earned.money.income_earned);
  assert.equal(received.money.income, received.money.income_received);
  assert.equal(earned.money.income_received, received.money.income_received);
  assert.equal(earned.money.costs, received.money.costs, 'costs are the same either way');
  for (const o of [earned, received]) assert.equal(o.money.profit, o.money.income - o.money.costs);
  // Earned = completed classes × fee per class (+ extra-class charges), checked against the records.
  const B = require('../../src/business');
  const rows = await db.all(`SELECT e.total_fee, e.total_classes FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id
    WHERE cl.status = 'Completed' AND substr(cl.scheduled_at,1,7) = '2026-10'`);
  const extra = (await db.get(`SELECT COALESCE(SUM(amount),0)::int n FROM payments WHERE stage = 'Extra' AND status IN ('Paid','Pending') AND substr(date,1,7) = '2026-10'`)).n;
  const gst = await require('../../src/billing').business(db);
  if (!(gst.gst_registered && gst.gst_mode === 'inclusive')) assert.equal((await B.earned(db, '2026-10')).net, Math.round(rows.reduce((t, r) => t + r.total_fee / r.total_classes, 0) + extra));
  assert.equal(earned.money.earned_classes, rows.length);

  // Freelance pay: periods, pay days, sums.
  assert.equal((await S.get('/api/freelance-pay')).status, 403);
  assert.equal((await M.get('/api/freelance-pay?period=2026-13-1')).status, 400);
  let r = await M.get('/api/freelance-pay?period=2026-10-1');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.period.from, r.data.period.to, r.data.period.pay_day], ['2026-10-01', '2026-10-15', '2026-10-25']);
  const second = (await M.get('/api/freelance-pay?period=2026-12-2')).data.period;
  assert.deepEqual([second.from, second.to, second.pay_day], ['2026-12-16', '2026-12-31', '2027-01-10']);
  assert.equal(r.data.periods.length, 6);
  for (const t of r.data.teachers) {
    assert.equal(t.owed, t.one_done * r.data.rates.one + t.group_done * r.data.rates.group);
    assert.equal(t.if_all, t.one_booked * r.data.rates.one + t.group_booked * r.data.rates.group);
    assert.ok(t.one_done <= t.one_booked && t.group_done <= t.group_booked);
  }
  const ids = (await db.all(`SELECT id FROM teachers WHERE employment_type = 'Regular'`)).map(x => x.id);
  assert.ok(!r.data.teachers.some(t => ids.includes(t.id)), 'regular teachers stay on the monthly statement');
  assert.equal(r.data.total.owed, r.data.teachers.reduce((a, t) => a + t.owed, 0));
  const one = r.data.teachers.find(t => t.one_booked || t.group_booked);
  if (one) {
    const d = (await M.get(`/api/freelance-pay/${one.id}?period=2026-10-1`)).data;
    assert.equal(d.details.reduce((a, x) => a + x.pay, 0), one.owed);
    const rem = await M.post(`/api/freelance-pay/${one.id}/remind`, { period: '2026-10-1' });
    assert.ok([200, 400].includes(rem.status));
  }
  const xl = await M.get('/api/freelance-pay-export?period=2026-10-1');
  assert.equal(xl.status, 200);
});
