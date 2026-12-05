'use strict';
// Dashboard insights: headline figures with their trend and the charts' data, worked out from the records.
// Manager and Report Viewer see them; Sales and Teachers don't.
const h = require('./harness');
const { assert, ctx, M, S, T1, client, pw } = h;
const test = h.sharedTest(() => {}, () => {});

test('Dashboard insights: figures match the records; who can see them', async () => {
  const { db } = ctx;
  const r = await M.get('/api/dashboard/insights');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const x = r.data; const t = x.today;
  assert.equal(x.months.length, 12); assert.equal(x.months.at(-1), t.slice(0, 7));
  for (const k of ['fees', 'fee_target', 'admissions', 'active', 'attendance', 'renewal']) assert.equal(x[k].length, 12, k);
  // Fees by month and this month so far agree with the Paid payments.
  const paid = (await db.get(`SELECT COALESCE(SUM(amount),0)::int s FROM payments WHERE status = 'Paid' AND substr(date,1,7) = ? AND date <= ?`, [x.months.at(-1), t])).s;
  assert.equal(x.fees.at(-1), paid); assert.equal(x.kpi.fees_mtd, paid);
  const adm = (await db.get(`SELECT COUNT(*)::int n FROM enrollments WHERE renewal_of IS NULL AND substr(admission_date,1,7) = ?`, [x.months.at(-1)])).n;
  assert.equal(x.admissions.at(-1), adm); assert.equal(x.kpi.adm_mtd, adm);
  assert.equal(x.kpi.active_now, x.active.at(-1));
  if (x.kpi.att_30 != null) assert.ok(x.kpi.att_30 >= 0 && x.kpi.att_30 <= 100);
  // Funnel, unpaid fees by age, levels, teachers, sales team.
  assert.deepEqual(x.funnel.map(f => f.label), ['Enquiries', 'Demos booked', 'Demos held', 'Confirmed', 'Admitted']);
  const pending = (await db.get(`SELECT COALESCE(SUM(p.amount),0)::int s FROM payments p JOIN enrollments e ON e.id = p.enrollment_id WHERE p.status = 'Pending' AND e.status <> 'Cancelled'`)).s;
  assert.equal(x.aging.reduce((s, a) => s + a.amount, 0), pending, 'every unpaid fee in one age band');
  const running = (await db.get(`SELECT COUNT(DISTINCT student_id)::int n FROM enrollments WHERE status IN ('Active','Paused') AND graduated_at IS NULL`)).n;
  assert.equal(x.levels.reduce((s, l) => s + l.n, 0) >= running ? true : x.levels.reduce((s, l) => s + l.n, 0) === running, true);
  for (const tc of x.teachers) assert.ok(tc.used >= 0 && tc.name);
  for (const rep of x.reps) assert.ok(rep.conversion == null || (rep.conversion >= 0 && rep.conversion <= 100), JSON.stringify(rep));
  // Who sees it.
  assert.equal((await S.get('/api/dashboard/insights')).status, 403);
  assert.equal((await T1.get('/api/dashboard/insights')).status, 403);
  await M.post('/api/users', { name: 'Insight Viewer', email: 'insv@x.in', password: pw, role: 'viewer' });
  const V = client(); await V.login('insv@x.in');
  assert.equal((await V.get('/api/dashboard/insights')).status, 200);
});
