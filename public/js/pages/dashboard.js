import { get, api, esc, inr, fmtDT, fmtDate, fmtTime, fmtMonth, pill, state, table, html, raw, options, opt, teacherOptions, parseHash, setQuery, qs, addDays, stateBox, access, isAdmin, drawer, onSubmit, toast, todayLocal, copyText } from '../core.js';
import { columnChart, barList } from '../charts.js';
import { callForm } from './calls.js';
import { MONTHS } from '../shared.js';
import { mountMyAwards } from './awards.js';
import { mountTargetCard } from './my-target.js';

const metric = (label, value, href, tone = '') =>
  `<a class="metric ${tone}" href="${href}"><span class="metric-label">${esc(label)}</span><span class="metric-value">${esc(value)}</span></a>`;
const group = (title, items) => `<section class="metric-group" aria-label="${esc(title)}"><h2>${esc(title)}</h2>${items.join('')}</section>`;

function pretestTable(rows, showTeacher = true) {
  return table([
    { label: 'Lead', cell: r => esc(r.lead_id) },
    { label: 'Student', cell: r => `<a href="#/candidate/${r.id}">${esc(r.student_name)}</a>` },
    { label: 'Pre-test', cell: r => r.pretest_at ? esc(fmtDT(r.pretest_at)) : '<span class="muted">Not set</span>' },
    { label: 'Time', cell: r => pill(r.time_confirmation).__raw },
    ...(showTeacher ? [{ label: 'Teacher', cell: r => r.teacher_name ? esc(r.teacher_name) : pill('Unassigned', 'amber').__raw }] : []),
  ], rows, { empty: 'No upcoming pre-tests' });
}

export async function render(page) {
  await renderRole(page);
  const h = page.querySelector('.page-head');
  if (h) { const el = document.createElement('div'); el.id = 'my-awards'; h.after(el); mountMyAwards(el); }
}

