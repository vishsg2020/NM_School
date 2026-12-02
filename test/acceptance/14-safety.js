'use strict';
// Safety: every table is closed to Supabase's public Data API (row-level security on, no policies), in the real tables
// and the Demo time practice copy.
const h = require('./harness');
const { assert, ctx } = h;
const test = h.sharedTest(() => {}, () => {});

test('Row-level security: every table, real and practice copy, has it on and no policy for anyone', async () => {
  const { db } = ctx;
  const tables = await db.all(`SELECT n.nspname AS schema, c.relname AS name, c.relrowsecurity AS rls
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'demo') ORDER BY 1, 2`);
  assert.ok(tables.filter(t => t.schema === 'public').length >= 40, 'the real tables are there');
  assert.ok(tables.filter(t => t.schema === 'demo').length >= 40, 'the practice copy is there');
  const open = tables.filter(t => !t.rls).map(t => `${t.schema}.${t.name}`);
  assert.deepEqual(open, [], `tables without row-level security: ${open.join(', ')}`);
  // Every real table has its practice twin.
  const demo = new Set(tables.filter(t => t.schema === 'demo').map(t => t.name));
  const missing = tables.filter(t => t.schema === 'public' && !demo.has(t.name) && t.name !== 'schema_migrations').map(t => t.name);
  assert.deepEqual(missing, [], `no practice copy of: ${missing.join(', ')}`);
  const policies = await db.all(`SELECT schemaname, tablename, policyname FROM pg_policies WHERE schemaname IN ('public', 'demo')`);
  assert.deepEqual(policies, [], 'no policy opens a table to the Data API roles');
});
