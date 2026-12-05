'use strict';
// Royalty payments: what is owed since the last payment (fees received × rate, month by month), "Mark paid till today",
// the receiver approves from a WhatsApp link (last 4 digits of his number) or says what's not right; the academy answers
// and a new link goes; "Paid till" moves only on approval. Report Viewer sees it but can't record.
const h = require('./harness');
const { assert, ctx, M, S, client, pw } = h;
const test = h.sharedTest(() => {}, () => {});

test('Royalty payments: owed, mark paid till today, approval link with last 4 digits, query and answer', async () => {
  const { db } = ctx;
  const saved = await db.all(`SELECT key, value FROM app_settings WHERE key IN ('royalty_rates', 'royalty_payee_phone')`);
  await db.run(`DELETE FROM app_settings WHERE key IN ('royalty_rates', 'royalty_payee_phone')`);
  let r = await M.put('/api/settings/royalty', { from: '2026-09', rate: 20, payee: 'Ajay', payee_phone: '+91 98470 55443' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await M.get('/api/settings/royalty')).data.payee_phone, '+91 98470 55443');
  assert.equal((await M.put('/api/settings/royalty', { from: '2026-09', rate: 20, payee: 'Ajay', payee_phone: '123' })).status, 400);

  const sumPaid = async (a, b) => (await db.get(`SELECT COALESCE(SUM(amount),0)::int s, COUNT(*)::int n FROM payments WHERE status = 'Paid' AND date >= ? AND date <= ?`, [a, b]));
  let led = (await M.get('/api/royalty/ledger')).data;
  assert.equal(led.next_from, '2026-09-01'); assert.equal(led.paid_till, null); assert.equal(led.payee, 'Ajay'); assert.equal(led.phone_set, true);
  const all = await sumPaid('2026-09-01', '2026-10-15');
  assert.equal(led.owed.fees_received, all.s); assert.equal(led.owed.royalty, Math.round(all.s * 0.2)); assert.equal(led.owed.to, '2026-10-15');

  // Record September: the quote, the link, the WhatsApp message.
  const sep = await sumPaid('2026-09-01', '2026-09-30');
  const q = (await M.get('/api/royalty/quote?to=2026-09-30')).data;
  assert.equal(q.royalty, Math.round(sep.s * 0.2)); assert.equal(q.rate, '20');
  assert.equal((await M.post('/api/royalty/payments', { period_to: '2026-10-20', amount: 1, paid_on: '2026-10-15', method: 'UPI' })).status, 400, 'not after today');
  r = await M.post('/api/royalty/payments', { period_to: '2026-09-30', amount: q.royalty, paid_on: '2026-10-02', method: 'Bank Transfer', reference: 'UTR1' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.match(r.data.message, /last 4 digits/); assert.equal(r.data.phone, '+91 98470 55443');
  const tok1 = r.data.url.split('/r/')[1]; const id1 = r.data.payment.id;
  assert.equal(r.data.payment.status, 'waiting');
  // Nothing double-counted: the next period starts on 1 Oct; Sep can't be recorded again.
  assert.equal((await M.get('/api/royalty/ledger')).data.next_from, '2026-10-01');
  assert.equal((await M.post('/api/royalty/payments', { period_to: '2026-09-15', amount: 1, paid_on: '2026-10-02', method: 'UPI' })).status, 400);

  // The receiver's page: masked number, wrong digits, then approve.
  const A = client();
  let p = (await A.get(`/api/public/royalty/${tok1}`)).data;
  assert.equal(p.status, 'waiting'); assert.equal(p.amount, q.royalty); assert.ok(p.number.startsWith('+91 ')); assert.ok(!p.number.includes('5443'));
  r = await A.post(`/api/public/royalty/${tok1}`, { last4: '1111', action: 'approve' });
  assert.equal(r.status, 400); assert.match(r.data.error, /last 4 digits/);
  r = await A.post(`/api/public/royalty/${tok1}`, { last4: '5443', action: 'approve' });
  assert.equal(r.status, 200); assert.equal(r.data.status, 'approved');
  assert.equal((await A.post(`/api/public/royalty/${tok1}`, { last4: '5443', action: 'approve' })).status, 404, 'the link is used up');
  led = (await M.get('/api/royalty/ledger')).data;
  assert.equal(led.paid_till, '2026-09-30'); assert.equal(led.rows[0].status, 'approved');
  assert.ok((await db.get(`SELECT 1 AS x FROM notifications WHERE kind = 'royalty' AND title LIKE 'Ajay approved%'`)), 'Admin and Manager are told');

  // Mark paid till today, a short payment: he queries it; the academy answers with the right amount; new link; approved.
  const oct = await sumPaid('2026-10-01', '2026-10-15');
  r = await M.post('/api/royalty/payments', { period_to: '2026-10-15', amount: Math.max(0, Math.round(oct.s * 0.2) - 100), paid_on: '2026-10-15', method: 'UPI' });
  assert.equal(r.status, 201); const tok2 = r.data.url.split('/r/')[1]; const id2 = r.data.payment.id;
  r = await A.post(`/api/public/royalty/${tok2}`, { last4: '5443', action: 'query' });
  assert.equal(r.status, 400, 'a query needs a note');
  r = await A.post(`/api/public/royalty/${tok2}`, { last4: '5443', action: 'query', note: '₹100 short' });
  assert.equal(r.data.status, 'queried');
  led = (await M.get('/api/royalty/ledger')).data;
  assert.equal(led.paid_till, '2026-09-30', 'not moved by a queried payment'); assert.equal(led.queried, 1);
  assert.equal((await M.post(`/api/royalty/payments/${id2}/link`, {})).status, 400, 'answer first');
  r = await M.post(`/api/royalty/payments/${id2}/answer`, { answer: 'Sent the ₹100 today', amount: Math.round(oct.s * 0.2) });
  assert.equal(r.status, 200); const tok3 = r.data.url.split('/r/')[1];
  assert.equal((await A.get(`/api/public/royalty/${tok2}`)).status, 404, 'the old link stops');
  p = (await A.get(`/api/public/royalty/${tok3}`)).data; assert.equal(p.answer, 'Sent the ₹100 today'); assert.equal(p.amount, Math.round(oct.s * 0.2));
  assert.equal((await A.post(`/api/public/royalty/${tok3}`, { last4: '5443', action: 'approve' })).data.status, 'approved');
  assert.equal((await M.get('/api/royalty/ledger')).data.paid_till, '2026-10-15');

  // An approved payment can't be cancelled; too many wrong digits lock a link.
  assert.equal((await M.post(`/api/royalty/payments/${id1}/cancel`, { reason: 'x' })).status, 400);
  await db.run(`DELETE FROM royalty_payments`); // a fresh start for the lock check
  r = await M.post('/api/royalty/payments', { period_to: '2026-09-30', amount: 10, paid_on: '2026-10-02', method: 'UPI' });
  const tok4 = r.data.url.split('/r/')[1];
  for (let i = 0; i < 5; i++) await A.post(`/api/public/royalty/${tok4}`, { last4: '0000', action: 'approve' });
  assert.equal((await A.get(`/api/public/royalty/${tok4}`)).data.locked, true);
  assert.equal((await A.post(`/api/public/royalty/${tok4}`, { last4: '5443', action: 'approve' })).status, 400);
  r = await M.post(`/api/royalty/payments/${r.data.payment.id}/link`, {});
  assert.equal(r.status, 200, 'a new link unlocks');
  assert.equal((await A.post(`/api/public/royalty/${r.data.url.split('/r/')[1]}`, { last4: '5443', action: 'approve' })).status, 200);

  // Sales can't see it; a Report Viewer sees it but can't record.
  assert.equal((await S.get('/api/royalty/ledger')).status, 403);
  await M.post('/api/users', { name: 'Roy Viewer', email: 'royv@x.in', password: pw, role: 'viewer' });
  const V = client(); await V.login('royv@x.in');
  assert.equal((await V.get('/api/royalty/ledger')).status, 200);
  assert.equal((await V.post('/api/royalty/payments', { period_to: '2026-10-15', amount: 1, paid_on: '2026-10-15', method: 'UPI' })).status, 403);
  await db.run(`DELETE FROM royalty_payments`);
  await db.run(`DELETE FROM app_settings WHERE key IN ('royalty_rates', 'royalty_payee_phone')`);
  for (const x of saved) await db.run(`INSERT INTO app_settings (key, value) VALUES (?, ?)`, [x.key, x.value]);
});
