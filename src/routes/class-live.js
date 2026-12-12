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
        cl.teacher_started_at, cl.late_minutes, e.course, e.meet_link, c.student_name, c.phone, s.id AS student_id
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
      g.students.push({ class_id: r.id, student_id: r.student_id, name: r.student_name, status: r.status, family_joined_at: r.family_joined_at, join_confirmed: r.join_confirmed,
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
    // A teacher change waits for the handover: both teachers confirm (or the Manager unlocks Start class).
    const lock = await require('../handover').lockFor(db, cl.enrollment_id, cl.teacher_id);
    if (lock) throw conflict(lock.status === 'note' ? `Start class is locked: ${lock.from_name} hasn't handed over this student yet. The Manager can unlock it.`
      : `Start class is locked: read ${lock.from_name}'s handover and tap Received first.`, { code: 'HANDOVER_PENDING', handover_id: lock.id, status: lock.status });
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
  // The class page (teachers open a student): today's class with Start, running late and the update, the last class,
  // the next classes, and suggestions for topics and homework from the teacher's own recent classes in this course.
  app.get('/api/students/:id/class-day', P, async (req, res) => {
    const sid = idParam(req.params.id);
    const isMgr = req.user.role === 'manager';
    const s = await db.get(`SELECT s.id, s.ml_home, c.whatsapp_link, c.student_name, c.first_name, c.age, c.family_tz, c.parent_name FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.id = ?`, [sid]);
    if (!s) throw notFound('Student');
    // ?class=ID: the page for one chosen class (opened from Today, the calendar or Class Activity), any day.
    const cid = req.query.class ? idParam(req.query.class) : null;
    const picked = cid ? await db.get(`SELECT cl.id, cl.enrollment_id, cl.teacher_id FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id WHERE cl.id = ? AND e.student_id = ?`, [cid, sid]) : null;
    if (cid && (!picked || (!isMgr && picked.teacher_id !== req.user.teacher_id))) throw notFound('Class');
    const e = await db.get(`SELECT e.id, e.course, e.class_mode, e.status, e.total_classes, e.completed_classes, e.meet_link, e.teacher_id, t.name AS teacher_name
      FROM enrollments e JOIN teachers t ON t.id = e.teacher_id WHERE e.student_id = ? ${picked ? 'AND e.id = ?' : ''}
      ORDER BY CASE e.status WHEN 'Active' THEN 0 WHEN 'Paused' THEN 1 WHEN 'Upcoming' THEN 2 ELSE 3 END, e.id DESC LIMIT 1`, picked ? [sid, picked.enrollment_id] : [sid]);
    const mine = clause => (isMgr ? '' : clause);
    if (!isMgr && !picked) {
      const ok = e && (e.teacher_id === req.user.teacher_id || await db.get('SELECT 1 AS ok FROM classes WHERE enrollment_id = ? AND teacher_id = ? LIMIT 1', [e.id, req.user.teacher_id]));
      if (!ok) throw notFound('Student');
    }
    const now = nowMs(); const day = istOf(now).slice(0, 10);
    const cols = `cl.id, cl.class_code, cl.scheduled_at, cl.duration_min, cl.format, cl.status, cl.attendance, cl.absence_notice, cl.topics, cl.homework, cl.notes, cl.progress,
      cl.rating_participation, cl.rating_homework, cl.rating_progress, cl.parent_note, cl.family_joined_at, cl.join_confirmed, cl.teacher_started_at, cl.late_minutes,
      cl.teacher_id, t.name AS teacher_name`;
    let today = null; let last = null; let next = []; let tips = { topics: [], homework: [] };
    if (e) {
      const own = mine(' AND cl.teacher_id = @tid');
      const args = { eid: e.id, tid: req.user.teacher_id || 0, day, from: `${day}T00:00`, to: `${day}T23:59`, now: istOf(now) };
      // Today's class: the one running or next today; else the last one today (to record or see it).
      const todays = await db.all(`SELECT ${cols} FROM classes cl JOIN teachers t ON t.id = cl.teacher_id
        WHERE cl.enrollment_id = @eid AND cl.status IN ('Scheduled', 'Completed', 'Student Absent', 'Teacher Absent', 'Cancelled')
          AND cl.scheduled_at >= @from AND cl.scheduled_at <= @to${own} ORDER BY cl.scheduled_at`, args);
      today = picked ? await db.get(`SELECT ${cols} FROM classes cl JOIN teachers t ON t.id = cl.teacher_id WHERE cl.id = ?`, [picked.id])
        : todays.find(c => istMs(c.scheduled_at) + c.duration_min * 60e3 > now) || todays[todays.length - 1] || null;
      last = await db.get(`SELECT cl.id, cl.scheduled_at, cl.topics, cl.homework, cl.rating_homework, t.name AS teacher_name FROM classes cl JOIN teachers t ON t.id = cl.teacher_id
        WHERE cl.enrollment_id = @eid AND cl.status = 'Completed' AND cl.scheduled_at < @before ORDER BY cl.scheduled_at DESC LIMIT 1`, { ...args, before: today ? today.scheduled_at : args.now });
      next = await db.all(`SELECT cl.id, cl.scheduled_at, cl.duration_min, t.name AS teacher_name FROM classes cl JOIN teachers t ON t.id = cl.teacher_id
        WHERE cl.enrollment_id = @eid AND cl.status = 'Scheduled' AND cl.scheduled_at > @after ORDER BY cl.scheduled_at LIMIT 3`, { ...args, after: today ? today.scheduled_at : args.now });
      // Suggestions: what this teacher wrote most often lately in this course (whole entries), and the last class as revision.
      const tid = today ? today.teacher_id : e.teacher_id;
      const recent = await db.all(`SELECT cl.topics, cl.homework FROM classes cl JOIN enrollments e2 ON e2.id = cl.enrollment_id
        WHERE cl.teacher_id = ? AND e2.course = ? AND cl.status = 'Completed' ORDER BY cl.scheduled_at DESC LIMIT 60`, [tid, e.course]);
      const top = (list, skip) => {
        const n = new Map();
        for (const v of list) { const k = String(v || '').trim(); if (k && k.length <= 80 && k !== skip) n.set(k, (n.get(k) || 0) + 1); }
        return [...n.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0]).slice(0, 4);
      };
      tips = {
        topics: [...new Set([...(last && last.topics ? [`Revision: ${last.topics}`.slice(0, 80)] : []), ...top(recent.map(r => r.topics), today && today.topics)])].slice(0, 5),
        homework: top(recent.map(r => r.homework), today && today.homework),
      };
    }
    const zoneNow = s.family_tz && s.family_tz !== 'Asia/Kolkata' ? require('../tz').familyLabel(istOf(now), s.family_tz) : null;
    const withMs = c => c && { ...c, start_ms: istMs(c.scheduled_at), end_ms: istMs(c.scheduled_at) + c.duration_min * 60e3, open_ms: istMs(c.scheduled_at) - START_BEFORE * 60e3,
      local: s.family_tz ? require('../tz').familyLabel(c.scheduled_at, s.family_tz) : null };
    // Graduation and post-test on the class page: this course when it is ready or graduated, and an earlier graduated
    // course whose post-test is not done yet (the student may already be on the next level).
    const gradOpen = await db.all(`SELECT e.id FROM enrollments e LEFT JOIN post_tests p ON p.enrollment_id = e.id
      WHERE e.student_id = @sid AND e.graduated_at IS NOT NULL AND (p.id IS NULL OR p.status <> 'Done') ${isMgr ? '' : 'AND e.teacher_id = @tid'}
      ORDER BY e.id DESC LIMIT 2`, { sid, tid: req.user.teacher_id || -1 });
    const grad_ids = [...new Set([...(e && ['Active', 'Completed'].includes(e.status) ? [e.id] : []), ...gradOpen.map(r => r.id)])];
    // The next class still to update (before now, still Scheduled), for "Next class to update →".
    const todo = await db.get(`SELECT cl.id FROM classes cl WHERE cl.status = 'Scheduled' AND cl.scheduled_at < @now ${isMgr ? '' : 'AND cl.teacher_id = @tid'}
      AND cl.id <> @cur ORDER BY cl.scheduled_at LIMIT 1`, { now: istOf(now), tid: req.user.teacher_id || -1, cur: today ? today.id : -1 });
    // Teacher: whether their "♥ Happy family" note is in (or the family is already a well-wisher).
    const happy = req.user.role === 'teacher' ? ((await db.get('SELECT 1 AS x FROM well_wishers WHERE student_id = ?', [s.id])) ? 'yes'
      : (await db.get(`SELECT 1 AS x FROM well_wisher_suggestions WHERE student_id = ? AND status = 'Waiting'`, [s.id])) ? 'sent' : 'no') : undefined;
    res.set('Cache-Control', 'no-store');
    res.json({
      picked: !!picked, next_todo: todo ? todo.id : null,
      now, start_before: START_BEFORE, no_show_after: NO_SHOW_AFTER,
      student: { id: s.id, name: s.student_name, first: s.first_name || s.student_name.split(' ')[0], age: s.age, ml_home: s.ml_home, parent: s.parent_name, family_zone: s.family_tz || null, family_now: zoneNow, happy_family: happy, class_group: s.whatsapp_link || null },
      grad_ids,
      course: e ? { id: e.id, course: e.course, class_mode: e.class_mode, status: e.status, total: e.total_classes, done: e.completed_classes, teacher: e.teacher_name, meet_link: !!e.meet_link } : null,
      today: withMs(today), last: last || null, next: next.map(withMs), tips,
      setup: req.user.teacher_id ? await checkToday(db, req.user.teacher_id) : null,
    });
  });

  // A small download for the internet speed part of the check.
  app.get('/api/speedtest', P, (_req, res) => {
    res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Encoding': 'identity' });
    res.send(crypto.randomBytes(512 * 1024));
  });
};

module.exports.checkToday = checkToday;
module.exports.NO_SHOW_AFTER = NO_SHOW_AFTER;
