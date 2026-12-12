'use strict';
// AD-02: a public page for the parent (no login) — teacher, weekly slot, class calendar, end date and terms.
const crypto = require('crypto');
const { linkToken } = require('../demo-context');
const { audit } = require('../audit');
const { notFound, str, idParam, bool, today, addDays, int, baseUrl } = require('../util');
const CD = require('../class-day');
const tz = require('../tz');

const DEFAULT_TERMS = [
  'Classes run at the agreed weekly time (IST).',
  'To reschedule, tell us at least 24 hours before the class.',
  'If the student misses more than 2 classes without notice, the end date moves and the extra classes are charged at the per-class rate.',
  'Classes cancelled by the teacher are rescheduled free of charge.',
  'Fees are as agreed at admission; the final payment is due by the date given.',
].join('\n');

async function termsText(db) {
  const r = await db.get(`SELECT value FROM app_settings WHERE key = 'student_terms'`);
  return r && r.value != null && r.value.trim() ? r.value : DEFAULT_TERMS;
}

module.exports = (app, { db , access }) => {
  const { perm, requireAdmin: admin } = access;
  const own = (user, e) => user.role === 'manager' || (user.role === 'teacher' && user.teacher_id === e.teacher_id);

  // Create (or renew) the share link of an enrollment.
  app.post('/api/enrollments/:id/share-link', perm('classes'), async (req, res) => {
    const e = await db.get('SELECT id, teacher_id, share_token FROM enrollments WHERE id = ?', [idParam(req.params.id)]);
    if (!e || !own(req.user, e)) throw notFound('Enrollment');
    const renew = bool(req.body?.renew);
    if (e.share_token && !renew) return res.json({ token: e.share_token });
    if (renew && req.user.role !== 'manager') throw notFound('Enrollment');
    const token = linkToken(crypto.randomBytes(18).toString('base64url'));
    await db.tx(async t => {
      await t.run('UPDATE enrollments SET share_token = ? WHERE id = ?', [token, e.id]);
      await audit(t, req.user, 'enrollment', e.id, renew ? 'student_page_link_renewed' : 'student_page_link_created', null, null);
    });
    res.status(renew ? 200 : 201).json({ token });
  });

  app.get('/api/settings/terms', admin, async (_req, res) => res.json({ terms: await termsText(db), default: DEFAULT_TERMS }));
  app.put('/api/settings/terms', admin, async (req, res) => {
    const terms = str(req.body.terms, { name: 'Terms', max: 3000 }) || '';
    await db.run(`INSERT INTO app_settings (key, value, updated_by) VALUES ('student_terms', ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [terms, req.user.id]);
    res.json({ terms: await termsText(db) });
  });
  // Settings → General → Classes: when the family's Join button opens.
  app.get('/api/settings/class-join', admin, async (_req, res) => res.json(await CD.joinSettings(db)));
  app.put('/api/settings/class-join', admin, async (req, res) => {
    const open = int(req.body.open_minutes, { name: 'Minutes before the class', min: 1, max: 30, required: true });
    await db.run(`INSERT INTO app_settings (key, value, updated_by) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [CD.JOIN_KEY, JSON.stringify({ open_minutes: open }), req.user.id]);
    res.json(await CD.joinSettings(db));
  });
};


