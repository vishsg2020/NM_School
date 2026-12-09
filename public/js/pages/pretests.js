// Student Onboarding: the queue, the candidate page (journey, next step, delete) and the pre-test result form.
import { state, api, get, esc, html, raw, pill, fmtDT, fmtStamp, fmtTime, table, drawer, onSubmit, options, opt, teacherOptions, setQuery, can, toast, go, stateBox, copyText, todayLocal, fmtDate, confirmBox, linkedFilters, wireLinked, clearLinked, isAdmin } from '../core.js';
import { mountDevicePanel } from '../device-panel.js';
import { openAdmission } from './admissions.js';
import { familyAfter, shortName } from '../tz.js';
import { wantPanel, wireWantPanel } from '../suggest.js';
import { openShare, canShare } from '../share.js';
import { PROCESS, processPill, dueText, attentionCard, wireSteps, whatsappPanel, wireWhatsapp, doneLine, leftText, callAgainLine, outcomeMenu, wireOutcomes, isPast, whenText, reminderMessage, waHref } from '../onboarding.js';
import { STATUSES, CONFIRM, candidateForm, wireMeetButtons, meetPanel, ADULT_AGE } from './candidate-form.js';
import { MAX_FILES, MAX_FILE_BYTES, kb, guessType, shrinkImage, toBase64, filesHtml } from '../files.js';
import { historyList } from '../history.js';
import { starRow } from '../graduation.js';

const SORTS = [['soonest', 'Date: soonest first'], ['newest', 'Newest added'], ['name', 'Name A–Z'], ['status', 'Status']];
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
  const both = () => { loadAttention(); load(); };
  if (att) {
    wireSteps(att, both); loadAttention();
    att.addEventListener('click', async e => { const b = e.target.closest('[data-edit]'); if (b) candidateForm(await get('/api/candidates/' + b.dataset.edit), both); });
  }
  wireSteps(list, both);
  wireOutcomes(list, b => lastRows.find(x => String(x.id) === b.closest('[data-row]')?.dataset.row), both);
  list.addEventListener('click', async e => {
    const cp = e.target.closest('[data-copy-row]');
    if (cp) { const row = lastRows.find(x => String(x.id) === cp.dataset.copyRow); if (row) copyText(row.meet_link, 'Meeting link copied'); return; }
    const b = e.target.closest('[data-edit]');
    if (b) { const c = await get('/api/candidates/' + b.dataset.edit); candidateForm(c, load); }
    const su = e.target.closest('[data-setup]');
    if (su) { const c = await get('/api/candidates/' + su.dataset.setup); setupAdmission(c); }
    const dr = e.target.closest('[data-del-row]');
    if (dr) { dr.closest('details').open = false; const row = lastRows.find(x => String(x.id) === dr.dataset.delRow); if (row) deleteForm(row, () => { loadAttention && loadAttention(); load(); }); }
  });
  await load();
  if (query.new && can('manager', 'sales')) candidateForm(null, load);
}

