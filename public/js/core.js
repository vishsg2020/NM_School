import { esc, MONTHS } from './shared.js';
// Shared helpers: API calls, escaping, formatting, drawers, toasts, forms.
export const state = { me: null, teachers: [], reps: [] };

export class ApiError extends Error {
  constructor(status, data) { super((data && data.error) || `Request failed (${status})`); this.status = status; this.data = data || {}; }
}

export async function api(method, url, body) {
  let res; const seq = ++apiSeq;
  try {
    res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    window.dispatchEvent(new CustomEvent('nm:api-error', { detail: { status: 0 } }));
    throw new ApiError(0, { error: 'Cannot reach the server. Check your connection and try again.' });
  }
  const data = await res.json().catch(() => null);
  const demoFlag = res.headers.get('X-NM-Demo');
  if (demoFlag !== null) setDemo(demoFlag === '1', seq);
  if (res.status === 503 && data && data.code === 'DOWNTIME') window.dispatchEvent(new Event('nm:downtime'));
  if (res.status === 401 && url !== '/api/login') { window.dispatchEvent(new Event('nm:signed-out')); }
  if (!res.ok) { window.dispatchEvent(new CustomEvent('nm:api-error', { detail: { status: res.status, code: data && data.code } })); throw new ApiError(res.status, data); }
  return data;
}
export const get = url => api('GET', url);

// Demo time: every API answer says whether it is on (X-NM-Demo). A change switches the band and reloads the page's data.
let demoOn = null; let apiSeq = 0; let demoSeq = 0;
export const isDemo = () => demoOn === true;
/** Only the newest request counts: an answer to a request sent before the switch must not flip it back. */
export function setDemo(on, seq = Infinity) {
  if (seq < demoSeq) return;
  demoSeq = seq === Infinity ? demoSeq : seq;
  if (on === demoOn) return;
  const changed = demoOn !== null;
  demoOn = on;
  window.dispatchEvent(new CustomEvent('nm:demo', { detail: { on, changed } }));
}

export { esc } from './shared.js';
/** Tagged template that escapes interpolations unless wrapped with raw(). */
export function html(strings, ...vals) {
  return strings.reduce((out, s, i) => {
    if (i === 0) return s;
    const v = vals[i - 1];
    const str = v && v.__raw !== undefined ? v.__raw : Array.isArray(v) ? v.map(x => (x && x.__raw !== undefined ? x.__raw : esc(x))).join('') : esc(v);
    return out + str + s;
  }, '');
}
export const raw = s => ({ __raw: s ?? '' });

export const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN');
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const WEEKDAYS = DAYS;
export function fmtDate(d) {
  if (!d) return '';
  const [y, m, day] = d.slice(0, 10).split('-').map(Number);
  const wd = DAYS[new Date(Date.UTC(y, m - 1, day)).getUTCDay()];
  return `${wd} ${day} ${MONTHS[m - 1]} ${y}`;
}
export function fmtTime(t) {
  if (!t) return '';
  let [h, m] = t.split(':').map(Number);
  const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
  return `${h}:${String(m).padStart(2, '0')} ${ap}`;
}
export const fmtDT = dt => (dt ? `${fmtDate(dt)}, ${fmtTime(dt.slice(11, 16))}` : '');
export const fmtMonth = m => { const [y, mm] = m.split('-').map(Number); return `${MONTHS[mm - 1]} ${y}`; };
export function fmtStamp(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}
export function todayLocal() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
export function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));

const PILL = {
  Scheduled: 'blue', 'Time Required': 'amber', 'Needs Review': 'amber', Completed: 'green', Cancelled: '', 'Follow-up': 'amber',
  Confirmed: 'green', 'Not Confirmed': 'amber', 'Reschedule Requested': 'red', 'Not Interested': '',
  Paid: 'green', Pending: 'amber', Overdue: 'red', Active: 'green', Paused: 'amber', Inactive: '', Terminated: 'red', Waived: '',
  'Student Absent': 'red', 'Teacher Absent': 'red', Rescheduled: '', Present: 'green', Late: 'amber', Absent: 'red',
};
export const pill = (text, cls) => raw(`<span class="pill ${cls ?? PILL[text] ?? ''}">${esc(text)}</span>`);
export const ROLE_OPTIONS = [['admin', 'Admin'], ['manager', 'Manager'], ['sales', 'Sales Team'], ['teacher', 'Teacher'], ['viewer', 'Report Viewer']];
export const roleName = r => (Object.fromEntries(ROLE_OPTIONS)[r] || r);

