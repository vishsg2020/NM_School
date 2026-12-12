import { api, get, esc, html, raw, pill, table, drawer, onSubmit, options, toast, roleName, state, fmtStamp, ROLE_OPTIONS, isDemo, confirmBox } from '../core.js';
import { mountPushSettings } from '../push.js';

const LOCK_NOTE = '<div class="notice info demo-lock" role="status"><b>Locked during Demo time.</b> Users and Roles &amp; access can be changed again after the Admin stops the demo.</div>';
/** Demo time: show the note and switch off every control on the page (the server refuses changes anyway). */
export function lockForDemo(page) {
  if (!isDemo()) return;
  page.querySelector('.page-head')?.insertAdjacentHTML('afterend', LOCK_NOTE);
  page.querySelectorAll('button, input, select, textarea').forEach(x => { if (!x.matches('[data-demo-ok]')) x.disabled = true; });
}

/** "iPhone · Safari — used today, 2:05 PM" rows for a list of signed-in devices. */
function devicesHtml(list) {
  return list.map(d => `<li><span>${esc(d.device)}${d.this_device ? ' <span class="pill green">this device</span>' : ''}${d.via_nm_office ? ' <span class="muted small">via NM Office</span>' : ''}</span>
    <span class="muted small">used ${esc(fmtStamp(d.last_used_at))}</span></li>`).join('');
}

/** Settings → Users → Edit: where the person is signed in, and Sign out everywhere (works during Demo time too). */
async function mountSessions(box, u) {
  const self = u.id === state.me.id;
  const draw = async () => {
    const list = await get(`/api/users/${u.id}/sessions`);
    const others = self ? list.filter(d => !d.this_device) : list;
    box.innerHTML = `<h3>Signed in on ${list.length ? `${list.length} device${list.length === 1 ? '' : 's'}` : 'no devices'}</h3>
      ${list.length ? `<ul class="dev-list">${devicesHtml(list.slice(0, 6))}</ul>${list.length > 6 ? `<p class="small muted">and ${list.length - 6} more (older sign-ins)</p>` : ''}` : '<p class="small muted">Not signed in anywhere right now.</p>'}
      ${others.length ? `<button class="btn danger" type="button" data-demo-ok id="u-signout">${self ? 'Sign out my other devices' : 'Sign out everywhere'}</button>
      <div class="hint">${self ? 'This device stays signed in.' : 'They will need to sign in again on every device.'} Sign-ins through NM Office end there too, so they can't come straight back. Recorded in the change history.</div>` : ''}`;
    box.querySelector('#u-signout')?.addEventListener('click', async () => {
      if (!(await confirmBox({ title: self ? 'Sign out your other devices?' : `Sign ${u.name} out everywhere?`, message: self ? 'This device stays signed in.' : `${u.name} will need to sign in again on every phone and computer.`, confirmLabel: 'Sign out', danger: true }))) return;
      try { const r = await api('POST', `/api/users/${u.id}/sign-out`, {}); toast(`Signed out on ${r.signed_out} device${r.signed_out === 1 ? '' : 's'}`); draw(); }
      catch (x) { toast(x.message, 'error'); }
    });
  };
  try { await draw(); } catch (x) { box.innerHTML = `<p class="err-text small">${esc(x.message)}</p>`; }
}


