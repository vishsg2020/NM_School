import {
  state, api, get, esc, html, raw, pill, fmtDT, fmtStamp, fmtTime, table, drawer, onSubmit, options, opt, teacherOptions,
  setQuery, can, toast, uid, go, ApiError, stateBox, copyText, todayLocal, fmtDate, confirmBox,
  linkedFilters, wireLinked, clearLinked, WEEKDAYS,
} from '../core.js';
import { openAdmission } from './admissions.js';
import { zoneOptions, guessZone, toZone, fromZone, familyAfter, familyLabel, shortName } from '../tz.js';
import { wantPanel, wireWantPanel } from '../suggest.js';
import { openShare, canShare } from '../share.js';
import { PROCESS, processPill, dueText, attentionCard, wireSteps, whatsappPanel, wireWhatsapp, doneLine, leftText, stepButtons } from '../onboarding.js';

const STATUSES = ['Scheduled', 'Time Required', 'Needs Review', 'Completed', 'Cancelled', 'Follow-up', 'Direct Admission', 'Group Demo'];
const SORTS = [['soonest', 'Date: soonest first'], ['newest', 'Newest added'], ['name', 'Name A–Z'], ['status', 'Status']];
const SALES_STATUSES = ['Scheduled', 'Time Required', 'Follow-up', 'Cancelled'];
const CONFIRM = ['Not Confirmed', 'Confirmed', 'Reschedule Requested'];
const COURSES = [
  ['Starter', 'Starter: does not know Malayalam letters'],
  ['Reader', 'Reader: knows letters, struggles to read words'],
  ['Writer', 'Writer: reads reasonably, cannot write'],
  ['Malayalam Master', 'Malayalam Master: reads and writes, needs vocabulary/comprehension'],
];
const FILTER_KEYS = ['q', 'onboarding', 'sort', 'date', 'teacher', 'status', 'confirmation', 'sales_rep', 'result', 'review', 'followup'];

export async function renderQueue(page, { query }) {
  const f = Object.fromEntries(FILTER_KEYS.map(k => [k, query[k] || '']));
  const isTeacher = can('teacher');
  const linked = linkedFilters(query, ['result', 'result_from', 'result_to']);
  page.innerHTML = html`
    <div class="page-head"><div><h1>Student Onboarding</h1>
      <div class="sub">${isTeacher ? 'Demos assigned to you.' : 'Every candidate from first contact to admission: demo, direct admission or group demo.'}</div></div>
      <div class="actions">${raw(can('manager', 'sales') ? '<button class="btn primary" id="add-cand" type="button">Add candidate</button>' : '')}</div>
    </div>
    ${raw(can('manager') ? '<section class="panel attention-box" id="attention" aria-live="polite"></section>' : '')}
    <form class="filters" id="filters" role="search" aria-label="Filter the onboarding list">
      <div class="field grow"><label for="f-q">Search</label><input id="f-q" name="q" type="search" placeholder="Name, Lead ID${raw(isTeacher ? '' : ', phone digits')}" value="${f.q}"></div>
      ${raw(isTeacher ? '' : `<div class="field"><label for="f-ob">Process</label><select id="f-ob" name="onboarding">${options(Object.entries(PROCESS), f.onboarding, 'All')}</select></div>`)}
      <div class="field"><label for="f-sort">Sort by</label><select id="f-sort" name="sort">${raw(options(SORTS, f.sort || 'soonest'))}</select></div>
      <div class="field"><label for="f-date">Demo date</label><input id="f-date" name="date" type="date" value="${f.date === 'none' ? '' : f.date}"></div>
      ${raw(isTeacher ? '' : `<div class="field"><label for="f-teacher">Teacher</label><select id="f-teacher" name="teacher">${opt('', 'All teachers', f.teacher)}${opt('unassigned', 'Unassigned', f.teacher)}${teacherOptions(f.teacher, { activeOnly: false, blank: null })}</select></div>`)}
      <div class="field"><label for="f-status">Status</label><select id="f-status" name="status">${raw(options(STATUSES, f.status, 'All statuses'))}</select></div>
      <div class="field"><label for="f-conf">Time confirmation</label><select id="f-conf" name="confirmation">${raw(options(CONFIRM, f.confirmation, 'Any'))}</select></div>
      ${raw(isTeacher ? '' : `<div class="field"><label for="f-rep">Sales rep</label><select id="f-rep" name="sales_rep">${options(state.reps.map(r => [r.id, r.name]), f.sales_rep, 'All reps')}</select></div>`)}
      ${raw(linked.hidden)}<input type="hidden" name="review" value="${f.review}"><input type="hidden" name="followup" value="${f.followup}">
      <button class="btn" type="button" id="clear">Clear filters</button>
    </form>
    ${raw(linked.note)}
    ${raw(f.followup === 'due' ? '<p class="notice info">Showing follow-ups that are due today or overdue. Clear filters to see everyone.</p>' : '')}
    <p class="result-count" id="count" aria-live="polite"></p>
    <div id="list">${raw(stateBox('loading'))}</div>`;

  const form = page.querySelector('#filters');
  const list = page.querySelector('#list');
  let seq = 0;
  let lastRows = [];
  async function load() {
    const d = Object.fromEntries(new FormData(form));
    if (f.date === 'none' && !d.date) d.date = 'none';
    setQuery({ ...d });
    const my = ++seq;
    list.setAttribute('aria-busy', 'true');
    try {
      const params = new URLSearchParams(Object.entries(d).filter(([, v]) => v)).toString();
      const rows = await get('/api/candidates' + (params ? '?' + params : ''));
      if (my !== seq) return;
      lastRows = rows;
      const active = Object.entries(d).filter(([, v]) => v).length;
      page.querySelector('#count').textContent = `${rows.length} candidate${rows.length === 1 ? '' : 's'}${active ? ' match the filters' : ''}`;
      const counted = Object.entries(d).filter(([k, v]) => v && k !== 'sort').length;
      if (isTeacher) { list.innerHTML = renderTable(rows, counted); return; }
      // Scheduled demos that still need a teacher come first, in their own table.
      const needs = rows.filter(r => r.onboarding === 'demo' && r.status === 'Scheduled' && !r.pretest_teacher_id);
      let rest = rows.filter(r => !needs.includes(r));
      if (!d.sort || d.sort === 'soonest') {
        // Upcoming soonest first, then those with no date yet, then past ones (latest first).
        const now = `${todayLocal()}T00:00`; const at = r => r.pretest_at || r.target_at;
        const rank = r => (!at(r) ? 1 : at(r) >= now ? 0 : 2);
        rest = rest.sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? at(a).localeCompare(at(b)) : rank(a) === 2 ? at(b).localeCompare(at(a)) : b.id - a.id));
      }
      list.innerHTML = `${needs.length ? `<section class="q-section urgent"><h2>Demo scheduled · teacher not assigned <span class="qcount red">${needs.length}</span></h2>
          ${renderTable(needs, counted, { assign: true })}</section>` : ''}
        <section class="q-section"><h2>${needs.length ? 'Everyone else' : 'All candidates'} <span class="qcount">${rest.length}</span></h2>${renderTable(rest, counted)}</section>`;
    } catch (e) {
      if (my === seq) list.innerHTML = stateBox('error', 'Could not load the queue', e.message);
    } finally { list.removeAttribute('aria-busy'); }
  }
  let t;
  form.addEventListener('input', e => { clearTimeout(t); t = setTimeout(load, e.target.type === 'search' ? 250 : 0); });
  form.addEventListener('submit', e => { e.preventDefault(); load(); });
  wireLinked(page, load);
  page.querySelector('#clear').addEventListener('click', () => {
    clearLinked(page);
    form.querySelectorAll('input, select').forEach(el => { el.value = ''; });
    f.date = ''; page.querySelector('.notice.info')?.remove();
    load();
  });
  page.querySelector('#add-cand')?.addEventListener('click', () => candidateForm(null, () => { load(); loadAttention(); }));
  // Manager: Direct admission and Demo requested that still need action, most urgent first.
  const att = page.querySelector('#attention');
  async function loadAttention() {
    if (!att) return;
    try {
      const rows = await get('/api/candidates?attention=1');
      att.innerHTML = `<h2>Needs attention <span class="qcount ${rows.some(r => r.urgency?.level === 'red') ? 'red' : ''}">${rows.length}</span></h2>
        <p class="small muted">Direct admission and Demo requested until the demo or first class is arranged. Green → amber within 24 h or after an hour with no action; red after 2 h with no action or under 2 h to go (Admin and Manager are alerted).</p>
        ${rows.length ? rows.map(attentionCard).join('') : '<p class="small ok-line">✓ Nothing needs action right now.</p>'}`;
    } catch (e) { att.innerHTML = stateBox('error', 'Could not load', e.message); }
  }
  if (att) { wireSteps(att, () => { loadAttention(); load(); }); loadAttention(); }
  wireSteps(list, () => { loadAttention(); load(); });
  list.addEventListener('click', async e => {
    const cp = e.target.closest('[data-copy-row]');
    if (cp) { const row = lastRows.find(x => String(x.id) === cp.dataset.copyRow); if (row) copyText(row.meet_link, 'Meeting link copied'); return; }
    const b = e.target.closest('[data-edit]');
    if (b) { const c = await get('/api/candidates/' + b.dataset.edit); candidateForm(c, load); }
  });
  await load();
  if (query.new && can('manager', 'sales')) candidateForm(null, load);
}

