// Teacher kit.
// Teachers (Me → Teacher kit): the whiteboard, the Academy's Meet background and logo, and learning aids by level;
// "Suggest an aid" goes to the Manager. The Admin can hide the page from teachers.
// Manager and Admin (Teachers → Teacher kit tab): who sees the kit, the background and logo, the aids (add, edit,
// approve or decline suggestions), the onboarding checklist steps and the gap between a teacher's classes.
// Also the onboarding checklist for one teacher (Teachers → Pipeline → Checklist).
import { api, get, esc, html, raw, pill, drawer, onSubmit, toast, confirmBox, isAdmin, fmtStamp, stateBox } from '../core.js';
import { shrinkImage, guessType, toBase64 } from '../files.js';

const chips = (name, all, on) => `<div class="chips" role="group">${all.map(x => `<label class="chip"><input type="checkbox" name="${name}" value="${esc(x)}" ${on.includes(x) ? 'checked' : ''}><span>${esc(x)}</span></label>`).join('')}</div>`;
const levelsText = a => (a.levels.length ? a.levels.join(', ') : 'All levels');
const aidLink = a => (a.url ? a.url : a.has_file ? `/api/kit/aids/${a.id}/file` : '#');
const kindText = a => (a.url ? (/youtu\.?be/.test(a.url) ? 'YouTube' : 'Link') : /pdf/.test(a.file_mime || '') ? 'PDF' : 'Picture');

/** Read a chosen file as { mime, data, name } (pictures are made smaller first). */
async function readFile(file) {
  const type = guessType(file);
  if (type === 'application/pdf') return { mime: type, data: await toBase64(file), name: file.name };
  const s = await shrinkImage(file, type);
  return { mime: s.type, data: await toBase64(s.blob), name: s.name || file.name };
}

/** Add, edit or suggest a learning aid. */
export function aidForm({ aid = null, levels, suggest = false, after }) {
  const a = aid || { title: '', description: '', levels: [], lessons: '', url: '' };
  drawer({
    title: suggest ? 'Suggest a learning aid' : aid ? 'Edit learning aid' : 'Add a learning aid',
    body: html`<form id="aid-form" novalidate>
      ${raw(suggest ? '<p class="small muted">The Manager checks it; once approved it shows in every teacher\'s kit.</p>' : '')}
      <div class="field"><label for="aid-t">Title *</label><input id="aid-t" name="title" maxlength="120" required value="${a.title}" placeholder="e.g. Vowel flashcards"></div>
      <div class="field"><label for="aid-d">What it is</label><input id="aid-d" name="description" maxlength="300" value="${a.description || ''}" placeholder="e.g. Vowels അ–ഔ with pictures"></div>
      <fieldset class="field kit-fs"><legend>Levels <span class="muted small">(none = all levels)</span></legend>${raw(chips('levels', levels, a.levels))}</fieldset>
      <div class="field"><label for="aid-l">Lessons</label><input id="aid-l" name="lessons" maxlength="60" value="${a.lessons || ''}" placeholder="e.g. lessons 1-3"></div>
      <div class="field"><label for="aid-u">Link</label><input id="aid-u" name="url" type="url" maxlength="500" value="${a.url || ''}" placeholder="https://…"><div class="hint">A YouTube, Google Drive or other link. Or upload a file below.</div></div>
      <div class="field"><label for="aid-f">File <span class="muted small">(PDF or picture, up to 4 MB)</span></label><input id="aid-f" type="file" accept="application/pdf,image/jpeg,image/png,image/webp">
        ${raw(aid && aid.has_file ? `<div class="hint">Now: ${esc(aid.file_name || 'a file')}. Choose a new one to replace it.</div>` : '')}</div>
    </form>`,
    foot: `<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="aid-form">${suggest ? 'Send to the Manager' : 'Save'}</button>`,
    onMount: (d, close) => {
      const form = d.querySelector('#aid-form');
      onSubmit(form, async v => {
        const body = { ...v, levels: [...form.querySelectorAll('input[name="levels"]:checked')].map(i => i.value) };
        const f = d.querySelector('#aid-f').files[0];
        if (f) body.file = await readFile(f);
        if (suggest) await api('POST', '/api/kit/aids/suggest', body);
        else if (aid) await api('PUT', `/api/kit/aids/${aid.id}`, body);
        else await api('POST', '/api/kit/aids', body);
        close(); toast(suggest ? 'Sent to the Manager' : 'Saved'); after && after();
      });
    },
  });
}

