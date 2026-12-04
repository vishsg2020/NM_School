// Teacher registration (/teacher-join): the WhatsApp number and the code from the Nalla Malayalam Language Academy team, then five short
// steps: about you, what you teach, your hours, for our website (optional), documents and login. Each step is saved
// when the teacher taps Next, so they can stop and come back with the same code within 7 days.
import { practiceBand, notePractice } from './practice-band.js';
import { esc, shrinkPhoto } from './shared.js';
import { mountHours } from './hours-picker.js';
practiceBand();

const box = document.getElementById('tj');
const sub = document.getElementById('tj-sub');
const STEPS = [['about', 'About you'], ['teach', 'What you teach'], ['hours', 'Your hours'], ['website', 'For our website'], ['finish', 'Documents & login']];

async function call(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app' }, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  notePractice(r);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'Something went wrong. Please try again.'); e.status = r.status; throw e; }
  return j;
}

let me = null; let step = 0;

async function start(fresh) {
  try { me = await call('GET', '/api/teacher-join/me'); } catch (e) { if (e.status === 401) return join(); box.innerHTML = `<p class="fb-err">${esc(e.message)}</p>`; return; }
  sub.textContent = `Teacher registration · ${me.teacher.name}`;
  const done = Math.min(me.steps_done || 0, STEPS.length - 1);
  if (!done || fresh) return show(done);
  // Opened again after saving some steps: carry on where they stopped.
  const first = String(me.teacher.name).split(' ')[0];
  box.innerHTML = `<h2 class="fam-h">Welcome back, ${esc(first)}</h2>
    <p>You finished ${done} of ${STEPS.length} steps. Carry on where you stopped.</p>
    <div class="tj-steps" aria-hidden="true">${STEPS.map((_, k) => `<span class="${k < done ? 'on' : ''}"></span>`).join('')}</div>
    <button class="btn primary tj-wide tj-gap" type="button" id="tj-go">Continue: ${esc(STEPS[done][1].toLowerCase())}</button>
    <button class="btn tj-wide tj-gap" type="button" id="tj-top">Look over from step 1</button>`;
  box.querySelector('#tj-go').addEventListener('click', () => show(done));
  box.querySelector('#tj-top').addEventListener('click', () => show(0));
}

