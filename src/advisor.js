'use strict';
// The Advisor (Business page, Admin, Dec 2026): built-in checks that read the month's figures and suggest what to do,
// as a business, financial and marketing advisor would. No AI: each rule below looks at real numbers, says why,
// gives steps, a rough ₹ effect (from the academy's own conversion rates, for comparing suggestions, not a promise),
// a one-tap action where the app can do it, and the figure to check 30 days after it becomes a plan.
const { today, addDays } = require('./util');

const inr = n => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');

// Seasons for the marketing calendar: [month-day start, label, what to do]. Campaigns start ~4 weeks before.
const SEASONS = [
  ['01-26', 'Republic Day long weekend', 'A short "Malayalam for the family" group demo for India and Gulf families.'],
  ['04-14', 'Vishu', 'Start the campaign 4 weeks before: Vishu offer, a group demo, student videos.'],
  ['04-01', 'New school year (India, Gulf)', 'Families plan the year: push 6-month plans and new batches.'],
  ['07-01', 'Gulf summer holidays', 'A holiday crash course for children travelling to Kerala.'],
  ['08-25', 'Onam', 'The biggest season: ads, an Onam offer, group demos with associations, well-wisher events.'],
  ['11-01', 'Kerala Piravi', 'Celebrate Kerala Day: share student videos and a "speak Malayalam" challenge.'],
  ['12-20', 'Christmas and New Year holidays', 'Families have time: run group demos for the Gulf, UK and US.'],
];

/** Upcoming seasons (next ~5 months) with the day to start planning. */
function calendar(td = today()) {
  const y = Number(td.slice(0, 4));
  const out = [];
  for (const yy of [y, y + 1]) for (const [md, label, what] of SEASONS) {
    const day = `${yy}-${md}`; const start = addDays(day, -28);
    if (day >= td && start <= addDays(td, 150)) out.push({ day, start, label, what, now: start <= td });
  }
  return out.sort((a, b) => a.day.localeCompare(b.day)).slice(0, 5);
}

/** The figure a plan is checked against, read from the Business page data. */
const METRICS = {
  quiet_leads: { label: 'Interested leads with no call for 7+ days', better: 'down', get: (o, mk) => mk.quiet.leads },
  within_24h: { label: 'First call within 24 hours (%)', better: 'up', get: (o, mk) => mk.speed.within_24h_pct },
  not_available: { label: 'Calls “Not Available” (%)', better: 'down', get: (o, mk) => mk.reach.not_available_pct },
  price_issue: { label: 'Interested leads saying “Price issue” (%)', better: 'down', get: (o, mk) => mk.price_issue_pct },
  demo_to_admission: { label: 'Demo → admission (%)', better: 'up', get: o => o.keep.demo_to_admission },
  no_shows: { label: 'Demos booked but missed', better: 'down', get: (o, mk) => (mk.lost.find(l => l.label.startsWith('Demo booked')) || {}).n },
  renewal_rate: { label: 'Renewal rate (%)', better: 'up', get: o => o.keep.renewal_rate },
  at_risk: { label: 'Students at risk', better: 'down', get: o => o.keep.at_risk },
  overdue: { label: 'Overdue fees (₹)', better: 'down', get: o => o.classes.overdue },
  margin: { label: 'Profit margin (%)', better: 'up', get: o => o.money.margin },
  ltv_cac: { label: 'Lifetime value ÷ cost to get a student', better: 'up', get: o => o.acquire.ltv_cac },
  cost_per_student: { label: 'Cost to get a student (₹)', better: 'down', get: (o, mk) => mk.cost_per_student },
  leads: { label: 'Leads added in the month', better: 'up', get: (o, mk) => mk.funnel[0].n },
  new_students: { label: 'New students in the month', better: 'up', get: o => o.students.new },
  teacher_share: { label: 'Teacher pay as % of fees', better: 'down', get: o => (o.money.income ? Math.round(((o.money.lines[0].amount + o.money.lines[1].amount) / o.money.income) * 100) : null) },
};