function aidRows(aids, { manage }) {
  if (!aids.length) return stateBox('empty', 'No learning aids yet', manage ? 'Add worksheets, flashcards, songs and links for each level.' : 'Suggest one: the Manager adds it for everyone.');
  return `<div class="kit-aids">${aids.map(a => `<div class="kit-aid" data-levels="${esc(a.levels.join(','))}">
      <div class="kit-aid-t"><b>${esc(a.title)}</b>${a.status === 'Suggested' ? ` ${pill(manage ? `Suggested by ${a.suggested_by_name || 'a teacher'}` : 'Waiting for the Manager', 'amber').__raw}` : a.status === 'Declined' ? ` ${pill('Not added', 'red').__raw}` : ''}
        <div class="small muted">${esc([a.description, levelsText(a), a.lessons, kindText(a)].filter(Boolean).join(' · '))}${!manage && a.suggested_by_name && a.status === 'Active' ? ` · suggested by ${esc(a.suggested_by_name)}` : ''}</div>
        ${a.status === 'Declined' && a.note ? `<div class="small">“${esc(a.note)}”</div>` : ''}</div>
      <div class="kit-aid-b"><a class="btn small" href="${esc(aidLink(a))}" target="_blank" rel="noopener">Open</a>
        ${manage ? (a.status === 'Suggested' ? `<button class="btn small primary" type="button" data-aid-ok="${a.id}">Approve</button><button class="btn small" type="button" data-aid-no="${a.id}">Decline</button>`
    : `<button class="btn small" type="button" data-aid-edit="${a.id}">Edit</button><button class="btn small" type="button" data-aid-rm="${a.id}">Remove</button>`) : ''}</div></div>`).join('')}</div>`;
}

// ---------- Teachers: Me → Teacher kit ----------
export async function renderKit(page) {
  let d;
  try { d = await get('/api/kit'); } catch (e) {
    page.innerHTML = `<div class="page-head"><div><h1>Teacher kit</h1></div></div>${stateBox('empty', 'The Teacher kit is not open', 'The Academy has switched it off for now.')}`;
    return;
  }
  const v = Date.now();
  let level = '';
  page.innerHTML = html`<div class="page-head"><div><h1>Teacher kit</h1><div class="sub">Everything for a good class: the whiteboard, the Academy look for your video calls, and learning aids for each level.</div></div></div>
    <div class="kit-grid">
      <section class="panel"><h2>Whiteboard</h2><div class="kit-wb" aria-hidden="true">അ ആ ഇ</div>
        <p class="small">Malayalam four-line paper with pen, colours and eraser. It opens in a new tab: in Meet, share that tab (Present → A tab).</p>
        <a class="btn primary" href="/whiteboard" target="_blank" rel="noopener">Open whiteboard</a></section>
      <section class="panel"><h2>Academy logo and Meet background</h2><img class="kit-bg" src="/api/kit/file/background?v=${v}" alt="The Academy's Meet background">
        <p class="small">Please use the background in every class. In Meet: ⋮ → Apply visual effects → + (upload) → choose this picture.</p>
        <div class="row"><a class="btn" href="/api/kit/file/background?download=1" download="Nalla-Malayalam-Meet-background">Meet background</a><a class="btn" href="/api/kit/file/logo?download=1" download="Nalla-Malayalam-logo">Logo</a></div></section>
    </div>
    <section class="panel kit-aids-panel"><div class="row"><h2>Learning aids</h2><span class="spacer"></span><button class="btn small" type="button" id="kit-suggest">Suggest an aid</button></div>
      <p class="small muted">Picked by the Academy for each level. Follow the syllabus: use these for practice and games.</p>
      <div class="kit-lv" role="group" aria-label="Level">${raw([['', 'All'], ...d.levels.map(l => [l, l])].map(([k, l]) => `<button type="button" class="tl-f ${k === level ? 'on' : ''}" data-lv="${esc(k)}">${esc(l)}</button>`).join(''))}</div>
      <div id="kit-list"></div></section>`;
  const list = page.querySelector('#kit-list');
  const draw = () => {
    const shown = d.aids.filter(a => !level || !a.levels.length || a.levels.includes(level));
    list.innerHTML = aidRows(shown, { manage: false });
  };
  draw();
  page.querySelectorAll('[data-lv]').forEach(b => b.addEventListener('click', () => {
    level = b.dataset.lv; page.querySelectorAll('[data-lv]').forEach(x => x.classList.toggle('on', x === b)); draw();
  }));
  page.querySelector('#kit-suggest').addEventListener('click', () => aidForm({ levels: d.levels, suggest: true, after: () => renderKit(page) }));
}

