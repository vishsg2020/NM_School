'use strict';
// Razorpay payment links for pending fees, and marking fees Paid when Razorpay says so (round 3).
const rzp = require('./razorpay');
const billing = require('./billing');
const { audit } = require('./audit');
const { notify } = require('./notify');
const { today, bad, addDays } = require('./util');

const LINK_DAYS = 7;
const STAGE = { Advance: 'Advance', Final: 'Final', Extra: 'Extra class' };

const paymentRow = (h, id) => h.get(`SELECT p.*, e.course, e.class_mode, e.status AS enrollment_status, e.sales_rep_id, e.share_token,
    c.student_name, c.parent_name, c.phone, c.email, s.id AS student_id
  FROM payments p JOIN enrollments e ON e.id = p.enrollment_id JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
  WHERE p.id = ?`, [id]);

/** What the family pays for a pending fee today (the fee, plus GST when GST is added on top). */
async function chargeFor(db, p) {
  const b = await billing.business(db);
  return billing.gstFor(b, p.amount, today()).total;
}

/**
 * The fee's payment link: reuses a link still valid for the same amount, otherwise cancels it and makes a new one.
 * base: the app's address (for the "back to the student page" link after paying).
 */
async function ensureLink(db, paymentId, { user = null, amount = null, expiresOn = null, base = '' } = {}) {
  if (!rzp.configured()) throw bad('Online payments are not set up yet (Settings → Payments & receipts)');
  const p = await paymentRow(db, paymentId);
  if (!p) throw bad('Payment not found');
  if (p.status !== 'Pending') throw bad('This fee is already ' + p.status);
  const want = amount != null ? Math.round(Number(amount)) : await chargeFor(db, p);
  if (!(want >= 1)) throw bad('Amount should be at least ₹1', { field: 'Amount (₹)' });
  // By default the link stays open until a week after the due date (and at least a week from today).
  const until = expiresOn || [addDays(today(), LINK_DAYS), p.date ? addDays(String(p.date).slice(0, 10), LINK_DAYS) : ''].sort().pop();
  const mode = rzp.mode();
  const old = await db.get(`SELECT * FROM payment_links WHERE payment_id = ? AND status = 'created' ORDER BY id DESC LIMIT 1`, [p.id]);
  if (old && old.amount === want && old.expires_at >= today() && old.mode === mode && (!expiresOn || old.expires_at === expiresOn)) return { ...old, reused: true, payment: p };
  if (old) {
    await rzp.cancelLink(old.rzp_link_id).catch(() => {});
    await db.run(`UPDATE payment_links SET status = 'cancelled' WHERE id = ?`, [old.id]);
  }
  const n = (await db.get('SELECT COUNT(*)::int n FROM payment_links WHERE payment_id = ?', [p.id])).n + 1;
  const link = await rzp.createLink({
    amount: want, description: `Nalla Malayalam Language Academy · ${p.stage === 'Extra' ? 'Extra class' : p.inst_of > 1 ? `Instalment ${p.inst_no} of ${p.inst_of}` : 'Course'} fee · ${p.student_name} · ${p.course}`,
    reference: `NM-P${p.id}-${n}`, name: p.parent_name || p.student_name, phone: p.phone, email: p.email, expiresOn: until,
    callbackUrl: base && p.share_token ? `${base}/s/${p.share_token}` : null, notes: { payment_id: String(p.id) },
  });
  const row = await db.get(`INSERT INTO payment_links (payment_id, rzp_link_id, short_url, amount, mode, expires_at, created_by)
    VALUES (?,?,?,?,?,?,?) RETURNING *`, [p.id, link.id, link.short_url, want, mode, until, user ? user.id : null]);
  await audit(db, user, 'payment', p.id, 'payment_link', null, { amount: want, url: link.short_url, until, mode });
  return { ...row, reused: false, payment: p };
}