const WA = '<a href="https://wa.me/919645209001" target="_blank" rel="noopener">+91 96452 09001</a>';
async function join(msg) {
  const code = new URLSearchParams(location.search).get('code') || '';
  sub.textContent = 'Teacher registration';
  let link = null;
  if (code) { try { link = await call('GET', '/api/teacher-join/link?code=' + encodeURIComponent(code)); } catch { link = null; } }
  // This phone already has the registration open: carry on.
  if (link && link.state === 'signed_in') { history.replaceState(null, '', location.pathname); return start(); }
  if (link && link.state === 'finished') {
    box.innerHTML = `<div class="fam-used"><h2 class="fam-h">Your registration is finished</h2>
      <p>Thank you${link.name ? ', ' + esc(link.name) : ''}. The Nalla Malayalam Language Academy team is checking your details.</p>
      <p>Your login works once the Manager starts you teaching. Use the email and password you chose.</p>
      <a class="btn primary tj-wide" href="/">Open the app and sign in</a>
      <p class="small muted">Questions? WhatsApp ${WA}</p></div>`;
    return;
  }
  if (link && link.state === 'expired') {
    box.innerHTML = `<div class="fam-used"><h2 class="fam-h">This link has expired</h2>
      <p>Registration links work for 7 days. What you saved is kept: ask us for a new link and carry on from there.</p>
      <a class="btn primary tj-wide" href="https://wa.me/919645209001" target="_blank" rel="noopener">WhatsApp us · +91 96452 09001</a></div>`;
    return;
  }
  const quick = link && link.state === 'ok';
  box.innerHTML = `<h2 class="fam-h">Join as a teacher</h2>
    <p class="muted">${quick && link.name ? `Namaskaram ${esc(link.name)} · ` : ''}Nalla Malayalam Language Academy</p>
    ${msg ? `<p class="fb-err">${esc(msg)}</p>` : ''}
    <form id="tj-join" novalidate>
      ${quick ? `<div class="field"><span class="label">Your WhatsApp number</span><div class="fam-mask">${esc(link.number)}</div>
          <label for="tj-d0">Type its last 4 digits</label>
          <div class="fam-d4" role="group" aria-label="Last 4 digits">${[0, 1, 2, 3].map(i => `<input id="tj-d${i}" inputmode="numeric" maxlength="1" autocomplete="off" aria-label="Digit ${i + 1}">`).join('')}</div></div>
        <input type="hidden" name="code" value="${esc(code)}"><p class="fam-ok small">✓ Registration code from the link filled in</p>`
      : `<p class="small muted">Type your WhatsApp number and the code the Nalla Malayalam Language Academy team sent you.</p>
      <div class="field"><label for="tj-ph">Your WhatsApp number</label><input id="tj-ph" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="With country code, e.g. +91 98470 12345" required></div>
      <div class="field"><label for="tj-code">Registration code</label><input id="tj-code" name="code" class="fam-code" value="${esc(code.replace(/(.{4})(?=.)/g, '$1 '))}" autocomplete="one-time-code" autocapitalize="characters" required></div>`}
      <p class="fb-err" id="tj-err" role="alert"></p>
      <button class="btn primary tj-wide" type="submit">Continue</button>
    </form>
    <p class="small muted">No code, or it has expired? WhatsApp us: ${WA}</p>`;
  const f = box.querySelector('#tj-join');
  const digits = [...f.querySelectorAll('.fam-d4 input')];
  digits.forEach((d, i) => {
    d.addEventListener('input', () => {
      const v = d.value.replace(/\D/g, '');
      if (v.length > 1) { v.slice(0, 4 - i).split('').forEach((x, k) => { digits[i + k].value = x; }); digits[Math.min(3, i + v.length - 1)].focus(); }
      else { d.value = v; if (v && i < 3) digits[i + 1].focus(); }
      if (digits.every(x => x.value)) f.requestSubmit();
    });
    d.addEventListener('keydown', e => { if (e.key === 'Backspace' && !d.value && i > 0) { digits[i - 1].focus(); digits[i - 1].value = ''; } });
  });
  f.addEventListener('submit', async e => {
    e.preventDefault(); const b = f.querySelector('button'); const err = box.querySelector('#tj-err'); err.textContent = '';
    const last4 = digits.map(x => x.value).join('');
    if (quick && last4.length < 4) { err.textContent = 'Type the last 4 digits of your WhatsApp number'; digits.find(x => !x.value).focus(); return; }
    b.disabled = true;
    try { await call('POST', '/api/teacher-join/start', quick ? { code: f.code.value, last4 } : { phone: f.phone.value, code: f.code.value }); history.replaceState(null, '', location.pathname); await start(); }
    catch (er) { err.textContent = er.message; b.disabled = false; if (quick) { digits.forEach(x => { x.value = ''; }); digits[0].focus(); } }
  });
  if (quick) digits[0].focus();
}

const chips = (name, list, chosen) => `<div class="tj-chips" role="group">${list.map(v => `<label class="tj-chip"><input type="checkbox" name="${name}" value="${esc(v)}" ${chosen.includes(v) ? 'checked' : ''}><span>${esc(v)}</span></label>`).join('')}</div>`;
const sel = (name, list, v, empty = 'Choose') => `<select id="tj-${name}" name="${name}"><option value="">${empty}</option>${list.map(x => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>`;
const split = v => String(v || '').split(',').filter(Boolean);
const val = v => esc(v == null ? '' : v);

