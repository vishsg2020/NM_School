import { isAdmin, canEdit, api, get, esc, html, raw, pill, inr, fmtDate, fmtDT, fmtTime, table, can, setQuery, options, stateBox, todayLocal, drawer, onSubmit, toast, starsText, feedbackUrl, copyText, fmtStamp, linkedFilters, wireLinked, clearLinked, confirmBox, addDays, state, canView } from '../core.js';
import { renderClassPage } from './class-page.js';
import { paymentForm, feePlanForm, enrollmentForm, openAdmission, paymentLinkForm, sendReminder } from './admissions.js';
import { feeChangeForm } from '../fee-change.js';
import { scheduleForm } from './classes.js';
import { historyList } from '../history.js';
import { shrinkImage, guessType, toBase64 } from '../files.js';
import { familyLabel } from '../tz.js';
import { calledForm } from './today.js';
import { mountGraduation } from '../graduation.js';
import { feeLabel } from '../shared.js';
import { openWaRound } from '../wa-round.js';
import { waNumber } from '../share.js';
import { devicePanel } from '../device-panel.js';
import { wellWisherForm } from './well-wishers.js';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const slotText = e => (e.slot_days ? `${e.slot_days.split(',').map(d => DAYS[d]).join(', ')} at ${fmtTime(e.slot_time)} IST` : '—');

/** The open payment link under a pending fee: amount, valid till, the link, and Send on WhatsApp / Copy / Change. */
function linkRow(e, p) {
  if (!p || !p.link || p.status !== 'Pending') return '';
  const l = p.link;
  return `<tr class="pl-row"><td colspan="6"><div class="pl-box"><div class="pl-txt"><b>${l.mode === 'test' ? 'Test link' : 'Link ready'}</b> · ${esc(inr(l.amount))} · valid till ${esc(fmtDate(l.expires_at))} · <a href="${esc(l.short_url)}" target="_blank" rel="noopener">${esc(l.short_url.replace(/^https?:\/\//, ''))}</a>
    <div class="small muted">Made${l.created_by_name ? ` by ${esc(l.created_by_name)}` : ' from the family page'}, ${esc(fmtStamp(l.created_at))}</div></div>
    <div class="pl-btns"><button class="btn small primary" type="button" data-plwa="${p.id}">Send on WhatsApp</button><button class="btn small" type="button" data-plcopy="${esc(l.short_url)}">Copy</button><button class="btn small" type="button" data-plink="${p.id}">Change</button></div></div></td></tr>`;
}

export async function renderList(page, { query }) {
  let savedSort = null; try { savedSort = localStorage.getItem('nm.students.sort'); } catch { /* private mode */ }
  const f = { q: query.q || '', status: query.status || 'active', admitted: query.admitted || '', sort: query.sort || savedSort || 'newest' };
  const linked = linkedFilters(query, can('manager') ? ['admitted_from', 'admitted_to', 'teacher', 'sales_rep', 'format'] : []);
  page.innerHTML = html`<div class="page-head"><div><h1>Students</h1>
    <div class="sub">${can('teacher') ? 'Students you teach.' : 'Every child with a Confirmed pre-test.'}</div></div></div>
    <form class="filters" id="sf" role="search" aria-label="Filter students">
      <div class="field grow"><label for="s-q">Search</label><input id="s-q" name="q" type="search" value="${f.q}" placeholder="Student, parent, Lead ID, Student ID"></div>
      ${raw(can('manager') ? `<div class="field"><label for="s-st">Enrollment</label><select id="s-st" name="status">${options([['active', 'Active enrollment'], ['graduated', 'Graduated'], ['all', 'All'], ['finishing', 'Finishing soon (3 or fewer classes left)'], ['renewed', 'Renewed'], ['enrolled', 'Admitted (any enrollment)'], ['awaiting', 'Awaiting admission setup'], ['unregistered', 'Family not registered'], ['flagged', '⚑ Flagged'], ['risk', 'At risk of leaving'], ['events', 'Wants event news'], ['archived', 'Removed (archived)']], f.status)}</select></div>`
    : `<div class="field"><label for="s-st">Show</label><select id="s-st" name="status">${options([['active', 'Active'], ['graduated', 'Graduated'], ['all', 'All']], f.status)}</select></div>`)}
      <div class="field"><label for="s-sort">Sort by</label><select id="s-sort" name="sort">${raw(options([['newest', 'Newest admission first'], ['oldest', 'Oldest first'], ['name', 'Name A–Z'], ['remaining', 'Fewest classes remaining'], ['end_date', 'End date (soonest)'], ['teacher', 'Teacher']], f.sort))}</select></div>
      <input type="hidden" name="admitted" value="${f.admitted}"><input type="hidden" name="material" value="${query.material || ''}">${raw(linked.hidden)}
      <button class="btn" type="button" id="s-clear">Clear filters</button>
    </form>
    ${raw(linked.note)}
    ${raw(f.admitted ? `<p class="notice info">Showing students admitted in ${esc(f.admitted)}.</p>` : '')}
    ${raw(f.status === 'events' ? '<p class="notice info">Families who asked to hear about Nalla Malayalam Language Academy events and workshops (on their student page after a course). <a class="btn small" href="/api/event-contacts.xlsx">Download list (Excel)</a></p>' : '')}
    ${raw(f.status === 'risk' ? '<p class="notice info">Students with 2 or more signs (missed classes, fee overdue, a low rating, not renewing, paused long), or flagged. A call usually sorts it out. Change the signs in Settings.</p>' : '')}
    ${raw(f.status === 'finishing' ? '<p class="notice info">Active courses with 3 or fewer classes left and no renewal yet. Use <b>Renew</b> to set up the next course before this one ends.</p>' : '')}
    <div class="row list-tools"><p class="result-count" id="s-count" aria-live="polite"></p><span class="spacer"></span><span id="s-wa"></span></div>
    <div id="s-list">${raw(stateBox('loading'))}</div>`;
  // Study material to send (PT-03), from Admissions or a notification.
  if (query.material && can('manager')) {
    const box = document.createElement('section'); box.className = 'panel'; page.querySelector('#sf').before(box);
    const drawMat = async () => {
      const st = query.material === 'Sent' ? 'Sent' : 'Pending';
      const rows = await get('/api/study-material?status=' + st);
      box.innerHTML = `<div class="row"><h2>Study material ${st === 'Sent' ? 'sent' : 'to send'} <span class="qcount">${rows.length}</span></h2><span class="spacer"></span>
        <a class="btn small" href="#/students?material=${st === 'Sent' ? 'Pending' : 'Sent'}">${st === 'Sent' ? 'Show to send' : 'Show sent'}</a></div>` + table([
        { label: 'Student', cell: r => `<a href="#/student/${r.student_id}">${esc(r.student_name)}</a><span class="sub">${esc(r.course)} · admitted ${esc(fmtDate(r.admission_date))}</span>` },
        { label: 'Postal address', cell: r => esc(r.material_address) },
        { label: st === 'Sent' ? 'Sent' : '', cls: 'cell-actions', cell: r => (st === 'Sent' ? esc([fmtStamp(r.material_sent_at), r.material_ref].filter(Boolean).join(' · ')) : `<button class="btn small" type="button" data-copy-addr="${r.id}">Copy address</button> <button class="btn small primary" type="button" data-mat="${r.id}">Mark sent</button>`) },
      ], rows, { empty: st === 'Sent' ? 'Nothing sent yet' : 'Nothing to send', emptyHint: '' });
      box.onclick = ev => {
        const m = ev.target.closest('[data-mat]'); const c = ev.target.closest('[data-copy-addr]');
        if (m) materialForm(rows.find(r => String(r.id) === m.dataset.mat), drawMat);
        if (c) { const r = rows.find(x => String(x.id) === c.dataset.copyAddr); copyText(`${r.student_name}\n${r.material_address}`, 'Address copied'); }
      };
    };
    drawMat().catch(e => { box.innerHTML = stateBox('error', 'Could not load', e.message); });
  }
  const form = page.querySelector('#sf'); const list = page.querySelector('#s-list');
  let seq = 0; let lastRows = [];
  async function load() {
    const d = Object.fromEntries(new FormData(form)); setQuery(d);
    try { localStorage.setItem('nm.students.sort', d.sort); } catch { /* private mode */ }
    const my = ++seq;
    try {
      const showGrad = d.status === 'graduated' || d.status === 'all';
      const [rows, grads] = await Promise.all([
        d.status === 'graduated' ? [] : get('/api/students?' + new URLSearchParams(Object.entries(d).filter(([k, v]) => v && !(k === 'status' && v === 'all')))),
        showGrad ? get('/api/graduates?' + new URLSearchParams({ q: d.q || '' })) : []]);
      if (my !== seq) return;
      lastRows = rows;
      // WhatsApp to these families, one by one (not for teachers: they don't see phone numbers).
      const waLists = { events: 'Wants event news', finishing: 'Finishing soon', graduated: 'Graduated', risk: 'At risk of leaving' };
      const waIds = [...new Set((d.status === 'graduated' ? grads.map(g => g.student_id) : rows.map(r => r.id)))];
      page.querySelector('#s-wa').innerHTML = waLists[d.status] && state.me.access_role !== 'teacher' && waIds.length
        ? `<button class="btn small primary" type="button" id="s-wa-go"><span class="waicon" aria-hidden="true"></span> WhatsApp ${waIds.length === 1 ? 'this family' : `these ${waIds.length} families`}</button>` : '';
      page.querySelector('#s-wa-go')?.addEventListener('click', () => openWaRound({ type: 'students', ids: waIds, list: d.status, title: waLists[d.status] }));
      page.querySelector('#s-count').textContent = d.status === 'graduated' ? `${grads.length} graduated course${grads.length === 1 ? '' : 's'}`
        : `${rows.length} student${rows.length === 1 ? '' : 's'}${showGrad ? ` · ${grads.length} graduated` : ''}`;
      const gradTable = showGrad ? `<h2 class="list-head">Graduated</h2>` + table([
        { label: 'Student', cell: r => `<a href="#/student/${r.student_id}">${esc(r.student_name)}</a><span class="sub">${esc(r.student_code)}</span>` },
        { label: 'Graduated from', cell: r => `${esc(r.course)}<span class="sub">${esc(r.class_mode)} · ${esc(r.teacher_name)}</span>` },
        { label: 'On', cell: r => `<span class="nowrap">${esc(fmtDate(r.graduated_at))}</span>` },
        { label: 'Post-test', cell: r => (!r.pt_status ? pill('Not planned', 'amber').__raw
          : r.pt_status === 'Done' ? pill(r.pt_score != null ? `Done · ${r.pt_score}` : 'Done', 'green').__raw + (r.pt_level ? `<span class="sub">${esc(r.pt_level)}</span>` : '')
            : pill(`Scheduled · ${fmtDT(r.pt_at)}`, 'amber').__raw) },
        { label: 'Next', cell: r => (r.renewed_to ? `Renewed to ${esc(r.renewed_to)}` : '<span class="muted">—</span>') },
      ], grads, { empty: 'No graduates yet', emptyHint: ' A course shows here once its student is marked Graduated.' }) : '';
      if (d.status === 'graduated') { list.innerHTML = gradTable; return; }
      list.innerHTML = (showGrad ? `<h2 class="list-head">${d.status === 'all' ? 'All students' : 'Students'}</h2>` : '') + table([
        { label: 'Student', cell: r => `<a href="#/student/${r.id}">${esc(r.student_name)}</a>${r.flagged_at ? ` <span class="pill red" title="${esc(r.flag_note)}">⚑</span>` : ''}${r.archived_at ? ' <span class="pill red">Removed</span>' : ''}<span class="sub">${esc(r.student_code)} · ${esc(r.lead_id)}${r.age ? ' · age ' + r.age : ''}</span>` },
        { label: 'Parent', cell: r => esc(r.parent_name || '—') + (r.phone ? `<span class="sub">${esc(r.phone)}</span>` : '') },
        { label: 'Course', cell: r => (r.course ? `${esc(r.course)}<span class="sub">${esc(r.class_mode)} · ${esc(r.teacher_name)}</span>` : pill('Awaiting setup', 'amber').__raw) },
        { label: 'Progress', cls: 'progress-cell', cell: r => (r.course ? `<progress max="${r.total_classes}" value="${r.completed_classes}" aria-label="Classes completed"></progress><span class="sub">${r.completed_classes} of ${r.total_classes} done · ${r.remaining_classes} left</span>${r.ready_to_graduate ? ' <span class="pill amber">Ready to graduate</span>' : ''}${r.graduated_at ? ' <span class="pill green">Graduated</span>' : ''}` : '—') },
        ...(d.status === 'risk' ? [] : [{ label: 'Admitted', cell: r => (r.admission_date ? `<span class="nowrap">${esc(fmtDate(r.admission_date))}</span>` : '—') },
          { label: 'End date', cell: r => (r.end_date ? `<span class="nowrap">${esc(fmtDate(r.end_date))}</span>` : '—') }]),
        { label: 'Status', cell: r => (r.enrollment_status ? pill(r.enrollment_status).__raw : '—') + (r.renewal_id ? '<span class="sub">Renewal saved</span>' : '') },
        ...(d.status === 'risk' && can('manager') ? [{ label: 'Signs', cell: r => `<span class="risk-signs">${(r.risk_signs || []).map(x => pill(x.text, x.key === 'flagged' ? 'red' : 'amber').__raw).join('')}</span>` },
          { label: 'Last call', cell: r => (r.risk_checked_at ? `<span class="risk-call">${esc(fmtDate(r.risk_checked_at.slice(0, 10)))}<span class="sub">${esc(r.risk_checked_by || '')}${r.risk_check_note ? ': “' + esc(r.risk_check_note) + '”' : ''}</span></span>` : '<span class="muted">Not called</span>') },
          { label: '', cls: 'cell-actions', cell: r => `<button class="btn small primary" type="button" data-called="${r.id}">Called the family</button>` }] : []),
        ...(d.status === 'finishing' && can('manager') ? [{ label: 'Next', cell: r => `${r.next_level ? `Teacher says: <b>${esc(r.next_level)}</b>` : '<span class="muted">No end-of-course report yet</span>'}` },
          { label: '', cls: 'cell-actions', cell: r => `<button class="btn small primary" type="button" data-renew="${r.enrollment_id}" data-sid="${r.id}">Renew</button>` }] : []),
      ], rows, { empty: 'No students found', emptyHint: can('teacher') ? ' Students appear when the Manager assigns them to you.' : '' }) + gradTable;
    } catch (e) { if (my === seq) list.innerHTML = stateBox('error', 'Could not load students', e.message); }
  }
  let t;
  form.addEventListener('input', e => { clearTimeout(t); t = setTimeout(load, e.target.type === 'search' ? 250 : 0); });
  form.addEventListener('submit', e => { e.preventDefault(); load(); });
  list.addEventListener('click', async ev => {
    const k = ev.target.closest('[data-called]');
    if (k) { const r = lastRows.find(x => String(x.id) === k.dataset.called); calledForm({ action: { id: r.id, name: r.student_name }, sub: (r.risk_signs || []).map(x => x.text).join(' · ') }, load); return; }
    const b = ev.target.closest('[data-renew]'); if (!b) return;
    const [e, st] = await Promise.all([get('/api/enrollments/' + b.dataset.renew), get('/api/students/' + b.dataset.sid)]);
    openAdmission(st, load, { renew: e });
  });
  wireLinked(page, load);
  page.querySelector('#s-clear').addEventListener('click', () => { clearLinked(page); form.querySelectorAll('input,select:not(#s-sort)').forEach(x => { x.value = x.id === 's-st' ? 'active' : ''; }); page.querySelector('.notice.info')?.remove(); load(); });
  await load();
}

