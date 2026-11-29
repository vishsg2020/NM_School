'use strict';

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra || {};
  }
}
const bad = (msg, extra) => new HttpError(400, msg, extra);
const notFound = (what = 'Record') => new HttpError(404, `${what} not found`);
const forbidden = (msg = 'You do not have permission for this action') => new HttpError(403, msg);
const conflict = (msg, extra) => new HttpError(409, msg, extra);
const unprocessable = (msg, extra) => new HttpError(422, msg, extra);

const TZ = process.env.APP_TZ || 'Asia/Kolkata';

/** Local date/time parts in the school's timezone. */
function nowParts(d = new Date()) {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const p = Object.fromEntries(f.formatToParts(d).map(x => [x.type, x.value]));
  const hour = p.hour === '24' ? '00' : p.hour;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${hour}:${p.minute}`, month: `${p.year}-${p.month}` };
}
// Tests may pin "today" with TODAY_OVERRIDE.
const today = () => process.env.TODAY_OVERRIDE || nowParts().date;
const thisMonth = () => today().slice(0, 7);

const RE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RE_DT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const RE_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function isValidDate(s) {
  if (typeof s !== 'string' || !RE_DATE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}
function isValidDateTime(s) {
  return typeof s === 'string' && RE_DT.test(s) && isValidDate(s.slice(0, 10)) && RE_TIME.test(s.slice(11));
}
const isValidTime = s => typeof s === 'string' && RE_TIME.test(s);
const weekdayOf = date => new Date(date.slice(0, 10) + 'T00:00:00Z').getUTCDay();

function addMinutes(dt, mins) {
  const d = new Date(dt + ':00Z');
  d.setUTCMinutes(d.getUTCMinutes() + mins);
  return d.toISOString().slice(0, 16);
}
/** 'YYYY-MM-DD' plus n days (n may be negative). */
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
/** Whole days from date a to date b ('YYYY-MM-DD'). */
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** The site address a request came in on (for links in messages). */
const baseUrl = req => `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host')}`;
const isEmail = s => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || ''));
const minutesOf = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

function str(v, { max = 500, required = false, name = 'Field' } = {}) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string' && typeof v !== 'number') throw bad(`${name} must be text`);
  v = String(v).trim();
  if (required && !v) throw bad(`${name} is required`, { field: name });
  if (v.length > max) throw bad(`${name} is too long (max ${max} characters)`, { field: name });
  return v || null;
}
function int(v, { min = -Infinity, max = Infinity, required = false, name = 'Field' } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw bad(`${name} is required`, { field: name });
    return null;
  }
  const n = Number(v);
  if (!Number.isInteger(n)) throw bad(`${name} must be a whole number`, { field: name });
  if (n < min || n > max) throw bad(`${name} must be between ${min} and ${max}`, { field: name });
  return n;
}
function oneOf(v, list, { required = false, name = 'Field' } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw bad(`${name} is required`, { field: name });
    return null;
  }
  if (!list.includes(v)) throw bad(`${name} must be one of: ${list.join(', ')}`, { field: name });
  return v;
}
/** Route/query id: a positive integer, or -1 (matches nothing) for anything else. */
const idParam = v => (/^\d{1,9}$/.test(String(v ?? '')) ? Number(v) : -1);
function bool(v) { return v === true || v === 1 || v === '1' || v === 'true'; }

const normPhone = p => String(p || '').replace(/\D/g, '').replace(/^0+/, '');
const normName = n => String(n || '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Class dates from `start` on the given weekdays (0=Sun..6=Sat), `count` of them, skipping dates in `skip` (closed holidays). */
function projectDates(start, days, count, skip = null) {
  const set = new Set(days); const out = [];
  if (!set.size || !count) return out;
  let d = start;
  for (let i = 0; out.length < count && i < 7 * 1100; i++) {
    if (set.has(weekdayOf(d)) && !(skip && skip.has(d))) out.push(d);
    d = addMinutes(`${d}T00:00`, 1440).slice(0, 10);
  }
  return out;
}

// Verhoeff checksum (used by Aadhaar numbers) — catches most typing mistakes.
const VD = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],
  [5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const VP = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],
  [4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
function isValidAadhaar(n) {
  if (!/^[2-9][0-9]{11}$/.test(n)) return false;
  let c = 0;
  [...n].reverse().forEach((ch, i) => { c = VD[c][VP[i % 8][Number(ch)]]; });
  return c === 0;
}

/** SQL for the IST calendar day of a stored UTC timestamp (text like 2026-11-17T19:00:00.000Z). India has no DST. */
const istDay = col => `to_char((${col})::timestamp + interval '330 minutes', 'YYYY-MM-DD')`;

function inr(n) {
  return '₹' + Number(n || 0).toLocaleString('en-IN');
}

// Group class formats: one class shared by several students (counted as one session for the teacher).
const GROUP_FORMATS = ['3:1', '10:1'];
const isGroup = f => GROUP_FORMATS.includes(f);
// Most students one group can hold.
const GROUP_CAP = { '3:1': 3, '10:1': 10 };

module.exports = {
  GROUP_FORMATS, GROUP_CAP, isGroup,
  HttpError, bad, notFound, forbidden, conflict, unprocessable,
  TZ, nowParts, today, thisMonth, isValidDate, isValidDateTime, isValidTime, weekdayOf,
  addMinutes, addDays, daysBetween, MONTHS, MONTHS_LONG, baseUrl, isEmail, minutesOf, str, int, oneOf, bool, idParam, normPhone, normName, inr, istDay, projectDates, isValidAadhaar,
};
