// The change history list (who changed what and when), shown in several drawers.
import { esc, fmtStamp } from './core.js';

export function historyList(items) {
  if (!items.length) return '<p class="muted">No changes recorded.</p>';
  const show = v => (v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  return `<ul class="timeline">${items.map(h => {
    const keys = h.after ? Object.keys(h.after) : [];
    const diffs = keys.filter(k => !['phone_norm', 'idempotency_key', 'id'].includes(k)).slice(0, 8)
      .map(k => `<div class="diff">${esc(k.replace(/_/g, ' '))}: ${h.before ? `${esc(show(h.before[k]))} → ` : ''}<b>${esc(show(h.after[k]))}</b></div>`).join('');
    return `<li><strong>${esc(h.action.replace(/_/g, ' '))}</strong> <span class="muted">· ${esc(h.user_name || (h.action.startsWith('family_') ? 'Family' : 'System'))} · ${esc(fmtStamp(h.at))}</span>
      ${h.reason ? `<div>Reason: ${esc(h.reason)}</div>` : ''}${diffs}</li>`;
  }).join('')}</ul>`;
}
