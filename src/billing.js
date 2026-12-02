'use strict';
// Business details, GST and receipts (round 3).
// Receipts are issued for every Paid fee once the business details are saved in Settings → Payments & receipts.
// GST (when registered) is worked out when the receipt is issued and kept on the payment, so later changes to the
// rate never alter a receipt already issued.
const crypto = require('crypto');
const { linkToken } = require('./demo-context');
const { bad, str, today } = require('./util');

const KEY = 'business';
const DEFAULTS = {
  legal_name: '', address: '', phone: '+91 96452 09001', email: '', website: 'https://www.nallamalayalam.in/',
  receipt_prefix: 'NMLA', gst_registered: false, gstin: '', gst_percent: 18, gst_mode: 'exclusive', gst_from: '', sac: '999293',
};

async function business(db) {
  const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [KEY]);
  let v = {}; try { v = r && r.value ? JSON.parse(r.value) : {}; } catch { v = {}; }
  return { ...DEFAULTS, ...v };
}
const ready = b => !!(b.legal_name && b.address);

function readBusiness(body) {
  const b = {
    legal_name: str(body.legal_name, { required: true, max: 120, name: 'Business name' }),
    address: str(body.address, { required: true, max: 400, name: 'Address' }),
    phone: str(body.phone, { max: 30, name: 'Phone' }) || '',
    email: str(body.email, { max: 120, name: 'Email' }) || '',
    website: str(body.website, { max: 120, name: 'Website' }) || '',
    receipt_prefix: (str(body.receipt_prefix, { max: 12, name: 'Receipt prefix' }) || 'NMLA').toUpperCase(),
    gst_registered: body.gst_registered === true || body.gst_registered === 'true' || body.gst_registered === 'on',
    gstin: (str(body.gstin, { max: 15, name: 'GSTIN' }) || '').toUpperCase(),
    gst_percent: Number(body.gst_percent ?? 18),
    gst_mode: body.gst_mode === 'inclusive' ? 'inclusive' : 'exclusive',
    gst_from: str(body.gst_from, { max: 10, name: 'GST from' }) || '',
    sac: str(body.sac, { max: 10, name: 'SAC code' }) || '',
  };
  if (!/^[A-Z0-9]{1,12}$/.test(b.receipt_prefix)) throw bad('Receipt prefix: letters and numbers only', { field: 'Receipt prefix' });
  if (b.gst_registered) {
    if (!/^[0-9]{2}[A-Z0-9]{13}$/.test(b.gstin)) throw bad('GSTIN should be 15 characters, e.g. 32ABCDE1234F1Z5', { field: 'GSTIN' });
    if (!(b.gst_percent > 0 && b.gst_percent <= 28)) throw bad('GST % should be between 0 and 28', { field: 'GST %' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.gst_from)) throw bad('Choose the date GST starts', { field: 'GST from' });
  }
  return b;
}

/** GST for a fee received on `date`: { percent, amount, mode, total } (total = what the family pays). */
function gstFor(b, amount, date) {
  if (!b.gst_registered || !b.gst_from || date < b.gst_from) return { percent: null, amount: 0, mode: null, total: amount };
  const p = Number(b.gst_percent);
  if (b.gst_mode === 'inclusive') {
    const g = Math.round(amount - amount / (1 + p / 100));
    return { percent: p, amount: g, mode: 'inclusive', total: amount };
  }
  const g = Math.round(amount * p / 100);
  return { percent: p, amount: g, mode: 'exclusive', total: amount + g };
}

/** Financial year of a date: '2026-27' (April–March). */
function fyOf(date) {
  const y = Number(date.slice(0, 4)); const m = Number(date.slice(5, 7));
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/**
 * Issues receipts for Paid fees that don't have one yet (oldest first). Safe to call often.
 * Does nothing until the business details are saved.
 */
async function issueReceipts(db, { paymentId = null } = {}) {
  const b = await business(db);
  if (!ready(b)) return 0;
  const rows = await db.all(`SELECT id, amount, date FROM payments WHERE status = 'Paid' AND receipt_no IS NULL ${paymentId ? 'AND id = ?' : ''}
    ORDER BY date, id LIMIT 100`, paymentId ? [paymentId] : []);
  let n = 0;
  for (const p of rows) {
    await db.tx(async t => {
      const cur = await t.get('SELECT receipt_no, status FROM payments WHERE id = ? FOR UPDATE', [p.id]);
      if (cur.receipt_no || cur.status !== 'Paid') return;
      const fy = fyOf(p.date);
      const c = await t.get(`INSERT INTO receipt_counters (fy, last) VALUES (?, 1) ON CONFLICT (fy) DO UPDATE SET last = receipt_counters.last + 1 RETURNING last`, [fy]);
      const g = gstFor(b, p.amount, p.date);
      await t.run(`UPDATE payments SET receipt_no = ?, receipt_token = ?, receipt_at = now_iso(), gst_percent = ?, gst_amount = ?, gst_mode = ? WHERE id = ?`,
        [`${b.receipt_prefix}/${fy}/${String(c.last).padStart(4, '0')}`, linkToken(crypto.randomBytes(12).toString('base64url')), g.percent, g.mode ? g.amount : null, g.mode, p.id]);
      n++;
    });
  }
  return n;
}

// Amount in words, Indian numbering (lakh, crore).
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function two(n) { return n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`; }
function three(n) { return `${n >= 100 ? ONES[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' : '') : ''}${n % 100 ? two(n % 100) : ''}`; }
function inWords(n) {
  n = Math.round(Number(n) || 0);
  if (!n) return 'Rupees Zero only';
  const parts = [];
  const crore = Math.floor(n / 1e7); n %= 1e7;
  const lakh = Math.floor(n / 1e5); n %= 1e5;
  const thousand = Math.floor(n / 1e3); n %= 1e3;
  if (crore) parts.push(`${inWords(crore).replace(/^Rupees | only$/g, '')} Crore`);
  if (lakh) parts.push(`${two(lakh)} Lakh`);
  if (thousand) parts.push(`${two(thousand)} Thousand`);
  if (n) parts.push(three(n));
  return `Rupees ${parts.join(' ')} only`;
}

const KEY_LIVE = 'payments_live';
async function liveState(db) {
  const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [KEY_LIVE]);
  try { return r && r.value ? JSON.parse(r.value) : { live: false }; } catch { return { live: false }; }
}

module.exports = { business, ready, readBusiness, gstFor, fyOf, issueReceipts, inWords, liveState, KEY, KEY_LIVE, DEFAULTS, today };
