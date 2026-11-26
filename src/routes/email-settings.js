'use strict';
// Settings → General → Email notifications (Admin): switch email on or off, and send a test email.
const { audit } = require('../audit');
const { bool } = require('../util');
const { emailSettings, sendEmail } = require('../email');

module.exports = (app, { db, access }) => {
  const { requireAdmin: admin } = access;
  app.get('/api/settings/email', admin, async (_req, res) => res.json(await emailSettings(db)));
  app.put('/api/settings/email', admin, async (req, res) => {
    const enabled = bool(req.body.enabled);
    await db.tx(async t => {
      await t.run(`INSERT INTO app_settings (key, value, updated_by) VALUES ('email', ?, ?)
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [JSON.stringify({ enabled }), req.user.id]);
      await audit(t, req.user, 'setting', null, 'email_settings', null, { enabled });
    });
    res.json(await emailSettings(db));
  });
  app.post('/api/settings/email/test', admin, async (req, res) => {
    const r = await sendEmail(db, { to: req.user.email, subject: 'Test email · Nalla Malayalam Language Academy', text: 'Email notifications are working.' }, { force: true });
    res.json(r);
  });
};