function renderTable(rows, filtered, { assign = false } = {}) {
  const isTeacher = can('teacher');
  return table([
    { label: 'Student', cell: r => `<a href="#/candidate/${r.id}">${esc(r.student_name)}</a><span class="sub">${esc([r.lead_id, r.parent_name, r.age ? `age ${r.age}` : ''].filter(Boolean).join(' · '))}</span>`
      + (isTeacher ? '' : `<span class="sub">${processPill(r)}</span>`) },
    { label: 'Date', cell: r => `<span>${esc(dueText(r))}</span>` + (r.onboarding === 'demo' ? `<span class="sub">${pill(r.time_confirmation).__raw}</span>` : '')
      + (r.urgency && r.urgency.level !== 'green' ? `<span class="sub urg-text-${r.urgency.level}">${esc(leftText(r.urgency.minutes_left) || r.urgency.reason)}</span>` : '') },
    { label: 'Teacher', cell: r => (r.onboarding !== 'demo' ? '<span class="muted">—</span>' : r.teacher_name ? esc(r.teacher_name) + (r.teacher_active ? '' : ' <span class="muted">(inactive)</span>') : pill('Unassigned', 'amber').__raw) },
    { label: 'Status', cell: r => pill(r.status).__raw + (r.admission_status ? `<span class="sub">Result: ${esc(r.admission_status)}</span>` : '')
      + (callAgainLine(r) ? `<span class="sub">${callAgainLine(r)}</span>` : '') },
    ...(isTeacher ? [] : [{ label: 'Sales rep', cell: r => esc(r.sales_rep_name) }]),
    { label: 'Actions', cls: 'cell-actions', cell: r => `<div class="rowcta" data-row="${r.id}">` + (isTeacher
      ? `<a class="btn small ${r.result_id ? '' : 'primary'}" href="#/candidate/${r.id}">${r.result_id ? 'View result' : 'Record result'}</a>`
      : rowButtons(r, assign)
        + ` <details class="rowmenu"><summary class="btn small" aria-label="More for ${esc(r.student_name)}">⋯</summary><div class="rowmenu-list"><button type="button" data-edit="${r.id}">Edit</button>`
        + (r.meet_link ? `<button type="button" data-copy-row="${r.id}">Copy Meet link</button>` : '')
        + (canDelete(r) ? `<button type="button" class="danger-text" data-del-row="${r.id}">Delete candidate</button>` : '') + '</div></details>') + '</div>' },
  ], rows, filtered
    ? { empty: 'No candidates match these filters', emptyHint: ' Try clearing a filter.' }
    : { empty: isTeacher ? 'No demos assigned to you yet' : 'No candidates yet', emptyHint: isTeacher ? '' : ' Add the first candidate to start the list.' });
}