// ---------- Toasts ----------
export function toast(msg, kind = '') {
  const zone = document.querySelector('.toast-zone');
  const t = document.createElement('div');
  t.className = 'toast ' + kind; t.setAttribute('role', 'status'); t.textContent = msg;
  zone.append(t);
  setTimeout(() => t.remove(), kind === 'error' ? 6000 : 3500);
}

// ---------- Drawer ----------
let openDrawer = null;
/**
 * Opens a side drawer. `body` is HTML; `onMount(el, close)` wires behaviour.
 * Returns a close function.
 */
export function drawer({ title, body, foot = '', onMount, wide = false }) {
  closeDrawer();
  const back = document.createElement('div'); back.className = 'drawer-backdrop';
  const d = document.createElement('section');
  d.className = 'drawer' + (wide ? ' wide' : ''); d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true');
  d.setAttribute('aria-labelledby', 'drawer-title');
  d.innerHTML = `<div class="drawer-head"><h2 id="drawer-title">${esc(title)}</h2><button class="close-x" type="button" aria-label="Close">×</button></div>
    <div class="drawer-body">${body}</div>${foot ? `<div class="drawer-foot">${foot}</div>` : ''}`;
  const prevFocus = document.activeElement;
  const close = () => { if (!d.isConnected) return; back.remove(); d.remove(); document.removeEventListener('keydown', onKey); openDrawer = null; window.dispatchEvent(new CustomEvent('nm:drawer-close')); prevFocus && prevFocus.focus && prevFocus.focus(); };
  const onKey = e => {
    if (e.key === 'Escape') close();
    if (e.key === 'Tab') { // keep focus inside
      const f = [...d.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(x => !x.disabled && x.offsetParent !== null);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1).focus(); }
      else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
    }
  };
  back.addEventListener('click', close);
  d.querySelector('.close-x').addEventListener('click', close);
  d.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
  document.addEventListener('keydown', onKey);
  document.body.append(back, d);
  openDrawer = close;
  window.dispatchEvent(new CustomEvent('nm:drawer-open', { detail: { el: d } }));
  onMount && onMount(d, close);
  const first = d.querySelector('input:not([type=hidden]), select, textarea');
  (first || d.querySelector('.close-x')).focus();
  return close;
}
export function closeDrawer() { if (openDrawer) openDrawer(); }

/** Simple confirm dialog built on the drawer. Resolves true/false. */
export function confirmBox({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise(resolve => {
    let decided = false;
    drawer({
      title,
      body: `<p>${message}</p>`,
      foot: `<button class="btn" type="button" data-close>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" type="button" id="cb-ok">${esc(confirmLabel)}</button>`,
      onMount: (d, close) => {
        d.querySelector('#cb-ok').addEventListener('click', () => { decided = true; close(); resolve(true); });
        const obs = new MutationObserver(() => { if (!d.isConnected) { obs.disconnect(); if (!decided) resolve(false); } });
        obs.observe(document.body, { childList: true });
      },
    });
  });
}

// ---------- Forms ----------
export function formData(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; }
    else out[el.name] = el.value;
  }
  return out;
}
export function showFormError(form, err) {
  let box = form.querySelector('.form-error');
  if (!box) { box = document.createElement('div'); box.className = 'notice error form-error'; box.setAttribute('role', 'alert'); form.prepend(box); }
  box.textContent = err.message || String(err);
  form.querySelectorAll('.field.invalid').forEach(f => f.classList.remove('invalid'));
  const field = err.data && err.data.field;
  if (field) {
    const lbl = [...form.querySelectorAll('label')].find(l => l.textContent.replace('*', '').trim().toLowerCase() === field.toLowerCase());
    if (lbl) { lbl.closest('.field')?.classList.add('invalid'); }
  }
  box.scrollIntoView({ block: 'nearest' });
}
export function clearFormError(form) { form.querySelector('.form-error')?.remove(); form.querySelectorAll('.field.invalid').forEach(f => f.classList.remove('invalid')); }

