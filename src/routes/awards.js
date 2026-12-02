'use strict';
// Awards and team ratings.
// Staff: Manage → Awards (Manager/Admin) gives spot awards, Star of the month and Teacher of the quarter, turns a parent's
// appreciation badge into a paid spot award, lists the month with totals (CSV) and the families' ratings of the team.
// Everyone sees their own recent awards (a 🏆 card on Today and the Dashboard). Settings → Targets & awards (Admin).
// Families: Feedback tab → Thank your teacher (badges, no money) and Rate our team (salesperson, Project Manager).
const { audit } = require('../audit');
const { bad, notFound, str, oneOf, int, idParam, bool, thisMonth, istDay } = require('../util');
const { notify } = require('../notify');
const A = require('../awards');

const MONTH_RE = /^\d{4}-\d{2}$/;
const csvCell = v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""')}"` : s; };

async function monthData(db, month) {
  const awards = await db.all(`SELECT a.*, COALESCE(u.name, t.name) AS person, u.role, g.name AS given_by_name, f.parent_name AS family_name, c.student_name,
      (SELECT p.id FROM awards p WHERE p.from_award_id = a.id) AS paid_award_id
    FROM awards a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN teachers t ON t.id = a.teacher_id LEFT JOIN users g ON g.id = a.given_by
    LEFT JOIN families f ON f.id = a.family_id LEFT JOIN students s ON s.id = a.student_id LEFT JOIN candidates c ON c.id = s.candidate_id
    WHERE a.month = ? ORDER BY a.created_at DESC`, [month]);
  const totals = {};
  for (const a of awards) {
    const k = a.user_id ? `u${a.user_id}` : `t${a.teacher_id}`;
    const x = totals[k] || (totals[k] = { person: a.person, role: a.role || 'teacher', awards: 0, badges: 0, amount: 0 });
    if (a.kind === 'parent_badge') x.badges++; else { x.awards++; x.amount += a.amount; }
  }
  const ratings = await db.all(`SELECT r.user_id, u.name, r.role, COUNT(*)::int AS n, ROUND(AVG(r.stars)::numeric, 1)::float AS avg
    FROM team_ratings r JOIN users u ON u.id = r.user_id WHERE substr(${istDay('r.updated_at')}, 1, 7) = ? GROUP BY r.user_id, u.name, r.role ORDER BY avg DESC, n DESC`, [month]);
  const comments = await db.all(`SELECT r.stars, r.comment, r.role, u.name, r.updated_at FROM team_ratings r JOIN users u ON u.id = r.user_id
    WHERE substr(${istDay('r.updated_at')}, 1, 7) = ? AND r.comment IS NOT NULL ORDER BY r.updated_at DESC LIMIT 20`, [month]);
  return { month, awards, totals: Object.values(totals).sort((a, b) => b.amount - a.amount || b.badges - a.badges),
    total: awards.filter(a => a.kind !== 'parent_badge').reduce((s, a) => s + a.amount, 0), ratings, comments };
}

