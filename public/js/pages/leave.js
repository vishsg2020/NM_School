// Leave & holidays (round 2): teacher leave with family choice links, academy holidays, NM Office sync.
import { state, api, get, esc, html, raw, options, drawer, onSubmit, toast, setQuery, stateBox, copyText, fmtTime, fmtDate, fmtStamp, todayLocal, addDays, teacherOptions, confirmBox, pill } from '../core.js';
import { familyLabel } from '../tz.js';

const TABS = [['leave', 'Teacher leave'], ['holidays', 'Holidays'], ['office', 'NM Office']];
const PARTS = [['full', 'Whole day'], ['first_half', 'First half (before 1 PM)'], ['second_half', 'Second half (from 1 PM)']];
// Half days: NM Office sends the split time with each leave (usually 13:00).
const clock = hm => { const [h, m] = (hm || '13:00').split(':').map(Number); return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`; };
export const partText = l => (l.day_part === 'first_half' ? `first half (before ${clock(l.half_split)})` : l.day_part === 'second_half' ? `second half (from ${clock(l.half_split)})` : '');
const range = (a, b) => (a === b ? fmtDate(a) : `${fmtDate(a)} – ${fmtDate(b)}`);
const at12 = at => `${fmtDate(at.slice(0, 10))}, ${fmtTime(at.slice(11, 16))}`;
const ANSWER = { substitute: ['Substitute ✓', 'green'], move: ['Move ✓', 'blue'], cancel: ['Cancelled', 'grey'] };

export async function render(page, { query }) {
  const tab = TABS.some(t => t[0] === query.tab) ? query.tab : 'leave';
  page.innerHTML = html`<div class="page-head"><div><h1>Leave &amp; holidays</h1>
      <div class="sub">Teacher leave (families choose a substitute or to move their classes), academy holidays, and the NM Office feed.</div></div></div>
    <nav class="tabs" aria-label="Leave and holidays">${raw(TABS.map(([k, l]) => `<a class="tab ${k === tab && !query.case ? 'on' : ''}" href="#/leave?tab=${k}">${esc(l)}</a>`).join(''))}</nav>
    <div id="lv-body">${raw(stateBox('loading'))}</div>`;
  const body = page.querySelector('#lv-body');
  const reload = () => render(page, { query });
  if (query.case) return renderCase(body, query.case, reload);
  if (tab === 'holidays') return renderHolidays(body, reload);
  if (tab === 'office') return renderOffice(body);
  return renderLeave(body, query, reload);
}

// ---------- Teacher leave ----------
async function renderLeave(body, query, reload) {
  const d = await get('/api/leave');
  const cases = d.cases;
  body.innerHTML = `<div class="row lv-bar"><p class="muted">${d.office ? 'Leave comes from <b>NM Office</b>. New approved leave that hits classes shows here automatically.' : 'Add a teacher\'s leave here. Each family gets a link to choose.'}</p>
      <span class="spacer"></span>${d.office ? '' : '<button class="btn primary" type="button" id="add-leave">Add leave</button>'}</div>
    ${cases.length ? `<div class="table-wrap"><table class="responsive"><thead><tr><th>Teacher</th><th>Dates</th><th>Families</th><th>Status</th><th></th></tr></thead><tbody>
      ${cases.map(k => `<tr><td data-label="Teacher"><b>${esc(k.teacher_name)}</b>${k.source === 'nm_office' ? '<span class="sub">From NM Office</span>' : ''}</td>
        <td data-label="Dates">${esc(range(k.date_from, k.date_to))}${k.day_part !== 'full' ? `<span class="sub">${esc(partText(k))}</span>` : ''}</td>
        <td data-label="Families">${k.total ? `${k.total - k.waiting} of ${k.total} answered` : '<span class="muted">No classes affected</span>'}</td>
        <td data-label="Status">${k.status === 'changed' ? '<span class="pill amber">Changed in NM Office</span>' : k.status === 'cancelled' ? '<span class="pill">Cancelled</span>' : k.waiting ? `<span class="pill amber">${k.waiting} waiting</span>` : '<span class="pill green">Done</span>'}</td>
        <td class="cell-actions"><a class="btn small" href="#/leave?case=${k.id}">Open</a></td></tr>`).join('')}</tbody></table></div>`
    : stateBox('empty', 'No leave recorded', d.office ? ' Leave added in NM Office appears here.' : ' Use Add leave when a teacher will be away.')}
    ${d.leave.filter(l => l.status === 'pending' || l.kind === 'unavailable').length ? `<h2 class="top-gap">Pending leave and unavailable days</h2><ul class="plain">${d.leave.filter(l => l.status === 'pending' || l.kind === 'unavailable').map(l => `<li>${esc(l.teacher_name)} · ${esc(range(l.date_from, l.date_to))} · ${l.kind === 'unavailable' ? 'unavailable' : 'pending approval'}</li>`).join('')}</ul><p class="small muted">Booking warns about these; families are only asked once leave is approved.</p>` : ''}`;
  body.querySelector('#add-leave')?.addEventListener('click', () => leaveForm(query.add));
  if (query.add && !d.office) leaveForm(query.add);
}

export function leaveForm(teacherId = '') {
  drawer({
    title: 'Add leave',
    wide: true,
    body: html`<form id="lf" novalidate>
      <div class="grid2">
        <div class="field"><label for="lf-t">Teacher *</label><select id="lf-t" name="teacher_id">${raw(teacherOptions(teacherId || ''))}</select></div>
        <div class="field"><label for="lf-part">Time</label><select id="lf-part" name="day_part">${raw(options(PARTS, 'full'))}</select></div>
      </div>
      <div class="grid2">
        <div class="field"><label for="lf-from">From *</label><input id="lf-from" name="date_from" type="date" min="${todayLocal()}"></div>
        <div class="field"><label for="lf-to">To</label><input id="lf-to" name="date_to" type="date" min="${todayLocal()}"><div class="hint">Leave empty for one day.</div></div>
      </div>
      <div class="field"><label for="lf-r">Reason (optional, not shown to families)</label><input id="lf-r" name="reason" maxlength="300"></div>
      <div class="field"><label for="lf-def">If a family hasn't answered 3 hours before their first affected class</label>
        <select id="lf-def" name="default_action">${raw(options([['substitute', 'Use the substitute (or move, if no one is free)'], ['move', 'Move the classes to the end of the course']], 'substitute'))}</select></div>
      <div id="lf-prev" aria-live="polite"></div>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="lf">Save leave and make links</button>',
    onMount: (d, close) => {
      const form = d.querySelector('#lf'); const prev = d.querySelector('#lf-prev');
      let seq = 0;
      const preview = async () => {
        const v = Object.fromEntries(new FormData(form));
        if (!v.teacher_id || !v.date_from) { prev.innerHTML = ''; return; }
        const my = ++seq; prev.innerHTML = stateBox('loading');
        try {
          const list = await api('POST', '/api/leave/preview', { ...v, date_to: v.date_to || v.date_from });
          if (my !== seq) return;
          const subs = list.filter(c => c.substitute).length;
          prev.innerHTML = `<div class="kpis lv-kpis"><div class="kpi"><b>${list.length}</b><span>families / groups affected</span></div><div class="kpi"><b>${subs}</b><span>substitute found</span></div><div class="kpi"><b>${list.length - subs}</b><span>no one free (move only)</span></div></div>
            ${list.length ? `<div class="table-wrap"><table><thead><tr><th>Student</th><th>Classes</th><th>Substitute offered</th></tr></thead><tbody>${list.map(c => `<tr><td>${esc(c.label)}${c.is_group ? '<span class="sub">Group: you decide</span>' : ''}</td><td>${c.sessions.length} · from ${esc(at12(c.first_at))}</td><td>${c.substitute ? esc(c.substitute.name) : '<span class="muted">No one free</span>'}</td></tr>`).join('')}</tbody></table></div>`
            : '<p class="muted">No classes during this leave. It will still show on the calendar and in Free class times.</p>'}`;
        } catch (e) { if (my === seq) prev.innerHTML = `<div class="notice error">${esc(e.message)}</div>`; }
      };
      form.addEventListener('change', preview);
      preview();
      onSubmit(form, async v => {
        if (!v.teacher_id) throw Object.assign(new Error('Choose the teacher'), { data: { field: 'Teacher *' } });
        if (!v.date_from) throw Object.assign(new Error('Choose the first day'), { data: { field: 'From *' } });
        const r = await api('POST', '/api/leave', { ...v, date_to: v.date_to || v.date_from });
        close(); toast(r.choices ? 'Leave saved. Send each family their link.' : 'Leave saved');
        location.hash = `#/leave?case=${r.case_id}`;
      });
    },
  });
}

