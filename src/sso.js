'use strict';
// Single sign-in, version 1 (NM Office is where people sign in; see docs/sso.md for the contract).
// On only when NM_OFFICE_URL and NM_OFFICE_SSO_KEY are both set. The key stays on the server; passes are never logged.
const TIMEOUT_MS = 5000;

const config = () => {
  const url = (process.env.NM_OFFICE_URL || '').replace(/\/+$/, '');
  const key = process.env.NM_OFFICE_SSO_KEY || '';
  return { url, key, on: !!(url && key) };
};

/** A path inside the app: one leading "/", no "//", no scheme. Anything else is "/". */
function safeBack(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s.startsWith('/') || s.startsWith('//') || s.includes('\\') || /[\u0000-\u001f]/.test(s) || s.length > 300) return '/';
  return s;
}

/** POST to NM Office. Returns { status, data }; throws only when NM Office can't be reached. */
async function call(path, body) {
  const { url, key } = config();
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url + path, { method: 'POST', signal: ctl.signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app' }, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json().catch(() => null) };
  } finally { clearTimeout(timer); }
}

/** The one-time pass → { email, name, session_id, expires_at, check_after_seconds }, or null when NM Office refuses it. */
async function exchange(ticket) {
  const r = await call('/api/ext/v1/sso/exchange', { ticket });
  if (r.status === 200 && r.data && r.data.email && r.data.session_id && r.data.expires_at) return r.data;
  if (r.status === 401) return null;
  const e = new Error('NM Office could not check the sign-in'); e.unreachable = true; throw e;
}
/** { valid, email, expires_at, check_after_seconds }, or null when it could not be checked (network, 5xx, bad key). */
async function check(sessionId) {
  try {
    const r = await call('/api/ext/v1/sso/session', { session_id: sessionId });
    return r.status === 200 && r.data && typeof r.data.valid === 'boolean' ? r.data : null;
  } catch { return null; }
}
async function signout(sessionId) {
  try { await call('/api/ext/v1/sso/signout', { session_id: sessionId }); } catch { /* NM Office finds out at its own next check */ }
}

module.exports = { config, safeBack, exchange, check, signout };
