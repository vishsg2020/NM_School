import { partText } from './leave.js';
import { MONTHS_LONG as MONTHS } from '../shared.js';
import { renderMyClasses } from './my-classes.js';
import {
  state, api, get, esc, html, raw, pill, fmtDate, fmtTime, fmtDT, table, drawer, onSubmit, options, opt, teacherOptions,
  setQuery, can, toast, todayLocal, addDays, stateBox, ApiError, WEEKDAYS, starInput, wireStars, starsText, feedbackUrl, copyText,
  linkedFilters, wireLinked, clearLinked,
} from '../core.js';

const STATUSES = ['Scheduled', 'Completed', 'Cancelled', 'Student Absent', 'Teacher Absent', 'Rescheduled'];
const OUTCOMES = ['Completed', 'Student Absent', 'Teacher Absent', 'Cancelled']; // CA-02: what can be recorded
const KEYS = ['q', 'student', 'teacher', 'status', 'date', 'date_from', 'date_to'];
const VIEW_KEY = 'nm.classes.view';
const savedView = () => { try { return localStorage.getItem(VIEW_KEY); } catch { return null; } };
const saveView = v => { try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ } };

export async function renderActivity(page, { query }) {
  // Teachers (Dec 2026): My classes, updated a day at a time; the full list is the "All classes" tab.
  const teacherView = state.me && state.me.access_role === 'teacher';
  if (teacherView && query.tab !== 'all') return renderMyClasses(page, { query });
  const f = Object.fromEntries(KEYS.map(k => [k, query[k] || '']));
  const isMgr = can('manager');
  const view = (query.view || savedView() || 'list') === 'month' ? 'month' : 'list';
  saveView(view);
  const month = /^\d{4}-\d{2}$/.test(query.month || '') ? query.month : (f.date || todayLocal()).slice(0, 7);
  const students = await get('/api/students');
  const linked = linkedFilters(query, isMgr && view === 'list' ? ['sales_rep', 'format'] : []);
  page.innerHTML = html`<div class="page-head"><div><h1>Class Activity</h1>
    <div class="sub">Record attendance, topics, homework and progress. Completing a class counts it once against the package.</div></div>
    <div class="actions"><div class="seg" role="radiogroup" aria-label="View">
      <label><input type="radio" name="view" value="list" ${view === 'list' ? 'checked' : ''}><span>List</span></label>
      <label><input type="radio" name="view" value="month" ${view === 'month' ? 'checked' : ''}><span>Month</span></label>
    </div></div></div>
    ${raw(teacherView ? '<nav class="tabs" aria-label="My classes"><a class="tab" href="#/classes">By day</a><a class="tab" href="#/classes?tab=update">To update</a><a class="tab on" href="#/classes?tab=all">All classes</a></nav>' : '')}
    <form class="filters" id="cf" role="search" aria-label="Filter classes">${raw(teacherView ? '<input type="hidden" name="tab" value="all">' : '')}
      <div class="field"><label for="c-student">Student</label><select id="c-student" name="student">${raw(options(students.map(s => [s.id, s.student_name + ' (' + s.lead_id + ')']), f.student, 'All students'))}</select></div>
      ${raw(isMgr ? `<div class="field"><label for="c-teacher">Teacher</label><select id="c-teacher" name="teacher">${opt('', 'All teachers', f.teacher)}${teacherOptions(f.teacher, { activeOnly: false, blank: null })}</select></div>` : '')}
      <div class="field"><label for="c-status">Status</label><select id="c-status" name="status">${raw(opt('', 'All statuses', f.status) + opt('needs_update', 'Past, not yet updated', f.status) + options(STATUSES, f.status))}</select></div>
      ${raw(view === 'list' ? html`<div class="field"><label for="c-date">Date</label><input id="c-date" name="date" type="date" value="${f.date}"></div>
      <div class="field"><label for="c-from">From</label><input id="c-from" name="date_from" type="date" value="${f.date_from}"></div>
      <div class="field"><label for="c-to">To</label><input id="c-to" name="date_to" type="date" value="${f.date_to}"></div>` : '')}
      <div class="field grow"><label for="c-q">Search</label><input id="c-q" name="q" type="search" value="${f.q}" placeholder="Class ID, student, Lead ID"></div>
      ${raw(linked.hidden)}
      <button class="btn" type="button" id="c-clear">Clear filters</button>
    </form>
    ${raw(linked.note)}
    <p class="result-count" id="c-count" aria-live="polite"></p>
    <div id="c-list">${raw(stateBox('loading'))}</div>`;
  const form = page.querySelector('#cf'); const list = page.querySelector('#c-list');
  let rows = []; let seq = 0;
  page.querySelectorAll('[name=view]').forEach(r => r.addEventListener('change', () => {
    saveView(r.value);
    const d = Object.fromEntries(new FormData(form));
    const keep = Object.entries(d).filter(([k, v]) => v && !['date', 'date_from', 'date_to'].includes(k));
    location.hash = '#/classes?' + new URLSearchParams([...keep, ['view', r.value], ...(r.value === 'month' ? [['month', month]] : [])]);
  }));
  if (view === 'month') {
    const loadMonth = () => monthView(page, list, form, month, isMgr);
    form.addEventListener('input', () => loadMonth());
    form.addEventListener('submit', e => { e.preventDefault(); loadMonth(); });
    page.querySelector('#c-clear').addEventListener('click', () => { form.querySelectorAll('input,select').forEach(x => { x.value = ''; }); loadMonth(); });
    list.addEventListener('click', e => {
      const b = e.target.closest('[data-open]'); if (b) location.hash = `#/class/${b.dataset.open}`;
    });
    await loadMonth();
    return;
  }
  async function load() {
    const d = Object.fromEntries(new FormData(form)); setQuery({ ...d, view: 'list' });
    const my = ++seq;
    try {
      rows = await get('/api/classes?' + new URLSearchParams(Object.entries(d).filter(([, v]) => v)));
      if (my !== seq) return;
      const n = Object.values(d).filter(Boolean).length;
      page.querySelector('#c-count').textContent = `${rows.length} class${rows.length === 1 ? '' : 'es'}${n ? ' match the filters' : ''}`;
      list.innerHTML = table([
        { label: 'Class ID', cell: r => `<button class="linkbtn" type="button" data-open="${r.id}">${esc(r.class_code)}</button>` },
        { label: 'When', cell: r => `<span class="nowrap">${esc(fmtDate(r.scheduled_at))}</span><span class="sub">${esc(fmtTime(r.scheduled_at.slice(11)))} · ${r.duration_min} min</span>` },
        { label: 'Student', cell: r => `${isMgr ? `<a href="#/student/${r.student_id}">${esc(r.student_name)}</a>` : esc(r.student_name)}<span class="sub">${esc(r.course)} · ${esc(r.format)}</span>` },
        ...(isMgr ? [{ label: 'Teacher', cell: r => esc(r.teacher_name) }] : []),
        { label: 'Status', cell: r => pill(r.status).__raw + (r.attendance ? ' ' + pill(r.attendance).__raw : '')
          + (r.feedback_rating ? `<span class="sub">Parent ${starsText(r.feedback_rating)}</span>` : r.feedback_token && !r.feedback_at ? '<span class="sub">Feedback link sent</span>' : '') },
        { label: 'Family joined', cell: r => joinedText(r) },
        { label: 'Topics', cell: r => esc(r.topics || '—') },
        { label: 'Remaining', cls: 'num', cell: r => `${r.remaining_classes} <span class="sub">of ${r.total_classes}</span>` },
        { label: 'Actions', cls: 'cell-actions', cell: r => `${r.status === 'Scheduled' && r.meet_link && r.scheduled_at.slice(0, 10) >= todayLocal() ? `<a class="btn small primary" href="${esc(r.meet_link)}" target="_blank" rel="noopener">Join Meet</a> ` : ''}<button class="btn small ${r.status === 'Scheduled' && !r.meet_link ? 'primary' : ''}" type="button" data-open="${r.id}">${r.status === 'Scheduled' ? 'Update class' : 'View'}</button>`
          + (r.status === 'Scheduled' ? ` <details class="rowmenu"><summary class="btn small" aria-label="More actions for ${esc(r.class_code)}">⋯</summary><div class="rowmenu-list">
              <button type="button" data-change="${r.id}">Change date / time${isMgr ? ' / teacher' : ''}</button>
              <button type="button" class="danger-text" data-del="${r.id}">Delete this class</button></div></details>` : '') },
      ], rows, n ? { empty: 'No classes match these filters', emptyHint: ' Try clearing a filter.' } : { empty: 'No classes yet', emptyHint: ' Schedule classes from a student profile.' });
    } catch (e) { if (my === seq) list.innerHTML = stateBox('error', 'Could not load classes', e.message); }
  }
  let t;
  form.addEventListener('input', e => { clearTimeout(t); t = setTimeout(load, e.target.type === 'search' ? 250 : 0); });
  form.addEventListener('submit', e => { e.preventDefault(); load(); });
  wireLinked(page, load);
  page.querySelector('#c-clear').addEventListener('click', () => { clearLinked(page); form.querySelectorAll('input,select').forEach(x => { x.value = ''; }); load(); });
  list.addEventListener('click', e => {
    const del = e.target.closest('[data-del]');
    if (del) { del.closest('details')?.removeAttribute('open'); deleteClass(rows.find(r => String(r.id) === del.dataset.del), load); return; }
    const ch = e.target.closest('[data-change]');
    if (ch) { ch.closest('details')?.removeAttribute('open'); get('/api/classes/' + ch.dataset.change).then(c => changeForm(c, load)).catch(err => toast(err.message, 'error')); return; }
    const b = e.target.closest('[data-open]');
    if (b) { b.closest('details')?.removeAttribute('open'); location.hash = `#/class/${b.dataset.open}`; }
  });
  await load();
  if (query.open) { location.replace(`#/class/${encodeURIComponent(query.open)}`); return; } // old links: the class page
}

