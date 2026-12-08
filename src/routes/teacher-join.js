'use strict';
// Teacher registration (Manage → Teachers → Add teacher): the Manager adds a teacher with a name and WhatsApp number and
// sends a link with a one-time code. The teacher opens /teacher-join, types their WhatsApp number and the code, and fills
// in five short steps (about you, what you teach, hours, for our website, documents and login). Each step is saved as
// they go; the code keeps working for 7 days until they finish. On finishing they wait in Pipeline (their login works
// once the Manager taps Start teaching); a teacher who is already teaching can sign in straight away.
// Also: the ID proof (Manager and Admin only), website approval, and the public list for the website's teachers panel.
const crypto = require('crypto');
const { linkToken, familyCode } = require('../demo-context');
const { audit } = require('../audit');
const { HttpError, bad, notFound, conflict, str, oneOf, bool, idParam, isValidDate, baseUrl, isEmail, normPhone } = require('../util');
const { hashPassword } = require('../auth');
const { notify } = require('../notify');
const tz = require('../tz');
const H = require('../teacher-hours');
const { canon, masked } = require('./family');

const COOKIE = 'nm_treg';
const CODE_DAYS = 7;
const MAX_TRIES = 5;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SECURE = process.env.NODE_ENV === 'production' || !!process.env.NETLIFY || !!process.env.AWS_LAMBDA_FUNCTION_NAME;
const hash = t => crypto.createHash('sha256').update(t).digest('hex');
const plusDays = n => new Date(Date.now() + n * 864e5).toISOString();
const newCode = () => familyCode(Array.from(crypto.randomBytes(8), b => ALPHABET[b % ALPHABET.length]).join(''));

const LEVELS = ['Starter', 'Reader', 'Writer', 'Malayalam Master'];
const AGES = ['4–7', '8–12', '13–17', 'Adults'];
const LANGUAGES = ['English', 'Hindi', 'Tamil', 'Arabic', 'Kannada'];
const EXPERIENCE = ['New to teaching', 'Under 2 years', '2–5 years', '5–10 years', 'Over 10 years'];
const PER_DAY = ['1–3 classes a day', '4–6 classes a day', '7–9 classes a day', '10 or more a day'];
const SPECIALITIES = ['Phonics & reading', 'Writing', 'Story-telling', 'Songs & rhymes', 'Conversation', 'Grammar', 'Exam preparation', 'Little learners', 'Adult learners'];
const WEB_FIELDS = ['display_name', 'name_ml', 'web_bio', 'specialities', 'motto_ml', 'favourite_work', 'show_on_website'];
const BLOBS = ['photo', 'web_photo', 'id_proof'];
const STEP_NO = { about: 1, teach: 2, hours: 3, website: 4 }; // steps saved so far, to carry on where they stopped

const listOf = (v, allowed, name) => {
  const a = [...new Set((Array.isArray(v) ? v : String(v || '').split(',')).map(x => String(x).trim()).filter(Boolean))];
  const badOne = a.find(x => !allowed.includes(x));
  if (badOne) throw bad(`${name}: “${badOne}” is not one of the choices`, { field: name });
  return a.join(',') || null;
};
const opt = (v, list, name) => (v ? oneOf(v, list, { name }) : null);