/** Next classes (soonest first) and past classes (latest first), not one mixed list. */
function classesPanel(s) {
  const now = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 16); // IST
  const next = s.classes.filter(c => c.status === 'Scheduled' && c.scheduled_at >= now).sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
  const past = s.classes.filter(c => !next.includes(c)).sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at));
  const cols = [
    { label: 'Class', cell: c => `<a href="#/classes?student=${s.id}&open=${c.id}">${esc(c.class_code)}</a>` },
    { label: 'When', cell: c => esc(fmtDT(c.scheduled_at)) },
    { label: 'Status', cell: c => pill(c.status).__raw + (c.attendance ? ' ' + pill(c.attendance).__raw : '') },
    { label: 'Topics', cell: c => esc(c.topics || '—') },
  ];
  return html`<section class="panel"><h2>Next classes</h2>${raw(table(cols, next.slice(0, 5), { empty: 'No classes booked ahead' }))}
    ${raw(next.length > 5 ? `<p class="small"><a href="#/classes?student=${s.id}">All ${next.length} booked classes →</a></p>` : '')}
    <h2 class="top-gap">Past classes</h2>${raw(table(cols, past.slice(0, 8), { empty: 'None yet' }))}
    ${raw(past.length > 8 ? `<p class="small"><a href="#/classes?student=${s.id}">All past classes →</a></p>` : '')}</section>`;
}