/** Month grid (Mon–Sun) of classes, plus pre-tests when no student/status filter is set. */
async function monthView(page, list, form, month, isMgr) {
  const d = Object.fromEntries(new FormData(form));
  setQuery({ ...d, view: 'month', month });
  const first = `${month}-01`;
  const lead = (new Date(first + 'T00:00:00Z').getUTCDay() + 6) % 7; // days before the 1st back to Monday
  const gridStart = addDays(first, -lead);
  const [y, m] = month.split('-').map(Number);
  const last = addDays(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`, -1);
  const tail = (7 - ((lead + Number(last.slice(8))) % 7)) % 7;
  const gridEnd = addDays(last, tail);
  const prev = addDays(first, -1).slice(0, 7); const next = addDays(last, 1).slice(0, 7);
  list.innerHTML = stateBox('loading');
  const qs = new URLSearchParams(Object.entries({ ...d, date_from: gridStart, date_to: gridEnd, order: 'asc' }).filter(([, v]) => v));
  const [classes, pretests, marks] = await Promise.all([
    get('/api/classes?' + qs),
    d.student || d.status ? Promise.resolve([]) : get(`/api/candidates?date_from=${gridStart}&date_to=${gridEnd}${isMgr && d.teacher ? '&teacher=' + d.teacher : ''}`).catch(() => []),
    get(`/api/calendar/marks?from=${gridStart}&to=${gridEnd}${isMgr && d.teacher ? '&teacher=' + d.teacher : ''}`).catch(() => ({ holidays: [], leave: [] })),
  ]);
  page.querySelector('#c-count').textContent = `${classes.filter(c => c.scheduled_at.startsWith(month)).length} classes in ${MONTHS[m - 1]} ${y}`;
  const today = todayLocal();
  const byDay = new Map();
  const add = (day, ev) => { if (!byDay.has(day)) byDay.set(day, []); byDay.get(day).push(ev); };
  for (const c of classes) {
    const late = c.status === 'Scheduled' && c.scheduled_at.slice(0, 10) < today;
    const cls = c.status === 'Completed' ? 'done' : ['Cancelled', 'Student Absent', 'Teacher Absent', 'Rescheduled'].includes(c.status) ? 'cancel' : late ? 'late' : 'sched';
    add(c.scheduled_at.slice(0, 10), { at: c.scheduled_at, html: `<button type="button" class="mev ${cls}" data-open="${c.id}" title="${esc(`${c.class_code} · ${c.student_name} · ${c.status}${isMgr ? ' · ' + c.teacher_name : ''}`)}">${esc(fmtTime(c.scheduled_at.slice(11)))} ${esc(c.student_name.split(' ')[0])}${isMgr && !d.teacher ? ' · ' + esc(c.teacher_name.replace(/^Demo Teacher /, '').split(' ')[0]) : ''}${late ? ' · not updated' : ''}</button>` });
  }
  for (const p of pretests) {
    if (!p.pretest_at || p.status === 'Cancelled') continue;
    add(p.pretest_at.slice(0, 10), { at: p.pretest_at, html: `<a class="mev pre" href="#/candidate/${p.id}">${esc(fmtTime(p.pretest_at.slice(11)))} Pre-test ${esc(p.student_name.split(' ')[0])}</a>` });
  }
  const MAX = 3;
  let cells = '';
  for (let day = gridStart; day <= gridEnd; day = addDays(day, 1)) {
    const evs = (byDay.get(day) || []).sort((a, b) => a.at.localeCompare(b.at));
    const out = !day.startsWith(month);
    const hol = marks.holidays.find(h => h.date === day);
    const lv = marks.leave.filter(l => l.date_from <= day && day <= l.date_to && l.status === 'approved');
    cells += `<div class="mday ${out ? 'out' : ''} ${day === today ? 'today' : ''} ${hol && hol.decision === 'closed' ? 'hol' : ''}" aria-label="${esc(fmtDate(day))}"><div class="mnum">${Number(day.slice(8))}</div>
      ${hol ? `<span class="cal-mark ${hol.decision === 'closed' ? '' : 'open'}" title="${esc(hol.name)}">${esc(hol.name)}</span>` : ''}
      ${lv.length ? `<span class="cal-mark leave" title="${esc(lv.map(l => l.teacher_name).join(', '))} on leave">${lv.length === 1 ? esc(lv[0].teacher_name.split(' ').slice(-2).join(' ')) : lv.length + ' teachers'} on leave</span>` : ''}
      ${evs.slice(0, MAX).map(e => e.html).join('')}
      ${evs.length ? `<a class="mcount" href="#/classes?view=list&date=${day}${d.teacher ? '&teacher=' + d.teacher : ''}" aria-label="${evs.length} on ${esc(fmtDate(day))}">${evs.length}</a>` : ''}
      ${evs.length > MAX ? `<a class="mmore" href="#/classes?view=list&date=${day}${d.teacher ? '&teacher=' + d.teacher : ''}">+${evs.length - MAX} more</a>` : ''}</div>`;
  }
  list.innerHTML = `<div class="mhead"><a class="btn small" href="#/classes?view=month&month=${prev}" aria-label="Previous month">‹</a>
      <h2>${MONTHS[m - 1]} ${y}</h2><a class="btn small" href="#/classes?view=month&month=${next}" aria-label="Next month">›</a>
      <a class="btn small" href="#/classes?view=month&month=${today.slice(0, 7)}">Today</a></div>
    <div class="month-grid">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(w => `<div class="mdn">${w}</div>`).join('')}${cells}</div>
    <div class="mlegend"><span><i class="sched"></i>Scheduled</span><span><i class="done"></i>Completed</span><span><i class="late"></i>Past, not updated</span><span><i class="cancel"></i>Cancelled / absent</span><span><i class="pre"></i>Pre-test</span><span><i class="holk"></i>Holiday / leave</span></div>`;
  // keep current filters on the month arrows
  const extra = Object.entries(d).filter(([, v]) => v).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join('');
  list.querySelectorAll('.mhead a').forEach(a => { a.href += extra; });
}

/** Delete one Scheduled class (asks for a reason; kept in the enrollment history). */
export function deleteClass(c, after) {
  drawer({
    title: 'Delete this class?',
    body: html`<form id="del-form" novalidate>
      <p><strong>${c.class_code}</strong> · ${c.student_name} · ${fmtDT(c.scheduled_at)}</p>
      <p class="muted small">The class is removed from the schedule. It was not completed, so the package count does not change.</p>
      <div class="field"><label for="del-r">Reason *</label><input id="del-r" name="reason" maxlength="500" placeholder="e.g. Parent asked to skip this week"></div>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn danger" type="submit" form="del-form">Delete class</button>',
    onMount: (d, close) => onSubmit(d.querySelector('#del-form'), async v => {
      if (!v.reason.trim()) throw Object.assign(new Error('Give a short reason'), { data: { field: 'Reason *' } });
      await api('DELETE', `/api/classes/${c.id}`, { reason: v.reason });
      close(); toast(`${c.class_code} deleted`); after && after();
    }),
  });
}

