'use strict';
// Teachers' own pages: My hours (ask to add or remove a weekly time; Remove only where no classes are booked from today
// on) and Suggestions. The Manager approves hour changes (Teachers page) and answers suggestions (Teacher suggestions).
const { audit } = require('../audit');
const { HttpError, bad, notFound, forbidden, str, oneOf, bool, idParam, int, isValidTime } = require('../util');
const { notify } = require('../notify');
const H = require('../teacher-hours');

const TOPICS = ['Classes & materials', 'Families', 'This app', 'Other'];
const STATUSES = ['New', 'Seen', 'Planned', 'Done', 'Not now'];

const teacherOnly = (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, 'Please sign in'));
  if (req.user.access_role !== 'teacher' || !req.user.teacher_id) return next(forbidden('For teachers'));
  next();
};
const managers = async t => (await t.all(`SELECT id FROM users WHERE active = 1 AND role IN ('admin', 'manager')`)).map(x => x.id);

/** The day's hours after a request is applied (for the Regular rule), with the other waiting requests counted. */
function after(hours, waiting, change) {
  let list = hours.map(h => ({ ...h }));
  for (const r of [...waiting, change]) {
    if (r.kind === 'add') list.push({ weekday: r.weekday, start_time: r.start_time, end_time: r.end_time });
    else list = list.filter(h => !(h.weekday === r.weekday && h.start_time === r.start_time && h.end_time === r.end_time));
  }
  return H.tidy(list);
}

