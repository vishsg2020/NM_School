'use strict';
// Family login: one login per family, found by the parent's WhatsApp number. No password: the team sends a link that
// carries a one-time code; the family types their WhatsApp number to use it and stays signed in on that phone.
// After admission the family fills in the registration form (most of it already filled from admission) and can edit it
// later; every edit goes to the student's history. They see their children's classes, fees, teacher's notes, and can
// rate the day's class.
const crypto = require('crypto');
const { linkToken, familyCode } = require('../demo-context');
const { audit, history } = require('../audit');
const { HttpError, bad, notFound, str, oneOf, bool, idParam, int, normPhone, isValidDate, today, baseUrl, isEmail } = require('../util');
const tz = require('../tz');
const FB = require('./feedback');
const { ensureShareToken } = require('../share-token');

const COOKIE = 'nm_family';
const SESSION_DAYS = 60;
const CODE_DAYS = 7;
const MAX_TRIES = 5;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
const ML_HOME = ['Speaks well', 'Speaks a little', "Understands, doesn't speak", 'None'];
const GENDERS = ['Male', 'Female', 'Prefer not to say'];
const RELATIONSHIPS = ['Mother', 'Father', 'Guardian', 'Other'];
const CHANNELS = ['whatsapp', 'email', 'call'];
const SECURE = process.env.NODE_ENV === 'production' || !!process.env.NETLIFY || !!process.env.AWS_LAMBDA_FUNCTION_NAME;
const hash = t => crypto.createHash('sha256').update(t).digest('hex');
const tail = p => normPhone(p).slice(-9); // only to narrow the search; the match itself is on the full number
/** The full number with country code: an Indian number saved without +91 (or with a leading 0) gets 91. Different
 *  countries never match, even when the last digits are the same. */
function canon(p) {
  let d = String(p || '').replace(/\D/g, '').replace(/^00/, '');
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length === 10) d = '91' + d;
  return d;
}
const same = (a, b) => canon(a) === canon(b);
async function findFamily(db, phoneNorm, lock = '') {
  const rows = await db.all(`SELECT * FROM families WHERE right(phone_norm, 9) = ? ${lock}`, [tail(phoneNorm)]);
  return rows.find(f => same(f.phone_norm, phoneNorm)) || null;
}
const MAX_PHONES = 3;        // signed-in phones per family; the oldest is signed out when a 4th signs in
const PHONE_LINK_DAYS = 2;   // a link made in the family app for another phone
// Country calling codes, longest first, to show "+971 •• ••• ••••" without the rest of the number.
const CC = ['971', '968', '974', '973', '965', '966', '353', '880', '977', '234', '254', '212', '852', '886', '351', '358',
  '91', '65', '60', '44', '49', '64', '61', '33', '31', '41', '27', '94', '92', '86', '81', '82', '39', '34', '46', '47', '45', '48', '43', '32', '30', '90', '20', '62', '63', '66', '84', '1', '7'];
/** The number with only its country code showing: '+971 •• ••• ••••'. Never shows the last digits. */
function masked(phone) {
  const d = canon(phone);
  const cc = CC.find(c => d.startsWith(c) && d.length - c.length >= 6) || '';
  const n = d.length - cc.length; const groups = [];
  for (let left = n; left > 0;) { const g = groups.length === 0 ? Math.min(4, left) : Math.min(3, left); groups.unshift('•'.repeat(g)); left -= g; }
  return `${cc ? '+' + cc + ' ' : ''}${groups.join(' ')}`;
}
/** A short name for the phone from its browser, for "Signed in on…". */
function deviceOf(req) {
  const ua = String(req.headers['user-agent'] || '');
  return /iPhone/i.test(ua) ? 'iPhone' : /iPad/i.test(ua) ? 'iPad' : /Android/i.test(ua) ? 'Android phone' : /Mac OS|Windows|Linux/i.test(ua) ? 'Computer' : 'Phone';
}
const newCode = () => familyCode(Array.from(crypto.randomBytes(8), b => ALPHABET[b % ALPHABET.length]).join(''));
const plusDays = n => new Date(Date.now() + n * 864e5).toISOString();

/** The family's children: every student whose parent number is the family's number (siblings included). */
const kidsOf = async (db, f) => (await db.all(`SELECT s.*, c.first_name, c.last_name, c.student_name, c.parent_name, c.parent_relationship, c.gender, c.email,
    c.location, c.family_tz, c.address, c.phone, c.age, c.whatsapp_link
  FROM students s JOIN candidates c ON c.id = s.candidate_id
  WHERE s.archived_at IS NULL AND right(c.phone_norm, 9) = ? ORDER BY s.id`, [tail(f.phone_norm)])).filter(k => same(k.phone, f.phone_norm));


const PROFILE_FIELDS = ['first_name', 'last_name', 'gender', 'dob', 'ml_home', 'parent_name', 'parent_relationship', 'email', 'instagram',
  'location', 'family_tz', 'address', 'photo_consent', 'events_optin', 'events_channels'];
