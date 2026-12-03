// Teacher's classes around now (top of Today): Start class, "did the family join?", I'm running late, Call the family.
// Checks every 15 seconds while a class is about to start or running (once a minute otherwise), so a family's Join shows quickly.
import { get, api, esc, toast, drawer, onSubmit } from '../core.js';

const ist = ms => new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s?(am|pm)$/i, (_, x) => ' ' + x.toUpperCase());
const two = n => String(Math.max(0, Math.floor(n))).padStart(2, '0');
const span = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s >= 3600 ? `${Math.floor(s / 3600)}:${two((s % 3600) / 60)}:${two(s % 60)}` : `${two(s / 60)}:${two(s % 60)}`; };
const waDigits = phone => { let d = String(phone || '').replace(/\D/g, '').replace(/^00/, ''); if (d.length === 10) d = '91' + d; return d; };

/** Start class: opens the course's Google Meet. The first start of the day asks for the setup check (or a reason to skip).
 *  Used on Today (Your classes now) and on the class page. */
export async function startClass(classId, { onDone, skipReason } = {}) {
  // Open the tab now (while it still counts as the teacher's tap), then send it to the Meet.
  const w = window.open('', '_blank');
  try {
    const r = await api('POST', `/api/classes/${classId}/start`, skipReason ? { skip_reason: skipReason } : {});
    if (r.meet_link && w) w.location.href = r.meet_link; else { if (w) w.close(); toast(r.meet_link ? 'Class started' : 'Class started. This course has no Google Meet link yet.'); }
    onDone && onDone();
  } catch (e) {
    if (w) w.close();
    if (e.data && e.data.code === 'SETUP_NEEDED') return askSetup(classId, onDone);
    if (e.data && e.data.code === 'HANDOVER_PENDING') return (await import('../handover.js')).handoverNeeded(e.data.handover_id, onDone);
    toast(e.message, 'error');
  }
}
function askSetup(classId, onDone) {
  drawer({
    title: 'Setup check first',
    body: `<p>Once a day, before your first class: a 30-second check of your camera, microphone, sound, internet and light.</p>
      <p><a class="btn primary" href="#/setup-check?then=${classId}" data-close>Do the setup check</a></p>
      <form id="sk-form" novalidate><div class="field"><label for="sk-r">Or skip it today, with a reason *</label><input id="sk-r" name="reason" maxlength="200" placeholder="e.g. Camera not working, teaching from a phone today"></div></form>
      <p class="small muted">The Manager sees skipped checks on Today.</p>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn" type="submit" form="sk-form">Skip and start the class</button>',
    onMount: (d, close) => onSubmit(d.querySelector('#sk-form'), async v => {
      if (!v.reason.trim()) throw Object.assign(new Error('Give a short reason'), { data: { field: 'Or skip it today, with a reason *' } });
      close(); await startClass(classId, { onDone, skipReason: v.reason.trim() });
    }),
  });
}

export function mountLive(el, { onChange } = {}) {
  let data = null; let offset = 0; let lastFetch = 0; let lateOpen = null;
  const now = () => Date.now() + offset;
  async function load() {
    lastFetch = Date.now();
    try { data = await get('/api/live'); offset = data.now - Date.now(); } catch { /* keep the last view */ }
    draw();
  }
  const stateOf = g => { const t = now(); return t >= g.end_ms ? 'over' : t >= g.start_ms ? 'running' : t >= g.open_ms ? 'open' : 'wait'; };

  function setupLine() {
    const s = data.setup;
    if (!s) return '<a class="btn small" href="#/setup-check">Setup check · needed today</a>';
    if (s.result === 'skipped') return `<a class="btn small" href="#/setup-check">Setup check · skipped today</a>`;
    const at = ist(Date.parse(s.checked_at));
    return `<a class="btn small" href="#/setup-check">Setup check · ${s.result === 'fail' ? 'problem' : 'done'} ${esc(at)} ${s.result === 'pass' ? '✓' : s.result === 'tips' ? '(tips)' : '!'}</a>`;
  }
  function studentRow(g, s, st) {
    const first = s.name.split(' ')[0];
    if (s.status === 'Completed') return `<div class="lv-st"><span>${esc(s.name)}</span><span class="pill green">Recorded</span></div>`;
    let ask = '';
    if (s.family_joined_at && !s.join_confirmed && st !== 'wait') {
      ask = `<div class="lv-ask" role="alert"><b>${esc(first)}'s family tapped Join at ${esc(ist(Date.parse(s.family_joined_at.slice(0, 16) + ':00+05:30')))}.</b> Are they in the Meet?
        <div class="row"><button class="btn small primary" type="button" data-confirm="${s.class_id}" data-answer="yes">✓ Yes, joined</button><button class="btn small" type="button" data-confirm="${s.class_id}" data-answer="no">Not in the class yet</button></div></div>`;
    } else if (s.join_confirmed) {
      ask = `<div class="small ${s.join_confirmed === 'yes' ? 'ok-text' : 'muted'}">${s.join_confirmed === 'yes' ? '✓ Joined (you confirmed)' : 'Not in the class (you said)'} · <button class="linkish" type="button" data-confirm="${s.class_id}" data-answer="${s.join_confirmed === 'yes' ? 'no' : 'yes'}">change</button></div>`;
    } else if (s.phone) {
      ask = `<div class="lv-ask warn"><b>${esc(first)} hasn't joined (${data.no_show_after}+ minutes).</b>
        <div class="row"><a class="btn small primary" href="https://wa.me/${waDigits(s.phone)}?text=${encodeURIComponent(`Hi! ${first}'s Malayalam class has started. Please join from the class page or the family home.`)}" target="_blank" rel="noopener">WhatsApp the family</a><a class="btn small" href="tel:${esc(s.phone)}">Call ${esc(s.phone)}</a></div></div>`;
    }
    const upd = st === 'running' || st === 'over' ? `<button class="btn small" type="button" data-update="${s.class_id}">Update class</button>` : '';
    // A 1:1 class already has the name as its title: the row only when there is something to do.
    return `${g.students.length > 1 || upd ? `<div class="lv-st"><span>${g.students.length > 1 ? esc(s.name) : ''}</span>${upd}</div>` : ''}${ask}`;
  }
  function draw() {
    if (!el.isConnected) return;
    if (!data || !data.classes.length) { el.innerHTML = ''; el.hidden = true; return; }
    el.hidden = false;
    el.innerHTML = `<section class="panel lv"><div class="row"><h2>Your classes now</h2><span class="spacer"></span>${setupLine()}</div>
      ${data.classes.map(g => {
        const st = stateOf(g); const first = g.students[0];
        const pillTxt = st === 'running' ? `Class running <span class="lv-timer">${span(now() - g.start_ms)}</span>` : st === 'over' ? 'Class time over' : `Starts in ${span(g.start_ms - now())}`;
        const done = g.students.every(s => s.status === 'Completed');
        const canStart = (st === 'open' || st === 'running') && !done;
        return `<article class="lv-c ${st}">
          <div class="row"><span class="pill ${st === 'running' ? 'green' : 'blue'}">${pillTxt}</span><span class="small muted">${esc(ist(g.start_ms))} IST · ${g.minutes} min · ${esc(g.course)} ${esc(g.format)}</span></div>
          <h3>${g.students.map(s => `<a href="#/student/${s.student_id}" title="Open the class page">${esc(s.name)}</a>`).join(', ')}</h3>
          ${g.late_minutes && !g.started_at ? `<p class="small muted">You told the family you're running about ${g.late_minutes} minutes late.</p>` : ''}
          <div class="row lv-btns">
            ${done ? '' : canStart ? `<button class="btn primary" type="button" data-start="${first.class_id}">▶ ${g.started_at ? 'Open Google Meet again' : 'Start class'}</button>`
              : st === 'wait' ? `<button class="btn" type="button" disabled>Start opens at ${esc(ist(g.open_ms))}</button>` : ''}
            ${!g.started_at && !done && now() < g.start_ms + 30 * 60e3 ? `<button class="btn" type="button" data-late-menu="${first.class_id}">I'm running late</button>` : ''}
          </div>
          ${lateOpen === first.class_id ? `<div class="row lv-late"><span class="small">Tell the family:</span>${[5, 10, 15].map(m => `<button class="btn small" type="button" data-late="${first.class_id}" data-min="${m}">${m} min</button>`).join('')}</div>` : ''}
          ${g.students.map(s => studentRow(g, s, st)).join('')}
        </article>`;
      }).join('')}</section>`;
  }
  el.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.start) return startClass(Number(b.dataset.start), { onDone: () => { load(); onChange && onChange(); } });
    if (b.dataset.lateMenu) { lateOpen = lateOpen === Number(b.dataset.lateMenu) ? null : Number(b.dataset.lateMenu); draw(); return; }
    if (b.dataset.late) {
      try { await api('POST', `/api/classes/${b.dataset.late}/late`, { minutes: Number(b.dataset.min) }); toast(`The family sees: running about ${b.dataset.min} minutes late`); lateOpen = null; load(); }
      catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (b.dataset.confirm) {
      b.disabled = true;
      try { await api('POST', `/api/classes/${b.dataset.confirm}/join-confirm`, { answer: b.dataset.answer }); load(); }
      catch (err) { toast(err.message, 'error'); b.disabled = false; }
      return;
    }
    if (b.dataset.update) location.hash = `#/class/${Number(b.dataset.update)}`; // the class page, for any class
  });
  const timer = setInterval(() => {
    if (!el.isConnected) { clearInterval(timer); return; }
    if (document.visibilityState !== 'visible') return;
    const near = data && data.classes.some(g => now() >= g.open_ms - 5 * 60e3 && now() < g.end_ms + 5 * 60e3);
    const since = Date.now() - lastFetch;
    if ((near && since > 15000) || since > 60000) load(); else if (data && data.classes.length) {
      // Only the clocks move between checks.
      el.querySelectorAll('.lv-c').forEach((c, i) => { const g = data.classes[i]; const p = c.querySelector('.pill'); if (!g || !p) return;
        const st = stateOf(g); p.innerHTML = st === 'running' ? `Class running <span class="lv-timer">${span(now() - g.start_ms)}</span>` : st === 'over' ? 'Class time over' : `Starts in ${span(g.start_ms - now())}`; });
    }
  }, 1000);
  load();
}