function frame(i, body) {
  const [, title] = STEPS[i];
  box.innerHTML = `<div class="tj-steps" aria-hidden="true">${STEPS.map((_, k) => `<span class="${k <= i ? 'on' : ''}"></span>`).join('')}</div>
    <div class="small muted">Step ${i + 1} of ${STEPS.length} · ${esc(title)}</div>
    <h2 class="fam-h tj-h">${esc(title)}</h2>
    <form id="tj-form" novalidate>${body}
      <p class="fb-err" id="tj-err" role="alert"></p>
      <div class="tj-nav">${i ? '<button class="btn" type="button" id="tj-back">Back</button>' : ''}<button class="btn primary" type="submit" id="tj-next">${i === STEPS.length - 1 ? 'Finish registration' : `Next: ${STEPS[i + 1][1].toLowerCase()}`}</button></div>
    </form>
    <p class="small muted">Saved when you tap Next. You can come back with the same code until ${esc(new Date(me.expires_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }))}.</p>`;
  box.querySelector('#tj-back')?.addEventListener('click', () => show(i - 1));
  window.scrollTo(0, 0);
  return box.querySelector('#tj-form');
}
function onNext(f, save) {
  f.addEventListener('submit', async e => {
    e.preventDefault(); const b = f.querySelector('#tj-next'); b.disabled = true; f.querySelector('#tj-err').textContent = '';
    try { await save(); } catch (err) { f.querySelector('#tj-err').textContent = err.message; b.disabled = false; }
  });
}
const checked = (f, n) => [...f.querySelectorAll(`[name="${n}"]:checked`)].map(x => x.value);

const raw64 = file => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = no; r.readAsDataURL(file); });
function photoPicker(root, kind, has, max) {
  const lbl = root.querySelector(`#tj-av-${kind}`); const inp = root.querySelector(`#tj-file-${kind}`);
  const draw = h => { lbl.innerHTML = h ? `<img src="/api/teacher-join/photo/${kind}?v=${Date.now()}" alt="Your photo">` : '<span>Add a<br>photo</span>'; };
  draw(has);
  inp.addEventListener('change', async () => {
    const file = inp.files[0]; if (!file) return;
    lbl.innerHTML = '<span>Saving…</span>';
    try { await call('PUT', `/api/teacher-join/file/${kind}`, { mime: 'image/jpeg', data: await shrinkPhoto(file, max) }); draw(true); }
    catch (e) { lbl.innerHTML = `<span>${esc(e.message)}</span>`; }
  });
}

