'use strict';
// Class day: the next class for a student (countdown and Join on the family home and the student page),
// when Join opens, and the class calendar (.ics) a family can add to their phone.
const tz = require('./tz');
const { nowMs } = require('./onboarding');

const JOIN_KEY = 'class_join';
const JOIN_DEFAULT = 5; // Join opens this many minutes before the class (Settings → General → Classes)
const istMs = s => Date.parse(`${s.slice(0, 16)}:00+05:30`);
const istOf = ms => new Date(ms + 330 * 60000).toISOString().slice(0, 16);

async function joinSettings(db) {
  const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [JOIN_KEY]).catch(() => null);
  let v = {}; try { v = r && r.value ? JSON.parse(r.value) : {}; } catch { v = {}; }
  const open = Number(v.open_minutes);
  return { open_minutes: Number.isInteger(open) && open >= 1 && open <= 30 ? open : JOIN_DEFAULT };
}

/** The class running now or the next one (Scheduled, or Completed but still within its time), with the Join window. */
async function nextClass(db, e) {
  const now = nowMs();
  const { open_minutes: openMin } = await joinSettings(db);
  // Look a little back so a running class (up to 4 hours long) is found too.
  const rows = await db.all(`SELECT cl.id, cl.scheduled_at, cl.duration_min, cl.status, cl.family_joined_at, cl.join_confirmed, cl.teacher_started_at,
      cl.late_minutes, t.name AS teacher
    FROM classes cl JOIN teachers t ON t.id = cl.teacher_id
    WHERE cl.enrollment_id = ? AND cl.status IN ('Scheduled', 'Completed') AND cl.scheduled_at >= ?
    ORDER BY cl.scheduled_at LIMIT 6`, [e.id, istOf(now - 4 * 3600e3)]);
  const c = rows.find(r => istMs(r.scheduled_at) + r.duration_min * 60e3 > now && (r.status === 'Scheduled' || istMs(r.scheduled_at) <= now));
  if (!c) return { now, open_minutes: openMin, next: null };
  const start = istMs(c.scheduled_at); const end = start + c.duration_min * 60e3; const open = start - openMin * 60e3;
  const isOpen = now >= open && now < end;
  return {
    now, open_minutes: openMin,
    next: {
      class_id: c.id, at: c.scheduled_at.slice(0, 16), minutes: c.duration_min, start_ms: start, end_ms: end, open_ms: open,
      running: now >= start && now < end, open: isOpen,
      teacher: c.teacher, substitute: c.teacher !== e.teacher_name ? c.teacher : null,
      local: tz.familyLabel(c.scheduled_at, e.family_tz) || null,
      joined_at: c.family_joined_at || null,
      // The teacher's side: started the class, saw the family in the Meet (yes / not yet), running late.
      teacher_started: !!c.teacher_started_at, join_confirmed: c.join_confirmed || null, late_minutes: c.late_minutes || null,
      // The Meet link only once Join is open, so the button is the way in.
      meet_link: isOpen ? e.meet_link || null : null,
    },
  };
}

// ---- Calendar (.ics): every class from 30 days ago on, in UTC; phones show it in their own time zone. ----
const icsEsc = s => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const icsTime = ms => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const fold = line => { const out = []; let s = line; while (s.length > 74) { out.push(s.slice(0, 74)); s = ' ' + s.slice(74); } out.push(s); return out.join('\r\n'); };

async function calendar(db, e, pageUrl) {
  const since = istOf(nowMs() - 30 * 864e5);
  const rows = await db.all(`SELECT cl.id, cl.scheduled_at, cl.duration_min, cl.status, t.name AS teacher
    FROM classes cl JOIN teachers t ON t.id = cl.teacher_id
    WHERE cl.enrollment_id = ? AND cl.status IN ('Scheduled', 'Completed') AND cl.scheduled_at >= ? ORDER BY cl.scheduled_at`, [e.id, since]);
  const who = e.first_name || String(e.student_name || '').split(' ')[0];
  const stamp = icsTime(nowMs());
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Nalla Malayalam Language Academy//Classes//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsEsc(`${who}'s Malayalam classes`)}`, 'X-PUBLISHED-TTL:PT6H', 'REFRESH-INTERVAL;VALUE=DURATION:PT6H'];
  for (const c of rows) {
    const start = istMs(c.scheduled_at);
    lines.push('BEGIN:VEVENT', `UID:nm-class-${c.id}@nallamalayalam.in`, `DTSTAMP:${stamp}`, `DTSTART:${icsTime(start)}`, `DTEND:${icsTime(start + c.duration_min * 60e3)}`,
      `SUMMARY:${icsEsc(`Malayalam class · ${e.course} with ${c.teacher}`)}`,
      `DESCRIPTION:${icsEsc(`Join from ${who}'s class page: ${pageUrl}`)}`, `URL:${pageUrl}`,
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Malayalam class in 15 minutes', 'TRIGGER:-PT15M', 'END:VALARM', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

module.exports = { JOIN_KEY, JOIN_DEFAULT, joinSettings, nextClass, calendar, istMs, istOf };