/** The family's "Join class" tap on the student page: on time, minutes late, or not via the page. */
const mins = t => Number(t.slice(11, 13)) * 60 + Number(t.slice(14, 16));
export function joinedText(r) {
  if (r.family_joined_at) {
    const late = r.family_joined_at.slice(0, 10) === r.scheduled_at.slice(0, 10) ? mins(r.family_joined_at) - mins(r.scheduled_at) : 0;
    return late > 2 ? `<span class="joined-late">${fmtTime(r.family_joined_at.slice(11, 16))} · ${late} min late</span>` : `<span class="joined-ok">✓ ${fmtTime(r.family_joined_at.slice(11, 16))} · on time</span>`;
  }
  if (!r.meet_link || r.status === 'Scheduled' && r.scheduled_at.slice(0, 10) >= todayLocal()) return '<span class="muted">—</span>';
  return ['Completed', 'Scheduled'].includes(r.status) ? '<span class="muted">not via the page</span>' : '<span class="muted">—</span>';
}

export async function activityForm(id, after) {
  const c = await get('/api/classes/' + id);
  const isMgr = can('manager');
  const lockedStatus = c.status === 'Completed' && !isMgr;
  // CA-02: the list only says what happened. A class stays Scheduled until one is chosen; old "Rescheduled" rows are read-only.
  const legacy = c.status === 'Rescheduled';
  const statusOpts = lockedStatus ? ['Completed'] : OUTCOMES;
  // From Start class: "Did the family join?" Yes → Completed; Not in the class → Student absent (the teacher can change it).
  const suggested = c.join_confirmed === 'yes' ? 'Completed' : c.join_confirmed === 'no' ? 'Student Absent' : '';
  drawer({
    title: `${c.class_code} · ${c.student_name}`,
    body: html`<form id="act-form" novalidate>
      <dl class="facts">
        <dt>Scheduled</dt><dd>${fmtDT(c.scheduled_at)} · ${c.duration_min} min · ${c.format}</dd>
        <dt>Teacher</dt><dd>${c.teacher_name}</dd>
        <dt>Course</dt><dd>${c.course} · Lead ${c.lead_id}</dd>
        <dt>Package</dt><dd>${c.completed_classes} completed · <strong>${c.remaining_classes} remaining</strong> of ${c.total_classes}</dd>
        ${raw(c.recorded_at ? `<dt>Last recorded</dt><dd>${esc(c.recorded_by_name)} · ${esc(new Date(c.recorded_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }))}</dd>` : '')}
      </dl>
      ${raw(c.family_joined_at ? `<p class="notice info">The family tapped <b>Join class</b> on their student page at ${esc(fmtTime(c.family_joined_at.slice(11, 16)))}${(() => { const l = c.family_joined_at.slice(0, 10) === c.scheduled_at.slice(0, 10) ? mins(c.family_joined_at) - mins(c.scheduled_at) : 0; return l > 2 ? ` (${l} min late)` : ''; })()}.</p>` : '')}
      <div class="row act-tools">${raw(c.status === 'Scheduled' ? `<button class="btn small" type="button" id="a-change">Change date / time${isMgr ? ' / teacher' : ''}</button>` : '')}${raw(isMgr && c.status !== 'Scheduled' && !legacy ? '<button class="btn small" type="button" id="a-reopen">Reopen class</button>' : '')}</div>
      <div class="grid2">
        <div class="field"><label for="a-st">What happened?</label>${raw(legacy
          ? `<input id="a-st" value="Rescheduled" disabled><input type="hidden" name="status" value="">`
          : `<select id="a-st" name="status" ${lockedStatus ? 'disabled' : ''}>${options(statusOpts, c.status === 'Scheduled' ? suggested : c.status, c.status === 'Scheduled' ? 'Choose… (not held yet)' : undefined)}</select>`)}
          ${raw(c.status === 'Scheduled' && suggested ? '<div class="hint">Filled in from your answer to “Did the family join?”. Change it if needed.</div>' : '')}
          ${raw(lockedStatus ? '<div class="hint">Completed classes can only be changed by the Manager.</div>'
            : legacy ? '<div class="hint">An older record. Classes are now moved with Change date / time.</div>'
              : c.status === 'Scheduled' ? '<div class="hint">Leave on Choose… to save notes before the class; it stays Scheduled.</div>' : '')}</div>
        <div class="field"><label for="a-att">Attendance</label><select id="a-att" name="attendance">${raw(options(['Present', 'Late', 'Absent'], c.attendance, 'Not recorded'))}</select></div>
      </div>
      <fieldset id="notice-box" class="hidden"><legend id="notice-q">Did the family tell us in advance? *</legend>
        <label class="check"><input type="radio" name="absence_notice" value="Yes" ${c.absence_notice === 'Yes' ? 'checked' : ''}> <span id="notice-yes">Yes, informed before the class</span></label>
        <label class="check"><input type="radio" name="absence_notice" value="No" ${c.absence_notice === 'No' ? 'checked' : ''}> No notice</label>
        <p class="small muted" id="notice-hint"></p>
      </fieldset>
      <div class="field"><label for="a-top">Topics covered</label><textarea id="a-top" name="topics">${c.topics}</textarea></div>
      <div class="field"><label for="a-hw">Homework</label><textarea id="a-hw" name="homework">${c.homework}</textarea></div>
      <div class="field"><label for="a-prog">Learning progress</label><textarea id="a-prog" name="progress" placeholder="What the student can now do">${c.progress}</textarea></div>
      <div class="field"><label for="a-notes">Notes</label><textarea id="a-notes" name="notes">${c.notes}</textarea></div>
      <fieldset id="rate-box"><legend>Student in this class</legend>
        ${raw(starInput('rating_participation', 'Participation', c.rating_participation))}
        ${raw(starInput('rating_homework', 'Homework done', c.rating_homework))}
        ${raw(starInput('rating_progress', 'Progress today', c.rating_progress))}
        <div class="field"><label for="a-pnote">Note for parent <span class="muted small">(shown on their feedback page)</span></label><input id="a-pnote" name="parent_note" maxlength="500" value="${c.parent_note}" placeholder="e.g. Great improvement in reading speed!"></div>
      </fieldset>
      ${raw(c.status === 'Completed' ? `<div class="fb-box" id="fb-box">${c.feedback_at
        ? (c.feedback_rating ? `<div class="q">Parent feedback · ${esc(new Date(c.feedback_at).toLocaleDateString('en-IN'))}</div>${starsText(c.feedback_rating)}${c.feedback_tags ? ` · ${esc(c.feedback_tags)}` : ''}${c.feedback_comment ? `<div>“${esc(c.feedback_comment)}”</div>` : ''}` : '<div class="q">Parent feedback received.</div>')
        : `<div class="row"><span>${c.feedback_token ? 'Feedback link created, not answered yet.' : 'Ask the parent how the class went.'}</span><span class="spacer"></span><button class="btn small" type="button" id="fb-link">Copy feedback link for parent</button></div>`}</div>` : '')}
      ${raw(isMgr && c.status === 'Completed' ? '<div class="field"><label for="a-reason">Reason for correction</label><input id="a-reason" name="reason" maxlength="500"></div>' : '')}
      <div id="ack-box"></div>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="act-form">Save class</button>',
    onMount: (d, close) => {
      const form = d.querySelector('#act-form');
      const st = form.querySelector('#a-st'); const att = form.querySelector('#a-att');
      d.querySelector('#a-change')?.addEventListener('click', () => { close(); changeForm(c, after); });
      d.querySelector('#a-reopen')?.addEventListener('click', () => { close(); reopenForm(c, after); });
      wireStars(form);
      const rateBox = form.querySelector('#rate-box');
      const syncRate = () => rateBox.classList.toggle('hidden', !['Completed'].includes(st.value) && !c.rating_participation);
      st.addEventListener('change', syncRate); syncRate();
      // Missed class: ask whether notice was given (extra charges for students; fines for teachers).
      const noticeBox = form.querySelector('#notice-box');
      const syncNotice = () => {
        const s = st.value; noticeBox.classList.toggle('hidden', !['Student Absent', 'Teacher Absent'].includes(s));
        const student = s === 'Student Absent';
        form.querySelector('#notice-q').textContent = student ? 'Did the family tell us in advance? *' : 'Did the teacher give at least 10 minutes\' notice? *';
        form.querySelector('#notice-yes').textContent = student ? 'Yes, informed before the class' : 'Yes, at least 10 minutes before';
        form.querySelector('#notice-hint').textContent = student
          ? 'Counts as notice only if the family told us at least 1 day before. The missed class does not use up the package: a make-up class is added at the end and the end date moves. After 2 misses without notice, further ones are charged.'
          : 'A make-up class is added at the end. Counts as an emergency absence on the teacher pay statement.';
      };
      st.addEventListener('change', syncNotice); syncNotice();
      d.querySelector('#fb-link')?.addEventListener('click', async ev => {
        try {
          const r = await api('POST', `/api/classes/${c.id}/feedback-link`);
          const first = c.student_name.split(' ')[0];
          await copyText(`Hi! How was ${first}'s Malayalam class on ${fmtDT(c.scheduled_at)}? Please rate it here (takes 10 seconds): ${feedbackUrl(r.token)}`, 'Feedback message copied — paste it in WhatsApp');
          ev.target.textContent = 'Copy again';
        } catch (e) { toast(e.message, 'error'); }
      });
      st.addEventListener('change', () => {
        if (st.value === 'Completed' && !att.value) att.value = 'Present';
        if (st.value === 'Student Absent') att.value = 'Absent';
      });
      onSubmit(form, async v => {
        if (!v.status) v.status = c.status; // nothing chosen: the class keeps its status (Scheduled)
        const body = { attendance: v.attendance || null, topics: v.topics, homework: v.homework, progress: v.progress, notes: v.notes, reason: v.reason,
          rating_participation: v.rating_participation ?? null, rating_homework: v.rating_homework ?? null, rating_progress: v.rating_progress ?? null, parent_note: v.parent_note };
        if (!lockedStatus && !legacy) body.status = v.status;
        if (['Student Absent', 'Teacher Absent'].includes(v.status)) {
          if (!v.absence_notice && v.status !== c.status) throw new Error(v.status === 'Student Absent' ? 'Say whether the family told us in advance' : 'Say whether the teacher gave notice');
          if (v.absence_notice) body.absence_notice = v.absence_notice;
        }
        if (body.status === 'Completed' && !['Present', 'Late'].includes(body.attendance)) throw new Error('A Completed class needs attendance Present or Late');
        const r = await api('PATCH', `/api/classes/${c.id}`, body);
        close();
        toast(r.status === 'Completed' && c.status !== 'Completed' ? `Class completed · ${r.remaining_classes} remaining` : 'Class saved');
        after && after();
        if (r.status === 'Completed' && c.status !== 'Completed') offerFeedback(r);
      });
    },
  });
}

