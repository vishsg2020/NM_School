'use strict';
// Best time to call (Calls → Summary & targets, Manager and Admin): the share of calls answered by weekday and hour, in IST,
// in each family's own time, or for one country. Worked out from the call records each time; nothing is stored.
// "Answered" = a call (action Called) whose response is anything but Not Available.

const MIN_CALLS = 200;          // shown once this many calls are logged (all time)
const MIN_CELL = 3;             // a cell with fewer calls is shown as "too few"
const MIN_ADVICE = 12;          // a two-hour window needs this many calls to be advised on
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LONG_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

// Country code → [name, zone, group]. +1 and +61 have several zones: their own zone comes from the family's record only.
const COUNTRIES = [
  ['971', 'UAE', 'Asia/Dubai', 'Gulf'], ['968', 'Oman', 'Asia/Muscat', 'Gulf'], ['974', 'Qatar', 'Asia/Qatar', 'Gulf'],
  ['973', 'Bahrain', 'Asia/Bahrain', 'Gulf'], ['965', 'Kuwait', 'Asia/Kuwait', 'Gulf'], ['966', 'Saudi Arabia', 'Asia/Riyadh', 'Gulf'],
  ['353', 'Ireland', 'Europe/Dublin', 'Europe'], ['44', 'UK', 'Europe/London', 'UK'], ['49', 'Germany', 'Europe/Berlin', 'Europe'],
  ['65', 'Singapore', 'Asia/Singapore', 'Singapore & Malaysia'], ['60', 'Malaysia', 'Asia/Kuala_Lumpur', 'Singapore & Malaysia'],
  ['64', 'New Zealand', 'Pacific/Auckland', 'Australia & NZ'], ['61', 'Australia', null, 'Australia & NZ'],
  ['1', 'US / Canada', null, 'US & Canada'], ['91', 'India', 'Asia/Kolkata', 'India'],
];

/** The country of a phone number (by its code); a number without + or 00 is Indian. */
function countryOf(phone) {
  const s = String(phone || '').trim();
  if (!s) return null;
  if (!/^(\+|00)/.test(s)) return COUNTRIES.find(c => c[0] === '91');
  const d = s.replace(/\D/g, '').replace(/^00/, '');
  return COUNTRIES.find(c => d.startsWith(c[0])) || null;
}

const fmts = new Map();
/** Weekday (0 = Monday) and hour of a UTC time in a zone. */
function slot(iso, zone) {
  let f = fmts.get(zone);
  if (!f) { f = new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short', hour: '2-digit', hourCycle: 'h23' }); fmts.set(zone, f); }
  const p = Object.fromEntries(f.formatToParts(new Date(iso)).map(x => [x.type, x.value]));
  return { day: DAYS.indexOf(p.weekday), hour: Number(p.hour) % 24 };
}

const hourName = h => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const span = h => `${h % 12 || 12}–${(h + 2) % 12 || 12} ${(h + 2) % 24 < 12 ? 'AM' : 'PM'}`;

function grid(calls) {
  const cells = {};
  for (const c of calls) {
    const k = `${c.day}-${c.hour}`;
    const x = cells[k] || (cells[k] = { day: c.day, hour: c.hour, calls: 0, answered: 0 });
    x.calls++; if (c.answered) x.answered++;
  }
  return Object.values(cells).map(x => ({ ...x, pct: x.calls >= MIN_CELL ? Math.round((x.answered / x.calls) * 100) : null }))
    .sort((a, b) => a.day - b.day || a.hour - b.hour);
}

/** Best (and worst) two-hour window on one weekday, among windows with enough calls. */
function windows(calls) {
  const by = {};
  for (const c of calls) for (const start of [c.hour - 1, c.hour]) {
    if (start < 0 || start > 22) continue;
    const k = `${c.day}-${start}`;
    const x = by[k] || (by[k] = { day: c.day, start, calls: 0, answered: 0 });
    x.calls++; if (c.answered) x.answered++;
  }
  const ok = Object.values(by).filter(w => w.calls >= MIN_ADVICE).map(w => ({ ...w, pct: Math.round((w.answered / w.calls) * 100) }));
  ok.sort((a, b) => b.pct - a.pct || b.calls - a.calls);
  return { best: ok[0] || null, worst: ok.length > 1 ? ok[ok.length - 1] : null };
}

/**
 * rows: { called_at (UTC ISO), response, phone, family_tz, rep_id }.
 * view: 'ist' | 'family' | 'country'; country: a code such as '971' (view 'country').
 */
function bestTimes(rows, { view = 'ist', country = null } = {}) {
  const all = rows.map(r => {
    const ctry = countryOf(r.phone);
    const zone = r.family_tz || (ctry && ctry[2]) || null;
    return { at: r.called_at, answered: r.response !== 'Not Available', ctry, zone };
  });
  const zoneFor = c => (view === 'ist' ? 'Asia/Kolkata' : c.zone);
  let use = all;
  if (view === 'country') use = all.filter(c => c.ctry && c.ctry[0] === country);
  const placed = use.filter(c => zoneFor(c)).map(c => ({ ...c, ...slot(c.at, zoneFor(c)) }));
  const skipped = use.length - placed.length;

  // Advice: for each group of countries, its best two hours in the families' own time; and the weakest slot in IST.
  const advice = [];
  const groups = {};
  for (const c of all) if (c.zone && c.ctry) (groups[c.ctry[3]] = groups[c.ctry[3]] || []).push({ ...c, ...slot(c.at, c.zone) });
  const ranked = Object.entries(groups).sort((a, b) => b[1].length - a[1].length).slice(0, 3);
  for (const [g, list] of ranked) {
    const w = windows(list).best;
    if (w) advice.push(`${g} families answer most on ${LONG_DAYS[w.day]}, ${span(w.start)} their time (${w.pct}% of ${w.calls} calls).`);
  }
  const ist = windows(all.map(c => ({ ...c, ...slot(c.at, 'Asia/Kolkata') })));
  if (ist.worst && ist.best && ist.worst.pct < ist.best.pct - 15) advice.push(`Fewest answers: ${LONG_DAYS[ist.worst.day]}, ${span(ist.worst.start)} IST (${ist.worst.pct}%).`);

  const countries = [...new Map(all.filter(c => c.ctry).map(c => [c.ctry[0], c.ctry[1]])).entries()]
    .map(([code, name]) => ({ code, name, calls: all.filter(c => c.ctry && c.ctry[0] === code).length })).sort((a, b) => b.calls - a.calls);
  const answered = placed.filter(c => c.answered).length;
  return {
    view, country, calls: placed.length, answered, pct: placed.length ? Math.round((answered / placed.length) * 100) : null,
    skipped, cells: grid(placed), advice, countries, days: DAYS,
    hours: placed.length ? [Math.min(...placed.map(c => c.hour)), Math.max(...placed.map(c => c.hour))] : null,
  };
}

module.exports = { bestTimes, countryOf, MIN_CALLS, MIN_CELL, hourName };
