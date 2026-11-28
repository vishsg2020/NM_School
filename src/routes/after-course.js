'use strict';
// After the course: the course-complete message (KVS coupon, WhatsApp community, events question), the family's answer
// about events and workshops (kept for the NM Home App to read later), and the WhatsApp-community tick.
const crypto = require('crypto');
const ExcelJS = require('exceljs');
const { audit } = require('../audit');
const { notFound, bad, idParam, bool, str } = require('../util');
const AC = require('../after-course');

const baseUrl = req => `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host')}`;
const isEmail = s => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

async function ensureToken(db, e, user) {
  if (e.share_token) return e.share_token;
  const token = crypto.randomBytes(18).toString('base64url');
  await db.tx(async t => {
    await t.run('UPDATE enrollments SET share_token = ? WHERE id = ? AND share_token IS NULL', [token, e.id]);
    await audit(t, user, 'enrollment', e.id, 'student_page_link_created', null, null);
  });
  return (await db.get('SELECT share_token FROM enrollments WHERE id = ?', [e.id])).share_token;
}
const contactsSql = `SELECT s.id, s.student_code, c.student_name, c.parent_name, c.phone, COALESCE(NULLIF(s.events_email, ''), c.email) AS email,
    s.events_channels, s.events_at, s.community_joined_at,
    (SELECT e.course FROM enrollments e WHERE e.student_id = s.id ORDER BY e.id DESC LIMIT 1) AS last_course
  FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.events_optin = 'yes' ORDER BY s.events_at DESC`;
const channelText = v => String(v || '').split(',').filter(Boolean).map(x => ({ whatsapp: 'WhatsApp', email: 'Email', call: 'Call' }[x] || x)).join(', ');

