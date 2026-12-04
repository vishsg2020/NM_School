'use strict';
// Google Calendar / Meet integration.
// The Manager connects ONE Google account in Settings (OAuth, offline access). Pre-test meetings are created as
// events in that account's primary calendar with a Google Meet link. No invitations are emailed: staff copy the
// link from the app and share it themselves (WhatsApp, email…).
const crypto = require('crypto');
const { addMinutes } = require('./util');
const { notInDemo } = require('./demo-context');

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const CAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
// meetings.space.created: the app makes open Meet rooms (anyone with the link joins without "Ask to join").
// Open links: the app makes the Meet room itself (Meet REST API) with "anyone with the link joins", then puts it on the
// calendar event. A room made by Google Calendar can't be changed by an app ("Permission denied on resource MeetingSpace").
const MEET_SCOPE = 'https://www.googleapis.com/auth/meetings.space.created';
const SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/calendar.events', MEET_SCOPE];
const MEET_API = 'https://meet.googleapis.com/v2/spaces';
const TZ = process.env.APP_TZ || 'Asia/Kolkata';
const SUGGESTED_ACCOUNT = process.env.GOOGLE_ACCOUNT_HINT || 'nmlflow@gmail.com';

let fetchImpl = (...a) => globalThis.fetch(...a);
/** Tests replace Google with a fake. */
function setFetch(f) { fetchImpl = f; tokenCache = null; }

// ---------- settings ----------
const KEYS = ['google_client_id', 'google_client_secret', 'google_refresh_token', 'google_account_email',
  'google_connected_at', 'google_last_error', 'google_oauth_state', 'google_scopes', 'meet_open_links', 'meet_open_error'];

async function readSettings(db) {
  const rows = await db.all(`SELECT key, value FROM app_settings WHERE key IN (${KEYS.map(() => '?').join(',')})`, KEYS);
  const s = Object.fromEntries(rows.map(r => [r.key, r.value]));
  s.google_client_id = s.google_client_id || process.env.GOOGLE_CLIENT_ID || null;
  s.google_client_secret = s.google_client_secret || process.env.GOOGLE_CLIENT_SECRET || null;
  return s;
}
async function saveSettings(db, values, userId) {
  for (const [key, value] of Object.entries(values)) {
    await db.run(`INSERT INTO app_settings (key, value, updated_by) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`,
    [key, value, userId ?? null]);
  }
  tokenCache = null;
}
const isConnected = s => !!(s.google_client_id && s.google_client_secret && s.google_refresh_token);

// ---------- OAuth ----------
function authUrl(s, redirectUri, state) {
  const q = new URLSearchParams({
    client_id: s.google_client_id, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES.join(' '),
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state, login_hint: SUGGESTED_ACCOUNT,
  });
  return `${AUTH_URL}?${q}`;
}

async function postForm(url, body) {
  notInDemo('Google'); // Demo time: no real Google sign-in or calendar events
  const r = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw googleError(data, r.status);
  return data;
}
function googleError(data, status) {
  const code = data && (data.error?.status || data.error);
  const msg = (data && (data.error_description || data.error?.message || (typeof data.error === 'string' ? data.error : ''))) || `HTTP ${status}`;
  const e = new Error(`Google: ${msg}`);
  e.googleCode = code; e.status = status;
  return e;
}

async function exchangeCode(s, code, redirectUri) {
  const tok = await postForm(TOKEN_URL, { code, client_id: s.google_client_id, client_secret: s.google_client_secret, redirect_uri: redirectUri, grant_type: 'authorization_code' });
  if (!tok.refresh_token) throw new Error('Google did not return a refresh token. Remove the app\'s access in the Google account (myaccount.google.com → Security → Third-party access) and connect again.');
  const who = await fetchImpl(USERINFO_URL, { headers: { Authorization: `Bearer ${tok.access_token}` } }).then(r => r.json()).catch(() => ({}));
  return { refresh_token: tok.refresh_token, email: who.email || null, scopes: tok.scope || '' };
}

