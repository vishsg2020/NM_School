// PT-03 Student Onboarding: shared bits for the onboarding list, the candidate page and the dashboard.
import { api, esc, html, raw, fmtDT, fmtDate, fmtTime, fmtStamp, copyText, toast, can, drawer, onSubmit, todayLocal, addDays, state } from './core.js';

export const PROCESS = { demo: 'Demo requested', direct: 'Direct admission', group: 'Group demo suggested' };
export const processPill = c => `<span class="tagp tagp-${c.onboarding}">${esc(PROCESS[c.onboarding] || c.onboarding)}</span>`;

/** The date that matters for the process, as words. */
export function dueText(c) {
  if (c.onboarding === 'direct') return c.target_at ? `First class ${c.target_at.length > 10 ? fmtDT(c.target_at) : fmtDate(c.target_at)}` : 'First class date not set';
  if (c.onboarding === 'group') return c.target_at ? `Inform by ${fmtDate(c.target_at)}` : 'Inform-by date not set';
  return c.pretest_at ? `Demo ${fmtDT(c.pretest_at)}` : 'Demo time not set';
}

export function leftText(min) {
  if (min === null || min === undefined) return '';
  if (min < 0) return `${fmtDur(-min)} overdue`;
  return `${fmtDur(min)} left`;
}
function fmtDur(m) {
  if (m < 60) return `${m} min`;
  if (m < 48 * 60) { const h = Math.floor(m / 60); const r = m % 60; return r ? `${h} h ${r} min` : `${h} h`; }
  return `${Math.round(m / 1440)} days`;
}

/** Needs attention: one main button for the stage, "Teacher contacted" (stops the no-action alarm) and Open. */
export function stepButtons(c, { open = true } = {}) {
  const mgr = can('manager'); const b = [];
  if (c.onboarding === 'direct') b.push(`<a class="btn small primary" href="#/candidate/${c.id}">Set up admission</a>`);
  else if (!c.pretest_at) b.push(`<button class="btn small primary" type="button" data-edit="${c.id}">Add the demo time</button>`);
  else if (!c.pretest_teacher_id) b.push(`<a class="btn small primary" href="#/candidate/${c.id}">Book the demo</a>`);
  if (mgr && !c.teacher_contacted_at) b.push(`<button class="btn small" type="button" data-step="teacher_contacted" data-id="${c.id}">✓ Teacher contacted</button>`);
  if (open) b.push(`<a class="btn small" href="#/candidate/${c.id}">Open</a>`);
  return b.join(' ');
}

/** What has been done so far, one line. */
export function doneLine(c) {
  const d = [];
  if (c.teacher_contacted_at) d.push(`✓ Teacher contacted ${fmtStamp(c.teacher_contacted_at)}${c.teacher_contacted_by_name ? ' (' + c.teacher_contacted_by_name + ')' : ''}`);
  if (c.arranged_at && c.arranged_by_name) d.push(`✓ ${c.onboarding === 'direct' ? 'First class arranged' : 'Demo arranged'} ${fmtStamp(c.arranged_at)} (${c.arranged_by_name})`);
  return d.map(esc).join(' · ');
}

/** One "Needs attention" card. */
export function attentionCard(c) {
  const u = c.urgency || { level: 'green' };
  return `<div class="urg urg-${u.level}" data-cand="${c.id}">
    <div class="urg-top"><span><b>${esc(c.student_name)}</b> · ${esc(c.lead_id)} · ${processPill(c)} · <b>${esc(dueText(c))}</b></span>
      <span class="urg-left">${esc([leftText(u.minutes_left), u.level === 'green' ? '' : u.reason].filter(Boolean).join(' · '))}</span></div>
    <div class="small muted">Added ${esc(fmtStamp(c.created_at))} by ${esc(c.sales_rep_name)}${c.alerted_at ? ' · Admin and Manager were alerted' : ''}${doneLine(c) ? ' · ' + doneLine(c) : ''}</div>
    <div class="urg-acts">${stepButtons(c)}</div></div>`;
}

