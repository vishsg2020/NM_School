'use strict';
// Feature use: counts by role (never by person), the report, suggestions and "Mark as handled".
const h = require('./harness');
const { assert, ctx, M, S, T1, anon, client, hashPassword, pw } = h;
const FU = require('../../src/feature-use');
let db;
const test = h.sharedTest(() => ({ db } = ctx), () => {});

test('Feature use: the app sends counts by role; bad events are dropped; nothing identifies a person', async () => {
  await db.run('DELETE FROM feature_use');
  const ev = [
    { k: 'page', name: 'calls', n: 1, secs: 30 }, { k: 'page', name: 'calls', n: 0, secs: 15 },
    { k: 'click', name: 'calls', detail: 'Log call', n: 1 },
    { k: 'nope', name: 'calls', n: 1 }, { k: 'page', name: 'Calls; DROP', n: 1 }, { k: 'page', name: 'today', n: 99999, secs: 1e9 },
  ];
  let r = await S.post('/api/usage', { device: 'phone', events: ev });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await S.post('/api/usage', { device: 'phone', events: [{ k: 'page', name: 'calls', n: 1, secs: 5 }] });
  const rows = await db.all(`SELECT * FROM feature_use ORDER BY kind, name`);
  const calls = rows.find(x => x.kind === 'page' && x.name === 'calls');
  assert.equal(calls.role, 'sales'); assert.equal(calls.device, 'phone'); assert.equal(calls.day, '2026-10-15');
  assert.equal(Number(calls.n), 2); assert.equal(Number(calls.secs), 50);
  const today = rows.find(x => x.name === 'today');
  assert.equal(Number(today.n), 1000, 'counts are capped'); assert.equal(Number(today.secs), 36000);
  assert.ok(!rows.some(x => x.kind === 'nope' || /DROP/.test(x.name)));
  const cols = (await db.all(`SELECT column_name FROM information_schema.columns WHERE table_name = 'feature_use' AND table_schema = current_schema()`)).map(c => c.column_name);
  assert.ok(!cols.some(c => /user|email|person|ip/.test(c)), 'no per-person column: ' + cols);
  assert.equal((await anon.post('/api/usage', { events: [{ k: 'page', name: 'calls', n: 1 }] })).status, 401);
  assert.equal((await anon.post('/api/family/usage', { events: [{ k: 'page', name: 'family:home', n: 1 }] })).status, 401);
});

test('Feature use report: heatmap by role, tasks, Admin/Manager only', async () => {
  await FU.ingest(db, 'teacher', { device: 'desktop', events: [{ k: 'page', name: 'classes', n: 4, secs: 400 }] });
  await FU.ingest(db, 'family', { device: 'phone', events: [{ k: 'page', name: 'family:home', n: 3, secs: 90 }] });
  await FU.ingest(db, 'manager', { device: 'desktop', events: [
    { k: 'task_done', name: 'adm-form', n: 2, secs: 600 }, { k: 'task_left', name: 'adm-form', detail: 'Payment plan', n: 1 }] });
  assert.equal((await S.get('/api/reports/feature-use')).status, 403);
  assert.equal((await T1.get('/api/reports/feature-use')).status, 403);
  const r = await M.get('/api/reports/feature-use?days=7');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const d = r.data;
  assert.equal(d.days, 7); assert.equal(d.to, '2026-10-15'); assert.equal(d.from, '2026-10-09');
  const calls = d.features.find(f => f.key === 'calls');
  assert.equal(calls.by_role.sales.n, 2);
  assert.equal(calls.by_role.family, null, 'families cannot open Calls');
  const fam = d.features.find(f => f.key === 'family:home');
  assert.equal(fam.by_role.family.n, 3); assert.equal(fam.by_role.manager, null);
  assert.equal(d.top[0].key, 'today');
  const adm = d.tasks.find(t => t.key === 'adm-form');
  assert.equal(adm.label, 'Admission'); assert.equal(adm.done, 2); assert.equal(adm.avg, 300); assert.equal(adm.left, 1);
  assert.equal(Math.round(adm.left_pct * 100), 33);
  assert.equal(d.weekly.length, 13);
});

