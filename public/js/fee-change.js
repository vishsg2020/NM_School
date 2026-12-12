// Fee change requests (Dec 2026): Sales ask the Admin to correct a fee (this fee only, or the course fee); the Admin
// approves or declines at #/fee-requests/:id (also from Today and the bell). The rep can send the request on WhatsApp.
import { api, get, esc, html, raw, inr, drawer, onSubmit, toast, fmtDate, fmtStamp, stateBox, isAdmin } from './core.js';
import { waNumber } from './share.js';
import { feeLabel } from './shared.js';

const whatName = r => (r.scope === 'course' ? 'Course fee' : r.stage === 'Extra' ? 'Extra-class charge' : r.inst_of > 1 ? `Instalment ${r.inst_no} of ${r.inst_of}` : 'Course fee (one payment)');
const STATUS_CLS = { Pending: 'amber', Approved: 'green', Declined: 'red', Withdrawn: '' };

/** WhatsApp to the Admin with the request typed in (opens a new tab; the rep presses Send). */
function openWhatsApp(w) { window.open(`https://wa.me/${waNumber(w.phone)}?text=${encodeURIComponent(w.text)}`, '_blank', 'noopener'); }

/** Ask to change a fee. x: the payment row with student_name and total_fee (course fee). */
export function feeChangeForm(x, after) {
  const extra = x.stage === 'Extra';
  drawer({
    title: `Ask to change a fee · ${x.student_name}`,
    body: html`<form id="fc-form" novalidate>
      <p class="muted">${x.course ? `${x.course} · ` : ''}${feeLabel(x)} · <b>${inr(x.amount)}</b> · due ${fmtDate(x.date)}${raw(!extra && x.total_fee != null ? `<br>Course fee ${esc(inr(x.total_fee))}${x.inst_of > 1 ? ` (${x.inst_of} instalments)` : ''}` : '')}</p>
      ${raw(extra ? '<input type="hidden" name="scope" value="fee">' : `<fieldset class="field"><legend>What should change?</legend><div class="row">
        <label class="check"><input type="radio" name="scope" value="fee" checked> This fee only</label>
        <label class="check"><input type="radio" name="scope" value="course"> The course fee</label></div></fieldset>`)}
      <div class="field" id="fc-amt-f"><label for="fc-amt">New amount for this fee (₹) *</label><input id="fc-amt" name="amount" type="number" min="1" step="1" inputmode="numeric">
        <div class="hint" id="fc-amt-h">Now ${inr(x.amount)}.</div></div>
      <div class="field hidden" id="fc-tot-f"><label for="fc-tot">New course fee (₹) *</label><input id="fc-tot" name="total" type="number" min="0" step="1" inputmode="numeric">
        <div class="hint">Now ${inr(x.total_fee || 0)}. On approval the unpaid part is split equally over the instalments still to pay.</div></div>
      <div class="field"><label for="fc-why">Why *</label><textarea id="fc-why" name="reason" rows="3" maxlength="500" placeholder="e.g. Joined in the Diwali offer at ₹5,000; the offer wasn't applied"></textarea></div>
      <p class="small muted">The Admin approves it. Until then this fee stays as it is, and Send link to pay waits for it so the family isn't asked for the old amount.</p>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary ro-ok" type="submit" form="fc-form">Send request</button>',
    onMount: (d, close) => {
      const form = d.querySelector('#fc-form');
      const amt = form.querySelector('#fc-amt'); const hint = form.querySelector('#fc-amt-h');
      const sync = () => {
        const course = form.querySelector('[name=scope]:checked')?.value === 'course';
        d.querySelector('#fc-amt-f').classList.toggle('hidden', course); d.querySelector('#fc-tot-f').classList.toggle('hidden', !course);
        const n = Number(amt.value);
        hint.textContent = `Now ${inr(x.amount)}.${!extra && n > 0 && x.total_fee != null ? ` The course fee becomes ${inr(x.total_fee - x.amount + n)}.` : ''}`;
      };
      form.querySelectorAll('[name=scope]').forEach(r => r.addEventListener('change', sync)); amt.addEventListener('input', sync); sync();
      onSubmit(form, async v => {
        const body = { scope: v.scope || 'fee', reason: v.reason };
        if (body.scope === 'course') body.total = v.total; else body.amount = v.amount;
        const r = await api('POST', `/api/payments/${x.id}/fee-change`, body);
        close(); after && after(); sentBox(r);
      });
    },
  });
}

/** After sending: the WhatsApp message to the Admin. */
function sentBox(r) {
  drawer({
    title: 'Request sent',
    body: `<div class="notice">The Admin has it in the app (bell and Today). Send it on WhatsApp too:</div>
      <div class="meet-course pre-line">${esc(r.whatsapp.text)}</div>
      <p class="small muted">Goes to the Admin's WhatsApp number in Settings (${esc(r.whatsapp.phone)}).</p>`,
    foot: '<button class="btn" type="button" data-close>Close</button><button class="btn primary ro-ok" type="button" id="fc-wa">Send to Admin on WhatsApp</button>',
    onMount: (d, close) => d.querySelector('#fc-wa').addEventListener('click', () => { openWhatsApp(r.whatsapp); close(); }),
  });
}

