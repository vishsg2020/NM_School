'use strict';
// Roles & access (Settings → Roles & access). The Admin sets, per role and area, — / View / Edit.
// The server checks this grid on every request (perm middleware); the menu only mirrors it.
//
// Whose records a person sees is fixed by role ("own only"): a Teacher only their own students, classes and pre-tests;
// a Sales rep their own leads. For that, Admin and Report Viewer work like the Manager (all records): req.user.role holds
// that scope role and req.user.access_role the real one.
const { HttpError, forbidden, bad } = require('./util');

const ROLES = ['admin', 'manager', 'sales', 'teacher', 'viewer'];
const ROLE_NAMES = { admin: 'Admin', manager: 'Manager', sales: 'Sales Team', teacher: 'Teacher', viewer: 'Report Viewer' };
const SCOPE = { admin: 'manager', manager: 'manager', viewer: 'manager', sales: 'sales', teacher: 'teacher' };
const LEVELS = ['none', 'view', 'edit'];

// Areas, in the order shown. own: roles whose access is limited to their own records.
const AREAS = [
  { key: 'share', name: 'Share with a family', note: "fees & courses and parents' stories messages, Share buttons" },
  { key: 'dashboard', name: 'Dashboard', note: 'figures for each role', own: ['sales', 'teacher'] },
  { key: 'pretests', name: 'Pre-Test Queue & candidates', note: 'add, edit, assign teacher', own: ['teacher'] },
  { key: 'results', name: 'Pre-test results', note: 'record, mark reviewed', own: ['teacher'] },
  { key: 'calls', name: 'Calls & leads', note: 'tele team calls, targets', own: ['sales'] },
  { key: 'slots', name: 'Free class times & groups', note: 'free times, suggested groups, plan a group' },
  { key: 'admissions', name: 'Admissions', note: 'admission setup, renewals' },
  { key: 'students', name: 'Students', note: 'profiles, pause / terminate', own: ['teacher', 'sales'] },
  { key: 'payments', name: 'Payments & fees', note: 'record, waive, reminders' },
  { key: 'chase', name: 'Chase fees', note: 'WhatsApp reminders, payment links, follow-up notes', own: ['sales'] },
  { key: 'classes', name: 'Calendar & Class Activity', note: 'schedule, record classes', own: ['teacher'] },
  { key: 'teachers', name: 'Teachers & pay', note: 'setup, hours, pay' },
  { key: 'leave', name: 'Leave & holidays', note: 'teacher leave, family choices, holidays, NM Office sync' },
  { key: 'reports', name: 'Reports', note: 'monthly report, trends, royalty, Excel' },
];
// Today's access (before roles could be changed) plus the two new roles. Admin always has everything.
const DEFAULTS = {
  manager: { share: 'edit', dashboard: 'edit', pretests: 'edit', results: 'edit', calls: 'edit', slots: 'edit', admissions: 'edit', students: 'edit', payments: 'edit', chase: 'edit', classes: 'edit', teachers: 'edit', leave: 'edit', reports: 'view' },
  sales: { share: 'edit', dashboard: 'view', pretests: 'edit', results: 'view', calls: 'edit', slots: 'view', students: 'view', chase: 'edit' },
  teacher: { dashboard: 'view', pretests: 'view', results: 'edit', students: 'view', classes: 'edit' },
  viewer: { dashboard: 'view', reports: 'view' },
};
const EDITABLE = ['manager', 'sales', 'teacher', 'viewer'];

function normalize(grid) {
  const out = {};
  for (const r of EDITABLE) {
    out[r] = {};
    for (const a of AREAS) {
      const v = grid && grid[r] && grid[r][a.key];
      out[r][a.key] = LEVELS.includes(v) ? v : (DEFAULTS[r][a.key] || 'none');
    }
  }
  return out;
}

function createAccess(db) {
  // Cached briefly per instance; a save clears it here, other instances pick it up within a few seconds.
  let cache = null; let at = 0;
  async function grid() {
    if (cache && Date.now() - at < 5000) return cache;
    const row = await db.get(`SELECT value FROM app_settings WHERE key = 'role_access'`).catch(() => null);
    let saved = null; try { saved = row ? JSON.parse(row.value) : null; } catch { saved = null; }
    cache = normalize(saved); at = Date.now();
    return cache;
  }
  const clear = () => { cache = null; };
  async function permsFor(role) {
    if (role === 'admin') return Object.fromEntries(AREAS.map(a => [a.key, 'edit']));
    return { ...(await grid())[role] };
  }
  /**
   * perm('payments') — GET needs View, anything else Edit. perm(['students', 'reports']) — any of them.
   * { level: 'edit' } forces Edit; { manager: true } also needs the Manager scope (Admin / Manager / Report Viewer);
   * { alsoRoles: ['teacher'] } lets that role through whatever the grid says (the route limits it to own records).
   */
  const perm = (areas, { level, manager = false, alsoRoles = [] } = {}) => async (req, _res, next) => {
    try {
      if (!req.user) throw new HttpError(401, 'Please sign in');
      if (alsoRoles.includes(req.user.access_role)) return next();
      const need = level || (req.method === 'GET' || req.method === 'HEAD' ? 'view' : 'edit');
      const p = await permsFor(req.user.access_role);
      const ok = [].concat(areas).some(a => LEVELS.indexOf(p[a] || 'none') >= LEVELS.indexOf(need));
      if (!ok) throw need === 'edit' && [].concat(areas).some(a => p[a] === 'view') ? forbidden('You have view-only access here') : forbidden();
      if (manager && req.user.role !== 'manager') throw forbidden();
      next();
    } catch (e) { next(e); }
  };
  const requireAdmin = (req, _res, next) => {
    if (!req.user) return next(new HttpError(401, 'Please sign in'));
    if (req.user.access_role !== 'admin') return next(forbidden('Only the Admin can do this'));
    next();
  };
  /** Validates a grid sent from Settings → Roles & access. */
  function parseGrid(body) {
    if (!body || typeof body !== 'object') throw bad('Send the access grid');
    for (const r of EDITABLE) for (const a of AREAS) {
      const v = body[r] && body[r][a.key];
      if (v !== undefined && !LEVELS.includes(v)) throw bad(`${ROLE_NAMES[r]} · ${a.name}: choose —, View or Edit`);
    }
    return normalize(body);
  }
  return { grid, clear, permsFor, perm, requireAdmin, parseGrid };
}

module.exports = { ROLES, ROLE_NAMES, SCOPE, AREAS, DEFAULTS, EDITABLE, LEVELS, normalize, createAccess };