/**
 * Suggestions for the month. o = business.overview, mk = business.marketing, x = extra facts (from suggestions()).
 * Each rule returns null (nothing to say) or a suggestion.
 */
function rules(o, mk, x) {
  const out = [];
  const add = (key, lens, effort, s) => { if (s) out.push({ key, lens, effort, ...s }); };
  const conv = mk.pipeline.conversion / 100; const fee = mk.pipeline.first_fee || 0;
  const rate = n => (n == null ? '—' : `${n}%`);

  // ---------- Marketing & sales ----------
  add('quiet_leads', 'sales', 'quick', mk.quiet.leads >= 3 && {
    title: `${mk.quiet.leads} interested families have gone quiet`,
    why: `${mk.quiet.leads} leads said “Interested” but nobody has called them for 7 days or more. Interested leads join at about ${mk.pipeline.conversion}%.`,
    steps: ['Call or WhatsApp each one this week, oldest first.', 'Offer a demo slot in the same message.'],
    impact: mk.quiet.worth, impact_note: `about ${Math.max(1, Math.round(mk.quiet.leads * conv))} new students`,
    action: { label: 'Open interested leads', href: '#/calls?tab=interested' }, metric: 'quiet_leads' });
  add('speed', 'sales', 'quick', mk.speed.leads_called >= 5 && mk.speed.within_24h_pct != null && mk.speed.within_24h_pct < 80 && {
    title: 'Call new leads the same day',
    why: `Only ${rate(mk.speed.within_24h_pct)} of new leads got their first call within 24 hours (half waited over ${mk.speed.median_hours} hours). A lead called within the hour is far more likely to join; the interest fades by the next day.`,
    steps: ['Rule for Sales: every new lead gets its first call the same day.', 'Check Calls first thing every morning and after lunch.'],
    impact: Math.round(mk.speed.leads_called * Math.max(0, 0.8 - mk.speed.within_24h_pct / 100) * conv * 0.5 * fee), impact_note: 'if more leads are reached while keen',
    action: { label: 'Open Calls', href: '#/calls' }, metric: 'within_24h' });
  add('not_called', 'sales', 'quick', mk.speed.not_called >= 5 && {
    title: `${mk.speed.not_called} new leads have not been called at all`,
    why: `They came in this month and have no call yet. Every day without a call lowers the chance they join.`,
    steps: ['Share them out between the Sales team today.', 'Use WhatsApp first if calls go unanswered.'],
    impact: Math.round(mk.speed.not_called * conv * fee * 0.5), impact_note: 'if they convert like the rest',
    action: { label: 'Open all leads', href: '#/calls?tab=all' }, metric: 'within_24h' });
  add('reach', 'sales', 'quick', mk.reach.not_available_pct != null && mk.reach.not_available_pct > 40 && {
    title: 'Too many calls go unanswered',
    why: `${rate(mk.reach.not_available_pct)} of calls this month were “Not Available”. Families abroad are often at work or the time zone is wrong.`,
    steps: ['Send a WhatsApp first: “Is now a good time to talk about Malayalam classes?”', 'Call Gulf families after 7 PM their time and US/UK families at weekends.'],
    impact: null, impact_note: 'more families reached', action: { label: 'Open Reconnect', href: '#/calls?tab=reconnect' }, metric: 'not_available' });
  add('price', 'sales', 'project', mk.price_issue_pct != null && mk.price_issue_pct >= 20 && {
    title: 'Price is stopping families',
    why: `${rate(mk.price_issue_pct)} of interested leads said “Price issue”.`,
    steps: ['Show the per-class price next to local tutors (abroad, ₹400 is about $5 a class).', 'Offer 3:1 group classes or instalments instead of a discount.', 'Use one script for everyone in Sales.'],
    impact: null, impact_note: 'fewer families lost on price', metric: 'price_issue' });
  const noShow = (mk.lost.find(l => l.label.startsWith('Demo booked')) || {}).n || 0;
  add('no_shows', 'sales', 'quick', noShow >= 3 && {
    title: `${noShow} families booked a demo and didn’t come`,
    why: 'A missed demo usually means a lost family. Most no-shows are simply forgotten.',
    steps: ['WhatsApp a reminder the day before and one hour before.', 'Ask them to reply “OK” to confirm.', 'Call no-shows the same day with a new slot.'],
    impact: Math.round(noShow * 0.4 * conv * 2 * fee), impact_note: 'if 4 in 10 are rescued', action: { label: 'Open Student Onboarding', href: '#/pretests' }, metric: 'no_shows' });
  add('demo_close', 'sales', 'project', o.keep.demos >= 5 && o.keep.demo_to_admission != null && o.keep.demo_to_admission < 40 && {
    title: 'Turn more demos into admissions',
    why: `Only ${rate(o.keep.demo_to_admission)} of demos this month became students.`,
    steps: ['Call the family the same day as the demo, while it is fresh.', 'Bring the slot and the fee to that call: book on the spot.', 'Ask the teacher for one line on what the child did well, and use it.'],
    impact: Math.round(o.keep.demos * 0.1 * fee), impact_note: '10 points better conversion', metric: 'demo_to_admission' });
  const dts = mk.demo_teachers.filter(t => t.demos >= 4);
  if (dts.length >= 2) {
    const best = dts.reduce((a, b) => (b.rate > a.rate ? b : a)); const worst = dts.reduce((a, b) => (b.rate < a.rate ? b : a));
    add('demo_teacher', 'business', 'project', best.rate - worst.rate >= 20 && {
      title: `Give more demos to ${best.name}`,
      why: `Demos with ${best.name} became students ${best.rate}% of the time; ${worst.name} ${worst.rate}% (last 90 days).`,
      steps: [`Book demos with ${best.name} first when free.`, `Let ${worst.name} sit in on two of ${best.name}’s demos.`],
      impact: Math.round(worst.demos * ((best.rate - worst.rate) / 100) * 0.5 * fee / 3), impact_note: 'a month, roughly', action: { label: 'Open Teachers', href: '#/teachers' }, metric: 'demo_to_admission' });
  }
  for (const r of mk.reps.filter(r => r.pay > 0 && r.return_per_rupee != null && r.return_per_rupee < 2)) {
    add(`rep_${r.id}`, 'sales', 'project', {
      title: `${r.name}: fees brought in are low for the pay`,
      why: `Fees this month from ${r.name}’s students are ${inr(r.fees)} against pay of ${inr(r.pay)} (₹${r.return_per_rupee} in for each ₹1 paid). Demo → admission ${rate(r.demo_to_admission)}.`,
      steps: ['Sit in on a few of their calls and demos together.', 'Agree two numbers to improve this month: same-day calls and demo → admission.'],
      impact: null, impact_note: 'better return on sales pay', action: { label: 'Open Summary & targets', href: '#/calls?tab=summary' }, metric: 'new_students' });
  }
  add('few_leads', 'marketing', 'project', mk.funnel[0].n < 40 && {
    title: 'Not enough new leads',
    why: `${mk.funnel[0].n} leads came in this month. Even with good conversion that limits growth.`,
    steps: ['Run a free group demo with a Malayali association (UAE, US or UK) every 2 weeks.', 'Post two student videos a week on Instagram and YouTube.', 'Put a “free demo” card with a QR code in every Nalla Malayalam book.'],
    impact: Math.round(20 * conv * fee), impact_note: 'for 20 more leads a month', action: { label: 'Plan an event', href: '#/settings?tab=offers' }, metric: 'leads' });
  add('cac_high', 'money', 'project', o.acquire.cac && o.acquire.ltv && o.acquire.ltv_cac < 3 && {
    title: 'Getting a student costs too much for what they pay',
    why: `A new student costs ${inr(o.acquire.cac)} in ads and sales pay; a family pays ${inr(o.acquire.ltv)} on average over all courses (${o.acquire.ltv_cac}×). Healthy is 3× or more.`,
    steps: ['Spend more effort on renewals and referrals, which cost almost nothing.', 'Cut ads that bring leads who don’t join.', 'Raise lifetime value with 6-month plans and the next level.'],
    impact: null, impact_note: 'healthier growth', metric: 'ltv_cac' });
  const topC = mk.countries.filter(c => c.students >= 3).sort((a, b) => b.per_student_month - a.per_student_month)[0];
  add('best_market', 'marketing', 'project', topC && mk.countries.length > 1 && {
    title: `Aim ads at ${topC.country}`,
    why: `Families in ${topC.country} pay about ${inr(topC.per_student_month)} a month per student, the most of any country (${topC.students} students now).`,
    steps: [`Point the next ad budget at Malayalam-speaking parents in ${topC.country}.`, `Ask ${topC.country} families for referrals and a local group demo.`],
    impact: null, impact_note: 'more income per ad rupee', metric: 'cost_per_student' });
  const season = calendar(o.today).find(s => s.now);
  add(`season_${season ? season.day : ''}`, 'marketing', 'project', season && {
    title: `Plan the ${season.label} campaign now`,
    why: `${season.label} is on ${season.day.slice(8)} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(season.day.slice(5, 7)) - 1]}. Campaigns work best when they start about 4 weeks before.`,
    steps: [season.what, 'Add the event or offer in Offers & events with “Share with well-wishers”.'],
    impact: null, impact_note: 'seasonal push', action: { label: 'Open Offers & events', href: '#/settings?tab=offers' }, metric: 'leads' });
  add('testimonials', 'marketing', 'quick', x.testimonial_ready >= 2 && {
    title: `${x.testimonial_ready} happy families are ready for a testimonial`,
    why: 'They are labelled “Testimonial” in Well-wishers. A real parent or child on video is the strongest ad you can run.',
    steps: ['Ask each for a 30-second video or a quote this week.', 'Post one a week; use the best in ads.'],
    impact: null, impact_note: 'trust for new families', action: { label: 'Open Well-wishers', href: '#/well-wishers?f=testimonial' }, metric: 'leads' });
  add('referrals', 'marketing', 'quick', x.refer_ready >= 2 && {
    title: `Ask ${x.refer_ready} families for referrals`,
    why: 'These well-wishers are labelled “Refers friends”. Referred families join more often and cost nothing to find.',
    steps: ['Offer a free month or a book set for each family they bring.', 'Ask right after a good post-test or a festival event.'],
    impact: Math.round(x.refer_ready * 0.3 * fee), impact_note: 'if 3 in 10 bring one family', action: { label: 'Open Well-wishers', href: '#/well-wishers?f=refer' }, metric: 'new_students' });

  // ---------- Business ----------
  add('renewals', 'business', 'project', o.keep.ended >= 3 && o.keep.renewal_rate != null && o.keep.renewal_rate < 70 && {
    title: 'Ask for renewals 3 weeks before the course ends',
    why: `Only ${rate(o.keep.renewal_rate)} of courses that ended recently renewed. A renewal costs almost nothing to win.`,
    steps: ['Book the post-test around class 22 of 25.', 'Share the report card, then the next level’s plan and fee.', 'Offer the 5% full-payment discount for renewing early.'],
    impact: Math.round(o.keep.ended * 0.15 * fee), impact_note: '15 points better renewal', action: { label: 'Open finishing soon', href: '#/students?status=finishing' }, metric: 'renewal_rate' });
  add('finishing', 'business', 'quick', x.finishing >= 3 && {
    title: `${x.finishing} courses end soon with no renewal yet`,
    why: 'They have 3 or fewer classes left and nothing set up for the next course.',
    steps: ['Talk to each family this week.', 'Use Renew on the student page to set up the next course before this one ends.'],
    impact: Math.round(x.finishing * 0.6 * fee), impact_note: 'if 6 in 10 renew', action: { label: 'Open finishing soon', href: '#/students?status=finishing' }, metric: 'renewal_rate' });
  add('at_risk', 'business', 'quick', o.keep.at_risk >= 3 && {
    title: `${o.keep.at_risk} students are at risk of leaving`,
    why: 'Each has 2 or more warning signs (missed classes, low ratings, late fees, a flag).',
    steps: ['Call each family this week: listen first.', 'Fix what can be fixed: time, teacher, pace.'],
    impact: Math.round(o.keep.at_risk * 0.3 * (o.per_student ? o.per_student.income : 0) * 6), impact_note: 'keeping 3 in 10 for 6 months', action: { label: 'Open students at risk', href: '#/students?status=risk' }, metric: 'at_risk' });
  add('leavers', 'business', 'quick', o.students.left >= 2 && {
    title: `${o.students.left} students left this month`,
    why: 'Knowing why families leave is the cheapest way to stop the next ones.',
    steps: ['Make a short exit call to each family.', 'Note the reason; look for a pattern (time, teacher, price).'],
    impact: null, impact_note: 'fewer leavers', metric: 'at_risk' });
  const tShare = METRICS.teacher_share.get(o);
  add('teacher_share', 'money', 'project', tShare != null && tShare > 55 && {
    title: 'Teacher pay takes too much of the fees',
    why: `Teacher pay is ${tShare}% of the fees ${o.basis === 'received' ? 'received' : 'earned'} this month. Most healthy tutoring businesses keep it under 50%.`,
    steps: ['Fill regular teachers’ paid hours before giving classes to freelance teachers.', 'Offer more 3:1 groups (one teacher, three fees).', 'Review fees for new admissions.'],
    impact: Math.round(o.money.income * ((tShare - 50) / 100)), impact_note: 'getting to 50%', metric: 'teacher_share' });
  for (const t of x.idle_regular) {
    add(`idle_${t.id}`, 'money', 'quick', {
      title: `${t.name} (regular) has free paid hours`,
      why: `${t.name} is on a salary of ${inr(t.salary)} but taught ${t.classes} classes this month, while freelance teachers were paid per class.`,
      steps: [`Give ${t.name} the next new students and demos.`, 'Move some freelance classes to regular teachers where the time suits the family.'],
      impact: Math.round(Math.min(t.salary, (60 - t.classes) * 100)), impact_note: 'freelance pay saved', action: { label: 'Open Teachers', href: '#/teachers' }, metric: 'teacher_share' });
  }
  add('groups', 'business', 'project', x.group_share != null && x.group_share < 15 && x.classes >= 30 && {
    title: 'Offer more 3:1 group classes',
    why: `Only ${x.group_share}% of classes this month were groups. A group pays three fees for one teacher’s time.`,
    steps: ['Suggest groups to price-sensitive families.', 'Use Free class times → suggested groups to match children of the same level.'],
    impact: null, impact_note: 'better margin per teacher hour', action: { label: 'Open Free class times', href: '#/slots' }, metric: 'margin' });

  // ---------- Money ----------
  add('overdue', 'money', 'quick', o.classes.overdue > 0 && {
    title: `Collect ${inr(o.classes.overdue)} overdue`,
    why: `${o.classes.overdue_count} fees are overdue (oldest since ${o.classes.oldest_overdue}).${x.never_reminded ? ` ${x.never_reminded} of them have never had a reminder.` : ''}`,
    steps: ['Send the WhatsApp reminders today.', 'Call the oldest ones; note the promise date in Follow-up.'],
    impact: o.classes.overdue, impact_note: 'cash, one time', action: { label: 'Open overdue fees', href: '#/payments?status=Overdue' }, metric: 'overdue' });
  add('pay_online', 'money', 'quick', x.rzp_ready && !x.live && {
    title: 'Switch on online payments',
    why: 'Razorpay is set up but online payments are off, so families can’t tap Pay now and links aren’t made automatically.',
    steps: ['Settings → Payments & receipts → Go live.', 'From then, every fee due within 3 days gets a link and Pay now in the family app.'],
    impact: null, impact_note: 'fees paid sooner', action: { label: 'Open Payments & receipts', href: '#/settings?tab=payments' }, metric: 'overdue' });
  add('prepaid', 'money', 'project', x.instalment_share != null && x.instalment_share >= 50 && {
    title: 'Sell 3- and 6-month prepaid plans',
    why: `${x.instalment_share}% of new admissions in the last 3 months pay in 3 or more instalments. Prepaid families bring cash sooner and stay longer.`,
    steps: ['Offer 3 months at 5% off and 6 months at 8% off.', 'Put it in the renewal message and on the brochure.'],
    impact: null, impact_note: 'cash sooner, longer stays', metric: 'renewal_rate' });
  const pi = o.prev && o.prev.income; const pc = o.prev && o.prev.costs;
  add('costs_growing', 'money', 'project', pi > 0 && pc > 0 && (o.money.costs - pc) / pc - (o.money.income - pi) / pi > 0.05 && {
    title: 'Costs are growing faster than income',
    why: `Costs ${o.money.costs >= pc ? 'rose' : 'fell'} ${Math.round(((o.money.costs - pc) / pc) * 100)}% from last month; income ${Math.round(((o.money.income - pi) / pi) * 100)}%.`,
    steps: ['Look at the biggest cost lines in Overview.', 'Check ads that brought no students, and unused paid hours.'],
    impact: null, impact_note: 'protect the margin', metric: 'margin' });
  add('loss', 'money', 'project', o.money.income > 0 && o.money.profit < 0 && {
    title: 'The month is running at a loss',
    why: `Costs ${inr(o.money.costs)} are above fees ${o.basis === 'received' ? 'received' : 'earned'} ${inr(o.money.income)}.`,
    steps: ['Collect overdue fees first.', 'Pause ads that are not bringing students.', 'Fill regular teachers’ hours before using freelance teachers.'],
    impact: -o.money.profit, impact_note: 'to break even', metric: 'margin' });
  add('enter_costs', 'money', 'quick', x.day >= 5 && o.money.lines.find(l => l.key === 'ads').amount === 0 && o.money.lines.find(l => l.key === 'other').amount === 0 && {
    title: 'Enter this month’s ads and other costs',
    why: 'No ads or other costs are entered yet, so profit and cost per student look better than they are.',
    steps: ['Add ad spend by channel and other costs in the Costs tab.', 'Mark monthly costs (software, phone) as “repeats”.'],
    impact: null, impact_note: 'true figures', action: { label: 'Open Costs', href: '#/business?tab=costs' } });
  add('sales_salary', 'money', 'quick', x.reps_no_salary > 0 && {
    title: `Enter salaries for ${x.reps_no_salary} sales ${x.reps_no_salary === 1 ? 'person' : 'people'}`,
    why: 'Their monthly salary is not in the app, so sales cost and cost per student are too low.',
    steps: ['Settings → Users → Edit → Monthly salary.'], impact: null, impact_note: 'true figures', action: { label: 'Open Users', href: '#/settings?tab=users' } });

  const order = { quick: 0, project: 1 };
  return out.sort((a, b) => (Number(b.impact) || 0) - (Number(a.impact) || 0) || order[a.effort] - order[b.effort]);
}

