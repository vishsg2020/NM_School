import {
  api, get, esc, html, raw, pill, inr, fmtDate, fmtStamp, table, drawer, onSubmit, options, teacherOptions,
  setQuery, toast, uid, todayLocal, stateBox, addDays, linkedFilters, wireLinked, clearLinked, copyText,
} from '../core.js';
import { historyList, shrinkImage, guessType, toBase64 } from './pretests.js';
import { suggestTeachers } from '../suggest.js';
import { familyLabel } from '../tz.js';

const METHODS = ['UPI', 'Bank Transfer', 'Cash', 'Card', 'Razorpay', 'Other'];
const COURSES = ['Starter', 'Reader', 'Writer', 'Malayalam Master'];
// From the Nalla Malayalam course fee structure (per class).
const RATES = [
  ['250', 'Premium 1:1 — ₹250 per class', '1:1'],
  ['350', 'Weekend special 1:1 — ₹350 per class', '1:1'],
  ['150', '3:1 small group — ₹150 per student per class', '3:1'],
];
const MODES = [['1:1', '1:1 (one student)'], ['3:1', '3:1 (group of up to 3)'], ['10:1', '10:1 (batch of up to 10)']];
const PLATFORMS = ['Google Meet', 'WhatsApp call', 'Botim', 'Other'];
const isGroupMode = m => m === '3:1' || m === '10:1';

