'use strict';
// Scheduled every 5 minutes (netlify.toml): timed class pushes (Join is open, class in 10 minutes, please update the
// class, class not started) and anything else waiting in the push queue. Sends nothing until the VAPID keys are set.
const { createDb, databasePool } = require('../../src/db');
const push = require('../../src/push');

exports.handler = async () => {
  const pool = databasePool({ max: 1 });
  try {
    const db = createDb(pool);
    const queued = await push.classPushes(db);
    const sent = await push.flush(db);
    return { statusCode: 200, body: JSON.stringify({ queued, sent }) };
  } catch (e) {
    console.error('push-alerts failed:', e.message);
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  } finally { await pool.end().catch(() => {}); }
};
