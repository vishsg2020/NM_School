// Awards (Manage menu, Manager and Admin): give a spot award, Star of the month or Teacher of the quarter (the person is told
// in the bell and on their phone), turn a family's thank-you into a paid spot award, the month's list with totals and CSV,
// and how families rate the team (salesperson and Project Manager).
import { api, get, esc, html, raw, table, drawer, closeDrawer, onSubmit, toast, fmtStamp, fmtMonth, options, inr, stateBox, setQuery, confirmBox, starsText, todayLocal } from '../core.js';

const ROLE = { admin: 'Admin', manager: 'Manager', sales: 'Sales', teacher: 'Teacher' };

export async function render(page, { query }) {
  const month = /^\d{4}-\d{2}$/.test(query.month || '') ? query.month : todayLocal().slice(0, 7);
  page.innerHTML = `<div class="page-head"><div><h1>Awards</h1><div class="sub">Spot awards, Star of the month, Teacher of the quarter, families' thank-yous and how families rate the team.</div></div>
    <div class="actions"><button class="btn primary" type="button" id="aw-give">Give a spot award</button></div></div><div id="aw-body">${stateBox('loading')}</div>`;
  page.querySelector('#aw-give').addEventListener('click', () => give(null));
  let d;
  try { d = await get(`/api/awards?month=${month}`); } catch (e) { page.querySelector('#aw-body').innerHTML = stateBox('error', 'Could not load', e.message); return; }
  const badge = Object.fromEntries(d.badges);
  const months = []; { const [y, m] = todayLocal().slice(0, 7).split('-').map(Number); for (let i = 0; i < 12; i++) { const dt = new Date(Date.UTC(y, m - 1 - i, 1)); months.push(dt.toISOString().slice(0, 7)); } }
  const what = a => (a.kind === 'parent_badge'
    ? `${(a.badges || '').split(',').filter(Boolean).map(b => esc(badge[b] || b)).join(' · ')}${a.reason ? `<span class="sub">“${esc(a.reason)}”</span>` : ''}<span class="sub">From ${esc(a.family_name || (a.student_name ? `${a.student_name}'s family` : 'a family'))}</span>`
    : `${esc(a.reason || '')}${a.from_award_id ? '<span class="sub">From a family\'s thank-you</span>' : ''}`);
  page.querySelector('#aw-body').innerHTML = html`
    <section class="panel"><div class="row aw-tools"><div class="field"><label for="aw-m">Month</label><select id="aw-m">${raw(months.map(m => `<option value="${m}" ${m === month ? 'selected' : ''}>${esc(fmtMonth(m))}</option>`).join(''))}</select></div>
      <span class="spacer"></span><a class="btn" href="/api/awards.csv?month=${month}" download>Download CSV</a></div>
      <div class="aw-sum"><div><b>${inr(d.total)}</b><span class="small muted">awarded in ${fmtMonth(month)}</span></div>
        <div><b>${d.awards.filter(a => a.kind !== 'parent_badge').length}</b><span class="small muted">awards</span></div>
        <div><b>${d.awards.filter(a => a.kind === 'parent_badge').length}</b><span class="small muted">thank-yous from families</span></div></div>
      <h2>By person</h2>
      ${raw(table([
    { label: 'Person', cell: t => `<b>${esc(t.person)}</b><span class="sub">${esc(ROLE[t.role] || t.role)}</span>` },
    { label: 'Awards', cell: t => String(t.awards) },
    { label: 'Thank-yous', cell: t => String(t.badges) },
    { label: 'Amount', cell: t => inr(t.amount) },
  ], d.totals, { empty: 'No awards this month' }))}
      <h2>All awards</h2>
      ${raw(table([
    { label: 'Date', cell: a => esc(fmtStamp(a.created_at)) },
    { label: 'Person', cell: a => `<b>${esc(a.person)}</b>` },
    { label: 'Award', cell: a => `${esc(d.labels[a.kind])}${a.kind === 'renewal' ? '<span class="sub">Automatic</span>' : ''}` },
    { label: 'Amount', cell: a => (a.kind === 'parent_badge' ? '<span class="muted">—</span>' : inr(a.amount)) },
    { label: 'Why', cell: what },
    { label: '', cell: a => (a.kind === 'parent_badge' ? (a.paid_award_id ? '<span class="pill green">Paid as spot award</span>' : `<button class="btn small" type="button" data-pay="${a.id}">Make it a spot award</button>`)
      : `<button class="btn small" type="button" data-del="${a.id}" aria-label="Remove">Remove</button>`) },
  ], d.awards, { empty: 'Nothing yet', emptyHint: ' Give a spot award, or wait for a family to thank a teacher.' }))}
    </section>
    <section class="panel"><h2>How families rate the team · ${fmtMonth(month)}</h2>
      <p class="small muted">Families rate the salesperson who helped them join and the Project Manager (Settings → Targets &amp; awards) on the Feedback tab of their login.</p>
      ${raw(table([
    { label: 'Person', cell: r => `<b>${esc(r.name)}</b><span class="sub">${r.role === 'pm' ? 'Project Manager' : 'Sales'}</span>` },
    { label: 'Average', cell: r => `${starsText(r.avg)} ${esc(String(r.avg))}` },
    { label: 'Ratings', cell: r => String(r.n) },
  ], d.ratings, { empty: 'No ratings this month' }))}
      ${raw(d.comments.length ? `<h3>Comments</h3><ul class="aw-comments">${d.comments.map(c => `<li>${starsText(c.stars)} <b>${esc(c.name)}</b> <span class="small muted">${esc(fmtStamp(c.updated_at))}</span><div>“${esc(c.comment)}”</div></li>`).join('')}</ul>` : '')}
    </section>`;
  page.querySelector('#aw-m').addEventListener('change', e => setQuery({ month: e.target.value }));
  page.querySelectorAll('[data-pay]').forEach(b => b.addEventListener('click', () => give(d.awards.find(a => a.id === Number(b.dataset.pay)))));
  page.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', async () => {
    if (!(await confirmBox({ title: 'Remove this award?', message: 'Use this only for a mistake. It is kept in the change history.', confirmLabel: 'Remove', danger: true }))) return;
    await api('DELETE', `/api/awards/${b.dataset.del}`); toast('Removed'); window.dispatchEvent(new Event('nm:rerender'));
  }));
}

