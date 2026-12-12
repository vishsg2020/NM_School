// Teachers' Class Activity (Dec 2026): "My classes", updated a whole day at a time.
// By day: a strip of days with what is still to update; each class (or group session) is a card with what happened,
// topic and homework; one Save for the day. To update: every past class not updated yet. All classes: the old list.
import { api, get, esc, fmtTime, toast, stateBox, todayLocal, addDays } from '../core.js';
import { activityForm } from './classes.js';

const GROUP = f => f === '3:1' || f === '10:1';
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dow = d => new Date(`${d}T12:00:00Z`).getUTCDay();
const nowIst = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 16);
const OUT = [['Completed', 'Completed'], ['Student Absent', 'Student absent'], ['Teacher Absent', 'I was absent'], ['Cancelled', 'Cancelled']];

/** Classes grouped into what the teacher taught: a 1:1 class, or one group session (same time, several students). */
function sessions(rows) {
  const out = []; const g = new Map();
  for (const r of rows) {
    if (!GROUP(r.format)) { out.push({ key: `c${r.id}`, at: r.scheduled_at, format: r.format, rows: [r] }); continue; }
    const k = `g${r.scheduled_at}`;
    if (!g.has(k)) { const s = { key: k, at: r.scheduled_at, format: r.format, rows: [] }; g.set(k, s); out.push(s); }
    g.get(k).rows.push(r);
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}
const toUpdate = (s, now) => s.rows.some(r => r.status === 'Scheduled') && s.at <= now;

export async function renderMyClasses(page, { query = {} } = {}) {
  const tab = query.tab === 'update' ? 'update' : 'day';
  const td = todayLocal(); const now = nowIst();
  const from = addDays(td, -21); const to = addDays(td, 7);
  const [rows, late] = await Promise.all([
    get(`/api/classes?date_from=${from}&date_to=${to}`),
    get('/api/classes?status=needs_update'),
  ]);
  const live = rows.filter(r => !['Rescheduled'].includes(r.status));
  const all = sessions(live);
  // Older classes not updated (before the strip) count too.
  const older = sessions(late.filter(r => r.scheduled_at.slice(0, 10) < from));
  const pending = [...older, ...all.filter(s => toUpdate(s, now))];
  const byDay = new Map();
  for (const s of all) { const d = s.at.slice(0, 10); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(s); }
  const days = [...new Set([...byDay.keys(), td])].sort();
  const firstOpen = days.find(d => (byDay.get(d) || []).some(s => toUpdate(s, now)));
  const date = /^\d{4}-\d{2}-\d{2}$/.test(query.date || '') ? query.date : (firstOpen || td);

  page.innerHTML = `<div class="page-head"><div><h1>My classes</h1><div class="sub">Update a whole day at once. A class counts for pay and for the student's package once it is Completed.</div></div></div>
    <nav class="tabs" aria-label="My classes"><a class="tab ${tab === 'day' ? 'on' : ''}" href="#/classes">By day</a><a class="tab ${tab === 'update' ? 'on' : ''}" href="#/classes?tab=update">To update${pending.length ? ` <b>${pending.length}</b>` : ''}</a><a class="tab" href="#/classes?tab=all">All classes</a></nav>
    <div id="mc-body"></div>`;
  const body = page.querySelector('#mc-body');
  if (tab === 'update') return drawUpdate(body, pending, older.length);
  drawDay(page, body, { days, byDay, date, td, now, reload: () => renderMyClasses(page, { query: { date } }) });
}

function drawUpdate(body, pending, olderCount) {
  if (!pending.length) { body.innerHTML = stateBox('empty', 'All classes are updated', ' Nothing waiting. Thank you!'); return; }
  const byDay = new Map();
  for (const s of pending) { const d = s.at.slice(0, 10); byDay.set(d, (byDay.get(d) || 0) + 1); }
  body.innerHTML = `<p class="small muted">Classes that have happened and are still Scheduled. Open a day to update all its classes at once.</p>
    <div class="mc-list">${[...byDay].sort((a, b) => a[0].localeCompare(b[0])).map(([d, n]) => `<a class="mc-uday" href="#/classes?date=${d}"><b>${esc(LONG[dow(d)])} ${Number(d.slice(8))} ${MON[Number(d.slice(5, 7)) - 1]}</b><span class="pill amber">${n} to update</span></a>`).join('')}</div>
    ${olderCount ? '<p class="small muted">Some are more than 3 weeks old: they open in All classes.</p>' : ''}`;
}

function drawDay(page, body, { days, byDay, date, td, now, reload }) {
  const list = byDay.get(date) || [];
  const strip = days.map(d => {
    const ss = byDay.get(d) || []; const open = ss.filter(s => toUpdate(s, now)).length;
    return `<a class="mc-d ${d === date ? 'on' : ''}" href="#/classes?date=${d}" ${d === date ? 'aria-current="date"' : ''}>${DAYS[dow(d)]}<b>${Number(d.slice(8))}</b><i class="${open ? 'open' : ''}">${open ? `${open} to update` : d === td ? 'today' : ss.length ? '✓' : '—'}</i></a>`;
  }).join('');
  const editable = list.filter(s => toUpdate(s, now));
  body.innerHTML = `<div class="mc-strip" role="list">${strip}</div>
    <h2 class="mc-h">${esc(LONG[dow(date)])} ${Number(date.slice(8))} ${MON[Number(date.slice(5, 7)) - 1]} · ${list.length ? `${list.length} class${list.length === 1 ? '' : 'es'}` : 'no classes'}</h2>
    <form id="mc-form" novalidate>${list.length ? list.map(s => card(s, now)).join('') : stateBox('empty', 'No classes on this day', '')}
    ${editable.length ? `<div class="mc-bar"><span class="small muted" id="mc-left"></span><button class="btn primary" type="submit" id="mc-save">Save</button></div>` : ''}</form>`;
  // The page is built off-screen first: centre the chosen day once it is shown.
  setTimeout(() => { const on = body.querySelector('.mc-d.on'); const st = body.querySelector('.mc-strip'); if (on && st) st.scrollLeft = on.offsetLeft - st.clientWidth / 2 + on.clientWidth / 2; }, 0);
  const form = body.querySelector('#mc-form');
  const sync = () => {
    form.querySelectorAll('.mc-card[data-key]').forEach(c => {
      const out = c.querySelector('[name$="-out"]:checked')?.value || '';
      c.querySelector('.mc-notice')?.classList.toggle('hidden', !['Student Absent', 'Teacher Absent'].includes(out));
      const q = c.querySelector('.mc-notice-q'); if (q) q.textContent = out === 'Teacher Absent' ? 'Did you tell us at least 10 minutes before?' : 'Did the family tell us in advance?';
      c.querySelector('.mc-who')?.classList.toggle('hidden', out !== 'Completed');
      c.querySelector('.mc-two')?.classList.toggle('hidden', ['Teacher Absent', 'Cancelled'].includes(out));
      // Group: a student marked absent in a held session needs its own notice answer.
      c.querySelectorAll('.mc-stu').forEach(st => { const a = st.querySelector('[name$="-att"]:checked')?.value; st.querySelector('.mc-snote')?.classList.toggle('hidden', a !== 'Absent' || out !== 'Completed'); });
    });
    const chosen = [...form.querySelectorAll('.mc-card[data-key]')].filter(c => c.querySelector('[name$="-out"]:checked'));
    const n = chosen.reduce((a, c) => a + Number(c.dataset.n), 0); const open = form.querySelectorAll('.mc-card[data-key]').length - chosen.length;
    const btn = form.querySelector('#mc-save'); if (btn) { btn.textContent = n ? `Save ${n} class${n === 1 ? '' : 'es'}` : 'Save'; btn.disabled = !n; }
    const left = form.querySelector('#mc-left'); if (left) left.textContent = open ? `${open} not chosen yet (${open === 1 ? 'it stays' : 'they stay'} Scheduled)` : 'All chosen';
  };
  form.addEventListener('change', sync); sync();
  form.addEventListener('click', e => { const m = e.target.closest('[data-more]'); if (m) { e.preventDefault(); activityForm(Number(m.dataset.more), reload); } });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const jobs = []; let err = null;
    form.querySelectorAll('.mc-card[data-key]').forEach(c => {
      const k = c.dataset.key; const out = c.querySelector(`[name="${k}-out"]:checked`)?.value; if (!out) return;
      const topics = c.querySelector(`[name="${k}-topic"]`)?.value.trim() || ''; const homework = c.querySelector(`[name="${k}-hw"]`)?.value.trim() || '';
      const notice = c.querySelector(`[name="${k}-notice"]:checked`)?.value;
      const ids = c.dataset.ids.split(',').map(Number);
      const extra = { ...(topics ? { topics } : {}), ...(homework ? { homework } : {}) };
      if (['Student Absent', 'Teacher Absent'].includes(out) && !notice) { err = err || `${c.dataset.title}: ${out === 'Teacher Absent' ? 'say whether you gave notice' : 'say whether the family told us in advance'}`; return; }
      if (out === 'Completed' && ids.length > 1) {
        const att = ids.map(id => c.querySelector(`[name="${k}-${id}-att"]:checked`)?.value || 'Present');
        if (att.every(a => a === 'Absent')) { err = err || `${c.dataset.title}: everyone is absent, so choose Student absent`; return; }
        ids.forEach((id, i) => {
          if (att[i] === 'Absent') {
            const sn = c.querySelector(`[name="${k}-${id}-sn"]:checked`)?.value;
            if (!sn) { err = err || `${c.dataset.title}: say whether ${c.querySelector(`[data-sname="${id}"]`).textContent}'s family told us in advance`; return; }
            jobs.push({ id, body: { status: 'Student Absent', attendance: 'Absent', absence_notice: sn, ...extra } });
          } else jobs.push({ id, body: { status: 'Completed', attendance: att[i], ...extra } });
        });
        return;
      }
      for (const id of ids) {
        jobs.push({ id, body: out === 'Completed' ? { status: 'Completed', attendance: 'Present', ...extra }
          : out === 'Student Absent' ? { status: 'Student Absent', attendance: 'Absent', absence_notice: notice, ...extra }
            : out === 'Teacher Absent' ? { status: 'Teacher Absent', absence_notice: notice } : { status: 'Cancelled' } });
      }
    });
    if (err) { toast(err, 'error'); return; }
    if (!jobs.length) return;
    const btn = form.querySelector('#mc-save'); btn.disabled = true; btn.textContent = 'Saving…';
    let ok = 0; const fails = [];
    for (const j of jobs) { // one after another: each class keeps its own checks (package count, end date)
      try { await api('PATCH', `/api/classes/${j.id}`, j.body); ok++; } catch (x) { fails.push(x.message); }
    }
    if (fails.length) toast(`Saved ${ok}; ${fails.length} not saved: ${fails[0]}`, 'error'); else toast(`Saved ${ok} class${ok === 1 ? '' : 'es'}`);
    reload();
  });
}

