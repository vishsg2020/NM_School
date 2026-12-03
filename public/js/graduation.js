// Graduation and post-test for one course (student profile and the teacher's class page).
// Shows nothing until the course is ready (all classes done, or past the end date).
import { api, get, esc, toast, fmtDate, fmtDT, teacherOptions, options, can, confirmBox, todayLocal } from './core.js';
import { MAX_FILES, MAX_FILE_BYTES, guessType, shrinkImage, toBase64, filesHtml } from './files.js';

const HINT = { speaking: 'talks in Malayalam', listening: 'follows the teacher', reading: 'reads letters / words', writing: 'writes letters / words', vocabulary: 'words they know', effort: 'tries in class', homework: 'does the practice' };
export const starRow = (k, label, v, name = 'r_') => `<div class="rt-row" role="radiogroup" aria-label="${esc(label)}"><b>${esc(label)}<span class="h">${esc(HINT[k] || '')}</span></b>
  <div class="stars-in">${[1, 2, 3, 4, 5].map(i => `<label title="${i} of 5"><input type="radio" name="${name}${k}" value="${i}" ${v === i ? 'checked' : ''}><span aria-hidden="true">★</span><span class="sr-only">${i} star${i === 1 ? '' : 's'}</span></label>`).join('')}
  ${v ? `<button class="linkish small" type="button" data-clear="${name}${k}">clear</button>` : ''}</div></div>`;
const starsText = n => `<span class="rc-s" aria-label="${n} of 5">${'★'.repeat(n)}<i>${'★'.repeat(5 - n)}</i></span>`;

/** The report card as the team sees it (the family sees the approved copy). */
export function reportCardHtml(pt, d, { family = false } = {}) {
  const r = pt.ratings || {}; const pre = (d.pretest && d.pretest.ratings) || {};
  const rows = d.skills.filter(([k]) => r[k]).map(([k, l]) => `<div><span>${esc(l)}</span>${starsText(r[k])}</div>`).join('');
  const progress = d.skills.filter(([k]) => r[k] && pre[k]).map(([k, l]) => `${esc(l)} ${pre[k]}★ → ${r[k]}★`).join(', ');
  return `<div class="rc">
    ${rows ? `<div class="rc-grid">${rows}</div>` : ''}
    ${pt.strengths || pt.work_next ? `<div class="rc-two">${pt.strengths ? `<div class="rc-box"><div class="q">Strengths</div>${esc(pt.strengths)}</div>` : ''}${pt.work_next ? `<div class="rc-box"><div class="q">Work on next</div>${esc(pt.work_next)}</div>` : ''}</div>` : ''}
    ${pt.next_step ? `<p class="small"><b>Recommended next step:</b> ${esc(pt.next_step)}</p>` : ''}
    ${progress && !family ? `<p class="small muted">Since the demo: ${progress}</p>` : ''}</div>`;
}

