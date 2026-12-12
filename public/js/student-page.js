// Parents' student page (no login): teacher, weekly slot, progress, class calendar, end date and terms.
import { practiceBand } from './practice-band.js';
practiceBand(); // a link made during Demo time: yellow "Practice link" band
import { esc, MONTHS_LONG as MONTHS } from './shared.js';
import { mountNextClass } from './next-class.js';
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const time12 = t => { const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const dateText = d => { const [y, m, dd] = d.split('-').map(Number); return `${DAYS[new Date(Date.UTC(y, m - 1, dd)).getUTCDay()]} ${dd} ${MONTHS[m - 1].slice(0, 3)} ${y}`; };
const todayIST = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const addMonth = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); };

function calendar(ym, classes) {
  const [y, m] = ym.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const byDay = new Map();
  for (const c of classes) if (c.at.startsWith(ym)) byDay.set(Number(c.at.slice(8, 10)), c);
  const today = todayIST();
  let cells = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(d => `<div class="sp-h">${d}</div>`).join('') + '<div></div>'.repeat(lead);
  for (let d = 1; d <= days; d++) {
    const c = byDay.get(d); const iso = `${ym}-${String(d).padStart(2, '0')}`;
    const label = c ? `${dateText(iso)}: ${{ done: 'class done', upcoming: 'class at ' + time12(c.at.slice(11, 16)), missed: 'missed', cancelled: 'cancelled' }[c.kind]}` : dateText(iso);
    cells += `<div class="sp-d ${c ? c.kind : ''} ${iso === today ? 'today' : ''}" aria-label="${esc(label)}" title="${esc(label)}">${d}</div>`;
  }
  return `<div class="sp-cal">${cells}</div>`;
}