function familyMessage(k, ch) {
  const n = ch.sessions.length;
  return `Dear parent, ${ch.first_name || ch.label.split(' ')[0]}'s teacher ${k.teacher_name} is on leave ${range(k.date_from, k.date_to)} (${n} class${n === 1 ? '' : 'es'}).\n`
    + (ch.substitute_name ? `Please choose: a class with another teacher, or move ${n === 1 ? 'the class' : 'these classes'} to after the course ends.\n`
      : `No other teacher is free then, so ${n === 1 ? 'the class moves' : 'these classes move'} to after the course ends. Please confirm here:\n`)
    + `${location.origin}/c/${ch.token}\nUse the last 4 digits of your phone number as the PIN.\n– Nalla Malayalam Language Academy`;
}

async function renderCase(body, id, reload) {
  const k = await get('/api/leave-cases/' + id);
  setQuery({ case: id });
  const asked = k.choices.filter(c => !c.is_group);
  const n = s => k.choices.filter(c => c.answer === s).length;
  const waiting = k.choices.filter(c => !c.answer);
  body.innerHTML = `<p><a href="#/leave">‹ All leave</a></p>
    <section class="panel"><div class="row"><h2>Leave: ${esc(k.teacher_name)} · ${esc(range(k.date_from, k.date_to))}${k.day_part !== 'full' ? ' · ' + esc(partText(k)) : ''}</h2><span class="spacer"></span>
      ${k.source === 'nm_office' ? '<span class="pill">From NM Office</span>' : ''} ${k.status === 'cancelled' ? '<span class="pill">Cancelled</span>' : ''}</div>
      ${k.status === 'changed' ? `<div class="notice warn" role="alert"><b>${esc(k.change_note)}.</b> Classes already handled stay as they are. <button class="btn small" type="button" id="recheck">Check the classes again</button></div>` : ''}
      <div class="kpis lv-kpis"><div class="kpi"><b>${asked.length}</b><span>families asked</span></div><div class="kpi"><b>${n('substitute')}</b><span>substitute</span></div><div class="kpi"><b>${n('move')}</b><span>moved</span></div><div class="kpi"><b>${waiting.length}</b><span>waiting</span></div></div>
      ${k.choices.length ? `<div class="table-wrap"><table class="responsive"><thead><tr><th>Student</th><th>Classes</th><th>Substitute offered</th><th>Answer</th><th></th></tr></thead><tbody>
        ${k.choices.map(c => `<tr data-ch="${c.id}"><td data-label="Student"><b>${esc(c.label)}</b><span class="sub">${c.is_group ? 'Group: the Manager decides' : esc([c.course, c.class_mode].filter(Boolean).join(' '))}</span></td>
          <td data-label="Classes">${c.sessions.length} · ${c.sessions.map(s => esc(at12(s))).slice(0, 3).join('<br>')}${c.sessions.length > 3 ? '<br>…' : ''}${c.family_tz && c.sessions[0] && familyLabel(c.sessions[0], c.family_tz) ? `<span class="sub">${esc(familyLabel(c.sessions[0], c.family_tz))} for the family</span>` : ''}</td>
          <td data-label="Substitute">${c.answer ? esc(c.substitute_name || '—') : `<select data-sub="${c.id}" aria-label="Substitute for ${esc(c.label)}"><option value="">${c.substitute_name ? esc(c.substitute_name) : 'No one free'}</option></select>`}</td>
          <td data-label="Answer">${c.answer ? `${pill(ANSWER[c.answer][0], ANSWER[c.answer][1]).__raw}<span class="sub">${esc({ family: 'by the family', manager: 'by the Manager', default: 'no answer: default' }[c.answered_by])} · ${esc(fmtStamp(c.answered_at))}</span>${c.result_note ? `<span class="sub">${esc(c.result_note)}</span>` : ''}`
            : k.status === 'cancelled' ? '<span class="muted">Not needed</span>' : `<span class="pill amber">${c.locked ? 'Locked (wrong PINs)' : 'Waiting'}</span>`}</td>
          <td class="cell-actions">${!c.answer && k.status !== 'cancelled' ? `${c.token ? `<button class="btn small" type="button" data-copy="${c.id}">Copy message</button>` : ''}
            ${c.locked ? `<button class="btn small" type="button" data-unlock="${c.id}">Unlock link</button>` : ''}
            <select data-decide="${c.id}" aria-label="Decide for ${esc(c.label)}"><option value="">${c.is_group ? 'Decide…' : 'Answer for them…'}</option>${c.substitute_id ? '<option value="substitute">Substitute</option>' : ''}<option value="move">Move to end of course</option><option value="cancel">Cancel, no make-up</option></select>` : ''}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">No classes are affected by this leave.</p>'}
      ${waiting.length && k.status !== 'cancelled' ? `<div class="field top-gap"><label for="lv-def">If a family hasn't answered ${k.lead_minutes / 60} hours before their first affected class</label>
        <select id="lv-def">${options([['substitute', 'Use the substitute (or move, if no one is free)'], ['move', 'Move the classes to the end of the course']], k.default_action)}</select></div>` : ''}
      <div class="row top-gap">${asked.some(c => !c.answer && c.token) && k.status !== 'cancelled' ? '<button class="btn primary" type="button" id="copy-all">Copy all messages</button>' : ''}
        ${k.source === 'school' && k.leave_id && k.status !== 'cancelled' ? '<button class="btn" type="button" id="cancel-leave">Cancel the leave</button>' : ''}</div>
    </section>`;
  const byId = Object.fromEntries(k.choices.map(c => [c.id, c]));
  body.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', () => copyText(familyMessage(k, byId[b.dataset.copy]), 'Message copied')));
  body.querySelector('#copy-all')?.addEventListener('click', () => copyText(asked.filter(c => !c.answer && c.token).map(c => `— ${c.label} —\n${familyMessage(k, c)}`).join('\n\n'), 'All messages copied'));
  body.querySelectorAll('[data-unlock]').forEach(b => b.addEventListener('click', async () => { await api('POST', `/api/leave-choices/${b.dataset.unlock}/unlock`, {}); toast('Link unlocked'); reload(); }));
  body.querySelector('#recheck')?.addEventListener('click', async () => { const r = await api('POST', `/api/leave-cases/${k.id}/recheck`, {}); toast(r.added ? `${r.added} more famil${r.added === 1 ? 'y' : 'ies'} to ask` : 'Checked'); reload(); });
  body.querySelector('#lv-def')?.addEventListener('change', async ev => { await api('PATCH', `/api/leave-cases/${k.id}`, { default_action: ev.target.value }); toast('Saved'); });
  body.querySelector('#cancel-leave')?.addEventListener('click', async () => {
    if (!(await confirmBox({ title: 'Cancel this leave?', message: 'Families who haven\'t answered will no longer be asked (their link says classes go ahead). Answers already given stay.', confirmLabel: 'Cancel the leave', danger: true }))) return;
    await api('DELETE', `/api/leave/${k.leave_id}`, {}); toast('Leave cancelled'); reload();
  });
  // Substitute lists load on focus (the free teachers for that choice's classes).
  body.querySelectorAll('[data-sub]').forEach(sel => {
    let loaded = false;
    sel.addEventListener('focus', async () => {
      if (loaded) return; loaded = true;
      const subs = await get(`/api/leave-choices/${sel.dataset.sub}/substitutes`);
      const cur = byId[sel.dataset.sub].substitute_id;
      sel.innerHTML = '<option value="">No substitute (move only)</option>' + subs.map(t => `<option value="${t.id}" ${t.id === cur ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
    });
    sel.addEventListener('change', async () => { await api('PATCH', `/api/leave-choices/${sel.dataset.sub}`, { substitute_id: sel.value || null }); toast('Substitute changed'); reload(); });
  });
  body.querySelectorAll('[data-decide]').forEach(sel => sel.addEventListener('change', async () => {
    const answer = sel.value; if (!answer) return;
    const c = byId[sel.dataset.decide];
    const label = { substitute: `Use ${c.substitute_name} for these classes`, move: 'Move these classes to the end of the course', cancel: 'Cancel these classes without make-up' }[answer];
    if (!(await confirmBox({ title: c.label, message: `${label}? This can't be undone from here.`, confirmLabel: 'Apply' }))) { sel.value = ''; return; }
    const r = await api('POST', `/api/leave-choices/${c.id}/decide`, { answer });
    toast(r.note || 'Done'); reload();
  }));
}

// ---------- Holidays ----------
async function renderHolidays(body, reload) {
  const d = await get('/api/holidays');
  const decided = h => (h.decision === 'closed' ? `<span class="pill">${h.handling === 'move' ? 'Closed · classes moved' : 'Closed · no make-up'}</span><span class="sub">${h.handled} class${h.handled === 1 ? '' : 'es'}</span>`
    : h.decision === 'open' ? '<span class="pill green">Classes run as usual</span>' : '<span class="pill amber">Decide</span>');
  body.innerHTML = `<div class="row lv-bar"><p class="muted">${d.office ? 'Holidays come from <b>NM Office</b>. For each one, choose whether classes close.' : 'Closed days: classes that day move to the end of each course (or are cancelled). Scheduling skips them.'}</p>
      <span class="spacer"></span>${d.office ? '' : '<button class="btn primary" type="button" id="add-hol">Add holiday</button>'}</div>
    ${d.holidays.length ? `<div class="table-wrap"><table class="responsive"><thead><tr><th>Date</th><th>Holiday</th><th>Classes</th><th></th></tr></thead><tbody>
      ${d.holidays.map(h => `<tr><td data-label="Date"><b>${esc(fmtDate(h.date))}</b></td><td data-label="Holiday">${esc(h.name)}${h.from_office ? '<span class="sub">From NM Office</span>' : ''}</td>
        <td data-label="Classes">${decided(h)}${!h.decision || h.decision === 'open' ? `<span class="sub">${h.scheduled} booked that day</span>` : ''}</td>
        <td class="cell-actions">${h.date >= todayLocal() && h.decision !== 'closed' ? `<button class="btn small primary" type="button" data-close-day="${h.date}">Close classes</button>` : ''}
          ${h.date >= todayLocal() && !h.decision ? `<button class="btn small" type="button" data-open-day="${h.date}">Classes run as usual</button>` : ''}
          ${h.from_school ? `<button class="btn small" type="button" data-remove="${h.date}">Remove</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
    : stateBox('empty', 'No holidays yet', d.office ? ' Holidays added in NM Office appear here.' : ' Add the days the academy is closed.')}`;
  body.querySelector('#add-hol')?.addEventListener('click', () => holidayForm(null, reload));
  body.querySelectorAll('[data-close-day]').forEach(b => b.addEventListener('click', () => holidayForm(d.holidays.find(h => h.date === b.dataset.closeDay), reload)));
  body.querySelectorAll('[data-open-day]').forEach(b => b.addEventListener('click', async () => { await api('POST', `/api/holidays/${b.dataset.openDay}/decide`, { decision: 'open' }); toast('Classes run as usual that day'); reload(); }));
  body.querySelectorAll('[data-remove]').forEach(b => b.addEventListener('click', async () => {
    if (!(await confirmBox({ title: `Remove the holiday on ${fmtDate(b.dataset.remove)}?`, message: 'Classes already moved stay where they are. Book that day again if you need it.', confirmLabel: 'Remove' }))) return;
    await api('DELETE', `/api/holidays/${b.dataset.remove}`, {}); toast('Holiday removed'); reload();
  }));
}

function holidayForm(existing, reload) {
  drawer({
    title: existing ? `Close classes: ${existing.name}` : 'Add holiday',
    body: html`<form id="hf" novalidate>
      ${raw(existing ? `<p><b>${esc(fmtDate(existing.date))}</b> · ${esc(existing.name)}</p>` : `<div class="grid2">
        <div class="field"><label for="hf-from">From *</label><input id="hf-from" name="date_from" type="date" min="${todayLocal()}"></div>
        <div class="field"><label for="hf-to">To (optional)</label><input id="hf-to" name="date_to" type="date" min="${todayLocal()}"></div></div>
        <div class="field"><label for="hf-name">Name *</label><input id="hf-name" name="name" maxlength="120" placeholder="e.g. Christmas"></div>`)}
      <div id="hf-prev" aria-live="polite"></div>
      <fieldset><legend>Classes that day</legend>
        <label class="lv-opt"><input type="radio" name="handling" value="move" checked><span><b>Move them to the end of each course</b> (recommended)<span class="muted">Each student gets the class back after their last class; end dates move by one class day.</span></span></label>
        <label class="lv-opt"><input type="radio" name="handling" value="cancel"><span><b>Cancel, no make-up</b><span class="muted">Classes are cancelled and the package is one class shorter. End dates don't change.</span></span></label>
      </fieldset>
    </form>`,
    foot: `<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="hf">${existing ? 'Close classes' : 'Save holiday'}</button>`,
    onMount: (d, close) => {
      const form = d.querySelector('#hf'); const prev = d.querySelector('#hf-prev');
      const preview = async () => {
        const from = existing ? existing.date : form.date_from.value; const to = existing ? existing.date : (form.date_to.value || from);
        if (!from) { prev.innerHTML = ''; return; }
        try {
          const list = await api('POST', '/api/holidays/preview', { date_from: from, date_to: to });
          const sum = k => list.reduce((n, x) => n + x[k], 0);
          prev.innerHTML = `<div class="kpis lv-kpis"><div class="kpi"><b>${sum('classes')}</b><span>classes booked</span></div><div class="kpi"><b>${sum('students')}</b><span>students</span></div><div class="kpi"><b>${sum('teachers')}</b><span>teachers</span></div></div>`;
        } catch { prev.innerHTML = ''; }
      };
      form.addEventListener('change', preview); preview();
      onSubmit(form, async v => {
        let r;
        if (existing) r = await api('POST', `/api/holidays/${existing.date}/decide`, { decision: 'closed', handling: v.handling });
        else {
          if (!v.date_from) throw Object.assign(new Error('Choose the date'), { data: { field: 'From *' } });
          if (!v.name.trim()) throw Object.assign(new Error('Give the holiday a name'), { data: { field: 'Name *' } });
          r = await api('POST', '/api/holidays', { ...v, date_to: v.date_to || v.date_from });
        }
        close(); toast(r.classes ? `${r.classes} class${r.classes === 1 ? '' : 'es'} ${v.handling === 'move' ? 'moved to the end of their courses' : 'cancelled'}` : 'Saved'); reload();
      });
    },
  });
}

// ---------- NM Office ----------
async function renderOffice(body) {
  const s = await get('/api/nm-office');
  if (!s.configured) {
    body.innerHTML = `<section class="panel"><h2>NM Office is not connected</h2>
      <p>Leave and holidays are managed here in School. When NM Office is ready, set these in Netlify (Site configuration → Environment variables) and redeploy:</p>
      <ul><li><code>NM_OFFICE_URL</code>: the NM Office address</li><li><code>NM_OFFICE_API_KEY</code> and <code>NM_OFFICE_WEBHOOK_SECRET</code>: from NM Office → Settings → Connections</li></ul>
      <p class="muted">Give NM Office this address for change notices: <code>${esc(location.origin)}/api/hooks/nm-office</code></p></section>`;
    return;
  }
  body.innerHTML = `<section class="panel"><h2>NM Office feed</h2>
    <dl class="facts"><dt>Last synced</dt><dd>${s.synced_at ? esc(fmtStamp(s.synced_at)) : 'Never'}</dd>
      <dt>Last checked</dt><dd>${s.checked_at ? esc(fmtStamp(s.checked_at)) : '—'}</dd>
      <dt>Result</dt><dd>${s.ok === false ? `<span class="danger-text">${esc(s.message)}</span> · the last copy is kept` : esc(s.message || '—')}</dd>
      ${s.last ? `<dt>Last change</dt><dd>${s.last.leave_cases} new leave to handle · ${s.last.changed_cases} changed · ${s.last.holidays_new} new holidays</dd>` : ''}
      <dt>Change notices</dt><dd><code>${esc(location.origin)}/api/hooks/nm-office</code></dd></dl>
    <button class="btn primary" type="button" id="sync-now">Sync now</button>
    ${s.unmatched.length ? `<h3 class="top-gap">Teachers in NM Office not found here (by email)</h3><ul>${s.unmatched.map(u => `<li>${esc(u.name)} · ${esc(u.email)}</li>`).join('')}</ul>
      <p class="small muted">Their leave is ignored. Add the same email to the teacher in Teachers → Edit.</p>` : ''}</section>`;
  body.querySelector('#sync-now').addEventListener('click', async ev => {
    ev.target.disabled = true; ev.target.textContent = 'Syncing…';
    const r = await api('POST', '/api/nm-office/sync', {}).catch(e => ({ ok: false, message: e.message }));
    toast(r.ok ? 'Synced' : r.message, r.ok ? '' : 'error'); renderOffice(body);
  });
}
