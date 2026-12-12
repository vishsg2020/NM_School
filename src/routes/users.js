'use strict';
const bcrypt = require('bcryptjs');
const { hashPassword } = require('../auth');
const { audit } = require('../audit');
const { bad, notFound, conflict, str, oneOf, int, bool } = require('../util');
const { ROLES, ROLE_NAMES, AREAS, EDITABLE, DEFAULTS, normalize } = require('../access');

const PUBLIC = 'u.id, u.name, u.email, u.role, u.teacher_id, u.active, u.created_at, u.monthly_salary'; // these routes are Admin only

module.exports = (app, { db, access, auth }) => {
  const { perm, requireAdmin: admin } = access;
  // Who is signed in, plus what their role may see and change (the menu and buttons follow this; the server checks it again).
  app.get('/api/me', async (req, res) => res.json({ user: { ...req.user, perms: await access.permsFor(req.user.access_role),
    ...(req.user.teacher_id ? { kit: (await require('../teacher-kit').settings(db)).kit_for_teachers } : {}) } }));

  app.post('/api/me/password', async (req, res) => {
    const u = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
    if (!(await bcrypt.compare(String(req.body.current_password || ''), u.password_hash))) throw bad('Current password is incorrect');
    await db.tx(async t => {
      await t.run('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(req.body.new_password), u.id]);
      await t.run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [u.id, req.sessionHash || '']); // other phones and computers
      await audit(t, req.user, 'user', u.id, 'password_changed');
    });
    res.json({ ok: true });
  });

  // The devices a login is signed in on: device name and when each was last used (never the session itself).
  const devices = async (userId, current) => (await db.all(`SELECT token_hash, device, nm_session_id, created_at, COALESCE(last_used_at, created_at) AS last_used_at
      FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY COALESCE(last_used_at, created_at) DESC`, [userId, new Date().toISOString()]))
    .map(r => ({ device: r.device || 'Device not recorded', last_used_at: r.last_used_at, signed_in_at: r.created_at, via_nm_office: !!r.nm_session_id, this_device: r.token_hash === current }));

  // My account: my other devices, and signing them out (this one stays signed in; the password doesn't change).
  app.get('/api/me/sessions', async (req, res) => res.json(await devices(req.user.id, req.sessionHash)));
  app.post('/api/me/sessions/sign-out-others', async (req, res) => {
    const n = await auth.endSessions(req.user.id, { keepHash: req.sessionHash || '' });
    await audit(db, req.user, 'user', req.user.id, 'signed_out_other_devices', null, { devices: n });
    res.json({ signed_out: n });
  });

  // Settings → Users (Admin): where a login is signed in, and Sign out everywhere (also during Demo time).
  app.get('/api/users/:id/sessions', admin, async (req, res) => {
    const u = await db.get('SELECT id FROM users WHERE id = ?', [Number(req.params.id) || 0]);
    if (!u) throw notFound('User');
    res.json(await devices(u.id, req.sessionHash));
  });
  app.post('/api/users/:id/sign-out', admin, async (req, res) => {
    const u = await db.get('SELECT id, name FROM users WHERE id = ?', [Number(req.params.id) || 0]);
    if (!u) throw notFound('User');
    const self = u.id === req.user.id;
    const n = await auth.endSessions(u.id, { keepHash: self ? req.sessionHash || '' : null }); // your own: all but this device
    await audit(db, req.user, 'user', u.id, 'signed_out_everywhere', null, { devices: n });
    res.json({ signed_out: n });
  });

  // Names of people who can own a lead (for dropdowns). Manager + Sales only.
  app.get('/api/users/sales-reps', perm(['calls', 'reports']), async (_req, res) => {
    res.json(await db.all(`SELECT id, name, role, active FROM users u WHERE role IN ('sales','manager','admin') ORDER BY active DESC, name`));
  });

  app.get('/api/users', admin, async (_req, res) => {
    res.json(await db.all(`SELECT ${PUBLIC}, t.name AS teacher_name FROM users u
      LEFT JOIN teachers t ON t.id = u.teacher_id ORDER BY u.active DESC, u.role, u.name`));
  });

  app.post('/api/users', admin, async (req, res) => {
    const b = req.body;
    const name = str(b.name, { required: true, name: 'Name', max: 100 });
    const email = str(b.email, { required: true, name: 'Email', max: 200 });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('Enter a valid email address', { field: 'Email' });
    const role = oneOf(b.role, ROLES, { required: true, name: 'Role' });
    let teacherId = null;
    if (role === 'teacher') {
      teacherId = int(b.teacher_id, { required: true, name: 'Teacher record', min: 1 });
      if (!(await db.get('SELECT 1 AS x FROM teachers WHERE id = ?', [teacherId]))) throw bad('Teacher record not found');
      if (await db.get('SELECT 1 AS x FROM users WHERE teacher_id = ?', [teacherId])) throw conflict('This teacher already has a login');
    }
    if (await db.get('SELECT 1 AS x FROM users WHERE lower(email) = lower(?)', [email])) throw conflict('A user with this email already exists');
    const salary = role === 'sales' && b.monthly_salary !== undefined && b.monthly_salary !== '' && b.monthly_salary !== null ? int(b.monthly_salary, { min: 0, max: 10000000, name: 'Monthly salary' }) : null;
    const r = await db.get('INSERT INTO users (name, email, password_hash, role, teacher_id, monthly_salary) VALUES (?,?,?,?,?,?) RETURNING id',
      [name, email, hashPassword(b.password), role, teacherId, salary]);
    if (salary != null) require('../business').clearCache();
    await audit(db, req.user, 'user', r.id, 'created', null, { name, email, role, teacher_id: teacherId });
    res.status(201).json(await db.get(`SELECT ${PUBLIC} FROM users u WHERE id = ?`, [r.id]));
  });

  app.patch('/api/users/:id', admin, async (req, res) => {
    const before = await db.get(`SELECT ${PUBLIC} FROM users u WHERE id = ?`, [int(req.params.id, { min: 1, name: 'User' })]);
    if (!before) throw notFound('User');
    const b = req.body;
    const next = { ...before };
    if (b.name !== undefined) next.name = str(b.name, { required: true, name: 'Name', max: 100 });
    // Email can be changed, e.g. to give a login to a rep added by the calls import.
    if (b.email !== undefined && String(b.email).trim().toLowerCase() !== String(before.email).toLowerCase()) {
      next.email = str(b.email, { required: true, name: 'Email', max: 200 });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.email)) throw bad('Enter a valid email address', { field: 'Email' });
      if (await db.get('SELECT 1 AS x FROM users WHERE lower(email) = lower(?) AND id <> ?', [next.email, before.id])) throw conflict('A user with this email already exists');
    }
    // Sales: fixed monthly salary (Business page). Empty clears it.
    if (b.monthly_salary !== undefined) next.monthly_salary = b.monthly_salary === '' || b.monthly_salary === null ? null : int(b.monthly_salary, { min: 0, max: 10000000, name: 'Monthly salary' });
    if (b.active !== undefined) {
      next.active = bool(b.active) ? 1 : 0;
      if (!next.active && before.id === req.user.id) throw bad('You cannot deactivate your own account');
    }
    if (b.role !== undefined && b.role !== before.role) {
      next.role = oneOf(b.role, ROLES, { required: true, name: 'Role' });
      if (before.id === req.user.id) throw bad('You cannot change your own role. Ask another Admin.');
      if (next.role === 'teacher') {
        next.teacher_id = int(b.teacher_id, { required: true, name: 'Teacher record', min: 1 });
        if (!(await db.get('SELECT 1 AS x FROM teachers WHERE id = ?', [next.teacher_id]))) throw bad('Teacher record not found');
        if (await db.get('SELECT 1 AS x FROM users WHERE teacher_id = ? AND id <> ?', [next.teacher_id, before.id])) throw conflict('This teacher already has a login');
      } else next.teacher_id = null;
    }
    // There must always be an active Admin, or nobody could manage users and access.
    if (before.role === 'admin' && before.active && (next.role !== 'admin' || !next.active)) {
      const others = (await db.get(`SELECT COUNT(*) n FROM users WHERE role = 'admin' AND active = 1 AND id <> ?`, [before.id])).n;
      if (!others) throw bad('At least one active Admin is required');
    }
    await db.tx(async t => {
      await t.run('UPDATE users SET name = ?, email = ?, active = ?, role = ?, teacher_id = ?, monthly_salary = ? WHERE id = ?', [next.name, next.email, next.active, next.role, next.teacher_id, next.role === 'sales' ? next.monthly_salary : null, before.id]);
      if (b.password) {
        await t.run('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(b.password), before.id]);
        await t.run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [before.id, before.id === req.user.id ? req.sessionHash || '' : '']);
        await audit(t, req.user, 'user', before.id, 'password_reset');
      }
      if (!next.active || next.role !== before.role) await t.run('DELETE FROM sessions WHERE user_id = ?', [before.id]); // sign out after a role change
      await audit(t, req.user, 'user', before.id, 'updated', before, next);
    });
    if (next.monthly_salary !== before.monthly_salary) require('../business').clearCache(); // Business page totals use it
    res.json(await db.get(`SELECT ${PUBLIC} FROM users u WHERE id = ?`, [before.id]));
  });

  // Settings → Roles & access (Admin only): the grid of — / View / Edit per role and area.
  app.get('/api/access', admin, async (_req, res) => {
    const saved = await db.get(`SELECT updated_at FROM app_settings WHERE key = 'role_access'`).catch(() => null);
    res.json({ roles: ROLES.map(r => ({ key: r, name: ROLE_NAMES[r], editable: EDITABLE.includes(r) })), areas: AREAS, grid: await access.grid(),
      defaults: normalize(DEFAULTS), customised: Boolean(saved), updated_at: saved?.updated_at || null });
  });
  app.put('/api/access', admin, async (req, res) => {
    const grid = access.parseGrid(req.body.grid);
    const before = await access.grid();
    await db.tx(async t => {
      await t.run(`INSERT INTO app_settings (key, value, updated_at) VALUES ('role_access', ?, now_iso())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`, [JSON.stringify(grid)]);
      await audit(t, req.user, 'setting', null, 'role_access_changed', before, grid, req.body.reason || null);
    });
    access.clear();
    res.json({ grid: await access.grid() });
  });
};