/** The Advisor for a month: suggestions (without dismissed ones) and the calendar. */
async function suggestions(db, o, mk) {
  const td = today();
  const ww = await db.all(`SELECT labels FROM well_wishers w JOIN students s ON s.id = w.student_id WHERE s.archived_at IS NULL`).catch(() => []);
  const fin = await db.get(`SELECT COUNT(*)::int n FROM enrollments x WHERE x.status = 'Active' AND x.total_classes - x.completed_classes <= 3
    AND NOT EXISTS (SELECT 1 FROM enrollments y WHERE y.renewal_of = x.id)`);
  const pay = o.money.teacher_pay;
  const idle = pay ? pay.teachers.filter(t => t.employment_type === 'Regular' && t.active && t.salary > 0 && t.classes_1to1 + t.sessions_3to1 < 60 && td.slice(8) >= '20')
    .map(t => ({ id: t.id, name: t.name, salary: t.salary, classes: t.classes_1to1 + t.sessions_3to1 })) : [];
  const fmt = await db.get(`SELECT COUNT(*)::int n, COUNT(*) FILTER (WHERE format <> '1:1')::int g FROM classes WHERE status = 'Completed' AND substr(scheduled_at,1,7) = ?`, [o.month]);
  const inst = await db.get(`SELECT COUNT(*)::int n, COUNT(*) FILTER (WHERE (SELECT COUNT(*) FROM payments p WHERE p.enrollment_id = e.id AND p.stage <> 'Extra') >= 3)::int many
    FROM enrollments e WHERE e.renewal_of IS NULL AND e.admission_date >= ?`, [addDays(td, -92)]);
  const never = await db.get(`SELECT COUNT(*)::int n FROM payments p WHERE p.status = 'Pending' AND p.date < ? AND NOT EXISTS (SELECT 1 FROM payment_followups f WHERE f.payment_id = p.id)`, [td]);
  const rzp = require('./razorpay');
  const x = {
    day: Number(td.slice(8, 10)),
    testimonial_ready: ww.filter(w => (',' + w.labels + ',').includes(',testimonial,')).length,
    refer_ready: ww.filter(w => (',' + w.labels + ',').includes(',refer,')).length,
    finishing: fin.n, idle_regular: idle, classes: fmt.n, group_share: fmt.n ? Math.round((fmt.g / fmt.n) * 100) : null,
    instalment_share: inst.n >= 5 ? Math.round((inst.many / inst.n) * 100) : null, never_reminded: never.n,
    rzp_ready: rzp.configured() && rzp.mode() === 'live', live: (await require('./billing').liveState(db)).live,
    reps_no_salary: (await db.get(`SELECT COUNT(*)::int n FROM users WHERE role = 'sales' AND active = 1 AND monthly_salary IS NULL`)).n,
  };
  const all = rules(o, mk, x);
  const dis = await db.all(`SELECT d.*, u.name AS by_name FROM advisor_dismissals d LEFT JOIN users u ON u.id = d.by_user`);
  const off = new Map(dis.filter(d => d.until >= td).map(d => [d.rule_key, d]));
  const planned = new Set((await db.all(`SELECT rule_key FROM advisor_plans WHERE status IN ('To do', 'In progress') AND rule_key IS NOT NULL`)).map(r => r.rule_key));
  const shown = all.filter(s => !off.has(s.key)).map(s => ({ ...s, planned: planned.has(s.key), metric_now: s.metric ? METRICS[s.metric].get(o, mk) : null, metric_label: s.metric ? METRICS[s.metric].label : null }));
  return {
    suggestions: shown, dismissed: all.filter(s => off.has(s.key)).map(s => ({ key: s.key, title: s.title, until: off.get(s.key).until, reason: off.get(s.key).reason, by: off.get(s.key).by_name })),
    total_impact: shown.slice(0, 5).reduce((a, s) => a + (Number(s.impact) > 0 ? Number(s.impact) : 0), 0),
    calendar: calendar(td),
  };
}

module.exports = { rules, suggestions, calendar, METRICS, SEASONS };