function renderTable(rows, filtered, { assign = false } = {}) {
  const isTeacher = can('teacher');
  return table([
    { label: 'Lead ID', cell: r => `<span class="nowrap">${esc(r.lead_id)}</span>` },
    { label: 'Student', cell: r => `<a href="#/candidate/${r.id}">${esc(r.student_name)}</a><span class="sub">${esc([r.parent_name, r.age ? `age ${r.age}` : '', r.location].filter(Boolean).join(' · '))}</span>` },
    ...(isTeacher ? [] : [{ label: 'Process', cell: r => processPill(r) }]),
    { label: 'Date', cell: r => `<span class="nowrap">${esc(dueText(r))}</span>` + (r.onboarding === 'demo' ? `<span class="sub">${pill(r.time_confirmation).__raw}</span>` : '')
      + (r.urgency && r.urgency.level !== 'green' ? `<span class="sub urg-text-${r.urgency.level}">${esc(leftText(r.urgency.minutes_left) || r.urgency.reason)}</span>` : '') },
    { label: 'Teacher', cell: r => (r.onboarding !== 'demo' ? '<span class="muted">—</span>' : r.teacher_name ? esc(r.teacher_name) + (r.teacher_active ? '' : ' <span class="muted">(inactive)</span>') : pill('Unassigned', 'amber').__raw) },
    { label: 'Status', cell: r => pill(r.status).__raw + (r.admission_status ? `<span class="sub">Result: ${esc(r.admission_status)}</span>` : '')
      + (r.status === 'Follow-up' && r.followup_date ? `<span class="sub ${r.followup_date <= todayLocal() ? 'due' : ''}">Follow up ${esc(fmtFollowup(r))}</span>` : '') },
    ...(isTeacher ? [] : [{ label: 'Sales rep', cell: r => esc(r.sales_rep_name) }, { label: 'WhatsApp group', cell: r => (r.whatsapp_group_at ? '✓ created' : '<span class="muted">—</span>') }]),
    { label: 'Actions', cls: 'cell-actions', cell: r => (r.meet_link ? `<button class="btn small" type="button" data-copy-row="${r.id}" title="Copy Google Meet link">Copy link</button> ` : '') + (isTeacher
      ? `<a class="btn small ${r.result_id ? '' : 'primary'}" href="#/candidate/${r.id}">${r.result_id ? 'View result' : 'Record result'}</a>`
      : `<button class="btn small ${assign && can('manager') ? 'primary' : ''}" type="button" data-edit="${r.id}">${assign && can('manager') ? 'Assign teacher' : 'Edit'}</button> <a class="btn small" href="#/candidate/${r.id}">Open</a>`) },
  ], rows, filtered
    ? { empty: 'No candidates match these filters', emptyHint: ' Try clearing a filter.' }
    : { empty: isTeacher ? 'No demos assigned to you yet' : 'No candidates yet', emptyHint: isTeacher ? '' : ' Add the first candidate to start the list.' });
}

const PRETEST_MINUTES = 30;

/** Text staff paste into WhatsApp or email. */
export function meetMessage(c) {
  return `Nalla Malayalam Language Academy – Malayalam demo class\nStudent: ${c.student_name}\nWhen: ${fmtDT(c.pretest_at)} IST${familyAfter(c.pretest_at, c.family_tz)} (${PRETEST_MINUTES} minutes)\nJoin on Google Meet: ${c.meet_link}`;
}
function meetButtons(c) {
  return `<button class="btn small" type="button" data-copy-link="${esc(c.meet_link)}">Copy meeting link</button>
    <button class="btn small" type="button" data-copy-msg>Copy invite message</button>`;
}
function wireMeetButtons(root, c) {
  root.querySelectorAll('[data-copy-link]').forEach(b => b.addEventListener('click', () => copyText(c.meet_link, 'Meeting link copied')));
  root.querySelectorAll('[data-copy-msg]').forEach(b => b.addEventListener('click', () => copyText(meetMessage(c), 'Invite message copied')));
}
/** After saving: show the Meet link, or say why there is none. */
function reportMeet(r, isNew) {
  if (r.meet_error) { toast(r.meet_error, 'error'); return; }
  if (r.meet_status === 'not_connected') { toast(can('manager') ? 'No Meet link: connect Google in Settings first.' : 'No Meet link yet: Google is not connected (Manager → Settings).', 'error'); return; }
  if (isNew && r.meet_link) {
    drawer({
      title: 'Pre-test added',
      body: html`<p><strong>${r.student_name}</strong> · ${r.lead_id}</p>
        <p>${fmtDT(r.pretest_at)} IST · ${PRETEST_MINUTES} minutes</p>
        <div class="meet-box"><span class="meet-label">Google Meet</span><a href="${r.meet_link}" target="_blank" rel="noopener">${r.meet_link}</a></div>
        <div class="row">${raw(meetButtons(r))}</div>
        <p class="small muted">Share the link or the message over WhatsApp or email. It is also on the candidate's page.</p>`,
      foot: `<a class="btn" href="#/candidate/${r.id}">Open candidate</a><button class="btn primary" type="button" data-close>Done</button>`,
      onMount: d => { wireMeetButtons(d, r); d.querySelectorAll('a.btn').forEach(a => a.addEventListener('click', () => d.querySelector('[data-close]').click())); },
    });
  }
}

const GENDERS = ['Male', 'Female', 'Prefer not to say'];
const RELATIONSHIPS = ['Mother', 'Father', 'Guardian', 'Other'];
const ADULT_AGE = 18;

