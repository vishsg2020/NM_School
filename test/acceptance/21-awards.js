'use strict';
// Awards and team ratings: a family thanks the teacher (badges, no money, once a month) and rates the salesperson and
// the Project Manager; the Manager gives spot awards (the person is told), turns a thank-you into a paid spot award once,
// sees the month with totals and CSV; the person sees their awards; the renewal award when switched on.
const h = require('./harness');
const { assert, ctx, M, S, client } = h;
const test = h.sharedTest(() => {}, () => {});

test('Awards: family thank-you and team ratings, spot awards, paid from a thank-you, my awards, CSV, settings', async () => {
  const { db } = ctx;
  const T1 = client(); await T1.login('t1@x.in');
  const t1 = await db.get(`SELECT id, teacher_id FROM users WHERE email = 't1@x.in'`);
  // A family whose child is taught by t1's teacher, with a salesperson.
  const e = await db.get(`SELECT e.*, c.phone FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
    WHERE e.teacher_id = ? AND s.archived_at IS NULL AND c.phone IS NOT NULL ORDER BY e.id DESC LIMIT 1`, [t1.teacher_id]);
  assert.ok(e, 'a student of t1');
  const latest = await db.get('SELECT id FROM enrollments WHERE student_id = ? ORDER BY id DESC LIMIT 1', [e.student_id]);
  assert.equal(latest.id, e.id, 'the latest course is with t1');
  const keepRep = e.sales_rep_id;
  await db.run('UPDATE enrollments SET sales_rep_id = ? WHERE id = ?', [ctx.salesId, e.id]);
  const link = (await M.post(`/api/students/${e.student_id}/family-link`, {})).data;
  const F = client();
  assert.equal((await F.post('/api/family/signin', { phone: e.phone, code: link.code })).status, 200);
  const sid = e.student_id;
  try {
    // Settings (Admin): amounts and the Project Manager.
    assert.equal((await S.get('/api/settings/awards')).status, 403);
    let st = (await M.get('/api/settings/awards')).data;
    assert.deepEqual([st.spot, st.star_month, st.teacher_quarter, st.renewal, st.renewal_auto], [500, 500, 2000, 200, false]);
    assert.equal((await M.put('/api/settings/awards', { ...st, pm_user_id: 999999 })).status, 400);
    assert.equal((await M.put('/api/settings/awards', { spot: 500, star_month: 500, teacher_quarter: 2000, renewal: 200, renewal_auto: false, pm_user_id: ctx.managerId })).status, 200);

    // The family's Feedback tab: teacher, salesperson and Project Manager.
    let team = (await F.get(`/api/family/students/${sid}/team`)).data;
    assert.equal(team.teacher.sent, false); assert.equal(team.badges.length, 5);
    assert.ok(team.sales && team.sales.id === ctx.salesId && team.sales.stars === null);
    assert.ok(team.pm && team.pm.id === ctx.managerId);
    assert.equal((await F.post(`/api/family/students/${sid}/badge`, { badges: ['nonsense'] })).status, 400);
    const before = (await db.get('SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = ?', [t1.id])).n;
    assert.equal((await F.post(`/api/family/students/${sid}/badge`, { badges: ['progress', 'fun', 'progress'], note: 'Reads two-letter words now!' })).status, 201);
    assert.equal((await F.post(`/api/family/students/${sid}/badge`, { badges: ['fun'] })).status, 400, 'once a month per teacher');
    const badge = await db.get(`SELECT * FROM awards WHERE kind = 'parent_badge' AND student_id = ?`, [sid]);
    assert.deepEqual([badge.badges, badge.amount, badge.user_id, badge.teacher_id], ['progress,fun', 0, t1.id, t1.teacher_id]);
    assert.ok((await db.get('SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = ?', [t1.id])).n > before, 'the teacher is told');
    assert.equal((await F.get(`/api/family/students/${sid}/team`)).data.teacher.sent, true);

    // Rate our team (stars and a comment, can be changed).
    assert.equal((await F.post(`/api/family/students/${sid}/team-rating`, { ratings: [] })).status, 400);
    assert.equal((await F.post(`/api/family/students/${sid}/team-rating`, { ratings: [{ role: 'sales', stars: 6 }] })).status, 400);
    assert.equal((await F.post(`/api/family/students/${sid}/team-rating`, { ratings: [{ role: 'sales', stars: 4, comment: 'Quick and clear' }, { role: 'pm', stars: 5 }] })).status, 200);
    assert.equal((await F.post(`/api/family/students/${sid}/team-rating`, { ratings: [{ role: 'sales', stars: 5, comment: 'Very helpful' }] })).status, 200);
    team = (await F.get(`/api/family/students/${sid}/team`)).data;
    assert.deepEqual([team.sales.stars, team.sales.comment, team.pm.stars], [5, 'Very helpful', 5]);
    assert.equal((await client().get(`/api/family/students/${sid}/team`)).status, 401);

    // The teacher sees the thank-you; the Awards page is for the Manager and Admin.
    let mine = (await T1.get('/api/me/awards')).data;
    assert.ok(mine.some(a => a.kind === 'parent_badge' && a.badges.length === 2 && !a.seen_at));
    for (const X of [S, T1]) assert.equal((await X.get('/api/awards')).status, 403);
    let month = (await M.get('/api/awards')).data;
    assert.ok(month.awards.some(a => a.id === badge.id));
    // Ratings count in the month they were given (real time, IST).
    const rated = (await M.get(`/api/awards?month=${new Date(Date.now() + 330 * 60000).toISOString().slice(0, 7)}`)).data;
    assert.ok(rated.ratings.some(r => r.user_id === ctx.salesId && r.avg === 5), JSON.stringify(rated.ratings));
    assert.ok(rated.comments.some(c => c.comment === 'Very helpful'));

    // Make the thank-you a paid spot award (once).
    const paid = await M.post(`/api/awards/${badge.id}/pay`, { amount: 300 });
    assert.equal(paid.status, 201); assert.equal(paid.data.amount, 300); assert.equal(paid.data.user_id, t1.id);
    assert.equal((await M.post(`/api/awards/${badge.id}/pay`, {})).status, 400);

    // Spot awards from the Manager: checks, and the person is told.
    assert.equal((await S.post('/api/awards', { kind: 'spot', person: `u:${ctx.salesId}`, reason: 'x' })).status, 403);
    assert.equal((await M.post('/api/awards', { kind: 'spot', person: `u:${ctx.salesId}` })).status, 400, 'a reason');
    assert.equal((await M.post('/api/awards', { kind: 'teacher_quarter', person: `u:${ctx.salesId}`, reason: 'x' })).status, 400, 'only to a teacher');
    const sBefore = (await db.get('SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = ?', [ctx.salesId])).n;
    const sp = await M.post('/api/awards', { kind: 'star_month', person: `u:${ctx.salesId}`, amount: '', reason: '14 admissions in October' });
    assert.equal(sp.status, 201); assert.equal(sp.data.amount, 500, 'the usual amount');
    assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = ?', [ctx.salesId])).n, sBefore + 1);
    const quiet = await M.post('/api/awards', { kind: 'spot', person: `u:${ctx.salesId}`, amount: 250, reason: 'Covered a shift', notify: false });
    assert.equal(quiet.status, 201);
    assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = ?', [ctx.salesId])).n, sBefore + 1, 'not told');
    const tq = await M.post('/api/awards', { kind: 'teacher_quarter', person: `u:${t1.id}`, reason: 'Best feedback this quarter' });
    assert.equal(tq.data.amount, 2000);

    month = (await M.get('/api/awards')).data;
    const sam = month.totals.find(t => t.person === 'Sam Sales');
    assert.deepEqual([sam.awards, sam.amount], [2, 750]);
    const teach = month.totals.find(t => t.role === 'teacher');
    assert.deepEqual([teach.awards, teach.badges, teach.amount], [2, 1, 2300]);
    assert.ok(month.total >= 3050);
    const csv = await M.raw('/api/awards.csv');
    assert.equal(csv.status, 200); assert.match(await csv.text(), /Star of the month,500/);

    // My awards: Sam sees both; Thank you! hides them from the card.
    mine = (await S.get('/api/me/awards')).data;
    assert.equal(mine.filter(a => !a.seen_at).length, 2);
    assert.equal((await S.post('/api/me/awards/seen', {})).data.n, 2);
    assert.equal((await S.get('/api/me/awards')).data.filter(a => !a.seen_at).length, 0);

    // Remove a mistake (kept in the change history).
    assert.equal((await M.del(`/api/awards/${quiet.data.id}`)).status, 200);
    assert.ok(await db.get(`SELECT 1 AS x FROM audit_events WHERE entity = 'award' AND entity_id = ? AND action = 'removed'`, [quiet.data.id]));

    // Renewal award: off by default; on → once per renewal, to the teacher of the renewed course.
    const { renewalAward } = require('../../src/awards');
    assert.equal(await renewalAward(db, e.id, t1.teacher_id, null), null, 'off');
    await M.put('/api/settings/awards', { spot: 500, star_month: 500, teacher_quarter: 2000, renewal: 200, renewal_auto: true, pm_user_id: ctx.managerId });
    assert.ok(await renewalAward(db, e.id, t1.teacher_id, null));
    assert.ok(!(await renewalAward(db, e.id, t1.teacher_id, null)), 'only once');
    assert.equal((await db.get(`SELECT amount FROM awards WHERE kind = 'renewal' AND enrollment_id = ?`, [e.id])).amount, 200);
  } finally {
    await db.run('UPDATE enrollments SET sales_rep_id = ? WHERE id = ?', [keepRep, e.id]);
    await db.run(`DELETE FROM awards WHERE kind = 'renewal' AND enrollment_id = ?`, [e.id]);
    await M.put('/api/settings/awards', { spot: 500, star_month: 500, teacher_quarter: 2000, renewal: 200, renewal_auto: false, pm_user_id: '' });
  }
});
