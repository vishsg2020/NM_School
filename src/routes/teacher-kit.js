'use strict';
// Teacher kit and onboarding.
// Teachers (Me → Teacher kit, unless the Admin hides it): the whiteboard, the Academy's Meet background and logo, and
// learning aids by level; they can suggest an aid, which the Manager approves.
// Manager and Admin (Teachers → Teacher kit): the aids, the background and logo, the onboarding checklist steps, and the
// gap between a teacher's classes; the Admin alone switches the kit on or off for teachers. Each teacher in Pipeline has
// a checklist: some steps tick themselves (registration, ID proof, setup check), the rest are ticked with who and when.
const { audit } = require('../audit');
const { HttpError, bad, notFound, forbidden, str, oneOf, bool, idParam } = require('../util');
const { notify } = require('../notify');
const kit = require('../teacher-kit');
const { readImage, CHOICES } = require('./teacher-join');

const AID_COLS = `a.id, a.title, a.description, a.levels, a.lessons, a.url, a.file_mime, a.file_name, a.status, a.note, a.created_at, a.updated_at,
  a.suggested_by, t.name AS suggested_by_name`;
const aidView = r => ({ ...r, has_file: !!r.file_mime, levels: String(r.levels || '').split(',').filter(Boolean) });
const managers = async t => (await t.all(`SELECT id FROM users WHERE active = 1 AND role IN ('admin', 'manager')`)).map(x => x.id);

/** The values of an aid (a link or a file is needed when it is new). */
function aidValues(b, { isNew }) {
  const v = {
    title: str(b.title, { required: true, max: 120, name: 'Title' }),
    description: str(b.description, { max: 300, name: 'What it is' }) || null,
    levels: (Array.isArray(b.levels) ? b.levels : String(b.levels || '').split(',')).map(x => String(x).trim()).filter(Boolean),
    lessons: str(b.lessons, { max: 60, name: 'Lessons' }) || null,
    url: str(b.url, { max: 500, name: 'Link' }) || null,
  };
  for (const l of v.levels) if (!CHOICES.levels.includes(l)) throw bad(`Unknown level: ${l}`, { field: 'Levels' });
  v.levels = v.levels.join(',');
  if (v.url && !/^https:\/\/\S+$/.test(v.url)) throw bad('The link should start with https://', { field: 'Link' });
  const file = b.file && b.file.data ? { ...readImage(b.file, { pdf: true, max: 4 }), name: str(b.file.name, { max: 120 }) || 'aid' } : null;
  if (isNew && !v.url && !file) throw bad('Add a link or a file', { field: 'Link' });
  return { v, file };
}

