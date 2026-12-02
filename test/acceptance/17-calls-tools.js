'use strict';
// Tele team tools: quick date buttons in Log a call; best time to call (Summary & targets); WhatsApp to many families.
const h = require('./harness');
const { assert, ctx } = h;
const test = h.sharedTest(() => {}, () => {});

test('Log a call: Tomorrow / In 3 days / In a week fill the call-back date (IST), the time stays optional', async () => {
  const js = await (await fetch(ctx.base + '/js/pages/calls.js')).text();
  for (const [n, l] of [[1, 'Tomorrow'], [3, 'In 3 days'], [7, 'In a week']]) assert.ok(js.includes(`[${n}, '${l}']`), l);
  assert.match(js, /addDays\(todayLocal\(\), Number\(b\.dataset\.days\)\)/, 'counted from today in IST');
  const core = await (await fetch(ctx.base + '/js/core.js')).text();
  assert.match(core, /timeZone: 'Asia\/Kolkata'/, 'todayLocal is the IST day');
});

test('Best time to call: answered share by weekday and hour, in IST / family time / one country, with advice; Manager and Admin only', async () => {
  const { db } = ctx;
  const { bestTimes, countryOf } = require('../../src/best-time');
  // Worked out from the records: 30 UAE calls on Saturdays 6:30 PM Dubai (14:30 UTC) answered, 30 on Tuesdays 10 AM not.
  const rows = [];
  for (let i = 0; i < 30; i++) rows.push({ called_at: '2026-10-10T14:30:00.000Z', response: i < 24 ? 'Interested' : 'Not Available', phone: '+971 50 111 2222', family_tz: null });
  for (let i = 0; i < 30; i++) rows.push({ called_at: '2026-10-13T06:00:00.000Z', response: 'Not Available', phone: '+971 50 333 4444', family_tz: null });
  for (let i = 0; i < 5; i++) rows.push({ called_at: '2026-10-13T06:00:00.000Z', response: 'Connected', phone: '+1 415 555 0100', family_tz: null }); // US: zone unknown
  let r = bestTimes(rows, { view: 'family' });
  const sat = r.cells.find(c => c.day === 5 && c.hour === 18);
  assert.deepEqual([sat.calls, sat.answered, sat.pct], [30, 24, 80], 'Saturday 6 PM Dubai time');
  assert.equal(r.skipped, 5, 'US numbers without a known zone are left out of family time');
  assert.match(r.advice[0], /^Gulf families answer most on Saturday, 5–7 PM their time|^Gulf families answer most on Saturday, 6–8 PM their time/);
  r = bestTimes(rows, { view: 'ist' });
  assert.ok(r.cells.find(c => c.day === 5 && c.hour === 20), '6:30 PM Dubai = 8 PM IST');
  assert.equal(r.calls, 65, 'IST shows every call');
  r = bestTimes(rows, { view: 'country', country: '971' });
  assert.equal(r.calls, 60);
  assert.deepEqual(r.countries.map(c => c.code), ['971', '1']);
  assert.equal(countryOf('9847000000')[1], 'India', 'a local number is Indian');
  assert.equal(bestTimes(rows.slice(0, 2)).cells[0].pct, null, 'too few calls in a cell');

  // The API: Manager and Admin only; shown once 200 calls are logged.
  const S = h.S; const M = h.M;
  assert.equal((await S.get('/api/calls/best-times')).status, 403);
  const before = (await db.get(`SELECT COUNT(*)::int AS n FROM lead_calls WHERE action = 'Called' AND response IS NOT NULL`)).n;
  if (before < 200) {
    const d = (await M.get('/api/calls/best-times')).data;
    assert.deepEqual([d.enough, d.total, d.need], [false, before, 200]);
    const lead = await db.get(`INSERT INTO leads (phone, phone_norm, name, category) VALUES ('+971 50 999 0000', '971509990000', 'Best Time Lead', 'Online Course') RETURNING id`);
    for (let i = 0; i < 200 - before; i++) {
      await db.run(`INSERT INTO lead_calls (lead_id, called_at, response) VALUES (?, ?, ?)`,
        [lead.id, new Date(Date.now() - (i % 20) * 864e5).toISOString(), i % 3 ? 'Interested' : 'Not Available']);
    }
  }
  const d = (await M.get('/api/calls/best-times?period=3m&view=country&country=971')).data;
  assert.equal(d.enough, true); assert.ok(d.calls > 0); assert.ok(Array.isArray(d.cells)); assert.ok(Array.isArray(d.advice));
  assert.equal(d.view, 'country');
  assert.equal((await M.get('/api/calls/best-times?rep=999999')).data.calls, 0, 'the rep filter');
});

