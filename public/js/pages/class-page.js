// The class page: a teacher opens a student and sees today's class as a full page — Start class (also after the time;
// a late start is only recorded for the Manager), I'm running late, Change date / time, "did the family join?", and the
// update of today's class in a few taps, with what the family will see beside it. Also the last class (with a homework
// check) and the next classes. Managers open it from the student profile (Today's class page).
import { api, get, esc, toast } from '../core.js';
import { startClass } from './live.js';
import { changeForm, offerFeedback } from './classes.js';
import { mountGraduation } from '../graduation.js';

const ist = ms => new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s?(am|pm)$/i, (_, x) => ' ' + x.toUpperCase());
const dayName = at => new Date(Date.parse(`${at.slice(0, 16)}:00+05:30`)).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
const two = n => String(Math.max(0, Math.floor(n))).padStart(2, '0');
const span = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s >= 3600 ? `${Math.floor(s / 3600)}:${two((s % 3600) / 60)}:${two(s % 60)}` : `${two(s / 60)}:${two(s % 60)}`; };
const mins = ms => Math.max(1, Math.round(ms / 60e3));
const PHRASES = ['Great work today.', 'Lovely reading today.', 'Please revise this week’s letters at home.', 'Well done on the homework!', 'Let’s practise speaking Malayalam at home.'];
const OUTCOMES = [['Completed', '✓', 'Class held'], ['Student Absent', '✕', 'Student absent'], ['Teacher Absent', '!', "I couldn't take it"], ['Cancelled', '–', 'Cancelled']];
const STATUS_TEXT = { Completed: 'Class held', 'Student Absent': 'Student absent', 'Teacher Absent': 'Teacher absent', Cancelled: 'Cancelled' };

/** Teacher: "♥ Happy family" (tell the Manager this family is very happy), or what already happened. */
const happyBtn = st => (st === 'no' ? '<button class="btn small" type="button" data-happy><span class="ww-heart" aria-hidden="true">♥</span> Happy family</button>'
  : `<span class="small muted cp-happy-st">♥ ${st === 'yes' ? 'A Nalla Malayalam well-wisher' : 'Sent to the Manager'}</span>`);

