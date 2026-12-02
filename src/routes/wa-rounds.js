'use strict';
// WhatsApp to many families, one by one (Students lists and Calls lists). Staff choose a message, then go through the
// families: Open WhatsApp (the message typed in, the person presses Send) or Skip. Each is kept on the student or lead.
// The app sends nothing itself. Teachers never get this (they do not see phone numbers).
const fees = require('../fees');
const { audit } = require('../audit');
const { ensureShareToken } = require('../share-token');
const { bad, forbidden, str, oneOf, baseUrl } = require('../util');

const KEY = 'wa_messages';
const KINDS = ['event', 'renewal', 'after_course', 'fees', 'own'];
const NAMES = { event: 'Event or workshop', renewal: 'Renewal', after_course: 'After the course', fees: 'Fees & courses', own: 'Own message' };
const DEFAULTS = {
  event: 'Hello {parent}! Nalla Malayalam Language Academy has a new event for children coming up, and {child} is very welcome. Shall we send you the details?',
  renewal: 'Hello {parent}! {child} has {left} left in {course} with {teacher}. Shall we book the next level so the classes carry on without a break? Reply here and we will set it up.\n{link}',
  after_course: 'Hello {parent}! Congratulations to {child} on finishing {course} with {teacher}. 🎉 We would love to keep {child}\'s Malayalam growing: shall we share the next level and its times?\n{link}',
};
const FILL_INS = ['parent', 'child', 'teacher', 'course', 'left', 'link'];
const DAYS_FLAG = 30;

async function texts(db) {
  const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [KEY]);
  let v = {}; try { v = r && r.value ? JSON.parse(r.value) : {}; } catch { v = {}; }
  return { ...DEFAULTS, ...v };
}

