'use strict';
// Open meeting links: with the Meet settings permission, new class and pre-test links are made open (no "Ask to join"),
// and the links still in use can be opened in one go. Without the permission the app asks to reconnect.
const h = require('./harness');
const { assert, ctx, M, S } = h;
const test = h.sharedTest(() => {}, () => {});
const google = require('../../src/google');

test('Google Meet: open meeting links setting, reconnect needed without the permission, open the links in use', async () => {
  const { db } = ctx;
  const calls = []; let meetFails = false;
  google.setFetch(async (url, opts = {}) => {
    const u = String(url); const method = opts.method || 'GET';
    calls.push({ method, url: u, body: opts.body });
    const json = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (u.startsWith('https://oauth2.googleapis.com/token')) return json(200, { access_token: 'at', expires_in: 3600 });
    if (u.startsWith('https://meet.googleapis.com/v2/spaces/')) return meetFails ? json(403, { error: { message: 'Permission denied for this account' } }) : json(200, { config: { accessType: 'OPEN' } });
    return json(404, {});
  });
  const set = (k, v) => db.run(`INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [k, v]);
  try {
    assert.ok(google.SCOPES.includes('https://www.googleapis.com/auth/meetings.space.settings'), 'asked for when connecting');
    await set('google_client_id', 'x.apps.googleusercontent.com'); await set('google_client_secret', 's'); await set('google_refresh_token', 'rt');
    await set('google_scopes', 'openid email https://www.googleapis.com/auth/calendar.events');
    let g = (await M.get('/api/settings/google')).data;
    assert.equal(g.connected, true); assert.equal(g.can_open_links, false); assert.equal(g.open_links, false);
    let r = await M.put('/api/settings/google/open-links', { on: true });
    assert.equal(r.status, 400); assert.equal(r.data.code, 'RECONNECT');
    assert.equal((await S.put('/api/settings/google/open-links', { on: true })).status, 403);

    await set('google_scopes', 'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/meetings.space.settings');
    r = await M.put('/api/settings/google/open-links', { on: true }); assert.equal(r.status, 200);
    const e = await db.get(`SELECT id FROM enrollments WHERE status = 'Active' ORDER BY id LIMIT 1`);
    await db.run(`UPDATE enrollments SET meet_link = 'https://meet.google.com/xyz-abcd-efg' WHERE id = ?`, [e.id]);
    g = (await M.get('/api/settings/google')).data;
    assert.equal(g.open_links, true); assert.ok(g.open_candidates >= 1);
    r = await M.post('/api/settings/google/open-existing', {});
    assert.equal(r.status, 200); assert.equal(r.data.failed, 0); assert.equal(r.data.done, r.data.total);
    const patch = calls.find(c => c.url.includes('/spaces/xyz-abcd-efg'));
    assert.ok(patch, 'the space is patched by its meeting code'); assert.equal(patch.method, 'PATCH');
    assert.match(patch.url, /updateMask=config\.accessType/); assert.deepEqual(JSON.parse(patch.body), { config: { accessType: 'OPEN' } });

    // Google refuses (e.g. a personal account): the reason comes back and nothing breaks.
    meetFails = true;
    r = await M.post('/api/settings/google/open-existing', {});
    assert.equal(r.status, 200); assert.ok(r.data.failed >= 1); assert.match(r.data.error, /Permission denied/);
  } finally {
    google.setFetch((...a) => globalThis.fetch(...a));
    await db.run(`DELETE FROM app_settings WHERE key IN ('google_client_id','google_client_secret','google_refresh_token','google_scopes','meet_open_links','meet_open_error')`);
  }
});