/** The checked values for one part of a teacher's profile (registration steps and My profile). */
function sectionValues(section, b) {
  if (section === 'personal') {
    const v = {
      name: str(b.name, { required: true, max: 100, name: 'Name' }),
      dob: str(b.dob, { max: 10, name: 'Date of birth' }) || null,
      location: str(b.location, { max: 80, name: 'City, country' }) || null,
      time_zone: b.time_zone ? (tz.isZone(b.time_zone) ? b.time_zone : null) : null,
      address: str(b.address, { max: 300, name: 'Postal address' }) || null,
      qualifications: str(b.qualifications, { max: 200, name: 'Qualifications' }) || null,
    };
    if (v.dob && (!isValidDate(v.dob) || v.dob > '2010-01-01' || v.dob < '1930-01-01')) throw bad('Date of birth is not valid', { field: 'Date of birth' });
    return v;
  }
  if (section === 'about') return { experience: opt(b.experience, EXPERIENCE, 'Teaching experience'), about: str(b.about, { max: 400, name: 'About you' }) || null };
  if (section === 'teach') {
    const v = {
      levels: listOf(b.levels, LEVELS, 'Levels'), ages: listOf(b.ages, AGES, 'Ages'), languages: listOf(b.languages, LANGUAGES, 'Languages'),
      supports_1to1: bool(b.supports_1to1) ? 1 : 0, supports_3to1: bool(b.supports_3to1) ? 1 : 0,
      classes_per_day: opt(b.classes_per_day, PER_DAY, 'Classes a day'),
    };
    if (!v.supports_1to1 && !v.supports_3to1) v.supports_1to1 = 1;
    return v;
  }
  if (section === 'website') return {
    display_name: str(b.display_name, { max: 60, name: 'Display name' }) || null,
    name_ml: str(b.name_ml, { max: 60, name: 'Name in Malayalam' }) || null,
    web_bio: str(b.web_bio, { max: 600, name: 'Website bio' }) || null,
    specialities: listOf(b.specialities, SPECIALITIES, 'Specialities'),
    motto_ml: str(b.motto_ml, { max: 200, name: 'A line in Malayalam' }) || null,
    favourite_work: str(b.favourite_work, { max: 120, name: 'Favourite book or poem' }) || null,
    show_on_website: bool(b.show_on_website) ? 1 : 0,
  };
  throw bad('Unknown part of the profile');
}

/** A new code for a teacher (older unused codes stop working) and the WhatsApp message. */
async function makeLink(t, req, teacher) {
  const digits = normPhone(teacher.phone);
  if (digits.length < 7) throw bad('Add the teacher’s WhatsApp number first', { field: 'WhatsApp number' });
  const code = newCode();
  const now = new Date().toISOString();
  await t.run(`UPDATE teacher_codes SET expires_at = ? WHERE teacher_id = ? AND used_at IS NULL AND expires_at > ?`, [now, teacher.id, now]);
  await t.run('INSERT INTO teacher_codes (teacher_id, code_hash, expires_at, created_by) VALUES (?, ?, ?, ?)', [teacher.id, hash(code), plusDays(CODE_DAYS), req.user.id]);
  await audit(t, req.user, 'teacher', teacher.id, 'registration_link_sent', null, { valid_days: CODE_DAYS });
  const url = `${baseUrl(req)}/teacher-join`;
  const pretty = code.replace(/(.{4})(?=.)/g, '$1 ');
  const first = String(teacher.name).split(' ')[0];
  const message = `Namaskaram ${first}! 🙏 Welcome to Nalla Malayalam Language Academy.\n\nPlease complete your teacher registration here:\n${url}?code=${code}\n\nYour code: ${pretty} (valid for ${CODE_DAYS} days)\n\nIt takes about 10 minutes: your photo, a few lines about you, what you teach, your hours, and your login.\nQuestions? WhatsApp +91 96452 09001`;
  return { code, pretty, url: `${url}?code=${code}`, phone: teacher.phone, message, expires_days: CODE_DAYS };
}

function readImage(b, { pdf = false, max = 2 } = {}) {
  const mime = oneOf(b.mime, ['image/jpeg', 'image/png', 'image/webp', ...(pdf ? ['application/pdf'] : [])], { required: true, name: 'File type' });
  const buf = Buffer.from(String(b.data || ''), 'base64');
  if (!buf.length || buf.length > max * 1024 * 1024) throw bad(`Choose a file under ${max} MB`);
  const ok = mime === 'image/jpeg' ? buf[0] === 0xFF && buf[1] === 0xD8
    : mime === 'image/png' ? buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47]))
      : mime === 'application/pdf' ? buf.subarray(0, 5).toString('latin1') === '%PDF-'
        : buf.subarray(0, 4).toString('latin1') === 'RIFF';
  if (!ok) throw bad('That file could not be read. Use a JPG, PNG' + (pdf ? ' or PDF.' : '.'));
  return { mime, buf };
}