// ---------- Page: #/fee-requests (Admin) and #/fee-requests/:id (Admin, or the rep who asked) ----------
export async function renderFeeRequests(page, { id }) {
  if (id) return renderOne(page, Number(id));
  if (!isAdmin()) { page.innerHTML = stateBox('error', 'Only the Admin sees all fee change requests'); return; }
  const rows = await get('/api/fee-requests');
  page.innerHTML = `<div class="page-head"><div><h1>Fee change requests</h1><div class="sub">Sales ask here when a fee is wrong. Approving changes the fee plan; links made for the old amount are cancelled.</div></div></div>
    ${rows.length ? `<section class="panel"><div class="table-wrap"><table class="bz-t"><thead><tr><th>Student</th><th>Change</th><th>Why</th><th>From</th><th>Status</th><th></th></tr></thead><tbody>
      ${rows.map(r => `<tr><td><a href="#/student/${r.student_id}">${esc(r.student_name)}</a><div class="small muted">${esc(r.course)}</div></td><td>${esc(change(r))}</td><td class="small">${esc(r.reason)}</td>
        <td class="small">${esc(r.requested_by_name || '')}<div class="muted">${esc(fmtStamp(r.requested_at))}</div></td><td><span class="pill ${STATUS_CLS[r.status]}">${esc(r.status)}</span></td>
        <td><a class="btn small ${r.status === 'Pending' ? 'primary' : ''}" href="#/fee-requests/${r.id}">${r.status === 'Pending' ? 'Decide' : 'Open'}</a></td></tr>`).join('')}</tbody></table></div></section>`
      : stateBox('empty', 'No fee change requests', ' Sales ask from Fees to chase or the student page (Change fee…).')}`;
}
const change = r => (r.scope === 'course' ? `Course fee ${inr(r.old_total)} → ${inr(r.new_total)}` : `${whatName(r)}: ${inr(r.old_amount)} → ${inr(r.new_amount)}`);

