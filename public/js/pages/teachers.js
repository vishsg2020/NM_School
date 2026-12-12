import { api, get, esc, html, raw, drawer, closeDrawer, onSubmit, options, toast, fmtTime, fmtDate, WEEKDAYS, confirmBox, ApiError, canEdit, can, copyText, stateBox, setQuery } from '../core.js';
import { renderKitAdmin, onboardingDrawer } from './kit.js';
import { renderFreelancePay } from './freelance-pay.js';
import { shrinkImage, guessType, toBase64 } from '../files.js';
import { mountHours, summaryLines } from '../hours-picker.js';

// The teacher's last setup check (camera, microphone, sound, internet, light) is shown on each card.
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const LEVELS = ['Starter', 'Reader', 'Writer', 'Malayalam Master'];
const summarize = list => {
  if (!list.length) return '<span class="muted">Not set</span>';
  const byDay = new Map();
  for (const w of list) {
    const k = `${w.start_time}-${w.end_time}${w.format && w.format !== 'Any' ? ' (' + w.format + ')' : ''}`;
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(WEEKDAYS[w.weekday]);
  }
  return [...byDay].map(([k, days]) => {
    const [range, fmt] = k.split(' ');
    const [s, e] = range.split('-');
    return `${esc(days.join(', '))}: ${esc(fmtTime(s))}–${esc(fmtTime(e))}${fmt ? ' ' + esc(fmt) : ''}`;
  }).join('<br>');
};

/** The registration link and code, ready for WhatsApp. */
async function sendLink(t, after, intro = '') {
  const r = await api('POST', `/api/teachers/${t.id}/registration-link`, {});
  const wa = `https://wa.me/${String(r.phone || '').replace(/\D/g, '')}?text=${encodeURIComponent(r.message)}`;
  drawer({
    title: `Registration link · ${t.name}`,
    body: `${intro}<p class="small muted">The code works for ${r.expires_days} days, until ${esc(t.name.split(' ')[0])} finishes. A new code stops the old one.</p>
      <div class="small muted">Registration code</div><div class="tj-codebig">${esc(r.pretty)}</div>
      <div class="small muted">WhatsApp message to ${esc(r.phone)}</div><div class="tj-wa">${esc(r.message)}</div>`,
    foot: `<button class="btn" type="button" id="tl-copy">Copy message</button><a class="btn primary" href="${esc(wa)}" target="_blank" rel="noopener">Open WhatsApp</a>`,
    onMount: d => { d.querySelector('#tl-copy').addEventListener('click', () => copyText(r.message, 'Message copied — paste it in WhatsApp')); },
  });
  if (after) window.addEventListener('nm:drawer-close', after, { once: true });
}