function show(i) {
  step = i; const t = me.teacher; const c = me.choices;
  if (i === 0) {
    const f = frame(0, `<section class="tj-parents"><div class="tj-ident"><label class="tj-av" id="tj-av-photo" for="tj-file-photo"></label><input id="tj-file-photo" class="sr-only" type="file" accept="image/*">
        <p class="small muted">A clear, smiling face photo. Parents see it on their child's page.</p></div>
      <div class="field"><label for="tj-about">About you (for parents)</label><textarea id="tj-about" name="about" rows="3" maxlength="400" placeholder="e.g. 8 years teaching Malayalam to children in the Gulf. I love stories and songs in class.">${val(t.about)}</textarea></div></section>
      <div class="field"><label for="tj-name">Name *</label><input id="tj-name" name="name" maxlength="100" value="${val(t.name)}" required></div>
      <div class="field"><label for="tj-dob">Date of birth</label><input id="tj-dob" name="dob" type="date" value="${val(t.dob)}"></div>
      <div class="field"><label>WhatsApp number</label><div class="fam-locked">${esc(t.phone || '')} <span class="small muted">🔒 from the team</span></div></div>
      <div class="field"><label for="tj-location">City, country</label><input id="tj-location" name="location" maxlength="80" value="${val(t.location)}"></div>
      <div class="field"><label for="tj-time_zone">Time zone</label>${sel('time_zone', c.zones, t.time_zone || 'Asia/Kolkata', 'Choose')}</div>
      <div class="field"><label for="tj-address">Postal address (for books and documents)</label><textarea id="tj-address" name="address" rows="2" maxlength="300">${val(t.address)}</textarea></div>
      <div class="field"><label for="tj-qualifications">Qualifications</label><input id="tj-qualifications" name="qualifications" maxlength="200" value="${val(t.qualifications)}" placeholder="e.g. MA Malayalam, B.Ed"></div>
      <div class="field"><label for="tj-experience">Teaching experience</label>${sel('experience', c.experience, t.experience)}</div>`);
    photoPicker(box, 'photo', t.has_photo, 800);
    onNext(f, async () => {
      const v = Object.fromEntries(['name', 'dob', 'location', 'time_zone', 'address', 'qualifications', 'experience', 'about'].map(k => [k, f[k].value]));
      me.teacher = (await call('PUT', '/api/teacher-join/step/about', v)).teacher; sub.textContent = `Teacher registration · ${me.teacher.name}`; show(1);
    });
  } else if (i === 1) {
    const f = frame(1, `<fieldset><legend>Levels</legend>${chips('levels', c.levels, split(t.levels))}</fieldset>
      <fieldset><legend>Class types</legend><div class="tj-chips">
        <label class="tj-chip"><input type="checkbox" name="supports_1to1" ${t.supports_1to1 ? 'checked' : ''}><span>1:1</span></label>
        <label class="tj-chip"><input type="checkbox" name="supports_3to1" ${t.supports_3to1 ? 'checked' : ''}><span>Groups (3:1, 10:1)</span></label></div></fieldset>
      <fieldset><legend>Ages you are good with</legend>${chips('ages', c.ages, split(t.ages))}</fieldset>
      <fieldset><legend>You can explain in</legend>${chips('languages', c.languages, split(t.languages))}</fieldset>
      <div class="field"><label for="tj-classes_per_day">Classes a day you can take</label>${sel('classes_per_day', c.per_day, t.classes_per_day)}</div>`);
    onNext(f, async () => {
      me.teacher = (await call('PUT', '/api/teacher-join/step/teach', { levels: checked(f, 'levels'), ages: checked(f, 'ages'), languages: checked(f, 'languages'),
        supports_1to1: f.supports_1to1.checked, supports_3to1: f.supports_3to1.checked, classes_per_day: f.classes_per_day.value })).teacher; show(2);
    });
  } else if (i === 2) hoursStep();
  else if (i === 3) {
    const f = frame(3, `<p class="small muted">Optional. For the teachers panel on nallamalayalam.in. Nothing shows on the website unless you tick the box below and the team approves it.</p>
      <div class="tj-ident"><label class="tj-av tj-av-wide" id="tj-av-web_photo" for="tj-file-web_photo"></label><input id="tj-file-web_photo" class="sr-only" type="file" accept="image/*">
        <p class="small muted">A good-quality photo for the website (square or landscape). If you leave it, we use your profile photo.</p></div>
      <div class="field"><label for="tj-display_name">Display name</label><input id="tj-display_name" name="display_name" maxlength="60" value="${val(t.display_name)}" placeholder="e.g. Asha Teacher"></div>
      <div class="field"><label for="tj-name_ml">Your name in Malayalam</label><input id="tj-name_ml" name="name_ml" maxlength="60" lang="ml" value="${val(t.name_ml)}" placeholder="ആശ ടീച്ചർ"></div>
      <div class="field"><label for="tj-web_bio">Website bio</label><textarea id="tj-web_bio" name="web_bio" rows="4" maxlength="600" placeholder="A few lines families will read before choosing a class.">${val(t.web_bio)}</textarea></div>
      <fieldset><legend>Specialities</legend>${chips('specialities', c.specialities, split(t.specialities))}</fieldset>
      <div class="field"><label for="tj-motto_ml">A line in Malayalam (your motto or a favourite line)</label><input id="tj-motto_ml" name="motto_ml" maxlength="200" lang="ml" value="${val(t.motto_ml)}"></div>
      <div class="field"><label for="tj-favourite_work">Favourite Malayalam book or poem</label><input id="tj-favourite_work" name="favourite_work" maxlength="120" value="${val(t.favourite_work)}"></div>
      <label class="check"><input type="checkbox" name="show_on_website" ${t.show_on_website ? 'checked' : ''}> Show me on the Nalla Malayalam Language Academy website</label>`);
    photoPicker(box, 'web_photo', t.has_web_photo, 1400);
    onNext(f, async () => {
      me.teacher = (await call('PUT', '/api/teacher-join/step/website', { ...Object.fromEntries(['display_name', 'name_ml', 'web_bio', 'motto_ml', 'favourite_work'].map(k => [k, f[k].value])),
        specialities: checked(f, 'specialities'), show_on_website: f.show_on_website.checked })).teacher; show(4);
    });
  } else finishStep();
}

