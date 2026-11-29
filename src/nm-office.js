'use strict';
// NM Office → School: leave and holiday feed (contract v1, read-only). School never writes back.
// Off unless NM_OFFICE_URL is set. Three ways to stay in sync: a signed change notice (webhook), a 15-minute safety net
// (version check when the data is used, and from the scheduled job), and "Sync now" in Leave & holidays.
const crypto = require('crypto');
const { today, addMinutes } = require('./util');
const leave = require('./leave');
const { notify } = require('./notify');
const { audit } = require('./audit');

const STALE_MS = 15 * 60 * 1000;
const WINDOW_BACK = 30; const WINDOW_AHEAD = 180;
const KEY = 'nm_office_sync';
let fetchImpl = (...a) => globalThis.fetch(...a);
const setFetch = f => { fetchImpl = f; };
const env = () => ({ url: (process.env.NM_OFFICE_URL || '').replace(/\/+$/, ''), key: process.env.NM_OFFICE_API_KEY || '', secret: process.env.NM_OFFICE_WEBHOOK_SECRET || '' });
const configured = () => !!env().url;
const addDays = (d, n) => addMinutes(`${d}T00:00`, n * 1440).slice(0, 10);

async function readState(db) {
  const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [KEY]);
  try { return r ? JSON.parse(r.value) : {}; } catch { return {}; }
}
async function saveState(db, st) {
  await db.run(`INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now_iso()`, [KEY, JSON.stringify(st)]);
}

async function call(path, etag) {
  const { url, key } = env();
  const r = await fetchImpl(url + path, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(etag ? { 'If-None-Match': etag } : {}) } });
  if (r.status === 304) return { notModified: true };
  if (r.status === 401) throw new Error('NM Office refused the API key (401). Check NM_OFFICE_API_KEY.');
  if (r.status === 429) throw new Error('NM Office asked us to slow down (429). It will be tried again later.');
  if (!r.ok) throw new Error(`NM Office answered ${r.status}`);
  return { data: await r.json(), etag: r.headers.get('etag') || null };
}

/**
 * Fetches and replaces the local copy for the window (today − 30 to today + 180), then reconciles:
 * new approved leave that hits classes → a leave case for the Manager; leave already acted on that changed or
 * disappeared → the case is marked "changed" and the Manager is told (nothing is undone); new holidays → the Manager
 * decides "Close classes" or "Classes run as usual".
 */
