// The device check used by teachers (setup check, once a day before class) and families (a link before the demo or
// class 1): camera, microphone, sound, internet, battery and browser; teachers also check the light and their face in
// the oval, families the kind of device and headphones. The camera and microphone stay on this device: nothing is
// recorded or uploaded, only the results are saved.
import { esc } from './shared.js';

const TEACHER = [['camera', 'Camera'], ['mic', 'Microphone: say “Namaskaram”'], ['speaker', 'Speakers: the test sound'], ['internet', 'Internet'],
  ['light', 'Light on your face'], ['face', 'Face in the oval'], ['battery', 'Battery'], ['browser', 'Browser']];
const FAMILY = [['camera', 'Camera'], ['mic', 'Microphone: say “Namaskaram”'], ['speaker', 'Speakers: the test sound'], ['internet', 'Internet'],
  ['device', 'Device'], ['headphones', 'Headphones with a microphone?'], ['battery', 'Battery'], ['browser', 'Browser']];

export const browserName = () => {
  const u = navigator.userAgent;
  if (/Edg\//.test(u)) return 'Edge'; if (/OPR\//.test(u)) return 'Opera'; if (/Chrome\//.test(u)) return 'Chrome';
  if (/Firefox\//.test(u)) return 'Firefox'; if (/Safari\//.test(u)) return 'Safari'; return 'Other';
};
/** Phone, tablet or computer, from the browser and the screen size. */
export function deviceKind() {
  const ua = navigator.userAgent; const touch = navigator.maxTouchPoints > 0;
  const small = Math.min(screen.width || 0, screen.height || 0);
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touch) || (/Android/.test(ua) && !/Mobile/.test(ua))) return 'Tablet';
  if (/iPhone|iPod|Mobi|Android/.test(ua) || (touch && small && small < 600)) return 'Phone';
  return 'Computer';
}

/**
 * Draw the check into `root` and run it when Start is tapped.
 * family: the family version (device and headphones instead of light and face).
 * speedUrl: the small download for the internet test. saveLabel and onSave({ result, details, checks, info }) save it.
 */
