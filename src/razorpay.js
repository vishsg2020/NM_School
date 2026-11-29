'use strict';
// Razorpay payment links (round 3). Keys live in Netlify environment variables, never in the database:
// RAZORPAY_KEY_ID (rzp_test_… or rzp_live_…), RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET.
const crypto = require('crypto');

const API = 'https://api.razorpay.com/v1';
let fetchImpl = (...a) => globalThis.fetch(...a);
const setFetch = f => { fetchImpl = f; };
const keys = () => ({ id: process.env.RAZORPAY_KEY_ID || '', secret: process.env.RAZORPAY_KEY_SECRET || '', webhook: process.env.RAZORPAY_WEBHOOK_SECRET || '' });
const configured = () => !!(keys().id && keys().secret);
const mode = () => (keys().id.startsWith('rzp_live_') ? 'live' : keys().id.startsWith('rzp_test_') ? 'test' : null);

async function call(method, path, body) {
  require('./demo-context').notInDemo('Online payment links'); // Demo time: no real Razorpay links
  const k = keys();
  const r = await fetchImpl(API + path, {
    method, headers: { Authorization: 'Basic ' + Buffer.from(`${k.id}:${k.secret}`).toString('base64'), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401) throw new Error('Razorpay refused the keys (401). Check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Netlify.');
  if (!r.ok) throw new Error(`Razorpay: ${(data.error && data.error.description) || 'HTTP ' + r.status}`);
  return data;
}

/** A link for `amount` rupees, valid until the end of `expiresOn` (IST). */
async function createLink({ amount, description, reference, name, phone, email, expiresOn, callbackUrl, notes }) {
  const expireBy = Math.floor(Date.parse(`${expiresOn}T23:59:00+05:30`) / 1000);
  const contact = String(phone || '').replace(/[^\d+]/g, '');
  return call('POST', '/payment_links', {
    amount: Math.round(amount * 100), currency: 'INR', accept_partial: false, description: description.slice(0, 2048),
    reference_id: reference.slice(0, 40), expire_by: expireBy, reminder_enable: false,
    customer: { name: (name || '').slice(0, 60), ...(contact ? { contact } : {}), ...(email ? { email } : {}) },
    notify: { sms: false, email: false }, notes: notes || {},
    ...(callbackUrl ? { callback_url: callbackUrl, callback_method: 'get' } : {}),
  });
}
const cancelLink = id => call('POST', `/payment_links/${encodeURIComponent(id)}/cancel`);
const getLink = id => call('GET', `/payment_links/${encodeURIComponent(id)}`);
/** Cheap check that the keys work. */
const check = () => call('GET', '/payment_links?count=1');

/** X-Razorpay-Signature = HMAC-SHA256(webhook secret, raw body), hex. */
function verifyWebhook(raw, signature) {
  const s = keys().webhook;
  if (!s || !raw || !signature) return false;
  const want = crypto.createHmac('sha256', s).update(raw).digest('hex');
  return want.length === String(signature).length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(String(signature)));
}

module.exports = { setFetch, configured, mode, keys, createLink, cancelLink, getLink, check, verifyWebhook };