// ---------- Manager and Admin: Teachers → Teacher kit ----------
export async function renderKitAdmin(box, reloadPage) {
  const [d, s] = await Promise.all([get('/api/kit?all=1'), get('/api/settings/teachers')]);
  const admin = isAdmin(); const v = Date.now();
  const suggested = d.aids.filter(a => a.status === 'Suggested');
  box.innerHTML = html`
    <section class="panel"><div class="kit-sw"><label class="switch"><input type="checkbox" id="kit-on" ${s.kit_for_teachers ? 'checked' : ''} ${admin ? '' : 'disabled'}><span></span></label>
      <div><b>Teachers can see the Teacher kit</b><div class="small muted">${admin ? 'Off hides the Teacher kit page from every teacher\'s menu.' : 'Only the Admin can switch this.'}</div></div></div></section>
    <div class="kit-grid">
      <section class="panel"><h2>Meet background and logo</h2>
        <div class="kit-files"><figure><img class="kit-bg" src="/api/kit/file/background?v=${v}" alt="Meet background"><figcaption class="small muted">Meet background (1920×1080)${d.files.background ? ' · your own' : ''}</figcaption></figure>
          <figure><img class="kit-logo" src="/api/kit/file/logo?v=${v}" alt="Logo"><figcaption class="small muted">Logo${d.files.logo ? ' · your own' : ''}</figcaption></figure></div>
        <div class="row"><button class="btn small" type="button" data-kfile="background">Replace background</button><button class="btn small" type="button" data-kfile="logo">Replace logo</button>
          ${raw(d.files.background || d.files.logo ? '<button class="btn small" type="button" data-kreset>Use the built-in ones</button>' : '')}</div>
        <input type="file" id="kit-file" class="hidden" accept="image/jpeg,image/png,image/webp"></section>
      <section class="panel"><h2>Between classes</h2>
        <form id="gap-form" novalidate><div class="field"><label for="gap">Minimum gap between a teacher's classes</label>
          <select id="gap" name="class_gap_min" ${admin ? '' : 'disabled'}>${raw([0, 5, 10, 15, 20, 30].map(n => `<option value="${n}" ${n === s.class_gap_min ? 'selected' : ''}>${n ? `${n} minutes` : 'No gap needed'}</option>`).join(''))}</select>
          <div class="hint">Booking a class closer than this to the teacher's other class shows a warning (it can still be booked).</div></div>
          ${raw(admin ? '<button class="btn small primary" type="submit">Save</button>' : '<p class="small muted">Only the Admin can change this.</p>')}</form></section>
    </div>
    <section class="panel"><div class="row"><h2>Learning aids</h2>${raw(suggested.length ? ` ${pill(`${suggested.length} suggested`, 'amber').__raw}` : '')}<span class="spacer"></span><button class="btn small primary" type="button" id="aid-add">Add an aid</button></div>
      ${raw(aidRows(d.aids, { manage: true }))}</section>
    <section class="panel"><div class="row"><h2>Onboarding checklist</h2><span class="spacer"></span><button class="btn small" type="button" id="steps-edit">Edit the steps</button></div>
      <p class="small">The steps for every new teacher, in Teachers → Pipeline → Checklist. Steps marked <i>automatic</i> tick themselves.</p>
      ${raw(s.groups.map(g => `<div class="kit-grp">${esc(g)}</div><ul class="kit-steps">${s.all_steps.filter(x => x.group === g).map(x => `<li>${esc(x.label)}${x.auto ? ' <span class="small muted">· automatic</span>' : ''}</li>`).join('')}</ul>`).join(''))}</section>`;

  const again = () => renderKitAdmin(box, reloadPage);
  box.querySelector('#kit-on').addEventListener('change', async e => {
    try { await api('PUT', '/api/settings/teachers', { kit_for_teachers: e.target.checked }); toast(e.target.checked ? 'Teachers can see the Teacher kit' : 'Teacher kit hidden from teachers'); }
    catch (err) { e.target.checked = !e.target.checked; toast(err.message, 'error'); }
  });
  const gapForm = box.querySelector('#gap-form');
  if (admin) onSubmit(gapForm, async val => { await api('PUT', '/api/settings/teachers', { class_gap_min: Number(val.class_gap_min) }); toast('Saved'); });
  const picker = box.querySelector('#kit-file'); let kind = '';
  box.addEventListener('click', async e => {
    const kf = e.target.closest('[data-kfile]'); if (kf) { kind = kf.dataset.kfile; picker.value = ''; picker.click(); return; }
    if (e.target.closest('[data-kreset]')) {
      if (!(await confirmBox({ title: 'Use the built-in background and logo?', message: 'Your own pictures are removed.', confirmLabel: 'Use built-in' }))) return;
      await api('PUT', '/api/kit/file/background', { reset: true }); await api('PUT', '/api/kit/file/logo', { reset: true }); again(); return;
    }
    if (e.target.closest('#aid-add')) { aidForm({ levels: d.levels, after: again }); return; }
    const ed = e.target.closest('[data-aid-edit]'); if (ed) { aidForm({ aid: d.aids.find(a => String(a.id) === ed.dataset.aidEdit), levels: d.levels, after: again }); return; }
    const rm = e.target.closest('[data-aid-rm]');
    if (rm && await confirmBox({ title: 'Remove this learning aid?', message: 'Teachers won\'t see it any more.', confirmLabel: 'Remove' })) {
      try { await api('PUT', `/api/kit/aids/${rm.dataset.aidRm}`, { status: 'Archived' }); toast('Removed'); again(); } catch (err) { toast(err.message, 'error'); } return;
    }
    const ok = e.target.closest('[data-aid-ok]');
    if (ok) { try { await api('PUT', `/api/kit/aids/${ok.dataset.aidOk}`, { status: 'Active' }); toast('Added to the Teacher kit'); again(); } catch (err) { toast(err.message, 'error'); } return; }
    const no = e.target.closest('[data-aid-no]');
    if (no) {
      drawer({ title: 'Decline this suggestion', body: '<form id="dec-form" novalidate><div class="field"><label for="dec-n">Note to the teacher *</label><input id="dec-n" name="note" maxlength="300" required placeholder="e.g. We already have vowel cards in the kit"></div></form>',
        foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="dec-form">Decline</button>',
        onMount: (dd, close) => onSubmit(dd.querySelector('#dec-form'), async val => { await api('PUT', `/api/kit/aids/${no.dataset.aidNo}`, { status: 'Declined', note: val.note }); close(); toast('Declined; the teacher has been told'); again(); }) });
      return;
    }
    if (e.target.closest('#steps-edit')) stepsForm(s, again);
  });
  picker.addEventListener('change', async () => {
    const f = picker.files[0]; if (!f || !kind) return;
    try { await api('PUT', `/api/kit/file/${kind}`, await readFile(f)); toast('Saved'); again(); } catch (err) { toast(err.message, 'error'); }
  });
}

