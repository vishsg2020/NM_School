// Free class times, suggested groups and open group seats (round 1).
import { state, api, get, esc, html, raw, options, drawer, onSubmit, toast, setQuery, canEdit, stateBox, copyText, fmtTime, todayLocal, addDays, WEEKDAYS } from '../core.js';
import { ZONES, familyLabel, shortName } from '../tz.js';
import { candidateForm } from './candidate-form.js';

const PLANS = [['1,2,3,4,5', 'Mon – Fri (5 days)'], ['1,2,3,4,5,6', 'Mon – Sat (6 days)'], ['0,1,2,3,4', 'Sun – Thu (5 days)'], ['1,3,5', 'Mon, Wed, Fri'], ['2,4,6', 'Tue, Thu, Sat'], ['0,6', 'Sat & Sun']];
const TYPES = [['1:1', '1:1'], ['3:1', '3:1 group'], ['10:1', '10:1 batch']];
const TABS = [['free', 'Free times'], ['groups', 'Suggested groups'], ['seats', 'Group seats open']];
const daysText = csv => { const p = PLANS.find(x => x[0] === csv); return p ? p[1].replace(/ \(.*\)/, '').replace(' – ', '–') : csv.split(',').map(d => WEEKDAYS[d]).join(', '); };
const timeWithFamily = (t, zone) => { const f = familyLabel(t, zone); return f ? `${fmtTime(t)} IST (${f})` : `${fmtTime(t)} IST`; };

/** Next date (after today) on the first of these weekdays. */
export function nextDateOn(daysCsv) {
  const days = daysCsv.split(',').map(Number);
  for (let i = 1; i <= 7; i++) { const d = addDays(todayLocal(), i); if (days.includes(new Date(d + 'T00:00:00Z').getUTCDay())) return d; }
  return addDays(todayLocal(), 1);
}

export async function render(page, { query }) {
  const tab = TABS.some(t => t[0] === query.tab) ? query.tab : 'free';
  page.innerHTML = html`
    <div class="page-head"><div><h1>Free class times</h1>
      <div class="sub">Times a teacher is free on every class day, groups waiting to be formed, and groups with a free seat.</div></div></div>
    <nav class="tabs" aria-label="Free class times">${raw(TABS.map(([k, l]) => `<a class="tab ${k === tab ? 'on' : ''}" href="#/slots?tab=${k}" ${k === tab ? 'aria-current="page"' : ''}>${esc(l)}<span class="tab-n" data-n="${k}"></span></a>`).join(''))}</nav>
    <div id="slots-body">${raw(stateBox('loading'))}</div>`;
  const body = page.querySelector('#slots-body');
  // Counts on the tabs.
  Promise.all([get('/api/slots/groups'), get('/api/slots/seats')]).then(([g, s]) => {
    const n = { groups: g.length, seats: s.length };
    page.querySelectorAll('[data-n]').forEach(el => { if (n[el.dataset.n]) el.textContent = ` (${n[el.dataset.n]})`; });
  }).catch(() => {});
  if (tab === 'groups') return renderGroups(body);
  if (tab === 'seats') return renderSeats(body);
  return renderFree(body, query);
}

