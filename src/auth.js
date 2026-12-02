'use strict';
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { HttpError } = require('./util');
const { SCOPE } = require('./access');
const sso = require('./sso');

const COOKIE = 'nm_session';
// A sign-in lasts while it is used (as in Books): each use renews it, at most once an hour, and it ends after SESSION_DAYS
// without use. Signing out, a password change, deactivation or a role change end it at once.
// A sign-in that came from NM Office follows the NM Office session instead (checked every few minutes, see loadUser).
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 30);
const SESSION_MS = SESSION_DAYS * 864e5;
const RENEW_MS = 3600e3;
const MAX_FAILURES = 10;
const WINDOW_MIN = 15;
// HTTPS-only cookie on Netlify (always HTTPS) or when NODE_ENV=production; plain cookie for http://localhost.
const SECURE_COOKIE = process.env.NODE_ENV === 'production' || !!process.env.NETLIFY || !!process.env.AWS_LAMBDA_FUNCTION_NAME;
const hashToken = t => crypto.createHash('sha256').update(t).digest('hex');
const setCookie = (res, token, untilIso) => res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: SECURE_COOKIE,
  maxAge: Math.max(0, Date.parse(untilIso) - Date.now()), path: '/' });
const publicUser = u => ({ id: u.id, name: u.name, email: u.email, role: SCOPE[u.role], access_role: u.role, teacher_id: u.teacher_id });
const LOGIN_SQL = `SELECT u.*, (u.active = 1 AND (u.role <> 'teacher' OR t.active = 1)) AS can_login
  FROM users u LEFT JOIN teachers t ON t.id = u.teacher_id WHERE lower(u.email) = lower(?)`;

function hashPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  if (pw.length > 200) throw new HttpError(400, 'Password is too long');
  return bcrypt.hashSync(pw, 10);
}

/** A short name for the device a sign-in is on, from its User-Agent: "iPhone · Safari", "Windows · Chrome". */
function deviceName(ua) {
  ua = String(ua || '');
  if (!ua) return null;
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : null;
  const br = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : null;
  return [os, br].filter(Boolean).join(' · ').slice(0, 60) || 'Other device';
}

