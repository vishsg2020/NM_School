'use strict';
// My profile (teachers): personal details save at once; the photo, About and experience, what they teach and the website
// card go to the Manager or Admin as a change to approve (one waiting change per part). A new ID proof saves at once
// (only the Manager and Admin can open it). The Manager sees a Profile change card on Today and approves or declines
// (a note is needed to decline); the teacher is told either way. Phone and sign-in email stay with the Manager.
const { audit } = require('../audit');
const { HttpError, bad, notFound, forbidden, str, oneOf, bool, idParam } = require('../util');
const { notify } = require('../notify');
const tz = require('../tz');
const { sectionValues, readImage, CHOICES } = require('./teacher-join');

const SECTIONS = { about: ['experience', 'about'], teach: ['levels', 'ages', 'languages', 'supports_1to1', 'supports_3to1', 'classes_per_day'],
  website: ['display_name', 'name_ml', 'web_bio', 'specialities', 'motto_ml', 'favourite_work', 'show_on_website'] };
const PERSONAL = ['name', 'dob', 'location', 'time_zone', 'address', 'qualifications'];
const PART = { about: 'About you', teach: 'What you teach', website: 'Website card', photo: 'Photo', web_photo: 'Website photo' };
const LABEL = { experience: 'Experience', about: 'About', levels: 'Levels', ages: 'Ages', languages: 'Languages', supports_1to1: '1:1 classes',
  supports_3to1: 'Groups of 3', classes_per_day: 'Classes a day', display_name: 'Display name', name_ml: 'Name in Malayalam', web_bio: 'Website bio',
  specialities: 'Specialities', motto_ml: 'Line in Malayalam', favourite_work: 'Favourite book or poem', show_on_website: 'Show on website' };
const BOOL = new Set(['supports_1to1', 'supports_3to1', 'show_on_website']);
const shown = (k, v) => (BOOL.has(k) ? (Number(v) ? 'Yes' : 'No') : v == null || v === '' ? '—' : String(v).split(',').join(', '));
const same = (a, b) => String(a ?? '') === String(b ?? '');
const json = s => { try { return JSON.parse(s || '{}'); } catch { return {}; } };

const teacherOnly = (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, 'Please sign in'));
  if (req.user.access_role !== 'teacher' || !req.user.teacher_id) return next(forbidden('For teachers'));
  next();
};
const managers = async t => (await t.all(`SELECT id FROM users WHERE active = 1 AND role IN ('admin', 'manager')`)).map(x => x.id);

/** A request as the screens show it: the part, and each change as label / now / new. */
function view(r) {
  const ch = json(r.changes); const bf = json(r.before);
  return { id: r.id, teacher_id: r.teacher_id, teacher_name: r.teacher_name, section: r.section, part: PART[r.section], status: r.status, note: r.note,
    created_at: r.created_at, decided_at: r.decided_at, has_file: !!r.file_mime, changes: ch,
    rows: Object.keys(ch).map(k => ({ field: k, label: LABEL[k] || k, before: shown(k, bf[k]), after: shown(k, ch[k]) })) };
}