// ---------- Free times ----------
async function renderFree(body, query) {
  const f = { days: PLANS.some(p => p[0] === query.days) ? query.days : '1,2,3,4,5', format: TYPES.some(t => t[0] === query.format) ? query.format : '1:1',
    zone: ZONES.some(z => z[0] === query.zone) ? query.zone : 'Asia/Kolkata' };
  body.innerHTML = html`
    <form class="filters ft-form" id="ft-form" aria-label="Choose the plan">
      <div class="field"><label for="ft-days">Class days</label><select id="ft-days" name="days">${raw(options(PLANS, f.days))}</select></div>
      <div class="field"><span class="label">Class type</span><div class="seg" role="radiogroup" aria-label="Class type">
        ${raw(TYPES.map(([k, l]) => `<label><input type="radio" name="format" value="${k}" ${k === f.format ? 'checked' : ''}><span>${l}</span></label>`).join(''))}</div></div>
      <div class="field"><label for="ft-zone">Family is in</label><select id="ft-zone" name="zone">${raw(options(ZONES.map(z => [z[0], z[1]]), f.zone))}</select></div>
    </form>
    <div class="ft-grid"><div id="ft-list" aria-live="polite">${raw(stateBox('loading'))}</div><aside id="ft-detail" class="panel ft-detail"></aside></div>`;
  const form = body.querySelector('#ft-form');
  const list = body.querySelector('#ft-list'); const detail = body.querySelector('#ft-detail');
  let rows = []; let picked = null;
  const zone = () => form.zone.value; const format = () => form.querySelector('[name=format]:checked').value;
  const isOpen = r => r.teachers.length || r.seats.length;

  function drawList() {
    if (!rows.length) { list.innerHTML = stateBox('empty', 'No working hours set', 'Add teachers\' working hours on the Teachers page to see free times.'); detail.innerHTML = ''; return; }
    const parts = ['Morning', 'Afternoon', 'Evening'].map(p => [p, rows.filter(r => r.part === p)]).filter(([, l]) => l.length);
    // Evenings first: most families abroad take evening classes.
    parts.sort((a, b) => (a[0] === 'Evening' ? -1 : b[0] === 'Evening' ? 1 : 0));
    list.innerHTML = parts.map(([p, l]) => `<h2 class="ft-part">${p}</h2>${l.map(r => {
      const n = r.teachers.length; const seats = r.seats.length;
      const badge = n ? `<span class="ft-b ${n > 1 ? 'good' : 'few'}">${n} teacher${n > 1 ? 's' : ''} free</span>` : '';
      const seat = seats ? `<span class="ft-b few">${seats} group seat${seats > 1 ? 's' : ''}</span>` : '';
      const fam = familyLabel(r.time, zone());
      return `<button type="button" class="ft-row ${isOpen(r) ? '' : 'full'} ${picked === r.time ? 'on' : ''}" data-t="${r.time}" ${isOpen(r) ? '' : 'disabled'}>
        <span class="ft-t">${fmtTime(r.time)} IST</span><span class="ft-z">${esc(fam)}</span><span class="ft-bs">${badge}${seat}${isOpen(r) ? '' : '<span class="ft-b full">Full</span>'}</span></button>`;
    }).join('')}`).join('') + '<p class="small muted top-gap">Full times are greyed out. A teacher counts as free only if the time is free on every class day.</p>';
    drawDetail();
  }

  function message() {
    const open = rows.filter(isOpen).slice(0, 10);
    if (!open.length) return '';
    return `Free class times (${daysText(form.days.value)}):\n${open.map(r => `• ${timeWithFamily(r.time, zone())}`).join('\n')}\nWhich suits you best?`;
  }

  function drawDetail() {
    const r = rows.find(x => x.time === picked);
    const msg = message();
    const msgBox = msg ? `<h3 class="ft-h">Message for the family</h3><div class="ft-msg">${esc(msg)}</div>
      <button class="btn primary top-gap" type="button" id="ft-copy">Copy message for WhatsApp</button>` : '<p class="muted">No free times for this plan.</p>';
    if (!r) { detail.innerHTML = `<p class="muted small">Tap a time to see who is free.</p>${msgBox}`; wireCopy(); return; }
    const fam = familyLabel(r.time, zone());
    detail.innerHTML = `<h2>${fmtTime(r.time)} IST · ${esc(daysText(form.days.value))}</h2>${fam ? `<p class="muted">${esc(fam)}</p>` : ''}
      ${r.teachers.length ? `<h3 class="ft-h">Teachers free (${r.teachers.length})</h3>${r.teachers.map(t => `<div class="ft-tl"><b>${esc(t.name)}</b>
        <button class="btn small" type="button" data-book="${t.id}">Book demo</button></div>`).join('')}` : ''}
      ${r.seats.length ? `<h3 class="ft-h">Group with a free seat</h3>${r.seats.map(s => `<div class="ft-tl"><span>${esc(format())}${s.course ? ' · ' + esc(s.course) : ''} · ${esc(s.teacher_name)}
        <span class="ft-b few">${s.cap - s.filled} seat${s.cap - s.filled > 1 ? 's' : ''} left</span>${s.planned ? ' <span class="pill">Planned</span>' : ''}
        <span class="sub">${esc(s.students.join(', '))}</span></span></div>`).join('')}` : ''}
      ${msgBox}`;
    detail.querySelectorAll('[data-book]').forEach(b => b.addEventListener('click', () => {
      const days = form.days.value;
      candidateForm(null, () => toast('Candidate added'), { prefill: {
        pretest_at: `${nextDateOn(days)}T${r.time}`, pretest_teacher_id: Number(b.dataset.book), pref_days: days, pref_time: r.time,
        wanted_mode: format(), family_tz: zone() === 'Asia/Kolkata' ? null : zone(),
      } });
    }));
    if (!canEdit('pretests')) detail.querySelectorAll('[data-book]').forEach(b => b.remove());
    wireCopy();
  }
  function wireCopy() { detail.querySelector('#ft-copy')?.addEventListener('click', () => copyText(message(), 'Message copied')); }

  list.addEventListener('click', e => {
    const b = e.target.closest('[data-t]'); if (!b) return;
    picked = b.dataset.t; drawList();
    if (window.innerWidth < 960) detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  let seq = 0;
  async function load() {
    setQuery({ tab: 'free', days: form.days.value, format: format(), zone: zone() });
    const my = ++seq; list.setAttribute('aria-busy', 'true');
    try {
      const r = await get(`/api/slots/free?days=${form.days.value}&format=${encodeURIComponent(format())}`);
      if (my !== seq) return;
      rows = r.rows; if (!rows.some(x => x.time === picked && isOpen(x))) picked = null;
      drawList();
    } catch (e) { if (my === seq) list.innerHTML = stateBox('error', 'Could not load free times', e.message); }
    finally { list.removeAttribute('aria-busy'); }
  }
  form.addEventListener('change', e => { if (e.target.name === 'zone') { setQuery({ tab: 'free', days: form.days.value, format: format(), zone: zone() }); drawList(); } else load(); });
  load();
}

// ---------- Suggested groups ----------
async function renderGroups(body) {
  body.innerHTML = stateBox('loading');
  const groups = await get('/api/slots/groups');
  const edit = canEdit('slots');
  body.innerHTML = `<p class="muted">Students still waiting (onboarding or admission not done) who asked for the same class type, the same days and a time within 30 minutes, at the same level.
    Two or three make a <b>3:1 group</b>; up to ten a <b>10:1 batch</b>. Set "Class time wanted" on a candidate to include them.</p>
    ${groups.length ? `<div class="grp-grid">${groups.map((g, i) => `<section class="panel grp ${g.full ? 'hot' : ''}">
      <div class="grp-h"><h2>${g.format === '3:1' ? '3:1 group' : '10:1 batch'} ${g.full ? 'suggested' : 'possible'}${g.course ? ' · ' + esc(g.course) : ''}</h2>
        <span class="pill ${g.full ? 'green' : ''}">${g.members.length} students</span></div>
      <p class="muted small">${esc(daysText(g.slot_days))} · ${fmtTime(g.slot_time)} IST</p>
      ${g.members.map(m => `<div class="grp-m"><a href="#/candidate/${m.id}">${esc(m.student_name)}</a><span class="muted small">${m.family_tz ? esc(shortName(m.family_tz)) : 'India'}</span>
        <span class="small">${fmtTime(m.pref_time)}</span><span class="pill">${esc(m.course || 'Level not tested')}</span></div>`).join('')}
      <p class="small top-gap">${g.teachers.length ? `Teachers free then: <b>${esc(g.teachers.map(t => t.name).join(', '))}</b>` : '<span class="danger-text">No teacher free on all these days at this time.</span>'}</p>
      ${edit ? `<div class="row top-gap"><button class="btn primary small" type="button" data-plan="${i}">Plan this group</button><button class="btn small" type="button" data-dismiss="${i}">Not a match</button></div>` : ''}
    </section>`).join('')}</div>` : stateBox('empty', 'No groups to suggest right now', 'When two or more waiting students want the same 3:1 or 10:1 time, they show here.')}`;
  body.querySelectorAll('[data-plan]').forEach(b => b.addEventListener('click', () => planGroup(groups[b.dataset.plan], () => renderGroups(body))));
  body.querySelectorAll('[data-dismiss]').forEach(b => b.addEventListener('click', async () => {
    await api('POST', '/api/slots/groups/dismiss', { key: groups[b.dataset.dismiss].key });
    toast('Hidden. It won\'t be suggested again.'); renderGroups(body);
  }));
}

export function planGroup(g, after) {
  const teachers = state.teachers.filter(t => t.active && t.supports_3to1);
  const suggested = new Set(g.teachers.map(t => t.id));
  const sorted = [...teachers].sort((a, b) => Number(suggested.has(b.id)) - Number(suggested.has(a.id)) || a.name.localeCompare(b.name));
  const days = g.slot_days.split(',').map(Number);
  drawer({
    title: `Plan ${g.format === '3:1' ? '3:1 group' : '10:1 batch'}`,
    body: html`<form id="gp-form" novalidate>
      <fieldset><legend>Students</legend>${raw(g.members.map(m => `<label class="check"><input type="checkbox" name="m${m.id}" checked> ${esc(m.student_name)} <span class="muted small">· wants ${fmtTime(m.pref_time)}</span></label>`).join(''))}</fieldset>
      <div class="grid2">
        <div class="field"><label for="gp-t">Teacher *</label><select id="gp-t" name="teacher_id">${raw(options(sorted.map(t => [t.id, t.name + (suggested.has(t.id) ? ' (free)' : '')]), g.teachers[0]?.id ?? '', 'Select'))}</select></div>
        <div class="field"><label for="gp-time">Time (IST) *</label><input id="gp-time" name="slot_time" type="time" value="${g.slot_time}"></div>
      </div>
      <div class="field"><span class="label">Days *</span><div class="chips">${raw(WEEKDAYS.map((d, i) => `<label class="chip"><input type="checkbox" name="d${i}" ${days.includes(i) ? 'checked' : ''}><span>${d}</span></label>`).join(''))}</div></div>
      <p class="small muted">Nothing is booked yet. Each student's admission will be filled in with this teacher, class type, days and time, so their classes run together.</p>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="gp-form">Plan group</button>',
    onMount: (d, close) => onSubmit(d.querySelector('#gp-form'), async v => {
      const ids = g.members.filter(m => v['m' + m.id]).map(m => m.id);
      if (!ids.length) throw new Error('Choose at least one student');
      if (!v.teacher_id) throw Object.assign(new Error('Choose the teacher'), { data: { field: 'Teacher *' } });
      const sd = WEEKDAYS.map((_, i) => (v['d' + i] ? i : -1)).filter(i => i >= 0);
      await api('POST', '/api/group-plans', { candidate_ids: ids, teacher_id: v.teacher_id, slot_days: sd.join(','), slot_time: v.slot_time, format: g.format, course: g.course });
      close(); toast('Group planned'); after && after();
    }),
  });
}

// ---------- Open seats ----------
async function renderSeats(body) {
  body.innerHTML = stateBox('loading');
  const seats = await get('/api/slots/seats');
  body.innerHTML = `<p class="muted">Running groups (and planned ones) with room for more students. Offer these times first.</p>
    ${seats.length ? `<div class="grp-grid">${seats.map(s => `<section class="panel grp">
      <div class="grp-h"><h2>${esc(s.format)}${s.course ? ' · ' + esc(s.course) : ''}</h2><span class="ft-b few">${s.cap - s.filled} seat${s.cap - s.filled > 1 ? 's' : ''} left</span></div>
      <p><b>${fmtTime(s.time)} IST</b> · ${esc(s.days.join(', ') === 'Mon, Tue, Wed, Thu, Fri' ? 'Mon–Fri' : s.days.join(', '))} · ${esc(s.teacher_name)} ${s.planned ? '<span class="pill">Planned</span>' : ''}</p>
      <p class="seats" aria-label="${s.filled} of ${s.cap} seats taken">${'<i class="seat f"></i>'.repeat(Math.min(s.filled, 10))}${'<i class="seat"></i>'.repeat(Math.min(s.cap - s.filled, 10))}</p>
      <p class="small muted">${esc(s.students.join(', '))}</p></section>`).join('')}</div>`
    : stateBox('empty', 'No open group seats', 'Groups with room for more students show here.')}`;
}
