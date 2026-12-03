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
/** "Mon–Fri 7:00 AM–8:00 AM" for the same time on several days. */
const DAYS_ORDER = [1, 2, 3, 4, 5, 6, 0];
function batchLabel(list) {
  const days = [...new Set(list.map(w => w.weekday))].sort((a, b) => DAYS_ORDER.indexOf(a) - DAYS_ORDER.indexOf(b));
  const idx = days.map(d => DAYS_ORDER.indexOf(d)); const runs = [];
  for (const i of idx) { const r = runs[runs.length - 1]; if (r && i === r[1] + 1) r[1] = i; else runs.push([i, i]); }
  const names = runs.map(([a, b]) => (b - a >= 2 ? `${H.DAY[DAYS_ORDER[a]]}–${H.DAY[DAYS_ORDER[b]]}` : a === b ? H.DAY[DAYS_ORDER[a]] : `${H.DAY[DAYS_ORDER[a]]}, ${H.DAY[DAYS_ORDER[b]]}`)).join(', ');
  const w = list[0];
  return `${names} ${H.t12(w.start_time)}–${H.t12(w.end_time)}`;
}
const managers = async t => (await t.all(`SELECT id FROM users WHERE active = 1 AND role IN ('admin', 'manager')`)).map(x => x.id);

