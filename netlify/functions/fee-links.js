'use strict';
// Scheduled every hour (netlify.toml): payment links for fees due within 3 days (and overdue ones), so families see
// Pay now in their app and reminders carry the link. Does nothing until online payments are live with live keys.
const { createDb, databasePool } = require('../../src/db');
const paylinks = require('../../src/paylinks');

exports.handler = async () => {
  const pool = databasePool({ max: 1 });
  try {
    const db = createDb(pool);
    const made = await paylinks.autoLinks(db, { base: process.env.APP_URL || process.env.URL || '' });
    return { statusCode: 200, body: JSON.stringify({ made }) };
  } catch (e) {
    console.error('fee-links failed:', e.message);
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  } finally { await pool.end().catch(() => {}); }
};
