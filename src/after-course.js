'use strict';
// After the course (Settings → General → After the course): the KVS Bundles coupon (one code for everyone, made on the
// website), the WhatsApp community link, the course-complete message and whether to ask families about events.
const { str, int, bad } = require('./util');

const KEY = 'after_course';
const SHOP = 'https://www.nallamalayalam.in/books';
const DEFAULT_MESSAGE = `*Congratulations, {student}!* 🎉 You've finished the {course} course at Nalla Malayalam Language Academy.
{coupon_line}
{community_line}
📅 Would you like to hear about our events and workshops? Tell us here: {page_link}`;
const DEFAULTS = { coupon_code: '', offer: '', valid_days: 0, shop_url: SHOP, community_url: '', message: DEFAULT_MESSAGE, ask_events: true };

async function settings(db) {
  const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [KEY]);
  let v = {}; try { v = r && r.value ? JSON.parse(r.value) : {}; } catch { v = {}; }
  return { ...DEFAULTS, ...v, message: v.message || DEFAULT_MESSAGE, shop_url: v.shop_url || SHOP };
}
function readSettings(b) {
  const url = (v, name) => {
    const s = str(v, { max: 300, name }) || '';
    if (s && !/^https:\/\/\S+$/.test(s)) throw bad(`${name} should start with https://`, { field: name });
    return s;
  };
  const out = {
    coupon_code: (str(b.coupon_code, { max: 40, name: 'Coupon code' }) || '').toUpperCase(),
    offer: str(b.offer, { max: 120, name: 'Offer' }) || '',
    valid_days: int(b.valid_days === '' || b.valid_days == null ? 0 : b.valid_days, { min: 0, max: 365, name: 'Valid for (days)' }),
    shop_url: url(b.shop_url, 'Shop link') || SHOP,
    community_url: url(b.community_url, 'WhatsApp community link'),
    message: str(b.message, { max: 2000, name: 'Message' }) || DEFAULT_MESSAGE,
    ask_events: b.ask_events === true || b.ask_events === 'true' || b.ask_events === 'on',
  };
  if (out.coupon_code && !/^[A-Z0-9-]{3,40}$/.test(out.coupon_code)) throw bad('Coupon code: letters, numbers and - only', { field: 'Coupon code' });
  if (out.coupon_code && !out.offer) throw bad('Say what the coupon gives, e.g. 15% off any KVS Bundle', { field: 'Offer' });
  return out;
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const longDate = d => `${Number(d.slice(8, 10))} ${MON[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

/** The coupon as the family sees it, for a course finished on `doneOn` (null when no coupon is set). */
function coupon(s, doneOn) {
  if (!s.coupon_code) return null;
  return { code: s.coupon_code, offer: s.offer, shop_url: s.shop_url, valid_until: s.valid_days && doneOn ? addDays(doneOn, s.valid_days) : null };
}
/** The course-complete WhatsApp message. */
function message(s, { student, course, doneOn, pageLink }) {
  const c = coupon(s, doneOn);
  const vals = {
    student, course, page_link: pageLink || '',
    coupon_line: c ? `🎁 Your gift: ${c.offer} with code *${c.code}* at ${c.shop_url}${c.valid_until ? ` (until ${longDate(c.valid_until)})` : ''}.` : '',
    community_line: s.community_url ? `👨‍👩‍👧 Join our WhatsApp community: ${s.community_url}` : '',
    coupon_code: c ? c.code : '', offer: c ? c.offer : '', shop_link: s.shop_url, community_link: s.community_url,
  };
  return s.message.replace(/\{(\w+)\}/g, (m, k) => (k in vals ? vals[k] : m)).split('\n').filter(l => l.trim()).join('\n');
}
/** Did this course finish, and on which day (the last completed class)? */
async function finishedOn(h, e) {
  if (!(e.completed_classes >= e.total_classes || e.status === 'Completed')) return null;
  const r = await h.get(`SELECT MAX(substr(scheduled_at,1,10)) AS d FROM classes WHERE enrollment_id = ? AND status = 'Completed'`, [e.id]);
  return (r && r.d) || e.end_date || null;
}
const CHANNELS = ['whatsapp', 'email', 'call'];

module.exports = { KEY, DEFAULTS, DEFAULT_MESSAGE, settings, readSettings, coupon, message, finishedOn, CHANNELS, longDate };