/** The row's buttons change with the stage: one main button, then Open. */
function rowButtons(r, assign) {
  const mgr = can('manager'); const open = `<a class="btn small" href="#/candidate/${r.id}">Open</a>`;
  const P = (label, attrs) => `<button class="btn small primary" type="button" ${attrs}>${label}</button> `;
  if (r.status === 'Cancelled') return open;
  if (Number(r.enrollment_count)) return r.student_id && mgr ? `<a class="btn small" href="#/student/${r.student_id}">Open student</a>` : open;
  if (r.onboarding === 'group') return `${outcomeMenu('webinar', 'After the webinar', { primary: true, small: true })} ${open}`;
  if (r.onboarding === 'direct') return (mgr ? P('Set up admission', `data-setup="${r.id}"`) : '') + `${outcomeMenu('notready', 'Not ready yet', { small: true })} ${open}`;
  if (r.admission_status === 'Confirmed') return (mgr ? P('Set up admission', `data-setup="${r.id}"`) : '') + `${outcomeMenu('notready', 'Not ready yet', { small: true })} ${open}`;
  if (r.admission_status === 'Follow-up') return `${outcomeMenu('notready', 'Not ready yet', { small: true })} ${open}`;
  if (r.admission_status) return open;
  if (!r.pretest_at) return P('Add the demo time', `data-edit="${r.id}"`) + `${outcomeMenu('before', 'Other', { small: true })} ${open}`;
  if (!r.pretest_teacher_id) return (mgr ? P(assign ? 'Assign teacher' : 'Book the demo', `data-edit="${r.id}"`) : '') + `${outcomeMenu('before', 'Other', { small: true })} ${open}`;
  if (!isPast(r.pretest_at)) return `<a class="btn small primary" target="_blank" rel="noopener" href="${esc(waHref(r, reminderMessage(r)))}">Send reminder</a> ${open}`;
  return `<a class="btn small primary" href="#/candidate/${r.id}">Did it happen?</a> ${outcomeMenu('missed', "Didn't happen", { small: true })}`;
}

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
  const staff = can('manager', 'sales');
  const share = canShare() ? '<button class="btn" type="button" data-share>Share fees / stories</button>' : '';
  const when = at => `${fmtDT(at)} IST${familyAfter(at, c.family_tz)}`;
  const menu = (kind, label, o) => (staff ? outcomeMenu(kind, label, o) : '');
  const call = callAgainLine(c) ? `<div>${callAgainLine(c)}</div>` : '';
  if (c.status === 'Cancelled') return { title: 'Cancelled', text: (c.outcome === 'not_interested' && c.outcome_reason ? `Not interested: ${esc(c.outcome_reason)}${c.outcome_note ? ' · ' + esc(c.outcome_note) : ''}. ` : 'Not joining. ') + 'Edit → untick Cancelled to reopen.', buttons: '' };
  if (j.at === 5) return { title: 'Classes booked ✓', text: 'The admission is done and the classes are on the calendar.', buttons: c.student_id ? `<a class="btn primary" href="#/student/${c.student_id}">Open student</a>` : '' };
  if (j.at === 3) {
    const text = c.onboarding === 'direct' ? `Direct admission: no demo. ${c.target_at ? `First class ${esc(whenText(c.target_at))}; it` : 'The first class'} is the evaluation.` : `Demo: ${esc(r.recommended_course)} recommended${r.teacher_name ? ' by ' + esc(r.teacher_name) : ''}.`;
    const not = menu('notready', 'Not ready yet');
    return canSetup ? { title: 'Set up admission', text: text + ' One form: course, teacher, days and time, fee and first payment.' + call, buttons: '<button class="btn primary" type="button" id="setup">Set up admission</button>' + not + share }
      : { title: 'Ready for admission', text: text + ' The Manager sets up the admission.' + call, buttons: not + share };
  }
  if (c.onboarding === 'group') {
    return { title: `Group demo webinar${c.target_at ? ` · tell the family by ${fmtDate(c.target_at)}` : ''}`, text: 'A webinar: no result. When the family asks for classes, move them on with one tap.' + call,
      buttons: share + menu('webinar', 'After the webinar', { primary: true }) };
  }
  if (r && r.admission_status === 'Follow-up') {
    return { title: 'Not ready yet', text: `Demo: ${esc(r.recommended_course)} recommended.${r.objection ? ' ' + esc(r.objection) + '.' : ''}` + call,
      buttons: (staff ? '<button class="btn primary" type="button" data-oc-ready>Family is ready: go to admission</button>' : '') + menu('notready', 'Not ready yet') + share };
  }
  if (r && r.admission_status === 'Not Interested') return { title: 'Not interested', text: esc(r.objection || 'The family decided not to join.'), buttons: '' };
  if (!c.pretest_at) return { title: 'Set the demo time', text: 'Agree a time with the family, then add it.' + call, buttons: staff ? '<button class="btn primary" type="button" data-edit-c>Add the demo time</button>' + menu('before', 'Other') + share : '' };
  if (!c.pretest_teacher_id) {
    return isMgr ? { title: `Book the demo: ${when(c.pretest_at)}`, text: 'Finding a free teacher…', buttons: '', suggest: true }
      : { title: `Demo ${when(c.pretest_at)}`, text: 'Waiting for the Manager to book a demo teacher.' + call, buttons: menu('before', 'Other') + share };
  }
  if (!r) {
    const mine = can('teacher') && c.pretest_teacher_id === state.me.teacher_id;
    if (!isPast(c.pretest_at)) {
      // Booked with a teacher at a time = arranged (one step). The result form opens after the demo time.
      const remind = staff ? `<a class="btn" target="_blank" rel="noopener" href="${esc(waHref(c, reminderMessage(c)))}">Send reminder to family</a>` : '';
      return { title: `Demo with ${esc(c.teacher_name)} · ${when(c.pretest_at)}`,
        text: `Arranged ✓ (teacher${c.meet_link ? ' and Meet link' : ''} booked) · ${mine ? 'record the result after the demo' : 'the result form opens after the demo time'}`,
        buttons: remind + (staff ? '<button class="btn" type="button" data-edit-c>Change time or teacher</button>' : '') };
    }
    return { title: `Did the demo happen? · ${when(c.pretest_at)}`, text: esc(c.teacher_name) + call,
      buttons: (mine || isMgr ? '<button class="btn primary" type="button" data-go-result>Record the result</button>' : `<span class="small muted">Waiting for ${esc(c.teacher_name)}'s result</span>`)
        + menu('missed', "Demo didn't happen") };
  }
  return { title: 'Waiting for the demo result', text: '', buttons: share };
}

