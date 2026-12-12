import {
  api, get, esc, html, raw, pill, inr, fmtDate, fmtStamp, table, drawer, onSubmit, options, teacherOptions,
  setQuery, toast, uid, todayLocal, stateBox, addDays, linkedFilters, wireLinked, clearLinked, copyText, state, isAdmin, canEdit,
} from '../core.js';
import { historyList } from '../history.js';
import { feeLabel, feeWord } from '../shared.js';
import { shrinkImage, guessType, toBase64 } from '../files.js';
import { suggestTeachers } from '../suggest.js';
import { familyLabel } from '../tz.js';
import { waNumber } from '../share.js';
import { feeChangeForm } from '../fee-change.js';
const isSales = () => !!(state.me && state.me.access_role === 'sales');

const METHODS = ['UPI', 'Bank Transfer', 'Cash', 'Card', 'Razorpay', 'Other'];
const COURSES = ['Starter', 'Reader', 'Writer', 'Malayalam Master'];
const PLATFORMS = ['Google Meet', 'WhatsApp call', 'Botim', 'Other'];
const isGroupMode = m => m === '3:1' || m === '10:1';

export async function renderPending(page) {
  const rows = await get('/api/admissions/pending');
  page.innerHTML = `<div class="page-head"><div><h1>Admissions</h1>
    <div class="sub">Students with a Confirmed demo, and Direct admissions, who still need admission setup. Setup creates the enrollment and its fee plan: one payment or 2–4 instalments.</div></div>
    <div class="actions"><a class="btn" href="#/students?material=Pending">Study material to send</a></div></div>
    <div id="list"></div>`;
  page.querySelector('#list').innerHTML = table([
    { label: 'Lead / Student ID', cell: r => `${esc(r.lead_id)}<span class="sub">${esc(r.student_code || 'ID given at admission')}</span>` },
    { label: 'Student', cell: r => `<a href="#/candidate/${r.candidate_id}">${esc(r.student_name)}</a><span class="sub">${esc([r.parent_name, r.age ? 'age ' + r.age : '', r.location].filter(Boolean).join(' · '))}</span>` },
    { label: 'Recommended', cell: r => (r.student_id ? esc(r.recommended_course) : '<span class="tagp tagp-direct">Direct admission</span>') + (r.recommendation && r.student_id ? `<span class="sub">${esc(r.recommendation)}</span>` : '') },
    { label: 'Demo teacher', cell: r => esc(r.pretest_teacher_name || '—') },
    { label: 'Sales rep', cell: r => esc(r.sales_rep_name) },
    { label: 'Confirmed / first class', cell: r => esc(r.student_id ? fmtStamp(r.submitted_at) : r.first_date ? fmtDate(r.first_date) : '—') },
    { label: 'Actions', cls: 'cell-actions', cell: r => `<button class="btn small primary" type="button" data-setup="${r.candidate_id}">Set up admission</button>` },
  ], rows, { empty: 'No students are waiting for admission setup', emptyHint: ' Confirmed pre-test results appear here.' });
  page.querySelector('#list').addEventListener('click', e => {
    const b = e.target.closest('[data-setup]');
    if (!b) return;
    const r = rows.find(x => String(x.candidate_id) === b.dataset.setup);
    openAdmission({ ...r, recommended_by: r.pretest_teacher_name }, saved => { window.dispatchEvent(new Event('nm:changed')); location.hash = '#/student/' + (saved?.student_id || r.student_id); });
  });
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const METHOD_LABEL = { 'Bank Transfer': 'Bank' };

const MODE_SEG = [['1:1', '1:1'], ['3:1', 'Batch of 3'], ['10:1', 'Batch of 10']];
const PRICE_WORD = { '1:1': '1:1', '3:1': 'batch of 3, per student', '10:1': 'batch of 10, per student' };

/**
 * Admission form (one screen): 1 course and teacher, 2 when, 3 fee (from the fee card), 4 first payment.
 * Photos, Student ID, where classes are held, study material and notes are under More options.
 * With { renew: enrollment } it renews that course instead: same student, teacher and slot filled in,
 * the teacher's recommended next level as the course, and a start date after the current course ends.
 */
export async function openAdmission(s, after, { renew = null } = {}) {
  let fc;
  try { fc = (await get('/api/fees')).card; } catch { fc = { rate_1to1: 225, rate_batch3: 160, rate_batch10: 80, rate_weekend: 350, outside_extra: 50, package: 25, per_week: 5 }; }
  const key = uid();
  const t = todayLocal();
  const COURSE_NEXT = renew && COURSES.includes(renew.next_level) ? renew.next_level : renew ? renew.course : s.recommended_course;
  // Start: the first class date typed in Add candidate (Direct admission), else today.
  const startDefault = renew ? (renew.end_date && renew.end_date >= t ? addDays(renew.end_date, 1) : t) : s.first_date && s.first_date >= t ? s.first_date : t;
  // The class days and time are asked here, once: the renewed course, else a planned group, else left empty (no silent default).
  const daysDefault = String(renew && renew.slot_days ? renew.slot_days : s.plan_days || s.pref_days || '').split(',').filter(x => x !== '').map(Number);
  const mode0 = renew ? renew.class_mode : s.plan_format || s.wanted_mode || '1:1';
  // Teacher: the renewed course's, else a planned group's, else the demo teacher (they know the child).
  const teacher0 = renew ? renew.teacher_id : s.plan_teacher_id || s.demo_teacher_id || '';
  const time0 = renew?.slot_time || s.plan_time || s.pref_time || '';
  const direct = !renew && !s.student_id; // Direct admission (PT-03): no demo; the first class is an evaluation
  const plat = renew?.platform || 'Google Meet';
  const platform0 = plat.startsWith('Other: ') ? { base: 'Other', other: plat.slice(7) } : { base: PLATFORMS.includes(plat) ? plat : 'Google Meet', other: '' };
  const classes0 = renew ? renew.total_classes : fc.package;
  const intro = renew
    ? `${renew.course} · ${renew.class_mode} ${renew.status === 'Completed' || renew.remaining_classes === 0 ? 'has finished' : `finishes ${renew.end_date ? fmtDate(renew.end_date) : 'soon'} (${renew.remaining_classes} class${renew.remaining_classes === 1 ? '' : 'es'} left)`}. The new course starts automatically when the last class is completed.`
    : direct ? `Direct admission (no demo) · Lead ${s.lead_id} · ${s.sales_rep_name}` : `Demo: ${s.recommended_course} recommended${s.recommended_by ? ' by ' + s.recommended_by : ''} · Lead ${s.lead_id} · ${s.sales_rep_name}`;
  drawer({
    title: renew ? `Renew ${s.student_name.split(' ')[0]}'s course` : `Admission · ${s.student_name}`,
    wide: true,
    body: html`<form id="adm-form" class="adm-short" novalidate>
      <p class="muted small">${intro}</p>
      <div class="secn">1 · Course and teacher</div>
      <div class="grid3">
        <div class="field"><label for="a-course">Course *</label><select id="a-course" name="course">${raw(options(COURSES, COURSE_NEXT, 'Select'))}</select>
          ${raw(direct ? '<div class="hint">The evaluation class can change it.</div>' : renew && renew.next_level ? `<div class="hint">Teacher's recommendation: ${esc(renew.next_level)}</div>` : '')}</div>
        <div class="field"><span class="label">Class *</span><div class="seg" role="radiogroup" aria-label="Class type">
          ${raw(MODE_SEG.map(([k, l]) => `<label><input type="radio" name="class_mode" value="${k}" ${k === mode0 ? 'checked' : ''}><span>${l}</span></label>`).join(''))}</div></div>
        <div class="field"><label for="a-teacher">Teacher *</label><select id="a-teacher" name="teacher_id">${raw(teacherOptions(teacher0, { mode: mode0, withType: true }))}</select></div>
      </div>
      <div id="a-sugg"></div>

      <div class="secn">2 · When</div>
      <div class="field"><div class="chips" role="group" aria-label="Days">
        ${raw(DAYS.map((d, i) => `<label class="chip"><input type="checkbox" name="d${i}" ${daysDefault.includes(i) ? 'checked' : ''}><span>${d}</span></label>`).join(''))}
      </div></div>
      <div class="grid3">
        <div class="field"><label for="a-time">Time (IST) *</label><input id="a-time" name="slot_time" type="time" value="${time0}"><div class="hint" id="a-fam">${familyLabel(time0, s.family_tz) ? '= ' + familyLabel(time0, s.family_tz) : ''}</div></div>
        <div class="field"><label for="a-start">Start *</label><input id="a-start" name="start_date" type="date" value="${startDefault}"></div>
        <div class="field"><label for="a-classes">Classes *</label><input id="a-classes" name="total_classes" type="number" min="1" max="1000" inputmode="numeric" value="${classes0}"></div>
      </div>
      <div class="end" id="a-end" aria-live="polite"></div>
      <div id="a-tok"></div>
      <div id="a-slot"></div>

      <div class="secn">3 · Fee</div>
      <div class="fee-line"><span id="a-suggest"></span><b id="a-fee-big"></b></div>
      <div class="row wrap-gap">
        <label class="check" id="a-we-f"><input type="checkbox" name="weekend" id="a-we"> Weekend special 1:1 (₹${fc.rate_weekend} per class)</label>
        <label class="check" id="a-out-f"><input type="checkbox" name="outside" id="a-out"> Outside 9 AM–9 PM (+₹${fc.outside_extra} per class)</label>
      </div>
      <details class="more" id="a-price"><summary>Change price <span class="muted small">(discount or special price, with a reason)</span></summary>
        <div class="grid3">
          <div class="field"><label for="a-ptype">Price</label><select id="a-ptype" name="price_type">${raw(options([['standard', 'Fee card'], ['discount', 'Discount'], ['special', 'Special price']], 'standard'))}</select></div>
          <div class="field hidden" id="a-disc-f"><label for="a-disc">Discount</label><div class="row nowrap"><input id="a-disc" name="discount_value" type="number" min="1" step="1" inputmode="numeric"><select id="a-dkind" name="discount_kind" aria-label="Discount type">${raw(options([['percent', '%'], ['amount', '₹ off']], 'percent'))}</select></div></div>
          <div class="field hidden" id="a-reason-f"><label for="a-reason">Reason *</label><input id="a-reason" name="price_reason" maxlength="300" placeholder="e.g. Sibling joining"></div>
        </div>
        <div class="field hidden" id="a-fee-f"><label for="a-fee">Special total (₹) *</label><div class="money"><span aria-hidden="true">₹</span><input id="a-fee" name="total_fee" type="number" min="0" step="1" inputmode="numeric"></div></div>
      </details>

      <div class="secn">4 · Payment plan</div>
      <div class="seg seg4" role="radiogroup" aria-label="Payment plan">
        ${raw([1, 2, 3, 4].map(n => `<label><input type="radio" name="plan_n" value="${n}" ${n === 1 ? 'checked' : ''}><span>${n === 1 ? 'One payment' : `${n} instalments`}</span></label>`).join(''))}
      </div>
      <label class="check fullpay" id="a-full-f"><input type="checkbox" name="full_payment" id="a-full"> <span id="a-full-t"></span></label>
      <div id="a-one">
        <div class="seg" role="radiogroup" aria-label="Payment">
          <label><input type="radio" name="Advance_status" value="Paid" ${renew ? '' : 'checked'}><span>Paid now</span></label>
          <label><input type="radio" name="Advance_status" value="Pending" ${renew ? 'checked' : ''}><span>Not paid yet</span></label>
        </div>
        <div class="grid3">
          <div class="field"><label for="Advance-amt">Amount (₹)</label><div class="money"><span aria-hidden="true">₹</span><input id="Advance-amt" type="number" readonly tabindex="-1"></div></div>
          <div class="field"><label for="Advance-date" id="a-adv-dl">Received on *</label><input id="Advance-date" name="Advance_date" type="date" value="${renew && startDefault > t ? addDays(startDefault, -2) : t}"></div>
          <div class="field paid-only"><label for="a-method">How *</label><select id="a-method" name="Advance_method">${raw(options(METHODS.map(m => [m, METHOD_LABEL[m] || m]), 'UPI'))}</select></div>
        </div>
        <div class="field paid-only"><label for="Advance-ref">Reference</label><input id="Advance-ref" name="Advance_reference" maxlength="100" placeholder="UPI / transaction ID"></div>
      </div>
      <div id="a-inst" class="hidden">
        <p class="small muted inst-hint">Split evenly, a month apart from the start. Change any amount or date. The first can be paid now.</p>
        <div id="a-rows"></div>
        <div class="inst-sum" id="a-sum" aria-live="polite"></div>
      </div>

      <details class="more"><summary>More options <span class="muted small">(student ID and photo, class held on, study material, notes)</span></summary>
        <fieldset ${raw(renew ? 'class="hidden" disabled' : '')}><legend>Student identity</legend>
          <div class="ident">
            <div><label class="avatar" for="a-photo" id="a-avatar"><span>Student photo<br>(optional)</span></label>
              <input id="a-photo" class="sr-only" type="file" accept="image/*"><div class="small muted center">Tap to add</div></div>
            <div>
              <div class="field"><label for="a-code">Student ID${s.student_id ? ' *' : ''}</label><input id="a-code" name="student_code" maxlength="30" value="${s.student_code}" placeholder="${s.student_id ? '' : 'Leave blank to generate'}"><div class="hint">${s.student_id ? 'Generated; you can type your own.' : 'Generated when you save, or type your own.'}</div></div>
              <div class="field"><label for="a-idproof">ID proof photo (optional)</label><input id="a-idproof" type="file" accept="image/*,application/pdf"><div id="a-idproof-info" class="small muted"></div></div>
            </div>
          </div>
        </fieldset>
        <div class="grid3">
          <div class="field"><label for="a-plat">Class held on *</label><select id="a-plat" name="platform">${raw(options(PLATFORMS, platform0.base))}</select></div>
          <div class="field ${platform0.base === 'Other' ? '' : 'hidden'}" id="a-plat-o-f"><label for="a-plat-o">App name *</label><input id="a-plat-o" name="platform_other" maxlength="40" value="${platform0.other}" placeholder="e.g. Zoom"></div>
        </div>
        ${raw(renew ? '' : `<label class="check"><input type="checkbox" name="send_material" id="a-mat"> Send study material</label>
        <div class="field hidden" id="a-mat-f"><label for="a-addr">Postal address *</label><textarea id="a-addr" name="material_address" rows="2" maxlength="300" placeholder="House, street, city, PIN / postcode, country">${esc(s.address || '')}</textarea>
          <div class="hint">It goes on the "Study material to send" list and the Manager is notified.</div></div>`)}
        <div class="field"><label for="a-notes">Notes</label><textarea id="a-notes" name="notes" maxlength="2000"></textarea></div>
      </details>
    </form>`,
    foot: `<label class="check foot-tick"><input type="checkbox" name="auto_schedule" id="a-auto" form="adm-form" checked> ${direct ? 'Book the first (evaluation) class when I save' : 'Book the classes when I save'}</label>
      <button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="adm-form" id="a-save">${renew ? 'Save renewal' : 'Save admission'}</button>`,
    onMount: (d, close) => {
      const form = d.querySelector('#adm-form');
      const $ = sel => form.querySelector(sel);
      const files = { student_photo: null, id_proof: null };
      const mode = () => form.querySelector('[name=class_mode]:checked')?.value || '1:1';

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

      // --- days, end date, teacher clash warning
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
        $('#a-end').innerHTML = e ? `Ends <strong>${esc(fmtDate(e))}</strong> <span class="muted small">· ${n} classes · ${days.length} a week · about ${Math.ceil(n / days.length)} weeks (holidays add days)</span>`
          : '<span class="muted">Choose days, a start date and the number of classes to see the end date.</span>';
        setSave();
      };
      // The Save button says what happens: booking now, or waiting for the Admin (Regular teacher on 1-3 days a week).
      function needsOk() {
        const tch = state.teachers.find(x => String(x.id) === String($('#a-teacher').value)); const k = slotDays().length;
        return !!tch && tch.employment_type === 'Regular' && k >= 1 && k <= 3 && !isAdmin();
      }
      function setSave() {
        const n = Number($('#a-classes').value) || 0;
        d.querySelector('#a-save').textContent = needsOk() ? (renew ? 'Save renewal · send to Admin for approval' : 'Save · send to Admin for approval')
          : renew ? 'Save renewal' : d.querySelector('#a-auto').checked ? (direct ? 'Save admission and book the first class' : `Save admission and book ${n || ''} classes`) : 'Save admission';
      }
      let slotSeq = 0; let slotTimer;
      const checkSlot = () => {
        clearTimeout(slotTimer);
        slotTimer = setTimeout(async () => {
          const box = $('#a-slot'); const days = slotDays();
          if (!$('#a-teacher').value || !days.length || !$('#a-time').value || !$('#a-start').value || !$('#a-classes').value) { box.innerHTML = ''; return; }
          const my = ++slotSeq;
          try {
            const r = await api('POST', '/api/admissions/slot-check', { enrollment_id: renew ? renew.id : undefined, teacher_id: $('#a-teacher').value, class_mode: mode(),
              slot_days: days, slot_time: $('#a-time').value, start_date: $('#a-start').value, total_classes: $('#a-classes').value });
            if (my !== slotSeq) return;
            box.innerHTML = r.warnings.length
              ? `<div class="notice warn" role="alert"><strong>${esc(r.teacher)}'s slot is already booked:</strong><ul>${r.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul>Pick another time, day or teacher, or save and fix the clashing class afterwards.</div>`
              : `<p class="small ok-line">✓ ${esc(r.teacher)} is free at this time${r.info.length ? ' · ' + esc(r.info.join(' · ')) : ''}.</p>`;
          } catch { if (my === slotSeq) box.innerHTML = ''; }
        }, 250);
      };

      // --- a Regular teacher on 1-3 days a week needs the Admin's approval (classes wait until then)
      const drawTok = () => {
        const tch = state.teachers.find(x => String(x.id) === String($('#a-teacher').value)); const n = slotDays().length;
        const need = tch && tch.employment_type === 'Regular' && n >= 1 && n <= 3;
        const free = state.teachers.filter(x => x.active && x.employment_type === 'Freelance' && (mode() === '1:1' ? x.supports_1to1 : x.supports_3to1)).map(x => x.name);
        $('#a-tok').innerHTML = need ? `<div class="notice warn" role="alert"><strong>${n} day${n === 1 ? '' : 's'} a week needs a Freelance teacher.</strong> ${esc(tch.name)} is a Regular teacher.
          ${isAdmin() ? 'Saving approves it, as you are the Admin.' : 'You can still save: the admission is kept, but <b>classes are not booked until the Admin approves</b>.'}
          ${free.length ? `Or pick a Freelance teacher: ${esc(free.slice(0, 4).join(', '))}${free.length > 4 ? ' …' : ''}.` : ''}</div>` : '';
        setSave();
      };

      // --- fee from the fee card
      const outsideHours = tm => !!tm && (tm < '09:00' || tm >= '21:00');
      const perClass = () => {
        const m = mode();
        if (m === '3:1') return fc.rate_batch3;
        if (m === '10:1') return fc.rate_batch10;
        if ($('#a-we').checked) return fc.rate_weekend;
        return fc.rate_1to1 + ($('#a-out').checked ? fc.outside_extra : 0);
      };
      const cardFee = () => (Number($('#a-classes').value) || 0) * perClass();
      const fee = () => {
        const type = $('#a-ptype').value; const base = cardFee();
        if (type === 'special') return Number($('#a-fee').value || 0);
        if (type === 'discount') {
          const dv = Number($('#a-disc').value) || 0; const pct = $('#a-dkind').value === 'percent';
          return Math.max(0, pct ? Math.round(base * (100 - dv) / 100) : base - dv);
        }
        return base;
      };
      const drawFee = () => {
        const m = mode(); const n = Number($('#a-classes').value) || 0; const type = $('#a-ptype').value;
        $('#a-we-f').classList.toggle('hidden', m !== '1:1'); $('#a-out-f').classList.toggle('hidden', m !== '1:1' || $('#a-we').checked);
        $('#a-disc-f').classList.toggle('hidden', type !== 'discount'); $('#a-reason-f').classList.toggle('hidden', type === 'standard'); $('#a-fee-f').classList.toggle('hidden', type !== 'special');
        const word = m === '1:1' && $('#a-we').checked ? 'weekend special 1:1' : PRICE_WORD[m] + (m === '1:1' && $('#a-out').checked ? ', outside 9 AM–9 PM' : '');
        let text = `${n} classes × ${inr(perClass())} (${word})`;
        if (type === 'discount') text += ` = ${inr(cardFee())}, less ${$('#a-dkind').value === 'percent' ? ($('#a-disc').value || 0) + '%' : inr($('#a-disc').value)}`;
        if (type === 'special') text = `Fee card ${inr(cardFee())} · special price`;
        $('#a-suggest').textContent = text; $('#a-fee-big').textContent = inr(fee());
        if (type !== 'special') $('#a-fee').value = fee();
        drawBal();
      };
      // --- payment plan: one payment (5% off for full payment, staff's choice) or 2–4 instalments a month apart
      const planN = () => Number(form.querySelector('[name=plan_n]:checked').value);
      const discount = () => (planN() === 1 && $('#a-full').checked ? Math.round(fee() * 5 / 100) : 0);
      const owed = () => fee() - discount();
      const paid = () => form.querySelector('[name=Advance_status]:checked').value === 'Paid';
      const monthOn = (d, m) => { const [y, mo, da] = d.split('-').map(Number); const x = new Date(Date.UTC(y, mo - 1 + m, 1)); const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate(); return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(da, last)).padStart(2, '0')}`; };
      let rowsTouched = false;
      const instRows = () => [...form.querySelectorAll('#a-rows .inst')];
      const drawRows = () => {
        const n = planN(); if (n === 1) return;
        const total = owed(); const each = Math.floor(total / n); const start = $('#a-start').value || t;
        const prev = instRows().map(r => ({ amt: r.querySelector('.i-amt').value, date: r.querySelector('.i-date').value, paid: r.querySelector('.i-paid')?.checked, method: r.querySelector('.i-method')?.value, ref: r.querySelector('.i-ref')?.value }));
        const keep = rowsTouched && prev.length === n;
        $('#a-rows').innerHTML = Array.from({ length: n }, (_, k) => {
          const amt = keep ? prev[k].amt : each + (k === 0 ? total - each * n : 0);
          const date = keep && prev[k].date ? prev[k].date : k === 0 ? (renew ? start : t) : monthOn(start, k);
          const isPaid = k === 0 && (prev[0] ? prev[0].paid : !renew);
          return `<div class="inst" data-k="${k}"><div class="i-n">${k + 1} of ${n}${k === 0 ? `<label class="check small"><input type="checkbox" class="i-paid" ${isPaid ? 'checked' : ''}> Paid now</label>` : '<span class="small muted">Due</span>'}</div>
            <div class="field"><label class="sr-only" for="i-amt-${k}">Instalment ${k + 1} amount</label><div class="money"><span aria-hidden="true">₹</span><input id="i-amt-${k}" class="i-amt" type="number" min="1" step="1" inputmode="numeric" value="${esc(String(amt))}"></div></div>
            <div class="field"><label class="sr-only" for="i-date-${k}">Instalment ${k + 1} ${isPaid ? 'received on' : 'due on'}</label><input id="i-date-${k}" class="i-date" type="date" value="${esc(date)}"></div>
            <div class="i-x">${k === 0 ? `<div class="i-paid-only ${isPaid ? '' : 'hidden'}"><select class="i-method" aria-label="How it was paid">${options(METHODS.map(m => [m, METHOD_LABEL[m] || m]), (prev[0] && prev[0].method) || 'UPI')}</select><input class="i-ref" maxlength="100" placeholder="Reference" aria-label="Reference" value="${esc((prev[0] && prev[0].ref) || '')}"></div><span class="small muted i-due-note ${isPaid ? 'hidden' : ''}">${remindNote}</span>` : `<span class="small muted">${remindNote}</span>`}</div></div>`;
        }).join('');
        drawSum();
      };
      const remindNote = 'Reminder before the due date, payment link ready';
      const drawSum = () => {
        const n = planN(); if (n === 1) return;
        const amts = instRows().map(r => Number(r.querySelector('.i-amt').value) || 0); const sum = amts.reduce((x, y) => x + y, 0); const total = owed();
        $('#a-sum').className = 'inst-sum ' + (sum === total ? 'ok' : 'bad');
        $('#a-sum').innerHTML = `${sum === total ? '✓ ' : ''}${amts.map(x => esc(inr(x))).join(' + ')} = <b>${esc(inr(sum))}</b>${sum === total ? ', the course fee.' : `, ${esc(inr(Math.abs(total - sum)))} ${sum < total ? 'less' : 'more'} than the course fee of ${esc(inr(total))}.`} <span class="muted">(No 5% discount with instalments.)</span>`;
      };
      const drawBal = () => {
        const n = planN(); const f = fee();
        $('#a-one').classList.toggle('hidden', n !== 1); $('#a-inst').classList.toggle('hidden', n === 1); $('#a-full-f').classList.toggle('hidden', n !== 1);
        $('#a-full-t').innerHTML = `<b>Full payment discount 5%</b> · ${esc(inr(f))} − ${esc(inr(Math.round(f * 5 / 100)))} = <b>${esc(inr(f - Math.round(f * 5 / 100)))}</b> <span class="muted small">(only with one payment)</span>`;
        $('#Advance-amt').value = owed();
        drawRows();
      };
      const syncPaid = () => {
        const p = paid();
        form.querySelectorAll('#a-one .paid-only').forEach(el => { el.classList.toggle('hidden', !p); el.querySelectorAll('input, select').forEach(x => { x.disabled = !p; }); });
        $('#a-adv-dl').textContent = p ? 'Received on *' : 'Due on *';
        if (p) $('#Advance-date').value = t;
      };
      form.querySelectorAll('[name=Advance_status]').forEach(r => r.addEventListener('change', syncPaid));
      form.querySelectorAll('[name=plan_n]').forEach(r => r.addEventListener('change', () => { rowsTouched = false; drawBal(); }));
      $('#a-full').addEventListener('change', drawBal);
      $('#a-rows').addEventListener('input', ev => { if (ev.target.matches('.i-amt, .i-date')) { rowsTouched = true; drawSum(); } });
      $('#a-rows').addEventListener('change', ev => {
        if (!ev.target.matches('.i-paid')) return;
        const row = ev.target.closest('.inst'); const on = ev.target.checked;
        row.querySelector('.i-paid-only').classList.toggle('hidden', !on); row.querySelector('.i-due-note').classList.toggle('hidden', on);
        if (on) row.querySelector('.i-date').value = t;
      });

      // --- suggested teachers for the chosen days, time, class type and course
      let sugTimer;
      const drawSuggest = () => {
        clearTimeout(sugTimer);
        sugTimer = setTimeout(() => suggestTeachers($('#a-sugg'), { days: slotDays().join(','), time: $('#a-time').value, format: mode(), course: $('#a-course').value },
          { selected: $('#a-teacher').value, onUse: tt => { $('#a-teacher').value = tt.id; $('#a-teacher').dispatchEvent(new Event('change')); } }), 300);
      };
      const syncMode = () => { setTimeout(drawTok); const cur = $('#a-teacher').value; $('#a-teacher').innerHTML = teacherOptions(cur, { mode: mode(), withType: true }); drawFee(); checkSlot(); drawSuggest(); };
      form.querySelectorAll('[name=class_mode]').forEach(r => r.addEventListener('change', syncMode));
      $('#a-time').addEventListener('input', () => {
        const f = familyLabel($('#a-time').value, s.family_tz); $('#a-fam').textContent = f ? '= ' + f : '';
        $('#a-out').checked = outsideHours($('#a-time').value); drawFee(); checkSlot(); drawSuggest();
      });
      ['#a-start', '#a-classes'].forEach(sel => $(sel).addEventListener('input', () => { drawEnd(); checkSlot(); drawFee(); }));
      form.querySelectorAll('.chip input').forEach(x => x.addEventListener('change', () => {
        const ds = slotDays(); $('#a-we').checked = ds.length > 0 && ds.every(x2 => x2 === 0 || x2 === 6);
        drawEnd(); checkSlot(); drawSuggest(); drawFee(); drawTok();
      }));
      $('#a-teacher').addEventListener('change', () => { checkSlot(); drawSuggest(); drawTok(); });
      $('#a-course').addEventListener('change', drawSuggest);
      ['#a-we', '#a-out', '#a-ptype', '#a-disc', '#a-dkind', '#a-fee'].forEach(x => $(x).addEventListener('input', drawFee));
      $('#a-plat').addEventListener('change', () => $('#a-plat-o-f').classList.toggle('hidden', $('#a-plat').value !== 'Other'));
      $('#a-mat')?.addEventListener('change', () => $('#a-mat-f').classList.toggle('hidden', !$('#a-mat').checked));
      const auto = d.querySelector('#a-auto');
      auto.addEventListener('change', drawEnd);

      $('#a-out').checked = mode0 === '1:1' && outsideHours(time0);
      $('#a-we').checked = daysDefault.length > 0 && daysDefault.every(x => x === 0 || x === 6);
      syncPaid(); drawFee(); drawEnd(); checkSlot(); drawSuggest(); drawTok();

      onSubmit(form, async v => {
        const first = String(s.student_name || 'The student').split(' ')[0];
        const openMore = () => form.querySelectorAll('details.more').forEach(x => { if (!x.id) x.open = true; });
        const n = planN();
        const missing = [['course', 'Course'], ['teacher_id', 'Teacher'], ['slot_time', 'Time (IST)'], ['start_date', 'Start'], ['total_classes', 'Classes']]
          .filter(([k]) => v[k] === '' || v[k] === undefined).map(([, l]) => l);
        if (n === 1 && !v.Advance_date) missing.push('Date');
        if (!slotDays().length) missing.push('Days');
        if (n === 1 && paid() && !v.Advance_method) missing.push('How it was paid');
        if (v.price_type !== 'standard' && !v.price_reason) { missing.push('Reason for the price'); $('#a-price').open = true; }
        if (v.price_type === 'discount' && !v.discount_value) missing.push('Discount');
        if (v.price_type === 'special' && !v.total_fee) missing.push('Special total');
        if (!renew && s.student_id && !v.student_code) { missing.push('Student ID'); openMore(); }
        if (v.platform === 'Other' && !v.platform_other) { missing.push('App name'); openMore(); }
        if (v.send_material && !String(v.material_address || '').trim()) { missing.push('Postal address'); openMore(); }
        if (missing.length) throw new Error('Please fill in: ' + missing.join(', '));
        const total = fee();
        if (!(total > 0)) throw new Error('The course fee is ₹0. Check the classes and the price.');
        let feePlan;
        if (n === 1) {
          feePlan = [{ amount: owed(), status: paid() ? 'Paid' : 'Pending', date: v.Advance_date, method: paid() ? v.Advance_method : null, reference: paid() ? v.Advance_reference : '' }];
        } else {
          feePlan = instRows().map((r, k) => {
            const pd = k === 0 && r.querySelector('.i-paid').checked;
            return { amount: Number(r.querySelector('.i-amt').value) || 0, status: pd ? 'Paid' : 'Pending', date: r.querySelector('.i-date').value,
              method: pd ? r.querySelector('.i-method').value : null, reference: pd ? r.querySelector('.i-ref').value : '' };
          });
          const gap = feePlan.findIndex(x => !x.date); if (gap >= 0) throw new Error(`Choose a date for instalment ${gap + 1}.`);
          const sum = feePlan.reduce((x, y) => x + y.amount, 0);
          if (sum !== total) throw new Error(`The instalments add up to ${inr(sum)}, which is ${inr(Math.abs(total - sum))} ${sum < total ? 'less' : 'more'} than the course fee of ${inr(total)}.`);
        }
        const paidNow = feePlan[0].status === 'Paid' ? feePlan[0].amount : 0;
        const nextDue = feePlan.find(x => x.status === 'Pending');
        const opts = { platform: v.platform, platform_other: v.platform_other, price_type: v.price_type, rate_card_fee: cardFee(),
          discount_kind: v.discount_kind, discount_value: v.discount_value, price_reason: v.price_reason, full_payment: n === 1 && $('#a-full').checked };
        if (renew) {
          const next = await api('POST', `/api/enrollments/${renew.id}/renew`, {
            course: v.course, class_mode: mode(), teacher_id: v.teacher_id, start_date: v.start_date, slot_days: slotDays(), slot_time: v.slot_time,
            total_classes: v.total_classes, total_fee: total, notes: v.notes, plan: feePlan, idempotency_key: key, ...opts,
          });
          close(); toast(next.status === 'Active' ? 'Renewal saved: the next course has started' : 'Renewal saved: the next course is Upcoming');
          if (next.teacher_ok === 'waiting') { toast('Sent to the Admin for approval: the classes are booked once approved'); after && after(); return; }
          // The classes of the next course are booked straight away; the result shows what was booked and noted.
          const plan = { days: slotDays(), time: v.slot_time, count: Number(v.total_classes) };
          const r = v.auto_schedule ? await autoSchedule(next, plan) : null;
          after && after();
          if (v.auto_schedule) setTimeout(() => bookedResult({ who: first, e: next, r, plan, renew: true }), 500);
          return;
        }
        const saved = await api('POST', '/api/admissions', {
          ...(s.student_id ? { student_id: s.student_id } : { candidate_id: s.candidate_id }), student_code: v.student_code,
          course: v.course, class_mode: mode(), teacher_id: v.teacher_id, start_date: v.start_date,
          slot_days: slotDays(), slot_time: v.slot_time, ...opts, send_material: Boolean(v.send_material), material_address: v.material_address,
          total_classes: v.total_classes, total_fee: total, notes: v.notes, plan: feePlan, idempotency_key: key,
        });
        // Photos after the admission is saved; a failed photo does not undo the admission.
        for (const [kind, p] of Object.entries(files)) {
          if (!p) continue;
          try { await api('POST', `/api/candidates/${s.candidate_id}/files`, { kind, filename: p.name, mime: p.type, data: await toBase64(p.blob) }); }
          catch (e) { toast(`${kind === 'id_proof' ? 'ID proof' : 'Photo'} not uploaded: ${e.message}. Add it from the student profile.`, 'error'); }
        }
        close();
        toast(`${first} admitted${saved.meet_link ? ' · Google Meet class link made' : ''}${paidNow ? ` · ${inr(paidNow)} received` : ''}${nextDue ? ` · ${inr(nextDue.amount)} due ${fmtDate(nextDue.date)}` : ''}`);
        if (saved.meet_error && saved.platform === 'Google Meet') toast(`No class link yet: ${saved.meet_error}`, 'error');
        const plan = { days: slotDays(), time: v.slot_time, count: direct ? 1 : Number(v.total_classes) };
        if (saved.teacher_ok === 'waiting') {
          toast('Sent to the Admin for approval: the classes are booked once approved');
          after && after(saved);
          return void setTimeout(() => bookedResult({ who: first, e: saved, r: null, plan, family: saved.student_id, booking: false, held: true }), 500);
        }
        if (v.auto_schedule) toast(`Booking ${plan.count === 1 ? 'the first class' : `${plan.count} classes`}…`);
        const r = v.auto_schedule ? await autoSchedule(saved, plan) : null;
        after && after(saved);
        // One drawer: what was booked, what was noted, and the family's registration link (WhatsApp message, ready to send).
        setTimeout(() => bookedResult({ who: first, e: saved, r, plan, family: saved.student_id, booking: v.auto_schedule }), 500);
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
      <div class="field"><label for="p-stage">Stage</label><select id="p-stage" name="stage">${raw(options([['fee', 'Course fee'], ['Extra', 'Extra classes']], f.stage, 'All'))}</select></div>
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
        { label: 'For', cell: x => esc(feeLabel(x)) },
        { label: 'Amount', cls: 'num', cell: x => esc(inr(x.amount)) },
        { label: 'Status', cell: x => dueBadge(x, r.today) },
        { label: 'Date', cell: x => `${esc(fmtDate(x.date))}<span class="sub">${x.status === 'Paid' ? 'received' : 'due'}</span>` },
        { label: 'Method / ref', cell: x => esc([x.method, x.reference].filter(Boolean).join(' · ') || '—') },
        { label: 'Contact', cell: x => `${esc(x.parent_name || '')}<span class="sub">${esc(x.phone)}</span>` },
        { label: 'Follow-up', cell: x => followCell(x) },
        { label: 'Actions', cls: 'cell-actions', cell: x => (x.status === 'Pending' ? (x.fee_request_id
            ? `<span class="pill amber">Fee change waiting</span> <a class="btn small" href="#/fee-requests/${x.fee_request_id}">See request</a> `
            : rt && rt.live
              // Live: one tap makes the link if needed and opens WhatsApp with the reminder and link (Dec 2026).
              ? `<button class="btn small primary" type="button" data-remind-live="${x.id}">Send link to pay</button> ${rt.can_link && !isSales() ? `<button class="btn small" type="button" data-link="${x.id}">Link options</button> ` : ''}`
              : `${rt && rt.can_link ? `<button class="btn small primary" type="button" data-link="${x.id}">Payment link (test)</button> ` : ''}<a class="btn small ${rt && rt.can_link ? '' : 'primary'}" target="_blank" rel="noopener" data-remind="${x.id}" href="${esc(whatsappUrl(x, remind, r.today))}">WhatsApp reminder</a> `)
            + `<button class="btn small" type="button" data-note="${x.id}">Note</button> ${x.fee_request_id ? '' : `<button class="btn small" type="button" data-feechange="${x.id}">Change fee…</button> `}` : '')
          + (x.status === 'Paid' && x.receipt_no ? `<a class="btn small" href="/api/payments/${x.id}/receipt" target="_blank" rel="noopener" title="${esc(x.receipt_no)}">Receipt</a> ` : '')
          + `${canEdit('payments') ? `<button class="btn small" type="button" data-pay="${x.id}">Update</button> ` : ''}<button class="btn small" type="button" data-hist="${x.id}">History</button>` },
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
        <td data-label="Fee">${esc(feeLabel(x))} ${esc(inr(x.amount))}<span class="sub">due ${esc(fmtDate(x.date))}</span></td>
        <td data-label="Why today">${esc(x.why)}${x.over_limit ? `<span class="sub">${x.reminders} reminders already: call the family</span>` : ''}</td>
        <td class="cell-actions">${x.done ? `<span class="pill green">Sent${x.sent_today && x.sent_today.includes('email') ? ' (email)' : ''}</span>` : x.over_limit ? '' : `<button class="btn small primary" type="button" data-remind-live="${x.id}" data-rule="${x.rule}">${rt.live ? 'Send link to pay' : 'Send on WhatsApp'}</button>`}</td></tr>`).join('')}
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
    const fc = e.target.closest('[data-feechange]');
    if (fc) { feeChangeForm(rows.find(x => String(x.id) === fc.dataset.feechange), load); return; }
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
      <p class="muted">${esc(feeLabel(x))} ${inr(x.amount)} · due ${fmtDate(x.date)}</p>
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
          <div class="meet-course pre-line">${esc(msg)}</div>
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
  if (x.last_status) parts.push(`<span class="fu-st">${esc(x.last_status)}${x.last_contacted_on ? ` · ${esc(fmtDate(x.last_contacted_on))}` : ''}</span>`);
  if (x.next_date) parts.push(`<b>Next: ${esc(fmtDate(x.next_date))}</b>`);
  if (x.last_note) parts.push(`<span class="sub">${esc(x.last_note)}</span>`);
  parts.push(`<span class="sub">${x.reminders ? `Reminded ${x.reminders}× · last ${esc(fmtStamp(x.last_reminder_at))}` : 'Not reminded yet'}</span>`);
  return parts.join('');
}
export { waNumber };
export function reminderText(x, s, today) {
  const tpl = (s && s.template) || '';
  const fill = {
    parent: x.parent_name || 'there', student: (x.student_name || '').split(' ')[0], course: x.course || '', stage: feeWord(x),
    amount: inr(x.amount), due: x.date < today ? `was due on ${fmtDate(x.date)}` : `is due on ${fmtDate(x.date)}`,
    payment_details: (s && s.payment_details) || '',
  };
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in fill ? fill[k] : m)).split('\n').filter(l => l.trim()).join('\n');
}
const whatsappUrl = (x, s, today) => `https://wa.me/${waNumber(x.phone)}?text=${encodeURIComponent(reminderText(x, s, today))}`;