let tokenCache = null; // { token, exp }
async function accessToken(db, s) {
  if (tokenCache && tokenCache.exp > Date.now() + 60000) return tokenCache.token;
  try {
    const tok = await postForm(TOKEN_URL, { client_id: s.google_client_id, client_secret: s.google_client_secret, refresh_token: s.google_refresh_token, grant_type: 'refresh_token' });
    tokenCache = { token: tok.access_token, exp: Date.now() + (tok.expires_in || 3000) * 1000 };
    if (s.google_last_error) await saveSettings(db, { google_last_error: null });
    return tok.access_token;
  } catch (e) {
    const msg = e.googleCode === 'invalid_grant'
      ? 'The Google connection has expired or was removed. Connect the Google account again in Settings.'
      : e.message;
    await saveSettings(db, { google_last_error: msg }).catch(() => {});
    throw new Error(msg);
  }
}

async function revoke(s) {
  if (!s.google_refresh_token) return;
  await fetchImpl(`${REVOKE_URL}?token=${encodeURIComponent(s.google_refresh_token)}`, { method: 'POST' }).catch(() => {});
}

// ---------- Calendar events ----------
async function calendar(db, s, method, url, body) {
  notInDemo('Google Meet');
  const token = await accessToken(db, s);
  const r = await fetchImpl(url, {
    method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (method === 'DELETE' && (r.status === 404 || r.status === 410)) return null; // already gone
  const data = r.status === 204 ? null : await r.json().catch(() => null);
  if (!r.ok) throw googleError(data, r.status);
  return data;
}

function eventBody(c, minutes) {
  return {
    summary: `Nalla Malayalam Language Academy pre-test: ${c.student_name} (${c.lead_id})`,
    description: 'Malayalam pre-test assessment with Nalla Malayalam Language Academy.',
    start: { dateTime: `${c.pretest_at}:00`, timeZone: TZ },
    end: { dateTime: `${addMinutes(c.pretest_at, minutes)}:00`, timeZone: TZ },
  };
}
const meetLinkOf = ev => ev && (ev.hangoutLink || ev.conferenceData?.entryPoints?.find(p => p.entryPointType === 'video')?.uri) || null;

/** A calendar event with a Meet link: an open room made by the app when the setting is on, else Calendar's own room. */
async function eventWithMeet(db, s, body, retryText) {
  const space = await maybeOpenSpace(db, s);
  if (space) {
    const withRoom = { ...body, location: space.meetingUri, description: `${body.description}\nJoin: ${space.meetingUri}`, conferenceData: roomData(space) };
    // Calendar normally shows the room as the event's Meet link; if it won't, the link is still in the place and the notes.
    const ev = await calendar(db, s, 'POST', `${CAL}?conferenceDataVersion=1&sendUpdates=none`, withRoom)
      .catch(() => calendar(db, s, 'POST', `${CAL}?sendUpdates=none`, { ...withRoom, conferenceData: undefined }));
    return { meet_link: space.meetingUri, meet_event_id: ev.id };
  }
  let ev = await calendar(db, s, 'POST', `${CAL}?conferenceDataVersion=1&sendUpdates=none`, {
    ...body, conferenceData: { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } },
  });
  // Google sometimes finishes creating the Meet room a moment later.
  for (let i = 0; i < 3 && !meetLinkOf(ev); i++) {
    await new Promise(r => setTimeout(r, 700));
    ev = await calendar(db, s, 'GET', `${CAL}/${encodeURIComponent(ev.id)}`);
  }
  if (!meetLinkOf(ev)) throw new Error(retryText);
  return { meet_link: meetLinkOf(ev), meet_event_id: ev.id };
}
const roomData = space => ({ conferenceId: space.meetingCode, conferenceSolution: { key: { type: 'hangoutsMeet' } },
  entryPoints: [{ entryPointType: 'video', uri: space.meetingUri, label: space.meetingUri.replace('https://', '') }] });

function createMeeting(db, s, c, minutes) {
  return eventWithMeet(db, s, eventBody(c, minutes), 'Google created the event but no Meet link yet. Try "Create meeting link" again in a minute.');
}
// ---------- Open meeting links (Google Meet REST API) ----------
/** The connection allows making Meet rooms (connected or reconnected after this was added). */
const canOpenLinks = s => String(s.google_scopes || '').includes(MEET_SCOPE);
const openLinksOn = s => s.meet_open_links === '1';
const meetingCode = link => { const m = /meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/i.exec(String(link || '')); return m ? m[1].toLowerCase() : null; };
/** A new Meet room where anyone with the link joins straight away (no "Ask to join"). Throws Google's message when it can't. */
async function createOpenSpace(db, s) {
  const sp = await calendar(db, s, 'POST', MEET_API, { config: { accessType: 'OPEN' } });
  if (!sp || !sp.meetingUri) throw new Error('Google did not return a Meet link');
  return sp;
}
/** When the setting is on: an open room, or null (then Calendar makes the room). Never fails a booking; the problem shows in Settings. */
async function maybeOpenSpace(db, s) {
  if (!openLinksOn(s)) return null;
  try {
    if (!canOpenLinks(s)) throw new Error('Reconnect the Google account in Settings so the app may make open meeting links.');
    const sp = await createOpenSpace(db, s);
    if (s.meet_open_error) await saveSettings(db, { meet_open_error: null });
    return sp;
  } catch (e) { await saveSettings(db, { meet_open_error: e.message }).catch(() => {}); return null; }
}
/** Swap an existing event's room for a new open one (same event, new link). Returns the new link. */
async function reopenEvent(db, s, eventId) {
  const space = await createOpenSpace(db, s);
  const patch = { location: space.meetingUri, conferenceData: roomData(space) };
  if (eventId) {
    await calendar(db, s, 'PATCH', `${CAL}/${encodeURIComponent(eventId)}?conferenceDataVersion=1&sendUpdates=none`, patch)
      .catch(() => calendar(db, s, 'PATCH', `${CAL}/${encodeURIComponent(eventId)}?sendUpdates=none`, { location: space.meetingUri }))
      .catch(() => null); // the new link works even if the calendar entry can't be changed
  }
  return space.meetingUri;
}

// ---------- Course (regular classes) meeting: one weekly recurring event, one Meet link for the whole course ----------
const RDAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
function courseEventBody(e, minutes) {
  const days = (e.slot_days || '').split(',').filter(Boolean).map(d => RDAY[Number(d)]);
  const start = `${e.start_date}T${e.slot_time}`;
  const until = (e.end_date || e.start_date).replace(/-/g, '') + 'T235959Z';
  return {
    summary: `Nalla Malayalam Language Academy class: ${e.title}`,
    description: 'Malayalam classes with Nalla Malayalam Language Academy. The same Meet link is used for every class.',
    start: { dateTime: `${start}:00`, timeZone: TZ }, end: { dateTime: `${addMinutes(start, minutes)}:00`, timeZone: TZ },
    ...(days.length ? { recurrence: [`RRULE:FREQ=WEEKLY;BYDAY=${days.join(',')};UNTIL=${until}`] } : {}),
  };
}
function createCourseMeeting(db, s, e, minutes) {
  return eventWithMeet(db, s, courseEventBody(e, minutes), 'Google created the event but no Meet link yet. Try again in a minute.');
}

/** A renewed course keeps its Meet link: the recurring event now runs to the new end date (on the new weekly days). */
function extendCourseMeeting(db, s, eventId, e) {
  const days = (e.slot_days || '').split(',').filter(Boolean).map(d => RDAY[Number(d)]);
  if (!days.length) return null;
  const until = (e.end_date || e.start_date).replace(/-/g, '') + 'T235959Z';
  return calendar(db, s, 'PATCH', `${CAL}/${encodeURIComponent(eventId)}?sendUpdates=none`, { recurrence: [`RRULE:FREQ=WEEKLY;BYDAY=${days.join(',')};UNTIL=${until}`] });
}
const moveMeeting = (db, s, c, minutes) => calendar(db, s, 'PATCH', `${CAL}/${encodeURIComponent(c.meet_event_id)}?sendUpdates=none`, eventBody(c, minutes));
const deleteMeeting = (db, s, eventId) => calendar(db, s, 'DELETE', `${CAL}/${encodeURIComponent(eventId)}?sendUpdates=none`);

module.exports = {
  SCOPES, MEET_SCOPE, SUGGESTED_ACCOUNT, canOpenLinks, openLinksOn, meetingCode, createOpenSpace, reopenEvent, setFetch, readSettings, saveSettings, isConnected, authUrl, exchangeCode, revoke,
  createMeeting, moveMeeting, deleteMeeting, createCourseMeeting, extendCourseMeeting,
};