export function mountDeviceCheck(root, { family = false, speedUrl = '/api/speedtest', saveLabel = 'Save result', saveHint = '', onSave }) {
  const CHECKS = family ? FAMILY : TEACHER;
  const r = {}; // check → { s: 'ok' | 'tip' | 'bad' | 'wait', text }
  const d = { browser: browserName() };
  let stream = null; let audio = null; let raf = 0; let lightTimer = 0; let micPeak = 0;
  const stop = () => {
    cancelAnimationFrame(raf); clearInterval(lightTimer);
    if (stream) stream.getTracks().forEach(t => t.stop());
    if (audio) audio.close().catch(() => {});
    stream = null; audio = null;
  };

  root.innerHTML = `<div class="sc-grid">
      <section class="panel"><div class="sc-cam"><video id="sc-video" autoplay muted playsinline></video>${family ? '' : '<div class="sc-oval" aria-hidden="true"></div>'}
        <div class="sc-off" id="sc-off"><button class="btn primary" type="button" id="sc-go">Start the check</button><p class="small">Your browser will ask to use the camera and microphone.</p></div></div>
        ${family ? '' : '<label class="check sc-face"><input type="checkbox" id="sc-face"> My face is inside the oval, with my eyes near the top line</label>'}
        <canvas id="sc-canvas" width="64" height="36" hidden></canvas></section>
      <section class="panel"><div id="sc-list"></div>
        <div class="row sc-foot"><span id="sc-sum"></span><span class="spacer"></span><button class="btn primary" type="button" id="sc-save" disabled>${esc(saveLabel)}</button></div>
        ${saveHint ? `<p class="small muted sc-hint">${esc(saveHint)}</p>` : ''}</section>
    </div>`;
  const list = root.querySelector('#sc-list'); const video = root.querySelector('#sc-video');
  const mark = (k, s, text) => { r[k] = { s, text }; draw(); };
  function verdict() {
    const bad = ['camera', 'mic', 'speaker', 'internet'].some(k => r[k] && r[k].s === 'bad');
    const settled = k => r[k] && r[k].s !== 'wait';
    // A blocked or missing camera can be saved as a problem straight away.
    const done = settled('internet') && (r.camera && r.camera.s === 'bad' ? true : ['camera', 'speaker', ...(family ? ['headphones'] : [])].every(settled));
    const tips = CHECKS.some(([k]) => r[k] && r[k].s === 'tip');
    return { done, result: bad ? 'fail' : tips ? 'tips' : 'pass' };
  }
  function draw() {
    list.innerHTML = CHECKS.map(([k, label]) => {
      const x = r[k] || { s: 'wait', text: 'Waiting…' };
      const icon = { ok: '✓', tip: '!', bad: '✕', wait: '…' }[x.s];
      const extra = k === 'speaker' && r.camera ? `<span class="row sc-mini"><button class="btn small" type="button" id="sc-beep">Play test sound</button>${x.s === 'wait' && x.played ? '<button class="btn small" type="button" data-heard="yes">I heard it</button><button class="btn small" type="button" data-heard="no">No sound</button>' : ''}</span>`
        : k === 'mic' ? '<span class="sc-meter" aria-hidden="true"><i id="sc-level"></i></span>'
          : k === 'light' && r.light ? '<button class="btn small" type="button" id="sc-light">Check again</button>'
            : k === 'headphones' && r.camera ? '<span class="row sc-mini"><button class="btn small" type="button" data-hp="yes">Yes</button><button class="btn small" type="button" data-hp="no">No</button></span>' : '';
      return `<div class="sc-row s-${x.s}"><span class="sc-ic" aria-hidden="true">${icon}</span><div><b>${esc(label)}</b><div class="small muted">${esc(x.text)}</div></div>${extra}</div>`;
    }).join('');
    const v = verdict();
    root.querySelector('#sc-sum').innerHTML = !v.done ? '<span class="small muted">Finish the checks to save</span>'
      : `<span class="pill ${{ pass: 'green', tips: 'amber', fail: 'red' }[v.result]}">${family ? { pass: 'Ready for class', tips: 'Ready, with tips', fail: 'Needs fixing before class' }[v.result] : { pass: 'Ready to teach', tips: 'Ready, with tips', fail: 'Fix this before class' }[v.result]}</span>`;
    root.querySelector('#sc-save').disabled = !v.done;
  }
  draw();

  // Light: the average brightness of a tiny copy of the picture (this stays in the browser).
  function sampleLight() {
    if (family) return;
    const c = root.querySelector('#sc-canvas'); const g = c.getContext('2d', { willReadFrequently: true });
    if (!video.videoWidth) return;
    g.drawImage(video, 0, 0, 64, 36);
    const px = g.getImageData(16, 4, 32, 28).data; let sum = 0;
    for (let i = 0; i < px.length; i += 4) sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
    const b = Math.round(sum / (px.length / 4)); d.brightness = b;
    if (b < 60) mark('light', 'tip', 'A bit dark. Face a window or a lamp.');
    else if (b > 220) mark('light', 'tip', 'Very bright. Light behind you? Turn so the light is on your face.');
    else mark('light', 'ok', 'Good light on your face');
  }
  async function network() {
    mark('internet', 'wait', 'Testing…');
    try {
      const pings = [];
      for (let i = 0; i < 3; i++) { const t0 = performance.now(); await fetch('/api/health', { cache: 'no-store' }); pings.push(performance.now() - t0); }
      const t0 = performance.now(); const res = await fetch(speedUrl, { cache: 'no-store', headers: { 'X-Requested-With': 'nm-app' } });
      if (!res.ok) throw new Error('speed');
      const buf = await res.arrayBuffer();
      const secs = Math.max(0.05, (performance.now() - t0) / 1000);
      const mbps = (buf.byteLength * 8) / secs / 1e6; const ping = Math.min(...pings);
      d.mbps = mbps; d.ping_ms = ping;
      const txt = `${mbps >= 10 ? Math.round(mbps) : mbps.toFixed(1)} Mbps · ${Math.round(ping)} ms`;
      if (mbps < 1) mark('internet', 'bad', `${txt}: too slow for video. Move closer to the Wi-Fi or use mobile data.`);
      else if (mbps < 3 || ping > 300) mark('internet', 'tip', `${txt}: video may freeze. ${family ? 'Sit near the Wi-Fi router and close other apps.' : 'Close other apps and downloads.'}`);
      else mark('internet', 'ok', `${txt}: good for video`);
    } catch { mark('internet', 'bad', 'Could not reach the internet test. Check the connection.'); }
  }
  async function battery() {
    try {
      if (!navigator.getBattery) { mark('battery', 'ok', 'Not shown by this browser'); return; }
      const b = await navigator.getBattery(); d.battery_pct = Math.round(b.level * 100); d.battery = b.charging ? 'charging' : 'on battery';
      if (b.level < 0.2 && !b.charging) mark('battery', 'tip', `${d.battery_pct}%: plug in the charger before class`);
      else mark('battery', 'ok', `${d.battery_pct}%${b.charging ? ', charging' : ''}`);
    } catch { mark('battery', 'ok', 'Not shown by this browser'); }
  }
  function beep() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      [0, 0.35, 0.7].forEach((t, i) => { const o = ctx.createOscillator(); const gn = ctx.createGain(); o.frequency.value = [523, 659, 784][i];
        gn.gain.setValueAtTime(0.0001, ctx.currentTime + t); gn.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + t + 0.03); gn.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.3);
        o.connect(gn).connect(ctx.destination); o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.32); });
      setTimeout(() => ctx.close().catch(() => {}), 1500);
      r.speaker = { s: 'wait', text: 'Did you hear three short notes?', played: true }; draw();
    } catch { mark('speaker', 'bad', 'This browser could not play sound'); }
  }

  root.querySelector('#sc-go').addEventListener('click', async () => {
    const goodBrowser = ['Chrome', 'Edge', 'Safari', 'Firefox'].includes(d.browser);
    mark('browser', goodBrowser ? 'ok' : 'tip', goodBrowser ? d.browser : `${d.browser}: Google Meet works best in Chrome`);
    if (family) {
      d.device = deviceKind();
      if (d.device === 'Phone') mark('device', 'tip', 'Phone, small screen. A laptop or tablet makes reading and writing much easier.');
      else mark('device', 'ok', d.device === 'Tablet' ? 'Tablet: good for class' : 'Laptop or computer: best for class');
    }
    battery(); network();
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: true });
    } catch (e) {
      const blocked = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      mark('camera', 'bad', blocked ? 'Blocked. Allow the camera and microphone for this site (the camera icon in the address bar), then start again.' : 'No camera found, or another app is using it.');
      mark('mic', 'bad', blocked ? 'Blocked' : 'No microphone found');
      return;
    }
    root.querySelector('#sc-off').hidden = true;
    video.srcObject = stream;
    const vt = stream.getVideoTracks()[0]; const at = stream.getAudioTracks()[0];
    const set = vt ? vt.getSettings() : {};
    d.camera = vt ? 'ok' : 'missing'; d.camera_name = vt ? vt.label : ''; d.resolution = set.width ? `${set.width}x${set.height}` : '';
    if (!vt) mark('camera', 'bad', 'No camera found');
    else if (set.height && set.height < 480) mark('camera', 'tip', `${set.width}×${set.height}: low quality. Clean the lens; use a better camera if you can.`);
    else mark('camera', 'ok', `${set.width ? `${set.width}×${set.height}` : 'Working'}${vt.label ? ' · ' + vt.label.replace(/\s*\(.*\)$/, '') : ''}`);
    if (!at) mark('mic', 'bad', 'No microphone found');
    else {
      mark('mic', 'wait', 'Say “Namaskaram” out loud…');
      audio = new (window.AudioContext || window.webkitAudioContext)();
      const an = audio.createAnalyser(); an.fftSize = 512; audio.createMediaStreamSource(stream).connect(an);
      const buf = new Float32Array(an.fftSize); const t0 = performance.now();
      const tick = () => {
        an.getFloatTimeDomainData(buf); let s = 0; for (const v of buf) s += v * v; const rms = Math.sqrt(s / buf.length);
        micPeak = Math.max(micPeak, rms);
        const lv = root.querySelector('#sc-level'); if (lv) lv.style.width = `${Math.min(100, rms * 400)}%`;
        if (r.mic && r.mic.s === 'wait') {
          if (micPeak > 0.04) { d.mic = 'ok'; mark('mic', 'ok', 'We can hear you'); }
          else if (performance.now() - t0 > 12000) { d.mic = 'quiet'; mark('mic', 'tip', 'Very quiet. Check the microphone is not muted and is the right one.'); }
        }
        raf = requestAnimationFrame(tick);
      };
      tick();
    }
    if (!family) {
      video.addEventListener('loadeddata', () => { sampleLight(); }, { once: true });
      lightTimer = setInterval(() => { if (!r.light || r.light.s !== 'ok') sampleLight(); }, 1500);
      r.face = { s: 'tip', text: 'Tick the box when your face is inside the oval' };
    } else r.headphones = { s: 'wait', text: 'Headphones help the teacher hear clearly and stop echo' };
    r.speaker = { s: 'wait', text: 'Play the test sound', played: false };
    draw();
  });
  root.querySelector('#sc-face')?.addEventListener('change', e => { d.face = e.target.checked ? 'ok' : 'not confirmed'; mark('face', e.target.checked ? 'ok' : 'tip', e.target.checked ? 'In the frame' : 'Tick the box when your face is inside the oval'); });
  list.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'sc-beep') beep();
    if (b.id === 'sc-light') sampleLight();
    if (b.dataset.heard) { d.speaker = b.dataset.heard === 'yes' ? 'ok' : 'not heard'; mark('speaker', b.dataset.heard === 'yes' ? 'ok' : 'bad', b.dataset.heard === 'yes' ? 'Heard the test sound' : 'No sound: check the volume and the output (speakers or headphones).'); }
    if (b.dataset.hp) { d.headphones = b.dataset.hp === 'yes' ? 'yes' : 'no'; mark('headphones', b.dataset.hp === 'yes' ? 'ok' : 'tip', b.dataset.hp === 'yes' ? 'Yes, with a microphone' : 'No: headphones with a microphone help the teacher hear clearly and stop echo'); }
  });
  root.querySelector('#sc-save').addEventListener('click', async ev => {
    const v = verdict(); if (!v.done) return;
    ev.target.disabled = true;
    const details = { ...d, light: r.light ? r.light.s : 'not checked', face: d.face || 'not confirmed', mic: d.mic || (r.mic ? r.mic.s : 'not checked'), speaker: d.speaker || 'not checked' };
    const checks = Object.fromEntries(CHECKS.filter(([k]) => r[k]).map(([k]) => [k, { s: r[k].s, text: r[k].text }]));
    const info = { device: d.device, browser: d.browser, mbps: d.mbps != null ? d.mbps.toFixed(1) : null, ping_ms: d.ping_ms != null ? Math.round(d.ping_ms) : null,
      resolution: d.resolution, battery_pct: d.battery_pct, headphones: d.headphones };
    try { await onSave({ result: v.result, details, checks, info }); stop(); } catch { ev.target.disabled = false; } // onSave shows its own error
  });
  return { stop };
}