/** Add or edit a candidate. */
/** Add or edit a candidate. A new candidate can start from a call lead ({ prefill, callLead }). */
export function candidateForm(c, after, { prefill = null, callLead = null } = {}) {
  const src = c ?? prefill;
  const isMgr = can('manager');
  const editing = !!c;
  const key = uid();
  const date = src?.pretest_at ? src.pretest_at.slice(0, 10) : '';
  const time = src?.pretest_at ? src.pretest_at.slice(11, 16) : '';
  const statusList = isMgr ? STATUSES : (editing && ['Completed', 'Needs Review'].includes(c.status) ? [c.status] : SALES_STATUSES);
  const repDefault = src?.sales_rep_id ?? (state.reps.some(r => r.id === state.me.id) ? state.me.id : '');
  const minor0 = src?.age != null && src.age < ADULT_AGE;
  const teacherLocked = !!src?.result_id;
  const teacherField = isMgr ? `<div class="field"><label for="c-teacher">Demo teacher</label><select id="c-teacher" name="pretest_teacher_id" ${teacherLocked ? 'disabled' : ''}>${teacherOptions(src?.pretest_teacher_id ?? '', { blank: 'Not assigned yet' })}</select>${teacherLocked ? '<div class="hint">Locked: the assessment is recorded.</div>' : ''}</div>` : '';

  // Timing: a new candidate picks Confirmed / Not confirmed; editing keeps the full set of fields.
  const proc0 = src?.onboarding || 'demo';
  const tDate = (src?.onboarding === 'direct' && src.target_at) ? src.target_at.slice(0, 10) : '';
  const tTime = (src?.onboarding === 'direct' && src.target_at) ? src.target_at.slice(11, 16) : '';
  const timing = editing ? html`
      <fieldset data-proc="demo"><legend>Demo date and time</legend>
        <div class="grid3">
          <div class="field"><label for="c-date">Date</label><input id="c-date" name="date" type="date" value="${date}"></div>
          <div class="field"><label for="c-time">Time (IST)</label><input id="c-time" name="time" type="time" value="${time}"></div>
          <div class="field"><label for="c-conf">Time confirmation</label><select id="c-conf" name="time_confirmation">${raw(options(CONFIRM, c.time_confirmation))}</select></div>
        </div>
        <div class="grid2">
          <div class="field"><label for="c-status">Status</label><select id="c-status" name="status">${raw(options(statusList, c.status))}</select></div>
          ${raw(teacherField)}
        </div>
        <div id="clash-box"></div>
      </fieldset>` : html`
      <fieldset data-proc="demo"><legend>Demo date and time</legend>
        <div class="seg" role="radiogroup" aria-label="Demo time">
          <label><input type="radio" name="timing" value="confirmed" checked><span>Time confirmed</span></label>
          <label><input type="radio" name="timing" value="pending"><span>Not confirmed yet</span></label>
        </div>
        <div class="grid3">
          <div class="field" data-when="confirmed"><label for="c-date">Date *</label><input id="c-date" name="date" type="date" value="${date}"></div>
          <div class="field" data-when="confirmed"><label for="c-time">Time (IST) *</label><input id="c-time" name="time" type="time" value="${time}"></div>
          ${raw(teacherField)}
        </div>
        <p class="small muted hidden" data-when="pending">Status will be <b>Time Required</b>. Add the demo date and time later with Edit.</p>
        ${raw(isMgr ? '' : '<p class="small muted">The Manager assigns the demo teacher.</p>')}
        <div id="clash-box"></div>
      </fieldset>`;

  const fullBody = () => html`<form id="cand-form" novalidate>
      <fieldset><legend>Student</legend>
        <div class="grid2">
          <div class="field"><label for="c-first">First name *</label><input id="c-first" name="first_name" required maxlength="60" autocomplete="off" value="${src?.first_name ?? src?.student_name}"></div>
          <div class="field"><label for="c-last">Last name *</label><input id="c-last" name="last_name" required maxlength="60" autocomplete="off" value="${src?.last_name}"></div>
        </div>
        <div class="grid3">
          <div class="field"><label for="c-age">Age *</label><input id="c-age" name="age" type="number" min="2" max="99" inputmode="numeric" required value="${src?.age}"></div>
          <div class="field"><label for="c-gender">Gender</label><select id="c-gender" name="gender">${raw(options(GENDERS, src?.gender, 'Select'))}</select></div>
          <div class="field"><label for="c-loc">Location</label><input id="c-loc" name="location" maxlength="100" value="${src?.location}"></div>
        </div>
        <div class="field" id="adult-phone"><label for="c-phone">Phone *</label><input id="c-phone" name="phone" type="tel" maxlength="30" value="${minor0 ? '' : src?.phone}" placeholder="+91 98470 00000">
          <div class="hint">Required for students aged 18 and over.</div></div>
      </fieldset>
      <fieldset id="minor"><legend>Parent / guardian</legend>
        <div class="grid2">
          <div class="field"><label for="c-parent">Parent name *</label><input id="c-parent" name="parent_name" maxlength="100" value="${src?.parent_name}"></div>
          <div class="field"><label for="c-rel">Relationship *</label><select id="c-rel" name="parent_relationship">${raw(options(RELATIONSHIPS, src?.parent_relationship, 'Select'))}</select></div>
          <div class="field"><label for="c-pphone">Parent phone *</label><input id="c-pphone" name="phone" type="tel" maxlength="30" value="${minor0 ? src?.phone : ''}" placeholder="+91 98470 00000"></div>
          <div class="field"><label for="c-sphone">Student phone</label><input id="c-sphone" name="student_phone" type="tel" maxlength="30" value="${src?.student_phone}" placeholder="Optional for under 18"></div>
        </div>
      </fieldset>
      <div class="grid2">
        ${raw(editing ? `<div class="field"><label>Lead ID</label><input value="${esc(c.lead_id)}" disabled></div>`
          : '<div class="field"><label for="c-lead">Lead ID</label><input id="c-lead" name="lead_id" maxlength="30" placeholder="Leave blank to generate"></div>')}
        <div class="field"><label for="c-rep">Assigned Sales Representative *</label>
          <select id="c-rep" name="sales_rep_id" required>${raw(options(state.reps.filter(r => r.active || r.id === repDefault).map(r => [r.id, r.name]), repDefault, 'Select'))}</select></div>
      </div>
      <div class="field"><label for="c-email">Family email <span class="muted small">(optional: fee reminders and receipts by email)</span></label><input id="c-email" name="email" type="email" maxlength="120" autocomplete="off" value="${src?.email}"></div>
      <div class="field"><label for="c-addr">Address <span class="muted small">(optional)</span></label><textarea id="c-addr" name="address" rows="2" maxlength="300" placeholder="House, street, city, PIN / postcode, country">${src?.address}</textarea></div>
      <fieldset><legend>Student onboarding process</legend>
        <div class="seg seg-wrap" role="radiogroup" aria-label="Student onboarding process">
          ${raw([['direct', 'Direct admission'], ['demo', 'Demo requested'], ['group', 'Group demo suggested']].map(([k, l]) => `<label><input type="radio" name="onboarding" value="${k}" ${k === proc0 ? 'checked' : ''} ${editing && c.result_id && k !== proc0 ? 'disabled' : ''}><span>${l}</span></label>`).join(''))}
        </div>
        <div class="grid3" data-proc="direct">
          <div class="field"><label for="c-adate">Admission date *</label><input id="c-adate" name="adm_date" type="date" value="${tDate}"></div>
          <div class="field"><label for="c-atime">Time (IST) *</label><input id="c-atime" name="adm_time" type="time" value="${tTime}"></div>
        </div>
        <p class="small muted" data-proc="direct">No demo. The first class is an <b>evaluation</b>, so the teacher can plan the real number of classes. The Manager is alerted to arrange it.</p>
        <div class="grid3" data-proc="group">
          <div class="field"><label for="c-inform">Inform family by *</label><input id="c-inform" name="inform_by" type="date" value="${src?.onboarding === 'group' ? src.target_at : ''}"></div>
        </div>
        <p class="small muted" data-proc="group">Not urgent. The sales rep gets a reminder on this date.</p>
        ${raw(editing ? `<label class="check" data-proc-not-demo><input type="checkbox" name="cancelled" ${c.status === 'Cancelled' ? 'checked' : ''}> Cancelled (not joining)</label>` : '')}
        <p class="small muted" data-proc="demo">The Manager is alerted to arrange the demo with a teacher.</p>
      </fieldset>
      <fieldset><legend>Class time wanted</legend>
        <div class="grid2">
          <div class="field"><label for="c-tz">Family time zone</label><select id="c-tz" name="family_tz">${raw(zoneOptions(src?.family_tz))}</select><div class="hint" id="c-tz-hint"></div></div>
          <div class="field"><label for="c-mode">Class type wanted</label><select id="c-mode" name="wanted_mode">${raw(options([['1:1', '1:1'], ['3:1', '3:1 group'], ['10:1', '10:1 batch']], src?.wanted_mode ?? '', 'Not sure yet'))}</select></div>
        </div>
        <div class="field"><span class="label">Days</span><div class="chips" role="group" aria-label="Preferred days">
          ${raw(WEEKDAYS.map((d, i) => `<label class="chip"><input type="checkbox" name="pd${i}" ${(src?.pref_days ?? '1,2,3,4,5').split(',').includes(String(i)) ? 'checked' : ''}><span>${d}</span></label>`).join(''))}</div></div>
        <div class="grid3">
          <div class="field"><label for="c-ptime">Time (IST)</label><input id="c-ptime" name="pref_time" type="time" value="${src?.pref_time}"></div>
          <div class="field" id="c-ftime-f"><label for="c-ftime">Family's time</label><input id="c-ftime" type="time"></div>
        </div>
        <p class="small muted">Used for free times, suggested teachers and groups. Leave the time empty if the family hasn't said.</p>
      </fieldset>
      ${raw(timing)}
      ${raw(editing ? `<div class="field"><label for="c-wa">WhatsApp group invite link <span class="muted small">(optional)</span></label><input id="c-wa" name="whatsapp_link" type="url" maxlength="300" value="${esc(c.whatsapp_link || '')}" placeholder="https://chat.whatsapp.com/…"></div>` : '')}
      <div class="field"><label for="c-notes">Notes</label><textarea id="c-notes" name="notes" maxlength="2000">${src?.notes}</textarea></div>
      <div id="dup-box"></div>
    </form>`;
  // A new candidate (from a call or the + button): the few things the call already knows; the rest under More details.
  const procSeg = html`<div class="seg seg-wrap" role="radiogroup" aria-label="Student onboarding process">
          ${raw([['direct', 'Direct admission'], ['demo', 'Demo requested'], ['group', 'Group demo']].map(([k, l]) => `<label><input type="radio" name="onboarding" value="${k}" ${k === proc0 ? 'checked' : ''}><span>${l}</span></label>`).join(''))}
        </div>`;
  const shortBody = () => html`<form id="cand-form" class="short-form" novalidate>
      ${raw(callLead && src?.phone ? `<p class="small muted">From the call with ${esc(src.phone)}</p>` : '')}
      <div class="grid2">
        <div class="field"><label for="c-name">Child's name *</label><input id="c-name" name="student_name" required maxlength="100" autocomplete="off" value="${[src?.first_name ?? src?.student_name, src?.last_name].filter(Boolean).join(' ')}"></div>
        <div class="field"><label for="c-age">Age *</label><input id="c-age" name="age" type="number" min="2" max="99" inputmode="numeric" required value="${src?.age}"></div>
      </div>
      <div class="grid2">
        <div class="field"><label for="c-phone" id="c-phone-l">Parent's phone *</label><input id="c-phone" name="phone" type="tel" maxlength="30" value="${src?.phone}" placeholder="+91 98470 00000"><div class="hint" id="c-tz-hint"></div></div>
        <div class="field" id="parent-f"><label for="c-parent">Parent's name *</label><input id="c-parent" name="parent_name" maxlength="100" value="${src?.parent_name}"></div>
      </div>
      <div class="field"><span class="label">Process</span>${raw(procSeg)}</div>
      <div data-proc="direct"><div class="grid2">
          <div class="field"><label for="c-adate">Admission date *</label><input id="c-adate" name="adm_date" type="date" value="${tDate}"></div>
          <div class="field"><label for="c-atime">Time (IST) *</label><input id="c-atime" name="adm_time" type="time" value="${tTime}"></div></div>
        <p class="small muted">No demo: the first class is the evaluation.</p></div>
      <div data-proc="group"><div class="grid2"><div class="field"><label for="c-inform">Inform family by *</label><input id="c-inform" name="inform_by" type="date" value="${src?.onboarding === 'group' ? src.target_at : ''}"></div></div></div>
      <div data-proc="demo">
        <div class="seg" role="radiogroup" aria-label="Demo time">
          <label><input type="radio" name="timing" value="confirmed" checked><span>Demo time confirmed</span></label>
          <label><input type="radio" name="timing" value="pending"><span>Not confirmed yet</span></label>
        </div>
        <div class="grid3">
          <div class="field" data-when="confirmed"><label for="c-date">Demo date *</label><input id="c-date" name="date" type="date" value="${date}"></div>
          <div class="field" data-when="confirmed"><label for="c-time">Time (IST) *</label><input id="c-time" name="time" type="time" value="${time}"><div class="hint" id="c-dfam"></div></div>
          ${raw(teacherField)}
        </div>
        <div id="clash-box"></div>
      </div>
      <div class="field"><span class="label">Class time wanted</span>
        <div class="want-row"><div class="chips" role="group" aria-label="Preferred days">
          ${raw(WEEKDAYS.map((d, i) => `<label class="chip"><input type="checkbox" name="pd${i}" ${(src?.pref_days ?? '1,2,3,4,5').split(',').includes(String(i)) ? 'checked' : ''}><span>${d}</span></label>`).join(''))}</div>
          <input id="c-ptime" name="pref_time" type="time" value="${src?.pref_time}" aria-label="Time wanted (IST)">
          <select id="c-mode" name="wanted_mode" aria-label="Class type wanted">${raw(options([['1:1', '1:1'], ['3:1', 'Batch of 3'], ['10:1', 'Batch of 10']], src?.wanted_mode ?? '', 'Class type?'))}</select>
        </div><div class="hint" id="c-ftime-h"></div></div>
      <details class="more"><summary>More details <span class="muted small">(optional: gender, relationship, student's phone, email, address, notes, time zone, sales rep)</span></summary>
        <div class="grid3">
          <div class="field"><label for="c-gender">Gender</label><select id="c-gender" name="gender">${raw(options(GENDERS, src?.gender, 'Select'))}</select></div>
          <div class="field"><label for="c-rel">Relationship</label><select id="c-rel" name="parent_relationship">${raw(options(RELATIONSHIPS, src?.parent_relationship, 'Select'))}</select></div>
          <div class="field"><label for="c-loc">Location</label><input id="c-loc" name="location" maxlength="100" value="${src?.location}"></div>
        </div>
        <div class="grid2">
          <div class="field"><label for="c-sphone">Student's own phone</label><input id="c-sphone" name="student_phone" type="tel" maxlength="30" value="${src?.student_phone}"></div>
          <div class="field"><label for="c-email">Family email</label><input id="c-email" name="email" type="email" maxlength="120" autocomplete="off" value="${src?.email}"></div>
        </div>
        <div class="field"><label for="c-addr">Address</label><textarea id="c-addr" name="address" rows="2" maxlength="300" placeholder="House, street, city, PIN / postcode, country">${src?.address}</textarea></div>
        <div class="grid3">
          <div class="field"><label for="c-tz">Family time zone</label><select id="c-tz" name="family_tz">${raw(zoneOptions(src?.family_tz))}</select></div>
          <div class="field"><label for="c-rep">Sales rep *</label><select id="c-rep" name="sales_rep_id" required>${raw(options(state.reps.filter(r => r.active || r.id === repDefault).map(r => [r.id, r.name]), repDefault, 'Select'))}</select></div>
          <div class="field"><label for="c-lead">Lead ID</label><input id="c-lead" name="lead_id" maxlength="30" placeholder="Made for you"></div>
        </div>
        <div class="field"><label for="c-notes">Notes</label><textarea id="c-notes" name="notes" maxlength="2000">${src?.notes}</textarea></div>
      </details>
      <div id="dup-box"></div>
    </form>`;

  const fullMount = (d, close) => {
  const form = d.querySelector('#cand-form');
  const $ = sel => form.querySelector(sel);
  const show = (el, on) => { el.classList.toggle('hidden', !on); el.querySelectorAll('input, select, textarea').forEach(x => { x.disabled = !on; }); };

  // Age < 18 shows the parent section; its phone field becomes the main contact number.
  const isMinor = () => $('#c-age').value !== '' && Number($('#c-age').value) < ADULT_AGE;
  const syncAge = () => {
    const minor = isMinor();
    const from = minor ? $('#c-phone') : $('#c-pphone'); const to = minor ? $('#c-pphone') : $('#c-phone');
    if (!from.disabled && from.value && !to.value) to.value = from.value;
    show($('#minor'), minor); show($('#adult-phone'), !minor);
  };
  $('#c-age').addEventListener('input', syncAge);
  syncAge();

  // Family time zone: guessed from the phone's country code until someone picks one; family time ⇄ IST.
  let tzTouched = !!src?.family_tz;
  const tzSel = $('#c-tz'); const pT = $('#c-ptime'); const fT = $('#c-ftime');
  const india = () => tzSel.value === 'Asia/Kolkata';
  const syncFamily = () => {
    $('#c-ftime-f').classList.toggle('hidden', india());
    $('#c-ftime-f label').textContent = india() ? "Family's time" : `Time in ${tzSel.selectedOptions[0].textContent.replace(/ \(.*\)/, '')}`;
    fT.value = pT.value && !india() ? toZone(pT.value, tzSel.value).time : '';
  };
  const guess = () => {
    if (tzTouched) return;
    const phone = (isMinor() ? $('#c-pphone') : $('#c-phone')).value;
    const g = guessZone(phone);
    $('#c-tz-hint').textContent = g && g.ask ? `${g.ask} number: choose the zone.` : g && g.zone ? 'Guessed from the phone number.' : '';
    if (g && g.zone) { tzSel.value = g.zone; syncFamily(); }
  };
  tzSel.addEventListener('change', () => { tzTouched = true; $('#c-tz-hint').textContent = ''; syncFamily(); });
  ['#c-phone', '#c-pphone'].forEach(sel => $(sel).addEventListener('input', guess));
  pT.addEventListener('input', syncFamily);
  fT.addEventListener('input', () => { if (fT.value && !india()) pT.value = fromZone(fT.value, tzSel.value); });
  syncFamily(); guess();

  const proc = () => form.querySelector('[name=onboarding]:checked')?.value || 'demo';
  const syncProc = () => {
    form.querySelectorAll('[data-proc]').forEach(el => show(el, el.dataset.proc === proc()));
    form.querySelectorAll('[data-proc-not-demo]').forEach(el => show(el, proc() !== 'demo'));
    if (proc() === 'demo') syncTiming();
  };
  form.querySelectorAll('[name=onboarding]').forEach(x => x.addEventListener('change', () => { syncProc(); checkClash(); }));
  const timingMode = () => (proc() !== 'demo' ? 'none' : editing ? 'edit' : form.querySelector('[name=timing]:checked').value);
  const syncTiming = () => {
    if (editing || proc() !== 'demo') return;
    const confirmed = timingMode() === 'confirmed';
    form.querySelectorAll('[data-when="confirmed"]').forEach(el => show(el, confirmed));
    form.querySelectorAll('[data-when="pending"]').forEach(el => el.classList.toggle('hidden', confirmed));
  };
  form.querySelectorAll('[name=timing]').forEach(r => r.addEventListener('change', () => { syncTiming(); checkClash(); }));
  syncProc();

  // Manager: warn (never block) when the chosen teacher is already busy at that time.
  let clashSeq = 0;
  async function checkClash() {
    const box = d.querySelector('#clash-box'); const teacher = $('#c-teacher');
    if (!box || !teacher) return;
    const at = $('#c-date')?.value && $('#c-time')?.value && !$('#c-date').disabled ? `${$('#c-date').value}T${$('#c-time').value}` : '';
    if (!teacher.value || teacher.disabled || !at) { box.innerHTML = ''; return; }
    const my = ++clashSeq;
    try {
      const r = await get(`/api/pretest-clash?teacher=${teacher.value}&at=${encodeURIComponent(at)}${editing ? '&candidate=' + c.id : ''}`);
      if (my !== clashSeq) return;
      const items = [
        ...r.busy.map(b => `${b.kind} ${b.code} with ${b.student_name}, ${fmtTime(b.start.slice(11))}–${fmtTime(b.end.slice(11))}`),
        ...r.warnings.map(w => `This time is ${w}`),
        ...(r.notes || []),
      ];
      box.innerHTML = items.length ? `<div class="notice warn" role="alert"><strong>${esc(r.teacher)} ${r.busy.length ? 'is busy at this time' : 'may not be available'}:</strong>
        <ul>${items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>You can still save, or pick another time or teacher.</div>` : '';
    } catch { if (my === clashSeq) box.innerHTML = ''; }
  }
  ['#c-teacher', '#c-date', '#c-time'].forEach(sel => $(sel)?.addEventListener('change', checkClash));
  checkClash();

  let confirmDup = false;
  onSubmit(form, async v => {
    const need = (val, label) => { if (!String(val ?? '').trim()) throw Object.assign(new Error(`${label} is required`), { data: { field: label } }); };
    need(v.first_name, 'First name'); need(v.last_name, 'Last name'); need(v.age, 'Age');
    const minor = isMinor();
    if (minor) { need(v.parent_name, 'Parent name'); need(v.parent_relationship, 'Relationship'); need(v.phone, 'Parent phone'); }
    else need(v.phone, 'Phone');
    const mode = timingMode();
    if (mode === 'confirmed') { need(v.date, 'Date'); need(v.time, 'Time (IST)'); }
    if (proc() === 'direct') { need(v.adm_date, 'Admission date *'); need(v.adm_time, 'Time (IST) *'); }
    if (proc() === 'group') need(v.inform_by, 'Inform family by *');
    if (mode === 'edit' && ((v.date && !v.time) || (!v.date && v.time))) throw new Error('Enter both the demo date and time, or leave both empty');
    const body = {
      first_name: v.first_name, last_name: v.last_name, age: v.age, gender: v.gender, location: v.location, phone: v.phone,
      parent_name: minor ? v.parent_name : '', parent_relationship: minor ? v.parent_relationship : '', student_phone: minor ? v.student_phone : '',
      sales_rep_id: v.sales_rep_id, notes: v.notes, confirm_duplicate: confirmDup, address: v.address, onboarding: proc(),
      family_tz: v.family_tz, wanted_mode: v.wanted_mode || null, pref_time: v.pref_time || '', email: v.email || '',
      pref_days: WEEKDAYS.map((_, i) => (v['pd' + i] ? i : -1)).filter(i => i >= 0).join(','),
    };
    if (v.pref_time && !body.pref_days) throw new Error('Choose the days for the class time wanted');
    if (proc() === 'direct') body.target_at = `${v.adm_date}T${v.adm_time}`;
    if (proc() === 'group') body.target_at = v.inform_by;
    if (editing) body.whatsapp_link = v.whatsapp_link || '';
    if (editing && proc() !== 'demo') body.status = v.cancelled ? 'Cancelled' : proc() === 'direct' ? 'Direct Admission' : 'Group Demo';
    if (mode === 'edit') {
      Object.assign(body, { pretest_at: v.date ? `${v.date}T${v.time}` : '', time_confirmation: v.time_confirmation, status: v.status });
    } else if (mode === 'confirmed') {
      Object.assign(body, { pretest_at: `${v.date}T${v.time}`, time_confirmation: 'Confirmed' });
    } else if (mode === 'pending') {
      Object.assign(body, { pretest_at: '', time_confirmation: 'Not Confirmed' });
    }
    if (isMgr && v.pretest_teacher_id !== undefined) body.pretest_teacher_id = v.pretest_teacher_id || null;
    if (!editing) { body.lead_id = v.lead_id; body.idempotency_key = key; if (callLead) body.call_lead_id = callLead; }
    try {
      const r = editing ? await api('PATCH', `/api/candidates/${c.id}`, body) : await api('POST', '/api/candidates', body);
      close();
      toast(editing ? 'Candidate updated' : `Candidate added as ${r.lead_id}`);
      after && after();
      reportMeet(r, !editing);
    } catch (e) {
      if (e instanceof ApiError && e.data.code === 'POSSIBLE_DUPLICATE') {
        const box = d.querySelector('#dup-box');
        box.innerHTML = `<div class="notice warn" role="alert">${esc(e.message)} If this is a different child, save again to add them anyway.
          <ul>${e.data.duplicates.map(x => `<li><a href="#/candidate/${x.id}">${esc(x.lead_id)} · ${esc(x.student_name)}</a></li>`).join('')}</ul></div>`;
        confirmDup = true;
        d.querySelector('button[form="cand-form"]').dataset.label = 'Add anyway';
        return;
      }
      throw e;
    }
  });
};
  const shortMount = (d, close) => shortFormMount(d, close, { src, key, callLead, after, isMgr });

  drawer({
    title: editing ? `Edit ${c.student_name}` : 'Add candidate',
    body: editing ? fullBody() : shortBody(),
    foot: `<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="cand-form">${editing ? 'Save changes' : 'Add candidate'}</button>`,
    onMount: editing ? fullMount : shortMount,
  });
}