/** The student page for one course (by its share token). Used at /s/<token> and inside the family login. */
// parts: which sections to show (the family login's tabs show a few each); all by default.
const ALL_PARTS = ['done', 'teacher', 'stats', 'fees', 'calendar', 'terms'];
export async function mountStudentPage(box, token, { setSub = () => {}, extraTop = '', nextCard = true, parts = ALL_PARTS } = {}) {
  const has = x => parts.includes(x);
  let s;
  try {
    const r = await fetch(`/api/public/student/${encodeURIComponent(token)}`);
    if (!r.ok) throw new Error();
    s = await r.json();
  } catch {
    box.innerHTML = '<div class="fb-done"><div class="fb-big">Page not found</div><p>Please check the link, or ask Nalla Malayalam Language Academy for a new one.</p></div>';
    return null;
  }
  setSub(`${s.student} · ${s.course} · ${s.class_mode}`);
  const months = [...new Set(s.classes.map(c => c.at.slice(0, 7)))].sort();
  let ym = months.includes(todayIST().slice(0, 7)) ? todayIST().slice(0, 7) : (months.find(x => x >= todayIST().slice(0, 7)) || months.at(-1) || todayIST().slice(0, 7));
  const slot = s.slot_days ? `${s.slot_days.split(',').map(d => DAYS[d]).join(' · ')}` : '—';

  // Course finished: congratulations, the KVS Bundles coupon, the WhatsApp community and the events question.
  const ac = s.after_course;
  const doneHtml = () => {
    if (!ac) return '';
    const c = ac.coupon; const ev = ac.events; const yes = ev.optin === 'yes'; const ch = new Set(ev.channels);
    return `<section class="ac-hero"><div class="ac-big" aria-hidden="true">🎉</div><h2>${esc(s.student.split(' ')[0])} finished ${esc(s.course)}!</h2>
        <p>${s.total_classes} classes with ${esc(s.teacher.name)} · completed ${esc(dateText(ac.finished_on))}</p></section>
      ${c ? `<section class="ac-coupon"><b>A gift: ${esc(c.offer)}</b><div class="small">on KVS book bundles at nallamalayalam.in</div>
        <div class="ac-code" id="ac-code">${esc(c.code)}</div>
        ${c.valid_until ? `<div class="small">Use it by ${esc(dateText(c.valid_until))}</div>` : ''}
        <div class="ac-btns"><button type="button" class="ac-btn" id="ac-copy">Copy code</button><a class="ac-btn primary" href="${esc(c.shop_url)}" target="_blank" rel="noopener">Shop KVS Bundles ↗</a></div></section>` : ''}
      ${ac.community_url ? `<section class="ac-card"><b>Join the Nalla Malayalam Language Academy family</b><p class="small">Our WhatsApp community: stories, tips and news for parents.</p>
        <a class="ac-wa" href="${esc(ac.community_url)}" target="_blank" rel="noopener">Join the WhatsApp community</a></section>` : ''}
      ${ac.ask_events ? `<section class="ac-card"><b>Events and workshops</b><p class="small">Would you like to hear about Nalla Malayalam Language Academy events and workshops?</p>
        <form id="ac-ev" novalidate>
          <label class="ac-row"><input type="radio" name="optin" value="yes" ${yes ? 'checked' : ''}> Yes, tell me</label>
          <label class="ac-row"><input type="radio" name="optin" value="no" ${ev.optin === 'no' ? 'checked' : ''}> No, thank you</label>
          <fieldset class="ac-ch ${yes ? '' : 'hidden'}" id="ac-ch"><legend class="small">How should we tell you? (choose any)</legend>
            <label class="ac-row"><input type="checkbox" name="ch" value="whatsapp" ${ch.has('whatsapp') || !ev.optin ? 'checked' : ''}> WhatsApp</label>
            <label class="ac-row"><input type="checkbox" name="ch" value="email" ${ch.has('email') ? 'checked' : ''}> Email</label>
            <input type="email" name="email" id="ac-email" class="${ch.has('email') ? '' : 'hidden'}" placeholder="you@example.com" value="${esc(ev.email)}" aria-label="Email address">
            <label class="ac-row"><input type="checkbox" name="ch" value="call" ${ch.has('call') ? 'checked' : ''}> A phone call</label></fieldset>
          <button type="submit" class="sp-join ac-save">Save</button>
          <p class="small muted" id="ac-msg" role="status">${ev.optin ? 'Saved. You can change this any time on this page.' : 'You can change this any time on this page.'}</p>
        </form></section>` : ''}`;
  };
  const wireDone = () => {
    if (!ac) return;
    box.querySelector('#ac-copy')?.addEventListener('click', async e => {
      try { await navigator.clipboard.writeText(ac.coupon.code); e.target.textContent = 'Copied ✓'; } catch { e.target.textContent = ac.coupon.code; }
    });
    const f = box.querySelector('#ac-ev'); if (!f) return;
    const sync = () => {
      const yes = f.querySelector('[name=optin]:checked')?.value === 'yes';
      f.querySelector('#ac-ch').classList.toggle('hidden', !yes);
      f.querySelector('#ac-email').classList.toggle('hidden', !f.querySelector('[value=email]').checked);
    };
    f.addEventListener('change', sync);
    f.addEventListener('submit', async ev => {
      ev.preventDefault();
      const msg = f.querySelector('#ac-msg'); const btn = f.querySelector('button[type=submit]');
      const optin = f.querySelector('[name=optin]:checked')?.value;
      if (!optin) { msg.textContent = 'Choose Yes or No.'; return; }
      const body = { optin, channels: [...f.querySelectorAll('[name=ch]:checked')].map(x => x.value), email: f.querySelector('#ac-email').value };
      btn.disabled = true;
      try {
        const r = await fetch(`/api/public/student/${encodeURIComponent(token)}/events`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app' }, body: JSON.stringify(body) });
        const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Please try again');
        ac.events = { optin: j.optin, channels: j.channels, email: j.email || '' };
        msg.textContent = j.optin === 'yes' ? 'Thank you! We will tell you about our events and workshops.' : 'Saved. We won\'t send event news.';
      } catch (e) { msg.textContent = e.message; } finally { btn.disabled = false; }
    });
  };

  const draw = () => {
    box.innerHTML = `${extraTop}${has('done') ? doneHtml() : ''}
      ${has('teacher') ? `<div class="sp-teacher">${s.teacher.photo ? `<img src="/api/public/student/${encodeURIComponent(token)}/teacher-photo" alt="">` : '<span class="sp-av" aria-hidden="true"></span>'}
        <div><b>Teacher: ${esc(s.teacher.name)}</b>${s.teacher.about ? `<div class="small">${esc(s.teacher.about)}</div>` : ''}</div></div>` : ''}
      ${has('stats') ? `<div class="sp-stats">
        <div><b>${esc(slot)}</b><span>${s.slot_time ? esc(time12(s.slot_time)) + ' IST' + (s.slot_local ? ` (${esc(s.slot_local)})` : '') : 'time to be fixed'}</span></div>
        <div><b>${s.completed_classes} / ${s.total_classes}</b><span>classes done</span></div>
        <div><b>${s.end_date ? esc(dateText(s.end_date).slice(4)) : s.paused_from ? 'Paused' : '—'}</b><span>${s.terminated_on ? 'ended' : 'end date'}</span></div>
      </div>
      ${s.paused_from ? `<p class="sp-missed">Classes are <b>paused</b> from ${esc(dateText(s.paused_from))}. The new end date is shared when classes restart.</p>` : ''}
      ${s.terminated_on ? `<p class="sp-missed">This course ended on <b>${esc(dateText(s.terminated_on))}</b>.</p>` : ''}
      ${nextCard ? '<div id="sp-nc"></div>' : ''}
      ${!nextCard && s.meet_link && !s.terminated_on ? '<p class="small muted">The Join button is on the next class card above. Same Google Meet link every class.</p>' : ''}
      ${(() => { const m = s.classes.filter(c => c.moved && c.at.slice(0, 10) >= todayIST()); return m.length ? `<p class="small">${m.map(c => `${esc(dateText(c.at.slice(0, 10)))}: ${c.moved === 'holiday' ? 'holiday, class moved to the end of the course' : c.moved === 'leave' ? 'teacher on leave, class moved to the end of the course' : 'holiday, no class'}`).join('<br>')}</p>` : ''; })()}
      ${s.missed ? `<p class="sp-missed">Missed classes so far: <b>${s.missed}</b></p>` : ''}` : ''}
      ${has('fees') && (s.payments || []).length ? `<section class="sp-fees"><h2>Fees</h2>${s.payments.map(p => `<div class="sp-fee"><span><b>${esc(p.label || (p.stage === 'Extra' ? 'Extra class' : 'Course fee'))} ₹${Number(p.amount).toLocaleString('en-IN')}</b>
          ${p.status === 'Paid' ? ` · paid ${esc(dateText(p.date))}` : ` · due ${esc(dateText(p.date))}`}</span>
          ${p.status === 'Paid' ? (p.receipt ? `<a href="${esc(p.receipt)}" target="_blank" rel="noopener">Receipt</a>` : '<span class="small">Paid ✓</span>')
            : p.can_pay ? `<button class="sp-pay" type="button" data-pay="${p.id}">Pay now</button>`
              : p.opens_on ? `<span class="small">Pay now opens on ${esc(dateText(p.opens_on))}</span>` : '<span class="small">Pending</span>'}</div>`).join('')}
        ${s.payments.some(p => p.can_pay) ? '<p class="small muted">UPI, cards and net banking through Razorpay. International cards accepted. The receipt comes here.</p>' : ''}</section>` : ''}
      ${has('calendar') ? `<div class="sp-mhead"><button type="button" id="prev" aria-label="Previous month">‹</button><b>${MONTHS[Number(ym.slice(5)) - 1]} ${ym.slice(0, 4)}</b><button type="button" id="next" aria-label="Next month">›</button></div>
      ${calendar(ym, s.classes)}
      <div class="sp-legend"><span><i class="done"></i>Done</span><span><i class="upcoming"></i>Upcoming</span><span><i class="missed"></i>Missed</span><span><i class="cancelled"></i>Cancelled</span></div>` : ''}
      ${has('terms') ? `<h2 class="sp-terms-h">Terms</h2>
      <ol class="sp-terms">${s.terms.map(t => `<li>${esc(t)}</li>`).join('')}</ol>` : ''}
      <p class="fb-foot">Times are India time (IST)${s.slot_local ? ', with your local time in brackets' : ''}. Questions? Reply on WhatsApp.</p>`;
    wireDone();
    // Countdown and Join (opens a few minutes before the class; the teacher sees the tap).
    const nc = box.querySelector('#sp-nc'); if (nc) mountNextClass(nc, token);
    box.querySelector('#prev')?.addEventListener('click', () => { ym = addMonth(ym, -1); draw(); });
    box.querySelector('#next')?.addEventListener('click', () => { ym = addMonth(ym, 1); draw(); });
    box.querySelectorAll('[data-pay]').forEach(b => b.addEventListener('click', () => payNow(token, b.dataset.pay, b)));
  };
  draw();
  return s;
}

if (location.pathname.startsWith('/s/')) {
  const sub = document.getElementById('sp-sub');
  mountStudentPage(document.getElementById('sp'), location.pathname.split('/').filter(Boolean).pop(), { setSub: t => { sub.textContent = t; } });
}

/** Pay now: opens Razorpay for one fee (the student page and the fee card on the family home). */
export async function payNow(token, paymentId, b) {
  b.disabled = true; const label = b.textContent; b.textContent = 'Opening Razorpay…';
  try {
    const r = await fetch(`/api/public/student/${encodeURIComponent(token)}/pay/${paymentId}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app' }, body: '{}' });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'Please try again');
    location.href = j.url;
  } catch (e) { b.disabled = false; b.textContent = label; b.insertAdjacentHTML('afterend', `<p class="err-text small">${esc(e.message)}</p>`); }
}