module.exports = (app, { db, access }) => {
  const mgr = access.perm('teachers', { manager: true });

  async function myHours(teacherId) {
    const t = await db.get('SELECT id, name, employment_type FROM teachers WHERE id = ?', [teacherId]);
    const hours = await db.all('SELECT id, weekday, start_time, end_time FROM teacher_hours WHERE teacher_id = ? ORDER BY weekday, start_time', [teacherId]);
    const booked = await H.bookedClasses(db, teacherId);
    const requests = await db.all(`SELECT * FROM teacher_hour_requests WHERE teacher_id = ? AND (status = 'Waiting' OR decided_at > ?) ORDER BY created_at DESC`,
      [teacherId, new Date(Date.now() - 14 * 864e5).toISOString()]);
    return { teacher: t, regular_min_hours: H.REGULAR_MIN / 60,
      hours: hours.map(h => ({ ...h, booked: H.bookedIn(booked, h) })), per_day: H.perDay(hours), requests };
  }

  // ---- My hours (teachers) ----
  app.get('/api/my/hours', teacherOnly, async (req, res) => res.json(await myHours(req.user.teacher_id)));

  app.post('/api/my/hour-requests', teacherOnly, async (req, res) => {
    const id = req.user.teacher_id; const b = req.body;
    const kind = oneOf(b.kind, ['add', 'remove'], { required: true, name: 'Request' });
    const reason = str(b.reason, { max: 300, name: 'Reason' }) || null;
    const t = await db.get('SELECT id, name, employment_type FROM teachers WHERE id = ?', [id]);
    const hours = await db.all('SELECT id, weekday, start_time, end_time FROM teacher_hours WHERE teacher_id = ?', [id]);
    const waiting = await db.all(`SELECT * FROM teacher_hour_requests WHERE teacher_id = ? AND status = 'Waiting'`, [id]);
    let w;
    if (kind === 'remove') {
      const h = hours.find(x => x.id === idParam(b.hour_id));
      if (!h) throw notFound('That time');
      w = { weekday: h.weekday, start_time: h.start_time, end_time: h.end_time };
      if (H.bookedIn(await H.bookedClasses(db, id), w)) throw bad('This time has classes booked, so it can’t be removed. Talk to the Manager to move them first.');
      if (waiting.some(r => r.kind === 'remove' && r.weekday === w.weekday && r.start_time === w.start_time)) throw bad('You already asked to remove this time');
    } else {
      w = { weekday: int(b.weekday, { min: 0, max: 6, required: true, name: 'Day' }), start_time: b.start_time, end_time: b.end_time };
      if (!isValidTime(w.start_time) || !isValidTime(w.end_time) || w.start_time >= w.end_time) throw bad('Choose a start and an end time', { field: 'Time' });
      const clash = [...hours, ...waiting.filter(r => r.kind === 'add')].find(x => x.weekday === w.weekday && x.start_time < w.end_time && w.start_time < x.end_time);
      if (clash) throw bad(`That overlaps ${H.label(clash)}, which you already have or asked for`, { field: 'Time' });
    }
    // Regular teachers: the day must still have at least 6 hours (or none) once everything asked for is done.
    if (t.employment_type === 'Regular') {
      const next = after(hours, waiting, { kind, ...w });
      const m = H.perDay(next)[w.weekday];
      if (m > 0 && m < H.REGULAR_MIN) throw bad(`Regular teachers need at least 6 hours on a working day: ${H.DAY[w.weekday]} would have ${+(m / 60).toFixed(1)} h. Ask to add another time that day too.`);
    }
    const r = await db.tx(async tx => {
      const x = await tx.get(`INSERT INTO teacher_hour_requests (teacher_id, kind, weekday, start_time, end_time, reason) VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
        [id, kind, w.weekday, w.start_time, w.end_time, reason]);
      await notify(tx, await managers(tx), { kind: 'hour_request', title: `${t.name} asks to ${kind} ${H.label(w)}`, body: reason, link: '#/teachers' }, req.user.id);
      return x;
    });
    res.status(201).json(r);
  });
  app.delete('/api/my/hour-requests/:id', teacherOnly, async (req, res) => {
    const r = await db.run(`UPDATE teacher_hour_requests SET status = 'Withdrawn', decided_at = now_iso() WHERE id = ? AND teacher_id = ? AND status = 'Waiting'`,
      [idParam(req.params.id), req.user.teacher_id]);
    if (!r.rowCount) throw notFound('Request');
    res.json({ ok: true });
  });

  // ---- Hour changes to approve (Manager) ----
  app.get('/api/hour-requests', mgr, async (_req, res) => {
    const rows = await db.all(`SELECT r.*, t.name AS teacher_name, t.employment_type FROM teacher_hour_requests r JOIN teachers t ON t.id = r.teacher_id
      WHERE r.status = 'Waiting' ORDER BY r.created_at`);
    for (const r of rows) r.booked = r.kind === 'remove' ? H.bookedIn(await H.bookedClasses(db, r.teacher_id), r) : 0;
    res.json(rows);
  });
  app.post('/api/hour-requests/:id/decide', mgr, async (req, res) => {
    const r = await db.get(`SELECT r.*, t.name FROM teacher_hour_requests r JOIN teachers t ON t.id = r.teacher_id WHERE r.id = ?`, [idParam(req.params.id)]);
    if (!r) throw notFound('Request');
    if (r.status !== 'Waiting') throw bad(`This request is already ${r.status.toLowerCase()}`);
    const approve = bool(req.body.approve);
    const note = str(req.body.note, { max: 300, name: 'Note' }) || null;
    await db.tx(async tx => {
      if (approve && r.kind === 'remove') {
        if (H.bookedIn(await H.bookedClasses(tx, r.teacher_id), r)) throw bad('Classes have been booked in this time since the teacher asked. Move them first, or decline.');
        await tx.run('DELETE FROM teacher_hours WHERE teacher_id = ? AND weekday = ? AND start_time = ? AND end_time = ?', [r.teacher_id, r.weekday, r.start_time, r.end_time]);
        await tx.run('DELETE FROM teacher_slots WHERE teacher_id = ? AND weekday = ? AND start_time < ? AND ? < end_time', [r.teacher_id, r.weekday, r.end_time, r.start_time]);
      }
      if (approve && r.kind === 'add') {
        const hours = await tx.all('SELECT weekday, start_time, end_time FROM teacher_hours WHERE teacher_id = ?', [r.teacher_id]);
        const merged = H.tidy([...hours, r]);
        await tx.run('DELETE FROM teacher_hours WHERE teacher_id = ? AND weekday = ?', [r.teacher_id, r.weekday]);
        for (const h of merged.filter(x => x.weekday === r.weekday)) await tx.run('INSERT INTO teacher_hours (teacher_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)', [r.teacher_id, h.weekday, h.start_time, h.end_time]);
      }
      await tx.run(`UPDATE teacher_hour_requests SET status = ?, note = ?, decided_by = ?, decided_at = now_iso() WHERE id = ?`, [approve ? 'Approved' : 'Declined', note, req.user.id, r.id]);
      await audit(tx, req.user, 'teacher', r.teacher_id, approve ? `hours_${r.kind}_approved` : `hours_${r.kind}_declined`, null, { time: H.label(r), note });
      const u = await tx.get('SELECT id FROM users WHERE teacher_id = ? AND active = 1', [r.teacher_id]);
      if (u) await notify(tx, [u.id], { kind: 'hour_request_decided', title: `${approve ? 'Approved' : 'Declined'}: ${r.kind} ${H.label(r)}`, body: note, link: '#/my-hours' }, req.user.id);
    });
    res.json({ ok: true });
  });

  // ---- Suggestions ----
  app.get('/api/my/suggestions', teacherOnly, async (req, res) => {
    res.json(await db.all(`SELECT id, topic, body, anonymous, source, status, reply, created_at, updated_at FROM teacher_suggestions WHERE teacher_id = ? ORDER BY created_at DESC`, [req.user.teacher_id]));
  });
  app.post('/api/my/suggestions', teacherOnly, async (req, res) => {
    const b = req.body;
    const v = { body: str(b.body, { required: true, max: 1000, name: 'Suggestion' }), topic: oneOf(b.topic || 'Other', TOPICS, { name: 'About' }), anonymous: bool(b.anonymous) ? 1 : 0 };
    const r = await db.tx(async tx => {
      const x = await tx.get(`INSERT INTO teacher_suggestions (teacher_id, topic, body, anonymous) VALUES (?, ?, ?, ?) RETURNING id`, [req.user.teacher_id, v.topic, v.body, v.anonymous]);
      await notify(tx, await managers(tx), { kind: 'teacher_suggestion', title: `New suggestion from ${v.anonymous ? 'a teacher' : req.user.name}`, body: v.body.slice(0, 120), link: '#/teacher-suggestions' }, null);
      return x;
    });
    res.status(201).json(r);
  });
  app.get('/api/suggestions', mgr, async (req, res) => {
    const status = STATUSES.includes(req.query.status) ? req.query.status : null;
    const rows = await db.all(`SELECT s.*, t.name AS teacher_name, u.name AS replied_by_name FROM teacher_suggestions s JOIN teachers t ON t.id = s.teacher_id
      LEFT JOIN users u ON u.id = s.replied_by ${status ? 'WHERE s.status = @status' : ''} ORDER BY s.created_at DESC LIMIT 300`, { status });
    const counts = Object.fromEntries((await db.all(`SELECT status, COUNT(*)::int AS n FROM teacher_suggestions GROUP BY status`)).map(r => [r.status, r.n]));
    res.json({ suggestions: rows.map(s => (s.anonymous ? { ...s, teacher_id: null, teacher_name: null } : s)), counts, statuses: STATUSES, topics: TOPICS });
  });
  app.patch('/api/suggestions/:id', mgr, async (req, res) => {
    const s = await db.get('SELECT * FROM teacher_suggestions WHERE id = ?', [idParam(req.params.id)]);
    if (!s) throw notFound('Suggestion');
    const status = oneOf(req.body.status || s.status, STATUSES, { name: 'Status' });
    const reply = req.body.reply === undefined ? s.reply : (str(req.body.reply, { max: 600, name: 'Reply' }) || null);
    await db.tx(async tx => {
      await tx.run('UPDATE teacher_suggestions SET status = ?, reply = ?, replied_by = ?, updated_at = now_iso() WHERE id = ?', [status, reply, req.user.id, s.id]);
      if (status !== s.status || reply !== s.reply) {
        const u = await tx.get('SELECT id FROM users WHERE teacher_id = ? AND active = 1', [s.teacher_id]);
        if (u && status !== 'Seen') await notify(tx, [u.id], { kind: 'suggestion_answered', title: `Your suggestion: ${status}`, body: reply || s.body.slice(0, 120), link: '#/suggestions' }, req.user.id);
      }
    });
    res.json({ ok: true });
  });

  // Red counts for the Manager's menu.
  app.get('/api/teacher-attention', mgr, async (_req, res) => {
    res.json({
      suggestions: (await db.get(`SELECT COUNT(*)::int AS n FROM teacher_suggestions WHERE status = 'New'`)).n,
      hour_requests: (await db.get(`SELECT COUNT(*)::int AS n FROM teacher_hour_requests WHERE status = 'Waiting'`)).n,
    });
  });
};
module.exports.TOPICS = TOPICS;