export async function renderPending(page) {
  const rows = await get('/api/admissions/pending');
  page.innerHTML = `<div class="page-head"><div><h1>Admissions</h1>
    <div class="sub">Students with a Confirmed demo, and Direct admissions, who still need admission setup. Setup creates the enrollment and the Advance and Final payments.</div></div>
    <div class="actions"><a class="btn" href="#/students?material=Pending">Study material to send</a></div></div>
    <div id="list"></div>`;
  page.querySelector('#list').innerHTML = table([
    { label: 'Lead / Student ID', cell: r => `${esc(r.lead_id)}<span class="sub">${esc(r.student_code || 'ID given at admission')}</span>` },
    { label: 'Student', cell: r => `<a href="#/candidate/${r.candidate_id}">${esc(r.student_name)}</a><span class="sub">${esc([r.parent_name, r.age ? 'age ' + r.age : '', r.location].filter(Boolean).join(' · '))}</span>` },
    { label: 'Recommended', cell: r => (r.student_id ? esc(r.recommended_course) : '<span class="tagp tagp-direct">Direct admission</span>') + (r.recommendation && r.student_id ? `<span class="sub">${esc(r.recommendation)}</span>` : '') },
    { label: 'Demo teacher', cell: r => esc(r.pretest_teacher_name || '—') },
    { label: 'Sales rep', cell: r => esc(r.sales_rep_name) },
    { label: 'Confirmed / admission date', cell: r => esc(r.student_id ? fmtStamp(r.submitted_at) : (r.submitted_at || '').replace('T', ' ')) },
    { label: 'Actions', cls: 'cell-actions', cell: r => `<button class="btn small primary" type="button" data-setup="${r.candidate_id}">Set up admission</button>` },
  ], rows, { empty: 'No students are waiting for admission setup', emptyHint: ' Confirmed pre-test results appear here.' });
  page.querySelector('#list').addEventListener('click', e => {
    const b = e.target.closest('[data-setup]');
    if (!b) return;
    const r = rows.find(x => String(x.candidate_id) === b.dataset.setup);
    openAdmission(r, saved => { window.dispatchEvent(new Event('nm:changed')); location.hash = '#/student/' + (saved?.student_id || r.student_id); });
  });
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const METHOD_LABEL = { 'Bank Transfer': 'Bank' };

/** Payment card (AD-05): amount, Paid/Pending switch, date, method buttons, reference. */
const payCard = (stage, d) => html`
  <div class="pay" data-pay-card="${stage}">
    <div class="pay-h">${stage}<span class="st">${raw(pill(d.status, d.status === 'Paid' ? 'green' : 'amber').__raw)}</span></div>
    <div class="pay-b">
      <div class="field"><label for="${stage}-amt">${stage} amount (₹) *</label><div class="money"><span aria-hidden="true">₹</span><input id="${stage}-amt" name="${stage}_amount" type="number" min="0" step="1" inputmode="numeric" value="${d.amount}"></div></div>
      <div class="seg" role="radiogroup" aria-label="${stage} status">
        <label><input type="radio" name="${stage}_status" value="Paid" ${d.status === 'Paid' ? 'checked' : ''}><span>Paid</span></label>
        <label><input type="radio" name="${stage}_status" value="Pending" ${d.status === 'Pending' ? 'checked' : ''}><span>Pending</span></label>
      </div>
      <div class="field"><label for="${stage}-date" data-date-label>${d.status === 'Paid' ? 'Received on *' : 'Due on *'}</label><input id="${stage}-date" name="${stage}_date" type="date" value="${d.date}"></div>
      <div class="paid-only">
        <div class="field"><span class="label">Method *</span><div class="methods" role="radiogroup" aria-label="${stage} method">
          ${raw(METHODS.map(m => `<label class="m"><input type="radio" name="${stage}_method" value="${esc(m)}" ${d.method === m ? 'checked' : ''}><span>${esc(METHOD_LABEL[m] || m)}</span></label>`).join(''))}
        </div></div>
        <div class="field"><label for="${stage}-ref">Reference</label><input id="${stage}-ref" name="${stage}_reference" maxlength="100" value="${d.reference}" placeholder="UPI / transaction ID"></div>
      </div>
      <p class="small muted pending-only">Method and reference are added when it is paid.</p>
      ${raw(stage === 'Final' ? '<button class="btn small" type="button" id="a-balance">Fill remaining balance</button>' : '')}
    </div>
  </div>`;

/** Admission setup drawer. s: { student_id, student_code, candidate_id, student_name, lead_id, sales_rep_name, recommended_course } */
/**
 * Admission form. With { renew: enrollment } it renews that course instead: same student, teacher and slot filled in,
 * the teacher's recommended next level as the course, and a start date after the current course ends.
 */
export function openAdmission(s, after, { renew = null } = {}) {
  const key = uid();
  const t = todayLocal();
  const COURSE_NEXT = renew && COURSES.includes(renew.next_level) ? renew.next_level : renew ? renew.course : s.recommended_course;
  const startDefault = renew ? (renew.end_date && renew.end_date >= t ? addDays(renew.end_date, 1) : t) : t;
  // Defaults: the renewed course, else a planned group, else what the family asked for, else Mon–Fri (most students take 5 classes a week).
  const daysDefault = (renew && renew.slot_days ? renew.slot_days : s.plan_days || s.pref_days || '1,2,3,4,5').split(',').map(Number);
  const mode0 = renew ? renew.class_mode : s.plan_format || s.wanted_mode || '1:1';
  const teacher0 = renew ? renew.teacher_id : s.plan_teacher_id || '';
  const time0 = renew?.slot_time || s.plan_time || s.pref_time || '17:00';
  const direct = !renew && !s.student_id; // Direct admission (PT-03): no demo; the first class is an evaluation
  const plat = renew?.platform || 'Google Meet';
  const platform0 = plat.startsWith('Other: ') ? { base: 'Other', other: plat.slice(7) } : { base: PLATFORMS.includes(plat) ? plat : 'Google Meet', other: '' };
  drawer({
    title: renew ? `Renew ${s.student_name.split(' ')[0]}'s course` : `Admission: ${s.student_name}`,
    wide: true,
    body: html`<form id="adm-form" novalidate>
      ${raw(renew ? html`<p class="muted small">${renew.course} · ${renew.class_mode} ${renew.status === 'Completed' || renew.remaining_classes === 0 ? 'has finished' : `finishes ${renew.end_date ? fmtDate(renew.end_date) : 'soon'} (${renew.remaining_classes} class${renew.remaining_classes === 1 ? '' : 'es'} left)`}. The new course is saved as Upcoming and starts automatically when the last class is completed. Sales rep ${s.sales_rep_name} stays the same.</p>`
        : html`<p class="muted small">Lead ${s.lead_id} · Sales rep ${s.sales_rep_name} (kept for attribution)</p>`)}
      <fieldset ${raw(renew ? 'class="hidden" disabled' : '')}><legend>Student identity</legend>
        <div class="ident">
          <div><label class="avatar" for="a-photo" id="a-avatar"><span>Student photo<br>(optional)</span></label>
            <input id="a-photo" class="sr-only" type="file" accept="image/*"><div class="small muted center">Tap to add</div></div>
          <div>
            <div class="grid2">
              <div class="field"><label for="a-code">Student ID${s.student_id ? ' *' : ''}</label><input id="a-code" name="student_code" maxlength="30" value="${s.student_code}" placeholder="${s.student_id ? '' : 'Leave blank to generate'}"><div class="hint">${s.student_id ? 'Generated; you can type your own.' : 'Generated when you save, or type your own.'}</div></div>
            </div>
            <div class="field"><label for="a-idproof">ID proof photo (optional)</label>
              <input id="a-idproof" type="file" accept="image/*,application/pdf">
              <div id="a-idproof-info" class="small muted"></div></div>
          </div>
        </div>
      </fieldset>
      <fieldset><legend>Course</legend>
        <div class="grid3">
          <div class="field"><label for="a-course">Course *</label><select id="a-course" name="course">${raw(options(COURSES, COURSE_NEXT, 'Select'))}</select>
            <div class="hint">${renew ? (renew.next_level ? `Teacher's recommendation: ${renew.next_level}` : 'No end-of-course report yet') : direct ? 'Direct admission: the evaluation class can change it.' : `Demo recommended: ${s.recommended_course}`}</div></div>
          <div class="field"><label for="a-mode">Class mode *</label><select id="a-mode" name="class_mode">${raw(options(MODES, mode0))}</select></div>
          <div class="field"><label for="a-teacher">Teaching teacher *</label><select id="a-teacher" name="teacher_id">${raw(teacherOptions(teacher0, { mode: mode0 }))}</select>
            <div class="hint">${renew ? 'The same teacher is filled in; you can change it.' : s.plan_teacher_id ? 'From the planned group.' : 'Can differ from the demo teacher.'}</div></div>
        </div>
        <div id="a-sugg"></div>
        <div class="grid3">
          <div class="field"><label for="a-plat">Class held on *</label><select id="a-plat" name="platform">${raw(options(PLATFORMS, platform0.base))}</select></div>
          <div class="field ${platform0.base === 'Other' ? '' : 'hidden'}" id="a-plat-o-f"><label for="a-plat-o">App name *</label><input id="a-plat-o" name="platform_other" maxlength="40" value="${platform0.other}" placeholder="e.g. Zoom"></div>
        </div>
      </fieldset>
      <fieldset><legend>Preferred time slot &amp; dates</legend>
        <div class="field"><span class="label">Days *</span><div class="chips" role="group" aria-label="Preferred days">
          ${raw(DAYS.map((d, i) => `<label class="chip"><input type="checkbox" name="d${i}" ${daysDefault.includes(i) ? 'checked' : ''}><span>${d}</span></label>`).join(''))}
        </div></div>
        <div class="grid3">
          <div class="field"><label for="a-time">Time (IST) *</label><input id="a-time" name="slot_time" type="time" value="${time0}"><div class="hint" id="a-fam">${familyLabel(time0, s.family_tz) ? '= ' + familyLabel(time0, s.family_tz) : ''}</div></div>
          <div class="field"><label for="a-start">Start date *</label><input id="a-start" name="start_date" type="date" value="${startDefault}"></div>
          <div class="field"><label for="a-classes">Total classes *</label><input id="a-classes" name="total_classes" type="number" min="1" max="1000" inputmode="numeric" value="${renew ? renew.total_classes : 30}"></div>
        </div>
        <div class="end" id="a-end" aria-live="polite"></div>
        <div id="a-slot"></div>
      </fieldset>
      <fieldset><legend>Course fee</legend>
        <div class="grid2">
          <div class="field"><label for="a-rate">Rate card</label><select id="a-rate" name="rate">${raw(options(RATES.map(r => [r[0], r[1]]), '250'))}</select></div>
          <div class="field"><label class="check top-gap"><input type="checkbox" name="outside" id="a-out"> Outside 9 AM–9 PM (+₹50 per class, 1:1 only)</label></div>
        </div>
        <div class="grid3">
          <div class="field"><label for="a-ptype">Price</label><select id="a-ptype" name="price_type">${raw(options([['standard', 'Standard (rate card)'], ['discount', 'Discount'], ['special', 'Special price']], 'standard'))}</select></div>
          <div class="field hidden" id="a-disc-f"><label for="a-disc">Discount</label><div class="row nowrap"><input id="a-disc" name="discount_value" type="number" min="1" step="1" inputmode="numeric"><select id="a-dkind" name="discount_kind" aria-label="Discount type">${raw(options([['percent', '%'], ['amount', '₹ off']], 'percent'))}</select></div></div>
          <div class="field hidden" id="a-reason-f"><label for="a-reason">Reason *</label><input id="a-reason" name="price_reason" maxlength="300" placeholder="e.g. Sibling joining"></div>
        </div>
        <div class="calc"><span id="a-suggest"></span><button class="btn small" type="button" id="a-use">Use this fee</button></div>
        <div class="field"><label for="a-fee">Total course fee (₹) *</label><div class="money"><span aria-hidden="true">₹</span><input id="a-fee" name="total_fee" type="number" min="0" step="1" inputmode="numeric"></div></div>
      </fieldset>
      <fieldset><legend>Payments</legend>
        <div class="pays">${raw(renew ? payCard('Advance', { status: 'Pending', date: startDefault > t ? addDays(startDefault, -2) : t }) + payCard('Final', { status: 'Pending', date: addDays(startDefault, 30) })
          : payCard('Advance', { status: 'Paid', date: t, method: 'UPI' }) + payCard('Final', { status: 'Pending', date: addDays(t, 30) }))}</div>
        <div class="sum" id="a-sum"></div>
      </fieldset>
      <fieldset ${raw(renew ? 'class="hidden" disabled' : '')}><legend>Study material</legend>
        <label class="check"><input type="checkbox" name="send_material" id="a-mat"> Send study material</label>
        <div class="field hidden" id="a-mat-f"><label for="a-addr">Postal address *</label><textarea id="a-addr" name="material_address" rows="2" maxlength="300" placeholder="House, street, city, PIN / postcode, country">${s.address}</textarea>
          <div class="hint">It goes on the "Study material to send" list and the Manager is notified (and emailed, if email is on).</div></div>
      </fieldset>
      <fieldset><legend>Classes</legend>
        <label class="check"><input type="checkbox" name="auto_schedule" id="a-auto" checked> <span id="a-auto-l">${direct ? 'Book the first (evaluation) class now' : 'Schedule all classes now'}</span></label>
        <p class="small muted">${direct ? 'Direct admission: only the first class is booked. After it, the teacher records the level and classes needed; then schedule the rest.' : 'Uses the days, time and start date above, with the usual clash checks. Untick to schedule later.'}</p>
      </fieldset>
      <div class="field"><label for="a-notes">Notes</label><textarea id="a-notes" name="notes" maxlength="2000"></textarea></div>
    </form>`,
    foot: `<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="adm-form">${renew ? 'Save renewal' : 'Save admission'}</button>`,
    onMount: (d, close) => {
      const form = d.querySelector('#adm-form');
      const $ = sel => form.querySelector(sel);
      const files = { student_photo: null, id_proof: null };

      // --- photos (uploaded after the admission is saved)
      $('#a-photo').addEventListener('change', async ev => {
        const f = ev.target.files[0]; if (!f) return;
        const p = await shrinkImage(f, guessType(f));
        if (!/^image\//.test(p.type) || p.blob.size > 4 * 1024 * 1024) { toast('Choose an image under 4 MB', 'error'); return; }
        files.student_photo = p;
        $('#a-avatar').innerHTML = `<img src="data:${p.type};base64,${await toBase64(p.blob)}" alt="Student photo">`;
      });
      $('#a-idproof').addEventListener('change', async ev => {
        const f = ev.target.files[0]; if (!f) { files.id_proof = null; $('#a-idproof-info').textContent = ''; return; }
        const p = await shrinkImage(f, guessType(f));
        if (p.blob.size > 4 * 1024 * 1024) { toast('ID proof must be under 4 MB', 'error'); ev.target.value = ''; return; }
        files.id_proof = p; $('#a-idproof-info').textContent = `${p.name} · ${Math.max(1, Math.round(p.blob.size / 1024))} KB · uploads when you save`;
      });

      // --- slot, end date, teacher clash warning
      const slotDays = () => DAYS.map((_, i) => ($(`[name=d${i}]`).checked ? i : -1)).filter(i => i >= 0);
      const endDate = () => {
        const days = slotDays(); const n = Number($('#a-classes').value) || 0; const start = $('#a-start').value;
        if (!days.length || !n || !start) return null;
        let dt = start; let c = 0;
        for (let i = 0; i < 7 * 1100; i++) {
          if (days.includes(new Date(dt + 'T00:00:00Z').getUTCDay())) { c++; if (c === n) return dt; }
          dt = addDays(dt, 1);
        }
        return null;
      };
      const drawEnd = () => {
        const e = endDate(); const days = slotDays(); const n = Number($('#a-classes').value) || 0;
        $('#a-end').innerHTML = e ? `End date (automatic): <strong>${esc(fmtDate(e))}</strong><span class="muted small">· ${n} classes · ${days.length} per week · about ${Math.ceil(n / days.length)} weeks</span>`
          : '<span class="muted">Choose days, a start date and total classes to see the end date.</span>';
      };
      let slotSeq = 0; let slotTimer;
      const checkSlot = () => {
        clearTimeout(slotTimer);
        slotTimer = setTimeout(async () => {
          const box = $('#a-slot'); const days = slotDays();
          if (!$('#a-teacher').value || !days.length || !$('#a-time').value || !$('#a-start').value || !$('#a-classes').value) { box.innerHTML = ''; return; }
          const my = ++slotSeq;
          try {
            const r = await api('POST', '/api/admissions/slot-check', { enrollment_id: renew ? renew.id : undefined, teacher_id: $('#a-teacher').value, class_mode: $('#a-mode').value,
              slot_days: days, slot_time: $('#a-time').value, start_date: $('#a-start').value, total_classes: $('#a-classes').value });
            if (my !== slotSeq) return;
            box.innerHTML = r.warnings.length
              ? `<div class="notice warn" role="alert"><strong>${esc(r.teacher)}'s slot is already booked:</strong><ul>${r.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul>You can still save, or choose another time, day or teacher.</div>`
              : `<p class="small ok-line">✓ ${esc(r.teacher)} is free at this slot${r.info.length ? ' · ' + esc(r.info.join(' · ')) : ''}.</p>`;
          } catch { if (my === slotSeq) box.innerHTML = ''; }
        }, 250);
      };
      ['#a-time', '#a-start', '#a-classes'].forEach(sel => $(sel).addEventListener('input', () => { drawEnd(); checkSlot(); suggest(); }));
      form.querySelectorAll('.chip input').forEach(x => x.addEventListener('change', () => { drawEnd(); checkSlot(); }));
      $('#a-teacher').addEventListener('change', checkSlot);

      // --- fee
      const rateCard = () => {
        const n = Number($('#a-classes').value) || 0; const rate = Number($('#a-rate').value);
        const surcharge = $('#a-out').checked && rate !== 150 ? 50 : 0;
        return { n, per: rate + surcharge, fee: n * (rate + surcharge) };
      };
      const suggest = () => {
        const { n, per, fee } = rateCard(); const type = $('#a-ptype').value;
        $('#a-disc-f').classList.toggle('hidden', type !== 'discount'); $('#a-reason-f').classList.toggle('hidden', type === 'standard');
        $('#a-use').classList.toggle('hidden', type === 'special');
        let out = fee; let words = `${n} classes × ${esc(inr(per))} = <b>${esc(inr(fee))}</b>`;
        if (type === 'discount') {
          const dv = Number($('#a-disc').value) || 0; const pct = $('#a-dkind').value === 'percent';
          out = Math.max(0, pct ? Math.round(fee * (100 - dv) / 100) : fee - dv);
          words = `Rate card ${esc(inr(fee))} − ${pct ? dv + '%' : esc(inr(dv))} = <b>${esc(inr(out))}</b>`;
        } else if (type === 'special') words = `Rate card ${esc(inr(fee))} · type the special total below`;
        $('#a-suggest').innerHTML = words;
        return out;
      };
      ['#a-ptype', '#a-disc', '#a-dkind'].forEach(x => $(x).addEventListener('input', () => { const f = suggest(); if ($('#a-ptype').value === 'discount') { $('#a-fee').value = f; drawSum(); } }));
      $('#a-plat').addEventListener('change', () => $('#a-plat-o-f').classList.toggle('hidden', $('#a-plat').value !== 'Other'));
      $('#a-mat')?.addEventListener('change', () => $('#a-mat-f').classList.toggle('hidden', !$('#a-mat').checked));
      const syncMode = () => {
        const mode = $('#a-mode').value;
        const cur = $('#a-teacher').value;
        $('#a-teacher').innerHTML = teacherOptions(cur, { mode });
        if (isGroupMode(mode)) $('#a-rate').value = '150';
        else if ($('#a-rate').value === '150') $('#a-rate').value = '250';
        suggest(); checkSlot();
      };
      $('#a-mode').addEventListener('change', syncMode);

      // --- suggested teachers for the chosen days, time, mode and course
      let sugTimer;
      const drawSuggest = () => {
        clearTimeout(sugTimer);
        sugTimer = setTimeout(() => suggestTeachers($('#a-sugg'), { days: slotDays().join(','), time: $('#a-time').value, format: $('#a-mode').value, course: $('#a-course').value },
          { selected: $('#a-teacher').value, onUse: t => { $('#a-teacher').value = t.id; $('#a-teacher').dispatchEvent(new Event('change')); } }), 300);
      };
      ['#a-time', '#a-mode', '#a-course', '#a-teacher'].forEach(x => $(x).addEventListener('change', drawSuggest));
      $('#a-time').addEventListener('input', () => { const f = familyLabel($('#a-time').value, s.family_tz); $('#a-fam').textContent = f ? '= ' + f : ''; drawSuggest(); });
      form.querySelectorAll('.chip input').forEach(x => x.addEventListener('change', drawSuggest));
      if (mode0 !== '1:1') syncMode();
      drawSuggest();
      ['#a-rate', '#a-out'].forEach(x => $(x).addEventListener('input', suggest));
      $('#a-use').addEventListener('click', () => { $('#a-fee').value = suggest(); drawSum(); });

      // --- payments
      const status = st => form.querySelector(`[name=${st}_status]:checked`)?.value;
      const syncCard = st => {
        const card = form.querySelector(`[data-pay-card=${st}]`); const paid = status(st) === 'Paid';
        card.querySelector('.pay-h .st').innerHTML = pill(paid ? 'Paid' : 'Pending', paid ? 'green' : 'amber').__raw;
        card.querySelector('[data-date-label]').textContent = paid ? 'Received on *' : 'Due on *';
        card.querySelector('.paid-only').classList.toggle('hidden', !paid);
        card.querySelector('.pending-only').classList.toggle('hidden', paid);
        card.classList.toggle('is-paid', paid);
      };
      const drawSum = () => {
        const fee = Number($('#a-fee').value || 0); const adv = Number($('#Advance-amt').value || 0); const fin = Number($('#Final-amt').value || 0);
        const box = d.querySelector('#a-sum'); const ok = fee > 0 && adv + fin === fee; const diff = fee - adv - fin;
        const pct = fee ? Math.min(100, Math.round((adv / fee) * 100)) : 0;
        box.className = 'sum ' + (ok ? 'good' : fee ? 'bad' : '');
        box.innerHTML = `<div class="sum-line">Total ${esc(inr(fee))} = Advance ${esc(inr(adv))} + Final ${esc(inr(fin))}
          <span class="sum-state">${ok ? '✓ Adds up' : fee ? `${esc(inr(Math.abs(diff)))} ${diff > 0 ? 'still to assign' : 'too much'}` : 'Enter the total course fee'}</span></div>
          <div class="bar" aria-hidden="true"><span class="a"></span><span class="f"></span></div>`;
        // Widths set through the DOM (the Content-Security-Policy blocks inline style attributes).
        box.querySelector('.bar .a').style.width = pct + '%'; box.querySelector('.bar .f').style.width = (100 - pct) + '%';
      };
      ['Advance', 'Final'].forEach(st => form.querySelectorAll(`[name=${st}_status]`).forEach(r => r.addEventListener('change', () => {
        syncCard(st);
        if (status(st) === 'Paid') form.querySelector(`#${st}-date`).value = t;
      })));
      ['#a-fee', '#Advance-amt', '#Final-amt'].forEach(x => form.querySelector(x).addEventListener('input', drawSum));
      d.querySelector('#a-balance').addEventListener('click', () => {
        $('#Final-amt').value = Math.max(0, Number($('#a-fee').value || 0) - Number($('#Advance-amt').value || 0)); drawSum();
      });
      syncCard('Advance'); syncCard('Final'); suggest(); drawEnd(); drawSum(); checkSlot();

      onSubmit(form, async v => {
        const missing = [...(renew || direct ? [] : [['student_code', 'Student ID']]), ['course', 'Course'], ['teacher_id', 'Teaching teacher'], ['slot_time', 'Time (IST)'], ['start_date', 'Start date'], ['total_classes', 'Total classes'], ['total_fee', 'Total course fee'], ['Advance_amount', 'Advance amount'], ['Final_amount', 'Final amount']]
          .filter(([k]) => v[k] === '' || v[k] === undefined).map(([, l]) => l);
        if (!slotDays().length) missing.push('Days');
        for (const st of ['Advance', 'Final']) if (v[st + '_status'] === 'Paid' && !v[st + '_method']) missing.push(`${st} method`);
        if (v.platform === 'Other' && !v.platform_other) missing.push('App name');
        if (v.price_type !== 'standard' && !v.price_reason) missing.push('Reason for the price');
        if (v.price_type === 'discount' && !v.discount_value) missing.push('Discount');
        if (v.send_material && !String(v.material_address || '').trim()) missing.push('Postal address');
        if (missing.length) throw new Error('Please fill in: ' + missing.join(', '));
        const fee = Number(v.total_fee), adv = Number(v.Advance_amount), fin = Number(v.Final_amount);
        if (adv + fin !== fee) {
          const diff = Math.abs(fee - adv - fin);
          throw new Error(`Advance ${inr(adv)} + Final ${inr(fin)} = ${inr(adv + fin)}, which is ${inr(diff)} ${adv + fin < fee ? 'less' : 'more'} than the Total Course Fee of ${inr(fee)}. Adjust the amounts so they add up exactly.`);
        }
        const opts = { platform: v.platform, platform_other: v.platform_other, price_type: v.price_type, rate_card_fee: rateCard().fee,
          discount_kind: v.discount_kind, discount_value: v.discount_value, price_reason: v.price_reason };
        const pay = st => ({ amount: v[st + '_amount'], status: v[st + '_status'], date: v[st + '_date'], method: v[st + '_status'] === 'Paid' ? (v[st + '_method'] || null) : null, reference: v[st + '_status'] === 'Paid' ? v[st + '_reference'] : '' });
        if (renew) {
          await api('POST', `/api/enrollments/${renew.id}/renew`, {
            course: v.course, class_mode: v.class_mode, teacher_id: v.teacher_id, start_date: v.start_date, slot_days: slotDays(), slot_time: v.slot_time,
            total_classes: v.total_classes, total_fee: v.total_fee, notes: v.notes, advance: pay('Advance'), final: pay('Final'), idempotency_key: key, ...opts,
          });
          close(); toast('Renewal saved: the next course is Upcoming'); after && after();
          return;
        }
        const saved = await api('POST', '/api/admissions', {
          ...(s.student_id ? { student_id: s.student_id } : { candidate_id: s.candidate_id }), student_code: v.student_code,
          course: v.course, class_mode: v.class_mode, teacher_id: v.teacher_id, start_date: v.start_date,
          slot_days: slotDays(), slot_time: v.slot_time, ...opts, send_material: Boolean(v.send_material), material_address: v.material_address,
          total_classes: v.total_classes, total_fee: v.total_fee, notes: v.notes, advance: pay('Advance'), final: pay('Final'), idempotency_key: key,
        });
        // Photos after the admission is saved; a failed photo does not undo the admission.
        for (const [kind, p] of Object.entries(files)) {
          if (!p) continue;
          try { await api('POST', `/api/candidates/${s.candidate_id}/files`, { kind, filename: p.name, mime: p.type, data: await toBase64(p.blob) }); }
          catch (e) { toast(`${kind === 'id_proof' ? 'ID proof' : 'Photo'} not uploaded: ${e.message}. Add it from the student profile.`, 'error'); }
        }
        close();
        toast(saved.meet_link ? 'Admission saved. The Google Meet class link is on the student page.' : 'Admission saved: enrollment and payments created');
        if (saved.meet_error && saved.platform === 'Google Meet') toast(`No class link yet: ${saved.meet_error}`, 'error');
        const plan = { days: slotDays(), time: v.slot_time, count: direct ? 1 : Number(v.total_classes) };
        const booked = v.auto_schedule ? await autoSchedule(saved, plan) : true;
        after && after(saved);
        // Something to look at (a clash or a warning): open the Schedule form, filled in, once the student page is showing.
        if (!booked) setTimeout(async () => {
          const { scheduleForm } = await import('./classes.js');
          scheduleForm({ ...saved, slot_days: plan.days.join(','), slot_time: plan.time }, () => window.dispatchEvent(new Event('nm:rerender')));
        }, 700);
      });
    },
  });
}