/** CA-02: change a scheduled class's date, time, length or (Manager) teacher, on its own. */
export function changeForm(c, after) {
  const isMgr = can('manager');
  drawer({
    title: `Change ${c.class_code} · ${c.student_name}`,
    body: html`<form id="chg-form" novalidate>
      <p class="muted small">Now: ${fmtDT(c.scheduled_at)} · ${c.duration_min} min · ${c.teacher_name}</p>
      <div class="grid2">
        <div class="field"><label for="chg-d">New date *</label><input id="chg-d" name="new_date" type="date" value="${c.scheduled_at.slice(0, 10)}"></div>
        <div class="field"><label for="chg-t">New time (IST) *</label><input id="chg-t" name="new_time" type="time" value="${c.scheduled_at.slice(11, 16)}"></div>
      </div>
      <div class="grid2">
        <div class="field"><label for="chg-m">Minutes</label><input id="chg-m" name="duration_min" type="number" min="5" max="240" value="${c.duration_min}"></div>
        ${raw(isMgr ? `<div class="field"><label for="chg-teach">Teacher</label><select id="chg-teach" name="new_teacher">${teacherOptions(c.teacher_id, { mode: c.format, blank: null })}</select><div class="hint">A substitute for this class only; the course keeps its regular teacher.</div></div>` : '')}
      </div>
      <div class="field"><label for="chg-r">Reason</label><input id="chg-r" name="reason" maxlength="500" placeholder="e.g. Parent asked to move to Saturday"></div>
      <div id="chg-ack"></div>
      <div class="row"><span class="spacer"></span><button class="btn small danger" type="button" id="chg-del">Delete this class</button></div>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="chg-form">Save change</button>',
    onMount: (d, close) => {
      d.querySelector('#chg-del').addEventListener('click', () => { close(); deleteClass(c, after); });
      let ack = false;
      onSubmit(d.querySelector('#chg-form'), async v => {
        if (!v.new_date || !v.new_time) throw new Error('Choose the new date and time');
        const body = { scheduled_at: `${v.new_date}T${v.new_time}`, duration_min: v.duration_min, reason: v.reason, acknowledge_warnings: ack };
        if (v.new_teacher && Number(v.new_teacher) !== c.teacher_id) body.teacher_id = v.new_teacher;
        if (body.scheduled_at === c.scheduled_at && Number(v.duration_min) === c.duration_min && !body.teacher_id) throw new Error('Nothing has changed');
        try {
          await api('PATCH', `/api/classes/${c.id}`, body);
        } catch (e) {
          if (e instanceof ApiError && e.data.code === 'NEEDS_ACK') { ack = true; d.querySelector('#chg-ack').innerHTML = warnBox(e.data, 'Save again to move the class anyway.'); return; }
          throw e;
        }
        close(); toast(`${c.class_code} moved to ${fmtDT(body.scheduled_at)}`); after && after();
      });
    },
  });
}

/** Manager: put a recorded class back to Scheduled (e.g. completed by mistake). */
function reopenForm(c, after) {
  drawer({
    title: `Reopen ${c.class_code}`,
    body: html`<form id="ro-form" novalidate><p>${c.student_name} · ${fmtDT(c.scheduled_at)} · now <strong>${c.status}</strong></p>
      <p class="muted small">The class goes back to Scheduled and its attendance is cleared.${c.status === 'Completed' ? ' It no longer counts as used from the package.' : ''} Notes and topics are kept.</p>
      <div class="field"><label for="ro-r">Reason *</label><input id="ro-r" name="reason" maxlength="500" placeholder="e.g. Marked on the wrong class"></div></form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="ro-form">Reopen class</button>',
    onMount: (d, close) => onSubmit(d.querySelector('#ro-form'), async v => {
      if (!v.reason.trim()) throw Object.assign(new Error('Give a short reason'), { data: { field: 'Reason *' } });
      await api('PATCH', `/api/classes/${c.id}`, { status: 'Scheduled', reason: v.reason });
      close(); toast(`${c.class_code} reopened`); after && after();
    }),
  });
}