const profileOf = k => ({
  first_name: k.first_name || k.student_name.split(' ')[0], last_name: k.last_name || '', gender: k.gender, dob: k.dob, ml_home: k.ml_home,
  parent_name: k.parent_name, parent_relationship: k.parent_relationship, phone: k.phone, email: k.email, instagram: k.instagram,
  location: k.location, family_tz: k.family_tz || 'Asia/Kolkata', address: k.address, photo_consent: k.photo_consent === 1,
  events_optin: k.events_optin || null, events_channels: k.events_channels ? k.events_channels.split(',') : [],
  registered_at: k.registered_at,
});

function readProfile(b, registering) {
  const v = {};
  v.first_name = str(b.first_name, { required: true, name: 'First name', max: 60 });
  v.last_name = str(b.last_name, { name: 'Last name', max: 60 }) || null;
  v.gender = b.gender ? oneOf(b.gender, GENDERS, { name: 'Gender' }) : null;
  v.dob = str(b.dob, { name: 'Date of birth', max: 10 }) || null;
  if (v.dob && (!isValidDate(v.dob) || v.dob > today() || v.dob < '1920-01-01')) throw bad('Date of birth is not valid', { field: 'Date of birth' });
  v.ml_home = b.ml_home ? oneOf(b.ml_home, ML_HOME, { name: 'Malayalam at home' }) : null;
  v.parent_name = str(b.parent_name, { required: true, name: 'Parent name', max: 80 });
  v.parent_relationship = b.parent_relationship ? oneOf(b.parent_relationship, RELATIONSHIPS, { name: 'Relationship' }) : null;
  v.email = (str(b.email, { name: 'Email', max: 120 }) || '').toLowerCase() || null;
  if (v.email && !isEmail(v.email)) throw bad('Type a valid email address', { field: 'Email' });
  v.instagram = (str(b.instagram, { name: 'Instagram', max: 40 }) || '').replace(/^@+/, '') || null;
  if (v.instagram && !/^[A-Za-z0-9._]{1,30}$/.test(v.instagram)) throw bad('Instagram: letters, numbers, dots and underscores only', { field: 'Instagram' });
  v.location = str(b.location, { name: 'City, country', max: 80 }) || null;
  v.family_tz = b.family_tz && b.family_tz !== 'Asia/Kolkata' ? str(b.family_tz, { max: 60, name: 'Time zone' }) : null;
  if (v.family_tz && !tz.isZone(v.family_tz)) throw bad('Choose the time zone from the list', { field: 'Time zone' });
  v.address = str(b.address, { name: 'Postal address', max: 300 }) || null;
  v.photo_consent = bool(b.photo_consent) ? 1 : 0;
  v.events_optin = b.events_optin === 'yes' ? 'yes' : b.events_optin === 'no' ? 'no' : null;
  v.events_channels = v.events_optin === 'yes' ? [...new Set([].concat(b.events_channels || []).map(String))].filter(c => CHANNELS.includes(c)).join(',') || 'whatsapp' : null;
  if (registering && !bool(b.terms)) throw bad('Please agree to the terms and class rules', { field: 'Terms' });
  return v;
}

/**
 * Parent accounts: one families row per parent number, for every family with a student on record (signed in or not),
 * filled from the latest admission or registration details of their children. Run before the Parents list is read and
 * after a family saves their details, so the record is always current. Returns nothing.
 */
async function syncFamilies(db) {
  const rows = await db.all(`SELECT c.phone, c.phone_norm, c.parent_name, c.parent_relationship, c.email, c.location, c.family_tz, c.address,
      s.events_optin, s.events_channels, GREATEST(c.updated_at, COALESCE(s.registered_at, '')) AS at
    FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.archived_at IS NULL AND c.phone_norm IS NOT NULL
    ORDER BY at`);
  const byKey = new Map();
  for (const r of rows) { const k = canon(r.phone_norm); if (k.length >= 7) byKey.set(k, { ...(byKey.get(k) || {}), ...Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null && v !== '')) }); }
  await db.tx(async t => {
    const have = new Map((await t.all('SELECT * FROM families')).map(f => [canon(f.phone_norm), f]));
    for (const [k, r] of byKey) {
      const v = { parent_name: r.parent_name || null, relationship: r.parent_relationship || null, email: r.email || null, location: r.location || null,
        family_tz: r.family_tz || null, address: r.address || null, events_optin: r.events_optin || null, events_channels: r.events_channels || null };
      const f = have.get(k);
      if (!f) await t.run(`INSERT INTO families (phone, phone_norm, parent_name, relationship, email, location, family_tz, address, events_optin, events_channels, updated_at)
        VALUES (@phone, @k, @parent_name, @relationship, @email, @location, @family_tz, @address, @events_optin, @events_channels, now_iso())`, { ...v, phone: r.phone, k });
      else if (Object.keys(v).some(x => (f[x] ?? null) !== v[x])) await t.run(`UPDATE families SET parent_name=@parent_name, relationship=@relationship, email=@email,
        location=@location, family_tz=@family_tz, address=@address, events_optin=@events_optin, events_channels=@events_channels, updated_at=now_iso() WHERE id=@id`, { ...v, id: f.id });
    }
  });
}

