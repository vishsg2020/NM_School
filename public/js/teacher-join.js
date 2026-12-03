// Teacher registration (/teacher-join): the WhatsApp number and the code from the Nalla Malayalam team, then five short
// steps: about you, what you teach, your hours, for our website (optional), documents and login. Each step is saved
// when the teacher taps Next, so they can stop and come back with the same code within 7 days.
import { practiceBand, notePractice } from './practice-band.js';
import { esc } from './shared.js';
practiceBand();

const box = document.getElementById('tj');
const sub = document.getElementById('tj-sub');
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const STEPS = [['about', 'About you'], ['teach', 'What you teach'], ['hours', 'Your hours'], ['website', 'For our website'], ['finish', 'Documents & login']];
const mins = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const t12 = t => { const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const hrs = m => `${+(m / 60).toFixed(1)} h`;

async function call(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app' }, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  notePractice(r);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'Something went wrong. Please try again.'); e.status = r.status; throw e; }
  return j;
}

let me = null; let step = 0;

async function start() {
  try { me = await call('GET', '/api/teacher-join/me'); } catch (e) { if (e.status === 401) return join(); box.innerHTML = `<p class="fb-err">${esc(e.message)}</p>`; return; }
  sub.textContent = `Teacher registration · ${me.teacher.name}`;
  show(0);
}

function join(msg) {
  const code = new URLSearchParams(location.search).get('code') || '';
  sub.textContent = 'Teacher registration';
  box.innerHTML = `<h2 class="fam-h">Join as a teacher</h2>
    <p class="small muted">Type your WhatsApp number and the code the Nalla Malayalam team sent you.</p>
    ${msg ? `<p class="fb-err">${esc(msg)}</p>` : ''}
    <form id="tj-join" novalidate>
      <div class="field"><label for="tj-ph">Your WhatsApp number</label><input id="tj-ph" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="With country code, e.g. +91 98470 12345" required></div>
      <div class="field"><label for="tj-code">Registration code</label><input id="tj-code" name="code" class="fam-code" value="${esc(code.replace(/(.{4})(?=.)/g, '$1 '))}" autocomplete="one-time-code" autocapitalize="characters" required></div>
      <p class="fb-err" id="tj-err" role="alert"></p>
      <button class="btn primary tj-wide" type="submit">Continue</button>
    </form>
    <p class="small muted">No code, or it has expired? WhatsApp us: <a href="https://wa.me/919645209001">+91 96452 09001</a></p>`;
  const f = box.querySelector('#tj-join');
  f.addEventListener('submit', async e => {
    e.preventDefault(); const b = f.querySelector('button'); b.disabled = true;
    try { await call('POST', '/api/teacher-join/start', { phone: f.phone.value, code: f.code.value }); history.replaceState(null, '', location.pathname); await start(); }
    catch (err) { box.querySelector('#tj-err').textContent = err.message; b.disabled = false; }
  });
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

/** Photos: shrink to a JPEG before sending. */
function shrink(file, max) {
  return new Promise((ok, no) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      ok(c.toDataURL('image/jpeg', 0.85).split(',')[1]);
    };
    img.onerror = () => no(new Error('That photo could not be read. Try a JPG or PNG.'));
    img.src = url;
  });
}
const raw64 = file => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = no; r.readAsDataURL(file); });
function photoPicker(root, kind, has, max) {
  const lbl = root.querySelector(`#tj-av-${kind}`); const inp = root.querySelector(`#tj-file-${kind}`);
  const draw = h => { lbl.innerHTML = h ? `<img src="/api/teacher-join/photo/${kind}?v=${Date.now()}" alt="Your photo">` : '<span>Add a<br>photo</span>'; };
  draw(has);
  inp.addEventListener('change', async () => {
    const file = inp.files[0]; if (!file) return;
    lbl.innerHTML = '<span>Saving…</span>';
    try { await call('PUT', `/api/teacher-join/file/${kind}`, { mime: 'image/jpeg', data: await shrink(file, max) }); draw(true); }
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
      <label class="check"><input type="checkbox" name="show_on_website" ${t.show_on_website ? 'checked' : ''}> Show me on the Nalla Malayalam website</label>`);
    photoPicker(box, 'web_photo', t.has_web_photo, 1400);
    onNext(f, async () => {
      me.teacher = (await call('PUT', '/api/teacher-join/step/website', { ...Object.fromEntries(['display_name', 'name_ml', 'web_bio', 'motto_ml', 'favourite_work'].map(k => [k, f[k].value])),
        specialities: checked(f, 'specialities'), show_on_website: f.show_on_website.checked })).teacher; show(4);
    });
  } else finishStep();
}

// ---- Hours: tap morning / afternoon / evening, or add exact times for a day ----
function hoursStep() {
  const t = me.teacher; const P = me.choices.periods; const regular = t.employment_type === 'Regular';
  let hours = t.hours.map(h => ({ weekday: h.weekday, s: mins(h.start_time), e: mins(h.end_time) }));
  const tidy = () => {
    const out = [];
    for (const r of [...hours].sort((a, b) => a.weekday - b.weekday || a.s - b.s)) {
      const last = out[out.length - 1];
      if (last && last.weekday === r.weekday && r.s <= last.e) last.e = Math.max(last.e, r.e); else out.push({ ...r });
    }
    hours = out;
  };
  const dayMin = wd => hours.filter(h => h.weekday === wd).reduce((a, h) => a + h.e - h.s, 0);
  const has = (wd, [s, e]) => hours.some(h => h.weekday === wd && h.s <= mins(s) && mins(e) <= h.e);
  const cut = (wd, s, e) => {
    hours = hours.flatMap(h => (h.weekday !== wd || h.e <= s || e <= h.s ? [h] : [...(h.s < s ? [{ weekday: wd, s: h.s, e: s }] : []), ...(e < h.e ? [{ weekday: wd, s: e, e: h.e }] : [])]));
  };
  const times = []; for (let m = 5 * 60; m <= 23 * 60 + 30; m += 30) times.push(hhmm(m));
  const f = frame(2, `<p class="small muted">Times in IST. Tap the times you are free every week, or add exact times for a day (like 7–8 AM and 2–3 PM). Evenings and weekends in India are busiest (Gulf, UK and US families).</p>
    <div id="tj-grid"></div><div id="tj-sum" class="tj-sum" role="status"></div>`);
  let open = null;
  const draw = () => {
    tidy();
    const g = f.querySelector('#tj-grid');
    g.innerHTML = `<div class="tj-grid"><span></span>${Object.entries(P).map(([k, [s, e]]) => `<b class="small">${k[0].toUpperCase() + k.slice(1)}<br>${Number(s.slice(0, 2)) % 12 || 12}–${Number(e.slice(0, 2)) % 12 || 12}</b>`).join('')}<span></span>
      ${ORDER.map(wd => `<b>${DAY[wd]}</b>${Object.entries(P).map(([k, p]) => `<button type="button" class="tj-cell ${has(wd, p) ? 'on' : ''}" data-wd="${wd}" data-p="${k}" aria-pressed="${has(wd, p)}" aria-label="${DAY[wd]} ${k}">${has(wd, p) ? '✓' : ''}</button>`).join('')}
        <button type="button" class="tj-more" data-open="${wd}" aria-expanded="${open === wd}" aria-label="Exact times on ${DAY[wd]}">${dayMin(wd) ? hrs(dayMin(wd)) : '+'}</button>
        ${open === wd ? `<div class="tj-exact"><div class="tj-chips">${hours.filter(h => h.weekday === wd).map(h => `<button type="button" class="tj-chip-x" data-cut="${wd}|${h.s}|${h.e}" aria-label="Remove ${t12(hhmm(h.s))}–${t12(hhmm(h.e))}">${t12(hhmm(h.s))}–${t12(hhmm(h.e))} ✕</button>`).join('') || '<span class="small muted">No times yet.</span>'}</div>
          <div class="tj-addrow"><label class="small" for="tj-from">From</label><select id="tj-from">${times.map(x => `<option value="${x}" ${x === '07:00' ? 'selected' : ''}>${t12(x)}</option>`).join('')}</select>
          <label class="small" for="tj-to">To</label><select id="tj-to">${times.map(x => `<option value="${x}" ${x === '08:00' ? 'selected' : ''}>${t12(x)}</option>`).join('')}</select>
          <button type="button" class="btn small" id="tj-add">+ Add this time</button></div></div>` : ''}`).join('')}</div>`;
    const total = hours.reduce((a, h) => a + h.e - h.s, 0); const days = ORDER.filter(wd => dayMin(wd) > 0);
    const short = regular ? days.filter(wd => dayMin(wd) < me.choices.regular_min_hours * 60) : [];
    f.querySelector('#tj-sum').innerHTML = `<b>${hrs(total)} a week · ${days.length} day${days.length === 1 ? '' : 's'}</b>
      ${regular ? `<div class="small">Regular teachers: at least ${me.choices.regular_min_hours} hours on each working day (morning and evening can be split).${short.length ? ` <span class="tj-short">${short.map(wd => `${DAY[wd]} has ${hrs(dayMin(wd))}`).join(', ')}: add more.</span>` : ''}</div>` : ''}`;
    f.querySelector('#tj-sum').classList.toggle('warn', !!short.length || (regular && !days.length));
  };
  f.querySelector('#tj-grid').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.p) { const wd = Number(b.dataset.wd); const [s, en] = P[b.dataset.p]; if (has(wd, [s, en])) cut(wd, mins(s), mins(en)); else hours.push({ weekday: wd, s: mins(s), e: mins(en) }); }
    else if (b.dataset.open) { const wd = Number(b.dataset.open); open = open === wd ? null : wd; }
    else if (b.dataset.cut) { const [wd, s, en] = b.dataset.cut.split('|').map(Number); cut(wd, s, en); }
    else if (b.id === 'tj-add') {
      const s = mins(f.querySelector('#tj-from').value); const en = mins(f.querySelector('#tj-to').value);
      if (en <= s) { f.querySelector('#tj-err').textContent = 'The end time must be after the start time.'; return; }
      f.querySelector('#tj-err').textContent = ''; hours.push({ weekday: open, s, e: en });
    }
    draw();
  });
  draw();
  onNext(f, async () => {
    me.teacher = (await call('PUT', '/api/teacher-join/step/hours', { hours: hours.map(h => ({ weekday: h.weekday, start_time: hhmm(h.s), end_time: hhmm(h.e) })) })).teacher; show(3);
  });
}

function finishStep() {
  const t = me.teacher;
  const f = frame(4, `<fieldset><legend>ID proof (optional)</legend>
      <p class="small muted">Aadhaar, passport or driving licence: a photo or PDF. Only the Nalla Malayalam Manager and Admin can see it.</p>
      <div class="tj-doc" id="tj-doc">${t.has_id_proof ? '✓ Uploaded' : 'Not uploaded'}</div>
      <label class="btn small" for="tj-file-id">Choose a file</label><input id="tj-file-id" class="sr-only" type="file" accept="image/*,application/pdf"></fieldset>
    ${t.has_login ? '<p class="small">You already have a login for the app: sign in with it as usual.</p>' : `
    <fieldset><legend>Your login</legend>
      <div class="field"><label for="tj-email">Email (your sign-in) *</label><input id="tj-email" name="email" type="email" autocomplete="username" maxlength="200" value="${val(t.email)}" required></div>
      <div class="field"><label for="tj-pw">Password *</label><input id="tj-pw" name="password" type="password" autocomplete="new-password" minlength="10" required><div class="hint">At least 10 characters.</div></div>
      <div class="field"><label for="tj-pw2">Password again *</label><input id="tj-pw2" name="password2" type="password" autocomplete="new-password" required></div></fieldset>`}
    <div class="field"><label for="tj-sugg">Any suggestion for us? (optional)</label><textarea id="tj-sugg" name="suggestion" rows="2" maxlength="1000" placeholder="Anything that would help you or the children."></textarea></div>
    <label class="check"><input type="checkbox" name="terms"> I agree to the Nalla Malayalam teacher terms and the child-safety rules *</label>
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
    : 'Your registration is with the Nalla Malayalam team. We will WhatsApp you about the next step (a short interview and a demo class). You can sign in to the app once the team starts you teaching.'}</p>
    <p class="tj-center"><a class="btn primary" href="/">Go to the app</a></p>`;
  window.scrollTo(0, 0);
}

start();