test('Feature use suggestions: usage and UX rules, and Mark as handled until the number changes', async () => {
  await db.run('DELETE FROM feature_use');
  const dev = (device, events) => FU.ingest(db, 'sales', { device, events });
  await dev('desktop', [
    { k: 'page', name: 'calls', n: 40, secs: 6000 }, { k: 'page', name: 'students', n: 30, secs: 600 },
    { k: 'task_done', name: 'cand-form', n: 6, secs: 6 * 180 }, { k: 'task_left', name: 'cand-form', detail: 'Phone', n: 5 },
    { k: 'field_error', name: 'cand-form', detail: 'Phone', n: 12 }, { k: 'task_wait', name: 'cand-form', n: 6, secs: 6 * 40 },
    { k: 'error', name: 'calls', detail: 'CLASH', n: 6 }, { k: 'rage', name: 'students', detail: 'Remaining classes', n: 7 },
    { k: 'dead', name: 'students', detail: 'Student column', n: 15 }, { k: 'seen', name: 'payments', detail: 'Export', n: 40 },
    { k: 'seen', name: 'payments', detail: 'Mark paid', n: 40 }, { k: 'click', name: 'payments', detail: 'Mark paid', n: 3 },
    { k: 'bounce', name: 'calls', detail: 'students', n: 25 }, { k: 'search', name: 'students', n: 20, extra: 8 },
    { k: 'load', name: 'calendar', n: 12, secs: 12 * 1.2 }]);
  await dev('phone', [{ k: 'task_done', name: 'cand-form', n: 5, secs: 5 * 400 }, { k: 'load', name: 'calendar', n: 12, secs: 12 * 4.5 }]);
  const get = async () => (await M.get('/api/reports/feature-use?days=30')).data.suggestions;
  let s = await get();
  const keys = Object.values(s).flat().map(x => x.key);
  for (const k of ['share:sales:calls', 'left:cand-form', 'stop:cand-form:Phone', 'ferr:cand-form:Phone', 'wait:cand-form', 'err:calls:CLASH',
    'rage:students:Remaining classes', 'dead:students:Student column', 'unused:payments:Export', 'bounce:calls:students', 'search:students',
    'phone:cand-form', 'slow:calendar:phone']) assert.ok(keys.includes(k), `missing ${k} in ${keys.join(', ')}`);
  assert.ok(!keys.includes('unused:payments:Mark paid'), 'a clicked button is not "unused"');
  assert.ok(!keys.includes('slow:calendar:desktop'));
  const bounce = s.nav.find(x => x.key === 'bounce:calls:students');
  assert.match(bounce.title, /^Sales go Calls → Students → Calls 25 times/);
  assert.match(s.forms.find(x => x.key === 'stop:cand-form:Phone').title, /stop at “Phone”/);

  // Mark as handled: hidden while within 25%, back once the number moves more.
  const ferr = s.forms.find(x => x.key === 'ferr:cand-form:Phone');
  assert.equal((await S.post('/api/reports/feature-use/handled', { key: ferr.key, value: ferr.value })).status, 403);
  // A Manager has View on Reports, and that is enough to mark a suggestion as handled.
  await db.run(`INSERT INTO users (name, email, password_hash, role) VALUES ('Mina Manager', 'fu-mgr@x.in', ?, 'manager')`, [hashPassword(pw)]);
  const MG = client(); await MG.login('fu-mgr@x.in');
  assert.equal((await MG.post('/api/reports/feature-use/handled', { key: 'test:x', value: 1 })).status, 200);
  assert.equal((await MG.post('/api/reports/feature-use/handled', { key: 'test:x', undo: true })).status, 200);
  assert.equal((await M.post('/api/reports/feature-use/handled', { key: ferr.key, value: ferr.value })).status, 200);
  s = await get(); assert.equal(s.forms.find(x => x.key === ferr.key).handled, true);
  await dev('desktop', [{ k: 'field_error', name: 'cand-form', detail: 'Phone', n: 2 }]);
  s = await get(); assert.equal(s.forms.find(x => x.key === ferr.key).handled, true, '14 vs 12 is within 25%');
  await dev('desktop', [{ k: 'field_error', name: 'cand-form', detail: 'Phone', n: 10 }]);
  s = await get(); assert.equal(s.forms.find(x => x.key === ferr.key).handled, false, '24 vs 12 shows again');
  assert.equal((await M.post('/api/reports/feature-use/handled', { key: ferr.key, undo: true })).status, 200);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM feature_use_handled')).n, 0);
});
