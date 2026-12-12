'use strict';
// Dec 2026: the Business page (Admin only): money for a month (fees received against every cost), costs the Admin enters
// (ads by channel, named costs that can repeat), sales salaries, the Advisor's suggestions (Not now… and plans), plans on
// the owner's Today, and the 30-day "did it work" check.
const h = require('./harness');
const { assert, ctx, M, S, anon, pw } = h;
const test = h.sharedTest(() => {}, () => {});

test('Business: Admin only; costs, sales salary and the month figures', async () => {
  const { db, salesId } = ctx;
  // Admin only.
  assert.equal((await S.get('/api/business')).status, 403);
  assert.equal((await S.post('/api/business/costs', { month: '2026-10', kind: 'ads', channel: 'meta', amount: 100 })).status, 403);
  assert.equal((await anon.get('/api/business')).status, 401);

  // Monthly salary: kept for Sales only.
  assert.equal((await M.patch(`/api/users/${salesId}`, { monthly_salary: 20000 })).status, 200);
  let users = (await M.get('/api/users')).data;
  assert.equal(users.find(u => u.id === salesId).monthly_salary, 20000);
  assert.equal((await M.post('/api/users', { name: 'Viewer Pay', email: 'vpay@x.in', password: pw, role: 'viewer', monthly_salary: 9000 })).status, 201);
  assert.equal((await db.get(`SELECT monthly_salary FROM users WHERE email = 'vpay@x.in'`)).monthly_salary, null, 'not for other roles');
  assert.equal((await M.patch(`/api/users/${salesId}`, { monthly_salary: -5 })).status, 400);

  // Costs: checked, then added.
  assert.equal((await M.post('/api/business/costs', { month: '2026-10', kind: 'other', amount: 500 })).status, 400, 'a named cost needs a name');
  assert.equal((await M.post('/api/business/costs', { month: '2026-10', kind: 'ads', channel: 'meta', amount: 0 })).status, 400);
  assert.equal((await M.post('/api/business/costs', { month: 'Oct', kind: 'ads', amount: 10 })).status, 400);
  const ad = (await M.post('/api/business/costs', { month: '2026-10', kind: 'ads', channel: 'google', amount: 10000, note: 'Search' })).data;
  const canva = (await M.post('/api/business/costs', { month: '2026-09', kind: 'other', name: 'Canva Pro', amount: 1300, repeats: true })).data;
  assert.ok(ad.id && canva.id);

  let r = await M.get('/api/business?month=2026-10');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const line = (o, k) => o.money.lines.find(l => l.key === k).amount;
  assert.equal(line(r.data.overview, 'ads'), 10000);
  assert.equal(line(r.data.overview, 'other'), 1300, 'a repeating cost counts in later months');
  assert.ok(line(r.data.overview, 'sales_salary') >= 20000);
  const o = r.data.overview;
  assert.equal(o.money.costs, o.money.lines.reduce((a, l) => a + l.amount, 0));
  assert.equal(o.money.profit, o.money.income - o.money.costs);
  assert.equal(o.trend.length, 12);
  assert.equal(o.trend[11].month, '2026-10');
  assert.ok(!('teacher_pay' in o.money), 'pay details stay on the pay statement');
  assert.ok(Array.isArray(r.data.marketing.funnel) && r.data.marketing.funnel.length === 7);
  assert.ok(r.data.marketing.reps.some(x => x.id === salesId && x.pay >= 20000));
  assert.ok(Array.isArray(r.data.advisor.suggestions) && Array.isArray(r.data.advisor.calendar));
  // A future month is shown as this month.
  assert.equal((await M.get('/api/business?month=2030-01')).data.overview.month, '2026-10');

  // Stop the repeating cost from October: September keeps it.
  assert.equal((await M.put(`/api/business/costs/${canva.id}`, { stop_month: '2026-09' })).status, 400, 'stop after it started');
  assert.equal((await M.put(`/api/business/costs/${canva.id}`, { stop_month: '2026-10' })).status, 200);
  assert.equal((await M.get('/api/business/costs?month=2026-10')).data.filter(c => c.kind === 'other').length, 0);
  assert.equal((await M.get('/api/business/costs?month=2026-09')).data.find(c => c.id === canva.id).amount, 1300);
  // Edit and delete.
  assert.equal((await M.put(`/api/business/costs/${ad.id}`, { amount: 12000 })).status, 200);
  r = await M.get('/api/business?month=2026-10');
  assert.equal(line(r.data.overview, 'ads'), 12000, 'the figures follow a changed cost');
  assert.equal((await M.del(`/api/business/costs/${ad.id}`)).status, 200);
  assert.equal((await M.get('/api/business/costs?month=2026-10')).data.length, 0);
});