/** Right after a class is completed: offer the parent's feedback link. */
export function offerFeedback(c) {
  drawer({
    title: 'Class completed',
    body: `<p><strong>${esc(c.student_name)}</strong> · ${esc(fmtDT(c.scheduled_at))}</p>
      <p>${c.remaining_classes} class${c.remaining_classes === 1 ? '' : 'es'} remaining in the package.</p>
      ${c.family_registered ? `<div class="fb-box"><p>The family uses their family home, so they'll be asked to rate this class there. No need to send anything.</p>
      <button class="btn small" type="button" id="fb-copy">Copy a rating message anyway</button></div>`
    : `<div class="fb-box"><p>Send the parent a quick rating link (no login, about 10 seconds). Copy the message and paste it into WhatsApp.</p>
      <button class="btn primary" type="button" id="fb-copy">Copy feedback message</button></div>`}
      ${c.remaining_classes === 0 ? '<p class="notice info">This was the last class. You can now send the course feedback link and write the end-of-course report on the student profile.</p>' : ''}`,
    foot: '<button class="btn" type="button" data-close>Done</button>',
    onMount: d => d.querySelector('#fb-copy').addEventListener('click', async ev => {
      try {
        const r = await api('POST', `/api/classes/${c.id}/feedback-link`);
        await copyText(`Hi! How was ${c.student_name.split(' ')[0]}'s Malayalam class on ${fmtDT(c.scheduled_at)}? Please rate it here (takes 10 seconds): ${feedbackUrl(r.token)}`, 'Feedback message copied — paste it in WhatsApp');
        ev.target.textContent = 'Copy again';
      } catch (e) { toast(e.message, 'error'); }
    }),
  });
}

