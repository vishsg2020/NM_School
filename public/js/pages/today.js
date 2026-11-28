// Today (menu, under Dashboard): what needs doing for a day, in three columns: Overdue · do first, Today, Coming up · get ready.
// Each card has its kind (coloured edge) and one button. The day can be moved with ‹ › or picked.
import { get, esc, html, raw, fmtTime, todayLocal, addDays, go, toast, drawer, api, onSubmit } from '../core.js';
import { familyAfter } from '../tz.js';
import { activityForm } from './classes.js';
import { paymentForm, sendReminder } from './admissions.js';

const KIND = { class: 'cl', fee: 'fe', demo: 'de', call: 'ca', course: 'co', paused: 'pa', risk: 'rk', other: 'ot' };
const COLS = [['overdue', 'Overdue', 'do first'], ['today', 'Today', ''], ['upcoming', 'Coming up', 'get ready']];
const LONG = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const SHORT = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN');

/** When, on the card's top right: a time for the chosen day, otherwise the date. */
function whenText(x, day) {
  if (x.late) return `<span class="late">${esc(x.late)}</span>`;
  if (!x.at) return '';
  const d = x.at.slice(0, 10);
  const tm = x.at.length > 10 ? fmtTime(x.at.slice(11, 16)) : '';
  return `<span class="small muted">${esc(d === day ? (tm || 'today') : `${SHORT(d)}${tm ? ' ' + tm : ''}`)}</span>`;
}
function button(x) {
  const a = x.action;
  if (a.type === 'class') return `<button class="btn small primary" type="button" data-class="${a.id}">Update class</button>`;
  if (a.type === 'risk') return `<div class="row tc-btns"><a class="btn small" href="#/student/${a.id}">Open</a><button class="btn small primary" type="button" data-called="${a.id}">Called the family</button></div>`;
  if (a.type === 'fee') return `<div class="row tc-btns"><button class="btn small" type="button" data-remind="${a.id}">Remind</button><button class="btn small primary" type="button" data-paid="${a.id}">Mark paid</button></div>`;
  const href = { candidate: `#/candidate/${a.id}`, lead: `#/lead/${a.id}`, student: `#/student/${a.id}`, leave: `#/leave?case=${a.id}` }[a.type];
  const label = a.label || (a.type === 'lead' ? 'Log call' : 'Open');
  const primary = a.primary || a.type === 'lead';
  return `<a class="btn small ${primary ? 'primary' : ''}" href="${href}">${esc(label)}</a>`;
}
function card(x, day) {
  const fam = x.tz && x.at && x.at.length > 10 ? familyAfter(x.at, x.tz) : '';
  return `<article class="tcard k-${KIND[x.kind]}">
    <div class="tc-top"><span class="k k-${KIND[x.kind]}">${esc(x.label)}</span>${whenText(x, day)}</div>
    <div class="tc-main">${x.amount != null ? `<b>${esc(inr(x.amount))}</b> · ` : ''}${esc(x.title)}</div>
    ${x.sub || fam ? `<div class="tc-sub">${esc([fam.replace(/^ \(|\)$/g, ''), x.sub].filter(Boolean).join(' · '))}</div>` : ''}
    <div class="tc-act">${button(x)}</div></article>`;
}

