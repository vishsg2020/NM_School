'use strict';
// Demo time: while it is on, signed-in staff work on a practice copy (schema "demo") with made-up sample data.
// The on/off switch lives in the REAL app_settings; sign-in, users, Roles & access, public links and background jobs
// always use the real data. See src/db.js createDemoDb for the guard that keeps demo queries inside the demo schema.
const fs = require('fs');
const path = require('path');
const { audit } = require('./audit');

const KEY = 'demo_time';
const SCHEMA = 'demo';
const USER_OFFSET = 1000000; // sample users get ids far above real ones, so real users keep their own ids in the copy
const SAMPLE_FILE = path.join(__dirname, '..', 'db', 'demo-sample.json');
const DATE_RE = /^(\d{4}-\d{2}-\d{2})(.*)$/s;

async function state(real) {
  const r = await real.get('SELECT value FROM app_settings WHERE key = ?', [KEY]).catch(() => null);
  let v = {}; try { v = r && r.value ? JSON.parse(r.value) : {}; } catch { v = {}; }
  return { on: !!v.on, ...v };
}
async function save(real, v, userId) {
  await real.run(`INSERT INTO app_settings (key, value, updated_by) VALUES (?, ?, ?)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [KEY, JSON.stringify(v), userId ?? null]);
}

/** Everything that must be true before Demo time may start. problems: plain-language reasons it can't. */
async function check(real, demo) {
  const problems = [];
  const ns = await real.get(`SELECT to_regnamespace(?) IS NOT NULL AS ok`, [SCHEMA]);
  if (!ns || !ns.ok) return { ok: false, problems: ['The practice copy (schema "demo") does not exist yet. Deploy again so the migrations create it.'], counts: null };
  let where;
  try {
    // The guard in createDemoDb already refuses unless current_schema() is "demo"; this also checks a real table resolves there.
    where = await demo.get(`SELECT current_schema() AS cs, (SELECT n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = to_regclass('students')) AS students_in`);
  } catch (e) { return { ok: false, problems: [e.message], counts: null }; }
  if (where.cs !== SCHEMA || where.students_in !== SCHEMA) problems.push(`A practice-copy query did not land in schema "demo" (it landed in "${where.students_in || where.cs || 'nowhere'}").`);
  const realM = (await real.all('SELECT name FROM schema_migrations ORDER BY name')).map(r => r.name);
  const demoM = (await demo.all('SELECT name FROM schema_migrations ORDER BY name').catch(() => [])).map(r => r.name);
  const missing = realM.filter(m => !demoM.includes(m));
  if (missing.length) problems.push(`The practice copy is missing ${missing.length} database update(s) (${missing.slice(0, 3).join(', ')}). Deploy again.`);
  const counts = problems.length ? null : await demo.get(`SELECT (SELECT COUNT(*)::int FROM students) AS students, (SELECT COUNT(*)::int FROM leads) AS leads,
    (SELECT COUNT(*)::int FROM teachers) AS teachers, (SELECT COUNT(*)::int FROM classes) AS classes`);
  return { ok: !problems.length, problems, counts };
}

/** Real staff (not teachers: they see Downtime), as names and roles only. Read BEFORE any demo transaction opens:
 *  real and demo work never overlap on one connection. */
const realStaff = real => real.all(`SELECT id, name, email, role, active, created_at FROM users WHERE role <> 'teacher' ORDER BY id`);
/** Copies them into the practice copy so practice records show who did them. */
async function syncUsers(users, t) {
  for (const u of users) {
    await t.run(`INSERT INTO users (id, name, email, password_hash, role, active, created_at) VALUES (?, ?, ?, '!no-login-in-demo', ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, email = EXCLUDED.email, role = EXCLUDED.role, active = EXCLUDED.active`,
    [u.id, u.name, u.email, u.role, u.active, u.created_at]);
  }
  await t.run(`SELECT setval(pg_get_serial_sequence('users', 'id'), GREATEST((SELECT MAX(id) FROM users), ${USER_OFFSET}))`);
  return users.length;
}

function shiftDate(v, days) {
  if (typeof v !== 'string' || !days) return v;
  const m = DATE_RE.exec(v);
  if (!m || Number.isNaN(Date.parse(m[1] + 'T00:00:00Z'))) return v;
  return new Date(Date.parse(m[1] + 'T00:00:00Z') + days * 864e5).toISOString().slice(0, 10) + m[2];
}

/** Wipes the practice copy and loads the made-up sample, moved to around today (whole weeks, so class days stay right). */
async function loadSample(real, demo) {
  const staff = await realStaff(real);
  const sample = JSON.parse(fs.readFileSync(SAMPLE_FILE, 'utf8'));
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const weeks = Math.round((Date.parse(today) - Date.parse(sample.anchor)) / (7 * 864e5));
  const days = weeks * 7;
  return demo.tx(async t => {
    const tables = (await t.all(`SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND table_name <> 'schema_migrations'`)).map(r => r.table_name);
    if (tables.length) await t.run(`TRUNCATE ${tables.map(x => `"${x}"`).join(', ')} RESTART IDENTITY CASCADE`);
    const fks = await t.all(`SELECT c.conrelid::regclass::text AS tbl, a.attname AS col, c.confrelid::regclass::text AS ref
      FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
      WHERE c.contype = 'f' AND c.connamespace = to_regnamespace(current_schema())`);
    const cols = {};
    for (const r of await t.all(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema()`)) (cols[r.table_name] ||= new Set()).add(r.column_name);
    // Parents before children.
    const names = Object.keys(sample.tables).filter(x => cols[x]);
    const deps = Object.fromEntries(names.map(n => [n, new Set(fks.filter(f => f.tbl === n && f.ref !== n && names.includes(f.ref)).map(f => f.ref))]));
    const order = []; const seen = new Set();
    const visit = (n, stack = new Set()) => { if (seen.has(n) || stack.has(n)) return; stack.add(n); for (const d of deps[n]) visit(d, stack); seen.add(n); order.push(n); };
    names.forEach(n => visit(n));
    const userCols = new Set(fks.filter(f => f.ref === 'users').map(f => `${f.tbl}.${f.col}`));
    let rows = 0;
    for (const tname of order) {
      const list = sample.tables[tname];
      const keys = Object.keys(list[0]).filter(k => cols[tname].has(k));
      const fix = r => keys.map(k => {
        let v = r[k];
        if (v && typeof v === 'object' && v.base64) return Buffer.from(v.base64, 'base64');
        if (v !== null && v !== undefined && ((tname === 'users' && k === 'id') || userCols.has(`${tname}.${k}`))) return Number(v) + USER_OFFSET;
        if (tname === 'users' && k === 'password_hash') return '!no-login-in-demo';
        if (tname === 'users' && k === 'email') return `sample-${r.id}@practice.invalid`; // never the same as a real login
        return shiftDate(v, days);
      });
      const extra = tname === 'users' ? ['password_hash'] : [];
      for (let i = 0; i < list.length; i += 200) {
        const chunk = list.slice(i, i + 200);
        const all = [...keys, ...extra];
        const sql = `INSERT INTO "${tname}" (${all.map(k => `"${k}"`).join(', ')}) VALUES ${chunk.map(() => `(${all.map(() => '?').join(', ')})`).join(', ')}`;
        await t.run(sql, chunk.flatMap(r => [...fix(r), ...extra.map(() => '!no-login-in-demo')]));
        rows += chunk.length;
      }
    }
    // Counters: serial ids continue after the sample; other counters (lead codes…) start well above it.
    for (const tname of tables) {
      if (!cols[tname] || !cols[tname].has('id')) continue;
      const s = await t.get(`SELECT pg_get_serial_sequence(?, 'id') AS seq`, [tname]);
      if (s && s.seq) await t.run(`SELECT setval(?, GREATEST((SELECT COALESCE(MAX(id), 0) FROM "${tname}"), 1))`, [s.seq]);
    }
    const owned = new Set((await t.all(`SELECT d.objid::regclass::text AS seq FROM pg_depend d JOIN pg_class c ON c.oid = d.objid
      WHERE c.relkind = 'S' AND d.deptype IN ('a', 'i') AND c.relnamespace = to_regnamespace(current_schema())`)).map(r => r.seq));
    for (const r of await t.all(`SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema = current_schema()`)) {
      if (!owned.has(r.sequence_name)) await t.run(`SELECT setval(?, GREATEST((SELECT last_value FROM "${r.sequence_name}"), 100))`, [r.sequence_name]);
    }
    await syncUsers(staff, t);
    return { rows, staff: staff.length, weeks };
  });
}

