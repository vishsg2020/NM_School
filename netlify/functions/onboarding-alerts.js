'use strict';
// Scheduled every 15 minutes (netlify.toml): alerts Admin and Manager about onboarding items that need action now,
// reminds sales reps of group-demo inform-by dates, applies the leave default for families who didn't answer in time,
// (when NM Office is connected) checks it for changed leave and holidays, issues receipts and sends the day's email
// fee reminders — even when nobody has the app open.
const { createDb, databasePool } = require('../../src/db');
const { sendDueAlerts } = require('../../src/onboarding');
const { emailHooks } = require('../../src/email');

exports.handler = async () => {
  const pool = databasePool({ max: 1 });
  try {
    const db = createDb(pool);
    const sent = await sendDueAlerts(db, { onAlert: emailHooks(db).onboardingAlert });
    const office = await require('../../src/nm-office').maybeSync(db).catch(e => ({ ok: false, message: e.message }));
    const defaults = await require('../../src/leave').applyDefaults(db);
    // Teacher handovers not finished the day before the new teacher's first class: remind both sides and the Manager.
    const handovers = await require('../../src/handover').remindDue(db, new Date(Date.now() + 330 * 60000).toISOString().slice(0, 16)).catch(() => 0);
    // Receipts for fees paid since the last run, and today's automatic email fee reminders (from 9 AM IST).
    const receipts = await require('../../src/billing').issueReceipts(db).catch(() => 0);
    const reminders = await require('../../src/reminders').sendScheduledEmails(db, { base: process.env.URL || '' }).catch(() => 0);
    // Pushes queued above (onboarding urgent, group demo, leave choices from NM Office) go out now.
    const pushed = await require('../../src/push').flush(db).catch(() => 0);
    return { statusCode: 200, body: JSON.stringify({ sent, defaults, handovers, office, receipts, reminders, pushed }) };
  } catch (e) {
    console.error('onboarding-alerts failed:', e.message);
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  } finally { await pool.end().catch(() => {}); }
};
