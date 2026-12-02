'use strict';
// Sales targets and incentive: Calls → My target (each person their own; the Manager and Admin anyone's), the incentive
// column in Calls → Summary & targets, and the slab settings (Settings → Targets & awards, Admin).
const { audit } = require('../audit');
const { int, idParam, forbidden, thisMonth } = require('../util');
const I = require('../incentive');

const MONTH_RE = /^\d{4}-\d{2}$/;
const isMgr = u => ['manager', 'admin'].includes(u.access_role);

module.exports = (app, { db, access }) => {
  const { perm, requireAdmin: admin } = access;

  app.get('/api/me/target', perm('calls'), async (req, res) => {
    const month = MONTH_RE.test(req.query.month || '') && req.query.month <= thisMonth() ? req.query.month : thisMonth();
    let userId = req.user.id;
    if (req.query.user) {
      const want = idParam(req.query.user);
      if (want !== req.user.id && !isMgr(req.user)) throw forbidden('You can see only your own target');
      userId = want;
    }
    const u = await db.get(`SELECT id, name, role FROM users WHERE id = ?`, [userId]);
    if (!u) throw forbidden('No such person');
    res.set('Cache-Control', 'no-store');
    res.json({ user: u, ...(await I.targetFor(db, userId, month)) });
  });

  // The incentive for every salesperson in a month (Manager and Admin).
  app.get('/api/targets/incentives', perm('calls', { manager: true }), async (req, res) => {
    const month = MONTH_RE.test(req.query.month || '') ? req.query.month : thisMonth();
    const reps = await db.all(`SELECT id, name, role FROM users WHERE role IN ('sales', 'manager', 'admin') AND (active = 1
      OR EXISTS (SELECT 1 FROM enrollments e WHERE e.sales_rep_id = users.id AND substr(e.admission_date, 1, 7) = ?)) ORDER BY name`, [month]);
    const out = [];
    for (const u of reps) {
      const t = await I.targetFor(db, u.id, month);
      if (u.role !== 'sales' && !t.count && !t.fees) continue;
      out.push({ user_id: u.id, name: u.name, count: t.count, target: t.target, rate: t.rate, fees: t.fees, incentive: t.incentive, bonus: t.bonus, total: t.total });
    }
    res.json({ month, reps: out });
  });

  app.get('/api/settings/sales-incentive', admin, async (_req, res) => res.json({ ...(await I.settings(db)), defaults: I.DEFAULTS }));
  app.put('/api/settings/sales-incentive', admin, async (req, res) => {
    const before = await I.settings(db);
    const v = {
      students: int(req.body.students, { min: 1, max: 10000, required: true, name: 'Students target' }),
      bonus: int(req.body.bonus, { min: 0, max: 10000000, required: true, name: 'Bonus at target' }),
      slabs: I.readSlabs(req.body.slabs),
    };
    await db.run(`INSERT INTO app_settings (key, value, updated_by) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [I.KEY, JSON.stringify(v), req.user.id]);
    await audit(db, req.user, 'settings', 0, 'sales_incentive', before, v);
    res.json(v);
  });
};