async function start(real, demo, user) {
  const st = await state(real);
  if (st.on) return st;
  let c = await check(real, demo);
  if (c.ok && !c.counts.students && !c.counts.leads) { await loadSample(real, demo); c = await check(real, demo); }
  if (!c.ok) { const e = new Error(`Demo time was not started: ${c.problems.join(' ')}`); e.status = 409; e.code = 'DEMO_NOT_READY'; throw e; }
  const staff = await realStaff(real);
  await demo.tx(t => syncUsers(staff, t)); // staff added since the last demo
  const v = { ...st, on: true, started_at: new Date().toISOString(), started_by: user.id, started_by_name: user.name, stopped_at: null, stopped_by_name: null };
  await real.tx(async t => { await save(t, v, user.id); await audit(t, user, 'setting', 0, 'demo_time_started', null, { counts: c.counts }); });
  return v;
}
async function stop(real, user) {
  const st = await state(real);
  if (!st.on) return st;
  const v = { ...st, on: false, stopped_at: new Date().toISOString(), stopped_by_name: user.name };
  await real.tx(async t => { await save(t, v, user.id); await audit(t, user, 'setting', 0, 'demo_time_stopped', { started_at: st.started_at }, null); });
  return v;
}
async function reset(real, demo, user) {
  const c = await check(real, demo);
  if (!c.ok) { const e = new Error(`The practice data was not reset: ${c.problems.join(' ')}`); e.status = 409; e.code = 'DEMO_NOT_READY'; throw e; }
  const r = await loadSample(real, demo);
  const st = await state(real);
  await real.tx(async t => {
    await save(t, { ...st, reset_at: new Date().toISOString(), reset_by_name: user.name }, user.id);
    await audit(t, user, 'setting', 0, 'demo_data_reset', null, { rows: r.rows, during_demo: st.on });
  });
  return r;
}

module.exports = { KEY, SCHEMA, USER_OFFSET, state, check, start, stop, reset, loadSample, syncUsers, realStaff, shiftDate };