async function renderRole(page) {
  const d = await get('/api/dashboard');
  const m = d.metrics;
  const today = d.today;
  // Student journey (how a family becomes a student): on every role's Dashboard; Sales have it in their button row.
  const JOURNEY = '<a class="btn" href="#/journey" data-track="Student journey">🧭 Student journey</a>';
  const head = (sub, withJourney = true) => `<div class="page-head"><div><h1>Good to see you, ${esc(state.me.name.split(' ')[0])}</h1><div class="sub">${esc(sub)}</div></div>${withJourney ? `<div class="actions">${JOURNEY}</div>` : ''}</div>`;

  if (d.role === 'manager') {
    page.innerHTML = head(`${fmtDate(today)} · figures for ${fmtMonth(d.month)} where marked`) + `
      <div class="metric-groups">
        ${group('Pre-tests', [
          metric('Scheduled', m.scheduled_pretests, '#/pretests?status=Scheduled'),
          metric('Time required', m.time_required_pretests, '#/pretests?status=Time%20Required', m.time_required_pretests ? 'attention' : ''),
          metric('No teacher assigned', m.unassigned_pretests, '#/pretests?teacher=unassigned', m.unassigned_pretests ? 'attention' : ''),
          metric('Calls to make now (all reps)', m.calls_due ?? 0, '#/calls?tab=later&due=1', m.calls_due ? 'attention' : ''),
          metric('Results to review', m.unreviewed_results, '#/pretests?review=pending'),
          metric('Follow-ups due', m.followups_due, '#/pretests?followup=due', m.followups_due ? 'attention' : ''),
        ])}
        ${group('Admissions & students', [
          metric('Total students', m.total_students, '#/students?status=all'),
          metric('Active enrollments', m.active_enrollments, '#/students?status=active'),
          metric('New admissions this month', m.new_admissions_month, `#/students?status=all&admitted=${d.month}`),
          metric('Confirmed, awaiting setup', m.awaiting_setup, '#/admissions', m.awaiting_setup ? 'attention' : ''),
          metric('Finishing soon, not renewed', m.finishing_soon, '#/students?status=finishing', m.finishing_soon ? 'attention' : ''),
          metric('Renewals this month', m.renewals_month, `#/students?status=renewed&renewed=${d.month}`),
        ])}
        ${group('Fees', [
          metric('Collected this month', inr(m.fees_collected_month), `#/payments?status=Paid&date_from=${d.month}-01`),
          metric('Pending fees', inr(m.pending_fees), '#/payments?status=Pending'),
          metric('Students with pending payments', m.students_pending_payments, '#/payments?status=Pending'),
          metric('Overdue students', m.overdue_students, '#/payments?status=Overdue', m.overdue_students ? 'alert' : ''),
          metric(`Fees to chase (${m.fees_to_chase})`, inr(m.fees_to_chase_amount), '#/payments?status=chase', m.fees_to_chase ? 'attention' : ''),
        ])}
        ${group('Classes', [
          metric('Classes today', m.classes_today, `#/classes?date=${today}`),
          metric('Past classes not yet updated', m.classes_needing_update, '#/classes?status=needs_update', m.classes_needing_update ? 'attention' : ''),
        ])}
      </div>
      <section class="panel royalty top-gap" id="royalty"></section>
      <div id="trends"></div>
      <section class="panel top-gap"><h2>Upcoming pre-tests</h2>${pretestTable(d.upcoming_pretests)}</section>`;
    await Promise.all([renderRoyalty(page.querySelector('#royalty')), renderTrends(page.querySelector('#trends'), today)]);
    return;
  }

  if (d.role === 'sales') {
    // Calls: what to call now, and this month's target (worked out on the server for this rep only).
    const [lc, cs] = await Promise.all([get('/api/leads?tab=later&due=1').catch(() => null), get('/api/calls/summary').catch(() => null)]);
    const me = cs?.reps?.[0];
    page.innerHTML = head(fmtDate(today), false) + `
      <div class="page-head"><div class="actions"><button class="btn primary" type="button" id="dash-call">Log a call</button><a class="btn" href="#/pretests?new=1">Add candidate</a>${JOURNEY}</div></div>
      <div class="metric-groups">
        ${lc ? group('My calls', [
          metric('Call back now', lc.counts.later_due, '#/calls?tab=later&due=1', lc.counts.later_due ? 'attention' : ''),
          metric('Reconnect', lc.counts.reconnect, '#/calls?tab=reconnect'),
          metric('Interested, open', lc.counts.interested, '#/calls?tab=interested'),
          ...(me ? [metric(`Calls in ${fmtMonth(d.month)}`, me.calls, '#/calls?tab=all')] : []),
          ...(me && me.target_count != null ? [metric(`Target: ${me.admissions} of ${me.target_count} admissions`, me.target_status, '#/calls?tab=all', me.target_status === 'On track' ? '' : 'attention')] : []),
        ]) : ''}
        ${group('My leads', [
          metric('Candidates I own', m.my_candidates, `#/pretests?sales_rep=${state.me.id}`),
          metric(`Added in ${fmtMonth(d.month)}`, m.my_added_month, `#/pretests?sales_rep=${state.me.id}`),
          metric(`My admissions in ${fmtMonth(d.month)}`, m.my_admissions_month, `#/pretests?sales_rep=${state.me.id}&result=Confirmed`),
          metric('My follow-ups due', m.my_followups_due, `#/pretests?sales_rep=${state.me.id}&followup=due`, m.my_followups_due ? 'attention' : ''),
        ])}
        ${group('Pre-test queue', [
          metric('Scheduled', m.scheduled_pretests, '#/pretests?status=Scheduled'),
          metric('Time required', m.time_required_pretests, '#/pretests?status=Time%20Required', m.time_required_pretests ? 'attention' : ''),
          metric('Time not yet confirmed', m.not_confirmed, '#/pretests?confirmation=Not%20Confirmed', m.not_confirmed ? 'attention' : ''),
          metric('Follow-up', m.follow_up, '#/pretests?status=Follow-up'),
        ])}
      </div>
      <div id="dash-target"></div>
      <section class="panel"><h2>Upcoming pre-tests</h2>${pretestTable(d.upcoming_pretests)}</section>`;
    mountTargetCard(page.querySelector('#dash-target'));
    page.querySelector('#dash-call')?.addEventListener('click', () => callForm(null, () => render(page)));
    return;
  }

  // Teacher
  page.innerHTML = head(fmtDate(today)) + `
    <div class="metric-groups">
      ${group('My work', [
        metric('Classes today', m.classes_today, `#/classes?date=${today}`),
        metric('Past classes to update', m.classes_needing_update, '#/classes?status=needs_update', m.classes_needing_update ? 'attention' : ''),
        metric('Pre-tests awaiting my result', m.assigned_pretests, '#/pretests?result=none', m.assigned_pretests ? 'attention' : ''),
        metric('Active students', m.active_students, '#/students'),
        metric(`Classes completed in ${fmtMonth(d.month)}`, m.completed_month, `#/classes?status=Completed&date_from=${d.month}-01`),
        metric(`My parent rating in ${fmtMonth(d.month)}`, m.my_rating_month ? `★ ${m.my_rating_month} (${m.my_ratings_month})` : '—', '#/classes?status=Completed'),
      ])}
    </div>
    <div class="cols">
      <section class="panel"><h2>Today's classes</h2>
        ${table([
          { label: 'Time', cell: r => esc(fmtTime(r.scheduled_at.slice(11))) },
          { label: 'Student', cell: r => `<a href="#/class/${r.id}">${esc(r.student_name)}</a><span class="sub">${esc(r.course)} · ${esc(r.format)}</span>` },
          { label: 'Status', cell: r => pill(r.status).__raw },
        ], d.today_classes, { empty: 'No classes today' })}
      </section>
      <section class="panel"><h2>My pre-tests</h2>${pretestTable(d.upcoming_pretests, false)}</section>
    </div>`;
}

// ---------- Royalty: what is owed since the last payment, payments recorded, and the receiver's approval ----------
const ROY_METHODS = ['Bank Transfer', 'UPI', 'Cash', 'Cheque', 'Other'];
const waLink = (phone, text) => `https://wa.me/${String(phone || '').replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;
const span = (a, b) => (a === b ? fmtDate(a) : `${fmtDate(a)} – ${fmtDate(b)}`);
async function renderRoyalty(box) {
  let r;
  try { r = await get('/api/royalty/ledger'); } catch (err) { box.innerHTML = stateBox('error', 'Could not load royalty', err.message); return; }
  const edit = access('reports') === 'edit';
  const who = r.payee || 'the receiver';
  if (r.rate === null && !r.rows.length) {
    box.innerHTML = html`<h2>Royalty</h2><p class="muted">No royalty rate yet. ${raw(isAdmin() ? '<a href="#/settings">Set it in Settings → Royalty</a>.' : 'The Admin sets it in Settings → Royalty.')}</p>`;
    return;
  }
  const tile = (l, v, s2, cls = '') => `<div class="roy-tile ${cls}"><span class="l">${esc(l)}</span><span class="v">${esc(v)}</span><span class="s">${esc(s2)}</span></div>`;
  const statusPill = x => x.status === 'approved' ? pill(`Approved ${fmtDate(String(x.approved_at || '').slice(0, 10))}`, 'green').__raw
    : x.status === 'queried' ? `${pill('Queried', 'amber').__raw}<span class="sub">“${esc(x.query_note || '')}”</span>`
    : `${pill(x.link_expired ? 'Link expired' : `Waiting for ${who}`, x.link_expired ? 'red' : 'amber').__raw}`;
  box.innerHTML = html`<div class="row"><h2 style="margin:0">Royalty</h2><span class="muted">${r.rate !== null ? ` · ${r.rate}% of fees received` : ''}${r.payee ? ` · paid to ${r.payee}` : ''}</span><span class="spacer"></span>
      ${raw(edit && r.next_from ? '<button class="btn" type="button" id="roy-rec">Record a payment</button><button class="btn primary" type="button" id="roy-today">Mark paid till today</button>' : '')}</div>
    <div class="roy-tiles">
      ${raw(tile('Paid till', r.paid_till ? fmtDate(r.paid_till) : 'Nothing approved yet', r.paid_till ? `approved by ${who} ✓` : 'once a payment is approved'))}
      ${raw(r.owed ? tile(`Owed now · ${span(r.owed.from, r.owed.to)}`, inr(r.owed.royalty), `${r.owed.rate === 'mixed' ? 'month by month' : r.owed.rate + '%'} of ${inr(r.owed.fees_received)} received`, 'owe') : tile('Owed now', inr(0), 'recorded up to today'))}
      ${raw(tile(`Waiting for ${who}`, inr(r.waiting), r.queried ? `${r.queried} queried, answer below` : r.waiting ? 'sent for approval' : 'nothing waiting'))}
    </div>
    ${raw(!r.phone_set && edit ? `<p class="notice warn small">Add ${esc(who)}'s WhatsApp number in Settings → Royalty so the approval link can be sent to him${isAdmin() ? '' : ' (the Admin can do this)'}.</p>` : '')}
    ${raw(r.rows.length ? table([
      { label: 'Period', cell: x => esc(span(x.period_from, x.period_to)) },
      { label: 'Fees received', cls: 'num', cell: x => esc(inr(x.fees_received)) },
      { label: 'Royalty paid', cls: 'num', cell: x => `<b>${esc(inr(x.amount))}</b>${x.amount !== x.royalty ? `<span class="sub">worked out ${esc(inr(x.royalty))}</span>` : ''}` },
      { label: 'Paid on', cell: x => `${esc(fmtDate(x.paid_on))} · ${esc(x.method || '')}${x.reference ? `<span class="sub">ref ${esc(x.reference)}</span>` : ''}` },
      { label: r.payee || 'Receiver', cell: x => statusPill(x) + (x.answer ? `<span class="sub">Answer: ${esc(x.answer)}</span>` : '') },
      { label: '', cls: 'cell-actions', cell: x => !edit ? '' : x.status === 'queried' ? `<button class="btn small primary" type="button" data-roy-ans="${x.id}">Answer</button>`
        : x.status === 'waiting' ? `<button class="btn small" type="button" data-roy-link="${x.id}">${x.link_expired ? 'New link' : 'Send again'}</button>` : '' },
    ], r.rows) : '<p class="muted small">No royalty payments recorded yet.</p>')}
    <p class="small muted">Fees received = Paid fees by the date received. A payment is final once ${esc(who)} approves it.</p>`;
  const reload = () => renderRoyalty(box);
  const sendBox = (res, title) => drawer({
    title,
    body: html`<p>Send ${who} this message on WhatsApp. He types the last 4 digits of his number to approve. The link works for ${res.days} days.</p>
      <div class="msg-preview">${res.message}</div>`,
    foot: `<button class="btn" type="button" id="rs-copy">Copy message</button>${res.phone ? `<a class="btn primary" target="_blank" rel="noopener" href="${esc(waLink(res.phone, res.message))}">Open WhatsApp</a>` : ''}`,
    onMount: d => d.querySelector('#rs-copy').addEventListener('click', () => copyText(res.message, 'Message copied — paste it in WhatsApp')),
  });
  const record = async to => {
    let q;
    try { q = await get('/api/royalty/quote' + qs({ to })); } catch (e) { toast(e.message, 'error'); return; }
    drawer({
      title: `Royalty paid to ${who}`,
      body: html`<form id="roy-form" novalidate>
        <div class="field"><label for="rf-to">Paid till *</label><input id="rf-to" name="period_to" type="date" min="${q.from}" max="${todayLocal()}" value="${to}"></div>
        <div class="roy-calc" id="rf-calc"></div>
        <div class="grid3">
          <div class="field"><label for="rf-amt">Amount paid (₹) *</label><div class="money"><span aria-hidden="true">₹</span><input id="rf-amt" name="amount" type="number" min="0" step="1" inputmode="numeric" value="${q.royalty}"></div></div>
          <div class="field"><label for="rf-on">Paid on *</label><input id="rf-on" name="paid_on" type="date" max="${todayLocal()}" value="${todayLocal()}"></div>
          <div class="field"><label for="rf-how">How *</label><select id="rf-how" name="method">${raw(options(ROY_METHODS, 'Bank Transfer'))}</select></div>
        </div>
        <div class="field"><label for="rf-ref">Reference</label><input id="rf-ref" name="reference" maxlength="100" placeholder="UTR / UPI ID"></div>
        <p class="small muted">Saving makes a WhatsApp message with a link for ${who} to check and approve. Until he approves, it shows as "Waiting for ${who}".</p>
      </form>`,
      foot: `<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="roy-form">Save and send to ${esc(who)}</button>`,
      onMount: (d, close) => {
        const form = d.querySelector('#roy-form'); let amtTouched = false;
        const calc = x => { d.querySelector('#rf-calc').innerHTML = `Fees received <b>${esc(span(x.from, x.to))}</b>: ${esc(inr(x.fees_received))} (${x.payments} payment${x.payments === 1 ? '' : 's'})<br>Royalty at ${x.rate === 'mixed' ? 'each month\'s rate' : esc(String(x.rate)) + '%'} = <span class="big">${esc(inr(x.royalty))}</span>`; if (!amtTouched) form.amount.value = x.royalty; };
        calc(q);
        form.amount.addEventListener('input', () => { amtTouched = true; });
        form.period_to.addEventListener('change', async () => { try { calc(await get('/api/royalty/quote' + qs({ to: form.period_to.value }))); } catch (e) { toast(e.message, 'error'); } });
        onSubmit(form, async v => {
          const res = await api('POST', '/api/royalty/payments', v);
          close(); toast('Royalty payment saved'); reload(); sendBox(res, `Send to ${who} for approval`);
        });
      },
    });
  };
  box.querySelector('#roy-today')?.addEventListener('click', () => record(todayLocal()));
  box.querySelector('#roy-rec')?.addEventListener('click', () => record(r.owed ? r.owed.to : todayLocal()));
  box._roy = { r, who, sendBox, reload };
  if (box.dataset.wired) return;
  box.dataset.wired = '1';
  box.addEventListener('click', async ev => {
    const { r, who, sendBox, reload } = box._roy;
    const ln = ev.target.closest('[data-roy-link]'); const an = ev.target.closest('[data-roy-ans]');
    if (ln) { try { sendBox(await api('POST', `/api/royalty/payments/${ln.dataset.royLink}/link`, {}), `Send to ${who} again`); reload(); } catch (e) { toast(e.message, 'error'); } }
    if (an) {
      const x = r.rows.find(y => String(y.id) === an.dataset.royAns);
      drawer({
        title: `Answer ${who}`,
        body: html`<form id="ra-form" novalidate><p class="muted">${who} said: “${x.query_note || ''}”</p>
          <div class="field"><label for="ra-a">Your answer *</label><textarea id="ra-a" name="answer" rows="3" maxlength="1000" required></textarea></div>
          <div class="field"><label for="ra-amt">Amount paid (₹)</label><div class="money"><span aria-hidden="true">₹</span><input id="ra-amt" name="amount" type="number" min="0" value="${x.amount}"></div><div class="hint">Change it if more was paid since.</div></div></form>`,
        foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="ra-form">Save and send a new link</button>',
        onMount: (d, close) => onSubmit(d.querySelector('#ra-form'), async v => {
          if (!String(v.answer || '').trim()) throw new Error('Write your answer');
          const res = await api('POST', `/api/royalty/payments/${x.id}/answer`, v);
          close(); reload(); sendBox(res, `Send to ${who} again`);
        }),
      });
    }
  });
}

// ---------- Trends (Manager only; the API checks the role too) ----------
const RANGES = [['month', 'This month'], ['last_month', 'Last month'], ['3m', 'Last 3 months'], ['12m', 'Last 12 months'], ['all', 'All time'], ['custom', 'Custom dates']];
const DEFAULT_RANGE = '12m';
const monthStart = (date, back = 0) => { let [y, m] = date.split('-').map(Number); m -= back; while (m < 1) { m += 12; y--; } while (m > 12) { m -= 12; y++; } return `${y}-${String(m).padStart(2, '0')}-01`; };
const monthEnd = (date, back = 0) => addDays(monthStart(date, back - 1), -1);
/** Whole months, so "This month" matches the Payments page's This month (1st to last day). */
function rangeDates(range, today, f) {
  if (range === 'month') return [monthStart(today), monthEnd(today)];
  if (range === 'last_month') return [monthStart(today, 1), monthEnd(today, 1)];
  if (range === '3m') return [monthStart(today, 2), monthEnd(today)];
  if (range === '12m') return [monthStart(today, 11), monthEnd(today)];
  if (range === 'custom') return [f.date_from || '', f.date_to || ''];
  return ['', ''];
}
const plural = (n, one, many = one + 's') => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`;
const narrowMq = window.matchMedia('(max-width: 700px)');

async function renderTrends(box, today) {
  const q = parseHash().query; const range = RANGES.some(r => r[0] === q.range) ? q.range : DEFAULT_RANGE;
  box.innerHTML = html`<div class="trend-title"><h2>Trends</h2><span class="muted small">Worked out from the records each time. Click a bar or figure to open the matching list.</span></div>
    <form class="filters" id="t-filters" aria-label="Chart filters">
      <div class="field"><label for="t-range">Period</label><select id="t-range" name="range">${raw(options(RANGES, range))}</select></div>
      <div class="field ${range === 'custom' ? '' : 'hidden'}" data-custom><label for="t-from">From</label><input id="t-from" name="date_from" type="date" value="${q.date_from || ''}"></div>
      <div class="field ${range === 'custom' ? '' : 'hidden'}" data-custom><label for="t-to">To</label><input id="t-to" name="date_to" type="date" value="${q.date_to || ''}"></div>
      <div class="field"><label for="t-group">Show by</label><select id="t-group" name="group">${raw(options([['day', 'Day'], ['week', 'Week'], ['month', 'Month']], q.group || '', 'Automatic'))}</select></div>
      <div class="field"><label for="t-teacher">Teacher</label><select id="t-teacher" name="teacher">${raw(opt('', 'All teachers', q.teacher || '') + teacherOptions(q.teacher || '', { activeOnly: false, blank: null }))}</select></div>
      <div class="field"><label for="t-rep">Sales rep</label><select id="t-rep" name="sales_rep">${raw(options(state.reps.map(r => [r.id, r.name]), q.sales_rep || '', 'Everyone'))}</select></div>
      <div class="field"><label for="t-format">Format</label><select id="t-format" name="format">${raw(options([['1:1', '1:1'], ['3:1', '3:1'], ['10:1', '10:1']], q.format || '', 'All formats'))}</select></div>
    </form><div id="t-body" aria-live="polite">${raw(stateBox('loading'))}</div>`;
  const form = box.querySelector('#t-filters'); const body = box.querySelector('#t-body');
  let seq = 0; let last = null;

  const draw = () => {
    if (!last) return;
    const { t, f, from, to } = last; const tt = t.totals; const narrow = narrowMq.matches;
    const filt = { teacher: f.teacher, sales_rep: f.sales_rep, format: f.format };
    const span = { date_from: from, date_to: to };
    const link = (path, extra) => `#/${path}` + qs({ ...filt, ...extra });
    const pay = extra => link('payments', { status: 'Paid', ...span, ...extra });
    const studs = extra => link('students', { status: 'enrolled', admitted_from: from, admitted_to: to, ...extra });
    const classes = extra => link('classes', { view: 'list', status: 'Completed', ...span, ...extra });
    const day = d => fmtDate(d).slice(4); // without the weekday
    const rangeText = from || to ? `${from ? day(from) : 'start'} – ${to ? day(to) : 'today'}` : 'all time';

    // One bar per day / week / month; its link covers exactly that bucket, clipped to the period.
    const feeRow = r => {
      let label, sub = '', a, b;
      if (t.group === 'month') { const [y, m] = r.period.split('-').map(Number); label = MONTHS[m - 1]; sub = String(y); a = r.period + '-01'; b = monthEnd(a); }
      else if (t.group === 'week') { const [, m, dd] = r.period.split('-').map(Number); label = `${dd} ${MONTHS[m - 1]}`; a = r.period; b = addDays(r.period, 6); }
      else { const [, m, dd] = r.period.split('-').map(Number); label = String(dd); sub = MONTHS[m - 1]; a = b = r.period; }
      if (from && a < from) a = from; if (to && b > to) b = to;
      const when = t.group === 'week' ? `Week of ${label}` : `${label} ${sub}`;
      return { label, sub, value: r.amount, tip: `${when}: ${inr(r.amount)} · ${plural(r.payments, 'payment')}`, href: r.payments ? link('payments', { status: 'Paid', date_from: a, date_to: b }) : '' };
    };
    const admRow = r => { const [y, m] = r.period.split('-').map(Number); const a = r.period + '-01';
      return { label: MONTHS[m - 1], sub: narrow ? '' : String(y), value: r.admissions, tip: `${MONTHS[m - 1]} ${y}: ${plural(r.admissions, 'admission')}`,
        href: r.admissions ? studs({ admitted_from: from && a < from ? from : a, admitted_to: to && monthEnd(a) > to ? to : monthEnd(a) }) : '' }; };
    const unit = { day: 'day', week: 'week', month: 'month' }[t.group];
    const kpi = (l, v, s2, href, cls = '') => `<a class="kpi ${cls}" href="${esc(href)}"><span class="l">${esc(l)}</span><span class="v">${esc(v)}</span><span class="s">${esc(s2)}</span></a>`;
    const resultCls = { Confirmed: '', 'Follow-up': 'amber', 'Not Interested': 'grey' };

    body.innerHTML = `
      <div class="kpis">
        ${kpi('Fees collected', inr(tt.fees), `${plural(tt.fees_count, 'payment')} · ${rangeText}`, pay())}
        ${kpi('New admissions', tt.admissions.toLocaleString('en-IN'), `${tt.admissions_1to1} × 1:1 · ${tt.admissions_3to1} × 3:1`, studs())}
        ${kpi('Classes completed', tt.sessions.toLocaleString('en-IN'), tt.class_records > tt.sessions ? `sessions · ${tt.class_records} student records (3:1 counts once)` : 'sessions', classes())}
        ${kpi('Pending fees', inr(tt.pending), tt.overdue ? `all still open · ${inr(tt.overdue)} overdue` : 'all still open · none overdue', link('payments', { status: 'Pending' }), tt.overdue ? 'bad' : '')}
      </div>
      <section class="panel"><div class="trend-head"><h2>Fees collected by ${unit}</h2><span class="muted small">Paid payments by the date received.</span></div>
        ${tt.fees ? columnChart(t.fees.map(feeRow), { title: `Fees collected by ${unit}`, narrow }) : '<p class="state small">No fees collected in this period.</p>'}</section>
      <div class="chart-grid">
        <section class="panel"><h2>Admissions by month</h2>
          ${tt.admissions ? columnChart(t.admissions.map(admRow), { money: false, title: 'Admissions by month', narrow, half: true }) : '<p class="state small">No admissions in this period.</p>'}</section>
        <section class="panel"><h2>Fees collected by sales rep</h2>
          ${t.target_month ? `<p class="muted small">Dashed outline = the rep's fee target for ${esc(fmtMonth(t.target_month))} (set in Calls → Summary &amp; targets).</p>` : '<p class="muted small">Choose a single month (e.g. This month) to see each rep\'s fee target.</p>'}
          ${barList(t.byRep.map(r => ({ label: r.label, value: r.amount, target: r.fee_target || 0,
            note: r.fee_target ? `of ${inr(r.fee_target)} · ${Math.round(r.amount * 100 / r.fee_target)}%` : plural(r.payments, 'payment'),
            href: pay({ sales_rep: r.id }) })), { title: 'Fees collected by sales rep', narrow })}</section>
        <section class="panel"><h2>Classes completed by teacher</h2><p class="muted small">Sessions, credited to the teacher who took the class.</p>
          ${barList(t.byTeacher.map(r => ({ label: r.label, value: r.sessions, note: r.class_records > r.sessions ? `${r.class_records} student records` : '', href: classes({ teacher: r.id }) })), { money: false, title: 'Classes completed by teacher', narrow })}</section>
        <section class="panel"><h2>Pre-tests by result</h2><p class="muted small">By the day the result was entered.${t.format_ignored_for_pretests ? ' The format filter does not apply to pre-tests.' : ''}</p>
          ${t.totals.pretest_results ? barList(t.byResult.map(r => ({ label: r.label, value: r.n, cls: resultCls[r.label], href: r.n ? link('pretests', { result: r.label, result_from: from, result_to: to, format: '' }) : '' })), { money: false, title: 'Pre-tests by result', narrow }) : '<p class="state small">No results entered in this period.</p>'}</section>
        <section class="panel"><h2>Pending and overdue fees</h2><p class="muted small">Everything still unpaid, whatever the period.</p>
          ${tt.pending ? barList(t.open.map(o => ({ label: o.label, value: o.amount, note: plural(o.payments, 'payment'), cls: o.key === 'overdue' ? 'red' : 'amber',
            href: o.key === 'overdue' ? link('payments', { status: 'Overdue' }) : link('payments', { status: 'Pending', date_from: t.today }) })), { title: 'Pending and overdue fees', narrow }) : '<p class="state small">Nothing is pending.</p>'}</section>
      </div>`;
  };

  const load = async () => {
    const f = Object.fromEntries(new FormData(form)); const mine = ++seq;
    box.querySelectorAll('[data-custom]').forEach(el => el.classList.toggle('hidden', f.range !== 'custom'));
    const [from, to] = rangeDates(f.range, today, f);
    // Keep the choices in the address so Back and refresh keep them.
    setQuery({ ...f, range: f.range === DEFAULT_RANGE ? '' : f.range, date_from: f.range === 'custom' ? f.date_from : '', date_to: f.range === 'custom' ? f.date_to : '' });
    if (f.range === 'custom' && from && to && from > to) { body.innerHTML = '<div class="notice error">The From date is after the To date.</div>'; return; }
    let t;
    try { t = await get('/api/dashboard/trends' + qs({ date_from: from, date_to: to, group: f.group, teacher: f.teacher, sales_rep: f.sales_rep, format: f.format })); }
    catch (e) { if (mine === seq) body.innerHTML = `<div class="notice error">${esc(e.message)}</div>`; return; }
    if (mine !== seq) return; // a newer choice was made while this was loading
    last = { t, f, from, to }; draw();
  };
  form.addEventListener('change', load);
  form.addEventListener('submit', e => e.preventDefault());
  // Phone and desktop use different chart sizes; redraw when the width crosses the line.
  const onWidth = () => { if (box.isConnected) draw(); else narrowMq.removeEventListener('change', onWidth); };
  narrowMq.addEventListener('change', onWidth);
  await load();
}
