// Royalty (no login): the royalty receiver checks a payment the academy recorded and approves it, or says what's
// not right. He types the last 4 digits of his WhatsApp number. One answer per link.
import { practiceBand } from './practice-band.js';
practiceBand(); // a link made during Demo time: yellow "Practice link" band
import { esc, MONTHS } from './shared.js';
const token = location.pathname.split('/').filter(Boolean).pop();
const box = document.getElementById('sp');
const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN');
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dateText = d => { const [y, m, dd] = d.split('-').map(Number); return `${DAYS[new Date(Date.UTC(y, m - 1, dd)).getUTCDay()]} ${dd} ${MONTHS[m - 1]} ${y}`; };
const call = async (method, body) => {
  const r = await fetch(`/api/public/royalty/${encodeURIComponent(token)}`, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Something went wrong. Please try again.'); return j;
};

function details(d) {
  return `<dl class="ry-dl"><dt>For</dt><dd>${esc(d.period)}</dd>
    <dt>Fees received</dt><dd>${esc(inr(d.fees_received))} <span class="muted small">· ${d.fee_count} payment${d.fee_count === 1 ? '' : 's'}</span></dd>
    <dt>Rate</dt><dd>${d.rate === 'mixed' ? 'Month by month' : esc(String(d.rate)) + '%'}</dd>
    <dt>Royalty</dt><dd>${esc(inr(d.royalty))}</dd>
    <dt>Paid</dt><dd>${esc(inr(d.amount))} on ${esc(dateText(d.paid_on))}<div class="muted small">${esc([d.method, d.reference ? 'ref ' + d.reference : ''].filter(Boolean).join(' · '))}</div></dd>
    ${d.entered_by ? `<dt>Entered by</dt><dd>${esc(d.entered_by)}</dd>` : ''}</dl>
    ${d.answer ? `<p class="ry-ans"><b>The academy's answer:</b> ${esc(d.answer)}</p>` : ''}`;
}

function render(d, err = '') {
  if (d.status === 'approved') { box.innerHTML = `<div class="lv-ok" aria-hidden="true">✓</div><h1 class="lv-h">Approved. Thank you</h1>${details(d)}`; return; }
  if (d.status === 'queried') { box.innerHTML = `<h1 class="lv-h">Sent to the academy</h1><p>You said: “${esc(d.query_note || '')}”. They will answer and send a new link.</p>${details(d)}`; return; }
  if (d.status === 'cancelled') { box.innerHTML = '<div class="fb-done"><div class="fb-big">Cancelled</div><p>The academy cancelled this payment entry.</p></div>'; return; }
  if (d.expired || d.locked) { box.innerHTML = `<div class="fb-done"><div class="fb-big">${d.locked ? 'Link locked' : 'This link has expired'}</div><p>Please ask the academy for a new link.</p></div>`; return; }
  const diff = d.amount - d.royalty;
  box.innerHTML = `<h1 class="lv-h">Royalty payment to check</h1>${details(d)}
    ${diff ? `<p class="small ${diff < 0 ? 'bad-line' : ''}">${diff < 0 ? `${esc(inr(-diff))} less than the royalty worked out.` : `${esc(inr(diff))} more than the royalty worked out.`}</p>` : ''}
    <form id="ry" novalidate>
      ${d.needs_digits ? `<label for="ry-d0" class="ry-l">Type the last 4 digits of your number${d.number ? ` <span class="muted">(${esc(d.number)})</span>` : ''}</label>
        <div class="fam-d4" role="group" aria-label="Last 4 digits">${[0, 1, 2, 3].map(i => `<input id="ry-d${i}" inputmode="numeric" maxlength="1" autocomplete="off" aria-label="Digit ${i + 1}">`).join('')}</div>` : ''}
      <p class="fb-err" role="alert">${esc(err)}</p>
      <button class="btn primary tj-wide" type="submit" data-act="approve">✓ Approve: I received ${esc(inr(d.amount))}</button>
      <button class="btn tj-wide tj-gap" type="button" id="ry-q">Something's not right…</button>
      <div id="ry-qbox" hidden><label for="ry-note" class="ry-l">What's not right?</label><textarea id="ry-note" rows="3" maxlength="1000" placeholder="e.g. I received ₹2,500, not ₹2,700"></textarea>
        <button class="btn tj-wide tj-gap" type="button" id="ry-send">Send to the academy</button></div>
    </form>
    <p class="muted small" style="margin-top:12px">The link works once, for 14 days. Questions? WhatsApp <a href="https://wa.me/919645209001" target="_blank" rel="noopener">+91 96452 09001</a></p>`;
  const f = box.querySelector('#ry'); const digits = [...f.querySelectorAll('.fam-d4 input')];
  digits.forEach((x, i) => {
    x.addEventListener('input', () => {
      const v = x.value.replace(/\D/g, '');
      if (v.length > 1) { v.slice(0, 4 - i).split('').forEach((c, k) => { digits[i + k].value = c; }); digits[Math.min(3, i + v.length - 1)].focus(); } else { x.value = v; if (v && i < 3) digits[i + 1].focus(); }
    });
    x.addEventListener('keydown', e => { if (e.key === 'Backspace' && !x.value && i > 0) { digits[i - 1].focus(); digits[i - 1].value = ''; } });
  });
  const send = async (action, note) => {
    const last4 = digits.map(x => x.value).join('');
    if (d.needs_digits && last4.length < 4) { f.querySelector('.fb-err').textContent = 'Type the last 4 digits of your number'; (digits.find(x => !x.value) || digits[0]).focus(); return; }
    f.querySelectorAll('button').forEach(b => { b.disabled = true; });
    try { render({ ...d, ...(await call('POST', { action, last4, note })) }); }
    catch (e) { render(d, e.message); }
  };
  f.addEventListener('submit', e => { e.preventDefault(); send('approve'); });
  f.querySelector('#ry-q').addEventListener('click', () => { f.querySelector('#ry-qbox').hidden = false; f.querySelector('#ry-note').focus(); });
  f.querySelector('#ry-send').addEventListener('click', () => {
    const note = f.querySelector('#ry-note').value.trim();
    if (!note) { f.querySelector('.fb-err').textContent = "Say what's not right"; return; }
    send('query', note);
  });
  if (digits[0] && !err) digits[0].focus();
}

call('GET').then(d => render(d)).catch(e => { box.innerHTML = `<div class="fb-done"><div class="fb-big">Link not found</div><p>${esc(e.message)}</p></div>`; });
