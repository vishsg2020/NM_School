// Business (Admin only, Dec 2026): what the academy makes each month, marketing and sales figures, the Advisor
// (built-in checks that suggest what to do next), plans made from its suggestions, and the costs the Admin enters.
// All figures come from GET /api/business; tabs switch on the page (?tab=), so the figures are fetched once.
import { api, get, esc, raw, html, inr, drawer, onSubmit, toast, confirmBox, options, stateBox, fmtMonth, state } from '../core.js';

const TABS = [['overview', 'Overview'], ['marketing', 'Marketing & sales'], ['advisor', 'Advisor'], ['plans', 'Plans'], ['costs', 'Costs']];
const LENS = { sales: ['Marketing & sales', 'ls'], marketing: ['Marketing & sales', 'ls'], business: ['Business', 'lb'], money: ['Money', 'lm'] };
const STATUS = ['To do', 'In progress', 'Done', 'Dropped'];
const STATUS_CLS = { 'To do': '', 'In progress': 'amber', Done: 'green', Dropped: '' };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = iso => { if (!iso) return ''; const [y, m, d] = iso.slice(0, 10).split('-').map(Number); return `${d} ${MON[m - 1]}${y !== new Date().getFullYear() ? ' ' + y : ''}`; };
const num = n => (n == null ? '—' : Number(n).toLocaleString('en-IN'));
const money = n => (n == null ? '—' : n < 0 ? '−' + inr(Math.round(-n)) : inr(Math.round(n)));
const pc = n => (n == null ? '—' : `${n}%`);
/** Margin; when costs are far above fees, a plain sentence reads better than −6000%. */
const margin = n => (n == null ? '—' : n < -100 ? 'costs above fees' : `${n}%`);
const thisMonth = () => new Date().toISOString().slice(0, 7);
const addM = (m, n) => { const [y, mm] = m.split('-').map(Number); const d = new Date(Date.UTC(y, mm - 1 + n, 1)); return d.toISOString().slice(0, 7); };

let cache = null; // { month, basis, at, d }
// Fees earned (classes taught × fee per class) or Fees received (cash in): the whole page follows it; kept on this device.
const BASIS_KEY = 'nm:business-basis';
const readBasis = () => { try { return localStorage.getItem(BASIS_KEY) === 'received' ? 'received' : 'earned'; } catch { return 'earned'; } };
const saveBasis = b => { try { localStorage.setItem(BASIS_KEY, b); } catch { /* private window */ } };
const fresh = () => { cache = null; };

/** "▲ 5.6% vs November" (green when the change is good). */
function delta(now, before, label, { goodUp = true, pts = false } = {}) {
  if (now == null || before == null || (!pts && !before)) return '';
  const ch = pts ? Math.round((now - before) * 10) / 10 : Math.round(((now - before) / Math.abs(before)) * 1000) / 10;
  if (!ch) return `<span class="bz-d">same as ${esc(label)}</span>`;
  const good = (ch > 0) === goodUp;
  return `<span class="bz-d ${good ? 'up' : 'down'}">${ch > 0 ? '▲' : '▼'} ${Math.abs(ch)}${pts ? ' pts' : '%'} vs ${esc(label)}</span>`;
}

export async function renderBusiness(page, ctx) {
  const q = (ctx && ctx.query) || {};
  const tab = TABS.some(t => t[0] === q.tab) ? q.tab : 'overview';
  const month = /^\d{4}-\d{2}$/.test(q.month || '') ? q.month : thisMonth();
  const basis = readBasis();
  if (!cache || cache.month !== month || cache.basis !== basis || Date.now() - cache.at > 5 * 60 * 1000) {
    page.innerHTML = '<div class="state" role="status"><span class="loading">Working out the figures</span><p class="small muted">This can take a few seconds.</p></div>';
    cache = { month, basis, at: Date.now(), d: await get(`/api/business?month=${month}&basis=${basis}`) };
  }
  const earnedOn = basis === 'earned';
  const d = cache.d;
  const reload = () => { fresh(); window.dispatchEvent(new Event('nm:rerender')); };
  const link = (t, m = month) => `#/business?tab=${t}${m !== thisMonth() ? `&month=${m}` : ''}`;
  const months = Array.from({ length: 24 }, (_, i) => addM(thisMonth(), -i));
  const open = d.plans.filter(p => p.status === 'To do' || p.status === 'In progress').length;
  const count = { advisor: d.advisor.suggestions.length, plans: open };
  page.innerHTML = `
    <div class="page-head"><div><h1>Business</h1><div class="sub">Admin only. ${earnedOn ? 'Income is fees earned from classes taught this month (each class × that student’s fee per class)' : 'Income is fees received this month (cash in)'}, without GST, against what the month cost. Teacher pay, sales pay and royalty come from the app; ads and other costs you enter.</div></div>
      <div class="actions"><div class="seg" role="radiogroup" aria-label="Income"><label><input type="radio" name="bz-basis" value="earned" ${earnedOn ? 'checked' : ''}><span>Fees earned</span></label><label><input type="radio" name="bz-basis" value="received" ${earnedOn ? '' : 'checked'}><span>Fees received</span></label></div>
      <select id="bz-month" aria-label="Month">${options(months.map(m => [m, fmtMonth(m)]), month)}</select><button class="btn primary" type="button" id="bz-add">+ Add a cost</button></div></div>
    <nav class="tabs bz-tabs" aria-label="Business">${TABS.map(([k, l]) => `<a class="tab ${k === tab ? 'on' : ''}" href="${link(k)}" ${k === tab ? 'aria-current="page"' : ''}>${esc(l)}${count[k] ? `<b>${count[k]}</b>` : ''}</a>`).join('')}</nav>
    <div id="bz-body"></div>`;
  const body = page.querySelector('#bz-body');
  ({ overview, marketing, advisor, plans, costs })[tab](body, d, reload, link);
  page.querySelectorAll('[name=bz-basis]').forEach(r => r.addEventListener('change', () => { saveBasis(r.value); window.dispatchEvent(new Event('nm:rerender')); }));
  page.querySelector('#bz-month').addEventListener('change', e => { location.hash = `#/business?tab=${tab}${e.target.value !== thisMonth() ? `&month=${e.target.value}` : ''}`; });
  page.querySelector('#bz-add').addEventListener('click', () => costForm(null, d, month, reload));
  // Widths and heights from the figures (the page's security rules allow setting them from script only).
  page.querySelectorAll('[data-w]').forEach(el => { el.style.width = `${Math.max(0, Math.min(100, Number(el.dataset.w)))}%`; });
  page.querySelectorAll('[data-h]').forEach(el => { el.style.height = `${Math.max(4, Math.min(100, Number(el.dataset.h)))}%`; });
}