export async function renderProfile(page, { id, query = {} }) {
  // Teachers open a student on the class page (today's class); "Student details" shows this profile.
  if (query.view === 'class' || (query.view !== 'details' && state.me && state.me.teacher_id)) return renderClassPage(page, { id });
  const s = await get('/api/students/' + id);
  const isMgr = can('manager');
  const reload = () => renderProfile(page, { id, query });
  const today = todayLocal();
  page.innerHTML = html`
    <div class="page-head"><div class="head-with-photo">
      ${raw(s.photo_file_id ? `<img class="head-photo" src="/api/files/${s.photo_file_id}" alt="">` : '')}
      <div><h1>${s.student_name} ${raw(s.flagged_at ? pill('⚑ Flagged', 'red').__raw : '')} ${raw(s.archived_at ? pill('Removed', 'red').__raw : '')}${raw(s.well_wisher ? `<button type="button" class="wwbadge" id="st-ww-badge" title="Well-wisher: edit">♥ Well-wisher${s.well_wisher.labels.length ? ` · ${s.well_wisher.labels.length} label${s.well_wisher.labels.length === 1 ? '' : 's'}` : ''}</button>` : '')}</h1>
      <div class="sub">${s.student_code} · ${s.lead_id} · Sales rep ${s.sales_rep_name}</div></div></div>
      <div class="actions">${raw(s.enrollments.some(e => ['Active', 'Upcoming', 'Paused'].includes(e.status) && !e.graduated_at) ? `<a class="btn primary" href="#/student/${s.id}?view=class">Today's class page</a>` : '')}<a class="btn" href="#/classes?student=${s.id}">Class activity</a><a class="btn" href="#/candidate/${s.candidate_id}">Onboarding record</a>
        ${raw(isMgr && !s.archived_at && !s.well_wisher ? '<button class="btn" type="button" id="st-ww"><span class="ww-heart" aria-hidden="true">♥</span> Well-wisher</button>' : '')}
        ${raw(isMgr && !s.archived_at ? `<button class="btn" type="button" id="st-flag">${s.flagged_at ? 'Clear flag' : '⚑ Flag'}</button>` : '')}
        ${raw((isMgr && !s.archived_at) || isAdmin() ? `<details class="rowmenu st-more"><summary class="btn" aria-label="More for ${esc(s.student_name)}">⋯</summary><div class="rowmenu-list">${isMgr && !s.archived_at ? '<button type="button" class="danger-text" id="st-remove">Remove student</button>' : ''}${isAdmin() ? '<button type="button" class="danger-text" id="st-delall">Delete test entry…</button>' : ''}</div></details>` : '')}
        ${raw(s.archived_at && isAdmin() ? '<button class="btn primary" type="button" id="st-restore">Restore student</button>' : '')}</div></div>
    ${raw(s.flagged_at ? `<div class="notice error flag-banner" role="status">⚑ Flagged by ${esc(s.flagged_by_name || '—')}, ${esc(fmtStamp(s.flagged_at))}: “${esc(s.flag_note)}”. The Admin was alerted.</div>` : '')}
    ${raw(s.archived_at ? `<div class="notice error flag-banner" role="status">Removed by ${esc(s.archived_by_name || '—')}, ${esc(fmtStamp(s.archived_at))}: ${esc(s.archive_reason)}. Future classes were cancelled; fees and history are kept.${isAdmin() ? '' : ' Only the Admin can restore.'}</div>` : '')}
    ${raw(s.enrollments.filter(e => e.teacher_ok === 'waiting' && ['Active', 'Upcoming'].includes(e.status)).map(e => { const n = String(e.slot_days || '').split(',').filter(x => x !== '').length;
      return `<div class="notice warn flag-banner" role="status"><strong>Classes on hold: waiting for Admin approval.</strong> ${esc(e.teacher_name)} is a Regular teacher for ${n} day${n === 1 ? '' : 's'} a week (${esc(e.course)}).
        ${isAdmin() ? `Approve to book the classes, or change the teacher. <button class="btn small primary" type="button" data-tok="${e.id}">Approve and book classes</button>` : 'The classes are booked as soon as the Admin approves, or change to a Freelance teacher.'}</div>`; }).join(''))}
    <div class="cols-3">
      <div class="stack" id="enrollments"></div>
      <div class="stack">
        ${raw(isMgr && !s.archived_at ? '<section class="panel" id="fam-box"><h2>Links for this family</h2><p class="muted small">Loading…</p></section>' : '')}
        <div id="dvc-panel"></div>
        <section class="panel"><div class="row"><h2>Details</h2><span class="spacer"></span>${raw(isMgr ? '<button class="btn small" type="button" id="edit-ident">Edit ID &amp; photos</button>' : '')}</div><dl class="facts">
          <dt>Student ID</dt><dd>${s.student_code}</dd>
          ${raw(isMgr ? `<dt>Aadhaar</dt><dd>${s.aadhaar_last4 ? 'XXXX XXXX ' + esc(s.aadhaar_last4) : '—'}</dd>` : '')}
          ${raw(isMgr ? `<dt>ID proof</dt><dd>${s.id_proof_file_id ? `<a href="/api/files/${s.id_proof_file_id}" target="_blank" rel="noopener">View</a>` : '—'}</dd>` : '')}
          <dt>Parent</dt><dd>${s.parent_name || '—'}</dd>
          ${raw(s.phone ? `<dt>Phone</dt><dd><a href="tel:${esc(s.phone)}">${esc(s.phone)}</a></dd>` : '')}
          <dt>Age</dt><dd>${s.age ?? '—'}</dd><dt>Location</dt><dd>${s.location || '—'}</dd>
          ${raw(s.notes ? `<dt>Note</dt><dd class="pre-line">${esc(s.notes)}</dd>` : '')}
          <div id="fam-facts" class="facts-more"></div>
        </dl></section>
        ${raw(s.result ? html`<section class="panel"><h2>Pre-test</h2><dl class="facts">
          <dt>Recommended</dt><dd>${s.result.recommended_course}</dd><dt>Teacher</dt><dd>${s.result.teacher_name}</dd>
          <dt>Assessment</dt><dd>${s.result.assessment}</dd></dl></section>`
    : isMgr ? `<section class="panel demo-optional"><div class="row"><h2>Demo / pre-test</h2><span class="pill">Optional</span></div>
          <p class="small muted">${s.pretest_teacher_id ? 'A demo teacher is assigned; the result is not recorded yet.' : 'This student joined without a demo.'} Add one if you want a starting level to compare with the post-test.</p>
          <div class="row"><a class="btn small" href="#/candidate/${s.candidate_id}">${s.pretest_teacher_id ? 'Change demo teacher' : 'Assign demo teacher'}</a><a class="btn small" href="#/candidate/${s.candidate_id}">Add demo result</a></div></section>` : '')}
      </div>
    </div>`;
  page.querySelector('#edit-ident')?.addEventListener('click', () => identityForm(s, reload));
  page.querySelectorAll('[data-tok]').forEach(b => b.addEventListener('click', async () => {
    b.disabled = true;
    try { await (await import('./admissions.js')).approveTeacher(b.dataset.tok, reload); } catch (err) { toast(err.message, 'error'); b.disabled = false; }
  }));
  page.querySelector('#st-delall')?.addEventListener('click', async () => (await import('./pretests.js')).deleteEverythingForm({ candidate_id: s.candidate_id, student_name: s.student_name }));
  if (page.querySelector('#fam-box')) familyBox(page.querySelector('#fam-box'), s);
  // The family's device check (camera, sound, internet …): the teacher sees it before class; Sales and the Manager can send it.
  if (s.device_check || isMgr) devicePanel(page.querySelector('#dvc-panel'), s.device_check, { candidateId: s.candidate_id, canSend: isMgr && !s.archived_at, onChange: reload });
  wireStudentActions(page, s, reload);
  const wrap = page.querySelector('#enrollments');
  if (!s.enrollments.length) {
    wrap.innerHTML = `<section class="panel">${stateBox('empty', 'No enrollment yet', isMgr ? ' Set up the admission from the Admissions page.' : '')}${isMgr ? '<p><a class="btn primary" href="#/admissions">Go to Admissions</a></p>' : ''}</section>`;
    return;
  }
  wrap.innerHTML = s.enrollments.map(e => html`<section class="panel" data-enr="${e.id}">
      <div class="row"><h2>${e.course} · ${e.class_mode}</h2>${raw(e.graduated_at ? pill('Graduated', 'green').__raw : pill(e.status).__raw)}${raw(!e.graduated_at && e.status === 'Active' && e.total_classes > 0 && (e.completed_classes >= e.total_classes || (e.end_date && e.end_date < today)) ? ' ' + pill('Ready to graduate', 'amber').__raw : '')}<span class="spacer"></span>
        ${raw(e.graduated_at ? '' : ['Active', 'Upcoming'].includes(e.status) && e.remaining_classes > 0 && !s.classes.some(c => c.enrollment_id === e.id && c.status === 'Scheduled')
    ? '<button class="btn small primary" type="button" data-act="schedule">Schedule classes</button>' : '')}
        ${raw(!e.graduated_at && isMgr && e.status === 'Upcoming' ? '<button class="btn small" type="button" data-act="start">Start this course now</button>' : '')}
        ${raw(!e.graduated_at && isMgr && ['Active', 'Completed'].includes(e.status) && !s.enrollments.some(x => x.renewal_of === e.id) ? `<button class="btn small ${e.remaining_classes <= 3 ? 'primary' : ''}" type="button" data-act="renew">Renew</button>` : '')}
        ${raw(!e.graduated_at && isMgr && e.status === 'Active' ? '<button class="btn small" type="button" data-act="pause">Pause</button>' : '')}
        ${raw(isMgr && e.status === 'Paused' ? '<button class="btn small primary" type="button" data-act="restart">Restart</button>' : '')}
        ${raw(!e.graduated_at && isMgr && ['Active', 'Paused', 'Upcoming'].includes(e.status) ? '<button class="btn small danger" type="button" data-act="terminate">Terminate</button>' : '')}
        ${raw(!e.graduated_at && isMgr && e.status === 'Active' ? '<button class="btn small" type="button" data-act="reset">Reset schedule</button>' : '')}
        ${raw(isMgr ? '<button class="btn small" type="button" data-act="edit">Edit</button>' : '')}</div>
      ${raw(e.graduated_at ? gradTop(e, s, isMgr) + '<details class="fold"><summary>Course details and fees</summary>' : '')}
      <dl class="facts">
        <dt>Teacher</dt><dd>${e.teacher_name}</dd>
        <dt>Preferred slot</dt><dd>${slotText(e)}${e.slot_time && familyLabel(e.slot_time, s.family_tz) ? ` (${familyLabel(e.slot_time, s.family_tz)})` : ''}</dd>
        <dt>Classes held on</dt><dd>${e.platform || '—'}${raw((e.platform || 'Google Meet') === 'Google Meet' ? (e.meet_link
          ? `<div class="meet-course"><b>Class link</b> · same for every class${e.class_mode !== '1:1' ? ' (shared by the group)' : ''}<br><a href="${esc(e.meet_link)}" target="_blank" rel="noopener">${esc(e.meet_link)}</a>
              <div class="row top-gap"><button class="btn small" type="button" data-act="meet-copy">Copy message for family</button>${isMgr ? '<button class="btn small" type="button" data-act="meet-new">New link</button>' : ''}</div></div>`
          : isMgr && ['Active', 'Upcoming'].includes(e.status) ? ' <button class="btn small" type="button" data-act="meet-make">Create Meet link</button>' : '') : '')}</dd>
        ${raw(e.material_status ? `<dt>Study material</dt><dd>${pill(e.material_status === 'Sent' ? 'Sent' : 'To send', e.material_status === 'Sent' ? 'green' : 'amber').__raw}${e.material_ref ? ' · ' + esc(e.material_ref) : ''}${isMgr && e.material_status === 'Pending' ? ' <button class="btn small" type="button" data-act="material">Mark sent</button>' : ''}</dd>` : '')}
        <dt>Start date</dt><dd>${fmtDate(e.start_date)}</dd>
        ${raw(e.pause ? `<dt>Paused</dt><dd>Since ${esc(fmtDate(e.pause.paused_from))} · ${esc(e.pause.reason)}</dd>` : '')}
        ${raw(e.status === 'Terminated' ? `<dt>Terminated</dt><dd>Last day ${esc(fmtDate(e.terminated_on))}${e.termination_reason ? ' · ' + esc(e.termination_reason) : ''}</dd>` : '')}
        <dt>End date</dt><dd>${e.end_date ? fmtDate(e.end_date) : e.pause ? 'Worked out on restart' : '—'}${raw(e.end_date ? ` <span class="small muted">(planned${e.missed && (e.missed.student_absent + e.missed.teacher_absent) ? `, includes ${e.missed.student_absent + e.missed.teacher_absent} make-up class${e.missed.student_absent + e.missed.teacher_absent === 1 ? '' : 'es'}` : ''})</span>` : '')}</dd>
        ${raw(e.status === 'Upcoming' ? `<dt>Starts</dt><dd>When ${esc((s.enrollments.find(x => x.id === e.renewal_of) || {}).course || 'the current course')} finishes (its last class is completed)</dd>` : '')}
        <dt>Admitted</dt><dd>${fmtDate(e.admission_date)}</dd>
        <dt>Classes</dt><dd><progress max="${e.total_classes}" value="${e.completed_classes}" aria-label="Classes completed"></progress>
          <div class="small">${e.completed_classes} completed · <strong>${e.remaining_classes} remaining</strong> of ${e.total_classes}</div></dd>
        ${raw(e.graduated_at ? `<dt>Graduated</dt><dd>${esc(fmtDate(e.graduated_at))}</dd>` : '')}
      </dl>
      ${raw(!e.graduated_at && ['Active', 'Completed'].includes(e.status) ? `<div class="grad-slot" data-grad-slot="${e.id}" hidden></div>` : '')}
      ${raw(e.money ? html`<h3>Fees</h3>
        ${raw(e.price_type && e.price_type !== 'standard' ? `<p class="small muted">${e.price_type === 'discount' ? `Discount ${e.discount_kind === 'percent' ? e.discount_value + '%' : esc(inr(e.discount_value))}` : 'Special price'}${e.rate_card_fee ? ` (rate card ${esc(inr(e.rate_card_fee))})` : ''} · ${esc(e.price_reason || '')}</p>` : '')}
        <p>${raw((() => { const k = e.payments.filter(p => p.stage !== 'Extra').length; return k > 1 ? `${k} instalments · ` : k === 1 ? 'One payment · ' : ''; })())}Total ${inr(e.money.total_fee)}${raw(e.full_pay_discount ? ` <span class="small muted">(after the 5% full payment discount of ${esc(inr(e.full_pay_discount))})</span>` : '')}${raw(e.money.extra_charges ? ` + extra classes ${esc(inr(e.money.extra_charges))}` : '')} · Paid ${inr(e.money.total_paid)} · Outstanding <strong>${inr(e.money.outstanding)}</strong>
        ${raw(e.money.overdue_amount ? ` · ${pill('Overdue ' + inr(e.money.overdue_amount), 'red').__raw}` : '')}</p>
        ${raw(table([
          { label: 'For', cell: p => (p.stage === 'Extra' ? `Extra class<span class="sub">${esc((e.missed?.rows.find(r => r.class_id === p.class_id) || {}).class_code || '')}</span>` : esc(feeLabel(p, true))) },
          { label: 'Amount', cls: 'num', cell: p => esc(inr(p.amount)) },
          { label: 'Status', cell: p => (p.status === 'Pending' && p.date < today ? pill('Overdue') : pill(p.status)).__raw },
          { label: 'Date', cell: p => `${esc(fmtDate(p.date))}<span class="sub">${p.status === 'Paid' ? 'received' : 'due'}${p.status === 'Pending' && s.fee_reminder && addDays(p.date, -s.fee_reminder.before) >= today ? ` · reminder ${esc(fmtDate(addDays(p.date, -s.fee_reminder.before)))}` : ''}</span>` },
          { label: 'Method', cell: p => esc([p.method, p.reference].filter(Boolean).join(' · ') || '—') },
          // Dec 2026: chasing a fee (Sales too, on their own students): Send link to pay, or ask the Admin to change the fee.
          ...(canEdit(['payments', 'chase']) ? [{ label: '', cls: 'cell-chase', cell: p => (p.status !== 'Pending' ? ''
            : p.fee_request_id ? `<span class="pill amber">Fee change waiting</span> <a class="btn small" href="#/fee-requests/${p.fee_request_id}">See request</a>`
              : `${s.pay_live ? `<button class="btn small primary ro-ok" type="button" data-sendpay="${p.id}">Send link to pay</button> ` : ''}<button class="btn small" type="button" data-feechange="${p.id}">Change fee…</button>`) }] : []),
          { label: '', cls: 'cell-actions', cell: p => (p.status === 'Pending' && s.pay_links && !p.link ? `<button class="btn small primary" type="button" data-plnow="${p.id}" data-enr="${e.id}" title="Makes the link at once: the fee (+ GST), valid a week after the due date">Payment link</button> ` : '')
            + (p.status === 'Paid' && p.receipt_no ? `<a class="btn small" href="/api/payments/${p.id}/receipt" target="_blank" rel="noopener" title="${esc(p.receipt_no)}">Receipt</a> ` : '')
            + `<button class="btn small" type="button" data-pay="${p.id}">Update</button>`
            + (e.status === 'Terminated' && p.status === 'Pending' ? ` <button class="btn small" type="button" data-waive="${p.id}">Waive</button>` : '') },
        ], e.payments, { rowAttr: p => `data-prow="${p.id}"` }).replace(/(<tr data-prow="(\d+)"[\s\S]*?<\/tr>)/g, (row, _m, id) => row + linkRow(e, e.payments.find(p => String(p.id) === id))))}
        ${raw(e.money.waived ? `<p class="small muted">Waived: ${esc(inr(e.money.waived))} (no longer owed).</p>` : '')}
        <p></p><div class="row"><button class="btn small" type="button" data-act="fee">Edit fee plan</button><button class="btn small" type="button" data-act="hist">Enrollment history</button></div>` : '')}
      ${raw(evaluationBlock(e, isMgr))}
      ${raw(missedBlock(e, isMgr))}
      ${raw(endOfCourse(e))}
      ${raw(!e.graduated_at && isMgr && courseDone(e) ? `<div class="ac-box hidden" data-ac="${e.id}"></div>` : '')}
      ${raw(e.graduated_at ? '</details>' : '')}
    </section>`).join('') + classesPanel(s);

  // Below the current course: what the family said, and the family WhatsApp group.
  const firstPanel = wrap.querySelector('[data-enr]');
  if (firstPanel && !s.archived_at) {
    if (isMgr) firstPanel.insertAdjacentHTML('afterend', '<section class="panel" id="ff-box"><h2>Family feedback</h2><p class="muted small">Loading…</p></section>');
    if (isMgr) familyFeedback(wrap.querySelector('#ff-box'), s);
  }
  // Teacher handover (Manager): an open one sits at the top until both teachers confirm; then it folds further down.
  if (isMgr && firstPanel) {
    const hm = await import('../handover.js');
    const lists = await Promise.all(s.enrollments.slice(0, 3).map(e => get(`/api/enrollments/${e.id}/handovers`).catch(() => [])));
    const all = lists.flat(); const open = all.filter(h => ['note', 'receipt'].includes(h.status)); const done = all.filter(h => !open.includes(h));
    if (open.length) wrap.insertAdjacentHTML('afterbegin', open.map(hm.managerPanel).join(''));
    if (done.length) (wrap.querySelector('#wa-box') || wrap.querySelector('#ff-box') || firstPanel).insertAdjacentHTML('afterend', done.slice(0, 2).map(hm.managerPanel).join(''));
    if (all.length) hm.wireManager(wrap, all, reload);
  }
  // Manager: course finished → the course-complete message (KVS coupon, community, events) and what the family said.
  if (isMgr) for (const e of s.enrollments.filter(x => courseDone(x) || x.graduated_at)) afterCourseBox(wrap.querySelector(`[data-ac="${e.id}"]`), e, s, reload);
  for (const e of s.enrollments.filter(x => x.graduated_at)) gradStats(wrap.querySelector(`[data-grad-top="${e.id}"]`), e);
  // Manager: show the parent's course feedback on finished enrollments.
  if (isMgr) {
    for (const e of s.enrollments.filter(courseDone)) {
      get(`/api/feedback?enrollment=${e.id}`).then(list => {
        const fb = list.find(x => x.kind === 'course'); const box = wrap.querySelector(`[data-course-fb="${e.id}"]`);
        if (!fb || !box) return;
        box.innerHTML = `<div class="q">Parent's course feedback · ${esc(fmtStamp(fb.submitted_at))}</div>
          Teacher ${starsText(fb.teacher_rating)} · Course ${starsText(fb.content_rating)} · Progress ${starsText(fb.progress_rating)}<br>
          Recommend: <b>${fb.nps}/10</b>${fb.continue_choice ? ` · Continue: <b>${esc(fb.continue_choice)}</b>` : ''}${fb.comment ? `<div>“${esc(fb.comment)}”</div>` : ''}`;
        box.classList.remove('hidden');
      }).catch(() => {});
    }
  }
  if (state.me.access_role !== 'sales') wrap.querySelectorAll('[data-grad-slot]').forEach(el => mountGraduation(el, Number(el.dataset.gradSlot), { onChange: reload }));
  wrap.addEventListener('click', ev => {
    const panel = ev.target.closest('[data-enr]'); if (!panel) return;
    const e = s.enrollments.find(x => String(x.id) === panel.dataset.enr);
    const act = ev.target.closest('[data-act]')?.dataset.act;
    const sp = ev.target.closest('[data-sendpay]');
    if (sp) { sendReminder(sp.dataset.sendpay, null, reload); return; }
    const fc = ev.target.closest('[data-feechange]');
    if (fc) { const p = e.payments.find(x => String(x.id) === fc.dataset.feechange); feeChangeForm({ ...p, student_name: s.student_name, course: e.course, total_fee: e.money.total_fee }, reload); return; }
    const pl = ev.target.closest('[data-plink]');
    if (pl) { const p = e.payments.find(x => String(x.id) === pl.dataset.plink); paymentLinkForm({ ...p, student_name: s.student_name }, reload); return; }
    const now = ev.target.closest('[data-plnow]');
    if (now) { now.disabled = true; api('POST', `/api/payments/${now.dataset.plnow}/link`, {}).then(r => { toast(r.mode === 'test' ? 'Test link ready' : 'Payment link ready'); reload(); }).catch(err => { now.disabled = false; toast(err.message, 'error'); }); return; }
    const wa = ev.target.closest('[data-plwa]');
    if (wa) { // opened now so the browser doesn't block it; the same link is reused
      const w = window.open('', '_blank');
      api('POST', `/api/payments/${wa.dataset.plwa}/link`, {}).then(r => {
        const msg = r.message || `Namaskaram! Pay the Nalla Malayalam Language Academy fee securely online (UPI, cards, net banking): ${r.url}`;
        const url = `https://wa.me/${waNumber(r.phone || s.phone || '')}?text=${encodeURIComponent(msg)}`;
        if (w) w.location = url; else location.href = url;
      }).catch(err => { if (w) w.close(); toast(err.message, 'error'); });
      return;
    }
    const cp = ev.target.closest('[data-plcopy]');
    if (cp) { copyText(cp.dataset.plcopy, 'Link copied'); return; }
    const pay = ev.target.closest('[data-pay]');
    const waive = ev.target.closest('[data-waive]');
    if (waive) waiveForm(e.payments.find(p => String(p.id) === waive.dataset.waive), reload);
    if (act === 'pause' || act === 'restart' || act === 'terminate') courseStepForm(act, e, s, reload);
    if (pay) paymentForm({ ...e.payments.find(p => String(p.id) === pay.dataset.pay), student_name: s.student_name }, reload);
    if (act === 'edit') enrollmentForm(e, reload);
    if (act === 'fee') feePlanForm(e, reload);
    if (act === 'schedule') scheduleForm({ ...e, student_name: s.student_name }, reload);
    if (act === 'eval') evaluationForm(e, reload);
    if (act === 'eval-apply') applyEvaluation(e, s, reload);
    if (act === 'material') materialForm(e, reload);
    if (act === 'reset') resetSchedule(e, s, reload);
    if (act === 'renew') openAdmission(s, reload, { renew: e });
    if (act === 'next-level') openAdmission(s, reload, { renew: { ...e, next_level: ev.target.closest('[data-next]').dataset.next } });
    if (act === 'start') confirmBox({ title: 'Start this course now?', message: 'The current course will be marked Completed and this one becomes Active.', confirmLabel: 'Start now' })
      .then(ok => ok && api('POST', `/api/enrollments/${e.id}/start`, {}).then(() => { toast('Course started'); reload(); }).catch(err => toast(err.message, 'error')));
    if (act === 'charge') extraChargeForm(e, s, reload);
    if (act === 'makeup') scheduleForm({ ...e, student_name: s.student_name }, reload);
    if (act === 'meet-copy') copyText(`Hi! ${s.student_name.split(' ')[0]}'s Malayalam class link (the same for every class): ${e.meet_link}${e.slot_time ? `\nClass time: ${slotText(e)}${familyLabel(e.slot_time, s.family_tz) ? ` (${familyLabel(e.slot_time, s.family_tz)})` : ''}` : ''}\n– Nalla Malayalam Language Academy`, 'Message copied — paste it in WhatsApp');
    if (act === 'meet-make' || act === 'meet-new') {
      api('POST', `/api/enrollments/${e.id}/meet`, { renew: act === 'meet-new' }).then(() => { toast(act === 'meet-new' ? 'New class link made' : 'Class link made'); reload(); }).catch(err => toast(err.message, 'error'));
    }
    if (act === 'share') {
      api('POST', `/api/enrollments/${e.id}/share-link`, {}).then(r => copyText(
        `Hi! Here is ${s.student_name.split(' ')[0]}'s Malayalam class page with the teacher, the class calendar, the end date and our terms: ${location.origin}/s/${r.token}`,
        'Student page message copied — paste it in WhatsApp')).catch(err => toast(err.message, 'error'));
    }
    if (act === 'report') reportForm(e, reload);
    if (act === 'course-fb') {
      api('POST', `/api/enrollments/${e.id}/feedback-link`).then(r => {
        if (r.submitted_at) { toast('The parent has already sent the course feedback'); return; }
        return copyText(`Hi! ${s.student_name.split(' ')[0]} has completed the ${e.course} course with Nalla Malayalam Language Academy. Thank you! We'd love your feedback on the course and the teacher: ${feedbackUrl(r.token)}`, 'Course feedback message copied — paste it in WhatsApp');
      }).catch(err => toast(err.message, 'error'));
    }
    if (act === 'hist') get(`/api/enrollments/${e.id}`).then(full => drawer({ title: 'Enrollment history', body: historyList(full.history) }));
  });
}

