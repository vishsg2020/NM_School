// Push notifications in the browser: the "Turn on notifications" card and My notifications (staff and family).
// call(method, url, body) is the page's own API helper; base is '/api/push' (staff) or '/api/family/push' (family).
import { esc } from './shared.js';

const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};
export const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;
const ios = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const standalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
/** iPhone and iPad show push only for an app added to the Home Screen (iOS 16.4+). */
export const needsHomeScreen = () => ios() && !standalone();

const b64 = s => { const p = '='.repeat((4 - (s.length % 4)) % 4); const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, c => c.charCodeAt(0)); };

async function currentSub() {
  if (!supported()) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

/** What My notifications needs: the server key, the kinds (on/off), the devices, and this device's state. */
export async function pushState(call, base) {
  const sub = await currentSub().catch(() => null);
  const p = await call('GET', `${base}/prefs${sub ? `?endpoint=${encodeURIComponent(sub.endpoint)}` : ''}`);
  const here = !!sub && p.devices.some(d => d.this);
  return { ...p, on: here && Notification.permission === 'granted', permission: supported() ? Notification.permission : 'unsupported' };
}

export async function turnOn(call, base, key) {
  if (!supported()) throw new Error('This browser cannot show notifications');
  if (needsHomeScreen()) throw new Error('On iPhone, add this app to the Home Screen first, then open it from the icon');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error(perm === 'denied' ? 'Notifications are blocked for this site. Allow them in the browser settings.' : 'Notifications were not allowed');
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // The browser asks its push service (Google, Apple, Mozilla); without internet this can hang, so stop after 20 seconds.
  if (!sub) sub = await Promise.race([reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key) }),
    new Promise((_, no) => setTimeout(() => no(new Error("Couldn't reach the browser's notification service. Check the internet connection and try again.")), 20000))]);
  await call('POST', `${base}/devices`, { subscription: sub.toJSON() });
}

export async function turnOff(call, base) {
  const sub = await currentSub();
  if (!sub) return;
  await call('POST', `${base}/devices/remove`, { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

/** The once-only card: "Turn on notifications". Hidden when not possible, already on, blocked, or dismissed. */
export async function mountPushCard(el, { call, base, text, settings }) {
  if (!el || !supported() || store.get('nm-push-card') === 'x') return;
  let st;
  try { st = await pushState(call, base); } catch { return; }
  if (!st.key || !st.kinds.length || st.on || st.permission === 'denied') return;
  const hs = needsHomeScreen();
  el.innerHTML = `<section class="push-card" role="region" aria-label="Notifications">
    <span class="push-ic" aria-hidden="true">🔔</span>
    <div><b>Turn on notifications</b><p class="small">${esc(text)}</p>
      ${hs ? '<p class="small"><b>iPhone:</b> add this app to the Home Screen first (Share ⬆︎ → Add to Home Screen), then open it from the icon.</p>' : ''}
      <div class="push-btns">${hs ? '' : '<button class="btn primary small" type="button" data-push-on>Turn on</button>'}
        ${settings ? `<a class="btn small" href="${esc(settings)}">Choose which</a>` : ''}<button class="btn small" type="button" data-push-x>Not now</button></div>
      <p class="err-text small" role="alert" data-push-err></p></div></section>`;
  el.querySelector('[data-push-x]').addEventListener('click', () => { store.set('nm-push-card', 'x'); el.innerHTML = ''; });
  el.querySelector('[data-push-on]')?.addEventListener('click', async ev => {
    ev.target.disabled = true;
    try { await turnOn(call, base, st.key); el.innerHTML = '<p class="push-ok">🔔 Notifications are on for this device.</p>'; setTimeout(() => { el.innerHTML = ''; }, 4000); }
    catch (e) { el.querySelector('[data-push-err]').textContent = e.message; ev.target.disabled = false; }
  });
}

/** My notifications: this device on/off, which kinds, the devices, and a test. */
export async function mountPushSettings(el, { call, base, toast = () => {} }) {
  let st;
  const draw = () => {
    const can = supported() && !!st.key;
    // Not switched on yet (no keys on the server): one plain line, no choices that do nothing.
    if (!st.key) { el.innerHTML = '<div class="push-set"><p class="small muted">Phone notifications are not switched on yet. Until then, everything stays here in the app.</p></div>'; return; }
    el.innerHTML = `<div class="push-set">
      <div class="push-dev"><div><b>This device</b> · <span class="${st.on ? 'ok-text' : 'muted'}">${st.on ? 'On ✓' : 'Off'}</span>
        <div class="small muted">${!st.key ? 'Push notifications are not set up on the server yet.'
          : !supported() ? 'This browser cannot show notifications.'
            : needsHomeScreen() ? 'iPhone: add this app to the Home Screen, then open it from the icon to turn notifications on.'
              : st.permission === 'denied' ? 'Blocked in the browser settings for this site. Allow notifications there, then come back.' : 'Notifications pop up on this phone or computer, even when the app is closed.'}</div></div>
        ${can && !needsHomeScreen() && st.permission !== 'denied' ? `<button class="btn ${st.on ? '' : 'primary'} small" type="button" data-toggle>${st.on ? 'Turn off' : 'Turn on'}</button>` : ''}</div>
      ${st.kinds.length ? `<fieldset class="push-kinds"><legend>Send me</legend>${st.kinds.map(k => `<label class="check"><input type="checkbox" name="${esc(k.kind)}" ${k.on ? 'checked' : ''}> ${esc(k.label)}</label>`).join('')}</fieldset>`
        : '<p class="muted small">There are no phone notifications for your role yet. Everything stays in the 🔔 bell.</p>'}
      ${st.devices.length ? `<p class="small muted">On ${st.devices.length === 1 ? '1 device' : `${st.devices.length} devices`}: ${st.devices.map(d => `${esc(d.label)}${d.this ? ' (this one)' : ''}`).join(', ')}</p>` : ''}
      ${st.on ? '<button class="btn small" type="button" data-test>Send me a test</button>' : ''}
      <p class="err-text small" role="alert" data-err></p></div>`;
  };
  const load = async () => { st = await pushState(call, base); draw(); };
  el.addEventListener('change', async ev => {
    if (!ev.target.matches('.push-kinds input')) return;
    const off = [...el.querySelectorAll('.push-kinds input')].filter(i => !i.checked).map(i => i.name);
    try { await call('PUT', `${base}/prefs`, { off }); toast('Saved'); } catch (e) { el.querySelector('[data-err]').textContent = e.message; }
  });
  el.addEventListener('click', async ev => {
    const b = ev.target.closest('button'); if (!b) return;
    const err = el.querySelector('[data-err]'); err.textContent = '';
    b.disabled = true;
    try {
      if (b.matches('[data-toggle]')) { if (st.on) await turnOff(call, base); else await turnOn(call, base, st.key); await load(); toast(st.on ? 'Notifications on for this device' : 'Notifications off for this device'); }
      else if (b.matches('[data-test]')) { await call('POST', `${base}/test`); toast('Test sent. It should pop up in a few seconds.'); b.disabled = false; }
    } catch (e) { err.textContent = e.message; b.disabled = false; }
  });
  try { await load(); } catch (e) { el.innerHTML = `<p class="err-text">${esc(e.message)}</p>`; }
}
