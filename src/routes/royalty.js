'use strict';
// Royalty: a percentage of the fees received (Paid payments, by date received) in a month.
// The rate and who receives it are set in Settings; each rate applies from a chosen month onwards,
// so changing it later keeps earlier months as they were. Nothing is paid by the app.
const { audit } = require('../audit');
const crypto = require('crypto');
const { bad, notFound, str, int, oneOf, thisMonth, today, isValidDate, idParam, baseUrl, inr, addDays, MONTHS } = require('../util');
const { linkToken } = require('../demo-context');
const { notify } = require('../notify');

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
async function royaltyRates(db) {
  const r = await db.get(`SELECT value FROM app_settings WHERE key = 'royalty_rates'`);
  let list = []; try { list = r && r.value ? JSON.parse(r.value) : []; } catch { list = []; }
  return Array.isArray(list) ? list.sort((a, b) => a.from.localeCompare(b.from)) : [];
}
const rateFor = (rates, month) => rates.filter(x => x.from <= month).at(-1) || null;

const payeePhone = async db => ((await db.get(`SELECT value FROM app_settings WHERE key = 'royalty_payee_phone'`)) || {}).value || null;
const hash = t => crypto.createHash('sha256').update(t).digest('hex');
const LINK_DAYS = 14;
const MAX_TRIES = 5;
const METHODS = ['Bank Transfer', 'UPI', 'Cash', 'Cheque', 'Other'];
const dd = d => `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const span = (a, b) => (a === b ? dd(a) : a.slice(0, 7) === b.slice(0, 7) ? `${Number(a.slice(8))} – ${dd(b)}` : `${dd(a)} – ${dd(b)}`);

/** Royalty on the Paid fees received between two days (inclusive), month by month at each month's rate. */
async function royaltyBetween(db, from, to) {
  const rates = await royaltyRates(db);
  const rows = await db.all(`SELECT substr(date, 1, 7) AS m, COALESCE(SUM(amount), 0)::int AS fees, COUNT(*)::int AS n FROM payments
    WHERE status = 'Paid' AND date >= ? AND date <= ? GROUP BY 1 ORDER BY 1`, [from, to]);
  let fees = 0; let n = 0; let roy = 0; const used = new Set();
  for (const r of rows) { const rate = rateFor(rates, r.m); fees += r.fees; n += r.n; if (rate) { roy += (r.fees * rate.rate) / 100; used.add(String(rate.rate)); } }
  if (!used.size) { const rt = rateFor(rates, to.slice(0, 7)); if (rt) used.add(String(rt.rate)); }
  return { from, to, fees_received: fees, payments: n, royalty: Math.round(roy), rate: used.size === 1 ? [...used][0] : used.size ? 'mixed' : null };
}
/** The first day not yet covered by a royalty payment (waiting, queried or approved). */
async function nextFrom(db) {
  const last = await db.get(`SELECT MAX(period_to) AS d FROM royalty_payments WHERE status <> 'cancelled'`);
  if (last && last.d) return addDays(last.d, 1);
  const rates = await royaltyRates(db);
  return rates.length ? `${rates[0].from}-01` : null;
}
async function newLink(t, id) {
  const token = linkToken(crypto.randomBytes(24).toString('base64url'));
  await t.run('UPDATE royalty_payments SET token_hash = ?, link_expires = ?, tries = 0 WHERE id = ?', [hash(token), addDays(today(), LINK_DAYS), id]);
  return token;
}
function linkMessage(req, p, token, payee) {
  const url = `${baseUrl(req)}/r/${token}`;
  return { url, days: LINK_DAYS, message: `Hi${payee ? ' ' + payee : ''}, Nalla Malayalam Language Academy has paid the royalty for ${span(p.period_from, p.period_to)}: ${inr(p.amount)} on ${dd(p.paid_on)}${p.method ? ` by ${p.method}` : ''}${p.reference ? ` (ref ${p.reference})` : ''}. Please check and approve here (type the last 4 digits of your number): ${url}` };
}

module.exports = (app, { db , access }) => {
  const { perm, requireAdmin: admin } = access;
  app.get('/api/royalty', perm('reports'), async (req, res) => {
    const month = req.query.month || thisMonth();
    if (!MONTH.test(month)) throw bad('Month is not valid');
    const rate = rateFor(await royaltyRates(db), month);
    const f = await db.get(`SELECT COALESCE(SUM(amount),0) AS fees_received, COUNT(*) AS payments FROM payments WHERE status = 'Paid' AND substr(date,1,7) = ?`, [month]);
    res.json({ month, ...f, rate: rate ? rate.rate : null, payee: rate ? rate.payee : null, rate_from: rate ? rate.from : null,
      royalty: rate ? Math.round((f.fees_received * rate.rate) / 100) : null });
  });

  app.get('/api/settings/royalty', admin, async (_req, res) => res.json({ rates: await royaltyRates(db), payee_phone: await payeePhone(db) }));
  app.put('/api/settings/royalty', admin, async (req, res) => {
    const from = str(req.body.from, { required: true, name: 'Applies from', max: 7 });
    if (!MONTH.test(from)) throw bad('Choose the month the rate applies from', { field: 'Applies from' });
    const rate = Number(req.body.rate);
    if (req.body.rate === '' || !Number.isFinite(rate) || rate < 0 || rate > 100) throw bad('Royalty rate must be 0–100%', { field: 'Royalty rate (%)' });
    const payee = str(req.body.payee, { name: 'Paid to', max: 100 });
    const phone = str(req.body.payee_phone, { name: 'Their WhatsApp number', max: 30 });
    if (phone && String(phone).replace(/\D/g, '').length < 8) throw bad('Type the WhatsApp number with the country code', { field: 'Their WhatsApp number' });
    const rates = (await royaltyRates(db)).filter(x => x.from !== from);
    const before = rateFor(rates, from);
    rates.push({ from, rate: Math.round(rate * 100) / 100, payee: payee || null });
    await db.tx(async t => {
      await t.run(`INSERT INTO app_settings (key, value, updated_by) VALUES ('royalty_rates', ?, ?)
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [JSON.stringify(rates), req.user.id]);
      await audit(t, req.user, 'royalty', null, 'rate_set', before, { from, rate, payee });
      if (req.body.payee_phone !== undefined) {
        await t.run(`INSERT INTO app_settings (key, value, updated_by) VALUES ('royalty_payee_phone', ?, ?)
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [phone || '', req.user.id]);
      }
    });
    res.json({ rates: await royaltyRates(db) });
  });

  // ---------- Royalty payments (ledger) and the receiver's approval ----------
  const rowView = r => ({ id: r.id, period_from: r.period_from, period_to: r.period_to, fees_received: r.fees_received, fee_count: r.fee_count, rate: r.rate, royalty: r.royalty,
    amount: r.amount, paid_on: r.paid_on, method: r.method, reference: r.reference, status: r.status, approved_at: r.approved_at, query_note: r.query_note,
    queried_at: r.queried_at, answer: r.answer, answered_at: r.answered_at, created_by_name: r.created_by_name, created_at: r.created_at,
    link_expired: r.status === 'waiting' && (!r.link_expires || r.link_expires < today()) });

  app.get('/api/royalty/ledger', perm('reports'), async (_req, res) => {
    const rates = await royaltyRates(db); const cur = rateFor(rates, thisMonth());
    const rows = await db.all(`SELECT rp.*, u.name AS created_by_name FROM royalty_payments rp LEFT JOIN users u ON u.id = rp.created_by
      WHERE rp.status <> 'cancelled' ORDER BY rp.period_to DESC, rp.id DESC`);
    const approved = rows.filter(r => r.status === 'approved');
    const from = await nextFrom(db);
    const owed = from && from <= today() ? await royaltyBetween(db, from, today()) : null;
    res.json({ rate: cur ? cur.rate : null, payee: cur ? cur.payee : null, phone_set: !!(await payeePhone(db)),
      paid_till: approved.length ? approved.map(r => r.period_to).sort().at(-1) : null,
      next_from: from, owed,
      waiting: rows.filter(r => r.status === 'waiting').reduce((x, r) => x + r.amount, 0),
      queried: rows.filter(r => r.status === 'queried').length,
      rows: rows.map(rowView) });
  });

  // What the royalty is for the next period up to a day ("Mark paid till today": up to today).
  app.get('/api/royalty/quote', perm('reports'), async (req, res) => {
    const to = String(req.query.to || today());
    if (!isValidDate(to)) throw bad('Choose a valid date');
    const from = await nextFrom(db);
    if (!from) throw bad('Set the royalty rate in Settings first');
    if (to < from) throw bad(`Royalty is already recorded up to ${dd(addDays(from, -1))}`);
    res.json(await royaltyBetween(db, from, to));
  });

  app.post('/api/royalty/payments', perm('reports'), async (req, res) => {
    const b = req.body;
    const to = str(b.period_to, { required: true, name: 'Paid till', max: 10 });
    if (!isValidDate(to)) throw bad('Paid till is not a valid date', { field: 'Paid till' });
    if (to > today()) throw bad('Paid till cannot be after today', { field: 'Paid till' });
    const amount = int(b.amount, { min: 0, max: 100_000_000, required: true, name: 'Amount paid' });
    const paidOn = str(b.paid_on, { required: true, name: 'Paid on', max: 10 });
    if (!isValidDate(paidOn) || paidOn > today()) throw bad('Paid on must be a date up to today', { field: 'Paid on' });
    const method = oneOf(b.method, METHODS, { required: true, name: 'How' });
    const reference = str(b.reference, { name: 'Reference', max: 100 });
    const from = await nextFrom(db);
    if (!from) throw bad('Set the royalty rate in Settings first');
    if (to < from) throw bad(`Royalty is already recorded up to ${dd(addDays(from, -1))}`, { field: 'Paid till' });
    const q = await royaltyBetween(db, from, to);
    const payee = (rateFor(await royaltyRates(db), to.slice(0, 7)) || {}).payee || null;
    const phone = await payeePhone(db);
    let out;
    await db.tx(async t => {
      const r = await t.get(`INSERT INTO royalty_payments (period_from, period_to, fees_received, fee_count, rate, royalty, amount, paid_on, method, reference, created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING *`, [from, to, q.fees_received, q.payments, q.rate, q.royalty, amount, paidOn, method, reference, req.user.id]);
      const token = await newLink(t, r.id);
      await audit(t, req.user, 'royalty', r.id, 'payment_recorded', null, { period_from: from, period_to: to, royalty: q.royalty, amount, paid_on: paidOn, method, reference });
      out = { payment: rowView(r), ...linkMessage(req, r, token, payee), phone };
    });
    res.status(201).json(out);
  });

  // A new approval link (the old one stops working), e.g. it expired or was lost.
  app.post('/api/royalty/payments/:id/link', perm('reports'), async (req, res) => {
    const r = await db.get('SELECT * FROM royalty_payments WHERE id = ?', [idParam(req.params.id)]);
    if (!r) throw notFound('Royalty payment');
    if (r.status !== 'waiting') throw bad(r.status === 'approved' ? 'Already approved' : r.status === 'queried' ? 'Answer the query first' : 'This payment was cancelled');
    const token = await db.tx(async t => { const k = await newLink(t, r.id); await audit(t, req.user, 'royalty', r.id, 'link_made', null, null); return k; });
    const payee = (rateFor(await royaltyRates(db), r.period_to.slice(0, 7)) || {}).payee || null;
    res.json({ ...linkMessage(req, r, token, payee), phone: await payeePhone(db) });
  });

  // Answer a query: a note, optionally a corrected amount (e.g. the rest was paid); a new link goes back for approval.
  app.post('/api/royalty/payments/:id/answer', perm('reports'), async (req, res) => {
    const r = await db.get('SELECT * FROM royalty_payments WHERE id = ?', [idParam(req.params.id)]);
    if (!r) throw notFound('Royalty payment');
    if (r.status !== 'queried') throw bad('Only a queried payment can be answered');
    const answer = str(req.body.answer, { required: true, name: 'Answer', max: 1000 });
    const amount = req.body.amount !== undefined && req.body.amount !== '' ? int(req.body.amount, { min: 0, max: 100_000_000, name: 'Amount paid' }) : r.amount;
    let out;
    await db.tx(async t => {
      await t.run(`UPDATE royalty_payments SET answer = ?, answered_at = now_iso(), amount = ?, status = 'waiting' WHERE id = ?`, [answer, amount, r.id]);
      const token = await newLink(t, r.id);
      await audit(t, req.user, 'royalty', r.id, 'query_answered', { amount: r.amount }, { amount, answer });
      const payee = (rateFor(await royaltyRates(t), r.period_to.slice(0, 7)) || {}).payee || null;
      out = { ...linkMessage(req, { ...r, amount }, token, payee), phone: await payeePhone(t) };
    });
    res.json(out);
  });

  app.post('/api/royalty/payments/:id/cancel', perm('reports'), async (req, res) => {
    const r = await db.get('SELECT * FROM royalty_payments WHERE id = ?', [idParam(req.params.id)]);
    if (!r) throw notFound('Royalty payment');
    if (r.status === 'approved') throw bad('An approved payment stays: record a new payment for any difference');
    const reason = str(req.body.reason, { required: true, name: 'Reason', max: 300 });
    const later = await db.get(`SELECT 1 AS x FROM royalty_payments WHERE status <> 'cancelled' AND period_from > ?`, [r.period_to]);
    if (later) throw bad('Only the latest royalty payment can be cancelled');
    await db.tx(async t => {
      await t.run(`UPDATE royalty_payments SET status = 'cancelled', token_hash = NULL WHERE id = ?`, [r.id]);
      await audit(t, req.user, 'royalty', r.id, 'payment_cancelled', { status: r.status }, { status: 'cancelled' }, reason);
    });
    res.json({ ok: true });
  });
};

/** Public (no login): the royalty receiver checks a payment and approves it, or says something's not right. */
module.exports.publicRoutes = (app, { db }) => {
  const find = async token => (token ? db.get(`SELECT rp.*, u.name AS created_by_name FROM royalty_payments rp LEFT JOIN users u ON u.id = rp.created_by WHERE rp.token_hash = ?`, [hash(String(token))]) : null);
  const view = async r => {
    const phone = await payeePhone(db); const digits = String(phone || '').replace(/\D/g, '');
    const cc = String(phone || '').trim().startsWith('+') ? String(phone).trim().match(/^\+\d{1,3}/) : null;
    return { period_from: r.period_from, period_to: r.period_to, period: span(r.period_from, r.period_to), fees_received: r.fees_received, fee_count: r.fee_count,
      rate: r.rate, royalty: r.royalty, amount: r.amount, paid_on: r.paid_on, method: r.method, reference: r.reference, entered_by: r.created_by_name,
      answer: r.answer || null, status: r.status, approved_at: r.approved_at, query_note: r.query_note,
      expired: r.status === 'waiting' && (!r.link_expires || r.link_expires < today()), locked: r.tries >= MAX_TRIES,
      number: digits ? `${cc ? cc[0] + ' ' : ''}${'•'.repeat(Math.max(4, digits.length - (cc ? cc[0].length - 1 : 0) - 4))}` : null, needs_digits: digits.length >= 4 };
  };
  app.get('/api/public/royalty/:token', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const r = await find(req.params.token);
    if (!r) throw notFound('Link');
    res.json(await view(r));
  });
  app.post('/api/public/royalty/:token', async (req, res) => {
    const r = await find(req.params.token);
    if (!r) throw notFound('Link');
    if (r.status !== 'waiting') throw bad(r.status === 'approved' ? 'Already approved. Thank you.' : 'This link has been used. The academy will send a new one if needed.');
    if (!r.link_expires || r.link_expires < today()) throw bad('This link has expired. Ask the academy for a new one.');
    if (r.tries >= MAX_TRIES) throw bad('Too many wrong tries. Ask the academy for a new link.');
    const digits = String((await payeePhone(db)) || '').replace(/\D/g, '');
    const last4 = String(req.body.last4 || '').replace(/\D/g, '');
    if (digits.length >= 4 && last4 !== digits.slice(-4)) {
      await db.run('UPDATE royalty_payments SET tries = tries + 1 WHERE id = ?', [r.id]);
      throw bad("Those aren't the last 4 digits of your number. Please check and try again.", { field: 'Last 4 digits' });
    }
    const action = oneOf(req.body.action, ['approve', 'query'], { required: true, name: 'Answer' });
    const note = action === 'query' ? str(req.body.note, { required: true, name: "What's not right", max: 1000 }) : null;
    await db.tx(async t => {
      if (action === 'approve') await t.run(`UPDATE royalty_payments SET status = 'approved', approved_at = now_iso(), token_hash = NULL WHERE id = ?`, [r.id]);
      else await t.run(`UPDATE royalty_payments SET status = 'queried', query_note = ?, queried_at = now_iso(), token_hash = NULL WHERE id = ?`, [note, r.id]);
      await audit(t, null, 'royalty', r.id, action === 'approve' ? 'payment_approved' : 'payment_queried', { status: 'waiting' }, { status: action === 'approve' ? 'approved' : 'queried', note });
      const who = (rateFor(await royaltyRates(t), r.period_to.slice(0, 7)) || {}).payee || 'The royalty receiver';
      const mgrs = (await t.all(`SELECT id FROM users WHERE role IN ('admin', 'manager') AND active = 1`)).map(x => x.id);
      await notify(t, mgrs, { kind: 'royalty', title: action === 'approve' ? `${who} approved the royalty payment` : `${who}: something's not right with a royalty payment`,
        body: action === 'approve' ? `${inr(r.amount)} for ${span(r.period_from, r.period_to)}` : `${inr(r.amount)} for ${span(r.period_from, r.period_to)}: “${note}”`, link: '#/dashboard' }).catch(() => {});
    });
    res.json({ ok: true, ...(await view({ ...r, status: action === 'approve' ? 'approved' : 'queried', query_note: note, approved_at: action === 'approve' ? new Date().toISOString() : null, token_hash: null })) });
  });
};
module.exports.royaltyBetween = royaltyBetween;