/** The short Add candidate form: show / hide by age and process, guess the time zone from the phone, save. */
function shortFormMount(d, close, { src, key, callLead, after, isMgr }) {
  const form = d.querySelector('#cand-form');
  const $ = sel => form.querySelector(sel);
  const show = (el, on) => { el.classList.toggle('hidden', !on); el.querySelectorAll('input, select, textarea').forEach(x => { x.disabled = !on; }); };
  const isMinor = () => $('#c-age').value === '' || Number($('#c-age').value) < ADULT_AGE;
  const syncAge = () => {
    const minor = isMinor();
    $('#c-phone-l').textContent = minor ? "Parent's phone *" : 'Phone *';
    show($('#parent-f'), minor); $('#c-rel').disabled = !minor; $('#c-sphone').disabled = !minor;
  };
  $('#c-age').addEventListener('input', syncAge); syncAge();

  // Time zone from the phone's country code (changeable under More details); family times shown next to IST.
  let tzTouched = !!src?.family_tz;
  const tzSel = $('#c-tz');
  const zoneName = () => tzSel.selectedOptions[0].textContent.replace(/ \(.*\)/, '');
  const syncTimes = () => {
    const z = tzSel.value; const india = z === 'Asia/Kolkata';
    const f = t => (t && !india && familyLabel(t, z) ? `= ${familyLabel(t, z)}` : '');
    $('#c-dfam').textContent = f($('#c-time').value);
    $('#c-ftime-h').textContent = $('#c-ptime').value && !india ? `Time (IST) ${f($('#c-ptime').value)}` : 'Time in IST. Leave the time empty if the family hasn\'t said.';
  };
  const guess = () => {
    const g = guessZone($('#c-phone').value);
    if (!tzTouched && g && g.zone) tzSel.value = g.zone;
    $('#c-tz-hint').textContent = g && g.ask && !tzTouched ? `${g.ask} number: choose the time zone under More details.` : tzSel.value !== 'Asia/Kolkata' ? `${zoneName()}${tzTouched ? '' : ' (from the number)'}` : '';
    syncTimes();
  };
  tzSel.addEventListener('change', () => { tzTouched = true; guess(); });
  $('#c-phone').addEventListener('input', guess);
  ['#c-time', '#c-ptime'].forEach(x => $(x).addEventListener('input', syncTimes));
  guess();

  const proc = () => form.querySelector('[name=onboarding]:checked')?.value || 'demo';
  const confirmed = () => form.querySelector('[name=timing]:checked')?.value === 'confirmed';
  const sync = () => {
    form.querySelectorAll('[data-proc]').forEach(el => show(el, el.dataset.proc === proc()));
    if (proc() === 'demo') {
      form.querySelectorAll('[data-when="confirmed"]').forEach(el => show(el, confirmed()));
      form.querySelector('[name=timing][value=pending]').disabled = false; form.querySelector('[name=timing][value=confirmed]').disabled = false;
    }
  };
  form.querySelectorAll('[name=onboarding], [name=timing]').forEach(x => x.addEventListener('change', () => { sync(); checkClash(); }));
  sync();

  let clashSeq = 0;
  async function checkClash() {
    const box = d.querySelector('#clash-box'); const teacher = $('#c-teacher');
    if (!box || !teacher) return;
    const at = proc() === 'demo' && confirmed() && $('#c-date').value && $('#c-time').value ? `${$('#c-date').value}T${$('#c-time').value}` : '';
    if (!teacher.value || !at) { box.innerHTML = ''; return; }
    const my = ++clashSeq;
    try {
      const r = await get(`/api/pretest-clash?teacher=${teacher.value}&at=${encodeURIComponent(at)}`);
      if (my !== clashSeq) return;
      const items = [...r.busy.map(b => `${b.kind} ${b.code} with ${b.student_name}, ${fmtTime(b.start.slice(11))}–${fmtTime(b.end.slice(11))}`), ...r.warnings.map(w => `This time is ${w}`), ...(r.notes || [])];
      box.innerHTML = items.length ? `<div class="notice warn" role="alert"><strong>${esc(r.teacher)} ${r.busy.length ? 'is busy at this time' : 'may not be available'}:</strong>
        <ul>${items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>You can still save, or pick another time or teacher.</div>` : '';
    } catch { if (my === clashSeq) box.innerHTML = ''; }
  }
  ['#c-teacher', '#c-date', '#c-time'].forEach(sel => $(sel)?.addEventListener('change', checkClash));

  let confirmDup = false;
  onSubmit(form, async v => {
    const need = (val, label, more = false) => {
      if (String(val ?? '').trim()) return;
      if (more) $('details.more').open = true;
      throw Object.assign(new Error(`${label} is required`), { data: { field: label } });
    };
    need(v.student_name, "Child's name"); need(v.age, 'Age'); need(v.phone, isMinor() ? "Parent's phone" : 'Phone');
    if (isMinor()) need(v.parent_name, "Parent's name");
    if (proc() === 'demo' && confirmed()) { need(v.date, 'Demo date'); need(v.time, 'Time (IST)'); }
    if (proc() === 'direct') { need(v.adm_date, 'Admission date'); need(v.adm_time, 'Time (IST)'); }
    if (proc() === 'group') need(v.inform_by, 'Inform family by');
    need(v.sales_rep_id, 'Sales rep', true);
    const minor = isMinor();
    const body = {
      student_name: v.student_name, age: v.age, phone: v.phone, gender: v.gender || null, location: v.location,
      parent_name: minor ? v.parent_name : '', parent_relationship: minor ? (v.parent_relationship || null) : null, student_phone: minor ? v.student_phone : '',
      sales_rep_id: v.sales_rep_id, notes: v.notes, confirm_duplicate: confirmDup, address: v.address, onboarding: proc(),
      family_tz: v.family_tz, wanted_mode: v.wanted_mode || null, pref_time: v.pref_time || '', email: v.email || '',
      pref_days: WEEKDAYS.map((_, i) => (v['pd' + i] ? i : -1)).filter(i => i >= 0).join(','),
      lead_id: v.lead_id, idempotency_key: key,
    };
    if (v.pref_time && !body.pref_days) throw new Error('Choose the days for the class time wanted');
    if (proc() === 'direct') body.target_at = `${v.adm_date}T${v.adm_time}`;
    if (proc() === 'group') body.target_at = v.inform_by;
    if (proc() === 'demo') Object.assign(body, confirmed() ? { pretest_at: `${v.date}T${v.time}`, time_confirmation: 'Confirmed' } : { pretest_at: '', time_confirmation: 'Not Confirmed' });
    if (isMgr && v.pretest_teacher_id) body.pretest_teacher_id = v.pretest_teacher_id;
    if (callLead) body.call_lead_id = callLead;
    try {
      const r = await api('POST', '/api/candidates', body);
      close();
      toast(`Candidate added as ${r.lead_id}`);
      after && after(r);
      reportMeet(r, true);
    } catch (e) {
      if (e instanceof ApiError && e.data.code === 'POSSIBLE_DUPLICATE') {
        d.querySelector('#dup-box').innerHTML = `<div class="notice warn" role="alert">${esc(e.message)} If this is a different child, save again to add them anyway.
          <ul>${e.data.duplicates.map(x => `<li><a href="#/candidate/${x.id}">${esc(x.lead_id)} · ${esc(x.student_name)}</a></li>`).join('')}</ul></div>`;
        confirmDup = true;
        d.querySelector('button[form="cand-form"]').dataset.label = 'Add anyway';
        return;
      }
      throw e;
    }
  });
}

