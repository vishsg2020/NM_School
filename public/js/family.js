// Family login: sign in with the code from our link and the last 4 digits of the WhatsApp number; registration form; home for each child.
import { practiceBand, notePractice } from './practice-band.js';
practiceBand(); // a link made during Demo time: yellow "Practice link" band
import { mountStudentPage, payNow } from './student-page.js';
import { monitorHtml } from './monitor-view.js';
import { mountPushCard, mountPushSettings, turnOff } from './push.js';
import { zoneOptions } from './tz.js';
import { esc, MONTHS, shrinkPhoto } from './shared.js';
import { createTracker } from './usage.js';
import { mountNextClass } from './next-class.js';

const box = document.getElementById('fam');
const sub = document.getElementById('fam-sub');
const outBtn = document.getElementById('fam-out');
const day = d => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
const time12 = t => { const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const LABELS = ['', 'Poor', 'Not great', 'Okay', 'Good', 'Excellent'];
const ML_HOME = ['Speaks well', 'Speaks a little', "Understands, doesn't speak", 'None'];
// Feature use, counted as the role "Family" (never per family).
const tracker = createTracker({ url: '/api/family/usage', tasks: ['pf'] });
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };

async function call(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app' }, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  notePractice(r);
  const j = await r.json().catch(() => ({}));
  if (r.status === 503 && j.code === 'DOWNTIME') { downtime(); const e = new Error('Downtime'); e.status = 503; e.downtime = true; throw e; }
  if (!r.ok) { const e = new Error(j.error || 'Something went wrong. Please try again.'); e.status = r.status; e.field = j.field; throw e; }
  return j;
}

/** Demo time (staff training): the family login is closed for a short while. Links already sent keep working. */
function downtime() {
  outBtn.classList.add('hidden'); sub.textContent = 'Downtime';
  box.innerHTML = `<div class="fb-done"><div class="fb-big">Downtime</div><p>The family page is closed for a short while. Please try again a little later.</p>
    <p class="small muted">Questions? WhatsApp <a href="https://wa.me/919645209001">+91 96452 09001</a>.</p>
    <button class="btn primary fb-send" type="button" id="dt-retry">Try again</button></div>`;
  box.querySelector('#dt-retry').addEventListener('click', () => location.reload());
}

// ---------- Sign in ----------
const WA_US = '<a href="https://wa.me/919645209001">+91 96452 09001</a>';
/** From a link: the number shows only its country code and the family types its last 4 digits. Without a link: number + code. */
async function signIn(msg) {
  document.body.classList.remove('fam-has-bar');
  tracker.page(null);
  const code = new URLSearchParams(location.search).get('code') || '';
  outBtn.classList.add('hidden'); sub.textContent = 'Family sign-in';
  let link = null;
  if (code) {
    try { link = await call('GET', '/api/family/link?code=' + encodeURIComponent(code)); } catch (e) { if (e.downtime) return; link = null; }
    // This phone is already signed in to this family: tapping the link again just opens the family page.
    if (link && link.state === 'signed_in') { history.replaceState(null, '', '/family'); return start(); }
    if (link && (link.state === 'used' || link.state === 'expired')) {
      box.innerHTML = `<div class="fam-used"><h2 class="fam-h">${link.state === 'used' ? 'This link was used already' : 'This link has expired'}</h2>
        <p>${link.state === 'used' ? 'Each link signs in one phone.' : 'Links work for a few days only.'} To use the app on this phone:</p>
        <p><b>On a phone that is signed in:</b> Me → <b>Sign in on another phone</b>, and send the link to this phone.</p>
        <p><b>Or</b> ask us for a new link:</p>
        <a class="btn primary fb-send" href="https://wa.me/919645209001" target="_blank" rel="noopener">WhatsApp us · +91 96452 09001</a></div>`;
      return;
    }
  }
  const quick = link && link.state === 'ok';
  const who = quick && link.children.length ? `${link.children.join(' and ')}'s family · ` : '';
  box.innerHTML = `<form id="si" novalidate>
    <h2 class="fam-h">Sign in</h2>
    <p class="muted">${esc(who)}Nalla Malayalam Language Academy</p>
    ${msg ? `<p class="fb-note">${esc(msg)}</p>` : ''}
    ${quick ? `<div class="field"><span class="label">Your WhatsApp number</span><div class="fam-mask">${esc(link.number)}</div>
        <label for="si-d0">Type its last 4 digits</label>
        <div class="fam-d4" role="group" aria-label="Last 4 digits">${[0, 1, 2, 3].map(i => `<input id="si-d${i}" inputmode="numeric" maxlength="1" autocomplete="off" aria-label="Digit ${i + 1}">`).join('')}</div></div>
      <input type="hidden" name="code" value="${esc(code)}"><p class="fam-ok small">✓ Code from the link filled in</p>`
    : `<div class="field"><label for="si-ph">WhatsApp number</label><input id="si-ph" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="With country code, e.g. +971 50 123 4567" required></div>
    <div class="field"><label for="si-code">Sign-in code</label><input id="si-code" name="code" class="fam-code" value="${esc(code.replace(/(.{4})(?=.)/g, '$1 '))}" autocomplete="one-time-code" autocapitalize="characters" required>
      <p class="small muted">Open the link we sent you on WhatsApp, or type the code from it.</p></div>`}
    <button class="btn primary fb-send" type="submit">Sign in</button>
    <p class="fb-err" id="si-err" role="alert"></p>
    <p class="small muted">You stay signed in on this phone. Tapping the link again later just opens your page. Questions? WhatsApp ${WA_US}.</p>
  </form>`;
  const f = box.querySelector('#si');
  const digits = [...f.querySelectorAll('.fam-d4 input')];
  // One digit per box: typing moves on, backspace moves back, pasting 4 digits fills them all.
  digits.forEach((d, i) => {
    d.addEventListener('input', () => {
      const v = d.value.replace(/\D/g, '');
      if (v.length > 1) { v.slice(0, 4 - i).split('').forEach((x, k) => { digits[i + k].value = x; }); digits[Math.min(3, i + v.length - 1)].focus(); }
      else { d.value = v; if (v && i < 3) digits[i + 1].focus(); }
      if (digits.every(x => x.value)) f.requestSubmit();
    });
    d.addEventListener('keydown', e => { if (e.key === 'Backspace' && !d.value && i > 0) { digits[i - 1].focus(); digits[i - 1].value = ''; } });
  });
  f.addEventListener('submit', async ev => {
    ev.preventDefault();
    const btn = f.querySelector('button'); f.querySelector('#si-err').textContent = '';
    const last4 = digits.map(x => x.value).join('');
    if (quick && last4.length < 4) { f.querySelector('#si-err').textContent = 'Type the last 4 digits of your WhatsApp number'; digits.find(x => !x.value).focus(); return; }
    btn.disabled = true;
    try {
      await call('POST', '/api/family/signin', quick ? { code: f.code.value, last4 } : { phone: f.phone.value, code: f.code.value });
      history.replaceState(null, '', '/family'); start();
    } catch (e) {
      if (e.downtime) return;
      f.querySelector('#si-err').textContent = e.message; btn.disabled = false;
      if (quick) { digits.forEach(x => { x.value = ''; }); digits[0].focus(); }
    }
  });
  if (quick) digits[0].focus(); else (f.code.value ? f.phone : f.code).focus();
}

