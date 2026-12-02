'use strict';
// Awards (Manage → Awards; Settings → Targets & awards): amounts, the Project Manager the families rate, and the automatic
// renewal award to a teacher. Parent badges are appreciation only (no money) until the Manager turns one into a spot award.
const { thisMonth } = require('./util');
const { notify } = require('./notify');

const KEY = 'awards';
const DEFAULTS = { spot: 500, star_month: 500, teacher_quarter: 2000, renewal: 200, renewal_auto: false, pm_user_id: null };
const KIND_LABEL = { spot: 'Spot award', star_month: 'Star of the month', teacher_quarter: 'Teacher of the quarter', renewal: 'Renewal award', parent_badge: 'Parent appreciation' };
const BADGES = [['progress', '🌟 Great progress'], ['fun', '😊 Fun classes'], ['patient', '🧘 So patient'], ['on_time', '⏰ Always on time'], ['homework', '📚 Good homework']];

async function settings(db) {
  const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [KEY]);
  return { ...DEFAULTS, ...(r ? JSON.parse(r.value) : {}) };
}

/** The login of a teacher (for the bell), if they have one. */
async function teacherUser(db, teacherId) {
  const u = teacherId ? await db.get(`SELECT id FROM users WHERE teacher_id = ? AND active = 1 ORDER BY id LIMIT 1`, [teacherId]).catch(() => null) : null;
  return u ? u.id : null;
}

/** When a course is renewed: ₹ (setting) to the teacher of the course that was renewed, once per renewal, if switched on. */
async function renewalAward(t, enrollmentId, teacherId, user) {
  const s = await settings(t);
  if (!s.renewal_auto || !s.renewal || !teacherId) return null;
  const uid = await teacherUser(t, teacherId);
  const r = await t.get(`INSERT INTO awards (kind, user_id, teacher_id, amount, reason, enrollment_id, given_by, month)
    VALUES ('renewal', ?, ?, ?, 'Your student renewed their course', ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id`,
  [uid, teacherId, s.renewal, enrollmentId, user ? user.id : null, thisMonth()]);
  if (r && uid) await notify(t, [uid], { kind: 'award', title: `🏆 Renewal award · ₹${s.renewal}`, body: 'Your student renewed their course. Thank you!', link: '#/today' }, null);
  return r;
}

module.exports = { KEY, DEFAULTS, KIND_LABEL, BADGES, settings, teacherUser, renewalAward };