function meetPanel(c) {
  if (c.meet_link) {
    return `<section class="panel"><h2>Google Meet</h2>
      <div class="meet-box"><a href="${esc(c.meet_link)}" target="_blank" rel="noopener">${esc(c.meet_link)}</a></div>
      <div class="row">${meetButtons(c)}</div></section>`;
  }
  if (c.status === 'Cancelled') return '';
  const canMake = can('manager', 'sales') && c.pretest_at;
  return `<section class="panel"><h2>Google Meet</h2>
    <p class="muted small">${c.pretest_at ? 'No meeting link yet.' : 'A meeting link is created when the demo time is confirmed.'}</p>
    ${canMake ? '<button class="btn small" type="button" id="make-meet">Create meeting link</button>' : ''}</section>`;
}

// ---------- One journey: Call → Candidate → Demo → Admission → Classes, with the next step on top ----------
const STEPS = ['Call', 'Candidate', 'Demo', 'Admission', 'Classes'];

/** Which step the candidate is on (0–5) and whether the demo is skipped. */
function journeyState(c) {
  const r = c.result;
  if (Number(c.enrollment_count)) return { at: 5 };
  if (c.onboarding === 'direct') return { at: 3, demo: 'No demo' };
  if (c.onboarding === 'group') return { at: 2, demo: 'Group demo' };
  if (r && r.admission_status === 'Confirmed') return { at: 3 };
  return { at: 2 };
}
function journeyHtml(c) {
  const j = journeyState(c); const off = c.status === 'Cancelled';
  return `<ol class="journey${off ? ' off' : ''}" aria-label="Journey">${STEPS.map((s, i) => {
    const skip = i === 2 && j.demo === 'No demo';
    const cls = skip ? 'skip' : i < j.at ? 'done' : i === j.at && !off ? 'now' : '';
    const label = i === 2 && j.demo ? j.demo : s;
    return `<li class="${cls}"${i === j.at && !off ? ' aria-current="step"' : ''}><i aria-hidden="true">${cls === 'done' ? '✓' : skip ? '–' : i + 1}</i><span>${esc(label)}</span></li>`;
  }).join('')}</ol>`;
}

