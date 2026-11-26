'use strict';
// Family time zones. School times are always IST; the family's own time is shown next to them.
// Keep this list in step with public/js/tz.js.
const ZONES = [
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
const isZone = z => ZONES.some(x => x[0] === z);
const shortName = z => (ZONES.find(x => x[0] === z) || [null, null, z])[2];

/** The family's local time for a school (IST) date-time 'YYYY-MM-DDTHH:MM'. Returns { time: 'HH:MM', date: 'YYYY-MM-DD' }. */
function toZone(istDateTime, zone) {
  const [d, t] = istDateTime.split('T');
  const ms = Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), +t.slice(0, 2), +t.slice(3, 5)) - IST_OFFSET_MIN * 60000;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).map(p => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}
const clock12 = hm => { const h = +hm.slice(0, 2); return `${h % 12 || 12}:${hm.slice(3, 5)} ${h < 12 ? 'AM' : 'PM'}`; };

/** "5:30 PM Dubai" (with "(Mon)" when the family's day differs). Empty for India or no zone. */
function familyLabel(istDateTime, zone) {
  if (!zone || zone === 'Asia/Kolkata' || !isZone(zone)) return '';
  const r = toZone(istDateTime, zone);
  const shift = r.date !== istDateTime.slice(0, 10)
    ? ` (${new Date(r.date + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })})` : '';
  return `${clock12(r.time)} ${shortName(zone)}${shift}`;
}

module.exports = { ZONES, isZone, shortName, toZone, familyLabel, clock12 };
