// The family device check on the candidate and student pages: each result (camera, microphone, sound, internet,
// device, headphones) with a tip for the family, and Send on WhatsApp for Sales and the Manager.
import { api, get, esc, fmtStamp, toast, pill } from './core.js';
import { waNumber } from './share.js';

const LABEL = { camera: 'Camera', mic: 'Microphone', speaker: 'Sound', internet: 'Internet', device: 'Device', headphones: 'Headphones', battery: 'Battery', browser: 'Browser' };
const ORDER = ['camera', 'mic', 'speaker', 'internet', 'device', 'headphones'];

function tips(c) {
  const out = [];
  if (c.internet && c.internet.s !== 'ok') out.push('sit near the Wi-Fi router and close other apps');
  if (c.device && c.device.s !== 'ok') out.push('use a laptop or tablet if you can');
  if (c.headphones && c.headphones.s !== 'ok') out.push('use headphones with a microphone');
  if (c.camera && c.camera.s === 'bad') out.push('allow the camera and microphone for the class site');
  if (c.speaker && c.speaker.s === 'bad') out.push('check the volume');
  return out;
}

/** Draw the panel into `el`. dc: the saved check (or null). candidateId and canSend decide the button. */
export function devicePanel(el, dc, { candidateId, canSend, onChange }) {
  const checks = (dc && dc.details && dc.details.checks) || {};
  const shown = ORDER.filter(k => checks[k]);
  const head = !dc ? '<p class="small muted">Not sent yet. The family tests the camera, microphone, sound and internet on the device for class, before the demo or class 1.</p>'
    : !dc.done_at ? `<p class="small">${pill('Sent', 'amber').__raw} ${esc(fmtStamp(dc.sent_at))}${dc.sent_by ? ` by ${esc(dc.sent_by)}` : ''} · waiting for the family</p>`
      : `<p class="small">${pill({ pass: 'Ready', tips: 'Ready, with tips', fail: 'Needs fixing' }[dc.result] || 'Done', { pass: 'green', tips: 'amber', fail: 'red' }[dc.result] || '').__raw} ${esc(fmtStamp(dc.done_at))}</p>`;
  const grid = shown.length ? `<div class="dvc-grid">${shown.map(k => { const x = checks[k]; const ic = { ok: '✓', tip: '!', bad: '✕', wait: '…' }[x.s] || '…';
    return `<div class="dvc s-${esc(x.s)}"><b>${ic} ${esc(LABEL[k])}</b><span>${esc(x.text)}</span></div>`; }).join('')}</div>` : '';
  const t = tips(checks);
  const plat = { meet: 'Google Meet', whatsapp: 'WhatsApp video', either: 'Either is fine' }[(dc && dc.details && dc.details.info && dc.details.info.platform) || ''];
  el.innerHTML = `<section class="panel dvc-panel"><h2>Device check</h2>${head}${plat ? `<p class="dvc-plat"><b>Easier for the family:</b> ${esc(plat)}</p>` : ''}${grid}
    ${t.length ? `<p class="small muted">Tip for the family: ${esc(t.join('; '))}.</p>` : ''}
    ${canSend ? `<div class="row"><button class="btn small${dc ? '' : ' primary'}" type="button" data-dvc-send><span class="waicon" aria-hidden="true"></span>${dc ? 'Send again on WhatsApp' : 'Send on WhatsApp'}</button></div>` : ''}</section>`;
  el.querySelector('[data-dvc-send]')?.addEventListener('click', async () => {
    const w = window.open('', '_blank'); // opened now so the browser doesn't block it
    try {
      const r = await api('POST', `/api/candidates/${candidateId}/device-check`, {});
      const url = `https://wa.me/${waNumber(r.phone || '')}?text=${encodeURIComponent(r.message)}`;
      if (w) w.location = url; else location.href = url;
      onChange && onChange();
    } catch (e) { if (w) w.close(); toast(e.message, 'error'); }
  });
}

/** Load and draw for a candidate. */
export async function mountDevicePanel(el, candidateId, { canSend }) {
  if (!el) return;
  const draw = async () => { try { devicePanel(el, await get(`/api/candidates/${candidateId}/device-check`), { candidateId, canSend, onChange: draw }); } catch { el.innerHTML = ''; } };
  await draw();
}