/** Family feedback (Manager): class ratings, course feedback, thank-yous and team ratings, with the latest comments. */
async function familyFeedback(box, s) {
  if (!box) return;
  let d; try { d = await get(`/api/students/${s.id}/family-feedback`); } catch { box.remove(); return; }
  const star = n => `${n} <span class="ff-st" aria-hidden="true">★</span>`;
  const tiles = [];
  if (d.class_count) tiles.push([star(d.class_avg), `class rating${d.class_count === 1 ? '' : 's'} · ${d.class_count}`]);
  for (const c of d.courses) tiles.push([star(c.teacher_rating), `${esc(c.course)} course · recommend ${c.nps}/10`]);
  if (d.thanks.length) tiles.push([String(d.thanks.length), `thank-you${d.thanks.length === 1 ? '' : 's'}`]);
  for (const r of d.team) tiles.push([star(r.stars), `rated ${esc(r.user_name)} (${r.role === 'sales' ? 'sales' : 'project manager'})`]);
  const lines = [
    ...d.classes.filter(c => c.comment || c.tags).map(c => ({ at: c.submitted_at, h: `<span class="ff-st">${'★'.repeat(c.rating)}</span> ${c.comment ? `“${esc(c.comment)}”` : esc(c.tags)} <span class="muted">· class ${esc(fmtDate(c.scheduled_at))} · ${esc(c.teacher_name)}</span>` })),
    ...d.courses.filter(c => c.comment).map(c => ({ at: c.submitted_at, h: `<b>${esc(c.course)} course:</b> “${esc(c.comment)}”${c.continue_choice ? ` <span class="muted">· continue: ${esc(c.continue_choice)}</span>` : ''}` })),
    ...d.thanks.map(a => ({ at: a.created_at, h: `🙏 Thank you to ${esc(a.teacher_name || a.user_name || 'the team')}: ${a.badges.map(esc).join(' · ')}${a.reason ? ` “${esc(a.reason)}”` : ''}` })),
    ...d.team.filter(r => r.comment).map(r => ({ at: r.updated_at, h: `About ${esc(r.user_name)}: “${esc(r.comment)}”` })),
  ].sort((a, b) => (a.at < b.at ? 1 : -1));
  box.innerHTML = `<h2>Family feedback</h2>${tiles.length || lines.length
    ? `<div class="ff-tiles">${tiles.map(([n, l]) => `<div><b>${n}</b><span class="small muted">${l}</span></div>`).join('')}</div>
      ${lines.length ? `<ul class="ff-lines">${lines.slice(0, 4).map(l => `<li>${l.h}</li>`).join('')}</ul>` : ''}
      ${lines.length > 4 ? `<details class="ff-more"><summary class="small">All comments (${lines.length})</summary><ul class="ff-lines">${lines.slice(4).map(l => `<li>${l.h}</li>`).join('')}</ul></details>` : ''}`
    : '<p class="muted small">Nothing from the family yet. Ratings, thank-yous and comments from the Family app show here.</p>'}`;
}

