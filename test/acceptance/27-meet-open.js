'use strict';
// Open meeting links: Google Calendar's own Meet rooms can't be changed by an app ("Permission denied on resource
// MeetingSpace"), so with the setting on the app makes each room itself through the Meet REST API with
// accessType OPEN (no "Ask to join") and puts it on the calendar event. Links already in use get new open links.
const h = require('./harness');
const { assert, ctx, M, S } = h;
const test = h.sharedTest(() => {}, () => {});
const google = require('../../src/google');

test('Google Meet: open links are rooms the app makes (OPEN), put on the calendar event; links in use get new open links', async () => {
  const { db } = ctx;
  const calls = []; let meetFails = false; let calRejectsRoom = false; let n = 0;
  google.setFetch(async (url, opts = {}) => {
    const u = String(url); const method = opts.method || 'GET';
    let body = null; try { body = opts.body ? JSON.parse(opts.body) : null; } catch { body = null; }
    calls.push({ method, url: u, body });
    const json = (status, b) => ({ ok: status < 300, status, json: async () => b });
    if (u.startsWith('https://oauth2.googleapis.com/token')) return json(200, { access_token: 'at', expires_in: 3600 });
    if (u === 'https://meet.googleapis.com/v2/spaces' && method === 'POST') {
      if (meetFails) return json(403, { error: { message: 'Permission denied for this account' } });
      n++; const ch = String.fromCharCode(97 + n); const code = `abc-defg-h${ch}${ch}`;
      return json(200, { name: `spaces/sp${n}`, meetingCode: code, meetingUri: `https://meet.google.com/${code}`, config: { accessType: 'OPEN' } });
    }
    if (u.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events')) {
      if (method === 'POST' && body && body.conferenceData && body.conferenceData.conferenceId && calRejectsRoom) return json(400, { error: { message: 'Invalid conference' } });
      if (method === 'POST' && body && body.conferenceData && body.conferenceData.createRequest) return json(200, { id: 'ev-cal', hangoutLink: 'https://meet.google.com/cal-askj-oin' });
      if (method === 'POST') return json(200, { id: `ev-${calls.length}`, ...(body.conferenceData ? { hangoutLink: body.conferenceData.entryPoints[0].uri } : {}) });
      if (method === 'PATCH') return json(200, { id: 'ev-x' });
      if (method === 'DELETE') return json(204, null);
    }
    return json(404, {});
  });
  const set = (k, v) => db.run(`INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [k, v]);
  const phone = () => '92' + Math.floor(1e7 + Math.random() * 8e7);
  const demo = (first, at) => S.post('/api/candidates', { first_name: first, last_name: 'Meet', age: 30, phone: phone(), sales_rep_id: ctx.salesId, onboarding: 'demo', pretest_at: at, time_confirmation: 'Confirmed' });
  try {
    assert.ok(google.SCOPES.includes('https://www.googleapis.com/auth/meetings.space.created'), 'asked for when connecting');
    await set('google_client_id', 'x.apps.googleusercontent.com'); await set('google_client_secret', 's'); await set('google_refresh_token', 'rt');
    await set('google_scopes', 'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/meetings.space.settings');
    let g = (await M.get('/api/settings/google')).data;
    assert.equal(g.connected, true); assert.equal(g.can_open_links, false, 'the old permission is not enough');
    let r = await M.put('/api/settings/google/open-links', { on: true });
    assert.equal(r.status, 400); assert.equal(r.data.code, 'RECONNECT');
    assert.equal((await S.put('/api/settings/google/open-links', { on: true })).status, 403);

    // Setting off: Calendar makes the room as before.
    r = await demo('Plain', '2026-12-20T10:00');
    assert.equal(r.status, 201); assert.ok(!r.data.meet_error && !r.data.meet_status, JSON.stringify([r.data.meet_error, r.data.meet_status, calls.map(c => c.method + ' ' + c.url)])); assert.equal(r.data.meet_link, 'https://meet.google.com/cal-askj-oin');
    assert.ok(!calls.some(c => c.url === 'https://meet.googleapis.com/v2/spaces'), 'no Meet API call');

    await set('google_scopes', 'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/meetings.space.created');
    r = await M.put('/api/settings/google/open-links', { on: true }); assert.equal(r.status, 200);

    // Setting on: an OPEN room made by the app, put on the calendar event.
    calls.length = 0;
    r = await demo('Open', '2026-12-21T10:00');
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const sp = calls.find(c => c.url === 'https://meet.googleapis.com/v2/spaces');
    assert.ok(sp); assert.equal(sp.method, 'POST'); assert.deepEqual(sp.body, { config: { accessType: 'OPEN' } });
    const ev = calls.find(c => c.method === 'POST' && c.url.includes('/calendar/v3/'));
    assert.equal(ev.body.conferenceData.conferenceId, r.data.meet_link.split('/').pop()); assert.equal(ev.body.location, r.data.meet_link);
    assert.match(r.data.meet_link, /^https:\/\/meet\.google\.com\/abc-defg-h[a-z]{2}$/);

    // Calendar won't take the room: the event is still made, with the open link in its place and notes.
    calRejectsRoom = true; calls.length = 0;
    r = await demo('Fallback', '2026-12-22T10:00');
    assert.equal(r.status, 201); assert.match(r.data.meet_link, /abc-defg-h/);
    const evs = calls.filter(c => c.method === 'POST' && c.url.includes('/calendar/v3/'));
    assert.equal(evs.length, 2); assert.equal(evs[1].body.conferenceData, undefined); assert.match(evs[1].body.description, /Join: https:\/\/meet\.google\.com\/abc/);
    calRejectsRoom = false;

    // Links already in use (made by Calendar) get new open links on the same event; a group's shared link once.
    const e = await db.get(`SELECT id FROM enrollments WHERE status = 'Active' ORDER BY id LIMIT 1`);
    await db.run(`UPDATE enrollments SET meet_link = 'https://meet.google.com/xyz-abcd-efg', meet_event_id = 'ev-old' WHERE id = ?`, [e.id]);
    g = (await M.get('/api/settings/google')).data;
    assert.equal(g.open_links, true); assert.ok(g.open_candidates >= 1);
    calls.length = 0;
    r = await M.post('/api/settings/google/open-existing', {});
    assert.equal(r.status, 200); assert.equal(r.data.failed, 0); assert.equal(r.data.done, r.data.total);
    const now = (await db.get('SELECT meet_link FROM enrollments WHERE id = ?', [e.id])).meet_link;
    assert.match(now, /abc-defg-h/, 'a new open link');
    const patch = calls.find(c => c.method === 'PATCH' && c.url.includes('/events/ev-old'));
    assert.ok(patch); assert.equal(patch.body.location, now); assert.equal(patch.body.conferenceData.entryPoints[0].uri, now);

    // Google refuses (e.g. the API is off): the booking still gets Calendar's room and the reason shows in Settings.
    meetFails = true;
    r = await demo('Refused', '2026-12-23T10:00');
    assert.equal(r.status, 201); assert.equal(r.data.meet_link, 'https://meet.google.com/cal-askj-oin');
    g = (await M.get('/api/settings/google')).data;
    assert.match(g.open_error, /Permission denied/);
    r = await M.post('/api/settings/google/open-existing', {});
    assert.equal(r.status, 200); assert.ok(r.data.failed >= 1); assert.match(r.data.error, /Permission denied/);
  } finally {
    google.setFetch((...a) => globalThis.fetch(...a));
    await db.run(`DELETE FROM app_settings WHERE key IN ('google_client_id','google_client_secret','google_refresh_token','google_scopes','meet_open_links','meet_open_error')`);
    await db.run(`UPDATE candidates SET meet_link = NULL, meet_event_id = NULL WHERE last_name = 'Meet'`);
  }
});