test('WhatsApp to many families: messages with fill-ins, families with the 30-day flag, Opened / Skipped kept; never for teachers', async () => {
  const { db } = ctx; const { M, S, client } = h;
  const T1 = client(); await T1.login('t1@x.in');
  let r = await M.get('/api/wa-rounds/messages');
  assert.equal(r.status, 200); assert.ok(r.data.texts.renewal.includes('{child}')); assert.ok(r.data.fees.length > 20, 'Fees & courses uses the fees message');
  assert.equal((await T1.get('/api/wa-rounds/messages')).status, 403, 'teachers never get this');
  // Wording is kept in Settings (Admin).
  assert.equal((await S.put('/api/settings/wa-messages', { renewal: 'x' })).status, 403);
  r = await M.put('/api/settings/wa-messages', { renewal: 'Hi {parent}, {child} has {left} left in {course} with {teacher}. {link}', event: '', after_course: '' });
  assert.equal(r.status, 200); assert.match(r.data.event, /event/, 'empty → default text');

  const st = await db.all(`SELECT s.id FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.archived_at IS NULL AND c.phone IS NOT NULL ORDER BY s.id LIMIT 2`);
  assert.equal(st.length, 2);
  const ids = st.map(x => x.id);
  r = await M.post('/api/wa-rounds/families', { type: 'students', ids, kind: 'renewal' });
  assert.equal(r.status, 200); assert.equal(r.data.families.length, 2);
  const f = r.data.families[0];
  assert.ok(f.phone && f.fill.parent && f.fill.child); assert.match(f.fill.link, /\/s\/|nallamalayalam/);
  assert.equal(f.last_sent, null);
  assert.equal((await T1.post('/api/wa-rounds/families', { type: 'students', ids, kind: 'renewal' })).status, 403);

  // Event news only for families who chose WhatsApp.
  await db.run(`UPDATE students SET events_optin = 'yes', events_channels = 'email' WHERE id = ?`, [ids[0]]);
  await db.run(`UPDATE students SET events_optin = 'yes', events_channels = 'whatsapp,email' WHERE id = ?`, [ids[1]]);
  r = await M.post('/api/wa-rounds/families', { type: 'students', ids, kind: 'event' });
  assert.match(r.data.families[0].excluded, /WhatsApp/); assert.equal(r.data.families[1].excluded, null);

  // Opened and Skipped are kept; the same kind within 30 days is flagged (another kind isn't).
  assert.equal((await M.post('/api/wa-rounds/mark', { type: 'student', id: ids[0], kind: 'renewal', outcome: 'Opened', list: 'finishing' })).status, 201);
  assert.equal((await M.post('/api/wa-rounds/mark', { type: 'student', id: ids[1], kind: 'renewal', outcome: 'Skipped', list: 'finishing' })).status, 201);
  r = await M.post('/api/wa-rounds/families', { type: 'students', ids, kind: 'renewal' });
  assert.ok(r.data.families[0].last_sent, 'sent in the last 30 days'); assert.equal(r.data.families[1].last_sent, null, 'skipped is not "sent"');
  assert.equal((await M.post('/api/wa-rounds/families', { type: 'students', ids, kind: 'after_course' })).data.families[0].last_sent, null);
  assert.ok(await db.get(`SELECT 1 AS x FROM audit_events WHERE entity = 'student' AND entity_id = ? AND action = 'whatsapp_opened'`, [ids[0]]), 'on the student history');
  await db.run(`UPDATE wa_sends SET at = ? WHERE student_id = ?`, [new Date(Date.now() - 31 * 864e5).toISOString(), ids[0]]);
  assert.equal((await M.post('/api/wa-rounds/families', { type: 'students', ids, kind: 'renewal' })).data.families[0].last_sent, null, 'older than 30 days');
  assert.equal((await M.post('/api/wa-rounds/mark', { type: 'student', id: ids[0], kind: 'renewal', outcome: 'Sent' })).status, 400);

  // Leads from the Calls lists (Sales see their own and unassigned leads).
  const lead = await db.get(`INSERT INTO leads (phone, phone_norm, name, category) VALUES ('+91 98470 11111', '919847011111', 'Round Lead', 'Online Course') RETURNING id`);
  r = await S.post('/api/wa-rounds/families', { type: 'leads', ids: [lead.id], kind: 'fees' });
  assert.equal(r.status, 200); assert.equal(r.data.families[0].name, 'Round Lead'); assert.equal(r.data.families[0].excluded, null);
  assert.equal((await S.post('/api/wa-rounds/mark', { type: 'lead', id: lead.id, kind: 'fees', outcome: 'Opened', list: 'later' })).status, 201);
  assert.ok((await S.post('/api/wa-rounds/families', { type: 'leads', ids: [lead.id], kind: 'fees' })).data.families[0].last_sent);
  // Counted in Feature use as a timed form.
  assert.match(await (await fetch(ctx.base + '/js/app.js')).text(), /'wa-form'/);
});
