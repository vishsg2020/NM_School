// Teacher leave (round 2, no login): the family chooses a class with a substitute teacher or to move the classes to
// after the course ends. One answer per link; the PIN is the last 4 digits of the family's phone number.
const token = location.pathname.split('/').filter(Boolean).pop();
const box = document.getElementById('sp');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const time12 = t => { const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const dateText = d => { const [y, m, dd] = d.split('-').map(Number); return `${DAYS[new Date(Date.UTC(y, m - 1, dd)).getUTCDay()]} ${dd} ${MONTHS[m - 1]}`; };
const range = (a, b) => (a === b ? dateText(a) : `${dateText(a)} – ${dateText(b)}`);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 'es'}`;

function done(d) {
  const a = d.answered;
  box.innerHTML = `<div class="lv-ok" aria-hidden="true">✓</div><h1 class="lv-h">Thank you, done</h1>
    <p>${a.answer === 'substitute' ? `${esc(d.student)}'s ${d.classes.length === 1 ? 'class' : `${d.classes.length} classes`} will be with <b>${esc(d.substitute)}</b> at the usual time.`
      : a.answer === 'move' ? `The ${d.classes.length === 1 ? 'class is' : 'classes are'} moved to after the last class.${d.end_date ? ` The course now ends <b>${esc(dateText(d.end_date))}</b>.` : ''}`
      : 'These classes are cancelled.'}</p>
    <p class="muted small">${a.answer === 'substitute' ? 'Same class link as always.' : 'No class on those days.'} The student page shows the updated classes.</p>
    <p class="muted small lv-foot"><b>Already answered.</b> To change it, message us on WhatsApp.</p>`;
}

function render(d, err = '') {
  if (d.answered) return done(d);
  if (d.closed) { box.innerHTML = '<div class="fb-done"><div class="fb-big">No change needed</div><p>The leave was cancelled, so classes go ahead as usual.</p></div>'; return; }
  if (d.locked) { box.innerHTML = '<div class="fb-done"><div class="fb-big">Link locked</div><p>Too many wrong PINs. Please message us on WhatsApp and we will help.</p></div>'; return; }
  const n = d.classes.length;
  box.innerHTML = `<h1 class="lv-h">${esc(d.student)}'s teacher is on leave</h1>
    <p class="muted">${esc(d.teacher)} · ${esc(range(d.from, d.to))}</p>
    <ul class="lv-cl">${d.classes.map(c => `<li>${esc(dateText(c.at.slice(0, 10)))} · ${esc(time12(c.at.slice(11, 16)))} IST${c.local ? ` (${esc(c.local)})` : ''}</li>`).join('')}</ul>
    <form id="lv-form" novalidate>
      <fieldset class="lv-opts"><legend class="sr-only">Choose one</legend>
        ${d.substitute ? `<label class="lv-opt"><input type="radio" name="answer" value="substitute" checked><span><b>Class with another teacher</b>
          <span class="muted">${esc(d.substitute)} takes ${n === 1 ? 'this class' : `these ${n} classes`} at the same time. Nothing else changes.</span></span></label>` : ''}
        <label class="lv-opt"><input type="radio" name="answer" value="move" ${d.substitute ? '' : 'checked'}><span><b>Move the classes</b>
          <span class="muted">No class on ${n === 1 ? 'this day' : 'these days'}. ${plural(n, 'class')} ${n === 1 ? 'is' : 'are'} added after the last class${d.new_end_date ? `; the course ends ${esc(dateText(d.new_end_date))}${d.end_date ? ` instead of ${esc(dateText(d.end_date))}` : ''}` : ''}.</span></span></label>
        ${d.substitute ? '' : '<p class="muted small">No other teacher is free at these times, so the classes will be moved.</p>'}
      </fieldset>
      <label class="lv-pin-l" for="lv-pin">Enter the last 4 digits of your phone number</label>
      <input id="lv-pin" class="lv-pin" name="pin" inputmode="numeric" autocomplete="one-time-code" maxlength="4" pattern="[0-9]{4}" required>
      ${err ? `<p class="err-text" role="alert">${esc(err)}</p>` : ''}
      <button class="btn primary lv-go" type="submit">Confirm</button>
      <p class="muted small">You can answer once. To change it later, message us on WhatsApp.</p>
    </form>`;
  const form = box.querySelector('#lv-form');
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    const pin = form.pin.value.trim(); const answer = form.answer.value;
    if (!/^\d{4}$/.test(pin)) return render(d, 'Type the 4 digits.');
    const btn = form.querySelector('.lv-go'); btn.disabled = true; btn.textContent = 'Saving…';
    try {
      const r = await fetch(`/api/public/leave/${encodeURIComponent(token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app' }, body: JSON.stringify({ pin, answer }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) return render(j.view);
      if (r.status === 423) return render({ ...d, locked: true });
      if (r.status === 409) { const again = await (await fetch(`/api/public/leave/${encodeURIComponent(token)}`)).json(); return render(again); }
      render(d, j.error || 'Something went wrong. Please try again.');
    } catch { render(d, 'No connection. Please try again.'); }
  });
}

(async () => {
  try {
    const r = await fetch(`/api/public/leave/${encodeURIComponent(token)}`);
    if (!r.ok) throw new Error();
    render(await r.json());
  } catch {
    box.innerHTML = '<div class="fb-done"><div class="fb-big">Page not found</div><p>This link is not valid. Please message Nalla Malayalam Language Academy on WhatsApp.</p></div>';
  }
})();
