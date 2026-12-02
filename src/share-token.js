'use strict';
// The student page link (/s/<token>) for one course: made once, then reused. A staff user is recorded in the audit log.
const crypto = require('crypto');
const { audit } = require('./audit');
const { linkToken } = require('./demo-context');

async function ensureShareToken(db, enrollmentId, user = null) {
  const e = await db.get('SELECT share_token FROM enrollments WHERE id = ?', [enrollmentId]);
  if (!e) return null;
  if (e.share_token) return e.share_token;
  const token = linkToken(crypto.randomBytes(18).toString('base64url'));
  await db.tx(async t => {
    const r = await t.run('UPDATE enrollments SET share_token = ? WHERE id = ? AND share_token IS NULL', [token, enrollmentId]);
    if (r.rowCount && user) await audit(t, user, 'enrollment', enrollmentId, 'student_page_link_created', null, null);
  });
  return (await db.get('SELECT share_token FROM enrollments WHERE id = ?', [enrollmentId])).share_token;
}

module.exports = { ensureShareToken };