/** Wires [data-step] buttons inside root. */
export function wireSteps(root, after) {
  root.addEventListener('click', async e => {
    const b = e.target.closest('[data-step]'); if (!b) return;
    b.disabled = true;
    try { await api('POST', `/api/candidates/${b.dataset.id}/step`, { step: b.dataset.step }); toast('Saved'); after && after(); }
    catch (err) { toast(err.message, 'error'); b.disabled = false; }
  });
}

/** WhatsApp group helpers: WhatsApp does not let apps create groups for normal accounts. */
export function welcomeMessage(c) {
  return `Welcome to Nalla Malayalam Language Academy! 🙏\nThis group is for ${c.student_name}'s Malayalam classes (${c.lead_id}). We will share class times, links and updates here.`;
}
export function whatsappPanel(c) {
  return `<section class="panel"><h2>WhatsApp group</h2>
    <form class="row wa-row" data-wa-form novalidate><label class="sr-only" for="wa-link-${c.id}">Group invite link</label>
      <input id="wa-link-${c.id}" name="link" type="url" maxlength="300" placeholder="Paste the group invite link: https://chat.whatsapp.com/…" value="${esc(c.whatsapp_link || '')}">
      <button class="btn small" type="submit">Save</button>${c.whatsapp_link ? `<a class="btn small primary" href="${esc(c.whatsapp_link)}" target="_blank" rel="noopener">Open group</a>` : ''}</form>
    <p class="err-text small" role="alert" data-wa-err></p>
    ${c.whatsapp_group_at ? `<p class="small muted">✓ Created${c.whatsapp_group_by_name ? ' by ' + esc(c.whatsapp_group_by_name) : ''} · ${esc(fmtStamp(c.whatsapp_group_at))}</p>` : ''}</section>`;
}
export function wireWhatsapp(root, c, reload) {
  const f = root.querySelector('[data-wa-form]'); if (!f) return;
  f.addEventListener('submit', async ev => {
    ev.preventDefault(); const err = root.querySelector('[data-wa-err]'); err.textContent = '';
    try { await api('PUT', `/api/candidates/${c.id}/whatsapp-link`, { link: f.link.value.trim() }); toast('Group link saved'); reload && reload(); }
    catch (e) { err.textContent = e.message; }
  });
}

// ---------- What happened next: outcome menus and the one small form behind them ----------
/** 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM' (IST) as words. */
export const whenText = at => (at ? (at.length > 10 ? fmtDT(at) : fmtDate(at)) : '');
/** Has an IST date-time passed? */
export const isPast = at => !!at && Date.parse(`${at.slice(0, 16)}:00+05:30`) <= Date.now();

/** "📞 Call again 8 Dec, 6:00 PM · Fees": the reminder the sales rep gets on that date. */
export function callAgainLine(c) {
  if (!c.call_again_at || c.status === 'Cancelled') return '';
  const due = c.call_again_at.slice(0, 10) <= todayLocal();
  const what = c.outcome === 'park' ? 'Parked · call again' : 'Call again';
  return `<span class="call-again${due ? ' due' : ''}">📞 ${what} ${esc(whenText(c.call_again_at))}${c.outcome_reason && c.outcome !== 'park' ? ' · ' + esc(c.outcome_reason) : ''}</span>`;
}