/** The give-an-award drawer; with a parent's thank-you (`fromBadge`) it pays it as a spot award. */
async function give(fromBadge) {
  const p = await get('/api/awards/people');
  const amt = p.amounts;
  const kinds = [['spot', `Spot award (usually ${inr(amt.spot)})`], ['star_month', `Star of the month (${inr(amt.star_month)})`], ['teacher_quarter', `Teacher of the quarter (${inr(amt.teacher_quarter)})`]];
  drawer({
    title: fromBadge ? `Spot award for ${fromBadge.person}` : 'Give a spot award',
    body: `<form id="aw-form" novalidate>
      ${fromBadge ? `<p class="small muted">A family thanked ${esc(fromBadge.person)}. This adds a paid spot award; the thank-you stays as it is.</p>` : `
      <div class="field"><label for="aw-p">Who *</label><select id="aw-p" name="person">${options(p.people.map(x => [x.key, `${x.name} · ${ROLE[x.role] || x.role}`]), '', 'Choose a person')}</select></div>
      <div class="field"><label for="aw-k">Award</label><select id="aw-k" name="kind">${options(kinds, 'spot')}</select></div>`}
      <div class="field"><label for="aw-a">Amount (₹)</label><input id="aw-a" name="amount" type="number" min="0" inputmode="numeric" value="${amt.spot}"></div>
      <div class="field"><label for="aw-r">Reason they see${fromBadge ? '' : ' *'}</label><textarea id="aw-r" name="reason" rows="3" maxlength="300" placeholder="Stayed late to help a new family set up their first class.">${fromBadge && fromBadge.reason ? esc(`A family thanked you: ${fromBadge.reason}`) : ''}</textarea></div>
      ${fromBadge ? '' : '<label class="check"><input type="checkbox" name="notify" checked> Tell them now (bell and phone)</label>'}
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="aw-form">Give the award</button>',
    onMount: root => {
      const f = root.querySelector('#aw-form');
      f.kind?.addEventListener('change', () => { f.amount.value = amt[f.kind.value]; });
      onSubmit(f, async v => {
        if (fromBadge) await api('POST', `/api/awards/${fromBadge.id}/pay`, { amount: v.amount, reason: v.reason });
        else await api('POST', '/api/awards', { ...v, notify: f.notify.checked });
        closeDrawer(); toast('Award given'); if (location.hash.startsWith('#/awards')) window.dispatchEvent(new Event('nm:rerender'));
      });
    },
  });
}

/** The 🏆 card on Today and the Dashboard: my awards from the last 60 days that I haven't closed yet. */
export async function mountMyAwards(el) {
  if (!el) return;
  let list;
  try { list = await get('/api/me/awards'); } catch { return; }
  const fresh = list.filter(a => !a.seen_at);
  if (!fresh.length) { el.innerHTML = ''; return; }
  el.innerHTML = `<section class="aw-card" role="status"><span class="aw-trophy" aria-hidden="true">🏆</span><div class="aw-list">
    ${fresh.slice(0, 3).map(a => `<div><b>${esc(a.label)}${a.amount ? ` · ${inr(a.amount)}` : ''}</b>
      ${a.badges.length ? `<div class="small">${a.badges.map(esc).join(' · ')}</div>` : ''}${a.reason ? `<div class="small">“${esc(a.reason)}”</div>` : ''}
      <div class="small muted">${esc(fmtStamp(a.created_at))}${a.given_by_name ? ` · from ${esc(a.given_by_name)}` : a.kind === 'parent_badge' ? ' · from a family' : ''}</div></div>`).join('')}
    ${fresh.length > 3 ? `<div class="small muted">and ${fresh.length - 3} more</div>` : ''}</div>
    <button class="btn small" type="button" id="aw-seen">Thank you!</button></section>`;
  el.querySelector('#aw-seen').addEventListener('click', async () => { await api('POST', '/api/me/awards/seen', {}).catch(() => {}); el.innerHTML = ''; });
}