// ---------- Overview ----------
function overview(body, d) {
  const o = d.overview; const m = o.money; const s = o.students; const ps = o.per_student;
  const prevName = fmtMonth(addM(o.month, -1)).split(' ')[0];
  const yearName = fmtMonth(addM(o.month, -12));
  const kpi = (label, value, sub, cls = '') => `<div class="bz-kpi ${cls}"><div class="l">${esc(label)}</div><div class="v">${value}</div><div class="s">${sub}</div></div>`;
  const total = m.lines.reduce((a, l) => a + l.amount, 0) || 1;
  const kv = (label, sub, value, cls = '') => `<div class="bz-kv"><div><div>${esc(label)}</div>${sub ? `<div class="small muted">${sub}</div>` : ''}</div><div class="bz-kvv ${cls}">${value}</div></div>`;
  const a = o.acquire; const k = o.keep; const c = o.classes;
  const teach = m.lines[0].amount + m.lines[1].amount;
  body.innerHTML = `
    <div class="bz-kpis">
      ${kpi(o.basis === 'received' ? 'Fees received (cash in)' : 'Fees earned from classes', money(m.income), `${o.basis === 'received' ? '' : `${num(m.earned_classes)} class${m.earned_classes === 1 ? '' : 'es'} taught · `}${delta(m.income, o.prev.income, prevName)}${o.year_ago.income ? ` · ${delta(m.income, o.year_ago.income, yearName)}` : ''}
        <br><span class="muted">${o.basis === 'received' ? `Earned from classes: ${money(m.income_earned)}` : `Received (cash in): ${money(m.income_received)}`}</span>`)}
      ${kpi('Costs', money(m.costs), delta(m.costs, o.prev.costs, prevName, { goodUp: false }))}
      ${kpi('Profit', money(m.profit), `Margin ${margin(m.margin)}${m.margin != null && o.prev.margin != null && m.margin > -100 && o.prev.margin > -100 ? ' · ' + delta(m.margin, o.prev.margin, prevName, { pts: true }) : ''}`, `dark ${m.profit < 0 ? 'loss' : ''}`)}
      ${kpi('Active students', num(s.active), `${s.new} new, ${s.renewed} renewed, ${s.left} left`)}
    </div>
    <div class="bz-kpis">
      ${kpi('Fees per student', ps ? money(ps.income) : '—', 'per active student this month')}
      ${kpi('Cost per student', ps ? money(ps.costs) : '—', ps ? `teachers ${money(ps.teachers)} · everything else ${money(ps.costs - ps.teachers)}` : '')}
      ${kpi('Profit per student', ps ? money(ps.profit) : '—', 'per active student this month', ps && ps.profit < 0 ? 'bad' : '')}
      ${kpi('Booked this month', money(s.booked), 'new admissions + renewals, all instalments')}
    </div>
    <div class="bz-two">
      <section class="panel"><h2>Last 12 months</h2>${chart(o.trend)}
        <div class="bz-legend"><span><i class="inc"></i>${o.basis === 'received' ? 'Fees received' : 'Fees earned'}</span><span><i class="cost"></i>Costs</span><span><i class="line"></i>Profit</span></div></section>
      <section class="panel"><h2>Where the money goes</h2>
        <div class="bz-stack" role="img" aria-label="Costs by kind">${m.lines.filter(l => l.amount > 0).map((l, i) => `<span class="c${m.lines.indexOf(l)}" data-w="${(l.amount / total) * 100}" title="${esc(l.label)}"></span>`).join('')}</div>
        <div class="bz-lines">${m.lines.map((l, i) => `<div class="bz-line"><i class="c${i}"></i><span>${esc(l.label)}</span><b>${money(l.amount)}</b><span class="muted">${Math.round((l.amount / total) * 100)}%</span></div>`).join('')}</div>
        ${m.lines.find(l => l.key === 'ads').amount === 0 ? `<p class="small muted">No ads entered for ${esc(fmtMonth(o.month))}. <a href="#/business?tab=costs">Add costs</a></p>` : ''}
      </section>
    </div>
    <div class="bz-three">
      <section class="panel"><h2>Getting a student</h2>
        ${kv('New students', 'renewals not counted', num(a.new))}
        ${kv('Cost to get one (CAC)', '(ads + sales pay) ÷ new students', money(a.cac))}
        ${kv('Lifetime value (LTV)', 'what a family pays us on average, all courses', money(a.ltv))}
        ${kv('LTV ÷ CAC', 'above 3 is healthy', a.ltv_cac == null ? '—' : a.ltv_cac, a.ltv_cac != null && a.ltv_cac < 3 ? 'warn' : 'good')}
        ${kv('Months to earn back CAC', 'CAC ÷ profit per student', a.payback_months == null ? '—' : a.payback_months)}
      </section>
      <section class="panel"><h2>Keeping students</h2>
        ${kv('Renewal rate', `${k.ended} course${k.ended === 1 ? '' : 's'} ended last month and this month`, pc(k.renewal_rate), k.renewal_rate != null && k.renewal_rate < 60 ? 'warn' : 'good')}
        ${kv('Students who left', 'courses ended early this month', `${k.left}${k.left_pct != null ? ` · ${k.left_pct}%` : ''}`)}
        ${kv('Average months a student stays', '', k.avg_months == null ? '—' : k.avg_months)}
        ${kv('At risk now', '2 or more warning signs', `<a href="#/students?status=risk">${num(k.at_risk)}</a>`, k.at_risk ? 'warn' : '')}
        ${kv('Demo → admission', `${k.demos} demo${k.demos === 1 ? '' : 's'} this month`, pc(k.demo_to_admission))}
      </section>
      <section class="panel"><h2>Classes and cash</h2>
        ${kv('Classes taught', '', num(c.taught))}
        ${kv('Fees per class', c.few_classes ? 'shown from 10 classes a month' : `fees ${o.basis === 'received' ? 'received' : 'earned'} ÷ classes taught`, money(c.income_per_class))}
        ${kv('Teacher cost per class', c.few_classes ? 'shown from 10 classes a month' : `teachers ${money(teach)} ÷ classes`, money(c.teacher_cost_per_class))}
        ${kv('Fees due this month collected', `${money(c.due_collected)} of ${money(c.due_total)}`, pc(c.collected_pct))}
        ${kv('Overdue now', c.overdue_count ? `${c.overdue_count} fee${c.overdue_count === 1 ? '' : 's'}${c.oldest_overdue ? ` · oldest ${DAY(c.oldest_overdue)}` : ''}` : 'nothing overdue', `<a href="#/payments?status=Overdue">${money(c.overdue)}</a>`, c.overdue ? 'warn' : '')}
      </section>
    </div>
    <p class="small muted bz-foot">Fees earned: each completed class × the course fee ÷ classes in the package, plus extra-class charges. Fees received: money paid that month${m.income_gross !== m.income_received ? ` (with GST ${money(m.income_gross)})` : ''}. Both without GST. Costs are the same either way. Payment fees are an estimate. Regular teachers count with their full salary.</p>`;
}

