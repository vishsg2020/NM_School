'use strict';
// Single sign-in with NM Office (docs/sso.md), against a stand-in NM Office; and sign-ins that last 30 days of use.
const http = require('http');
const h = require('./harness');
const { assert, ctx, client, hashPassword, pw } = h;
const test = h.sharedTest(() => {}, () => {});

const DAY = 864e5;
function fakeOffice() {
  const tickets = new Map(); const sessions = new Map(); const seen = []; const mode = { down: false };
  const server = http.createServer((req, res) => {
    let raw = ''; req.on('data', c => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}'); seen.push({ path: req.url, body, auth: req.headers.authorization });
      const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
      if (req.headers.authorization !== 'Bearer test-sso-key' || req.headers['x-requested-with'] !== 'nm-app') return send(401, { error: 'key' });
      if (req.url === '/api/ext/v1/sso/exchange') {
        const t = tickets.get(body.ticket);
        if (!t || t.used || t.app !== 'school') return send(401, { error: 'pass' });
        t.used = true; sessions.set(t.sid, { valid: true, email: t.email });
        return send(200, { email: t.email, name: 'Someone', session_id: t.sid, expires_at: t.exp, check_after_seconds: 300 });
      }
      if (req.url === '/api/ext/v1/sso/session') {
        if (mode.down) return send(502, { error: 'down' });
        const s = sessions.get(body.session_id);
        return send(200, s && s.valid ? { valid: true, email: s.email, name: 'Someone', expires_at: new Date(Date.now() + 30 * DAY).toISOString(), check_after_seconds: 120 } : { valid: false });
      }
      if (req.url === '/api/ext/v1/sso/signout') { const s = sessions.get(body.session_id); if (s) s.valid = false; return send(200, { ok: true }); }
      send(404, {});
    });
  });
  return { server, tickets, sessions, seen, mode };
}