export async function renderClassPage(page, { id, classId = null }) {
  // classId: the page for one chosen class (opened from Today, the calendar, Class Activity or Past classes to update).
  const url = `/api/students/${id}/class-day${classId ? `?class=${classId}` : ''}`;
  let d = await get(url);
  let editing = false;
  let offset = d.now - Date.now(); let lastFetch = Date.now(); let latePick = false; let wasConnected = false;
  const now = () => Date.now() + offset;
  // The form keeps what the teacher typed; refreshes only redraw the class card.
  const formFrom = c0 => (c0 ? {
    status: c0.status !== 'Scheduled' ? c0.status : c0.join_confirmed === 'no' ? 'Student Absent' : 'Completed',
    attendance: c0.attendance || (c0.family_joined_at && Date.parse(`${c0.family_joined_at.slice(0, 16)}:00+05:30`) > c0.start_ms + 5 * 60e3 ? 'Late' : 'Present'),
    notice: c0.absence_notice || '', topics: c0.topics || '', homework: c0.homework || '', parent_note: c0.parent_note || '', notes: c0.notes || '',
    rating_participation: c0.rating_participation, rating_homework: c0.rating_homework, rating_progress: c0.rating_progress,
  } : null);
  let f = formFrom(d.today);
  const istDay = ms => new Date(ms + 330 * 60000).toISOString().slice(0, 10);
  const otherDay = () => d.picked && d.today && d.today.scheduled_at.slice(0, 10) !== istDay(now());
  const state = () => {
    const c = d.today; if (!c) return 'none';
    if (c.status !== 'Scheduled') return 'done';
    if (otherDay()) return now() >= c.end_ms ? 'past' : 'future';
    const t = now();
    if (t >= c.end_ms) return 'over';
    if (c.teacher_started_at) return 'run';
    if (t >= c.start_ms) return 'late';
    return t >= c.open_ms ? 'open' : 'wait';
  };
  let s = d.student; let co = d.course;
  page.innerHTML = `<div class="cp">
    ${d.picked ? `<div class="notice info cp-picked" id="cp-picked"></div>` : ''}
    <div class="crumb small"><a href="#/students">Students</a> › ${esc(s.name)}</div>
    <div class="cp-who"><h1>${esc(s.name)}</h1><a class="btn small" href="#/student/${s.id}?view=details">Student details</a>${s.class_group ? `<a class="btn small" href="${esc(s.class_group)}" target="_blank" rel="noopener">👥 Class group</a>` : ''}${s.happy_family ? `<span id="cp-happy">${happyBtn(s.happy_family)}</span>` : ''}</div>
    <div class="cp-facts">${co ? `<span class="chip">${esc(co.course)} · ${esc(co.class_mode)}</span><span class="chip">${co.done} of ${co.total} classes done</span>` : ''}
      ${s.family_now ? `<span class="chip g">Family's time now: ${esc(s.family_now)}</span>` : ''}${s.age ? `<span class="chip g">Age ${s.age}</span>` : ''}${s.ml_home ? `<span class="chip g">Malayalam at home: ${esc(s.ml_home.toLowerCase())}</span>` : ''}</div>
    <section class="cp-hero" id="cp-hero" aria-live="polite"></section>
    <section class="cp-log" id="cp-log" hidden></section>
    <div id="cp-grad">${(d.grad_ids || []).map(gid => `<section class="panel grad-slot" data-grad-slot="${gid}" hidden></section>`).join('')}</div>
    <div class="cp-two">
      <section class="panel" id="cp-last"></section>
      <section class="panel" id="cp-next"></section>
    </div></div>`;
  const hero = page.querySelector('#cp-hero'); const log = page.querySelector('#cp-log');
  page.querySelector('#cp-happy')?.addEventListener('click', e => {
    if (!e.target.closest('[data-happy]')) return;
    import('./well-wishers.js').then(m => m.happyFamilyForm(s.id, s.name, () => { page.querySelector('#cp-happy').innerHTML = happyBtn('sent'); })).catch(x => toast(x.message, 'error'));
  });
  // Course end: mark Graduated, then the post-test (hidden until the course is ready).
  page.querySelectorAll('[data-grad-slot]').forEach(el => mountGraduation(el, Number(el.dataset.gradSlot), { onChange: () => refresh() }));

  // ---- Today's class card ----
  let shown = null;
  function drawHero() {
    const c = d.today; const st = state(); const t = now(); shown = st;
    hero.className = `cp-hero ${st}`;
    if (!c) {
      const n = d.next[0];
      hero.innerHTML = `<h2>No class today</h2><p>${n ? `Next class: <b>${esc(dayName(n.scheduled_at))}, ${esc(ist(n.start_ms))} IST</b>${n.local ? ` · ${esc(n.local)}` : ''}` : 'No classes scheduled.'}</p>`;
      return;
    }
    const when = `${esc(ist(c.start_ms))} IST${c.local ? ` · ${esc(c.local)}` : ''} · ${c.duration_min} min${c.teacher_name && co && c.teacher_name !== co.teacher ? ` · ${esc(c.teacher_name)} (substitute)` : ''}`;
    const joined = c.family_joined_at ? `The family tapped Join at ${esc(ist(Date.parse(`${c.family_joined_at.slice(0, 16)}:00+05:30`)))}.` : '';
    const canLate = !c.teacher_started_at && t >= c.start_ms - 60 * 60e3 && t < c.start_ms + 30 * 60e3;
    const lateBtns = canLate ? `<button class="btn" type="button" data-late-menu>${c.late_minutes ? `Told the family: ${c.late_minutes} min late` : "I'm running late"}</button>` : '';
    const picker = canLate && latePick ? `<div class="cp-pick">Tell the family:${[5, 10, 15].map(m => `<button class="btn small" type="button" data-late="${m}">${m} min</button>`).join('')}</div>` : '';
    let big = ''; let title = "Today's class"; let btns = ''; let extra = '';
    if (st === 'wait' || st === 'open') {
      big = `<div class="cp-clock">${span(c.start_ms - t)}<small>to start</small></div>`;
      btns = `${st === 'open' ? '<button class="btn primary" type="button" data-start>▶ Start class</button>' : `<button class="btn" type="button" disabled>Start opens at ${esc(ist(c.open_ms))}</button>`}${lateBtns}<button class="btn" type="button" data-change>Change date / time</button>`;
      extra = joined ? `<p class="cp-line">${joined}</p>` : '';
    } else if (st === 'late') {
      big = `<div class="cp-clock">${mins(t - c.start_ms)} min<small>past the time</small></div>`;
      btns = `<button class="btn primary" type="button" data-start>▶ Start class</button>${lateBtns}`;
      extra = joined ? `<p class="cp-line"><b>${joined}</b> They are waiting.</p>` : '';
    } else if (st === 'run') {
      const left = c.end_ms - t;
      title = `Class running · started ${esc(ist(Date.parse(`${c.teacher_started_at.slice(0, 16)}:00+05:30`)))}`;
      big = `<div class="cp-clock${left <= 5 * 60e3 ? ' ending' : ''}">${span(t - c.start_ms)}<small>${left <= 5 * 60e3 ? `${mins(left)} min left` : `of ${span(c.end_ms - c.start_ms)}`}</small></div>`;
      if (c.family_joined_at && !c.join_confirmed) extra = `<div class="cp-ask"><b>${joined} Are they in the Meet?</b><div class="btns"><button class="btn primary" type="button" data-confirm="yes">✓ Yes, joined</button><button class="btn" type="button" data-confirm="no">Not yet</button></div></div>`;
      else if (c.join_confirmed) extra = `<p class="cp-line">${c.join_confirmed === 'yes' ? '✓ Joined (you confirmed)' : 'Not in the class (you said)'} · <button class="linkish" type="button" data-confirm="${c.join_confirmed === 'yes' ? 'no' : 'yes'}">change</button></p>`;
      else if (t > c.start_ms + d.no_show_after * 60e3) extra = `<p class="cp-line">${esc(s.first)}'s family hasn't tapped Join yet.</p>`;
      btns = '<button class="btn" type="button" data-start>Open Google Meet again</button>';
    } else if (st === 'past') {
      title = `Class on ${esc(dayName(c.scheduled_at))} · not updated yet`;
      extra = '<p class="cp-line">Please save this class below.</p>';
      btns = '<button class="btn" type="button" data-change>Change date / time</button>';
    } else if (st === 'future') {
      title = `Class on ${esc(dayName(c.scheduled_at))} · scheduled`;
      extra = `<p class="cp-line">It can be updated once it has happened.</p>`;
      btns = '<button class="btn" type="button" data-change>Change date / time</button>';
    } else if (st === 'over') {
      title = 'Class time over · not saved yet';
      big = `<div class="cp-clock">${mins(t - c.end_ms)} min<small>since the end</small></div>`;
      extra = '<p class="cp-line">Please save today\'s class below.</p>';
    } else {
      title = `${otherDay() ? `Class on ${esc(dayName(c.scheduled_at))}` : "Today's class"} · ${esc(STATUS_TEXT[c.status] || c.status)} ✓`;
      extra = `<p class="cp-line">${c.topics ? `<b>Covered:</b> ${esc(c.topics)}` : 'Saved.'}</p>`;
      btns = `<button class="btn" type="button" data-edit>${otherDay() ? 'Edit this class' : 'Edit today\'s class'}</button>`;
    }
    hero.innerHTML = `<div class="cp-row"><h2>${title}</h2><span class="cp-when">${when}</span></div>${big}${extra}
      ${btns ? `<div class="btns">${btns}</div>` : ''}${picker}${c.late_minutes && !c.teacher_started_at && st !== 'done' ? `<p class="cp-line small">The family sees: running about ${c.late_minutes} minutes late.</p>` : ''}`;
    const showLog = ['run', 'over', 'past'].includes(st) || (editing && st === 'done');
    const pk = page.querySelector('#cp-picked');
    if (pk) pk.innerHTML = `<b>Class on ${esc(dayName(c.scheduled_at))}, ${esc(ist(c.start_ms))} IST${st === 'past' ? ' · not updated yet' : ''}.</b>
      <button class="linkish" type="button" data-back>← Back</button>${d.next_todo ? ` · <a href="#/class/${d.next_todo}">Next class to update →</a>` : ''}`;
    if (showLog && log.hidden) { drawLog(); log.hidden = false; }
    if (!showLog) log.hidden = true;
  }

  // Between redraws only the clock changes (buttons stay put, so a tap is never lost).
  function tickClock() {
    const c = d.today; const el = hero.querySelector('.cp-clock'); if (!c || !el) return;
    const t = now(); const st = shown; const left = c.end_ms - t;
    el.classList.toggle('ending', st === 'run' && left <= 5 * 60e3);
    el.innerHTML = st === 'wait' || st === 'open' ? `${span(c.start_ms - t)}<small>to start</small>`
      : st === 'late' ? `${mins(t - c.start_ms)} min<small>past the time</small>`
        : st === 'run' ? `${span(t - c.start_ms)}<small>${left <= 5 * 60e3 ? `${mins(left)} min left` : `of ${span(c.end_ms - c.start_ms)}`}</small>`
          : st === 'over' ? `${mins(t - c.end_ms)} min<small>since the end</small>` : el.innerHTML;
  }

  // ---- Update today's class ----
  let draftTimer = null; let savedAt = null;
  function drawLog() {
    const c = d.today; const tips = d.tips;
    const dots = (key, label) => `<div class="cp-rate" data-rate="${key}"><span>${label}</span><div class="dots">${[1, 2, 3, 4, 5].map(n => `<button type="button" aria-label="${label}: ${n} of 5" aria-pressed="${f[key] >= n}" data-n="${n}">${n}</button>`).join('')}</div></div>`;
    const quick = (into, list) => (list.length ? `<div class="cp-quick" data-into="${into}"><span class="hint">Tap to add:</span>${list.map(x => `<button type="button">${esc(x)}</button>`).join('')}</div>` : '');
    log.innerHTML = `<div class="cp-log-head"><h2>${otherDay() ? 'Update this class' : "Update today's class"}</h2><span class="small muted" id="cp-saved"></span><button class="linkish" type="button" data-change>Change date / time</button></div>
      <div class="cp-log-body"><div class="cp-steps">
        <div class="cp-step"><div class="num">1</div><div><h3>How did it go?</h3>
          <div class="cp-tiles" role="radiogroup" aria-label="What happened">${OUTCOMES.map(([v, i, l]) => `<button type="button" role="radio" data-st="${v}" aria-checked="${f.status === v}"><b aria-hidden="true">${i}</b>${l}</button>`).join('')}</div>
          <div class="cp-sub" data-for="Completed"><span class="muted">Joined</span><div class="pills" data-pick="attendance"><button type="button" data-v="Present">On time</button><button type="button" data-v="Late">Late</button></div>
            ${c.family_joined_at ? `<span class="hint">Family tapped Join at ${esc(ist(Date.parse(`${c.family_joined_at.slice(0, 16)}:00+05:30`)))}</span>` : ''}</div>
          <div class="cp-sub" data-for="Student Absent Teacher Absent"><span class="muted" id="cp-nq"></span><div class="pills" data-pick="notice"><button type="button" data-v="Yes">Yes</button><button type="button" data-v="No">No notice</button></div></div>
        </div></div>
        <div class="cp-step" data-held><div class="num">2</div><div><h3><label for="cp-top">What did you cover?</label></h3>
          <textarea id="cp-top" rows="2" maxlength="4000" placeholder="Type what you covered" data-f="topics">${esc(f.topics)}</textarea>${quick('topics', tips.topics)}</div></div>
        <div class="cp-step" data-held><div class="num">3</div><div><h3><label for="cp-hw">Homework</label></h3>
          <textarea id="cp-hw" rows="2" maxlength="4000" placeholder="Type the homework, or leave empty for none" data-f="homework">${esc(f.homework)}</textarea>${quick('homework', tips.homework)}</div></div>
        <div class="cp-step" data-held><div class="num">4</div><div><h3>${esc(s.first)} today</h3>
          ${dots('rating_participation', 'Taking part')}${dots('rating_homework', 'Last homework')}${dots('rating_progress', 'Progress')}</div></div>
        <div class="cp-step"><div class="num" data-last-num>5</div><div><h3><label for="cp-pn">A line for the family</label></h3>
          <textarea id="cp-pn" rows="2" maxlength="500" data-f="parent_note" placeholder="Shown on the family home">${esc(f.parent_note)}</textarea>
          <div class="cp-quick" data-into="parent_note">${PHRASES.map(x => `<button type="button">${esc(x)}</button>`).join('')}</div>
          <div class="cp-priv"><button class="linkish" type="button" data-notes aria-expanded="false" aria-controls="cp-ntbox"></button>
            <div id="cp-ntbox" hidden><textarea id="cp-nt" rows="2" maxlength="4000" data-f="notes" aria-label="Private note">${esc(f.notes)}</textarea></div></div></div></div>
      </div>
      <aside class="cp-preview" aria-label="What the family sees"><div class="small"><b>What the family sees</b></div>
        <div class="cp-phone"><div class="cp-pv-top">Nalla Malayalam Language Academy · Family</div><div class="cp-pv-card" id="cp-pv"></div><div class="cp-pv-rate" id="cp-pv-rate">How was today's class? ☆☆☆☆☆</div></div>
        <p class="hint">Private notes and your ratings never show here.</p></aside></div>
      <div class="cp-savebar"><span class="muted small" id="cp-sum"></span><button class="btn primary" type="button" data-save>Save class</button></div>`;
    syncLog();
  }
  function syncLog() {
    if (log.hidden && !log.innerHTML) return;
    const held = f.status === 'Completed';
    log.querySelectorAll('[data-st]').forEach(b => b.setAttribute('aria-checked', b.dataset.st === f.status));
    log.querySelectorAll('[data-held]').forEach(x => { x.hidden = !held; });
    log.querySelectorAll('.cp-sub').forEach(x => { x.hidden = !x.dataset.for.split(' ').includes(f.status); });
    log.querySelectorAll('[data-pick=attendance] button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === f.attendance));
    log.querySelectorAll('[data-pick=notice] button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === f.notice));
    const nq = log.querySelector('#cp-nq'); if (nq) nq.textContent = f.status === 'Teacher Absent' ? 'Did you tell us at least 10 minutes before?' : 'Did the family tell us before the class?';
    log.querySelector('[data-last-num]').textContent = held ? '5' : '2';
    log.querySelectorAll('[data-rate]').forEach(r => r.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', f[r.dataset.rate] >= Number(b.dataset.n))));
    const nb = log.querySelector('[data-notes]'); const box = log.querySelector('#cp-ntbox');
    nb.textContent = box.hidden ? `+ Private note (only the team sees)${f.notes.trim() ? ' · 1 saved' : ''}` : '− Hide private note';
    const pv = log.querySelector('#cp-pv');
    pv.innerHTML = `<div class="hint">Today · ${esc(d.today.teacher_name)}</div>${f.parent_note.trim() ? `<div>“${esc(f.parent_note.trim())}”</div>` : ''}
      ${held && f.topics.trim() ? `<div class="small"><b>Covered:</b> ${esc(f.topics.trim())}</div>` : ''}${held ? `<div class="small"><b>Homework:</b> ${f.homework.trim() ? esc(f.homework.trim()) : 'none'}</div>` : ''}
      <div class="cp-pv-st ${held ? '' : 'bad'}">${held ? `✓ Class done${co ? ` · ${Math.min(co.done + 1, co.total)} of ${co.total}` : ''}` : f.status === 'Student Absent' ? 'Missed class' : f.status === 'Teacher Absent' ? 'Class to be made up' : 'Cancelled'}</div>`;
    log.querySelector('#cp-pv-rate').hidden = !held;
    log.querySelector('#cp-sum').textContent = held ? `Class held · ${f.attendance === 'Late' ? 'joined late' : 'on time'}${f.topics.trim() ? '' : ' · add what you covered'}${f.homework.trim() ? ' · homework set' : ' · no homework'}` : STATUS_TEXT[f.status];
    const sv = log.querySelector('#cp-saved'); if (sv) sv.textContent = savedAt ? `Saved as draft · ${savedAt}` : '';
  }
  // Draft: what is typed is saved every few seconds while the class stays Scheduled (nothing is recorded yet).
  function draftSoon() {
    if (!d.today || d.today.status !== 'Scheduled') return;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(async () => {
      const body = { topics: f.topics, homework: f.homework, parent_note: f.parent_note, notes: f.notes };
      for (const k of ['rating_participation', 'rating_homework', 'rating_progress']) if (f[k]) body[k] = f[k];
      try { await api('PATCH', `/api/classes/${d.today.id}`, body); savedAt = ist(Date.now()); syncLog(); } catch { /* the Save button shows any problem */ }
    }, 1500);
  }
  async function save(btn) {
    const c = d.today;
    if (['Student Absent', 'Teacher Absent'].includes(f.status) && !f.notice) return toast(f.status === 'Student Absent' ? 'Say whether the family told us before the class' : 'Say whether you told us at least 10 minutes before', 'error');
    const body = { status: f.status, topics: f.topics, homework: f.homework, parent_note: f.parent_note, notes: f.notes,
      attendance: f.status === 'Completed' ? f.attendance : f.status === 'Student Absent' ? 'Absent' : null };
    if (['Student Absent', 'Teacher Absent'].includes(f.status)) body.absence_notice = f.notice;
    for (const k of ['rating_participation', 'rating_homework', 'rating_progress']) if (f[k]) body[k] = f[k];
    btn.disabled = true; clearTimeout(draftTimer);
    try {
      const r = await api('PATCH', `/api/classes/${c.id}`, body);
      toast(r.status === 'Completed' ? `Class saved · ${r.remaining_classes} remaining` : 'Class saved');
      if (r.status === 'Completed') offerFeedback(r);
      await refresh(true);
    } catch (e) { toast(e.message, 'error'); btn.disabled = false; }
  }

  // ---- Last class and next classes ----
  function drawSide() {
    const l = d.last;
    page.querySelector('#cp-last').innerHTML = l ? `<h2>Last class · ${esc(dayName(l.scheduled_at))}</h2>
      <p class="small"><b>Covered:</b> ${esc(l.topics || '—')}<br><b>Homework:</b> ${esc(l.homework || 'none')}</p>
      ${l.homework && f ? `<div class="small"><b>Did ${esc(s.first)} do it?</b></div><div class="pills" data-hwcheck>${[['Done', 5], ['Partly', 3], ['Not done', 1]].map(([t, n]) => `<button type="button" data-n="${n}" aria-pressed="${f.rating_homework === n}">${t}</button>`).join('')}</div>` : ''}`
      : '<h2>Last class</h2><p class="muted small">This is the first class.</p>';
    page.querySelector('#cp-next').innerHTML = `<h2>Next classes</h2>${d.next.length ? `<ul class="cp-list">${d.next.map(n => `<li><span>${esc(dayName(n.scheduled_at))}</span><span>${esc(ist(n.start_ms))}${n.local ? ` · ${esc(n.local)}` : ''}</span></li>`).join('')}</ul>` : '<p class="muted small">None scheduled.</p>'}`;
  }

  async function refresh(full) {
    lastFetch = Date.now();
    try { d = await get(url); offset = d.now - Date.now(); } catch { return; }
    s = d.student; co = d.course;
    if (full) { editing = false; f = formFrom(d.today); log.innerHTML = ''; log.hidden = true; savedAt = null; drawSide(); }
    drawHero();
  }
  async function openChange() {
    try { const c = await get(`/api/classes/${d.today.id}`); changeForm(c, () => refresh(true)); } catch (e) { toast(e.message, 'error'); }
  }

  page.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.hasAttribute('data-start')) return startClass(d.today.id, { onDone: () => refresh() });
    if (b.hasAttribute('data-change')) return openChange();
    if (b.hasAttribute('data-edit')) { editing = true; f = formFrom(d.today); log.innerHTML = ''; log.hidden = true; drawHero(); log.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    if (b.hasAttribute('data-back')) { if (history.length > 1) history.back(); else location.hash = '#/today'; return; }
    if (b.hasAttribute('data-late-menu')) { latePick = !latePick; return drawHero(); }
    if (b.dataset.late) {
      try { await api('POST', `/api/classes/${d.today.id}/late`, { minutes: Number(b.dataset.late) }); toast(`The family sees: running about ${b.dataset.late} minutes late`); latePick = false; refresh(); }
      catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (b.dataset.confirm) {
      b.disabled = true;
      try {
        await api('POST', `/api/classes/${d.today.id}/join-confirm`, { answer: b.dataset.confirm });
        if (f && d.today.status === 'Scheduled') { f.status = b.dataset.confirm === 'yes' ? 'Completed' : 'Student Absent'; syncLog(); }
        refresh();
      } catch (err) { toast(err.message, 'error'); b.disabled = false; }
      return;
    }
    if (!f) return;
    if (b.dataset.st) { f.status = b.dataset.st; if (f.status === 'Completed' && !['Present', 'Late'].includes(f.attendance)) f.attendance = 'Present'; return syncLog(); }
    const pick = b.closest('[data-pick]'); if (pick) { f[pick.dataset.pick] = b.dataset.v; return syncLog(); }
    const rate = b.closest('[data-rate]'); if (rate) { f[rate.dataset.rate] = Number(b.dataset.n); syncLog(); return draftSoon(); }
    if (b.closest('[data-hwcheck]')) {
      f.rating_homework = Number(b.dataset.n);
      page.querySelectorAll('[data-hwcheck] button').forEach(x => x.setAttribute('aria-pressed', x === b));
      syncLog(); return draftSoon();
    }
    const q = b.closest('.cp-quick'); if (q) {
      const key = q.dataset.into; const sep = key === 'homework' ? '; ' : key === 'topics' ? ', ' : ' ';
      f[key] = f[key].trim() ? `${f[key].trim()}${sep}${b.textContent}` : b.textContent;
      const ta = log.querySelector(`[data-f="${key}"]`); if (ta) ta.value = f[key];
      syncLog(); return draftSoon();
    }
    if (b.hasAttribute('data-notes')) { const box = log.querySelector('#cp-ntbox'); box.hidden = !box.hidden; b.setAttribute('aria-expanded', !box.hidden); return syncLog(); }
    if (b.hasAttribute('data-save')) return save(b);
  });
  page.addEventListener('input', e => {
    const k = e.target.dataset && e.target.dataset.f; if (!k || !f) return;
    f[k] = e.target.value; syncLog(); draftSoon();
  });

  drawHero(); drawSide();
  // The clock moves every second; the data is fetched every 15 seconds around the class (a minute otherwise).
  const timer = setInterval(() => {
    if (page.isConnected) wasConnected = true;
    else { if (wasConnected) clearInterval(timer); return; }
    if (document.visibilityState !== 'visible') return;
    const c = d.today; const t = now();
    const near = c && c.status === 'Scheduled' && t >= c.open_ms - 5 * 60e3 && t < c.end_ms + 5 * 60e3;
    const since = Date.now() - lastFetch;
    if ((near && since > 15000) || since > 60000) refresh();
    else if (state() !== shown) drawHero();
    else tickClock();
  }, 1000);
}

