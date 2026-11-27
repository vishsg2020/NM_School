'use strict';
// Fee card (Settings → Payments & receipts → Fees): per-class rates, the usual package, course names and the
// "Fees & courses" message the team sends to families. The admission form works out the fee from it.
// Fees already agreed on an enrollment never change when the card changes.
const { bad, str, int } = require('./util');

const KEY = 'fee_card';
const COURSE_KEYS = ['Starter', 'Reader', 'Writer', 'Malayalam Master'];

const DEFAULT_MESSAGE = `*Nalla Malayalam Language Academy*
Fees and courses

*One to one:* ₹{rate_1to1} per class · {package} classes: ₹{package_1to1}
*Small batch of 3:* ₹{rate_batch3} per student, per class · {package} classes: ₹{package_batch3} (save ₹{save_batch3})
Classes run {per_week} days a week. A typical package is {package} classes, about {weeks} weeks.

*Courses:*
{courses}

*Extras:* +₹{outside_extra} per class for 1:1 outside 9 AM–9 PM · Weekend special 1:1: ₹{rate_weekend} per class

Not sure where to begin? We will suggest the right course and teacher.

WhatsApp / Call: +91 96452 09001 (https://wa.me/919645209001)
Website: https://www.nallamalayalam.in/
Parents' stories: {stories_link}
Instagram: https://www.instagram.com/nallamalayalam`;

const DEFAULTS = {
  rate_1to1: 225, rate_batch3: 160, rate_batch10: 80, rate_weekend: 350, outside_extra: 50,
  package: 25, per_week: 5,
  courses: [
    { key: 'Starter', name: 'Foundation (Starter)', text: "for those who don't know the Malayalam letters yet" },
    { key: 'Reader', name: 'Reader', text: 'knows the letters; learns to read words fluently' },
    { key: 'Writer', name: 'Writer', text: 'reads well; learns to write' },
    { key: 'Malayalam Master', name: 'Malayalam Master', text: 'reads and writes; builds vocabulary and comprehension' },
  ],
  message: DEFAULT_MESSAGE,
};

async function card(db) {
  const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [KEY]);
  let v = {}; try { v = r && r.value ? JSON.parse(r.value) : {}; } catch { v = {}; }
  const courses = COURSE_KEYS.map((k, i) => ({ ...DEFAULTS.courses[i], ...((v.courses || []).find(c => c.key === k) || {}), key: k }));
  return { ...DEFAULTS, ...v, courses, message: v.message || DEFAULT_MESSAGE };
}

function readCard(b) {
  const rate = (k, name, max = 100_000) => int(b[k], { min: 1, max, required: true, name });
  const out = {
    rate_1to1: rate('rate_1to1', 'One to one (1:1)'),
    rate_batch3: rate('rate_batch3', 'Small batch of 3'),
    rate_batch10: rate('rate_batch10', 'Batch of 10'),
    rate_weekend: rate('rate_weekend', 'Weekend special 1:1'),
    outside_extra: int(b.outside_extra, { min: 0, max: 100_000, required: true, name: 'Outside 9 AM–9 PM extra' }),
    package: int(b.package, { min: 1, max: 500, required: true, name: 'Usual package (classes)' }),
    per_week: int(b.per_week, { min: 1, max: 7, required: true, name: 'Classes a week' }),
    courses: COURSE_KEYS.map((k, i) => {
      const c = (Array.isArray(b.courses) ? b.courses : []).find(x => x && x.key === k) || {};
      return { key: k, name: str(c.name, { max: 60, name: `Course ${i + 1} name` }) || DEFAULTS.courses[i].name, text: c.text === undefined ? DEFAULTS.courses[i].text : (str(c.text, { max: 400, name: `Course ${i + 1} description` }) || '') };
    }),
    message: str(b.message, { max: 3000, name: 'Message' }) || DEFAULT_MESSAGE,
  };
  if (!out.message.trim()) throw bad('The message cannot be empty', { field: 'Message' });
  return out;
}

const fmt = n => Number(n || 0).toLocaleString('en-IN');

/** Per-class rate for an admission: mode '1:1' | '3:1' | '10:1', weekend special, outside 9 AM–9 PM (1:1 only). */
function rateFor(c, { mode = '1:1', weekend = false, outside = false } = {}) {
  if (mode === '3:1') return c.rate_batch3;
  if (mode === '10:1') return c.rate_batch10;
  if (weekend) return c.rate_weekend;
  return c.rate_1to1 + (outside ? c.outside_extra : 0);
}

/** The "Fees & courses" message with the amounts filled in. */
function message(c, { storiesLink }) {
  const vals = {
    rate_1to1: fmt(c.rate_1to1), rate_batch3: fmt(c.rate_batch3), rate_batch10: fmt(c.rate_batch10), rate_weekend: fmt(c.rate_weekend),
    outside_extra: fmt(c.outside_extra), package: c.package, per_week: c.per_week, weeks: Math.ceil(c.package / c.per_week),
    package_1to1: fmt(c.package * c.rate_1to1), package_batch3: fmt(c.package * c.rate_batch3), package_batch10: fmt(c.package * c.rate_batch10),
    save_batch3: fmt(c.package * (c.rate_1to1 - c.rate_batch3)),
    courses: c.courses.map((x, i) => `${i + 1}. ${x.name}${x.text ? ' – ' + x.text : ''}`).join('\n'),
    stories_link: storiesLink,
  };
  return c.message.replace(/\{(\w+)\}/g, (m, k) => (k in vals ? String(vals[k]) : m));
}

module.exports = { KEY, DEFAULTS, DEFAULT_MESSAGE, card, readCard, rateFor, message };
