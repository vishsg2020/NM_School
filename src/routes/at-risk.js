'use strict';
// At-risk students (Today card + Students filter) and join tracking (the family's "Join class" tap on the student page).
const { audit } = require('../audit');
const { notFound, idParam, str, nowParts, addMinutes, today } = require('../util');
const { nowMs } = require('../onboarding');
const R = require('../at-risk');

module.exports = (app, { db, access }) => {
  const { perm, requireAdmin: admin } = access;
  const mgr = perm('students', { manager: true });

  app.get('/api/settings/at-risk', admin, async (_req, res) => res.json(await R.settings(db)));
  app.put('/api/settings/at-risk', admin, async (req, res) => {
    const before = await R.settings(db); const s = R.readSettings(req.body);
    await db.run(`INSERT INTO app_settings (key, value, updated_by) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [R.KEY, JSON.stringify(s), req.user.id]);
    await audit(db, req.user, 'settings', 0, 'at_risk', before, s);
    res.json(s);
  });

  // Everyone with a sign; `at_risk` says who counts, `hidden` who was called in the last 14 days with no new sign.
  app.get('/api/at-risk', mgr, async (_req, res) => res.json(await R.compute(db)));

  // "Called the family": keep a note; the student leaves the list for 14 days unless a new sign appears.
  app.post('/api/students/:id/risk-check', mgr, async (req, res) => {
    const id = idParam(req.params.id);
    const note = str(req.body.note, { max: 500, required: true, name: 'What the family said' });
    const [now] = await R.compute(db, { studentId: id });
    const signs = now ? now.signs.map(x => x.key).join(',') : '';
    const r = await db.run(`UPDATE students SET risk_checked_at = ?, risk_check_note = ?, risk_checked_by = ?, risk_signs = ? WHERE id = ?`,
      [new Date().toISOString(), note, req.user.id, signs, id]);
    if (!r.rowCount) throw notFound('Student');
    await audit(db, req.user, 'student', id, 'at_risk_called', null, { note, signs });
    res.json({ ok: true });
  });
};

/** Public (no login): the family tapped "Join class" on their student page. Marks that class; the link opens anyway. */
module.exports.publicRoutes = (app, { db }) => {
  app.post('/api/public/student/:token/join', async (req, res) => {
    const e = await db.get('SELECT id FROM enrollments WHERE share_token = ?', [String(req.params.token || '').slice(0, 64)]);
    if (!e) throw notFound('Student page');
    const now = process.env.NOW_OVERRIDE ? new Date(nowMs() + 330 * 60000).toISOString().slice(0, 16) : `${today()}T${nowParts().time}`;
    // The class starting within the next 30 minutes, or running now.
    const cl = await db.get(`SELECT id, family_joined_at FROM classes WHERE enrollment_id = @e AND status IN ('Scheduled','Completed')
        AND scheduled_at <= @soon AND scheduled_at >= @early ORDER BY scheduled_at LIMIT 1`,
    { e: e.id, soon: addMinutes(now, 30), early: addMinutes(now, -120) });
    if (!cl) return res.json({ ok: true, class: null });
    if (!cl.family_joined_at) {
      await db.run('UPDATE classes SET family_joined_at = ? WHERE id = ? AND family_joined_at IS NULL', [now, cl.id]);
      await audit(db, null, 'class', cl.id, 'family_joined', null, { at: now });
    }
    res.json({ ok: true, class: cl.id });
  });
};