/** The one thing to do next. Returns { title, text, buttons: html }. */
function nextStep(c, { isMgr, canSetup }) {
  const r = c.result; const j = journeyState(c);
  const share = canShare() ? '<button class="btn" type="button" data-share>Share fees / stories</button>' : '';
  const when = at => `${fmtDT(at)} IST${familyAfter(at, c.family_tz)}`;
  if (c.status === 'Cancelled') return { title: 'Cancelled', text: 'Not joining. Edit the candidate to reopen.', buttons: '' };
  if (j.at === 5) return { title: 'Classes booked ✓', text: 'The admission is done and the classes are on the calendar.', buttons: c.student_id ? `<a class="btn primary" href="#/student/${c.student_id}">Open student</a>` : '' };
  if (j.at === 3) {
    const text = c.onboarding === 'direct' ? 'Direct admission: no demo. The first class is the evaluation.' : `Demo: ${r.recommended_course} recommended${r.teacher_name ? ' by ' + r.teacher_name : ''}.`;
    return canSetup ? { title: 'Set up admission', text: text + ' One form: course, teacher, days, fee and first payment. Classes are booked when you save.', buttons: '<button class="btn primary" type="button" id="setup">Set up admission</button>' + share }
      : { title: 'Ready for admission', text: text + ' The Manager sets up the admission.', buttons: share };
  }
  if (c.onboarding === 'group') {
    return { title: c.target_at ? `Tell the family by ${fmtDate(c.target_at)}` : 'Group demo suggested', text: c.group_plan_id ? `Planned ${c.plan_format} group with ${c.plan_teacher_name}.` : 'Add the child to a planned group in Class time wanted, or on Free class times.', buttons: share };
  }
  if (r && r.admission_status === 'Follow-up') return { title: 'Follow up with the family', text: r.followup_date ? fmtFollowup(r) + (r.followup_note ? ` · ${r.followup_note}` : '') : 'The family wants time to decide.', buttons: share };
  if (r && r.admission_status === 'Not Interested') return { title: 'Not interested', text: r.objection || 'The family decided not to join.', buttons: '' };
  if (!c.pretest_at) return { title: 'Set the demo time', text: 'Agree a time with the family, then add it.', buttons: can('manager', 'sales') ? '<button class="btn primary" type="button" data-edit-c>Add the demo time</button>' + share : '' };
  if (!c.pretest_teacher_id) {
    return isMgr ? { title: `Book the demo: ${when(c.pretest_at)}`, text: 'Finding a free teacher…', buttons: '', suggest: true }
      : { title: `Demo ${when(c.pretest_at)}`, text: 'Waiting for the Manager to assign a demo teacher.', buttons: share };
  }
  if (!r) {
    const mine = can('teacher') && c.pretest_teacher_id === state.me.teacher_id;
    if (isMgr && !c.arranged_at) return { title: `Confirm the demo with ${c.teacher_name}`, text: when(c.pretest_at), buttons: `<button class="btn primary" type="button" data-step="arranged" data-id="${c.id}">✓ Demo arranged</button>` };
    if (mine || isMgr) return { title: 'Record the demo result', text: `${c.teacher_name} · ${when(c.pretest_at)}`, buttons: '<button class="btn primary" type="button" data-go-result>Record the result</button>' };
    return { title: `Demo with ${c.teacher_name}`, text: `${when(c.pretest_at)}. ${c.teacher_name} records the result after the demo.`, buttons: share };
  }
  return { title: 'Waiting for the demo result', text: '', buttons: share };
}

/** A panel that folds (WhatsApp group, Google Meet, history). */
const fold = (section, note = '') => section.replace(/^<section class="panel"([^>]*)><h2>(.*?)<\/h2>/, (_, attrs, h) => `<details class="panel fold"${attrs}><summary><h2>${h}</h2>${note ? `<span class="small muted">${esc(note)}</span>` : ''}</summary>`).replace(/<\/section>\s*$/, '</details>');

