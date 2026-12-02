import { api, get, esc, html, raw, pill, table, drawer, onSubmit, options, toast, fmtTime, WEEKDAYS, confirmBox, ApiError, canEdit } from '../core.js';
import { shrinkImage, guessType, toBase64 } from '../files.js';

// The teacher's last setup check (camera, microphone, sound, internet, light): once a day, before the first Start class.
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
function setupCell(t) {
  if (!t.setup_day) return '<span class="muted">Never</span>';
  const days = Math.round((Date.parse(istToday()) - Date.parse(t.setup_day)) / 864e5);
  const when = days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : `${days} days ago`;
  const tone = { pass: 'green', tips: 'amber', fail: 'red', skipped: 'amber' }[t.setup_result];
  const label = { pass: '✓ Ready', tips: 'Ready, with tips', fail: 'Problem', skipped: 'Skipped' }[t.setup_result];
  return `${pill(label, tone).__raw}<span class="sub">${when}${t.setup_result === 'skipped' && t.setup_reason ? ` · ${esc(t.setup_reason)}` : ''}</span>`;
}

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

const CHECKED = ['Not checked yet', 'Interview done', 'Demo class done'];
const checkedPill = c => `<span class="pill ${c === 'Demo class done' ? 'green' : c === 'Interview done' ? 'amber' : ''}">${esc(c || 'Not checked yet')}</span>`;