/** Razorpay says a link was paid: mark the fee Paid (once), issue the receipt, tell the Manager and sales rep. */
async function markPaid(db, { linkId, rzpPaymentId, method, paidAtUnix }) {
  const done = await db.tx(async t => {
    const l = await t.get('SELECT * FROM payment_links WHERE rzp_link_id = ? FOR UPDATE', [linkId]);
    if (!l) return null;
    if (l.status === 'paid') return { already: true };
    const paidDate = new Date(((paidAtUnix || Date.now() / 1000) * 1000) + 330 * 60000).toISOString().slice(0, 10);
    await t.run(`UPDATE payment_links SET status = 'paid', rzp_payment_id = ?, paid_via = ?, paid_at = now_iso() WHERE id = ?`, [rzpPaymentId, method || null, l.id]);
    const p = await t.get('SELECT * FROM payments WHERE id = ? FOR UPDATE', [l.payment_id]);
    if (p.status === 'Paid') return { already: true, payment_id: p.id };
    await t.run(`UPDATE payments SET status = 'Paid', date = ?, method = 'Razorpay', reference = ?, updated_at = now_iso() WHERE id = ?`,
      [paidDate, rzpPaymentId + (method ? ` (${method})` : ''), p.id]);
    await audit(t, null, 'payment', p.id, 'paid_online', { status: p.status, date: p.date }, { status: 'Paid', date: paidDate, method: 'Razorpay', reference: rzpPaymentId, amount_charged: l.amount });
    const info = await paymentRow(t, p.id);
    const mgrs = (await t.all(`SELECT id FROM users WHERE role IN ('admin', 'manager') AND active = 1`)).map(r => r.id);
    await notify(t, [...mgrs, info.sales_rep_id], { kind: 'paid_online', title: `Paid online: ${info.student_name} ₹${l.amount.toLocaleString('en-IN')}`,
      body: `${info.stage} fee · Razorpay ${rzpPaymentId}`, link: `#/student/${info.student_id}` });
    return { payment_id: p.id };
  });
  if (done && done.payment_id) await billing.issueReceipts(db, { paymentId: done.payment_id });
  return done;
}

/** A fee marked Paid or Waived by hand: switch off its open link so the family can't pay twice. */
async function closeLinks(db, paymentId) {
  const open = await db.all(`SELECT * FROM payment_links WHERE payment_id = ? AND status = 'created'`, [paymentId]);
  for (const l of open) {
    await rzp.cancelLink(l.rzp_link_id).catch(() => {});
    await db.run(`UPDATE payment_links SET status = 'cancelled' WHERE id = ?`, [l.id]);
  }
}

/** The open link for each of these fees (for the student page). */
async function openLinks(db, paymentIds) {
  if (!paymentIds.length) return {};
  const rows = await db.all(`SELECT DISTINCT ON (l.payment_id) l.payment_id, l.short_url, l.amount, l.expires_at, l.mode, l.created_at, u.name AS created_by_name
    FROM payment_links l LEFT JOIN users u ON u.id = l.created_by
    WHERE l.payment_id = ANY(?::int[]) AND l.status = 'created' AND l.expires_at >= ? AND l.mode = ? ORDER BY l.payment_id, l.id DESC`, [paymentIds, today(), rzp.mode()]);
  return Object.fromEntries(rows.map(r => [r.payment_id, r]));
}

const AUTO_DAYS = 3; // a fee's link is made this many days before it is due (Dec 2026)

/** Online paying is on: the Admin switched payments live and live Razorpay keys are set. */
async function payingOn(db) {
  return rzp.configured() && rzp.mode() === 'live' && (await billing.liveState(db)).live;
}

/**
 * Automatic links (scheduled, hourly): every pending fee due within AUTO_DAYS days (or overdue) of a running course
 * gets its payment link, so the family sees Pay now and the team's reminders carry the link. Returns how many were made.
 */
async function autoLinks(db, { base = '' } = {}) {
  if (!(await payingOn(db))) return 0;
  const rows = await db.all(`SELECT p.id FROM payments p JOIN enrollments e ON e.id = p.enrollment_id JOIN students s ON s.id = e.student_id
    WHERE p.status = 'Pending' AND p.amount > 0 AND p.date <= ? AND e.status IN ('Active', 'Upcoming', 'Paused', 'Completed') AND s.archived_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM payment_links l WHERE l.payment_id = p.id AND l.status = 'created' AND l.expires_at >= ? AND l.mode = ?)
      AND NOT EXISTS (SELECT 1 FROM fee_change_requests r WHERE r.status = 'Pending' AND (r.payment_id = p.id OR (r.scope = 'course' AND r.enrollment_id = p.enrollment_id AND p.stage <> 'Extra')))
    ORDER BY p.date LIMIT 40`, [addDays(today(), AUTO_DAYS), today(), rzp.mode()]);
  let made = 0;
  for (const r of rows) {
    try { await ensureLink(db, r.id, { base }); made++; } catch (e) { console.error('auto link', r.id, e.message); }
  }
  return made;
}

module.exports = { ensureLink, markPaid, closeLinks, chargeFor, paymentRow, openLinks, autoLinks, payingOn, LINK_DAYS, AUTO_DAYS };
