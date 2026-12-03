// Teachers' own pages: My hours (ask to add or remove a weekly time; the Manager approves) and Suggestions.
// And the Manager's Teacher suggestions (reply and set a status; the teacher sees it).
import { groupHours, daysText, span, hhmm } from '../hours-picker.js';
import { api, get, esc, pill, drawer, closeDrawer, onSubmit, toast, fmtTime, fmtStamp, options, stateBox } from '../core.js';

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const hrs = m => `${+(m / 60).toFixed(1)} h`;
const STATUS_TONE = { Waiting: 'amber', Approved: 'green', Declined: 'red', Withdrawn: '', New: 'amber', Seen: '', Planned: 'green', Done: 'green', 'Not now': '' };

export async function renderMyHours(page) {
  const d = await get('/api/my/hours');
  const waiting = d.requests.filter(r => r.status === 'Waiting');
  const regular = d.teacher.employment_type === 'Regular';
  // Days with the same times shown together ("Mon – Fri"); each time row covers all those days.
  const groups = groupHours(d.hours).map(g => ({ ...g, rows: g.times.map(([s, e]) => {
    const st = hhmm(s); const en = hhmm(e);
    const hs = d.hours.filter(h => g.days.includes(h.weekday) && h.start_time === st && h.end_time === en);
    return { s, e, ids: hs.map(h => h.id), booked: hs.filter(h => h.booked).map(h => h.weekday), asked: waiting.find(r => r.kind === 'remove' && r.start_time === st && r.days.some(x => g.days.includes(x))) };
  }) }));
  page.innerHTML = `<div class="page-head"><div><h1>My hours</h1><div class="sub">Your weekly teaching times (IST). Ask to add or remove a time; the Manager approves it.</div></div>
      <div class="actions"><button class="btn primary" type="button" id="mh-add">+ Ask to add a time</button></div></div>
    <section class="panel"><div class="mh-days">${groups.map((g, gi) => `<div class="mh-day">
      <div class="mh-dayhead"><b>${esc(daysText(g.days))}</b> <span class="small muted">${hrs(g.times.reduce((a, [s, e]) => a + e - s, 0))}${g.days.length > 1 ? ' a day' : ''}</span></div>
      ${g.rows.map((r, ri) => `<div class="mh-row"><span>${esc(span(r.s, r.e))} <span class="small muted">· ${r.booked.length ? `booked ${esc(daysText(r.booked))}` : 'free'}</span></span>
        ${r.asked ? pill('Removal asked · waiting', 'amber').__raw : r.booked.length ? '<span class="small muted">🔒 has classes</span>' : `<button class="btn small" type="button" data-rm="${gi}|${ri}">Ask to remove</button>`}</div>`).join('')}
    </div>`).join('') || '<p class="muted">No hours yet. Ask to add your teaching times.</p>'}</div>
    ${waiting.filter(r => r.kind === 'add').map(r => `<div class="mh-row"><span>${pill('Asked to add', 'amber').__raw} ${esc(r.label)}</span><button class="btn small" type="button" data-wd="${esc(r.batch)}">Withdraw</button></div>`).join('')}
    <p class="small muted">Remove shows only for times with no classes booked from today on. To free a booked time, talk to the Manager (the classes have to move first).${regular ? ` Regular teachers keep at least ${d.regular_min_hours} hours on each teaching day.` : ''}</p></section>
    ${d.requests.filter(r => r.status !== 'Waiting').length ? `<section class="panel"><h2>Recent answers</h2>${d.requests.filter(r => r.status !== 'Waiting').map(r => `<div class="mh-row"><span>${pill(r.status, STATUS_TONE[r.status]).__raw} ${r.kind === 'add' ? 'Add' : 'Remove'} ${esc(r.label)}${r.note ? ` <span class="small muted">· “${esc(r.note)}”</span>` : ''}</span></div>`).join('')}</section>` : ''}`;
  const again = () => renderMyHours(page);
  const teachDays = [...new Set(d.hours.map(h => h.weekday))];
  page.querySelector('#mh-add').addEventListener('click', () => {
    const times = []; for (let m = 5 * 60; m <= 23 * 60 + 30; m += 30) times.push(hhmm(m));
    drawer({ title: 'Ask to add a time',
      body: `<form id="mh-form" novalidate>
        <fieldset><legend>Days</legend><div class="chips" role="group" aria-label="Days">${ORDER.map(wd => `<label class="chip"><input type="checkbox" name="wd" value="${wd}" ${teachDays.includes(wd) ? 'checked' : ''}><span>${DAY[wd]}</span></label>`).join('')}</div></fieldset>
        <div class="grid2"><div class="field"><label for="mh-s">From</label><select id="mh-s" name="start_time">${options(times.map(x => [x, fmtTime(x)]), '07:00')}</select></div>
          <div class="field"><label for="mh-e">To</label><select id="mh-e" name="end_time">${options(times.map(x => [x, fmtTime(x)]), '08:00')}</select></div></div>
        <div class="field"><label for="mh-r">Reason (optional)</label><input id="mh-r" name="reason" maxlength="300"></div></form>`,
      foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="mh-form">Send</button>',
      onMount: dd => { const f = dd.querySelector('#mh-form'); onSubmit(f, async v => {
        const weekdays = [...f.querySelectorAll('[name=wd]:checked')].map(x => Number(x.value));
        await api('POST', '/api/my/hour-requests', { kind: 'add', weekdays, start_time: v.start_time, end_time: v.end_time, reason: v.reason }); closeDrawer(); toast('Sent to the Manager'); again();
      }); },
    });
  });
  page.querySelectorAll('[data-rm]').forEach(b => b.addEventListener('click', () => {
    const [gi, ri] = b.dataset.rm.split('|').map(Number); const g = groups[gi]; const r = g.rows[ri];
    drawer({ title: `Remove ${daysText(g.days)} ${span(r.s, r.e)}?`,
      body: `<form id="mh-form" novalidate><p>The Manager approves it; until then the time stays.</p><div class="field"><label for="mh-r">Reason (optional)</label><input id="mh-r" name="reason" maxlength="300"></div></form>`,
      foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="mh-form">Ask to remove</button>',
      onMount: dd => onSubmit(dd.querySelector('#mh-form'), async v => { await api('POST', '/api/my/hour-requests', { kind: 'remove', hour_ids: r.ids, reason: v.reason }); closeDrawer(); toast('Sent to the Manager'); again(); }),
    });
  }));
  page.querySelectorAll('[data-wd]').forEach(b => b.addEventListener('click', async () => { await api('DELETE', `/api/my/hour-requests/${encodeURIComponent(b.dataset.wd)}`); toast('Withdrawn'); again(); }));
}

