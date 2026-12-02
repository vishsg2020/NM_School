'use strict';
// Sales target and incentive: each admission month's number of new students sets that month's rate (slabs); the rate is
// paid on fees received in the month from those students, later instalments at their own admission month's rate; the
// bonus at the students target (or a target set for that person and month). Each person sees their own; the Manager anyone's.
const h = require('./harness');
const { assert, ctx, M, S, client, hashPassword, pw } = h;
const test = h.sharedTest(() => {}, () => {});

test('Targets: slabs by admission month, later instalments, bonus, override, who sees what, settings checks', async () => {
  const { db } = ctx;
  const rep = (await db.get(`INSERT INTO users (name, email, password_hash, role) VALUES ('Rita Rep', 'rita@x.in', ?, 'sales') RETURNING id`, [hashPassword(pw)])).id;
  const R = client(); await R.login('rita@x.in');
  const studs = (await db.all('SELECT id FROM students ORDER BY id LIMIT 6')).map(s => s.id);
  assert.ok(studs.length >= 6);
  const made = [];
  const enrol = async (sid, date, renewalOf = null) => {
    const e = await db.get(`INSERT INTO enrollments (student_id, course, class_mode, total_classes, teacher_id, start_date, admission_date, total_fee, status, lead_id, sales_rep_id, created_by, renewal_of)
      VALUES (?, 'Starter', '1:1', 10, ?, ?, ?, 15000, 'Completed', 'L-T', ?, ?, ?) RETURNING id`, [sid, ctx.teacherA, date, date, rep, ctx.managerId, renewalOf]);
    made.push(e.id); return e.id;
  };
  const pay = (eid, stage, amount, date, status = 'Paid') => db.run(`INSERT INTO payments (enrollment_id, stage, amount, status, date) VALUES (?, ?, ?, ?, ?)`, [eid, stage, amount, status, date]);
  try {
    // Settings (Admin): checks, then small slabs for the test.
    assert.equal((await S.put('/api/settings/sales-incentive', { students: 3, bonus: 1000, slabs: [] })).status, 403);
    const std = (await M.get('/api/settings/sales-incentive')).data;
    assert.deepEqual([std.students, std.bonus, std.slabs.map(s => s.pct)], [50, 2000, [0, 3, 4, 5]]);
    for (const slabs of [[], [{ from: 2, to: null, pct: 3 }], [{ from: 1, to: 5, pct: 0 }, { from: 7, to: null, pct: 3 }], [{ from: 1, to: 5, pct: 0 }, { from: 6, to: 9, pct: 3 }], [{ from: 1, to: null, pct: 80 }]]) {
      assert.equal((await M.put('/api/settings/sales-incentive', { students: 3, bonus: 1000, slabs })).status, 400, JSON.stringify(slabs));
    }
    assert.equal((await M.put('/api/settings/sales-incentive', { students: 3, bonus: 1000,
      slabs: [{ from: 1, to: 1, pct: 0 }, { from: 2, to: 2, pct: 3 }, { from: 3, to: '', pct: 5 }] })).status, 200);

    // September: 2 students (3%). October: 3 students (5%), plus a renewal (not counted, no incentive).
    const s1 = await enrol(studs[0], '2026-09-10'); const s2 = await enrol(studs[1], '2026-09-20');
    const o1 = await enrol(studs[2], '2026-10-02'); const o2 = await enrol(studs[3], '2026-10-05'); const o3 = await enrol(studs[4], '2026-10-12');
    const rn = await enrol(studs[5], '2026-10-03', s2);
    await pay(s1, 'Advance', 10000, '2026-09-10'); await pay(s1, 'Final', 5000, '2026-10-05'); // the second instalment, in October
    await pay(s2, 'Advance', 4000, '2026-09-20'); await pay(s2, 'Final', 11000, '2026-11-20', 'Pending');
    for (const id of [o1, o2, o3]) await pay(id, 'Advance', 4000, '2026-10-12');
    await pay(rn, 'Advance', 9999, '2026-10-04');

    let t = (await R.get('/api/me/target')).data;
    assert.equal(t.month, '2026-10'); assert.equal(t.user.id, rep);
    assert.deepEqual([t.count, t.target, t.rate, t.next], [3, 3, 5, null]);
    assert.deepEqual(t.rows.map(r => [r.admission_month, r.students, r.rate, r.fees, r.incentive]), [['2026-10', 3, 5, 12000, 600], ['2026-09', 2, 3, 5000, 150]]);
    assert.deepEqual([t.fees, t.incentive, t.bonus, t.total], [17000, 750, 1000, 1750]);
    assert.equal(t.students.length, 3); assert.equal(t.history.length, 6);
    assert.deepEqual(t.history.slice(-2).map(x => [x.month, x.students, x.rate]), [['2026-09', 2, 3], ['2026-10', 3, 5]]);
    assert.ok(t.pace && t.pace.day === 15 && t.pace.days === 31);

    t = (await R.get('/api/me/target?month=2026-09')).data;
    assert.deepEqual([t.count, t.rate, t.fees, t.incentive, t.bonus, t.pace], [2, 3, 14000, 420, 0, null]);
    assert.deepEqual(t.next, { at: 3, pct: 5, need: 1 });
    assert.equal((await R.get('/api/me/target?month=2027-01')).data.month, '2026-10', 'no future months');

    // A target set for this person and month (Calls → Summary & targets) replaces the usual one.
    assert.equal((await M.put('/api/targets', { month: '2026-10', user_id: rep, target_count: 4 })).status, 200);
    t = (await R.get('/api/me/target')).data;
    assert.deepEqual([t.target, t.target_from, t.bonus, t.to_target, t.total], [4, 'override', 0, 1, 750]);

    // Who sees what.
    assert.equal((await S.get(`/api/me/target?user=${rep}`)).status, 403);
    assert.equal((await M.get(`/api/me/target?user=${rep}`)).data.incentive, 750);
    assert.equal((await S.get('/api/targets/incentives')).status, 403);
    const all = (await M.get('/api/targets/incentives?month=2026-10')).data.reps;
    assert.deepEqual((({ count, incentive, total }) => ({ count, incentive, total }))(all.find(r => r.user_id === rep)), { count: 3, incentive: 750, total: 750 });
    const T1 = client(); await T1.login('t1@x.in');
    assert.equal((await T1.get('/api/me/target')).status, 403, 'teachers have no Calls');
    assert.ok(await db.get(`SELECT 1 AS x FROM audit_events WHERE entity = 'settings' AND action = 'sales_incentive'`));
  } finally {
    await db.run('DELETE FROM payments WHERE enrollment_id = ANY(?::int[])', [made]);
    await db.run('UPDATE enrollments SET renewal_of = NULL WHERE id = ANY(?::int[])', [made]);
    await db.run('DELETE FROM enrollments WHERE id = ANY(?::int[])', [made]);
    await db.run('DELETE FROM rep_targets WHERE user_id = ?', [rep]);
    await M.put('/api/settings/sales-incentive', { students: 50, bonus: 2000, slabs: [{ from: 1, to: 10, pct: 0 }, { from: 11, to: 25, pct: 3 }, { from: 26, to: 40, pct: 4 }, { from: 41, to: '', pct: 5 }] });
  }
});
