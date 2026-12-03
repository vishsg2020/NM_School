'use strict';
// Shared setup for the acceptance tests (test/acceptance/*.js): one database, one server, the signed-in clients,
// and the values tests hand on to later tests (ctx). Loaded by test/acceptance.test.js.
process.env.TODAY_OVERRIDE = '2026-10-15';
// The tests never use the real outside services, even when the build has their keys (Netlify passes the site's
// environment to the build): no real emails, payment links, pushes or NM Office calls. Tests set fake ones themselves.
for (const k of ['RESEND_API_KEY', 'EMAIL_FROM', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET',
  'NM_OFFICE_URL', 'NM_OFFICE_API_KEY', 'NM_OFFICE_WEBHOOK_SECRET', 'NM_OFFICE_SSO_KEY',
  'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_ACCOUNT_HINT']) delete process.env[k];
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const pg = require('pg');
const { createDb } = require('../../src/db');
const { applyMigrations, applyAll } = require('../../src/migrate');
const { createApp } = require('../../src/app');
const { hashPassword } = require('../../src/auth');

let server, base, db, devDb, pool;
const pw = 'correct-horse-1';

function client() {
  let cookie = '';
  async function call(method, url, body) {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app', Origin: base, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  }
  return {
    get: u => call('GET', u), post: (u, b) => call('POST', u, b), patch: (u, b) => call('PATCH', u, b), put: (u, b) => call('PUT', u, b), del: (u, b) => call('DELETE', u, b),
    raw: u => fetch(base + u, { headers: cookie ? { Cookie: cookie } : {} }),
    login: async email => { const r = await call('POST', '/api/login', { email, password: pw }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r; },
  };
}

const M = client(), S = client(), T1 = client(), T2 = client(), anon = client();
let teacherA, teacherB, salesId, managerId;

test.before(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  devDb = new NetlifyDB({ logger: () => {} });
  const cs = await devDb.start();
  pool = new pg.Pool({ connectionString: cs, max: 4 });
  await applyAll(pool); // real tables and the Demo time practice copy
  db = createDb(pool);
  const h = hashPassword(pw);
  managerId = (await db.get(`INSERT INTO users (name,email,password_hash,role) VALUES ('Anasooya','m@x.in',?,'admin') RETURNING id`, [h])).id;
  salesId = (await db.get(`INSERT INTO users (name,email,password_hash,role) VALUES ('Sam Sales','s@x.in',?,'sales') RETURNING id`, [h])).id;
  server = createApp(db).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  await M.login('m@x.in'); await S.login('s@x.in');
});
test.after(async () => { server.close(); await pool.end(); await devDb.stop(); });

/** Values tests hand on to later tests (ids, the server address, the database). */
const ctx = { candA: undefined, candB: undefined, studentId: undefined, enrollment: undefined, classIds: undefined };
// The values set up above are read (and written) straight through, so they are right whenever a test starts.
Object.defineProperties(ctx, {
  base: { get: () => base, set: v => { base = v; }, enumerable: true },
  db: { get: () => db, set: v => { db = v; }, enumerable: true },
  pool: { get: () => pool, set: v => { pool = v; }, enumerable: true },
  teacherA: { get: () => teacherA, set: v => { teacherA = v; }, enumerable: true },
  teacherB: { get: () => teacherB, set: v => { teacherB = v; }, enumerable: true },
  salesId: { get: () => salesId, set: v => { salesId = v; }, enumerable: true },
  managerId: { get: () => managerId, set: v => { managerId = v; }, enumerable: true },
});

/**
 * test() for the topic files: before each test the file's own copies of the shared values are loaded from ctx, and
 * after it any changes go back to ctx, so tests read exactly as if they were in one file.
 */
function sharedTest(pull, push) {
  return (name, fn) => test(name, async t => { pull(); try { return await fn(t); } finally { push(); } });
}

module.exports = { test, assert, path, pg, createDb, applyMigrations, applyAll, createApp, hashPassword, pw, client, M, S, T1, T2, anon, ctx, sharedTest };
