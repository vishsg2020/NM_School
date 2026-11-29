'use strict';
// Applies db/migrations/<number>_<slug>.sql files in name order, once each, recording them in schema_migrations.
// Each file runs in its own transaction; a failing file is rolled back and stops the run.
const fs = require('fs');
const path = require('path');

const DEFAULT_DIR = path.join(__dirname, '..', 'db', 'migrations');

/**
 * schema: null for the real tables (public); 'demo' for the Demo time practice copy. For a schema, every file runs with
 * search_path set to that schema ONLY (no public behind it), so the copy gets its own tables, functions and
 * schema_migrations, and a mistake can never write to the real tables.
 */
async function applyMigrations(pool, dir = DEFAULT_DIR, log = () => {}, { schema = null } = {}) {
  if (schema && !/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error('Bad schema name');
  const files = fs.readdirSync(dir).filter(f => /^\d+_[a-z0-9_-]+\.sql$/.test(f)).sort();
  const scope = async client => { if (schema) await client.query(`SET LOCAL search_path TO ${schema}`); };
  {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (schema) {
        await client.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
        // Supabase's public data API roles get nothing in the practice copy.
        await client.query(`DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
          EXECUTE 'REVOKE ALL ON SCHEMA ${schema} FROM anon, authenticated'; END IF; END $$`);
      }
      await scope(client);
      await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
  }
  const applied = [];
  for (const file of files) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await scope(client);
      // Serialise concurrent runs (e.g. two deploys at once): the second waits, then sees the file as applied.
      await client.query('LOCK TABLE schema_migrations IN SHARE ROW EXCLUSIVE MODE');
      const done = await client.query('SELECT 1 FROM schema_migrations WHERE name = $1', [file]);
      if (done.rowCount) { await client.query('COMMIT'); continue; }
      await client.query(fs.readFileSync(path.join(dir, file), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      await client.query('COMMIT');
      applied.push(file);
      log(`Applied ${file}${schema ? ` (${schema})` : ''}`);
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw new Error(`Migration ${file}${schema ? ` (${schema})` : ''} failed: ${e.message}`);
    } finally {
      client.release();
    }
  }
  return applied;
}

/** Real tables first, then the Demo time practice copy (same files). */
async function applyAll(pool, dir = DEFAULT_DIR, log = () => {}) {
  const real = await applyMigrations(pool, dir, log);
  const demo = await applyMigrations(pool, dir, log, { schema: 'demo' });
  return { real, demo };
}

module.exports = { applyMigrations, applyAll, DEFAULT_DIR, DEMO_SCHEMA: 'demo' };