/** 12-month bars (fees, costs) and the profit line, as an SVG. */
function chart(trend) {
  const W = 640; const H = 220; const L = 44; const B = 24; const T = 10;
  const hi = Math.max(1, ...trend.map(t => Math.max(t.income, t.costs, t.profit)));
  const lo = Math.min(0, ...trend.map(t => t.profit));
  const raw0 = (hi - lo) / 4; const mag = 10 ** Math.floor(Math.log10(raw0));
  const step = [1, 2, 2.5, 5, 10].map(x => x * mag).find(x => x >= raw0);
  const min = Math.floor(lo / step) * step; const top = Math.ceil(hi / step) * step;
  const y = v => T + (H - T - B) * (1 - (v - min) / (top - min));
  const cw = (W - L) / trend.length; const bw = Math.min(16, cw / 3);
  const ticks = []; for (let v = min; v <= top + step / 2; v += step) ticks.push(v);
  const short = v => { const a = Math.abs(v); const t = a >= 100000 ? `${Math.round(a / 10000) / 10}L` : a >= 1000 ? `${Math.round(a / 1000)}k` : String(Math.round(a)); return (v < 0 ? '−' : '') + t; };
  const pts = trend.map((t, i) => `${L + cw * i + cw / 2},${y(t.profit)}`).join(' ');
  return `<div class="bz-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Fees, costs and profit for the last 12 months">
    ${ticks.map(v => `<line class="grid" x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${short(v)}</text>`).join('')}
    ${trend.map((t, i) => { const x = L + cw * i + cw / 2; return `
      <rect class="inc" x="${x - bw - 1}" y="${y(Math.max(0, t.income))}" width="${bw}" height="${Math.max(0, y(0) - y(Math.max(0, t.income)))}"><title>${esc(fmtMonth(t.month))}: fees ${money(t.income)}</title></rect>
      <rect class="cost" x="${x + 1}" y="${y(Math.max(0, t.costs))}" width="${bw}" height="${Math.max(0, y(0) - y(Math.max(0, t.costs)))}"><title>${esc(fmtMonth(t.month))}: costs ${money(t.costs)}</title></rect>
      <text class="ax" x="${x}" y="${H - 6}" text-anchor="middle">${MON[Number(t.month.slice(5)) - 1]}</text>`; }).join('')}
    <polyline class="line" points="${pts}"/>
    ${trend.map((t, i) => `<circle class="dot" cx="${L + cw * i + cw / 2}" cy="${y(t.profit)}" r="3"><title>${esc(fmtMonth(t.month))}: profit ${money(t.profit)}</title></circle>`).join('')}
  </svg></div>`;
}

