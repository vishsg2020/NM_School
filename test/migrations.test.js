'use strict';
// Migrations must work on a database that already holds real data, not just on an empty one.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pg = require('pg');
const { applyAll, DEFAULT_DIR } = require('../src/migrate');

test('0024: leads saved as "Other" before the update become "Prefer not to say" (real and practice copy)', async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  const devDb = new NetlifyDB({ logger: () => {} });
  const pool = new pg.Pool({ connectionString: await devDb.start(), max: 2 });
  const early = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-mig-'));
  try {
    for (const f of fs.readdirSync(DEFAULT_DIR).filter(f => /^\d+_.*\.sql$/.test(f) && f < '0024')) {
      fs.copyFileSync(path.join(DEFAULT_DIR, f), path.join(early, f));
    }
    await applyAll(pool, early);
    for (const schema of ['public', 'demo']) {
      await pool.query(`INSERT INTO ${schema}.leads (name, gender, category) VALUES ('Old lead', 'Other', 'Kids'), ('Kept', 'Female', 'Kids')`);
    }
    await applyAll(pool); // the rest, including 0024
    for (const schema of ['public', 'demo']) {
      const { rows } = await pool.query(`SELECT name, gender FROM ${schema}.leads ORDER BY id`);
      assert.deepEqual(rows.map(r => r.gender), ['Prefer not to say', 'Female'], schema);
      await assert.rejects(pool.query(`INSERT INTO ${schema}.leads (name, gender, category) VALUES ('x', 'Other', 'Kids')`), /leads_gender_check/);
    }
  } finally {
    await pool.end();
    await devDb.stop();
    fs.rmSync(early, { recursive: true, force: true });
  }
});
