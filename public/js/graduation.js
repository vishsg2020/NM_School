// Graduation and post-test for one course (student profile and the teacher's class page).
// Shows nothing until the course is ready (all classes done, or past the end date).
import { api, get, esc, toast, fmtDate, fmtDT, teacherOptions, options, can, confirmBox, todayLocal } from './core.js';
import { MAX_FILES, MAX_FILE_BYTES, guessType, shrinkImage, toBase64, filesHtml } from './files.js';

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
        ${pt.notes ? `<dt>Notes</dt><dd>${esc(pt.notes)}</dd>` : ''}</dl>
        ${filesHtml(d.files)}
        <div class="row"><button class="btn small" type="button" data-mode="result">Edit result</button></div>`;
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
          <div class="field"><label for="pt-n-${e.id}">Notes</label><textarea id="pt-n-${e.id}" name="notes" rows="2" maxlength="2000">${esc((pt && pt.notes) || '')}</textarea></div>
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
        d = await api('PUT', `/api/enrollments/${enrollmentId}/post-test`, { mode: 'result', done_on: f.done_on, score: f.score, level: f.level, notes: f.notes });
        let failed = 0;
        for (const p of [...pending]) {
          try { await api('POST', `/api/enrollments/${enrollmentId}/post-test/files`, { filename: p.name, mime: p.type, data: await toBase64(p.blob) }); pending.splice(pending.indexOf(p), 1); }
          catch (x) { failed++; toast(`${p.name}: ${x.message}`, 'error'); }
        }
        d = await get(`/api/enrollments/${enrollmentId}/graduation`);
        toast(failed ? 'Result saved; some files did not upload' : 'Post-test result saved');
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