const TOPICS = ['Classes & materials', 'Families', 'This app', 'Other'];
export async function renderSuggestions(page) {
  const list = await get('/api/my/suggestions');
  page.innerHTML = `<div class="page-head"><div><h1>Suggestions</h1><div class="sub">Ideas to make classes, materials or this app better. The Manager reads every one.</div></div></div>
    <section class="panel"><form id="sg-form" novalidate>
      <div class="field"><label for="sg-body">Your suggestion</label><textarea id="sg-body" name="body" rows="3" maxlength="1000" placeholder="What would help you or the children?"></textarea></div>
      <fieldset><legend>About</legend><div class="chips" role="radiogroup">${TOPICS.map((t, i) => `<label class="chip"><input type="radio" name="topic" value="${t}" ${i === 0 ? 'checked' : ''}><span>${esc(t)}</span></label>`).join('')}</div></fieldset>
      <label class="check"><input type="checkbox" name="anonymous"> Send without my name</label>
      <div class="row top-gap"><button class="btn primary" type="submit">Send suggestion</button></div></form></section>
    <section class="panel"><h2>My suggestions</h2>${list.length ? `<div class="sg-list">${list.map(s => `<div class="sg-item">${pill(s.status, STATUS_TONE[s.status]).__raw} <b>${esc(s.body)}</b>
      <div class="small muted">${esc(fmtStamp(s.created_at))} · ${esc(s.topic)}${s.anonymous ? ' · sent without your name' : ''}${s.source === 'registration' ? ' · from registration' : ''}</div>
      ${s.reply ? `<div class="sg-reply">Manager: “${esc(s.reply)}”</div>` : ''}</div>`).join('')}</div>` : '<p class="muted">None yet.</p>'}</section>`;
  const f = page.querySelector('#sg-form');
  onSubmit(f, async v => { await api('POST', '/api/my/suggestions', { body: v.body, topic: v.topic, anonymous: f.anonymous.checked }); toast('Thank you! Sent to the Manager'); renderSuggestions(page); });
}

export async function renderTeacherSuggestions(page, { query = {} } = {}) {
  const status = query.status || 'New';
  const d = await get(`/api/suggestions${status === 'All' ? '' : `?status=${encodeURIComponent(status)}`}`);
  const tabs = [...d.statuses, 'All'];
  page.innerHTML = `<div class="page-head"><div><h1>Teacher suggestions</h1><div class="sub">From registration and the teachers' Suggestions page. Set a status and reply; the teacher is told.</div></div></div>
    <div class="tabs" role="tablist">${tabs.map(s => `<a role="tab" class="tab ${s === status ? 'on' : ''}" aria-selected="${s === status}" href="#/teacher-suggestions?status=${encodeURIComponent(s)}">${esc(s)}${d.counts[s] ? ` (${d.counts[s]})` : ''}</a>`).join('')}</div>
    <section class="panel">${d.suggestions.length ? `<div class="sg-list">${d.suggestions.map(s => `<form class="sg-item" data-id="${s.id}">
      <b>${esc(s.body)}</b><div class="small muted">${s.teacher_name ? esc(s.teacher_name) : 'Without a name'} · ${esc(s.topic)}${s.source === 'registration' ? ' · from registration' : ''} · ${esc(fmtStamp(s.created_at))}</div>
      <div class="sg-act"><select name="status" aria-label="Status">${options(d.statuses, s.status)}</select>
        <input name="reply" maxlength="600" value="${esc(s.reply || '')}" placeholder="Reply to the teacher (optional)" aria-label="Reply">
        <button class="btn small" type="submit">Save</button></div></form>`).join('')}</div>` : stateBox('empty', status === 'New' ? 'No new suggestions' : 'Nothing here')}</section>`;
  page.querySelectorAll('.sg-item[data-id]').forEach(f => f.addEventListener('submit', async e => {
    e.preventDefault();
    try { await api('PATCH', `/api/suggestions/${f.dataset.id}`, { status: f.status.value, reply: f.reply.value }); toast('Saved'); window.dispatchEvent(new Event('nm:changed')); renderTeacherSuggestions(page, { query }); }
    catch (err) { toast(err.message, 'error'); }
  }));
}