/** Manager: Student ID, Aadhaar (last 4 kept), student photo and ID proof. */
function identityForm(s, after) {
  drawer({
    title: `ID & photos: ${s.student_name}`,
    body: html`<form id="id-form" novalidate>
      <div class="ident">
        <div><label class="avatar" for="i-photo" id="i-avatar">${raw(s.photo_file_id ? `<img src="/api/files/${s.photo_file_id}" alt="Student photo">` : '<span>Student photo<br>(optional)</span>')}</label>
          <input id="i-photo" class="sr-only" type="file" accept="image/*"><div class="small muted center">Tap to change</div></div>
        <div>
          <div class="field"><label for="i-code">Student ID *</label><input id="i-code" name="student_code" maxlength="30" value="${s.student_code}"></div>
          <div class="field"><label for="i-aadhaar">Aadhaar number</label><input id="i-aadhaar" name="aadhaar" inputmode="numeric" maxlength="14" autocomplete="off" placeholder="${s.aadhaar_last4 ? 'Saved: XXXX XXXX ' + s.aadhaar_last4 + '. Type a new number to replace' : '12 digits (optional)'}">
            <div class="hint">Only the last 4 digits are saved.${raw(s.aadhaar_last4 ? ' <label class="check"><input type="checkbox" name="clear_aadhaar"> Remove saved Aadhaar</label>' : '')}</div></div>
          <div class="field"><label for="i-idproof">ID proof photo ${raw(s.id_proof_file_id ? '(replaces the saved one)' : '(optional)')}</label><input id="i-idproof" type="file" accept="image/*,application/pdf"></div>
        </div>
      </div>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="id-form">Save</button>',
    onMount: (d, close) => {
      const form = d.querySelector('#id-form'); const files = {};
      d.querySelector('#i-aadhaar').addEventListener('input', ev => { const v = ev.target.value.replace(/\D/g, '').slice(0, 12); ev.target.value = v.replace(/(\d{4})(?=\d)/g, '$1 '); });
      d.querySelector('#i-photo').addEventListener('change', async ev => {
        const f = ev.target.files[0]; if (!f) return;
        const p = await shrinkImage(f, guessType(f));
        if (!/^image\//.test(p.type) || p.blob.size > 4 * 1024 * 1024) { toast('Choose an image under 4 MB', 'error'); return; }
        files.student_photo = p; d.querySelector('#i-avatar').innerHTML = `<img src="data:${p.type};base64,${await toBase64(p.blob)}" alt="Student photo">`;
      });
      d.querySelector('#i-idproof').addEventListener('change', async ev => {
        const f = ev.target.files[0]; if (!f) { delete files.id_proof; return; }
        const p = await shrinkImage(f, guessType(f));
        if (p.blob.size > 4 * 1024 * 1024) { toast('ID proof must be under 4 MB', 'error'); ev.target.value = ''; return; }
        files.id_proof = p;
      });
      onSubmit(form, async v => {
        if (!v.student_code.trim()) throw Object.assign(new Error('Student ID is required'), { data: { field: 'Student ID' } });
        const body = { student_code: v.student_code };
        if (v.clear_aadhaar) body.aadhaar = '';
        else if (v.aadhaar.trim()) body.aadhaar = v.aadhaar;
        await api('PATCH', `/api/students/${s.id}`, body);
        for (const [kind, p] of Object.entries(files)) {
          await api('POST', `/api/candidates/${s.candidate_id}/files`, { kind, filename: p.name, mime: p.type, data: await toBase64(p.blob) });
        }
        close(); toast('Student details saved'); after();
      });
    },
  });
}

const NEXT_LEVELS = ['Starter', 'Reader', 'Writer', 'Malayalam Master', 'Repeat this level', 'Course finished'];
const courseDone = e => e.status === 'Completed' || e.completed_classes >= e.total_classes;
const LEVELS = ['Starter', 'Reader', 'Writer', 'Malayalam Master'];

/** A graduated course: the finished banner, four figures, the next step; details fold away below. */
function gradTop(e, s, isMgr) {
  const first = esc(String(s.student_name).split(' ')[0]);
  const at = LEVELS.indexOf(e.course); const next = at >= 0 ? LEVELS[at + 1] : null;
  const renewed = s.enrollments.find(x => x.renewal_of === e.id);
  const missed = e.missed ? e.missed.student_absent : 0; const held = e.completed_classes;
  const att = held + missed ? Math.round((held / (held + missed)) * 100) : null;
  const fee = e.money ? (e.money.outstanding <= 0 ? [inr(e.money.total_paid), 'fees paid in full ✓'] : [inr(e.money.outstanding), 'still to pay']) : null;
  const ladder = LEVELS.map((l, i) => `<span class="${i <= at ? 'ok' : renewed && renewed.course === l ? 'nx' : !renewed && l === next ? 'nx' : ''}">${esc(l)}${i <= at ? ' ✓' : !renewed && l === next ? ' · next' : renewed && renewed.course === l ? ' · ' + esc(renewed.status === 'Active' ? 'now' : 'booked') : ''}</span>`).join('<i aria-hidden="true">›</i>');
  return `<div class="gdone"><div class="medal" aria-hidden="true">✓</div><div><h3>${esc(e.course)} graduated</h3>
      <p>On ${esc(fmtDate(String(e.graduated_at).slice(0, 10)))} · ${esc(e.class_mode)} with ${esc(e.teacher_name)} · started ${esc(fmtDate(e.start_date))}</p></div></div>
    <div class="gstats" data-grad-top="${e.id}">
      <div class="gstat"><b>${held} of ${e.total_classes}</b><span>classes taken${e.remaining_classes > 0 ? ` · ${e.remaining_classes} not used` : ''}</span></div>
      <div class="gstat"><b>${att == null ? '—' : att + '%'}</b><span>attendance${missed ? ` (${missed} missed)` : ''}</span></div>
      <div class="gstat" data-pt><b>…</b><span>post-test</span></div>
      ${fee ? `<div class="gstat"><b>${esc(fee[0])}</b><span>${esc(fee[1])}</span></div>` : ''}
    </div>
    <div class="gnext"><h3>Next step</h3><div class="ladder">${ladder}</div>
      ${renewed ? `<p class="small">${first} is on ${esc(renewed.course)} now${renewed.status === 'Upcoming' ? ' (starts when this course ends)' : ''} ✓</p>`
        : isMgr ? `<div class="row">${next ? `<button class="btn primary" type="button" data-act="next-level" data-next="${esc(next)}">Admit to ${esc(next)}</button>` : `<span class="small muted">${esc(e.course)} is the last level.</span> <button class="btn" type="button" data-act="renew">Renew</button>`}</div>` : ''}
      ${isMgr ? `<div class="ac-box hidden" data-ac="${e.id}"></div>` : ''}</div>
    <details class="fold" data-pt-fold><summary>Post-test and report card</summary><div class="grad-slot" data-grad-slot="${e.id}" hidden></div></details>`;
}
/** Fill the post-test figure; open the post-test fold while it still needs doing. */
async function gradStats(box, e) {
  if (!box || state.me.access_role === 'sales') return; // graduation is for the Manager and the teacher
  let d; try { d = await get(`/api/enrollments/${e.id}/graduation`); } catch { return; }
  const pt = d.post_test; const tile = box.querySelector('[data-pt]');
  const fold = box.parentElement.querySelector('[data-pt-fold]');
  if (!pt || pt.status !== 'Done') { tile.innerHTML = `<b>${pt ? 'Booked' : 'Not yet'}</b><span>post-test${pt ? ' · ' + esc(fmtDate(String(pt.scheduled_at).slice(0, 10))) : ''}</span>`; if (fold) fold.open = true; return; }
  tile.innerHTML = `<b>${pt.score != null ? pt.score + ' / 100' : esc(pt.level || 'Done')}</b><span>post-test${pt.card_status === 'approved' ? ' · report card shared ✓' : pt.card_status ? ' · report card to approve' : ''}</span>`;
  if (fold && pt.card_status === 'waiting') fold.open = true;
}

/** End-of-course block: teacher's report + course feedback link (shown once all classes are done). */
function endOfCourse(e) {
  if (!courseDone(e)) return '';
  return `<div class="eoc"><h3>End of course</h3>
    ${e.final_report ? `<div class="fb-box"><div class="q">Teacher's report${e.final_report_at ? ' · ' + esc(fmtStamp(e.final_report_at)) : ''}</div>${esc(e.final_report)}<div><b>Recommended next step:</b> ${esc(e.next_level)}</div></div>`
      : '<p class="muted small">The teacher writes the report with the post-test result (the report card above).</p>'}
    <div class="fb-box hidden" data-course-fb="${e.id}"></div>
    ${e.final_report ? '<div class="row"><button class="btn small" type="button" data-act="report">Edit report</button></div>' : ''}</div>`; // course feedback is asked in the family login (Feedback tab)
}

function reportForm(e, after) {
  drawer({
    title: 'End-of-course report',
    body: html`<form id="rep-form" novalidate>
      <p class="muted">${e.course} · ${e.class_mode} · ${e.completed_classes} of ${e.total_classes} classes completed</p>
      <div class="field"><label for="r-sum">Summary *</label><textarea id="r-sum" name="final_report" maxlength="4000" placeholder="What the student can now do, strengths, what to keep practising">${e.final_report}</textarea></div>
      <div class="field"><label for="r-next">Recommended next step *</label><select id="r-next" name="next_level">${raw(options(NEXT_LEVELS, e.next_level, 'Select'))}</select></div>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="rep-form">Save report</button>',
    onMount: (d, close) => onSubmit(d.querySelector('#rep-form'), async v => {
      if (!v.final_report.trim()) throw Object.assign(new Error('Write a short summary'), { data: { field: 'Summary' } });
      if (!v.next_level) throw new Error('Choose the recommended next step');
      await api('PUT', `/api/enrollments/${e.id}/report`, v);
      close(); toast('Report saved'); after();
    }),
  });
}

