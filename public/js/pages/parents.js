// Parents (Manager and Admin): one record per family — the parent's WhatsApp number, name, contact details, event-news
// choice and children — filled from admissions and kept up to date by the family's own registration. Kept for later use
// by NM Office and Books (event news, book offers). Download as CSV.
import { get, esc, pill, table, fmtStamp, stateBox, setQuery } from '../core.js';

const csvCell = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export async function renderParents(page, { query }) {
  const f = { q: query.q || '' };
  page.innerHTML = `<div class="page-head"><div><h1>Parents</h1>
      <p class="muted">One record per family, from the admission and the family's own registration. NM Office and Books can use it later (event news, book offers).</p></div></div>
    <section class="panel"><div class="row pa-tools"><div class="field"><label for="pa-q">Search</label><input id="pa-q" type="search" value="${esc(f.q)}" placeholder="Name, phone, email, child"></div>
      <span class="spacer"></span><button class="btn" type="button" id="pa-csv">Download CSV</button></div>
      <p class="result-count small muted" id="pa-count" aria-live="polite"></p><div id="pa-list">${stateBox('loading')}</div></section>`;
  const list = page.querySelector('#pa-list'); let rows = []; let t = null;
  async function load() {
    try { rows = await get('/api/parents?' + new URLSearchParams(f.q ? { q: f.q } : {})); } catch (e) { list.innerHTML = stateBox('error', 'Could not load', e.message); return; }
    page.querySelector('#pa-count').textContent = `${rows.length} famil${rows.length === 1 ? 'y' : 'ies'}`;
    list.innerHTML = table([
      { label: 'Parent', cell: r => `<b>${esc(r.parent_name || '—')}</b>${r.relationship ? `<span class="sub">${esc(r.relationship)}</span>` : ''}` },
      { label: 'WhatsApp', cell: r => `<span class="nowrap">${esc(r.phone)}</span>` },
      { label: 'Email', cell: r => esc(r.email || '—') },
      { label: 'Place', cell: r => esc(r.location || '—') },
      { label: 'Children', cell: r => r.children.map(c => `<a href="#/student/${c.id}?view=details">${esc(c.name)}</a>${c.course ? ` <span class="sub">${esc(c.course)}${c.status && c.status !== 'Active' ? ` · ${esc(c.status)}` : ''}</span>` : ''}`).join('<br>') || '—' },
      { label: 'Event news', cell: r => (r.events_optin === 'yes' ? esc((r.events_channels || '').split(',').filter(Boolean).join(', ') || 'Yes') : r.events_optin === 'no' ? 'No' : '<span class="muted">Not asked</span>') },
      { label: 'Family login', cell: r => (r.last_login_at ? `${pill('Signed in', 'green').__raw}<span class="sub">${esc(fmtStamp(r.last_login_at))}</span>` : '<span class="muted">Not yet</span>') },
    ], rows, { empty: 'No families yet', emptyHint: ' A family appears here once their child is admitted.' });
  }
  page.querySelector('#pa-q').addEventListener('input', e => { f.q = e.target.value.trim(); clearTimeout(t); t = setTimeout(() => { setQuery(f.q ? { q: f.q } : {}); load(); }, 250); });
  page.querySelector('#pa-csv').addEventListener('click', () => {
    const head = ['Parent', 'Relationship', 'WhatsApp', 'Email', 'Place', 'Time zone', 'Address', 'Event news', 'Event channels', 'Children', 'Last family sign-in'];
    const body = rows.map(r => [r.parent_name, r.relationship, r.phone, r.email, r.location, r.family_tz, r.address, r.events_optin, r.events_channels,
      r.children.map(c => `${c.name}${c.course ? ` (${c.course})` : ''}`).join('; '), r.last_login_at]);
    const csv = [head, ...body].map(x => x.map(csvCell).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
    a.download = `nm-parents-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  await load();
}