/** The day's hours after a request is applied (for the Regular rule), with the other waiting requests counted. */
function after(hours, waiting, changes) {
  let list = hours.map(h => ({ ...h }));
  for (const r of [...waiting, ...[].concat(changes)]) {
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
    const batches = new Map();
    for (const r of requests) {
      const k = r.batch || String(r.id);
      if (!batches.has(k)) batches.set(k, { batch: k, kind: r.kind, status: r.status, note: r.note, reason: r.reason, start_time: r.start_time, end_time: r.end_time, created_at: r.created_at, days: [] });
      batches.get(k).days.push(r.weekday);
    }
    return { teacher: t, regular_min_hours: H.REGULAR_MIN / 60,
      hours: hours.map(h => ({ ...h, booked: H.bookedIn(booked, h) })), per_day: H.perDay(hours),
      requests: [...batches.values()].map(g => ({ ...g, label: batchLabel(g.days.map(d => ({ weekday: d, start_time: g.start_time, end_time: g.end_time }))) })) };
  }

  // ---- My hours (teachers) ----
  app.get('/api/my/hours', teacherOnly, async (req, res) => res.json(await myHours(req.user.teacher_id)));

  // Ask to add a time (one day or several) or to remove times (the same time on several days). One batch per ask.
  app.post('/api/my/hour-requests', teacherOnly, async (req, res) => {
    const id = req.user.teacher_id; const b = req.body;
    const kind = oneOf(b.kind, ['add', 'remove'], { required: true, name: 'Request' });
    const reason = str(b.reason, { max: 300, name: 'Reason' }) || null;
    const t = await db.get('SELECT id, name, employment_type FROM teachers WHERE id = ?', [id]);
    const hours = await db.all('SELECT id, weekday, start_time, end_time FROM teacher_hours WHERE teacher_id = ?', [id]);
    const waiting = await db.all(`SELECT * FROM teacher_hour_requests WHERE teacher_id = ? AND status = 'Waiting'`, [id]);
    let list;
    if (kind === 'remove') {
      const ids = [].concat(b.hour_ids || b.hour_id || []).map(x => idParam(x));
      if (!ids.length || ids.length > 7) throw bad('Choose the time to remove');
      list = ids.map(hid => { const h = hours.find(x => x.id === hid); if (!h) throw notFound('That time'); return { weekday: h.weekday, start_time: h.start_time, end_time: h.end_time }; });
      const booked = await H.bookedClasses(db, id);
      const busy = list.filter(w => H.bookedIn(booked, w));
      if (busy.length) throw bad(`${busy.map(H.label).join(', ')} has classes booked, so it can’t be removed. Talk to the Manager to move them first.`);
      if (list.some(w => waiting.some(r => r.kind === 'remove' && r.weekday === w.weekday && r.start_time === w.start_time))) throw bad('You already asked to remove this time');
    } else {
      const days = [...new Set([].concat(b.weekdays ?? b.weekday ?? []).map(x => int(x, { min: 0, max: 6, required: true, name: 'Day' })))];
      if (!days.length) throw bad('Choose the day or days', { field: 'Days' });
      if (!isValidTime(b.start_time) || !isValidTime(b.end_time) || b.start_time >= b.end_time) throw bad('Choose a start and an end time', { field: 'Time' });
      list = days.map(wd => ({ weekday: wd, start_time: b.start_time, end_time: b.end_time }));
      for (const w of list) {
        const clash = [...hours, ...waiting.filter(r => r.kind === 'add')].find(x => x.weekday === w.weekday && x.start_time < w.end_time && w.start_time < x.end_time);
        if (clash) throw bad(`That overlaps ${H.label(clash)}, which you already have or asked for`, { field: 'Time' });
      }
    }
    // Regular teachers: each day touched still has at least 6 hours (or none) once everything asked for is done.
    if (t.employment_type === 'Regular') {
      const next = after(hours, waiting, list.map(w => ({ kind, ...w })));
      const per = H.perDay(next);
      const shortDay = list.find(w => per[w.weekday] > 0 && per[w.weekday] < H.REGULAR_MIN);
      if (shortDay) throw bad(`Regular teachers need at least 6 hours on a working day: ${H.DAY[shortDay.weekday]} would have ${+(per[shortDay.weekday] / 60).toFixed(1)} h. Ask to add another time that day too.`);
    }
    const batch = require('crypto').randomBytes(6).toString('hex');
    const r = await db.tx(async tx => {
      for (const w of list) await tx.run(`INSERT INTO teacher_hour_requests (teacher_id, kind, weekday, start_time, end_time, reason, batch) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, kind, w.weekday, w.start_time, w.end_time, reason, batch]);
      await notify(tx, await managers(tx), { kind: 'hour_request', title: `${t.name} asks to ${kind} ${batchLabel(list)}`, body: reason, link: '#/teachers' }, req.user.id);
      return { batch, n: list.length };
    });
    res.status(201).json(r);
  });
  app.delete('/api/my/hour-requests/:batch', teacherOnly, async (req, res) => {
    const r = await db.run(`UPDATE teacher_hour_requests SET status = 'Withdrawn', decided_at = now_iso() WHERE COALESCE(batch, id::text) = ? AND teacher_id = ? AND status = 'Waiting'`,
      [String(req.params.batch).slice(0, 40), req.user.teacher_id]);
    if (!r.rowCount) throw notFound('Request');
    res.json({ ok: true });
  });

  // ---- Hour changes to approve (Manager): one line per ask (batch) ----
  app.get('/api/hour-requests', mgr, async (_req, res) => {
    const rows = await db.all(`SELECT r.*, COALESCE(r.batch, r.id::text) AS bkey, t.name AS teacher_name, t.employment_type FROM teacher_hour_requests r JOIN teachers t ON t.id = r.teacher_id
      WHERE r.status = 'Waiting' ORDER BY r.created_at, r.weekday`);
    const out = new Map();
    for (const r of rows) {
      if (!out.has(r.bkey)) out.set(r.bkey, { batch: r.bkey, teacher_id: r.teacher_id, teacher_name: r.teacher_name, employment_type: r.employment_type, kind: r.kind, reason: r.reason, created_at: r.created_at, days: [], start_time: r.start_time, end_time: r.end_time, booked: 0 });
      const g = out.get(r.bkey); g.days.push(r.weekday);
      if (r.kind === 'remove') g.booked += H.bookedIn(await H.bookedClasses(db, r.teacher_id), r);
    }
    res.json([...out.values()].map(g => ({ ...g, label: batchLabel(g.days.map(d => ({ weekday: d, start_time: g.start_time, end_time: g.end_time }))) })));
  });
  app.post('/api/hour-requests/:batch/decide', mgr, async (req, res) => {
    const rows = await db.all(`SELECT r.*, t.name FROM teacher_hour_requests r JOIN teachers t ON t.id = r.teacher_id WHERE COALESCE(r.batch, r.id::text) = ?`, [String(req.params.batch).slice(0, 40)]);
    if (!rows.length) throw notFound('Request');
    if (rows.some(r => r.status !== 'Waiting')) throw bad(`This request is already ${rows.find(r => r.status !== 'Waiting').status.toLowerCase()}`);
    const approve = bool(req.body.approve);
    const note = str(req.body.note, { max: 300, name: 'Note' }) || null;
    const tid = rows[0].teacher_id; const kind = rows[0].kind;
    await db.tx(async tx => {
      if (approve && kind === 'remove') {
        const booked = await H.bookedClasses(tx, tid);
        const busy = rows.filter(r => H.bookedIn(booked, r));
        if (busy.length) throw bad(`Classes have been booked in ${busy.map(H.label).join(', ')} since the teacher asked. Move them first, or decline.`);
        for (const r of rows) {
          await tx.run('DELETE FROM teacher_hours WHERE teacher_id = ? AND weekday = ? AND start_time = ? AND end_time = ?', [tid, r.weekday, r.start_time, r.end_time]);
          await tx.run('DELETE FROM teacher_slots WHERE teacher_id = ? AND weekday = ? AND start_time < ? AND ? < end_time', [tid, r.weekday, r.end_time, r.start_time]);
        }
      }
      if (approve && kind === 'add') {
        const hours = await tx.all('SELECT weekday, start_time, end_time FROM teacher_hours WHERE teacher_id = ?', [tid]);
        const merged = H.tidy([...hours, ...rows.map(r => ({ weekday: r.weekday, start_time: r.start_time, end_time: r.end_time }))]);
        for (const wd of new Set(rows.map(r => r.weekday))) {
          await tx.run('DELETE FROM teacher_hours WHERE teacher_id = ? AND weekday = ?', [tid, wd]);
          for (const h of merged.filter(x => x.weekday === wd)) await tx.run('INSERT INTO teacher_hours (teacher_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)', [tid, h.weekday, h.start_time, h.end_time]);
        }
      }
      await tx.run(`UPDATE teacher_hour_requests SET status = ?, note = ?, decided_by = ?, decided_at = now_iso() WHERE id = ANY(?::int[])`, [approve ? 'Approved' : 'Declined', note, req.user.id, rows.map(r => r.id)]);
      const label = batchLabel(rows);
      await audit(tx, req.user, 'teacher', tid, approve ? `hours_${kind}_approved` : `hours_${kind}_declined`, null, { time: label, note });
      const u = await tx.get('SELECT id FROM users WHERE teacher_id = ? AND active = 1', [tid]);
      if (u) await notify(tx, [u.id], { kind: 'hour_request_decided', title: `${approve ? 'Approved' : 'Declined'}: ${kind} ${label}`, body: note, link: '#/my-hours' }, req.user.id);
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