export async function render(page, { query }) {
  const t = todayLocal();
  const day = /^\d{4}-\d{2}-\d{2}$/.test(query.date || '') ? query.date : t;
  const d = await get('/api/today?date=' + day);
  const isToday = day === t;
  const tab = COLS.some(c => c[0] === query.col) ? query.col : (d.counts.overdue ? 'overdue' : 'today');
  const goDay = dd => go('/today' + (dd === t ? '' : '?date=' + dd));
  page.innerHTML = html`<div class="page-head"><div><h1>Today</h1>
      <div class="sub">What needs doing, worked out from the records. ${isToday ? '' : 'You are looking at another day.'}</div></div></div>
    <div class="daybar" role="group" aria-label="Day">
      <button class="btn" type="button" id="d-prev" aria-label="Previous day">‹</button>
      <span class="dayname">${LONG(day)}</span>
      <button class="btn" type="button" id="d-next" aria-label="Next day">›</button>
      ${raw(isToday ? '' : '<button class="btn small primary" type="button" id="d-today">Today</button>')}
      <label class="sr-only" for="d-pick">Choose a day</label><input id="d-pick" type="date" value="${day}">
    </div>
    <div class="ttiles">${raw(COLS.map(([k, l, s]) => `<button type="button" class="ttile t-${k}${tab === k ? ' on' : ''}" data-col="${k}"><b>${d.counts[k]}</b><span>${esc(l)}${s ? ' · ' + esc(s) : ''}${k === 'upcoming' ? ' (' + esc(SHORT(d.next)) + ')' : ''}</span></button>`).join(''))}</div>
    <div class="tboard" data-tab="${tab}">${raw(COLS.map(([k, l]) => {
      const list = d.items.filter(i => i.bucket === k);
      return `<section class="tcol c-${k}${tab === k ? ' on' : ''}" aria-label="${esc(l)}"><h2>${esc(l)} <span>${list.length}</span></h2>
        ${list.length ? list.map(x => card(x, day)).join('') : `<p class="tc-empty">${k === 'overdue' ? 'Nothing overdue ✓' : 'All done ✓'}</p>`}</section>`;
    }).join(''))}</div>`;
  const reload = () => { render(page, { query }); window.dispatchEvent(new Event('nm:changed')); };
  page.querySelector('#d-prev').addEventListener('click', () => goDay(addDays(day, -1)));
  page.querySelector('#d-next').addEventListener('click', () => goDay(addDays(day, 1)));
  page.querySelector('#d-today')?.addEventListener('click', () => goDay(t));
  page.querySelector('#d-pick').addEventListener('change', e => { if (e.target.value) goDay(e.target.value); });
  // Phone: the tiles switch the column (on a wide screen all three show).
  page.querySelectorAll('[data-col]').forEach(b => b.addEventListener('click', () => {
    page.querySelectorAll('[data-col]').forEach(x => x.classList.toggle('on', x === b));
    page.querySelectorAll('.tcol').forEach(c => c.classList.toggle('on', c.classList.contains('c-' + b.dataset.col)));
    page.querySelector('.tboard').dataset.tab = b.dataset.col;
  }));
  const byId = id => d.items.find(i => i.action && String(i.action.id) === String(id) && i.action.type === 'fee');
  page.onclick = e => {
    const c = e.target.closest('[data-class]'); if (c) { activityForm(c.dataset.class, reload); return; }
    const r = e.target.closest('[data-remind]'); if (r) { sendReminder(r.dataset.remind, null, () => { toast('Reminder recorded'); reload(); }); return; }
    const k = e.target.closest('[data-called]'); if (k) { const x = d.items.find(i => i.action.type === 'risk' && String(i.action.id) === k.dataset.called); calledForm(x, reload); return; }
    const p = e.target.closest('[data-paid]'); if (p) { const x = byId(p.dataset.paid); if (x) paymentForm({ ...x.action.payment, status: 'Paid', date: todayLocal(), method: x.action.payment.method || 'UPI' }, reload); }
  };
}

/** At risk → "Called the family": a short note; the card goes for 14 days unless a new sign appears. */
export function calledForm(x, after) {
  drawer({
    title: `Called the family · ${x.action.name}`,
    body: html`<form id="rk-form" novalidate>
      <p class="small">${x.sub}</p>
      <div class="field"><label for="rk-note">What did the family say? *</label><textarea id="rk-note" name="note" maxlength="500" required placeholder="e.g. Exams this month, back from the 10th. Happy with the teacher."></textarea></div>
      <p class="small muted">The student leaves the list for 14 days, unless a new sign appears.</p>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="rk-form">Save</button>',
    onMount: (dlg, close) => onSubmit(dlg.querySelector('#rk-form'), async v => {
      await api('POST', `/api/students/${x.action.id}/risk-check`, v); close(); toast('Saved'); after();
    }),
  });
}