export async function mountGraduation(el, enrollmentId, { onChange } = {}) {
  let d; let mode = null; let pending = [];
  const reload = async () => { d = await get(`/api/enrollments/${enrollmentId}/graduation`); draw(); };
  const changed = () => { onChange && onChange(); window.dispatchEvent(new Event('nm:changed')); };

  function draw() {
    const e = d.enrollment; const pt = d.post_test;
    if (!e.graduated_at && !e.ready) { el.innerHTML = ''; el.hidden = true; return; }
    el.hidden = false;
    if (!e.graduated_at) {
      const first = esc(e.student_name.split(' ')[0]);
      el.innerHTML = `<div class="notice info grad-ready" role="status"><b>${e.done >= e.total ? `All ${e.total} classes are done.` : 'The end date has passed.'}</b>
        Mark ${first} as graduated from ${esc(e.course)}, then plan the post-test.
        ${e.scheduled_left ? `<div class="small">${e.scheduled_left} class${e.scheduled_left === 1 ? ' is' : 'es are'} still scheduled: record or cancel ${e.scheduled_left === 1 ? 'it' : 'them'} first.</div>` : ''}
        <div class="row grad-btns"><button class="btn primary" type="button" data-grad ${e.scheduled_left ? 'disabled' : ''}>Mark as graduated</button></div></div>`;
      return;
    }
    const pre = d.pretest ? `<p class="small grad-pre"><b>Pre-test:</b> recommended ${esc(d.pretest.recommended_course)}${pt && pt.status === 'Done' && pt.score != null ? ` → <b>post-test ${pt.score}</b>` : ''}</p>` : '';
    const pill = !pt ? '<span class="pill amber">Not planned yet</span>'
      : pt.status === 'Done' ? `<span class="pill green">Done${pt.score != null ? ` · ${pt.score}` : ''}</span>`
        : `<span class="pill amber">Scheduled · ${esc(fmtDT(pt.scheduled_at))}</span>`;
    const showForm = mode || !pt;
    const m = mode || 'schedule';
    let body = '';
    if (!showForm && pt.status === 'Done') {
      body = `<dl class="facts"><dt>Done on</dt><dd>${esc(fmtDate(pt.done_on))}${pt.teacher_name ? ` · ${esc(pt.teacher_name)}` : ''}</dd>
        ${pt.score != null ? `<dt>Score</dt><dd>${pt.score} / 100</dd>` : ''}<dt>Level reached</dt><dd>${esc(pt.level || '—')}</dd>
        ${pt.notes ? `<dt>Team notes</dt><dd>${esc(pt.notes)}</dd>` : ''}</dl>
        ${pt.card_status ? `<div class="rc-head"><h3>Report card</h3>${pt.card_status === 'approved' ? `<span class="pill green">Shared with the family ✓</span>` : '<span class="pill amber">Waiting for the Manager\'s approval</span>'}</div>
          ${reportCardHtml(pt, d)}
          ${pt.card_status === 'waiting' && pt.shared ? '<p class="small muted">The family still sees the earlier approved version until this one is approved.</p>' : ''}
          ${pt.card_status === 'approved' && pt.approved_by_name ? `<p class="small muted">Approved by ${esc(pt.approved_by_name)}.</p>` : ''}` : ''}
        ${filesHtml(d.files)}
        <div class="row">${pt.card_status === 'waiting' && can('manager') ? '<button class="btn small primary" type="button" data-approve>Approve &amp; share with the family</button>' : ''}<button class="btn small" type="button" data-mode="result">${pt.card_status ? 'Edit' : 'Edit result'}</button></div>`;
    } else if (!showForm) {
      body = `<p class="small">Scheduled for <b>${esc(fmtDT(pt.scheduled_at))}</b> with ${esc(pt.teacher_name || '—')}.</p>
        <div class="row"><button class="btn small primary" type="button" data-mode="result">Add the result</button><button class="btn small" type="button" data-mode="schedule">Change</button></div>`;
    } else {
      const sch = pt && pt.scheduled_at ? pt.scheduled_at : '';
      body = `<div class="seg" role="radiogroup" aria-label="Post-test"><label><input type="radio" name="ptm" value="schedule" ${m === 'schedule' ? 'checked' : ''}><span>Schedule it</span></label><label><input type="radio" name="ptm" value="result" ${m === 'result' ? 'checked' : ''}><span>Already done: add the result</span></label></div>
        <form id="pt-form-${e.id}" novalidate>
        ${m === 'schedule' ? `<div class="grid3">
          <div class="field"><label for="pt-d-${e.id}">Date *</label><input id="pt-d-${e.id}" name="date" type="date" value="${esc(sch.slice(0, 10))}"></div>
          <div class="field"><label for="pt-t-${e.id}">Time (IST) *</label><input id="pt-t-${e.id}" name="time" type="time" value="${esc(sch.slice(11, 16))}"></div>
          <div class="field"><label for="pt-tt-${e.id}">Teacher *</label><select id="pt-tt-${e.id}" name="teacher_id">${teacherOptions(String((pt && pt.teacher_id) || e.teacher_id))}</select></div></div>`
    : `<div class="grid3">
          <div class="field"><label for="pt-dd-${e.id}">Date done *</label><input id="pt-dd-${e.id}" name="done_on" type="date" value="${esc((pt && pt.done_on) || (sch && sch.slice(0, 10) <= todayLocal() ? sch.slice(0, 10) : todayLocal()))}" max="${todayLocal()}"></div>
          <div class="field"><label for="pt-s-${e.id}">Score (out of 100)</label><input id="pt-s-${e.id}" name="score" type="number" min="0" max="100" inputmode="numeric" value="${pt && pt.score != null ? pt.score : ''}"></div>
          <div class="field"><label for="pt-l-${e.id}">Level reached *</label><select id="pt-l-${e.id}" name="level">${options(d.levels, (pt && pt.level) || '', 'Choose…')}</select></div></div>
          <div class="rc-sec">Rate the student · tap the stars <span class="muted">(optional)</span></div>
          <div class="rt">${d.skills.map(([k, l]) => starRow(k, l, pt && pt.ratings ? pt.ratings[k] : null)).join('')}</div>
          <div class="field"><label for="pt-st-${e.id}">Strengths</label><textarea id="pt-st-${e.id}" name="strengths" rows="2" maxlength="2000" placeholder="What ${esc(e.student_name.split(' ')[0])} does well">${esc((pt && pt.strengths) || '')}</textarea></div>
          <div class="field"><label for="pt-wn-${e.id}">Work on next</label><textarea id="pt-wn-${e.id}" name="work_next" rows="2" maxlength="2000" placeholder="One or two things to practise, and how">${esc((pt && pt.work_next) || '')}</textarea></div>
          <div class="field"><label for="pt-ns-${e.id}">Recommended next step</label><select id="pt-ns-${e.id}" name="next_step">${options(d.next_steps, (pt && pt.next_step) || '', 'Choose…')}</select>
            <div class="hint">The report card replaces the separate end-of-course report. The family sees it after the Manager approves.</div></div>
          <div class="field"><label for="pt-n-${e.id}">Notes for the team only</label><textarea id="pt-n-${e.id}" name="notes" rows="2" maxlength="2000" placeholder="Not shown to the family">${esc((pt && pt.notes) || '')}</textarea></div>
          <div class="field"><label for="pt-f-${e.id}">Post-test paper or photo</label><input id="pt-f-${e.id}" type="file" accept="image/*,application/pdf" multiple data-files>
            <div class="hint">PDF, JPG or PNG, up to ${MAX_FILES} files.</div></div>
          <ul class="file-list" data-pending></ul>${filesHtml(d.files, { removable: true })}`}
        <div class="row"><button class="btn primary" type="submit">${m === 'schedule' ? 'Schedule post-test' : 'Save result'}</button>${pt ? '<button class="btn" type="button" data-cancel>Cancel</button>' : ''}</div>
        <p class="err-text small" role="alert" data-err></p></form>`;
    }
    el.innerHTML = `<div class="grad-done"><span class="pill green">Graduated</span> <span class="small">${esc(e.course)} · ${esc(fmtDate(e.graduated_at))}${e.graduated_by_name ? ` · by ${esc(e.graduated_by_name)}` : ''}</span>
        ${can('manager') ? ' <button class="linkish small" type="button" data-ungrad>Undo</button>' : ''}</div>
      <section class="grad-post"><div class="row"><h3>Post-test · ${esc(e.course)}</h3><span class="spacer"></span>${pill}</div>${pre}${body}</section>`;
  }

  async function submit(form) {
    const f = Object.fromEntries(new FormData(form));
    const err = form.querySelector('[data-err]'); err.textContent = '';
    const btn = form.querySelector('[type=submit]'); btn.disabled = true;
    try {
      if (form.querySelector('[name=date]')) {
        if (!f.date || !f.time) throw new Error('Choose the date and time');
        d = await api('PUT', `/api/enrollments/${enrollmentId}/post-test`, { mode: 'schedule', scheduled_at: `${f.date}T${f.time}`, teacher_id: Number(f.teacher_id) });
        toast('Post-test scheduled');
      } else {
        if (!f.level) throw new Error('Choose the level reached');
        const ratings = Object.fromEntries(d.skills.map(([k]) => [k, f['r_' + k] ? Number(f['r_' + k]) : null]).filter(([, v]) => v));
        d = await api('PUT', `/api/enrollments/${enrollmentId}/post-test`, { mode: 'result', done_on: f.done_on, score: f.score, level: f.level, notes: f.notes,
          ratings, strengths: f.strengths, work_next: f.work_next, next_step: f.next_step });
        let failed = 0;
        for (const p of [...pending]) {
          try { await api('POST', `/api/enrollments/${enrollmentId}/post-test/files`, { filename: p.name, mime: p.type, data: await toBase64(p.blob) }); pending.splice(pending.indexOf(p), 1); }
          catch (x) { failed++; toast(`${p.name}: ${x.message}`, 'error'); }
        }
        d = await get(`/api/enrollments/${enrollmentId}/graduation`);
        toast(failed ? 'Result saved; some files did not upload' : d.post_test && d.post_test.card_status === 'waiting' ? 'Saved. The Manager approves the report card before the family sees it.' : 'Post-test result saved');
      }
      mode = null; pending = []; draw(); changed();
    } catch (x) { err.textContent = x.message; btn.disabled = false; }
  }

  el.addEventListener('submit', ev => { ev.preventDefault(); submit(ev.target); });
  el.addEventListener('change', async ev => {
    if (ev.target.name === 'ptm') { mode = ev.target.value; pending = []; draw(); return; }
    if (ev.target.matches('[data-files]')) {
      for (const file of [...ev.target.files]) {
        const type = guessType(file);
        if (!/^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/.test(type)) { toast(`${file.name}: only images or PDF`, 'error'); continue; }
        if (d.files.length + pending.length >= MAX_FILES) { toast(`At most ${MAX_FILES} files`, 'error'); break; }
        const p = await shrinkImage(file, type);
        if (p.blob.size > MAX_FILE_BYTES) { toast(`${file.name} is larger than 4 MB`, 'error'); continue; }
        pending.push(p);
      }
      ev.target.value = '';
      el.querySelector('[data-pending]').innerHTML = pending.map((p, i) => `<li><div>${esc(p.name)}<div class="sz">uploads when you save</div></div><button class="btn small" type="button" data-unpick="${i}">Remove</button></li>`).join('');
    }
  });
  el.addEventListener('click', async ev => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.hasAttribute('data-grad')) {
      b.disabled = true;
      try { d = await api('POST', `/api/enrollments/${enrollmentId}/graduate`, {}); toast(`${d.enrollment.student_name.split(' ')[0]} graduated from ${d.enrollment.course}`); draw(); changed(); }
      catch (x) { toast(x.message, 'error'); b.disabled = false; }
      return;
    }
    if (b.hasAttribute('data-ungrad')) {
      if (!(await confirmBox({ title: 'Undo the graduation?', message: 'The course goes back to Active. The post-test stays.', confirmLabel: 'Undo' }))) return;
      try { d = await api('POST', `/api/enrollments/${enrollmentId}/ungraduate`, { reason: 'Undone from the student profile' }); draw(); changed(); }
      catch (x) { toast(x.message, 'error'); }
      return;
    }
    if (b.dataset.clear) { el.querySelectorAll(`[name="${b.dataset.clear}"]`).forEach(x => { x.checked = false; }); b.remove(); return; }
    if (b.hasAttribute('data-approve')) {
      b.disabled = true;
      try { d = await api('POST', `/api/enrollments/${enrollmentId}/report-card/approve`, {}); toast('Report card approved: the family can see it now'); draw(); changed(); }
      catch (x) { toast(x.message, 'error'); b.disabled = false; }
      return;
    }
    if (b.dataset.mode) { mode = b.dataset.mode; draw(); return; }
    if (b.hasAttribute('data-cancel')) { mode = null; pending = []; draw(); return; }
    if (b.dataset.unpick !== undefined) { pending.splice(Number(b.dataset.unpick), 1); b.closest('li').remove(); return; }
    if (b.dataset.delFile) {
      if (!(await confirmBox({ title: 'Remove this file?', message: 'The uploaded file will be deleted.', confirmLabel: 'Remove', danger: true }))) return;
      try { await api('DELETE', `/api/enrollments/${enrollmentId}/post-test/files/${b.dataset.delFile}`); d = await get(`/api/enrollments/${enrollmentId}/graduation`); draw(); }
      catch (x) { toast(x.message, 'error'); }
    }
  });
  try { await reload(); } catch (x) { el.innerHTML = `<p class="err-text small">${esc(x.message)}</p>`; }
}
