'use strict';
// Push notifications to phones and computers (Web Push, through the browser; no app store).
// Keys live in Netlify environment variables only: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY (and optionally VAPID_SUBJECT).
// Without them, nothing is sent (the queue is simply cleared) and the "Turn on notifications" card does not show.
//
// Flow: an event queues a push (push_queue, in the event's own transaction), then flush() sends it straight after, or the
// 5-minute job does. Timed class pushes (Join open, class in 10 minutes, update the class, class not started) come
// from classPushes(), called by that job. Nothing is sent in Demo time.
const { inDemo } = require('./demo-context');
const { nowMs } = require('./onboarding');
const { HttpError } = require('./util');

/** Every kind a person can get on their phone, who gets it, and the wording in My notifications. */
const KINDS = {
  join_open: { family: true, label: 'Join is open (a few minutes before each class)' },
  class_started: { family: true, label: 'The teacher has started the class' },
  running_late: { family: true, label: 'The teacher is running late' },
  leave_choice: { family: true, label: 'Teacher on leave: choose a substitute or move the class' },
  class_soon: { roles: ['teacher'], label: 'Your class starts in 10 minutes' },
  class_update: { roles: ['teacher'], label: 'Class time over: please update the class' },
  class_not_started: { roles: ['admin', 'manager'], label: "A teacher hasn't started a class (5+ minutes)" },
  onboarding_urgent: { roles: ['admin', 'manager'], label: "Urgent: a new student's setup is late" },
  group_demo_due: { roles: ['sales'], label: 'Tell a family about the group demo' },
  call_again: { roles: ['admin', 'manager', 'sales'], label: 'Call a family again (on the date you set)' },
  report_card: { roles: ['admin', 'manager', 'teacher'], label: 'Report cards to approve, and approved ones' },
  handover: { roles: ['admin', 'manager', 'teacher'], label: 'Teacher handover: a note to write or read' },
  award: { roles: ['admin', 'manager', 'sales', 'teacher'], label: 'You got an award or a thank-you from a family' },
};
const SOON_MIN = 10;          // class_soon: this many minutes before
const UPDATE_AFTER_MIN = 15;  // class_update: this many minutes after the class ends, if still not updated
const NOT_STARTED_MIN = 5;    // class_not_started: this many minutes after the start time

const kindsFor = owner => Object.entries(KINDS).filter(([, k]) => (owner.family ? k.family : (k.roles || []).includes(owner.role))).map(([kind]) => kind);
const userOwner = id => `u:${id}`;
const familyOwner = id => `f:${id}`;

function config() {
  const pub = process.env.VAPID_PUBLIC_KEY; const priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) return null;
  return { publicKey: pub, privateKey: priv, subject: process.env.VAPID_SUBJECT || 'https://www.nallamalayalam.in/' };
}

// The sender (replaced in tests). Returns { gone: true } when the phone unsubscribed (404/410).
const sender = {
  async send(device, payload, ttl) {
    const c = config(); if (!c) return { skipped: true };
    const webpush = require('web-push');
    try {
      await webpush.sendNotification({ endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } }, JSON.stringify(payload),
        { TTL: ttl, urgency: 'high', vapidDetails: { subject: c.subject, publicKey: c.publicKey, privateKey: c.privateKey }, timeout: 8000 });
      return { ok: true };
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) return { gone: true };
      return { error: e.message };
    }
  },
};

