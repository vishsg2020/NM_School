'use strict';
// Restores a backup made by scripts/backup.js (or the daily GitHub Action) into a database.
//
//   DATABASE_URL="<target uri>" npm run restore -- backups/nm-school-2026-11-23T....json            (check only)
//   DATABASE_URL="<target uri>" npm run restore -- backups/nm-school-2026-11-23T....json --replace  (restore)
//   Local database instead: LOCAL_DB_DIR=./data/pg npm run restore -- file.json --replace   (stop the app first)
//
// --replace DELETES ALL DATA in the target database and puts the backup's data in its place, in one transaction
// (if anything fails, nothing changes). Everyone is logged out. Without --replace it only checks the file and
// shows what would be restored. Tip: restore into a new, empty Supabase project first to check a backup.
require('./load-env');
const fs = require('fs');
const path = require('path');
const pg = require('pg');
const { databasePool } = require('../src/db');
const { applyMigrations } = require('../src/migrate');

const file = process.argv.slice(2).find(a => !a.startsWith('--'));
const replace = process.argv.includes('--replace');
if (!file) { console.error('Usage: npm run restore -- <backup.json> [--replace]'); process.exit(1); }

/** Parents before children, so foreign keys are satisfied (rows of one table go in id order for self-references). */
function loadOrder(tables, fks) {
  const order = []; const left = new Set(tables);
  while (left.size) {
    const ready = [...left].filter(t => !fks.some(f => f.child === t && f.parent !== t && left.has(f.parent)));
    if (!ready.length) throw new Error('Tables reference each other in a loop: ' + [...left].join(', '));
    for (const t of ready.sort()) { order.push(t); left.delete(t); }
  }
  return order;
}

(async () => {
  const backup = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
  if (!backup.tables || typeof backup.tables !== 'object') throw new Error('This is not an nm-school backup file');
  console.log(`Backup from ${backup.exported_at}: ${Object.entries(backup.tables).map(([t, r]) => `${t} ${r.length}`).join(', ')}`);

  let pool; let devDb = null;
  if (process.env.DATABASE_URL) pool = databasePool({ max: 1 });
  else {
    const { NetlifyDB } = await import('@netlify/database-dev');
    devDb = new NetlifyDB({ directory: path.resolve(process.env.LOCAL_DB_DIR || './data/pg'), logger: () => {} });
    pool = new pg.Pool({ connectionString: await devDb.start(), max: 1 });
  }
  try {
    if (replace) await applyMigrations(pool); // the target gets the current schema (an empty database is fine)
    const client = await pool.connect();
    try {
      const cols = (await client.query(`SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public'`)).rows;
      const existing = new Set(cols.map(c => c.table_name));
      const missing = Object.keys(backup.tables).filter(t => !existing.has(t));
      if (missing.length && replace) throw new Error(`The target database has no table ${missing.join(', ')}. Deploy the app version this backup came from first.`);
      const fks = (await client.query(`SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent
        FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE c.contype = 'f' AND n.nspname = 'public'`)).rows;
      const order = loadOrder(Object.keys(backup.tables).filter(t => existing.has(t) || !replace), fks);
      if (!replace) {
        const now = existing.has('users') ? (await client.query('SELECT (SELECT COUNT(*) FROM users) u, (SELECT COUNT(*) FROM students) s')).rows[0] : null;
        console.log(now ? `The target database now has ${now.u} users and ${now.s} students.` : 'The target database is empty.');
        console.log('Check only: nothing was changed. Add --replace to delete everything in the target and restore this backup.');
        return;
      }
      await client.query('BEGIN');
      const all = [...new Set([...order, ...cols.map(c => c.table_name).filter(t => t !== 'schema_migrations')])];
      await client.query(`TRUNCATE ${all.map(t => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
      for (const t of order) {
        const rows = backup.tables[t]; if (!rows.length) continue;
        const type = Object.fromEntries(cols.filter(c => c.table_name === t).map(c => [c.column_name, c.data_type]));
        const names = Object.keys(rows[0]).filter(c => type[c]);
        const val = (c, v) => v === null || v === undefined ? null : type[c] === 'bytea' ? Buffer.from(v, 'base64')
          : /^json/.test(type[c]) ? JSON.stringify(v) : v;
        for (let i = 0; i < rows.length; i += 200) {
          const chunk = rows.slice(i, i + 200); const params = [];
          const tuples = chunk.map(r => `(${names.map(c => { params.push(val(c, r[c])); return '$' + params.length; }).join(', ')})`);
          await client.query(`INSERT INTO "${t}" (${names.map(c => `"${c}"`).join(', ')}) VALUES ${tuples.join(', ')}`, params);
        }
        // Next new id continues after the highest restored id.
        const seq = type.id ? (await client.query(`SELECT pg_get_serial_sequence($1, 'id') AS s`, [`"${t}"`])).rows[0].s : null;
        if (seq) await client.query(`SELECT setval($1, (SELECT COALESCE(MAX(id), 0) + 1 FROM "${t}"), false)`, [seq]);
      }
      await client.query('COMMIT');
      console.log(`Restored ${order.map(t => `${t} ${backup.tables[t].length}`).join(', ')}. Everyone needs to log in again.`);
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
  } finally { await pool.end(); if (devDb) await devDb.stop(); }
})().catch(e => { console.error('Restore failed, nothing was changed:', e.message); process.exit(1); });
