// Calls → My target: this month's students against the target, the slab and rate, fees received and the incentive so far,
// the next step, the pace, the calculation month by month, and the last six months. Each person sees their own; the
// Manager and Admin can look at anyone's. Also the small target card on the Dashboard.
import { get, esc, html, raw, inr, fmtMonth, fmtDate, table, state, setQuery, options, todayLocal } from '../core.js';

const pctText = p => `${Number(p).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;
const slabText = s => (s.to == null ? `${s.from}+` : `${s.from}–${s.to}`);

/** The bar: students so far against the target, with a marker where each slab starts. */
function bar(t) {
  const max = Math.max(t.target, t.count, ...t.slabs.filter(s => s.to != null).map(s => s.to + 1));
  const at = n => Math.min(100, (n / max) * 100).toFixed(2);
  return `<div class="tg-bar" role="img" aria-label="${t.count} of ${t.target} students">
    <div class="tg-fill" data-w="${at(t.count)}"></div>
    ${t.slabs.filter(s => s.from > 1).map(s => `<span class="tg-mark" data-l="${at(s.from - 1)}" title="${s.from}+ students: ${pctText(s.pct)}"><i>${s.from}</i></span>`).join('')}
    <span class="tg-goal" data-l="${at(t.target)}" title="Target ${t.target}"><i>🎯 ${t.target}</i></span>
  </div>`;
}
// Sizes come from data attributes (no inline styles under the page's security policy).
function size(root) {
  root.querySelectorAll('[data-w]').forEach(x => { x.style.width = `${x.dataset.w}%`; });
  root.querySelectorAll('[data-l]').forEach(x => { x.style.left = `${x.dataset.l}%`; });
  root.querySelectorAll('[data-h]').forEach(x => { x.style.height = `${x.dataset.h}%`; });
}

export async function renderTarget(body, query) {
  const isMgr = ['manager', 'admin'].includes(state.me.access_role);
  const month = /^\d{4}-\d{2}$/.test(query.month || '') ? query.month : todayLocal().slice(0, 7);
  const who = isMgr && query.user ? query.user : '';
  const t = await get(`/api/me/target?month=${month}${who ? `&user=${encodeURIComponent(who)}` : ''}`);
  const people = isMgr ? await get('/api/targets/incentives?month=' + month).catch(() => ({ reps: [] })) : null;
  const mine = t.user.id === state.me.id;
  const next = t.next ? `${t.next.need} more student${t.next.need === 1 ? '' : 's'} → ${pctText(t.next.pct)} on this month's students` : 'You are on the top slab';
  const pace = t.pace ? (t.count >= t.target ? 'Target reached 🎉' : t.pace.ahead >= 0 ? `Ahead of pace by ${t.pace.ahead} (${t.pace.expected} expected by day ${t.pace.day})`
    : `Behind pace by ${-t.pace.ahead} · about ${t.pace.per_day_needed} a day to reach ${t.target}`) : `${fmtMonth(month)} is closed`;
  body.innerHTML = html`<div class="row tg-tools">
      <div class="field"><label for="tg-m">Month</label><input id="tg-m" type="month" max="${todayLocal().slice(0, 7)}" value="${month}"></div>
      ${raw(isMgr ? `<div class="field"><label for="tg-u">Person</label><select id="tg-u">${options(people.reps.map(r => [r.user_id, r.name]), t.user.id)}${people.reps.some(r => r.user_id === t.user.id) ? '' : `<option value="${t.user.id}" selected>${esc(t.user.name)}</option>`}</select></div>` : '')}
    </div>
    <section class="panel tg-hero">
      <div class="tg-head"><div><span class="small muted">${mine ? 'My target' : esc(t.user.name)} · ${fmtMonth(month)}</span>
        <div class="tg-big"><b>${t.count}</b> <span>of ${t.target} students</span></div>
        <div class="small">${t.slab ? `Slab ${slabText(t.slab)} · <b>${pctText(t.rate)}</b> on this month's students` : 'No students yet this month'}${t.target_from === 'override' ? ' · target set for you this month' : ''}</div></div>
        <div class="tg-earn"><span class="small muted">Incentive so far</span><b>${inr(t.total)}</b>
          <span class="small">${inr(t.incentive)} on ${inr(t.fees)} received${t.bonus ? ` + ${inr(t.bonus)} bonus` : ''}</span></div></div>
      ${raw(bar(t))}
      <div class="tg-facts"><div><span class="small muted">Next step</span><b>${next}</b></div>
        <div><span class="small muted">Pace</span><b>${pace}</b></div>
        <div><span class="small muted">Bonus at ${t.target}</span><b>${t.bonus ? `${inr(t.bonus)} earned ✓` : `${inr(t.bonus_amount)} · ${t.to_target} to go`}</b></div></div>
    </section>
    <section class="panel"><h2>How it is worked out · ${fmtMonth(month)}</h2>
      <p class="small muted">Each admission month's number of students sets that month's rate. The rate is paid on fees received from those students, in the month they join and later, as each instalment comes in.</p>
      ${raw(t.rows.length ? `<div class="table-wrap"><table class="responsive tg-calc"><thead><tr><th scope="col">Admission month</th><th scope="col" class="num">Students</th><th scope="col" class="num">Rate</th><th scope="col" class="num">Fees received in ${esc(fmtMonth(month))}</th><th scope="col" class="num">Incentive</th></tr></thead><tbody>
        ${t.rows.map(r => `<tr><td data-label="Admission month"><div>${esc(fmtMonth(r.admission_month))}</div></td><td class="num" data-label="Students"><div>${r.students}</div></td><td class="num" data-label="Rate"><div>${pctText(r.rate)}</div></td><td class="num" data-label="Fees received"><div>${inr(r.fees)}<span class="sub">${r.students_paying} paying</span></div></td><td class="num" data-label="Incentive"><div>${inr(r.incentive)}</div></td></tr>`).join('')}
        ${t.bonus ? `<tr><td data-label="Admission month"><div>Bonus: ${t.target} students reached</div></td><td></td><td></td><td></td><td class="num" data-label="Incentive"><div>${inr(t.bonus)}</div></td></tr>` : ''}
        <tr class="tg-total"><td data-label=""><div><b>Total</b></div></td><td></td><td></td><td class="num" data-label="Fees received"><div><b>${inr(t.fees)}</b></div></td><td class="num" data-label="Total"><div><b>${inr(t.total)}</b></div></td></tr></tbody></table></div>`
    : '<p class="muted">No fees received yet this month from your students.</p>')}
      <p class="small muted">Slabs: ${raw(t.slabs.map(s => `${esc(slabText(s))} students ${esc(pctText(s.pct))}`).join(' · '))}. Bonus ${inr(t.bonus_amount)} at ${t.target} students.</p>
    </section>
    <div class="chart-grid">
      <section class="panel"><h2>Students this month</h2>
        ${raw(table([
    { label: 'Student', cell: s => `<a href="#/student/${s.student_id}">${esc(s.student_name)}</a><span class="sub">${esc(s.course)}</span>` },
    { label: 'Joined', cell: s => esc(fmtDate(s.admission_date)) },
    { label: 'Paid', cls: 'num', cell: s => `${inr(s.paid)}<span class="sub">of ${inr(s.total_fee)}</span>` },
  ], t.students, { empty: 'No students yet this month' }))}</section>
      <section class="panel"><h2>Last 6 months</h2>
        <div class="tg-hist">${raw(t.history.map(h => `<div class="tg-h"><span class="tg-hb"><i data-h="${Math.round(Math.min(100, (h.students / Math.max(1, t.target, ...t.history.map(x => x.students))) * 100))}"></i></span><b>${h.students}</b><span class="small muted">${esc(fmtMonth(h.month).slice(0, 3))} · ${esc(pctText(h.rate))}</span></div>`).join(''))}</div>
      </section>
    </div>`;
  size(body);
  body.querySelector('#tg-m').addEventListener('change', e => { if (/^\d{4}-\d{2}$/.test(e.target.value)) { const q = { tab: 'target', month: e.target.value, user: who }; setQuery(q); renderTarget(body, q); } });
  body.querySelector('#tg-u')?.addEventListener('change', e => { const q = { tab: 'target', month, user: e.target.value }; setQuery(q); renderTarget(body, q); });
}

/** Dashboard card for the sales team: students against the target and the incentive so far. */
export async function mountTargetCard(el) {
  if (!el) return;
  let t; try { t = await get('/api/me/target'); } catch { return; }
  el.innerHTML = html`<a class="panel tg-card" href="#/calls?tab=target"><div><span class="small muted">My target · ${fmtMonth(t.month)}</span>
      <div class="tg-big"><b>${t.count}</b> <span>of ${t.target} students</span></div>
      <div class="small">${t.next ? `${t.next.need} more → ${pctText(t.next.pct)}` : 'Top slab'}${t.pace && t.count < t.target ? ` · ${t.pace.ahead >= 0 ? 'ahead of pace' : 'behind pace'}` : ''}</div></div>
    <div class="tg-earn"><span class="small muted">Incentive so far</span><b>${inr(t.total)}</b><span class="small">at ${pctText(t.rate)}</span></div>
    ${raw(bar(t))}</a>`;
  size(el);
}
