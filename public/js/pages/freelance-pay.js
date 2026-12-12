// Teachers → Freelance pay (Dec 2026): what each freelancer is owed for a half-month (paid on the 25th for the 1st–15th,
// and on the 10th for the 16th–month end, through NM Office). Two views: all classes booked, or only the classes the
// teacher has updated as Completed. The app works it out; it does not pay anyone.
import { api, get, esc, inr, fmtDT, drawer, toast, stateBox, setQuery, canEdit } from '../core.js';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = iso => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MON[m - 1]} ${y}`; };
const range = p => { const [y1, m1, d1] = p.from.split('-').map(Number); const d2 = Number(p.to.slice(8)); return `${d1}–${d2} ${MON[m1 - 1]} ${y1}`; };
const VIEW_KEY = 'nm:freelance-view';
const readView = () => { try { return localStorage.getItem(VIEW_KEY) === 'all' ? 'all' : 'updated'; } catch { return 'updated'; } };

export async function renderFreelancePay(box, query = {}) {
  box.innerHTML = stateBox('loading');
  let r;
  try { r = await get(`/api/freelance-pay${query.period ? `?period=${encodeURIComponent(query.period)}` : ''}`); }
  catch (e) { box.innerHTML = stateBox('error', 'Could not work out freelance pay', e.message); return; }
  let view = readView();
  const p = r.period;
  const draw = () => {
    const all = view === 'all';
    box.innerHTML = `<section class="panel fl-pay">
      <div class="bz-h"><h2>Freelance pay · ${esc(range(p))}</h2>
        <div class="row"><label class="sr-only" for="fl-per">Period</label><select id="fl-per">${r.periods.map(x => `<option value="${x.key}" ${x.key === p.key ? 'selected' : ''}>${esc(range(x))} · pay day ${esc(day(x.pay_day))}</option>`).join('')}</select>
          <a class="btn" href="/api/freelance-pay-export?period=${p.key}" download>Download Excel</a></div></div>
      <p class="small muted">${esc(inr(r.rates.one))} per completed 1:1 class, ${esc(inr(r.rates.group))} per completed group session (however many students attend). Absent and cancelled classes earn nothing. Pay it in NM Office on <b>${esc(day(p.pay_day))}</b>. Rates are in Settings.</p>
      <div class="seg" role="radiogroup" aria-label="Count"><label><input type="radio" name="fl-view" value="all" ${all ? 'checked' : ''}><span>All classes booked</span></label><label><input type="radio" name="fl-view" value="updated" ${all ? '' : 'checked'}><span>Classes the teacher updated</span></label></div>
      ${r.teachers.length ? `<div class="table-wrap"><table class="bz-t fl-t"><thead><tr><th>Teacher</th><th class="n">1:1 ${all ? 'booked' : 'done / booked'}</th><th class="n">Group ${all ? 'booked' : 'done / booked'}</th><th class="n">Not updated yet</th><th class="n">${all ? 'If all booked are taught' : 'Owed now'}</th><th></th></tr></thead><tbody>
        ${r.teachers.map(t => `<tr><td><b>${esc(t.name)}</b>${t.active ? '' : '<div class="small muted">inactive</div>'}</td>
          <td class="n">${all ? t.one_booked : `${t.one_done} / ${t.one_booked}`}</td><td class="n">${all ? t.group_booked : `${t.group_done} / ${t.group_booked}`}</td>
          <td class="n">${t.not_updated ? `<span class="pill amber">${t.not_updated} class${t.not_updated === 1 ? '' : 'es'}</span>` : '—'}</td>
          <td class="n"><b>${esc(inr(all ? t.if_all : t.owed))}</b>${all && t.owed !== t.if_all ? `<div class="small muted">owed now ${esc(inr(t.owed))}</div>` : !all && t.if_all !== t.owed ? `<div class="small muted">if all taught ${esc(inr(t.if_all))}</div>` : ''}</td>
          <td class="cell-actions"><button class="btn small" type="button" data-fd="${t.id}">Details</button>${t.not_updated && canEdit('teachers') ? ` <button class="btn small" type="button" data-fr="${t.id}">Remind to update</button>` : ''}</td></tr>`).join('')}
        <tr class="bz-total"><td>Total</td><td class="n">${all ? r.total.one_booked : `${r.total.one_done} / ${r.total.one_booked}`}</td><td class="n">${all ? r.total.group_booked : `${r.total.group_done} / ${r.total.group_booked}`}</td>
          <td class="n">${r.total.not_updated || '—'}</td><td class="n"><b>${esc(inr(all ? r.total.if_all : r.total.owed))}</b></td><td></td></tr></tbody></table></div>`
        : stateBox('empty', 'No freelance classes in this period', '')}
      <p class="small muted">${p.to >= r.now.slice(0, 10) ? 'This period is not over yet: “All classes booked” is what it comes to if every booked class happens. ' : ''}“Owed now” counts only classes marked Completed; a group session counts once. Regular teachers stay on the monthly statement.</p>
    </section>`;
    box.querySelector('#fl-per').addEventListener('change', e => { setQuery({ tab: 'pay', period: e.target.value }); renderFreelancePay(box, { period: e.target.value }); });
    box.querySelectorAll('[name=fl-view]').forEach(x => x.addEventListener('change', () => { view = x.value; try { localStorage.setItem(VIEW_KEY, view); } catch { /* private window */ } draw(); }));
  };
  draw();
  box.onclick = async e => {
    const d = e.target.closest('[data-fd]');
    if (d) {
      const t = await get(`/api/freelance-pay/${d.dataset.fd}?period=${p.key}`);
      drawer({ title: `${t.name} · ${range(p)}`, wide: true,
        body: `<p>Owed now <b>${esc(inr(t.owed))}</b> (${t.one_done} × ${esc(inr(r.rates.one))} + ${t.group_done} × ${esc(inr(r.rates.group))}) · if all booked are taught ${esc(inr(t.if_all))}</p>
          <div class="table-wrap"><table class="bz-t"><thead><tr><th>When</th><th>What</th><th>Class / students</th><th>Status</th><th class="n">Pay</th></tr></thead><tbody>
          ${t.details.map(x => `<tr><td>${esc(fmtDT(x.at))}</td><td>${esc(x.what)}</td><td>${esc(x.who)}</td><td>${x.status === 'Scheduled' && x.at < r.now ? '<span class="pill amber">Not updated</span>' : esc(x.status)}</td><td class="n">${x.pay ? esc(inr(x.pay)) : '—'}</td></tr>`).join('') || '<tr><td colspan="5">No classes</td></tr>'}
          </tbody></table></div>` });
      return;
    }
    const rm = e.target.closest('[data-fr]');
    if (rm) {
      rm.disabled = true;
      try { await api('POST', `/api/freelance-pay/${rm.dataset.fr}/remind`, { period: p.key }); toast('Reminder sent to the teacher'); rm.textContent = 'Reminded'; }
      catch (err) { rm.disabled = false; toast(err.message, 'error'); }
    }
  };
}