// ---------- Marketing & sales ----------
function marketing(body, d) {
  const mk = d.marketing; const f = mk.funnel; const top = Math.max(1, f[0].n, ...f.map(x => x.n));
  const card = (label, value, sub, cls = '') => `<div class="bz-kpi ${cls}"><div class="l">${esc(label)}</div><div class="v">${value}</div><div class="s">${sub}</div></div>`;
  const bars = (list, cls) => { const mx = Math.max(1, ...list.map(x => x.n)); return list.map(x => `<div class="bz-bar"><span>${esc(x.label)}</span><span class="bz-track"><i class="${cls}" data-w="${(x.n / mx) * 100}"></i></span><b>${num(x.n)}</b></div>`).join(''); };
  const says = d.advisor.suggestions.filter(s => s.lens === 'sales' || s.lens === 'marketing').slice(0, 4);
  const pipe = mk.pipeline;
  body.innerHTML = `
    <section class="panel"><div class="bz-h"><h2>Marketing and sales · ${esc(fmtMonth(mk.month))}</h2><span class="small muted">from Calls, Student Onboarding and Admissions</span></div>
      <div class="bz-funnel">${f.map((x, i) => `<div class="bz-fstep"><div class="bz-fbar"><span data-h="${(x.n / top) * 100}"><b>${num(x.n)}</b></span></div><div class="bz-flabel">${esc(x.label)}</div>
        <div class="small">${i && f[i - 1].n ? `<b class="bz-amber">${Math.round((x.n / f[i - 1].n) * 100)}%</b><span class="ofp"> of previous</span>` : '&nbsp;'}</div></div>`).join('')}</div>
      <div class="bz-kpis">
        ${card('Cost per lead', money(mk.cost_per_lead), mk.ads ? 'ads ÷ leads added' : 'enter ads in Costs to see this')}
        ${card('Cost per new student', money(mk.cost_per_student), mk.cost_per_student_split ? `ads ${money(mk.cost_per_student_split.ads)} · sales pay ${money(mk.cost_per_student_split.sales)}` : 'all marketing + sales pay')}
        ${card('First call within 24 hours', pc(mk.speed.within_24h_pct), mk.speed.median_hours != null ? `median ${mk.speed.median_hours} hours after the lead came in${mk.speed.not_called ? ` · ${mk.speed.not_called} not called yet` : ''}` : 'no calls yet', mk.speed.within_24h_pct != null && mk.speed.within_24h_pct < 80 ? 'warn' : '')}
        ${card('Interested, no call for 7+ days', `${num(mk.quiet.leads)} lead${mk.quiet.leads === 1 ? '' : 's'}`, mk.quiet.leads ? `worth about ${money(mk.quiet.worth)} if they join like the rest` : 'all followed up', mk.quiet.leads ? 'warn' : '')}
        ${card('Calls to reach a lead', mk.reach.calls_per_reached == null ? '—' : mk.reach.calls_per_reached, mk.reach.not_available_pct != null ? `${mk.reach.not_available_pct}% of calls “Not Available”` : '')}
        ${card('Price comes up', pc(mk.price_issue_pct), 'of interested leads said “Price issue”', mk.price_issue_pct >= 20 ? 'warn' : '')}
        ${card('Pipeline', money(pipe.value), `${pipe.interested} interested + ${pipe.demos_ahead} demos ahead × ${pipe.conversion}% join × ${money(pipe.first_fee)} first fee`, 'good')}
        ${card(`Ads as % of fees ${d.overview.basis === 'received' ? 'received' : 'earned'}`, pc(mk.ads_pct_income), `sales pay ${pc(mk.sales_pct_income)}`)}
      </div>
      <div class="bz-two">
        <div><h3>By sales rep</h3>${mk.reps.length ? `<div class="table-wrap"><table class="bz-t"><thead><tr><th>Rep</th><th class="n">Leads</th><th class="n">Demo → admit</th><th class="n">New students</th><th class="n">Fees from their students</th><th class="n">Pay</th><th class="n">₹ in per ₹ paid</th></tr></thead><tbody>
          ${mk.reps.map(r => `<tr><td>${esc(r.name)}</td><td class="n">${num(r.leads)}</td><td class="n">${pc(r.demo_to_admission)}</td><td class="n">${num(r.new_students)}</td><td class="n">${money(r.fees)}</td><td class="n">${r.pay ? money(r.pay) : '<span class="muted">not entered</span>'}</td><td class="n"><b class="${r.return_per_rupee != null && r.return_per_rupee < 3 ? 'bz-amber' : ''}">${r.return_per_rupee ?? '—'}</b></td></tr>`).join('')}
          </tbody></table></div>` : '<p class="muted">No sales team yet.</p>'}
          <h3>Demos by teacher <span class="small muted">(last 90 days)</span></h3>${mk.demo_teachers.length ? `<div class="table-wrap"><table class="bz-t"><thead><tr><th>Teacher</th><th class="n">Demos</th><th class="n">Joined</th><th class="n">Rate</th></tr></thead><tbody>
          ${mk.demo_teachers.map(t => `<tr><td>${esc(t.name)}</td><td class="n">${num(t.demos)}</td><td class="n">${num(t.joined)}</td><td class="n"><b>${pc(t.rate)}</b></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No demos in the last 90 days.</p>'}
        </div>
        <div><h3>Why leads were lost</h3>${bars(mk.lost, 'lost')}
          <h3>Where the students are</h3>${mk.countries.length ? bars(mk.countries.map(c => ({ label: `${c.country} · ${money(c.per_student_month)}/month`, n: c.students })), 'where') : '<p class="muted">No active students.</p>'}
          <p class="small muted">From the phone country code. ₹ per student a month over the last 3 months.</p>
          ${says.length ? `<div class="bz-says"><b>What this month says</b><ul>${says.map(s => `<li>${esc(s.title)}${s.impact > 0 ? ` <span class="muted">(about ${money(s.impact)})</span>` : ''}</li>`).join('')}</ul><a href="#/business?tab=advisor">Open the Advisor</a></div>` : ''}
        </div>
      </div>
    </section>`;
}

// ---------- Advisor ----------
function advisor(body, d, reload) {
  const a = d.advisor; const all = a.suggestions;
  const filters = [['all', 'All', all.length], ['business', 'Business', all.filter(s => s.lens === 'business').length], ['money', 'Money', all.filter(s => s.lens === 'money').length],
    ['ms', 'Marketing & sales', all.filter(s => s.lens === 'sales' || s.lens === 'marketing').length], ['quick', 'Quick wins', all.filter(s => s.effort === 'quick').length], ['dismissed', 'Not now', a.dismissed.length]];
  let f = 'all';
  const draw = () => {
    const list = f === 'dismissed' ? [] : all.filter(s => f === 'all' || (f === 'ms' ? s.lens === 'sales' || s.lens === 'marketing' : f === 'quick' ? s.effort === 'quick' : s.lens === f));
    body.querySelector('#bz-list').innerHTML = f === 'dismissed'
      ? (a.dismissed.length ? a.dismissed.map(x => `<div class="bz-dis"><div><b>${esc(x.title)}</b><div class="small muted">Hidden until ${esc(DAY(x.until))}${x.reason ? ` · “${esc(x.reason)}”` : ''}${x.by ? ` · ${esc(x.by)}` : ''}</div></div><button class="btn small" type="button" data-undis="${esc(x.key)}">Show again</button></div>`).join('') : '<p class="muted">Nothing set aside.</p>')
      : (list.length ? list.map(card).join('') : stateBox('empty', 'Nothing to suggest here', ' The Advisor checks the figures again each time you open this page.'));
    body.querySelectorAll('[data-f]').forEach(b => b.classList.toggle('on', b.dataset.f === f));
  };
  body.innerHTML = `
    <div class="bz-adv-top">
      <section class="bz-hero"><h2>Advisor · ${esc(fmtMonth(d.overview.month))}</h2>
        <p>${all.length} suggestion${all.length === 1 ? '' : 's'} from your figures, worked out each time you open this page. Biggest first.</p>
        ${a.total_impact > 0 ? `<div class="bz-big">${money(a.total_impact)}</div><p>possible extra a month if the top 5 work as expected. Rough estimates from the academy's own conversion rates, shown so you can compare.</p>` : '<p>Use “Make it a plan” to give a suggestion an owner and a date; the Advisor checks the figure again after 30 days.</p>'}
      </section>
      <section class="panel"><h2>Marketing calendar</h2>${a.calendar.length ? a.calendar.map(c => `<div class="bz-cal"><b class="${c.now ? 'now' : ''}">${c.now ? 'Now' : `by ${esc(DAY(c.start))}`}</b><div><b>${esc(c.label)}</b> <span class="small muted">${esc(DAY(c.day))}</span><div class="small">${esc(c.what)}</div></div></div>`).join('') : '<p class="muted">Nothing in the next 5 months.</p>'}</section>
    </div>
    <div class="tchips bz-chips" role="group" aria-label="Show">${filters.filter(([k, , n]) => n || k === 'all' || k === 'dismissed').map(([k, l, n]) => `<button type="button" class="rchip" data-f="${k}">${esc(l)} ${n}</button>`).join('')}</div>
    <div id="bz-list"></div>`;
  draw();
  body.onclick = async e => {
    const fb = e.target.closest('[data-f]'); if (fb) { f = fb.dataset.f; draw(); return; }
    const pl = e.target.closest('[data-plan]'); if (pl) { planForm(all.find(s => s.key === pl.dataset.plan), d, reload); return; }
    const no = e.target.closest('[data-notnow]'); if (no) { notNowForm(all.find(s => s.key === no.dataset.notnow), reload); return; }
    const un = e.target.closest('[data-undis]'); if (un) { try { await api('DELETE', `/api/business/advisor/dismiss/${encodeURIComponent(un.dataset.undis)}`); toast('Shown again'); reload(); } catch (x) { toast(x.message, 'error'); } }
  };
}

function card(s) {
  const [lens, lc] = LENS[s.lens] || ['Business', 'lb'];
  return `<article class="bz-card"><div class="bz-cmain">
      <div class="bz-tags"><span class="bz-tag ${lc}">${esc(lens)}</span><span class="bz-tag ${s.effort === 'quick' ? 'qw' : 'pj'}">${s.effort === 'quick' ? 'Quick win' : 'Project'}</span>${s.planned ? '<span class="bz-tag pl">✓ Plan made</span>' : ''}</div>
      <h3>${esc(s.title)}</h3>
      <p><b>Why:</b> ${esc(s.why)}</p>
      ${s.steps && s.steps.length ? `<ol>${s.steps.map(x => `<li>${esc(x)}</li>`).join('')}</ol>` : ''}
      <div class="row bz-cbtns">${s.action ? `<a class="btn small primary" href="${esc(s.action.href)}">${esc(s.action.label)}</a>` : ''}
        ${s.planned ? '<a class="btn small" href="#/business?tab=plans">See the plan</a>' : `<button class="btn small" type="button" data-plan="${esc(s.key)}">Make it a plan</button>`}
        <button class="btn small" type="button" data-notnow="${esc(s.key)}">Not now…</button></div></div>
    <div class="bz-imp">${s.impact > 0 ? `<b>+${money(s.impact)}</b>` : s.impact < 0 ? `<b class="neg">${money(-s.impact)}</b>` : ''}<div class="small muted">${esc(s.impact_note || '')}</div>
      ${s.metric_label && s.metric_now != null ? `<div class="small muted bz-now">${esc(s.metric_label)}: <b>${esc(String(Math.abs(s.metric_now) >= 100 ? Math.round(s.metric_now).toLocaleString('en-IN') : s.metric_now))}</b></div>` : ''}</div></article>`;
}

/** Make it a plan: what, who, by when. The figure is noted now and checked again after 30 days. */
function planForm(s, d, after, plan = null) {
  const editing = !!plan;
  drawer({
    title: editing ? 'Edit plan' : 'Make it a plan',
    body: html`<form id="bz-plan" novalidate>
      ${raw(s ? `<p class="small muted">From the Advisor: ${esc(s.why)}</p>` : '')}
      <div class="field"><label for="pl-t">Plan *</label><input id="pl-t" name="title" required maxlength="160" value="${plan ? plan.title : s ? s.title : ''}" ${editing ? 'disabled' : ''}></div>
      <div class="field"><label for="pl-o">Who does it</label><select id="pl-o" name="owner_id">${raw(options(d.reps.map(r => [r.id, r.id === state.me.id ? `${r.name} (me)` : r.name]), plan ? plan.owner_id || '' : state.me.id, 'No one yet'))}</select>
        <div class="hint">It shows on their Today page until it is done.</div></div>
      <div class="field"><label for="pl-d">Due</label><input id="pl-d" name="due" type="date" value="${plan ? plan.due || '' : ''}"></div>
      ${raw(editing ? `<div class="field"><label for="pl-s">Status</label><select id="pl-s" name="status">${options(STATUS, plan.status)}</select></div>` : '')}
      <div class="field"><label for="pl-n">Note</label><textarea id="pl-n" name="note" rows="2" maxlength="600">${plan ? plan.note || '' : s && s.steps ? s.steps.join(' ') : ''}</textarea></div>
      ${raw(!editing && s && s.metric_label ? `<div class="notice">We note <b>${esc(s.metric_label)}</b> now (${esc(String(s.metric_now ?? '—'))}) and check it again in 30 days, so you can see if it worked.</div>` : '')}
    </form>`,
    foot: `<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="bz-plan">${editing ? 'Save' : 'Make the plan'}</button>`,
    onMount: (el, close) => onSubmit(el.querySelector('#bz-plan'), async v => {
      if (editing) await api('PUT', `/api/business/plans/${plan.id}`, { owner_id: v.owner_id || null, due: v.due || null, status: v.status, note: v.note });
      else await api('POST', '/api/business/plans', { title: v.title, owner_id: v.owner_id || null, due: v.due || null, note: v.note, rule_key: s ? s.key : null, why: s ? s.why : null, metric: s ? s.metric : null });
      close(); toast(editing ? 'Plan saved' : 'Plan made'); after();
    }),
  });
}

function notNowForm(s, after) {
  drawer({
    title: 'Not now',
    body: html`<form id="bz-no" novalidate><p><b>${s.title}</b></p>
      <div class="field"><label for="no-d">Hide it for</label><select id="no-d" name="days">${raw(options([['14', '2 weeks'], ['30', '1 month'], ['90', '3 months'], ['365', 'A year']], '30'))}</select></div>
      <div class="field"><label for="no-r">Why (optional)</label><input id="no-r" name="reason" maxlength="200" placeholder="e.g. Already doing this; not the right season"></div>
      <p class="small muted">It comes back after that if the figures still say so. You can show it again any time under “Not now”.</p></form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="bz-no">Hide it</button>',
    onMount: (el, close) => onSubmit(el.querySelector('#bz-no'), async v => {
      await api('POST', '/api/business/advisor/dismiss', { key: s.key, days: Number(v.days), reason: v.reason });
      close(); toast('Hidden for now'); after();
    }),
  });
}