/** Public routes (no login): registered before the login check. */
module.exports.publicRoutes = (app, { db }) => {
  const load = token => db.get(`SELECT e.*, c.first_name, c.last_name, c.student_name, c.family_tz, t.name AS teacher_name, t.about AS teacher_about,
      (t.photo IS NOT NULL) AS teacher_has_photo
    FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
    JOIN teachers t ON t.id = e.teacher_id WHERE e.share_token = ?`, [String(token || '').slice(0, 64)]);

  // Course finished: congratulations, the KVS Bundles coupon, the WhatsApp community and the events question.
  async function afterCourse(e) {
    const AC = require('../after-course');
    const doneOn = await AC.finishedOn(db, e);
    if (!doneOn) return null;
    const s = await AC.settings(db);
    const st = await db.get('SELECT events_optin, events_channels, events_email FROM students WHERE id = ?', [e.student_id]);
    return { finished_on: doneOn, coupon: AC.coupon(s, doneOn), community_url: s.community_url || null, ask_events: s.ask_events,
      events: { optin: st.events_optin, channels: st.events_channels ? st.events_channels.split(',') : [], email: st.events_email || '' } };
  }

  app.get('/api/public/student/:token', async (req, res) => {
    const e = await load(req.params.token);
    if (!e) throw notFound('Student page');
    const classes = await db.all(`SELECT cl.scheduled_at, cl.duration_min, cl.status, cl.moved_for, t.name AS teacher
      FROM classes cl JOIN teachers t ON t.id = cl.teacher_id
      WHERE cl.enrollment_id = ? AND cl.status <> 'Rescheduled' ORDER BY cl.scheduled_at`, [e.id]);
    const pause = e.status === 'Paused' ? await db.get('SELECT paused_from FROM enrollment_pauses WHERE enrollment_id = ? AND restarted_on IS NULL', [e.id]) : null;
    const kind = s => (s === 'Completed' ? 'done' : s === 'Scheduled' ? 'upcoming' : s === 'Student Absent' ? 'missed' : 'cancelled');
    const PL = require('../paylinks');
    const pays = await db.all(`SELECT id, stage, inst_no, inst_of, amount, status, date, receipt_token FROM payments WHERE enrollment_id = ? AND status <> 'Waived' ORDER BY inst_no NULLS LAST, id`, [e.id]);
    const paying = await PL.payingOn(db);
    const links = await PL.openLinks(db, pays.filter(p => p.status === 'Pending').map(p => p.id));
    res.set('Cache-Control', 'no-store');
    res.json({
      student: e.first_name ? `${e.first_name}${e.last_name ? ' ' + e.last_name : ''}` : e.student_name,
      course: e.course, class_mode: e.class_mode, status: e.status,
      teacher: { name: e.teacher_name, about: e.teacher_about || null, photo: !!e.teacher_has_photo },
      today: today(), slot_days: e.slot_days, slot_time: e.slot_time, start_date: e.start_date, end_date: e.end_date,
      meet_link: e.meet_link || null, platform: e.platform || null,
      // The family's own time, when they live outside India.
      slot_local: e.slot_time ? tz.familyLabel(`${today()}T${e.slot_time}`, e.family_tz) || null : null,
      paused_from: pause ? pause.paused_from : null, terminated_on: e.status === 'Terminated' ? e.terminated_on : null,
      total_classes: e.total_classes, completed_classes: e.completed_classes,
      missed: classes.filter(c => c.status === 'Student Absent').length,
      classes: classes.map(c => ({ at: c.scheduled_at, minutes: c.duration_min, kind: kind(c.status), substitute: c.teacher !== e.teacher_name ? c.teacher : undefined, moved: c.moved_for || undefined,
        local: c.status === 'Scheduled' ? tz.familyLabel(c.scheduled_at, e.family_tz) || undefined : undefined })),
      // Fees: Pay now (once online payments are live) and receipts.
      // Pay now: from 3 days before the due date (and when overdue) once online paying is on, or whenever the fee
      // already has a payment link (the team made one).
      payments: pays.map(p => ({ id: p.id, stage: p.stage, label: require('../admission-helpers').feeName(p), amount: p.amount, status: p.status, date: p.date,
        receipt: p.status === 'Paid' && p.receipt_token ? `/api/public/receipt/${p.receipt_token}.pdf` : null,
        can_pay: p.status === 'Pending' && (Boolean(links[p.id]) || (paying && p.date <= addDays(today(), PL.AUTO_DAYS))),
        opens_on: p.status === 'Pending' && paying && !links[p.id] && p.date > addDays(today(), PL.AUTO_DAYS) ? addDays(p.date, -PL.AUTO_DAYS) : null })),
      pay_online: paying || Object.keys(links).length > 0,
      terms: (await termsText(db)).split('\n').map(x => x.trim()).filter(Boolean),
      after_course: await afterCourse(e),
    });
  });

  // The next class (or the one running now): countdown and Join on the family home and the student page.
  app.get('/api/public/student/:token/next', async (req, res) => {
    const e = await load(req.params.token);
    if (!e) throw notFound('Student page');
    res.set('Cache-Control', 'no-store');
    if (['Paused', 'Terminated', 'Completed'].includes(e.status)) return res.json({ now: Date.now(), next: null, status: e.status });
    res.json({ ...(await CD.nextClass(db, e)), status: e.status });
  });
  // Every class as a calendar the family adds to their phone (it refreshes, so moved classes move there too).
  app.get('/api/public/student/:token/calendar.ics', async (req, res) => {
    const e = await load(req.params.token);
    if (!e) throw notFound('Student page');
    res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'inline; filename="malayalam-classes.ics"', 'Cache-Control': 'no-store' });
    res.send(await CD.calendar(db, e, `${baseUrl(req)}/s/${e.share_token}`));
  });

  app.get('/api/public/student/:token/teacher-photo', async (req, res) => {
    const e = await db.get(`SELECT t.photo, t.photo_mime FROM enrollments e JOIN teachers t ON t.id = e.teacher_id WHERE e.share_token = ?`,
      [String(req.params.token || '').slice(0, 64)]);
    if (!e || !e.photo) throw notFound('Photo');
    res.set({ 'Content-Type': e.photo_mime, 'Cache-Control': 'private, max-age=600' }).send(e.photo);
  });
};

module.exports.DEFAULT_TERMS = DEFAULT_TERMS;