const ITEMS = {
  rebook: ['📅 Book the demo again', 'New date and time; the teacher is told'],
  call_again: ['📞 Call again on a date', 'A reminder for the sales rep on that date'],
  park: ['⏸ Park for later', 'Off the attention list; a reminder in 30 days'],
  not_interested: ['✖ Not interested', 'With a reason (Edit can reopen it)'],
  other: ['✎ Other', 'Write what happened'],
  skip: ['⏭ Skip the demo: go to admission', 'Family is ready; the first class is the evaluation'],
  fees: ['💬 Still deciding: fees', 'Call again on a date; offer instalments or the full-payment discount'],
  dates: ['💬 Still deciding: dates / time', 'Call again on a date'],
  changed: ['✖ Not interested (changed their mind)', 'With a reason'],
  want_direct: ['🎓 Wants classes: direct admission', 'The admission starts on the first class date; it is the evaluation'],
  want_demo: ['📅 Wants classes: book a 1:1 demo', 'Becomes a 1:1 demo; pick the date and time'],
};
const MENUS = {
  missed: ['rebook', 'call_again', 'park', 'not_interested', 'other', '-', 'skip'],
  before: ['call_again', 'park', 'not_interested', 'other', '-', 'skip'],
  notready: ['fees', 'dates', 'call_again', 'park', 'changed', 'other'],
  webinar: ['want_direct', 'want_demo', '-', 'call_again', 'park', 'not_interested'],
};
/** A menu button: "Demo didn't happen ▾", "Not ready yet ▾", "After the webinar ▾". */
export function outcomeMenu(kind, label, { primary = false, small = false } = {}) {
  return `<details class="omenu"><summary class="btn${primary ? ' primary' : ''}${small ? ' small' : ''}">${esc(label)} ▾</summary><div class="omenu-list" role="menu">
    ${MENUS[kind].map(k => (k === '-' ? '<hr>' : `<button type="button" role="menuitem" data-oc="${k}">${ITEMS[k][0]}<small>${esc(ITEMS[k][1])}</small></button>`)).join('')}</div></details>`;
}

