'use strict';
// Business page figures (Admin, Dec 2026). Income is fees received in the month (cash in), without GST when GST is
// included in the fee. Costs: teacher pay (the pay statement's rules), sales salaries + incentives + bonus, royalty,
// ads and other costs the Admin enters, and an estimate of payment-gateway fees on online payments.
// Everything is worked out from the records each time; nothing here is stored.
const billing = require('./billing');
const { today, addDays } = require('./util');
const I = require('./incentive');

const GATEWAY_PCT = 2; // Razorpay's usual fee, for an estimate only
const AD_CHANNELS = { meta: 'Instagram / Facebook', google: 'Google', youtube: 'YouTube', other: 'Other ads' };
const INTERESTED = ['Interested', 'Interested – Price Issue', 'Sent More Info', 'Demo requested', 'Direct admission', 'Group demo suggested'];
// Phone country codes → where the family lives (longest match first).
const COUNTRIES = [['971', 'UAE'], ['966', 'Saudi Arabia'], ['974', 'Qatar'], ['968', 'Oman'], ['965', 'Kuwait'], ['973', 'Bahrain'],
  ['91', 'India'], ['44', 'UK'], ['61', 'Australia'], ['64', 'New Zealand'], ['65', 'Singapore'], ['49', 'Germany'], ['353', 'Ireland'], ['1', 'USA / Canada']];

