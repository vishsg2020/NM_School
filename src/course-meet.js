'use strict';
// Google Meet link for regular classes (round 2): one link per course; a 3:1 / 10:1 group shares one link.
const google = require('./google');
const { audit } = require('./audit');
const { isGroup } = require('./util');

const DURATION = { '1:1': 30, '3:1': 40, '10:1': 40 };

/** Another running course in the same group (same teacher, group mode and weekly time) that already has a link. */
const groupLink = (db, e) => db.get(`SELECT meet_link, meet_event_id FROM enrollments WHERE id <> ? AND teacher_id = ? AND class_mode = ? AND slot_time = ?
  AND status IN ('Active','Upcoming') AND meet_link IS NOT NULL ORDER BY id LIMIT 1`, [e.id, e.teacher_id, e.class_mode, e.slot_time]);

/**
 * Makes (or renews) the course's Meet link. Returns { meet_link } or throws with a plain message.
 * Only for courses held on Google Meet with a weekly slot.
 */
async function ensureCourseMeet(db, enrollmentId, { renew = false, user = null } = {}) {
  const e = await db.get(`SELECT e.*, c.student_name FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id WHERE e.id = ?`, [enrollmentId]);
  if (!e) throw new Error('Course not found');
  if ((e.platform || 'Google Meet') !== 'Google Meet') throw new Error(`This course is held on ${e.platform}, so there is no Meet link`);
  if (e.meet_link && !renew) return { meet_link: e.meet_link };
  if (!e.slot_days || !e.slot_time) throw new Error('Set the weekly days and time first');
  let link = null; let kept = false;
  if (isGroup(e.class_mode) && !renew) link = await groupLink(db, e);
  // A renewed 1:1 course keeps the link the family already has; the calendar event is stretched to the new end date.
  if (!link && !renew && e.renewal_of) {
    const prev = await db.get('SELECT meet_link, meet_event_id, platform, class_mode FROM enrollments WHERE id = ?', [e.renewal_of]);
    if (prev && prev.meet_link && (prev.platform || 'Google Meet') === 'Google Meet' && !isGroup(prev.class_mode) && !isGroup(e.class_mode)) {
      link = { meet_link: prev.meet_link, meet_event_id: prev.meet_event_id }; kept = true;
      if (prev.meet_event_id) {
        const s = await google.readSettings(db);
        if (google.isConnected(s)) await google.extendCourseMeeting(db, s, prev.meet_event_id, e).catch(() => null); // the link works either way
      }
    }
  }
  if (!link) {
    const s = await google.readSettings(db);
    if (!google.isConnected(s)) throw new Error('Connect the Google account in Settings to make Meet links');
    const t = await db.get('SELECT name FROM teachers WHERE id = ?', [e.teacher_id]);
    link = await google.createCourseMeeting(db, s, { ...e, title: `${isGroup(e.class_mode) ? `${e.class_mode} ${e.course} group` : e.student_name} · ${t.name}` }, DURATION[e.class_mode]);
  }
  await db.run('UPDATE enrollments SET meet_link = ?, meet_event_id = ?, updated_at = now_iso() WHERE id = ?', [link.meet_link, link.meet_event_id, e.id]);
  // A renewed group link is shared with the rest of the group.
  if (isGroup(e.class_mode) && renew) {
    await db.run(`UPDATE enrollments SET meet_link = ?, meet_event_id = ? WHERE id <> ? AND teacher_id = ? AND class_mode = ? AND slot_time = ? AND status IN ('Active','Upcoming')`,
      [link.meet_link, link.meet_event_id, e.id, e.teacher_id, e.class_mode, e.slot_time]);
  }
  await audit(db, user, 'enrollment', e.id, renew ? 'meet_renewed' : kept ? 'meet_kept_from_last_course' : 'meet_created', { meet_link: e.meet_link }, { meet_link: link.meet_link });
  return { meet_link: link.meet_link };
}

module.exports = { ensureCourseMeet };