function warnBox(data, tail) {
  const items = [...(data.general || []), ...(data.results || []).flatMap(r => r.warnings.map(w => `${fmtDT(r.scheduled_at)}: ${w}`))];
  return `<div class="notice warn" role="alert"><strong>Please review:</strong><ul>${items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>${esc(tail)}</div>`;
}

/** Schedule one or a series of classes for an enrollment. */
export function scheduleForm(e, after) {
  const isMgr = can('manager');
  const remaining = e.total_classes - e.completed_classes;
  const start = e.start_date > todayLocal() ? e.start_date : todayLocal();
  drawer({
    title: `Schedule classes: ${e.student_name}`,
    body: html`<form id="sch-form" novalidate>
      <p class="muted">${e.course} · ${e.class_mode} · ${remaining} classes remaining in the package</p>
      <fieldset><legend>How many</legend>
        <label class="check"><input type="radio" name="kind" value="series" checked> Repeating weekly</label>
        <label class="check"><input type="radio" name="kind" value="single"> One class</label><div class="field"></div>
      </fieldset>
      <div class="grid3">
        <div class="field"><label for="s-date">First date</label><input id="s-date" name="start_date" type="date" value="${start}"></div>
        <div class="field"><label for="s-time">Time (IST)</label><input id="s-time" name="time" type="time" value="${e.slot_time || '17:00'}"></div>
        <div class="field"><label for="s-dur">Minutes</label><input id="s-dur" name="duration_min" type="number" min="5" max="240" value="${e.class_mode === '1:1' ? 30 : 40}"></div>
      </div>
      <div id="series-fields">
        <fieldset><legend>Weekdays</legend><div class="row">
          ${raw(WEEKDAYS.map((w, i) => `<label class="check"><input type="checkbox" name="wd${i}" ${(e.slot_days ? e.slot_days.split(',').map(Number) : [1, 3, 5]).includes(i) ? 'checked' : ''}> ${w}</label>`).join(''))}
        </div><div class="field"></div></fieldset>
        <div class="field"><label for="s-count">Number of classes</label><input id="s-count" name="count" type="number" min="1" max="200" value="${Math.max(1, Math.min(remaining, 12))}"></div>
      </div>
      ${raw(isMgr ? `<div class="field"><label for="s-teacher">Teacher</label><select id="s-teacher" name="teacher_id">${teacherOptions(e.teacher_id, { mode: e.class_mode, blank: null })}</select><div class="hint">Change only to book a substitute for these classes.</div></div>` : '')}
      <div id="sch-result"></div>
    </form>`,
    foot: '<button class="btn" type="button" id="sch-check">Check availability</button><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="sch-form">Schedule</button>',
    onMount: (d, close) => {
      const form = d.querySelector('#sch-form');
      const res = d.querySelector('#sch-result');
      form.querySelectorAll('[name=kind]').forEach(r => r.addEventListener('change', () => {
        d.querySelector('#series-fields').classList.toggle('hidden', form.kind.value === 'single');
      }));
      let ack = false;
      form.addEventListener('input', () => { ack = false; });
      const body = () => {
        const v = Object.fromEntries(new FormData(form));
        const b = { enrollment_id: e.id, duration_min: v.duration_min, teacher_id: v.teacher_id };
        if (v.kind === 'single') b.scheduled_at = `${v.start_date}T${v.time}`;
        else Object.assign(b, { start_date: v.start_date, time: v.time, count: v.count, weekdays: WEEKDAYS.map((_, i) => (v['wd' + i] ? i : -1)).filter(i => i >= 0) });
        return b;
      };
      const showResults = (data, ok) => {
        const rows = data.results || [];
        const errs = rows.filter(r => r.errors.length); const warns = rows.filter(r => r.warnings.length);
        res.innerHTML = (data.general?.length ? `<div class="notice warn">${data.general.map(esc).join('<br>')}</div>` : '') +
          (errs.length ? `<div class="notice error" role="alert"><strong>${errs.length} of ${rows.length} cannot be booked:</strong><ul>${errs.map(r => `<li>${esc(fmtDT(r.scheduled_at))}: ${esc(r.errors.join('; '))}</li>`).join('')}</ul></div>` : '') +
          (warns.length ? `<div class="notice warn"><strong>Warnings:</strong><ul>${warns.map(r => `<li>${esc(fmtDT(r.scheduled_at))}: ${esc(r.warnings.join('; '))}</li>`).join('')}</ul>${ok ? '' : 'Press Schedule again to book anyway.'}</div>` : '') +
          (!errs.length && !warns.length && !data.general?.length ? `<div class="notice info">All ${rows.length} class time${rows.length === 1 ? '' : 's'} are free: ${esc(rows.slice(0, 6).map(r => fmtDT(r.scheduled_at)).join(', '))}${rows.length > 6 ? '…' : ''}</div>` : '');
      };
      d.querySelector('#sch-check').addEventListener('click', async () => {
        try { showResults(await api('POST', '/api/classes/check', body()), true); } catch (err) { res.innerHTML = `<div class="notice error">${esc(err.message)}</div>`; }
      });
      onSubmit(form, async () => {
        try {
          const r = await api('POST', '/api/classes', { ...body(), acknowledge_warnings: ack });
          close(); toast(`${r.length} class${r.length === 1 ? '' : 'es'} scheduled`); after && after();
        } catch (err) {
          if (err instanceof ApiError && (err.data.code === 'NEEDS_ACK' || err.data.code === 'SCHEDULE_CONFLICT')) {
            showResults(err.data, false);
            ack = err.data.code === 'NEEDS_ACK';
            return;
          }
          throw err;
        }
      });
    },
  });
}