/** Add teacher: just the basics; the teacher fills in the rest from the registration link. */
function quickForm(after) {
  drawer({
    title: 'Add teacher',
    body: `<form id="tq-form" novalidate>
      <p class="small muted">Just the basics. The teacher fills in the rest (photo, about, levels, hours, website info, ID proof and login) from the registration link, then waits in Pipeline for you to review.</p>
      <div class="grid2"><div class="field"><label for="tq-name">Name *</label><input id="tq-name" name="name" maxlength="100" required></div>
        <div class="field"><label for="tq-type">Employment</label><select id="tq-type" name="employment_type">${options(['Freelance', 'Regular'], 'Freelance')}</select></div>
        <div class="field"><label for="tq-phone">WhatsApp number *</label><input id="tq-phone" name="phone" type="tel" maxlength="30" placeholder="+91 98470 12345" required></div>
        <div class="field"><label for="tq-email">Email (optional)</label><input id="tq-email" name="email" type="email" maxlength="200" placeholder="They can add it themselves"></div></div>
      <label class="check"><input type="checkbox" name="send_link" checked> Make the registration link and code now</label>
      <p class="small muted">Regular teachers must give at least 6 hours on each working day. Need to fill everything in yourself? <button class="linklike" type="button" id="tq-full">Use the full form</button></p>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="tq-form">Add teacher</button>',
    onMount: d => {
      const f = d.querySelector('#tq-form');
      d.querySelector('#tq-full').addEventListener('click', () => { closeDrawer(); teacherForm(null, after, 'pipeline'); });
      onSubmit(f, async v => {
        const r = await api('POST', '/api/teachers/quick', { ...v, send_link: f.send_link.checked });
        closeDrawer(); toast(`${r.name} added to Pipeline`);
        if (f.send_link.checked) await sendLink({ id: r.id, name: r.name }, after, `<p><b>${esc(r.name)} is added ✓</b> Send the link and code:</p>`);
        else after();
      });
    },
  });
}

/** Hour changes teachers asked for (Manager). */
async function hourRequests(el, reload) {
  if (!el || !can('manager')) return;
  let list; try { list = await get('/api/hour-requests'); } catch { return; }
  if (!list.length) { el.innerHTML = ''; return; }
  el.innerHTML = `<section class="panel"><h2>Hour changes to approve (${list.length})</h2><div class="hr-list">${list.map(r => `<div class="hr-row">
      <div><b>${esc(r.teacher_name)}</b> · ${r.kind === 'add' ? 'add' : 'remove'} <b>${esc(r.label)}</b>
        <span class="sub">${r.kind === 'remove' ? (r.booked ? `<span class="warn-text">${r.booked} class(es) booked since they asked</span>` : 'No classes booked') : esc(r.employment_type)}${r.reason ? ` · “${esc(r.reason)}”` : ''}</span></div>
      <div class="row"><button class="btn small primary" type="button" data-hr="${esc(r.batch)}" data-ok="1">Approve</button><button class="btn small" type="button" data-hr="${esc(r.batch)}" data-ok="0">Decline</button></div></div>`).join('')}</div>
    <p class="small muted">Approving changes the teacher's working hours at once; they are told in the bell.</p></section>`;
  el.addEventListener('click', async e => {
    const b = e.target.closest('[data-hr]'); if (!b) return;
    b.disabled = true;
    try { await api('POST', `/api/hour-requests/${encodeURIComponent(b.dataset.hr)}/decide`, { approve: b.dataset.ok === '1' }); toast(b.dataset.ok === '1' ? 'Approved' : 'Declined'); reload(); }
    catch (err) { toast(err.message, 'error'); b.disabled = false; }
  });
}

/** What the teacher filled in at registration (in the edit drawer). */
function registrationBlock(t) {
  if (!t.registered_at && !t.has_id_proof && !t.display_name && !t.web_bio) return '';
  const row = (k, v) => (v ? `<div><span class="small muted">${k}</span><div>${esc(String(v).split(',').join(', '))}</div></div>` : '');
  return `<fieldset class="reg-block"><legend>From registration${t.registered_at ? ` · ${esc(fmtDate(t.registered_at.slice(0, 10)))}` : ''}</legend>
    <div class="grid2">${row('Date of birth', t.dob)}${row('City, country', t.location)}${row('Time zone', t.time_zone)}${row('Qualifications', t.qualifications)}${row('Experience', t.experience)}
    ${row('Ages', t.ages)}${row('Explains in', t.languages)}${row('Classes a day', t.classes_per_day)}${row('Postal address', t.address)}</div>
    ${can('manager') ? `<p>${t.has_id_proof ? `<a class="btn small" href="/api/teachers/${t.id}/id-proof" target="_blank" rel="noopener">View ID proof</a>` : '<span class="muted small">No ID proof uploaded</span>'}</p>` : ''}
    <h4>For the website</h4>
    <div class="grid2">${row('Display name', t.display_name)}${row('Name in Malayalam', t.name_ml)}${row('Specialities', t.specialities)}${row('Favourite book or poem', t.favourite_work)}</div>
    ${row('Website bio', t.web_bio)}${row('A line in Malayalam', t.motto_ml)}
    ${t.has_web_photo ? `<p><img class="reg-webphoto" src="/api/teachers/${t.id}/web-photo" alt="Website photo"></p>` : ''}
    <p class="small">${t.show_on_website ? 'The teacher said yes to showing on the website.' : 'The teacher has not asked to show on the website.'}</p>
    ${can('manager') ? `<label class="check"><input type="checkbox" id="t-web-ok" ${t.website_approved ? 'checked' : ''} ${t.show_on_website ? '' : 'disabled'}> Approve for the website (shows once they are teaching)</label>` : ''}
    <div class="field"></div></fieldset>`;
}

const CHECKED = ['Not checked yet', 'Interview done', 'Demo class done'];

// ---- The list: one card per teacher ----
const initials = n => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('');
const waLink = phone => { const d = String(phone || '').replace(/\D/g, ''); return d.length >= 7 ? `https://wa.me/${d.length === 10 ? '91' + d : d}` : null; };
const dot = (tone, text) => `<div class="tl-line"><span class="tl-dot ${tone}" aria-hidden="true"></span><span>${text}</span></div>`;
const shortDays = t => (t.employment_type === 'Regular' ? [0, 1, 2, 3, 4, 5, 6]
  .map(wd => [wd, t.hours.filter(h => h.weekday === wd).reduce((a, h) => a + (Date.parse(`2000-01-01T${h.end_time}`) - Date.parse(`2000-01-01T${h.start_time}`)) / 6e4, 0)])
  .filter(([, m]) => m > 0 && m < 360) : []);

/** Login and registration, as one status line and the fix-it button. */
function loginLine(t) {
  const sent = t.reg_sent_at ? fmtDate(t.reg_sent_at.slice(0, 10)) : '';
  if (t.login_email) return { tone: 'g', text: `${esc(t.login_email)}${t.registered_at ? ' · Registered ✓' : ''}`, btn: '' };
  if (t.registered_at) return { tone: 'g', text: 'Registered ✓', btn: '' };
  if (!t.reg_sent_at) return { tone: 'r', text: 'No login', btn: 'Send registration link' };
  if (t.reg_expires_at < new Date().toISOString()) return { tone: 'r', text: `Code expired (sent ${esc(sent)})`, btn: 'New code' };
  return { tone: 'a', text: `Link sent ${esc(sent)} · ${t.reg_opened_at ? 'filling it in' : 'not opened yet'}`, btn: 'Send again' };
}
function setupLine(t) {
  if (!t.setup_day) return { tone: 'n', text: 'Setup check never done' };
  const days = Math.round((Date.parse(istToday()) - Date.parse(t.setup_day)) / 864e5);
  const when = days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
  const r = { pass: ['g', 'Setup ✓'], tips: ['a', 'Setup ready, with tips'], fail: ['r', 'Setup problem'], skipped: ['a', 'Setup skipped'] }[t.setup_result] || ['n', 'Setup'];
  return { tone: r[0], text: `${r[1]} ${when}${t.setup_result === 'skipped' && t.setup_reason ? ` · ${esc(t.setup_reason)}` : ''}` };
}
/** Something to act on (the Needs attention filter). */
const needsAttention = t => !t.login_email || !t.setup_day || ['fail', 'skipped'].includes(t.setup_result) || (t.late_starts || 0) > 0 || shortDays(t).length > 0 || !t.hours.length;

function teacherCard(t, tab, onb) {
  const tags = [t.supports_1to1 && '1:1', t.supports_3to1 && 'Groups', ...(t.levels ? t.levels.split(',') : ['All levels'])].filter(Boolean);
  const wa = waLink(t.phone);
  const short = shortDays(t);
  const lg = loginLine(t);
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const cap = t.monthly_capacity;
  const pct = cap ? Math.min(100, Math.round((t.sessions_this_month / cap) * 100)) : 0;
  const status = tab === 'pipeline'
    ? [dot(lg.tone, lg.text), dot(t.checked === 'Demo class done' ? 'g' : t.checked === 'Interview done' ? 'a' : 'n', esc(t.checked || 'Not checked yet')),
      ...(onb ? [dot(onb.done === onb.total ? 'g' : 'a', `Onboarding ${onb.done} of ${onb.total} · <button class="linkish" type="button" data-onb="${t.id}">Checklist</button>`)] : [])]
    : [dot(lg.tone, lg.text), (() => { const x = setupLine(t); return dot(x.tone, x.text); })(),
      ...(t.late_starts !== undefined ? [t.late_starts ? dot(t.late_starts >= 3 ? 'r' : 'a', `${t.late_starts} late start${t.late_starts === 1 ? '' : 's'} this month · about ${t.late_avg_min} min`) : dot('g', 'No late starts this month')] : [])];
  return `<article class="tl-card" aria-label="${esc(t.name)}">
    <div class="tl-who">${t.has_photo ? `<img class="tl-av" src="/api/teachers/${t.id}/photo" alt="">` : `<span class="tl-av" aria-hidden="true">${esc(initials(t.name))}</span>`}
      <div class="tl-min"><div class="tl-name">${esc(t.name)}</div>
        <div class="tl-sub">${esc(t.employment_type)}${wa ? ` · <a href="${esc(wa)}" target="_blank" rel="noopener" title="${esc(t.phone)}">WhatsApp</a>` : t.phone ? ` · ${esc(t.phone)}` : ''}</div>
        <div class="tl-tags">${tags.map(x => `<span>${esc(x)}</span>`).join('')}</div>
        ${tab === 'pipeline' && t.notes ? `<div class="tl-sub">${esc(t.notes)}</div>` : ''}</div></div>
    <div class="tl-min"><div class="tl-k">Hours (IST)</div>
      <div class="tl-hours">${t.hours.length ? summaryLines(t.hours).map(l => { const i = l.indexOf(' · '); return `<div><b>${esc(l.slice(0, i))}</b> · ${esc(l.slice(i + 3))}</div>`; }).join('') : (t.can_teach ? `<div>${esc(t.can_teach)}</div>` : '<div class="muted">Not set</div>')}</div>
      ${short.length ? `<div class="tl-warn">Regular: ${short.map(([wd, m]) => `${DAYS[wd]} ${+(m / 60).toFixed(1)} h`).join(', ')} (needs 6 a day)</div>` : ''}
      ${t.slots.length ? `<div class="tl-sub">Slots: ${summarize(t.slots)}</div>` : ''}
      ${tab === 'pipeline' ? '' : `<div class="tl-k tl-gap">This month</div>
        <div>${t.sessions_this_month} session${t.sessions_this_month === 1 ? '' : 's'}${cap != null ? ` of ${cap}` : ''} · ${t.active_enrollments} student${t.active_enrollments === 1 ? '' : 's'}</div>
        ${cap ? `<div class="tl-bar ${pct >= 100 ? 'over' : ''}" role="img" aria-label="${pct}% of capacity"><i data-w="${pct}"></i></div>` : ''}`}</div>
    <div class="tl-min"><div class="tl-k">Status</div><div class="tl-status">${status.join('')}</div>
      ${lg.btn ? `<button class="btn small tl-fix" type="button" data-link="${t.id}">${lg.btn}</button>` : ''}</div>
    <div class="tl-act"><button class="btn small" type="button" data-edit="${t.id}">Edit</button>
      ${tab === 'pipeline' ? `<button class="btn small primary" type="button" data-start="${t.id}">Start teaching</button>` : t.active && canEdit('leave') ? `<a class="btn small" href="#/leave?add=${t.id}">Add leave</a>` : ''}</div>
  </article>`;
}

export async function render(page, { query = {} } = {}) {
  const all = await get('/api/teachers');
  const tab = ['pipeline', 'inactive', 'kit', 'pay'].includes(query.tab) ? query.tab : 'teaching';
  const groups = { teaching: all.filter(t => t.active), pipeline: all.filter(t => !t.active && t.pipeline), inactive: all.filter(t => !t.active && !t.pipeline) };
  const rows = groups[tab] || [];
  const f = { q: query.q || '', type: ['Regular', 'Freelance', 'attention'].includes(query.type) ? query.type : '', level: LEVELS.includes(query.level) ? query.level : '' };
  const attention = rows.filter(needsAttention).length;
  const onb = tab === 'pipeline' ? await get('/api/teacher-onboarding').catch(() => ({})) : {};
  page.innerHTML = `<div class="page-head"><div><h1>Teachers</h1>
    <div class="sub">Working hours say when a teacher is on duty. Availability slots are the windows open for booking. Monthly capacity is the planning limit for teaching sessions.</div></div>
    <div class="actions"><button class="btn primary" type="button" id="add-t">Add teacher</button></div></div>
    <div class="tabs" role="tablist">${[['teaching', 'Teaching'], ['pipeline', 'Pipeline'], ['inactive', 'Inactive'], ['kit', 'Teacher kit'], ['pay', 'Freelance pay']].map(([k, l]) =>
      `<a role="tab" class="tab ${k === tab ? 'on' : ''}" aria-selected="${k === tab}" href="#/teachers${k === 'teaching' ? '' : '?tab=' + k}">${l}${groups[k] ? ` (${groups[k].length})` : ''}</a>`).join('')}</div>
    ${tab === 'kit' ? '<div id="kit-admin" class="stack"><p class="muted">Loading…</p></div>' : ''}
    ${tab === 'pay' ? '<div id="fl-pay"></div>' : ''}
    ${tab === 'pipeline' ? '<p class="notice info">New teachers (they wait here after registering from the link) and freelance teachers who are ready but have no students yet. They don\'t show in Free class times or the class planner, and can\'t sign in, until you check their details and press <b>Start teaching</b>.</p>' : ''}
    <div id="t-hours"></div>
    ${rows.length ? `<div class="tl-tools" role="search">
      <input id="tl-q" type="search" placeholder="Search a teacher…" aria-label="Search a teacher" value="${esc(f.q)}">
      <div class="tl-filters" role="group" aria-label="Show">${[['', 'All'], ['Regular', 'Regular'], ['Freelance', 'Freelance'], ['attention', `Needs attention (${attention})`]].map(([k, l]) =>
      `<button type="button" class="tl-f ${f.type === k ? 'on' : ''}" aria-pressed="${f.type === k}" data-type="${k}">${esc(l)}</button>`).join('')}</div>
      <select id="tl-level" aria-label="Level"><option value="">Any level</option>${LEVELS.map(l => `<option ${l === f.level ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
    </div>` : ''}
    <div id="t-list"></div>
    ${tab === 'teaching' && rows.length ? '<p class="small muted">Capacity = teaching sessions a month (a 3:1 group with three students is one session); going over shows a warning and does not block scheduling.</p>' : ''}`;
  if (tab === 'pay') {
    page.querySelectorAll('#t-hours, #t-list, .tl-tools').forEach(x => x.remove());
    page.querySelector('#add-t').addEventListener('click', () => quickForm(() => render(page, { query })));
    await renderFreelancePay(page.querySelector('#fl-pay'), query);
    return;
  }
  if (tab === 'kit') {
    page.querySelectorAll('#t-hours, #t-list').forEach(x => x.remove());
    page.querySelector('#add-t').addEventListener('click', () => quickForm(() => render(page, { query })));
    renderKitAdmin(page.querySelector('#kit-admin'));
    return;
  }
  const list = page.querySelector('#t-list');
  const draw = () => {
    const q = f.q.trim().toLowerCase();
    const shown = rows.filter(t => (!q || `${t.name} ${t.phone || ''} ${t.email || ''} ${t.login_email || ''}`.toLowerCase().includes(q))
      && (!f.type || (f.type === 'attention' ? needsAttention(t) : t.employment_type === f.type))
      && (!f.level || !t.levels || t.levels.split(',').includes(f.level)));
    list.innerHTML = shown.length ? `<div class="tl-list">${shown.map(t => teacherCard(t, tab, onb[t.id])).join('')}</div>`
      : stateBox('empty', rows.length ? 'No teacher matches' : tab === 'pipeline' ? 'Nobody in the pipeline' : tab === 'inactive' ? 'No inactive teachers' : 'No teachers yet',
        rows.length ? 'Clear the search or the filter.' : tab === 'pipeline' ? 'Add teacher: they register from the link and wait here for you to review.' : tab === 'teaching' ? 'Add teachers before assigning pre-tests or classes.' : '');
    list.querySelectorAll('[data-w]').forEach(x => { x.style.width = `${Math.max(2, Number(x.dataset.w))}%`; });
  };
  const keep = () => setQuery({ ...(tab === 'teaching' ? {} : { tab }), q: f.q, type: f.type, level: f.level });
  page.querySelector('#tl-q')?.addEventListener('input', e => { f.q = e.target.value; draw(); keep(); });
  page.querySelector('#tl-level')?.addEventListener('change', e => { f.level = e.target.value; draw(); keep(); });
  page.querySelectorAll('[data-type]').forEach(b => b.addEventListener('click', () => {
    f.type = b.dataset.type;
    page.querySelectorAll('[data-type]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
    draw(); keep();
  }));
  draw();
  const reload = () => { window.dispatchEvent(new Event('nm:changed')); render(page, { query }); };
  page.querySelector('#add-t').addEventListener('click', () => quickForm(reload));
  hourRequests(page.querySelector('#t-hours'), reload);
  list.addEventListener('click', async e => {
    const ob = e.target.closest('[data-onb]');
    if (ob) { onboardingDrawer(ob.dataset.onb, reload); return; }
    const st = e.target.closest('[data-start]');
    if (st) {
      const t = rows.find(x => String(x.id) === st.dataset.start);
      const o = onb[t.id]; const left = o ? o.total - o.done : 0;
      const ok = await confirmBox({ title: `Start teaching: ${t.name}?`, message: `${left ? `<b>${left} onboarding step${left === 1 ? ' is' : 's are'} not ticked yet</b> (Checklist). ` : ''}${esc(t.name)} moves to Teaching and shows in Free class times, the class planner and teacher lists.${t.login_email ? ` Their login (${esc(t.login_email)}) starts working.` : ' Send the registration link, or create a login on the Users page, if they need to sign in.'}`, confirmLabel: 'Start teaching' });
      if (!ok) return;
      await api('POST', `/api/teachers/${t.id}/start`, {}); toast(`${t.name} is now teaching`); reload(); return;
    }
    const lk = e.target.closest('[data-link]');
    if (lk) { const t = rows.find(x => String(x.id) === lk.dataset.link); try { await sendLink(t, reload); } catch (err) { toast(err.message, 'error'); } return; }
    const b = e.target.closest('[data-edit]');
    if (b) teacherForm(rows.find(t => String(t.id) === b.dataset.edit), reload);
  });
}

const windowRow = (w = {}, withFormat) => `<div class="windows-row ${withFormat ? '' : 'no-format'}">
  <div class="field"><label>Day</label><select data-k="weekday">${options(WEEKDAYS.map((d, i) => [i, d]), w.weekday ?? 1)}</select></div>
  <div class="field"><label>From</label><input type="time" data-k="start_time" value="${esc(w.start_time || '09:00')}"></div>
  <div class="field"><label>To</label><input type="time" data-k="end_time" value="${esc(w.end_time || '15:00')}"></div>
  ${withFormat ? `<div class="field"><label>Format</label><select data-k="format">${options(['Any', '1:1', '3:1', '10:1'], w.format || 'Any')}</select></div>` : ''}
  <div class="field"><button class="btn small danger" type="button" data-remove aria-label="Remove row">Remove</button></div></div>`;

function teacherForm(t, after, stage = 'teaching') {
  const editing = !!t; const pipe = editing ? !!t.pipeline : stage === 'pipeline';
  drawer({
    title: editing ? `Edit ${t.name}` : 'Add teacher',
    body: html`<form id="t-form" novalidate>
      ${raw(editing ? registrationBlock(t) : '')}
      ${raw(editing ? '' : `<fieldset><legend>Stage</legend><div class="chips" role="radiogroup" aria-label="Stage">
        <label class="chip"><input type="radio" name="stage" value="teaching" ${pipe ? '' : 'checked'}><span>Teaching now</span></label>
        <label class="chip"><input type="radio" name="stage" value="pipeline" ${pipe ? 'checked' : ''}><span>Pipeline (ready, not started)</span></label></div><div class="field"></div></fieldset>`)}
      <div class="grid2 ${pipe ? '' : 'hidden'}" id="t-pipe">
        <div class="field"><label for="t-checked">Checked</label><select id="t-checked" name="checked">${raw(options(CHECKED, t?.checked || 'Not checked yet'))}</select></div>
        <div class="field"><label for="t-can">Can teach</label><input id="t-can" name="can_teach" maxlength="200" value="${t?.can_teach}" placeholder="e.g. Weekdays 4–9 PM IST"></div>
      </div>
      <div class="grid2">
        <div class="field"><label for="t-name">Name *</label><input id="t-name" name="name" required maxlength="100" value="${t?.name}"></div>
        <div class="field"><label for="t-type">Employment</label><select id="t-type" name="employment_type">${raw(options(['Regular', 'Freelance'], t?.employment_type || (pipe ? 'Freelance' : 'Regular')))}</select></div>
        <div class="field"><label for="t-phone">Phone</label><input id="t-phone" name="phone" type="tel" maxlength="30" value="${t?.phone}"></div>
        <div class="field"><label for="t-email">Email</label><input id="t-email" name="email" type="email" maxlength="200" value="${t?.email}"></div>
      </div>
      <fieldset><legend>Class formats</legend>
        <label class="check"><input type="checkbox" name="supports_1to1" ${!t || t.supports_1to1 ? 'checked' : ''}> 1:1 (one student per class)</label>
        <label class="check"><input type="checkbox" name="supports_3to1" ${t?.supports_3to1 ? 'checked' : ''}> Groups: 3:1 and 10:1 batches</label>
        <div class="field"></div>
      </fieldset>
      <fieldset><legend>Levels taught</legend>
        <div class="chips" role="group" aria-label="Levels taught">${raw(LEVELS.map(l => `<label class="chip"><input type="checkbox" data-level="${l}" ${!t?.levels || t.levels.split(',').includes(l) ? 'checked' : ''}><span>${l}</span></label>`).join(''))}</div>
        <p class="small muted">Used to suggest teachers for a student's level. Tick all if the teacher can teach any level.</p>
      </fieldset>
      <div class="field ${(t?.employment_type || (pipe ? 'Freelance' : 'Regular')) === 'Regular' ? '' : 'hidden'}" id="t-sal-f"><label for="t-sal">Monthly salary (₹, Regular)</label><input id="t-sal" name="monthly_salary" type="number" min="0" value="${t?.monthly_salary}">
        <div class="hint">For the Teacher pay statement. Leave blank to use the default in Settings.</div></div>
      <div class="field"><label for="t-cap">Monthly class capacity (sessions)</label><input id="t-cap" name="monthly_capacity" type="number" min="0" max="2000" value="${t?.monthly_capacity}">
        <div class="hint">Leave blank for no limit.</div></div>
      <fieldset><legend>Working hours (IST)</legend><div id="t-hp" class="hp"></div><div class="field"></div></fieldset>
      <details class="slots-fold" ${t?.slots?.length ? 'open' : ''}><summary><b>Availability slots</b> <span class="small muted">(optional: windows inside the working hours, e.g. groups only)</span></summary>
        <p class="small muted">Must sit inside working hours. Leave empty to allow any time within working hours.</p>
        <div id="slots">${raw((t?.slots || []).map(s => windowRow(s, true)).join(''))}</div>
        <button class="btn small" type="button" data-add="slots">Add slot</button><div class="field"></div></details>
      <fieldset><legend>Shown to parents (student page)</legend>
        <div class="ident">
          <div><label class="avatar" for="t-photo" id="t-avatar">${raw(t?.has_photo ? `<img src="/api/teachers/${t.id}/photo?v=${Date.now()}" alt="Teacher photo">` : '<span>Photo<br>(optional)</span>')}</label>
            <input id="t-photo" class="sr-only" type="file" accept="image/*"><div class="small muted center">Tap to change</div></div>
          <div class="field"><label for="t-about">About (optional)</label><textarea id="t-about" name="about" maxlength="400" placeholder="e.g. 8 years teaching Malayalam to children abroad.">${t?.about}</textarea><div class="hint">One or two friendly sentences. Parents see this with the photo.</div></div>
        </div>
      </fieldset>
      <div class="field"><label for="t-notes">Notes</label><textarea id="t-notes" name="notes">${t?.notes}</textarea></div>
      ${raw(editing && !pipe ? `<fieldset><legend>Status</legend><label class="check"><input type="checkbox" name="active" ${t.active ? 'checked' : ''}> Active (can be assigned work and sign in)</label><div class="field"></div></fieldset>` : '')}
      ${raw(editing && !t.login_email ? '<p class="small muted">To let this teacher sign in, send the registration link (Teachers list), or create a login on the Users page.</p>' : '')}
    </form>`,
    foot: `<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="t-form">${editing ? 'Save teacher' : 'Add teacher'}</button>`,
    onMount: (d, close) => {
      const form = d.querySelector('#t-form');
      d.querySelector('#t-web-ok')?.addEventListener('change', async ev => {
        try { await api('PUT', `/api/teachers/${t.id}/website`, { website_approved: ev.target.checked }); toast(ev.target.checked ? 'Approved for the website' : 'Taken off the website'); t.website_approved = ev.target.checked ? 1 : 0; }
        catch (err) { toast(err.message, 'error'); ev.target.checked = !ev.target.checked; }
      });
      form.addEventListener('click', e => {
        const add = e.target.closest('[data-add]');
        if (add) d.querySelector('#' + add.dataset.add).insertAdjacentHTML('beforeend', windowRow({}, add.dataset.add === 'slots'));
        if (e.target.closest('[data-remove]')) e.target.closest('.windows-row').remove();
      });
      // Working hours: the teaching days and one set of times (or different times on some days). Regular under 6 hours a day: a warning only.
      let hp = null;
      const mountHp = hours => { const old = d.querySelector('#t-hp'); const el = old.cloneNode(false); old.replaceWith(el); hp = mountHours(el, { hours, regular: form.querySelector('#t-type').value === 'Regular', preset: [[1, 2, 3, 4, 5, 6], 540, 900] }); };
      mountHp(t?.hours || []);
      form.querySelector('#t-type').addEventListener('change', () => mountHp(hp.hours()));
      const collect = sel => [...d.querySelectorAll(sel + ' .windows-row')].map(r => Object.fromEntries([...r.querySelectorAll('[data-k]')].map(i => [i.dataset.k, i.value])));
      let photo = null;
      d.querySelector('#t-photo').addEventListener('change', async ev => {
        const f = ev.target.files[0]; if (!f) return;
        const p = await shrinkImage(f, guessType(f));
        if (!/^image\/(jpeg|png|webp)$/.test(p.type) || p.blob.size > 2 * 1024 * 1024) { toast('Choose a JPG or PNG photo under 2 MB', 'error'); return; }
        photo = p;
        d.querySelector('#t-avatar').innerHTML = `<img src="data:${p.type};base64,${await toBase64(p.blob)}" alt="Teacher photo">`;
      });
      form.querySelectorAll('[name=stage]').forEach(r => r.addEventListener('change', () => form.querySelector('#t-pipe').classList.toggle('hidden', form.querySelector('[name=stage]:checked').value !== 'pipeline')));
      form.querySelectorAll('[name=stage]').forEach(r => r.addEventListener('change', () => { if (r.checked) { form.querySelector('#t-type').value = r.value === 'pipeline' ? 'Freelance' : 'Regular'; form.querySelector('#t-type').dispatchEvent(new Event('change')); } }));
      form.querySelector('#t-type').addEventListener('change', ev => form.querySelector('#t-sal-f').classList.toggle('hidden', ev.target.value !== 'Regular'));
      onSubmit(form, async v => {
        if (!v.name.trim()) throw Object.assign(new Error('Name is required'), { data: { field: 'Name *' } });
        const levels = [...d.querySelectorAll('[data-level]')].filter(x => x.checked).map(x => x.dataset.level);
        if (!levels.length) throw new Error('Tick at least one level taught');
        const body = { ...v, levels, hours: hp.hours(), slots: collect('#slots') };
        if (editing) {
          if (t.active && !v.active) {
            const impact = await get(`/api/teachers/${t.id}/impact`);
            const busy = impact.active_enrollments + impact.upcoming_classes + impact.open_pretests;
            const ok = await confirmBox({
              title: `Deactivate ${t.name}?`,
              message: busy
                ? `${esc(t.name)} still has ${impact.active_enrollments} active enrollment(s), ${impact.upcoming_classes} upcoming class(es) and ${impact.open_pretests} open pre-test(s). Reassign them afterwards. The teacher will not be able to sign in.`
                : `${esc(t.name)} will no longer be offered for new work and will not be able to sign in.`,
              confirmLabel: 'Deactivate', danger: true,
            });
            if (!ok) return teacherForm(t, after);
            body.confirm = true;
          }
          try { await api('PATCH', `/api/teachers/${t.id}`, body); }
          catch (e) { if (e instanceof ApiError && e.data.code === 'NEEDS_CONFIRM') { body.confirm = true; await api('PATCH', `/api/teachers/${t.id}`, body); } else throw e; }
        } else {
          t = await api('POST', '/api/teachers', body);
        }
        if (photo) {
          try { await api('PUT', `/api/teachers/${t.id}/photo`, { mime: photo.type, data: await toBase64(photo.blob) }); }
          catch (e) { toast(`Photo not saved: ${e.message}`, 'error'); }
        }
        close(); toast(editing ? 'Teacher saved' : 'Teacher added'); after();
      });
    },
  });
}
