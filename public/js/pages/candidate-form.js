// Add / edit a candidate (one short form for both) and the pre-test Meet link panel.
import { state, api, get, esc, html, raw, fmtDT, fmtTime, drawer, onSubmit, options, teacherOptions, can, toast, uid, ApiError, copyText } from '../core.js';
import { zoneOptions, guessZone, familyAfter, familyLabel } from '../tz.js';

export const STATUSES = ['Scheduled', 'Time Required', 'Needs Review', 'Completed', 'Cancelled', 'Follow-up', 'Direct Admission', 'Group Demo'];
export const SALES_STATUSES = ['Scheduled', 'Time Required', 'Follow-up', 'Cancelled'];
export const CONFIRM = ['Not Confirmed', 'Confirmed', 'Reschedule Requested'];
const PRETEST_MINUTES = 30;

/** Text staff paste into WhatsApp or email. */
export function meetMessage(c) {
  return `Nalla Malayalam Language Academy – Malayalam demo class\nStudent: ${c.student_name}\nWhen: ${fmtDT(c.pretest_at)} IST${familyAfter(c.pretest_at, c.family_tz)} (${PRETEST_MINUTES} minutes)\nJoin on Google Meet: ${c.meet_link}`;
}
function meetButtons(c) {
  return `<button class="btn small" type="button" data-copy-link="${esc(c.meet_link)}">Copy meeting link</button>
    <button class="btn small" type="button" data-copy-msg>Copy invite message</button>`;
}
export function wireMeetButtons(root, c) {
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
export const ADULT_AGE = 18;
/** The three processes, short enough for one row on a phone. */
export const PROCESS_SEG = [['direct', 'Direct'], ['demo', '1:1 demo'], ['group', 'Group demo']];

/**
 * Add or edit a candidate: one short form for both. A new candidate can start from a call lead ({ prefill, callLead }).
 * Each detail is typed once: the first class date here (Direct admission); class days, time and type only in the admission form.
 */
export function candidateForm(c, after, { prefill = null, callLead = null } = {}) {
  const src = c ?? prefill;
  const isMgr = can('manager');
  const editing = !!c;
  const key = uid();
  const date = src?.pretest_at ? src.pretest_at.slice(0, 10) : '';
  const time = src?.pretest_at ? src.pretest_at.slice(11, 16) : '';
  const repDefault = src?.sales_rep_id ?? (state.reps.some(r => r.id === state.me.id) ? state.me.id : '');
  const teacherLocked = !!src?.result_id;
  const teacherField = isMgr ? `<div class="field"><label for="c-teacher">Demo teacher</label><select id="c-teacher" name="pretest_teacher_id" ${teacherLocked ? 'disabled' : ''}>${teacherOptions(src?.pretest_teacher_id ?? '', { blank: 'Not assigned yet' })}</select>${teacherLocked ? '<div class="hint">Locked: the assessment is recorded.</div>' : ''}</div>` : '';
  const proc0 = src?.onboarding || 'demo';
  const firstDate = (src?.onboarding === 'direct' && src.target_at) ? src.target_at.slice(0, 10) : '';
  const procLocked = editing && c.result_id;
  const procSeg = `<div class="seg seg3" role="radiogroup" aria-label="Student onboarding process">
    ${PROCESS_SEG.map(([k, l]) => `<label><input type="radio" name="onboarding" value="${k}" ${k === proc0 ? 'checked' : ''} ${procLocked && k !== proc0 ? 'disabled' : ''}><span>${l}</span></label>`).join('')}</div>`;
  // Demo time: a new candidate picks Confirmed / Not confirmed; editing shows the time confirmation.
  const demoTiming = editing
    ? html`<div class="grid3">
          <div class="field"><label for="c-date">Demo date</label><input id="c-date" name="date" type="date" value="${date}"></div>
          <div class="field"><label for="c-time">Time (IST)</label><input id="c-time" name="time" type="time" value="${time}"><div class="hint" id="c-dfam"></div></div>
          <div class="field"><label for="c-conf">Time confirmation</label><select id="c-conf" name="time_confirmation">${raw(options(CONFIRM, c.time_confirmation))}</select></div>
        </div>${raw(teacherField ? `<div class="grid2">${teacherField}</div>` : '')}`
    : html`<div class="seg" role="radiogroup" aria-label="Demo time">
          <label><input type="radio" name="timing" value="confirmed" checked><span>Demo time confirmed</span></label>
          <label><input type="radio" name="timing" value="pending"><span>Not confirmed yet</span></label>
        </div>
        <div class="grid3">
          <div class="field" data-when="confirmed"><label for="c-date">Demo date *</label><input id="c-date" name="date" type="date" value="${date}"></div>
          <div class="field" data-when="confirmed"><label for="c-time">Time (IST) *</label><input id="c-time" name="time" type="time" value="${time}"><div class="hint" id="c-dfam"></div></div>
          ${raw(teacherField)}
        </div>`;

  const body = html`<form id="cand-form" class="short-form" novalidate>
      ${raw(callLead && src?.phone ? `<p class="small muted">From the call with ${esc(src.phone)}</p>` : '')}
      ${raw(editing ? `<p class="small muted">${esc(c.lead_id)} · ${esc(c.status)}</p>` : '')}
      <div class="grid2">
        <div class="field"><label for="c-name">Child's name *</label><input id="c-name" name="student_name" required maxlength="100" autocomplete="off" value="${editing ? c.student_name : [src?.first_name ?? src?.student_name, src?.last_name].filter(Boolean).join(' ')}"></div>
        <div class="field"><label for="c-age">Age *</label><input id="c-age" name="age" type="number" min="2" max="99" inputmode="numeric" required value="${src?.age}"></div>
      </div>
      <div class="grid2">
        <div class="field"><label for="c-phone" id="c-phone-l">Parent's phone *</label><input id="c-phone" name="phone" type="tel" maxlength="30" value="${src?.phone}" placeholder="+91 98470 00000"><div class="hint" id="c-tz-hint"></div></div>
        <div class="field" id="parent-f"><label for="c-parent">Parent's name *</label><input id="c-parent" name="parent_name" maxlength="100" value="${src?.parent_name}"></div>
      </div>
      <div class="field"><span class="label">Process</span>${raw(procSeg)}${raw(procLocked ? '<div class="hint">The demo result is recorded, so the process stays.</div>' : '')}</div>
      <div data-proc="direct"><div class="grid2">
          <div class="field"><label for="c-adate">First class date *</label><input id="c-adate" name="adm_date" type="date" value="${firstDate}"></div></div>
        <p class="small muted">No demo: the first class is the evaluation. Class days, time and type are set in the admission form.</p></div>
      <div data-proc="group"><div class="grid2"><div class="field"><label for="c-inform">Tell the family by *</label><input id="c-inform" name="inform_by" type="date" value="${src?.onboarding === 'group' ? src.target_at : ''}"></div></div>
        <p class="small muted">A group demo is a webinar. Afterwards the family can ask for classes: Direct admission or a 1:1 demo, in one tap.</p></div>
      <div data-proc="demo">${raw(demoTiming)}<div id="clash-box"></div></div>
      ${raw(editing ? `<label class="check"><input type="checkbox" name="cancelled" ${c.status === 'Cancelled' ? 'checked' : ''}> Cancelled (not joining)</label>` : '')}
      <details class="more"><summary>More details <span class="muted small">(optional: gender, relationship, student's phone, email, address, time zone, sales rep)</span></summary>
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
          ${raw(editing ? '' : '<div class="field"><label for="c-lead">Lead ID</label><input id="c-lead" name="lead_id" maxlength="30" placeholder="Made for you"></div>')}
        </div>
      </details>
      <div class="field"><label for="c-notes">Note <span class="muted small">(optional: anything about this family)</span></label><textarea id="c-notes" name="notes" rows="2" maxlength="2000">${src?.notes}</textarea>
        <div class="hint">Shows on the candidate and later on the student profile, for everyone working with the family.</div></div>
      <div id="dup-box"></div>
    </form>`;

  drawer({
    title: editing ? `Edit ${c.student_name}` : 'Add candidate',
    body,
    foot: `<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="cand-form">${editing ? 'Save changes' : 'Add candidate'}</button>`,
    onMount: (d, close) => candidateFormMount(d, close, { c, src, key, callLead, after, isMgr, editing }),
  });
}

/** Show / hide by age and process, guess the time zone from the phone, check the teacher's time, save. */
function candidateFormMount(d, close, { c, src, key, callLead, after, isMgr, editing }) {
  const form = d.querySelector('#cand-form');
  const $ = sel => form.querySelector(sel);
  const show = (el, on) => { el.classList.toggle('hidden', !on); el.querySelectorAll('input, select, textarea').forEach(x => { x.disabled = !on || x.dataset.locked === '1'; }); };
  $('#c-teacher')?.disabled && ($('#c-teacher').dataset.locked = '1');
  const isMinor = () => $('#c-age').value === '' || Number($('#c-age').value) < ADULT_AGE;
  const syncAge = () => {
    const minor = isMinor();
    $('#c-phone-l').textContent = minor ? "Parent's phone *" : 'Phone *';
    show($('#parent-f'), minor); $('#c-rel').disabled = !minor; $('#c-sphone').disabled = !minor;
  };
  $('#c-age').addEventListener('input', syncAge); syncAge();

  // Time zone from the phone's country code (changeable under More details); the family's time shown next to IST.
  let tzTouched = !!src?.family_tz;
  const tzSel = $('#c-tz');
  const zoneName = () => tzSel.selectedOptions[0].textContent.replace(/ \(.*\)/, '');
  const syncTimes = () => {
    const z = tzSel.value; const india = z === 'Asia/Kolkata';
    const t = $('#c-time').value;
    $('#c-dfam').textContent = t && !india && familyLabel(t, z) ? `= ${familyLabel(t, z)}` : '';
  };
  const guess = () => {
    const g = guessZone($('#c-phone').value);
    if (!tzTouched && g && g.zone) tzSel.value = g.zone;
    $('#c-tz-hint').textContent = g && g.ask && !tzTouched ? `${g.ask} number: choose the time zone under More details.` : tzSel.value !== 'Asia/Kolkata' ? `${zoneName()}${tzTouched ? '' : ' (from the number)'}` : '';
    syncTimes();
  };
  tzSel.addEventListener('change', () => { tzTouched = true; guess(); });
  $('#c-phone').addEventListener('input', () => { if (!editing) guess(); });
  $('#c-time').addEventListener('input', syncTimes);
  if (editing) syncTimes(); else guess();

  const proc = () => form.querySelector('[name=onboarding]:checked')?.value || 'demo';
  const confirmed = () => editing || form.querySelector('[name=timing]:checked')?.value === 'confirmed';
  const sync = () => {
    form.querySelectorAll('[data-proc]').forEach(el => show(el, el.dataset.proc === proc()));
    if (proc() === 'demo' && !editing) form.querySelectorAll('[data-when="confirmed"]').forEach(el => show(el, confirmed()));
  };
  form.querySelectorAll('[name=onboarding], [name=timing]').forEach(x => x.addEventListener('change', () => { sync(); checkClash(); }));
  sync();

  // Manager: warn (never block) when the chosen teacher is already busy at that time.
  let clashSeq = 0;
  async function checkClash() {
    const box = d.querySelector('#clash-box'); const teacher = $('#c-teacher');
    if (!box || !teacher) return;
    const at = proc() === 'demo' && confirmed() && $('#c-date').value && $('#c-time').value ? `${$('#c-date').value}T${$('#c-time').value}` : '';
    if (!teacher.value || teacher.disabled || !at) { box.innerHTML = ''; return; }
    const my = ++clashSeq;
    try {
      const r = await get(`/api/pretest-clash?teacher=${teacher.value}&at=${encodeURIComponent(at)}${editing ? '&candidate=' + c.id : ''}`);
      if (my !== clashSeq) return;
      const items = [...r.busy.map(b => `${b.kind} ${b.code} with ${b.student_name}, ${fmtTime(b.start.slice(11))}–${fmtTime(b.end.slice(11))}`), ...r.warnings.map(w => `This time is ${w}`), ...(r.notes || [])];
      box.innerHTML = items.length ? `<div class="notice warn" role="alert"><strong>${esc(r.teacher)} ${r.busy.length ? 'is busy at this time' : 'may not be available'}:</strong>
        <ul>${items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>You can still save, or pick another time or teacher.</div>` : '';
    } catch { if (my === clashSeq) box.innerHTML = ''; }
  }
  ['#c-teacher', '#c-date', '#c-time'].forEach(sel => $(sel)?.addEventListener('change', checkClash));
  if (editing) checkClash();

  let confirmDup = false;
  onSubmit(form, async v => {
    const need = (val, label, more = false) => {
      if (String(val ?? '').trim()) return;
      if (more) $('details.more').open = true;
      throw Object.assign(new Error(`${label} is required`), { data: { field: label } });
    };
    need(v.student_name, "Child's name"); need(v.age, 'Age'); need(v.phone, isMinor() ? "Parent's phone" : 'Phone');
    if (isMinor()) need(v.parent_name, "Parent's name");
    if (proc() === 'demo' && !editing && confirmed()) { need(v.date, 'Demo date'); need(v.time, 'Time (IST)'); }
    if (proc() === 'demo' && editing && ((v.date && !v.time) || (!v.date && v.time))) throw new Error('Enter both the demo date and time, or leave both empty');
    if (proc() === 'direct') need(v.adm_date, 'First class date');
    if (proc() === 'group') need(v.inform_by, 'Tell the family by');
    need(v.sales_rep_id, 'Sales rep', true);
    const minor = isMinor();
    const body = {
      student_name: v.student_name, age: v.age, phone: v.phone, gender: v.gender || null, location: v.location,
      parent_name: minor ? v.parent_name : '', parent_relationship: minor ? (v.parent_relationship || null) : null, student_phone: minor ? v.student_phone : '',
      sales_rep_id: v.sales_rep_id, notes: v.notes, confirm_duplicate: confirmDup, address: v.address, onboarding: proc(),
      family_tz: v.family_tz, email: v.email || '',
    };
    if (proc() === 'direct') body.target_at = v.adm_date;
    if (proc() === 'group') body.target_at = v.inform_by;
    if (proc() === 'demo') {
      if (editing) Object.assign(body, { pretest_at: v.date ? `${v.date}T${v.time}` : '', time_confirmation: v.time_confirmation });
      else Object.assign(body, confirmed() ? { pretest_at: `${v.date}T${v.time}`, time_confirmation: 'Confirmed' } : { pretest_at: '', time_confirmation: 'Not Confirmed' });
    }
    if (isMgr && v.pretest_teacher_id !== undefined && (editing || v.pretest_teacher_id)) body.pretest_teacher_id = v.pretest_teacher_id || null;
    if (editing) body.cancelled = !!v.cancelled;
    else { body.lead_id = v.lead_id; body.idempotency_key = key; if (callLead) body.call_lead_id = callLead; }
    try {
      const r = editing ? await api('PATCH', `/api/candidates/${c.id}`, body) : await api('POST', '/api/candidates', body);
      close();
      toast(editing ? 'Candidate updated' : `Candidate added as ${r.lead_id}`);
      after && after(r);
      reportMeet(r, !editing);
    } catch (e) {
      if (e instanceof ApiError && e.data.code === 'POSSIBLE_DUPLICATE') {
        d.querySelector('#dup-box').innerHTML = `<div class="notice warn" role="alert">${esc(e.message)} If this is a different child, save again to ${editing ? 'save' : 'add them'} anyway.
          <ul>${e.data.duplicates.map(x => `<li><a href="#/candidate/${x.id}">${esc(x.lead_id)} · ${esc(x.student_name)}</a></li>`).join('')}</ul></div>`;
        confirmDup = true;
        d.querySelector('button[form="cand-form"]').dataset.label = editing ? 'Save anyway' : 'Add anyway';
        return;
      }
      throw e;
    }
  });
}

export function meetPanel(c) {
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