/** Me → Sign in on another phone: the phones signed in, and a link for one more. */
async function otherPhones(el) {
  el.innerHTML = '<p class="small muted">Loading…</p>';
  let d; try { d = await call('GET', '/api/family/phones'); } catch (e) { el.innerHTML = `<p class="fb-err">${esc(e.message)}</p>`; return; }
  const ago = at => `${day(at.slice(0, 10))}`;
  el.innerHTML = `<p>Send a link to the other phone (for example the other parent). It works once, for 2 days.
      On that phone: open the link and type the last 4 digits of <b>this</b> WhatsApp number (…${esc(d.last4)}).</p>
    <div class="fam-ph-acts"><button class="btn primary fb-send" type="button" id="ph-wa">Send on WhatsApp</button><button class="btn fb-send" type="button" id="ph-copy">Copy link</button></div>
    <p class="fb-err" id="ph-err" role="alert"></p>
    <p class="small"><b>Signed in (${d.phones.length} of ${d.max}):</b> ${d.phones.map(p => `${esc(p.device)}${p.this_phone ? ' (this phone)' : ` · last used ${esc(ago(p.last_seen))}`}`).join(' · ')}</p>
    ${d.phones.length > 1 ? '<button class="btn fb-send" type="button" id="ph-out">Sign out the other phones</button>' : ''}
    <p class="small muted">Up to ${d.max} phones: when another one signs in, the phone used longest ago is signed out.</p>`;
  const err = el.querySelector('#ph-err');
  const make = async () => { err.textContent = ''; try { return await call('POST', '/api/family/phones/link'); } catch (e) { err.textContent = e.message; return null; } };
  el.querySelector('#ph-wa').addEventListener('click', async () => { const l = await make(); if (l) window.open(`https://wa.me/?text=${encodeURIComponent(l.message)}`, '_blank', 'noopener'); });
  el.querySelector('#ph-copy').addEventListener('click', async ev => {
    const l = await make(); if (!l) return;
    try { await navigator.clipboard.writeText(l.message); ev.target.textContent = 'Copied ✓'; } catch { err.textContent = l.url; }
  });
  el.querySelector('#ph-out')?.addEventListener('click', async () => {
    try { await call('POST', '/api/family/phones/sign-out-others'); otherPhones(el); } catch (e) { err.textContent = e.message; }
  });
}

