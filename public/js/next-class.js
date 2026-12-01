// The next class card: a live countdown, and Join, which opens a few minutes before the class (Settings → General → Classes).
// Used on the family home and on the student page (no login). Tapping Join records the time (the teacher sees it) and
// opens Google Meet. The card refreshes itself: every 15 seconds around the class, otherwise every few minutes.
import { esc } from './shared.js';

const ist = ms => new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s?(am|pm)$/i, (_, x) => ' ' + x.toUpperCase());
const istDay = (ms, nowMs) => {
  const d = new Date(ms + 330 * 60000).toISOString().slice(0, 10); const now = new Date(nowMs + 330 * 60000);
  const today = now.toISOString().slice(0, 10); const tmr = new Date(now.getTime() + 864e5).toISOString().slice(0, 10);
  return d === today ? 'Today' : d === tmr ? 'Tomorrow' : new Date(ms).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
};
const two = n => String(Math.max(0, Math.floor(n))).padStart(2, '0');
function clock(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const d = Math.floor(s / 86400);
  return { d, h: two((s % 86400) / 3600), m: two((s % 3600) / 60), s: two(s % 60) };
}

export function mountNextClass(el, token, { calendar = true } = {}) {
  const base = `/api/public/student/${encodeURIComponent(token)}`;
  let data = null; let offset = 0; let timer = null; let lastFetch = 0; let tappedAt = null;
  const now = () => Date.now() + offset;
  async function load() {
    lastFetch = Date.now();
    try {
      const r = await fetch(base + '/next', { headers: { 'X-Requested-With': 'nm-app' } });
      if (!r.ok) throw new Error();
      data = await r.json(); offset = data.now - Date.now();
    } catch { /* keep the last card; try again at the next tick */ }
    draw();
  }
  function stateOf(n) {
    const t = now();
    if (t >= n.end_ms) return 'over';
    if (t >= n.start_ms) return 'running';
    if (t >= n.open_ms) return 'open';
    return 'wait';
  }
  function draw() {
    if (!el.isConnected) { clearInterval(timer); return; }
    const n = data && data.next;
    if (!n) { el.innerHTML = ''; el.hidden = true; return; }
    el.hidden = false;
    const st = stateOf(n);
    if (st === 'over') { load(); return; }
    const joined = tappedAt || (n.joined_at ? ist(Date.parse(`${n.joined_at.slice(0, 16)}:00+05:30`)) : null);
    const c = st === 'running' ? clock(now() - n.start_ms) : clock(n.start_ms - now());
    const who = n.substitute ? `${esc(n.substitute)} (substitute)` : esc(n.teacher);
    const canJoin = st === 'open' || st === 'running';
    const joinBtn = !canJoin
      ? `<button class="nc-join" type="button" disabled>Join opens at ${esc(ist(n.open_ms))}</button>`
      : n.meet_link
        ? `<a class="nc-join on${st === 'open' && !joined ? ' glow' : ''}" id="nc-join" href="${esc(n.meet_link)}" target="_blank" rel="noopener">▶ ${joined ? 'Open Google Meet again' : 'Join class'}</a>`
        : '<p class="nc-note">The class link is not ready yet. Please message us on WhatsApp.</p>';
    const webcal = `webcal://${location.host}${base}/calendar.ics`;
    el.innerHTML = `<div class="nc ${st}">
      <div class="nc-top">${st === 'running' ? `Class running · started ${esc(ist(n.start_ms))}` : 'Next class'} · with ${who}</div>
      <div class="nc-clock" role="timer" aria-live="off">${c.d ? `<span>${c.d}<small>${c.d === 1 ? 'day' : 'days'}</small></span>` : ''}<span>${c.h}<small>hours</small></span><span>${c.m}<small>min</small></span><span>${c.s}<small>sec</small></span></div>
      <div class="nc-when"><b>${esc(istDay(n.start_ms, now()))}, ${esc(ist(n.start_ms))} IST</b>${n.local ? ` · ${esc(n.local)}` : ''} · ${n.minutes} min</div>
      ${n.late_minutes && !n.teacher_started ? `<p class="nc-late">${esc(n.substitute || n.teacher)} is running about ${n.late_minutes} minutes late. The class starts a little later; please keep this page open.</p>` : ''}
      ${st === 'running' && n.teacher_started && !joined ? `<p class="nc-note">${esc(n.substitute || n.teacher)} has started the class.</p>` : ''}
      ${joinBtn}
      ${joined && n.join_confirmed === 'yes' ? `<p class="nc-ok">✓ ${esc(n.substitute || n.teacher)} confirmed you joined.</p>`
        : joined && n.join_confirmed === 'no' ? `<p class="nc-late">${esc(n.substitute || n.teacher)} can't see you in the class yet. Please check you are in the Google Meet.</p>`
        : joined ? `<p class="nc-note">You tapped Join at ${esc(joined)}. Waiting for ${esc(n.substitute || n.teacher)} to see you in the class…</p>`
        : canJoin ? '' : `<p class="nc-note">Join opens ${data.open_minutes} minutes before the class.</p>`}
      ${calendar ? `<p class="nc-cal"><a href="${esc(webcal)}">📅 Add all classes to my calendar</a> · <a href="https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcal)}" target="_blank" rel="noopener">Google Calendar</a></p>` : ''}
    </div>`;
    el.querySelector('#nc-join')?.addEventListener('click', () => {
      tappedAt = ist(now());
      fetch(base + '/join', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app' }, body: '{}' }).catch(() => {});
      setTimeout(draw, 50);
    });
  }
  timer = setInterval(() => {
    if (!el.isConnected) { clearInterval(timer); return; }
    const n = data && data.next;
    const t = now();
    const near = n && t >= n.open_ms - 60e3 && t < n.end_ms + 60e3;
    // Fetch again when Join is about to open (the Meet link comes with it), around the class, or every 5 minutes.
    const since = Date.now() - lastFetch;
    if ((n && !n.open && t >= n.open_ms && since > 2000) || (near && since > 15000) || since > 300000) load();
    else draw();
  }, 1000);
  load();
}
