import { api, get, esc, html, raw, pill, table, drawer, onSubmit, options, toast, roleName, state, fmtStamp, ROLE_OPTIONS, isDemo } from '../core.js';
import { mountPushSettings } from '../push.js';

const LOCK_NOTE = '<div class="notice info demo-lock" role="status"><b>Locked during Demo time.</b> Users and Roles &amp; access can be changed again after the Admin stops the demo.</div>';
/** Demo time: show the note and switch off every control on the page (the server refuses changes anyway). */
export function lockForDemo(page) {
  if (!isDemo()) return;
  page.querySelector('.page-head')?.insertAdjacentHTML('afterend', LOCK_NOTE);
  page.querySelectorAll('button, input, select, textarea').forEach(x => { x.disabled = true; });
}


export async function render(page) {
  const [users, teachers] = await Promise.all([get('/api/users'), get('/api/teachers/options')]);
  page.innerHTML = `<div class="page-head"><div><h1>Users</h1><div class="sub">Who can sign in, and with which role. What each role can do is set under Roles &amp; access.</div></div>
    <div class="actions"><button class="btn primary" type="button" id="add-u">Add user</button></div></div><div id="u-list"></div>`;
  page.querySelector('#u-list').innerHTML = table([
    { label: 'Name', cell: u => `${esc(u.name)}${u.id === state.me.id ? ' <span class="muted">(you)</span>' : ''}<span class="sub">${esc(u.email)}</span>` },
    { label: 'Role', cell: u => pill(roleName(u.role), { admin: 'green', manager: 'green', viewer: 'amber' }[u.role] || '').__raw + (u.teacher_name ? `<span class="sub">${esc(u.teacher_name)}</span>` : '') },
    { label: 'Created', cell: u => esc(fmtStamp(u.created_at)) },
    { label: 'Status', cell: u => pill(u.active ? 'Active' : 'Inactive').__raw },
    { label: 'Actions', cls: 'cell-actions', cell: u => `<button class="btn small" type="button" data-edit="${u.id}">Edit</button>` },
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
      <div class="field"><label for="u-pw">${editing ? 'New password' : 'Password *'}</label><input id="u-pw" name="password" type="password" minlength="8" autocomplete="new-password">
        <div class="hint">${editing ? 'Leave blank to keep the current password. ' : ''}At least 8 characters. Share it privately.</div></div>
      ${raw(editing && u.id !== state.me.id ? `<label class="check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Can sign in</label>` : '')}
    </form>`,
    foot: `<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="u-form">${editing ? 'Save user' : 'Add user'}</button>`,
    onMount: (d, close) => {
      const form = d.querySelector('#u-form');
      const role = form.querySelector('#u-role');
      role?.addEventListener('change', () => d.querySelector('#u-teacher-f').classList.toggle('hidden', role.value !== 'teacher'));
      onSubmit(form, async v => {
        if (editing) {
          const body = { name: v.name, email: v.email };
          if (!self && v.role && v.role !== u.role) { body.role = v.role; if (v.role === 'teacher') body.teacher_id = v.teacher_id; }
          if (v.password) body.password = v.password;
          if (v.active !== undefined) body.active = v.active;
          await api('PATCH', `/api/users/${u.id}`, body);
        } else {
          if (v.role !== 'teacher') delete v.teacher_id;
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
      <button class="btn primary" type="submit">Change password</button></form></section>`;
  const form = page.querySelector('#pw-form');
  onSubmit(form, async v => { await api('POST', '/api/me/password', v); form.reset(); toast('Password changed'); });
  mountPushSettings(page.querySelector('#push-set'), { call: api, base: '/api/push', toast });
}
