// Monitor page (no login, PT-03): one student's course, teacher, weekly slot, how classes are held, attendance,
// upcoming and recent classes, and payment status. The Manager can switch the link off or replace it.
import { practiceBand } from './practice-band.js';
practiceBand(); // a link made during Demo time: yellow "Practice link" band
import { monitorHtml } from './monitor-view.js';
const token = location.pathname.split('/').filter(Boolean).pop();
const box = document.getElementById('sp');
const sub = document.getElementById('sp-sub');

(async () => {
  let d;
  try {
    const r = await fetch(`/api/public/monitor/${encodeURIComponent(token)}`);
    if (!r.ok) throw new Error();
    d = await r.json();
  } catch {
    box.innerHTML = '<div class="fb-done"><div class="fb-big">Page not found</div><p>This link is not valid any more. Ask Nalla Malayalam Language Academy for a new one.</p></div>';
    return;
  }
  sub.textContent = `${d.student.name} · ${d.student.code}`;
  box.innerHTML = monitorHtml(d);
})();
