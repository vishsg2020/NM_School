'use strict';
// Manager settings: the Google account used to create Meet links for pre-tests.
const crypto = require('crypto');
const { audit } = require('../audit');
const { bad, str } = require('../util');
const google = require('../google');

const STATE_MINUTES = 15;
const redirectUriFor = req => `${req.protocol}://${req.get('host')}/api/google/callback`;

module.exports = (app, { db , access }) => {
  const { perm, requireAdmin: admin } = access;
  app.get('/api/settings/google', admin, async (req, res) => {
    const s = await google.readSettings(db);
    res.json({
      client_id: s.google_client_id,
      has_client_secret: !!s.google_client_secret,
      connected: google.isConnected(s),
      account_email: s.google_refresh_token ? s.google_account_email : null,
      connected_at: s.google_refresh_token ? s.google_connected_at : null,
      last_error: s.google_last_error || null,
      redirect_uri: redirectUriFor(req),
      suggested_account: google.SUGGESTED_ACCOUNT,
      scopes: google.SCOPES,
      open_links: google.openLinksOn(s),
      can_open_links: google.canOpenLinks(s),
      open_error: s.meet_open_error || null,
      open_candidates: (await openable()).length,
    });
  });

  // Links that are still in use: running or upcoming courses, and pre-tests from today on. One entry per link (a group shares one).
  async function openable() {
    const day = require('../util').today();
    const e = await db.all(`SELECT 'enrollments' AS tbl, id, meet_link, meet_event_id FROM enrollments WHERE meet_link IS NOT NULL AND status IN ('Active', 'Upcoming', 'Paused')`);
    const c = await db.all(`SELECT 'candidates' AS tbl, id, meet_link, meet_event_id FROM candidates WHERE meet_link IS NOT NULL AND status <> 'Cancelled' AND substr(pretest_at,1,10) >= ?`, [day]);
    const byLink = new Map();
    for (const r of [...e, ...c].filter(x => google.meetingCode(x.meet_link))) byLink.set(r.meet_link, [...(byLink.get(r.meet_link) || []), r]);
    return [...byLink.entries()].map(([link, rows]) => ({ link, rows }));
  }

  // Open meeting links: anyone with the link joins straight away (the academy's account is usually not in the class).
  app.put('/api/settings/google/open-links', admin, async (req, res) => {
    const on = !!(req.body && req.body.on);
    const s = await google.readSettings(db);
    if (on && !google.canOpenLinks(s)) throw bad('Reconnect the Google account first, so the app may change Meet settings.', { code: 'RECONNECT' });
    await google.saveSettings(db, { meet_open_links: on ? '1' : '0', meet_open_error: null }, req.user.id);
    await audit(db, req.user, 'setting', 0, 'meet_open_links', { on: google.openLinksOn(s) }, { on });
    res.json({ ok: true, on });
  });
  // Give every link still in use a new open link (a one-off after switching the setting on). A room made by Google
  // Calendar can't be opened by an app, so each course or demo gets a new open room on the same calendar event; the app,
  // the family app and the teacher's class page show the new link straight away.
  app.post('/api/settings/google/open-existing', admin, async (req, res) => {
    const s = await google.readSettings(db);
    if (!google.isConnected(s)) throw bad('Connect the Google account first');
    if (!google.canOpenLinks(s)) throw bad('Reconnect the Google account first, so the app may make open meeting links.', { code: 'RECONNECT' });
    const links = await openable(); let done = 0; const failed = [];
    for (const { link, rows } of links) {
      try {
        const fresh = await google.reopenEvent(db, s, rows[0].meet_event_id);
        for (const r of rows) await db.run(`UPDATE ${r.tbl === 'enrollments' ? 'enrollments' : 'candidates'} SET meet_link = ? WHERE id = ? AND meet_link = ?`, [fresh, r.id, link]);
        done++;
      } catch (e) { failed.push(e.message); }
    }
    await audit(db, req.user, 'setting', 0, 'meet_links_opened', null, { done, failed: failed.length });
    res.json({ total: links.length, done, failed: failed.length, error: failed[0] || null });
  });

  // Step 1: save the OAuth client created in Google Cloud.
  app.put('/api/settings/google', admin, async (req, res) => {
    const b = req.body;
    const id = str(b.client_id, { required: true, name: 'Client ID', max: 300 });
    if (!/\.apps\.googleusercontent\.com$/.test(id)) throw bad('The Client ID should end with .apps.googleusercontent.com', { field: 'Client ID' });
    const values = { google_client_id: id };
    const secret = str(b.client_secret, { name: 'Client secret', max: 300 });
    if (secret) values.google_client_secret = secret;
    const before = await google.readSettings(db);
    if (!secret && !before.google_client_secret) throw bad('Client secret is required', { field: 'Client secret' });
    // A different OAuth client cannot use the old connection.
    if (before.google_client_id && before.google_client_id !== id) Object.assign(values, { google_refresh_token: null, google_account_email: null });
    await google.saveSettings(db, values, req.user.id);
    await audit(db, req.user, 'setting', 0, 'google_client_saved', null, { client_id: id, client_secret_changed: !!secret });
    res.json({ ok: true });
  });

  // Step 2: send the Manager to Google to sign in with the account that will own the meetings.
  app.post('/api/settings/google/connect', admin, async (req, res) => {
    const s = await google.readSettings(db);
    if (!s.google_client_id || !s.google_client_secret) throw bad('Save the Client ID and Client secret first');
    const state = crypto.randomBytes(24).toString('hex');
    const redirectUri = redirectUriFor(req);
    await google.saveSettings(db, { google_oauth_state: JSON.stringify({ state, user: req.user.id, redirectUri, exp: Date.now() + STATE_MINUTES * 60000 }) }, req.user.id);
    res.json({ url: google.authUrl(s, redirectUri, state) });
  });

  // Google sends the browser back here after the Manager approves.
  app.get('/api/google/callback', admin, async (req, res) => {
    const back = (status, msg) => res.redirect(`/#/settings?google=${status}${msg ? '&msg=' + encodeURIComponent(msg) : ''}`);
    const s = await google.readSettings(db);
    let pending = null;
    try { pending = JSON.parse(s.google_oauth_state || 'null'); } catch { /* ignore */ }
    if (!pending || pending.state !== req.query.state || pending.user !== req.user.id || pending.exp < Date.now())
      return back('error', 'The sign-in link expired or was already used. Click "Connect Google account" again.');
    await google.saveSettings(db, { google_oauth_state: null });
    if (req.query.error) return back('error', req.query.error === 'access_denied' ? 'Access was not granted in Google.' : `Google said: ${req.query.error}`);
    try {
      const { refresh_token, email, scopes } = await google.exchangeCode(s, String(req.query.code || ''), pending.redirectUri);
      await google.saveSettings(db, { google_refresh_token: refresh_token, google_account_email: email, google_scopes: scopes, google_connected_at: new Date().toISOString(), google_last_error: null, meet_open_error: null }, req.user.id);
      await audit(db, req.user, 'setting', 0, 'google_connected', null, { account: email });
      back('connected');
    } catch (e) {
      back('error', e.message);
    }
  });

  app.delete('/api/settings/google/connection', admin, async (req, res) => {
    const s = await google.readSettings(db);
    await google.revoke(s);
    await google.saveSettings(db, { google_refresh_token: null, google_account_email: null, google_scopes: null, google_connected_at: null, google_last_error: null }, req.user.id);
    await audit(db, req.user, 'setting', 0, 'google_disconnected', { account: s.google_account_email }, null);
    res.json({ ok: true });
  });
};