module.exports = (app, { db, access }) => {
  const mgr = access.perm('teachers', { manager: true });
  const COLS = 'r.id, r.teacher_id, r.section, r.changes, r.before, r.file_mime, r.status, r.note, r.created_at, r.decided_at, t.name AS teacher_name';

  // ---- The teacher ----
  app.get('/api/my/profile', teacherOnly, async (req, res) => {
    const id = req.user.teacher_id;
    const t = await db.get(`SELECT id, name, phone, employment_type, active, pipeline, website_approved, photo_mime IS NOT NULL AS has_photo,
        web_photo_mime IS NOT NULL AS has_web_photo, id_proof_mime IS NOT NULL AS has_id_proof, ${[...PERSONAL.filter(k => k !== 'name'), ...Object.values(SECTIONS).flat()].join(', ')}
      FROM teachers WHERE id = ?`, [id]);
    if (!t) throw notFound('Teacher');
    const reqs = await db.all(`SELECT ${COLS} FROM teacher_profile_requests r JOIN teachers t ON t.id = r.teacher_id
      WHERE r.teacher_id = ? AND (r.status = 'Waiting' OR r.decided_at > ?) ORDER BY r.created_at DESC`, [id, new Date(Date.now() - 14 * 864e5).toISOString()]);
    res.set('Cache-Control', 'no-store');
    res.json({ teacher: { ...t, has_photo: !!t.has_photo, has_web_photo: !!t.has_web_photo, has_id_proof: !!t.has_id_proof }, email: req.user.email,
      requests: reqs.map(view), choices: { ...CHOICES, zones: tz.ZONES.map(z => z[0]) } });
  });

  // Personal details: saved at once.
  app.put('/api/my/profile/personal', teacherOnly, async (req, res) => {
    const id = req.user.teacher_id;
    const v = sectionValues('personal', req.body);
    const before = await db.get(`SELECT ${PERSONAL.join(', ')} FROM teachers WHERE id = ?`, [id]);
    const changed = PERSONAL.filter(k => !same(before[k], v[k]));
    if (!changed.length) return res.json({ ok: true, changed: [] });
    await db.tx(async tx => {
      await tx.run(`UPDATE teachers SET ${PERSONAL.map(k => `${k} = @${k}`).join(', ')}, updated_at = now_iso() WHERE id = @id`, { ...v, id });
      if (v.name !== before.name) await tx.run('UPDATE users SET name = ? WHERE teacher_id = ?', [v.name, id]);
      await audit(tx, req.user, 'teacher', id, 'profile_personal', Object.fromEntries(changed.map(k => [k, before[k]])), Object.fromEntries(changed.map(k => [k, v[k]])));
    });
    res.json({ ok: true, changed });
  });

  /** Save a change to approve (a newer one for the same part replaces the waiting one) and tell the Managers. */
  async function ask(req, section, { changes = null, before = null, file = null }) {
    const id = req.user.teacher_id;
    return db.tx(async tx => {
      await tx.run(`UPDATE teacher_profile_requests SET status = 'Withdrawn', decided_at = now_iso() WHERE teacher_id = ? AND section = ? AND status = 'Waiting'`, [id, section]);
      const r = await tx.get(`INSERT INTO teacher_profile_requests (teacher_id, section, changes, before, file, file_mime, asked_by) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        [id, section, changes && JSON.stringify(changes), before && JSON.stringify(before), file ? file.buf : null, file ? file.mime : null, req.user.id]);
      const what = changes ? Object.keys(changes).map(k => (LABEL[k] || k).toLowerCase()).join(', ') : 'new photo';
      await notify(tx, await managers(tx), { kind: 'profile_request', title: `${req.user.name} changed their profile: ${PART[section]}`, body: what, link: '#/today' }, req.user.id);
      await audit(tx, req.user, 'teacher', id, `profile_${section}_asked`, null, changes || { size: file.buf.length });
      return r;
    });
  }

  // About you, What you teach, Website card: only the fields that differ go to the Manager.
  app.post('/api/my/profile/requests', teacherOnly, async (req, res) => {
    const section = oneOf(req.body.section, Object.keys(SECTIONS), { required: true, name: 'Part' });
    const v = sectionValues(section, req.body);
    const cur = await db.get(`SELECT ${SECTIONS[section].join(', ')} FROM teachers WHERE id = ?`, [req.user.teacher_id]);
    const keys = SECTIONS[section].filter(k => !same(cur[k], v[k]));
    if (!keys.length) throw bad('Nothing has changed');
    const r = await ask(req, section, { changes: Object.fromEntries(keys.map(k => [k, v[k]])), before: Object.fromEntries(keys.map(k => [k, cur[k]])) });
    res.status(201).json(r);
  });

  // A new photo or website photo (to approve), or a new ID proof (saved at once; the teacher can't open it again).
  app.put('/api/my/profile/file/:kind', teacherOnly, async (req, res) => {
    const kind = oneOf(req.params.kind, ['photo', 'web_photo', 'id_proof'], { required: true, name: 'File' });
    const f = readImage(req.body, { pdf: kind === 'id_proof', max: kind === 'photo' ? 2 : 4 });
    if (kind !== 'id_proof') return res.status(201).json(await ask(req, kind, { file: f }));
    const id = req.user.teacher_id;
    await db.tx(async tx => {
      await tx.run('UPDATE teachers SET id_proof = ?, id_proof_mime = ?, id_proof_name = ?, updated_at = now_iso() WHERE id = ?', [f.buf, f.mime, str(req.body.name, { max: 120 }) || 'id-proof', id]);
      await audit(tx, req.user, 'teacher', id, 'profile_id_proof', null, { size: f.buf.length, type: f.mime });
      await notify(tx, await managers(tx), { kind: 'profile_request', title: `${req.user.name} uploaded a new ID proof`, body: 'Teachers page → their record', link: '#/teachers' }, req.user.id);
    });
    res.json({ ok: true });
  });

  app.delete('/api/my/profile/requests/:id', teacherOnly, async (req, res) => {
    const r = await db.run(`UPDATE teacher_profile_requests SET status = 'Withdrawn', decided_at = now_iso() WHERE id = ? AND teacher_id = ? AND status = 'Waiting'`,
      [idParam(req.params.id), req.user.teacher_id]);
    if (!r.rowCount) throw notFound('Change');
    res.json({ ok: true });
  });

  // Photos the teacher may see: their own current ones, and a new one they sent.
  app.get('/api/my/profile/photo/:kind', teacherOnly, async (req, res) => {
    const kind = oneOf(req.params.kind, ['photo', 'web_photo'], { required: true, name: 'Photo' });
    const t = await db.get(`SELECT ${kind} AS d, ${kind}_mime AS m FROM teachers WHERE id = ?`, [req.user.teacher_id]);
    if (!t || !t.d) throw notFound('Photo');
    res.set({ 'Content-Type': t.m, 'Cache-Control': 'private, no-store' }).send(t.d);
  });
  app.get('/api/my/profile/requests/:id/file', teacherOnly, async (req, res) => {
    const r = await db.get('SELECT file, file_mime FROM teacher_profile_requests WHERE id = ? AND teacher_id = ?', [idParam(req.params.id), req.user.teacher_id]);
    if (!r || !r.file) throw notFound('Photo');
    res.set({ 'Content-Type': r.file_mime, 'Cache-Control': 'private, no-store' }).send(r.file);
  });

  // ---- The Manager and Admin ----
  app.get('/api/profile-requests', mgr, async (_req, res) => {
    const rows = await db.all(`SELECT ${COLS} FROM teacher_profile_requests r JOIN teachers t ON t.id = r.teacher_id WHERE r.status = 'Waiting' ORDER BY r.created_at`);
    res.json(rows.map(view));
  });
  app.get('/api/profile-requests/:id', mgr, async (req, res) => {
    const r = await db.get(`SELECT ${COLS}, t.photo_mime IS NOT NULL AS has_photo, t.web_photo_mime IS NOT NULL AS has_web_photo
      FROM teacher_profile_requests r JOIN teachers t ON t.id = r.teacher_id WHERE r.id = ?`, [idParam(req.params.id)]);
    if (!r) throw notFound('Change');
    res.json({ ...view(r), has_current: !!(r.section === 'web_photo' ? r.has_web_photo : r.has_photo) });
  });
  app.get('/api/profile-requests/:id/file', mgr, async (req, res) => {
    const r = await db.get('SELECT file, file_mime FROM teacher_profile_requests WHERE id = ?', [idParam(req.params.id)]);
    if (!r || !r.file) throw notFound('Photo');
    res.set({ 'Content-Type': r.file_mime, 'Cache-Control': 'private, no-store' }).send(r.file);
  });
  app.post('/api/profile-requests/:id/decide', mgr, async (req, res) => {
    const r = await db.get(`SELECT r.*, t.name AS teacher_name FROM teacher_profile_requests r JOIN teachers t ON t.id = r.teacher_id WHERE r.id = ?`, [idParam(req.params.id)]);
    if (!r) throw notFound('Change');
    if (r.status !== 'Waiting') throw bad(`This change is already ${r.status.toLowerCase()}`);
    const approve = bool(req.body.approve);
    const note = str(req.body.note, { max: 300, name: 'Note' }) || null;
    if (!approve && !note) throw bad('Add a note for the teacher to say why', { field: 'Note' });
    await db.tx(async tx => {
      if (approve && (r.section === 'photo' || r.section === 'web_photo')) {
        await tx.run(`UPDATE teachers SET ${r.section} = ?, ${r.section}_mime = ?, updated_at = now_iso() WHERE id = ?`, [r.file, r.file_mime, r.teacher_id]);
      } else if (approve) {
        const ch = json(r.changes); const keys = Object.keys(ch).filter(k => SECTIONS[r.section].includes(k));
        if (keys.length) await tx.run(`UPDATE teachers SET ${keys.map(k => `${k} = @${k}`).join(', ')}, updated_at = now_iso() WHERE id = @id`, { ...ch, id: r.teacher_id });
      }
      await tx.run(`UPDATE teacher_profile_requests SET status = ?, note = ?, decided_by = ?, decided_at = now_iso(), file = NULL WHERE id = ?`,
        [approve ? 'Approved' : 'Declined', note, req.user.id, r.id]);
      await audit(tx, req.user, 'teacher', r.teacher_id, `profile_${r.section}_${approve ? 'approved' : 'declined'}`, approve ? json(r.before) : null, approve ? (json(r.changes) || null) : { note });
      const u = await tx.get('SELECT id FROM users WHERE teacher_id = ? AND active = 1', [r.teacher_id]);
      if (u) await notify(tx, [u.id], { kind: 'profile_request_decided', title: `${approve ? 'Approved' : 'Not approved'}: your ${PART[r.section].toLowerCase()} change`, body: note, link: '#/my-profile' }, req.user.id);
    });
    res.json({ ok: true });
  });
};
module.exports.PART = PART;
