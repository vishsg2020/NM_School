// Calls → Summary & targets: Best time to call (Manager and Admin). The share of calls answered by weekday and hour,
// in IST, in each family's own time, or for one country; and a short advice card. Worked out on the server each time.
import { get, esc } from './core.js';

const PERIODS = [['1m', 'Last month'], ['3m', 'Last 3 months'], ['6m', 'Last 6 months'], ['12m', 'Last 12 months'], ['all', 'All calls']];
const hourLabel = h => `${h % 12 || 12}${h < 12 ? 'a' : 'p'}`;
const band = p => (p == null ? 'none' : String(Math.min(5, Math.floor(p / 20))));

export async function mountBestTime(el) {
  const f = { period: '3m', rep: '', view: 'ist', country: '' };
  let reps = [];
  try { reps = await get('/api/users/sales-reps'); } catch { /* the rep filter just stays at All reps */ }
  async function draw() {
    el.querySelector('#bt-body').innerHTML = '<p class="small muted">Working it out…</p>';
    let d;
    try { d = await get('/api/calls/best-times?' + new URLSearchParams(f)); } catch (x) { el.querySelector('#bt-body').innerHTML = `<p class="err-text small">${esc(x.message)}</p>`; return; }
    const body = el.querySelector('#bt-body');
    if (!d.enough) { body.innerHTML = `<p class="small muted">Shown once ${d.need} calls are logged (${d.total} so far).</p>`; return; }
    const cs = el.querySelector('#bt-country');
    if (cs.options.length <= 1) cs.insertAdjacentHTML('beforeend', d.countries.map(c => `<option value="${esc(c.code)}">${esc(c.name)} (${c.calls})</option>`).join(''));
    cs.hidden = f.view !== 'country';
    if (!d.calls) { body.innerHTML = '<p class="small muted">No calls for these filters.</p>'; return; }
    const [h0, h1] = d.hours; const hours = []; for (let h = h0; h <= h1; h++) hours.push(h);
    const cell = (day, h) => d.cells.find(c => c.day === day && c.hour === h);
    const where = f.view === 'ist' ? 'IST' : f.view === 'family' ? "each family's own time" : `${esc(cs.selectedOptions[0]?.textContent.replace(/ \(\d+\)$/, '') || '')} time`;
    body.innerHTML = `<p class="small muted">Share of calls answered, from ${d.calls} call${d.calls === 1 ? '' : 's'} (${d.pct}% answered), shown in ${where}. Darker = answered more often.${d.skipped ? ` ${d.skipped} call${d.skipped === 1 ? '' : 's'} left out: the family's time zone isn't known.` : ''}</p>
      <div class="bt-scroll"><table class="bt-grid"><caption class="sr-only">Calls answered by weekday and hour</caption>
        <thead><tr><th scope="col"></th>${hours.map(h => `<th scope="col">${hourLabel(h)}</th>`).join('')}</tr></thead>
        <tbody>${d.days.map((name, i) => `<tr><th scope="row">${name}</th>${hours.map(h => { const c = cell(i, h);
    return `<td class="b${band(c && c.pct)}" title="${c ? `${name} ${hourLabel(h)}: ${c.pct == null ? 'too few calls' : `${c.pct}% answered`} (${c.calls} call${c.calls === 1 ? '' : 's'})` : `${name} ${hourLabel(h)}: no calls`}">${c && c.pct != null ? c.pct : ''}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div>
      <div class="bt-key small muted"><span class="b0"></span>0% <span class="b2"></span>40% <span class="b4"></span>80%+ <span class="bnone"></span>no or too few calls</div>
      ${d.advice.length ? `<div class="notice info bt-advice"><b>Advice</b><ul>${d.advice.map(a => `<li>${esc(a)}</li>`).join('')}</ul></div>` : ''}`;
  }
  el.innerHTML = `<div class="row"><h2>Best time to call</h2></div>
    <div class="bt-filters">
      <div class="field"><label for="bt-p">Period</label><select id="bt-p">${PERIODS.map(([v, l]) => `<option value="${v}" ${v === f.period ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="field"><label for="bt-r">Sales rep</label><select id="bt-r"><option value="">All reps</option>${reps.map(r => `<option value="${r.id}">${esc(r.name)}</option>`).join('')}</select></div>
      <div class="field"><label for="bt-v">Show in</label><select id="bt-v"><option value="ist">IST</option><option value="family">The family's time</option><option value="country">One country…</option></select></div>
      <div class="field"><label for="bt-country">Country</label><select id="bt-country" hidden><option value="">Choose</option></select></div>
    </div><div id="bt-body"></div>`;
  const cLabel = el.querySelector('label[for=bt-country]');
  const sync = () => { cLabel.hidden = f.view !== 'country'; el.querySelector('#bt-country').hidden = f.view !== 'country'; };
  el.querySelector('#bt-p').addEventListener('change', e => { f.period = e.target.value; draw(); });
  el.querySelector('#bt-r').addEventListener('change', e => { f.rep = e.target.value; draw(); });
  el.querySelector('#bt-v').addEventListener('change', e => { f.view = e.target.value; sync(); if (f.view !== 'country' || f.country) draw(); });
  el.querySelector('#bt-country').addEventListener('change', e => { f.country = e.target.value; if (f.country) draw(); });
  sync();
  draw();
}
