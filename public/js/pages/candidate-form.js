// Add / edit a candidate (short form and full form) and the pre-test Meet link panel.
import { state, api, get, esc, html, raw, fmtDT, fmtTime, drawer, onSubmit, options, teacherOptions, can, toast, uid, ApiError, copyText, WEEKDAYS } from '../core.js';
import { zoneOptions, guessZone, toZone, fromZone, familyAfter, familyLabel } from '../tz.js';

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
/** "Not decided yet": clears the days, time and class type; picking any of them again unticks it. */
function wireUndecided(form) {
  const box = form.querySelector('#c-undecided'); if (!box) return;
  const fields = () => [...form.querySelectorAll('[name^="pd"], [name="pref_time"], [name="wanted_mode"]')];
  const clear = () => fields().forEach(x => { if (x.type === 'checkbox') x.checked = false; else x.value = ''; x.dispatchEvent(new Event('input', { bubbles: true })); });
  if (box.checked) clear();
  box.addEventListener('change', () => { if (box.checked) clear(); });
  form.addEventListener('change', e => { if (e.target !== box && fields().includes(e.target) && (e.target.checked || e.target.value)) box.checked = false; });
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
      <fieldset><legend>Class time wanted <span class="muted small">(optional)</span></legend>
        ${raw(`<label class="check undecided"><input type="checkbox" id="c-undecided" ${src && !src.pref_time && !src.wanted_mode ? 'checked' : ''}> Not decided yet</label>`)}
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
      <div class="field"><span class="label">Class time wanted <span class="muted small">(optional)</span></span>
        ${raw(`<label class="check undecided"><input type="checkbox" id="c-undecided" ${src && !src.pref_time && !src.wanted_mode ? 'checked' : ''}> Not decided yet</label>`)}
        <div class="want-row"><div class="chips" role="group" aria-label="Preferred days">
          ${raw(WEEKDAYS.map((d, i) => `<label class="chip"><input type="checkbox" name="pd${i}" ${(src?.pref_days ?? '1,2,3,4,5').split(',').includes(String(i)) ? 'checked' : ''}><span>${d}</span></label>`).join(''))}</div>
          <input id="c-ptime" name="pref_time" type="time" value="${src?.pref_time}" aria-label="Time wanted (IST)">
          <select id="c-mode" name="wanted_mode" aria-label="Class type wanted">${raw(options([['1:1', '1:1'], ['3:1', 'Batch of 3'], ['10:1', 'Batch of 10']], src?.wanted_mode ?? '', 'Class type?'))}</select>
        </div><div class="hint" id="c-ftime-h"></div></div>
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
          <div class="field"><label for="c-lead">Lead ID</label><input id="c-lead" name="lead_id" maxlength="30" placeholder="Made for you"></div>
        </div>
      </details>
      <div class="field"><label for="c-notes">Note <span class="muted small">(optional: anything about this family)</span></label><textarea id="c-notes" name="notes" rows="2" maxlength="2000">${src?.notes}</textarea>
        <div class="hint">Shows on the candidate and later on the student profile, for everyone working with the family.</div></div>
      <div id="dup-box"></div>
    </form>`;

  const fullMount = (d, close) => {
  const form = d.querySelector('#cand-form');
  const $ = sel => form.querySelector(sel);
  wireUndecided(form);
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
  wireUndecided(form);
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
