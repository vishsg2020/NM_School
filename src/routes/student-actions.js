'use strict';
// PT-03 student actions: red flag (Admin alerted), Remove = archive (future classes cancelled, history kept; the Admin
// can restore), and the monitor link: a no-login page with student, course, teacher, classes and payment status.
const crypto = require('crypto');
const { linkToken } = require('../demo-context');
const { audit } = require('../audit');
const { notify } = require('../notify');
const { sendEmail } = require('../email');
const { bad, notFound, forbidden, str, idParam, bool, today, isValidDate } = require('../util');

module.exports = (app, { db, access }) => {
  const { perm, requireAdmin: admin } = access;
  const student = id => db.get(`SELECT s.*, c.student_name, c.lead_id FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.id = ?`, [id]);
  const mgrOnly = req => { if (req.user.role !== 'manager') throw forbidden(); };
  async function alertAdmins(t, actor, { kind, title, body, link }) {
    const admins = await t.all(`SELECT id, email FROM users WHERE role = 'admin' AND active = 1`);
    await notify(t, admins.map(a => a.id), { kind, title, body, link }, actor.id);
    return admins;
  }

  // ---------- Red flag ----------
  app.post('/api/students/:id/flag', perm('students'), async (req, res) => {
    mgrOnly(req);
    const s = await student(idParam(req.params.id)); if (!s) throw notFound('Student');
    const note = str(req.body.note, { required: true, name: 'What is the concern?', max: 500 });
    let admins;
    await db.tx(async t => {
      await t.run('UPDATE students SET flagged_at = now_iso(), flagged_by = ?, flag_note = ? WHERE id = ?', [req.user.id, note, s.id]);
      await audit(t, req.user, 'student', s.id, 'flagged', { flag_note: s.flag_note }, { flag_note: note });
      admins = await alertAdmins(t, req.user, { kind: 'student_flag', title: `⚑ Flagged: ${s.student_name}`, body: note, link: `#/student/${s.id}` });
    });
    await sendEmail(db, { to: admins.map(a => a.email), subject: `Flagged student: ${s.student_name} (${s.student_code})`, text: `${req.user.name} flagged ${s.student_name}:\n\n${note}` }).catch(() => {});
    res.json(await student(s.id));
  });
  app.delete('/api/students/:id/flag', perm('students'), async (req, res) => {
    mgrOnly(req);
    const s = await student(idParam(req.params.id)); if (!s) throw notFound('Student');
    await db.tx(async t => {
      await t.run('UPDATE students SET flagged_at = NULL, flagged_by = NULL, flag_note = NULL WHERE id = ?', [s.id]);
      await audit(t, req.user, 'student', s.id, 'flag_cleared', { flag_note: s.flag_note }, null, str(req.body?.reason, { max: 300 }));
    });
    res.json(await student(s.id));
  });

  // ---------- Remove (archive) ----------
  app.post('/api/students/:id/remove', perm('students'), async (req, res) => {
    mgrOnly(req);
    const s = await student(idParam(req.params.id)); if (!s) throw notFound('Student');
    if (s.archived_at) throw bad('This student is already removed');
    const reason = str(req.body.reason, { required: !req.query.preview, name: 'Reason', max: 500 });
    const t0 = today();
    const future = await db.all(`SELECT cl.id FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id
      WHERE e.student_id = ? AND cl.status = 'Scheduled' AND cl.counted = 0 AND substr(cl.scheduled_at,1,10) > ?`, [s.id, t0]);
    if (req.query.preview) return res.json({ classes_removed: future.length });
    let admins;
    await db.tx(async t => {
      await t.run(`DELETE FROM classes WHERE id = ANY(?::int[])`, [future.map(c => c.id)]);
      const open = await t.all(`SELECT id, status FROM enrollments WHERE student_id = ? AND status IN ('Active','Paused','Upcoming')`, [s.id]);
      for (const e of open) {
        await t.run(`UPDATE enrollment_pauses SET restarted_on = ? WHERE enrollment_id = ? AND restarted_on IS NULL`, [t0, e.id]);
        await t.run(`UPDATE enrollments SET status = 'Terminated', terminated_on = ?, termination_reason = ?, end_date = ?, updated_at = now_iso() WHERE id = ?`,
          [t0, `Student removed: ${reason}`, t0, e.id]);
        await audit(t, req.user, 'enrollment', e.id, 'terminated', { status: e.status }, { status: 'Terminated' }, `Student removed: ${reason}`);
      }
      await t.run('UPDATE students SET archived_at = now_iso(), archived_by = ?, archive_reason = ?, monitor_token = NULL WHERE id = ?', [req.user.id, reason, s.id]);
      await audit(t, req.user, 'student', s.id, 'removed', null, { classes_removed: future.length }, reason);
      admins = await alertAdmins(t, req.user, { kind: 'student_removed', title: `Student removed: ${s.student_name}`, body: reason, link: `#/student/${s.id}` });
    });
    await sendEmail(db, { to: admins.map(a => a.email), subject: `Student removed: ${s.student_name} (${s.student_code})`, text: `${req.user.name} removed ${s.student_name}.\nReason: ${reason}\nFuture classes cancelled: ${future.length}. Fees and history are kept; an Admin can restore the student.` }).catch(() => {});
    res.json({ ...(await student(s.id)), classes_removed: future.length });
  });
  app.post('/api/students/:id/restore', admin, async (req, res) => {
    const s = await student(idParam(req.params.id)); if (!s) throw notFound('Student');
    if (!s.archived_at) throw bad('This student is not removed');
    await db.tx(async t => {
      await t.run('UPDATE students SET archived_at = NULL, archived_by = NULL, archive_reason = NULL WHERE id = ?', [s.id]);
      await audit(t, req.user, 'student', s.id, 'restored', { archive_reason: s.archive_reason }, null, str(req.body?.reason, { max: 300 }));
    });
    res.json(await student(s.id));
  });

  // ---------- Class WhatsApp group (Dec 2026) ----------
  // The app cannot make WhatsApp groups (only green-tick business accounts can, through WhatsApp's paid API), so it
  // helps: the group name, who to add and a welcome message. The Manager makes the group on a phone and pastes the link;
  // the teacher's class page and the family app then show "Open class group".
  const ACADEMY_WA = '+91 96452 09001';
  app.get('/api/students/:id/class-group', perm('students'), async (req, res) => {
    mgrOnly(req);
    const s = await db.get(`SELECT s.id, c.whatsapp_link, c.whatsapp_group_at, c.student_name, c.first_name, c.parent_name, c.phone, u.name AS set_by
      FROM students s JOIN candidates c ON c.id = s.candidate_id LEFT JOIN users u ON u.id = c.whatsapp_group_by WHERE s.id = ?`, [idParam(req.params.id)]);
    if (!s) throw notFound('Student');
    const e = await db.get(`SELECT e.course, t.name AS teacher, t.phone AS teacher_phone FROM enrollments e JOIN teachers t ON t.id = e.teacher_id
      WHERE e.student_id = ? ORDER BY CASE e.status WHEN 'Active' THEN 0 WHEN 'Upcoming' THEN 1 WHEN 'Paused' THEN 2 ELSE 3 END, e.id DESC LIMIT 1`, [s.id]);
    const first = s.first_name || String(s.student_name || '').split(' ')[0];
    res.json({
      url: s.whatsapp_link, at: s.whatsapp_group_at, set_by: s.set_by,
      name: `${first} · Malayalam class · NM`.slice(0, 100),
      members: [
        { who: `Parent${s.parent_name ? ` (${s.parent_name})` : ''}`, phone: s.phone },
        e ? { who: `Teacher ${e.teacher}`, phone: e.teacher_phone || null } : null,
        { who: 'Nalla Malayalam Language Academy', phone: ACADEMY_WA },
      ].filter(Boolean),
      message: `Namaskaram! 🙏 This is ${first}'s Malayalam class group with ${e ? `Teacher ${e.teacher}` : 'the teacher'} and the Nalla Malayalam Language Academy team. We'll share class updates, homework and news here. For fees or anything else, the team is here too.`,
    });
  });
  // The same link as the onboarding step's "WhatsApp group" (candidates.whatsapp_link).
  app.put('/api/students/:id/class-group', perm('students'), async (req, res) => {
    mgrOnly(req);
    const s = await db.get('SELECT s.id, c.id AS cid, c.whatsapp_link, c.whatsapp_group_at FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.id = ?', [idParam(req.params.id)]);
    if (!s) throw notFound('Student');
    const url = str(req.body.url, { max: 300, name: 'Group invite link' }) || null;
    if (url && !/^https:\/\/\S+$/.test(url)) throw bad('Paste the group invite link, e.g. https://chat.whatsapp.com/AbCd…', { field: 'Group invite link' });
    await db.tx(async t => {
      await t.run('UPDATE candidates SET whatsapp_link = ?, updated_at = now_iso() WHERE id = ?', [url, s.cid]);
      if (url && !s.whatsapp_group_at) await t.run('UPDATE candidates SET whatsapp_group_at = now_iso(), whatsapp_group_by = ? WHERE id = ?', [req.user.id, s.cid]);
      await audit(t, req.user, 'candidate', s.cid, 'whatsapp_link', { whatsapp_link: s.whatsapp_link }, { whatsapp_link: url });
    });
    res.json({ ok: true, url });
  });

  // ---------- Monitor link (no login) ----------
  app.post('/api/students/:id/monitor-link', perm('students'), async (req, res) => {
    mgrOnly(req);
    const s = await student(idParam(req.params.id)); if (!s) throw notFound('Student');
    if (s.archived_at) throw bad('This student is removed');
    const off = bool(req.body?.off); const renew = bool(req.body?.renew);
    if (!off && s.monitor_token && !renew) return res.json({ token: s.monitor_token });
    const token = off ? null : linkToken(crypto.randomBytes(18).toString('base64url'));
    await db.tx(async t => {
      await t.run('UPDATE students SET monitor_token = ?, monitor_off = ? WHERE id = ?', [token, off ? 1 : 0, s.id]);
      await audit(t, req.user, 'student', s.id, off ? 'monitor_link_off' : renew ? 'monitor_link_renewed' : 'monitor_link_created', null, null);
    });
    res.status(off ? 200 : 201).json({ token });
  });
};