function createAuth(db) {
  // Throttle failed sign-ins per email + IP. Stored in the database so it holds across serverless instances.
  async function isThrottled(key) {
    const f = await db.get(`SELECT count, first_at > now() - interval '${WINDOW_MIN} minutes' AS recent FROM login_failures WHERE key = ?`, [key]);
    return !!(f && f.recent && f.count >= MAX_FAILURES);
  }
  async function noteFailure(key) {
    await db.run(`INSERT INTO login_failures (key) VALUES (?)
      ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN login_failures.first_at > now() - interval '${WINDOW_MIN} minutes' THEN login_failures.count + 1 ELSE 1 END,
        first_at = CASE WHEN login_failures.first_at > now() - interval '${WINDOW_MIN} minutes' THEN login_failures.first_at ELSE now() END`, [key]);
  }

  /** Starts the app's own sign-in. nm: the NM Office session it follows (from the single sign-in), or none. */
  async function startSession(res, user, nm = null, req = null) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = new Date().toISOString();
    const expires = nm ? nm.expires_at : new Date(Date.now() + SESSION_MS).toISOString();
    await db.run(`INSERT INTO sessions (token_hash, user_id, expires_at, last_used_at, nm_session_id, nm_expires_at, nm_checked_at, nm_check_after, device)
      VALUES (?,?,?,?,?,?,?,?,?)`, [hashToken(token), user.id, expires, now, nm ? nm.session_id : null, nm ? nm.expires_at : null, nm ? now : null,
      nm ? Math.max(30, Number(nm.check_after_seconds) || 300) : null, deviceName(req && req.get('User-Agent'))]);
    await db.run('DELETE FROM sessions WHERE expires_at < ?', [now]);
    setCookie(res, token, expires);
    return publicUser(user);
  }

  /** refuse(user): may throw to stop the sign-in before it starts (teachers during Demo time). */
  async function login(req, res, email, password, { refuse } = {}) {
    email = String(email || '').trim();
    const key = `${req.ip}|${email.toLowerCase()}`;
    if (await isThrottled(key)) throw new HttpError(429, `Too many failed attempts. Try again in ${WINDOW_MIN} minutes.`);
    const u = await db.get(LOGIN_SQL, [email]);
    const ok = u && u.can_login && (await bcrypt.compare(String(password || ''), u.password_hash));
    if (!ok) { await noteFailure(key); throw new HttpError(401, 'Incorrect email or password'); }
    await db.run('DELETE FROM login_failures WHERE key = ? OR first_at < now() - interval \'1 day\'', [key]);
    if (refuse) await refuse(u);
    return startSession(res, u, null, req);
  }

  /** Single sign-in: the one-time pass from NM Office → the app's own sign-in for the login with that email. */
  async function ssoLogin(res, ticket, { refuse, req } = {}) {
    if (!sso.config().on) throw new HttpError(404, 'Single sign-in is not switched on');
    if (typeof ticket !== 'string' || !ticket || ticket.length > 500) throw new HttpError(401, 'This sign-in link has expired or was already used.', { code: 'SSO_PASS' });
    let nm;
    try { nm = await sso.exchange(ticket); } catch { throw new HttpError(503, 'NM Office could not be reached. Try again, or use this app\'s own sign-in.', { code: 'SSO_DOWN' }); }
    if (!nm) throw new HttpError(401, 'This sign-in link has expired or was already used.', { code: 'SSO_PASS' });
    const u = await db.get(LOGIN_SQL, [String(nm.email).trim()]);
    if (!u || !u.can_login) throw new HttpError(403, 'You have no access to this app. Ask the Owner.', { code: 'NO_ACCESS', email: String(nm.email) });
    if (refuse) await refuse(u);
    return startSession(res, u, nm, req);
  }

  /**
   * Ends sign-ins of one login: all of them, or all but the one in use (keepHash). Sign-ins that came through NM Office
   * also end there (the contract's sign-out call), so the person cannot come straight back in; an NM Office session
   * shared with the kept sign-in is left alone. Returns how many were ended.
   */
  async function endSessions(userId, { keepHash = null } = {}) {
    const rows = await db.all('SELECT token_hash, nm_session_id FROM sessions WHERE user_id = ?', [userId]);
    const kept = rows.find(r => r.token_hash === keepHash);
    const gone = rows.filter(r => r.token_hash !== keepHash);
    const nmIds = [...new Set(gone.map(r => r.nm_session_id).filter(x => x && x !== (kept && kept.nm_session_id)))];
    if (gone.length) await db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [userId, keepHash || '']);
    if (nmIds.length && sso.config().on) await Promise.all(nmIds.map(id => sso.signout(id)));
    return gone.length;
  }

  async function logout(req, res) {
    const t = req.cookies && req.cookies[COOKIE];
    if (t) {
      const s = await db.get('SELECT nm_session_id FROM sessions WHERE token_hash = ?', [hashToken(t)]);
      if (s && s.nm_session_id) await sso.signout(s.nm_session_id); // ends the NM Office session too (and so the Books one)
      await db.run('DELETE FROM sessions WHERE token_hash = ?', [hashToken(t)]);
    }
    res.clearCookie(COOKIE, { path: '/' });
  }

  // Attaches req.user when a valid session cookie is present. Own sign-ins are renewed while used; NM Office sign-ins are
  // checked with NM Office at most every nm_check_after seconds (if NM Office can't be reached, they last until nm_expires_at).
  async function loadUser(req, res, next) {
    try {
      const t = req.cookies && req.cookies[COOKIE];
      if (t) {
        const hash = hashToken(t);
        const s = await db.get(`
          SELECT u.id, u.name, u.email, u.role, u.teacher_id, s.expires_at, s.last_used_at,
                 s.nm_session_id, s.nm_expires_at, s.nm_checked_at, s.nm_check_after,
                 (u.active = 1 AND (u.role <> 'teacher' OR t.active = 1)) AS active
          FROM sessions s JOIN users u ON u.id = s.user_id
          LEFT JOIN teachers t ON t.id = u.teacher_id WHERE s.token_hash = ?`, [hash]);
        const now = new Date(); const nowIso = now.toISOString();
        let ok = s && s.active && s.expires_at > nowIso;
        if (ok && s.nm_session_id && now - Date.parse(s.nm_checked_at) >= (s.nm_check_after || 300) * 1000) {
          const c = sso.config().on ? await sso.check(s.nm_session_id) : null;
          if (c && (!c.valid || String(c.email || '').toLowerCase() !== String(s.email).toLowerCase())) ok = false; // signed out in NM Office, or someone else
          else if (c) {
            const exp = c.expires_at || s.nm_expires_at;
            await db.run('UPDATE sessions SET expires_at = ?, nm_expires_at = ?, nm_checked_at = ?, nm_check_after = ?, last_used_at = ? WHERE token_hash = ?',
              [exp, exp, nowIso, Math.max(30, Number(c.check_after_seconds) || 300), nowIso, hash]);
            setCookie(res, t, exp);
          } else if (s.nm_expires_at <= nowIso) ok = false; // could not check, and NM Office's own end has passed
          if (!ok) { await db.run('DELETE FROM sessions WHERE token_hash = ?', [hash]); res.clearCookie(COOKIE, { path: '/' }); }
        } else if (ok && !s.nm_session_id && (!s.last_used_at || now - Date.parse(s.last_used_at) >= RENEW_MS)) {
          const exp = new Date(now.getTime() + SESSION_MS).toISOString();
          await db.run('UPDATE sessions SET expires_at = ?, last_used_at = ? WHERE token_hash = ?', [exp, nowIso, hash]);
          setCookie(res, t, exp);
        }
        if (ok) {
          // role = whose records they see (Admin and Report Viewer see all, like the Manager); access_role = the real role.
          req.user = publicUser(s);
          req.sessionHash = hash;
        }
      }
      next();
    } catch (e) { next(e); }
  }

  return { login, ssoLogin, logout, loadUser, endSessions };
}

function requireAuth(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'Please sign in'));
  next();
}
module.exports = { createAuth, requireAuth, hashPassword, COOKIE, SESSION_DAYS };
