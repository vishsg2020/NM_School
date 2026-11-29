'use strict';
// Local server. In production on Netlify, netlify/functions/api.js is used instead.
//   npm start                  -> a local Postgres stored in ./data/pg (no install needed)
//   DATABASE_URL=postgresql://... npm start -> any Postgres (e.g. your Supabase project); pending migrations are applied
require('./scripts/load-env');
const path = require('path');
const pg = require('pg');
const { createDb, databasePool, serialPool } = require('./src/db');
const { applyAll } = require('./src/migrate');
const { createApp } = require('./src/app');
const { ensureInitialManager } = require('./scripts/bootstrap');

async function main() {
  let devDb = null;
  let connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    const { NetlifyDB } = await import('@netlify/database-dev');
    devDb = new NetlifyDB({ directory: process.env.LOCAL_DB_DIR || path.join(__dirname, 'data', 'pg'), logger: () => {} });
    connectionString = await devDb.start();
  }
  // The local PGlite database has one session for all connections: let one transaction run at a time (see serialPool).
  const pool = devDb ? serialPool(new pg.Pool({ connectionString, max: 5 })) : databasePool({ max: 5 });
  const { real, demo } = await applyAll(pool); // real tables and the Demo time practice copy (schema "demo")
  if (real.length || demo.length) console.log('Applied migrations:', real.join(', ') || '—', '| demo:', demo.length);
  const db = createDb(pool);
  await ensureInitialManager(db);
  const port = Number(process.env.PORT || 3000);
  const server = createApp(db).listen(port, () => console.log(`Nalla Malayalam school app on http://localhost:${port}`));
  const shutdown = () => server.close(async () => { await pool.end(); if (devDb) await devDb.stop(); process.exit(0); });
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch(e => { console.error(e); process.exit(1); });