/** What the teacher sees and edits (never the files themselves). */
async function teacherView(db, id) {
  const t = await db.get('SELECT * FROM teachers WHERE id = ?', [id]);
  if (!t) return null;
  const out = { ...t, has_photo: !!t.photo_mime, has_web_photo: !!t.web_photo_mime, has_id_proof: !!t.id_proof_mime };
  for (const k of [...BLOBS, 'photo_mime', 'web_photo_mime', 'id_proof_mime', 'notes', 'monthly_salary', 'checked', 'can_teach', 'website_approved']) delete out[k];
  out.hours = await db.all('SELECT weekday, start_time, end_time FROM teacher_hours WHERE teacher_id = ? ORDER BY weekday, start_time', [id]);
  out.has_login = !!(await db.get('SELECT 1 AS x FROM users WHERE teacher_id = ?', [id]));
  return out;
}

module.exports = (app, { db, access }) => {
  const { perm } = access;
  const mgr = perm('teachers', { manager: true });

  // Quick add: name and WhatsApp number (the teacher fills in the rest). Starts in Pipeline.
  app.post('/api/teachers/quick', perm('teachers'), async (req, res) => {
    const b = req.body;
    const t = {
      name: str(b.name, { required: true, max: 100, name: 'Name' }),
      phone: str(b.phone, { required: true, max: 30, name: 'WhatsApp number' }),
      email: str(b.email, { max: 200, name: 'Email' }) || null,
      employment_type: oneOf(b.employment_type || 'Freelance', ['Regular', 'Freelance'], { name: 'Employment' }),
    };
    if (normPhone(t.phone).length < 7) throw bad('Enter the WhatsApp number with the country code', { field: 'WhatsApp number' });
    if (t.email && !isEmail(t.email)) throw bad('Enter a valid email', { field: 'Email' });
    const out = await db.tx(async tx => {
      const r = await tx.get(`INSERT INTO teachers (name, phone, email, employment_type, supports_1to1, supports_3to1, active, pipeline, checked)
        VALUES (@name, @phone, @email, @employment_type, 1, 0, 0, 1, 'Not checked yet') RETURNING *`, t);
      await audit(tx, req.user, 'teacher', r.id, 'created', null, { ...t, pipeline: 1, quick: true });
      return { id: r.id, name: r.name, link: bool(b.send_link) ? await makeLink(tx, req, r) : null };
    });
    res.status(201).json(out);
  });

  // Send (or send again) the registration link: a new code; older unused codes stop working.
  app.post('/api/teachers/:id/registration-link', perm('teachers'), async (req, res) => {
    const id = idParam(req.params.id);
    const t = await db.get('SELECT id, name, phone, registered_at FROM teachers WHERE id = ?', [id]);
    if (!t) throw notFound('Teacher');
    res.json(await db.tx(tx => makeLink(tx, req, t)));
  });

  // The ID proof: Manager and Admin only.
  app.get('/api/teachers/:id/id-proof', mgr, async (req, res) => {
    const t = await db.get('SELECT id_proof, id_proof_mime, id_proof_name FROM teachers WHERE id = ?', [idParam(req.params.id)]);
    if (!t || !t.id_proof) throw notFound('ID proof');
    res.set({ 'Content-Type': t.id_proof_mime, 'Cache-Control': 'private, no-store',
      'Content-Disposition': `inline; filename="${String(t.id_proof_name || 'id-proof').replace(/[^\w.\- ]/g, '_')}"` }).send(t.id_proof);
  });
  app.get('/api/teachers/:id/web-photo', perm('teachers'), async (req, res) => {
    const t = await db.get('SELECT web_photo, web_photo_mime FROM teachers WHERE id = ?', [idParam(req.params.id)]);
    if (!t || !t.web_photo) throw notFound('Photo');
    res.set({ 'Content-Type': t.web_photo_mime, 'Cache-Control': 'private, max-age=300' }).send(t.web_photo);
  });
  // Approve for the website (only shows when the teacher said yes too).
  app.put('/api/teachers/:id/website', mgr, async (req, res) => {
    const id = idParam(req.params.id);
    const before = await db.get('SELECT website_approved FROM teachers WHERE id = ?', [id]);
    if (!before) throw notFound('Teacher');
    const v = bool(req.body.website_approved) ? 1 : 0;
    await db.tx(async tx => {
      await tx.run('UPDATE teachers SET website_approved = ?, updated_at = now_iso() WHERE id = ?', [v, id]);
      await audit(tx, req.user, 'teacher', id, v ? 'website_approved' : 'website_unapproved', before, { website_approved: v });
    });
    res.json({ website_approved: v });
  });
};

