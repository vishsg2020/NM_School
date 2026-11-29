// Settings → Roles & access (Admin only): what each role can see (View) and change (Edit), per area.
// The server checks the same grid on every request; the menu and buttons only follow it.
import { api, get, esc, html, raw, toast, fmtStamp } from '../core.js';
import { lockForDemo } from './users.js';

const LV = [['none', '—'], ['view', 'View'], ['edit', 'Edit']];

export async function render(page) {
  const d = await get('/api/access');
  const editable = d.roles.filter(r => r.editable);
  const cell = (role, area) => {
    const v = d.grid[role.key][area.key];
    const own = (area.own || []).includes(role.key) ? '<span class="own">own only</span>' : '';
    return `<td><label class="sr-only" for="ac-${role.key}-${area.key}">${esc(role.name)}: ${esc(area.name)}</label>
      <select id="ac-${role.key}-${area.key}" data-role="${role.key}" data-area="${area.key}" class="lv-${v}">${LV.map(([k, l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${l}</option>`).join('')}</select>${own}</td>`;
  };
  page.innerHTML = html`<div class="page-head"><div><h1>Roles &amp; access</h1><div class="sub">What each role can see and change. Changes apply the next time a page is opened.</div></div></div>
    <section class="panel"><form id="ac-form" novalidate>
      <p class="small muted">— hidden · <b>View</b> see, no changes · <b>Edit</b> see and change. “Own only” is fixed: a teacher only ever sees their own students and classes, a sales rep their own leads.
        ${d.customised ? `Last changed ${esc(fmtStamp(d.updated_at))}.` : 'This is the default access.'}</p>
      <div class="access-wrap"><table class="access-grid"><thead><tr><th scope="col">Area</th><th scope="col">Admin</th>${raw(editable.map(r => `<th scope="col">${esc(r.name)}</th>`).join(''))}</tr></thead>
      <tbody>${raw(d.areas.map(a => `<tr><th scope="row"><b>${esc(a.name)}</b><span class="sub">${esc(a.note)}</span></th><td><span class="locked">Edit</span></td>${editable.map(r => cell(r, a)).join('')}</tr>`).join(''))}
        <tr><th scope="row"><b>Users, roles &amp; Settings</b><span class="sub">logins, this page, royalty, reminders, terms, Google</span></th><td><span class="locked">Edit</span></td><td colspan="${editable.length}" class="muted small">Admin only. This cannot be given to other roles.</td></tr>
      </tbody></table></div>
      <div class="field top-gap"><label for="ac-reason">Reason for the change</label><input id="ac-reason" name="reason" maxlength="300" placeholder="e.g. Accountant needs to see payments"></div>
      <div class="row top-gap"><span class="spacer"></span><button class="btn" type="button" id="ac-reset">Reset to defaults</button><button class="btn primary" type="submit">Save access</button></div>
    </form></section>`;
  const form = page.querySelector('#ac-form');
  form.addEventListener('change', e => { if (e.target.matches('select[data-role]')) e.target.className = 'lv-' + e.target.value; });
  page.querySelector('#ac-reset').addEventListener('click', () => {
    form.querySelectorAll('select[data-role]').forEach(s => { s.value = d.defaults[s.dataset.role][s.dataset.area]; s.className = 'lv-' + s.value; });
    toast('Defaults filled in. Save access to apply them.');
  });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const grid = {};
    form.querySelectorAll('select[data-role]').forEach(s => { (grid[s.dataset.role] ||= {})[s.dataset.area] = s.value; });
    const btn = form.querySelector('button[type=submit]'); btn.disabled = true;
    try { await api('PUT', '/api/access', { grid, reason: form.reason.value }); toast('Access saved'); window.dispatchEvent(new Event('nm:rerender')); }
    catch (err) { toast(err.message, 'error'); } finally { btn.disabled = false; }
  });
  lockForDemo(page);
}