test('Advisor: Not now, plans on Today, the 30-day check', async () => {
  const { db, salesId, managerId } = ctx;
  let r;
  let adv = (await M.get('/api/business')).data.advisor;
  // Enter costs and salaries when none are entered: the Advisor says so (salary for the other rep is still missing).
  const s = adv.suggestions[0];
  assert.ok(s && s.key && s.title && s.why, 'at least one suggestion on the test data');
  for (const x of adv.suggestions) { assert.ok(['sales', 'marketing', 'business', 'money'].includes(x.lens)); assert.ok(['quick', 'project'].includes(x.effort)); }

  // Not now: hidden, listed under dismissed, and back when shown again.
  assert.equal((await M.post('/api/business/advisor/dismiss', { key: s.key, days: 30, reason: 'Already on it' })).status, 200);
  adv = (await M.get('/api/business')).data.advisor;
  assert.ok(!adv.suggestions.some(x => x.key === s.key));
  assert.equal(adv.dismissed.find(x => x.key === s.key).reason, 'Already on it');
  assert.equal((await S.post('/api/business/advisor/dismiss', { key: s.key })).status, 403);
  assert.equal((await M.del(`/api/business/advisor/dismiss/${encodeURIComponent(s.key)}`)).status, 200);
  adv = (await M.get('/api/business')).data.advisor;
  assert.ok(adv.suggestions.some(x => x.key === s.key));

  // Make it a plan for the sales rep: the figure is noted now, and it shows on their Today.
  assert.equal((await M.post('/api/business/plans', { title: 'x', owner_id: 999999 })).status, 400);
  r = await M.post('/api/business/plans', { title: 'Follow up the quiet leads', owner_id: salesId, due: '2026-10-15', rule_key: s.key, why: s.why, metric: 'renewal_rate', note: 'Start with the oldest' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const planId = r.data.id;
  const free = (await M.post('/api/business/plans', { title: 'Visit the Dubai association' })).data.id;
  adv = (await M.get('/api/business')).data.advisor;
  assert.equal(adv.suggestions.find(x => x.key === s.key).planned, true);
  assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE user_id = ? AND kind = 'advisor_plan'`, [salesId]), 'the owner is told');
  let today = (await S.get('/api/today')).data;
  const card = today.items.find(i => i.kind === 'plan' && i.action.id === planId);
  assert.ok(card, 'on the owner’s Today');
  assert.equal(card.bucket, 'today');
  assert.ok(today.groups.some(g => g.key === 'plans'));
  assert.ok(!(await M.get('/api/today')).data.items.some(i => i.kind === 'plan' && i.action.id === planId), 'not on someone else’s Today');

  // The owner marks it started, then done; the Admin is told. Others cannot.
  assert.equal((await S.post(`/api/plans/${free}/status`, { status: 'Done' })).status, 404, 'not their plan');
  assert.equal((await S.post(`/api/plans/${planId}/status`, { status: 'Dropped' })).status, 400);
  assert.equal((await S.post(`/api/plans/${planId}/status`, { status: 'In progress' })).status, 200);
  assert.equal((await S.post(`/api/plans/${planId}/status`, { status: 'Done' })).status, 200);
  assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE user_id = ? AND kind = 'advisor_plan' AND title LIKE 'Plan done%'`, [managerId]));
  today = (await S.get('/api/today')).data;
  assert.ok(!today.items.some(i => i.kind === 'plan' && i.action.id === planId), 'done plans leave Today');

  // Admin edits a plan.
  assert.equal((await M.put(`/api/business/plans/${free}`, { status: 'Nope' })).status, 400);
  assert.equal((await M.put(`/api/business/plans/${free}`, { status: 'Dropped', note: 'Not this year' })).status, 200);

  // 30 days on, the figure is checked once against the figure when it was made.
  await db.run(`UPDATE advisor_plans SET created_at = ? WHERE id = ?`, [new Date(Date.now() - 40 * 864e5).toISOString(), planId]);
  let plans = (await M.get('/api/business/plans')).data;
  let p = plans.find(x => x.id === planId);
  assert.equal(p.status, 'Done');
  assert.equal(p.metric_label, 'Renewal rate (%)');
  if (p.baseline != null) { assert.ok(p.checked_at, 'checked'); assert.equal(typeof p.worked, 'boolean'); }
  assert.equal(plans.find(x => x.id === free).checked_at, null, 'a dropped plan or one without a figure is not checked');
  assert.equal((await S.get('/api/business/plans')).status, 403);
});