/** Edit the onboarding steps (the automatic ones stay). */
function stepsForm(s, after) {
  const rows = s.steps.map(x => ({ ...x }));
  drawer({
    title: 'Onboarding checklist steps',
    body: '<form id="st-form" novalidate><p class="small muted">Automatic steps (registration, ID proof, setup check) always stay.</p><div id="st-rows"></div><button class="btn small" type="button" id="st-add">Add a step</button></form>',
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="st-form">Save</button>',
    onMount: (d, close) => {
      const box = d.querySelector('#st-rows');
      const draw = () => {
        box.innerHTML = rows.map((x, i) => `<div class="st-row"><select data-g="${i}" aria-label="Group">${s.groups.map(g => `<option ${g === x.group ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>
          <input data-l="${i}" maxlength="120" value="${esc(x.label)}" aria-label="Step"><button class="btn small" type="button" data-rm="${i}" aria-label="Remove step">✕</button></div>`).join('');
      };
      draw();
      box.addEventListener('input', e => { const i = e.target.dataset.l; if (i !== undefined) rows[i].label = e.target.value; });
      box.addEventListener('change', e => { const i = e.target.dataset.g; if (i !== undefined) rows[i].group = e.target.value; });
      box.addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b) { rows.splice(Number(b.dataset.rm), 1); draw(); } });
      d.querySelector('#st-add').addEventListener('click', () => { rows.push({ group: s.groups[0], label: '' }); draw(); box.querySelector(`[data-l="${rows.length - 1}"]`).focus(); });
      onSubmit(d.querySelector('#st-form'), async () => {
        await api('PUT', '/api/settings/teachers', { steps: rows.filter(x => x.label.trim()) }); close(); toast('Steps saved'); after && after();
      });
    },
  });
}

/** The checklist for one teacher (Teachers → Pipeline → Checklist). */
export async function onboardingDrawer(teacherId, after) {
  let c = await get(`/api/teachers/${teacherId}/onboarding`);
  const body = () => {
    const groups = [...new Set(c.steps.map(x => x.group))];
    return `<div class="onb-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${c.total}" aria-valuenow="${c.done}"><i data-w="${Math.round((c.done / c.total) * 100)}"></i></div>
      <p class="small muted">${c.done} of ${c.total} done. Ticks are saved with who and when.</p>
      ${groups.map(g => `<div class="kit-grp">${esc(g)}</div><ul class="onb">${c.steps.filter(x => x.group === g).map(x => `<li>
        <label class="onb-row"><input type="checkbox" ${x.done ? 'checked' : ''} ${x.auto ? 'disabled' : ''} data-step="${esc(x.id)}">
        <span>${esc(x.label)}<span class="small muted onb-by">${x.auto ? `automatic${x.done && x.done_at ? ` · ${esc(fmtStamp(x.done_at))}` : ''}` : x.done ? `ticked${x.done_by ? ` by ${esc(x.done_by)}` : ''}${x.done_at ? `, ${esc(fmtStamp(x.done_at))}` : ''}` : ''}</span></span></label></li>`).join('')}</ul>`).join('')}`;
  };
  drawer({
    title: `Onboarding · ${c.name}`,
    body: `<div id="onb-box">${body()}</div>`,
    foot: '<button class="btn" type="button" data-close>Close</button>',
    onMount: d => {
      const box = d.querySelector('#onb-box');
      const sizes = () => box.querySelectorAll('[data-w]').forEach(x => { x.style.width = `${Math.max(2, Number(x.dataset.w))}%`; });
      sizes();
      box.addEventListener('change', async e => {
        const cb = e.target.closest('[data-step]'); if (!cb) return;
        try { c = await api('PUT', `/api/teachers/${teacherId}/onboarding/${cb.dataset.step}`, { done: cb.checked }); box.innerHTML = body(); sizes(); after && after(); }
        catch (err) { cb.checked = !cb.checked; toast(err.message, 'error'); }
      });
    },
  });
}
