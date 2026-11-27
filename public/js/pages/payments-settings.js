// Settings → Payments & receipts (round 3, Admin): business and GST details for receipts, Razorpay setup steps with
// live checks, Go live, and the fee reminder schedule.
import { api, get, esc, html, raw, onSubmit, toast, fmtStamp, confirmBox, copyText, todayLocal, inr } from '../core.js';
import { fillMessage } from '../share.js';

const tick = ok => (ok ? '<span class="st-ok" aria-label="Done">✓</span>' : '<span class="st-todo" aria-label="To do">•</span>');

export async function render(page) {
  const [s, sch, fee] = await Promise.all([get('/api/settings/payments'), get('/api/settings/reminder-schedule'), get('/api/fees')]);
  const fc = fee.card;
  const b = s.business; const k = s.steps; const rz = s.razorpay;
  const hook = `${location.origin}/api/hooks/razorpay`;
  page.innerHTML = html`<div class="page-head"><div><h1>Payments &amp; receipts</h1>
      <div class="sub">Business and GST details for receipts, Razorpay online payments, and when fee reminders go out.</div></div></div>

    <section class="panel" id="fee-box"><h2>Fees</h2>
      <p class="small muted">The admission form works out the course fee from these rates (${esc(fc.package)} × ₹${esc(fc.rate_1to1)} = ${esc(inr(fc.package * fc.rate_1to1))}). Fees already agreed don't change.</p>
      <form id="fees" novalidate>
        <div class="grid3">
          <div class="field"><label for="f-11">One to one (1:1), per class ₹ *</label><input id="f-11" name="rate_1to1" type="number" min="1" inputmode="numeric" value="${fc.rate_1to1}"></div>
          <div class="field"><label for="f-b3">Small batch of 3, per student ₹ *</label><input id="f-b3" name="rate_batch3" type="number" min="1" inputmode="numeric" value="${fc.rate_batch3}"></div>
          <div class="field"><label for="f-b10">Batch of 10, per student ₹ *</label><input id="f-b10" name="rate_batch10" type="number" min="1" inputmode="numeric" value="${fc.rate_batch10}"></div>
        </div>
        <div class="grid3">
          <div class="field"><label for="f-we">Weekend special 1:1, per class ₹ *</label><input id="f-we" name="rate_weekend" type="number" min="1" inputmode="numeric" value="${fc.rate_weekend}"></div>
          <div class="field"><label for="f-out">Outside 9 AM–9 PM (1:1), extra ₹ *</label><input id="f-out" name="outside_extra" type="number" min="0" inputmode="numeric" value="${fc.outside_extra}"></div>
          <div class="field"><label for="f-pkg">Usual package (classes) *</label><input id="f-pkg" name="package" type="number" min="1" max="500" inputmode="numeric" value="${fc.package}"></div>
        </div>
        <div class="grid3"><div class="field"><label for="f-pw">Classes a week *</label><input id="f-pw" name="per_week" type="number" min="1" max="7" inputmode="numeric" value="${fc.per_week}"><div class="hint">Admissions start on Mon–Fri.</div></div></div>
        <fieldset><legend>Courses</legend>
          ${raw(fc.courses.map((c, i) => `<div class="grid-course"><div class="field"><label for="f-cn${i}">${i + 1}. Name</label><input id="f-cn${i}" name="cn${i}" maxlength="60" value="${esc(c.name)}"></div>
            <div class="field"><label for="f-ct${i}">Description <span class="muted small">(optional, goes in the message)</span></label><input id="f-ct${i}" name="ct${i}" maxlength="400" value="${esc(c.text)}"></div></div>`).join(''))}
        </fieldset>
        <fieldset><legend>"Fees &amp; courses" message</legend>
          <div class="field"><label for="f-msg">Message sent to families</label><textarea id="f-msg" name="message" rows="12" maxlength="3000">${fc.message}</textarea>
            <div class="hint">Filled in from the rates above: {rate_1to1} {rate_batch3} {rate_batch10} {rate_weekend} {outside_extra} {package} {package_1to1} {package_batch3} {save_batch3} {per_week} {weeks} {courses} {stories_link}</div></div>
          <div class="row"><button class="btn small" type="button" id="f-reset">Use the standard message</button><button class="btn small" type="button" id="f-preview">Preview</button></div>
          <div class="msg-preview hidden" id="f-prev"></div>
        </fieldset>
        <button class="btn primary" type="submit">Save fees</button>
      </form>
    </section>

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
  const feeBody = v => ({ rate_1to1: v.rate_1to1, rate_batch3: v.rate_batch3, rate_batch10: v.rate_batch10, rate_weekend: v.rate_weekend, outside_extra: v.outside_extra,
    package: v.package, per_week: v.per_week, message: v.message, courses: fc.courses.map((c, i) => ({ key: c.key, name: v['cn' + i], text: v['ct' + i] })) });
  onSubmit(page.querySelector('#fees'), async v => {
    const r = await api('PUT', '/api/settings/fees', feeBody(v));
    toast('Fees saved'); const p = page.querySelector('#f-prev'); p.textContent = r.message; p.classList.remove('hidden');
  });
  page.querySelector('#f-reset').addEventListener('click', () => { page.querySelector('#f-msg').value = fee.default_message; });
  page.querySelector('#f-preview').addEventListener('click', () => {
    const f = page.querySelector('#fees'); const v = Object.fromEntries(new FormData(f));
    const p = page.querySelector('#f-prev'); p.textContent = fillMessage({ ...fc, ...feeBody(v) }, fee.stories_link); p.classList.remove('hidden');
  });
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