test('Single sign-in: pass exchange, email match, no access, used and other-app passes, back path, key never sent to the browser', async () => {
  const { db, base } = ctx;
  const A = client();
  assert.deepEqual((await A.get('/api/sso/config')).data, { on: false, office_url: null });
  assert.equal((await A.post('/api/sso/exchange', { ticket: 'x' })).status, 404, 'off until both settings are there');

  const f = fakeOffice(); await new Promise(r => f.server.listen(0, r));
  const office = `http://127.0.0.1:${f.server.address().port}`;
  process.env.NM_OFFICE_URL = office + '/'; process.env.NM_OFFICE_SSO_KEY = 'test-sso-key';
  try {
    await db.run(`INSERT INTO users (name, email, password_hash, role) VALUES ('Sona SSO', 'sso-user@x.in', ?, 'sales')`, [hashPassword(pw)]);
    const exp = new Date(Date.now() + 20 * DAY).toISOString();
    f.tickets.set('T-books', { app: 'books', email: 'sso-user@x.in', sid: 'b1', exp });
    f.tickets.set('T-none', { app: 'school', email: 'nobody@x.in', sid: 'n1', exp });
    f.tickets.set('T1', { app: 'school', email: 'SSO-User@X.in', sid: 's1', exp });

    const cfg = (await A.get('/api/sso/config')).data;
    assert.deepEqual(cfg, { on: true, office_url: office }, 'trailing slash removed; the key is not in the answer');
    let r = await A.post('/api/sso/exchange', { ticket: 'T-books', back: '/classes' });
    assert.equal(r.status, 401); assert.equal(r.data.code, 'SSO_PASS', 'a pass made for Books is refused');
    const users0 = (await db.get('SELECT COUNT(*)::int AS n FROM users')).n;
    r = await A.post('/api/sso/exchange', { ticket: 'T-none' });
    assert.equal(r.status, 403); assert.equal(r.data.code, 'NO_ACCESS'); assert.equal(r.data.error, 'You have no access to this app. Ask the Owner.');
    assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM users')).n, users0, 'no login is created');
    assert.equal((await A.get('/api/me')).status, 401);

    r = await A.post('/api/sso/exchange', { ticket: 'T1', back: '//evil.example/x' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.user.email, 'sso-user@x.in', 'matched by email, letter case ignored');
    assert.equal(r.data.back, '/', 'a back that is not a path inside the app becomes /');
    assert.equal((await A.get('/api/me')).data.user.email, 'sso-user@x.in');
    const row = await db.get(`SELECT * FROM sessions WHERE nm_session_id = 's1'`);
    assert.equal(row.expires_at, exp); assert.equal(row.nm_expires_at, exp); assert.equal(Number(row.nm_check_after), 300);
    assert.equal((await client().post('/api/sso/exchange', { ticket: 'T1' })).status, 401, 'a pass works once');
    f.tickets.set('T1b', { app: 'school', email: 'sso-user@x.in', sid: 's1b', exp });
    assert.equal((await client().post('/api/sso/exchange', { ticket: 'T1b', back: '/classes?x=1' })).data.back, '/classes?x=1');
    for (const c of f.seen) assert.equal(c.auth, 'Bearer test-sso-key');
  } finally { delete process.env.NM_OFFICE_URL; delete process.env.NM_OFFICE_SSO_KEY; f.server.close(); }
});

test('Single sign-in: following the NM Office session (checks, sign out there, unreachable, other email, sign out here)', async () => {
  const { db } = ctx;
  const f = fakeOffice(); await new Promise(r => f.server.listen(0, r));
  process.env.NM_OFFICE_URL = `http://127.0.0.1:${f.server.address().port}`; process.env.NM_OFFICE_SSO_KEY = 'test-sso-key';
  const old = () => new Date(Date.now() - 10 * 60e3).toISOString();
  const signIn = async (sid, email = 'sso-user@x.in') => {
    f.tickets.set('t-' + sid, { app: 'school', email, sid, exp: new Date(Date.now() + 20 * DAY).toISOString() });
    const C = client(); assert.equal((await C.post('/api/sso/exchange', { ticket: 't-' + sid })).status, 200); return C;
  };
  try {
    // Checked at most every check_after_seconds; a check renews the end date.
    const A = await signIn('f1');
    const n0 = f.seen.filter(x => x.path.endsWith('/session')).length;
    assert.equal((await A.get('/api/me')).status, 200);
    assert.equal(f.seen.filter(x => x.path.endsWith('/session')).length, n0, 'not checked again within 5 minutes');
    await db.run(`UPDATE sessions SET nm_checked_at = ? WHERE nm_session_id = 'f1'`, [old()]);
    assert.equal((await A.get('/api/me')).status, 200);
    assert.equal(f.seen.filter(x => x.path.endsWith('/session')).length, n0 + 1);
    const r1 = await db.get(`SELECT * FROM sessions WHERE nm_session_id = 'f1'`);
    assert.ok(r1.nm_expires_at > new Date(Date.now() + 29 * DAY).toISOString(), 'new end date stored'); assert.equal(Number(r1.nm_check_after), 120);

    // NM Office can't be reached: kept until its stored end date has passed.
    f.mode.down = true;
    await db.run(`UPDATE sessions SET nm_checked_at = ? WHERE nm_session_id = 'f1'`, [old()]);
    assert.equal((await A.get('/api/me')).status, 200, 'kept for now');
    await db.run(`UPDATE sessions SET nm_checked_at = ?, nm_expires_at = ? WHERE nm_session_id = 'f1'`, [old(), new Date(Date.now() - 60e3).toISOString()]);
    assert.equal((await A.get('/api/me')).status, 401, 'ended once NM Office\'s end date has passed');
    assert.equal(await db.get(`SELECT 1 AS x FROM sessions WHERE nm_session_id = 'f1'`), undefined);
    f.mode.down = false;

    // Signed out in NM Office: ends here at the next check.
    const B = await signIn('f2');
    f.sessions.get('f2').valid = false;
    await db.run(`UPDATE sessions SET nm_checked_at = ? WHERE nm_session_id = 'f2'`, [old()]);
    assert.equal((await B.get('/api/me')).status, 401);

    // NM Office now says it is someone else: ends.
    const C = await signIn('f3');
    f.sessions.get('f3').email = 'other@x.in';
    await db.run(`UPDATE sessions SET nm_checked_at = ? WHERE nm_session_id = 'f3'`, [old()]);
    assert.equal((await C.get('/api/me')).status, 401);

    // Sign out here: NM Office is told, and the app's sign-in ends.
    const D = await signIn('f4');
    assert.equal((await D.post('/api/logout', {})).status, 200);
    assert.ok(f.seen.some(x => x.path.endsWith('/signout') && x.body.session_id === 'f4'));
    assert.equal(f.sessions.get('f4').valid, false);
    assert.equal((await D.get('/api/me')).status, 401);
  } finally { delete process.env.NM_OFFICE_URL; delete process.env.NM_OFFICE_SSO_KEY; f.server.close(); }
});

test('Own sign-ins: 30 days of use (renewed while used); a password change signs out other phones and computers', async () => {
  const { db } = ctx;
  await db.run(`INSERT INTO users (name, email, password_hash, role) VALUES ('Pia Pass', 'pw-user@x.in', ?, 'sales')`, [hashPassword(pw)]);
  const A = client(), B = client();
  await A.login('pw-user@x.in'); await B.login('pw-user@x.in');
  const s = await db.get(`SELECT s.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = 'pw-user@x.in' LIMIT 1`);
  assert.ok(s.expires_at > new Date(Date.now() + 29 * DAY).toISOString(), '30 days, not 12 hours');
  await db.run(`UPDATE sessions SET last_used_at = ?, expires_at = ? WHERE user_id = ?`,
    [new Date(Date.now() - 2 * 3600e3).toISOString(), new Date(Date.now() + DAY).toISOString(), s.user_id]);
  assert.equal((await A.get('/api/me')).status, 200);
  const after = await db.all('SELECT expires_at FROM sessions WHERE user_id = ? ORDER BY expires_at DESC', [s.user_id]);
  assert.ok(after[0].expires_at > new Date(Date.now() + 29 * DAY).toISOString(), 'renewed by use');
  assert.equal((await A.post('/api/me/password', { current_password: pw, new_password: 'another-pass-2' })).status, 200);
  assert.equal((await A.get('/api/me')).status, 200, 'the device that changed it stays signed in');
  assert.equal((await B.get('/api/me')).status, 401, 'other devices are signed out');
});
