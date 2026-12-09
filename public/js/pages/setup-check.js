// Teacher setup check (about 30 seconds, once a day before the first Start class): camera, microphone, sound,
// internet, light, face in the frame, battery and browser. The camera and microphone stay on this device:
// nothing is recorded or uploaded, only the results are saved. The checks themselves are shared with the family
// device check (device-check.js).
import { get, api, esc, html, toast, go, state } from '../core.js';
import { mountDeviceCheck } from '../device-check.js';

export async function render(page) {
  if (!state.me || !state.me.teacher_id) {
    page.innerHTML = '<div class="page-head"><div><h1>Setup check</h1></div></div><div class="notice info">The setup check is for teacher logins: it tests the camera, microphone, sound and internet on the teacher\'s own device.</div>';
    return;
  }
  const me = await get('/api/setup-checks/me');
  page.innerHTML = html`<div class="page-head"><div><h1>Setup check</h1>
      <div class="sub">About 30 seconds. Nothing is recorded or uploaded: only the results are saved.${me.today ? ` Done today: ${esc({ pass: 'ready', tips: 'ready, with tips', fail: 'a problem', skipped: 'skipped' }[me.today.result])}.` : ''}</div></div>
      <div class="actions"><a class="btn" href="#/today">‹ Today</a></div></div>
    <div id="sc-root"></div>`;
  const check = mountDeviceCheck(page.querySelector('#sc-root'), {
    onSave: async ({ result, details }) => {
      try {
        await api('POST', '/api/setup-checks', { result, details });
        toast(result === 'fail' ? 'Saved. Please fix the problem before class; the Manager can see it.' : 'Setup check saved');
        go('/today');
      } catch (e) { toast(e.message, 'error'); throw e; }
    },
  });
  // Leaving the page switches the camera and microphone off.
  const guard = setInterval(() => { if (!page.isConnected || !location.hash.startsWith('#/setup-check')) { check.stop(); clearInterval(guard); } }, 500);
}