// ---------- Calendar ----------
export async function renderCalendar(page, { query }) {
  const isMgr = can('manager');
  const today = todayLocal();
  // Start weeks on Monday.
  const base = query.week || today;
  const wd = new Date(base + 'T00:00:00Z').getUTCDay();
  const monday = addDays(base, -((wd + 6) % 7));
  const teacher = isMgr ? (query.teacher || '') : String(state.me.teacher_id);
  const data = await get(`/api/calendar?from=${monday}&to=${addDays(monday, 6)}${teacher ? '&teacher=' + teacher : ''}`);
  page.innerHTML = html`<div class="page-head"><div><h1>${isMgr ? 'Teacher calendar' : 'My calendar'}</h1>
      <div class="sub">Week of ${fmtDate(monday)}</div></div>
      <div class="actions">
        ${raw(isMgr ? `<label class="sr-only" for="cal-t">Teacher</label><select id="cal-t">${opt('', 'All teachers', teacher)}${teacherOptions(teacher, { activeOnly: false, blank: null })}</select>` : '')}
        <a class="btn" href="#/calendar?week=${addDays(monday, -7)}${teacher && isMgr ? '&teacher=' + teacher : ''}">Previous week</a>
        <a class="btn" href="#/calendar${teacher && isMgr ? '?teacher=' + teacher : ''}">This week</a>
        <a class="btn" href="#/calendar?week=${addDays(monday, 7)}${teacher && isMgr ? '&teacher=' + teacher : ''}">Next week</a>
      </div></div>
    <div class="legend"><span><i></i>Class</span><span><i class="alt"></i>Pre-test</span></div><p></p>
    <div class="week">${raw([0, 1, 2, 3, 4, 5, 6].map(i => dayCell(addDays(monday, i), data, today, !!teacher)).join(''))}</div>`;
  page.querySelector('#cal-t')?.addEventListener('change', ev => { location.hash = `#/calendar?week=${monday}${ev.target.value ? '&teacher=' + ev.target.value : ''}`; });
}