/** Public: the registration pages (the teacher's registration cookie is the key) and the website's teachers panel. */
module.exports.publicRoutes = (app, { db }) => {
  async function current(req) {
    const tok = req.cookies && req.cookies[COOKIE];
    if (!tok) return null;
    return db.get(`SELECT * FROM teacher_codes WHERE session_hash = ? AND used_at IS NULL AND expires_at > ?`, [hash(tok), new Date().toISOString()]);
  }
  const reg = async (req, _res, next) => {
    try { req.treg = await current(req); if (!req.treg) throw new HttpError(401, 'Your registration link has expired. Ask us on WhatsApp for a new code: +91 96452 09001'); next(); } catch (e) { next(e); }
  };

  // What the link page shows before signing in: the number with only its country code, and where the teacher stands.
  app.get('/api/teacher-join/link', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const code = String(req.query.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
    const c = code ? await db.get(`SELECT tc.*, t.phone, t.name, t.registered_at FROM teacher_codes tc JOIN teachers t ON t.id = tc.teacher_id WHERE tc.code_hash = ?`, [hash(code)]) : null;
    if (!c) return res.json({ state: 'unknown' });
    const first = String(c.name || '').split(' ')[0];
    if (c.used_at || c.registered_at) return res.json({ state: 'finished', name: first });
    if (c.expires_at < new Date().toISOString() || c.tries >= MAX_TRIES) return res.json({ state: 'expired', name: first });
    const mine = await current(req);
    if (mine && mine.id === c.id) return res.json({ state: 'signed_in', name: first, steps_done: c.steps_done || 0 });
    res.json({ state: 'ok', name: first, number: masked(c.phone) });
  });

  app.post('/api/teacher-join/start', async (req, res) => {
    const code = String(req.body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
    const last4 = req.body.last4 !== undefined ? String(req.body.last4).replace(/\D/g, '') : null;
    if (last4 !== null && last4.length !== 4) throw bad('Type the last 4 digits of your WhatsApp number', { field: 'Last 4 digits' });
    const phone = last4 !== null ? null : str(req.body.phone, { required: true, name: 'WhatsApp number', max: 30 });
    const key = `treg|${req.ip}`;
    const fails = await db.get(`SELECT count FROM login_failures WHERE key = ? AND first_at > now() - interval '15 minutes'`, [key]);
    if (fails && fails.count >= 10) throw new HttpError(429, 'Too many tries. Please wait 15 minutes, or ask us on WhatsApp for a new code.');
    const c = code ? await db.get(`SELECT tc.*, t.phone FROM teacher_codes tc JOIN teachers t ON t.id = tc.teacher_id WHERE tc.code_hash = ?`, [hash(code)]) : null;
    const fail = async msg => {
      await db.run(`INSERT INTO login_failures (key) VALUES (?) ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN login_failures.first_at > now() - interval '15 minutes' THEN login_failures.count + 1 ELSE 1 END,
        first_at = CASE WHEN login_failures.first_at > now() - interval '15 minutes' THEN login_failures.first_at ELSE now() END`, [key]);
      if (c) await db.run('UPDATE teacher_codes SET tries = tries + 1 WHERE id = ?', [c.id]);
      throw bad(msg);
    };
    // The same link again on this phone: carry on.
    const mine = await current(req);
    if (c && mine && mine.id === c.id) return res.json({ ok: true, already: true });
    if (c && c.used_at) await fail('This registration is already finished. Sign in at the app, or ask us on WhatsApp.');
    if (!c || c.expires_at < new Date().toISOString() || c.tries >= MAX_TRIES) await fail('This code has expired or is not right. Ask us on WhatsApp for a new one: +91 96452 09001');
    if (last4 !== null ? !canon(c.phone).endsWith(last4) : canon(phone) !== canon(c.phone)) {
      await fail(last4 !== null ? "Those aren't the last 4 digits of your WhatsApp number. Please check and try again."
        : 'That WhatsApp number does not match this code. Type the number we message you on, with the country code.');
    }
    // Opening it on a new phone moves the registration there (the other phone is signed out of it).
    const token = linkToken(crypto.randomBytes(32).toString('base64url'));
    await db.run('UPDATE teacher_codes SET session_hash = ?, opened_at = COALESCE(opened_at, ?), tries = 0 WHERE id = ?', [hash(token), new Date().toISOString(), c.id]);
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: SECURE, maxAge: Math.max(0, Date.parse(c.expires_at) - Date.now()), path: '/' });
    res.json({ ok: true });
  });

  app.get('/api/teacher-join/me', reg, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ teacher: await teacherView(db, req.treg.teacher_id), expires_at: req.treg.expires_at, steps_done: req.treg.steps_done || 0,
      choices: { levels: LEVELS, ages: AGES, languages: LANGUAGES, experience: EXPERIENCE, per_day: PER_DAY, specialities: SPECIALITIES, zones: tz.ZONES.map(z => z[0]), periods: H.PERIODS, regular_min_hours: H.REGULAR_MIN / 60 } });
  });

  // Save one step (each step can be saved again).
  app.put('/api/teacher-join/step/:step', reg, async (req, res) => {
    const step = oneOf(req.params.step, ['about', 'teach', 'hours', 'website'], { required: true, name: 'Step' });
    const b = req.body; const id = req.treg.teacher_id;
    const t = await db.get('SELECT id, employment_type FROM teachers WHERE id = ?', [id]);
    const v = step === 'hours' ? null : step === 'about' ? { ...sectionValues('personal', b), ...sectionValues('about', b) } : sectionValues(step, b);
    await db.tx(async tx => {
      if (step === 'hours') {
        const hours = H.tidy(b.hours || []);
        H.checkRegular(hours, t.employment_type);
        await tx.run('DELETE FROM teacher_slots WHERE teacher_id = ?', [id]);
        await tx.run('DELETE FROM teacher_hours WHERE teacher_id = ?', [id]);
        for (const h of hours) await tx.run('INSERT INTO teacher_hours (teacher_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)', [id, h.weekday, h.start_time, h.end_time]);
      } else {
        const sets = Object.keys(v).map(k => `${k} = @${k}`).join(', ');
        await tx.run(`UPDATE teachers SET ${sets}, updated_at = now_iso() WHERE id = @id`, { ...v, id });
      }
      await tx.run('UPDATE teacher_codes SET steps_done = GREATEST(COALESCE(steps_done, 0), ?) WHERE id = ?', [STEP_NO[step], req.treg.id]);
      await audit(tx, null, 'teacher', id, `registration_${step}`, null, step === 'hours' ? { hours: (b.hours || []).length } : v);
    });
    res.json({ ok: true, teacher: await teacherView(db, id) });
  });

  // Photos and the ID proof.
  app.put('/api/teacher-join/file/:kind', reg, async (req, res) => {
    const kind = oneOf(req.params.kind, ['photo', 'web_photo', 'id_proof'], { required: true, name: 'File' });
    const id = req.treg.teacher_id;
    if (req.body.remove) {
      await db.run(`UPDATE teachers SET ${kind} = NULL, ${kind}_mime = NULL${kind === 'id_proof' ? ', id_proof_name = NULL' : ''} WHERE id = ?`, [id]);
      return res.json({ ok: true, has: false });
    }
    const f = readImage(req.body, { pdf: kind === 'id_proof', max: kind === 'photo' ? 2 : 4 });
    await db.tx(async tx => {
      if (kind === 'id_proof') await tx.run('UPDATE teachers SET id_proof = ?, id_proof_mime = ?, id_proof_name = ?, updated_at = now_iso() WHERE id = ?', [f.buf, f.mime, str(req.body.name, { max: 120 }) || 'id-proof', id]);
      else await tx.run(`UPDATE teachers SET ${kind} = ?, ${kind}_mime = ?, updated_at = now_iso() WHERE id = ?`, [f.buf, f.mime, id]);
      await audit(tx, null, 'teacher', id, `registration_${kind}`, null, { size: f.buf.length, type: f.mime });
    });
    res.json({ ok: true, has: true });
  });
  app.get('/api/teacher-join/photo/:kind', reg, async (req, res) => {
    const kind = oneOf(req.params.kind, ['photo', 'web_photo'], { required: true, name: 'Photo' });
    const t = await db.get(`SELECT ${kind} AS d, ${kind}_mime AS m FROM teachers WHERE id = ?`, [req.treg.teacher_id]);
    if (!t || !t.d) throw notFound('Photo');
    res.set({ 'Content-Type': t.m, 'Cache-Control': 'private, no-store' }).send(t.d);
  });

  // Finish: the login (unless they have one), terms, an optional suggestion. Pipeline until the Manager starts them.
  app.post('/api/teacher-join/finish', reg, async (req, res) => {
    const b = req.body; const id = req.treg.teacher_id;
    const t = await db.get('SELECT * FROM teachers WHERE id = ?', [id]);
    if (!bool(b.terms)) throw bad('Please agree to the teacher terms and the child-safety rules', { field: 'Terms' });
    const hours = await db.all('SELECT weekday, start_time, end_time FROM teacher_hours WHERE teacher_id = ?', [id]);
    H.checkRegular(hours, t.employment_type);
    const hasLogin = await db.get('SELECT id FROM users WHERE teacher_id = ?', [id]);
    let email = null; let pw = null;
    if (!hasLogin) {
      email = str(b.email, { required: true, max: 200, name: 'Email' });
      if (!isEmail(email)) throw bad('Enter a valid email', { field: 'Email' });
      if (String(b.password || '') !== String(b.password2 || '')) throw bad('The two passwords are not the same', { field: 'Password' });
      if (String(b.password || '').length < 10) throw bad('Choose a password of at least 10 characters', { field: 'Password' });
      pw = hashPassword(String(b.password));
      if (await db.get('SELECT 1 AS x FROM users WHERE lower(email) = lower(?)', [email])) throw conflict('This email already has a login. Use another email, or ask us on WhatsApp.', { field: 'Email' });
    }
    const suggestion = str(b.suggestion, { max: 1000, name: 'Suggestion' });
    await db.tx(async tx => {
      const r = await tx.run('UPDATE teacher_codes SET used_at = ? WHERE id = ? AND used_at IS NULL', [new Date().toISOString(), req.treg.id]);
      if (!r.rowCount) throw bad('This registration is already finished.');
      await tx.run(`UPDATE teachers SET registered_at = now_iso(), terms_at = now_iso(), parents_consent = ?, email = COALESCE(?, email),
        pipeline = CASE WHEN active = 1 THEN 0 ELSE 1 END, checked = CASE WHEN active = 1 THEN checked ELSE COALESCE(checked, 'Not checked yet') END, updated_at = now_iso() WHERE id = ?`,
      [bool(b.parents_consent) ? 1 : 0, email, id]);
      if (!hasLogin) {
        const u = await tx.get('INSERT INTO users (name, email, password_hash, role, teacher_id) VALUES (?, ?, ?, ?, ?) RETURNING id', [t.name, email, pw, 'teacher', id]);
        await audit(tx, null, 'user', u.id, 'created', null, { name: t.name, email, role: 'teacher', teacher_id: id, via: 'teacher registration' });
      }
      if (suggestion) await tx.run(`INSERT INTO teacher_suggestions (teacher_id, body, source) VALUES (?, ?, 'registration')`, [id, suggestion]);
      await audit(tx, null, 'teacher', id, 'registered', null, { login: !hasLogin });
      const mgrs = (await tx.all(`SELECT id FROM users WHERE active = 1 AND role IN ('admin', 'manager')`)).map(x => x.id);
      await notify(tx, mgrs, { kind: 'teacher_registered', title: `${t.name} finished registering`, body: t.active ? 'Already teaching: their login works now.' : 'In Pipeline: review the details, then Start teaching.', link: '#/teachers?tab=pipeline' }, null);
    });
    res.clearCookie(COOKIE, { path: '/' });
    res.json({ ok: true, active: !!t.active });
  });

  // The teachers panel on nallamalayalam.in: teaching teachers who said yes and whom the Manager approved.
  const cors = (req, res) => {
    const o = req.get('Origin');
    if (o && /^https:\/\/(www\.)?nallamalayalam\.in$/.test(o)) res.set({ 'Access-Control-Allow-Origin': o, Vary: 'Origin' });
  };
  const WEB_SQL = `FROM teachers WHERE active = 1 AND pipeline = 0 AND show_on_website = 1 AND website_approved = 1`;
  app.get('/api/public/teachers', async (req, res) => {
    cors(req, res);
    const rows = await db.all(`SELECT id, name, display_name, name_ml, web_bio, about, specialities, motto_ml, favourite_work, levels, languages,
      (web_photo_mime IS NOT NULL OR photo_mime IS NOT NULL) AS has_photo ${WEB_SQL} ORDER BY name`);
    res.set('Cache-Control', 'public, max-age=600');
    res.json(rows.map(r => ({
      id: r.id, name: r.display_name || r.name, name_ml: r.name_ml, bio: r.web_bio || r.about, motto_ml: r.motto_ml, favourite_work: r.favourite_work,
      specialities: (r.specialities || '').split(',').filter(Boolean), levels: (r.levels || '').split(',').filter(Boolean), languages: (r.languages || '').split(',').filter(Boolean),
      photo: r.has_photo ? `${baseUrl(req)}/api/public/teachers/${r.id}/photo` : null,
    })));
  });
  app.get('/api/public/teachers/:id/photo', async (req, res) => {
    cors(req, res);
    const t = await db.get(`SELECT COALESCE(web_photo, photo) AS d, COALESCE(web_photo_mime, photo_mime) AS m ${WEB_SQL} AND id = ?`, [idParam(req.params.id)]);
    if (!t || !t.d) throw notFound('Photo');
    res.set({ 'Content-Type': t.m, 'Cache-Control': 'public, max-age=3600' }).send(t.d);
  });
};
module.exports.WEB_FIELDS = WEB_FIELDS;
module.exports.sectionValues = sectionValues;
module.exports.readImage = readImage;
module.exports.CHOICES = { levels: LEVELS, ages: AGES, languages: LANGUAGES, experience: EXPERIENCE, per_day: PER_DAY, specialities: SPECIALITIES };
module.exports.BLOBS = BLOBS;
module.exports.COOKIE = COOKIE;
