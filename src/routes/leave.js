'use strict';
// Leave & holidays (round 2): teacher leave with family choice links, academy holidays, NM Office sync.
const { audit } = require('../audit');
const { bad, notFound, conflict, forbidden, str, int, oneOf, idParam, isValidDate, today, addMinutes } = require('../util');
const L = require('../leave');
const office = require('../nm-office');

const PARTS = ['full', 'first_half', 'second_half'];
const ACTIONS = ['substitute', 'move'];

function readRange(b) {
  const from = str(b.date_from, { required: true, name: 'From', max: 10 });
  const to = str(b.date_to || b.date_from, { required: true, name: 'To', max: 10 });
  if (!isValidDate(from)) throw bad('From date is not valid', { field: 'From' });
  if (!isValidDate(to) || to < from) throw bad('To date is not valid', { field: 'To' });
  if (to > from && b.day_part && b.day_part !== 'full') throw bad('A half day is for one date only', { field: 'Time' });
  return { from, to, dayPart: oneOf(b.day_part || 'full', PARTS, { name: 'Time' }) };
}

module.exports = (app, { db, access }) => {
  const { perm } = access;
  const P = perm('leave', { manager: true });
  const sourceIsOffice = () => office.configured();

  // ---------- Teacher leave ----------
  app.get('/api/leave', P, async (req, res) => {
    await office.maybeSync(db).catch(() => {});
    await L.applyDefaults(db).catch(() => {});
    const from = isValidDate(req.query.from) ? req.query.from : addMinutes(`${today()}T00:00`, -30 * 1440).slice(0, 10);
    const leave = await L.leaveBetween(db, from, '9999-12-31', req.query.teacher ? idParam(req.query.teacher) : null);
    const cases = await db.all(`SELECT k.*, t.name AS teacher_name,
        (SELECT COUNT(*)::int FROM leave_choices ch WHERE ch.case_id = k.id) AS total,
        (SELECT COUNT(*)::int FROM leave_choices ch WHERE ch.case_id = k.id AND ch.answer IS NULL) AS waiting
      FROM leave_cases k JOIN teachers t ON t.id = k.teacher_id WHERE k.date_to >= ? ORDER BY k.date_from DESC`, [from]);
    res.json({ office: sourceIsOffice(), leave, cases });
  });

  // Preview the classes a leave would hit, with suggested substitutes (no changes).
  app.post('/api/leave/preview', P, async (req, res) => {
    const teacherId = int(req.body.teacher_id, { min: 1, required: true, name: 'Teacher' });
    const r = readRange(req.body);
    const choices = await L.planLeave(db, { teacherId, ...r });
    res.json(choices.map(c => ({ label: c.label, is_group: c.is_group, sessions: c.sessions, first_at: c.first_at, substitute: c.substitute })));
  });

  // Add leave (School is the source until NM Office is connected) and start asking families.
  app.post('/api/leave', P, async (req, res) => {
    if (sourceIsOffice()) throw bad('Leave comes from NM Office. Add it there; it syncs here.');
    const teacherId = int(req.body.teacher_id, { min: 1, required: true, name: 'Teacher' });
    const r = readRange(req.body);
    const t0 = await db.get('SELECT id, name FROM teachers WHERE id = ?', [teacherId]);
    if (!t0) throw notFound('Teacher');
    const defaultAction = oneOf(req.body.default_action || 'substitute', ACTIONS, { name: 'If no answer' });
    const out = await db.tx(async t => {
      const l = await t.get(`INSERT INTO teacher_leave (teacher_id, date_from, date_to, day_part, reason, source, created_by)
        VALUES (?,?,?,?,?, 'school', ?) RETURNING id`, [teacherId, r.from, r.to, r.dayPart, str(req.body.reason, { max: 300, name: 'Reason' }), req.user.id]);
      const k = await L.createCase(t, { teacherId, from: r.from, to: r.to, dayPart: r.dayPart, leaveId: l.id, defaultAction, user: req.user });
      await audit(t, req.user, 'teacher', teacherId, 'leave_added', null, { from: r.from, to: r.to, day_part: r.dayPart, classes_to_ask: k.choices });
      return { leave_id: l.id, case_id: k.id, choices: k.choices };
    });
    await require('../push').flush(db).catch(() => 0);
    res.status(201).json(out);
  });

  // Cancel a School leave: families not yet answered are no longer asked; answered ones stay as done.
  app.delete('/api/leave/:id', P, async (req, res) => {
    if (sourceIsOffice()) throw bad('Leave comes from NM Office. Cancel it there.');
    const l = await db.get(`SELECT * FROM teacher_leave WHERE id = ? AND source = 'school'`, [idParam(req.params.id)]);
    if (!l) throw notFound('Leave');
    await db.tx(async t => {
      await t.run(`UPDATE leave_cases SET status = 'cancelled' WHERE leave_id = ? AND status <> 'cancelled'`, [l.id]);
      await t.run('DELETE FROM teacher_leave WHERE id = ?', [l.id]);
      await audit(t, req.user, 'teacher', l.teacher_id, 'leave_cancelled', l, null, str(req.body?.reason, { max: 300 }));
    });
    res.json({ ok: true });
  });

  app.get('/api/leave-cases/:id', P, async (req, res) => {
    await L.applyDefaults(db).catch(() => {});
    const k = await db.get(`SELECT k.*, t.name AS teacher_name FROM leave_cases k JOIN teachers t ON t.id = k.teacher_id WHERE k.id = ?`, [idParam(req.params.id)]);
    if (!k) throw notFound('Leave');
    const choices = await db.all(`SELECT ch.*, st.name AS substitute_name, c.family_tz, c.first_name, e.course, e.class_mode, e.end_date
      FROM leave_choices ch LEFT JOIN teachers st ON st.id = ch.substitute_id
      LEFT JOIN enrollments e ON e.id = ch.enrollment_id LEFT JOIN students s ON s.id = e.student_id LEFT JOIN candidates c ON c.id = s.candidate_id
      WHERE ch.case_id = ? ORDER BY ch.first_at, ch.label`, [k.id]);
    for (const ch of choices) {
      ch.sessions = (await db.all(`SELECT DISTINCT scheduled_at FROM classes WHERE id = ANY(?::int[]) ORDER BY scheduled_at`, [ch.class_ids.split(',').map(Number)])).map(r => r.scheduled_at);
      ch.locked = ch.pin_fails >= L.MAX_PIN_FAILS;
    }
    res.json({ ...k, choices, lead_minutes: L.DEFAULT_LEAD_MIN });
  });

  app.patch('/api/leave-cases/:id', P, async (req, res) => {
    const k = await db.get('SELECT * FROM leave_cases WHERE id = ?', [idParam(req.params.id)]);
    if (!k) throw notFound('Leave');
    const action = oneOf(req.body.default_action, ACTIONS, { required: true, name: 'If no answer' });
    await db.run('UPDATE leave_cases SET default_action = ? WHERE id = ?', [action, k.id]);
    await audit(db, req.user, 'leave_case', k.id, 'updated', { default_action: k.default_action }, { default_action: action });
    res.json({ ok: true });
  });

  // A changed case (NM Office): check again — new affected classes get choices; the note is cleared.
  app.post('/api/leave-cases/:id/recheck', P, async (req, res) => {
    const k = await db.get('SELECT * FROM leave_cases WHERE id = ?', [idParam(req.params.id)]);
    if (!k) throw notFound('Leave');
    const lv = k.source === 'nm_office' ? await db.get(`SELECT * FROM teacher_leave WHERE source = 'nm_office' AND office_id = ? AND status = 'approved'`, [k.office_id]) : null;
    const added = await db.tx(async t => {
      if (k.source === 'nm_office' && !lv) {
        await t.run(`UPDATE leave_cases SET status = 'cancelled', change_note = NULL WHERE id = ?`, [k.id]);
        return 0;
      }
      const range = lv ? { from: lv.date_from, to: lv.date_to, dayPart: lv.day_part, split: lv.half_split } : { from: k.date_from, to: k.date_to, dayPart: k.day_part, split: k.half_split };
      const handled = new Set((await t.all('SELECT class_ids FROM leave_choices WHERE case_id = ?', [k.id])).flatMap(r => r.class_ids.split(',').map(Number)));
      // Unanswered choices whose classes are no longer in the leave are dropped.
      const still = new Set((await L.affectedClasses(t, { teacherId: k.teacher_id, ...range })).map(c => c.id));
      for (const ch of await t.all('SELECT * FROM leave_choices WHERE case_id = ? AND answer IS NULL', [k.id]))
        if (!ch.class_ids.split(',').map(Number).some(id => still.has(id))) await t.run('DELETE FROM leave_choices WHERE id = ?', [ch.id]);
      const fresh = (await L.planLeave(t, { teacherId: k.teacher_id, ...range })).map(c => ({ ...c, classes: c.classes.filter(x => !handled.has(x.id)) })).filter(c => c.classes.length);
      for (const c of fresh) { c.first_at = c.classes.map(x => x.scheduled_at).sort()[0]; await L.insertChoice(t, k.id, c); }
      const open = (await t.get('SELECT COUNT(*)::int n FROM leave_choices WHERE case_id = ? AND answer IS NULL', [k.id])).n;
      await t.run(`UPDATE leave_cases SET date_from = ?, date_to = ?, day_part = ?, half_split = ?, status = ?, change_note = NULL WHERE id = ?`, [range.from, range.to, range.dayPart, range.split || null, open ? 'open' : 'done', k.id]);
      await audit(t, req.user, 'leave_case', k.id, 'rechecked', null, { added: fresh.length });
      return fresh.length;
    });
    res.json({ added });
  });

  // Manager: change the offered substitute (before an answer), answer for a family / a group, reset a locked link.
  app.patch('/api/leave-choices/:id', P, async (req, res) => {
    const ch = await db.get('SELECT * FROM leave_choices WHERE id = ?', [idParam(req.params.id)]);
    if (!ch) throw notFound('Choice');
    if (ch.answer) throw conflict('Already answered');
    const sid = req.body.substitute_id ? int(req.body.substitute_id, { min: 1, name: 'Substitute' }) : null;
    await db.run('UPDATE leave_choices SET substitute_id = ? WHERE id = ?', [sid, ch.id]);
    res.json({ ok: true });
  });
  app.get('/api/leave-choices/:id/substitutes', P, async (req, res) => {
    const ch = await db.get('SELECT ch.*, k.teacher_id FROM leave_choices ch JOIN leave_cases k ON k.id = ch.case_id WHERE ch.id = ?', [idParam(req.params.id)]);
    if (!ch) throw notFound('Choice');
    const ids = ch.class_ids.split(',').map(Number);
    const rows = await db.all(`SELECT DISTINCT cl.scheduled_at, cl.format, e.course FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id WHERE cl.id = ANY(?::int[]) AND cl.status = 'Scheduled'`, [ids]);
    if (!rows.length) return res.json([]);
    res.json(await L.findSubstitute(db, { sessions: rows.map(r => r.scheduled_at).sort(), format: rows[0].format, course: rows[0].course }, { exclude: ch.teacher_id }));
  });
  app.post('/api/leave-choices/:id/decide', P, async (req, res) => {
    const answer = oneOf(req.body.answer, ['substitute', 'move', 'cancel'], { required: true, name: 'What to do' });
    const r = await db.tx(async t => {
      const ch = await t.get('SELECT * FROM leave_choices WHERE id = ? FOR UPDATE', [idParam(req.params.id)]);
      if (!ch) throw notFound('Choice');
      if (ch.answer) throw conflict('Already answered');
      const k = await t.get('SELECT status FROM leave_cases WHERE id = ?', [ch.case_id]);
      if (k.status === 'cancelled') throw bad('This leave was cancelled');
      const sid = req.body.substitute_id ? int(req.body.substitute_id, { min: 1, name: 'Substitute' }) : null;
      if (answer === 'substitute' && !sid && !ch.substitute_id) throw bad('Choose the substitute teacher');
      return L.applyChoice(t, ch, answer, 'manager', req.user, { substituteId: sid });
    });
    res.json(r);
  });
  app.post('/api/leave-choices/:id/unlock', P, async (req, res) => {
    const ch = await db.get('SELECT id, label FROM leave_choices WHERE id = ?', [idParam(req.params.id)]);
    if (!ch) throw notFound('Choice');
    await db.run('UPDATE leave_choices SET pin_fails = 0 WHERE id = ?', [ch.id]);
    await audit(db, req.user, 'leave_case', 0, 'link_unlocked', null, { choice: ch.label });
    res.json({ ok: true });
  });

  // ---------- Holidays ----------
  app.get('/api/holidays', P, async (req, res) => {
    await office.maybeSync(db).catch(() => {});
    const from = isValidDate(req.query.from) ? req.query.from : addMinutes(`${today()}T00:00`, -30 * 1440).slice(0, 10);
    const rows = await db.all(`SELECT h.date, string_agg(DISTINCT h.name, ' / ') AS name, bool_or(h.source = 'nm_office') AS from_office, bool_or(h.source = 'school') AS from_school,
        d.decision, d.handling, d.classes AS handled, d.decided_at, u.name AS decided_by_name,
        (SELECT COUNT(*)::int FROM classes cl WHERE substr(cl.scheduled_at,1,10) = h.date AND cl.status = 'Scheduled') AS scheduled
      FROM holidays h LEFT JOIN holiday_decisions d ON d.date = h.date LEFT JOIN users u ON u.id = d.decided_by
      WHERE h.date >= ? GROUP BY h.date, d.decision, d.handling, d.classes, d.decided_at, u.name ORDER BY h.date`, [from]);
    res.json({ office: sourceIsOffice(), holidays: rows });
  });

  app.post('/api/holidays/preview', P, async (req, res) => {
    const r = readRange(req.body);
    const out = [];
    for (let d = r.from; d <= r.to; d = addMinutes(`${d}T00:00`, 1440).slice(0, 10)) {
      const rows = await db.all(`SELECT cl.id, cl.teacher_id, e.student_id FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id
        WHERE substr(cl.scheduled_at,1,10) = ? AND cl.status = 'Scheduled' AND cl.counted = 0`, [d]);
      out.push({ date: d, classes: rows.length, students: new Set(rows.map(x => x.student_id)).size, teachers: new Set(rows.map(x => x.teacher_id)).size });
    }
    res.json(out);
  });

  // Add a holiday (School source) — closed, classes moved or cancelled.
  app.post('/api/holidays', P, async (req, res) => {
    if (sourceIsOffice()) throw bad('Holidays come from NM Office. Add them there; here you choose whether classes close.');
    const r = readRange(req.body);
    const name = str(req.body.name, { required: true, max: 120, name: 'Name' });
    const handling = oneOf(req.body.handling || 'move', ['move', 'cancel'], { name: 'Classes that day' });
    let classes = 0;
    await db.tx(async t => {
      for (let d = r.from; d <= r.to; d = addMinutes(`${d}T00:00`, 1440).slice(0, 10)) {
        await t.run(`INSERT INTO holidays (date, name, source, created_by) VALUES (?, ?, 'school', ?) ON CONFLICT (date, source) DO UPDATE SET name = EXCLUDED.name`, [d, name, req.user.id]);
        classes += (await L.decideHoliday(t, d, { decision: 'closed', handling }, req.user)).classes;
      }
    });
    res.status(201).json({ classes });
  });

  // Decide a holiday date (NM Office holidays, or change a School one): close (move / cancel) or run as usual.
  app.post('/api/holidays/:date/decide', P, async (req, res) => {
    const date = req.params.date;
    if (!isValidDate(date)) throw bad('Date is not valid');
    if (!(await db.get('SELECT 1 AS x FROM holidays WHERE date = ?', [date]))) throw notFound('Holiday');
    const decision = oneOf(req.body.decision, ['closed', 'open'], { required: true, name: 'Decision' });
    const handling = decision === 'closed' ? oneOf(req.body.handling || 'move', ['move', 'cancel'], { name: 'Classes that day' }) : null;
    const r = await db.tx(t => L.decideHoliday(t, date, { decision, handling }, req.user));
    res.json(r);
  });

  // Remove a School holiday. Classes already moved stay moved (re-book them if needed).
  app.delete('/api/holidays/:date', P, async (req, res) => {
    const date = req.params.date;
    if (!isValidDate(date)) throw bad('Date is not valid');
    const h = await db.get(`SELECT * FROM holidays WHERE date = ? AND source = 'school'`, [date]);
    if (!h) throw notFound('Holiday');
    await db.tx(async t => {
      await t.run(`DELETE FROM holidays WHERE date = ? AND source = 'school'`, [date]);
      if (!(await t.get('SELECT 1 AS x FROM holidays WHERE date = ?', [date]))) {
        await L.decideHoliday(t, date, { decision: 'open' }, req.user);
        await t.run('DELETE FROM holiday_decisions WHERE date = ?', [date]);
      }
      await audit(t, req.user, 'holiday', 0, 'removed', h, null);
    });
    res.json({ ok: true });
  });

  // ---------- NM Office ----------
  app.get('/api/nm-office', P, async (_req, res) => {
    const st = await office.readState(db);
    res.json({ configured: office.configured(), synced_at: st.synced_at || null, checked_at: st.checked_at || null, ok: st.ok ?? null,
      message: st.message || null, versions: st.versions || null, unmatched: st.unmatched || [], last: st.last || null });
  });
  app.post('/api/nm-office/sync', P, async (req, res) => {
    if (!office.configured()) throw bad('NM Office is not connected (NM_OFFICE_URL is not set)');
    res.json(await office.sync(db, { force: true, reason: 'Sync now by ' + req.user.name }));
  });
};

