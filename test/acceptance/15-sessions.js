'use strict';
// Staff sign-ins: Settings → Users shows where a login is signed in, with Sign out everywhere (Admin, also during Demo time,
// also ending NM Office sign-ins); My account's Sign out my other devices keeps the current one. Both are recorded.
const http = require('http');
const h = require('./harness');
const { assert, ctx, client, M, S, hashPassword, pw } = h;
const test = h.sharedTest(() => {}, () => {});

function fakeOffice() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = ''; req.on('data', c => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}'); seen.push({ path: req.url, body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/api/ext/v1/sso/exchange') return res.end(JSON.stringify({ email: body.ticket.split('|')[0], name: 'X', session_id: body.ticket.split('|')[1], expires_at: new Date(Date.now() + 864e6).toISOString(), check_after_seconds: 300 }));
      if (req.url === '/api/ext/v1/sso/session') return res.end(JSON.stringify({ valid: true, email: 'dev-user@x.in', expires_at: new Date(Date.now() + 864e6).toISOString(), check_after_seconds: 300 }));
      res.end(JSON.stringify({ ok: true }));
    });
  });
  return { server, seen };
}

test('Signed-in devices: see them, sign out my other devices, Admin signs someone out everywhere (NM Office too, Demo time too)', async () => {
  const { db, base } = ctx;
  const uid = (await db.get(`INSERT INTO users (name, email, password_hash, role) VALUES ('Devi Devices', 'dev-user@x.in', ?, 'sales') RETURNING id`, [hashPassword(pw)])).id;
  const f = fakeOffice(); await new Promise(r => f.server.listen(0, r));
  process.env.NM_OFFICE_URL = `http://127.0.0.1:${f.server.address().port}`; process.env.NM_OFFICE_SSO_KEY = 'test-sso-key';
  try {
    // A sign-in from an iPhone records "iPhone · Safari" (from the browser's User-Agent).
    const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
    const phone = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app', Origin: base, 'User-Agent': ua },
      body: JSON.stringify({ email: 'dev-user@x.in', password: pw }) });
    assert.equal(phone.status, 200);
    const phoneCookie = phone.headers.get('set-cookie').split(';')[0];
    const asPhone = u => fetch(base + u, { headers: { Cookie: phoneCookie } });
    const A = client(); await A.login('dev-user@x.in');
    const B = client(); await B.login('dev-user@x.in');
    const C = client(); assert.equal((await C.post('/api/sso/exchange', { ticket: 'dev-user@x.in|nm-77' })).status, 200, 'one sign-in through NM Office');

    // My account: four devices, this one marked; nothing secret in the answer.
    let r = await A.get('/api/me/sessions');
    assert.equal(r.status, 200); assert.equal(r.data.length, 4);
    assert.equal(r.data.filter(d => d.this_device).length, 1);
    assert.ok(r.data.some(d => d.device === 'iPhone · Safari'));
    assert.ok(r.data.some(d => d.via_nm_office));
    assert.ok(!JSON.stringify(r.data).includes('token') && !JSON.stringify(r.data).includes('nm-77'), 'no session token or NM Office id');

    // Sign out my other devices: A stays, the others end; the NM Office sign-in ends there too.
    r = await A.post('/api/me/sessions/sign-out-others', {});
    assert.equal(r.status, 200); assert.equal(r.data.signed_out, 3);
    assert.equal((await A.get('/api/me')).status, 200, 'this device stays');
    assert.equal((await B.get('/api/me')).status, 401);
    assert.equal((await C.get('/api/me')).status, 401);
    assert.equal((await asPhone('/api/me')).status, 401);
    assert.ok(f.seen.some(x => x.path === '/api/ext/v1/sso/signout' && x.body.session_id === 'nm-77'), 'NM Office told');
    assert.ok(await db.get(`SELECT 1 AS x FROM audit_events WHERE entity = 'user' AND entity_id = ? AND action = 'signed_out_other_devices'`, [uid]));
    assert.equal((await db.get(`SELECT COUNT(*)::int AS n FROM users WHERE id = ? AND password_hash IS NOT NULL`, [uid])).n, 1, 'password unchanged');
    assert.equal((await A.login('dev-user@x.in')).status, 200, 'same password still works');

    // Settings → Users (Admin only): where they are signed in, and Sign out everywhere.
    const D = client(); await D.login('dev-user@x.in');
    assert.equal((await S.get(`/api/users/${uid}/sessions`)).status, 403);
    assert.equal((await S.post(`/api/users/${uid}/sign-out`, {})).status, 403);
    r = await M.get(`/api/users/${uid}/sessions`);
    assert.equal(r.status, 200); assert.ok(r.data.length >= 2);
    assert.equal(r.data.some(d => d.this_device), false, "the Admin's own device isn't one of theirs");

    // During Demo time it still works (other user changes stay locked).
    assert.equal((await M.post('/api/demo-time/start', {})).status, 200);
    try {
      assert.equal((await M.patch(`/api/users/${uid}`, { name: 'Changed' })).status, 423, 'editing stays locked');
      const E = client(); assert.equal((await E.post('/api/sso/exchange', { ticket: 'dev-user@x.in|nm-88' })).status, 200);
      r = await M.post(`/api/users/${uid}/sign-out`, {});
      assert.equal(r.status, 200); assert.ok(r.data.signed_out >= 3);
      for (const X of [A, D, E]) assert.equal((await X.get('/api/me')).status, 401);
      assert.ok(f.seen.some(x => x.path === '/api/ext/v1/sso/signout' && x.body.session_id === 'nm-88'));
      assert.equal((await M.get(`/api/users/${uid}/sessions`)).data.length, 0);
      assert.ok(await db.get(`SELECT 1 AS x FROM audit_events WHERE entity = 'user' AND entity_id = ? AND action = 'signed_out_everywhere'`, [uid]), 'in the real change history');
    } finally { await M.post('/api/demo-time/stop', {}); }

    // The Admin signing themselves out everywhere keeps the device they are using.
    const M2 = client(); await M2.login('m@x.in');
    const me = (await M.get('/api/me')).data.user.id;
    r = await M.post(`/api/users/${me}/sign-out`, {});
    assert.equal(r.status, 200);
    assert.equal((await M.get('/api/me')).status, 200);
    assert.equal((await M2.get('/api/me')).status, 401);
  } finally { delete process.env.NM_OFFICE_URL; delete process.env.NM_OFFICE_SSO_KEY; f.server.close(); }
});