/** Public (no login): the monitor page's data. */
module.exports.publicRoutes = (app, { db }) => {
  app.get('/api/public/monitor/:token', async (req, res) => {
    const s = await db.get(`SELECT s.*, c.student_name, c.lead_id, c.parent_name, c.age, c.location FROM students s
      JOIN candidates c ON c.id = s.candidate_id WHERE s.monitor_token = ? AND s.archived_at IS NULL`, [String(req.params.token || '').slice(0, 64)]);
    if (!s) throw notFound('Page');
    const enr = await db.all(`SELECT e.*, t.name AS teacher_name, t.phone AS teacher_phone FROM enrollments e JOIN teachers t ON t.id = e.teacher_id
      WHERE e.student_id = ? ORDER BY (e.status IN ('Active','Paused','Upcoming')) DESC, e.id DESC`, [s.id]);
    const ids = enr.map(e => e.id);
    const classes = ids.length ? await db.all(`SELECT cl.enrollment_id, cl.class_code, cl.scheduled_at, cl.duration_min, cl.status, cl.attendance, cl.topics, t.name AS teacher
      FROM classes cl JOIN teachers t ON t.id = cl.teacher_id WHERE cl.enrollment_id = ANY(?::int[]) AND cl.status <> 'Rescheduled' ORDER BY cl.scheduled_at`, [ids]) : [];
    const pays = ids.length ? await db.all('SELECT enrollment_id, stage, amount, status, date FROM payments WHERE enrollment_id = ANY(?::int[])', [ids]) : [];
    const t0 = today();
    res.set('Cache-Control', 'no-store');
    res.json({
      student: { name: s.student_name, code: s.student_code, lead_id: s.lead_id, parent: s.parent_name, age: s.age, location: s.location, flagged: Boolean(s.flagged_at) },
      courses: enr.map(e => {
        const mine = classes.filter(c => c.enrollment_id === e.id); const p = pays.filter(x => x.enrollment_id === e.id);
        const sum = f => p.filter(f).reduce((a, x) => a + x.amount, 0);
        return {
          course: e.course, class_mode: e.class_mode, status: e.status, platform: e.platform, teacher: e.teacher_name,
          slot_days: e.slot_days, slot_time: e.slot_time, start_date: e.start_date, end_date: e.end_date,
          total_classes: e.total_classes, completed_classes: e.completed_classes,
          attendance: { completed: mine.filter(c => c.status === 'Completed').length, student_absent: mine.filter(c => c.status === 'Student Absent').length,
            teacher_absent: mine.filter(c => c.status === 'Teacher Absent').length, cancelled: mine.filter(c => c.status === 'Cancelled').length },
          upcoming: mine.filter(c => c.status === 'Scheduled' && c.scheduled_at.slice(0, 10) >= t0).slice(0, 8).map(c => ({ at: c.scheduled_at, minutes: c.duration_min, teacher: c.teacher })),
          recent: mine.filter(c => c.status !== 'Scheduled').slice(-8).reverse().map(c => ({ at: c.scheduled_at, status: c.status, topics: c.topics, teacher: c.teacher })),
          payments: { total: e.total_fee, paid: sum(x => x.status === 'Paid'), pending: sum(x => x.status === 'Pending'),
            overdue: sum(x => x.status === 'Pending' && x.date < t0) },
        };
      }),
    });
  });
};

/** The Monitor (progress) page is on for every student (Dec 2026) unless the Manager switched it off: makes the link. */
module.exports.ensureMonitor = async (db, studentId) => {
  const s = await db.get('SELECT monitor_token, monitor_off, archived_at FROM students WHERE id = ?', [studentId]);
  if (!s || s.archived_at || s.monitor_off) return s ? s.monitor_token || null : null;
  if (s.monitor_token) return s.monitor_token;
  const token = linkToken(crypto.randomBytes(18).toString('base64url'));
  await db.run('UPDATE students SET monitor_token = ? WHERE id = ? AND monitor_token IS NULL', [token, studentId]);
  return (await db.get('SELECT monitor_token FROM students WHERE id = ?', [studentId])).monitor_token;
};
