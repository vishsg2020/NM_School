'use strict';
// Scheduled every 15 minutes (netlify.toml): alerts Admin and Manager about onboarding items that need action now,
// and reminds sales reps of group-demo inform-by dates — even when nobody has the app open.
const { createDb, databasePool } = require('../../src/db');
const { sendDueAlerts } = require('../../src/onboarding');
const { emailHooks } = require('../../src/email');

exports.handler = async () => {
  const pool = databasePool({ max: 1 });
  try {
    const db = createDb(pool);
    const sent = await sendDueAlerts(db, { onAlert: emailHooks(db).onboardingAlert });
    return { statusCode: 200, body: JSON.stringify({ sent }) };
  } catch (e) {
    console.error('onboarding-alerts failed:', e.message);
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  } finally { await pool.end().catch(() => {}); }
};