function dayCell(date, data, today, oneTeacher) {
  const wd = new Date(date + 'T00:00:00Z').getUTCDay();
  const hours = data.hours.filter(h => h.weekday === wd);
  // Group 3:1 students who share a teacher and start time into one session.
  const sessions = new Map();
  for (const c of data.classes.filter(c => c.scheduled_at.startsWith(date))) {
    const k = `${c.teacher_id}|${c.scheduled_at}|${c.format}`;
    if (!sessions.has(k)) sessions.set(k, []);
    sessions.get(k).push(c);
  }
  const events = [
    ...[...sessions.values()].map(g => ({ at: g[0].scheduled_at, html: sessionEv(g, oneTeacher) })),
    ...data.pretests.filter(p => p.pretest_at.startsWith(date)).map(p => ({ at: p.pretest_at, html:
      `<a class="ev pretest" href="#/candidate/${p.id}"><b>${esc(fmtTime(p.pretest_at.slice(11)))} Pre-test</b>${esc(p.student_name)}${oneTeacher ? '' : ` · ${esc(p.teacher_name || 'Unassigned')}`}${p.time_confirmation !== 'Confirmed' ? ' · time not confirmed' : ''}</a>` })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const hol = (data.holidays || []).find(h => h.date === date);
  const lv = (data.leave || []).filter(l => l.date_from <= date && date <= l.date_to);
  return `<section class="day ${date === today ? 'today' : ''} ${hol && hol.decision === 'closed' ? 'hol' : ''}" aria-label="${esc(fmtDate(date))}">
    <div class="day-head"><span>${esc(fmtDate(date).replace(/ \d{4}$/, ''))}</span>${date === today ? '<span>Today</span>' : ''}</div>
    ${hol ? `<span class="cal-mark ${hol.decision === 'closed' ? '' : 'open'}">${esc(hol.name)}${hol.decision === 'closed' ? ' · closed' : hol.decision === 'open' ? ' · classes run' : ''}</span>` : ''}
    ${lv.map(l => `<span class="cal-mark leave">${oneTeacher ? '' : esc(l.teacher_name) + ' · '}${l.kind === 'unavailable' ? 'unavailable' : l.status === 'pending' ? 'leave (pending)' : 'on leave'}${l.day_part !== 'full' ? ' · ' + partText(l).replace(/^\w+ half \((.*)\)$/, '$1') : ''}</span>`).join('')}
    ${oneTeacher ? `<div class="day-hours">${hours.length ? 'Working ' + hours.map(h => `${fmtTime(h.start_time)}–${fmtTime(h.end_time)}`).join(', ') : 'Not a working day'}</div>` : ''}
    ${events.map(e => e.html).join('') || '<div class="muted small">Nothing booked</div>'}</section>`;
}

function sessionEv(g, oneTeacher) {
  const c = g[0];
  const allDone = g.every(x => x.status === 'Completed');
  const allCancelled = g.every(x => ['Cancelled', 'Teacher Absent', 'Student Absent'].includes(x.status));
  const names = g.map(x => esc(x.student_name)).join(', ');
  const href = g.length === 1 ? `#/class/${c.id}` : `#/classes?date=${c.scheduled_at.slice(0, 10)}`;
  return `<a class="ev ${allDone ? 'done' : ''} ${allCancelled ? 'cancel' : ''}" href="${href}"><b>${esc(fmtTime(c.scheduled_at.slice(11)))} · ${esc(c.format)}${c.format === '3:1' ? ` (${g.length}/3)` : ''}</b>${names}${oneTeacher ? '' : ` · ${esc(c.teacher_name)}`}${allDone ? ' · done' : ''}</a>`;
}

// ---------- Past classes to update (Manager and Admin) ----------
// Every class before now that is still Scheduled. Each row starts on Held; change the ones that went differently and
// save them all at once (each saved through the same rules as the class page, one by one). Absent rows ask whether
// there was notice. Topics and homework can be added later from each class.
const BULK = [['Completed', 'Held'], ['Student Absent', 'Absent'], ['Teacher Absent', "Teacher couldn't"], ['Cancelled', 'Cancelled']];
export async function renderPastClasses(page, { query }) {
  const f = { teacher: query.teacher || '' };
  page.innerHTML = `<div class="page-head"><div><h1>Past classes to update</h1>
      <p class="muted">Everything before now that is still Scheduled. Each row starts on <b>Held</b>; change the ones that went differently, then save them all at once. Topics and homework can be added later from each class.</p></div></div>
    <section class="panel"><div class="row pc-tools"><div class="field"><label for="pc-t">Teacher</label><select id="pc-t">${teacherOptions(f.teacher, { activeOnly: false, blank: 'All teachers' })}</select></div>
      <span class="spacer"></span><span id="pc-count" class="small muted" aria-live="polite"></span></div>
      <div id="pc-list">${stateBox('loading')}</div>
      <div class="row pc-foot"><span class="small muted" id="pc-sum"></span><span class="spacer"></span><button class="btn primary" type="button" id="pc-save" disabled>Save</button></div></section>`;
  const list = page.querySelector('#pc-list'); const save = page.querySelector('#pc-save');
  let rows = []; const pick = new Map(); const notice = new Map(); const on = new Set();
  const summary = () => {
    const n = {}; for (const id of on) { const v = pick.get(id); n[v] = (n[v] || 0) + 1; }
    page.querySelector('#pc-sum').textContent = on.size ? BULK.filter(([v]) => n[v]).map(([v, l]) => `${n[v]} ${l}`).join(' · ') + ' · each counts against its package once' : 'Nothing selected';
    save.disabled = !on.size; save.textContent = `Save ${on.size} class${on.size === 1 ? '' : 'es'}`;
  };
  async function load() {
    list.innerHTML = stateBox('loading');
    try { rows = await get('/api/past-classes?' + new URLSearchParams(f.teacher ? { teacher: f.teacher } : {})); } catch (e) { list.innerHTML = stateBox('error', 'Could not load', e.message); return; }
    pick.clear(); notice.clear(); on.clear();
    for (const r of rows) { pick.set(r.id, 'Completed'); on.add(r.id); }
    page.querySelector('#pc-count').innerHTML = rows.length ? pill(`${rows.length} not updated`, 'amber').__raw : '';
    if (!rows.length) { list.innerHTML = stateBox('empty', 'All caught up', 'Every past class has been updated.'); summary(); return; }
    list.innerHTML = `<label class="check"><input type="checkbox" id="pc-all" checked> Select all</label>` + table([
      { label: '', cell: r => `<input type="checkbox" data-on="${r.id}" checked aria-label="Include ${esc(r.student_name)}, ${esc(fmtDT(r.scheduled_at))}">` },
      { label: 'Class', cell: r => `<a href="#/class/${r.id}">${esc(fmtDT(r.scheduled_at))}</a><span class="sub">${esc(r.class_code)}</span>` },
      { label: 'Student', cell: r => `<b>${esc(r.student_name)}</b><span class="sub">${esc(r.course)} · ${esc(r.format)}</span>` },
      { label: 'Teacher', cell: r => esc(r.teacher_name) },
      { label: 'What happened', cell: r => `<div class="seg pc-seg" role="radiogroup" aria-label="What happened">${BULK.map(([v, l]) => `<label><input type="radio" name="pc-${r.id}" value="${v}" ${v === 'Completed' ? 'checked' : ''} data-pick="${r.id}"><span>${l}</span></label>`).join('')}</div>
          <div class="pc-notice small" data-notice="${r.id}" hidden>Told us before? <label><input type="radio" name="pn-${r.id}" value="Yes" data-nt="${r.id}"> Yes</label> <label><input type="radio" name="pn-${r.id}" value="No" data-nt="${r.id}"> No</label></div>` },
    ], rows);
    summary();
  }
  page.querySelector('#pc-t').addEventListener('change', e => { f.teacher = e.target.value; setQuery(f.teacher ? { teacher: f.teacher } : {}); load(); });
  list.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'pc-all') { list.querySelectorAll('[data-on]').forEach(x => { x.checked = t.checked; const id = Number(x.dataset.on); if (t.checked) on.add(id); else on.delete(id); }); }
    if (t.dataset.on) { const id = Number(t.dataset.on); if (t.checked) on.add(id); else on.delete(id); }
    if (t.dataset.pick) { const id = Number(t.dataset.pick); pick.set(id, t.value); list.querySelector(`[data-notice="${id}"]`).hidden = !['Student Absent', 'Teacher Absent'].includes(t.value); }
    if (t.dataset.nt) notice.set(Number(t.dataset.nt), t.value);
    summary();
  });
  save.addEventListener('click', async () => {
    const todo = rows.filter(r => on.has(r.id));
    const missing = todo.filter(r => ['Student Absent', 'Teacher Absent'].includes(pick.get(r.id)) && !notice.get(r.id));
    if (missing.length) { toast(`Say whether there was notice for ${missing.length} absent class${missing.length === 1 ? '' : 'es'}`, 'error'); return; }
    save.disabled = true; let ok = 0; const failed = [];
    for (const r of todo) {
      const st = pick.get(r.id);
      const body = { status: st, attendance: st === 'Completed' ? 'Present' : st === 'Student Absent' ? 'Absent' : null };
      if (['Student Absent', 'Teacher Absent'].includes(st)) body.absence_notice = notice.get(r.id);
      save.textContent = `Saving ${ok + failed.length + 1} of ${todo.length}…`;
      try { await api('PATCH', `/api/classes/${r.id}`, body); ok++; } catch (e) { failed.push(`${r.student_name} ${fmtDT(r.scheduled_at)}: ${e.message}`); }
    }
    toast(failed.length ? `${ok} saved; ${failed.length} not saved` : `${ok} class${ok === 1 ? '' : 'es'} saved`, failed.length ? 'error' : undefined);
    await load();
    if (failed.length) list.insertAdjacentHTML('afterbegin', `<div class="notice error" role="alert"><b>Not saved:</b><ul>${failed.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>`);
  });
  await load();
}