module.exports = (app, { db, access }) => {
  const { perm, requireAdmin: admin } = access;

  app.get('/api/settings/after-course', admin, async (_req, res) => res.json({ ...(await AC.settings(db)), default_message: AC.DEFAULT_MESSAGE }));
  app.put('/api/settings/after-course', admin, async (req, res) => {
    const before = await AC.settings(db);
    const s = AC.readSettings(req.body);
    await db.run(`INSERT INTO app_settings (key, value, updated_by) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [AC.KEY, JSON.stringify(s), req.user.id]);
    await audit(db, req.user, 'settings', 0, 'after_course', before, s);
    res.json({ ...s, default_message: AC.DEFAULT_MESSAGE });
  });

  // The course-complete panel on the student profile (Manager level: it holds the family's phone and contact choices).
  app.get('/api/enrollments/:id/after-course', perm('students', { manager: true }), async (req, res) => {
    const e = await db.get(`SELECT e.*, c.student_name, c.first_name, c.phone, s.events_optin, s.events_channels, s.events_email, s.events_at, s.community_joined_at,
        u.name AS complete_msg_by_name, cu.name AS community_by_name
      FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
      LEFT JOIN users u ON u.id = e.complete_msg_by LEFT JOIN users cu ON cu.id = s.community_by WHERE e.id = ?`, [idParam(req.params.id)]);
    if (!e) throw notFound('Course');
    const doneOn = await AC.finishedOn(db, e);
    if (!doneOn) return res.json({ finished: false });
    const s = await AC.settings(db);
    const token = await ensureToken(db, e, req.user);
    const pageLink = `${baseUrl(req)}/s/${token}`;
    res.json({
      finished: true, finished_on: doneOn, phone: e.phone, page_link: pageLink,
      message: AC.message(s, { student: e.first_name || e.student_name.split(' ')[0], course: e.course, doneOn, pageLink }),
      coupon: AC.coupon(s, doneOn), community_url: s.community_url || null, ask_events: s.ask_events,
      sent_at: e.complete_msg_at, sent_by: e.complete_msg_by_name || null,
      events: { optin: e.events_optin, channels: e.events_channels ? e.events_channels.split(',') : [], email: e.events_email, at: e.events_at },
      community: { joined_at: e.community_joined_at, by: e.community_by_name || null },
    });
  });
  app.post('/api/enrollments/:id/after-course/sent', perm('students', { manager: true }), async (req, res) => {
    const id = idParam(req.params.id);
    const r = await db.run(`UPDATE enrollments SET complete_msg_at = ?, complete_msg_by = ? WHERE id = ?`, [new Date().toISOString(), req.user.id, id]);
    if (!r.rowCount) throw notFound('Course');
    await audit(db, req.user, 'enrollment', id, 'course_complete_message_sent', null, { channel: 'WhatsApp' });
    res.json({ ok: true });
  });
  app.post('/api/students/:id/community', perm('students', { manager: true }), async (req, res) => {
    const id = idParam(req.params.id); const on = bool(req.body.joined);
    const r = await db.run(`UPDATE students SET community_joined_at = ?, community_by = ? WHERE id = ?`, [on ? new Date().toISOString() : null, on ? req.user.id : null, id]);
    if (!r.rowCount) throw notFound('Student');
    await audit(db, req.user, 'student', id, on ? 'community_joined' : 'community_unmarked', null, null);
    res.json({ ok: true });
  });

  // Families who want to hear about events and workshops (Students → "Wants event news"); NM Home reads this later.
  app.get('/api/event-contacts', perm('students', { manager: true }), async (_req, res) => {
    res.json((await db.all(contactsSql)).map(r => ({ ...r, channels: channelText(r.events_channels) })));
  });
  app.get('/api/event-contacts.xlsx', perm('students', { manager: true }), async (req, res) => {
    const rows = await db.all(contactsSql);
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Event news');
    ws.columns = [{ header: 'Student', key: 'student_name', width: 24 }, { header: 'Student ID', key: 'student_code', width: 14 }, { header: 'Parent', key: 'parent_name', width: 20 },
      { header: 'Phone', key: 'phone', width: 18 }, { header: 'Email', key: 'email', width: 28 }, { header: 'How to tell them', key: 'channels', width: 20 },
      { header: 'Last course', key: 'last_course', width: 16 }, { header: 'Answered', key: 'answered', width: 12 }, { header: 'In WhatsApp community', key: 'community', width: 12 }];
    ws.getRow(1).font = { bold: true };
    for (const r of rows) ws.addRow({ ...r, channels: channelText(r.events_channels), answered: (r.events_at || '').slice(0, 10), community: r.community_joined_at ? 'Yes' : '' });
    await audit(db, req.user, 'students', 0, 'event_contacts_downloaded', null, { rows: rows.length });
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="Nalla-Malayalam-event-news.xlsx"', 'Cache-Control': 'no-store' });
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  });
};

/** Public (no login): the family answers about events on their student page. */
module.exports.publicRoutes = (app, { db }) => {
  app.post('/api/public/student/:token/events', async (req, res) => {
    const e = await db.get(`SELECT e.id, e.student_id, e.completed_classes, e.total_classes, e.status FROM enrollments e WHERE e.share_token = ?`, [String(req.params.token || '').slice(0, 64)]);
    if (!e) throw notFound('Student page');
    const optin = req.body.optin === 'yes' ? 'yes' : req.body.optin === 'no' ? 'no' : null;
    if (!optin) throw bad('Choose Yes or No');
    let channels = []; let email = null;
    if (optin === 'yes') {
      channels = [...new Set([].concat(req.body.channels || []).map(String))].filter(c => AC.CHANNELS.includes(c));
      if (!channels.length) throw bad('Choose at least one way to tell you');
      if (channels.includes('email')) {
        email = (str(req.body.email, { max: 120, name: 'Email' }) || '').toLowerCase();
        if (!isEmail(email)) throw bad('Type a valid email address', { field: 'Email' });
      }
    }
    await db.tx(async t => {
      await t.run(`UPDATE students SET events_optin = ?, events_channels = ?, events_email = ?, events_at = ? WHERE id = ?`,
        [optin, channels.join(',') || null, email, new Date().toISOString(), e.student_id]);
      await audit(t, null, 'student', e.student_id, 'events_answer', null, { optin, channels, email: email ? 'given' : null });
    });
    res.json({ ok: true, optin, channels, email });
  });
};
