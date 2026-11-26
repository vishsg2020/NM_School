// Settings → Payments & receipts (round 3, Admin): business and GST details for receipts, Razorpay setup steps with
// live checks, Go live, and the fee reminder schedule.
import { api, get, esc, html, raw, onSubmit, toast, fmtStamp, confirmBox, copyText, todayLocal } from '../core.js';

const tick = ok => (ok ? '<span class="st-ok" aria-label="Done">✓</span>' : '<span class="st-todo" aria-label="To do">•</span>');

export async function render(page) {
  const [s, sch] = await Promise.all([get('/api/settings/payments'), get('/api/settings/reminder-schedule')]);
  const b = s.business; const k = s.steps; const rz = s.razorpay;
  const hook = `${location.origin}/api/hooks/razorpay`;
  page.innerHTML = html`<div class="page-head"><div><h1>Payments &amp; receipts</h1>
      <div class="sub">Business and GST details for receipts, Razorpay online payments, and when fee reminders go out.</div></div></div>

    <section class="panel" id="live-box">
      <div class="row"><h2>Online payments</h2><span class="spacer"></span>
        ${raw(s.live.live ? '<span class="pill green">Live</span>' : rz.mode === 'test' ? '<span class="pill amber">Test mode</span>' : '<span class="pill">Not set up</span>')}</div>
      ${raw(s.live.live ? `<p>Families can pay with <b>Pay now</b> on their student page, staff can send payment links, and reminders include the link. Turned on by ${esc(s.live.by || '—')} · ${esc(fmtStamp(s.live.at))}.</p>
        <button class="btn" type="button" id="go-off">Turn online payments off</button>`
    : `<p class="muted">Until you press Go live, nothing changes for families. The Admin can make test links (test keys) to try it.</p>
        <button class="btn primary" type="button" id="go-live" ${s.can_go_live ? '' : 'disabled'}>Go live</button>
        ${s.can_go_live ? '' : '<span class="small muted">Finish steps 1–5 below (with live keys) first.</span>'}`)}
    </section>

    <section class="panel"><h2>Setup steps</h2>
      <ol class="setup-steps">
        <li>${raw(tick(k.business))}<div><b>Business details</b> (below): the name and address on every receipt, and GST if registered.</div></li>
        <li>${raw(tick(k.keys))}<div><b>Razorpay API keys.</b> In Razorpay: <i>Account &amp; Settings → API Keys → Generate key</i> (start with Test mode, later Live mode).
          In Netlify: <i>Site configuration → Environment variables → Add a variable</i>, scope <b>Functions</b>:
          <code>RAZORPAY_KEY_ID</code> and <code>RAZORPAY_KEY_SECRET</code>. Use test keys for the <b>stage</b> branch deploy and live keys for <b>production</b> (Netlify lets a variable have different values per deploy context). Then redeploy.
          ${raw(rz.key_hint ? `<div class="small">Found: <code>${esc(rz.key_hint)}</code> (${esc(rz.mode || 'unknown')} keys)</div>` : '')}</div></li>
        <li>${raw(tick(k.verified))}<div><b>Check the keys.</b> <button class="btn small" type="button" id="rz-check" ${k.keys ? '' : 'disabled'}>Check connection</button>
          ${raw(rz.verified_at && k.verified ? `<span class="small ok-line">✓ Razorpay accepted the keys · ${esc(fmtStamp(rz.verified_at))}</span>` : '')}
          ${raw(rz.error ? `<div class="notice error">${esc(rz.error)}</div>` : '')}</div></li>
        <li>${raw(tick(k.webhook_secret))}<div><b>Webhook</b> (tells the app when a family has paid). In Razorpay: <i>Account &amp; Settings → Webhooks → Add new webhook</i>:
          URL <code>${esc(hook)}</code> <button class="btn small" type="button" id="copy-hook">Copy</button>, a secret you make up, and the events
          <code>payment_link.paid</code>, <code>payment_link.expired</code>, <code>payment_link.cancelled</code>.
          Put the same secret in Netlify as <code>RAZORPAY_WEBHOOK_SECRET</code> and redeploy. Test and Live mode each need their own webhook.
          ${raw(rz.last_webhook_at ? `<div class="small ok-line">✓ Last notice received ${esc(fmtStamp(rz.last_webhook_at))} (${esc(rz.last_webhook_event || '')})</div>` : '<div class="small muted">No notice received yet. Pay a test link to see it arrive here.</div>')}</div></li>
        <li>${raw(tick(k.live_keys))}<div><b>Live keys.</b> When the test payment has worked, finish Razorpay's account activation (KYC), switch the dashboard to <i>Live mode</i>, generate live keys and a live webhook, and put them in Netlify for production.
          For UAE and other families abroad, turn on <i>Account &amp; Settings → International payments</i> (Razorpay reviews this).</div></li>
        <li>${raw(tick(s.live.live))}<div><b>Go live</b> (button above).</div></li>
      </ol>
      <p class="small muted">Razorpay's fee is paid by the academy; families pay exactly the fee (plus GST when GST is added on top). Keys are never stored in the app's database.</p>
    </section>

    <section class="panel"><h2>Business details (receipts)</h2>
      <form id="biz" novalidate>
        <div class="grid2">
          <div class="field"><label for="bz-name">Business name *</label><input id="bz-name" name="legal_name" maxlength="120" value="${b.legal_name}" placeholder="Nalla Malayalam Language Academy"></div>
          <div class="field"><label for="bz-prefix">Receipt prefix</label><input id="bz-prefix" name="receipt_prefix" maxlength="12" value="${b.receipt_prefix}"><div class="hint">Numbers look like ${esc(b.receipt_prefix || 'NMLA')}/2026-27/0001 and restart each April.</div></div>
        </div>
        <div class="field"><label for="bz-addr">Address *</label><textarea id="bz-addr" name="address" rows="2" maxlength="400">${b.address}</textarea></div>
        <div class="grid3">
          <div class="field"><label for="bz-phone">Phone</label><input id="bz-phone" name="phone" maxlength="30" value="${b.phone}"></div>
          <div class="field"><label for="bz-email">Email</label><input id="bz-email" name="email" type="email" maxlength="120" value="${b.email}"></div>
          <div class="field"><label for="bz-web">Website</label><input id="bz-web" name="website" maxlength="120" value="${b.website}"></div>
        </div>
        <fieldset><legend>GST</legend>
          <label class="check"><input type="checkbox" name="gst_registered" id="bz-gst" ${b.gst_registered ? 'checked' : ''}> The academy is GST-registered</label>
          <div id="gst-f" class="${b.gst_registered ? '' : 'hidden'}">
            <div class="grid3">
              <div class="field"><label for="bz-gstin">GSTIN *</label><input id="bz-gstin" name="gstin" maxlength="15" value="${b.gstin}" placeholder="32ABCDE1234F1Z5"></div>
              <div class="field"><label for="bz-gp">GST % *</label><input id="bz-gp" name="gst_percent" type="number" min="0" max="28" step="0.01" value="${b.gst_percent}"></div>
              <div class="field"><label for="bz-gfrom">GST from *</label><input id="bz-gfrom" name="gst_from" type="date" value="${b.gst_from || todayLocal()}"><div class="hint">Fees paid from this date get GST.</div></div>
            </div>
            <div class="grid2">
              <div class="field"><label for="bz-gmode">How GST is charged</label><select id="bz-gmode" name="gst_mode">
                <option value="exclusive" ${b.gst_mode !== 'inclusive' ? 'selected' : ''}>Added on top of the fee (₹4,500 + 18% = ₹5,310)</option>
                <option value="inclusive" ${b.gst_mode === 'inclusive' ? 'selected' : ''}>Included in the fee (₹4,500 includes ₹686 GST)</option></select></div>
              <div class="field"><label for="bz-sac">SAC code</label><input id="bz-sac" name="sac" maxlength="10" value="${b.sac}"><div class="hint">Shown on tax receipts; confirm with your accountant.</div></div>
            </div>
          </div>
        </fieldset>
        <button class="btn primary" type="submit">Save business details</button>
      </form>
    </section>

    <section class="panel"><h2>Fee reminder schedule</h2>
      <form id="sch" novalidate>
        <label class="check"><input type="checkbox" name="enabled" ${sch.enabled ? 'checked' : ''}> Work out each day's reminders (Payments → Reminders due today)</label>
        <div class="grid3 top-gap">
          <div class="field"><label for="sc-b">Days before the due date</label><input id="sc-b" name="before" type="number" min="0" max="30" value="${sch.before}"><div class="hint">0 = none</div></div>
          <div class="field"><label for="sc-a">Days after (overdue)</label><input id="sc-a" name="after" type="number" min="0" max="60" value="${sch.after}"></div>
          <div class="field"><label for="sc-r">Then every … days</label><input id="sc-r" name="repeat" type="number" min="0" max="60" value="${sch.repeat}"><div class="hint">0 = don't repeat</div></div>
        </div>
        <div class="grid3">
          <div class="field"><label class="check top-gap"><input type="checkbox" name="on_due" ${sch.on_due ? 'checked' : ''}> On the due date</label></div>
          <div class="field"><label for="sc-m">Stop after … reminders</label><input id="sc-m" name="max" type="number" min="1" max="20" value="${sch.max}"></div>
          <div class="field"><label class="check top-gap"><input type="checkbox" name="email" ${sch.email ? 'checked' : ''}> Email automatically when the family has an email (from 9 AM)</label></div>
        </div>
        <p class="small muted">The message is the one in General → Fee reminders. Once online payments are live, the payment link is added (or put <code>{pay_link}</code> where you want it).</p>
        <button class="btn primary" type="submit">Save schedule</button>
      </form>
    </section>`;

  if (page.isConnected) page.querySelector('.page-head')?.remove(); // re-rendered inside Settings: keep its heading only
  const reload = () => render(page);
  page.querySelector('#bz-gst').addEventListener('change', e => page.querySelector('#gst-f').classList.toggle('hidden', !e.target.checked));
  page.querySelector('#copy-hook').addEventListener('click', () => copyText(hook, 'Webhook URL copied'));
  onSubmit(page.querySelector('#biz'), async v => {
    const r = await api('PUT', '/api/settings/business', { ...v, gst_registered: !!v.gst_registered });
    toast(r.issued ? `Saved. ${r.issued} receipt${r.issued === 1 ? '' : 's'} issued for paid fees.` : 'Business details saved'); reload();
  });
  onSubmit(page.querySelector('#sch'), async v => {
    await api('PUT', '/api/settings/reminder-schedule', { ...v, enabled: !!v.enabled, on_due: !!v.on_due, email: !!v.email }); toast('Schedule saved');
  });
  page.querySelector('#rz-check')?.addEventListener('click', async ev => {
    ev.target.disabled = true; ev.target.textContent = 'Checking…';
    await api('POST', '/api/settings/razorpay/check', {}).catch(e => toast(e.message, 'error')); reload();
  });
  page.querySelector('#go-live')?.addEventListener('click', async () => {
    if (!(await confirmBox({ title: 'Go live with online payments?', message: 'Families will see Pay now on their student page, staff can send payment links, and fee reminders will include the link. Payments go to your Razorpay account.', confirmLabel: 'Go live' }))) return;
    await api('POST', '/api/settings/payments/live', { live: true }); toast('Online payments are live'); reload();
  });
  page.querySelector('#go-off')?.addEventListener('click', async () => {
    if (!(await confirmBox({ title: 'Turn online payments off?', message: 'Pay now disappears from student pages and reminders go without a link. Links already sent keep working until they expire.', confirmLabel: 'Turn off', danger: true }))) return;
    await api('POST', '/api/settings/payments/live', { live: false }); toast('Online payments are off'); reload();
  });
}