function seg(name, list, checked, cls = '') {
  return `<div class="seg mc-seg ${cls}" role="radiogroup">${list.map(([v, l]) => `<label><input type="radio" name="${name}" value="${v}" ${v === checked ? 'checked' : ''}><span>${esc(l)}</span></label>`).join('')}</div>`;
}

function card(s, now) {
  const r0 = s.rows[0]; const group = s.rows.length > 1 || GROUP(s.format);
  const time = fmtTime(s.at.slice(11, 16));
  const who = group ? `Group session · ${esc(s.format)}` : esc(r0.student_name);
  const sub = group ? `${esc(r0.course)} · ${s.rows.map(r => esc(r.student_name)).join(', ')}` : `${esc(s.format)} · ${esc(r0.course)} · ${r0.total_classes - r0.remaining_classes + (r0.status === 'Completed' ? 0 : 1)} of ${r0.total_classes}`;
  const head = `<div class="mc-top"><span class="mc-tm">${esc(time)}</span><b>${who}</b><span class="small muted">${sub}</span></div>`;
  if (!toUpdate(s, now)) {
    const done = s.rows.every(r => r.status !== 'Scheduled');
    const st = done ? s.rows.map(r => `${s.rows.length > 1 ? `${esc(r.student_name)}: ` : ''}${esc(r.status)}`).join(' · ') : 'Not started yet';
    return `<article class="mc-card mc-done">${head}<div class="row"><span class="pill ${done ? (s.rows.every(r => r.status === 'Completed') ? 'green' : '') : 'blue'}">${st}</span>${r0.topics ? `<span class="small">${esc(r0.topics)}</span>` : ''}<span class="spacer"></span>${s.rows.map(r => `<button class="btn small" type="button" data-more="${r.id}">${s.rows.length > 1 ? esc(r.student_name.split(' ')[0]) : 'Open'}</button>`).join(' ')}</div></article>`;
  }
  const k = s.key.replace(/[^a-z0-9]/gi, '');
  const open = s.rows.filter(r => r.status === 'Scheduled');
  return `<article class="mc-card" data-key="${k}" data-ids="${open.map(r => r.id).join(',')}" data-n="${open.length}" data-title="${esc(`${time} ${group ? 'group session' : r0.student_name}`)}">${head}
    ${seg(`${k}-out`, OUT, '', 'mc-out')}
    ${group ? `<div class="mc-who hidden">${open.map(r => `<div class="mc-stu"><span data-sname="${r.id}">${esc(r.student_name)}</span>${seg(`${k}-${r.id}-att`, [['Present', 'Present'], ['Late', 'Late'], ['Absent', 'Absent']], 'Present')}
      <div class="mc-snote hidden small">Did the family tell us in advance? ${seg(`${k}-${r.id}-sn`, [['Yes', 'Yes'], ['No', 'No']], '')}</div></div>`).join('')}</div>` : ''}
    <div class="mc-notice hidden small"><span class="mc-notice-q">Did the family tell us in advance?</span> ${seg(`${k}-notice`, [['Yes', 'Yes'], ['No', 'No']], '')}</div>
    <div class="mc-two"><div class="field"><label for="${k}-t">Topic</label><input id="${k}-t" name="${k}-topic" maxlength="500" placeholder="What you covered" value="${esc(r0.topics || '')}"></div>
      <div class="field"><label for="${k}-h">Homework</label><input id="${k}-h" name="${k}-hw" maxlength="500" placeholder="Optional" value="${esc(r0.homework || '')}"></div></div>
    <div class="small">More: ★ ratings, progress, note for parent · ${open.map(r => `<a href="#" data-more="${r.id}">${open.length > 1 ? esc(r.student_name.split(' ')[0]) : 'open the class'}</a>`).join(' · ')}</div>
  </article>`;
}
