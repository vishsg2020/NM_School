'use strict';
// Payments & receipts (round 3): business / GST settings, Razorpay setup and Go live, payment links, receipts (PDF),
// the Razorpay webhook, Pay now on the parent page, and the fee reminder schedule.
const { audit } = require('../audit');
const { bad, notFound, forbidden, str, int, idParam, isValidDate, today, bool, baseUrl } = require('../util');
const billing = require('../billing');
const rzp = require('../razorpay');
const paylinks = require('../paylinks');
const reminders = require('../reminders');
const { receiptPdf } = require('../receipt-pdf');
const fees = require('../fees');

const RZP_STATE = 'razorpay_state';
async function getJson(db, key) {
  const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [key]);
  try { return r && r.value ? JSON.parse(r.value) : {}; } catch { return {}; }
}
const putJson = (db, key, v, by = null) => db.run(`INSERT INTO app_settings (key, value, updated_by) VALUES (?, ?, ?)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [key, JSON.stringify(v), by]);

/** Everything a receipt needs for one payment. */
async function receiptData(db, id) {
  return db.get(`SELECT p.*, e.course, e.class_mode, e.total_classes, e.total_fee AS course_fee, c.student_name, c.parent_name, c.phone,
      s.student_code, (SELECT paid_via FROM payment_links l WHERE l.payment_id = p.id AND l.status = 'paid' ORDER BY l.id DESC LIMIT 1) AS via,
      (SELECT COALESCE(SUM(x.amount), 0)::int FROM payments x WHERE x.enrollment_id = p.enrollment_id AND x.status = 'Paid' AND x.stage <> 'Extra') AS paid_total
    FROM payments p JOIN enrollments e ON e.id = p.enrollment_id JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
    WHERE p.id = ?`, [id]);
}
async function sendReceipt(db, res, p, { download = false } = {}) {
  const b = await billing.business(db);
  const pdf = await receiptPdf({ ...p, course_fee: p.stage === 'Extra' ? null : p.course_fee }, b);
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="Receipt-${p.receipt_no.replace(/\//g, '-')}.pdf"`, 'Cache-Control': 'private, no-store' });
  res.send(pdf);
}

/** Setup checklist for Go live. */
async function status(db) {
  const b = await billing.business(db);
  const st = await getJson(db, RZP_STATE);
  const live = await billing.liveState(db);
  const k = rzp.keys();
  const steps = {
    business: billing.ready(b),
    keys: rzp.configured(),
    verified: !!(st.verified_at && st.verified_key === k.id),
    live_keys: rzp.mode() === 'live',
    webhook_secret: !!k.webhook,
    webhook_seen: !!st.last_webhook_at,
  };
  return {
    business: b, live, steps, can_go_live: steps.business && steps.keys && steps.verified && steps.live_keys && steps.webhook_secret,
    razorpay: { mode: rzp.mode(), key_hint: k.id ? `${k.id.slice(0, 13)}…${k.id.slice(-4)}` : null, verified_at: st.verified_at || null, error: st.error || null,
      last_webhook_at: st.last_webhook_at || null, last_webhook_event: st.last_webhook_event || null },
  };
}