/** Public routes (no login): the family's leave link and NM Office change notices. */
module.exports.publicRoutes = (app, { db }) => {
  app.get('/api/public/leave/:token', async (req, res) => {
    await L.applyDefaults(db).catch(() => {});
    const v = await L.publicView(db, req.params.token);
    if (!v) throw notFound('Link');
    res.set('Cache-Control', 'no-store');
    res.json(v);
  });
  app.post('/api/public/leave/:token', async (req, res) => {
    const r = await L.familyAnswer(db, req.params.token, { pin: req.body.pin, answer: req.body.answer });
    if (!r) throw notFound('Link');
    if (r.pinError) throw bad(r.pinError, { field: 'PIN' });
    res.json({ ...r, view: await L.publicView(db, req.params.token) });
  });

  // NM Office change notice: check the signature, then fetch the window again.
  app.post('/api/hooks/nm-office', async (req, res) => {
    if (!office.configured()) throw notFound('Not found');
    if (!office.verifyNotice(req.headers, req.rawBody)) throw forbidden('Bad signature');
    // Fetch now (a serverless function may stop once it answers); a failure is recorded and retried by the safety net.
    const r = await office.sync(db, { force: true, reason: `notice ${String(req.body?.event || '').slice(0, 40)}` }).catch(e => ({ ok: false, message: e.message }));
    res.json({ ok: true, synced: !!r.ok });
  });
};
