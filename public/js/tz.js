// Family time zones. School times are always IST; the family's own time is shown next to them.
// Keep this list in step with src/tz.js.
export const ZONES = [
  ['Asia/Kolkata', 'India (IST)', 'India'],
  ['Asia/Dubai', 'UAE (Dubai)', 'Dubai'],
  ['Asia/Muscat', 'Oman', 'Oman'],
  ['Asia/Qatar', 'Qatar', 'Qatar'],
  ['Asia/Bahrain', 'Bahrain', 'Bahrain'],
  ['Asia/Kuwait', 'Kuwait', 'Kuwait'],
  ['Asia/Riyadh', 'Saudi Arabia', 'Saudi'],
  ['Asia/Singapore', 'Singapore', 'Singapore'],
  ['Asia/Kuala_Lumpur', 'Malaysia', 'Malaysia'],
  ['Europe/London', 'UK (London)', 'London'],
  ['Europe/Dublin', 'Ireland', 'Ireland'],
  ['Europe/Berlin', 'Central Europe (Berlin)', 'Berlin'],
  ['America/New_York', 'US / Canada East (New York, Toronto)', 'New York'],
  ['America/Chicago', 'US Central (Chicago, Dallas)', 'Chicago'],
  ['America/Denver', 'US Mountain (Denver)', 'Denver'],
  ['America/Los_Angeles', 'US / Canada West (California, Vancouver)', 'California'],
  ['Australia/Sydney', 'Australia East (Sydney, Melbourne)', 'Sydney'],
  ['Australia/Brisbane', 'Australia (Brisbane)', 'Brisbane'],
  ['Australia/Perth', 'Australia West (Perth)', 'Perth'],
  ['Pacific/Auckland', 'New Zealand', 'New Zealand'],
];
const IST_OFFSET_MIN = 330;
export const isZone = z => ZONES.some(x => x[0] === z);
export const shortName = z => (ZONES.find(x => x[0] === z) || [null, null, z])[2];
const isIndia = z => !z || z === 'Asia/Kolkata' || !isZone(z);

// Country code → zone. Countries with several zones (+1, +61) are left for the person to choose.
const PREFIXES = [['971', 'Asia/Dubai'], ['968', 'Asia/Muscat'], ['974', 'Asia/Qatar'], ['973', 'Asia/Bahrain'], ['965', 'Asia/Kuwait'],
  ['966', 'Asia/Riyadh'], ['353', 'Europe/Dublin'], ['91', 'Asia/Kolkata'], ['65', 'Asia/Singapore'], ['60', 'Asia/Kuala_Lumpur'],
  ['44', 'Europe/London'], ['49', 'Europe/Berlin'], ['64', 'Pacific/Auckland']];
/** Guess the family's zone from a phone number. Returns { zone } or { ask: 'US / Canada' } or null. */
export function guessZone(phone) {
  const s = String(phone || '').trim();
  if (!/^(\+|00)/.test(s)) return null; // a local number: India
  const d = s.replace(/\D/g, '').replace(/^00/, '');
  if (d.startsWith('1')) return { ask: 'US / Canada' };
  if (d.startsWith('61')) return { ask: 'Australia' };
  const hit = PREFIXES.find(([p]) => d.startsWith(p));
  return hit ? { zone: hit[1] } : null;
}

const pad = n => String(n).padStart(2, '0');
function parts(ms, zone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
const istMs = dt => Date.UTC(+dt.slice(0, 4), +dt.slice(5, 7) - 1, +dt.slice(8, 10), +dt.slice(11, 13), +dt.slice(14, 16)) - IST_OFFSET_MIN * 60000;
const todayIst = () => new Date(Date.now() + IST_OFFSET_MIN * 60000).toISOString().slice(0, 10);
export const clock12 = hm => { const h = +hm.slice(0, 2); return `${h % 12 || 12}:${hm.slice(3, 5)} ${h < 12 ? 'AM' : 'PM'}`; };

/** Family's local { date, time } for a school date-time 'YYYY-MM-DDTHH:MM' (or a bare 'HH:MM', taken as today). */
export function toZone(ist, zone) {
  const dt = ist.length === 5 ? `${todayIst()}T${ist}` : ist;
  return parts(istMs(dt), zone);
}
/** School (IST) time 'HH:MM' for a family-local 'HH:MM' today. */
export function fromZone(local, zone) {
  // Find the offset of the zone today, then shift.
  const d = todayIst();
  const probe = parts(istMs(`${d}T12:00`), zone);
  const off = ((+probe.time.slice(0, 2) * 60 + +probe.time.slice(3)) - 12 * 60) + (probe.date > d ? 1440 : probe.date < d ? -1440 : 0);
  let m = (+local.slice(0, 2) * 60 + +local.slice(3, 5) - off) % 1440; if (m < 0) m += 1440;
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}
/** "5:30 PM Dubai" ("(Mon)" added when the family's day differs). Empty for India / no zone. */
export function familyLabel(ist, zone) {
  if (isIndia(zone) || !ist) return '';
  const dt = ist.length === 5 ? `${todayIst()}T${ist}` : ist;
  const r = parts(istMs(dt), zone);
  const shift = r.date !== dt.slice(0, 10) ? ` (${new Date(r.date + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })})` : '';
  return `${clock12(r.time)} ${shortName(zone)}${shift}`;
}
/** " (5:30 PM Dubai)" or "" — to append after an IST time. */
export const familyAfter = (ist, zone) => { const l = familyLabel(ist, zone); return l ? ` (${l})` : ''; };
export const zoneOptions = (sel) => ZONES.map(([z, l]) => `<option value="${z}"${z === (sel || 'Asia/Kolkata') ? ' selected' : ''}>${l}</option>`).join('');