// ---------- Plans ----------
function plans(body, d, reload) {
  const list = d.plans;
  const worked = p => {
    if (p.status === 'Dropped') return '<span class="muted">—</span>';
    if (!p.metric_label) return '<span class="muted">No figure to check</span>';
    if (p.checked_at && p.result != null) return `<span class="${p.worked ? 'bz-ok' : 'bz-no'}">${p.worked ? '✓' : '✗'} ${esc(p.metric_label)}: ${esc(String(p.baseline ?? '—'))} → ${esc(String(p.result))}</span><div class="small muted">checked ${esc(DAY(p.checked_at))}</div>`;
    return `<span class="small">Check on ${esc(DAY(p.check_on))}</span><div class="small muted">${esc(p.metric_label)} was ${esc(String(p.baseline ?? '—'))}</div>`;
  };
  body.innerHTML = `<section class="panel"><div class="bz-h"><h2>Plans</h2><button class="btn small" type="button" id="bz-newplan">+ New plan</button></div>
    <p class="small muted">Plans made from the Advisor, with an owner and a date. They show on the owner's Today page. 30 days after a plan is made, its figure is checked again.</p>
    ${list.length ? `<div class="table-wrap"><table class="bz-t bz-plans"><thead><tr><th>Plan</th><th>Owner</th><th>Due</th><th>Status</th><th>Did it work?</th><th></th></tr></thead><tbody>
      ${list.map(p => `<tr><td><b>${esc(p.title)}</b>${p.note ? `<div class="small muted">${esc(p.note)}</div>` : ''}<div class="small muted">made ${esc(DAY(p.created_at))}${p.created_by_name ? ` by ${esc(p.created_by_name)}` : ''}</div></td>
        <td>${esc(p.owner_name || '—')}</td><td>${p.status === 'Done' && p.done_at ? `Done ${esc(DAY(p.done_at))}` : esc(p.due ? DAY(p.due) : '—')}</td>
        <td><span class="pill ${STATUS_CLS[p.status]}">${esc(p.status)}</span></td><td>${worked(p)}</td>
        <td><button class="btn small" type="button" data-edit="${p.id}">Edit</button></td></tr>`).join('')}</tbody></table></div>`
    : stateBox('empty', 'No plans yet', ' Open the Advisor and tap “Make it a plan” on a suggestion.')}</section>`;
  body.querySelector('#bz-newplan').addEventListener('click', () => planForm(null, d, reload));
  body.onclick = e => { const b = e.target.closest('[data-edit]'); if (b) planForm(null, d, reload, list.find(p => String(p.id) === b.dataset.edit)); };
}