module.exports = (app, { db, access }) => {
  const mgr = access.perm('teachers', { manager: true });
  const admin = access.requireAdmin;

  app.get('/api/settings/awards', admin, async (_req, res) => {
    const people = await db.all(`SELECT id, name, role FROM users WHERE active = 1 AND role IN ('admin', 'manager', 'sales') ORDER BY name`);
    res.json({ ...(await A.settings(db)), people });
  });
  app.put('/api/settings/awards', admin, async (req, res) => {
    const before = await A.settings(db);
    const amt = (k, n) => int(req.body[k], { min: 0, max: 1000000, required: true, name: n });
    const v = { spot: amt('spot', 'Spot award ₹'), star_month: amt('star_month', 'Star of the month ₹'), teacher_quarter: amt('teacher_quarter', 'Teacher of the quarter ₹'),
      renewal: amt('renewal', 'Renewal award ₹'), renewal_auto: bool(req.body.renewal_auto), pm_user_id: req.body.pm_user_id ? idParam(req.body.pm_user_id) : null };
    if (v.pm_user_id && !(await db.get(`SELECT 1 AS x FROM users WHERE id = ? AND active = 1 AND role IN ('admin', 'manager', 'sales')`, [v.pm_user_id]))) throw bad('Choose an active team member as Project Manager', { field: 'Project Manager' });
    await db.run(`INSERT INTO app_settings (key, value, updated_by) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [A.KEY, JSON.stringify(v), req.user.id]);
    await audit(db, req.user, 'settings', 0, 'awards', before, v);
    res.json(v);
  });

  // Who can get an award: team logins, and teachers (with or without a login).
  app.get('/api/awards/people', mgr, async (_req, res) => {
    const users = await db.all(`SELECT u.id, u.name, u.role, u.teacher_id FROM users u WHERE u.active = 1 AND u.role IN ('admin', 'manager', 'sales', 'teacher') ORDER BY u.name`);
    const teachers = await db.all(`SELECT t.id, t.name FROM teachers t WHERE t.active = 1 AND NOT EXISTS (SELECT 1 FROM users u WHERE u.teacher_id = t.id AND u.active = 1) ORDER BY t.name`);
    res.json({ people: [...users.map(u => ({ key: `u:${u.id}`, name: u.name, role: u.role })), ...teachers.map(t => ({ key: `t:${t.id}`, name: t.name, role: 'teacher' }))]
      .sort((a, b) => a.name.localeCompare(b.name)), amounts: await A.settings(db) });
  });

  app.get('/api/awards', mgr, async (req, res) => {
    const month = MONTH_RE.test(req.query.month || '') ? req.query.month : thisMonth();
    res.json({ ...(await monthData(db, month)), labels: A.KIND_LABEL, badges: A.BADGES });
  });
  app.get('/api/awards.csv', mgr, async (req, res) => {
    const month = MONTH_RE.test(req.query.month || '') ? req.query.month : thisMonth();
    const d = await monthData(db, month);
    const badge = Object.fromEntries(A.BADGES);
    const lines = [['Date', 'Person', 'Award', 'Amount (₹)', 'Reason', 'Badges', 'From family', 'Given by'].join(',')]
      .concat(d.awards.map(a => [a.created_at.slice(0, 10), a.person, A.KIND_LABEL[a.kind], a.kind === 'parent_badge' ? 0 : a.amount, a.reason,
        (a.badges || '').split(',').filter(Boolean).map(b => (badge[b] || b).replace(/^\S+\s/, '')).join('; '), a.family_name || (a.student_name ? `${a.student_name}'s family` : ''), a.given_by_name].map(csvCell).join(',')));
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="awards-${month}.csv"` }).send('﻿' + lines.join('\n') + '\n');
  });

  app.post('/api/awards', mgr, async (req, res) => {
    const kind = oneOf(req.body.kind, ['spot', 'star_month', 'teacher_quarter'], { required: true, name: 'Award' });
    const who = str(req.body.person, { required: true, max: 20, name: 'Person' });
    const m = /^([ut]):(\d+)$/.exec(who); if (!m) throw bad('Choose who gets it', { field: 'Person' });
    const s = await A.settings(db);
    const amount = req.body.amount === '' || req.body.amount == null ? s[kind] : int(req.body.amount, { min: 0, max: 1000000, name: 'Amount' });
    const reason = str(req.body.reason, { required: true, max: 300, name: 'Reason' });
    let userId = null; let teacherId = null;
    if (m[1] === 'u') {
      const u = await db.get('SELECT id, teacher_id FROM users WHERE id = ? AND active = 1', [Number(m[2])]);
      if (!u) throw notFound('Person'); userId = u.id; teacherId = u.teacher_id || null;
    } else {
      const t = await db.get('SELECT id FROM teachers WHERE id = ?', [Number(m[2])]);
      if (!t) throw notFound('Teacher'); teacherId = t.id; userId = await A.teacherUser(db, t.id);
    }
    if (kind === 'teacher_quarter' && !teacherId) throw bad('Teacher of the quarter goes to a teacher', { field: 'Person' });
    const tell = req.body.notify !== false;
    const r = await db.tx(async t => {
      const a = await t.get(`INSERT INTO awards (kind, user_id, teacher_id, amount, reason, given_by, month) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        [kind, userId, teacherId, amount, reason, req.user.id, thisMonth()]);
      await audit(t, req.user, 'award', a.id, 'given', null, { kind, user_id: userId, teacher_id: teacherId, amount, reason });
      if (tell && userId) await notify(t, [userId], { kind: 'award', title: `🏆 ${A.KIND_LABEL[kind]}${amount ? ` · ₹${amount.toLocaleString('en-IN')}` : ''}`, body: reason, link: '#/today' }, req.user.id);
      return a;
    });
    if (tell) await require('../push').flush(db).catch(() => 0);
    res.status(201).json(r);
  });

  // A parent's appreciation badge → a paid spot award (once).
  app.post('/api/awards/:id/pay', mgr, async (req, res) => {
    const b = await db.get(`SELECT * FROM awards WHERE id = ? AND kind = 'parent_badge'`, [idParam(req.params.id)]);
    if (!b) throw notFound('Parent appreciation');
    const s = await A.settings(db);
    const amount = req.body.amount === '' || req.body.amount == null ? s.spot : int(req.body.amount, { min: 1, max: 1000000, name: 'Amount' });
    const reason = str(req.body.reason, { max: 300, name: 'Reason' }) || `A family thanked you${b.reason ? `: ${b.reason}` : ''}`;
    const uid = b.user_id || await A.teacherUser(db, b.teacher_id);
    let r;
    try {
      r = await db.tx(async t => {
        const a = await t.get(`INSERT INTO awards (kind, user_id, teacher_id, amount, reason, from_award_id, family_id, student_id, given_by, month)
          VALUES ('spot', ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`, [uid, b.teacher_id, amount, reason, b.id, b.family_id, b.student_id, req.user.id, thisMonth()]);
        await audit(t, req.user, 'award', a.id, 'given', null, { kind: 'spot', from_award_id: b.id, amount });
        if (uid) await notify(t, [uid], { kind: 'award', title: `🏆 Spot award · ₹${amount.toLocaleString('en-IN')}`, body: reason, link: '#/today' }, req.user.id);
        return a;
      });
    } catch (e) { if (e.code === '23505') throw bad('This one was already turned into a spot award'); throw e; }
    await require('../push').flush(db).catch(() => 0);
    res.status(201).json(r);
  });

  app.delete('/api/awards/:id', mgr, async (req, res) => {
    const a = await db.get('SELECT * FROM awards WHERE id = ?', [idParam(req.params.id)]);
    if (!a) throw notFound('Award');
    await db.tx(async t => {
      await t.run('DELETE FROM awards WHERE id = ?', [a.id]);
      await audit(t, req.user, 'award', a.id, 'removed', a, null);
    });
    res.json({ ok: true });
  });

  // My awards (anyone signed in): the last 60 days; the 🏆 card shows the ones not yet seen.
  app.get('/api/me/awards', async (req, res) => {
    const rows = await db.all(`SELECT a.id, a.kind, a.amount, a.reason, a.badges, a.created_at, a.seen_at, g.name AS given_by_name
      FROM awards a LEFT JOIN users g ON g.id = a.given_by
      WHERE (a.user_id = @u OR (@t::int IS NOT NULL AND a.teacher_id = @t)) AND a.created_at >= @since ORDER BY a.created_at DESC LIMIT 20`,
    { u: req.user.id, t: req.user.teacher_id || null, since: new Date(Date.now() - 60 * 864e5).toISOString() });
    const badge = Object.fromEntries(A.BADGES);
    res.json(rows.map(a => ({ ...a, label: A.KIND_LABEL[a.kind], badges: (a.badges || '').split(',').filter(Boolean).map(b => badge[b] || b) })));
  });
  app.post('/api/me/awards/seen', async (req, res) => {
    const n = (await db.run(`UPDATE awards SET seen_at = now_iso() WHERE seen_at IS NULL AND (user_id = @u OR (@t::int IS NOT NULL AND teacher_id = @t))`,
      { u: req.user.id, t: req.user.teacher_id || null })).rowCount;
    res.json({ ok: true, n });
  });
};

