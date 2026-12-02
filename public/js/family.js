// Family login: sign in with the WhatsApp number and the code from our link; registration form; home for each child.
import { practiceBand, notePractice } from './practice-band.js';
practiceBand(); // a link made during Demo time: yellow "Practice link" band
import { mountStudentPage, payNow } from './student-page.js';
import { mountPushCard, mountPushSettings, turnOff } from './push.js';
import { zoneOptions } from './tz.js';
import { esc, MONTHS } from './shared.js';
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
function signIn(msg) {
  document.body.classList.remove('fam-has-bar');
  tracker.page(null);
  const code = new URLSearchParams(location.search).get('code') || '';
  outBtn.classList.add('hidden'); sub.textContent = 'Family sign-in';
  box.innerHTML = `<form id="si" novalidate>
    <h2 class="fam-h">Sign in</h2>
    <p class="muted">For families of Nalla Malayalam Language Academy.</p>
    ${msg ? `<p class="fb-note">${esc(msg)}</p>` : ''}
    <div class="field"><label for="si-ph">WhatsApp number</label><input id="si-ph" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="With country code, e.g. +971 50 123 4567" required></div>
    <div class="field"><label for="si-code">Sign-in code</label><input id="si-code" name="code" class="fam-code" value="${esc(code.replace(/(.{4})(?=.)/g, '$1 '))}" autocomplete="one-time-code" autocapitalize="characters" required>
      <p class="small muted">${code ? 'Filled in from the link we sent you.' : 'Open the link we sent you on WhatsApp, or type the code from it.'}</p></div>
    <button class="btn primary fb-send" type="submit">Sign in</button>
    <p class="fb-err" id="si-err" role="alert"></p>
    <p class="small muted">You stay signed in on this phone. On a new phone, ask us on WhatsApp for a new link: <a href="https://wa.me/919645209001">+91 96452 09001</a>.</p>
  </form>`;
  const f = box.querySelector('#si');
  f.addEventListener('submit', async ev => {
    ev.preventDefault();
    const btn = f.querySelector('button'); btn.disabled = true; f.querySelector('#si-err').textContent = '';
    try {
      await call('POST', '/api/family/signin', { phone: f.phone.value, code: f.code.value });
      history.replaceState(null, '', '/family'); start();
    } catch (e) { if (e.downtime) return; f.querySelector('#si-err').textContent = e.message; btn.disabled = false; }
  });
  (f.code.value ? f.phone : f.code).focus();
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
    <fieldset class="fam-fs"><legend>Tell you about Nalla Malayalam events and workshops?</legend>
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
      const data = await shrink(file);
      await call('POST', `/api/family/students/${kid.id}/photo`, { mime: 'image/jpeg', data });
      const img = f.querySelector('#pf-img'); img.src = `/api/family/students/${kid.id}/photo?t=${Date.now()}`; img.classList.remove('hidden'); f.querySelector('#pf-av').classList.add('hidden');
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

/** Phone photos are big: resize to 600 px JPEG before upload. */
function shrink(file) {
  return new Promise((ok, no) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 600 / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      ok(c.toDataURL('image/jpeg', 0.85).split(',')[1]);
    };
    img.onerror = () => no(new Error('That photo could not be read. Try a JPG or PNG.'));
    img.src = url;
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

// Fees: one coloured card under the next class — amber when due within a week, red when overdue. Gone once paid.
const FEE_SOON = 7;
function feeCard(el, s, token) {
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
  el.innerHTML = `<section class="fee-card ${red ? 'late' : 'soon'}" role="status"><span class="fee-ic" aria-hidden="true">💳</span>
    <div><b>Fee ${esc(when)} · ₹${total.toLocaleString('en-IN')}${esc(more)}</b>
      <div class="small">${esc(p.stage === 'Extra' ? 'Extra class' : p.stage)}${red ? '. Please pay to keep the classes going.' : ''}</div></div>
    ${s.pay_online ? `<button class="btn primary small" type="button" data-fee-pay="${p.id}">Pay now</button>`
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
  if (fb.course && fb.course.token) parts.push(`<section class="fam-card"><b>Course feedback · ${esc(fb.course.course)}</b><div class="small muted">${esc(kid.name)} finished ${esc(fb.course.course)} with ${esc(fb.course.teacher)}. Two minutes; it helps the teacher.</div>
    <a class="btn primary fam-wide" href="/f/${encodeURIComponent(fb.course.token)}">Give feedback</a></section>`);
  else if (fb.course && fb.course.done) parts.push(`<section class="fam-card"><b>Course feedback · ${esc(fb.course.course)}</b><div class="small">Thank you, your feedback was sent ✓</div></section>`);
  for (const c of fb.leave || []) parts.push(`<section class="fam-card"><b>Teacher on leave · ${esc(day(c.first_at.slice(0, 10)))}</b><div class="small muted">${esc(c.label)}: choose a substitute teacher or moving the class.</div>
    <a class="btn primary fam-wide" href="/c/${encodeURIComponent(c.token)}">Choose</a></section>`);
  const pt = fb.post_test;
  if (pt) parts.push(`<section class="fam-card"><b>Post-test · ${esc(pt.course)}</b><div class="small">${pt.status === 'Done'
    ? `${pt.score != null ? `Score <b>${pt.score}</b> · ` : ''}${esc(pt.level || '')}${pt.done_on ? ` · ${esc(day(pt.done_on))}` : ''}`
    : pt.scheduled_at ? `Scheduled for ${esc(day(pt.scheduled_at.slice(0, 10)))}, ${esc(time12(pt.scheduled_at.slice(11, 16)))} IST` : 'To be scheduled'}</div></section>`);
  if ((fb.ratings || []).length) parts.push(`<section class="fam-card"><b>Your earlier ratings</b><ul class="fam-rates">${fb.ratings.map(r => `<li><span>${esc(day(r.at.slice(0, 10)))}</span><span aria-label="${r.rating} of 5">${stars(r.rating)}</span></li>`).join('')}</ul></section>`);
  if (!parts.length && !kid.rate) parts.push('<p class="muted">Nothing waiting. After each class you can rate it here.</p>');
  return parts.join('');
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
  // Bottom menu: Home · Classes · Fees · Feedback · Me (remembered on this phone; the hash links to a tab).
  const TABS = [['home', '🏠', 'Home'], ['classes', '📅', 'Classes'], ['fees', '💳', 'Fees'], ['feedback', '⭐', 'Feedback'], ['me', '👤', 'Me']];
  const fromHash = location.hash.replace('#', '');
  let tab = TABS.some(t => t[0] === fromHash) ? fromHash : 'home';
  const fb = kid.feedback || { leave: [], ratings: [] };
  const kids = me.students.length > 1 ? `<div class="fam-kids" role="tablist" aria-label="Child">${me.students.map(k => `<button type="button" role="tab" class="fam-kid ${k.id === kid.id ? 'on' : ''}" aria-selected="${k.id === kid.id}" data-kid="${k.id}">${esc(k.name)}${k.waiting ? ' <span class="fam-dot" aria-label="needs you">•</span>' : ''}</button>`).join('')}</div>` : '';
  box.innerHTML = `${kids}<div id="fam-tab"></div>
    <nav class="fam-bar" aria-label="Family menu">${TABS.map(([k, ic, l]) => `<a href="#${k}" data-tab="${k}" ${k === tab ? 'aria-current="page"' : ''}><i aria-hidden="true">${ic}</i>${l}${k === 'feedback' && kid.waiting ? `<b aria-label="${kid.waiting} waiting">${kid.waiting}</b>` : ''}</a>`).join('')}</nav>`;
  document.body.classList.add('fam-has-bar');
  box.querySelectorAll('[data-kid]').forEach(b => b.addEventListener('click', () => home(me, Number(b.dataset.kid))));
  const el = box.querySelector('#fam-tab');
  const page = kid.course ? kid.course.page : null;
  const show = async t => {
    tab = t; tracker.page(`family:${t}`);
    box.querySelectorAll('[data-tab]').forEach(a => a.toggleAttribute('aria-current', a.dataset.tab === t));
    if (t === 'home') {
      el.innerHTML = `<div class="row fam-top"><h2 class="fam-h">${esc(kid.name)}</h2></div>
        <div id="fam-nc"></div><div id="fam-fee"></div><div id="fam-push"></div>${homeScreenTip()}${rateCard(kid)}${notesCard(kid)}<div id="fam-done"></div>`;
      wireRate(el, kid);
      mountPushCard(el.querySelector('#fam-push'), { call, base: '/api/family/push',
        text: `Get a notification when Join opens, when ${kid.course ? esc(kid.course.teacher.split(' ')[0]) : 'the teacher'} starts the class or is running late, and if a class has to move.` });
      el.querySelector('#hs-tip-x')?.addEventListener('click', () => { store.set('fam-hs-tip', '1'); el.querySelector('#hs-tip').remove(); });
      if (page) {
        mountNextClass(el.querySelector('#fam-nc'), page);
        const sp = await mountStudentPage(el.querySelector('#fam-done'), page, { nextCard: false, parts: ['done'] });
        if (sp) feeCard(el.querySelector('#fam-fee'), sp, page);
      } else el.querySelector('#fam-nc').innerHTML = '<p class="muted">The class schedule appears here once the course is set up.</p>';
    } else if (t === 'classes') {
      el.innerHTML = `<h2 class="fam-h">Classes</h2><div id="fam-sp"></div>${historyCard(kid)}`;
      if (page) await mountStudentPage(el.querySelector('#fam-sp'), page, { nextCard: false, parts: ['teacher', 'stats', 'calendar', 'terms'] });
      else el.querySelector('#fam-sp').innerHTML = '<p class="muted">The class schedule appears here once the course is set up.</p>';
    } else if (t === 'fees') {
      el.innerHTML = '<div class="fam-feetab"><h2 class="fam-h">Fees</h2><div id="fam-fee"></div><div id="fam-sp"></div></div>';
      if (page) {
        const sp = await mountStudentPage(el.querySelector('#fam-sp'), page, { nextCard: false, parts: ['fees'] });
        if (sp) feeCard(el.querySelector('#fam-fee'), sp, page);
        if (sp && !(sp.payments || []).length) el.querySelector('#fam-sp').insertAdjacentHTML('afterbegin', '<p class="muted">No fees on record yet.</p>');
        if (sp && !sp.pay_online && (sp.payments || []).some(x => x.status !== 'Paid')) el.insertAdjacentHTML('beforeend', '<p class="small muted">To pay, please WhatsApp us on <a href="https://wa.me/919645209001">+91 96452 09001</a>.</p>');
      } else el.querySelector('#fam-sp').innerHTML = '<p class="muted">No fees on record yet.</p>';
    } else if (t === 'feedback') {
      el.innerHTML = `<h2 class="fam-h">Feedback</h2>${rateCard(kid)}${feedbackCards(kid, fb)}`;
      wireRate(el, kid);
    } else {
      el.innerHTML = `<h2 class="fam-h">Me</h2>
        <section class="fam-me"><b>${esc(me.phone)}</b><div class="small muted">Your sign-in (WhatsApp number)</div></section>
        <div class="fam-me-list">
          <button class="fam-me-row" type="button" id="fam-edit"><span>👤</span><span><b>${esc(kid.name)}'s profile and your details</b><span class="small muted">Name, contact, address, event news</span></span></button>
          <button class="fam-me-row" type="button" id="fam-bell"><span>🔔</span><span><b>Notifications</b><span class="small muted">What this phone is told about</span></span></button>
          <section class="fam-pset hidden" id="fam-pset"><div id="fam-pset-in"></div></section>
          <a class="fam-me-row" href="https://wa.me/919645209001" target="_blank" rel="noopener"><span>💬</span><span><b>WhatsApp us</b><span class="small muted">+91 96452 09001</span></span></a>
          <a class="fam-me-row" href="https://www.nallamalayalam.in/" target="_blank" rel="noopener"><span>🌐</span><span><b>nallamalayalam.in</b><span class="small muted">Books and news</span></span></a>
          <button class="fam-me-row" type="button" id="fam-signout"><span>↩</span><span><b>Sign out</b><span class="small muted">On this phone</span></span></button>
        </div>`;
      el.querySelector('#fam-edit').addEventListener('click', () => profileForm(kid, { registering: false, done: () => start(kid.id) }));
      el.querySelector('#fam-signout').addEventListener('click', () => outBtn.click());
      el.querySelector('#fam-bell').addEventListener('click', () => {
        const p = el.querySelector('#fam-pset'); const open = p.classList.toggle('hidden') === false;
        if (open) mountPushSettings(el.querySelector('#fam-pset-in'), { call, base: '/api/family/push' });
      });
    }
    tracker.seen(box);
  };
  box.querySelector('.fam-bar').addEventListener('click', e => {
    const a = e.target.closest('[data-tab]'); if (!a) return;
    e.preventDefault(); history.replaceState(null, '', `#${a.dataset.tab}`); store.set('fam-tab', a.dataset.tab); show(a.dataset.tab); window.scrollTo(0, 0);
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
// A new link always signs in again (even if this phone is signed in as another family).
if (new URLSearchParams(location.search).get('code')) signIn(); else start();
