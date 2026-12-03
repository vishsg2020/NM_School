// Teachers' own pages: My hours (ask to add or remove a weekly time; the Manager approves) and Suggestions.
// And the Manager's Teacher suggestions (reply and set a status; the teacher sees it).
import { api, get, esc, pill, drawer, closeDrawer, onSubmit, toast, fmtTime, fmtStamp, options, stateBox } from '../core.js';

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const span = w => `${DAY[w.weekday]} ${fmtTime(w.start_time)}–${fmtTime(w.end_time)}`;
const hrs = m => `${+(m / 60).toFixed(1)} h`;
const STATUS_TONE = { Waiting: 'amber', Approved: 'green', Declined: 'red', Withdrawn: '', New: 'amber', Seen: '', Planned: 'green', Done: 'green', 'Not now': '' };

export async function renderMyHours(page) {
  const d = await get('/api/my/hours');
  const waiting = d.requests.filter(r => r.status === 'Waiting');
  const removing = h => waiting.find(r => r.kind === 'remove' && r.weekday === h.weekday && r.start_time === h.start_time && r.end_time === h.end_time);
  const regular = d.teacher.employment_type === 'Regular';
  page.innerHTML = `<div class="page-head"><div><h1>My hours</h1><div class="sub">Your weekly teaching times (IST). Ask to add or remove a time; the Manager approves it.</div></div>
      <div class="actions"><button class="btn primary" type="button" id="mh-add">+ Ask to add a time</button></div></div>
    <section class="panel"><div class="mh-days">${ORDER.filter(wd => d.per_day[wd] || waiting.some(r => r.weekday === wd)).map(wd => `<div class="mh-day">
      <div class="mh-dayhead"><b>${DAY[wd]}</b> <span class="small muted">${hrs(d.per_day[wd])}</span></div>
      ${d.hours.filter(h => h.weekday === wd).map(h => `<div class="mh-row"><span>${esc(fmtTime(h.start_time))}–${esc(fmtTime(h.end_time))} <span class="small muted">· ${h.booked ? `${h.booked} class${h.booked === 1 ? '' : 'es'} booked` : 'free'}</span></span>
        ${removing(h) ? pill('Removal asked · waiting', 'amber').__raw : h.booked ? '<span class="small muted">🔒 has classes</span>' : `<button class="btn small" type="button" data-rm="${h.id}">Ask to remove</button>`}</div>`).join('')}
      ${waiting.filter(r => r.kind === 'add' && r.weekday === wd).map(r => `<div class="mh-row"><span>${pill('Asked to add', 'amber').__raw} ${esc(fmtTime(r.start_time))}–${esc(fmtTime(r.end_time))}</span><button class="btn small" type="button" data-wd="${r.id}">Withdraw</button></div>`).join('')}
    </div>`).join('') || '<p class="muted">No hours yet. Ask to add your teaching times.</p>'}</div>
    <p class="small muted">Remove shows only for times with no classes booked from today on. To free a booked time, talk to the Manager (the classes have to move first).${regular ? ` Regular teachers keep at least ${d.regular_min_hours} hours on each working day.` : ''}</p></section>
    ${d.requests.filter(r => r.status !== 'Waiting').length ? `<section class="panel"><h2>Recent answers</h2>${d.requests.filter(r => r.status !== 'Waiting').map(r => `<div class="mh-row"><span>${pill(r.status, STATUS_TONE[r.status]).__raw} ${r.kind === 'add' ? 'Add' : 'Remove'} ${esc(span(r))}${r.note ? ` <span class="small muted">· “${esc(r.note)}”</span>` : ''}</span></div>`).join('')}</section>` : ''}`;
  const again = () => renderMyHours(page);
  page.querySelector('#mh-add').addEventListener('click', () => {
    const times = []; for (let m = 5 * 60; m <= 23 * 60 + 30; m += 30) times.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
    drawer({ title: 'Ask to add a time',
      body: `<form id="mh-form" novalidate>
        <div class="field"><label for="mh-day">Day</label><select id="mh-day" name="weekday">${options(ORDER.map(wd => [wd, DAY[wd]]), 1)}</select></div>
        <div class="grid2"><div class="field"><label for="mh-s">From</label><select id="mh-s" name="start_time">${options(times.map(x => [x, fmtTime(x)]), '17:00')}</select></div>
          <div class="field"><label for="mh-e">To</label><select id="mh-e" name="end_time">${options(times.map(x => [x, fmtTime(x)]), '18:00')}</select></div></div>
        <div class="field"><label for="mh-r">Reason (optional)</label><input id="mh-r" name="reason" maxlength="300"></div></form>`,
      foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="mh-form">Send</button>',
      onMount: dd => onSubmit(dd.querySelector('#mh-form'), async v => { await api('POST', '/api/my/hour-requests', { kind: 'add', ...v }); closeDrawer(); toast('Sent to the Manager'); again(); }),
    });
  });
  page.querySelectorAll('[data-rm]').forEach(b => b.addEventListener('click', () => {
    const h = d.hours.find(x => x.id === Number(b.dataset.rm));
    drawer({ title: `Remove ${span(h)}?`,
      body: `<form id="mh-form" novalidate><p>The Manager approves it; until then the time stays.</p><div class="field"><label for="mh-r">Reason (optional)</label><input id="mh-r" name="reason" maxlength="300"></div></form>`,
      foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="mh-form">Ask to remove</button>',
      onMount: dd => onSubmit(dd.querySelector('#mh-form'), async v => { await api('POST', '/api/my/hour-requests', { kind: 'remove', hour_id: h.id, reason: v.reason }); closeDrawer(); toast('Sent to the Manager'); again(); }),
    });
  }));
  page.querySelectorAll('[data-wd]').forEach(b => b.addEventListener('click', async () => { await api('DELETE', `/api/my/hour-requests/${b.dataset.wd}`); toast('Withdrawn'); again(); }));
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