// ---------- Payments ----------
const PAY_KEYS = ['q', 'status', 'stage', 'date_from', 'date_to'];
// First / last day of this month (offset 0) or an earlier month (offset -1 …), in IST.
function monthStart(offset) {
  const [y, m] = todayLocal().split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + offset, 1));
  return d.toISOString().slice(0, 10);
}
function monthEnd(offset) { return addDays(monthStart(offset + 1), -1); }

export async function renderPayments(page, { query }) {
  const f = Object.fromEntries(PAY_KEYS.map(k => [k, query[k] || '']));
  const linked = linkedFilters(query, ['teacher', 'sales_rep', 'format']);
  page.innerHTML = html`<div class="page-head"><div><h1>Payments</h1>
    <div class="sub">Paid counts as collected. Pending is outstanding; it becomes overdue only after its due date.</div></div></div>
    <form class="filters" id="pf" role="search" aria-label="Filter payments">
      <div class="field grow"><label for="p-q">Search</label><input id="p-q" name="q" type="search" value="${f.q}" placeholder="Student, Lead ID, reference"></div>
      <div class="field"><label for="p-st">Status</label><select id="p-st" name="status">${raw(options([['Paid', 'Paid'], ['Pending', 'Pending'], ['Overdue', 'Overdue'], ['Waived', 'Waived'], ['chase', 'To chase (overdue + due in 7 days)']], f.status, 'All'))}</select></div>
      <div class="field"><label for="p-stage">Stage</label><select id="p-stage" name="stage">${raw(options([['Advance', 'Advance'], ['Final', 'Final'], ['Extra', 'Extra classes']], f.stage, 'All'))}</select></div>
      <div class="field"><label for="p-from">Date from</label><input id="p-from" name="date_from" type="date" value="${f.date_from}"></div>
      <div class="field"><label for="p-to">Date to</label><input id="p-to" name="date_to" type="date" value="${f.date_to}"></div>
      ${raw(linked.hidden)}
      <button class="btn" type="button" id="p-clear">Clear filters</button>
    </form>
    ${raw(linked.note)}
    <div class="chips" id="p-range" role="group" aria-label="Date range">
      <button type="button" class="rchip" data-range="this">This month</button>
      <button type="button" class="rchip" data-range="last">Last month</button>
      <button type="button" class="rchip" data-range="all">All time</button>
      <button type="button" class="rchip" data-range="chase">To chase (overdue + due in 7 days)</button>
    </div>
    <section class="panel rem-today hidden" id="p-rem" aria-live="polite"></section>
    <div class="kpis" id="p-kpis" aria-live="polite"></div>
    <p class="result-count" id="p-tot" aria-live="polite"></p>
    <div id="p-list">${raw(stateBox('loading'))}</div>`;
  const form = page.querySelector('#pf'); const list = page.querySelector('#p-list');
  let rows = [];
  let seq = 0;
  let remind = null; // reminder message settings, loaded once
  let rt = null; // today's scheduled reminders + whether payment links can be made
  async function load() {
    const d = Object.fromEntries(new FormData(form)); setQuery(d);
    if (!remind) remind = await get('/api/settings/reminders').catch(() => null);
    rt = await get('/api/reminders/today').catch(() => null);
    drawReminders();
    const my = ++seq;
    try {
      const r = await get('/api/payments' + '?' + new URLSearchParams(Object.entries(d).filter(([, v]) => v)));
      if (my !== seq) return;
      rows = r.rows;
      const sm = r.summary; const rangeLabel = d.date_from || d.date_to ? `${d.date_from ? fmtDate(d.date_from) : 'start'} – ${d.date_to ? fmtDate(d.date_to) : 'today'}` : 'all time';
      page.querySelector('#p-kpis').innerHTML = `
        <a class="kpi" href="#/students"><span class="l">Students</span><span class="v">${sm.students}</span><span class="s">with an enrollment</span></a>
        <div class="kpi"><span class="l">Received</span><span class="v">${esc(inr(sm.received))}</span><span class="s">${sm.received_count} payments · ${esc(rangeLabel)}</span></div>
        <a class="kpi" href="#/payments?status=Pending"><span class="l">Pending (all)</span><span class="v">${esc(inr(sm.pending))}</span><span class="s">${sm.pending_count} payments</span></a>
        <a class="kpi ${sm.overdue ? 'bad' : ''}" href="#/payments?status=Overdue"><span class="l">Overdue</span><span class="v">${esc(inr(sm.overdue))}</span><span class="s">${sm.overdue_count} payments</span></a>`;
      const which = d.status === 'chase' ? 'chase' : !d.date_from && !d.date_to ? 'all' : d.date_from === monthStart(0) && d.date_to === monthEnd(0) ? 'this' : d.date_from === monthStart(-1) && d.date_to === monthEnd(-1) ? 'last' : '';
      page.querySelectorAll('[data-range]').forEach(b => b.classList.toggle('on', b.dataset.range === which));
      page.querySelector('#p-tot').textContent = `${r.totals.count} payment${r.totals.count === 1 ? '' : 's'} · Paid ${inr(r.totals.paid)} · Pending ${inr(r.totals.pending)} · Overdue ${inr(r.totals.overdue)}`;
      list.innerHTML = table([
        { label: 'Student', cell: x => `<a href="#/student/${x.student_id}">${esc(x.student_name)}</a><span class="sub">${esc(x.lead_id)} · ${esc(x.course)}</span>` },
        { label: 'Stage', cell: x => esc(x.stage) },
        { label: 'Amount', cls: 'num', cell: x => esc(inr(x.amount)) },
        { label: 'Status', cell: x => dueBadge(x, r.today) },
        { label: 'Date', cell: x => `${esc(fmtDate(x.date))}<span class="sub">${x.status === 'Paid' ? 'received' : 'due'}</span>` },
        { label: 'Method / ref', cell: x => esc([x.method, x.reference].filter(Boolean).join(' · ') || '—') },
        { label: 'Contact', cell: x => `${esc(x.parent_name || '')}<span class="sub">${esc(x.phone)}</span>` },
        { label: 'Follow-up', cell: x => followCell(x) },
        { label: 'Actions', cls: 'cell-actions', cell: x => (x.status === 'Pending' ? `${rt && rt.can_link ? `<button class="btn small primary" type="button" data-link="${x.id}">Payment link${rt.live ? '' : ' (test)'}</button> ` : ''}${rt && rt.live ? `<button class="btn small" type="button" data-remind-live="${x.id}">WhatsApp reminder</button>` : `<a class="btn small ${rt && rt.can_link ? '' : 'primary'}" target="_blank" rel="noopener" data-remind="${x.id}" href="${esc(whatsappUrl(x, remind, r.today))}">WhatsApp reminder</a>`} <button class="btn small" type="button" data-note="${x.id}">Note</button> ` : '')
          + (x.status === 'Paid' && x.receipt_no ? `<a class="btn small" href="/api/payments/${x.id}/receipt" target="_blank" rel="noopener" title="${esc(x.receipt_no)}">Receipt</a> ` : '')
          + `<button class="btn small" type="button" data-pay="${x.id}">Update</button> <button class="btn small" type="button" data-hist="${x.id}">History</button>` },
      ], rows, { empty: 'No payments match these filters' });
    } catch (e) { if (my === seq) list.innerHTML = stateBox('error', 'Could not load payments', e.message); }
  }
  let t;
  form.addEventListener('input', e => { clearTimeout(t); t = setTimeout(load, e.target.type === 'search' ? 250 : 0); });
  form.addEventListener('submit', e => { e.preventDefault(); load(); });
  page.querySelector('#p-range').addEventListener('click', e => {
    const b = e.target.closest('[data-range]'); if (!b) return;
    const st = form.querySelector('#p-st');
    if (b.dataset.range === 'chase') { st.value = 'chase'; form.querySelector('#p-from').value = ''; form.querySelector('#p-to').value = ''; load(); return; }
    if (st.value === 'chase') st.value = '';
    const off = { this: 0, last: -1 }[b.dataset.range];
    form.querySelector('#p-from').value = off === undefined ? '' : monthStart(off);
    form.querySelector('#p-to').value = off === undefined ? '' : monthEnd(off);
    load();
  });
  wireLinked(page, load);
  page.querySelector('#p-clear').addEventListener('click', () => { clearLinked(page); form.reset(); form.querySelectorAll('input,select').forEach(x => { x.value = ''; }); load(); });
  function drawReminders() {
    const box = page.querySelector('#p-rem');
    const rows2 = rt && rt.schedule && rt.schedule.enabled ? rt.rows : [];
    box.classList.toggle('hidden', !rows2.length);
    if (!rows2.length) { box.innerHTML = ''; return; }
    const left = rows2.filter(x => !x.done && !x.over_limit).length;
    box.innerHTML = `<div class="row"><h2>Reminders due today (${left})</h2><span class="spacer"></span><a class="small" href="#/settings?tab=payments">Schedule</a></div>
      <div class="table-wrap"><table class="responsive"><thead><tr><th>Student</th><th>Fee</th><th>Why today</th><th></th></tr></thead><tbody>
      ${rows2.map(x => `<tr><td data-label="Student"><a href="#/student/${x.student_id}">${esc(x.student_name)}</a>${x.email ? '<span class="sub">has email</span>' : ''}</td>
        <td data-label="Fee">${esc(x.stage)} ${esc(inr(x.amount))}<span class="sub">due ${esc(fmtDate(x.date))}</span></td>
        <td data-label="Why today">${esc(x.why)}${x.over_limit ? `<span class="sub">${x.reminders} reminders already: call the family</span>` : ''}</td>
        <td class="cell-actions">${x.done ? `<span class="pill green">Sent${x.sent_today && x.sent_today.includes('email') ? ' (email)' : ''}</span>` : x.over_limit ? '' : `<button class="btn small primary" type="button" data-remind-live="${x.id}" data-rule="${x.rule}">Send on WhatsApp</button>`}</td></tr>`).join('')}
      </tbody></table></div>`;
  }
  page.querySelector('#p-rem').addEventListener('click', e => { const b = e.target.closest('[data-remind-live]'); if (b) sendReminder(b.dataset.remindLive, b.dataset.rule, load); });
  list.addEventListener('click', async e => {
    const lk = e.target.closest('[data-link]');
    if (lk) { paymentLinkForm(rows.find(x => String(x.id) === lk.dataset.link), load); return; }
    const rl = e.target.closest('[data-remind-live]');
    if (rl) { sendReminder(rl.dataset.remindLive, null, load); return; }
    const rm = e.target.closest('[data-remind]');
    if (rm) { // WhatsApp opens from the link itself; record that a reminder was sent.
      if (!remind?.payment_details) toast('Tip: add your UPI / bank details in Settings so they appear in the reminder');
      api('POST', `/api/payments/${rm.dataset.remind}/reminders`).then(load).catch(err => toast(err.message, 'error'));
      return;
    }
    const nt = e.target.closest('[data-note]');
    if (nt) { followUpForm(rows.find(x => String(x.id) === nt.dataset.note), load); return; }
    const p = e.target.closest('[data-pay]'); const h = e.target.closest('[data-hist]');
    if (p) paymentForm(rows.find(x => String(x.id) === p.dataset.pay), load);
    if (h) {
      const items = await get(`/api/payments/${h.dataset.hist}/history`);
      drawer({ title: 'Payment history', body: historyList(items) });
    }
  });
  await load();
}

