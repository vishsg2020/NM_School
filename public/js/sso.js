// /sso: NM Office sends the browser here with a one-time pass (?ticket=…&back=/classes). The pass is taken off the address
// at once (so it isn't kept in history), sent to the server to exchange, and never stored or logged here.
const box = document.getElementById('sso');
const q = new URLSearchParams(location.search);
const ticket = q.get('ticket') || '';
const back = q.get('back') || '/';
history.replaceState(null, '', '/sso');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function say(title, html) { box.innerHTML = `<h2>${esc(title)}</h2>${html}`; box.setAttribute('role', 'alert'); }
const fallback = '<p class="small muted sso-alt">NM Office not working? <a href="/#/sign-in">Sign in with this app\'s own login</a></p>';

async function run() {
  let r, data;
  try {
    r = await fetch('/api/sso/exchange', { method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app' }, body: JSON.stringify({ ticket, back }) });
    data = await r.json().catch(() => ({}));
  } catch {
    say('Could not sign you in', `<div class="notice error">The app could not be reached. Check your connection and try again.</div>${fallback}`); return;
  }
  if (r.ok) {
    // back is a path inside the app ("/classes?x=1"): the app's pages live after "#".
    const path = data.back && data.back !== '/' ? data.back : '/dashboard';
    location.replace('/#' + path);
    return;
  }
  const office = await fetch('/api/sso/config').then(x => x.json()).catch(() => ({}));
  const again = office.on ? `<a class="btn primary" href="${esc(office.office_url)}/sso/start?app=school&amp;back=${encodeURIComponent(back)}">Sign in with NM Office again</a>` : '';
  if (data.code === 'NO_ACCESS') {
    say('No access', `<div class="notice error">You have no access to this app. Ask the Owner.</div>
      <p class="muted small">You are signed in to NM Office as ${esc(data.email || 'someone')}, but the Online school has no active login with that email.</p>
      ${office.on ? `<a class="btn" href="${esc(office.office_url)}">Back to NM Office</a>` : ''}`);
  } else if (data.code === 'DOWNTIME') {
    say('Downtime', '<p>The app is being used for a training demo right now, so it is not available to teachers.</p><p class="muted">Please try again a little later.</p>');
  } else if (data.code === 'SSO_PASS') {
    say('Sign-in link expired', `<div class="notice warn">This sign-in link has expired or was already used. It works once, for one minute.</div>${again}${fallback}`);
  } else {
    say('Could not sign you in', `<div class="notice error">${esc(data.error || 'Something went wrong.')}</div>${again}${fallback}`);
  }
}
run();