export async function render(page) {
  const [users, teachers] = await Promise.all([get('/api/users'), get('/api/teachers/options')]);
  page.innerHTML = `<div class="page-head"><div><h1>Users</h1><div class="sub">Who can sign in, and with which role. What each role can do is set under Roles &amp; access.</div></div>
    <div class="actions"><button class="btn primary" type="button" id="add-u">Add user</button></div></div><div id="u-list"></div>`;
  page.querySelector('#u-list').innerHTML = table([
    { label: 'Name', cell: u => `${esc(u.name)}${u.id === state.me.id ? ' <span class="muted">(you)</span>' : ''}<span class="sub">${esc(u.email)}</span>` },
    { label: 'Role', cell: u => pill(roleName(u.role), { admin: 'green', manager: 'green', viewer: 'amber' }[u.role] || '').__raw + (u.teacher_name ? `<span class="sub">${esc(u.teacher_name)}</span>` : '') },
    { label: 'Created', cell: u => esc(fmtStamp(u.created_at)) + (u.role === 'sales' ? `<span class="sub">${u.monthly_salary != null ? `Salary ₹${Number(u.monthly_salary).toLocaleString('en-IN')} a month` : 'Salary not entered'}</span>` : '') },
    { label: 'Status', cell: u => pill(u.active ? 'Active' : 'Inactive').__raw },
    { label: 'Actions', cls: 'cell-actions', cell: u => `<button class="btn small" type="button" data-edit="${u.id}" data-demo-ok>${isDemo() ? 'Open' : 'Edit'}</button>` },
  ], users);
  const reload = () => { window.dispatchEvent(new Event('nm:changed')); window.dispatchEvent(new Event('nm:rerender')); };
  page.querySelector('#add-u').addEventListener('click', () => userForm(null, teachers, users, reload));
  page.querySelector('#u-list').addEventListener('click', e => {
    const b = e.target.closest('[data-edit]');
    if (b) userForm(users.find(u => String(u.id) === b.dataset.edit), teachers, users, reload);
  });
  lockForDemo(page);
}

