'use strict';
// Dec 2026: Sales see their own students and chase fees; fee follow-ups keep date, how and status; Pay now in the family
// app from 3 days before a fee is due (links made automatically); the progress (Monitor) page is on for every student
// and in the family app; the device check asks Meet or WhatsApp and sits on Home until done; class WhatsApp group helper.
const h = require('./harness');
const { assert, ctx, M, S, client, pw, anon } = h;
const test = h.sharedTest(() => {}, () => {});

test('Sales: own students only, chasing fees, follow-up status', async () => {
  const { db, salesId } = ctx;
  const hours = [1, 2, 3, 4, 5, 6].map(d => ({ weekday: d, start_time: '15:00', end_time: '21:00' }));
  const T = (await M.post('/api/teachers', { name: 'Kala Chase', employment_type: 'Freelance', supports_1to1: true, hours })).data.id;
  assert.equal((await M.post('/api/users', { name: 'Other Rep', email: 'rep2@x.in', password: pw, role: 'sales' })).status, 201);
  const rep2 = (await db.get(`SELECT id FROM users WHERE email = 'rep2@x.in'`)).id;
  const admit = async (first, phone, rep, key, time) => {
    const c = (await M.post('/api/candidates', { last_name: 'Chase', first_name: first, age: 8, phone, parent_name: `${first}'s Amma`, sales_rep_id: rep, onboarding: 'direct', target_at: '2026-10-16T17:00' })).data;
    const r = await M.post('/api/admissions', { candidate_id: c.id, course: 'Starter', class_mode: '1:1', teacher_id: T, start_date: '2026-10-19', slot_days: [3], slot_time: time,
      total_classes: 10, total_fee: 2000, idempotency_key: key, plan: [{ amount: 1000, status: 'Pending', date: '2026-10-14' }, { amount: 1000, status: 'Pending', date: '2026-11-20' }] });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    return { sid: r.data.student_id, eid: r.data.enrollment_id || r.data.id };
  };
  const mine = await admit('Ravi', '+91 98470 60001', salesId, 'ch-1', '16:00');
  const theirs = await admit('Sita', '+91 98470 60002', rep2, 'ch-2', '17:00');

  // Sales: their own student's page (view), not another rep's; their own fees only.
  let r = await S.get('/api/students');
  assert.ok(r.data.some(x => x.id === mine.sid)); assert.ok(!r.data.some(x => x.id === theirs.sid), 'not another rep’s student');
  assert.equal((await S.get(`/api/students/${mine.sid}`)).status, 200);
  assert.equal((await S.get(`/api/students/${theirs.sid}`)).status, 404);
  assert.equal((await S.post(`/api/students/${mine.sid}/flag`, { note: 'x' })).status, 403, 'view only');
  r = await S.get('/api/payments');
  assert.equal(r.status, 200);
  assert.ok(r.data.rows.some(x => x.student_id === mine.sid) && !r.data.rows.some(x => x.student_id === theirs.sid), 'own fees only');
  assert.equal(r.data.summary.students, new Set(r.data.rows.map(x => x.student_id)).size);
  const fee = r.data.rows.find(x => x.date === '2026-10-14');
  const other = (await M.get('/api/payments')).data.rows.find(x => x.student_id === theirs.sid);
  assert.equal((await S.post(`/api/payments/${other.id}/notes`, { note: 'x' })).status, 404);
  // Chase: reminders and follow-ups yes; recording a payment no.
  assert.equal((await S.post(`/api/payments/${fee.id}/reminders`, {})).status, 201);
  assert.equal((await S.patch(`/api/payments/${fee.id}`, { status: 'Paid', date: '2026-10-15', method: 'UPI' })).status, 403);
  assert.equal((await S.post(`/api/payments/${fee.id}/notes`, { contacted_on: '2026-10-15', how: 'call', follow_status: 'Nope' })).status, 400);
  assert.equal((await S.post(`/api/payments/${fee.id}/notes`, { contacted_on: '2026-12-30', how: 'call', follow_status: 'Promised to pay' })).status, 400, 'not in the future');
  r = await S.post(`/api/payments/${fee.id}/notes`, { contacted_on: '2026-10-15', how: 'call', follow_status: 'Promised to pay', note: 'After salary', next_date: '2026-10-20' });
  assert.equal(r.status, 201, JSON.stringify(r.data)); assert.equal(r.data.last_status, 'Promised to pay'); assert.equal(r.data.last_contacted_on, '2026-10-15');
  const fu = (await S.get(`/api/payments/${fee.id}/followups`)).data;
  assert.equal(fu[0].how, 'Phone call'); assert.equal(fu[0].follow_status, 'Promised to pay'); assert.equal(fu[1].how, 'WhatsApp reminder');
  const row = (await M.get('/api/payments')).data.rows.find(x => x.id === fee.id);
  assert.equal(row.last_status, 'Promised to pay'); assert.equal(row.next_date, '2026-10-20');
  // Roles & access lists Chase fees; the Admin can take it away.
  const grid = (await M.get('/api/access')).data;
  assert.ok(JSON.stringify(grid).includes('"chase"'), 'Chase fees area shown');
});