/** Guards a submit handler against double submission; disables submit buttons while running. */
export function onSubmit(form, handler) {
  let busy = false;
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    const btns = [...document.querySelectorAll(`button[form="${form.id}"], #${form.id} button[type=submit]`)];
    btns.forEach(b => { b.disabled = true; b.dataset.label = b.textContent; b.textContent = 'Saving…'; });
    const said = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail: { id: form.id, ...detail } }));
    try { clearFormError(form); said('nm:form-submit'); await handler(formData(form), e); said('nm:form-saved'); }
    catch (err) { said('nm:form-error', { field: err.data && err.data.field }); if (form.isConnected) showFormError(form, err); else toast(err.message || String(err), 'error'); }
    finally { busy = false; btns.forEach(b => { if (b.isConnected) { b.disabled = false; b.textContent = b.dataset.label; } }); }
  });
}

export const opt = (value, label, selected) => `<option value="${esc(value)}"${String(selected ?? '') === String(value) ? ' selected' : ''}>${esc(label)}</option>`;
export const options = (list, selected, blank) => (blank !== undefined ? opt('', blank, selected) : '') + list.map(x => (Array.isArray(x) ? opt(x[0], x[1], selected) : opt(x, x, selected))).join('');

export function stateBox(kind, title, text = '') {
  return `<div class="state ${kind === 'error' ? 'error' : ''}" role="${kind === 'error' ? 'alert' : 'status'}">${kind === 'loading' ? '<span class="loading">Loading</span>' : `<strong>${esc(title)}</strong>${esc(text)}`}</div>`;
}

