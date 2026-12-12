// Today (menu, under Dashboard): what needs doing for a day, in three columns: Overdue · do first, Today, Coming up · get ready.
// Each card has its kind (coloured edge) and one button. The day can be moved with ‹ › or picked.
import { get, esc, html, raw, fmtTime, todayLocal, addDays, go, toast, drawer, api, onSubmit, state } from '../core.js';
import { familyAfter } from '../tz.js';
import { mountLive } from './live.js';
import { mountPushCard } from '../push.js';
import { mountMyAwards } from './awards.js';
import { paymentForm, sendReminder } from './admissions.js';

const KIND = { class: 'cl', live: 'cl', fee: 'fe', demo: 'de', call: 'ca', course: 'co', paused: 'pa', risk: 'rk', ww: 'ww', plan: 'pl', feereq: 'fe', other: 'ot' };
const COLS = [['overdue', 'Overdue', 'do first'], ['today', 'Today', ''], ['upcoming', 'Coming up', 'get ready']];
// Filter chips: each group's colour dot matches its cards' edge.
const DOT = { classes: 'cl', setup: 'ot', calls: 'ca', demos: 'de', fees: 'fe', students: 'rk', wellwishers: 'ww', plans: 'pl', leave: 'pa' };
const FKEY = 'nm-today-filter';
const remembered = { get: () => { try { return localStorage.getItem(FKEY) || ''; } catch { return ''; } }, set: v => { try { localStorage.setItem(FKEY, v); } catch { /* private mode */ } } };
const LONG = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const SHORT = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN');