async function sync(db, { force = false, reason = 'manual' } = {}) {
  if (require('./demo-context').inDemo()) return { ok: false, message: 'NM Office is not synced in Demo time (practice data).' };
  if (!configured()) return { ok: false, message: 'NM Office is not connected (NM_OFFICE_URL is not set)' };
  const st = await readState(db);
  const now = new Date().toISOString();
  try {
    const v = (await call('/api/ext/v1/version')).data;
    const changed = force || !st.versions || v.holidays_version !== st.versions.holidays_version || v.leave_version !== st.versions.leave_version
      || st.window_from !== addDays(today(), -WINDOW_BACK);
    if (!changed) { await saveState(db, { ...st, checked_at: now }); return { ok: true, changed: false }; }
    const from = addDays(today(), -WINDOW_BACK); const to = addDays(today(), WINDOW_AHEAD);
    const sameWindow = st.window_from === from;
    const hol = await call(`/api/ext/v1/holidays?from=${from}&to=${to}`, sameWindow && !force ? st.etag_holidays : null);
    const lv = await call(`/api/ext/v1/leave?from=${from}&to=${to}`, sameWindow && !force ? st.etag_leave : null);
    const result = await db.tx(async t => {
      const out = { holidays_new: 0, leave_cases: 0, changed_cases: 0, unmatched: st.unmatched || [] };
      const mgrs = await leave.managers(t);
      if (!hol.notModified) {
        const before = new Set((await t.all(`SELECT date FROM holidays WHERE source = 'nm_office' AND date BETWEEN ? AND ?`, [from, to])).map(r => r.date));
        await t.run(`DELETE FROM holidays WHERE source = 'nm_office' AND date BETWEEN ? AND ?`, [from, to]);
        for (const h of hol.data.holidays || []) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(h.date)) continue;
          await t.run(`INSERT INTO holidays (date, name, source) VALUES (?, ?, 'nm_office') ON CONFLICT (date, source) DO UPDATE SET name = EXCLUDED.name`, [h.date, String(h.name || 'Holiday').slice(0, 120)]);
          const decided = await t.get('SELECT 1 AS x FROM holiday_decisions WHERE date = ?', [h.date]);
          if (!before.has(h.date) && !decided && h.date >= today()) {
            out.holidays_new++;
            await notify(t, mgrs, { kind: 'holiday_decide', title: `Holiday from NM Office: ${h.name} (${h.date})`, body: 'Choose "Close classes" or "Classes run as usual".', link: '#/leave?tab=holidays' });
          }
        }
      }
      if (!lv.notModified) {
        const teachers = await t.all(`SELECT id, lower(email) AS email FROM teachers WHERE email IS NOT NULL AND email <> ''`);
        const byEmail = new Map(teachers.map(x => [x.email, x.id]));
        await t.run(`DELETE FROM teacher_leave WHERE source = 'nm_office' AND date_to >= ? AND date_from <= ?`, [from, to]);
        const unmatched = new Map(); const seen = new Map();
        const split = leave.readSplit(lv.data.half_day_split); // NM Office's half-day split ('13:00'); read, never assumed
        for (const e of lv.data.entries || []) {
          const tid = byEmail.get(String(e.email || '').toLowerCase());
          if (!tid) { unmatched.set(String(e.email || '').toLowerCase(), e.name || e.email); continue; }
          const part = ['full', 'first_half', 'second_half'].includes(e.day_part) ? e.day_part : 'full';
          await t.run(`INSERT INTO teacher_leave (teacher_id, date_from, date_to, day_part, half_split, kind, status, source, office_id) VALUES (?,?,?,?,?,?,?, 'nm_office', ?)`,
            [tid, e.from, e.to, part, part === 'full' ? null : split, e.kind === 'unavailable' ? 'unavailable' : 'leave', e.status === 'pending' ? 'pending' : 'approved', e.id]);
          if (e.status !== 'pending') seen.set(Number(e.id), { tid, from: e.from, to: e.to, part, name: e.name, split: part === 'full' ? null : split });
        }
        out.unmatched = [...unmatched.entries()].map(([email, name]) => ({ email, name }));
        // Cases already made for NM Office leave: anything changed or removed is flagged, never undone.
        const cases = await t.all(`SELECT * FROM leave_cases WHERE source = 'nm_office' AND status IN ('open', 'done', 'changed') AND date_to >= ?`, [from]);
        for (const k of cases) {
          const now2 = seen.get(Number(k.office_id));
          const same = now2 && now2.from === k.date_from && now2.to === k.date_to && now2.part === k.day_part && now2.tid === k.teacher_id && (now2.split || null) === (k.half_split || null);
          if (same) { seen.delete(Number(k.office_id)); continue; }
          if (k.status === 'changed' && k.change_note) { if (now2) seen.delete(Number(k.office_id)); continue; }
          const note = now2 ? `Leave changed in NM Office: now ${now2.from} – ${now2.to}${now2.part !== 'full' ? ' (' + now2.part.replace('_', ' ') + ')' : ''}` : 'Leave was cancelled in NM Office';
          await t.run(`UPDATE leave_cases SET status = 'changed', change_note = ? WHERE id = ?`, [note, k.id]);
          await notify(t, mgrs, { kind: 'leave_changed', title: note, body: 'Classes already handled stay as they are. Check the families affected.', link: `#/leave?case=${k.id}` });
          out.changed_cases++;
          if (now2) seen.delete(Number(k.office_id));
        }
        // New approved leave that hits classes: a case for the Manager (no classes change until families answer).
        for (const [officeId, e] of seen) {
          if (e.to < today()) continue;
          const exists = await t.get(`SELECT 1 AS x FROM leave_cases WHERE source = 'nm_office' AND office_id = ?`, [officeId]);
          if (exists) continue;
          const k = await leave.createCase(t, { teacherId: e.tid, from: e.from, to: e.to, dayPart: e.part, split: e.split, source: 'nm_office', officeId });
          if (k.choices) {
            out.leave_cases++;
            await notify(t, mgrs, { kind: 'leave_new', title: `Leave from NM Office: ${e.name} ${e.from} – ${e.to}`, body: `${k.choices} famil${k.choices === 1 ? 'y' : 'ies'} to ask`, link: `#/leave?case=${k.id}` });
          }
        }
      }
      await audit(t, null, 'nm_office', 0, 'synced', null, { reason, versions: v, ...out });
      return out;
    });
    const next = { ...st, versions: v, window_from: from, checked_at: now, synced_at: now, ok: true, message: 'Synced',
      etag_holidays: hol.notModified ? st.etag_holidays : hol.etag, etag_leave: lv.notModified ? st.etag_leave : lv.etag, half_day_split: lv.notModified ? st.half_day_split : leave.readSplit(lv.data.half_day_split), unmatched: result.unmatched, last: result };
    await saveState(db, next);
    return { ok: true, changed: true, ...result };
  } catch (e) {
    // Keep the last copy; show the problem in Leave & holidays.
    await saveState(db, { ...st, checked_at: now, ok: false, message: e.message });
    return { ok: false, message: e.message };
  }
}

/** Safety net: when the copy is older than 15 minutes, check the versions (cheap) and refetch if they changed. */
async function maybeSync(db) {
  if (require('./demo-context').inDemo()) return null;
  if (!configured()) return null;
  const st = await readState(db);
  if (st.checked_at && Date.now() - Date.parse(st.checked_at) < STALE_MS) return null;
  return sync(db, { reason: 'safety net' });
}

/** Checks a change notice: HMAC-SHA256(secret, timestamp + "." + raw body), timestamp under 5 minutes old. */
function verifyNotice(headers, raw) {
  const { secret } = env();
  if (!secret || !raw) return false;
  const ts = String(headers['x-nm-timestamp'] || '');
  if (!/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const want = 'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.`).update(raw).digest('hex');
  const got = String(headers['x-nm-signature'] || '');
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

module.exports = { configured, sync, maybeSync, verifyNotice, readState, setFetch, STALE_MS };