test('Parent app: Pay now with automatic links, progress page, device check, class group', async () => {
  const { db, salesId } = ctx;
  const rzp = require('../../src/razorpay');
  const PL = require('../../src/paylinks');
  const hours = [1, 2, 3, 4, 5, 6].map(d => ({ weekday: d, start_time: '15:00', end_time: '21:00' }));
  const T = (await M.post('/api/teachers', { name: 'Lata Pay', employment_type: 'Freelance', supports_1to1: true, hours, phone: '+91 98470 70000' })).data.id;
  const c = (await M.post('/api/candidates', { last_name: 'Payer', first_name: 'Arun', age: 9, phone: '+971 50 222 3344', parent_name: 'Devi Payer', sales_rep_id: salesId, onboarding: 'direct', target_at: '2026-10-16T17:00' })).data;
  const ad = await M.post('/api/admissions', { candidate_id: c.id, course: 'Starter', class_mode: '1:1', teacher_id: T, start_date: '2026-10-19', slot_days: [4], slot_time: '18:00',
    total_classes: 10, total_fee: 3000, idempotency_key: 'pay-1', plan: [{ amount: 1000, status: 'Pending', date: '2026-10-16' }, { amount: 1000, status: 'Pending', date: '2026-10-30' }, { amount: 1000, status: 'Pending', date: '2026-10-12' }] });
  assert.equal(ad.status, 201, JSON.stringify(ad.data));
  const sid = ad.data.student_id; let r;
  const pays = (await db.all('SELECT p.id, p.date FROM payments p JOIN enrollments e ON e.id = p.enrollment_id WHERE e.student_id = ? ORDER BY p.date', [sid]));
  const [late, soon, later] = pays; // 12 Oct (overdue), 16 Oct (in 1 day), 30 Oct (in 15 days); today is 15 Oct

  // Progress page: on for every student without switching it on; the family app has it too.
  let fam = (await M.get(`/api/students/${sid}/family`)).data;
  assert.ok(fam.links.monitor && fam.links.monitor.token, 'Monitor on by itself');
  const mon = fam.links.monitor.token;
  assert.equal((await anon.get(`/api/public/monitor/${mon}`)).status, 200);
  assert.equal((await M.post(`/api/students/${sid}/monitor-link`, { off: true })).status, 200);
  assert.equal((await M.get(`/api/students/${sid}/family`)).data.links.monitor, null, 'switched off stays off');
  const on = (await M.post(`/api/students/${sid}/monitor-link`, {})).data.token;
  assert.ok(on);

  // Family app.
  const code = (await M.post(`/api/students/${sid}/family-link`, {})).data.code;
  const F = client();
  assert.equal((await F.post('/api/family/signin', { phone: '+971 50 222 3344', code })).status, 200);
  let me = (await F.get('/api/family/me')).data.students.find(k => k.id === sid);
  assert.equal(me.progress, on);
  assert.ok(me.device && me.device.token && !me.device.done_at, 'device check waiting (Home card)');
  assert.equal(me.class_group, null);

  // Device check: Google Meet or WhatsApp, shown to the team.
  assert.equal((await anon.post(`/api/public/device-check/${me.device.token}`, { result: 'pass', checks: { camera: { s: 'ok', text: 'ok' } }, info: { platform: 'whatsapp', device: 'Laptop' } })).status, 200);
  me = (await F.get('/api/family/me')).data.students.find(k => k.id === sid);
  assert.ok(me.device.done_at); assert.equal(me.device.platform, 'whatsapp');
  const st = (await M.get(`/api/students/${sid}`)).data;
  assert.equal(st.device_check.details.info.platform, 'whatsapp');

  // Class WhatsApp group helper: who to add, then the link (the same as the onboarding group link).
  let g = (await M.get(`/api/students/${sid}/class-group`)).data;
  assert.match(g.name, /^Arun · Malayalam class/);
  assert.deepEqual(g.members.map(m => m.phone), ['+971 50 222 3344', '+91 98470 70000', '+91 96452 09001']);
  assert.equal((await M.put(`/api/students/${sid}/class-group`, { url: 'nope' })).status, 400);
  assert.equal((await M.put(`/api/students/${sid}/class-group`, { url: 'https://chat.whatsapp.com/AbCdEfGhIjKlMn' })).status, 200);
  assert.equal((await db.get('SELECT whatsapp_link FROM candidates WHERE id = ?', [c.id])).whatsapp_link, 'https://chat.whatsapp.com/AbCdEfGhIjKlMn');
  assert.equal((await F.get('/api/family/me')).data.students.find(k => k.id === sid).class_group, 'https://chat.whatsapp.com/AbCdEfGhIjKlMn');
  assert.equal((await S.put(`/api/students/${sid}/class-group`, { url: '' })).status, 403, 'the Manager sets it');

  // Pay now: nothing without live online payments; with them, from 3 days before (and overdue); links made each hour.
  const share = me.course.page;
  let pg = (await anon.get(`/api/public/student/${share}`)).data;
  assert.ok(pg.payments.every(p => !p.can_pay), 'not live yet');
  const calls = []; let n = 0;
  rzp.setFetch(async (url, opts = {}) => {
    calls.push(url); const j = (s, b) => ({ ok: s < 300, status: s, json: async () => b });
    if (url.endsWith('/payment_links') && opts.method === 'POST') { n++; return j(200, { id: `plink_auto${n}`, short_url: `https://rzp.io/i/auto${n}`, status: 'created' }); }
    if (url.includes('/cancel')) return j(200, { status: 'cancelled' });
    return j(200, { items: [] });
  });
  const keep = { id: process.env.RAZORPAY_KEY_ID, s: process.env.RAZORPAY_KEY_SECRET };
  const live = await db.get(`SELECT value FROM app_settings WHERE key = 'payments_live'`);
  try {
    process.env.RAZORPAY_KEY_ID = 'rzp_live_auto1'; process.env.RAZORPAY_KEY_SECRET = 'sec';
    await db.run(`INSERT INTO app_settings (key, value) VALUES ('payments_live', '{"live":true}') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    pg = (await anon.get(`/api/public/student/${share}`)).data;
    const by = id => pg.payments.find(p => p.id === id);
    assert.equal(by(late.id).can_pay, true, 'overdue'); assert.equal(by(soon.id).can_pay, true, 'due in 1 day');
    assert.equal(by(later.id).can_pay, false); assert.equal(by(later.id).opens_on, '2026-10-27');
    const made = await PL.autoLinks(db, { base: 'https://online.example' });
    assert.ok(made >= 2, `made ${made}`);
    const links = await db.all('SELECT payment_id FROM payment_links WHERE payment_id = ANY(?::int[]) AND status = ?', [[late.id, soon.id, later.id], 'created']);
    assert.deepEqual(links.map(l => l.payment_id).sort(), [late.id, soon.id].sort(), 'only fees due within 3 days');
    assert.equal(await PL.autoLinks(db, {}) >= 0, true);
    assert.equal((await db.get('SELECT COUNT(*)::int n FROM payment_links WHERE payment_id = ?', [soon.id])).n, 1, 'not made twice');
    r = await anon.post(`/api/public/student/${share}/pay/${soon.id}`, {});
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.match(r.data.url, /^https:\/\/rzp\.io\/i\/auto/);
    // Switched off: a fee that already has a link can still be paid; others can't.
    await db.run(`UPDATE app_settings SET value = '{"live":false}' WHERE key = 'payments_live'`);
    pg = (await anon.get(`/api/public/student/${share}`)).data;
    assert.equal(pg.payments.find(p => p.id === soon.id).can_pay, true, 'link already made');
    assert.equal(pg.payments.find(p => p.id === later.id).can_pay, false);
    assert.equal((await anon.post(`/api/public/student/${share}/pay/${later.id}`, {})).status, 404);
    assert.equal(await PL.autoLinks(db, {}), 0, 'nothing made while not live');
  } finally {
    process.env.RAZORPAY_KEY_ID = keep.id || ''; process.env.RAZORPAY_KEY_SECRET = keep.s || '';
    if (!keep.id) delete process.env.RAZORPAY_KEY_ID; if (!keep.s) delete process.env.RAZORPAY_KEY_SECRET;
    if (live) await db.run(`UPDATE app_settings SET value = ? WHERE key = 'payments_live'`, [live.value]); else await db.run(`DELETE FROM app_settings WHERE key = 'payments_live'`);
  }
});
