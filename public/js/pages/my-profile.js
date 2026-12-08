// My profile (teachers, Me menu): personal details save at once; the photo, About and experience, what they teach and the
// website card go to the Manager to approve (a waiting change shows now / new, and can be withdrawn). A new ID proof saves
// at once. Also the Manager's review panel for a change (Today → Profile change → Review).
import { api, get, esc, pill, drawer, onSubmit, toast, options, stateBox, confirmBox, fmtStamp } from '../core.js';
import { guessType, shrinkImage, toBase64 } from '../files.js';

const PARTS = ['about', 'teach', 'website'];
const chips = (name, all, on) => `<div class="chips" role="group">${all.map(x => `<label class="chip"><input type="checkbox" name="${name}" value="${esc(x)}" ${on.includes(x) ? 'checked' : ''}><span>${esc(x)}</span></label>`).join('')}</div>`;
const list = v => String(v || '').split(',').filter(Boolean);
const checked = (form, name) => [...form.querySelectorAll(`input[name="${name}"]:checked`)].map(i => i.value);

/** Now / new, side by side (old struck through). */
function diff(rows, { photo } = {}) {
  return `<div class="pf-diff"><span></span><span class="h">Now</span><span class="h">${photo ? 'New' : 'Your change'}</span>
    ${rows.map(r => `<span>${esc(r.label)}</span><span class="old"><s>${esc(r.before)}</s></span><span class="new">${esc(r.after)}</span>`).join('')}</div>`;
}
function waitingBox(r) {
  const photo = r.section === 'photo' || r.section === 'web_photo';
  return `<div class="pf-wait"><div class="pf-wait-head"><b>Waiting for the Manager · sent ${esc(fmtStamp(r.created_at))}</b>
      <button class="btn small" type="button" data-withdraw="${r.id}">Withdraw</button></div>
    ${photo ? `<div class="pf-photos"><span class="small muted">New photo:</span><img src="/api/my/profile/requests/${r.id}/file" alt="The new photo you sent"></div>` : diff(r.rows)}
    <p class="small muted">Families and the Academy see the current version until it's approved.${photo ? '' : ' The form below shows your change; send it again to update it.'}</p></div>`;
}
function answerLine(r) {
  return `<p class="small">${pill(r.status === 'Approved' ? 'Approved' : 'Not approved', r.status === 'Approved' ? 'green' : 'red').__raw} ${esc(r.part)} · ${esc(fmtStamp(r.decided_at))}${r.note ? ` · “${esc(r.note)}”` : ''}</p>`;
}

