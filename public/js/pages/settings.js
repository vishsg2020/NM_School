import { api, get, esc, html, raw, pill, onSubmit, toast, fmtStamp, confirmBox, copyText, fmtMonth, todayLocal } from '../core.js';
import * as users from './users.js';
import * as accessPage from './access.js';
import * as paySettings from './payments-settings.js';
import * as offerSettings from './offers-settings.js';
import * as targetSettings from './targets-settings.js';

const TABS = [['general', 'General'], ['payments', 'Payments & receipts'], ['offers', 'Offers & events'], ['targets', 'Targets & awards'], ['users', 'Users'], ['access', 'Roles & access']];

/** Settings (Admin only): General settings, Users (logins and roles) and Roles & access (what each role can do). */
export async function render(page, ctx) {
  const tab = TABS.some(([k]) => k === ctx.query.tab) ? ctx.query.tab : 'general';
  const sub = document.createElement('div');
  await ({ general: renderGeneral, payments: paySettings.render, offers: offerSettings.render, targets: targetSettings.render, users: users.render, access: accessPage.render })[tab](sub, ctx);
  // The tab's own heading is replaced by the Settings heading; its action buttons move up with it.
  const head = sub.querySelector('.page-head'); const actions = head?.querySelector('.actions'); const subline = head?.querySelector('.sub')?.textContent || '';
  head?.remove();
  page.innerHTML = html`<div class="page-head"><div><h1>Settings</h1><div class="sub">${subline}</div></div><div class="actions" id="set-actions"></div></div>
    <nav class="tabs" aria-label="Settings">${raw(TABS.map(([k, l]) => `<a class="tab ${k === tab ? 'on' : ''}" href="#/settings?tab=${k}" ${k === tab ? 'aria-current="page"' : ''}>${esc(l)}</a>`).join(''))}</nav>`;
  if (actions) page.querySelector('#set-actions').replaceWith(actions);
  page.append(sub);
}

