// Family device check (no login): the family opens the link on the device the student will use for class and runs
// the same checks as the teachers (camera, microphone, sound, internet) plus the device and headphones.
// Nothing is recorded; only the results go to the Academy (the candidate and student pages).
import { practiceBand } from './practice-band.js';
import { esc } from './shared.js';
import { mountDeviceCheck } from './device-check.js';
practiceBand();
const token = location.pathname.split('/').filter(Boolean).pop();
const box = document.getElementById('dc');
// Google Meet or WhatsApp video: what suits the family (shown to the team and the teacher).
const PLATFORMS = { meet: 'Google Meet', whatsapp: 'WhatsApp video', either: 'Either is fine' };
let platform = null;
// Opened from the family app: back to it after sending.
const fromApp = new URLSearchParams(location.search).get('from') === 'app';

function thanks(name, result) {
  box.innerHTML = `<div class="lv-ok" aria-hidden="true">✓</div><h1 class="lv-h">Thank you, sent</h1>
    <p>${result === 'fail' ? `Something needs fixing before ${esc(name)}'s class. We'll message you on WhatsApp to help.`
      : result === 'tips' ? `${esc(name)} is ready, with a few tips. The teacher will see the results and can help.` : `${esc(name)} is ready for class. The teacher will see the results.`}</p>
    <p class="muted small">Changed device or fixed something? <button class="btn small" type="button" id="dc-again">Check again</button></p>
    ${fromApp ? '<p><a class="btn primary" href="/family">Back to the app</a></p>' : ''}`;
  box.querySelector('#dc-again').addEventListener('click', () => start(name));
}
function start(name) {
  box.innerHTML = `<h1 class="lv-h">Ready for ${esc(name)}'s class?</h1>
    <p class="muted">About 1 minute, on the phone, tablet or laptop ${esc(name)} will use for class. Nothing is recorded: only the results go to the Academy.</p>
    <fieldset class="dc-q"><legend>Which is easier for your classes?</legend><p class="small muted">The teacher will use what suits you best.</p>
      <div class="dc-opts">${Object.entries(PLATFORMS).map(([k, v]) => `<label><input type="radio" name="dc-plat" value="${k}"${k === platform ? ' checked' : ''}><span>${v}</span></label>`).join('')}</div></fieldset>
    <div id="dc-root"></div><p class="small error" id="dc-err" hidden></p>`;
  box.querySelectorAll('input[name=dc-plat]').forEach(r => r.addEventListener('change', () => { platform = r.value; }));
  mountDeviceCheck(box.querySelector('#dc-root'), {
    family: true, speedUrl: `/api/public/device-check/${encodeURIComponent(token)}/speedtest`,
    saveLabel: 'Send to the Academy', saveHint: `Results go to ${name}'s teacher and the Academy.`,
    onSave: async ({ result, checks, info }) => {
      const res = await fetch(`/api/public/device-check/${encodeURIComponent(token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app' }, body: JSON.stringify({ result, checks, info: { ...info, ...(platform ? { platform } : {}) } }) });
      if (!res.ok) { const err = box.querySelector('#dc-err'); err.hidden = false; err.textContent = 'Could not send. Check the internet and try again.'; throw new Error('send'); }
      thanks(name, result);
    },
  });
}

(async () => {
  try {
    const res = await fetch(`/api/public/device-check/${encodeURIComponent(token)}`, { headers: { 'X-Requested-With': 'nm-app' } });
    if (!res.ok) throw new Error('link');
    const d = await res.json();
    const name = d.student || 'your child';
    if (d.done_at) thanks(name, d.result); else start(name);
  } catch {
    box.innerHTML = '<div class="fb-done"><div class="fb-big">Link not found</div><p>Please message us on WhatsApp: +91 96452 09001.</p></div>';
  }
})();