export async function renderMyProfile(page) {
  const d = await get('/api/my/profile');
  const c = d.choices;
  const waiting = s => d.requests.find(r => r.section === s && r.status === 'Waiting');
  // The form shows the version waiting for the Manager, so the teacher carries on from their own change.
  const t = { ...d.teacher, ...Object.assign({}, ...PARTS.map(s => (waiting(s) ? waiting(s).changes : {}))) };
  const answers = d.requests.filter(r => ['Approved', 'Declined'].includes(r.status));
  const v = Date.now();
  const photoW = waiting('photo'); const webW = waiting('web_photo');
  const sectionHead = (title, approve, extra = '') => `<div class="pf-h"><h2>${esc(title)}</h2>${approve ? pill('Manager approves', 'amber').__raw : pill('Saves at once', 'green').__raw}${extra}</div>`;

  page.innerHTML = `<div class="page-head"><div><h1>My profile</h1><div class="sub">Your details at the Academy. Personal details save at once; the rest goes to the Manager to approve.</div></div></div>
    <div class="pf">
    ${answers.length ? `<section class="panel"><h2>Recent answers</h2>${answers.map(answerLine).join('')}</section>` : ''}
    <section class="panel"><div class="pf-top">
      ${t.has_photo ? `<img class="pf-av" src="/api/my/profile/photo/photo?v=${v}" alt="Your photo">` : `<div class="pf-av">${esc((t.name || '?')[0])}</div>`}
      <div class="pf-who"><div class="pf-h"><h2>${esc(t.name)}</h2>${pill(t.pipeline ? 'Pipeline' : t.active ? 'Teaching' : 'Inactive', t.active && !t.pipeline ? 'green' : '').__raw}${pill(t.employment_type || 'Teacher', '').__raw}</div>
        <div class="small muted">${esc(d.email)}${t.phone ? ` · ${esc(t.phone)}` : ''}</div>
        <div class="small muted">To change your phone or sign-in email, message the Manager.</div>
        <div class="pf-btns"><button class="btn small" type="button" data-file="photo">${t.has_photo ? 'Change photo' : 'Add a photo'}</button><span class="small muted">the Manager approves</span></div>
        ${photoW ? waitingBox(photoW) : ''}</div></div></section>

    <section class="panel">${sectionHead('Personal details', false)}
      <form id="pf-personal" novalidate><div class="grid2">
        <div class="field"><label for="pf-name">Name *</label><input id="pf-name" name="name" maxlength="100" required value="${esc(t.name || '')}"></div>
        <div class="field"><label for="pf-dob">Date of birth</label><input id="pf-dob" name="dob" type="date" value="${esc(t.dob || '')}"></div>
        <div class="field"><label for="pf-loc">City, country</label><input id="pf-loc" name="location" maxlength="80" value="${esc(t.location || '')}"></div>
        <div class="field"><label for="pf-tz">Time zone</label><select id="pf-tz" name="time_zone">${options(c.zones, t.time_zone || '', 'Choose')}</select></div></div>
        <div class="field"><label for="pf-addr">Postal address</label><textarea id="pf-addr" name="address" rows="2" maxlength="300">${esc(t.address || '')}</textarea><div class="hint">For study books and Academy post.</div></div>
        <div class="field"><label for="pf-qual">Qualifications</label><input id="pf-qual" name="qualifications" maxlength="200" value="${esc(t.qualifications || '')}"></div>
        <button class="btn primary" type="submit">Save personal details</button></form></section>

    <section class="panel">${sectionHead('About you', true)}${waiting('about') ? waitingBox(waiting('about')) : ''}
      <form id="pf-about" data-part="about" novalidate>
        <div class="field"><label for="pf-exp">Teaching experience</label><select id="pf-exp" name="experience">${options(c.experience, t.experience || '', 'Choose')}</select></div>
        <div class="field"><label for="pf-ab">About you</label><textarea id="pf-ab" name="about" rows="4" maxlength="400">${esc(t.about || '')}</textarea><div class="hint">Up to 400 characters. The Manager sees it, and it shows on your teacher card.</div></div>
        <button class="btn" type="submit">Send for approval</button></form></section>

    <section class="panel">${sectionHead('What you teach', true)}${waiting('teach') ? waitingBox(waiting('teach')) : ''}
      <form id="pf-teach" data-part="teach" novalidate>
        <fieldset class="field"><legend>Levels</legend>${chips('levels', c.levels, list(t.levels))}</fieldset>
        <fieldset class="field"><legend>Ages</legend>${chips('ages', c.ages, list(t.ages))}</fieldset>
        <fieldset class="field"><legend>Other languages you speak</legend>${chips('languages', c.languages, list(t.languages))}</fieldset>
        <div class="grid2"><fieldset class="field"><legend>Class types</legend><div class="chips" role="group">
            <label class="chip"><input type="checkbox" name="supports_1to1" ${t.supports_1to1 ? 'checked' : ''}><span>1:1</span></label>
            <label class="chip"><input type="checkbox" name="supports_3to1" ${t.supports_3to1 ? 'checked' : ''}><span>Groups of 3</span></label></div></fieldset>
          <div class="field"><label for="pf-pd">Classes a day</label><select id="pf-pd" name="classes_per_day">${options(c.per_day, t.classes_per_day || '', 'Choose')}</select></div></div>
        <button class="btn" type="submit">Send for approval</button></form></section>

    <section class="panel">${sectionHead('Website card', true, t.show_on_website && t.website_approved ? pill('On the website', 'green').__raw : '')}${waiting('website') ? waitingBox(waiting('website')) : ''}
      <p class="small muted">How you appear on nallamalayalam.in, if you choose to be shown.</p>
      <form id="pf-website" data-part="website" novalidate><div class="grid2">
        <div class="field"><label for="pf-dn">Display name</label><input id="pf-dn" name="display_name" maxlength="60" value="${esc(t.display_name || '')}"></div>
        <div class="field"><label for="pf-ml">Name in Malayalam</label><input id="pf-ml" name="name_ml" maxlength="60" value="${esc(t.name_ml || '')}"></div></div>
        <div class="field"><label for="pf-bio">Website bio</label><textarea id="pf-bio" name="web_bio" rows="3" maxlength="600">${esc(t.web_bio || '')}</textarea></div>
        <fieldset class="field"><legend>Specialities</legend>${chips('specialities', c.specialities, list(t.specialities))}</fieldset>
        <div class="grid2"><div class="field"><label for="pf-mo">A line in Malayalam</label><input id="pf-mo" name="motto_ml" maxlength="200" value="${esc(t.motto_ml || '')}"></div>
        <div class="field"><label for="pf-fw">Favourite book or poem</label><input id="pf-fw" name="favourite_work" maxlength="120" value="${esc(t.favourite_work || '')}"></div></div>
        <div class="field"><span class="lbl">Website photo</span><div class="pf-btns">
          ${t.has_web_photo ? `<img class="pf-thumb" src="/api/my/profile/photo/web_photo?v=${v}" alt="Your website photo">` : ''}
          <button class="btn small" type="button" data-file="web_photo">${t.has_web_photo ? 'Change website photo' : 'Add a website photo'}</button></div>${webW ? waitingBox(webW) : ''}</div>
        <label class="check"><input type="checkbox" name="show_on_website" ${t.show_on_website ? 'checked' : ''}> Show me on the website</label>
        <div class="pf-btns"><button class="btn" type="submit">Send for approval</button></div></form></section>

    <section class="panel"><h2>ID proof</h2>
      <p class="small">${t.has_id_proof ? 'On file ✓' : 'Not uploaded yet'} · Only the Manager and Admin can see it.</p>
      <button class="btn small" type="button" data-file="id_proof">${t.has_id_proof ? 'Upload a new one' : 'Upload ID proof'}</button></section>

    <section class="panel"><h2>Also yours</h2><div class="pf-btns"><a class="btn" href="#/my-hours">My hours →</a><a class="btn" href="#/account">Password and notifications →</a></div></section>
    </div>
    <input type="file" id="pf-file" class="hidden" accept="image/jpeg,image/png,image/webp">`;

  const again = () => renderMyProfile(page);
  onSubmit(page.querySelector('#pf-personal'), async val => {
    const r = await api('PUT', '/api/my/profile/personal', val);
    toast(r.changed.length ? 'Personal details saved' : 'Nothing has changed'); again();
  });
  for (const part of PARTS) {
    const form = page.querySelector(`#pf-${part}`);
    onSubmit(form, async val => {
      const body = { ...val, section: part };
      for (const k of ['levels', 'ages', 'languages', 'specialities']) if (form.querySelector(`input[name="${k}"]`)) body[k] = checked(form, k);
      await api('POST', '/api/my/profile/requests', body);
      toast('Sent to the Manager to approve'); again();
    });
  }
  // Photos (to approve) and the ID proof (saved at once).
  const picker = page.querySelector('#pf-file'); let kind = null;
  page.addEventListener('click', async e => {
    const f = e.target.closest('[data-file]');
    if (f) { kind = f.dataset.file; picker.accept = kind === 'id_proof' ? 'image/jpeg,image/png,image/webp,application/pdf' : 'image/jpeg,image/png,image/webp'; picker.value = ''; picker.click(); return; }
    const w = e.target.closest('[data-withdraw]');
    if (w && await confirmBox({ title: 'Withdraw this change?', message: 'The Manager won\'t see it any more. Your profile stays as it is.', confirmLabel: 'Withdraw' })) {
      try { await api('DELETE', `/api/my/profile/requests/${w.dataset.withdraw}`); toast('Withdrawn'); again(); } catch (err) { toast(err.message, 'error'); }
    }
  });
  picker.addEventListener('change', async () => {
    const file = picker.files[0]; if (!file || !kind) return;
    try {
      const type = guessType(file);
      const s = await shrinkImage(file, type);
      await api('PUT', `/api/my/profile/file/${kind}`, { mime: s.type, data: await toBase64(s.blob), name: s.name });
      toast(kind === 'id_proof' ? 'ID proof saved' : 'New photo sent to the Manager to approve'); again();
    } catch (err) { toast(err.message, 'error'); }
  });
}