// ---------- Registration / profile form ----------
async function profileForm(kid, { registering, done }) {
  document.body.classList.remove('fam-has-bar');
  const p = await call('GET', `/api/family/students/${kid.id}/profile`);
  const chips = (name, list, sel, type = 'radio') => list.map(([v, l]) => `<label class="fam-chip"><input type="${type}" name="${name}" value="${esc(v)}" ${[].concat(sel || []).includes(v) ? 'checked' : ''}><span>${esc(l)}</span></label>`).join('');
  const sel = (name, list, v) => `<select name="${name}" id="pf-${name}"><option value="">—</option>${list.map(x => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>`;
  const pre = v => (registering && v ? ' fam-pre' : '');
  box.innerHTML = `<form id="pf" novalidate>
    <h2 class="fam-h">${registering ? `Welcome, ${esc(kid.name)}'s family` : `${esc(kid.name)}'s profile`}</h2>
    <p class="muted">${registering ? "Please check the details we have and fill in what's missing. Takes 2 minutes." : 'Changes are saved to your record with us.'}</p>
    ${registering ? '<p class="small fam-legend"><span class="fam-pre-dot"></span> Filled in from admission</p>' : ''}
    <h3 class="fam-sec">Learner</h3>
    <div class="fam-photo"><img id="pf-img" alt="" class="${p.has_photo ? '' : 'hidden'}" src="${p.has_photo ? `/api/family/students/${kid.id}/photo?t=${Date.now()}` : ''}"><span class="fam-av ${p.has_photo ? 'hidden' : ''}" id="pf-av" aria-hidden="true">☺</span>
      <div><label class="btn small" for="pf-file">${p.has_photo ? 'Change photo' : 'Add photo'}</label><input type="file" id="pf-file" accept="image/jpeg,image/png,image/webp" class="sr-only">
      <p class="small muted">Shown to the teacher and our team.</p></div></div>
    <div class="grid2"><div class="field"><label for="pf-first_name">First name *</label><input id="pf-first_name" name="first_name" class="${pre(p.first_name)}" value="${esc(p.first_name)}" maxlength="60" required></div>
      <div class="field"><label for="pf-last_name">Last name</label><input id="pf-last_name" name="last_name" class="${pre(p.last_name)}" value="${esc(p.last_name)}" maxlength="60"></div></div>
    <div class="grid2"><div class="field"><label for="pf-dob">Date of birth</label><input id="pf-dob" name="dob" type="date" class="${pre(p.dob)}" value="${esc(p.dob)}"></div>
      <div class="field"><label for="pf-gender">Gender</label>${sel('gender', ['Female', 'Male', 'Prefer not to say'], p.gender).replace('<select', `<select class="${pre(p.gender)}"`)}</div></div>
    <fieldset class="fam-fs"><legend>Malayalam at home</legend><div class="fam-chips">${chips('ml_home', ML_HOME.map(x => [x, x]), p.ml_home)}</div></fieldset>
    <h3 class="fam-sec">Parent / contact</h3>
    <div class="grid2"><div class="field"><label for="pf-parent_name">Parent name *</label><input id="pf-parent_name" name="parent_name" class="${pre(p.parent_name)}" value="${esc(p.parent_name)}" maxlength="80" required></div>
      <div class="field"><label for="pf-parent_relationship">Relationship</label>${sel('parent_relationship', ['Mother', 'Father', 'Guardian', 'Other'], p.parent_relationship).replace('<select', `<select class="${pre(p.parent_relationship)}"`)}</div></div>
    <div class="field"><label>WhatsApp number (your sign-in)</label><div class="fam-locked">${esc(p.phone)} <span class="small muted">🔒 ask us to change</span></div></div>
    <div class="field"><label for="pf-email">Email</label><input id="pf-email" name="email" type="email" class="${pre(p.email)}" value="${esc(p.email)}" maxlength="120"></div>
    <div class="field"><label for="pf-instagram">Instagram (optional)</label><input id="pf-instagram" name="instagram" value="${esc(p.instagram)}" maxlength="40" placeholder="@username"></div>
    <div class="grid2"><div class="field"><label for="pf-location">City, country</label><input id="pf-location" name="location" class="${pre(p.location)}" value="${esc(p.location)}" maxlength="80"></div>
      <div class="field"><label for="pf-family_tz">Time zone</label><select id="pf-family_tz" name="family_tz" class="${pre(p.family_tz)}">${zoneOptions(p.family_tz)}</select></div></div>
    <div class="field"><label for="pf-address">Postal address (for the book set)</label><textarea id="pf-address" name="address" class="${pre(p.address)}" maxlength="300" rows="2">${esc(p.address)}</textarea></div>
    <fieldset class="fam-fs"><legend>Tell you about Nalla Malayalam Language Academy events and workshops?</legend>
      <div class="fam-chips">${chips('events_optin', [['yes', 'Yes'], ['no', 'No']], p.events_optin)}</div>
      <div class="fam-chips ${p.events_optin === 'yes' ? '' : 'hidden'}" id="pf-ch">${chips('events_channels', [['whatsapp', 'WhatsApp'], ['email', 'Email'], ['call', 'Call']], p.events_channels.length ? p.events_channels : ['whatsapp'], 'checkbox')}</div></fieldset>
    ${p.course ? `<h3 class="fam-sec">Course <span class="muted">(set by us)</span></h3><p class="fb-note">${esc(p.course.course)} · ${p.course.class_mode === '1:1' ? 'One to one' : 'Batch of ' + esc(p.course.class_mode.split(':')[0])} · ${p.course.total_classes} classes<br>Teacher ${esc(p.course.teacher)}</p>` : ''}
    <label class="check fam-check"><input type="checkbox" name="photo_consent" ${p.photo_consent ? 'checked' : ''}> Photos of class work may be shared in our stories (no names)</label>
    ${registering ? '<label class="check fam-check"><input type="checkbox" name="terms" required> I agree to the terms and class rules on the class page *</label>' : ''}
    <button class="btn primary fb-send" type="submit">${registering ? 'Save and continue' : 'Save changes'}</button>
    ${registering ? '' : '<button class="btn fb-send" type="button" id="pf-cancel">Back</button>'}
    <p class="fb-err" id="pf-err" role="alert"></p></form>`;
  const f = box.querySelector('#pf');
  tracker.page('family:profile'); tracker.taskOpen('pf', f);
  f.querySelectorAll('[name=events_optin]').forEach(r => r.addEventListener('change', () => f.querySelector('#pf-ch').classList.toggle('hidden', f.events_optin.value !== 'yes')));
  f.querySelector('#pf-cancel')?.addEventListener('click', () => { tracker.taskClose(); done(); });
  f.querySelector('#pf-file').addEventListener('change', async ev => {
    const file = ev.target.files[0]; if (!file) return;
    const err = f.querySelector('#pf-err'); err.textContent = '';
    try {
      const data = await shrinkPhoto(file, 600);
      await call('POST', `/api/family/students/${kid.id}/photo`, { mime: 'image/jpeg', data });
      const img = f.querySelector('#pf-img'); img.src = `/api/family/students/${kid.id}/photo?t=${Date.now()}`; img.classList.remove('hidden'); f.querySelector('#pf-av').classList.add('hidden'); f.querySelector('label[for=pf-file]').textContent = 'Change photo';
    } catch (e) { err.textContent = e.message; }
  });
  f.addEventListener('submit', async ev => {
    ev.preventDefault();
    const btn = f.querySelector('[type=submit]'); btn.disabled = true; f.querySelector('#pf-err').textContent = '';
    const fd = new FormData(f); const v = Object.fromEntries(fd);
    v.events_channels = fd.getAll('events_channels'); v.photo_consent = !!fd.get('photo_consent'); v.terms = !!fd.get('terms');
    tracker.taskSubmit('pf');
    try { await call('PUT', `/api/family/students/${kid.id}/profile`, v); tracker.taskSaved('pf'); done(true); }
    catch (e) { window.dispatchEvent(new CustomEvent('nm:form-error', { detail: { id: 'pf', field: e.field } })); f.querySelector('#pf-err').textContent = e.message; btn.disabled = false; }
  });
}

// ---------- Home ----------
function rateCard(kid) {
  const r = kid.rate; if (!r) return '';
  return `<section class="fam-rate" id="fam-rate"><b>How was ${r.today ? "today's" : "yesterday's"} class?</b>
    <div class="small">${esc(day(r.at.slice(0, 10)))}, ${esc(time12(r.at.slice(11, 16)))} IST · ${esc(r.teacher)}</div>
    <fieldset class="fb-stars"><legend class="sr-only">Rate the class</legend><div class="stars-row">${[1, 2, 3, 4, 5].map(n => `<label><input type="radio" name="rate" value="${n}"><span aria-hidden="true">★</span><span class="sr-only">${n} – ${LABELS[n]}</span></label>`).join('')}</div>
    <div class="stars-say" aria-live="polite"></div></fieldset>
    <textarea name="comment" maxlength="1000" rows="2" placeholder="Anything to tell us? (optional)" class="hidden"></textarea>
    <button class="btn primary small hidden" type="button" id="rate-send">Send</button><p class="fb-err" id="rate-err" role="alert"></p></section>`;
}
function notesCard(kid) {
  if (!kid.notes.length) return '';
  return `<section class="fam-notes"><h2>Teacher's notes</h2>${kid.notes.map(n => `<div class="fam-note"><div class="small muted">${esc(day(n.at.slice(0, 10)))} · ${esc(n.teacher)}</div>
    ${n.parent_note ? `<div>“${esc(n.parent_note)}”</div>` : ''}${n.topics ? `<div class="small"><b>Covered:</b> ${esc(n.topics)}</div>` : ''}${n.homework ? `<div class="small"><b>Homework:</b> ${esc(n.homework)}</div>` : ''}</div>`).join('')}</section>`;
}

