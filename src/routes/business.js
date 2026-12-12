'use strict';
// Business page (Admin only, Dec 2026): money, marketing and sales figures, costs the Admin enters, the Advisor and plans.
const B = require('../business');
const A = require('../advisor');
const { audit } = require('../audit');
const { notify } = require('../notify');
const { bad, notFound, str, int, oneOf, idParam, isValidDate, today, thisMonth, addDays } = require('../util');

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const pickMonth = m => (m && MONTH_RE.test(m) ? (m > thisMonth() ? thisMonth() : m) : thisMonth());
const CHECK_DAYS = 30; // a plan is checked this many days after it was made

async function everything(db, month, base, basis = 'earned') {
  const o = await B.overview(db, month, basis);
  const mk = await B.marketing(db, month, base, basis);
  const adv = await A.suggestions(db, o, mk);
  return { o, mk, adv };
}

module.exports = (app, { db, access }) => {
  const admin = access.requireAdmin;

  app.get('/api/business', admin, async (req, res) => {
    const month = pickMonth(req.query.month);
    const basis = B.BASES.includes(req.query.basis) ? req.query.basis : 'earned';
    const { o, mk, adv } = await everything(db, month, undefined, basis);
    delete o.money.teacher_pay; // the details stay on the pay statement
    res.set('Cache-Control', 'no-store');
    res.json({ overview: o, marketing: mk, advisor: adv, plans: await plans(), channels: B.AD_CHANNELS,
      reps: await db.all(`SELECT id, name FROM users WHERE active = 1 AND role IN ('admin', 'manager', 'sales') ORDER BY name`) });
  });

  // ---------- Costs ----------
  function readCost(b) {
    const month = str(b.month, { required: true, name: 'Month', max: 7 });
    if (!MONTH_RE.test(month)) throw bad('Choose the month', { field: 'Month' });
    const kind = oneOf(b.kind, ['ads', 'other'], { required: true, name: 'Kind' });
    const channel = kind === 'ads' ? oneOf(b.channel || 'meta', Object.keys(B.AD_CHANNELS), { name: 'Channel' }) : null;
    const name = kind === 'other' ? str(b.name, { required: true, name: 'What it is', max: 80 }) : null;
    const amount = int(b.amount, { required: true, min: 1, max: 100000000, name: 'Amount (₹)' });
    return { month, kind, channel, name, amount, note: str(b.note, { max: 200, name: 'Note' }) || null, repeats: b.repeats === true || b.repeats === 'on' || b.repeats === 1 || b.repeats === '1' ? 1 : 0 };
  }
  app.get('/api/business/costs', admin, async (req, res) => res.json(await B.enteredCosts(db, pickMonth(req.query.month))));
  app.post('/api/business/costs', admin, async (req, res) => {
    const v = readCost(req.body);
    const r = await db.get(`INSERT INTO business_costs (month, kind, channel, name, amount, note, repeats, created_by) VALUES (@month, @kind, @channel, @name, @amount, @note, @repeats, @by) RETURNING *`, { ...v, by: req.user.id });
    B.clearCache();
    await audit(db, req.user, 'business_cost', r.id, 'created', null, v);
    res.status(201).json(r);
  });
  app.put('/api/business/costs/:id', admin, async (req, res) => {
    const id = idParam(req.params.id);
    const before = await db.get('SELECT * FROM business_costs WHERE id = ?', [id]);
    if (!before) throw notFound('Cost');
    // Stop a repeating cost from a month on (earlier months keep it).
    if (req.body.stop_month !== undefined) {
      const sm = req.body.stop_month ? String(req.body.stop_month) : null;
      if (sm && (!MONTH_RE.test(sm) || sm <= before.month)) throw bad('Stop from a month after it started', { field: 'Stop from' });
      await db.run('UPDATE business_costs SET stop_month = ?, updated_at = now_iso() WHERE id = ?', [sm, id]);
      B.clearCache();
      await audit(db, req.user, 'business_cost', id, 'stopped', { stop_month: before.stop_month }, { stop_month: sm });
      return res.json({ ok: true });
    }
    const v = readCost({ ...before, ...req.body });
    await db.run(`UPDATE business_costs SET month=@month, kind=@kind, channel=@channel, name=@name, amount=@amount, note=@note, repeats=@repeats, updated_at=now_iso() WHERE id=@id`, { ...v, id });
    B.clearCache();
    await audit(db, req.user, 'business_cost', id, 'updated', before, v);
    res.json({ ok: true });
  });
  app.delete('/api/business/costs/:id', admin, async (req, res) => {
    const id = idParam(req.params.id);
    const before = await db.get('SELECT * FROM business_costs WHERE id = ?', [id]);
    if (!before) throw notFound('Cost');
    await db.run('DELETE FROM business_costs WHERE id = ?', [id]);
    B.clearCache();
    await audit(db, req.user, 'business_cost', id, 'deleted', before, null);
    res.json({ ok: true });
  });

  // ---------- Advisor: Not now ----------
  app.post('/api/business/advisor/dismiss', admin, async (req, res) => {
    const key = str(req.body.key, { required: true, max: 80, name: 'Suggestion' });
    const days = int(req.body.days ?? 30, { min: 1, max: 365, name: 'For how long' });
    const reason = str(req.body.reason, { max: 200, name: 'Why' }) || null;
    await db.run(`INSERT INTO advisor_dismissals (rule_key, until, reason, by_user) VALUES (?, ?, ?, ?)
      ON CONFLICT (rule_key) DO UPDATE SET until = EXCLUDED.until, reason = EXCLUDED.reason, by_user = EXCLUDED.by_user, at = now_iso()`, [key, addDays(today(), days), reason, req.user.id]);
    await audit(db, req.user, 'advisor', 0, 'dismissed', null, { key, days, reason });
    res.json({ ok: true });
  });
  app.delete('/api/business/advisor/dismiss/:key', admin, async (req, res) => {
    await db.run('DELETE FROM advisor_dismissals WHERE rule_key = ?', [String(req.params.key).slice(0, 80)]);
    res.json({ ok: true });
  });

  // ---------- Plans ----------
  // A plan 30 days old (or done) gets its figure checked once against the figure when it was made.
  async function plans() {
    const rows = await db.all(`SELECT p.*, u.name AS owner_name, c.name AS created_by_name FROM advisor_plans p LEFT JOIN users u ON u.id = p.owner_id
      LEFT JOIN users c ON c.id = p.created_by ORDER BY CASE p.status WHEN 'In progress' THEN 0 WHEN 'To do' THEN 1 WHEN 'Done' THEN 2 ELSE 3 END, p.due NULLS LAST, p.id DESC LIMIT 100`);
    const due = rows.filter(p => p.metric && A.METRICS[p.metric] && !p.checked_at && p.status !== 'Dropped' && p.created_at <= new Date(Date.now() - CHECK_DAYS * 864e5).toISOString());
    if (due.length) {
      const { o, mk } = await everything(db, thisMonth());
      for (const p of due) {
        const v = A.METRICS[p.metric].get(o, mk);
        if (v == null) continue;
        await db.run('UPDATE advisor_plans SET result = ?, checked_at = now_iso() WHERE id = ?', [v, p.id]);
        p.result = v; p.checked_at = new Date().toISOString();
      }
    }
    return rows.map(p => {
      const b = p.baseline == null ? null : Number(p.baseline); const r = p.result == null ? null : Number(p.result);
      const worked = b != null && r != null ? (p.better === 'down' ? r < b : r > b) : null;
      return { ...p, baseline: b, result: r, worked, check_on: addDays(p.created_at.slice(0, 10), CHECK_DAYS) };
    });
  }
  app.get('/api/business/plans', admin, async (_req, res) => res.json(await plans()));
  app.post('/api/business/plans', admin, async (req, res) => {
    const b = req.body;
    const title = str(b.title, { required: true, max: 160, name: 'Plan' });
    const ownerId = b.owner_id ? idParam(b.owner_id) : null;
    if (ownerId && !(await db.get('SELECT 1 AS x FROM users WHERE id = ? AND active = 1', [ownerId]))) throw bad('Choose who does it', { field: 'Owner' });
    const due = str(b.due, { max: 10, name: 'Due' }) || null;
    if (due && !isValidDate(due)) throw bad('Due date is not valid', { field: 'Due' });
    const metric = b.metric && A.METRICS[b.metric] ? b.metric : null;
    let baseline = null;
    if (metric) {
      const { o, mk } = await everything(db, thisMonth());
      baseline = A.METRICS[metric].get(o, mk);
    }
    const r = await db.get(`INSERT INTO advisor_plans (rule_key, title, why, owner_id, due, note, metric, metric_label, better, baseline, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING id`,
    [str(b.rule_key, { max: 80 }) || null, title, str(b.why, { max: 600 }) || null, ownerId, due, str(b.note, { max: 600, name: 'Note' }) || null,
      metric, metric ? A.METRICS[metric].label : null, metric ? A.METRICS[metric].better : null, baseline, req.user.id]);
    await audit(db, req.user, 'advisor_plan', r.id, 'created', null, { title, owner_id: ownerId, due, metric, baseline });
    if (ownerId && ownerId !== req.user.id) await notify(db, [ownerId], { kind: 'advisor_plan', title: `New plan for you: ${title}`, body: due ? `Due ${due}` : '', link: '#/today' }, req.user.id);
    res.status(201).json({ id: r.id, baseline });
  });
  app.put('/api/business/plans/:id', admin, async (req, res) => {
    const id = idParam(req.params.id);
    const p = await db.get('SELECT * FROM advisor_plans WHERE id = ?', [id]);
    if (!p) throw notFound('Plan');
    const b = req.body;
    const status = b.status !== undefined ? oneOf(b.status, ['To do', 'In progress', 'Done', 'Dropped'], { name: 'Status' }) : p.status;
    const ownerId = b.owner_id !== undefined ? (b.owner_id ? idParam(b.owner_id) : null) : p.owner_id;
    const due = b.due !== undefined ? (str(b.due, { max: 10 }) || null) : p.due;
    if (due && !isValidDate(due)) throw bad('Due date is not valid', { field: 'Due' });
    const note = b.note !== undefined ? str(b.note, { max: 600, name: 'Note' }) || null : p.note;
    await db.run(`UPDATE advisor_plans SET status = ?, owner_id = ?, due = ?, note = ?, done_at = ? WHERE id = ?`,
      [status, ownerId, due, note, status === 'Done' ? (p.done_at || new Date().toISOString()) : null, id]);
    await audit(db, req.user, 'advisor_plan', id, 'updated', { status: p.status, owner_id: p.owner_id, due: p.due }, { status, owner_id: ownerId, due });
    res.json({ ok: true });
  });
  // The owner (any role) marks their plan done or in progress from Today.
  app.post('/api/plans/:id/status', async (req, res) => {
    const id = idParam(req.params.id);
    const p = await db.get('SELECT * FROM advisor_plans WHERE id = ?', [id]);
    if (!p || (p.owner_id !== req.user.id && req.user.access_role !== 'admin')) throw notFound('Plan');
    const status = oneOf(req.body.status, ['In progress', 'Done'], { required: true, name: 'Status' });
    await db.run('UPDATE advisor_plans SET status = ?, done_at = ? WHERE id = ?', [status, status === 'Done' ? new Date().toISOString() : null, id]);
    await audit(db, req.user, 'advisor_plan', id, 'status', { status: p.status }, { status });
    const admins = (await db.all(`SELECT id FROM users WHERE role = 'admin' AND active = 1`)).map(r => r.id).filter(x => x !== req.user.id);
    if (status === 'Done' && admins.length) await notify(db, admins, { kind: 'advisor_plan', title: `Plan done: ${p.title}`, body: `by ${req.user.name}`, link: '#/business?tab=plans' }, req.user.id);
    res.json({ ok: true });
  });
};

/** Today: the plans someone owns that are not done. */
module.exports.todayCards = async (db, userId, day) => {
  const rows = await db.all(`SELECT id, title, due, status, note FROM advisor_plans WHERE owner_id = ? AND status IN ('To do', 'In progress') ORDER BY due NULLS LAST`, [userId]);
  return rows.map(p => ({ bucket: p.due && p.due < day ? 'overdue' : (!p.due || p.due === day) ? 'today' : p.due <= addDays(day, 7) ? 'upcoming' : null,
    kind: 'plan', label: 'Plan', at: p.due || undefined, title: p.title, sub: `${p.status}${p.due ? ` · due ${p.due}` : ''}${p.note ? ` · ${p.note}` : ''}`,
    action: { type: 'plan', id: p.id, status: p.status } })).filter(x => x.bucket);
};