/** A panel that folds (WhatsApp group, Google Meet, history). */
const fold = (section, note = '') => section.replace(/^<section class="panel"([^>]*)><h2>(.*?)<\/h2>/, (_, attrs, h) => `<details class="panel fold"${attrs}><summary><h2>${h}</h2>${note ? `<span class="small muted">${esc(note)}</span>` : ''}</summary>`).replace(/<\/section>\s*$/, '</details>');

const PRE_SKILLS = [['speaking', 'Speaking'], ['listening', 'Listening'], ['reading', 'Reading'], ['writing', 'Writing'], ['vocabulary', 'Vocabulary']];
const DELETE_REASONS = ['Added twice by mistake', 'Wrong number', 'Test entry', 'Not a real enquiry'];
function canDelete(c) {
  if (Number(c.enrollment_count)) return false;
  if (['admin', 'manager'].includes(state.me.access_role)) return true;
  return can('sales') && c.sales_rep_id === state.me.id && !c.result_id;
}
function deleteForm(c, after) {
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
      close(); toast(`${c.student_name} (${c.lead_id}) deleted`); window.dispatchEvent(new Event('nm:changed'));
      if (after) after(); else go('/pretests');
    }),
  });
}

/** Admin: delete an admitted test entry with everything made for it (only before any money or completed class). */
export async function deleteEverythingForm(c) {
  let w; try { w = await get(`/api/candidates/${c.candidate_id || c.id}/everything`); } catch (e) { toast(e.message, 'error'); return; }
  const first = String(c.student_name).split(' ')[0];
  const parts = [w.enrollment_ids.length ? `the admission${w.enrollment_ids.length > 1 ? 's' : ''}` : '', `${w.classes} class${w.classes === 1 ? '' : 'es'}`,
    `${w.payments} payment${w.payments === 1 ? '' : 's'} (₹0 received)`, 'the family login link and any feedback'].filter(Boolean);
  drawer({
    title: `Delete ${first} completely?`,
    body: w.allowed ? html`<form id="delall-form" novalidate>
      <p>${first} is admitted. Deleting removes <b>everything</b>: ${parts.join(', ')}. This can't be undone.</p>
      <p class="small muted">Only for a test entry or an admission made by mistake. The deletion stays in the change log.</p>
      <div class="field"><label for="da-r">Reason *</label><input id="da-r" name="reason" maxlength="300" list="del-rs" required autocomplete="off">
        <datalist id="del-rs">${raw(DELETE_REASONS.map(x => `<option value="${esc(x)}">`).join(''))}</datalist></div>
      <div class="field"><label for="da-c">Type <b>${w.confirm_text}</b> to confirm</label><input id="da-c" name="confirm" autocomplete="off" required></div></form>`
      : html`<p>${first} can't be deleted: ${w.completed ? `${w.completed} class${w.completed === 1 ? ' is' : 'es are'} completed` : 'money has been received'}.</p>
        <p class="small muted">Use <b>Remove student</b> on the student page instead: future classes are cancelled and fees and history are kept.</p>`,
    foot: w.allowed ? '<button class="btn" type="button" data-close>Cancel</button><button class="btn danger" type="submit" form="delall-form">Delete everything</button>' : '<button class="btn" type="button" data-close>Close</button>',
    onMount: (d, close) => {
      const f = d.querySelector('#delall-form'); if (!f) return;
      onSubmit(f, async v => {
        if (!String(v.reason || '').trim()) throw Object.assign(new Error('Reason is required'), { data: { field: 'Reason *' } });
        if (String(v.confirm || '').trim().toUpperCase() !== w.confirm_text) throw new Error(`Type ${w.confirm_text} to confirm`);
        await api('DELETE', `/api/candidates/${c.candidate_id || c.id}/everything`, v);
        close(); toast(`${c.student_name} deleted with everything`); window.dispatchEvent(new Event('nm:changed')); go('/pretests');
      });
    },
  });
}