async function renderGeneral(page, { query }) {
  const [dt, g, fb, terms, rem, pay, co, roy, em, ac, rk] = await Promise.all([get('/api/demo-time'), get('/api/settings/google'), get('/api/settings/feedback'), get('/api/settings/terms'), get('/api/settings/reminders'), get('/api/settings/pay-rates'), get('/api/call-options'), get('/api/settings/royalty'), get('/api/settings/email'), get('/api/settings/after-course'), get('/api/settings/at-risk')]);
  const cj = await get('/api/settings/class-join').catch(() => ({ open_minutes: 5 }));
  const wa = await get('/api/wa-rounds/messages').catch(() => null);
  const rate = (k, label) => html`<div class="field"><label for="pr-${k}">${label} (₹)</label><input id="pr-${k}" name="${k}" type="number" min="0" value="${pay.rates[k]}"></div>`;
  const account = g.account_email || g.suggested_account;
  const status = g.connected
    ? (g.last_error ? pill('Needs attention', 'red') : pill('Connected', 'green'))
    : pill('Not connected', 'amber');

  const dtWhen = x => (x ? esc(fmtStamp(x)) : '');
  const dtLast = dt.on ? `On since ${dtWhen(dt.started_at)}${dt.started_by_name ? ' by ' + esc(dt.started_by_name) : ''}`
    : dt.started_at ? `Last demo: ${dtWhen(dt.started_at)}${dt.started_by_name ? ' by ' + esc(dt.started_by_name) : ''}${dt.stopped_at ? ` · stopped ${dtWhen(dt.stopped_at)}` : ''}` : 'Not used yet';
  const c = dt.check || {};
  const demoPanel = `<section class="panel" id="demo-time"><h2>Demo time</h2>
    <div class="demo-stat">${dt.on ? pill('On', 'amber').__raw : pill('Off').__raw}<span class="muted small">${dtLast}${dt.reset_at ? ` · practice data reset ${dtWhen(dt.reset_at)}` : ''}</span></div>
    <p class="small">For training and showing the app. While it is on, <b>everyone</b> works on a separate practice copy with made-up sample data, and nothing anyone does reaches the real data.
      Teachers see a Downtime screen, and so does the family login. Links already sent to parents keep using the real data. Users and Roles &amp; access are locked.
      Google Meet links, payment links and emails are switched off in the demo.</p>
    ${c.ok ? `<p class="small muted">The practice copy carries on from the last demo: ${c.counts.students} students, ${c.counts.leads} leads, ${c.counts.teachers} teachers, ${c.counts.classes} classes.</p>`
      : `<div class="notice error">Demo time can't start: ${esc((c.problems || []).join(' '))}</div>`}
    <div class="row">${dt.on ? '<button class="btn primary" type="button" id="dt-stop">Stop demo</button>' : `<button class="btn primary" type="button" id="dt-start" ${c.ok ? '' : 'disabled'}>Start Demo time</button>`}
      <button class="btn" type="button" id="dt-reset" ${c.ok ? '' : 'disabled'}>Reset practice data</button></div></section>`;
  page.innerHTML = html`<div class="page-head"><div><h1>Settings</h1>
      <div class="sub">Royalty, fee reminders, teacher pay rates, parent feedback, after the course, student page terms and the Google account used for Meet links.</div></div></div>
    ${raw(demoPanel)}
    ${raw(query.google === 'connected' ? '<div class="notice info" role="status">Google account connected. New confirmed pre-tests will get a Meet link.</div>' : '')}
    ${raw(query.google === 'error' ? `<div class="notice error" role="alert">Could not connect Google: ${esc(query.msg || 'unknown error')}</div>` : '')}

    <section class="panel" id="meet-panel"><h2>Google Meet</h2>
      <div class="status-line">${raw(status.__raw)}
        ${raw(g.connected ? `<span>Meetings are made in <strong>${esc(g.account_email || 'the connected account')}</strong> · connected ${esc(fmtStamp(g.connected_at))}</span>` : '<span class="muted">Pre-tests and courses are saved without a Meet link until an account is connected.</span>')}</div>
      ${raw(g.last_error ? `<div class="notice error">${esc(g.last_error)}</div>` : '')}
      <p class="small muted">The app makes the pre-test and course meetings in this account's Google Calendar, each with a Google Meet link. No email invitations are sent; staff share the link on WhatsApp or email.</p>
      <form id="open-form" novalidate><label class="check"><input type="checkbox" name="on" ${g.open_links ? 'checked' : ''} ${g.connected ? '' : 'disabled'}> <b>Open meeting links:</b> anyone with the link joins straight away (no “Ask to join”, nobody has to let them in)</label></form>
      <p class="small muted">Needed because the meetings belong to the academy's Google account, which is usually not in the class to let people in. The app makes each open Meet room itself and puts it on the calendar event. If Google refuses, the reason shows here and that meeting asks to join as before.</p>
      ${raw(g.connected && !g.can_open_links ? '<div class="notice warn small">To make open links, the app needs a new permission: check the Google Meet REST API is enabled (step 3 in the setup below), then click <b>Reconnect Google account</b> and allow “Create Google Meet conferences”.</div>' : '')}
      ${raw(g.open_error ? `<div class="notice error small">Last time a link could not be opened: ${esc(g.open_error)}</div>` : '')}
      <div class="row">
        ${raw(g.client_id && g.has_client_secret ? `<button class="btn ${g.connected && !g.can_open_links ? 'primary' : ''}" type="button" id="connect">${g.connected ? 'Reconnect Google account' : 'Connect Google account'}</button>` : '')}
        ${raw(g.connected && g.can_open_links ? `<button class="btn" type="button" id="open-all" ${g.open_candidates ? '' : 'disabled'}>New open links for the links in use (${g.open_candidates})</button>` : '')}
        ${raw(g.connected ? '<button class="btn danger" type="button" id="disconnect">Disconnect</button>' : '')}
      </div>
      <details class="g-setup" ${g.client_id && g.has_client_secret ? '' : 'open'}><summary><b>Set up (once)</b> <span class="small muted">· ${g.client_id && g.has_client_secret ? 'done ✓' : 'not done yet'} · Google Cloud project, Calendar and Meet APIs, client ID</span></summary>
    
      <p class="small muted">Do this once, signed in to Google as <strong>${account}</strong>. It is free.</p>
      <ol class="steps">
        <li>Open <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noopener">Google Cloud Console → New project</a>. Name it, e.g. <code>Nalla Malayalam Language Academy app</code>, and create it.</li>
        <li>Open <a href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com" target="_blank" rel="noopener">Google Calendar API</a> for that project and click <b>Enable</b>.</li>
        <li>Open <a href="https://console.cloud.google.com/apis/library/meet.googleapis.com" target="_blank" rel="noopener">Google Meet REST API</a> and click <b>Enable</b> (needed for open meeting links).</li>
        <li>Open <a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noopener">Google Auth Platform</a> → <b>Get started</b>. App name <code>Nalla Malayalam Language Academy</code>, support email <code>${account}</code>, audience <b>External</b>, contact email <code>${account}</code>. Agree and create.</li>
        <li>In <b>Data access</b> → <b>Add or remove scopes</b>, add <code>.../auth/calendar.events</code>, <code>.../auth/meetings.space.created</code>, <code>openid</code> and <code>email</code>. Save.</li>
        <li>In <b>Audience</b>, click <b>Publish app</b> so the status is <b>In production</b>. (In “Testing” the connection stops working after 7 days.) Google does not need to review it for this use.</li>
        <li>In <b>Clients</b> → <b>Create client</b>: type <b>Web application</b>. Under <b>Authorized redirect URIs</b> add this address exactly:
          <div class="row"><span class="codeline" id="redir">${g.redirect_uri}</span><button class="btn small" type="button" id="copy-redir">Copy</button></div>
          <span class="small muted">Add the same path for every address the app is opened from (stage and production) so each can connect.</span></li>
        <li>Click <b>Create</b>, then copy the <b>Client ID</b> and <b>Client secret</b> into the form below and save.</li>
        <li>Click <b>Connect Google account</b> above and sign in as <strong>${account}</strong>. Google will say the app is unverified: click <b>Advanced</b> → <b>Go to Nalla Malayalam Language Academy</b>, then allow calendar and Meet settings access.</li>
      </ol>
      <form id="g-form" novalidate>
        <div class="grid2">
          <div class="field"><label for="g-id">Client ID *</label><input id="g-id" name="client_id" value="${g.client_id}" placeholder="…apps.googleusercontent.com" autocomplete="off"></div>
          <div class="field"><label for="g-secret">Client secret ${raw(g.has_client_secret ? '' : '*')}</label><input id="g-secret" name="client_secret" type="password" autocomplete="off" placeholder="${g.has_client_secret ? 'Saved. Leave blank to keep it' : ''}"></div>
        </div>
        <button class="btn" type="submit">Save Google client</button>
      </form>
      </details>
    </section>

    <section class="panel"><h2>Email notifications</h2>
      <form id="em-form" novalidate><label class="check"><input type="checkbox" name="enabled" ${em.enabled ? 'checked' : ''}> Send emails as well as in-app notifications</label></form>
      <p class="small muted">Used for urgent onboarding alerts (to Admin and Manager), flagged or removed students (to Admin), and study material to send (to the Manager). In-app notifications always work.</p>
      ${raw(em.configured ? `<p class="small">Sending from <b>${esc(em.from)}</b>.</p>` : '<div class="notice warn">Not set up yet. Create a free account at resend.com, verify your domain, then add <b>RESEND_API_KEY</b> and <b>EMAIL_FROM</b> (e.g. <code>Nalla Malayalam Language Academy &lt;alerts@yourdomain&gt;</code>) in Netlify → Environment variables, and redeploy.</div>')}
      <div class="row"><button class="btn small" type="button" id="em-test" ${em.configured ? '' : 'disabled'}>Send a test email to me</button></div>
    </section>

    <section class="panel"><h2>Royalty</h2>
      <p class="small muted">Royalty = this % of the Paid fees received (shown on the Dashboard, where payments to the receiver are recorded and he approves each one). A new rate applies from the month you choose; earlier months keep the rate they had.</p>
      <form id="roy-form" novalidate><div class="grid3">
        <div class="field"><label for="roy-from">Applies from *</label><input id="roy-from" name="from" type="month" value="${todayLocal().slice(0, 7)}"></div>
        <div class="field"><label for="roy-rate">Royalty rate (%) *</label><input id="roy-rate" name="rate" type="number" min="0" max="100" step="0.01" value="${roy.rates.at(-1)?.rate ?? ''}"></div>
        <div class="field"><label for="roy-payee">Paid to</label><input id="roy-payee" name="payee" maxlength="100" value="${roy.rates.at(-1)?.payee || ''}" placeholder="e.g. Ajay"></div>
      </div>
      <div class="field"><label for="roy-phone">Their WhatsApp number</label><input id="roy-phone" name="payee_phone" type="tel" maxlength="30" value="${roy.payee_phone || ''}" placeholder="With country code, e.g. +91 98470 12345">
        <div class="hint">Each royalty payment is sent to this number to approve; he types its last 4 digits.</div></div>
      <button class="btn" type="submit">Save royalty</button></form>
      ${raw(roy.rates.length ? `<h3 class="small">Rates so far</h3><ul class="plain small">${[...roy.rates].reverse().map(x => `<li>From ${esc(fmtMonth(x.from))}: <b>${esc(x.rate)}%</b>${x.payee ? ' · ' + esc(x.payee) : ''}</li>`).join('')}</ul>` : '<p class="small"><b>Not set yet.</b> The Dashboard shows the royalty once a rate is saved.</p>')}
    </section>

    <section class="panel"><h2>Fee reminders (WhatsApp)</h2>
      <p class="small muted">Used by “WhatsApp reminder” on the Payments page. You press Send in WhatsApp; the app only records that a reminder went out.
        Words in braces are filled in: {parent} {student} {course} {stage} {amount} {due} {payment_details}.</p>
      <form id="rem-form" novalidate>
        <div class="field"><label for="rem-pd">Payment details shown to parents</label><textarea id="rem-pd" name="payment_details" rows="3" maxlength="500" placeholder="e.g. UPI: yourname@bank · A/c 1234… IFSC …">${rem.payment_details}</textarea>
          <div class="hint">${raw(rem.payment_details ? '' : '<b>Not set yet.</b> Add your UPI ID or bank details so parents know where to pay.')}</div></div>
        <div class="field"><label for="rem-t">Message</label><textarea id="rem-t" name="template" rows="5" maxlength="2000">${rem.template}</textarea></div>
        <div class="field"><label for="rem-aw">Admin's WhatsApp for fee change requests</label><input id="rem-aw" name="admin_whatsapp" type="tel" maxlength="30" value="${rem.admin_whatsapp || ''}" placeholder="+91 96452 09001">
          <div class="hint">When Sales ask to change a fee, “Send to Admin on WhatsApp” opens a chat with this number.</div></div>
        <div class="row"><button class="btn" type="submit">Save reminder settings</button><button class="btn" type="button" id="rem-default">Use the default message</button></div>
      </form>
    </section>

    <section class="panel"><h2>Call options (tele team)</h2>
      <p class="small muted">The choices in “Log a call”, one per line. Not Available, Call Later, Demo requested, Direct admission, Group demo suggested and Not Interested are always kept because they drive the call queues.</p>
      <form id="co-form" novalidate><div class="grid2">
        <div class="field"><label for="co-c">Categories</label><textarea id="co-c" name="categories" rows="6">${co.categories.join('\n')}</textarea></div>
        <div class="field"><label for="co-r">Responses</label><textarea id="co-r" name="responses" rows="9">${co.responses.join('\n')}</textarea></div>
      </div><button class="btn" type="submit">Save call options</button></form>
    </section>

    <section class="panel"><h2>Teacher pay rates</h2>
      <p class="small muted">Used by Teacher pay. A Regular teacher's own salary (Teachers → Edit) replaces the default salary.</p>
      <form id="pay-rates" novalidate>
        <h3 class="small">Regular teachers</h3>
        <div class="grid3">${raw(rate('regular_salary', 'Default monthly salary'))}${raw(rate('regular_1to1', 'Per 1:1 class'))}${raw(rate('regular_3to1', 'Per 3:1 session'))}</div>
        <div class="grid3">${raw(rate('absence_fine', 'Fine per emergency absence (after the first with notice)'))}</div>
        <h3 class="small">Freelance teachers</h3>
        <div class="grid3">${raw(rate('freelance_1to1', 'Per 1:1 class'))}${raw(rate('freelance_3to1', 'Per 3:1 session'))}</div>
        <div class="row"><button class="btn" type="submit">Save pay rates</button></div>
      </form>
    </section>

    <section class="panel"><h2>Parent feedback after classes</h2>
      <p class="small muted">When a class is completed, staff can copy a rating link for the parent (no login). Course feedback after the last class is always available.</p>
      <form id="fb-form" class="row" novalidate>
        <div class="field"><label for="fb-freq">Class feedback links</label><select id="fb-freq" name="frequency">
          ${raw(['every', 'weekly', 'off'].map(v => `<option value="${v}" ${fb.frequency === v ? 'selected' : ''}>${{ every: 'After every class', weekly: 'At most once a week per student', off: 'Off' }[v]}</option>`).join(''))}
        </select></div>
        <button class="btn" type="submit">Save</button>
      </form>
    </section>

    <section class="panel" id="after-course"><h2>After the course</h2>
      <p class="small muted">When a course's last class is completed, the family's student page shows congratulations, the KVS Bundles coupon, the WhatsApp community and a question about events. Staff send the message below from the student profile (and from Today).</p>
      <form id="ac-form" novalidate>
        <div class="grid3">
          <div class="field"><label for="ac-code">KVS Bundles coupon code</label><input id="ac-code" name="coupon_code" maxlength="40" value="${ac.coupon_code}" placeholder="e.g. NMKVS15"><div class="hint">Create the code on the website first. One code for everyone; leave empty for no coupon.</div></div>
          <div class="field"><label for="ac-offer">What it gives</label><input id="ac-offer" name="offer" maxlength="120" value="${ac.offer}" placeholder="15% off any KVS Bundle"></div>
          <div class="field"><label for="ac-days">Use within (days)</label><input id="ac-days" name="valid_days" type="number" min="0" max="365" value="${ac.valid_days}"><div class="hint">0 = no date shown</div></div>
        </div>
        <div class="grid2">
          <div class="field"><label for="ac-shop">KVS Bundles shop link</label><input id="ac-shop" name="shop_url" maxlength="300" value="${ac.shop_url}"></div>
          <div class="field"><label for="ac-comm">WhatsApp community invite link</label><input id="ac-comm" name="community_url" maxlength="300" value="${ac.community_url}" placeholder="https://chat.whatsapp.com/…"><div class="hint">Empty = the community button is hidden.</div></div>
        </div>
        <div class="field"><label for="ac-msg">Course-complete message (WhatsApp)</label><textarea id="ac-msg" name="message" rows="5" maxlength="2000">${ac.message}</textarea>
          <div class="hint">Filled in for each student: {student} {course} {coupon_line} {community_line} {page_link} {coupon_code} {offer} {shop_link} {community_link}. Empty lines are left out.</div></div>
        <label class="check"><input type="checkbox" name="ask_events" ${ac.ask_events ? 'checked' : ''}> Ask families on the student page whether they want to hear about events and workshops (WhatsApp, email or a call)</label>
        <div class="row top-gap"><button class="btn" type="submit">Save</button><button class="btn" type="button" id="ac-default">Use the standard message</button></div>
      </form>
    </section>

    <section class="panel" id="class-join"><h2>Classes: Join button</h2>
      <p class="small muted">On the family home and the student page, the next class shows a countdown. Its Join button opens this many minutes before the class and stays open until the class ends.</p>
      <form id="cj-form" class="row" novalidate>
        <div class="field"><label for="cj-min">Join opens (minutes before)</label><input id="cj-min" name="open_minutes" type="number" min="1" max="30" step="1" value="${cj.open_minutes}" required></div>
        <button class="btn" type="submit">Save</button>
      </form>
    </section>

    <section class="panel" id="at-risk"><h2>At risk of leaving</h2>
      <p class="small muted">A student shows on Today and under Students → At risk with this many signs (or when flagged). Signs: missed classes, fee overdue, a class rated 2★ or less or "would recommend" 6 or less, 1–3 classes left with no renewal (or said "maybe"/"no" to continuing), paused too long.</p>
      <form id="rk-set" novalidate>
        <div class="grid3">
          <div class="field"><label for="rk-m">Missed classes</label><input id="rk-m" name="misses" type="number" min="1" max="20" value="${rk.misses}"></div>
          <div class="field"><label for="rk-w">…in the last (weeks)</label><input id="rk-w" name="weeks" type="number" min="1" max="26" value="${rk.weeks}"></div>
          <div class="field"><label for="rk-f">Fee overdue by (days)</label><input id="rk-f" name="fee_days" type="number" min="1" max="90" value="${rk.fee_days}"></div>
          <div class="field"><label for="rk-p">Paused for (days)</label><input id="rk-p" name="paused_days" type="number" min="1" max="180" value="${rk.paused_days}"></div>
          <div class="field"><label for="rk-n">Signs needed</label><input id="rk-n" name="min_signs" type="number" min="1" max="5" value="${rk.min_signs}"></div>
        </div>
        <button class="btn" type="submit">Save</button>
      </form>
    </section>

    ${raw(wa ? `<section class="panel" id="wa-messages"><h2>WhatsApp messages (to many families)</h2>
      <p class="small muted">The text for the WhatsApp button on Students lists and Calls lists. Fill-ins: ${wa.fill_ins.map(x => `{${x}}`).join(', ')} ({link} is the student page, or the website for a lead). Fees &amp; courses uses the message under Payments &amp; receipts; an own message is typed each time.</p>
      <form id="wa-set" novalidate>
        ${['event', 'renewal', 'after_course'].map(k => `<div class="field"><label for="wa-${k}">${esc(wa.names[k])}</label><textarea id="wa-${k}" name="${k}" rows="3" maxlength="2000">${esc(wa.texts[k])}</textarea></div>`).join('')}
        <div class="row"><button class="btn" type="submit">Save messages</button><button class="btn" type="button" id="wa-default">Use the default text</button></div>
      </form>
    </section>` : '')}

    <section class="panel"><h2>Terms on the student page</h2>
      <p class="small muted">Shown to parents on the student page link (one rule per line, numbered automatically).</p>
      <form id="terms-form" novalidate>
        <div class="field"><label for="terms-t">Terms</label><textarea id="terms-t" name="terms" rows="7" maxlength="3000">${terms.terms}</textarea></div>
        <div class="row"><button class="btn" type="submit">Save terms</button><button class="btn" type="button" id="terms-default">Use the default text</button></div>
      </form>
    </section>`;

  const reload = () => { location.hash = '#/settings'; render(page, { query: {} }); };
  page.querySelector('#copy-redir').addEventListener('click', () => copyText(g.redirect_uri, 'Redirect URI copied'));
  page.querySelector('#connect')?.addEventListener('click', async ev => {
    ev.target.disabled = true;
    try { const r = await api('POST', '/api/settings/google/connect'); location.href = r.url; }
    catch (e) { ev.target.disabled = false; toast(e.message, 'error'); }
  });
  page.querySelector('#open-form input')?.addEventListener('change', async ev => {
    const on = ev.target.checked;
    try { await api('PUT', '/api/settings/google/open-links', { on }); toast(on ? 'New meeting links will be open' : 'New meeting links will ask to join'); reload(); }
    catch (e) { ev.target.checked = !on; toast(e.message, 'error'); }
  });
  page.querySelector('#open-all')?.addEventListener('click', async ev => {
    const ok = await confirmBox({ title: 'Give the links in use new open links?', confirmLabel: 'Make new open links',
      message: `Links made by Google Calendar can't be opened, so each running course and upcoming demo (${g.open_candidates}) gets a new open link. The app, the family app and the teachers see the new link straight away. Families who saved the old link from WhatsApp should get the new one: use "Copy message for family" on the student page. The old links keep working but ask to join.` });
    if (!ok) return;
    ev.target.disabled = true; ev.target.textContent = 'Making new links…';
    try {
      const r = await api('POST', '/api/settings/google/open-existing', {});
      toast(r.failed ? `${r.done} of ${r.total} links made. Google said: ${r.error}` : `${r.done} new open links made`, r.failed ? 'error' : undefined); reload();
    } catch (e) { toast(e.message, 'error'); reload(); }
  });
  page.querySelector('#disconnect')?.addEventListener('click', async () => {
    const ok = await confirmBox({ title: 'Disconnect Google?', message: 'New pre-tests will not get Meet links until an account is connected again. Existing links keep working.', confirmLabel: 'Disconnect', danger: true });
    if (!ok) return;
    await api('DELETE', '/api/settings/google/connection'); toast('Google disconnected'); reload();
  });
  onSubmit(page.querySelector('#ac-form'), async v => { await api('PUT', '/api/settings/after-course', { ...v, ask_events: !!v.ask_events }); toast('After-the-course settings saved'); });
  page.querySelector('#ac-default').addEventListener('click', () => { page.querySelector('#ac-msg').value = ac.default_message; });
  const dtGo = async (url, msg) => { try { await api('POST', url); if (msg) { toast(msg); window.dispatchEvent(new Event('nm:rerender')); } } catch (e) { toast(e.message, 'error'); } };
  page.querySelector('#dt-start')?.addEventListener('click', async () => {
    if (await confirmBox({ title: 'Start Demo time for everyone?', message: 'Everyone signed in moves to the practice copy straight away, and anything they do is practice only. Teachers and the family login see Downtime. Users and Roles &amp; access are locked, and Google Meet links, payment links and emails are switched off, until you press Stop demo. Links already sent to parents keep using the real data.', confirmLabel: 'Start Demo time' })) dtGo('/api/demo-time/start', null);
  });
  page.querySelector('#dt-stop')?.addEventListener('click', async () => {
    if (await confirmBox({ title: 'Stop Demo time?', message: 'Everyone goes back to the real data straight away. The practice data stays for the next demo.', confirmLabel: 'Stop demo' })) dtGo('/api/demo-time/stop', null);
  });
  page.querySelector('#dt-reset')?.addEventListener('click', async () => {
    if (await confirmBox({ title: 'Reset practice data?', message: 'Everything done in the practice copy is removed and the original sample data comes back. The real data is not touched.', confirmLabel: 'Reset practice data', danger: true })) dtGo('/api/demo-time/reset', 'Practice data reset');
  });
  onSubmit(page.querySelector('#cj-form'), async v => { const r = await api('PUT', '/api/settings/class-join', { open_minutes: Number(v.open_minutes) }); toast(`Join opens ${r.open_minutes} minutes before the class`); });
  onSubmit(page.querySelector('#rk-set'), async v => { await api('PUT', '/api/settings/at-risk', v); toast('At-risk settings saved'); });
  if (page.querySelector('#wa-set')) {
    onSubmit(page.querySelector('#wa-set'), async v => { await api('PUT', '/api/settings/wa-messages', v); toast('WhatsApp messages saved'); });
    page.querySelector('#wa-default').addEventListener('click', () => { for (const [k, t] of Object.entries(wa.defaults)) page.querySelector(`#wa-${k}`).value = t; });
  }
  onSubmit(page.querySelector('#terms-form'), async v => { await api('PUT', '/api/settings/terms', v); toast('Terms saved'); });
  page.querySelector('#terms-default').addEventListener('click', () => { page.querySelector('#terms-t').value = terms.default; });
  onSubmit(page.querySelector('#rem-form'), async v => { await api('PUT', '/api/settings/reminders', v); toast('Reminder settings saved'); });
  page.querySelector('#rem-default').addEventListener('click', () => { page.querySelector('#rem-t').value = rem.default_template; });
  onSubmit(page.querySelector('#co-form'), async v => { await api('PUT', '/api/settings/call-options', v); toast('Call options saved'); });
  onSubmit(page.querySelector('#pay-rates'), async v => { await api('PUT', '/api/settings/pay-rates', v); toast('Pay rates saved'); });
  page.querySelector('#em-form [name=enabled]').addEventListener('change', async ev => {
    try { await api('PUT', '/api/settings/email', { enabled: ev.target.checked }); toast(ev.target.checked ? 'Email switched on' : 'Email switched off'); }
    catch (e) { toast(e.message, 'error'); ev.target.checked = !ev.target.checked; }
  });
  page.querySelector('#em-test').addEventListener('click', async () => {
    const r = await api('POST', '/api/settings/email/test', {});
    toast(r.sent ? 'Test email sent: check your inbox' : r.reason, r.sent ? undefined : 'error');
  });
  onSubmit(page.querySelector('#roy-form'), async v => { await api('PUT', '/api/settings/royalty', v); toast('Royalty saved'); reload(); });
  onSubmit(page.querySelector('#fb-form'), async v => { await api('PUT', '/api/settings/feedback', v); toast('Feedback setting saved'); });
  onSubmit(page.querySelector('#g-form'), async v => {
    await api('PUT', '/api/settings/google', v);
    toast('Google client saved'); reload();
  });
}
