// Settings → Offers & events (Admin): what families see on the Offers tab of their login — events with "I'm interested",
// offers and news (with dates and who sees them), and the Refer a friend card.
import { api, get, esc, html, raw, onSubmit, toast, drawer, closeDrawer, confirmBox, fmtStamp, options, table } from '../core.js';

const KINDS = [['event', 'Event'], ['offer', 'Offer'], ['news', 'News']];
const dayText = d => (d ? new Date(d.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');

export async function render(page) {
  const d = await get('/api/offers');
  const r = d.referral;
  const state = o => {
    if (!o.active) return '<span class="pill">Off</span>';
    const past = (o.event_at && o.event_at.slice(0, 10) < d.today) || (o.ends_on && o.ends_on < d.today);
    if (past) return '<span class="pill">Ended</span>';
    if (o.starts_on && o.starts_on > d.today) return `<span class="pill amber">From ${esc(dayText(o.starts_on))}</span>`;
    return '<span class="pill green">Showing</span>';
  };
  const list = table([
    { label: 'Kind', cell: o => esc(KINDS.find(k => k[0] === o.kind)[1]) },
    { label: 'Title', cell: o => `<b>${esc(o.title)}</b>${o.event_at ? `<div class="small muted">${esc(dayText(o.event_at))}, ${esc(o.event_at.slice(11, 16))} IST</div>` : ''}` },
    { label: 'Who sees it', cell: o => (o.audience === 'active' ? 'Families with a running course' : 'All families') },
    { label: 'Now', cell: state },
    { label: 'Interested', cell: o => (o.kind !== 'event' ? '' : o.interested ? `<button class="btn small" type="button" data-who="${o.id}">${o.interested} interested</button>` : '<span class="muted">0</span>') },
    { label: '', cell: o => `<button class="btn small" type="button" data-edit="${o.id}">Edit</button>` },
  ], d.offers, { empty: 'Nothing added yet.', emptyHint: ' Families see the Refer a friend card, their gift coupon and the books.' });
  page.innerHTML = html`<div class="page-head"><div><h1>Offers &amp; events</h1>
      <div class="sub">What families see on the Offers tab of their login: events, offers and news, and the Refer a friend card.</div></div>
      <div class="actions"><button class="btn primary" type="button" id="of-add">Add an event or offer</button></div></div>
    <section class="panel"><h2>Events, offers and news</h2>
      <p class="small muted">An event shows until its day has passed; families tap “I'm interested” and you see who. The family's own gift coupon (After the course, in General) and the books link are shown too.</p>
      ${raw(list)}
    </section>
    <section class="panel" id="referral"><h2>Refer a friend</h2>
      <form id="ref-form" novalidate>
        <label class="check"><input type="checkbox" name="on" ${r.on ? 'checked' : ''}> Show the Refer a friend card</label>
        <div class="grid3">
          <div class="field"><label for="rf-pct">Friend's discount on the first course (%)</label><input id="rf-pct" name="friend_pct" type="number" min="0" max="50" value="${r.friend_pct}"></div>
          <div class="field"><label for="rf-rw">Book coupon for the family who referred (₹)</label><input id="rf-rw" name="reward" type="number" min="0" value="${r.reward}"><div class="hint">0 = no coupon mentioned</div></div>
        </div>
        <div class="field"><label for="rf-msg">Message the family shares on WhatsApp</label><textarea id="rf-msg" name="message" rows="3" maxlength="1000">${r.message}</textarea>
          <div class="hint">Filled in: {child} {parent} {friend_pct} {reward}</div></div>
        <div class="row"><button class="btn" type="submit">Save</button><button class="btn" type="button" id="rf-default">Use the standard message</button></div>
      </form>
    </section>`;

  const reload = () => window.dispatchEvent(new Event('nm:rerender'));
  const edit = async o => {
    const v = o || { kind: 'event', audience: 'all', active: 1 };
    let wwLabels = []; try { wwLabels = await get('/api/ww-labels'); } catch { /* well-wishers not available */ }
    drawer({
      title: o ? 'Edit' : 'Add an event or offer',
      body: `<form id="of-form" novalidate>
        <div class="field"><label for="of-kind">Kind</label><select id="of-kind" name="kind">${options(KINDS, v.kind)}</select></div>
        <div class="field"><label for="of-title">Title *</label><input id="of-title" name="title" maxlength="120" value="${esc(v.title || '')}" placeholder="Christmas story hour in Malayalam"></div>
        <div class="field"><label for="of-body">Text</label><textarea id="of-body" name="body" rows="3" maxlength="600" placeholder="Online, free for our families. 45 minutes, ages 5–12.">${esc(v.body || '')}</textarea></div>
        <div class="field" id="of-at-f"><label for="of-at">Event date and time (IST) *</label><input id="of-at" name="event_at" type="datetime-local" value="${esc(v.event_at || '')}"></div>
        <div class="grid2"><div class="field"><label for="of-from">Show from</label><input id="of-from" name="starts_on" type="date" value="${esc(v.starts_on || '')}"><div class="hint">Empty = now</div></div>
          <div class="field"><label for="of-to">Show until</label><input id="of-to" name="ends_on" type="date" value="${esc(v.ends_on || '')}"><div class="hint">Empty = no end (an event ends on its day)</div></div></div>
        <div class="grid2"><div class="field"><label for="of-url">Link</label><input id="of-url" name="link_url" maxlength="300" value="${esc(v.link_url || '')}" placeholder="https://www.nallamalayalam.in/…"></div>
          <div class="field"><label for="of-lbl">Button text</label><input id="of-lbl" name="link_label" maxlength="40" value="${esc(v.link_label || '')}" placeholder="See more"></div></div>
        <div class="field"><label for="of-aud">Who sees it</label><select id="of-aud" name="audience">${options([['all', 'All families'], ['active', 'Families with a running course']], v.audience)}</select></div>
        ${wwLabels.length ? `<div class="field"><label for="of-ww">Share with well-wishers</label><select id="of-ww" name="ww_share">${options([['', 'No'], ['all', 'Yes: all well-wishers'], ...wwLabels.map(l => [l.key, `Yes: families labelled ${l.name}`])], v.ww_audience || '')}</select>
          <div class="hint">Puts a "Share with well-wishers" card on Today until each family has been messaged or called.</div></div>` : ''}
        <label class="check"><input type="checkbox" name="active" ${v.active ? 'checked' : ''}> Showing</label>
      </form>`,
      foot: `${o ? '<button class="btn danger" type="button" id="of-del">Remove</button>' : ''}<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="of-form">Save</button>`,
      onMount: root => {
        const f = root.querySelector('#of-form');
        const kind = () => { root.querySelector('#of-at-f').classList.toggle('hidden', f.kind.value !== 'event'); };
        f.kind.addEventListener('change', kind); kind();
        onSubmit(f, async val => {
          const body = { ...val, active: f.active.checked, event_at: val.kind === 'event' ? val.event_at : '' };
          await api(o ? 'PUT' : 'POST', o ? `/api/offers/${o.id}` : '/api/offers', body);
          closeDrawer(); toast(o ? 'Saved' : 'Added: families see it on the Offers tab'); reload();
        });
        root.querySelector('#of-del')?.addEventListener('click', async () => {
          if (!(await confirmBox({ title: 'Remove this?', message: 'Families stop seeing it, and the list of who was interested goes too. To keep the list, untick Showing instead.', confirmLabel: 'Remove', danger: true }))) return;
          await api('DELETE', `/api/offers/${o.id}`); closeDrawer(); toast('Removed'); reload();
        });
      },
    });
  };
  page.querySelector('#of-add').addEventListener('click', () => edit(null));
  page.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => edit(d.offers.find(o => o.id === Number(b.dataset.edit)))));
  page.querySelectorAll('[data-who]').forEach(b => b.addEventListener('click', async () => {
    const o = d.offers.find(x => x.id === Number(b.dataset.who));
    const who = await get(`/api/offers/${o.id}/interested`);
    drawer({ title: `Interested · ${o.title}`,
      body: table([
        { label: 'Family', cell: f => `<b>${esc(f.parent_name || 'Family')}</b>` },
        { label: 'WhatsApp', cell: f => `<a href="https://wa.me/${esc(String(f.phone || '').replace(/\D/g, ''))}" target="_blank" rel="noopener">${esc(f.phone || '')}</a>` },
        { label: 'When', cell: f => esc(fmtStamp(f.at)) },
      ], who),
      foot: '<button class="btn" type="button" data-close>Close</button>' });
  }));
  const rf = page.querySelector('#ref-form');
  onSubmit(rf, async v => { await api('PUT', '/api/settings/referral', { ...v, on: rf.on.checked }); toast('Refer a friend saved'); });
  page.querySelector('#rf-default').addEventListener('click', () => { page.querySelector('#rf-msg').value = d.default_message; });
}
