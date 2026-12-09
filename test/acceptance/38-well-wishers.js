'use strict';
// Well-wishers (Dec 2026): the team adds happy families with labels; a teacher can suggest a "happy family" and the
// Manager adds or sets it aside; things to share (news the team adds, or an event from Offers & events) go to the
// well-wishers in their group one by one, each contact kept; Today shows what is still to share. Teachers never see the list.
const h = require('./harness');
const { assert, ctx, M, S, client, pw } = h;
const test = h.sharedTest(() => {}, () => {});

test('Well-wishers: labels, a teacher\'s happy family, sharing an event and news', async () => {
  const { db, salesId } = ctx;
  const hours = [1, 2, 3, 4, 5, 6].map(d => ({ weekday: d, start_time: '15:00', end_time: '21:00' }));
  const T = (await M.post('/api/teachers', { name: 'Hema Happy', employment_type: 'Freelance', supports_1to1: true, hours })).data.id;
  const admit = async (first, phone, key, time) => {
    const c = (await S.post('/api/candidates', { last_name: 'Wish', first_name: first, age: 8, phone, parent_name: `${first}'s Amma`, sales_rep_id: salesId, onboarding: 'direct', target_at: '2026-10-16T17:00' })).data;
    const r = await M.post('/api/admissions', { candidate_id: c.id, course: 'Starter', class_mode: '1:1', teacher_id: T, start_date: '2026-10-19', slot_days: [2], slot_time: time,
      total_classes: 10, total_fee: 2250, idempotency_key: key, plan: [{ amount: 2250, status: 'Pending', date: '2026-10-19' }] });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    return r.data.student_id;
  };
  const s1 = await admit('Lekha', '+91 98470 50001', 'ww-1', '16:00');
  const s2 = await admit('Manu', '+971 50 111 2222', 'ww-2', '17:00');
  const s3 = await admit('Nimmi', '+44 7700 900333', 'ww-3', '18:00');

  // Labels: four to start; only the Admin changes them, and renaming keeps the families' labels.
  let r = await M.get('/api/ww-labels');
  assert.deepEqual(r.data.map(l => l.key), ['testimonial', 'events', 'support', 'refer']);

  // The team adds a family.
  r = await M.put(`/api/students/${s1}/well-wisher`, { labels: ['testimonial', 'events', 'nope'], note: 'Mother sends voice notes after every class' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.deepEqual(r.data.labels, ['testimonial', 'events'], 'unknown labels dropped');
  assert.deepEqual((await M.get(`/api/students/${s1}`)).data.well_wisher, { labels: ['testimonial', 'events'] });
  assert.equal((await S.put(`/api/students/${s2}/well-wisher`, { labels: [] })).status, 403, 'Sales cannot');

  // A teacher suggests a happy family (their own student only); the Manager sees it on Today and adds it.
  assert.equal((await M.post('/api/users', { name: 'Hema Happy', email: 'hema@x.in', password: pw, role: 'teacher', teacher_id: T })).status, 201);
  const Tc = client(); await Tc.login('hema@x.in');
  assert.equal((await Tc.get('/api/well-wishers')).status, 403, 'teachers never see the list');
  assert.equal((await Tc.post(`/api/students/${s2}/happy-family`, {})).status, 400, 'a note is needed');
  r = await Tc.post(`/api/students/${s2}/happy-family`, { note: 'Thanks me after every class' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal((await Tc.post(`/api/students/${s2}/happy-family`, { note: 'again' })).status, 409);
  assert.equal((await Tc.post(`/api/students/${s1}/happy-family`, { note: 'x' })).status, 409, 'already a well-wisher');
  assert.equal((await Tc.get(`/api/students/${s2}`)).data.happy_family, 'sent');
  assert.equal((await Tc.get(`/api/students/${s2}`)).data.well_wisher, undefined);
  assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE kind = 'ww_suggest' AND title = 'Hema Happy: Manu Wish''s family is very happy'`));
  let today = (await M.get('/api/today')).data;
  let card = today.items.find(i => i.label === 'Happy family');
  assert.ok(card, 'Happy family card'); assert.equal(card.action.student, s2); assert.match(card.sub, /Hema Happy: “Thanks me after every class”/);
  assert.ok(today.groups.some(g => g.key === 'wellwishers' && g.count >= 1));
  r = await M.put(`/api/students/${s2}/well-wisher`, { labels: ['events', 'support'], note: 'Hema: thanks me after every class' });
  assert.equal(r.status, 200);
  assert.equal((await db.get('SELECT status FROM well_wisher_suggestions WHERE student_id = ?', [s2])).status, 'Added');
  assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE kind = 'ww_suggest_decided' AND title LIKE 'Thank you: Manu Wish%'`));
  assert.equal((await Tc.get(`/api/students/${s2}`)).data.happy_family, 'yes');
  // Not now on another suggestion.
  assert.equal((await Tc.post(`/api/students/${s3}/happy-family`, { note: 'Always early' })).status, 201);
  const sug = (await M.get('/api/well-wishers')).data.suggestions.find(g => g.student_id === s3);
  assert.equal((await M.post(`/api/ww-suggestions/${sug.id}/decline`, {})).status, 200);
  assert.ok(!(await M.get('/api/today')).data.items.some(i => i.label === 'Happy family'));

  // An event in Offers & events shared with families labelled Real events -> a Today card until each is reached.
  r = await M.post('/api/offers', { kind: 'event', title: 'Christmas family meet', body: 'In Kochi.', event_at: '2026-10-25T16:00', ww_share: 'events' });
  assert.equal(r.status, 201, JSON.stringify(r.data)); const offerId = r.data.id;
  assert.equal((await M.post('/api/offers', { kind: 'news', title: 'x', ww_share: 'bogus' })).status, 400);
  assert.equal((await M.get('/api/offers')).data.offers.find(o => o.id === offerId).ww_audience, 'events');
  let page = (await M.get('/api/well-wishers')).data;
  let sh = page.shares.find(x => x.offer_id === offerId);
  assert.equal(sh.total, 2); assert.equal(sh.left, 2);
  today = (await M.get('/api/today')).data;
  card = today.items.find(i => i.label === 'Share with well-wishers' && i.action.id === sh.id);
  assert.ok(card); assert.match(card.sub, /2 of 2 still to reach/); assert.equal(card.action.label, 'Start');
  const round = (await M.get(`/api/ww-shares/${sh.id}`)).data;
  assert.match(round.message, /Christmas family meet on Sun 25 Oct at 4:00 PM \(IST\).*In Kochi\./);
  assert.deepEqual(round.people.map(p => p.name), ['Lekha Wish', 'Manu Wish']);
  assert.equal(round.people[0].fill.parent, "Lekha's"); assert.equal(round.people[0].fill.child, 'Lekha');
  assert.equal((await M.post(`/api/ww-shares/${sh.id}/contact`, { student_id: s1, outcome: 'WhatsApp' })).status, 200);
  assert.equal((await M.post(`/api/ww-shares/${sh.id}/contact`, { student_id: s3, outcome: 'Called' })).status, 404, 'not a well-wisher');
  today = (await M.get('/api/today')).data;
  card = today.items.find(i => i.label === 'Share with well-wishers' && i.action.id === sh.id);
  assert.match(card.sub, /1 of 2 still to reach · 1 done/); assert.equal(card.action.label, 'Continue');
  assert.equal((await M.post(`/api/ww-shares/${sh.id}/contact`, { student_id: s2, outcome: 'Called', note: 'Coming with 4 people' })).status, 200);
  assert.ok(!(await M.get('/api/today')).data.items.some(i => i.action.type === 'ww_share' && i.action.id === sh.id), 'done: no card');
  page = (await M.get('/api/well-wishers')).data;
  const manu = page.people.find(p => p.student_id === s2);
  assert.equal(manu.last_outcome, 'Called'); assert.equal(manu.last_title, 'Christmas family meet');
  const hist = (await M.get(`/api/students/${s2}/well-wisher`)).data.history;
  assert.equal(hist[0].note, 'Coming with 4 people');
  // Editing the offer keeps the share in step; untick before anyone is reached removes it.
  assert.equal((await M.put(`/api/offers/${offerId}`, { kind: 'event', title: 'Christmas family meet in Kochi', event_at: '2026-10-25T16:00', ww_share: 'all' })).status, 200);
  assert.equal((await db.get('SELECT title, audience FROM ww_shares WHERE id = ?', [sh.id])).title, 'Christmas family meet in Kochi');

  // News the team adds, for all well-wishers; closing it takes it off Today.
  r = await M.post('/api/ww-shares', { kind: 'news', title: 'Nalla Malayalam on Manorama News', audience: 'all' });
  assert.equal(r.status, 201, JSON.stringify(r.data)); const news = r.data.id;
  assert.match(r.data.message, /Hello \{parent\}! .*hear it first: Nalla Malayalam on Manorama News\./);
  assert.equal((await M.post('/api/ww-shares', { kind: 'event', title: 'No date' })).status, 400);
  assert.ok((await M.get('/api/today')).data.items.some(i => i.action.type === 'ww_share' && i.action.id === news));
  assert.equal((await M.put(`/api/ww-shares/${news}`, { close: true })).status, 200);
  assert.ok(!(await M.get('/api/today')).data.items.some(i => i.action.type === 'ww_share' && i.action.id === news));
  assert.ok((await M.get('/api/well-wishers')).data.closed.some(x => x.id === news));

  // Labels: the Manager cannot change them; the Admin renames one (families keep it) and adds one.
  const Mg = client();
  assert.equal((await M.post('/api/users', { name: 'Wish Manager', email: 'wishm@x.in', password: pw, role: 'manager' })).status, 201);
  await Mg.login('wishm@x.in');
  assert.equal((await Mg.get('/api/well-wishers')).status, 200);
  assert.equal((await Mg.put('/api/settings/ww-labels', { labels: [{ name: 'x' }] })).status, 403);
  r = await M.put('/api/settings/ww-labels', { labels: [{ key: 'testimonial', name: 'Video testimonial', hint: '' }, { key: 'events', name: 'Real events' }, { name: 'Onam volunteer' }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.map(l => l.key), ['testimonial', 'events', 'l1']);
  assert.equal((await M.put('/api/settings/ww-labels', { labels: [] })).status, 400);
  assert.equal((await M.get('/api/well-wishers')).data.labels[0].name, 'Video testimonial');

  // Removing a family keeps what was shared with them.
  assert.equal((await M.del(`/api/students/${s1}/well-wisher`)).status, 200);
  assert.ok(!(await M.get('/api/well-wishers')).data.people.some(p => p.student_id === s1));
  assert.ok(await db.get('SELECT 1 AS x FROM ww_share_contacts WHERE student_id = ?', [s1]));
});
