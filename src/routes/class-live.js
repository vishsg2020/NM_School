'use strict';
// Class day 2 (teachers): Start class, "did the family join?", I'm running late, and the once-a-day setup check.
// The family's side (countdown, Join, the teacher's answer and the late banner) is in src/class-day.js.
const crypto = require('crypto');
const { audit } = require('../audit');
const { bad, notFound, conflict, idParam, str, oneOf, today } = require('../util');
const { nowMs } = require('../onboarding');
const { istMs, istOf } = require('../class-day');
const PUSH = require('../push');

const START_BEFORE = 10;   // Start class opens this many minutes before
const NO_SHOW_AFTER = 5;   // after this many minutes without the family: "Call the family"
const RESULTS = ['pass', 'tips', 'fail'];

/** The setup check for a teacher today (the latest), or null. */
const checkToday = (db, teacherId) => db.get(`SELECT result, checked_at, reason, details FROM setup_checks
  WHERE teacher_id = ? AND day = ? ORDER BY id DESC LIMIT 1`, [teacherId, today()]);

module.exports = (app, { db, access }) => {
  const { perm } = access;
  const P = perm('classes');
  const teacherOnly = (req, _res, next) => (req.user.teacher_id ? next() : next(bad('Only a teacher login can do this')));

  /** A class the user may act on (their own; the Manager any), with its group (same teacher, same time). */
  async function classOf(req) {
    const cl = await db.get('SELECT * FROM classes WHERE id = ?', [idParam(req.params.id)]);
    if (!cl || (req.user.role !== 'manager' && cl.teacher_id !== req.user.teacher_id)) throw notFound('Class');
    const group = await db.all(`SELECT id FROM classes WHERE teacher_id = ? AND scheduled_at = ? AND status IN ('Scheduled', 'Completed')`, [cl.teacher_id, cl.scheduled_at]);
    const start = istMs(cl.scheduled_at);
    return { cl, ids: group.map(g => g.id), start, end: start + cl.duration_min * 60e3, now: nowMs() };
  }

  // The teacher's classes around now (Today shows them at the top): from 4 hours ago until the end of today.
  app.get('/api/live', P, teacherOnly, async (req, res) => {
    const now = nowMs();
    const rows = await db.all(`SELECT cl.id, cl.scheduled_at, cl.duration_min, cl.format, cl.status, cl.family_joined_at, cl.join_confirmed,
        cl.teacher_started_at, cl.late_minutes, e.course, e.meet_link, c.student_name, c.phone
      FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
      WHERE cl.teacher_id = ? AND cl.status IN ('Scheduled', 'Completed') AND cl.scheduled_at >= ? AND substr(cl.scheduled_at,1,10) <= ?
      ORDER BY cl.scheduled_at, c.student_name`, [req.user.teacher_id, istOf(now - 4 * 3600e3), istOf(now + 12 * 3600e3).slice(0, 10)]);
    const groups = new Map();
    for (const r of rows) {
      const start = istMs(r.scheduled_at); const end = start + r.duration_min * 60e3;
      if (end + 30 * 60e3 < now) continue; // over for more than 30 minutes
      const k = `${r.scheduled_at}|${r.format}`;
      if (!groups.has(k)) groups.set(k, { key: k, at: r.scheduled_at.slice(0, 16), minutes: r.duration_min, format: r.format, course: r.course, start_ms: start, end_ms: end,
        open_ms: start - START_BEFORE * 60e3, meet_link: r.meet_link || null, started_at: r.teacher_started_at || null, late_minutes: r.late_minutes || null, students: [] });
      const g = groups.get(k);
      g.started_at = g.started_at || r.teacher_started_at || null;
      const noShow = now > start + NO_SHOW_AFTER * 60e3 && now < end && !r.family_joined_at && r.join_confirmed !== 'yes' && r.status === 'Scheduled';
      g.students.push({ class_id: r.id, name: r.student_name, status: r.status, family_joined_at: r.family_joined_at, join_confirmed: r.join_confirmed,
        // The family's number only when they haven't joined 5 minutes after the start, for "Call the family".
        phone: noShow ? r.phone : null });
    }
    const setup = await checkToday(db, req.user.teacher_id);
    res.set('Cache-Control', 'no-store');
    res.json({ now, start_before: START_BEFORE, no_show_after: NO_SHOW_AFTER, setup: setup ? { result: setup.result, checked_at: setup.checked_at, reason: setup.reason } : null, classes: [...groups.values()] });
  });

  // Start class: opens the course's Google Meet. The first start of the day asks for the setup check (or a reason to skip it).
  app.post('/api/classes/:id/start', P, async (req, res) => {
    const { cl, ids, start, end, now } = await classOf(req);
    if (cl.status !== 'Scheduled') throw bad('This class is already recorded');
    if (now < start - START_BEFORE * 60e3) throw bad(`Start class opens ${START_BEFORE} minutes before the class`);
    if (now >= end) throw bad('This class time is over. Use Update class to record it.');
    if (req.user.teacher_id) {
      const done = await checkToday(db, req.user.teacher_id);
      const skip = str(req.body && req.body.skip_reason, { name: 'Reason', max: 200 });
      if (!done && !skip) throw conflict('Do the setup check first (about 30 seconds), or give a reason to skip it today.', { code: 'SETUP_NEEDED' });
      if (!done && skip) {
        await db.run(`INSERT INTO setup_checks (teacher_id, user_id, day, result, reason) VALUES (?, ?, ?, 'skipped', ?)`, [req.user.teacher_id, req.user.id, today(), skip]);
        await audit(db, req.user, 'teacher', req.user.teacher_id, 'setup_check_skipped', null, { reason: skip });
      }
    }
    const at = istOf(now);
    const fresh = await db.all(`UPDATE classes SET teacher_started_at = ? WHERE id = ANY(?::int[]) AND teacher_started_at IS NULL RETURNING id`, [at, ids]);
    // The families get "the teacher has started the class" on their phones (first start only).
    if (fresh.length) await PUSH.classStarted(db, fresh.map(r => r.id)).then(() => PUSH.flush(db)).catch(() => 0);
    await audit(db, req.user, 'class', cl.id, 'class_started', null, { at, classes: ids.length });
    const e = await db.get('SELECT meet_link FROM enrollments WHERE id = ?', [cl.enrollment_id]);
    res.json({ ok: true, started_at: at, meet_link: e && e.meet_link ? e.meet_link : null });
  });

  // "The family tapped Join. Are they in the Meet?" — Yes, joined / Not in the class yet. Used to fill in Update class.
  app.post('/api/classes/:id/join-confirm', P, async (req, res) => {
    const { cl, start, end, now } = await classOf(req);
    const answer = oneOf(req.body && req.body.answer, ['yes', 'no'], { required: true, name: 'Answer' });
    if (now < start - 15 * 60e3 || now > end + 60 * 60e3) throw bad('This can only be answered around the class time');
    await db.run('UPDATE classes SET join_confirmed = ?, join_confirmed_at = ?, join_confirmed_by = ? WHERE id = ?', [answer, istOf(now), req.user.id, cl.id]);
    await audit(db, req.user, 'class', cl.id, 'join_confirmed', { join_confirmed: cl.join_confirmed }, { join_confirmed: answer });
    res.json({ ok: true, join_confirmed: answer });
  });

  // I'm running late: a banner on the family home and the student page.
  app.post('/api/classes/:id/late', P, async (req, res) => {
    const { cl, ids, start, now } = await classOf(req);
    const minutes = Number(req.body && req.body.minutes);
    if (![5, 10, 15].includes(minutes)) throw bad('Choose 5, 10 or 15 minutes');
    if (cl.status !== 'Scheduled' || now > start + 30 * 60e3 || now < start - 60 * 60e3) throw bad('You can say you are running late from an hour before the class until 30 minutes after it starts');
    await db.run('UPDATE classes SET late_minutes = ?, late_at = ? WHERE id = ANY(?::int[])', [minutes, istOf(now), ids]);
    await audit(db, req.user, 'class', cl.id, 'teacher_running_late', null, { minutes, classes: ids.length });
    await PUSH.runningLate(db, ids, minutes).then(() => PUSH.flush(db)).catch(() => 0);
    res.json({ ok: true, late_minutes: minutes });
  });

  // ---- Setup check (teachers): only the results are saved. ----
  app.get('/api/setup-checks/me', P, teacherOnly, async (req, res) => {
    const t = await checkToday(db, req.user.teacher_id);
    const last = await db.get('SELECT day, result, checked_at FROM setup_checks WHERE teacher_id = ? ORDER BY id DESC LIMIT 1', [req.user.teacher_id]);
    res.json({ today: t ? { ...t, details: t.details ? JSON.parse(t.details) : null } : null, last: last || null });
  });
  app.post('/api/setup-checks', P, teacherOnly, async (req, res) => {
    const result = oneOf(req.body && req.body.result, RESULTS, { required: true, name: 'Result' });
    const d = req.body && typeof req.body.details === 'object' && req.body.details ? req.body.details : {};
    // Only short, known values (never pictures or sound).
    const keep = {};
    for (const k of ['camera', 'camera_name', 'resolution', 'mic', 'speaker', 'light', 'face', 'browser', 'battery']) if (d[k] !== undefined) keep[k] = String(d[k]).slice(0, 80);
    for (const k of ['mbps', 'ping_ms', 'brightness', 'battery_pct']) if (Number.isFinite(Number(d[k]))) keep[k] = Math.round(Number(d[k]) * 10) / 10;
    await db.run('INSERT INTO setup_checks (teacher_id, user_id, day, result, details) VALUES (?, ?, ?, ?, ?)',
      [req.user.teacher_id, req.user.id, today(), result, JSON.stringify(keep)]);
    await audit(db, req.user, 'teacher', req.user.teacher_id, 'setup_check', null, { result });
    res.status(201).json({ ok: true, result });
  });
  // A small download for the internet speed part of the check.
  app.get('/api/speedtest', P, (_req, res) => {
    res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Encoding': 'identity' });
    res.send(crypto.randomBytes(512 * 1024));
  });
};

module.exports.checkToday = checkToday;
module.exports.NO_SHOW_AFTER = NO_SHOW_AFTER;