/** Manager: remove all upcoming Scheduled classes of an enrollment from a date, then schedule again. */
function resetSchedule(e, s, after) {
  drawer({
    title: 'Reset schedule',
    body: html`<form id="rs-form" novalidate>
      <p><strong>${s.student_name}</strong> · ${e.course} · ${e.class_mode}</p>
      <p class="muted small">Removes every upcoming <b>Scheduled</b> class from the date you choose. Completed classes and the package count are not touched. Use it before scheduling again with a new slot or teacher.</p>
      <div class="grid2">
        <div class="field"><label for="rs-from">From date *</label><input id="rs-from" name="from" type="date" value="${todayLocal()}"></div>
        <div class="field"><label for="rs-r">Reason *</label><input id="rs-r" name="reason" maxlength="500" placeholder="e.g. Moving to weekends"></div>
      </div>
      <div class="fb-box" id="rs-preview" aria-live="polite">Checking…</div>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn danger" type="submit" form="rs-form" id="rs-go">Remove classes</button>',
    onMount: (d, close) => {
      const form = d.querySelector('#rs-form'); let count = 0;
      const preview = async () => {
        const from = form.querySelector('#rs-from').value; const box = d.querySelector('#rs-preview');
        if (!from) { box.textContent = 'Choose a date.'; return; }
        try {
          const r = await api('POST', `/api/enrollments/${e.id}/reset-schedule?preview=1`, { from, reason: 'preview' });
          count = r.count;
          box.innerHTML = r.count ? `<b>${r.count}</b> upcoming class${r.count === 1 ? '' : 'es'} will be removed (${esc(fmtDT(r.first))} → ${esc(fmtDT(r.last))}).` : 'There are no scheduled classes from this date.';
          d.querySelector('#rs-go').textContent = r.count ? `Remove ${r.count} class${r.count === 1 ? '' : 'es'}` : 'Nothing to remove';
          d.querySelector('#rs-go').disabled = !r.count;
        } catch (err) { box.textContent = err.message; }
      };
      form.querySelector('#rs-from').addEventListener('change', preview); preview();
      onSubmit(form, async v => {
        if (!v.reason.trim()) throw Object.assign(new Error('Give a short reason'), { data: { field: 'Reason *' } });
        if (!count) throw new Error('There is nothing to remove');
        const r = await api('POST', `/api/enrollments/${e.id}/reset-schedule`, v);
        close(); toast(`${r.removed} class${r.removed === 1 ? '' : 'es'} removed`); after();
        if (e.status === 'Active') scheduleForm({ ...e, student_name: s.student_name }, after);
      });
    },
  });
}

// ---------- Missed classes: make-ups and extra charges ----------
const MISSED_TEXT = { notice: 'Told us in advance', unrecorded: 'Before notice was recorded', free: 'No notice · free', chargeable: 'No notice · chargeable' };
function missedBlock(e, isMgr) {
  const m = e.missed;
  if (!m || !(m.student_absent || m.teacher_absent)) return '';
  const kpi = (l, v, s2, cls = '') => `<div class="kpi ${cls}"><span class="l">${esc(l)}</span><span class="v">${esc(v)}</span><span class="s">${esc(s2)}</span></div>`;
  const unbilled = m.unbilled.length;
  return `<h3>Missed classes</h3>
    <div class="kpis">
      ${kpi('Missed by student', m.student_absent, `${m.with_notice + m.not_recorded} with notice · ${m.without_notice} without`)}
      ${kpi('Free without notice', `${m.free_used} of ${m.free_allowed} used`, m.free_used >= m.free_allowed ? 'the next one is chargeable' : 'per course')}
      ${kpi('Chargeable', m.chargeable, isMgr && m.chargeable ? (unbilled ? `${inr(unbilled * m.rate)} not billed yet` : 'all billed') : '', m.chargeable ? 'bad' : '')}
      ${kpi('Teacher absent', m.teacher_absent, 'never charged to the student')}
    </div>
    ${table([
      { label: 'Class', cell: r => esc(r.class_code) },
      { label: 'Date', cell: r => esc(fmtDate(r.scheduled_at)) },
      { label: 'Missed', cell: r => (r.kind === 'chargeable' ? `<span class="pill red">${esc(MISSED_TEXT[r.kind])}</span>` : esc(MISSED_TEXT[r.kind] + (r.kind === 'free' ? ` ${r.free_number} of ${m.free_allowed}` : ''))) },
      ...(isMgr ? [{ label: 'Charge', cell: r => (r.charge ? `${esc(inr(r.charge.amount))} · ${esc(r.charge.status)}` : r.kind === 'chargeable' ? '<span class="muted">Not billed</span>' : '—') }] : []),
    ], m.rows, { empty: 'No classes missed by the student' })}
    <p class="small muted">Each missed class (student or teacher) adds a make-up class at the end, so the end date moves. After ${m.free_allowed} misses without notice, each further one is charged at the per-class rate.</p>
    <div class="row">${isMgr && unbilled ? `<button class="btn small primary" type="button" data-act="charge">Add ${esc(inr(unbilled * m.rate))} extra-class charge</button>` : ''}
      ${['Active', 'Upcoming'].includes(e.status) ? '<button class="btn small" type="button" data-act="makeup">Schedule make-up classes</button>' : ''}</div>`;
}

function extraChargeForm(e, s, after) {
  const m = e.missed; const n = m.unbilled.length;
  drawer({
    title: `Extra-class charge: ${s.student_name}`,
    body: html`<form id="xc-form" novalidate>
      <p class="muted">${n} missed class${n === 1 ? '' : 'es'} without notice beyond the ${m.free_allowed} free ones. Each becomes an <b>Extra</b> payment (Pending) on the Payments page.</p>
      <div class="grid2">
        <div class="field"><label for="xc-amt">Amount per class (₹) *</label><input id="xc-amt" name="amount" type="number" min="1" value="${m.rate}"><div class="hint">Per-class rate: total fee ÷ classes.</div></div>
        <div class="field"><label for="xc-due">Due date *</label><input id="xc-due" name="due_date" type="date" value="${addDays(todayLocal(), 7)}"></div>
      </div>
      <div class="field"><label for="xc-r">Note for the history</label><input id="xc-r" name="reason" maxlength="500"></div>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="xc-form">Add charge</button>',
    onMount: (d, close) => onSubmit(d.querySelector('#xc-form'), async v => {
      await api('POST', `/api/enrollments/${e.id}/extra-charges`, { ...v, amount: Number(v.amount) });
      close(); toast('Extra-class charge added'); after && after();
    }),
  });
}