/** When, on the card's top right: a time for the chosen day, otherwise the date. */
function whenText(x, day) {
  if (x.late) return `<span class="late">${esc(x.late)}</span>`;
  if (x.oldest && x.at) return `<span class="small muted">oldest ${esc(SHORT(x.at.slice(0, 10)))}</span>`;
  if (!x.at) return '';
  const d = x.at.slice(0, 10);
  const tm = x.at.length > 10 ? fmtTime(x.at.slice(11, 16)) : '';
  return `<span class="small muted">${esc(d === day ? (tm || 'today') : `${SHORT(d)}${tm ? ' ' + tm : ''}`)}</span>`;
}
function button(x) {
  const a = x.action;
  if (a.type === 'class') return `<button class="btn small primary" type="button" data-class="${a.id}">${esc(a.label || 'Update class')}</button>`;
  if (a.type === 'risk') return `<div class="row tc-btns"><a class="btn small" href="#/student/${a.id}">Open</a><button class="btn small primary" type="button" data-called="${a.id}">Called the family</button></div>`;
  if (a.type === 'teacher_ok') return `<div class="row tc-btns"><button class="btn small primary" type="button" data-tok="${a.id}">Approve</button><a class="btn small" href="#/student/${a.student}">Change teacher</a></div>`;
  if (a.type === 'fee') return `<div class="row tc-btns"><button class="btn small" type="button" data-remind="${a.id}">Remind</button><button class="btn small primary" type="button" data-paid="${a.id}">Mark paid</button></div>`;
  if (a.type === 'ww_share') return `<button class="btn small primary" type="button" data-wwround="${a.id}">${esc(a.label || 'Start')}</button>`;
  if (a.type === 'ww_suggest') return `<div class="row tc-btns"><button class="btn small primary" type="button" data-wwadd="${a.id}">Add as well-wisher</button><button class="btn small" type="button" data-wwno="${a.id}">Not now</button></div>`;
  if (a.type === 'material') return `<button class="btn small primary" type="button" data-mat="${a.id}" data-addr="${esc(a.address || '')}">Mark sent</button> <a class="btn small" href="#/student/${a.student}">Open</a>`;
  if (a.type === 'feereq') return `<div class="row tc-btns"><a class="btn small primary" href="#/fee-requests/${a.id}">Approve or decline</a></div>`;
  if (a.type === 'plan') return `<div class="row tc-btns">${a.status === 'To do' ? `<button class="btn small" type="button" data-plan="${a.id}" data-st="In progress">Started</button>` : ''}<button class="btn small primary" type="button" data-plan="${a.id}" data-st="Done">Done</button></div>`;
  if (a.type === 'profile') return `<button class="btn small primary" type="button" data-profile="${a.id}">${esc(a.label || 'Review')}</button>`;
  const href = { candidate: `#/candidate/${a.id}`, lead: `#/lead/${a.id}`, student: `#/student/${a.id}`, leave: `#/leave?case=${a.id}`, teachers: '#/teachers', past: `#/past-classes?teacher=${a.id}` }[a.type];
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
  // Filter: from the link (?f=), else the last one picked on this device. Counts and columns follow it.
  const asked = query.f !== undefined ? query.f : remembered.get();
  const f = d.groups.some(g => g.key === asked) ? asked : 'all';
  if (query.f !== undefined) remembered.set(f === 'all' ? '' : f);
  const shown = f === 'all' ? d.items : d.items.filter(i => i.group === f);
  const counts = Object.fromEntries(COLS.map(([k]) => [k, shown.filter(i => i.bucket === k).length]));
  const fLabel = f === 'all' ? '' : d.groups.find(g => g.key === f).label;
  const tab = COLS.some(c => c[0] === query.col) ? query.col : (counts.overdue ? 'overdue' : 'today');
  const link = (dd, ff) => { const q = new URLSearchParams(); if (dd !== t) q.set('date', dd); if (ff !== 'all') q.set('f', ff); else if (remembered.get()) q.set('f', 'all'); const x = q.toString(); return '/today' + (x ? '?' + x : ''); };
  const goDay = dd => go(link(dd, f));
  const chip = (key, label, n, dot) => `<button type="button" class="tchip${key === f ? ' on' : ''}${n ? '' : ' zero'}" data-f="${key}" aria-pressed="${key === f}">${dot ? `<i class="k-${dot}"></i>` : ''}${esc(label)} <b>${n}</b></button>`;
  page.innerHTML = html`<div class="page-head"><div><h1>Today</h1>
      <div class="sub">What needs doing, worked out from the records. ${isToday ? '' : 'You are looking at another day.'}</div></div></div>
    <div id="push-card"></div><div id="my-awards"></div>
    ${raw(state.me && state.me.teacher_id ? '<section class="panel ho-mine" id="ho-mine" hidden></section>' : '')}
    ${raw(isToday && state.me && state.me.teacher_id ? '<div id="live" hidden></div>' : '')}
    <div class="daybar" role="group" aria-label="Day">
      <button class="btn" type="button" id="d-prev" aria-label="Previous day">‹</button>
      <span class="dayname">${LONG(day)}</span>
      <button class="btn" type="button" id="d-next" aria-label="Next day">›</button>
      ${raw(isToday ? '' : '<button class="btn small primary" type="button" id="d-today">Today</button>')}
      <label class="sr-only" for="d-pick">Choose a day</label><input id="d-pick" type="date" value="${day}">
    </div>
    ${raw(d.groups.length > 1 ? `<div class="tchips" role="group" aria-label="Show">${chip('all', 'All', d.items.length)}${d.groups.map(g => chip(g.key, g.label, g.count, DOT[g.key])).join('')}</div>` : '')}
    <div class="ttiles">${raw(COLS.map(([k, l, s]) => `<button type="button" class="ttile t-${k}${tab === k ? ' on' : ''}" data-col="${k}"><b>${counts[k]}</b><span>${esc(l)}${s ? ' · ' + esc(s) : ''}${k === 'upcoming' ? ' (' + esc(SHORT(d.next)) + ')' : ''}</span></button>`).join(''))}</div>
    <div class="tboard" data-tab="${tab}">${raw(COLS.map(([k, l]) => {
      const list = shown.filter(i => i.bucket === k);
      const none = fLabel ? `Nothing for ${esc(fLabel)}` : k === 'overdue' ? 'Nothing overdue ✓' : 'All done ✓';
      const also = k === 'today' && (!f || f === 'all' || f === 'setup') && d.also && (d.also.unregistered || d.also.material)
        ? `<p class="tc-also">Not on Today: ${[d.also.unregistered ? `<a href="#/students?status=unregistered">${d.also.unregistered} famil${d.also.unregistered === 1 ? 'y' : 'ies'} not registered</a>` : '', d.also.material ? `<a href="#/students?material=Pending">${d.also.material} study material to send</a>` : ''].filter(Boolean).join(' · ')}.</p>` : '';
      return `<section class="tcol c-${k}${tab === k ? ' on' : ''}" aria-label="${esc(l)}"><h2>${esc(l)} <span>${list.length}</span></h2>
        ${list.length ? list.map(x => card(x, day)).join('') : `<p class="tc-empty">${none}</p>`}${also}</section>`;
    }).join(''))}</div>`;
  const reload = () => { render(page, { query }); window.dispatchEvent(new Event('nm:changed')); };
  mountMyAwards(page.querySelector('#my-awards'));
  mountPushCard(page.querySelector('#push-card'), { call: api, base: '/api/push', settings: '#/account',
    text: state.me && state.me.teacher_id ? 'Get a reminder 10 minutes before each class, and if a class still needs updating.' : 'Get urgent items on your phone, even when the app is closed.' });
  if (page.querySelector('#ho-mine')) import('../handover.js').then(m => m.mountMine(page.querySelector('#ho-mine')));
  const live = page.querySelector('#live'); if (live) mountLive(live, { onChange: () => window.dispatchEvent(new Event('nm:changed')) });
  page.querySelector('#d-prev').addEventListener('click', () => goDay(addDays(day, -1)));
  page.querySelector('#d-next').addEventListener('click', () => goDay(addDays(day, 1)));
  page.querySelector('#d-today')?.addEventListener('click', () => goDay(t));
  page.querySelector('#d-pick').addEventListener('change', e => { if (e.target.value) goDay(e.target.value); });
  page.querySelector('.tchip.on:not([data-f=all])')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  page.querySelectorAll('[data-f]').forEach(b => b.addEventListener('click', () => { remembered.set(b.dataset.f === 'all' ? '' : b.dataset.f); go(link(day, b.dataset.f)); }));
  // Phone: the tiles switch the column (on a wide screen all three show).
  page.querySelectorAll('[data-col]').forEach(b => b.addEventListener('click', () => {
    page.querySelectorAll('[data-col]').forEach(x => x.classList.toggle('on', x === b));
    page.querySelectorAll('.tcol').forEach(c => c.classList.toggle('on', c.classList.contains('c-' + b.dataset.col)));
    page.querySelector('.tboard').dataset.tab = b.dataset.col;
  }));
  const byId = id => d.items.find(i => i.action && String(i.action.id) === String(id) && i.action.type === 'fee');
  page.onclick = e => {
    const c = e.target.closest('[data-class]'); if (c) { location.hash = `#/class/${c.dataset.class}`; return; }
    const mt = e.target.closest('[data-mat]'); if (mt) { import('./students.js').then(m => m.materialForm({ id: mt.dataset.mat, material_address: mt.dataset.addr }, reload)).catch(err => toast(err.message, 'error')); return; }
    const wr = e.target.closest('[data-wwround]'); if (wr) { import('./well-wishers.js').then(m => m.openShareRound(wr.dataset.wwround, reload)).catch(err => toast(err.message, 'error')); return; }
    const wa = e.target.closest('[data-wwadd]'); if (wa) { const x = d.items.find(i => i.action.type === 'ww_suggest' && String(i.action.id) === wa.dataset.wwadd);
      import('./well-wishers.js').then(m => m.wellWisherForm(x.action.student, x.action.name, reload, { teacher_name: x.action.teacher, note: x.action.note })).catch(err => toast(err.message, 'error')); return; }
    const wn = e.target.closest('[data-wwno]'); if (wn) { import('./well-wishers.js').then(m => m.declineSuggestion(wn.dataset.wwno, reload)).catch(err => toast(err.message, 'error')); return; }
    const pl = e.target.closest('[data-plan]'); if (pl) { pl.disabled = true; api('POST', `/api/plans/${pl.dataset.plan}/status`, { status: pl.dataset.st }).then(() => { toast(pl.dataset.st === 'Done' ? 'Plan done. The Admin is told.' : 'Marked as started'); reload(); }).catch(err => { pl.disabled = false; toast(err.message, 'error'); }); return; }
    const pr = e.target.closest('[data-profile]'); if (pr) { import('./my-profile.js').then(m => m.reviewProfileChange(pr.dataset.profile, reload)).catch(err => toast(err.message, 'error')); return; }
    const ok = e.target.closest('[data-tok]'); if (ok) { ok.disabled = true; import('./admissions.js').then(m => m.approveTeacher(ok.dataset.tok, reload)).catch(err => toast(err.message, 'error')).finally(() => { ok.disabled = false; }); return; }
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