const monthStart = m => `${m}-01`;
const monthEnd = m => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10); };
const addMonths = (m, n) => { const [y, mm] = m.split('-').map(Number); const d = new Date(Date.UTC(y, mm - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
const round = n => Math.round(Number(n) || 0);
function country(phone) {
  const d = String(phone || '').replace(/[^\d+]/g, '');
  if (!d.startsWith('+')) return 'India';
  const n = d.slice(1);
  const hit = COUNTRIES.slice().sort((a, b) => b[0].length - a[0].length).find(([c]) => n.startsWith(c));
  return hit ? hit[1] : 'Other';
}

/** Fees received in a month, without GST when the fee includes it. */
async function received(db, m) {
  const rows = await db.all(`SELECT p.amount, p.date, p.method, p.reference FROM payments p WHERE p.status = 'Paid' AND p.date BETWEEN ? AND ?`, [monthStart(m), monthEnd(m)]);
  const b = await billing.business(db);
  let net = 0; let gross = 0; let online = 0;
  for (const r of rows) {
    gross += r.amount;
    const inclusive = b.gst_registered && b.gst_mode === 'inclusive' && (!b.gst_from || r.date >= b.gst_from);
    net += inclusive ? (r.amount * 100) / (100 + Number(b.gst_percent || 18)) : r.amount;
    if (r.method === 'Razorpay' || /^pay_/.test(r.reference || '')) online += r.amount;
  }
  return { net: round(net), gross, online, count: rows.length };
}

/** Fees earned in a month (Dec 2026): each completed class × that course's fee per class (course fee ÷ classes in the
 *  package), plus extra-class charges dated in the month; without GST when the fee includes it. */
async function earned(db, m) {
  const rows = await db.all(`SELECT substr(cl.scheduled_at,1,10) AS day, e.total_fee, e.total_classes FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id
    WHERE cl.status = 'Completed' AND substr(cl.scheduled_at,1,10) BETWEEN ? AND ? AND e.total_classes > 0`, [monthStart(m), monthEnd(m)]);
  const extra = await db.all(`SELECT amount, date FROM payments WHERE stage = 'Extra' AND status IN ('Paid', 'Pending') AND date BETWEEN ? AND ?`, [monthStart(m), monthEnd(m)]);
  const b = await billing.business(db);
  const netOf = (amt, day) => (b.gst_registered && b.gst_mode === 'inclusive' && (!b.gst_from || day >= b.gst_from) ? (amt * 100) / (100 + Number(b.gst_percent || 18)) : amt);
  let net = 0;
  for (const r of rows) net += netOf(r.total_fee / r.total_classes, r.day);
  for (const x of extra) net += netOf(x.amount, x.date);
  return { net: round(net), classes: rows.length, extra: extra.length };
}

/** Ads and other costs entered for a month (repeating costs included). */
async function enteredCosts(db, m) {
  const rows = await db.all(`SELECT c.*, u.name AS by_name FROM business_costs c LEFT JOIN users u ON u.id = c.created_by
    WHERE (c.month = @m) OR (c.repeats = 1 AND c.month <= @m AND (c.stop_month IS NULL OR c.stop_month > @m)) ORDER BY c.kind, c.amount DESC`, { m });
  return rows.map(r => ({ ...r, label: r.kind === 'ads' ? `Ads · ${AD_CHANNELS[r.channel] || 'Other ads'}` : `Other · ${r.name || 'Cost'}`, from_earlier: r.month !== m }));
}

async function salesPay(db, m) {
  const reps = await db.all(`SELECT id, name, monthly_salary FROM users WHERE role = 'sales' AND (active = 1 OR id IN (SELECT sales_rep_id FROM enrollments WHERE substr(admission_date,1,7) = ?))`, [m]);
  const out = [];
  for (const r of reps) {
    const t = await I.targetFor(db, r.id, m).catch(() => ({ incentive: 0, bonus: 0, count: 0 }));
    out.push({ id: r.id, name: r.name, salary: r.monthly_salary || 0, incentive: round(t.incentive), bonus: round(t.bonus), new_students: t.count || 0 });
  }
  return out;
}

/** One month's money: income, every cost line, profit. */
// Past months rarely change, so their light totals are kept for 10 minutes (cleared when a cost is saved).
const cache = new Map();
const CACHE_MS = 10 * 60 * 1000;
function clearCache() { cache.clear(); }
// basis: 'earned' (default: fees earned from classes taught) or 'received' (cash in). Costs are the same either way.
const BASES = ['earned', 'received'];
async function money(db, m, { light = false, basis = 'earned' } = {}) {
  const key = `${require('./demo-context').inDemo() ? 'demo' : 'real'}:${basis}:${m}`;
  if (light && m < today().slice(0, 7)) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.v;
    const v = await moneyNow(db, m, { light: true, basis });
    cache.set(key, { at: Date.now(), v });
    return v;
  }
  return moneyNow(db, m, { light, basis });
}
async function moneyNow(db, m, { light = false, basis = 'earned' } = {}) {
  const inc = await received(db, m);
  const ern = await earned(db, m);
  const pay = await require('./routes/pay').statement(db, m);
  const tReg = pay.teachers.filter(t => t.employment_type === 'Regular').reduce((a, t) => a + t.total, 0);
  const tFree = pay.teachers.filter(t => t.employment_type !== 'Regular').reduce((a, t) => a + t.total, 0);
  const sales = await salesPay(db, m);
  const roy = await require('./routes/royalty').royaltyBetween(db, monthStart(m), monthEnd(m)).catch(() => ({ royalty: 0 }));
  const entered = await enteredCosts(db, m);
  const ads = entered.filter(c => c.kind === 'ads').reduce((a, c) => a + c.amount, 0);
  const other = entered.filter(c => c.kind === 'other').reduce((a, c) => a + c.amount, 0);
  const gateway = round((inc.online * GATEWAY_PCT) / 100);
  const lines = [
    { key: 'teachers_regular', label: 'Teachers · regular (salary + per class)', amount: round(tReg) },
    { key: 'teachers_freelance', label: 'Teachers · freelance (per class)', amount: round(tFree) },
    { key: 'sales_salary', label: 'Sales · salaries', amount: sales.reduce((a, s) => a + s.salary, 0) },
    { key: 'sales_incentive', label: 'Sales · incentives + bonus', amount: sales.reduce((a, s) => a + s.incentive + s.bonus, 0) },
    { key: 'ads', label: 'Ads', amount: ads },
    { key: 'royalty', label: 'Royalty', amount: round(roy.royalty) },
    { key: 'gateway', label: `Payment fees (online, est. ${GATEWAY_PCT}%)`, amount: gateway },
    { key: 'other', label: 'Other (named)', amount: other },
  ];
  const costs = lines.reduce((a, l) => a + l.amount, 0);
  const income = basis === 'received' ? inc.net : ern.net;
  const out = { month: m, basis, income, income_received: inc.net, income_earned: ern.net, earned_classes: ern.classes, income_gross: inc.gross, payments: inc.count,
    costs, profit: income - costs, margin: pct(income - costs, income), lines };
  if (!light) Object.assign(out, { entered, sales, teacher_pay: pay });
  return out;
}

/** The whole Business page for a month. */
async function overview(db, m, basis = 'earned') {
  const cur = await money(db, m, { basis });
  const prev = await money(db, addMonths(m, -1), { light: true, basis });
  const yearAgo = await money(db, addMonths(m, -12), { light: true, basis });
  const trend = [];
  for (let i = 11; i >= 0; i--) { const mm = addMonths(m, -i); const x = i === 0 ? cur : i === 1 ? prev : await money(db, mm, { light: true, basis }); trend.push({ month: mm, income: x.income, costs: x.costs, profit: x.profit }); }
  const from = monthStart(m); const to = monthEnd(m); const td = today();

  // Students
  const active = (await db.get(`SELECT COUNT(DISTINCT e.student_id)::int n FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id
    WHERE cl.status = 'Completed' AND substr(cl.scheduled_at,1,10) BETWEEN ? AND ?`, [from, to])).n;
  const activeNow = (await db.get(`SELECT COUNT(DISTINCT student_id)::int n FROM enrollments WHERE status = 'Active'`)).n;
  const students = m === td.slice(0, 7) ? Math.max(active, activeNow) : active;
  const newS = (await db.get(`SELECT COUNT(*)::int n FROM enrollments WHERE renewal_of IS NULL AND admission_date BETWEEN ? AND ?`, [from, to])).n;
  const renewedS = (await db.get(`SELECT COUNT(*)::int n FROM enrollments WHERE renewal_of IS NOT NULL AND admission_date BETWEEN ? AND ?`, [from, to])).n;
  const left = (await db.get(`SELECT COUNT(*)::int n FROM enrollments WHERE terminated_on BETWEEN ? AND ?`, [from, to])).n;
  const booked = (await db.get(`SELECT COALESCE(SUM(p.amount),0)::int n FROM payments p JOIN enrollments e ON e.id = p.enrollment_id
    WHERE e.admission_date BETWEEN ? AND ?`, [from, to])).n;

  // Getting a student
  const ads = cur.lines.find(l => l.key === 'ads').amount;
  const salesCost = cur.lines.find(l => l.key === 'sales_salary').amount + cur.lines.find(l => l.key === 'sales_incentive').amount;
  const cac = newS ? round((ads + salesCost) / newS) : null;
  const ltvRow = await db.get(`SELECT AVG(t)::float a FROM (SELECT e.student_id, SUM(p.amount) t FROM payments p JOIN enrollments e ON e.id = p.enrollment_id
    WHERE p.status = 'Paid' GROUP BY e.student_id) x`);
  const ltv = round(ltvRow && ltvRow.a);
  const profitPer = students ? cur.profit / students : 0;

  // Keeping students
  const ended = await db.all(`SELECT e.id, EXISTS (SELECT 1 FROM enrollments y WHERE y.renewal_of = e.id) AS renewed FROM enrollments e
    WHERE COALESCE(e.graduated_at, e.end_date) BETWEEN ? AND ? AND e.status IN ('Active','Completed')`, [addDays(from, -30), to]); // this month and the one before
  const stayRow = await db.get(`SELECT AVG(d)::float a FROM (SELECT e.student_id, (MAX(LEAST(COALESCE(e.end_date, ?), ?))::date - MIN(e.start_date)::date) d
    FROM enrollments e WHERE e.start_date <= ? GROUP BY e.student_id) x WHERE d > 0`, [td, td, td]);
  const risk = (await require('./at-risk').compute(db).catch(() => [])).filter(x => x.at_risk).length;
  const demos = await db.all(`SELECT c.id, r.admission_status, EXISTS (SELECT 1 FROM students s JOIN enrollments e ON e.student_id = s.id WHERE s.candidate_id = c.id) AS joined
    FROM candidates c JOIN pretest_results r ON r.candidate_id = c.id WHERE substr(r.submitted_at,1,10) BETWEEN ? AND ?`, [from, to]);

  // Classes and cash
  const classes = (await db.get(`SELECT COUNT(*)::int n FROM classes WHERE status = 'Completed' AND substr(scheduled_at,1,10) BETWEEN ? AND ?`, [from, to])).n;
  const teacherCost = cur.lines[0].amount + cur.lines[1].amount;
  // Collected this month against what is still open for this month (Paid rows carry the received date).
  const openThis = (await db.get(`SELECT COALESCE(SUM(amount),0)::int n FROM payments WHERE status = 'Pending' AND date BETWEEN ? AND ?`, [from, td < to ? td : to])).n;
  const dueTotal = cur.income_gross + openThis;
  const dueIn = cur.income_gross;
  const overdue = await db.get(`SELECT COALESCE(SUM(amount),0)::int amt, COUNT(*)::int n, MIN(date) oldest FROM payments WHERE status = 'Pending' AND date < ?`, [td]);

  return {
    month: m, basis, today: td, money: cur, prev: { income: prev.income, costs: prev.costs, profit: prev.profit, margin: prev.margin },
    year_ago: { income: yearAgo.income, profit: yearAgo.profit }, trend,
    students: { active: students, new: newS, renewed: renewedS, left, booked },
    per_student: students ? { income: round(cur.income / students), costs: round(cur.costs / students), profit: round(profitPer), teachers: round(teacherCost / students) } : null,
    acquire: { new: newS, cac, ltv, ltv_cac: cac ? Math.round((ltv / cac) * 100) / 100 : null, payback_months: cac && profitPer > 0 ? Math.round((cac / profitPer) * 10) / 10 : null },
    keep: { renewal_rate: pct(ended.filter(e => e.renewed).length, ended.length), ended: ended.length, left, left_pct: pct(left, students),
      avg_months: stayRow && stayRow.a ? Math.round((stayRow.a / 30.4) * 10) / 10 : null, at_risk: risk,
      demo_to_admission: pct(demos.filter(d => d.joined).length, demos.length), demos: demos.length },
    classes: { taught: classes, income_per_class: classes >= 10 ? round(cur.income / classes) : null, teacher_cost_per_class: classes >= 10 ? round(teacherCost / classes) : null, few_classes: classes < 10,
      due_total: dueTotal, due_collected: dueIn, collected_pct: pct(dueIn, dueTotal), overdue: overdue.amt, overdue_count: overdue.n, oldest_overdue: overdue.oldest },
    channels: AD_CHANNELS,
  };
}

/** Marketing and sales for a month. */
async function marketing(db, m, base, basis = 'earned') {
  const from = monthStart(m); const to = monthEnd(m); const td = today();
  const fromTs = new Date(Date.parse(`${from}T00:00:00+05:30`)).toISOString(); const toTs = new Date(Date.parse(`${to}T23:59:59+05:30`)).toISOString();
  const leads = await db.all(`SELECT l.id, l.created_at, l.assigned_rep_id, l.candidate_id,
      (SELECT MIN(called_at) FROM lead_calls c WHERE c.lead_id = l.id AND c.action = 'Called') AS first_call,
      (SELECT COUNT(*)::int FROM lead_calls c WHERE c.lead_id = l.id AND c.action = 'Called') AS calls,
      (SELECT COUNT(*)::int FROM lead_calls c WHERE c.lead_id = l.id AND c.action = 'Called' AND c.response IS NOT NULL AND c.response <> 'Not Available') AS reached,
      (SELECT string_agg(DISTINCT c.response, '|') FROM lead_calls c WHERE c.lead_id = l.id) AS responses
    FROM leads l WHERE l.created_at BETWEEN ? AND ?`, [fromTs, toTs]);
  const cands = await db.all(`SELECT c.id, c.onboarding, c.pretest_at, c.status, c.sales_rep_id, c.pretest_teacher_id, r.admission_status, r.teacher_id AS result_teacher,
      EXISTS (SELECT 1 FROM students s JOIN enrollments e ON e.student_id = s.id WHERE s.candidate_id = c.id) AS joined,
      EXISTS (SELECT 1 FROM students s JOIN enrollments e ON e.student_id = s.id JOIN payments p ON p.enrollment_id = e.id WHERE s.candidate_id = c.id AND p.status = 'Paid') AS paid
    FROM candidates c LEFT JOIN pretest_results r ON r.candidate_id = c.id WHERE c.created_at BETWEEN ? AND ?`, [fromTs, toTs]);
  const has = (l, set) => String(l.responses || '').split('|').some(r => set.includes(r));
  const demosBooked = cands.filter(c => c.onboarding !== 'direct' && c.pretest_at);
  const demosDone = cands.filter(c => c.admission_status || c.status === 'Completed');
  const funnel = [
    ['Leads added', leads.length], ['Reached', leads.filter(l => l.reached > 0).length], ['Interested', leads.filter(l => has(l, INTERESTED)).length],
    ['Demo booked', demosBooked.length], ['Demo done', demosDone.length], ['Admitted', cands.filter(c => c.joined).length], ['Paid', cands.filter(c => c.paid).length],
  ].map(([label, n]) => ({ label, n }));

  const money = await (async () => { const x = await enteredCosts(db, m); return { ads: x.filter(c => c.kind === 'ads').reduce((a, c) => a + c.amount, 0), byChannel: x.filter(c => c.kind === 'ads') }; })();
  const sales = await salesPay(db, m);
  const salesCost = sales.reduce((a, s) => a + s.salary + s.incentive + s.bonus, 0);
  const newS = (await db.get(`SELECT COUNT(*)::int n FROM enrollments WHERE renewal_of IS NULL AND admission_date BETWEEN ? AND ?`, [from, to])).n;
  const income = basis === 'received' ? (await received(db, m)).net : (await earned(db, m)).net;

  // Speed: first call within 24 hours.
  const called = leads.filter(l => l.first_call);
  const hours = called.map(l => (Date.parse(l.first_call) - Date.parse(l.created_at)) / 36e5).filter(h => h >= 0).sort((a, b) => a - b);
  const within24 = hours.filter(h => h <= 24).length;
  const median = hours.length ? Math.round(hours[Math.floor(hours.length / 2)]) : null;
  // Interested but quiet for 7+ days (any month).
  const quiet = await db.all(`SELECT l.id FROM leads l JOIN LATERAL (SELECT response, called_at FROM lead_calls WHERE lead_id = l.id ORDER BY called_at DESC, id DESC LIMIT 1) lc ON true
    WHERE lc.response IN ('Interested', 'Interested – Price Issue', 'Sent More Info') AND lc.called_at < ?
      AND NOT EXISTS (SELECT 1 FROM students s JOIN enrollments e ON e.student_id = s.id WHERE s.candidate_id = l.candidate_id)`, [new Date(Date.now() - 7 * 864e5).toISOString()]);
  const monthCalls = await db.get(`SELECT COUNT(*)::int n, COUNT(*) FILTER (WHERE response = 'Not Available')::int na FROM lead_calls WHERE action = 'Called' AND called_at BETWEEN ? AND ?`, [fromTs, toTs]);
  const interestedN = leads.filter(l => has(l, INTERESTED)).length;
  const priceN = leads.filter(l => has(l, ['Interested – Price Issue'])).length;
  // Conversion of interested leads (last 6 months) and the average first fee → the pipeline and what quiet leads are worth.
  const conv = await db.get(`SELECT COUNT(*)::int n, COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM students s JOIN enrollments e ON e.student_id = s.id WHERE s.candidate_id = l.candidate_id))::int won
    FROM leads l WHERE l.created_at >= ? AND EXISTS (SELECT 1 FROM lead_calls c WHERE c.lead_id = l.id AND c.response IN ('Interested', 'Interested – Price Issue', 'Sent More Info', 'Demo requested', 'Direct admission'))`,
  [new Date(Date.now() - 183 * 864e5).toISOString()]);
  const convRate = conv.n >= 5 ? conv.won / conv.n : 0.25;
  const firstFee = round((await db.get(`SELECT AVG(total_fee)::float a FROM enrollments WHERE renewal_of IS NULL AND admission_date >= ?`, [addDays(td, -183)])).a) || 0;
  const openInterested = (await db.get(`SELECT COUNT(*)::int n FROM leads l JOIN LATERAL (SELECT response FROM lead_calls WHERE lead_id = l.id ORDER BY called_at DESC, id DESC LIMIT 1) lc ON true
    WHERE lc.response IN ('Interested', 'Interested – Price Issue', 'Sent More Info', 'Demo requested') AND NOT EXISTS (SELECT 1 FROM students s JOIN enrollments e ON e.student_id = s.id WHERE s.candidate_id = l.candidate_id)`)).n;
  const demosAhead = (await db.get(`SELECT COUNT(*)::int n FROM candidates c WHERE c.pretest_at >= ? AND c.status IN ('Scheduled','Time Required','Follow-up')`, [td])).n;

  // By rep
  const reps = [];
  for (const s of sales) {
    const repLeads = leads.filter(l => l.assigned_rep_id === s.id).length;
    const repDemos = cands.filter(c => c.sales_rep_id === s.id && (c.admission_status || c.status === 'Completed'));
    const fees = (await db.get(`SELECT COALESCE(SUM(p.amount),0)::int n FROM payments p JOIN enrollments e ON e.id = p.enrollment_id WHERE e.sales_rep_id = ? AND p.status = 'Paid' AND p.date BETWEEN ? AND ?`, [s.id, from, to])).n;
    const payTotal = s.salary + s.incentive + s.bonus;
    reps.push({ id: s.id, name: s.name, leads: repLeads, demos: repDemos.length, demo_to_admission: pct(repDemos.filter(c => c.joined).length, repDemos.length),
      new_students: s.new_students, fees, pay: payTotal, return_per_rupee: payTotal ? Math.round((fees / payTotal) * 10) / 10 : null });
  }
  // Why leads were lost (leads added this month)
  const lost = [
    ['Not interested', leads.filter(l => has(l, ['Not Interested'])).length],
    ['Never reached (3+ tries)', leads.filter(l => l.calls >= 3 && l.reached === 0).length],
    ['Price issue', priceN],
    ['Demo booked, didn’t come', cands.filter(c => c.status === 'Cancelled' && c.pretest_at).length],
    ['Demo done, didn’t join', cands.filter(c => c.admission_status === 'Not Interested').length],
  ].map(([label, n]) => ({ label, n }));
  // Where students are (active now), with fees per student over the last 3 months.
  const where = await db.all(`SELECT s.id, c.phone, (SELECT COALESCE(SUM(p.amount),0) FROM payments p JOIN enrollments e ON e.id = p.enrollment_id WHERE e.student_id = s.id AND p.status = 'Paid' AND p.date >= ?) AS paid
    FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.archived_at IS NULL AND EXISTS (SELECT 1 FROM enrollments e WHERE e.student_id = s.id AND e.status IN ('Active','Paused'))`, [addDays(td, -91)]);
  const byC = {};
  for (const w of where) { const k = country(w.phone); byC[k] = byC[k] || { country: k, students: 0, paid: 0 }; byC[k].students++; byC[k].paid += Number(w.paid); }
  const countries = Object.values(byC).map(x => ({ ...x, per_student_month: round(x.paid / x.students / 3) })).sort((a, b) => b.students - a.students);
  // Demos by teacher (last 90 days)
  const dt = await db.all(`SELECT t.id, t.name, COUNT(*)::int demos, COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM students s JOIN enrollments e ON e.student_id = s.id WHERE s.candidate_id = r.candidate_id))::int joined
    FROM pretest_results r JOIN teachers t ON t.id = r.teacher_id WHERE r.submitted_at >= ? GROUP BY t.id, t.name ORDER BY demos DESC`, [new Date(Date.now() - 90 * 864e5).toISOString()]);

  return {
    month: m, funnel, ads: money.ads, ads_by_channel: money.byChannel, sales_cost: salesCost, income, new_students: newS,
    cost_per_lead: leads.length && money.ads ? round(money.ads / leads.length) : null,
    cost_per_student: newS ? round((money.ads + salesCost) / newS) : null,
    cost_per_student_split: newS ? { ads: round(money.ads / newS), sales: round(salesCost / newS) } : null,
    speed: { leads_called: hours.length, within_24h_pct: pct(within24, hours.length), median_hours: median, not_called: leads.length - called.length },
    quiet: { leads: quiet.length, worth: round(quiet.length * convRate * firstFee) },
    reach: { calls_per_reached: leads.filter(l => l.reached).length ? Math.round((leads.filter(l => l.reached).reduce((a, l) => a + l.calls, 0) / leads.filter(l => l.reached).length) * 10) / 10 : null,
      not_available_pct: pct(monthCalls.na, monthCalls.n) },
    price_issue_pct: pct(priceN, interestedN),
    pipeline: { value: round((openInterested + demosAhead) * convRate * firstFee), interested: openInterested, demos_ahead: demosAhead, conversion: Math.round(convRate * 1000) / 10, first_fee: firstFee },
    ads_pct_income: pct(money.ads, income), sales_pct_income: pct(salesCost, income),
    reps, lost, countries, demo_teachers: dt.map(t => ({ ...t, rate: pct(t.joined, t.demos) })),
  };
}

module.exports = { clearCache, overview, marketing, money, received, earned, BASES, enteredCosts, addMonths, monthStart, monthEnd, country, AD_CHANNELS, GATEWAY_PCT };