/** Renders a table; columns: [{ label, cell(row) => html, cls }] */
export function table(cols, rows, { empty = 'Nothing here yet.', emptyHint = '', rowAttr } = {}) {
  if (!rows.length) return `<div class="table-wrap">${stateBox('empty', empty, emptyHint)}</div>`;
  return `<div class="table-wrap"><table class="responsive"><thead><tr>${cols.map(c => `<th class="${c.cls || ''}" scope="col">${esc(c.label)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(r => `<tr ${rowAttr ? rowAttr(r) : ''}>${cols.map(c => `<td class="${c.cls || ''}" data-label="${esc(c.label)}"><div>${c.cell(r)}</div></td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

// ---------- Routing helpers ----------
export function parseHash() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = h.split('?');
  return { path, parts: path.split('/').filter(Boolean), query: Object.fromEntries(new URLSearchParams(qs || '')) };
}
export function go(path) { if (location.hash !== '#' + path) location.hash = path; else window.dispatchEvent(new HashChangeEvent('hashchange')); }
export function setQuery(q) {
  const { path } = parseHash();
  const clean = Object.fromEntries(Object.entries(q).filter(([, v]) => v !== '' && v !== undefined && v !== null));
  const qs = new URLSearchParams(clean).toString();
  history.replaceState(null, '', '#' + path + (qs ? '?' + qs : ''));
}
export const qs = obj => { const s = new URLSearchParams(Object.entries(obj).filter(([, v]) => v !== '' && v != null)).toString(); return s ? '?' + s : ''; };
export const can = (...roles) => state.me && roles.includes(state.me.role); // role = whose records (Admin / Report Viewer see all, like the Manager)
/** Access from Settings → Roles & access: 'none' | 'view' | 'edit'. The server checks the same grid. */
export const access = area => (state.me && state.me.perms && state.me.perms[area]) || 'none';
export const canView = area => [].concat(area).some(a => access(a) !== 'none'); // an area, or any of several
export const canEdit = area => [].concat(area).some(a => access(a) === 'edit');
export const isAdmin = () => state.me && state.me.access_role === 'admin';

export async function loadLookups() {
  state.teachers = await get('/api/teachers/options');
  state.reps = canView('calls') || canView('reports') ? await get('/api/users/sales-reps') : [];
}
export const teacherOptions = (selected, { activeOnly = true, blank = 'Select teacher', mode, withType = false } = {}) =>
  options(state.teachers.filter(t => (!activeOnly || t.active || String(t.id) === String(selected)) &&
    (!mode || (mode === '1:1' ? t.supports_1to1 : t.supports_3to1)))
    .map(t => [t.id, t.name + (withType && t.employment_type ? ` · ${t.employment_type}` : '') + (t.active ? '' : ' (inactive)')]), selected, blank === null ? undefined : blank);

// ---------- Clipboard ----------
export async function copyText(text, done = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Fallback for browsers that block the clipboard API.
    const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', '');
    ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.append(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove();
    if (!ok) { toast('Could not copy. Select the link and copy it manually.', 'error'); return; }
  }
  toast(done);
}

// ---------- Stars ----------
/** 1–5 star picker (radio buttons). Wire with wireStars(container). */
export function starInput(name, label, value) {
  return `<fieldset class="star-field" data-stars><legend>${esc(label)}</legend><div class="stars-row small-stars">${[1, 2, 3, 4, 5].map(n =>
    `<label class="${value && n <= value ? 'on' : ''}"><input type="radio" name="${name}" value="${n}" ${Number(value) === n ? 'checked' : ''}><span aria-hidden="true">★</span><span class="sr-only">${n} of 5</span></label>`).join('')}</div></fieldset>`;
}
export function wireStars(root) {
  root.querySelectorAll('[data-stars]').forEach(fs => fs.addEventListener('change', () => {
    const v = Number(fs.querySelector('input:checked')?.value || 0);
    fs.querySelectorAll('label').forEach((l, i) => l.classList.toggle('on', i < v));
  }));
}
export const starsText = n => (n ? `<span class="stars-ro" aria-label="${n} of 5">${'★'.repeat(Math.round(n))}<span class="off">${'★'.repeat(5 - Math.round(n))}</span></span>` : '—');

/** Copies a feedback link and the WhatsApp-ready message. */
export function feedbackUrl(token) { return `${location.origin}/f/${token}`; }

// ---------- Filters a list was opened with from a dashboard chart ----------
// They have no field of their own on the list, so they ride along as hidden inputs (kept in the address)
// and are shown on one line with a Clear button.
const LINKED_DATES = { admitted: 'Admitted', result: 'Result entered' };
export function linkedFilters(query, keys) {
  const on = keys.filter(k => query[k]);
  const name = (list, id) => (list.find(x => String(x.id) === String(id)) || {}).name || `#${id}`;
  const parts = []; const done = new Set();
  for (const k of on) {
    if (done.has(k)) continue;
    const m = k.match(/^(\w+)_(from|to)$/);
    if (m && LINKED_DATES[m[1]]) {
      const a = query[`${m[1]}_from`]; const b = query[`${m[1]}_to`]; done.add(`${m[1]}_from`); done.add(`${m[1]}_to`);
      parts.push(`${LINKED_DATES[m[1]]} ${a ? fmtDate(a).slice(4) : 'any time'} – ${b ? fmtDate(b).slice(4) : 'today'}`);
    } else if (k === 'teacher') parts.push('Teacher: ' + name(state.teachers, query[k]));
    else if (k === 'sales_rep') parts.push('Sales rep: ' + name(state.reps, query[k]));
    else if (k === 'format') parts.push('Format: ' + query[k]);
    else if (k === 'renewed') parts.push('Renewed in ' + fmtMonth(query[k]));
    else if (k === 'result') parts.push(query[k] === 'none' ? 'No result yet' : 'Result: ' + query[k]);
    else parts.push(`${k}: ${query[k]}`);
  }
  return {
    hidden: on.map(k => `<input type="hidden" name="${esc(k)}" value="${esc(query[k])}" data-linked>`).join(''),
    note: parts.length ? `<p class="notice info linked-note">Also filtered by <b>${esc(parts.join(' · '))}</b> · <button type="button" class="linkbtn" data-clear-linked>Clear</button></p>` : '',
  };
}
/** Wires the note's Clear button; call `clearLinked(page)` from the list's own "Clear filters" too. */
export function wireLinked(page, reload) {
  page.querySelector('[data-clear-linked]')?.addEventListener('click', () => { clearLinked(page); reload(); });
}
export function clearLinked(page) {
  page.querySelectorAll('[data-linked]').forEach(i => i.remove());
  page.querySelector('.linked-note')?.remove();
}