// ---------- ST-07: pause, restart, terminate ----------
function courseStepForm(step, e, s, after) {
  const first = s.student_name.split(' ')[0]; const t = todayLocal();
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const days = (e.slot_days || '').split(',').filter(Boolean).map(Number);
  const cfg = {
    pause: { title: `Pause ${first}'s course`, label: 'Pause course', danger: false, url: 'pause',
      body: html`<div class="field"><label for="cs-d">Pause from *</label><input id="cs-d" name="from" type="date" value="${t}"></div>
        <div class="field"><label for="cs-r">Reason *</label><input id="cs-r" name="reason" maxlength="500" placeholder="e.g. Family travelling"></div>` },
    restart: { title: `Restart ${first}'s course`, label: 'Restart & schedule classes', danger: false, url: 'restart',
      body: html`<p class="muted small">Paused since ${e.pause ? fmtDate(e.pause.paused_from) : '—'}${e.pause ? ' · ' + e.pause.reason : ''}</p>
        <div class="field"><label for="cs-d">Restart on *</label><input id="cs-d" name="on" type="date" value="${t > (e.pause?.paused_from || '') ? t : e.pause.paused_from}"></div>
        <fieldset><legend>Days</legend><div class="chips">${raw(DAYS.map((d, i) => `<label class="chip"><input type="checkbox" name="d${i}" ${days.includes(i) ? 'checked' : ''}><span>${d}</span></label>`).join(''))}</div></fieldset>
        <div class="field"><label for="cs-t">Time (IST)</label><input id="cs-t" name="slot_time" type="time" value="${e.slot_time || ''}"></div>` },
    terminate: { title: `Terminate ${first}'s course`, label: 'Terminate course', danger: true, url: 'terminate',
      body: html`<div class="field"><label for="cs-d">Last day *</label><input id="cs-d" name="last_day" type="date" value="${t}"></div>
        <div class="field"><label for="cs-r">Reason *</label><input id="cs-r" name="reason" maxlength="500" placeholder="e.g. Moved to another school"></div>` },
  }[step];
  drawer({
    title: cfg.title,
    body: html`<form id="cs-form" novalidate>${raw(cfg.body)}<div id="cs-prev" class="notice ${cfg.danger ? "warn" : "info"}" aria-live="polite"></div></form>`,
    foot: `<button class="btn" type="button" data-close>Cancel</button><button class="btn ${cfg.danger ? 'danger' : 'primary'}" type="submit" form="cs-form">${cfg.label}</button>`,
    onMount: (d, close) => {
      const form = d.querySelector('#cs-form'); const prev = d.querySelector('#cs-prev');
      const body = () => {
        const v = Object.fromEntries(new FormData(form));
        if (step === 'restart') {
          const sd = DAYS.map((_, i) => i).filter(i => v['d' + i]); DAYS.forEach((_, i) => delete v['d' + i]);
          return { on: v.on, slot_days: sd, slot_time: v.slot_time };
        }
        return v;
      };
      let seq = 0;
      const preview = async () => {
        const my = ++seq;
        try {
          const r = await api('POST', `/api/enrollments/${e.id}/${cfg.url}?preview=1`, body());
          if (my !== seq) return;
          prev.textContent = step === 'pause' ? `${r.classes_removed} scheduled class${r.classes_removed === 1 ? '' : 'es'} from this date will be removed (none are used up). Fees stay as they are.`
            : step === 'restart' ? `${r.classes_left} class${r.classes_left === 1 ? '' : 'es'} left → new end date ${r.end_date ? fmtDate(r.end_date) : '—'}${r.previous_end_date ? ` (was ${fmtDate(r.previous_end_date)})` : ''}.`
              : `${r.classes_removed} scheduled class${r.classes_removed === 1 ? '' : 'es'} after this day will be removed and the course closed (Terminated).`
                + (r.pending.length ? ` Pending fees stay: ${r.pending.map(p => `${feeLabel(p)} ${inr(p.amount)}`).join(', ')}. Mark them Paid or Waive them on the fees list.` : '');
        } catch (err) { if (my === seq) prev.textContent = err.message; }
      };
      form.addEventListener('change', preview); preview();
      onSubmit(form, async () => {
        const r = await api('POST', `/api/enrollments/${e.id}/${cfg.url}`, body());
        close(); toast({ pause: 'Course paused', restart: 'Course restarted', terminate: 'Course terminated' }[step]);
        after && after();
        if (step === 'restart') scheduleForm({ ...r, student_name: s.student_name }, after);
      });
    },
  });
}