export async function render(page, { query = {} } = {}) {
  const all = await get('/api/teachers');
  const tab = ['pipeline', 'inactive'].includes(query.tab) ? query.tab : 'teaching';
  const groups = { teaching: all.filter(t => t.active), pipeline: all.filter(t => !t.active && t.pipeline), inactive: all.filter(t => !t.active && !t.pipeline) };
  const rows = groups[tab];
  page.innerHTML = `<div class="page-head"><div><h1>Teachers</h1>
    <div class="sub">Working hours say when a teacher is on duty. Availability slots are the windows open for booking. Monthly capacity is the planning limit for teaching sessions.</div></div>
    <div class="actions"><button class="btn primary" type="button" id="add-t">Add teacher</button></div></div>
    <div class="tabs" role="tablist">${[['teaching', 'Teaching'], ['pipeline', 'Pipeline'], ['inactive', 'Inactive']].map(([k, l]) =>
      `<a role="tab" class="tab ${k === tab ? 'on' : ''}" aria-selected="${k === tab}" href="#/teachers${k === 'teaching' ? '' : '?tab=' + k}">${l} (${groups[k].length})</a>`).join('')}</div>
    ${tab === 'pipeline' ? '<p class="notice info">Freelance teachers who are checked and ready but have no students yet. They don\'t show in Free class times or the class planner, and can\'t sign in, until you press <b>Start teaching</b>.</p>'
    : `<div class="notice info">Capacity is counted as teaching sessions per month (a 3:1 group with three students is one session). This definition still needs product confirmation, so going over capacity shows a warning and does not block scheduling.</div>`}
    <div id="t-list"></div>`;
  if (tab === 'pipeline') {
    page.querySelector('#t-list').innerHTML = table([
      { label: 'Teacher', cell: t => `<strong>${esc(t.name)}</strong><span class="sub">${t.phone ? esc(t.phone) + ' · ' : ''}${esc(t.employment_type)}</span>` },
      { label: 'Formats & levels', cell: t => [t.supports_1to1 && '1:1', t.supports_3to1 && '3:1 / 10:1'].filter(Boolean).join(', ') + `<span class="sub">${esc(t.levels ? t.levels.split(',').join(', ') : 'All levels')}</span>` },
      { label: 'Can teach', cell: t => (t.can_teach ? esc(t.can_teach) : t.hours.length ? summarize(t.hours) : '<span class="muted">Not set</span>') },
      { label: 'Checked', cell: t => checkedPill(t.checked) },
      { label: 'Notes', cell: t => esc(t.notes || '') },
      { label: 'Actions', cls: 'cell-actions', cell: t => `<button class="btn small" type="button" data-edit="${t.id}">Edit</button> <button class="btn small primary" type="button" data-start="${t.id}">Start teaching</button>` },
    ], rows, { empty: 'Nobody in the pipeline', emptyHint: ' Add teacher → Pipeline, for freelance teachers you can call on when needed.' });
  } else page.querySelector('#t-list').innerHTML = table([
    { label: 'Teacher', cell: t => `<strong>${esc(t.name)}</strong><span class="sub">${esc(t.employment_type)}${t.phone ? ' · ' + esc(t.phone) : ''}</span>` },
    { label: 'Formats', cell: t => [t.supports_1to1 && '1:1', t.supports_3to1 && '3:1 / 10:1'].filter(Boolean).join(', ') + `<span class="sub">${esc(t.levels ? t.levels.split(',').join(', ') : 'All levels')}</span>` },
    { label: 'Working hours', cell: t => summarize(t.hours) },
    { label: 'Availability slots', cell: t => summarize(t.slots) },
    { label: 'This month', cell: t => `${t.sessions_this_month} sessions${t.monthly_capacity != null ? ` of ${t.monthly_capacity}` : ''}<span class="sub">${t.active_enrollments} active students</span>` },
    { label: 'Login', cell: t => (t.login_email ? esc(t.login_email) : '<span class="muted">No login</span>') },
    { label: 'Setup check', cell: setupCell },
    ...(rows.some(t => t.late_starts !== undefined) ? [{ label: 'Late starts', cell: t => (t.late_starts
      ? `${pill(`${t.late_starts} this month`, t.late_starts >= 3 ? 'red' : 'amber').__raw}<span class="sub">about ${t.late_avg_min} min late on average</span>` : '<span class="muted">None this month</span>') }] : []),
    { label: 'Status', cell: t => pill(t.active ? 'Active' : 'Inactive').__raw },
    { label: 'Actions', cls: 'cell-actions', cell: t => `<button class="btn small" type="button" data-edit="${t.id}">Edit</button>${t.active && canEdit('leave') ? ` <a class="btn small" href="#/leave?add=${t.id}">Add leave</a>` : ''}` },
  ], rows, { empty: 'No teachers yet', emptyHint: ' Add teachers before assigning pre-tests or classes.' });
  const reload = () => { window.dispatchEvent(new Event('nm:changed')); render(page, { query }); };
  page.querySelector('#add-t').addEventListener('click', () => teacherForm(null, reload, tab === 'pipeline' ? 'pipeline' : 'teaching'));
  page.querySelector('#t-list').addEventListener('click', async e => {
    const st = e.target.closest('[data-start]');
    if (st) {
      const t = rows.find(x => String(x.id) === st.dataset.start);
      const ok = await confirmBox({ title: `Start teaching: ${t.name}?`, message: `${esc(t.name)} moves to Teaching and shows in Free class times, the class planner and teacher lists. Create a login on the Users page if they need to sign in.`, confirmLabel: 'Start teaching' });
      if (!ok) return;
      await api('POST', `/api/teachers/${t.id}/start`, {}); toast(`${t.name} is now teaching`); reload(); return;
    }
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
      <fieldset><legend>Working hours</legend><div id="hours">${raw((t?.hours || []).map(h => windowRow(h, false)).join(''))}</div>
        <div class="row"><button class="btn small" type="button" data-add="hours">Add hours</button><button class="btn small" type="button" id="std-week">Fill Mon–Sat, 9 AM–3 PM</button></div><div class="field"></div></fieldset>
      <fieldset><legend>Availability slots</legend><p class="small muted">Must sit inside working hours. Leave empty to allow any time within working hours.</p>
        <div id="slots">${raw((t?.slots || []).map(s => windowRow(s, true)).join(''))}</div>
        <button class="btn small" type="button" data-add="slots">Add slot</button><div class="field"></div></fieldset>
      <fieldset><legend>Shown to parents (student page)</legend>
        <div class="ident">
          <div><label class="avatar" for="t-photo" id="t-avatar">${raw(t?.has_photo ? `<img src="/api/teachers/${t.id}/photo?v=${Date.now()}" alt="Teacher photo">` : '<span>Photo<br>(optional)</span>')}</label>
            <input id="t-photo" class="sr-only" type="file" accept="image/*"><div class="small muted center">Tap to change</div></div>
          <div class="field"><label for="t-about">About (optional)</label><textarea id="t-about" name="about" maxlength="400" placeholder="e.g. 8 years teaching Malayalam to children abroad.">${t?.about}</textarea><div class="hint">One or two friendly sentences. Parents see this with the photo.</div></div>
        </div>
      </fieldset>
      <div class="field"><label for="t-notes">Notes</label><textarea id="t-notes" name="notes">${t?.notes}</textarea></div>
      ${raw(editing && !pipe ? `<fieldset><legend>Status</legend><label class="check"><input type="checkbox" name="active" ${t.active ? 'checked' : ''}> Active (can be assigned work and sign in)</label><div class="field"></div></fieldset>` : '')}
      ${raw(editing && !t.login_email ? '<p class="small muted">To let this teacher sign in, create a login on the Users page.</p>' : '')}
    </form>`,
    foot: `<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="t-form">${editing ? 'Save teacher' : 'Add teacher'}</button>`,
    onMount: (d, close) => {
      const form = d.querySelector('#t-form');
      form.addEventListener('click', e => {
        const add = e.target.closest('[data-add]');
        if (add) d.querySelector('#' + add.dataset.add).insertAdjacentHTML('beforeend', windowRow({}, add.dataset.add === 'slots'));
        if (e.target.closest('[data-remove]')) e.target.closest('.windows-row').remove();
      });
      d.querySelector('#std-week').addEventListener('click', () => {
        d.querySelector('#hours').innerHTML = [1, 2, 3, 4, 5, 6].map(w => windowRow({ weekday: w, start_time: '09:00', end_time: '15:00' }, false)).join('');
      });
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
        const body = { ...v, levels, hours: collect('#hours'), slots: collect('#slots') };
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