module.exports = (app, { db, access }) => {
  const { perm, requireAdmin: admin } = access;

  // ---------- Settings (Admin) ----------
  app.get('/api/settings/payments', admin, async (_req, res) => res.json(await status(db)));
  app.put('/api/settings/business', admin, async (req, res) => {
    const before = await billing.business(db);
    const b = billing.readBusiness(req.body);
    await putJson(db, billing.KEY, b, req.user.id);
    await audit(db, req.user, 'settings', 0, 'business_details', before, b);
    const issued = await billing.issueReceipts(db);
    res.json({ ...(await status(db)), issued });
  });
  app.post('/api/settings/razorpay/check', admin, async (req, res) => {
    if (!rzp.configured()) throw bad('Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Netlify first (then redeploy)');
    const st = await getJson(db, RZP_STATE);
    try {
      await rzp.check();
      await putJson(db, RZP_STATE, { ...st, verified_at: new Date().toISOString(), verified_key: rzp.keys().id, error: null }, req.user.id);
    } catch (e) {
      await putJson(db, RZP_STATE, { ...st, verified_at: null, error: e.message }, req.user.id);
    }
    res.json(await status(db));
  });
  app.post('/api/settings/payments/live', admin, async (req, res) => {
    const on = bool(req.body.live);
    const s = await status(db);
    if (on && !s.can_go_live) throw bad('Finish the setup steps first (business details, live keys checked, webhook secret)');
    await putJson(db, billing.KEY_LIVE, { live: on, at: new Date().toISOString(), by: req.user.name }, req.user.id);
    await audit(db, req.user, 'settings', 0, on ? 'payments_live' : 'payments_off', null, { mode: rzp.mode() });
    res.json(await status(db));
  });
  app.get('/api/settings/reminder-schedule', perm(['payments', 'chase']), async (_req, res) => res.json(await reminders.schedule(db)));
  app.put('/api/settings/reminder-schedule', admin, async (req, res) => {
    const s = reminders.readSchedule(req.body);
    await putJson(db, reminders.KEY, s, req.user.id);
    res.json(s);
  });

  // ---------- Fee card (rates, courses, the "Fees & courses" message) ----------
  app.get('/api/fees', perm(['calls', 'admissions', 'pretests']), async (req, res) => {
    const c = await fees.card(db);
    const storiesLink = `${baseUrl(req)}/stories`;
    res.json({ card: c, stories_link: storiesLink, message: fees.message(c, { storiesLink }), default_message: fees.DEFAULT_MESSAGE });
  });
  // Share with a family (its own access row): the two messages staff send.
  app.get('/api/share', perm('share'), async (req, res) => {
    const c = await fees.card(db);
    const storiesLink = `${baseUrl(req)}/stories`;
    res.json({ stories_link: storiesLink, message: fees.message(c, { storiesLink }) });
  });
  app.put('/api/settings/fees', admin, async (req, res) => {
    const before = await fees.card(db);
    const c = fees.readCard(req.body);
    await putJson(db, fees.KEY, c, req.user.id);
    await audit(db, req.user, 'settings', 0, 'fee_card', before, c);
    const storiesLink = `${baseUrl(req)}/stories`;
    res.json({ card: c, stories_link: storiesLink, message: fees.message(c, { storiesLink }), default_message: fees.DEFAULT_MESSAGE });
  });

  // ---------- Payment links ----------
  app.post('/api/payments/:id/link', perm(['payments', 'chase']), async (req, res) => {
    const id = idParam(req.params.id);
    if (await require('./fee-requests').waitingFor(db, id)) throw bad('A fee change for this fee is waiting for the Admin. Send the link once it is decided.');
    const live = (await billing.liveState(db)).live;
    if (!live && req.user.access_role !== 'admin') throw forbidden('Online payments are not live yet. The Admin can make test links in the meantime.');
    const amount = req.body.amount != null && req.body.amount !== '' ? int(req.body.amount, { min: 1, max: 10_000_000, name: 'Amount (₹)' }) : null;
    const until = req.body.expires_on ? str(req.body.expires_on, { max: 10, name: 'Link valid until' }) : null;
    if (until && (!isValidDate(until) || until < today())) throw bad('Choose a date from today on', { field: 'Link valid until' });
    let l;
    try { l = await paylinks.ensureLink(db, id, { user: req.user, amount, expiresOn: until, base: baseUrl(req) }); }
    catch (e) { if (e.status) throw e; throw bad(e.message); }
    const m = await reminders.message(db, l.payment, { base: baseUrl(req), user: req.user }).catch(() => null);
    res.json({ url: l.short_url, amount: l.amount, expires_at: l.expires_at, mode: l.mode, reused: l.reused, live, message: m && m.link ? m.text : null, phone: l.payment.phone || null });
  });

  // ---------- Receipts ----------
  app.get('/api/payments/:id/receipt', perm(['payments', 'students']), async (req, res) => {
    const id = idParam(req.params.id);
    await billing.issueReceipts(db, { paymentId: id });
    const p = await receiptData(db, id);
    if (!p) throw notFound('Payment');
    if (req.user.role === 'teacher') throw forbidden();
    if (!p.receipt_no) throw bad(p.status !== 'Paid' ? 'A receipt is made once the fee is Paid' : 'Add the business details in Settings → Payments & receipts first');
    await sendReceipt(db, res, p, { download: bool(req.query.download) });
  });

  // ---------- Reminders ----------
  app.get('/api/reminders/today', perm(['payments', 'chase']), async (req, res) => {
    const live = (await billing.liveState(db)).live;
    const due = await reminders.dueToday(db);
    if (req.user.access_role === 'sales') { // Sales: their own students only
      const own = new Set((await db.all(`SELECT s.id FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE ${require('../sales-scope').OWN_SQL}`, { me: req.user.id })).map(r => r.id));
      due.rows = due.rows.filter(r => own.has(r.student_id));
    }
    res.json({ ...due, live, can_link: rzp.configured() && (live || req.user.access_role === 'admin'), link_mode: rzp.mode() });
  });
  // The WhatsApp text for a fee (template + payment link when live); the person then presses Send in WhatsApp.
  app.post('/api/payments/:id/reminder-message', perm(['payments', 'chase']), async (req, res) => {
    const p = await paylinks.paymentRow(db, idParam(req.params.id));
    if (!p) throw notFound('Payment');
    if (p.status !== 'Pending') throw bad('This fee is already ' + p.status);
    if (await require('./fee-requests').waitingFor(db, p.id)) throw bad('A fee change for this fee is waiting for the Admin. Send the reminder once it is decided.');
    res.json({ ...(await reminders.message(db, p, { base: baseUrl(req), user: req.user })), phone: p.phone });
  });
};