// "Add to Home Screen": the family home opens like an app. Shown until dismissed, and not when already opened from the icon.
function homeScreenTip() {
  const standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
  if (standalone || store.get('fam-hs-tip')) return '';
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  return `<section class="hs-tip" id="hs-tip"><b>Keep this on your phone like an app</b>
    <p class="small">${ios ? 'Tap the Share button <span aria-hidden="true">⬆︎</span>, then <b>Add to Home Screen</b>.' : 'Tap the menu <span aria-hidden="true">⋮</span>, then <b>Add to Home screen</b> (or Install app).'}</p>
    <button type="button" class="hs-x" id="hs-tip-x" aria-label="Hide this tip">✕</button></section>`;
}

// Device check: a card on Home until the family has done it (Dec 2026). Opens the same check page as the WhatsApp link.
function deviceCard(kid) {
  const d = kid.device;
  if (!d || d.done_at || !kid.course) return '';
  return `<section class="fee-card fee-dev" role="status"><span class="fee-ic" aria-hidden="true">💻</span>
    <div><b>Check your phone or laptop · 2 minutes</b><div class="small">Camera, microphone, sound and internet, before ${esc(kid.name)}'s classes. This card goes once it's done.</div></div>
    <a class="btn primary small" href="/d/${esc(d.token)}?from=app">Start check</a></section>`;
}

// Fees: one coloured card under the next class — amber when due within a week, red when overdue. Gone once paid.
const FEE_SOON = 7;
function feeCard(el, s, token) {
  if (!el) return; // the family moved to another tab while it loaded
  const open = (s.payments || []).filter(p => p.status === 'Pending' || p.status === 'Overdue');
  const days = d => Math.round((Date.parse(d + 'T00:00:00Z') - Date.parse(s.today + 'T00:00:00Z')) / 864e5);
  const late = open.filter(p => p.status === 'Overdue' || days(p.date) < 0);
  const soon = open.filter(p => !late.includes(p) && days(p.date) <= FEE_SOON);
  const p = late[0] || soon[0];
  if (!p) { el.innerHTML = ''; return; }
  const n = days(p.date); const red = late.includes(p);
  const total = (red ? late : soon).reduce((a, x) => a + Number(x.amount), 0);
  const more = (red ? late : soon).length > 1 ? ` (${(red ? late : soon).length} fees)` : '';
  const when = red ? (n < 0 ? `overdue by ${-n} day${n === -1 ? '' : 's'}` : 'overdue') : n === 0 ? 'due today' : n === 1 ? 'due tomorrow' : `due on ${day(p.date)}`;
  const wa = `https://wa.me/919645209001?text=${encodeURIComponent(`Hi, about ${String(s.student || 'my child').split(' ')[0]}'s fee (${when}).`)}`;
  el.innerHTML = `<section class="fee-card ${red ? 'fee-late' : 'fee-soon'}" role="status"><span class="fee-ic" aria-hidden="true">💳</span>
    <div><b>Fee ${esc(when)} · ₹${total.toLocaleString('en-IN')}${esc(more)}</b>
      <div class="small">${esc(p.label || (p.stage === 'Extra' ? 'Extra class' : 'Course fee'))}${red ? '. Please pay to keep the classes going.' : ''}</div></div>
    ${p.can_pay ? `<button class="btn primary small" type="button" data-fee-pay="${p.id}">Pay now</button>`
      : `<a class="btn small" href="${esc(wa)}" target="_blank" rel="noopener">WhatsApp us</a>`}</section>`;
  el.querySelector('[data-fee-pay]')?.addEventListener('click', ev => payNow(token, p.id, ev.currentTarget));
}

// Rate today's (or yesterday's) class right here; a low rating alerts the team.
function wireRate(root, kid) {
  const rc = root.querySelector('#fam-rate'); if (!rc) return;
  const labels = rc.querySelectorAll('.stars-row label');
  rc.querySelectorAll('[name=rate]').forEach(inp => inp.addEventListener('change', () => {
    const n = Number(inp.value); labels.forEach((l, i) => l.classList.toggle('on', i < n));
    rc.querySelector('.stars-say').textContent = LABELS[n];
    rc.querySelector('textarea').classList.remove('hidden'); rc.querySelector('#rate-send').classList.remove('hidden');
  }));
  rc.querySelector('#rate-send').addEventListener('click', async ev => {
    const n = rc.querySelector('[name=rate]:checked'); if (!n) return;
    ev.target.disabled = true;
    try {
      await call('POST', `/api/family/classes/${kid.rate.class_id}/feedback`, { rating: Number(n.value), comment: rc.querySelector('textarea').value });
      rc.innerHTML = '<b>Thank you!</b> <span class="small">Your rating was sent to our team.</span>';
      kid.rate = null; kid.waiting = Math.max(0, (kid.waiting || 1) - 1);
    } catch (e) { rc.querySelector('#rate-err').textContent = e.message; ev.target.disabled = false; }
  });
}

// Classes tab: what was covered and the homework, class by class.
/** The report card after the post-test (only once the Manager has approved it). */
const SKILL_NAMES = { speaking: 'Speaking', listening: 'Listening', reading: 'Reading', writing: 'Writing', vocabulary: 'Vocabulary', effort: 'Effort', homework: 'Homework' };
function reportCard(kid) {
  const r = kid.feedback && kid.feedback.report; if (!r) return '';
  const rows = Object.keys(SKILL_NAMES).filter(k => r.ratings && r.ratings[k]).map(k => `<div><span>${SKILL_NAMES[k]}</span><span class="rc-s" aria-label="${r.ratings[k]} of 5">${'★'.repeat(r.ratings[k])}<i>${'★'.repeat(5 - r.ratings[k])}</i></span></div>`).join('');
  return `<section class="fam-item rc-card"><b>${esc(r.course)} · well done, ${esc(kid.name)}! 🎉</b>
    <div class="rc-top">${r.score != null ? `<div><span class="rc-big">${r.score}</span><span class="small muted"> / 100</span><div class="small muted">post-test${r.done_on ? ` · ${esc(day(r.done_on))}` : ''}</div></div>` : ''}
      <div><b>${esc(r.level || '')}</b>${r.next_step ? `<div class="small muted">Next: ${esc(r.next_step)}</div>` : ''}</div></div>
    ${rows ? `<div class="rc-grid">${rows}</div>` : ''}
    ${r.strengths ? `<div class="rc-box"><div class="q">Strengths</div>${esc(r.strengths)}</div>` : ''}
    ${r.work_next ? `<div class="rc-box"><div class="q">Work on next</div>${esc(r.work_next)}</div>` : ''}
    ${r.teacher ? `<div class="small muted">From ${esc(r.teacher)}</div>` : ''}</section>`;
}