/** Family: Feedback tab → Thank your teacher and Rate our team. */
module.exports.familyRoutes = (app, db, fam, kidsOf) => {
  async function kidCourse(req) {
    const k = (await kidsOf(db, req.family)).find(x => x.id === idParam(req.params.sid));
    if (!k) throw notFound('Student');
    const e = await db.get(`SELECT e.id, e.teacher_id, e.sales_rep_id, t.name AS teacher FROM enrollments e JOIN teachers t ON t.id = e.teacher_id
      WHERE e.student_id = ? ORDER BY e.id DESC LIMIT 1`, [k.id]);
    return { k, e };
  }
  const first = n => String(n || '').split(' ')[0];

  app.get('/api/family/students/:sid/team', fam, async (req, res) => {
    const { k, e } = await kidCourse(req);
    if (!e) return res.json({ teacher: null, sales: null, pm: null, badges: A.BADGES });
    const s = await A.settings(db);
    const sent = await db.get(`SELECT badges, reason, created_at FROM awards WHERE kind = 'parent_badge' AND family_id = ? AND teacher_id = ? AND month = ?`, [req.family.id, e.teacher_id, thisMonth()]);
    const person = async (id, role) => {
      if (!id) return null;
      const u = await db.get(`SELECT id, name FROM users WHERE id = ? AND active = 1`, [id]);
      if (!u) return null;
      const r = await db.get('SELECT stars, comment FROM team_ratings WHERE family_id = ? AND student_id = ? AND role = ?', [req.family.id, k.id, role]);
      return { id: u.id, name: u.name, stars: r ? r.stars : null, comment: r ? r.comment : null };
    };
    const sales = await person(e.sales_rep_id, 'sales');
    const pm = s.pm_user_id && s.pm_user_id !== e.sales_rep_id ? await person(s.pm_user_id, 'pm') : null;
    res.set('Cache-Control', 'no-store');
    res.json({ teacher: { name: first(e.teacher), full_name: e.teacher, sent: !!sent }, badges: A.BADGES, sales, pm });
  });

  app.post('/api/family/students/:sid/badge', fam, async (req, res) => {
    const { k, e } = await kidCourse(req);
    if (!e) throw bad('There is no course yet');
    const ok = A.BADGES.map(b => b[0]);
    const badges = [...new Set((Array.isArray(req.body.badges) ? req.body.badges : [])).values()].filter(b => ok.includes(b));
    if (!badges.length) throw bad('Pick at least one', { field: 'Badges' });
    const note = str(req.body.note, { max: 300, name: 'Note' }) || null;
    const uid = await A.teacherUser(db, e.teacher_id);
    let a;
    try {
      a = await db.tx(async t => {
        const r = await t.get(`INSERT INTO awards (kind, user_id, teacher_id, amount, reason, badges, family_id, student_id, enrollment_id, month)
          VALUES ('parent_badge', ?, ?, 0, ?, ?, ?, ?, ?, ?) RETURNING id`, [uid, e.teacher_id, note, badges.join(','), req.family.id, k.id, e.id, thisMonth()]);
        const label = Object.fromEntries(A.BADGES);
        if (uid) await notify(t, [uid], { kind: 'award', title: `🏆 ${first(k.first_name || k.student_name)}'s family thanked you`, body: [badges.map(b => label[b]).join(' · '), note].filter(Boolean).join(' — '), link: '#/today' }, null);
        const mgrs = (await t.all(`SELECT id FROM users WHERE active = 1 AND role IN ('admin', 'manager')`)).map(x => x.id);
        await notify(t, mgrs, { kind: 'parent_badge', title: `Parent appreciation for ${e.teacher}`, body: 'You can turn it into a spot award in Manage → Awards.', link: '#/awards' }, null);
        return r;
      });
    } catch (err) { if (err.code === '23505') throw bad('Thank you! You already thanked the teacher this month.'); throw err; }
    await require('../push').flush(db).catch(() => 0);
    res.status(201).json({ ok: true, id: a.id });
  });

  app.post('/api/family/students/:sid/team-rating', fam, async (req, res) => {
    const { k, e } = await kidCourse(req);
    if (!e) throw bad('There is no course yet');
    const s = await A.settings(db);
    const allowed = { sales: e.sales_rep_id, pm: s.pm_user_id && s.pm_user_id !== e.sales_rep_id ? s.pm_user_id : null };
    const list = Array.isArray(req.body.ratings) ? req.body.ratings : [];
    let n = 0;
    for (const r of list) {
      const role = oneOf(r.role, ['sales', 'pm'], { required: true, name: 'Who' });
      if (!allowed[role]) continue;
      const stars = int(r.stars, { min: 1, max: 5, required: true, name: 'Stars' });
      const comment = str(r.comment, { max: 500, name: 'Comment' }) || null;
      await db.run(`INSERT INTO team_ratings (family_id, student_id, user_id, role, stars, comment) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (family_id, student_id, role) DO UPDATE SET user_id = EXCLUDED.user_id, stars = EXCLUDED.stars, comment = EXCLUDED.comment, updated_at = now_iso()`,
      [req.family.id, k.id, allowed[role], role, stars, comment]);
      n++;
    }
    if (!n) throw bad('Choose the stars first', { field: 'Stars' });
    res.json({ ok: true, n });
  });
};
