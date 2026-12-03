'use strict';
// Makes db/demo-sample.json, the made-up data loaded by Settings → Demo time → Reset practice data.
// Usage: node scripts/seed-demo.js ./data/demo-pg && node scripts/export-demo-sample.js ./data/demo-pg
// Only ever run it on the SAMPLE database the seed script makes (all names are fictional).
const fs = require('fs');
const path = require('path');
const pg = require('pg');

const SKIP = new Set(['sessions', 'login_failures', 'schema_migrations', 'families', 'family_codes', 'family_sessions', 'family_offer_interest', 'awards', 'team_ratings', 'teacher_codes', 'teacher_suggestions', 'teacher_hour_requests']);
const SECRET_SETTINGS = /^(google_|role_access$)/; // never in the sample; Roles & access always comes from the real data

(async () => {
  const dir = path.resolve(process.argv[2] || './data/demo-pg');
  const { NetlifyDB } = await import(path.join(__dirname, '..', 'node_modules', '@netlify', 'database-dev', 'dist', 'main.js'));
  const dev = new NetlifyDB({ directory: dir, logger: () => {} });
  const pool = new pg.Pool({ connectionString: await dev.start(), max: 1 });
  const q = async (sql, p) => (await pool.query(sql, p)).rows;
  const users = await q('SELECT COUNT(*)::int AS n FROM users');
  if (!users[0].n || (await q(`SELECT 1 FROM users WHERE email NOT LIKE '%@demo.local'`)).length) throw new Error('This is not the sample database (users must all be @demo.local).');
  const tables = (await q(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`)).map(r => r.table_name).filter(t => !SKIP.has(t));
  const bin = await q(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND data_type = 'bytea'`);
  const out = { note: 'Made-up sample data for Demo time. All names are fictional.', anchor: new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10), tables: {} };
  for (const t of tables) {
    let rows = await q(`SELECT * FROM "${t}" ORDER BY 1`);
    if (t === 'users') rows = rows.map(({ password_hash, ...u }) => u); // no passwords: sample users can never sign in
    if (t === 'app_settings') rows = rows.filter(r => !SECRET_SETTINGS.test(r.key));
    for (const { column_name: c } of bin.filter(b => b.table_name === t)) for (const r of rows) if (r[c]) r[c] = { base64: Buffer.from(r[c]).toString('base64') };
    for (const r of rows) for (const [k, v] of Object.entries(r)) if (v instanceof Date) r[k] = v.toISOString();
    if (rows.length) out.tables[t] = rows;
  }
  // A few made-up call leads for the tele team (the seed script has none).
  if (!out.tables.leads) {
    const sales = out.tables.users.filter(u => u.role === 'sales').map(u => u.id);
    const d = n => new Date(Date.parse(out.anchor + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
    const ts = (n, hm) => `${d(n)}T${hm}:00.000Z`;
    const L = [
      ['Riya Pillai', '+971501110001', 'Dubai', 'Female', 7, 'Online Course', sales[0], [[-3, 'Call Later', 'Asked to call after school', d(1) + 'T18:30']]],
      ['Aarav Nair', '+447700900002', 'London', 'Male', 9, 'Online Course', sales[0], [[-5, 'Not Available', null, null], [-2, 'Interested', 'Wants evening batch, 2 kids', d(2) + 'T19:00']], 1],
      ['Meenakshi Varma', '+919847000003', 'Kochi', 'Female', 34, 'Online Course', sales[1], [[-4, 'Interested – Price Issue', 'Asked about batch of 3', d(0)]]],
      ['Kabir Menon', '+16505550004', 'San Jose', 'Male', 11, 'Online Course', null, [[-1, 'Sent More Info', 'Sent course brochure', d(3)]]],
      ['Diya Thomas', '+97455550005', 'Doha', 'Female', 6, 'NM', sales[1], [[-6, 'Not Interested', 'Already joined another class', null]]],
      ['Unknown caller', '+919895000006', null, null, null, 'Other', null, []],
    ];
    out.tables.leads = L.map(([name, phone, location, gender, age, category, rep, , hot], i) => ({ id: i + 1, lead_code: `LD-${String(i + 1).padStart(5, '0')}`, phone, phone_norm: phone.replace(/\D/g, ''),
      name, location, gender, age, category, assigned_rep_id: rep, candidate_id: null, source: 'app', idempotency_key: null, created_by: rep || sales[0],
      created_at: ts(-7, '06:00'), updated_at: ts(-1, '06:00'), hot: hot || 0, hot_at: hot ? ts(-2, '13:30') : null }));
    let id = 0;
    out.tables.lead_calls = L.flatMap(([, , , , , , rep, calls], i) => calls.map(([n, response, notes, callback]) => ({ id: ++id, lead_id: i + 1, called_at: ts(n, '10:15'),
      action: 'Called', response, notes, callback_at: callback, rep_id: rep || sales[0], source: 'app', ext_id: null, idempotency_key: null, created_at: ts(n, '10:15') })));
  }
  fs.writeFileSync(path.join(__dirname, '..', 'db', 'demo-sample.json'), JSON.stringify(out));
  console.log('tables', Object.keys(out.tables).length, Object.entries(out.tables).map(([k, v]) => `${k}:${v.length}`).join(' '));
  await pool.end(); await dev.stop();
})().catch(e => { console.error(e.message); process.exit(1); });