const DELETE_REASONS = ['Added twice by mistake', 'Wrong number', 'Test entry', 'Not a real enquiry'];
function canDelete(c) {
  if (Number(c.enrollment_count)) return false;
  if (['admin', 'manager'].includes(state.me.access_role)) return true;
  return can('sales') && c.sales_rep_id === state.me.id && !c.result_id;
}
function deleteForm(c) {
  drawer({
    title: `Delete ${c.student_name}?`,
    body: html`<form id="del-form" novalidate>
      <p>This removes the candidate, their demo result and files. The call history stays in Calls. This can't be undone.</p>
      <div class="field"><label for="del-r">Reason *</label><input id="del-r" name="reason" maxlength="300" list="del-rs" required autocomplete="off">
        <datalist id="del-rs">${raw(DELETE_REASONS.map(x => `<option value="${esc(x)}">`).join(''))}</datalist></div>
      <p class="small muted">The deletion (who, when, the reason and what the record held) stays in the change log.</p></form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn danger" type="submit" form="del-form">Delete candidate</button>',
    onMount: (d, close) => onSubmit(d.querySelector('#del-form'), async v => {
      if (!String(v.reason || '').trim()) throw Object.assign(new Error('Reason is required'), { data: { field: 'Reason *' } });
      await api('DELETE', `/api/candidates/${c.id}`, { reason: v.reason });
      close(); toast(`${c.student_name} (${c.lead_id}) deleted`); window.dispatchEvent(new Event('nm:changed')); go('/pretests');
    }),
  });
}

export async function renderCandidate(page, { id }) {
  const c = await get('/api/candidates/' + id);
  const isMgr = can('manager');
  const r = c.result;
  const canEditResult = (isMgr || (can('teacher') && c.pretest_teacher_id === state.me.teacher_id)) && (!r || !r.reviewed_at || isMgr);
  const canSetup = isMgr && !Number(c.enrollment_count) && ((r && r.admission_status === 'Confirmed' && c.student_id) || (c.onboarding === 'direct' && c.status === 'Direct Admission'));
  const nx = nextStep(c, { isMgr, canSetup });
  const del = canDelete(c);
  page.innerHTML = html`
    <div class="page-head"><div><h1>${c.student_name}</h1>
      <div class="sub">${c.lead_id} · ${raw(pill(c.status).__raw)} · ${raw(processPill(c))}${c.location ? ' · ' + c.location : ''}</div></div>
      <div class="actions">
        ${raw(can('manager', 'sales') ? '<button class="btn" type="button" id="edit">Edit</button>' : '')}
        ${raw(c.student_id && can('manager') && Number(c.enrollment_count) ? `<a class="btn" href="#/student/${c.student_id}">Student profile</a>` : '')}
        ${raw(del ? '<details class="menu"><summary class="btn" aria-label="More actions">⋯ More</summary><div class="menu-list"><button type="button" id="del-cand" class="danger-text">Delete candidate</button></div></details>' : '')}
      </div></div>
    ${raw(journeyHtml(c))}
    <section class="next-step" id="next"><div><div class="small muted">Next step</div><b>${nx.title}</b>
      <div class="small" id="nx-text">${nx.text}</div>
      ${raw(c.urgency && c.urgency.level !== 'green' && !Number(c.enrollment_count) ? `<div class="urg urg-${c.urgency.level} top-gap"><b>${esc(leftText(c.urgency.minutes_left) || 'Needs action')}</b> · ${esc(c.urgency.reason)}${c.alerted_at ? ' · Admin and Manager were alerted' : ''}</div>` : '')}
      ${raw(doneLine(c) ? `<div class="small muted top-gap">${doneLine(c)}</div>` : '')}</div>
      <div class="row nx-acts" id="nx-acts">${raw(nx.buttons)}</div></section>
    <div class="cols-3">
      <div class="stack">
        <section class="panel" id="result-panel"></section>
        ${raw(can('teacher') ? '' : wantPanel(c))}
        ${raw(fold(whatsappPanel(c), c.whatsapp_group_at ? '✓ Created' : 'Not made yet'))}
        ${raw(c.onboarding === 'demo' ? fold(meetPanel(c), c.meet_link ? 'Link ready' : 'No link yet') : '')}
        ${raw(c.history ? fold(`<section class="panel"><h2>Change history</h2>${historyList(c.history)}</section>`) : '')}
      </div>
      <section class="panel"><h2>Candidate</h2><dl class="facts">
        <dt>Age</dt><dd>${c.age ?? '—'}</dd>
        <dt>Gender</dt><dd>${c.gender || '—'}</dd>
        <dt>Parent</dt><dd>${c.parent_name || '—'}${c.parent_relationship ? ` (${c.parent_relationship})` : ''}</dd>
        ${raw(c.phone ? `<dt>${c.age != null && c.age < ADULT_AGE ? 'Parent phone' : 'Phone'}</dt><dd><a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>${canShare() ? ' <button class="btn small" type="button" data-share><span class="waicon" aria-hidden="true"></span>Share</button>' : ''}</dd>` : '')}
        ${raw(c.student_phone ? `<dt>Student phone</dt><dd><a href="tel:${esc(c.student_phone)}">${esc(c.student_phone)}</a></dd>` : '')}
        <dt>Location</dt><dd>${c.location || '—'}</dd>
        <dt>Address</dt><dd>${c.address || '—'}</dd>
        ${raw(c.email ? `<dt>Email</dt><dd><a href="mailto:${esc(c.email)}">${esc(c.email)}</a></dd>` : '')}
        <dt>Sales rep</dt><dd>${c.sales_rep_name}</dd>
        <dt>Family time zone</dt><dd>${c.family_tz ? shortName(c.family_tz) : 'India'}</dd>
        <dt>Demo</dt><dd>${c.onboarding !== 'demo' ? '—' : c.pretest_at ? fmtDT(c.pretest_at) + ' IST' + familyAfter(c.pretest_at, c.family_tz) : 'Not set'}</dd>
        <dt>Time</dt><dd>${raw(pill(c.time_confirmation).__raw)}</dd>
        <dt>Teacher</dt><dd>${c.teacher_name || 'Not assigned'}</dd>
        <dt>Notes</dt><dd>${c.notes || '—'}</dd>
      </dl>
      ${raw(isMgr && c.onboarding !== 'group' && !c.teacher_contacted_at && !Number(c.enrollment_count) ? `<div class="row top-gap"><button class="btn small" type="button" data-step="teacher_contacted" data-id="${c.id}">✓ Teacher contacted</button></div>` : '')}
      </section>
    </div>`;
  const reload = () => renderCandidate(page, { id });
  wireMeetButtons(page, c); wireWhatsapp(page, c); wireSteps(page, reload);
  page.querySelectorAll('[data-share]').forEach(b => b.addEventListener('click', () => openShare({ phone: c.phone, name: c.parent_name || c.student_name })));
  page.querySelectorAll('[data-edit-c]').forEach(b => b.addEventListener('click', () => candidateForm(c, reload)));
  page.querySelector('[data-go-result]')?.addEventListener('click', () => { const p = page.querySelector('#result-panel'); p.scrollIntoView({ behavior: 'smooth', block: 'start' }); p.querySelector('input, select, textarea')?.focus({ preventScroll: true }); });
  page.querySelector('#del-cand')?.addEventListener('click', () => deleteForm(c));
  const assignDemo = async t => {
    await api('PATCH', `/api/candidates/${c.id}`, { pretest_teacher_id: t.id });
    let meet = '';
    if (c.time_confirmation === 'Confirmed' && !c.meet_link) { try { await api('POST', `/api/candidates/${c.id}/meet`); meet = ', Meet link made'; } catch { meet = ''; } }
    await api('POST', `/api/candidates/${c.id}/step`, { step: 'arranged' }).catch(() => {});
    toast(`${t.name} assigned${meet}, demo marked arranged`); reload();
  };
  wireWantPanel(page, c, { isMgr, reload, assignDemo });
  // Book the demo: the best free teacher at the demo time, in one click.
  if (nx.suggest) {
    get(`/api/slots/teachers?date=${c.pretest_at.slice(0, 10)}&time=${c.pretest_at.slice(11, 16)}&format=1:1`).then(list => {
      const best = list.find(t => t.all_free) || null;
      page.querySelector('#nx-text').textContent = best ? `Suggested teacher: ${best.name} (free${best.levels ? ', teaches ' + best.levels.join(', ') : ''})` : 'No teacher is free at this time. Pick one in Edit, or change the time.';
      const acts = page.querySelector('#nx-acts');
      acts.innerHTML = (best ? `<button class="btn primary" type="button" id="nx-assign">Assign ${esc(best.name)} and make the Meet link</button>` : '') + '<button class="btn" type="button" id="nx-other">Choose another</button>';
      acts.querySelector('#nx-assign')?.addEventListener('click', ev => { ev.target.disabled = true; assignDemo(best).catch(e => { toast(e.message, 'error'); ev.target.disabled = false; }); });
      acts.querySelector('#nx-other').addEventListener('click', () => { const w = page.querySelector('#want-panel'); w ? w.scrollIntoView({ behavior: 'smooth' }) : candidateForm(c, reload); });
    }).catch(() => { page.querySelector('#nx-text').textContent = 'Assign the demo teacher with Edit.'; });
  }
  page.querySelector('#edit')?.addEventListener('click', () => candidateForm(c, reload));
  page.querySelector('#setup')?.addEventListener('click', () => openAdmission({ student_id: c.onboarding === 'direct' ? null : c.student_id, student_code: c.student_code, candidate_id: c.id, student_name: c.student_name, lead_id: c.lead_id, sales_rep_name: c.sales_rep_name, recommended_course: r ? r.recommended_course : '', recommended_by: r ? r.teacher_name : '', address: c.address, pref_days: c.pref_days, pref_time: c.pref_time, wanted_mode: c.wanted_mode, family_tz: c.family_tz, plan_format: c.plan_format, plan_teacher_id: c.plan_teacher_id, plan_days: c.plan_days, plan_time: c.plan_time, phone: c.phone, parent_name: c.parent_name }, saved => go('/student/' + (saved?.student_id || c.student_id))));

  const panel = page.querySelector('#result-panel');
  const showForm = () => resultForm(panel, c, reload);
  if (!r && c.onboarding !== 'demo') { panel.remove(); return; }
  if (!r) {
    if (!c.pretest_teacher_id) { panel.remove(); return; } // the Next step says to book the demo first
    if (canEditResult) showForm();
    else panel.innerHTML = `<h2>Demo result</h2>${stateBox('empty', 'Not recorded yet', ` ${c.teacher_name} will record the assessment after the demo.`)}`;
    return;
  }
  panel.innerHTML = html`<div class="row"><h2>Demo result</h2><span class="spacer"></span>
      ${raw(r.reviewed_at ? pill('Reviewed', 'green').__raw : pill('Awaiting review', 'amber').__raw)}</div>
    <dl class="facts">
      <dt>Recommended course</dt><dd><strong>${r.recommended_course}</strong></dd>
      <dt>Admission status</dt><dd>${raw(pill(r.admission_status).__raw)}</dd>
      <dt>Assessment</dt><dd>${r.assessment}</dd>
      <dt>Recommendation</dt><dd>${r.recommendation || '—'}</dd>
      <dt>Objection</dt><dd>${r.objection || '—'}</dd>
      <dt>Notes</dt><dd>${r.notes || '—'}</dd>
      ${raw(r.admission_status === 'Follow-up' && r.followup_date ? `<dt>Follow up</dt><dd><strong>${esc(fmtFollowup(r))}</strong>${r.followup_note ? `<div class="small">${esc(r.followup_note)}</div>` : ''}</dd>` : '')}
      <dt>Recorded</dt><dd>${r.teacher_name} · ${fmtStamp(r.submitted_at)}</dd>
      ${raw(r.reviewed_at ? `<dt>Reviewed</dt><dd>${esc(r.reviewed_by_name)} · ${esc(fmtStamp(r.reviewed_at))}</dd>` : '')}
    </dl>
    <div id="result-files"></div>
    <div class="row">
      ${raw(canEditResult ? '<button class="btn" type="button" id="edit-result">Edit result</button>' : '')}
      ${raw(isMgr ? `<button class="btn" type="button" id="review">${r.reviewed_at ? 'Mark as not reviewed' : 'Mark as reviewed'}</button>` : '')}
    </div>
    ${raw(r.admission_status === 'Confirmed' ? `<p class="small muted">Confirmed: a Student record exists. The enrollment is created only when the Manager completes admission setup.</p>` : '')}`;
  panel.querySelector('#edit-result')?.addEventListener('click', showForm);
  if (c.file_count) {
    const files = await get(`/api/candidates/${c.id}/files`);
    panel.querySelector('#result-files').innerHTML = `<h3>Test paper</h3>${filesHtml(files)}`;
  }
  panel.querySelector('#review')?.addEventListener('click', async () => {
    await api('POST', `/api/candidates/${c.id}/result/review`, { reviewed: !r.reviewed_at });
    toast(r.reviewed_at ? 'Review cleared' : 'Marked as reviewed'); reload();
  });
}

const CHANNELS = ['WhatsApp', 'Call', 'Email'];
const MAX_FILES = 5;
const MAX_FILE_BYTES = 4 * 1024 * 1024;

export const fmtFollowup = r => `${fmtDate(r.followup_date)}${r.followup_time ? ', ' + fmtTime(r.followup_time) : ''}${r.followup_channel ? ' via ' + r.followup_channel : ''}`;
const kb = n => (n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const isImage = m => /^image\/(jpeg|png|webp)$/.test(m);

export function guessType(file) {
  if (file.type) return file.type;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif' }[ext] || '';
}

/** Phone photos are often 3–8 MB: resize to 1600 px and save as JPEG (~200–400 KB). */
export async function shrinkImage(file, type) {
  if (!isImage(type)) return { blob: file, type, name: file.name };
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 600 * 1024) return { blob: file, type, name: file.name };
    const cv = document.createElement('canvas');
    cv.width = Math.round(bmp.width * scale); cv.height = Math.round(bmp.height * scale);
    const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
    const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.82));
    return { blob, type: 'image/jpeg', name: file.name.replace(/\.[^.]+$/, '') + '.jpg' };
  } catch { return { blob: file, type, name: file.name }; }
}
export const toBase64 = blob => new Promise((res, rej) => {
  const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob);
});

/** Thumbnails / links for saved files. */
export function filesHtml(files, { removable = false } = {}) {
  if (!files.length) return '';
  return `<ul class="file-list">${files.map(f => `<li>
    ${isImage(f.mime) ? `<a href="/api/files/${f.id}" target="_blank" rel="noopener"><img class="thumb" src="/api/files/${f.id}" alt="" loading="lazy"></a>` : `<span class="thumb doc">${f.mime === 'application/pdf' ? 'PDF' : 'IMG'}</span>`}
    <div><a href="/api/files/${f.id}" target="_blank" rel="noopener">${esc(f.filename)}</a><div class="sz">${kb(f.size_bytes)}${f.uploaded_by_name ? ' · ' + esc(f.uploaded_by_name) : ''}</div></div>
    <a class="btn small" href="/api/files/${f.id}?download=1">Download</a>
    ${removable ? `<button class="btn small danger" type="button" data-del-file="${f.id}">Remove</button>` : ''}</li>`).join('')}</ul>`;
}

async function resultForm(panel, c, after) {
  const r = c.result || {};
  const saved = c.file_count ? await get(`/api/candidates/${c.id}/files`) : [];
  let pending = []; // files picked but not uploaded yet
  panel.innerHTML = html`<h2>${c.result ? 'Edit demo result' : 'Record demo result'}</h2>
    <p class="muted small">Lead ${c.lead_id} · Sales rep ${c.sales_rep_name} · Pre-test teacher ${c.teacher_name}</p>
    <form id="res-form" novalidate>
      <fieldset><legend>Recommended course *</legend>
        ${raw(COURSES.map(([v, l]) => `<label class="check"><input type="radio" name="recommended_course" value="${esc(v)}" ${r.recommended_course === v ? 'checked' : ''}> ${esc(l)}</label>`).join(''))}
        <div class="field"></div>
      </fieldset>
      <fieldset><legend>Test paper / worksheet</legend>
        <label class="drop" for="r-files">Choose files or take a photo<br><span class="small">Images or PDF · up to ${MAX_FILES} files · photos are shrunk automatically</span></label>
        <input id="r-files" class="sr-only" type="file" multiple accept="image/*,application/pdf">
        <div id="saved-files">${raw(filesHtml(saved, { removable: true }))}</div>
        <ul class="file-list" id="pending-files"></ul>
        <div class="field"></div>
      </fieldset>
      <div class="field"><label for="r-assess">Assessment *</label><textarea id="r-assess" name="assessment" required maxlength="4000" placeholder="What the child could and could not do">${r.assessment}</textarea></div>
      <div class="grid2">
        <div class="field"><label for="r-adm">Admission status *</label><select id="r-adm" name="admission_status" required>${raw(options(['Confirmed', 'Follow-up', 'Not Interested'], r.admission_status, 'Select'))}</select>
          <div class="hint">Confirmed creates the Student record. Admission setup is a separate Manager step.</div></div>
        <div class="field"><label for="r-obj">Objection</label><input id="r-obj" name="objection" maxlength="2000" value="${r.objection}" placeholder="e.g. timing, fee"></div>
      </div>
      <fieldset id="fu-box" class="hidden"><legend>Preferred follow-up time</legend>
        <div class="grid3">
          <div class="field"><label for="r-fud">Follow-up date *</label><input id="r-fud" name="followup_date" type="date" value="${r.followup_date}"></div>
          <div class="field"><label for="r-fut">Time (IST)</label><input id="r-fut" name="followup_time" type="time" value="${r.followup_time}"></div>
          <div class="field"><label for="r-fuc">Contact by</label><select id="r-fuc" name="followup_channel">${raw(options(CHANNELS, r.followup_channel, 'Select'))}</select></div>
        </div>
        <div class="field"><label for="r-fun">Follow-up note</label><input id="r-fun" name="followup_note" maxlength="500" value="${r.followup_note}" placeholder="e.g. parent wants weekend batch options"></div>
      </fieldset>
      <div class="field"><label for="r-rec">Recommendation</label><textarea id="r-rec" name="recommendation" maxlength="2000">${r.recommendation}</textarea></div>
      <div class="field"><label for="r-notes">Notes</label><textarea id="r-notes" name="notes" maxlength="4000">${r.notes}</textarea></div>
      <div class="row"><button class="btn primary" type="submit">Save result</button>${raw(c.result ? '<button class="btn" type="button" id="cancel-res">Cancel</button>' : '')}</div>
    </form>`;
  const form = panel.querySelector('#res-form');
  panel.querySelector('#cancel-res')?.addEventListener('click', after);

  const adm = panel.querySelector('#r-adm'); const fu = panel.querySelector('#fu-box');
  const syncFu = () => { const on = adm.value === 'Follow-up'; fu.classList.toggle('hidden', !on); fu.querySelectorAll('input,select').forEach(x => { x.disabled = !on; }); };
  adm.addEventListener('change', syncFu); syncFu();

  const savedCount = () => panel.querySelectorAll('#saved-files [data-del-file]').length;
  const drawPending = () => {
    panel.querySelector('#pending-files').innerHTML = pending.map((p, i) => `<li><span class="thumb doc">${p.type === 'application/pdf' ? 'PDF' : 'IMG'}</span>
      <div>${esc(p.name)}<div class="sz">${kb(p.blob.size)} · uploads when you save</div></div>
      <button class="btn small" type="button" data-unpick="${i}">Remove</button></li>`).join('');
  };
  panel.querySelector('#r-files').addEventListener('change', async ev => {
    for (const file of [...ev.target.files]) {
      const type = guessType(file);
      if (!/^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/.test(type)) { toast(`${file.name}: only images or PDF`, 'error'); continue; }
      if (savedCount() + pending.length >= MAX_FILES) { toast(`At most ${MAX_FILES} files`, 'error'); break; }
      const p = await shrinkImage(file, type);
      if (p.blob.size > MAX_FILE_BYTES) { toast(`${file.name} is larger than 4 MB`, 'error'); continue; }
      pending.push(p);
    }
    ev.target.value = ''; drawPending();
  });
  panel.addEventListener('click', async ev => {
    const un = ev.target.closest('[data-unpick]');
    if (un) { pending.splice(Number(un.dataset.unpick), 1); drawPending(); return; }
    const del = ev.target.closest('[data-del-file]');
    if (del) {
      if (!(await confirmBox({ title: 'Remove this file?', message: 'The uploaded file will be deleted.', confirmLabel: 'Remove', danger: true }))) return;
      try { await api('DELETE', `/api/files/${del.dataset.delFile}`); del.closest('li').remove(); toast('File removed'); }
      catch (e) { toast(e.message, 'error'); }
    }
  });

  onSubmit(form, async v => {
    if (!v.recommended_course) throw new Error('Choose the recommended course');
    if (!v.assessment.trim()) throw Object.assign(new Error('Assessment is required'), { data: { field: 'Assessment *' } });
    if (!v.admission_status) throw new Error('Choose the admission status');
    if (v.admission_status === 'Follow-up' && !v.followup_date) throw Object.assign(new Error('Choose the follow-up date'), { data: { field: 'Follow-up date' } });
    await api('PUT', `/api/candidates/${c.id}/result`, v);
    let failed = 0;
    for (const p of [...pending]) {
      try {
        await api('POST', `/api/candidates/${c.id}/files`, { filename: p.name, mime: p.type, data: await toBase64(p.blob) });
        pending.splice(pending.indexOf(p), 1);
      } catch (e) { failed++; toast(`${p.name}: ${e.message}`, 'error'); }
    }
    if (failed) { drawPending(); throw new Error(`The result was saved, but ${failed} file(s) did not upload. Try saving again.`); }
    toast('Result saved · Manager and Sales rep notified');
    window.dispatchEvent(new Event('nm:changed'));
    after();
  });
}

export function historyList(items) {
  if (!items.length) return '<p class="muted">No changes recorded.</p>';
  const show = v => (v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  return `<ul class="timeline">${items.map(h => {
    const keys = h.after ? Object.keys(h.after) : [];
    const diffs = keys.filter(k => !['phone_norm', 'idempotency_key', 'id'].includes(k)).slice(0, 8)
      .map(k => `<div class="diff">${esc(k.replace(/_/g, ' '))}: ${h.before ? `${esc(show(h.before[k]))} → ` : ''}<b>${esc(show(h.after[k]))}</b></div>`).join('');
    return `<li><strong>${esc(h.action.replace(/_/g, ' '))}</strong> <span class="muted">· ${esc(h.user_name || (h.action.startsWith('family_') ? 'Family' : 'System'))} · ${esc(fmtStamp(h.at))}</span>
      ${h.reason ? `<div>Reason: ${esc(h.reason)}</div>` : ''}${diffs}</li>`;
  }).join('')}</ul>`;
}