const NOT_INTERESTED = ['Fees too high', "Timing doesn't suit", 'Joined another class', 'Child not interested', 'No reply after several calls'];
/** The one small form for every outcome. */
export function outcomeForm(c, item, after) {
  const first = String(c.student_name).split(' ')[0];
  const rep = c.sales_rep_name || 'The sales rep';
  const kind = { fees: 'call_again', dates: 'call_again', changed: 'not_interested', skip: 'to_direct', want_direct: 'to_direct', want_demo: 'to_demo' }[item] || item;
  const reason0 = { fees: 'Fees', dates: 'Dates / time' }[item] || '';
  const titles = { call_again: `Call again · ${first}`, park: `Park for later · ${first}`, not_interested: `Not interested · ${first}`, other: `What happened · ${first}`,
    rebook: `Book the demo again · ${first}`, to_direct: `Admission without a demo · ${first}`, to_demo: `Book a 1:1 demo · ${first}` };
  const dateTime = (dl, req, tl = 'Time (IST)', treq = false, d0 = '', t0 = '') => `<div class="grid2"><div class="field"><label for="oc-d">${dl}${req ? ' *' : ''}</label><input id="oc-d" name="date" type="date" min="${todayLocal()}" value="${d0}"></div>
    ${tl ? `<div class="field"><label for="oc-t">${tl}${treq ? ' *' : ''}</label><input id="oc-t" name="time" type="time" value="${t0}"></div>` : ''}</div>`;
  const note = (label = 'Note', req = false) => `<div class="field"><label for="oc-n">${label}${req ? ' *' : ''}</label><textarea id="oc-n" name="note" rows="2" maxlength="1000"></textarea></div>`;
  let body = '';
  if (kind === 'call_again') {
    body = `<div class="field"><span class="label">Why</span><div class="seg seg-wrap" role="radiogroup" aria-label="Why">${['Fees', 'Dates / time', 'Talking to family', 'Busy / not answering', 'Other'].map(x => `<label><input type="radio" name="reason" value="${esc(x)}" ${x === reason0 ? 'checked' : ''}><span>${esc(x)}</span></label>`).join('')}</div></div>
      ${dateTime('Call again on', true)}${note()}
      <p class="small muted">${esc(rep)} gets a reminder on that date. Until then ${esc(first)} shows "Call again" in the onboarding list and leaves Needs attention.</p>`;
  } else if (kind === 'park') {
    body = `${note('Why park (optional)')}<p class="small muted">Off the attention list. ${esc(rep)} gets a reminder on ${esc(fmtDate(addDays(todayLocal(), 30)))} (in 30 days).</p>`;
  } else if (kind === 'not_interested') {
    body = `<div class="field"><label for="oc-r">Reason *</label><input id="oc-r" name="reason" maxlength="120" list="oc-rs" autocomplete="off"><datalist id="oc-rs">${NOT_INTERESTED.map(x => `<option value="${esc(x)}">`).join('')}</datalist></div>
      ${note()}<p class="small muted">${esc(first)} is marked Cancelled with this reason. Edit → untick Cancelled to reopen.</p>`;
  } else if (kind === 'other') {
    body = `${note('What happened', true)}${dateTime('Call again on (optional)', false)}`;
  } else if (kind === 'rebook') {
    body = `${dateTime('New demo date', true, 'Time (IST)', true)}<p class="small muted">${c.teacher_name ? `${esc(c.teacher_name)} is told about the new time; the Meet link moves with it.` : 'The Manager books a teacher for the new time.'}</p>`;
  } else if (kind === 'to_direct') {
    body = `${dateTime('First class date', true, '')}<p class="small muted">No demo: the first class is the evaluation. Class days, time and type are set in the admission form.</p>`;
  } else if (kind === 'to_demo') {
    body = `${dateTime('Demo date', false, 'Time (IST)')}<p class="small muted">Leave the date empty if the time isn't agreed yet. The Manager books a teacher.</p>`;
  }
  drawer({
    title: titles[kind],
    body: `<form id="oc-form" novalidate>${body}</form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="oc-form">Save</button>',
    onMount: (d, close) => onSubmit(d.querySelector('#oc-form'), async v => {
      const need = (val, field, msg) => { if (!String(val || '').trim()) throw Object.assign(new Error(msg), { data: { field } }); };
      if (kind === 'call_again') need(v.date, 'Call again on *', 'Choose the date to call again');
      if (kind === 'not_interested') need(v.reason, 'Reason *', 'Give a reason');
      if (kind === 'other') need(v.note, 'What happened *', 'Write what happened');
      if (kind === 'rebook') { need(v.date, 'New demo date *', 'Choose the new demo date'); need(v.time, 'Time (IST) *', 'Choose the time'); }
      if (kind === 'to_direct') need(v.date, 'First class date *', 'Choose the first class date');
      const r = await api('POST', `/api/candidates/${c.id}/outcome`, { kind, date: v.date || '', time: v.time || '', reason: v.reason || '', note: v.note || '' });
      close();
      const said = { call_again: `Reminder set for ${whenText(r.call_again_at)}`, park: `Parked until ${whenText(r.call_again_at)}`, not_interested: 'Marked not interested',
        other: 'Saved', rebook: `Demo moved to ${whenText(r.pretest_at)}`, to_direct: 'Now a Direct admission', to_demo: 'Now a 1:1 demo' };
      toast(said[kind]); if (r.meet_error) toast(r.meet_error, 'error');
      window.dispatchEvent(new Event('nm:changed')); after && after(r);
    }),
  });
}
/** Wires [data-oc] menu items inside root for candidate c (or a row found by its data-oc-id). */
export function wireOutcomes(root, find, after) {
  root.addEventListener('click', e => {
    const b = e.target.closest('[data-oc]'); if (!b) return;
    const menu = b.closest('details'); if (menu) menu.open = false;
    const c = find(b); if (c) outcomeForm(c, b.dataset.oc, after);
  });
  // Keep the open menu on the screen: it opens to the left of its button, or to the right when there is no room.
  root.addEventListener('toggle', e => {
    const m = e.target; if (!m.matches || !m.matches('details.omenu') || !m.open) return;
    const list = m.querySelector('.omenu-list'); list.classList.remove('left');
    if (list.getBoundingClientRect().left < 8) list.classList.add('left');
  }, true);
  // One open menu at a time; a click elsewhere closes it.
  document.addEventListener('click', e => { root.querySelectorAll('details.omenu[open]').forEach(m => { if (!m.contains(e.target)) m.open = false; }); });
}

/** Text for "Send reminder to family" (WhatsApp). */
export function reminderMessage(c) {
  return `Hello${c.parent_name ? ' ' + c.parent_name.split(' ')[0] : ''}! A reminder from Nalla Malayalam Language Academy: ${c.student_name}'s Malayalam demo class is on ${fmtDT(c.pretest_at)} IST${c.teacher_name ? ' with ' + c.teacher_name : ''}.${c.meet_link ? `\nJoin on Google Meet: ${c.meet_link}` : ''}\nSee you there! 🙏`;
}
export const waHref = (c, text) => `https://wa.me/${String(c.phone || '').replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;