module.exports = (app, { db, access }) => {
  const { perm, requireAdmin: admin } = access;
  const staffOnly = (req, _res, next) => (req.user.access_role === 'teacher' ? next(forbidden('Teachers do not send WhatsApp rounds')) : next());

  // The wording (Settings → General, Admin). Fees & courses uses the message from Settings → Payments & receipts.
  app.get('/api/wa-rounds/messages', perm(['students', 'calls']), staffOnly, async (req, res) => {
    const c = await fees.card(db);
    res.json({ texts: await texts(db), fees: fees.message(c, { storiesLink: `${baseUrl(req)}/stories` }), names: NAMES, fill_ins: FILL_INS, defaults: DEFAULTS });
  });
  app.put('/api/settings/wa-messages', admin, async (req, res) => {
    const before = await texts(db);
    const next = {};
    for (const k of Object.keys(DEFAULTS)) next[k] = str(req.body[k], { max: 2000, name: NAMES[k] }) || DEFAULTS[k];
    await db.run(`INSERT INTO app_settings (key, value, updated_by) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [KEY, JSON.stringify(next), req.user.id]);
    await audit(db, req.user, 'settings', null, 'wa_messages_changed', before, next);
    res.json(next);
  });

  // The families for a round: their fill-ins, and anyone sent this kind of message in the last 30 days.
  app.post('/api/wa-rounds/families', perm(['students', 'calls']), staffOnly, async (req, res) => {
    const kind = oneOf(req.body.kind, KINDS, { required: true, name: 'Message' });
    const ids = [...new Set((Array.isArray(req.body.ids) ? req.body.ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, 500);
    const type = oneOf(req.body.type, ['students', 'leads'], { required: true, name: 'List' });
    if (!ids.length) throw bad('Nobody to message on this list');
    const since = new Date(Date.now() - DAYS_FLAG * 864e5).toISOString();
    let out = [];
    if (type === 'students') {
      const rows = await db.all(`SELECT s.id, c.student_name, c.first_name, c.parent_name, c.phone, s.events_optin, s.events_channels,
          e.id AS enrollment_id, e.course, e.total_classes - e.completed_classes AS left, t.name AS teacher_name,
          (SELECT MAX(w.at) FROM wa_sends w WHERE w.student_id = s.id AND w.kind = @kind AND w.outcome = 'Opened' AND w.at > @since) AS last_sent
        FROM students s JOIN candidates c ON c.id = s.candidate_id
        LEFT JOIN LATERAL (SELECT * FROM enrollments x WHERE x.student_id = s.id ORDER BY (x.status = 'Active') DESC, x.id DESC LIMIT 1) e ON TRUE
        LEFT JOIN teachers t ON t.id = e.teacher_id
        WHERE s.id = ANY(@ids::int[]) AND s.archived_at IS NULL`, { ids, kind, since });
      const byId = new Map(rows.map(r => [r.id, r]));
      const needsLink = /\{link\}/.test((await texts(db))[kind] || '');
      for (const id of ids) {
        const r = byId.get(id); if (!r) continue;
        const why = !r.phone ? 'No phone number'
          : kind === 'event' && !(r.events_optin === 'yes' && String(r.events_channels || '').split(',').includes('whatsapp')) ? 'Did not choose WhatsApp for event news' : null;
        const token = !why && needsLink && r.enrollment_id ? await ensureShareToken(db, r.enrollment_id, req.user) : null;
        out.push({ type: 'student', id: r.id, name: r.student_name, phone: r.phone, excluded: why, last_sent: r.last_sent,
          fill: { parent: r.parent_name || 'there', child: r.first_name || r.student_name, teacher: r.teacher_name || 'the teacher', course: r.course || 'the course',
            left: r.left == null ? '' : `${r.left} class${r.left === 1 ? '' : 'es'}`, link: token ? `${baseUrl(req)}/s/${token}` : 'https://www.nallamalayalam.in' } });
      }
    } else {
      const mgr = req.user.role === 'manager';
      const rows = await db.all(`SELECT l.id, l.name, l.phone, l.assigned_rep_id,
          (SELECT MAX(w.at) FROM wa_sends w WHERE w.lead_id = l.id AND w.kind = @kind AND w.outcome = 'Opened' AND w.at > @since) AS last_sent
        FROM leads l WHERE l.id = ANY(@ids::int[]) ${mgr ? '' : 'AND (l.assigned_rep_id = @me OR l.assigned_rep_id IS NULL)'}`, { ids, kind, since, me: req.user.id });
      const byId = new Map(rows.map(r => [r.id, r]));
      for (const id of ids) {
        const r = byId.get(id); if (!r) continue;
        out.push({ type: 'lead', id: r.id, name: r.name || 'Lead', phone: r.phone, excluded: r.phone ? (kind === 'event' ? 'Event news goes to families who chose WhatsApp' : null) : 'No phone number',
          last_sent: r.last_sent, fill: { parent: r.name || 'there', child: 'your child', teacher: 'our teachers', course: 'Malayalam', left: '', link: 'https://www.nallamalayalam.in' } });
      }
    }
    res.json({ kind, families: out });
  });

  // One family done: Opened (WhatsApp opened with the message) or Skipped. Kept on the student or lead.
  app.post('/api/wa-rounds/mark', perm(['students', 'calls']), staffOnly, async (req, res) => {
    const kind = oneOf(req.body.kind, KINDS, { required: true, name: 'Message' });
    const outcome = oneOf(req.body.outcome, ['Opened', 'Skipped'], { required: true, name: 'Outcome' });
    const type = oneOf(req.body.type, ['student', 'lead'], { required: true, name: 'Type' });
    const id = Number(req.body.id) || 0;
    const exists = await db.get(type === 'student' ? 'SELECT id FROM students WHERE id = ?' : 'SELECT id FROM leads WHERE id = ?', [id]);
    if (!exists) throw bad('Not found');
    const list = str(req.body.list, { max: 40 }) || null;
    const row = await db.get(`INSERT INTO wa_sends (kind, student_id, lead_id, outcome, list, by_user) VALUES (?, ?, ?, ?, ?, ?) RETURNING id, at`,
      [kind, type === 'student' ? id : null, type === 'lead' ? id : null, outcome, list, req.user.id]);
    await audit(db, req.user, type, id, outcome === 'Opened' ? 'whatsapp_opened' : 'whatsapp_skipped', null, { message: NAMES[kind], list });
    res.status(201).json(row);
  });
};
module.exports.DEFAULTS = DEFAULTS;