module.exports = (app, { db, access }) => {
  const { perm } = access;

  // Parents (Manager and Admin): the parent accounts, with their children, for the Parents list and its CSV.
  app.get('/api/parents', perm('students', { manager: true }), async (req, res) => {
    await syncFamilies(db);
    const q = String(req.query.q || '').trim().toLowerCase().slice(0, 80);
    const fams = await db.all('SELECT id, phone, phone_norm, parent_name, relationship, email, location, family_tz, address, events_optin, events_channels, created_at, last_login_at, updated_at FROM families ORDER BY lower(COALESCE(parent_name, phone))');
    const kids = await db.all(`SELECT s.id, c.student_name, c.phone_norm, s.registered_at,
        (SELECT e.course FROM enrollments e WHERE e.student_id = s.id ORDER BY (e.status = 'Active') DESC, e.id DESC LIMIT 1) AS course,
        (SELECT e.status FROM enrollments e WHERE e.student_id = s.id ORDER BY (e.status = 'Active') DESC, e.id DESC LIMIT 1) AS status
      FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.archived_at IS NULL`);
    const byFam = new Map();
    for (const k of kids) { const key = canon(k.phone_norm || ''); (byFam.get(key) || byFam.set(key, []).get(key)).push({ id: k.id, name: k.student_name, course: k.course, status: k.status, registered: !!k.registered_at }); }
    let out = fams.map(f => ({ ...f, children: byFam.get(canon(f.phone_norm)) || [] })).filter(f => f.children.length || f.last_login_at);
    if (q) out = out.filter(f => [f.parent_name, f.phone, f.email, f.location, ...f.children.map(c => c.name)].some(x => String(x || '').toLowerCase().includes(q)));
    res.json(out.map(({ phone_norm, ...f }) => f));
  });

  const staff = perm('students', { manager: true }); // holds the family's phone and contact choices

  // Student profile → Family login box.
  app.get('/api/students/:id/family', staff, async (req, res) => {
    const s = await db.get(`SELECT s.*, c.phone, c.phone_norm, c.whatsapp_link, c.whatsapp_group_at FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.id = ?`, [idParam(req.params.id)]);
    if (!s) throw notFound('Student');
    const f = await findFamily(db, s.phone_norm);
    const sessions = f ? (await db.get('SELECT COUNT(*)::int AS n FROM family_sessions WHERE family_id = ? AND expires_at > ?', [f.id, new Date().toISOString()])).n : 0;
    const link = f ? await db.get('SELECT created_at, expires_at, used_at FROM family_codes WHERE family_id = ? ORDER BY id DESC LIMIT 1', [f.id]) : null;
    // Links for this family (student page): the current course's page, the monitor page, the latest class to rate,
    // what is outstanding (Pay now is on the student page) and leave choices waiting for the family.
    const e = await db.get(`SELECT id, status FROM enrollments WHERE student_id = ?
      ORDER BY CASE status WHEN 'Active' THEN 0 WHEN 'Paused' THEN 1 WHEN 'Upcoming' THEN 2 ELSE 3 END, id DESC LIMIT 1`, [s.id]);
    const mon = await require('./student-actions').ensureMonitor(db, s.id); // on for every student unless switched off
    let links = { page: null, monitor: mon ? { token: mon } : null, rate: null, outstanding: 0, leave: [] };
    if (e && !s.archived_at) {
      const since = new Date(Date.parse(today() + 'T00:00:00Z') - 7 * 864e5).toISOString().slice(0, 10);
      const cl = await db.get(`SELECT cl.id, cl.scheduled_at, f.token, f.submitted_at FROM classes cl
        LEFT JOIN feedback f ON f.class_id = cl.id AND f.kind = 'class'
        WHERE cl.enrollment_id = ? AND cl.status = 'Completed' AND substr(cl.scheduled_at,1,10) >= ? ORDER BY cl.scheduled_at DESC LIMIT 1`, [e.id, since]);
      links = {
        ...links,
        page: { enrollment_id: e.id, token: await ensureShareToken(db, e.id, req.user) },
        rate: cl ? { class_id: cl.id, at: cl.scheduled_at, token: cl.token || null, rated: !!cl.submitted_at } : null,
        outstanding: Number((await db.get(`SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE enrollment_id = ? AND status IN ('Pending', 'Overdue')`, [e.id])).n),
        leave: await db.all(`SELECT lc.token, lc.label, lc.first_at FROM leave_choices lc JOIN enrollments x ON x.id = lc.enrollment_id
          WHERE x.student_id = ? AND lc.answer IS NULL AND lc.token IS NOT NULL AND lc.first_at > ? ORDER BY lc.first_at`, [s.id, `${today()}T00:00`]),
      };
    }
    res.json({
      phone: s.phone, registered_at: s.registered_at, last_login_at: f ? f.last_login_at : null, signed_in_phones: sessions, last_link: link,
      dob: s.dob, ml_home: s.ml_home, instagram: s.instagram, photo_consent: s.photo_consent, links,
      class_group: s.whatsapp_link ? { url: s.whatsapp_link, at: s.whatsapp_group_at } : null, monitor_off: !!s.monitor_off,
    });
  });

  // "Send sign-in link": a new one-time code (older unused codes stop working), as a WhatsApp message.
  app.post('/api/students/:id/family-link', staff, async (req, res) => {
    const s = await db.get(`SELECT s.id, s.registered_at, c.phone, c.phone_norm, c.first_name, c.student_name FROM students s JOIN candidates c ON c.id = s.candidate_id
      WHERE s.id = ? AND s.archived_at IS NULL`, [idParam(req.params.id)]);
    if (!s) throw notFound('Student');
    if (tail(s.phone_norm).length < 7) throw bad('The parent phone number is missing or too short');
    const code = newCode();
    await db.tx(async t => {
      let f = await findFamily(t, s.phone_norm, 'FOR UPDATE');
      if (!f) f = await t.get('INSERT INTO families (phone, phone_norm) VALUES (?, ?) RETURNING *', [s.phone, canon(s.phone_norm)]);
      await t.run(`UPDATE family_codes SET expires_at = ? WHERE family_id = ? AND used_at IS NULL AND expires_at > ?`, [new Date().toISOString(), f.id, new Date().toISOString()]);
      await t.run('INSERT INTO family_codes (family_id, code_hash, expires_at, created_by) VALUES (?, ?, ?, ?)', [f.id, hash(code), plusDays(CODE_DAYS), req.user.id]);
      await audit(t, req.user, 'student', s.id, 'family_link_sent', null, { valid_days: CODE_DAYS });
    });
    const url = `${baseUrl(req)}/family?code=${code}`;
    const first = s.first_name || s.student_name.split(' ')[0];
    const message = s.registered_at
      ? `Hi! Here is your Nalla Malayalam Language Academy family sign-in link for ${first}'s classes: ${url}\nOpen it and type this WhatsApp number to sign in. The link works once and for ${CODE_DAYS} days.\n– Nalla Malayalam Language Academy`
      : `Welcome to Nalla Malayalam Language Academy! 🙏\nPlease open this link to check ${first}'s details and finish registration (2 minutes): ${url}\nType this WhatsApp number to sign in. After that you can see classes, fees and the teacher's notes any time.\n– Nalla Malayalam Language Academy`;
    res.json({ url, code, phone: s.phone, message, expires_days: CODE_DAYS });
  });

  // Student history: family registration and profile changes, links sent, sign-outs, flags and other student-level changes.
  app.get('/api/students/:id/history', perm('students', { manager: true }), async (req, res) => {
    const id = idParam(req.params.id);
    if (!(await db.get('SELECT 1 AS x FROM students WHERE id = ?', [id]))) throw notFound('Student');
    res.json(await history(db, 'student', id));
  });

  app.post('/api/students/:id/family-signout', staff, async (req, res) => {
    const s = await db.get(`SELECT s.id, c.phone_norm FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.id = ?`, [idParam(req.params.id)]);
    if (!s) throw notFound('Student');
    const f = await findFamily(db, s.phone_norm);
    const n = f ? (await db.run('DELETE FROM family_sessions WHERE family_id = ?', [f.id])).rowCount : 0;
    await audit(db, req.user, 'student', s.id, 'family_signed_out', null, { phones: n });
    res.json({ ok: true, signed_out: n });
  });
};