// ---------- Online payments (round 3) ----------
/** Opens WhatsApp with the server-built reminder (template + payment link when live) and records it. */
export async function sendReminder(paymentId, rule, after) {
  const w = window.open('', '_blank'); // opened now so the browser doesn't block it
  try {
    const m = await api('POST', `/api/payments/${paymentId}/reminder-message`, {});
    const url = `https://wa.me/${waNumber(m.phone)}?text=${encodeURIComponent(m.text)}`;
    if (w) w.location = url; else location.href = url;
    await api('POST', `/api/payments/${paymentId}/reminders`, { rule });
    after && after();
  } catch (e) { if (w) w.close(); toast(e.message, 'error'); }
}

/** Payment link for a pending fee: amount (fee + GST when added on top), valid-until date, message to copy. */
export function paymentLinkForm(x, after) {
  drawer({
    title: `Payment link · ${x.student_name}`,
    body: html`<form id="pl-form" novalidate>
      <p class="muted">${x.stage} fee ${inr(x.amount)} · due ${fmtDate(x.date)}</p>
      <div class="grid2">
        <div class="field"><label for="pl-amt">Amount (₹)</label><input id="pl-amt" name="amount" type="number" min="1" step="1" placeholder="Fee (+ GST)"><div class="hint">Leave empty for the fee (plus GST if it is added on top).</div></div>
        <div class="field"><label for="pl-until">Link valid until</label><input id="pl-until" name="expires_on" type="date" min="${todayLocal()}" value="${addDays(todayLocal(), 7)}"></div>
      </div>
      <div id="pl-out"></div>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Close</button><button class="btn primary" type="submit" form="pl-form">Make link</button>',
    onMount: (d) => {
      const form = d.querySelector('#pl-form');
      const make = async v => {
        const r = await api('POST', `/api/payments/${x.id}/link`, { amount: v.amount || null, expires_on: v.expires_on || null });
        const msg = r.message || `Pay securely online (UPI, cards, net banking): ${r.url}`;
        d.querySelector('#pl-out').innerHTML = `${r.mode === 'test' ? '<div class="notice warn">Test link (Razorpay test keys): pay it with a test card, no money moves.</div>' : ''}
          <p><b>${esc(inr(r.amount))}</b> · valid until ${esc(fmtDate(r.expires_at))}${r.reused ? ' · same link as before' : ''}</p>
          <div class="meet-course" style="white-space:pre-line">${esc(msg)}</div>
          <div class="row top-gap"><button class="btn primary" type="button" id="pl-copy">Copy message for WhatsApp</button><button class="btn" type="button" id="pl-copy-l">Copy link</button></div>`;
        d.querySelector('#pl-copy').addEventListener('click', () => copyText(msg, 'Message copied'));
        d.querySelector('#pl-copy-l').addEventListener('click', () => copyText(r.url, 'Link copied'));
        after && after();
      };
      onSubmit(form, make);
    },
  });
}

// ---------- Fee follow-up ----------
const STAGE_WORD = { Advance: 'advance', Final: 'final', Extra: 'extra-class' };
function dueBadge(x, today) {
  if (x.status === 'Paid') return pill('Paid').__raw;
  const days = Math.round((Date.parse(x.date) - Date.parse(today)) / 864e5);
  if (days < 0) return `<span class="pill red">Overdue ${-days} day${days === -1 ? '' : 's'}</span>`;
  if (days === 0) return '<span class="pill amber">Due today</span>';
  if (days <= 7) return `<span class="pill amber">Due in ${days} day${days === 1 ? '' : 's'}</span>`;
  return pill('Pending').__raw;
}
function followCell(x) {
  if (x.status === 'Paid') return '<span class="muted">—</span>';
  const parts = [];
  if (x.next_date) parts.push(`<b>Next: ${esc(fmtDate(x.next_date))}</b>`);
  if (x.last_note) parts.push(`<span class="sub">${esc(x.last_note)}</span>`);
  parts.push(`<span class="sub">${x.reminders ? `Reminded ${x.reminders}× · last ${esc(fmtStamp(x.last_reminder_at))}` : 'Not reminded yet'}</span>`);
  return parts.join('');
}
/** The parent's WhatsApp number in international form (Indian 10-digit numbers get 91 in front). */
export function waNumber(phone) {
  let d = String(phone || '').replace(/\D/g, '').replace(/^00/, '');
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length === 10) d = '91' + d;
  return d;
}
export function reminderText(x, s, today) {
  const tpl = (s && s.template) || '';
  const fill = {
    parent: x.parent_name || 'there', student: (x.student_name || '').split(' ')[0], course: x.course || '', stage: STAGE_WORD[x.stage] || x.stage,
    amount: inr(x.amount), due: x.date < today ? `was due on ${fmtDate(x.date)}` : `is due on ${fmtDate(x.date)}`,
    payment_details: (s && s.payment_details) || '',
  };
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in fill ? fill[k] : m)).split('\n').filter(l => l.trim()).join('\n');
}
const whatsappUrl = (x, s, today) => `https://wa.me/${waNumber(x.phone)}?text=${encodeURIComponent(reminderText(x, s, today))}`;

function followUpForm(x, after) {
  drawer({
    title: `Follow-up: ${x.student_name}`,
    body: html`<form id="fu-form" novalidate>
      <p class="muted">${x.stage} fee ${inr(x.amount)} · due ${fmtDate(x.date)}${raw(x.reminders ? ` · reminded ${x.reminders}×` : '')}</p>
      <div class="field"><label for="fu-note">Note</label><textarea id="fu-note" name="note" rows="3" maxlength="1000" placeholder="e.g. Father said he will pay after salary"></textarea></div>
      <div class="field"><label for="fu-next">Promised / next follow-up date</label><input id="fu-next" name="next_date" type="date" value="${x.next_date || ''}"></div>
      <p class="small muted">Notes and reminders are kept in the payment's History.</p>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="fu-form">Save note</button>',
    onMount: (d, close) => onSubmit(d.querySelector('#fu-form'), async v => {
      await api('POST', `/api/payments/${x.id}/notes`, v);
      close(); toast('Note saved'); after && after();
    }),
  });
}

export function paymentForm(p, after) {
  drawer({
    title: `${p.stage} payment${p.student_name ? ': ' + p.student_name : ''}`,
    body: html`<form id="pay-form" novalidate>
      ${raw(p.stage === 'Extra'
        ? `<div class="field"><label for="pf-amt">Amount (₹)</label><input id="pf-amt" name="amount" type="number" min="1" value="${p.amount}" ${p.status === 'Paid' ? 'readonly' : ''}><div class="hint">Charge for a missed class without notice.</div></div>`
        : `<p class="muted">Amount ${inr(p.amount)}. To change amounts, use “Edit fee plan” on the student profile.</p>`)}
      <div class="grid2">
        <div class="field"><label for="pf-st">Status</label><select id="pf-st" name="status">${raw(options(['Pending', 'Paid'], p.status))}</select></div>
        <div class="field"><label for="pf-date" id="pf-date-l">${p.status === 'Paid' ? 'Received date' : 'Due date'}</label><input id="pf-date" name="date" type="date" value="${p.date}"></div>
        <div class="field"><label for="pf-m">Method</label><select id="pf-m" name="method">${raw(options(METHODS, p.method, '—'))}</select></div>
        <div class="field"><label for="pf-ref">Reference</label><input id="pf-ref" name="reference" maxlength="100" value="${p.reference}"></div>
      </div>
      <div class="field"><label for="pf-reason">Reason / note for the audit history</label><input id="pf-reason" name="reason" maxlength="500" placeholder="Required when reverting Paid to Pending"></div>
    </form>`,
    foot: (p.stage === 'Extra' && p.status === 'Pending' ? '<button class="btn danger" type="button" id="pf-remove">Remove charge</button>' : '')
      + '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="pay-form">Save payment</button>',
    onMount: (d, close) => {
      const form = d.querySelector('#pay-form');
      d.querySelector('#pf-remove')?.addEventListener('click', async () => {
        const reason = form.querySelector('#pf-reason').value.trim();
        if (!reason) { toast('Write the reason first', 'error'); form.querySelector('#pf-reason').focus(); return; }
        try { await api('DELETE', `/api/payments/${p.id}`, { reason }); close(); toast('Charge removed'); after && after(); } catch (err) { toast(err.message, 'error'); }
      });
      const st = form.querySelector('#pf-st');
      st.addEventListener('change', () => {
        form.querySelector('#pf-date-l').textContent = st.value === 'Paid' ? 'Received date' : 'Due date';
        if (st.value === 'Paid' && p.status === 'Pending') form.querySelector('#pf-date').value = todayLocal();
      });
      onSubmit(form, async v => {
        await api('PATCH', `/api/payments/${p.id}`, { ...v, method: v.method || null, ...(v.amount !== undefined ? { amount: Number(v.amount) } : {}) });
        close(); toast('Payment saved'); after && after();
      });
    },
  });
}

export function feePlanForm(e, after) {
  const adv = e.payments.find(p => p.stage === 'Advance'); const fin = e.payments.find(p => p.stage === 'Final');
  drawer({
    title: 'Edit fee plan',
    body: html`<form id="fee-form" novalidate>
      <p class="muted">Advance + Final must equal the total fee. A payment already marked Paid keeps its amount.</p>
      <div class="grid3">
        <div class="field"><label for="fp-t">Total course fee (₹)</label><input id="fp-t" name="total_fee" type="number" min="0" value="${e.total_fee}"></div>
        <div class="field"><label for="fp-a">Advance (₹)</label><input id="fp-a" name="advance_amount" type="number" min="0" value="${adv.amount}" ${adv.status === 'Paid' ? 'readonly' : ''}></div>
        <div class="field"><label for="fp-f">Final (₹)</label><input id="fp-f" name="final_amount" type="number" min="0" value="${fin.amount}" ${fin.status === 'Paid' ? 'readonly' : ''}></div>
      </div>
      <div class="field"><label for="fp-r">Reason for change *</label><input id="fp-r" name="reason" maxlength="500" required></div>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="fee-form">Save fee plan</button>',
    onMount: (d, close) => onSubmit(d.querySelector('#fee-form'), async v => {
      if (!v.reason.trim()) throw new Error('Give a reason for the change');
      const t = Number(v.total_fee), a = Number(v.advance_amount), f = Number(v.final_amount);
      if (a + f !== t) throw new Error(`Advance ${inr(a)} + Final ${inr(f)} = ${inr(a + f)}, which is ${inr(Math.abs(t - a - f))} ${a + f < t ? 'less' : 'more'} than the Total Course Fee of ${inr(t)}.`);
      await api('PUT', `/api/enrollments/${e.id}/fee-plan`, v);
      close(); toast('Fee plan saved'); after && after();
    }),
  });
}

export function enrollmentForm(e, after) {
  drawer({
    title: 'Edit enrollment',
    body: html`<form id="enr-form" novalidate>
      <div class="grid2">
        <div class="field"><label for="ef-t">Teaching teacher</label><select id="ef-t" name="teacher_id">${raw(teacherOptions(e.teacher_id, { mode: e.class_mode }))}</select></div>
        <div class="field"><label for="ef-s">Status</label><select id="ef-s" name="status">${raw(options(['Active', 'Paused', 'Completed', 'Cancelled'], e.status))}</select></div>
        <div class="field"><label for="ef-c">Total classes</label><input id="ef-c" name="total_classes" type="number" min="${e.completed_classes || 1}" value="${e.total_classes}">
          <div class="hint">${e.completed_classes} completed so far.</div></div>
        <div class="field"><label for="ef-d">Start date</label><input id="ef-d" name="start_date" type="date" value="${e.start_date}"></div>
      </div>
      <div class="field"><span class="label">Preferred days</span><div class="chips">
        ${raw(DAYS.map((d, i) => `<label class="chip"><input type="checkbox" name="d${i}" ${(e.slot_days || '').split(',').includes(String(i)) ? 'checked' : ''}><span>${d}</span></label>`).join(''))}
      </div></div>
      <div class="field"><label for="ef-time">Preferred time (IST)</label><input id="ef-time" name="slot_time" type="time" value="${e.slot_time}"><div class="hint">The end date is recalculated from start date, total classes and days.</div></div>
      <div class="field"><label for="ef-n">Notes</label><textarea id="ef-n" name="notes">${e.notes}</textarea></div>
      <div class="field"><label for="ef-r">Reason for change</label><input id="ef-r" name="reason" maxlength="500"></div>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="enr-form">Save enrollment</button>',
    onMount: (d, close) => onSubmit(d.querySelector('#enr-form'), async v => {
      const days = DAYS.map((_, i) => (v['d' + i] ? i : -1)).filter(i => i >= 0);
      DAYS.forEach((_, i) => delete v['d' + i]);
      if (days.length && !v.slot_time) throw new Error('Choose the preferred time');
      await api('PATCH', `/api/enrollments/${e.id}`, { ...v, slot_days: days.join(','), slot_time: v.slot_time || null });
      close(); toast('Enrollment saved'); after && after();
    }),
  });
}

/** After admission: book the classes straight away (PT-03). Returns false when the Manager needs to look at warnings. */
async function autoSchedule(e, { days, time, count }) {
  try {
    const r = await api('POST', '/api/classes', { enrollment_id: e.id, start_date: e.start_date, time, weekdays: days, count });
    toast(count === 1 ? 'First (evaluation) class booked' : `${r.length} classes scheduled`);
    return true;
  } catch (err) {
    toast(`Classes not booked yet: ${err.message}. Check them in the Schedule form.`);
    return false;
  }
}