const FU_STATUS = ['Promised to pay', 'Asked for more time', 'Paid, screenshot coming', 'Not reachable', 'Wants to stop the course', 'Other'];
function followUpForm(x, after) {
  const td = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10); // today in India
  drawer({
    title: `Follow-up: ${x.student_name}`,
    body: html`<form id="fu-form" novalidate>
      <p class="muted">${esc(feeLabel(x))} ${inr(x.amount)} · due ${fmtDate(x.date)}${raw(x.reminders ? ` · reminded ${x.reminders}×` : '')}</p>
      <div class="grid2"><div class="field"><label for="fu-on">Followed up on *</label><input id="fu-on" name="contacted_on" type="date" value="${td}" max="${td}" required></div>
        <div class="field"><label for="fu-how">How</label><select id="fu-how" name="how">${raw(options([['call', 'Phone call'], ['whatsapp', 'WhatsApp'], ['class', 'Spoke at class']], 'call'))}</select></div></div>
      <div class="field"><label for="fu-st">Current status *</label><select id="fu-st" name="follow_status" required><option value="">Choose…</option>${raw(options(FU_STATUS.map(v => [v, v]), x.last_status || ''))}</select></div>
      <div class="field"><label for="fu-note">Note</label><textarea id="fu-note" name="note" rows="3" maxlength="1000" placeholder="e.g. Father said he will pay after salary"></textarea></div>
      <div class="field"><label for="fu-next">Promised / next follow-up date</label><input id="fu-next" name="next_date" type="date" value="${x.next_date || ''}"></div>
      <div id="fu-past" aria-live="polite"></div>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="fu-form">Save follow-up</button>',
    onMount: (d, close) => {
      get(`/api/payments/${x.id}/followups`).then(rows => {
        const box = d.querySelector('#fu-past'); if (!box || !rows.length) return;
        box.innerHTML = `<h3 class="fu-h">Earlier follow-ups</h3><ul class="fu-past">${rows.map(r => `<li><span class="muted">${esc(fmtDate(r.contacted_on || r.created_at.slice(0, 10)))}</span> · ${esc(r.how || 'Note')}${r.follow_status ? ` · <b>${esc(r.follow_status)}</b>` : ''}${r.next_date ? ` · next ${esc(fmtDate(r.next_date))}` : ''}${r.note ? ` · “${esc(r.note)}”` : ''}${r.by_name ? ` · ${esc(r.by_name)}` : ''}</li>`).join('')}</ul>`;
      }).catch(() => {});
      onSubmit(d.querySelector('#fu-form'), async v => {
        await api('POST', `/api/payments/${x.id}/notes`, v);
        close(); toast('Follow-up saved'); after && after();
      });
    },
  });
}

export function paymentForm(p, after) {
  drawer({
    title: `${feeLabel(p)}${p.student_name ? ': ' + p.student_name : ''}`,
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
  const cur = e.payments.filter(p => p.stage !== 'Extra');
  const n0 = Math.max(1, cur.length);
  const locked = cur.filter(p => p.status !== 'Pending').length; // paid (or waived) rows can't go
  const monthOn = (d, m) => { const [y, mo, da] = d.split('-').map(Number); const x = new Date(Date.UTC(y, mo - 1 + m, 1)); const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate(); return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(da, last)).padStart(2, '0')}`; };
  drawer({
    title: 'Edit fee plan',
    body: html`<form id="fee-form" novalidate>
      <p class="muted">One payment or 2–4 instalments that add up to the course fee. Paid instalments keep their amounts.</p>
      <div class="field"><label for="fp-t">Total course fee (₹)</label><div class="money"><span aria-hidden="true">₹</span><input id="fp-t" name="total_fee" type="number" min="0" value="${e.total_fee}"></div>
        ${raw(e.full_pay_discount ? `<div class="hint">Includes the 5% full payment discount of ${esc(inr(e.full_pay_discount))}; it goes if you split the fee into instalments.</div>` : '')}</div>
      <div class="seg seg4" role="radiogroup" aria-label="Payment plan">
        ${raw([1, 2, 3, 4].map(n => `<label><input type="radio" name="plan_n" value="${n}" ${n === n0 ? 'checked' : ''} ${n < Math.max(1, locked) ? 'disabled' : ''}><span>${n === 1 ? 'One payment' : `${n} instalments`}</span></label>`).join(''))}
      </div>
      <div id="fp-rows"></div>
      <div class="inst-sum" id="fp-sum" aria-live="polite"></div>
      <div class="field"><label for="fp-r">Reason for change *</label><input id="fp-r" name="reason" maxlength="500" required></div>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="fee-form">Save fee plan</button>',
    onMount: (d, close) => {
      const form = d.querySelector('#fee-form');
      const n = () => Number(form.querySelector('[name=plan_n]:checked').value);
      const draw = () => {
        const k = n(); const total = Number(form.total_fee.value) || 0;
        const fixed = cur.slice(0, k).filter(p => p.status !== 'Pending').reduce((x, p) => x + p.amount, 0);
        const open = Array.from({ length: k }, (_, i) => i).filter(i => !cur[i] || cur[i].status === 'Pending');
        const each = open.length ? Math.floor((total - fixed) / open.length) : 0; const rest = open.length ? total - fixed - each * open.length : 0;
        const same = k === n0; let last = null;
        form.querySelector('#fp-rows').innerHTML = Array.from({ length: k }, (_, i) => {
          const p = cur[i]; const done = p && p.status !== 'Pending';
          const amt = done ? p.amount : same && p ? p.amount : each + (i === open[0] ? rest : 0);
          const date = p ? p.date : (last = monthOn(last || todayLocal(), 1)); if (p) last = p.date;
          return `<div class="inst"><div class="i-n">${k === 1 ? 'Payment' : `${i + 1} of ${k}`}<span class="small muted">${done ? esc(p.status) : p ? 'Due' : 'New'}</span></div>
            <div class="field"><label class="sr-only" for="fp-a${i}">Amount</label><div class="money"><span aria-hidden="true">₹</span><input id="fp-a${i}" class="i-amt" type="number" min="0" value="${amt}" ${done ? 'readonly' : ''}></div></div>
            <div class="field"><label class="sr-only" for="fp-d${i}">Date</label><input id="fp-d${i}" class="i-date" type="date" value="${esc(date)}" ${done ? 'readonly' : ''}></div>
            <div class="i-x small muted">${done ? (p.status === 'Paid' ? 'received' : 'waived') : 'due'}</div></div>`;
        }).join('');
        sum();
      };
      const sum = () => {
        const total = Number(form.total_fee.value) || 0; const amts = [...form.querySelectorAll('.i-amt')].map(x => Number(x.value) || 0); const s2 = amts.reduce((x, y) => x + y, 0);
        const el = form.querySelector('#fp-sum'); el.className = 'inst-sum ' + (s2 === total ? 'ok' : 'bad');
        el.innerHTML = `${s2 === total ? '✓ ' : ''}${amts.map(x => esc(inr(x))).join(' + ')} = <b>${esc(inr(s2))}</b>${s2 === total ? ', the course fee.' : `, ${esc(inr(Math.abs(total - s2)))} ${s2 < total ? 'less' : 'more'} than ${esc(inr(total))}.`}`;
      };
      form.querySelectorAll('[name=plan_n]').forEach(r => r.addEventListener('change', draw));
      form.total_fee.addEventListener('input', draw);
      form.addEventListener('input', ev => { if (ev.target.matches('.i-amt')) sum(); });
      draw();
      onSubmit(form, async v => {
        if (!v.reason.trim()) throw new Error('Give a reason for the change');
        const plan = [...form.querySelectorAll('.inst')].map(r => ({ amount: Number(r.querySelector('.i-amt').value) || 0, date: r.querySelector('.i-date').value }));
        const total = Number(v.total_fee); const s2 = plan.reduce((x, y) => x + y.amount, 0);
        if (s2 !== total) throw new Error(`The instalments add up to ${inr(s2)}, which is ${inr(Math.abs(total - s2))} ${s2 < total ? 'less' : 'more'} than the course fee of ${inr(total)}.`);
        await api('PUT', `/api/enrollments/${e.id}/fee-plan`, { total_fee: total, plan, reason: v.reason });
        close(); toast('Fee plan saved'); after && after();
      });
    },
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

/** Admin: approve a Regular teacher on a short week, then book the classes that were on hold. */
export async function approveTeacher(enrollmentId, after) {
  const e = await api('POST', `/api/enrollments/${enrollmentId}/teacher-ok`, {});
  toast('Approved · booking the classes…');
  const plan = { days: String(e.slot_days || '').split(',').filter(x => x !== '').map(Number), time: e.slot_time, count: e.evaluation === 'pending' ? 1 : Number(e.total_classes) };
  const r = plan.days.length && plan.time ? await autoSchedule(e, plan) : null;
  after && after();
  setTimeout(() => bookedResult({ who: String(e.student_name || 'The student').split(' ')[0], e, r, plan, renew: false, title: `Approved: ${String(e.student_name || '').split(' ')[0]}'s classes are booked ✓` }), 400);
}

/** After admission: book the classes straight away (PT-03). Returns the booking result, or null when nothing could be booked. */
async function autoSchedule(e, { days, time, count }) {
  try {
    return await api('POST', '/api/classes/auto', { enrollment_id: e.id, start_date: e.start_date, time, weekdays: days, count });
  } catch (err) {
    toast(`Classes not booked yet: ${err.message}`, 'error');
    return null;
  }
}

const shortDay = dt => new Date(`${dt.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const shortTime = dt => { const [h, m] = dt.slice(11, 16).split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

/** The "is admitted" drawer: classes booked, anything noted, and the next step (family link, or the Schedule form). */
export function bookedResult({ who, e, r, plan, family, renew, booking = true, held = false, title = '' }) {
  const openSchedule = async () => {
    const { scheduleForm } = await import('./classes.js');
    scheduleForm({ ...e, slot_days: plan.days.join(','), slot_time: plan.time }, () => window.dispatchEvent(new Event('nm:rerender')));
  };
  const n = r ? r.booked.length : 0;
  // Nothing booked (and booking was wanted): straight to the Schedule form, filled in, as before.
  if (booking && !n && !(r && r.wanted === 0)) return void setTimeout(openSchedule, 200);
  const past = r ? r.skipped.filter(x => /already passed/.test(x.reason)) : [];
  const clash = r ? r.skipped.filter(x => !/already passed/.test(x.reason)) : [];
  // The same warning on several weekdays reads once: "08:00–08:30 is outside Asha's working hours (Mon, Tue, Fri)".
  const wmap = new Map();
  for (const w of r ? r.booked.flatMap(b => b.warnings) : []) {
    const m = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (.*)$/.exec(w); const key = m ? m[2] : w;
    if (!wmap.has(key)) wmap.set(key, new Set()); if (m) wmap.get(key).add(m[1]);
  }
  const ORDER = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const warnAll = [...wmap].map(([k, days]) => (days.size ? `${k} (${ORDER.filter(d => days.has(d)).join(', ')})` : k));
  const warns = warnAll.slice(0, 4).concat(warnAll.length > 4 ? [`and ${warnAll.length - 4} more`] : []);
  const shown = r ? r.booked.slice(0, 6) : [];
  const list = shown.map(b => `<div>✓ <b>${esc(shortDay(b.scheduled_at))}</b> ${esc(shortTime(b.scheduled_at))} IST</div>`).join('')
    + (n > shown.length ? `<div class="muted">… and ${n - shown.length} more · last on ${esc(shortDay(r.booked[n - 1].scheduled_at))}</div>` : '');
  const notes = [];
  if (past.length && n) notes.push(`${esc(shortDay(past[past.length - 1].scheduled_at))} ${esc(shortTime(past[0].scheduled_at))} had already passed, so the first class is ${esc(shortDay(r.booked[0].scheduled_at))}.`);
  if (clash.length) notes.push(`${clash.length === 1 ? 'One day was' : `${clash.length} days were`} skipped because of a clash: ${clash.slice(0, 3).map(x => `${esc(shortDay(x.scheduled_at))} (${esc(x.reason)})`).join('; ')}. A later free day was taken instead.`);
  if (r && n < r.wanted) notes.push(`Only ${n} of ${r.wanted} classes could be booked. Book the rest from the Schedule form.`);
  const body = `<div class="bk-res">
    ${booking && r ? `<p><b>${n} class${n === 1 ? '' : 'es'} booked</b> with ${esc(r.teacher_name)} · ${esc(e.course || '')} · ${esc(e.class_mode || '')} · ${r.duration_min} min</p>
      <div class="bk-list">${list}</div>
      ${notes.map(x => `<p class="small muted">${x}</p>`).join('')}
      ${warns.length ? `<div class="notice warn small"><b>Noted (booked anyway):</b><ul class="bk-warn">${warns.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}`
    : held ? '<div class="notice warn"><b>Classes on hold.</b> A Regular teacher for 1-3 days a week needs the Admin\'s approval. The classes are booked as soon as the Admin approves.</div>'
    : '<p class="muted">No classes were booked. Use Schedule classes on the student page when the times are settled.</p>'}
    ${family ? '<h3 class="bk-h">Family login</h3><p class="small muted">The family\'s registration link is ready to send on WhatsApp.</p>' : ''}</div>`;
  drawer({
    title: title || (renew ? `${who}'s next course is booked ✓` : `${who} is admitted ✓`),
    body,
    foot: `${held ? '' : `<button class="btn" type="button" data-change>${booking && r ? 'Change class times' : 'Schedule classes'}</button>`}${family ? '<button class="btn primary" type="button" data-fam>Send family link on WhatsApp</button>' : '<button class="btn primary" type="button" data-close>Done</button>'}`,
    onMount: (d, close) => {
      d.querySelector('[data-change]')?.addEventListener('click', () => { close(); setTimeout(openSchedule, 300); });
      d.querySelector('[data-fam]')?.addEventListener('click', async () => { close(); (await import('./students.js')).familyLinkDrawer(family, false); });
    },
  });
}