function userForm(u, teachers, users, after) {
  const editing = !!u;
  const linked = new Set(users.map(x => x.teacher_id).filter(Boolean));
  const freeTeachers = teachers.filter(t => t.active && (!linked.has(t.id) || t.id === u?.teacher_id));
  const self = editing && u.id === state.me.id;
  drawer({
    title: editing ? `Edit ${u.name}` : 'Add user',
    body: html`<form id="u-form" novalidate>
      <div class="field"><label for="u-name">Name *</label><input id="u-name" name="name" required maxlength="100" value="${u?.name}"></div>
      <div class="field"><label for="u-email">Email *</label><input id="u-email" name="email" type="email" required autocomplete="off" value="${u?.email}"></div>
      <div class="field"><label for="u-role">Role *</label><select id="u-role" name="role" ${self ? 'disabled' : ''}>${raw(options(ROLE_OPTIONS, u?.role || 'sales'))}</select>
        <div class="hint">${self ? 'You cannot change your own role.' : 'Admin: everything, plus users, roles and settings. Report Viewer: figures only, no changes. Changing a role signs the person out.'}</div></div>
      <div class="field ${u?.role === 'teacher' ? '' : 'hidden'}" id="u-teacher-f"><label for="u-teacher">Teacher record *</label><select id="u-teacher" name="teacher_id">${raw(options(freeTeachers.map(t => [t.id, t.name]), u?.teacher_id || '', freeTeachers.length ? 'Select' : 'No teacher without a login'))}</select>
        <div class="hint">Add the teacher on the Teachers page first.</div></div>
      <div class="field ${(u?.role || 'sales') === 'sales' ? '' : 'hidden'}" id="u-salary-f"><label for="u-salary">Monthly salary (₹)</label><input id="u-salary" name="monthly_salary" type="number" min="0" step="1" inputmode="numeric" value="${u?.monthly_salary ?? ''}">
        <div class="hint">Fixed pay each month, before incentives. Used only on the Business page (sales cost, cost per new student).</div></div>
      <div class="field"><label for="u-pw">${editing ? 'New password' : 'Password *'}</label><input id="u-pw" name="password" type="password" minlength="8" autocomplete="new-password">
        <div class="hint">${editing ? 'Leave blank to keep the current password. ' : ''}At least 8 characters. Share it privately.</div></div>
      ${raw(editing && u.id !== state.me.id ? `<label class="check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Can sign in</label>` : '')}
    </form>${raw(editing ? '<section class="u-sessions" id="u-sessions"><p class="small muted">Loading where they are signed in…</p></section>' : '')}`,
    foot: `<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="u-form">${editing ? 'Save user' : 'Add user'}</button>`,
    onMount: (d, close) => {
      const form = d.querySelector('#u-form');
      if (editing) mountSessions(d.querySelector('#u-sessions'), u);
      if (isDemo()) { form.querySelectorAll('input, select').forEach(x => { x.disabled = true; }); d.querySelector('[type=submit][form=u-form]')?.setAttribute('disabled', ''); }
      const role = form.querySelector('#u-role');
      role?.addEventListener('change', () => { d.querySelector('#u-teacher-f').classList.toggle('hidden', role.value !== 'teacher'); d.querySelector('#u-salary-f').classList.toggle('hidden', role.value !== 'sales'); });
      onSubmit(form, async v => {
        if (editing) {
          const body = { name: v.name, email: v.email };
          if (!self && v.role && v.role !== u.role) { body.role = v.role; if (v.role === 'teacher') body.teacher_id = v.teacher_id; }
          if (v.password) body.password = v.password;
          if (v.active !== undefined) body.active = v.active;
          if ((body.role || u.role) === 'sales') body.monthly_salary = v.monthly_salary ?? '';
          await api('PATCH', `/api/users/${u.id}`, body);
        } else {
          if (v.role !== 'teacher') delete v.teacher_id;
          if (v.role !== 'sales') delete v.monthly_salary;
          await api('POST', '/api/users', v);
        }
        close(); toast(editing ? 'User saved' : 'User added'); after();
      });
    },
  });
}

export async function renderAccount(page) {
  page.innerHTML = `<div class="page-head"><div><h1>My account</h1><div class="sub">${esc(state.me.email)}</div></div></div>
    <section class="panel" id="my-push"><h2>My notifications</h2><div id="push-set"></div></section>
    <section class="panel"><h2>Change password</h2><form id="pw-form" novalidate>
      <div class="field"><label for="pw-c">Current password</label><input id="pw-c" name="current_password" type="password" autocomplete="current-password"></div>
      <div class="field"><label for="pw-n">New password</label><input id="pw-n" name="new_password" type="password" minlength="8" autocomplete="new-password"><div class="hint">At least 8 characters.</div></div>
      <button class="btn primary" type="submit">Change password</button></form></section>
    <section class="panel" id="my-devices"><h2>Your devices</h2><div id="my-dev"><p class="small muted">Loading…</p></div></section>`;
  const form = page.querySelector('#pw-form');
  onSubmit(form, async v => { await api('POST', '/api/me/password', v); form.reset(); toast('Password changed'); drawDevices(); });
  // Sign out my other devices: this one stays signed in, the password stays the same.
  const box = page.querySelector('#my-dev');
  async function drawDevices() {
    try {
      const list = await get('/api/me/sessions');
      const others = list.filter(d => !d.this_device).length;
      box.innerHTML = `<p class="small">You are signed in on <b>${list.length} device${list.length === 1 ? '' : 's'}</b>${others ? `: this one and ${others} other${others === 1 ? '' : 's'}` : ': only this one'}.</p>
        <ul class="dev-list">${devicesHtml(list)}</ul>
        ${others ? '<button class="btn" type="button" id="me-out">Sign out my other devices</button><div class="hint">This device stays signed in. Your password doesn\'t change.</div>' : ''}`;
      box.querySelector('#me-out')?.addEventListener('click', async ev => {
        ev.target.disabled = true;
        try { const r = await api('POST', '/api/me/sessions/sign-out-others', {}); toast(`Signed out on ${r.signed_out} other device${r.signed_out === 1 ? '' : 's'}`); drawDevices(); }
        catch (x) { toast(x.message, 'error'); ev.target.disabled = false; }
      });
    } catch (x) { box.innerHTML = `<p class="err-text small">${esc(x.message)}</p>`; }
  }
  drawDevices();
  mountPushSettings(page.querySelector('#push-set'), { call: api, base: '/api/push', toast });
}
