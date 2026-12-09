'use strict';
// Well-wishers: our happiest families (Students & families → Well-wishers, Admin and Manager). Each has labels for what
// they are ready to do. Teachers can suggest a "happy family" from their class page; the Manager adds or declines.
// "To share": an event from Offers & events (its "Share with well-wishers" choice) or news the team adds; the team goes
// through the families one by one (WhatsApp with the message typed in, or a call) and each contact is kept.
// The app sends nothing itself.
const { audit } = require('../audit');
const { notify } = require('../notify');
const { bad, notFound, forbidden, conflict, str, oneOf, idParam, isValidDateTime, today, addDays, MONTHS } = require('../util');

const KEY = 'ww_labels';
const DEFAULT_LABELS = [
  { key: 'testimonial', name: 'Testimonial', hint: 'A quote, review or short video' },
  { key: 'events', name: 'Real events', hint: 'Will come to in-person events' },
  { key: 'support', name: 'Supports Nalla Malayalam', hint: 'Volunteer, help at events, spread the word' },
  { key: 'refer', name: 'Refers friends', hint: 'Likely to bring new students' },
];
const MAX_LABELS = 12;

async function labels(db) {
  const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [KEY]);
  let v = null; try { v = r && r.value ? JSON.parse(r.value) : null; } catch { v = null; }
  return Array.isArray(v) && v.length ? v : DEFAULT_LABELS;
}
/** Settings → Well-wishers: the label list. Existing keys are kept (so families keep their labels); new ones get a key. */
function readLabels(body, before) {
  const list = Array.isArray(body.labels) ? body.labels : [];
  if (!list.length) throw bad('Keep at least one label');
  if (list.length > MAX_LABELS) throw bad(`Up to ${MAX_LABELS} labels`);
  const used = new Set(); const known = new Set(before.map(l => l.key)); let n = 1;
  const fresh = () => { let k; do { k = `l${n++}`; } while (known.has(k) || used.has(k)); return k; };
  return list.map((l, i) => {
    const name = str(l && l.name, { required: true, max: 40, name: `Label ${i + 1}` });
    const hint = str(l && l.hint, { max: 100, name: `Label ${i + 1} note` }) || '';
    const key = l && known.has(l.key) && !used.has(l.key) ? l.key : fresh();
    used.add(key);
    return { key, name, hint };
  });
}
const splitLabels = s => String(s || '').split(',').filter(Boolean);
function whenText(at) {
  if (!at) return '';
  const [y, m, d] = at.slice(0, 10).split('-').map(Number);
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  let s = `${wd} ${d} ${MONTHS[m - 1]}`;
  if (at.length > 10) { const [h, mi] = at.slice(11, 16).split(':').map(Number); s += ` at ${((h + 11) % 12) + 1}:${String(mi).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; }
  return s;
}
/** The message a new share starts with; the team can change it. Fill-ins: {parent} {child}. */
function defaultMessage(kind, title, eventAt, body) {
  if (kind === 'event') return `Hello {parent}! Nalla Malayalam Language Academy is holding ${title} on ${whenText(eventAt)} (IST), and {child} and your family would be so welcome.${body ? ' ' + body : ''} Shall we keep a place for you?`;
  return `Hello {parent}! We wanted you, one of our dear Nalla Malayalam families, to hear it first: ${title}.${body ? ' ' + body : ''}`;
}
const managers = async t => (await t.all(`SELECT id FROM users WHERE active = 1 AND role IN ('admin', 'manager')`)).map(x => x.id);

/** Families a share goes to: well-wishers (not removed) in its audience. */
const AUDIENCE_SQL = `SELECT w.student_id, w.labels, c.student_name, c.first_name, c.parent_name, c.phone, c.location
  FROM well_wishers w JOIN students s ON s.id = w.student_id JOIN candidates c ON c.id = s.candidate_id
  WHERE s.archived_at IS NULL AND (@aud = 'all' OR (',' || w.labels || ',') LIKE ('%,' || @aud || ',%'))
  ORDER BY lower(c.student_name)`;

async function shareSummaries(db, where = 'sh.closed_at IS NULL') {
  const shares = await db.all(`SELECT sh.*, u.name AS created_by_name FROM ww_shares sh LEFT JOIN users u ON u.id = sh.created_by
    WHERE ${where} ORDER BY sh.closed_at IS NULL DESC, COALESCE(sh.event_at, sh.created_at) DESC LIMIT 40`);
  for (const sh of shares) {
    const people = await db.all(AUDIENCE_SQL, { aud: sh.audience });
    const ids = people.map(p => p.student_id);
    const done = ids.length ? await db.all('SELECT outcome, COUNT(*)::int AS n FROM ww_share_contacts WHERE share_id = ? AND student_id = ANY(?::int[]) GROUP BY outcome', [sh.id, ids]) : [];
    const by = Object.fromEntries(done.map(r => [r.outcome, r.n]));
    sh.total = ids.length; sh.whatsapp = by.WhatsApp || 0; sh.called = by.Called || 0; sh.skipped = by.Skipped || 0;
    sh.left = sh.total - sh.whatsapp - sh.called - sh.skipped;
    sh.passed = !!(sh.event_at && sh.event_at.slice(0, 10) < today());
  }
  return shares;
}

/** Offers & events → "Share with well-wishers": makes or updates the share for an event or news item. */
async function syncOffer(db, user, offer, audience) {
  const sh = await db.get('SELECT * FROM ww_shares WHERE offer_id = ?', [offer.id]);
  if (!audience) {
    if (sh && !(await db.get('SELECT 1 AS x FROM ww_share_contacts WHERE share_id = ?', [sh.id]))) await db.run('DELETE FROM ww_shares WHERE id = ?', [sh.id]);
    return;
  }
  const kind = offer.kind === 'event' ? 'event' : offer.kind === 'news' ? 'news' : 'other';
  if (sh) {
    await db.run('UPDATE ww_shares SET title = ?, event_at = ?, audience = ?, kind = ? WHERE id = ?', [offer.title, offer.event_at || null, audience, kind, sh.id]);
    return;
  }
  const r = await db.get(`INSERT INTO ww_shares (kind, title, message, event_at, audience, offer_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    [kind, offer.title, defaultMessage(kind, offer.title, offer.event_at, offer.body), offer.event_at || null, audience, offer.id, user.id]);
  await audit(db, user, 'ww_share', r.id, 'created', null, { title: offer.title, audience, offer_id: offer.id });
}

async function readAudience(db, v) {
  const a = String(v || '').trim();
  if (!a || a === 'all') return a || '';
  if (!(await labels(db)).some(l => l.key === a)) throw bad('Choose who to share with', { field: 'Share with' });
  return a;
}

module.exports = (app, { db, access }) => {
  const { perm, requireAdmin } = access;
  const mgr = perm('students', { manager: true });
  const mgrEdit = perm('students', { manager: true, level: 'edit' });

  app.get('/api/ww-labels', mgr, async (_req, res) => res.json(await labels(db)));
  app.put('/api/settings/ww-labels', requireAdmin, async (req, res) => {
    const before = await labels(db);
    const next = readLabels(req.body, before);
    await db.run(`INSERT INTO app_settings (key, value, updated_by) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [KEY, JSON.stringify(next), req.user.id]);
    await audit(db, req.user, 'settings', 0, 'ww_labels', before, next);
    res.json(next);
  });

  // The Well-wishers page.
  app.get('/api/well-wishers', mgr, async (_req, res) => {
    const people = await db.all(`SELECT w.student_id, w.labels, w.note, w.added_at, u.name AS added_by_name, c.student_name, c.parent_name, c.location,
        s.photo_consent, s.archived_at,
        (SELECT e.course FROM enrollments e WHERE e.student_id = s.id ORDER BY (e.status = 'Active') DESC, e.id DESC LIMIT 1) AS course,
        (SELECT e.status FROM enrollments e WHERE e.student_id = s.id ORDER BY (e.status = 'Active') DESC, e.id DESC LIMIT 1) AS course_status,
        lc.outcome AS last_outcome, lc.at AS last_at, lc.title AS last_title
      FROM well_wishers w JOIN students s ON s.id = w.student_id JOIN candidates c ON c.id = s.candidate_id LEFT JOIN users u ON u.id = w.added_by
      LEFT JOIN LATERAL (SELECT k.outcome, k.at, sh.title FROM ww_share_contacts k JOIN ww_shares sh ON sh.id = k.share_id
        WHERE k.student_id = w.student_id AND k.outcome <> 'Skipped' ORDER BY k.at DESC LIMIT 1) lc ON TRUE
      WHERE s.archived_at IS NULL ORDER BY lower(c.student_name)`);
    const suggestions = await db.all(`SELECT g.id, g.student_id, g.note, g.created_at, c.student_name, t.name AS teacher_name,
        (SELECT e.course FROM enrollments e WHERE e.student_id = g.student_id ORDER BY (e.status = 'Active') DESC, e.id DESC LIMIT 1) AS course
      FROM well_wisher_suggestions g JOIN students s ON s.id = g.student_id JOIN candidates c ON c.id = s.candidate_id LEFT JOIN teachers t ON t.id = g.teacher_id
      WHERE g.status = 'Waiting' ORDER BY g.created_at`);
    res.json({ labels: await labels(db), people: people.map(p => ({ ...p, labels: splitLabels(p.labels), photo_consent: p.photo_consent === 1 ? true : p.photo_consent === 0 ? false : null })),
      suggestions, shares: await shareSummaries(db), closed: await shareSummaries(db, `sh.closed_at IS NOT NULL AND sh.closed_at > '${new Date(Date.now() - 60 * 864e5).toISOString()}'`) });
  });

  // One family: their record and what was shared with them.
  app.get('/api/students/:id/well-wisher', mgr, async (req, res) => {
    const id = idParam(req.params.id);
    const s = await db.get('SELECT s.id, s.photo_consent FROM students s WHERE s.id = ?', [id]);
    if (!s) throw notFound('Student');
    const w = await db.get('SELECT w.*, u.name AS added_by_name FROM well_wishers w LEFT JOIN users u ON u.id = w.added_by WHERE w.student_id = ?', [id]);
    const history = await db.all(`SELECT k.outcome, k.note, k.at, sh.title, u.name AS by_name FROM ww_share_contacts k JOIN ww_shares sh ON sh.id = k.share_id
      LEFT JOIN users u ON u.id = k.by_user WHERE k.student_id = ? ORDER BY k.at DESC LIMIT 20`, [id]);
    const waiting = await db.get(`SELECT g.id, g.note, t.name AS teacher_name FROM well_wisher_suggestions g LEFT JOIN teachers t ON t.id = g.teacher_id
      WHERE g.student_id = ? AND g.status = 'Waiting'`, [id]);
    res.json({ well_wisher: w ? { ...w, labels: splitLabels(w.labels) } : null, labels: await labels(db), history, suggestion: waiting || null,
      photo_consent: s.photo_consent === 1 ? true : s.photo_consent === 0 ? false : null });
  });
  app.put('/api/students/:id/well-wisher', mgrEdit, async (req, res) => {
    const id = idParam(req.params.id);
    if (!(await db.get('SELECT 1 AS x FROM students WHERE id = ? AND archived_at IS NULL', [id]))) throw notFound('Student');
    const keys = new Set((await labels(db)).map(l => l.key));
    const picked = [...new Set([].concat(req.body.labels || []).map(String))].filter(k => keys.has(k));
    const note = str(req.body.note, { max: 500, name: 'Why' }) || null;
    const before = await db.get('SELECT labels, note FROM well_wishers WHERE student_id = ?', [id]);
    await db.tx(async t => {
      await t.run(`INSERT INTO well_wishers (student_id, labels, note, added_by) VALUES (?, ?, ?, ?)
        ON CONFLICT (student_id) DO UPDATE SET labels = EXCLUDED.labels, note = EXCLUDED.note, updated_at = now_iso()`, [id, picked.join(','), note, req.user.id]);
      // Adding the family settles a teacher's waiting suggestion.
      if (!before) {
        const g = await t.get(`UPDATE well_wisher_suggestions SET status = 'Added', decided_by = ?, decided_at = now_iso() WHERE student_id = ? AND status = 'Waiting' RETURNING by_user`, [req.user.id, id]);
        if (g && g.by_user) await thankTeacher(t, g.by_user, id, req.user.id);
      }
      await audit(t, req.user, 'student', id, before ? 'well_wisher_changed' : 'well_wisher_added', before, { labels: picked, note });
    });
    res.json({ ok: true, labels: picked });
  });
  app.delete('/api/students/:id/well-wisher', mgrEdit, async (req, res) => {
    const id = idParam(req.params.id);
    const before = await db.get('SELECT labels, note FROM well_wishers WHERE student_id = ?', [id]);
    if (!before) throw notFound('Well-wisher');
    await db.run('DELETE FROM well_wishers WHERE student_id = ?', [id]);
    await audit(db, req.user, 'student', id, 'well_wisher_removed', before, null);
    res.json({ ok: true });
  });

  async function thankTeacher(t, userId, studentId, actorId) {
    const c = await t.get('SELECT c.student_name FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.id = ?', [studentId]);
    await notify(t, [userId], { kind: 'ww_suggest_decided', title: `Thank you: ${c ? c.student_name : 'the'}'s family is now a Nalla Malayalam well-wisher`, body: 'Thanks for telling us about them.', link: '#/today' }, actorId);
  }

  // Teacher: "♥ Happy family" on the class page, for their own students.
  app.post('/api/students/:id/happy-family', perm('classes', { alsoRoles: ['teacher'] }), async (req, res) => {
    if (req.user.access_role !== 'teacher' || !req.user.teacher_id) throw forbidden('For teachers');
    const id = idParam(req.params.id);
    const mine = await db.get(`SELECT c.student_name FROM students s JOIN candidates c ON c.id = s.candidate_id
      WHERE s.id = ? AND s.archived_at IS NULL AND EXISTS (SELECT 1 FROM enrollments e WHERE e.student_id = s.id AND e.teacher_id = ?)`, [id, req.user.teacher_id]);
    if (!mine) throw notFound('Student');
    const note = str(req.body.note, { required: true, max: 500, name: 'What makes you say so' });
    if (await db.get('SELECT 1 AS x FROM well_wishers WHERE student_id = ?', [id])) throw conflict('This family is already a well-wisher. Thank you!');
    if (await db.get(`SELECT 1 AS x FROM well_wisher_suggestions WHERE student_id = ? AND status = 'Waiting'`, [id])) throw conflict('Already sent to the Manager');
    await db.tx(async t => {
      const r = await t.get('INSERT INTO well_wisher_suggestions (student_id, teacher_id, by_user, note) VALUES (?, ?, ?, ?) RETURNING id', [id, req.user.teacher_id, req.user.id, note]);
      await notify(t, await managers(t), { kind: 'ww_suggest', title: `${req.user.name}: ${mine.student_name}'s family is very happy`, body: note, link: '#/well-wishers' }, req.user.id);
      await audit(t, req.user, 'student', id, 'happy_family_suggested', null, { suggestion: r.id, note });
    });
    res.status(201).json({ ok: true });
  });
  // Manager: Not now on a teacher's suggestion (Add goes through PUT /well-wisher with the labels).
  app.post('/api/ww-suggestions/:id/decline', mgrEdit, async (req, res) => {
    const id = idParam(req.params.id);
    const r = await db.run(`UPDATE well_wisher_suggestions SET status = 'Declined', decided_by = ?, decided_at = now_iso() WHERE id = ? AND status = 'Waiting'`, [req.user.id, id]);
    if (!r.rowCount) throw notFound('Suggestion');
    await audit(db, req.user, 'ww_suggestion', id, 'declined', null, null);
    res.json({ ok: true });
  });

  // Things to share.
  async function readShare(b) {
    const kind = oneOf(b.kind || 'news', ['event', 'news', 'other'], { name: 'Kind' });
    const title = str(b.title, { required: true, max: 120, name: 'What to share' });
    const event_at = str(b.event_at, { max: 16, name: 'Date and time' }) || null;
    if (kind === 'event' && !event_at) throw bad('An event needs its date and time', { field: 'Date and time' });
    if (event_at && !isValidDateTime(event_at)) throw bad('Date and time is not valid', { field: 'Date and time' });
    const audience = (await readAudience(db, b.audience)) || 'all';
    const message = str(b.message, { max: 1500, name: 'Message' }) || defaultMessage(kind, title, event_at, '');
    return { kind, title, event_at, audience, message };
  }
  app.post('/api/ww-shares', mgrEdit, async (req, res) => {
    const v = await readShare(req.body);
    const r = await db.get(`INSERT INTO ww_shares (kind, title, message, event_at, audience, created_by) VALUES (@kind, @title, @message, @event_at, @audience, @by) RETURNING *`, { ...v, by: req.user.id });
    await audit(db, req.user, 'ww_share', r.id, 'created', null, v);
    res.status(201).json(r);
  });
  app.put('/api/ww-shares/:id', mgrEdit, async (req, res) => {
    const id = idParam(req.params.id);
    const before = await db.get('SELECT * FROM ww_shares WHERE id = ?', [id]);
    if (!before) throw notFound('Share');
    if (req.body.close !== undefined) {
      const close = !!req.body.close;
      await db.run('UPDATE ww_shares SET closed_at = ?, closed_by = ? WHERE id = ?', [close ? new Date().toISOString() : null, close ? req.user.id : null, id]);
      await audit(db, req.user, 'ww_share', id, close ? 'closed' : 'reopened', null, null);
      return res.json({ ok: true });
    }
    const v = await readShare({ ...before, ...req.body });
    await db.run('UPDATE ww_shares SET kind=@kind, title=@title, message=@message, event_at=@event_at, audience=@audience WHERE id=@id', { ...v, id });
    await audit(db, req.user, 'ww_share', id, 'updated', before, v);
    res.json({ ok: true });
  });
  app.get('/api/ww-shares/:id', mgr, async (req, res) => {
    const id = idParam(req.params.id);
    const sh = await db.get('SELECT * FROM ww_shares WHERE id = ?', [id]);
    if (!sh) throw notFound('Share');
    const people = await db.all(AUDIENCE_SQL, { aud: sh.audience });
    const done = new Map((await db.all(`SELECT k.student_id, k.outcome, k.note, k.at, u.name AS by_name FROM ww_share_contacts k LEFT JOIN users u ON u.id = k.by_user WHERE k.share_id = ?`, [id])).map(r => [r.student_id, r]));
    res.json({ ...sh, people: people.map(p => ({ student_id: p.student_id, name: p.student_name, parent: p.parent_name || '', phone: p.phone, location: p.location,
      fill: { parent: String(p.parent_name || '').split(' ')[0] || 'there', child: p.first_name || String(p.student_name || '').split(' ')[0] }, contact: done.get(p.student_id) || null })) });
  });
  app.post('/api/ww-shares/:id/contact', mgrEdit, async (req, res) => {
    const id = idParam(req.params.id);
    const sid = idParam(req.body.student_id);
    const outcome = oneOf(req.body.outcome, ['WhatsApp', 'Called', 'Skipped', 'undo'], { required: true, name: 'Outcome' });
    if (!(await db.get('SELECT 1 AS x FROM ww_shares WHERE id = ?', [id]))) throw notFound('Share');
    if (!(await db.get('SELECT 1 AS x FROM well_wishers WHERE student_id = ?', [sid]))) throw notFound('Well-wisher');
    if (outcome === 'undo') { await db.run('DELETE FROM ww_share_contacts WHERE share_id = ? AND student_id = ?', [id, sid]); return res.json({ ok: true }); }
    const note = str(req.body.note, { max: 300, name: 'Note' }) || null;
    await db.run(`INSERT INTO ww_share_contacts (share_id, student_id, outcome, note, by_user) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (share_id, student_id) DO UPDATE SET outcome = EXCLUDED.outcome, note = COALESCE(EXCLUDED.note, ww_share_contacts.note), by_user = EXCLUDED.by_user, at = now_iso()`,
      [id, sid, outcome, note, req.user.id]);
    res.json({ ok: true });
  });
};

/** For Today (Admin and Manager): shares still to finish, and teachers' happy-family suggestions. */
module.exports.todayCards = async (db) => {
  const out = [];
  const td = today();
  for (const sh of await shareSummaries(db)) {
    if (!sh.total || sh.left <= 0 || sh.passed) continue;
    const reached = sh.total - sh.left;
    const soon = sh.event_at && sh.event_at.slice(0, 10) <= addDays(td, 3);
    out.push({ bucket: soon ? 'overdue' : 'today', kind: 'ww', label: 'Share with well-wishers', at: sh.event_at || undefined,
      title: sh.title, sub: `${sh.left} of ${sh.total} still to reach${reached ? ` · ${reached} done` : ''} · WhatsApp or call`,
      action: { type: 'ww_share', id: sh.id, label: reached ? 'Continue' : 'Start', primary: true } });
  }
  const sug = await db.all(`SELECT g.id, g.student_id, g.note, c.student_name, t.name AS teacher_name,
      (SELECT e.course FROM enrollments e WHERE e.student_id = g.student_id ORDER BY (e.status = 'Active') DESC, e.id DESC LIMIT 1) AS course
    FROM well_wisher_suggestions g JOIN students s ON s.id = g.student_id JOIN candidates c ON c.id = s.candidate_id LEFT JOIN teachers t ON t.id = g.teacher_id
    WHERE g.status = 'Waiting' AND s.archived_at IS NULL ORDER BY g.created_at`);
  for (const g of sug) out.push({ bucket: 'today', kind: 'ww', label: 'Happy family', title: `${g.student_name}${g.course ? ' · ' + g.course : ''}`,
    sub: `${g.teacher_name || 'Teacher'}: “${g.note}”`, action: { type: 'ww_suggest', id: g.id, student: g.student_id, name: g.student_name, note: g.note, teacher: g.teacher_name } });
  return out;
};
module.exports.syncOffer = syncOffer;
module.exports.readAudience = readAudience;
module.exports.labels = labels;