/** Public: receipt link, Pay now on the parent page, Razorpay webhook. */
module.exports.publicRoutes = (app, { db }) => {
  app.get('/api/public/receipt/:token', async (req, res) => {
    const token = String(req.params.token || '').replace(/\.pdf$/, '').slice(0, 40);
    const r = await db.get(`SELECT id FROM payments WHERE receipt_token = ? AND status = 'Paid'`, [token]);
    if (!r) throw notFound('Receipt');
    await sendReceipt(db, res, await receiptData(db, r.id), { download: bool(req.query.download) });
  });

  // Pay now (parent page): only once online payments are live; the fee must belong to that student page.
  // Also when the fee already has a payment link (made by the team or automatically).
  app.post('/api/public/student/:token/pay/:paymentId', async (req, res) => {
    const p = await db.get(`SELECT p.id, p.status FROM payments p JOIN enrollments e ON e.id = p.enrollment_id
      WHERE e.share_token = ? AND p.id = ?`, [String(req.params.token || '').slice(0, 64), idParam(req.params.paymentId)]);
    if (!p) throw notFound('Fee');
    if (!(await billing.liveState(db)).live && !(await paylinks.openLinks(db, [p.id]))[p.id]) throw notFound('Not available');
    if (p.status !== 'Pending') throw bad('This fee is already paid. Thank you!');
    const l = await paylinks.ensureLink(db, p.id, { base: baseUrl(req) }).catch(e => { throw bad(e.message); });
    res.json({ url: l.short_url, amount: l.amount });
  });

  // Razorpay webhook: payment_link.paid marks the fee Paid. Signed with RAZORPAY_WEBHOOK_SECRET (no app header).
  app.post('/api/hooks/razorpay', async (req, res) => {
    if (!rzp.verifyWebhook(req.rawBody, req.get('X-Razorpay-Signature'))) throw forbidden('Bad signature');
    const ev = req.body || {};
    const st = await getJson(db, RZP_STATE);
    await putJson(db, RZP_STATE, { ...st, last_webhook_at: new Date().toISOString(), last_webhook_event: String(ev.event || '').slice(0, 60) });
    const link = ev.payload && ev.payload.payment_link && ev.payload.payment_link.entity;
    const pay = ev.payload && ev.payload.payment && ev.payload.payment.entity;
    if (ev.event === 'payment_link.paid' && link && pay) {
      await paylinks.markPaid(db, { linkId: link.id, rzpPaymentId: pay.id, method: pay.method, paidAtUnix: pay.created_at });
    } else if (['payment_link.expired', 'payment_link.cancelled'].includes(ev.event) && link) {
      await db.run(`UPDATE payment_links SET status = ? WHERE rzp_link_id = ? AND status = 'created'`, [ev.event.endsWith('expired') ? 'expired' : 'cancelled', link.id]);
    }
    res.json({ ok: true });
  });
};