/** Queues one push for each owner (inside the caller's transaction when t is one). Unknown kinds are ignored. */
async function queue(t, owners, kind, { title, body, url, tag, ttl = 3600 }) {
  if (!KINDS[kind]) return 0;
  const list = [...new Set(owners.filter(Boolean))];
  for (const o of list) {
    await t.run('INSERT INTO push_queue (owner, kind, title, body, url, tag, ttl) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [o, kind, String(title).slice(0, 120), body ? String(body).slice(0, 240) : null, url || null, tag || null, ttl]);
  }
  return list.length;
}

/** Sends everything waiting. Real data only (Demo time queues are never sent). Returns how many were delivered. */
async function flush(db) {
  if (inDemo()) return 0;
  const rows = await db.all('SELECT * FROM push_queue ORDER BY id LIMIT 300');
  if (!rows.length) return 0;
  await db.run('DELETE FROM push_queue WHERE id = ANY(?::int[])', [rows.map(r => r.id)]);
  if (!config()) return 0;
  let n = 0;
  const off = new Set((await db.all('SELECT owner, kind FROM push_off WHERE owner = ANY(?::text[])', [[...new Set(rows.map(r => r.owner))]]))
    .map(r => `${r.owner}|${r.kind}`));
  for (const r of rows) {
    if (off.has(`${r.owner}|${r.kind}`)) continue;
    // Old ones (the job was down) are no use any more: "class starts in 10 minutes" an hour late.
    if (Date.now() - Date.parse(r.created_at) > r.ttl * 1000) continue;
    n += await sendTo(db, r.owner, { title: r.title, body: r.body || '', url: r.url || '/', tag: r.tag || r.kind, kind: r.kind }, r.ttl);
  }
  return n;
}

async function sendTo(db, owner, payload, ttl) {
  const devices = await db.all('SELECT * FROM push_devices WHERE owner = ?', [owner]);
  let n = 0;
  for (const d of devices) {
    const r = await sender.send(d, payload, ttl);
    if (r.gone) await db.run('DELETE FROM push_devices WHERE id = ?', [d.id]);
    else if (r.ok) { n++; await db.run('UPDATE push_devices SET last_ok_at = now_iso() WHERE id = ?', [d.id]); }
  }
  return n;
}

/** The family logins for an enrollment (the parent's WhatsApp number, as the family signs in). */
async function familiesOf(db, enrollmentIds) {
  if (!enrollmentIds.length) return [];
  const { canon } = require('./routes/family');
  const rows = await db.all(`SELECT DISTINCT f.id, f.phone_norm, c.phone_norm AS kid_phone FROM enrollments e JOIN students s ON s.id = e.student_id
    JOIN candidates c ON c.id = s.candidate_id JOIN families f ON right(f.phone_norm, 9) = right(c.phone_norm, 9)
    WHERE e.id = ANY(?::int[])`, [enrollmentIds]);
  return [...new Set(rows.filter(r => canon(r.phone_norm) === canon(r.kid_phone)).map(r => familyOwner(r.id)))];
}

// ---- Wording ----
const time12 = s => { const [h, m] = s.slice(11, 16).split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const first = n => String(n || '').split(' ')[0];
const istMs = s => Date.parse(`${s.slice(0, 16)}:00+05:30`);
const istOf = ms => new Date(ms + 330 * 60000).toISOString().slice(0, 16);

/** The teacher started the class: each family in it. */
async function classStarted(t, classIds) {
  const rows = await t.all(`SELECT cl.id, cl.enrollment_id, cl.scheduled_at, c.student_name, te.name AS teacher FROM classes cl
    JOIN teachers te ON te.id = cl.teacher_id JOIN enrollments e ON e.id = cl.enrollment_id JOIN students s ON s.id = e.student_id
    JOIN candidates c ON c.id = s.candidate_id WHERE cl.id = ANY(?::int[])`, [classIds]);
  for (const r of rows) {
    await queue(t, await familiesOf(t, [r.enrollment_id]), 'class_started', {
      title: `${first(r.teacher)} has started ${first(r.student_name)}'s class`, body: 'Tap to open the family home and join.',
      url: '/family', tag: `class-${r.id}`, ttl: 1800,
    });
  }
}

/** The teacher is running late: each family in the class. */
async function runningLate(t, classIds, minutes) {
  const rows = await t.all(`SELECT cl.id, cl.enrollment_id, cl.scheduled_at, c.student_name, te.name AS teacher FROM classes cl
    JOIN teachers te ON te.id = cl.teacher_id JOIN enrollments e ON e.id = cl.enrollment_id JOIN students s ON s.id = e.student_id
    JOIN candidates c ON c.id = s.candidate_id WHERE cl.id = ANY(?::int[])`, [classIds]);
  for (const r of rows) {
    await queue(t, await familiesOf(t, [r.enrollment_id]), 'running_late', {
      title: `${first(r.teacher)} is running about ${minutes} minutes late`,
      body: `${first(r.student_name)}'s ${time12(r.scheduled_at)} IST class starts a little later. Please keep the family home open.`,
      url: '/family', tag: `class-${r.id}`, ttl: 1800,
    });
  }
}

/** A leave case: each 1:1 family that has to choose (substitute or move). */
async function leaveChoices(t, caseId) {
  const rows = await t.all(`SELECT ch.enrollment_id, ch.token, ch.label, te.name AS teacher, k.date_from, k.date_to FROM leave_choices ch
    JOIN leave_cases k ON k.id = ch.case_id JOIN teachers te ON te.id = k.teacher_id
    WHERE ch.case_id = ? AND ch.token IS NOT NULL AND ch.answer IS NULL`, [caseId]);
  const { fmtWhen } = require('./notify');
  for (const r of rows) {
    const when = r.date_from === r.date_to ? fmtWhen(r.date_from) : `${fmtWhen(r.date_from)} – ${fmtWhen(r.date_to)}`;
    await queue(t, await familiesOf(t, [r.enrollment_id]), 'leave_choice', {
      title: `${first(r.teacher)} is on leave: please choose`, body: `${when}. Choose a substitute teacher or move the class to the end of the course.`,
      url: `/c/${r.token}`, tag: `leave-${caseId}`, ttl: 86400,
    });
  }
}

/** Timed class pushes, from the 5-minute job. Each goes once (push_sent). */
async function classPushes(db) {
  const now = nowMs();
  const { joinSettings } = require('./class-day');
  const { open_minutes: openMin } = await joinSettings(db);
  const rows = await db.all(`SELECT cl.id, cl.enrollment_id, cl.teacher_id, cl.scheduled_at, cl.duration_min, cl.status, cl.teacher_started_at, cl.family_joined_at,
      c.student_name, te.name AS teacher, c.family_tz
    FROM classes cl JOIN teachers te ON te.id = cl.teacher_id JOIN enrollments e ON e.id = cl.enrollment_id
    JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
    WHERE cl.status = 'Scheduled' AND cl.scheduled_at >= ? AND cl.scheduled_at <= ?`, [istOf(now - 18 * 3600e3), istOf(now + (SOON_MIN + 6) * 60e3)]);
  const once = async key => !!(await db.get('INSERT INTO push_sent (key) VALUES (?) ON CONFLICT (key) DO NOTHING RETURNING key', [key]));
  const tz = require('./tz');
  let n = 0;
  // Families: Join is open (one each class).
  for (const r of rows) {
    const start = istMs(r.scheduled_at); const end = start + r.duration_min * 60e3; const open = start - openMin * 60e3;
    if (now >= open - 60e3 && now < end && !r.family_joined_at && !r.teacher_started_at && await once(`join:${r.id}`)) {
      const local = tz.familyLabel(r.scheduled_at, r.family_tz);
      n += await queue(db, await familiesOf(db, [r.enrollment_id]), 'join_open', {
        title: `Join is open · ${first(r.student_name)}'s class at ${time12(r.scheduled_at)} IST`, body: `With ${first(r.teacher)}${local ? ` · ${local} your time` : ''}. Tap to join.`,
        url: '/family', tag: `class-${r.id}`, ttl: Math.max(60, Math.round((end - now) / 1000)),
      });
    }
  }
  // Teachers and Managers: per teacher and time (a batch is one class for them).
  const groups = new Map();
  for (const r of rows) { const k = `${r.teacher_id}|${r.scheduled_at.slice(0, 16)}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const teacherUsers = new Map((await db.all('SELECT id, teacher_id FROM users WHERE teacher_id IS NOT NULL AND active = 1')).map(u => [u.teacher_id, u.id]));
  let managers = null;
  for (const [k, g] of groups) {
    const r = g[0]; const start = istMs(r.scheduled_at); const end = start + Math.max(...g.map(x => x.duration_min)) * 60e3;
    const names = g.map(x => first(x.student_name)).join(', ');
    const tu = teacherUsers.get(r.teacher_id);
    if (tu && now >= start - SOON_MIN * 60e3 - 60e3 && now < start && await once(`soon:${k}`)) {
      n += await queue(db, [userOwner(tu)], 'class_soon', { title: `Your class with ${names} starts in ${Math.max(1, Math.round((start - now) / 60e3))} minutes`,
        body: `${time12(r.scheduled_at)} IST. Tap to open Today and start the class.`, url: '/#/today', tag: `class-${r.id}`, ttl: Math.max(60, Math.round((end - now) / 1000)) });
    }
    if (tu && now >= end + UPDATE_AFTER_MIN * 60e3 && now < end + 12 * 3600e3 && await once(`upd:${k}`)) {
      n += await queue(db, [userOwner(tu)], 'class_update', { title: `Please update your ${time12(r.scheduled_at)} class`,
        body: `${names}: the class time is over and it isn't updated yet.`, url: '/#/today', tag: `upd-${r.id}`, ttl: 12 * 3600 });
    }
    if (!g.some(x => x.teacher_started_at) && now >= start + NOT_STARTED_MIN * 60e3 && now < end && await once(`ns:${k}`)) {
      if (!managers) managers = (await db.all(`SELECT id FROM users WHERE role IN ('admin', 'manager') AND active = 1`)).map(u => userOwner(u.id));
      n += await queue(db, managers, 'class_not_started', { title: `${r.teacher} hasn't started the ${time12(r.scheduled_at)} class`,
        body: `${names} · ${NOT_STARTED_MIN}+ minutes after the time.`, url: '/#/today?f=classes', tag: `ns-${r.id}`, ttl: Math.max(60, Math.round((end - now) / 1000)) });
    }
  }
  // Keep push_sent small.
  await db.run('DELETE FROM push_sent WHERE sent_at < ?', [new Date(Date.now() - 3 * 864e5).toISOString()]);
  return n;
}

// ---- Devices and choices (used by the staff and family routes) ----
function deviceLabel(ua) {
  const s = String(ua || '');
  const what = /iphone/i.test(s) ? 'iPhone' : /ipad/i.test(s) ? 'iPad' : /android/i.test(s) ? 'Android phone' : /mac os/i.test(s) ? 'Mac' : /windows/i.test(s) ? 'Windows computer' : 'Computer';
  const br = /edg\//i.test(s) ? 'Edge' : /firefox/i.test(s) ? 'Firefox' : /chrome|crios/i.test(s) ? 'Chrome' : /safari/i.test(s) ? 'Safari' : '';
  return br && !/iphone|ipad/i.test(s) ? `${what} · ${br}` : what;
}
function readSubscription(b) {
  const s = b && b.subscription;
  const ok = s && typeof s.endpoint === 'string' && /^https:\/\//.test(s.endpoint) && s.endpoint.length < 1000 && s.keys
    && typeof s.keys.p256dh === 'string' && typeof s.keys.auth === 'string' && s.keys.p256dh.length < 200 && s.keys.auth.length < 100;
  if (!ok) throw new HttpError(400, 'This browser sent a subscription the app could not read');
  return { endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth };
}
async function addDevice(db, owner, body, ua) {
  const s = readSubscription(body);
  await db.run(`INSERT INTO push_devices (owner, endpoint, p256dh, auth, label) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (endpoint) DO UPDATE SET owner = EXCLUDED.owner, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, label = EXCLUDED.label`,
  [owner, s.endpoint, s.p256dh, s.auth, deviceLabel(ua)]);
}
async function removeDevice(db, owner, endpoint) {
  await db.run('DELETE FROM push_devices WHERE owner = ? AND endpoint = ?', [owner, String(endpoint || '').slice(0, 1000)]);
}
async function prefs(db, ownerKey, who, endpoint) {
  const off = new Set((await db.all('SELECT kind FROM push_off WHERE owner = ?', [ownerKey])).map(r => r.kind));
  const devices = await db.all('SELECT label, created_at, endpoint FROM push_devices WHERE owner = ? ORDER BY id', [ownerKey]);
  return {
    key: config() ? config().publicKey : null,
    kinds: kindsFor(who).map(k => ({ kind: k, label: KINDS[k].label, on: !off.has(k) })),
    devices: devices.map(d => ({ label: d.label || 'Device', since: d.created_at.slice(0, 10), this: !!endpoint && d.endpoint === endpoint })),
  };
}
async function setPrefs(db, ownerKey, who, body) {
  const allowed = kindsFor(who);
  const off = Array.isArray(body && body.off) ? body.off.filter(k => allowed.includes(k)) : [];
  await db.tx(async t => {
    await t.run('DELETE FROM push_off WHERE owner = ?', [ownerKey]);
    for (const k of off) await t.run('INSERT INTO push_off (owner, kind) VALUES (?, ?)', [ownerKey, k]);
  });
}
async function sendTest(db, ownerKey, url) {
  if (!config()) throw new HttpError(409, 'Push notifications are not set up on the server yet');
  const n = await sendTo(db, ownerKey, { title: 'Nalla Malayalam Language Academy: test notification', body: 'Notifications are working on this device. 🙏', url, tag: 'test', kind: 'test' }, 300);
  if (!n) throw new HttpError(409, 'No device received it. Turn notifications on again on this device.');
  return n;
}

module.exports = {
  KINDS, SOON_MIN, UPDATE_AFTER_MIN, NOT_STARTED_MIN, sender, config, queue, flush, familiesOf, userOwner, familyOwner, kindsFor,
  classStarted, runningLate, leaveChoices, classPushes, addDevice, removeDevice, prefs, setPrefs, sendTest, deviceLabel,
};