// ---------- Costs ----------
function costs(body, d, reload) {
  const m = d.overview.money; const month = d.overview.month;
  const entered = m.entered || [];
  const sales = m.sales || [];
  body.innerHTML = `
    <section class="panel"><div class="bz-h"><h2>Costs entered for ${esc(fmtMonth(month))}</h2><button class="btn small primary" type="button" id="bz-add2">+ Add a cost</button></div>
      ${entered.length ? `<div class="table-wrap"><table class="bz-t"><thead><tr><th>Cost</th><th>Note</th><th class="n">Amount</th><th></th></tr></thead><tbody>
        ${entered.map(c => `<tr><td>${esc(c.label)}${c.repeats ? `<div class="small muted">repeats every month${c.from_earlier ? ` · since ${esc(fmtMonth(c.month))}` : ''}${c.stop_month ? ` · until ${esc(fmtMonth(addM(c.stop_month, -1)))}` : ''}</div>` : ''}</td>
          <td class="small">${esc(c.note || '')}</td><td class="n"><b>${money(c.amount)}</b></td>
          <td class="cell-actions">${c.from_earlier ? `<button class="btn small" type="button" data-stop="${c.id}">Stop from ${esc(fmtMonth(month).split(' ')[0])}</button>` : `<button class="btn small" type="button" data-cedit="${c.id}">Edit</button> <button class="btn small" type="button" data-cdel="${c.id}">Delete</button>`}</td></tr>`).join('')}
        <tr class="bz-total"><td colspan="2">Total entered</td><td class="n"><b>${money(entered.reduce((a, c) => a + c.amount, 0))}</b></td><td></td></tr></tbody></table></div>`
      : stateBox('empty', 'No costs entered for this month', ' Add ad spend by channel and other costs (software, phone, office). Mark monthly ones as “repeats”.')}
    </section>
    <section class="panel"><h2>Worked out by the app</h2>
      <div class="bz-lines">${m.lines.filter(l => !['ads', 'other'].includes(l.key)).map(l => `<div class="bz-line"><i class="c${m.lines.indexOf(l)}"></i><span>${esc(l.label)}</span><b>${money(l.amount)}</b><span></span></div>`).join('')}</div>
      <h3>Sales pay</h3>${sales.length ? `<div class="table-wrap"><table class="bz-t"><thead><tr><th>Name</th><th class="n">Monthly salary</th><th class="n">Incentive + bonus</th><th class="n">New students</th></tr></thead><tbody>
        ${sales.map(s => `<tr><td>${esc(s.name)}</td><td class="n">${s.salary ? money(s.salary) : '<span class="bz-amber">not entered</span>'}</td><td class="n">${money(s.incentive + s.bonus)}</td><td class="n">${num(s.new_students)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No sales team.</p>'}
      <p class="small muted">Salaries: Settings → <a href="#/settings?tab=users">Users</a> → Edit → Monthly salary. Teacher pay follows the pay statement. Payment fees are an estimate (2% of online payments).</p>
    </section>`;
  body.querySelector('#bz-add2').addEventListener('click', () => costForm(null, d, month, reload));
  body.onclick = async e => {
    const ed = e.target.closest('[data-cedit]'); if (ed) { costForm(entered.find(c => String(c.id) === ed.dataset.cedit), d, month, reload); return; }
    const del = e.target.closest('[data-cdel]'); if (del) {
      const c = entered.find(x => String(x.id) === del.dataset.cdel);
      if (!(await confirmBox({ title: 'Delete this cost?', message: `${c.label}, ${money(c.amount)}${c.repeats ? '. It repeats, so it goes from every month.' : '.'}`, confirmLabel: 'Delete', danger: true }))) return;
      try { await api('DELETE', `/api/business/costs/${c.id}`); toast('Cost deleted'); reload(); } catch (x) { toast(x.message, 'error'); }
      return;
    }
    const st = e.target.closest('[data-stop]'); if (st) {
      const c = entered.find(x => String(x.id) === st.dataset.stop);
      if (!(await confirmBox({ title: 'Stop this repeating cost?', message: `${c.label} stops from ${fmtMonth(month)}. Earlier months keep it.`, confirmLabel: 'Stop it' }))) return;
      try { await api('PUT', `/api/business/costs/${c.id}`, { stop_month: month }); toast('Stopped'); reload(); } catch (x) { toast(x.message, 'error'); }
    }
  };
}

/** Add or edit a cost: ads by channel, or any other cost with a name; optionally repeating every month. */
function costForm(c, d, month, after) {
  const editing = !!c;
  const kind = c ? c.kind : 'ads';
  const months = Array.from({ length: 24 }, (_, i) => addM(thisMonth(), -i));
  drawer({
    title: editing ? 'Edit cost' : 'Add a cost',
    body: html`<form id="bz-cost" novalidate>
      <div class="field"><label for="co-m">Month *</label><select id="co-m" name="month">${raw(options(months.map(m => [m, fmtMonth(m)]), c ? c.month : month))}</select></div>
      <fieldset class="field"><legend>Kind</legend><div class="row">
        <label class="check"><input type="radio" name="kind" value="ads" ${kind === 'ads' ? 'checked' : ''}> Ads</label>
        <label class="check"><input type="radio" name="kind" value="other" ${kind === 'other' ? 'checked' : ''}> Other cost</label></div></fieldset>
      <div class="field" id="co-ch-f"><label for="co-ch">Channel</label><select id="co-ch" name="channel">${raw(options(Object.entries(d.channels), c ? c.channel || 'meta' : 'meta'))}</select></div>
      <div class="field" id="co-n-f"><label for="co-n">What it is *</label><input id="co-n" name="name" maxlength="80" placeholder="e.g. Canva Pro, office phone, printing" value="${c ? c.name || '' : ''}"></div>
      <div class="field"><label for="co-a">Amount (₹) *</label><input id="co-a" name="amount" type="number" min="1" step="1" inputmode="numeric" required value="${c ? c.amount : ''}"></div>
      <div class="field"><label for="co-note">Note</label><input id="co-note" name="note" maxlength="200" placeholder="e.g. Onam course campaign" value="${c ? c.note || '' : ''}"></div>
      <label class="check"><input type="checkbox" name="repeats" ${c && c.repeats ? 'checked' : ''}> Repeats every month (added each month until you stop it)</label>
    </form>`,
    foot: `<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="bz-cost">${editing ? 'Save' : 'Add cost'}</button>`,
    onMount: (el, close) => {
      const form = el.querySelector('#bz-cost');
      const sync = () => { const k = form.querySelector('[name=kind]:checked').value; el.querySelector('#co-ch-f').classList.toggle('hidden', k !== 'ads'); el.querySelector('#co-n-f').classList.toggle('hidden', k !== 'other'); };
      form.querySelectorAll('[name=kind]').forEach(r => r.addEventListener('change', sync)); sync();
      onSubmit(form, async v => {
        const b = { month: v.month, kind: v.kind, channel: v.kind === 'ads' ? v.channel : null, name: v.kind === 'other' ? v.name : null, amount: v.amount, note: v.note, repeats: v.repeats };
        if (editing) await api('PUT', `/api/business/costs/${c.id}`, b); else await api('POST', '/api/business/costs', b);
        close(); toast(editing ? 'Cost saved' : 'Cost added'); after();
      });
    },
  });
}