function historyCard(kid) {
  const h = kid.history || [];
  if (!h.length) return '';
  return `<section class="fam-notes"><h2>Class by class</h2>${h.map(n => `<div class="fam-note"><div class="small muted">${esc(day(n.at.slice(0, 10)))} · ${esc(n.teacher)}</div>
    ${n.parent_note ? `<div>“${esc(n.parent_note)}”</div>` : ''}<div class="small"><b>Covered:</b> ${esc(n.topics || '—')}</div><div class="small"><b>Homework:</b> ${esc(n.homework || 'none')}</div></div>`).join('')}</section>`;
}

// Feedback tab: course feedback, leave choices, the post-test result and earlier ratings (everything we used to send as
// separate links). Course feedback and leave choices open their own short page.
function feedbackCards(kid, fb) {
  const stars = n => '★'.repeat(n) + '☆'.repeat(5 - n);
  const parts = [];
  if (fb.course && fb.course.token) parts.push(`<section class="fam-item"><b>Course feedback · ${esc(fb.course.course)}</b><div class="small muted">${esc(kid.name)} finished ${esc(fb.course.course)} with ${esc(fb.course.teacher)}. Two minutes; it helps the teacher.</div>
    <a class="btn primary fam-wide" href="/f/${encodeURIComponent(fb.course.token)}">Give feedback</a></section>`);
  else if (fb.course && fb.course.done) parts.push(`<section class="fam-item"><b>Course feedback · ${esc(fb.course.course)}</b><div class="small">Thank you, your feedback was sent ✓</div></section>`);
  for (const c of fb.leave || []) parts.push(`<section class="fam-item"><b>Teacher on leave · ${esc(day(c.first_at.slice(0, 10)))}</b><div class="small muted">${esc(c.label)}: choose a substitute teacher or moving the class.</div>
    <a class="btn primary fam-wide" href="/c/${encodeURIComponent(c.token)}">Choose</a></section>`);
  const pt = fb.post_test;
  if (pt) parts.push(`<section class="fam-item"><b>Post-test · ${esc(pt.course)}</b><div class="small">${pt.status === 'Done'
    ? `${pt.score != null ? `Score <b>${pt.score}</b> · ` : ''}${esc(pt.level || '')}${pt.done_on ? ` · ${esc(day(pt.done_on))}` : ''}`
    : pt.scheduled_at ? `Scheduled for ${esc(day(pt.scheduled_at.slice(0, 10)))}, ${esc(time12(pt.scheduled_at.slice(11, 16)))} IST` : 'To be scheduled'}</div></section>`);
  if ((fb.ratings || []).length) parts.push(`<section class="fam-item"><b>Your earlier ratings</b><ul class="fam-rates">${fb.ratings.map(r => `<li><span>${esc(day(r.at.slice(0, 10)))}</span><span aria-label="${r.rating} of 5">${stars(r.rating)}</span></li>`).join('')}</ul></section>`);
  if (!parts.length && !kid.rate) parts.push('<p class="muted">Nothing waiting. After each class you can rate it here.</p>');
  return parts.join('');
}

