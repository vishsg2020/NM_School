'use strict';
// Fee reminders on a schedule (round 3). The app works out each day's reminders; email goes automatically where the
// family has an email address, WhatsApp is one tap (until the WhatsApp Business API is added). Every reminder carries
// the payment link once online payments are live.
const billing = require('./billing');
const paylinks = require('./paylinks');
const { today, addMinutes } = require('./util');
const { DEFAULT_TEMPLATE } = require('./routes/followups');

const KEY = 'reminder_schedule';
const DEFAULTS = { enabled: true, before: 3, on_due: true, after: 3, repeat: 7, max: 4, email: true };
const STAGE_WORD = { Advance: 'advance', Final: 'final', Extra: 'extra-class' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = d => `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN');
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);

async function schedule(db) {
  const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [KEY]);
  let v = {}; try { v = r && r.value ? JSON.parse(r.value) : {}; } catch { v = {}; }
  return { ...DEFAULTS, ...v };
}
function readSchedule(b) {
  const n = (v, lo, hi, d) => { const x = Math.round(Number(v)); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
  return { enabled: !!b.enabled, before: n(b.before, 0, 30, 3), on_due: !!b.on_due, after: n(b.after, 0, 60, 3), repeat: n(b.repeat, 0, 60, 7), max: n(b.max, 1, 20, 4), email: !!b.email };
}

/** Which rule (if any) fires today for a fee due on `due`: 'before' | 'due' | 'after' | 'repeat'. */
function ruleFor(s, due, on = today()) {
  const d = daysBetween(due, on); // negative = before the due date
  if (s.before && d === -s.before) return 'before';
  if (s.on_due && d === 0) return 'due';
  if (s.after && d === s.after) return 'after';
  if (s.repeat && d > s.after && (d - s.after) % s.repeat === 0) return 'repeat';
  return null;
}
const RULE_TEXT = { before: d => `Due in ${d} days`, due: () => 'Due today', after: d => `${d} days overdue`, repeat: d => `${d} days overdue (repeat)` };

/** Today's reminders: pending fees of running courses whose rule fires today, not yet reminded today, under the limit. */
async function dueToday(db) {
  const s = await schedule(db);
  if (!s.enabled) return { schedule: s, rows: [] };
  const on = today();
  const rows = await db.all(`SELECT p.id, p.stage, p.amount, p.date, e.course, c.student_name, c.parent_name, c.phone, c.email, s.id AS student_id,
      (SELECT COUNT(*)::int FROM payment_followups f WHERE f.payment_id = p.id AND f.kind = 'reminder') AS reminders,
      (SELECT string_agg(DISTINCT COALESCE(f.channel, 'whatsapp'), ',') FROM payment_followups f WHERE f.payment_id = p.id AND f.kind = 'reminder' AND f.created_at >= ?) AS sent_today
    FROM payments p JOIN enrollments e ON e.id = p.enrollment_id JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
    WHERE p.status = 'Pending' AND e.status IN ('Active', 'Upcoming', 'Completed') AND s.archived_at IS NULL
      AND p.date BETWEEN ? AND ?`, [new Date(Date.parse(`${on}T00:00:00+05:30`)).toISOString(), addMinutes(`${on}T00:00`, -400 * 1440).slice(0, 10), addMinutes(`${on}T00:00`, 60 * 1440).slice(0, 10)]);
  const out = [];
  for (const r of rows) {
    const rule = ruleFor(s, r.date, on);
    if (!rule) continue;
    const d = Math.abs(daysBetween(r.date, on));
    out.push({ ...r, rule, why: RULE_TEXT[rule](d), done: !!r.sent_today, over_limit: r.reminders >= s.max && !r.sent_today });
  }
  out.sort((a, b) => Number(a.done) - Number(b.done) || a.date.localeCompare(b.date));
  return { schedule: s, rows: out };
}

/** The reminder message (the Settings template), with the payment link when online payments are live. */
async function message(db, p, { base = '', user = null } = {}) {
  const tplRow = await db.get(`SELECT value FROM app_settings WHERE key = 'reminder_template'`);
  const det = await db.get(`SELECT value FROM app_settings WHERE key = 'payment_details'`);
  const tpl = (tplRow && tplRow.value && tplRow.value.trim()) || DEFAULT_TEMPLATE;
  const live = (await billing.liveState(db)).live;
  let link = null;
  if (live) link = await paylinks.ensureLink(db, p.id, { user, base }).catch(() => null);
  const charge = link ? link.amount : await paylinks.chargeFor(db, p);
  const fill = {
    parent: p.parent_name || 'there', student: (p.student_name || '').split(' ')[0], course: p.course || '', stage: STAGE_WORD[p.stage] || p.stage,
    amount: inr(charge), due: p.date < today() ? `was due on ${fmtDate(p.date)}` : `is due on ${fmtDate(p.date)}`,
    payment_details: (det && det.value) || '', pay_link: link ? `Pay online (UPI, cards, net banking): ${link.short_url}` : '',
  };
  let text = tpl.replace(/\{(\w+)\}/g, (m, k) => (k in fill ? fill[k] : m));
  if (link && !tpl.includes('{pay_link}')) text += `\n${fill.pay_link}`;
  return { text: text.split('\n').filter(l => l.trim()).join('\n'), link: link ? link.short_url : null };
}

/** Sends today's email reminders (from 9 AM IST). Called by the scheduled function; safe to call often. */
async function sendScheduledEmails(db, { base = '' } = {}) {
  const now = new Date(Date.now() + 330 * 60000).toISOString().slice(11, 13);
  if (process.env.NOW_OVERRIDE === undefined && Number(now) < 9) return 0;
  const { schedule: s, rows } = await dueToday(db);
  if (!s.email) return 0;
  const { sendEmail } = require('./email');
  let n = 0;
  for (const r of rows.filter(x => x.email && !x.done && !x.over_limit)) {
    if (r.sent_today && r.sent_today.includes('email')) continue;
    const m = await message(db, r, { base });
    const sent = await sendEmail(db, { to: r.email, subject: `Fee reminder: ${r.student_name.split(' ')[0]}'s Malayalam course`, text: m.text }).catch(() => null);
    if (!sent || !sent.sent) continue;
    await db.run(`INSERT INTO payment_followups (payment_id, kind, channel, rule, created_by) VALUES (?, 'reminder', 'email', ?, NULL)`, [r.id, r.rule]);
    n++;
  }
  return n;
}

module.exports = { schedule, readSchedule, ruleFor, dueToday, message, sendScheduledEmails, KEY, DEFAULTS };
