'use strict';
// Off-site safety copy: exports every table to one JSON file. Restore with scripts/restore.js.
// Supabase's Free plan has no automatic backups, so run this regularly (a daily GitHub Action is included).
//
// Usage: DATABASE_URL="postgresql://..." npm run backup     (the same Supabase connection string the app uses)
// Writes ./backups/nm-school-<timestamp>.json and keeps the newest BACKUP_KEEP files.
require('./load-env');
const fs = require('fs');
const path = require('path');
const { databasePool } = require('../src/db');

// Every table in the schema is exported, so tables added later are never missed. Only temporary data is skipped.
const SKIP = new Set(['sessions', 'login_failures', 'schema_migrations']);

(async () => {
  if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL to the database connection string.'); process.exit(1); }
  const dir = process.env.BACKUP_DIR || './backups';
  const keep = Number(process.env.BACKUP_KEEP || 30);
  fs.mkdirSync(dir, { recursive: true });
  const pool = databasePool({ max: 1 });
  const client = await pool.connect();
  const out = { format: 2, exported_at: new Date().toISOString(), migrations: [], tables: {} };
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); // one consistent view
    out.migrations = (await client.query('SELECT name FROM schema_migrations ORDER BY name')).rows.map(r => r.name);
    const tables = (await client.query(`SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`)).rows.map(r => r.table_name).filter(t => !SKIP.has(t));
    const binary = (await client.query(`SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND data_type = 'bytea'`)).rows;
    for (const t of tables) {
      const rows = (await client.query(`SELECT * FROM "${t}" ORDER BY 1`)).rows;
      // File contents (pre-test files, teacher photos) are stored as base64 text.
      for (const { column_name: c } of binary.filter(b => b.table_name === t)) for (const r of rows) if (r[c]) r[c] = Buffer.from(r[c]).toString('base64');
      out.tables[t] = rows;
    }
    await client.query('COMMIT');
  } finally { client.release(); await pool.end(); }
  const file = path.join(dir, `nm-school-${out.exported_at.replace(/[:.]/g, '-').slice(0, 19)}.json`);
  fs.writeFileSync(file, JSON.stringify(out));
  const files = fs.readdirSync(dir).filter(f => /^nm-school-.*\.json$/.test(f)).sort();
  for (const f of files.slice(0, Math.max(0, files.length - keep))) fs.unlinkSync(path.join(dir, f));
  console.log(`Backup written: ${file}`);
  console.log(Object.entries(out.tables).map(([t, r]) => `${t} ${r.length}`).join(', '));
})().catch(e => { console.error(e.message); process.exit(1); });