function waiveForm(p, after) {
  drawer({
    title: `Waive ${feeLabel(p)} ${inr(p.amount)}`,
    body: html`<form id="wv-form" novalidate><p class="muted">The course was terminated. A waived fee is no longer pending or outstanding. It stays in the history.</p>
      <div class="field"><label for="wv-r">Reason *</label><input id="wv-r" name="reason" maxlength="500"></div></form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="wv-form">Waive fee</button>',
    onMount: (d, close) => onSubmit(d.querySelector('#wv-form'), async v => {
      await api('POST', `/api/payments/${p.id}/waive`, v); close(); toast('Fee waived'); after && after();
    }),
  });
}

// ---------- Direct admission: evaluation class (PT-03) ----------
const COURSE_LIST = ['Starter', 'Reader', 'Writer', 'Malayalam Master'];
function evaluationBlock(e, isMgr) {
  if (!e.evaluation || e.evaluation === 'done') return '';
  if (e.evaluation === 'pending') {
    return `<div class="notice info"><b>Evaluation class.</b> Direct admission: after the first class the teacher records the level and how many classes are needed.
      ${['Active', 'Upcoming'].includes(e.status) ? ' <button class="btn small primary" type="button" data-act="eval">Record evaluation</button>' : ''}</div>`;
  }
  return `<div class="notice warn"><b>Teacher's evaluation:</b> ${esc(e.eval_course)}, ${esc(e.eval_classes)} classes${e.eval_notes ? ' · ' + esc(e.eval_notes) : ''}.
    ${isMgr ? ' <button class="btn small primary" type="button" data-act="eval-apply">Apply and schedule the rest</button> <button class="btn small" type="button" data-act="eval">Change</button>' : ' Waiting for the Manager to apply it.'}</div>`;
}
function evaluationForm(e, after) {
  drawer({
    title: 'Record evaluation',
    body: html`<form id="ev-form" novalidate><p class="muted small">${e.course} · ${e.class_mode} · package so far ${e.total_classes} classes</p>
      <div class="grid2"><div class="field"><label for="ev-c">Level after evaluation *</label><select id="ev-c" name="course">${raw(options(COURSE_LIST, e.eval_course || e.course))}</select></div>
      <div class="field"><label for="ev-n">Classes needed *</label><input id="ev-n" name="classes" type="number" min="1" max="1000" value="${e.eval_classes || e.total_classes}"></div></div>
      <div class="field"><label for="ev-t">Notes</label><textarea id="ev-t" name="notes" rows="3" maxlength="1000">${e.eval_notes || ''}</textarea></div></form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="ev-form">Save evaluation</button>',
    onMount: (d, close) => onSubmit(d.querySelector('#ev-form'), async v => {
      await api('PUT', `/api/enrollments/${e.id}/evaluation`, v); close(); toast('Evaluation saved; the Manager is notified'); after && after();
    }),
  });
}
async function applyEvaluation(e, s, after) {
  const ok = await confirmBox({ title: 'Apply the evaluation?', message: `Course becomes ${e.eval_course} with ${e.eval_classes} classes in total. Then schedule the remaining classes.`, confirmLabel: 'Apply' });
  if (!ok) return;
  try {
    const r = await api('POST', `/api/enrollments/${e.id}/evaluation/apply`, {});
    toast('Evaluation applied'); after && after();
    scheduleForm({ ...r, student_name: s.student_name }, after);
  } catch (err) { toast(err.message, 'error'); }
}
export function materialForm(e, after) {
  drawer({
    title: 'Study material sent',
    body: html`<form id="mt-form" novalidate><p class="small">${e.material_address}</p>
      <div class="field"><label for="mt-r">Courier / tracking</label><input id="mt-r" name="reference" maxlength="120"></div></form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="mt-form">Mark sent</button>',
    onMount: (d, close) => onSubmit(d.querySelector('#mt-form'), async v => {
      await api('PATCH', `/api/enrollments/${e.id}/material`, { status: 'Sent', reference: v.reference }); close(); toast('Marked as sent'); after && after();
    }),
  });
}

// ---------- PT-03: flag, remove, monitor link ----------
/** Monitor page (Links for this family): make and copy, new link, switch off. */
function wireMonitor(box, s, reload) {
  const $ = sel => box.querySelector(sel);
  const monitorUrl = t => `${location.origin}/m/${t}`;
  $('#st-monitor')?.addEventListener('click', async () => {
    try { const r = await api('POST', `/api/students/${s.id}/monitor-link`, {}); await copyText(monitorUrl(r.token), 'Monitor link copied'); reload(); }
    catch (e) { toast(e.message, 'error'); }
  });
  $('#st-monitor-off')?.addEventListener('click', async () => {
    if (!(await confirmBox({ title: 'Switch the monitor link off?', message: 'Anyone with the old link will see "Page not found".', confirmLabel: 'Switch off', danger: true }))) return;
    await api('POST', `/api/students/${s.id}/monitor-link`, { off: true }); toast('Monitor link switched off'); reload();
  });
  $('#st-monitor-new')?.addEventListener('click', async () => {
    const r = await api('POST', `/api/students/${s.id}/monitor-link`, { renew: true }); await copyText(monitorUrl(r.token), 'New monitor link copied (the old one stops working)'); reload();
  });
}

function wireStudentActions(page, s, reload) {
  const $ = sel => page.querySelector(sel);
  for (const b of [$('#st-ww'), $('#st-ww-badge')]) b?.addEventListener('click', () => wellWisherForm(s.id, s.student_name, reload));
  $('#st-flag')?.addEventListener('click', () => {
    if (s.flagged_at) {
      confirmBox({ title: 'Clear the flag?', message: s.flag_note, confirmLabel: 'Clear flag' }).then(async ok => { if (ok) { await api('DELETE', `/api/students/${s.id}/flag`, {}); toast('Flag cleared'); reload(); } });
      return;
    }
    drawer({
      title: `⚑ Flag ${s.student_name}`,
      body: html`<form id="fl-form" novalidate><p class="muted small">A red flag shows on the student and in the Students list (filter ⚑ Flagged). The Admin is alerted.</p>
        <div class="field"><label for="fl-n">What is the concern? *</label><textarea id="fl-n" name="note" rows="3" maxlength="500" placeholder="e.g. Parent unhappy with timing, may leave"></textarea></div></form>`,
      foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn danger" type="submit" form="fl-form">Flag student</button>',
      onMount: (d, close) => onSubmit(d.querySelector('#fl-form'), async v => { await api('POST', `/api/students/${s.id}/flag`, v); close(); toast('Flagged; the Admin is alerted'); reload(); }),
    });
  });
  $('#st-remove')?.addEventListener('click', async () => {
    const p = await api('POST', `/api/students/${s.id}/remove?preview=1`, {});
    drawer({
      title: `Remove ${s.student_name}`,
      body: html`<form id="rm-form" novalidate>
        <div class="notice warn">${p.classes_removed} scheduled class${p.classes_removed === 1 ? '' : 'es'} after today will be cancelled and any open course closed (Terminated).
          Fees and history are kept. The student is hidden from lists (filter: Removed) and the Admin is alerted; the Admin can restore.</div>
        <div class="field"><label for="rm-r">Reason *</label><input id="rm-r" name="reason" maxlength="500" placeholder="e.g. Family moved, stopped classes"></div></form>`,
      foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn danger" type="submit" form="rm-form">Remove student</button>',
      onMount: (d, close) => onSubmit(d.querySelector('#rm-form'), async v => { await api('POST', `/api/students/${s.id}/remove`, v); close(); toast('Student removed; the Admin is alerted'); reload(); }),
    });
  });
  $('#st-restore')?.addEventListener('click', async () => {
    if (!(await confirmBox({ title: `Restore ${s.student_name}?`, message: 'The student shows in lists again. Closed courses stay closed; renew to start a new one.', confirmLabel: 'Restore' }))) return;
    await api('POST', `/api/students/${s.id}/restore`, {}); toast('Student restored'); reload();
  });
}


/** Course finished: the WhatsApp message to send (coupon, community, events link) and the family's answers. */
async function afterCourseBox(box, e, s, reload) {
  if (!box) return;
  let a; try { a = await get(`/api/enrollments/${e.id}/after-course`); } catch { return; }
  if (!a.finished) return;
  const ch = { whatsapp: 'WhatsApp', email: 'Email', call: 'Call' };
  const ev = a.events.optin === 'yes' ? pill('Yes · ' + a.events.channels.map(c => ch[c] || c).join(', '), 'green').__raw
    : a.events.optin === 'no' ? pill('No thanks', '').__raw : pill('Not answered yet', 'amber').__raw;
  box.innerHTML = html`<h3>Course complete · message for the family</h3>
    <div class="msg-preview">${a.message}</div>
    <div class="row tc-btns"><a class="btn primary" id="ac-send-${e.id}" href="https://wa.me/${waDigits(a.phone)}?text=${encodeURIComponent(a.message)}" target="_blank" rel="noopener">Send on WhatsApp</a>
      <button class="btn" type="button" data-ac-copy>Copy</button></div>
    <p class="small muted">${raw((a.sent_at ? `Sent ${esc(fmtStamp(a.sent_at))}${a.sent_by ? ' by ' + esc(a.sent_by) : ''}. ` : 'Not sent yet. ')
      + (a.coupon ? `Coupon <b>${esc(a.coupon.code)}</b>${a.coupon.valid_until ? ' until ' + esc(fmtDate(a.coupon.valid_until)) : ''}. ` : 'No coupon set (Settings → General → After the course). '))}</p>
    <p class="small">Events and workshops: ${raw(ev)}${a.events.email ? ' · ' + esc(a.events.email) : ''}
      · WhatsApp community: ${raw(a.community.joined_at ? pill('Joined', 'green').__raw + ` <button class="btn small" type="button" data-ac-comm="0">Undo</button>` : `${pill('Not marked', '').__raw} <button class="btn small" type="button" data-ac-comm="1">Mark joined</button>`)}</p>`;
  box.classList.remove('hidden');
  const sent = () => api('POST', `/api/enrollments/${e.id}/after-course/sent`, {}).then(() => window.dispatchEvent(new Event('nm:changed'))).catch(() => {});
  box.querySelector(`#ac-send-${e.id}`).addEventListener('click', () => { sent(); setTimeout(reload, 800); });
  box.querySelector('[data-ac-copy]').addEventListener('click', () => { copyText(a.message, 'Message copied'); sent(); });
  box.querySelectorAll('[data-ac-comm]').forEach(b => b.addEventListener('click', async () => {
    await api('POST', `/api/students/${s.id}/community`, { joined: b.dataset.acComm === '1' }); toast('Saved'); reload();
  }));
}
const waDigits = phone => { let d = String(phone || '').replace(/\D/g, '').replace(/^00/, ''); if (d.length === 11 && d.startsWith('0')) d = d.slice(1); if (d.length === 10) d = '91' + d; return d; };

/** Family login: registration, last sign-in, Send sign-in link (WhatsApp), sign out on all phones, what the family added. */
// Links for this family: every link to give a family, in one card (the family login first; the others when needed).
async function familyBox(box, s) {
  const f = await get(`/api/students/${s.id}/family`).catch(() => null);
  if (!f) { box.remove(); return; }
  const L = f.links || {};
  const first = s.student_name.split(' ')[0];
  const monitorUrl = L.monitor ? `${location.origin}/m/${L.monitor.token}` : null;
  const linkState = f.last_link ? `${f.last_link.used_at ? 'used' : f.last_link.expires_at < new Date().toISOString() ? 'expired' : 'not used yet'}` : '';
  // The registration answers sit with the student's Details.
  const facts = page => page && (page.innerHTML = f.registered_at ? `<dt>Date of birth</dt><dd>${f.dob ? esc(fmtDate(f.dob)) : '—'}</dd>
    <dt>Malayalam at home</dt><dd>${f.ml_home ? esc(f.ml_home) : '—'}</dd>
    <dt>Instagram</dt><dd>${f.instagram ? `<a href="https://instagram.com/${esc(f.instagram)}" target="_blank" rel="noopener">@${esc(f.instagram)}</a>` : '—'}</dd>
    <dt>Photo consent</dt><dd>${f.photo_consent ? 'Yes' : 'No'}</dd>` : '');
  facts(document.getElementById('fam-facts'));
  const row = (icon, title, badge, sub, acts, main = false) => `<div class="lk${main ? ' main' : ''}"><span class="lk-ic" aria-hidden="true">${icon}</span>
    <div><b>${title}</b> ${badge}<div class="small muted">${sub}</div></div><div class="lk-act">${acts}</div></div>`;
  // Dec 2026: the family login holds the student page, rating, Pay now, course feedback and leave choices, so only the
  // login (and the Monitor page, for a grandparent or sponsor) are given out here.
  box.innerHTML = `<div class="row"><h2>Links for this family</h2></div>
    ${row('★', 'Family login', f.registered_at ? pill('Registered', 'green').__raw : pill('Not registered', 'amber').__raw,
    `Everything about ${esc(first)} in one place: next class and Join, homework, fees, rating. ${f.last_login_at ? `Last sign-in ${esc(fmtStamp(f.last_login_at))}${f.signed_in_phones ? ` · ${f.signed_in_phones} phone${f.signed_in_phones === 1 ? '' : 's'}` : ''}` : 'Not signed in yet'}${f.last_link ? ` · last link ${esc(fmtStamp(f.last_link.created_at))}, ${linkState}` : ''}`,
    `<button class="btn small primary" type="button" id="fam-link">${f.registered_at ? 'Send sign-in link' : 'Send registration link'}</button>${f.signed_in_phones ? '<button class="btn small" type="button" id="fam-out">Sign out on all phones</button>' : ''}<button class="btn small" type="button" id="fam-hist">Student history</button>`, true)}
    ${row('◉', 'Monitor page', monitorUrl ? pill('On', 'green').__raw : pill('Off', 'grey').__raw,
    monitorUrl ? 'Read-only progress for grandparents or a sponsor. On for every student; the family also sees it in their app (Me → Progress page).' : 'Switched off for this family.',
    monitorUrl ? '<button class="btn small" type="button" id="st-monitor">Copy</button><button class="btn small" type="button" id="st-monitor-new">New link</button><button class="btn small" type="button" id="st-monitor-off">Switch off</button>'
      : '<button class="btn small" type="button" id="st-monitor">Switch on and copy</button>')}
    ${row('👥', 'Class WhatsApp group', f.class_group ? pill('Ready', 'green').__raw : pill('Not made yet', 'amber').__raw,
    f.class_group ? `Parent, teacher and the Nalla Malayalam team. The teacher and the family app show “Class group”.${f.class_group.at ? ` Made ${esc(fmtStamp(f.class_group.at))}.` : ''}`
      : 'Parent, teacher and the Nalla Malayalam team. Make it on your phone, then paste its invite link here.',
    f.class_group ? `<a class="btn small" href="${esc(f.class_group.url)}" target="_blank" rel="noopener">Open</a><button class="btn small" type="button" id="st-group">Change</button>`
      : '<button class="btn small primary" type="button" id="st-group">Make class group</button>')}`;
  box.querySelector('#fam-link').addEventListener('click', () => familyLinkDrawer(s.id, !!f.registered_at, () => familyBox(box, s)));
  box.querySelector('#fam-hist').addEventListener('click', () => get(`/api/students/${s.id}/history`).then(h => drawer({ title: `Student history · ${s.student_name}`, body: historyList(h) })));
  box.querySelector('#fam-out')?.addEventListener('click', async () => {
    if (!(await confirmBox({ title: 'Sign out on all phones?', message: 'The family will need a new sign-in link to see their page again.', confirmLabel: 'Sign out' }))) return;
    await api('POST', `/api/students/${s.id}/family-signout`, {}); toast('Signed out on all phones'); familyBox(box, s);
  });
  wireMonitor(box, s, () => familyBox(box, s));
  box.querySelector('#st-group')?.addEventListener('click', () => classGroupForm(s, () => familyBox(box, s)));
}

/** Class WhatsApp group helper: group name, who to add, a welcome message, then paste the invite link. */
async function classGroupForm(s, after) {
  let g; try { g = await get(`/api/students/${s.id}/class-group`); } catch (e) { toast(e.message, 'error'); return; }
  drawer({
    title: 'Class WhatsApp group',
    body: html`<form id="cg-form" novalidate>
      <p class="small muted">WhatsApp only lets green-tick business accounts make groups from an app, so this takes a minute on your phone:</p>
      <ol class="cg-steps">
        <li>In WhatsApp: <b>New group</b>, named <span class="cg-name">${g.name}</span> <button class="linkbtn" type="button" data-copy="name">Copy name</button></li>
        <li>Add these people:<ul class="cg-mem">${raw(g.members.map(m => `<li>${esc(m.who)} · <b>${esc(m.phone || 'number not saved')}</b></li>`).join(''))}</ul></li>
        <li>Send the welcome message <button class="linkbtn" type="button" data-copy="msg">Copy message</button><div class="pre-line msg-box small">${g.message}</div></li>
        <li>Group info → <b>Invite via link</b> → copy the link and paste it here:</li>
      </ol>
      <div class="field"><label for="cg-url">Group invite link</label><input id="cg-url" name="url" inputmode="url" placeholder="https://chat.whatsapp.com/…" value="${g.url || ''}"></div>
    </form>`,
    foot: `${g.url ? '<button class="btn danger" type="button" id="cg-rm">Remove link</button>' : ''}<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="cg-form">Save link</button>`,
    onMount: (d, close) => {
      d.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', () => copyText(b.dataset.copy === 'name' ? g.name : g.message, 'Copied')));
      d.querySelector('#cg-rm')?.addEventListener('click', async () => { await api('PUT', `/api/students/${s.id}/class-group`, { url: '' }); close(); toast('Link removed'); after(); });
      onSubmit(d.querySelector('#cg-form'), async v => { await api('PUT', `/api/students/${s.id}/class-group`, v); close(); toast('Class group saved'); after(); });
    },
  });
}

/** The registration / sign-in link as a WhatsApp message (after admission, and from the Family login box). */
export async function familyLinkDrawer(studentId, registered, after) {
  try {
    const r = await api('POST', `/api/students/${studentId}/family-link`, {});
    drawer({
      title: registered ? 'Send sign-in link' : 'Send registration link',
      body: html`<p class="small muted">To ${r.phone}. Any older link stops working.${registered ? '' : ' The family checks their details, fills in the rest and gets their own login.'}</p><div class="pre-line msg-box">${r.message}</div>`,
      foot: `<button class="btn" type="button" id="fl-copy">Copy message</button><a class="btn primary" href="https://wa.me/${waDigits(r.phone)}?text=${encodeURIComponent(r.message)}" target="_blank" rel="noopener">Open WhatsApp</a>`,
      onMount: dlg => dlg.querySelector('#fl-copy').addEventListener('click', () => copyText(r.message, 'Message copied — paste it in WhatsApp')),
    });
    after && after();
  } catch (e) { toast(e.message, 'error'); }
}