/** Public: sign in and the family's own pages (their session cookie is the key). Registered before the staff login check. */
module.exports.publicRoutes = (app, { db }) => {
  async function loadFamily(req) {
    const t = req.cookies && req.cookies[COOKIE];
    if (!t) return null;
    const f = await db.get(`SELECT f.*, s.token_hash AS session_hash, s.last_seen_at AS session_seen FROM family_sessions s JOIN families f ON f.id = s.family_id
      WHERE s.token_hash = ? AND s.expires_at > ?`, [hash(t), new Date().toISOString()]);
    // When this phone was last used (once an hour is enough).
    if (f && (!f.session_seen || f.session_seen < new Date(Date.now() - 3600e3).toISOString())) {
      await db.run('UPDATE family_sessions SET last_seen_at = ? WHERE token_hash = ?', [new Date().toISOString(), f.session_hash]).catch(() => {});
    }
    return f;
  }
  const fam = async (req, _res, next) => {
    try { req.family = await loadFamily(req); if (!req.family) throw new HttpError(401, 'Please sign in'); next(); } catch (e) { next(e); }
  };
  async function kid(req) {
    const k = (await kidsOf(db, req.family)).find(x => x.id === idParam(req.params.sid));
    if (!k) throw notFound('Student');
    return k;
  }

  // Push notifications on the family's phone (src/routes/push.js).
  require('./push').familyRoutes(app, db, fam);
  // Offers & events (src/routes/offers.js).
  require('./offers').familyRoutes(app, db, fam, kidsOf);
  // Thank your teacher and Rate our team (src/routes/awards.js).
  require('./awards').familyRoutes(app, db, fam, kidsOf);

  // Feature use from the family pages (counted as the role "Family", never per family).
  app.post('/api/family/usage', fam, async (req, res) => { res.json({ ok: true, n: await require('../feature-use').ingest(db, 'family', req.body) }); });

  // What the sign-in page shows for a link: the child's name and the number with only its country code. A phone that is
  // already signed in to this family opens the family page instead (tapping the same link again is fine).
  app.get('/api/family/link', async (req, res) => {
    const code = String(req.query.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
    const c = code ? await db.get(`SELECT fc.*, f.phone_norm, f.phone FROM family_codes fc JOIN families f ON f.id = fc.family_id WHERE fc.code_hash = ?`, [hash(code)]) : null;
    if (!c) return res.json({ state: 'unknown' });
    const me = await loadFamily(req).catch(() => null);
    if (me && me.id === c.family_id) return res.json({ state: 'signed_in' });
    const kids = await kidsOf(db, { phone_norm: c.phone_norm });
    const state = c.used_at ? 'used' : c.expires_at < new Date().toISOString() || c.tries >= MAX_TRIES ? 'expired' : 'ok';
    res.json({ state, number: masked(c.phone_norm), children: kids.map(k => k.first_name || k.student_name.split(' ')[0]) });
  });

  app.post('/api/family/signin', async (req, res) => {
    const code = String(req.body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
    // The last 4 digits of the WhatsApp number (the page shows only its country code), or the whole number.
    const last4 = String(req.body.last4 || '').replace(/\D/g, '');
    const phone = last4 ? null : str(req.body.phone, { required: true, name: 'WhatsApp number', max: 30 });
    if (req.body.last4 !== undefined && last4.length !== 4) throw bad('Type the last 4 digits of your WhatsApp number', { field: 'Last 4 digits' });
    const key = `family|${req.ip}`;
    const fails = await db.get(`SELECT count FROM login_failures WHERE key = ? AND first_at > now() - interval '15 minutes'`, [key]);
    if (fails && fails.count >= 10) throw new HttpError(429, 'Too many tries. Please wait 15 minutes, or ask us on WhatsApp for a new link.');
    const c = code ? await db.get(`SELECT fc.*, f.phone_norm FROM family_codes fc JOIN families f ON f.id = fc.family_id WHERE fc.code_hash = ?`, [hash(code)]) : null;
    const fail = async msg => {
      await db.run(`INSERT INTO login_failures (key) VALUES (?) ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN login_failures.first_at > now() - interval '15 minutes' THEN login_failures.count + 1 ELSE 1 END,
        first_at = CASE WHEN login_failures.first_at > now() - interval '15 minutes' THEN login_failures.first_at ELSE now() END`, [key]);
      if (c) await db.run('UPDATE family_codes SET tries = tries + 1 WHERE id = ?', [c.id]);
      throw bad(msg);
    };
    // Already signed in to this family on this phone: nothing to do.
    const me = await loadFamily(req).catch(() => null);
    if (c && me && me.id === c.family_id) return res.json({ ok: true, already: true });
    if (!c || c.used_at || c.expires_at < new Date().toISOString() || c.tries >= MAX_TRIES) await fail('This sign-in link has expired or was already used. Ask us on WhatsApp for a new one: +91 96452 09001');
    if (last4 ? !canon(c.phone_norm).endsWith(last4) : !same(phone, c.phone_norm)) {
      await fail(last4 ? "Those aren't the last 4 digits of the WhatsApp number we message you on. Please check and try again." : 'That WhatsApp number does not match this link. Type the number we message you on, with the country code.');
    }
    const token = linkToken(crypto.randomBytes(32).toString('base64url')); // a practice sign-in stays on the practice copy
    await db.tx(async t => {
      const r = await t.run('UPDATE family_codes SET used_at = ? WHERE id = ? AND used_at IS NULL', [new Date().toISOString(), c.id]);
      if (!r.rowCount) throw bad('This sign-in link was already used. Ask us on WhatsApp for a new one.');
      await t.run('INSERT INTO family_sessions (token_hash, family_id, expires_at, device, last_seen_at) VALUES (?, ?, ?, ?, ?)', [hash(token), c.family_id, plusDays(SESSION_DAYS), deviceOf(req), new Date().toISOString()]);
      // At most MAX_PHONES phones: the one used longest ago is signed out.
      await t.run(`DELETE FROM family_sessions WHERE family_id = ? AND token_hash NOT IN (SELECT token_hash FROM family_sessions WHERE family_id = ?
        ORDER BY COALESCE(last_seen_at, created_at) DESC LIMIT ${MAX_PHONES})`, [c.family_id, c.family_id]);
      await t.run('UPDATE families SET last_login_at = ? WHERE id = ?', [new Date().toISOString(), c.family_id]);
      await t.run('DELETE FROM family_sessions WHERE expires_at < ?', [new Date().toISOString()]);
    });
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: SECURE, maxAge: SESSION_DAYS * 864e5, path: '/' });
    res.json({ ok: true });
  });

  app.post('/api/family/signout', async (req, res) => {
    const t = req.cookies && req.cookies[COOKIE];
    if (t) await db.run('DELETE FROM family_sessions WHERE token_hash = ?', [hash(t)]);
    res.clearCookie(COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  // Signed-in phones, and a link to sign in on another phone (made by the family; works once, for PHONE_LINK_DAYS).
  app.get('/api/family/phones', fam, async (req, res) => {
    const rows = await db.all(`SELECT token_hash, device, created_at, last_seen_at FROM family_sessions WHERE family_id = ? AND expires_at > ?
      ORDER BY COALESCE(last_seen_at, created_at) DESC`, [req.family.id, new Date().toISOString()]);
    res.json({ max: MAX_PHONES, last4: canon(req.family.phone_norm).slice(-4),
      phones: rows.map(r => ({ device: r.device || 'Phone', since: r.created_at, last_seen: r.last_seen_at || r.created_at, this_phone: r.token_hash === req.family.session_hash })) });
  });
  app.post('/api/family/phones/link', fam, async (req, res) => {
    const made = await db.get(`SELECT COUNT(*)::int AS n FROM family_codes WHERE family_id = ? AND made_by_family = 1 AND created_at > ?`, [req.family.id, new Date(Date.now() - 864e5).toISOString()]);
    if (made.n >= 5) throw bad('You have made 5 links today. Please use one of those, or ask us on WhatsApp.');
    const code = newCode();
    await db.run('INSERT INTO family_codes (family_id, code_hash, expires_at, made_by_family) VALUES (?, ?, ?, 1)', [req.family.id, hash(code), plusDays(PHONE_LINK_DAYS)]);
    const url = `${baseUrl(req)}/family?code=${code}`;
    res.json({ url, days: PHONE_LINK_DAYS,
      message: `Nalla Malayalam Language Academy family app: open this link on your phone and type the last 4 digits of our WhatsApp number to sign in. ${url}\n(It works once, for ${PHONE_LINK_DAYS} days.)` });
  });
  app.post('/api/family/phones/sign-out-others', fam, async (req, res) => {
    const r = await db.run('DELETE FROM family_sessions WHERE family_id = ? AND token_hash <> ?', [req.family.id, req.family.session_hash]);
    res.json({ ok: true, signed_out: r.rowCount });
  });

  // Home: each child with their current course (its student page token), the class to rate, and the teacher's notes.
  app.get('/api/family/me', fam, async (req, res) => {
    const kids = await kidsOf(db, req.family);
    const out = [];
    for (const k of kids) {
      const e = await db.get(`SELECT e.id, e.course, e.class_mode, e.status, t.name AS teacher_name FROM enrollments e JOIN teachers t ON t.id = e.teacher_id
        WHERE e.student_id = ? ORDER BY CASE e.status WHEN 'Active' THEN 0 WHEN 'Paused' THEN 1 WHEN 'Upcoming' THEN 2 ELSE 3 END, e.id DESC LIMIT 1`, [k.id]);
      let rate = null; let notes = [];
      if (e) {
        // The class to rate: done today or yesterday, not rated yet.
        const yest = new Date(Date.parse(today() + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10);
        const cl = await db.get(`SELECT cl.id, cl.scheduled_at, t.name AS teacher FROM classes cl JOIN teachers t ON t.id = cl.teacher_id
          WHERE cl.enrollment_id = ? AND cl.status = 'Completed' AND substr(cl.scheduled_at,1,10) BETWEEN ? AND ?
            AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.class_id = cl.id AND f.kind = 'class' AND f.submitted_at IS NOT NULL)
          ORDER BY cl.scheduled_at DESC LIMIT 1`, [e.id, yest, today()]);
        if (cl) rate = { class_id: cl.id, at: cl.scheduled_at, teacher: cl.teacher, today: cl.scheduled_at.slice(0, 10) === today() };
        notes = await db.all(`SELECT cl.scheduled_at AS at, cl.topics, cl.homework, cl.parent_note, t.name AS teacher FROM classes cl JOIN teachers t ON t.id = cl.teacher_id
          WHERE cl.enrollment_id = ? AND cl.status = 'Completed' AND (cl.topics IS NOT NULL OR cl.homework IS NOT NULL OR cl.parent_note IS NOT NULL)
          ORDER BY cl.scheduled_at DESC LIMIT 3`, [e.id]);
      }
      // The Feedback tab: course feedback when a course is done, leave choices, the post-test, and earlier ratings.
      const fb = { course: null, leave: [], post_test: null, ratings: [] };
      const doneE = await db.get(`SELECT e.id, e.course, e.teacher_id, t.name AS teacher FROM enrollments e JOIN teachers t ON t.id = e.teacher_id
        WHERE e.student_id = ? AND (e.status = 'Completed' OR e.completed_classes >= e.total_classes) AND e.total_classes > 0 ORDER BY e.id DESC LIMIT 1`, [k.id]);
      if (doneE) {
        let cf = await db.get(`SELECT token, submitted_at, expires_at FROM feedback WHERE enrollment_id = ? AND kind = 'course'`, [doneE.id]);
        if (!cf) cf = await db.get(`INSERT INTO feedback (token, kind, enrollment_id, teacher_id, created_by, expires_at) VALUES (?, 'course', ?, ?, NULL, ?)
          ON CONFLICT DO NOTHING RETURNING token, submitted_at, expires_at`, [FB.newToken(), doneE.id, doneE.teacher_id, plusDays(14)])
          || await db.get(`SELECT token, submitted_at, expires_at FROM feedback WHERE enrollment_id = ? AND kind = 'course'`, [doneE.id]);
        else if (!cf.submitted_at && cf.expires_at < new Date().toISOString())
          cf = await db.get(`UPDATE feedback SET expires_at = ? WHERE enrollment_id = ? AND kind = 'course' RETURNING token, submitted_at, expires_at`, [plusDays(14), doneE.id]);
        fb.course = { course: doneE.course, teacher: doneE.teacher, token: cf.submitted_at ? null : cf.token, done: !!cf.submitted_at };
      }
      fb.leave = await db.all(`SELECT lc.token, lc.label, lc.first_at FROM leave_choices lc JOIN enrollments x ON x.id = lc.enrollment_id
        WHERE x.student_id = ? AND lc.answer IS NULL AND lc.token IS NOT NULL AND lc.first_at > ? ORDER BY lc.first_at`, [k.id, `${today()}T00:00`]);
      fb.post_test = await db.get(`SELECT e.course, p.status, p.scheduled_at, p.done_on, p.score, p.level, p.card_shared FROM post_tests p JOIN enrollments e ON e.id = p.enrollment_id
        WHERE e.student_id = ? ORDER BY p.id DESC LIMIT 1`, [k.id]) || null;
      // The report card: only the copy the Manager approved (never the team notes or an edit still waiting).
      if (fb.post_test) { try { fb.report = fb.post_test.card_shared ? JSON.parse(fb.post_test.card_shared) : null; } catch { fb.report = null; } delete fb.post_test.card_shared; }
      fb.ratings = await db.all(`SELECT cl.scheduled_at AS at, f.rating FROM feedback f JOIN classes cl ON cl.id = f.class_id JOIN enrollments x ON x.id = cl.enrollment_id
        WHERE x.student_id = ? AND f.kind = 'class' AND f.submitted_at IS NOT NULL ORDER BY cl.scheduled_at DESC LIMIT 5`, [k.id]);
      // Classes tab: homework and notes from the last ten classes.
      const history = e ? await db.all(`SELECT cl.scheduled_at AS at, cl.topics, cl.homework, cl.parent_note, t.name AS teacher FROM classes cl JOIN teachers t ON t.id = cl.teacher_id
        WHERE cl.enrollment_id = ? AND cl.status = 'Completed' ORDER BY cl.scheduled_at DESC LIMIT 10`, [e.id]) : [];
      out.push({
        feedback: fb, history,
        waiting: (rate ? 1 : 0) + (fb.course && fb.course.token ? 1 : 0) + fb.leave.length,
        id: k.id, name: k.first_name || k.student_name.split(' ')[0], full_name: k.student_name, registered: !!k.registered_at,
        course: e ? { course: e.course, class_mode: e.class_mode, status: e.status, teacher: e.teacher_name, page: await ensureShareToken(db, e.id) } : null,
        rate, notes,
        // Me: the progress (Monitor) page, the class WhatsApp group and the device check (on Home until it is done).
        progress: await require('./student-actions').ensureMonitor(db, k.id),
        class_group: k.whatsapp_link || null,
        device: await (async () => { const d = await require('./device-check').ensureForCandidate(db, k.candidate_id);
          return d ? { token: d.token, done_at: d.done_at, result: d.result, platform: d.details && d.details.info ? d.details.info.platform || null : null } : null; })(),
      });
    }
    res.set('Cache-Control', 'no-store');
    res.json({ phone: req.family.phone, students: out });
  });

  app.get('/api/family/students/:sid/profile', fam, async (req, res) => {
    const k = await kid(req);
    const ph = await db.get(`SELECT id FROM pretest_files WHERE candidate_id = ? AND kind = 'student_photo' ORDER BY id DESC LIMIT 1`, [k.candidate_id]);
    const e = await db.get(`SELECT course, class_mode, slot_days, slot_time, total_classes, t.name AS teacher FROM enrollments e JOIN teachers t ON t.id = e.teacher_id
      WHERE e.student_id = ? ORDER BY e.id DESC LIMIT 1`, [k.id]);
    res.set('Cache-Control', 'no-store');
    res.json({ ...profileOf(k), has_photo: !!ph, course: e || null });
  });

  app.put('/api/family/students/:sid/profile', fam, async (req, res) => {
    const k = await kid(req);
    const registering = !k.registered_at;
    const v = readProfile(req.body, registering);
    const before = profileOf(k);
    await db.tx(async t => {
      await t.run(`UPDATE candidates SET first_name=@first_name, last_name=@last_name, student_name=@student_name, gender=@gender, parent_name=@parent_name,
        parent_relationship=@parent_relationship, email=@email, location=@location, family_tz=@family_tz, address=@address, updated_at=now_iso() WHERE id=@cid`,
      { ...v, student_name: [v.first_name, v.last_name].filter(Boolean).join(' '), cid: k.candidate_id });
      await t.run(`UPDATE students SET dob=@dob, ml_home=@ml_home, instagram=@instagram, photo_consent=@photo_consent,
        events_optin = COALESCE(@events_optin, events_optin), events_channels = CASE WHEN @events_optin IS NULL THEN events_channels ELSE @events_channels END,
        events_at = CASE WHEN @events_optin IS NULL THEN events_at ELSE @now END,
        registered_at = COALESCE(registered_at, @now), terms_accepted_at = CASE WHEN @reg THEN @now ELSE terms_accepted_at END WHERE id=@id`,
      { ...v, now: new Date().toISOString(), reg: registering, id: k.id });
      // Only what changed goes to the student's history (no alert to the staff).
      const after = { ...before, ...v, events_channels: v.events_channels ? v.events_channels.split(',') : (v.events_optin === null ? before.events_channels : []),
        events_optin: v.events_optin ?? before.events_optin, photo_consent: v.photo_consent === 1,
        last_name: v.last_name || '', family_tz: v.family_tz || 'Asia/Kolkata' }; // the same shape as profileOf
      const keys = PROFILE_FIELDS.filter(f => JSON.stringify(before[f] ?? null) !== JSON.stringify(after[f] ?? null));
      if (registering || keys.length) {
        await audit(t, null, 'student', k.id, registering ? 'family_registered' : 'family_profile_updated',
          Object.fromEntries(keys.map(f => [f, before[f] ?? null])), Object.fromEntries(keys.map(f => [f, after[f] ?? null])));
      }
    });
    await syncFamilies(db).catch(() => {}); // the parent account follows the family's own details
    res.json({ ok: true, registered: true });
  });

  app.post('/api/family/students/:sid/photo', fam, async (req, res) => {
    const k = await kid(req);
    const mime = oneOf(req.body.mime, ['image/jpeg', 'image/png', 'image/webp'], { required: true, name: 'Photo type' });
    const buf = Buffer.from(String(req.body.data || ''), 'base64');
    if (!buf.length) throw bad('The photo is empty');
    if (buf.length > 2 * 1024 * 1024) throw bad('The photo is larger than 2 MB');
    const ok = mime === 'image/png' ? buf.subarray(0, 4).toString('hex') === '89504e47' : mime === 'image/jpeg' ? buf[0] === 0xff && buf[1] === 0xd8
      : buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP';
    if (!ok) throw bad('That does not look like a photo');
    await db.tx(async t => {
      await t.run(`DELETE FROM pretest_files WHERE candidate_id = ? AND kind = 'student_photo'`, [k.candidate_id]);
      await t.run(`INSERT INTO pretest_files (candidate_id, kind, filename, mime, size_bytes, data, uploaded_by) VALUES (?, 'student_photo', ?, ?, ?, ?, NULL)`,
        [k.candidate_id, `photo-from-family.${mime.split('/')[1]}`, mime, buf.length, buf]);
      await audit(t, null, 'student', k.id, 'family_photo_updated', null, { size: buf.length });
    });
    res.status(201).json({ ok: true });
  });
  app.get('/api/family/students/:sid/photo', fam, async (req, res) => {
    const k = await kid(req);
    const f = await db.get(`SELECT mime, data FROM pretest_files WHERE candidate_id = ? AND kind = 'student_photo' ORDER BY id DESC LIMIT 1`, [k.candidate_id]);
    if (!f) throw notFound('Photo');
    res.set({ 'Content-Type': f.mime, 'Cache-Control': 'private, no-store' }).send(f.data);
  });

  // "How was today's class?" from the family home (same as the feedback link; a low rating alerts the Managers).
  app.post('/api/family/classes/:cid/feedback', fam, async (req, res) => {
    const kids = (await kidsOf(db, req.family)).map(k => k.id);
    const cl = await db.get(`SELECT cl.*, e.student_id FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id WHERE cl.id = ?`, [idParam(req.params.cid)]);
    if (!cl || !kids.includes(cl.student_id)) throw notFound('Class');
    if (cl.status !== 'Completed') throw bad('You can rate a class once the teacher has marked it done');
    let f = await db.get(`SELECT token, submitted_at FROM feedback WHERE class_id = ? AND kind = 'class'`, [cl.id]);
    if (f && f.submitted_at) throw bad('Thank you — this class was already rated.');
    if (!f) {
      f = await db.get(`INSERT INTO feedback (token, kind, class_id, enrollment_id, teacher_id, created_by, expires_at) VALUES (?, 'class', ?, ?, ?, NULL, ?)
        ON CONFLICT DO NOTHING RETURNING token`, [FB.newToken(), cl.id, cl.enrollment_id, cl.teacher_id, plusDays(3)])
        || await db.get(`SELECT token FROM feedback WHERE class_id = ? AND kind = 'class'`, [cl.id]);
    }
    await FB.submitFeedback(db, await FB.loadByToken(db, f.token), { rating: int(req.body.rating, { min: 1, max: 5, required: true, name: 'Rating' }), comment: req.body.comment, tags: req.body.tags });
    res.json({ ok: true });
  });
};

module.exports.ML_HOME = ML_HOME;
module.exports.canon = canon;
module.exports.masked = masked;
module.exports.syncFamilies = syncFamilies;