module.exports = (app, { db, access }) => {
  const { requireAdmin: admin } = access;
  const mgr = access.perm('teachers', { manager: true });
  const signedIn = (req, _res, next) => (req.user ? next() : next(new HttpError(401, 'Please sign in')));
  const isMgr = u => u.role === 'manager';
  /** Teachers see the kit only when the Admin has it switched on; the Manager and Admin always can. */
  const kitReader = async (req, _res, next) => {
    try {
      if (!req.user) throw new HttpError(401, 'Please sign in');
      if (isMgr(req.user)) return next();
      if (!req.user.teacher_id) throw forbidden('For teachers');
      if (!(await kit.settings(db)).kit_for_teachers) throw forbidden('The Teacher kit is switched off');
      next();
    } catch (e) { next(e); }
  };

  // ---- Settings (gap between classes, kit for teachers, checklist steps) ----
  app.get('/api/settings/teachers', signedIn, async (req, res) => {
    const s = await kit.settings(db);
    if (!isMgr(req.user)) return res.json({ kit_for_teachers: s.kit_for_teachers, class_gap_min: s.class_gap_min });
    res.json({ ...s, groups: kit.GROUPS, auto: kit.AUTO, all_steps: kit.allSteps(s) });
  });
  app.put('/api/settings/teachers', admin, async (req, res) => {
    const before = await kit.settings(db);
    const s = kit.readSettings(req.body, before);
    await db.run(`INSERT INTO app_settings (key, value, updated_by) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [kit.KEY, JSON.stringify(s), req.user.id]);
    await audit(db, req.user, 'settings', 0, 'teachers', before, s);
    res.json({ ...s, groups: kit.GROUPS, auto: kit.AUTO, all_steps: kit.allSteps(s) });
  });

  // ---- Onboarding checklist ----
  async function checklist(t) {
    const s = await kit.settings(db);
    const ticks = Object.fromEntries((await db.all(`SELECT k.step_id, k.done_at, u.name AS done_by FROM teacher_onboarding_ticks k LEFT JOIN users u ON u.id = k.done_by
      WHERE k.teacher_id = ?`, [t.id])).map(x => [x.step_id, x]));
    const sc = await db.get(`SELECT checked_at FROM setup_checks WHERE teacher_id = ? AND result IN ('pass', 'tips') ORDER BY id DESC LIMIT 1`, [t.id]);
    const auto = { registered: t.registered_at, id_proof: t.id_proof_mime ? (t.updated_at || true) : null, setup_check: sc && sc.checked_at };
    const steps = kit.allSteps(s).map(x => (x.auto
      ? { ...x, done: !!auto[x.id], done_at: typeof auto[x.id] === 'string' ? auto[x.id] : null }
      : { ...x, done: !!ticks[x.id], done_at: ticks[x.id] && ticks[x.id].done_at, done_by: ticks[x.id] && ticks[x.id].done_by }));
    return { teacher_id: t.id, name: t.name, pipeline: !!t.pipeline, steps, done: steps.filter(x => x.done).length, total: steps.length };
  }
  const teacherRow = id => db.get('SELECT id, name, pipeline, registered_at, id_proof_mime, updated_at FROM teachers WHERE id = ?', [id]);

  app.get('/api/teacher-onboarding', mgr, async (_req, res) => {
    const ts = await db.all('SELECT id, name, pipeline, registered_at, id_proof_mime, updated_at FROM teachers WHERE pipeline = 1 ORDER BY name');
    const out = {};
    for (const t of ts) { const c = await checklist(t); out[t.id] = { done: c.done, total: c.total }; }
    res.json(out);
  });
  app.get('/api/teachers/:id/onboarding', mgr, async (req, res) => {
    const t = await teacherRow(idParam(req.params.id)); if (!t) throw notFound('Teacher');
    res.json(await checklist(t));
  });
  app.put('/api/teachers/:id/onboarding/:step', mgr, async (req, res) => {
    const t = await teacherRow(idParam(req.params.id)); if (!t) throw notFound('Teacher');
    const s = await kit.settings(db);
    const step = s.steps.find(x => x.id === req.params.step);
    if (!step) throw bad(kit.AUTO.some(a => a.id === req.params.step) ? 'This step ticks itself from the teacher\'s record' : 'Unknown step');
    const done = bool(req.body.done);
    await db.tx(async tx => {
      if (done) await tx.run(`INSERT INTO teacher_onboarding_ticks (teacher_id, step_id, done_by) VALUES (?, ?, ?) ON CONFLICT (teacher_id, step_id) DO NOTHING`, [t.id, step.id, req.user.id]);
      else await tx.run('DELETE FROM teacher_onboarding_ticks WHERE teacher_id = ? AND step_id = ?', [t.id, step.id]);
      await audit(tx, req.user, 'teacher', t.id, done ? 'onboarding_ticked' : 'onboarding_unticked', null, { step: step.label });
    });
    res.json(await checklist(t));
  });

  // ---- The kit ----
  app.get('/api/kit', kitReader, async (req, res) => {
    const s = await kit.settings(db);
    const mine = !isMgr(req.user) && req.user.teacher_id;
    const aids = await db.all(`SELECT ${AID_COLS} FROM learning_aids a LEFT JOIN teachers t ON t.id = a.suggested_by
      WHERE ${isMgr(req.user) && req.query.all ? `a.status IN ('Active', 'Suggested')` : `a.status = 'Active'${mine ? ' OR (a.suggested_by = ? AND a.status IN (\'Suggested\', \'Declined\'))' : ''}`}
      ORDER BY a.status DESC, a.title`, mine ? [mine] : []);
    const files = Object.fromEntries((await db.all('SELECT kind, updated_at FROM kit_files')).map(f => [f.kind, f.updated_at]));
    res.set('Cache-Control', 'no-store');
    res.json({ enabled: s.kit_for_teachers, aids: aids.map(aidView), levels: CHOICES.levels, files });
  });
  // The Meet background and logo: the Academy's own when replaced, otherwise the built-in ones.
  app.get('/api/kit/file/:kind', kitReader, async (req, res) => {
    const kind = oneOf(req.params.kind, ['background', 'logo'], { required: true, name: 'File' });
    const f = await db.get('SELECT file, file_mime FROM kit_files WHERE kind = ?', [kind]);
    const name = kind === 'background' ? 'Nalla-Malayalam-Meet-background' : 'Nalla-Malayalam-logo';
    const ext = f ? (f.file_mime === 'image/jpeg' ? 'jpg' : f.file_mime === 'image/webp' ? 'webp' : 'png') : kind === 'background' ? 'jpg' : 'png';
    if (req.query.download) res.set('Content-Disposition', `attachment; filename="${name}.${ext}"`);
    res.set('Cache-Control', 'private, no-store');
    if (f) return res.set('Content-Type', f.file_mime).send(f.file);
    res.redirect(302, kind === 'background' ? '/img/kit-meet-background.jpg' : '/img/logo-green.png'); // the built-in ones (static files)
  });
  app.put('/api/kit/file/:kind', mgr, async (req, res) => {
    const kind = oneOf(req.params.kind, ['background', 'logo'], { required: true, name: 'File' });
    if (req.body.reset) { await db.run('DELETE FROM kit_files WHERE kind = ?', [kind]); return res.json({ ok: true }); }
    const f = readImage(req.body, { max: 4 });
    await db.run(`INSERT INTO kit_files (kind, file, file_mime, updated_by) VALUES (?, ?, ?, ?)
      ON CONFLICT (kind) DO UPDATE SET file = EXCLUDED.file, file_mime = EXCLUDED.file_mime, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [kind, f.buf, f.mime, req.user.id]);
    await audit(db, req.user, 'settings', 0, `kit_${kind}`, null, { size: f.buf.length });
    res.json({ ok: true });
  });
  app.get('/api/kit/aids/:id/file', kitReader, async (req, res) => {
    const a = await db.get('SELECT file, file_mime, file_name, status, suggested_by FROM learning_aids WHERE id = ?', [idParam(req.params.id)]);
    const own = a && a.suggested_by && a.suggested_by === req.user.teacher_id;
    if (!a || !a.file || (!isMgr(req.user) && a.status !== 'Active' && !own)) throw notFound('File');
    res.set({ 'Content-Type': a.file_mime, 'Cache-Control': 'private, no-store', 'Content-Disposition': `inline; filename="${String(a.file_name || 'aid').replace(/[^\w.-]+/g, '-')}"` }).send(a.file);
  });

  // A teacher suggests an aid; the Manager approves it (it then shows for everyone) or declines it with a note.
  app.post('/api/kit/aids/suggest', kitReader, async (req, res) => {
    if (!req.user.teacher_id) throw forbidden('For teachers');
    const { v, file } = aidValues(req.body, { isNew: true });
    const r = await db.tx(async tx => {
      const row = await tx.get(`INSERT INTO learning_aids (title, description, levels, lessons, url, file, file_mime, file_name, status, suggested_by, created_by)
        VALUES (@title, @description, @levels, @lessons, @url, @file, @file_mime, @file_name, 'Suggested', @t, @u) RETURNING id`,
      { ...v, file: file && file.buf, file_mime: file && file.mime, file_name: file && file.name, t: req.user.teacher_id, u: req.user.id });
      await notify(tx, await managers(tx), { kind: 'kit_aid', title: `${req.user.name} suggested a learning aid`, body: v.title, link: '#/teachers?tab=kit' }, req.user.id);
      await audit(tx, req.user, 'learning_aid', row.id, 'suggested', null, v);
      return row;
    });
    res.status(201).json(r);
  });
  app.post('/api/kit/aids', mgr, async (req, res) => {
    const { v, file } = aidValues(req.body, { isNew: true });
    const r = await db.get(`INSERT INTO learning_aids (title, description, levels, lessons, url, file, file_mime, file_name, created_by)
      VALUES (@title, @description, @levels, @lessons, @url, @file, @file_mime, @file_name, @u) RETURNING id`,
    { ...v, file: file && file.buf, file_mime: file && file.mime, file_name: file && file.name, u: req.user.id });
    await audit(db, req.user, 'learning_aid', r.id, 'created', null, v);
    res.status(201).json(r);
  });
  // Edit, approve (Active), decline (needs a note) or remove (Archived).
  app.put('/api/kit/aids/:id', mgr, async (req, res) => {
    const a = await db.get('SELECT * FROM learning_aids WHERE id = ?', [idParam(req.params.id)]);
    if (!a) throw notFound('Learning aid');
    const status = req.body.status ? oneOf(req.body.status, ['Active', 'Declined', 'Archived'], { name: 'Status' }) : a.status;
    const note = str(req.body.note, { max: 300, name: 'Note' }) || null;
    if (status === 'Declined' && !note) throw bad('Add a note for the teacher to say why', { field: 'Note' });
    const edit = req.body.title !== undefined;
    const { v, file } = edit ? aidValues({ url: a.url, ...req.body }, { isNew: false }) : { v: null, file: null };
    await db.tx(async tx => {
      if (edit) await tx.run(`UPDATE learning_aids SET title = @title, description = @description, levels = @levels, lessons = @lessons, url = @url,
          ${file ? 'file = @file, file_mime = @file_mime, file_name = @file_name,' : ''} updated_at = now_iso() WHERE id = @id`,
      { ...v, file: file && file.buf, file_mime: file && file.mime, file_name: file && file.name, id: a.id });
      await tx.run('UPDATE learning_aids SET status = ?, note = ?, updated_at = now_iso() WHERE id = ?', [status, status === 'Declined' ? note : a.note, a.id]);
      await audit(tx, req.user, 'learning_aid', a.id, edit ? 'edited' : status.toLowerCase(), { status: a.status }, { status, ...(v || {}) });
      if (a.status === 'Suggested' && status !== 'Suggested' && a.suggested_by) {
        const u = await tx.get('SELECT id FROM users WHERE teacher_id = ? AND active = 1', [a.suggested_by]);
        if (u) await notify(tx, [u.id], { kind: 'kit_aid', title: status === 'Active' ? `Your learning aid is in the Teacher kit: ${a.title}` : `Not added to the Teacher kit: ${a.title}`, body: status === 'Declined' ? note : null, link: '#/kit' }, req.user.id);
      }
    });
    res.json({ ok: true });
  });
};
