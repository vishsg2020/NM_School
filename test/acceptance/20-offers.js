'use strict';
// Offers & events in the family login: the team adds events, offers and news (Settings → Offers & events); families see
// the live ones on the Offers tab (dates and "running course only" respected), tap "I'm interested", and the team sees who.
// Refer a friend: the card and the WhatsApp message come from the setting.
const h = require('./harness');
const { assert, ctx, M, S, client } = h;
const test = h.sharedTest(() => {}, () => {});

test('Offers tab: events with interest, dates and audience, refer a friend; only the team manages them', async () => {
  const { db } = ctx;
  const T1 = client(); await T1.login('t1@x.in');
  const e = await db.get(`SELECT e.*, c.phone FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
    WHERE e.status = 'Active' AND s.archived_at IS NULL AND c.phone IS NOT NULL ORDER BY e.id LIMIT 1`);
  const link = (await M.post(`/api/students/${e.student_id}/family-link`, {})).data;
  const F = client();
  assert.equal((await F.post('/api/family/signin', { phone: e.phone, code: link.code })).status, 200);

  // Only the Manager/Admin manage them; checks on what is saved.
  for (const X of [S, T1]) assert.equal((await X.post('/api/offers', { kind: 'offer', title: 'x' })).status, 403);
  assert.equal((await M.post('/api/offers', { kind: 'event', title: 'No date' })).status, 400, 'an event needs its date');
  assert.equal((await M.post('/api/offers', { kind: 'offer', title: 'Bad link', link_url: 'javascript:alert(1)' })).status, 400);
  assert.equal((await M.post('/api/offers', { kind: 'offer', title: 'Bad dates', starts_on: '2026-10-20', ends_on: '2026-10-10' })).status, 400);

  const ev = (await M.post('/api/offers', { kind: 'event', title: 'Story hour', body: 'Online', event_at: '2026-10-25T19:00', audience: 'all' })).data;
  const past = (await M.post('/api/offers', { kind: 'event', title: 'Old event', event_at: '2026-10-01T19:00' })).data;
  const later = (await M.post('/api/offers', { kind: 'offer', title: 'Not yet', starts_on: '2026-11-01' })).data;
  const ended = (await M.post('/api/offers', { kind: 'news', title: 'Over', ends_on: '2026-10-14' })).data;
  const off = (await M.post('/api/offers', { kind: 'offer', title: 'Switched off', active: false })).data;
  const act = (await M.post('/api/offers', { kind: 'offer', title: 'Running course only', audience: 'active', link_url: 'https://www.nallamalayalam.in/', link_label: 'See' })).data;
  assert.ok(ev.id && act.id);

  let o = (await F.get('/api/family/offers')).data;
  const titles = o.offers.map(x => x.title);
  assert.ok(titles.includes('Story hour') && titles.includes('Running course only'), titles.join());
  for (const t of ['Old event', 'Not yet', 'Over', 'Switched off']) assert.ok(!titles.includes(t), t);
  assert.ok(o.referral && o.referral.friend_pct === 5 && o.referral.reward === 500);
  assert.doesNotMatch(o.referral.message, /\{child\}|\{parent\}|\{friend_pct\}/, 'filled in');
  assert.ok(Array.isArray(o.gifts) && typeof o.shop_url === 'string');

  // "I'm interested": once per family, can be undone; the team sees who.
  assert.equal((await F.post(`/api/family/offers/${ev.id}/interest`, {})).status, 200);
  assert.equal((await F.post(`/api/family/offers/${ev.id}/interest`, {})).status, 200, 'twice is fine');
  assert.equal((await F.post(`/api/family/offers/${past.id}/interest`, {})).status, 404, 'not for one they cannot see');
  o = (await F.get('/api/family/offers')).data;
  assert.equal(o.offers.find(x => x.id === ev.id).interested, true);
  let list = (await M.get('/api/offers')).data;
  assert.equal(list.offers.find(x => x.id === ev.id).interested, 1);
  const who = (await M.get(`/api/offers/${ev.id}/interested`)).data;
  assert.equal(who.length, 1); assert.ok(who[0].phone);
  assert.equal((await S.get(`/api/offers/${ev.id}/interested`)).status, 403);
  await F.post(`/api/family/offers/${ev.id}/interest`, { interested: false });
  assert.equal((await M.get(`/api/offers/${ev.id}/interested`)).data.length, 0);

  // "Families with a running course": hidden once the family has none.
  await db.run(`UPDATE enrollments SET status = 'Completed' WHERE student_id = ? AND status = 'Active'`, [e.student_id]);
  const others = await db.get(`SELECT COUNT(*)::int AS n FROM enrollments en JOIN students s ON s.id = en.student_id JOIN candidates c ON c.id = s.candidate_id
    WHERE en.status = 'Active' AND right(c.phone_norm, 9) = right(?, 9)`, [e.phone.replace(/\D/g, '')]);
  try {
    if (!others.n) assert.ok(!(await F.get('/api/family/offers')).data.offers.some(x => x.id === act.id));
  } finally { await db.run(`UPDATE enrollments SET status = 'Active' WHERE id = ?`, [e.id]); }

  // Edit and remove; Refer a friend switched off and changed.
  assert.equal((await M.put(`/api/offers/${later.id}`, { kind: 'offer', title: 'Now on', starts_on: '' })).status, 200);
  assert.ok((await F.get('/api/family/offers')).data.offers.some(x => x.title === 'Now on'));
  assert.equal((await M.put('/api/settings/referral', { on: false, friend_pct: 10, reward: 0, message: 'Join us, {parent} sent you' })).status, 200);
  assert.equal((await F.get('/api/family/offers')).data.referral, null);
  await M.put('/api/settings/referral', { on: true, friend_pct: 10, reward: 0, message: 'Join us, {parent} sent you' });
  o = (await F.get('/api/family/offers')).data;
  assert.equal(o.referral.friend_pct, 10); assert.doesNotMatch(o.referral.message, /\{parent\}/);
  await M.put('/api/settings/referral', { on: true, friend_pct: 5, reward: 500, message: '' });
  for (const x of [ev, past, later, ended, off, act]) assert.equal((await M.del(`/api/offers/${x.id}`)).status, 200);
  assert.ok(await db.get(`SELECT 1 AS x FROM audit_events WHERE entity = 'family_offer' AND action = 'deleted'`));
  assert.equal((await F.get('/api/family/offers')).data.offers.length, 0);
  assert.equal((await client().get('/api/family/offers')).status, 401);
});
