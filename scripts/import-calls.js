'use strict';
// Imports the tele team's "Sales Management" Google Sheet (downloaded as .xlsx) into Calls.
// The Manager can also do this in the app: Calls → Summary & targets → Import the old Sales Management sheet.
//
//   DATABASE_URL="<supabase uri>" npm run import:calls -- "/path/Sales_Management.xlsx" --dry-run   (summary only)
//   DATABASE_URL="<supabase uri>" npm run import:calls -- "/path/Sales_Management.xlsx"             (import)
//   Local database instead: LOCAL_DB_DIR=./data/pg npm run import:calls -- file.xlsx   (stop the app first)
//
// Safe to run again: leads and calls already imported are skipped. Sales reps named in the sheet who have no login are
// added as INACTIVE Sales Team users (no password); give them a login under Users → Edit.
require('./load-env');
const path = require('path');
const pg = require('pg');
const { createDb, databasePool } = require('../src/db');
const { applyMigrations } = require('../src/migrate');
const { importCallsWorkbook } = require('../src/calls-import');

const file = process.argv.slice(2).find(a => !a.startsWith('--'));
const dry = process.argv.includes('--dry-run');
if (!file) { console.error('Usage: npm run import:calls -- "/path/Sales_Management.xlsx" [--dry-run]'); process.exit(1); }

(async () => {
  let pool; let devDb = null;
  if (process.env.DATABASE_URL) pool = databasePool({ max: 2 });
  else {
    const { NetlifyDB } = await import('@netlify/database-dev');
    devDb = new NetlifyDB({ directory: path.resolve(process.env.LOCAL_DB_DIR || './data/pg'), logger: () => {} });
    pool = new pg.Pool({ connectionString: await devDb.start(), max: 1 });
  }
  try {
    await applyMigrations(pool);
    const stats = await importCallsWorkbook(createDb(pool), path.resolve(file), { dry });
    console.log(dry ? 'Dry run: nothing was saved. This is what the import would do:' : 'Imported.', stats);
  } finally {
    await pool.end(); if (devDb) await devDb.stop();
  }
})().catch(e => { console.error(e.message); process.exit(1); });
