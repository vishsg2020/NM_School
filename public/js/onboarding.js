// PT-03 Student Onboarding: shared bits for the onboarding list, the candidate page and the dashboard.
import { api, esc, fmtDT, fmtDate, fmtStamp, copyText, toast, can } from './core.js';

export const PROCESS = { demo: 'Demo requested', direct: 'Direct admission', group: 'Group demo suggested' };
export const PROCESS_TONE = { demo: 'blue', direct: 'purple', group: 'amber' };
export const processPill = c => `<span class="tagp tagp-${c.onboarding}">${esc(PROCESS[c.onboarding] || c.onboarding)}</span>`;

/** The date that matters for the process, as words. */
export function dueText(c) {
  if (c.onboarding === 'direct') return c.target_at ? `Admission ${fmtDT(c.target_at)}` : 'Admission date not set';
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

/** Buttons for the steps (Manager: teacher contacted, arranged; everyone: WhatsApp group). */
export function stepButtons(c, { open = true } = {}) {
  const mgr = can('manager'); const b = [];
  if (mgr && !c.teacher_contacted_at) b.push(`<button class="btn small" type="button" data-step="teacher_contacted" data-id="${c.id}">✓ Teacher contacted</button>`);
  if (mgr && !c.arranged_at && c.onboarding !== 'group') b.push(`<button class="btn small" type="button" data-step="arranged" data-id="${c.id}">✓ ${c.onboarding === 'direct' ? 'First class arranged' : 'Demo arranged'}</button>`);
  if (!c.whatsapp_group_at) b.push(`<button class="btn small" type="button" data-step="whatsapp_group" data-id="${c.id}">WhatsApp group created</button>`);
  if (open) b.push(`<a class="btn small" href="#/candidate/${c.id}">Open</a>`);
  return b.join(' ');
}

/** What has been done so far, one line. */
export function doneLine(c) {
  const d = [];
  if (c.teacher_contacted_at) d.push(`✓ Teacher contacted ${fmtStamp(c.teacher_contacted_at)}${c.teacher_contacted_by_name ? ' (' + c.teacher_contacted_by_name + ')' : ''}`);
  if (c.arranged_at && c.arranged_by_name) d.push(`✓ ${c.onboarding === 'direct' ? 'First class arranged' : 'Demo arranged'} ${fmtStamp(c.arranged_at)} (${c.arranged_by_name})`);
  if (c.whatsapp_group_at) d.push(`✓ WhatsApp group${c.whatsapp_group_by_name ? ' (' + c.whatsapp_group_by_name + ')' : ''}`);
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
    <p class="small muted">Create the group in WhatsApp with this name, then paste its invite link here.</p>
    <div class="row"><button class="btn small" type="button" data-wa="name">Copy group name</button><button class="btn small" type="button" data-wa="msg">Copy welcome message</button>
      ${c.whatsapp_link ? `<a class="btn small" href="${esc(c.whatsapp_link)}" target="_blank" rel="noopener">Open group</a>` : ''}</div>
    <p class="small"><b>${esc(c.whatsapp_group_name)}</b></p>
    <p class="small">${c.whatsapp_group_at ? `✓ Created${c.whatsapp_group_by_name ? ' by ' + esc(c.whatsapp_group_by_name) : ''} · ${esc(fmtStamp(c.whatsapp_group_at))}` : `<button class="btn small" type="button" data-step="whatsapp_group" data-id="${c.id}">Mark group created</button>`}</p>
    ${c.whatsapp_link ? '' : '<p class="small muted">Add the invite link with Edit candidate.</p>'}</section>`;
}
export function wireWhatsapp(root, c) {
  root.querySelectorAll('[data-wa]').forEach(b => b.addEventListener('click', () => (b.dataset.wa === 'name'
    ? copyText(c.whatsapp_group_name, 'Group name copied') : copyText(welcomeMessage(c), 'Welcome message copied'))));
}