// Bottom menu icons (line drawings, 24×24).
const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
  classes: '<rect x="3" y="4.5" width="18" height="16" rx="2.5"/><path d="M3 9h18M8 2.5v4M16 2.5v4"/><circle cx="12" cy="14.5" r="1.6"/>',
  offers: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
  feedback: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
  me: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
};
const icon = k => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[k]}</svg>`;

// Me → Fees row: a red "Due" tag when a fee is overdue or due within a week (known once the home tab has loaded it).
function dueTag(sp) {
  if (!sp) return '';
  const lim = new Date(Date.parse(sp.today + 'T00:00:00Z') + FEE_SOON * 864e5).toISOString().slice(0, 10);
  const due = (sp.payments || []).some(p => p.status === 'Overdue' || (p.status === 'Pending' && p.date <= lim));
  return due ? '<span class="fam-me-tag">Due</span>' : '';
}

// Offers tab: refer a friend, events ("I'm interested"), the family's own gift coupon, other offers and the books.
const whenEvent = at => `${new Date(at.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}, ${time12(at.slice(11, 16))} IST`;
function offersCards(o) {
  if (!o) return '<p class="muted">Offers could not be loaded. Please try again a little later.</p>';
  const parts = [];
  if (o.referral) parts.push(`<section class="fam-oc hero"><span class="fam-k">Refer a friend</span>
    <h3>Give ${o.referral.friend_pct}% off${o.referral.reward ? `, get a ₹${Number(o.referral.reward).toLocaleString('en-IN')} book coupon` : ''}</h3>
    <div class="small">When a family you refer joins, they get ${o.referral.friend_pct}% off their first course${o.referral.reward ? ` and you get a ₹${Number(o.referral.reward).toLocaleString('en-IN')} Nalla Malayalam book coupon` : ''}.</div>
    <a class="btn" href="https://wa.me/?text=${encodeURIComponent(o.referral.message)}" target="_blank" rel="noopener">Share on WhatsApp</a></section>`);
  for (const x of o.offers.filter(v => v.kind === 'event')) parts.push(`<section class="fam-oc"><span class="fam-k">Event · ${esc(whenEvent(x.event_at))}</span><h3>${esc(x.title)}</h3>
    ${x.body ? `<div class="small muted">${esc(x.body)}</div>` : ''}
    <button class="btn ${x.interested ? 'on' : 'primary'}" type="button" data-int="${x.id}" aria-pressed="${x.interested}">${x.interested ? "✓ You're interested" : "I'm interested"}</button>
    ${x.link_url ? `<a class="small" href="${esc(x.link_url)}" target="_blank" rel="noopener">${esc(x.link_label || 'More')} ↗</a>` : ''}</section>`);
  for (const g of o.gifts) parts.push(`<section class="fam-oc"><span class="fam-k">Your gift · ${esc(g.child)}</span><h3>${esc(g.offer)}</h3>
    <div class="fam-gift-code">${esc(g.code)}</div><div class="small muted">${g.valid_until ? `Use by ${esc(day(g.valid_until))} ${esc(g.valid_until.slice(0, 4))} at ` : 'Use it at '}<a href="${esc(g.shop_url)}" target="_blank" rel="noopener">${esc(g.shop_url.replace(/^https?:\/\//, ''))}</a></div></section>`);
  for (const x of o.offers.filter(v => v.kind !== 'event')) parts.push(`<section class="fam-oc"><span class="fam-k">${x.kind === 'offer' ? 'Offer' : 'News'}</span><h3>${esc(x.title)}</h3>
    ${x.body ? `<div class="small muted">${esc(x.body)}</div>` : ''}${x.link_url ? `<a class="btn primary" href="${esc(x.link_url)}" target="_blank" rel="noopener">${esc(x.link_label || 'See more')} ↗</a>` : ''}</section>`);
  if (o.shop_url) parts.push(`<section class="fam-oc"><span class="fam-k">Books</span><h3>Nalla Malayalam books</h3><div class="small muted">The books our classes use, delivered in India and abroad.</div>
    <a class="btn primary" href="${esc(o.shop_url)}" target="_blank" rel="noopener">See the books ↗</a></section>`);
  return parts.join('');
}
function wireOffers(root, o) {
  root.querySelectorAll('[data-int]').forEach(b => b.addEventListener('click', async () => {
    const x = o.offers.find(v => v.id === Number(b.dataset.int)); const want = !x.interested;
    b.disabled = true;
    try {
      await call('POST', `/api/family/offers/${x.id}/interest`, { interested: want });
      x.interested = want; b.setAttribute('aria-pressed', String(want));
      b.classList.toggle('on', want); b.classList.toggle('primary', !want);
      b.textContent = want ? "✓ You're interested" : "I'm interested";
    } catch (e) { b.insertAdjacentHTML('afterend', `<p class="fb-err">${esc(e.message)}</p>`); }
    b.disabled = false;
  }));
}

// Feedback tab: thank the teacher (appreciation badges, no money) and rate the team (salesperson, Project Manager).
async function teamCards(el, kid) {
  const box = el.querySelector('#fam-team'); if (!box) return;
  let t;
  try { t = await call('GET', `/api/family/students/${kid.id}/team`); } catch { return; }
  const parts = [];
  if (t.teacher) parts.push(t.teacher.sent
    ? `<section class="fam-oc"><span class="fam-k">Thank your teacher</span><b>You thanked ${esc(t.teacher.full_name)} this month ✓</b><div class="small muted">She sees it on her page. Thank you!</div></section>`
    : `<section class="fam-oc" id="fam-badge"><span class="fam-k">Thank your teacher</span><h3>Give ${esc(t.teacher.full_name)} a spot award</h3>
      <div class="small muted">Pick what made the classes special. ${esc(t.teacher.full_name)} sees it on her page.</div>
      <div class="fam-badges" role="group" aria-label="What made the classes special">${t.badges.map(([k, l]) => `<button type="button" class="fam-chip" data-badge="${k}" aria-pressed="false">${esc(l)}</button>`).join('')}</div>
      <textarea rows="2" maxlength="300" placeholder="A thank-you note (optional)" aria-label="A thank-you note (optional)"></textarea>
      <button class="btn primary" type="button" id="badge-send">Send the award</button><p class="fb-err" id="badge-err"></p></section>`);
  const who = [['sales', t.sales, 'Helped you join'], ['pm', t.pm, 'Project Manager · looks after your classes']].filter(x => x[1]);
  if (who.length) parts.push(`<section class="fam-oc" id="fam-rt"><span class="fam-k">Rate our team</span>
    ${who.map(([role, p, sub]) => `<div class="fam-who"><span class="fam-av" aria-hidden="true">${esc(p.name.slice(0, 1))}</span><div><b>${esc(p.name)}</b><div class="small muted">${esc(sub)}</div>
      <div class="fam-stars" role="radiogroup" aria-label="Stars for ${esc(p.name)}" data-role="${role}" data-val="${p.stars || 0}">${[1, 2, 3, 4, 5].map(n => `<button type="button" role="radio" aria-checked="${n === p.stars}" aria-label="${n} of 5" data-n="${n}" class="${n <= (p.stars || 0) ? 'on' : ''}">★</button>`).join('')}</div>
      <input type="text" maxlength="500" placeholder="A comment (optional)" aria-label="Comment for ${esc(p.name)}" data-c="${role}" value="${esc(p.comment || '')}"></div></div>`).join('')}
    <button class="btn primary" type="button" id="rt-send">${who.some(x => x[1].stars) ? 'Update ratings' : 'Send ratings'}</button><p class="fb-err" id="rt-err"></p></section>`);
  box.innerHTML = parts.join('');
  const bd = box.querySelector('#fam-badge');
  bd?.querySelectorAll('[data-badge]').forEach(b => b.addEventListener('click', () => { const on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', String(on)); b.classList.toggle('on', on); }));
  bd?.querySelector('#badge-send').addEventListener('click', async ev => {
    const badges = [...bd.querySelectorAll('[data-badge][aria-pressed=true]')].map(b => b.dataset.badge);
    if (!badges.length) { bd.querySelector('#badge-err').textContent = 'Pick at least one.'; return; }
    ev.target.disabled = true;
    try {
      await call('POST', `/api/family/students/${kid.id}/badge`, { badges, note: bd.querySelector('textarea').value });
      bd.innerHTML = `<span class="fam-k">Thank your teacher</span><b>Sent! ${esc(t.teacher.full_name)} will see it on her page 🏆</b>`;
    } catch (e) { bd.querySelector('#badge-err').textContent = e.message; ev.target.disabled = false; }
  });
  const rt = box.querySelector('#fam-rt');
  rt?.querySelectorAll('.fam-stars').forEach(g => g.querySelectorAll('[data-n]').forEach(b => b.addEventListener('click', () => {
    const n = Number(b.dataset.n); g.dataset.val = n;
    g.querySelectorAll('[data-n]').forEach(x => { x.classList.toggle('on', Number(x.dataset.n) <= n); x.setAttribute('aria-checked', String(Number(x.dataset.n) === n)); });
  })));
  rt?.querySelector('#rt-send').addEventListener('click', async ev => {
    const ratings = [...rt.querySelectorAll('.fam-stars')].filter(g => Number(g.dataset.val)).map(g => ({ role: g.dataset.role, stars: Number(g.dataset.val), comment: rt.querySelector(`[data-c=${g.dataset.role}]`).value }));
    if (!ratings.length) { rt.querySelector('#rt-err').textContent = 'Tap the stars first.'; return; }
    ev.target.disabled = true;
    try { await call('POST', `/api/family/students/${kid.id}/team-rating`, { ratings }); rt.querySelector('#rt-err').textContent = ''; ev.target.textContent = 'Thank you! ✓'; }
    catch (e) { rt.querySelector('#rt-err').textContent = e.message; ev.target.disabled = false; }
  });
}

async function home(me, kidId) {
  outBtn.classList.remove('hidden');
  const kid = me.students.find(k => k.id === kidId) || me.students[0];
  store.set('fam-kid', String(kid.id));
  if (!kid.registered) {
    sub.textContent = 'Registration';
    return profileForm(kid, { registering: true, done: () => start(kid.id) });
  }
  sub.textContent = 'Family';
  tracker.taskClose();
  // Floating bottom menu: Home · Classes · Offers · Feedback · Me (the hash links to a tab; #fees opens Fees, under Me).
  const TABS = [['home', 'Home'], ['classes', 'Classes'], ['offers', 'Offers'], ['feedback', 'Feedback'], ['me', 'Me']];
  const VIEWS = [...TABS.map(t => t[0]), 'fees', 'progress'];
  const fromHash = location.hash.replace('#', '');
  let tab = VIEWS.includes(fromHash) ? fromHash : 'home';
  const fb = kid.feedback || { leave: [], ratings: [] };
  const offers = await call('GET', '/api/family/offers').catch(() => null);
  const seenOffers = () => Number(store.get('fam-offers-seen') || 0);
  const newOffers = () => (offers ? offers.offers.filter(o => o.id > seenOffers()).length : 0);
  const badge = k => {
    const n = k === 'feedback' ? kid.waiting : k === 'offers' ? newOffers() : 0;
    return n ? `<b aria-label="${n} new">${n}</b>` : '';
  };
  const kids = me.students.length > 1 ? `<div class="fam-kids" role="tablist" aria-label="Child">${me.students.map(k => `<button type="button" role="tab" class="fam-kid ${k.id === kid.id ? 'on' : ''}" aria-selected="${k.id === kid.id}" data-kid="${k.id}">${esc(k.name)}${k.waiting ? ' <span class="fam-dot" aria-label="needs you">•</span>' : ''}</button>`).join('')}</div>` : '';
  box.innerHTML = `${kids}<div id="fam-tab"></div>
    <nav class="fam-bar" aria-label="Family menu">${TABS.map(([k, l]) => `<a href="#${k}" data-tab="${k}">${icon(k)}${l}<span class="fam-badge">${badge(k)}</span></a>`).join('')}</nav>`;
  document.body.classList.add('fam-has-bar');
  box.querySelectorAll('[data-kid]').forEach(b => b.addEventListener('click', () => home(me, Number(b.dataset.kid))));
  const el = box.querySelector('#fam-tab');
  const page = kid.course ? kid.course.page : null;
  let spData = null; // the student page data, once loaded (for the Due tag on Me)
  const go = t => { history.replaceState(null, '', `#${t}`); show(t); window.scrollTo(0, 0); };
  const show = async t => {
    tab = t; tracker.page(`family:${t}`);
    const on = t === 'fees' || t === 'progress' ? 'me' : t; // Fees and the progress page live under Me
    box.querySelectorAll('[data-tab]').forEach(a => a.toggleAttribute('aria-current', a.dataset.tab === on));
    if (t === 'home') {
      el.innerHTML = `<div class="row fam-top"><h2 class="fam-h">${esc(kid.name)}</h2></div>
        <div id="fam-nc"></div>${deviceCard(kid)}<div id="fam-fee"></div><div id="fam-push"></div>${homeScreenTip()}${rateCard(kid)}${notesCard(kid)}<div id="fam-done"></div>`;
      wireRate(el, kid);
      mountPushCard(el.querySelector('#fam-push'), { call, base: '/api/family/push',
        text: `Get a notification when Join opens, when ${kid.course ? esc(kid.course.teacher.split(' ')[0]) : 'the teacher'} starts the class or is running late, and if a class has to move.` });
      el.querySelector('#hs-tip-x')?.addEventListener('click', () => { store.set('fam-hs-tip', '1'); el.querySelector('#hs-tip').remove(); });
      if (page) {
        mountNextClass(el.querySelector('#fam-nc'), page);
        const sp = await mountStudentPage(el.querySelector('#fam-done'), page, { nextCard: false, parts: ['done'] });
        if (sp) { spData = sp; feeCard(el.querySelector('#fam-fee'), sp, page); }
      } else el.querySelector('#fam-nc').innerHTML = '<p class="muted">The class schedule appears here once the course is set up.</p>';
    } else if (t === 'classes') {
      el.innerHTML = `<h2 class="fam-h">Classes</h2>${reportCard(kid)}<div id="fam-sp"></div>${historyCard(kid)}`;
      if (page) await mountStudentPage(el.querySelector('#fam-sp'), page, { nextCard: false, parts: ['teacher', 'stats', 'calendar', 'terms'] });
      else el.querySelector('#fam-sp').innerHTML = '<p class="muted">The class schedule appears here once the course is set up.</p>';
    } else if (t === 'fees') {
      el.innerHTML = '<button type="button" class="fam-back" id="fam-back">‹ Me</button><div class="fam-feetab"><h2 class="fam-h">Fees</h2><div id="fam-fee"></div><div id="fam-sp"></div></div>';
      el.querySelector('#fam-back').addEventListener('click', () => go('me'));
      if (page) {
        const sp = await mountStudentPage(el.querySelector('#fam-sp'), page, { nextCard: false, parts: ['fees'] });
        if (sp) spData = sp;
        if (sp) feeCard(el.querySelector('#fam-fee'), sp, page);
        if (sp && !(sp.payments || []).length) el.querySelector('#fam-sp').insertAdjacentHTML('afterbegin', '<p class="muted">No fees on record yet.</p>');
        if (sp && !sp.pay_online && (sp.payments || []).some(x => x.status !== 'Paid')) el.insertAdjacentHTML('beforeend', '<p class="small muted fam-paywa">To pay, please WhatsApp us on <a href="https://wa.me/919645209001">+91 96452 09001</a>.</p>');
      } else el.querySelector('#fam-sp').innerHTML = '<p class="muted">No fees on record yet.</p>';
    } else if (t === 'offers') {
      el.innerHTML = `<h2 class="fam-h">Offers &amp; events</h2>${offersCards(offers)}`;
      wireOffers(el, offers);
      if (offers && offers.offers.length) store.set('fam-offers-seen', String(Math.max(seenOffers(), ...offers.offers.map(o => o.id))));
      box.querySelector('[data-tab=offers] .fam-badge').innerHTML = '';
    } else if (t === 'feedback') {
      el.innerHTML = `<h2 class="fam-h">Feedback</h2>${rateCard(kid)}${feedbackCards(kid, fb)}<div id="fam-team"></div>`;
      wireRate(el, kid);
      if (kid.course) await teamCards(el, kid);
    } else if (t === 'progress') {
      el.innerHTML = `<button type="button" class="fam-back" id="fam-back">‹ Me</button><h2 class="fam-h">Progress page</h2>
        <p class="small muted">The same page grandparents or a sponsor see, without signing in.</p>
        ${kid.progress ? `<div class="row fam-prog-act"><a class="btn primary small" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(`${kid.name}'s Malayalam classes at Nalla Malayalam Language Academy: ${location.origin}/m/${kid.progress}`)}">Share on WhatsApp</a><button class="btn small" type="button" id="fam-prog-copy">Copy link</button></div>` : ''}
        <div id="fam-prog" class="fam-prog"><p class="muted">Loading…</p></div>`;
      el.querySelector('#fam-back').addEventListener('click', () => go('me'));
      el.querySelector('#fam-prog-copy')?.addEventListener('click', async ev => {
        try { await navigator.clipboard.writeText(`${location.origin}/m/${kid.progress}`); ev.target.textContent = 'Copied ✓'; } catch { ev.target.textContent = `${location.origin}/m/${kid.progress}`; }
      });
      const pg = el.querySelector('#fam-prog');
      if (!kid.progress) pg.innerHTML = '<p class="muted">The progress page is switched off for your family. Ask us on WhatsApp if you would like it.</p>';
      else {
        try {
          const r = await fetch(`/api/public/monitor/${encodeURIComponent(kid.progress)}`, { headers: { 'X-Requested-With': 'nm-app' } });
          if (!r.ok) throw new Error();
          pg.innerHTML = monitorHtml(await r.json());
        } catch { pg.innerHTML = '<p class="muted">Could not load the progress page. Please try again.</p>'; }
      }
    } else {
      // Me: tiles (Dec 2026). Fees carries a Due tag; the device check, progress page and class group have their own tiles.
      const dv = kid.device;
      const tile = (id, ic, title, sub, cls = '', extra = '', href = '') => href
        ? `<a class="fam-tile ${cls}" href="${esc(href)}" target="_blank" rel="noopener"><span class="fam-tile-ic" aria-hidden="true">${ic}</span><b>${title}</b><small>${sub}</small>${extra}</a>`
        : `<button class="fam-tile ${cls}" type="button" id="${id}"><span class="fam-tile-ic" aria-hidden="true">${ic}</span><b>${title}</b><small>${sub}</small>${extra}</button>`;
      const due = dueTag(spData);
      el.innerHTML = `<h2 class="fam-h">Me</h2>
        <div class="fam-tiles">
          ${tile('fam-fees', '💳', 'Fees', 'What is due, Pay now and receipts', due ? 'red' : '', due)}
          ${tile('fam-progress', '📈', 'Progress page', 'Classes and topics · share with grandparents')}
          ${kid.class_group ? tile('', '👥', 'Class group', `WhatsApp group${kid.course ? ` with ${esc(kid.course.teacher.split(' ')[0])}` : ''}`, 'blue', '', kid.class_group) : ''}
          ${dv ? tile('', '💻', 'Device check', dv.done_at ? `Done ${esc(day(dv.done_at.slice(0, 10)))} · check again` : 'Not done yet · 2 minutes', dv.done_at ? 'blue' : 'gold', '', `/d/${dv.token}?from=app`) : ''}
          ${tile('fam-edit', '👤', `${esc(kid.name)}'s profile`, 'Your details, contact and event news', 'gold')}
          ${tile('fam-bell', '🔔', 'Notifications', 'What this phone is told about')}
          ${tile('fam-phones', '📱', 'Another phone', 'Sign in on a second phone')}
          ${tile('', '💬', 'WhatsApp us', '+91 96452 09001', '', '', 'https://wa.me/919645209001')}
          ${tile('', '🌐', 'nallamalayalam.in', 'Books and news', 'wide', '', 'https://www.nallamalayalam.in/')}
        </div>
        <section class="fam-pset hidden" id="fam-ph"><div id="fam-ph-in"></div></section>
        <section class="fam-pset hidden" id="fam-pset"><div id="fam-pset-in"></div></section>
        <div class="fam-me-foot"><span class="small muted">Signed in as <b>${esc(me.phone)}</b></span><button class="linkbtn" type="button" id="fam-signout">Sign out</button></div>`;
      el.querySelector('#fam-edit').addEventListener('click', () => profileForm(kid, { registering: false, done: () => start(kid.id) }));
      el.querySelector('#fam-signout').addEventListener('click', () => outBtn.click());
      el.querySelector('#fam-fees').addEventListener('click', () => go('fees'));
      el.querySelector('#fam-progress').addEventListener('click', () => go('progress'));
      el.querySelector('#fam-phones').addEventListener('click', () => {
        const p = el.querySelector('#fam-ph'); if (p.classList.toggle('hidden') === false) { otherPhones(el.querySelector('#fam-ph-in')); p.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
      });
      el.querySelector('#fam-bell').addEventListener('click', () => {
        const p = el.querySelector('#fam-pset'); const open = p.classList.toggle('hidden') === false;
        if (open) { mountPushSettings(el.querySelector('#fam-pset-in'), { call, base: '/api/family/push' }); p.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
      });
    }
    tracker.seen(box);
  };
  box.querySelector('.fam-bar').addEventListener('click', e => {
    const a = e.target.closest('[data-tab]'); if (!a) return;
    e.preventDefault(); go(a.dataset.tab);
  });
  await show(tab);
}

async function start(kidId) {
  try {
    const me = await call('GET', '/api/family/me');
    if (!me.students.length) { box.innerHTML = '<div class="fb-done"><div class="fb-big">No classes yet</div><p>Please ask us on WhatsApp: +91 96452 09001.</p></div>'; outBtn.classList.remove('hidden'); return; }
    await home(me, kidId || Number(store.get('fam-kid')) || null);
  } catch (e) {
    if (e.downtime) return;
    if (e.status === 401) return signIn();
    box.innerHTML = `<p class="fb-err">${esc(e.message)}</p>`;
  }
}

outBtn.addEventListener('click', async () => { await turnOff(call, '/api/family/push').catch(() => {}); await call('POST', '/api/family/signout').catch(() => {}); signIn('You are signed out.'); });
// A link: the sign-in page (or straight to the family page when this phone is already signed in to that family).
if (new URLSearchParams(location.search).get('code')) signIn(); else start();