async function renderOne(page, id) {
  let r;
  try { r = await get(`/api/fee-requests/${id}`); } catch (e) { page.innerHTML = stateBox('error', 'Request not found', e.message); return; }
  const admin = isAdmin(); const pending = r.status === 'Pending';
  const total = r.scope === 'fee' && r.old_total !== r.new_total;
  page.innerHTML = `<div class="page-head"><div><h1>Fee change request</h1><div class="sub"><a href="#/student/${r.student_id}">${esc(r.student_name)}</a> (${esc(r.lead_id)}) · ${esc(r.course)} ${esc(r.class_mode)} · from ${esc(r.requested_by_name || '')}, ${esc(fmtStamp(r.requested_at))}</div></div>
      <div class="actions"><span class="pill ${STATUS_CLS[r.status]}">${esc(r.status)}</span></div></div>
    <section class="panel fc-one">
      <div class="table-wrap"><table class="bz-t"><thead><tr><th></th><th class="n">Now</th><th class="n">Asked</th></tr></thead><tbody>
        ${r.scope === 'fee' ? `<tr><td>${esc(whatName(r))}${r.due_date ? ` <span class="small muted">(due ${esc(fmtDate(r.due_date))})</span>` : ''}</td><td class="n">${esc(inr(r.old_amount))}</td><td class="n"><b>${esc(inr(r.new_amount))}</b></td></tr>` : ''}
        ${r.scope === 'course' || total ? `<tr><td>Course fee</td><td class="n">${esc(inr(r.old_total))}</td><td class="n"><b>${esc(inr(r.new_total))}</b></td></tr>` : ''}
      </tbody></table></div>
      <p><b>Why:</b> ${esc(r.reason)}</p>
      ${r.status !== 'Pending' ? `<p>${esc(r.status)}${r.decided_by_name ? ` by ${esc(r.decided_by_name)}` : ''}${r.decided_at ? `, ${esc(fmtStamp(r.decided_at))}` : ''}${r.approved_amount != null ? ` · <b>${esc(inr(r.approved_amount))}</b>` : ''}${r.decision_note ? ` · “${esc(r.decision_note)}”` : ''}</p>` : ''}
      ${pending && admin ? `<form id="fc-dec" novalidate>
        <div class="grid2"><div class="field"><label for="fc-ok">${r.scope === 'course' ? 'Course fee to approve' : 'Amount to approve'} (₹)</label><input id="fc-ok" name="amount" type="number" min="0" step="1" value="${r.scope === 'course' ? r.new_total : r.new_amount}"><div class="hint">You can approve a different amount.</div></div>
        <div class="field"><label for="fc-note">Note to ${esc((r.requested_by_name || 'the rep').split(' ')[0])}</label><input id="fc-note" name="note" maxlength="500" placeholder="Needed to decline"></div></div>
        <p class="small muted">On approval the fee plan changes, any open payment link for a changed fee is cancelled (Send link to pay makes a new one), the rep is told, and it is kept in the history.</p>
        <div class="row"><button class="btn primary" type="submit">Approve</button><button class="btn" type="button" id="fc-no">Decline</button></div></form>` : ''}
      ${pending && !admin ? `<div class="row"><button class="btn primary ro-ok" type="button" id="fc-wa">Send to Admin on WhatsApp</button><button class="btn" type="button" id="fc-back">Withdraw request</button></div>` : ''}
    </section>`;
  const reload = () => renderOne(page, id);
  const form = page.querySelector('#fc-dec');
  if (form) {
    onSubmit(form, async v => { await api('POST', `/api/fee-requests/${id}/approve`, { amount: v.amount, note: v.note }); toast('Approved: the fee is changed'); reload(); });
    page.querySelector('#fc-no').addEventListener('click', async () => {
      const note = form.querySelector('#fc-note').value.trim();
      if (!note) { toast('Write why in the note first', 'error'); form.querySelector('#fc-note').focus(); return; }
      try { await api('POST', `/api/fee-requests/${id}/decline`, { note }); toast('Declined'); reload(); } catch (e) { toast(e.message, 'error'); }
    });
  }
  page.querySelector('#fc-wa')?.addEventListener('click', () => openWhatsApp(r.whatsapp));
  page.querySelector('#fc-back')?.addEventListener('click', async () => {
    try { await api('POST', `/api/fee-requests/${id}/withdraw`); toast('Request withdrawn'); reload(); } catch (e) { toast(e.message, 'error'); }
  });
}
