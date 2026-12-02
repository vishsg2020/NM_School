'use strict';
// Safety: every table is closed to Supabase's public Data API (row-level security on, no policies), in the real tables
// and the Demo time practice copy; and changing requests are refused unless they come from the app's own pages.
const h = require('./harness');
const { assert, ctx } = h;
const test = h.sharedTest(() => {}, () => {});

test('Row-level security: every table, real and practice copy, has it on and no policy for anyone', async () => {
  const { db } = ctx;
  const tables = await db.all(`SELECT n.nspname AS schema, c.relname AS name, c.relrowsecurity AS rls
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'demo') ORDER BY 1, 2`);
  assert.ok(tables.filter(t => t.schema === 'public').length >= 40, 'the real tables are there');
  assert.ok(tables.filter(t => t.schema === 'demo').length >= 40, 'the practice copy is there');
  const open = tables.filter(t => !t.rls).map(t => `${t.schema}.${t.name}`);
  assert.deepEqual(open, [], `tables without row-level security: ${open.join(', ')}`);
  // Every real table has its practice twin.
  const demo = new Set(tables.filter(t => t.schema === 'demo').map(t => t.name));
  const missing = tables.filter(t => t.schema === 'public' && !demo.has(t.name) && t.name !== 'schema_migrations').map(t => t.name);
  assert.deepEqual(missing, [], `no practice copy of: ${missing.join(', ')}`);
  const policies = await db.all(`SELECT schemaname, tablename, policyname FROM pg_policies WHERE schemaname IN ('public', 'demo')`);
  assert.deepEqual(policies, [], 'no policy opens a table to the Data API roles');
});

test('Changing requests from another site are refused; the app, family pages and signed notices keep working', async () => {
  const { base } = ctx;
  const send = (path, headers, method = 'POST', body = '{}') => fetch(base + path, { method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app', ...headers }, body });
  const login = JSON.stringify({ email: 'nobody@x.in', password: 'wrong-password' });
  // Refused before anything else happens (403, CROSS_SITE) …
  for (const [why, hd] of [
    ['another site', { Origin: 'https://evil.example' }],
    ['look-alike host', { Origin: base.replace('127.0.0.1', '127.0.0.1.evil.example') }],
    ['no Origin or Referer', {}],
    ['Referer from another site', { Referer: 'https://evil.example/page' }],
    ['opaque origin', { Origin: 'null' }],
  ]) {
    const r = await send('/api/login', hd, 'POST', login);
    assert.equal(r.status, 403, why);
    assert.equal((await r.json()).code, 'CROSS_SITE', why);
  }
  for (const m of ['PUT', 'PATCH', 'DELETE']) assert.equal((await send('/api/students/1', { Origin: 'https://evil.example' }, m)).status, 403, m);
  // … while the app's own pages get through to the route (a wrong password → 401, not 403).
  assert.equal((await send('/api/login', { Origin: base }, 'POST', login)).status, 401, 'same Origin');
  assert.equal((await send('/api/login', { Referer: base + '/#/today' }, 'POST', login)).status, 401, 'same-site Referer, no Origin');
  // Family pages (no login) from the app's own pages reach their routes.
  assert.notEqual((await send('/api/public/leave/not-a-token', { Origin: base }, 'POST', JSON.stringify({ pin: '0000', answer: 'x' }))).status, 403);
  assert.notEqual((await send('/api/family/signin', { Origin: base }, 'POST', JSON.stringify({ token: 'nope' }))).status, 403);
  // Reading is unaffected.
  assert.equal((await fetch(base + '/api/health', { headers: { Origin: 'https://evil.example' } })).status, 200);
  // Razorpay's and NM Office's server notices have no Origin: they get through to their own signature checks.
  const rz = await fetch(base + '/api/hooks/razorpay', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': 'bad' }, body: '{}' });
  assert.ok(rz.status >= 400, 'refused by its signature check'); assert.notEqual((await rz.json().catch(() => ({}))).code, 'CROSS_SITE');
  const nm = await fetch(base + '/api/hooks/nm-office', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.notEqual((await nm.json().catch(() => ({}))).code, 'CROSS_SITE');
});
