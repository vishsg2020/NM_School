'use strict';
// Royalty: a percentage of the fees received (Paid payments, by date received) in a month.
// The rate and who receives it are set in Settings; each rate applies from a chosen month onwards,
// so changing it later keeps earlier months as they were. Nothing is paid by the app.
const { requireRole } = require('../auth');
const { audit } = require('../audit');
const { bad, str, thisMonth } = require('../util');

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
async function royaltyRates(db) {
  const r = await db.get(`SELECT value FROM app_settings WHERE key = 'royalty_rates'`);
  let list = []; try { list = r && r.value ? JSON.parse(r.value) : []; } catch { list = []; }
  return Array.isArray(list) ? list.sort((a, b) => a.from.localeCompare(b.from)) : [];
}
const rateFor = (rates, month) => rates.filter(x => x.from <= month).at(-1) || null;

module.exports = (app, { db }) => {
  app.get('/api/royalty', requireRole('manager'), async (req, res) => {
    const month = req.query.month || thisMonth();
    if (!MONTH.test(month)) throw bad('Month is not valid');
    const rate = rateFor(await royaltyRates(db), month);
    const f = await db.get(`SELECT COALESCE(SUM(amount),0) AS fees_received, COUNT(*) AS payments FROM payments WHERE status = 'Paid' AND substr(date,1,7) = ?`, [month]);
    res.json({ month, ...f, rate: rate ? rate.rate : null, payee: rate ? rate.payee : null, rate_from: rate ? rate.from : null,
      royalty: rate ? Math.round((f.fees_received * rate.rate) / 100) : null });
  });

  app.get('/api/settings/royalty', requireRole('manager'), async (_req, res) => res.json({ rates: await royaltyRates(db) }));
  app.put('/api/settings/royalty', requireRole('manager'), async (req, res) => {
    const from = str(req.body.from, { required: true, name: 'Applies from', max: 7 });
    if (!MONTH.test(from)) throw bad('Choose the month the rate applies from', { field: 'Applies from' });
    const rate = Number(req.body.rate);
    if (req.body.rate === '' || !Number.isFinite(rate) || rate < 0 || rate > 100) throw bad('Royalty rate must be 0–100%', { field: 'Royalty rate (%)' });
    const payee = str(req.body.payee, { name: 'Paid to', max: 100 });
    const rates = (await royaltyRates(db)).filter(x => x.from !== from);
    const before = rateFor(rates, from);
    rates.push({ from, rate: Math.round(rate * 100) / 100, payee: payee || null });
    await db.tx(async t => {
      await t.run(`INSERT INTO app_settings (key, value, updated_by) VALUES ('royalty_rates', ?, ?)
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [JSON.stringify(rates), req.user.id]);
      await audit(t, req.user, 'royalty', null, 'rate_set', before, { from, rate, payee });
    });
    res.json({ rates: await royaltyRates(db) });
  });
};