/** Set up admission with what is already known: the first class date, the demo teacher, the recommended course. */
export function setupAdmission(c) {
  const r = c.result;
  openAdmission({ student_id: c.onboarding === 'direct' ? null : c.student_id, student_code: c.student_code, candidate_id: c.id, student_name: c.student_name, lead_id: c.lead_id,
    sales_rep_name: c.sales_rep_name, recommended_course: r ? r.recommended_course : (c.recommended_course || ''), recommended_by: r ? r.teacher_name : '', address: c.address,
    pref_days: c.pref_days, pref_time: c.pref_time, wanted_mode: c.wanted_mode, family_tz: c.family_tz, plan_format: c.plan_format, plan_teacher_id: c.plan_teacher_id,
    plan_days: c.plan_days, plan_time: c.plan_time, phone: c.phone, parent_name: c.parent_name,
    first_date: c.onboarding === 'direct' && c.target_at ? c.target_at.slice(0, 10) : '', demo_teacher_id: r ? r.teacher_id : c.pretest_teacher_id },
  saved => { window.dispatchEvent(new Event('nm:changed')); go('/student/' + (saved?.student_id || c.student_id)); });
}

export async function renderCandidate(page, { id }) {
  const c = await get('/api/candidates/' + id);
  const isMgr = can('manager');
  const r = c.result;
  const canEditResult = (isMgr || (can('teacher') && c.pretest_teacher_id === state.me.teacher_id)) && (!r || !r.reviewed_at || isMgr);
  const canSetup = isMgr && !Number(c.enrollment_count) && c.status !== 'Cancelled' && ((r && r.admission_status === 'Confirmed' && c.student_id) || (c.onboarding === 'direct' && c.status === 'Direct Admission'));
  const nx = nextStep(c, { isMgr, canSetup });
  const del = canDelete(c);
  page.innerHTML = html`
    <div class="page-head"><div><h1>${c.student_name}</h1>
      <div class="sub">${c.lead_id} · ${raw(pill(c.status).__raw)} · ${raw(processPill(c))}${c.location ? ' · ' + c.location : ''}</div></div>
      <div class="actions">
        ${raw(can('manager', 'sales') ? '<button class="btn" type="button" id="edit">Edit</button>' : '')}
        ${raw(c.student_id && can('manager') && Number(c.enrollment_count) ? `<a class="btn" href="#/student/${c.student_id}">Student profile</a>` : '')}
        ${raw(del ? '<button class="btn danger" type="button" id="del-cand">Delete candidate</button>' : '')}
        ${raw(!del && Number(c.enrollment_count) && isAdmin() ? '<button class="btn danger" type="button" id="del-all">Delete test entry…</button>' : '')}
      </div></div>
    ${raw(journeyHtml(c))}
    <section class="next-step" id="next"><div><div class="small muted">Next step</div><b>${raw(nx.title)}</b>
      <div class="small" id="nx-text">${raw(nx.text)}</div>
      ${raw(c.urgency && c.urgency.level !== 'green' && !Number(c.enrollment_count) ? `<div class="urg urg-${c.urgency.level} top-gap"><b>${esc(leftText(c.urgency.minutes_left) || 'Needs action')}</b> · ${esc(c.urgency.reason)}${c.alerted_at ? ' · Admin and Manager were alerted' : ''}</div>` : '')}
      ${raw(doneLine(c) ? `<div class="small muted top-gap">${doneLine(c)}</div>` : '')}</div>
      <div class="row nx-acts" id="nx-acts">${raw(nx.buttons)}</div></section>
    <div class="cols-3">
      <div class="stack">
        <section class="panel" id="result-panel"></section>
        <div id="dvc-panel"></div>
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
        ${raw(c.onboarding === 'demo' ? `<dt>Demo</dt><dd>${c.pretest_at ? esc(fmtDT(c.pretest_at) + ' IST' + familyAfter(c.pretest_at, c.family_tz)) + ' ' + pill(c.time_confirmation).__raw : 'Not set'}</dd>
          <dt>Demo teacher</dt><dd>${esc(c.teacher_name || 'Not booked yet')}</dd>`
          : c.onboarding === 'direct' ? `<dt>First class</dt><dd>${esc(whenText(c.target_at) || 'Not set')}</dd>` : `<dt>Tell the family by</dt><dd>${esc(whenText(c.target_at) || 'Not set')}</dd>`)}
        <dt>Notes</dt><dd>${c.notes || '—'}</dd>
      </dl>
      </section>
    </div>`;
  const reload = () => renderCandidate(page, { id });
  mountDevicePanel(page.querySelector('#dvc-panel'), c.id, { canSend: can('manager', 'sales') && c.status !== 'Cancelled' });
  wireMeetButtons(page, c); wireWhatsapp(page, c, reload); wireSteps(page, reload);
  wireOutcomes(page, () => c, () => reload());
  page.querySelector('[data-oc-ready]')?.addEventListener('click', async ev => {
    ev.target.disabled = true;
    try { await api('POST', `/api/candidates/${c.id}/outcome`, { kind: 'ready' }); toast('Ready for admission · the Manager is told'); window.dispatchEvent(new Event('nm:changed')); reload(); }
    catch (e) { toast(e.message, 'error'); ev.target.disabled = false; }
  });
  page.querySelectorAll('[data-share]').forEach(b => b.addEventListener('click', () => openShare({ phone: c.phone, name: c.parent_name || c.student_name })));
  page.querySelectorAll('[data-edit-c]').forEach(b => b.addEventListener('click', () => candidateForm(c, reload)));
  page.querySelector('[data-go-result]')?.addEventListener('click', () => { const p = page.querySelector('#result-panel'); p.scrollIntoView({ behavior: 'smooth', block: 'start' }); p.querySelector('input, select, textarea')?.focus({ preventScroll: true }); });
  page.querySelector('#del-cand')?.addEventListener('click', () => deleteForm(c));
  page.querySelector('#del-all')?.addEventListener('click', () => deleteEverythingForm(c));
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
  page.querySelector('#setup')?.addEventListener('click', () => setupAdmission(c));

  const panel = page.querySelector('#result-panel');
  const showForm = () => resultForm(panel, c, reload);
  if (!r && c.onboarding !== 'demo') { panel.remove(); return; }
  if (!r) {
    // The result form opens after the demo time (the Next step says what to do before that).
    if (!c.pretest_teacher_id || !isPast(c.pretest_at)) { panel.remove(); return; }
    if (canEditResult) showForm();
    else panel.innerHTML = `<h2>Demo result</h2>${stateBox('empty', 'Not recorded yet', ` ${c.teacher_name} will record the assessment after the demo.`)}`;
    return;
  }
  panel.innerHTML = html`<div class="row"><h2>Demo result</h2><span class="spacer"></span>
      ${raw(r.reviewed_at ? pill('Reviewed', 'green').__raw : '')}</div>
    <dl class="facts">
      <dt>Recommended course</dt><dd><strong>${r.recommended_course}</strong></dd>
      <dt>Family</dt><dd>${raw(pill(r.admission_status === 'Follow-up' ? 'Not ready yet' : r.admission_status, r.admission_status === 'Follow-up' ? 'amber' : undefined).__raw)}</dd>
      <dt>Assessment</dt><dd>${r.assessment}</dd>
      ${raw(r.objection ? `<dt>Why (not joining yet)</dt><dd>${esc(r.objection)}</dd>` : '')}
      ${raw(r.admission_status === 'Follow-up' && r.followup_date ? `<dt>Call again</dt><dd><strong>${esc(fmtFollowup(r))}</strong>${r.followup_note ? `<div class="small">${esc(r.followup_note)}</div>` : ''}</dd>` : '')}
      <dt>Note for the Manager</dt><dd>${r.recommendation || '—'}</dd>
      ${raw(r.notes ? `<dt>Notes</dt><dd>${esc(r.notes)}</dd>` : '')}
      <dt>Recorded</dt><dd>${r.teacher_name} · ${fmtStamp(r.submitted_at)}</dd>
      ${raw(r.reviewed_at ? `<dt>Reviewed</dt><dd>${esc(r.reviewed_by_name)} · ${esc(fmtStamp(r.reviewed_at))}</dd>` : '')}
    </dl>
    <div id="result-files"></div>
    <div class="row">
      ${raw(canEditResult ? '<button class="btn" type="button" id="edit-result">Edit result</button>' : '')}
      ${raw(isMgr ? `<button class="linkbtn small muted" type="button" id="review">${r.reviewed_at ? 'Mark as not reviewed' : 'Mark as reviewed (optional)'}</button>` : '')}
    </div>`;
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

export const fmtFollowup = r => `${fmtDate(r.followup_date)}${r.followup_time ? ', ' + fmtTime(r.followup_time) : ''}${r.followup_channel ? ' via ' + r.followup_channel : ''}`;

async function resultForm(panel, c, after) {
  const r = c.result || {};
  let preRatings = {}; try { preRatings = r.ratings ? (typeof r.ratings === 'string' ? JSON.parse(r.ratings) : r.ratings) : {}; } catch { preRatings = {}; }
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
      <details class="rt-opt" ${r.ratings ? 'open' : ''}><summary class="small"><b>Rate the starting level</b> <span class="muted">(optional · shows progress on the report card after the post-test)</span></summary>
        <div class="rt">${raw(PRE_SKILLS.map(([k, l]) => starRow(k, l, preRatings[k] || null)).join(''))}</div></details>
      <div class="grid2">
        <div class="field"><label for="r-adm">The family *</label><select id="r-adm" name="admission_status" required>${raw(options([['Confirmed', 'Confirmed: wants to join'], ['Follow-up', 'Not ready yet'], ['Not Interested', 'Not interested']], r.admission_status, 'Select'))}</select>
          <div class="hint">Confirmed: the Manager sets up the admission next.</div></div>
        <div class="field"><label for="r-obj">Why (if not joining yet)</label><input id="r-obj" name="objection" maxlength="2000" value="${r.objection}" placeholder="e.g. timing, fee"></div>
      </div>
      <fieldset id="fu-box" class="hidden"><legend>Not ready yet</legend>
        <div class="grid2">
          <div class="field"><label for="r-fud">Call again on *</label><input id="r-fud" name="followup_date" type="date" value="${r.followup_date}"></div>
          <div class="field"><label for="r-fut">Time (IST)</label><input id="r-fut" name="followup_time" type="time" value="${r.followup_time}"></div>
        </div>
        <p class="small muted">The sales rep gets a reminder on that date, the same as every "Call again".</p>
      </fieldset>
      <div class="field"><label for="r-rec">Note for the Manager</label><textarea id="r-rec" name="recommendation" rows="2" maxlength="2000" placeholder="e.g. suits 1:1, three times a week">${r.recommendation}</textarea></div>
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
    const clr = ev.target.closest('[data-clear]');
    if (clr) { panel.querySelectorAll(`[name="${clr.dataset.clear}"]`).forEach(x => { x.checked = false; }); clr.remove(); return; }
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
    if (v.admission_status === 'Follow-up' && !v.followup_date) throw Object.assign(new Error('Choose the date to call again'), { data: { field: 'Call again on *' } });
    const ratings = Object.fromEntries(PRE_SKILLS.map(([k]) => [k, v['r_' + k] ? Number(v['r_' + k]) : null]).filter(([, x]) => x));
    for (const [k] of PRE_SKILLS) delete v['r_' + k];
    // Notes and the follow-up channel are no longer asked; an older result keeps what it had.
    await api('PUT', `/api/candidates/${c.id}/result`, { ...v, ratings, notes: r.notes || '', followup_channel: r.followup_channel || null, followup_note: r.followup_note || '' });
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
