'use strict';
// Fee follow-up: WhatsApp reminder log and follow-up notes per payment, plus the reminder message settings.
const { audit } = require('../audit');
const { bad, notFound, str, idParam, isValidDate, today } = require('../util');

// {parent} {student} {course} {stage} {amount} {due} {payment_details} are filled in for each payment.
const DEFAULT_TEMPLATE = [
  'Hello {parent}! This is a gentle reminder from Nalla Malayalam Language Academy 🙏',
  'The {stage} fee of {amount} for {student}\'s {course} course {due}.',
  '{payment_details}',
  'Please share the payment screenshot once paid. Thank you!',
].join('\n');

async function setting(db, key) {
  const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [key]);
  return r && r.value != null ? r.value : '';
}
const save = (db, key, value, by) => db.run(`INSERT INTO app_settings (key, value, updated_by) VALUES (?, ?, ?)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [key, value, by]);

module.exports = (app, { db , access }) => {
  const { perm, requireAdmin: admin } = access;
  const reminderSettings = async () => ({
    template: (await setting(db, 'reminder_template')).trim() || DEFAULT_TEMPLATE,
    payment_details: await setting(db, 'payment_details'),
    admin_whatsapp: (await setting(db, 'admin_whatsapp')).trim() || '+91 96452 09001',
    default_template: DEFAULT_TEMPLATE,
  });
  app.get('/api/settings/reminders', perm(['payments', 'chase']), async (_req, res) => res.json(await reminderSettings()));
  app.put('/api/settings/reminders', admin, async (req, res) => {
    await save(db, 'reminder_template', str(req.body.template, { name: 'Message', max: 2000 }) || '', req.user.id);
    await save(db, 'payment_details', str(req.body.payment_details, { name: 'Payment details', max: 500 }) || '', req.user.id);
    if (req.body.admin_whatsapp !== undefined) await save(db, 'admin_whatsapp', str(req.body.admin_whatsapp, { name: "Admin's WhatsApp number", max: 30 }) || '', req.user.id);
    res.json(await reminderSettings());
  });

  const payment = async id => {
    const p = await db.get('SELECT id, status FROM payments WHERE id = ?', [idParam(id)]);
    if (!p) throw notFound('Payment');
    return p;
  };
  const summary = id => db.get(`SELECT
      (SELECT COUNT(*) FROM payment_followups WHERE payment_id = @id AND kind = 'reminder') AS reminders,
      (SELECT MAX(created_at) FROM payment_followups WHERE payment_id = @id AND kind = 'reminder') AS last_reminder_at,
      (SELECT note FROM payment_followups WHERE payment_id = @id AND kind = 'note' ORDER BY id DESC LIMIT 1) AS last_note,
      (SELECT next_date FROM payment_followups WHERE payment_id = @id AND next_date IS NOT NULL ORDER BY id DESC LIMIT 1) AS next_date,
      (SELECT follow_status FROM payment_followups WHERE payment_id = @id AND kind = 'note' ORDER BY id DESC LIMIT 1) AS last_status,
      (SELECT contacted_on FROM payment_followups WHERE payment_id = @id AND kind = 'note' AND contacted_on IS NOT NULL ORDER BY id DESC LIMIT 1) AS last_contacted_on`, { id });

  // Logged when the Manager opens WhatsApp with the reminder (the person presses Send in WhatsApp).
  app.post('/api/payments/:id/reminders', perm(['payments', 'chase']), async (req, res) => {
    const p = await payment(req.params.id);
    if (p.status !== 'Pending') throw bad('This payment is already Paid');
    await db.tx(async t => {
      const rule = ['before', 'due', 'after', 'repeat'].includes(req.body?.rule) ? req.body.rule : null;
      await t.run(`INSERT INTO payment_followups (payment_id, kind, channel, rule, created_by) VALUES (?, 'reminder', 'whatsapp', ?, ?)`, [p.id, rule, req.user.id]);
      await audit(t, req.user, 'payment', p.id, 'reminder_sent', null, { channel: 'WhatsApp', rule });
    });
    res.status(201).json(await summary(p.id));
  });

  // A follow-up (Dec 2026): when and how the family was reached, where things stand, a note and the next date.
  const STATUSES = ['Promised to pay', 'Asked for more time', 'Paid, screenshot coming', 'Not reachable', 'Wants to stop the course', 'Other'];
  const HOW = { call: 'Phone call', whatsapp: 'WhatsApp', class: 'Spoke at class' };
  app.post('/api/payments/:id/notes', perm(['payments', 'chase']), async (req, res) => {
    const p = await payment(req.params.id);
    const note = str(req.body.note, { name: 'Note', max: 1000 });
    const next = str(req.body.next_date, { name: 'Next follow-up date', max: 10 });
    if (next && !isValidDate(next)) throw bad('Next follow-up date is not valid', { field: 'Next follow-up date' });
    const on = str(req.body.contacted_on, { name: 'Followed up on', max: 10 });
    if (on && (!isValidDate(on) || on > today())) throw bad('Followed up on should be today or earlier', { field: 'Followed up on' });
    const status = str(req.body.follow_status, { name: 'Current status', max: 40 });
    if (status && !STATUSES.includes(status)) throw bad('Choose the current status', { field: 'Current status' });
    const how = req.body.how ? String(req.body.how) : null;
    if (how && !HOW[how]) throw bad('Choose how you followed up', { field: 'How' });
    if (!note && !next && !status) throw bad('Write a note or choose a status or follow-up date', { field: 'Note' });
    await db.tx(async t => {
      await t.run(`INSERT INTO payment_followups (payment_id, kind, note, next_date, contacted_on, follow_status, follow_how, created_by) VALUES (?, 'note', ?, ?, ?, ?, ?, ?)`,
        [p.id, note, next, on || (status ? today() : null), status, how, req.user.id]);
      await audit(t, req.user, 'payment', p.id, 'follow_up_note', null, { note, next_date: next, contacted_on: on, status, how });
    });
    res.status(201).json(await summary(p.id));
  });
  // Earlier follow-ups and reminders for one fee, newest first.
  app.get('/api/payments/:id/followups', perm(['payments', 'chase']), async (req, res) => {
    const p = await payment(req.params.id);
    const rows = await db.all(`SELECT f.kind, f.note, f.next_date, f.contacted_on, f.follow_status, f.follow_how, f.created_at, u.name AS by_name
      FROM payment_followups f LEFT JOIN users u ON u.id = f.created_by WHERE f.payment_id = ? ORDER BY f.id DESC LIMIT 30`, [p.id]);
    res.json(rows.map(r => ({ ...r, how: r.kind === 'reminder' ? 'WhatsApp reminder' : HOW[r.follow_how] || null })));
  });
};
module.exports.DEFAULT_TEMPLATE = DEFAULT_TEMPLATE;