/** Manager and Admin: review a teacher's change (Today → Profile change). */
export async function reviewProfileChange(id, after) {
  let r; try { r = await get(`/api/profile-requests/${id}`); } catch (e) { toast(e.message, 'error'); return; }
  const photo = r.section === 'photo' || r.section === 'web_photo';
  const cur = r.section === 'web_photo' ? `/api/teachers/${r.teacher_id}/web-photo` : `/api/teachers/${r.teacher_id}/photo`;
  drawer({
    title: `${r.teacher_name}'s profile change`,
    body: `<p class="small muted">${esc(r.part)} · sent ${esc(fmtStamp(r.created_at))}. Nothing changes until you approve.</p>
      ${photo ? `<div class="pf-photos two"><figure><figcaption>Now</figcaption>${r.has_current ? `<img src="${cur}" alt="Current photo">` : '<span class="muted">No photo</span>'}</figure>
        <figure><figcaption>New</figcaption><img src="/api/profile-requests/${r.id}/file" alt="New photo"></figure></div>`
    : diff(r.rows).replace('Your change', 'New')}
      <form id="pr-form" novalidate><div class="field"><label for="pr-note">Note to ${esc(r.teacher_name.split(' ')[0])} (needed to decline)</label><input id="pr-note" name="note" maxlength="300" placeholder="e.g. Please add which syllabus you have taught"></div></form>`,
    foot: '<button class="btn" type="button" data-decline>Decline</button><button class="btn primary" type="button" data-approve>Approve</button>',
    onMount: (d, close) => {
      const decide = async approve => {
        try {
          await api('POST', `/api/profile-requests/${r.id}/decide`, { approve, note: d.querySelector('#pr-note').value });
          close(); toast(approve ? `Approved: ${r.teacher_name}'s ${r.part.toLowerCase()}` : 'Declined; the teacher has been told'); if (after) after();
        } catch (e) { toast(e.message, 'error'); }
      };
      d.querySelector('[data-approve]').addEventListener('click', () => decide(true));
      d.querySelector('[data-decline]').addEventListener('click', () => decide(false));
    },
  });
}