// ---- Hours: the teaching days and one set of times (or different times on some days) ----
function hoursStep() {
  const t = me.teacher; const regular = t.employment_type === 'Regular';
  const f = frame(2, `<p class="small muted">Times in IST. Most teachers keep the same times every teaching day. Evenings and weekends in India are busiest (Gulf, UK and US families).</p>
    <div id="tj-hours" class="hp"></div>`);
  const next = f.querySelector('#tj-next');
  let hp = null;
  hp = mountHours(f.querySelector('#tj-hours'), { hours: t.hours, regular, minHours: me.choices.regular_min_hours,
    onChange: () => { if (hp) next.disabled = regular && (!hp.hours().length || hp.shortDays().length > 0); } });
  next.disabled = regular && (!hp.hours().length || hp.shortDays().length > 0);
  onNext(f, async () => {
    me.teacher = (await call('PUT', '/api/teacher-join/step/hours', { hours: hp.hours() })).teacher; show(3);
  });
}

function finishStep() {
  const t = me.teacher;
  const f = frame(4, `<fieldset><legend>ID proof (optional)</legend>
      <p class="small muted">Aadhaar, passport or driving licence: a photo or PDF. Only the Nalla Malayalam Language Academy Manager and Admin can see it.</p>
      <div class="tj-doc" id="tj-doc">${t.has_id_proof ? '✓ Uploaded' : 'Not uploaded'}</div>
      <label class="btn small" for="tj-file-id">Choose a file</label><input id="tj-file-id" class="sr-only" type="file" accept="image/*,application/pdf"></fieldset>
    ${t.has_login ? '<p class="small">You already have a login for the app: sign in with it as usual.</p>' : `
    <fieldset><legend>Your login</legend>
      <div class="field"><label for="tj-email">Email (your sign-in) *</label><input id="tj-email" name="email" type="email" autocomplete="username" maxlength="200" value="${val(t.email)}" required></div>
      <div class="field"><label for="tj-pw">Password *</label><input id="tj-pw" name="password" type="password" autocomplete="new-password" minlength="10" required><div class="hint">At least 10 characters.</div></div>
      <div class="field"><label for="tj-pw2">Password again *</label><input id="tj-pw2" name="password2" type="password" autocomplete="new-password" required></div></fieldset>`}
    <div class="field"><label for="tj-sugg">Any suggestion for us? (optional)</label><textarea id="tj-sugg" name="suggestion" rows="2" maxlength="1000" placeholder="Anything that would help you or the children."></textarea></div>
    <label class="check"><input type="checkbox" name="terms"> I agree to the Nalla Malayalam Language Academy teacher terms and the child-safety rules *</label>
    <label class="check"><input type="checkbox" name="parents_consent" checked> Parents may see my photo and “about me”</label>`);
  const inp = f.querySelector('#tj-file-id'); const doc = f.querySelector('#tj-doc');
  inp.addEventListener('change', async () => {
    const file = inp.files[0]; if (!file) return;
    doc.textContent = 'Saving…';
    try {
      const pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
      if (pdf && file.size > 4 * 1024 * 1024) throw new Error('Choose a PDF under 4 MB');
      await call('PUT', '/api/teacher-join/file/id_proof', pdf ? { mime: 'application/pdf', data: await raw64(file), name: file.name } : { mime: 'image/jpeg', data: await shrink(file, 1600), name: file.name.replace(/\.[^.]+$/, '') + '.jpg' });
      doc.textContent = `✓ ${file.name}`;
    } catch (e) { doc.textContent = e.message; }
  });
  onNext(f, async () => {
    const v = { terms: f.terms.checked, parents_consent: f.parents_consent.checked, suggestion: f.suggestion.value };
    if (!t.has_login) Object.assign(v, { email: f.email.value, password: f.password.value, password2: f.password2.value });
    const r = await call('POST', '/api/teacher-join/finish', v);
    done(r.active);
  });
}

function done(active) {
  const first = me.teacher.name.split(' ')[0];
  box.innerHTML = `<div class="tj-done" aria-hidden="true">🎉</div><h2 class="fam-h tj-center">Thank you, ${esc(first)}!</h2>
    <p class="tj-center">${active ? 'Your registration is saved. You can sign in to the app now with your email and password.'
    : 'Your registration is with the Nalla Malayalam Language Academy team. We will WhatsApp you about the next step (a short interview and a demo class). You can sign in to the app once the team starts you teaching.'}</p>
    <p class="tj-center"><a class="btn primary" href="/">Go to the app</a></p>`;
  window.scrollTo(0, 0);
}

start();
