// Dashboard → Student journey: how a family becomes a student, from the first call to the first class.
// Each step is a card on the rail of the person who does it; side paths are named branches that merge back or end.
// The steps are written here (not read from the records): update them when a screen or button name changes.
import { esc, state } from '../core.js';

const ROLE={sales:'Sales',manager:'Manager',teacher:'Teacher',family:'Family'};
// Lanes top to bottom: shortcut, retries, the four roles, ends.
const LANES=[['short','Shortcut','--short'],['retry','Wait & retry','--retry'],['sales','Sales','--sales'],['manager','Manager','--manager'],['teacher','Teacher','--teacher'],['family','Family','--family'],['end','Ends','--end']];
const L=Object.fromEntries(LANES.map((l,i)=>[l[0],i]));
// Journey steps (x = step number). lane = where the dot sits.
const S=[
{t:'Call',lane:'sales',r:['sales'],where:'Calls → Log a call',do:['Open the lead, or add one with the phone number.','Choose Action (Called or No Action), then the Response.','Interested answers need a follow-up date and time; tick 🔥 Hot lead if the chance is high.','Demo requested or Direct admission opens Add candidate straight away.'],auto:['Puts the lead in its queue: Call later, Reconnect or Interested.','Hot leads go to the top.'],today:['Call back','Follow-up call'],alt:['Call later / Interested → called again on the follow-up date','Not Interested → the lead is closed']},
{t:'Candidate',lane:'sales',r:['sales'],where:'Student Onboarding → Add candidate',do:['Check what came over from the lead: name, phone, gender, Lead ID, Sales rep.','Choose Demo or Direct admission.','For a demo: date and time in IST; the family\'s time shows beside it.','After making the family WhatsApp group, tick WhatsApp group created.'],auto:['Keeps the Lead ID and Sales rep on the record all the way to admission.'],today:[],alt:['Direct admission → skips the demo and goes straight to Admission']},
{t:'Arrange demo',lane:'manager',r:['manager'],where:'Student Onboarding → candidate',do:['Assign the demo teacher; a warning shows if they are busy then.','Tick Teacher contacted, then Arranged.','Set Time confirmation to Confirmed once the family agrees.','Copy invite message and send it on WhatsApp.'],auto:['Makes the Google Meet link when the time is confirmed.','Notifies the Manager and the Sales rep.'],today:['Demo, no teacher','Demo, time not confirmed'],alt:['Reschedule Requested → new time, confirm again']},
{t:'Demo class',lane:'teacher',r:['teacher','family'],where:'Google Meet · Student Onboarding → Record result',do:['Teacher and family join the Meet link (30 minutes).','Teacher clicks Record result: recommended course, assessment, admission status (Confirmed, Follow-up or Not Interested), any objection.','Add the test paper files if there are any.'],auto:['Confirmed creates the Student.','Notifies the Manager and the Sales rep.'],today:['Demo result'],alt:['Follow-up → back to Sales to call again','Not Interested → stops here']},
{t:'Review',lane:'manager',r:['manager'],where:'Student Onboarding → result',do:['Read the assessment and recommended course.','Click Reviewed; the result is then locked for the teacher.'],auto:['Shows the student as ready for admission setup.'],today:['Admission to set up'],alt:[]},
{t:'Admission',lane:'manager',r:['manager'],where:'Students → Set up admission',do:['Course, class mode, teacher; days and time in IST, start date and number of classes (Free class times helps pick a slot).','Price: fee card, discount or special price with a reason.','Paid now, received on, how and reference; the balance and its due date fill in.','Student ID, ID proof, photo; class platform; postal address for study material.','Leave Schedule classes ticked, then Save.'],auto:['Creates the course and the Advance and Final payments.','Makes the Google Meet class link and books the classes.','Opens the family registration link straight after.'],today:['Study material to send'],alt:['Balance unpaid → Remind or send a payment link from Payments']},
{t:'Registration',lane:'family',r:['family','manager'],where:'Student page → Family link · family opens /family',do:['Staff send the admission message with the registration link on WhatsApp.','The family opens the link; the WhatsApp number and code are filled in.','They check the details and add date of birth, Malayalam at home, photo consent, a photo, Instagram and interest in NM events.'],auto:['Records the changes in the student\'s history.','One login covers every child in the family.'],today:['Registration link not sent','Registration not done'],alt:['Link expired after 7 days → send a new one']},
{t:'Classes',lane:'teacher',r:['teacher','manager'],where:'Student page → Schedule classes · Today → Update class',do:['If the classes weren\'t booked at admission: Schedule classes, pick days, time and how many; fix any clash.','Send the timetable to the family WhatsApp group.','After each class the teacher clicks Update class: Completed, Student absent or Cancelled.'],auto:['Keeps one Meet link for the whole course, and again on renewal.','Counts classes left.'],today:['Class to update'],alt:['Teacher on leave → families choose make-up classes or a stand-in']},
{t:'Student',lane:'family',r:['family','teacher'],where:'Family student page · Today',star:true,do:['The family joins each class from the student page link.','They can rate that day\'s class.','Near the end of the course: Renew.'],auto:['Records when the family joined.','Warns when a student looks at risk (missed classes, no joining, late fees).','Shows Classes left and Last class near the end.'],today:['At risk','Last class','Course completed'],alt:['Pause, restart or end a course (Manager)']}
];
// Side branches: from step a to step b (or ending at x), on their own lane.
const B=[
{id:'fu',lane:'retry',a:0,b:1,t:'Follow-up call',r:['sales'],where:'Calls → Log a call',do:['Pick the follow-up date and time (required for Interested, Interested – Price Issue and Sent More Info).','Call again on the day, until they ask for a demo or admission.'],auto:['Shows the lead on Today on the follow-up day.'],today:['Follow-up call','Call back'],alt:[]},
{id:'ni',lane:'end',a:0,x:.55,t:'Not interested',r:['sales'],where:'Calls → Log a call',do:['Choose Not Interested as the response.'],auto:['Closes the lead and clears the hot tick.'],today:[],alt:[]},
{id:'da',lane:'short',a:1,b:5,t:'Direct admission',r:['sales','manager'],where:'Student Onboarding → candidate',do:['Sales chooses Direct admission on the candidate.','The Manager goes straight to Set up admission.'],auto:['Creates the student together with the admission.'],today:['Admission to set up'],alt:[]},
{id:'rs',lane:'retry',a:2,b:3,t:'Reschedule',r:['manager','sales'],where:'Student Onboarding → candidate → Edit',do:['Set Time confirmation to Reschedule Requested.','Agree a new time with the family, change it and confirm again.'],auto:['Moves the Meet invite to the new time.'],today:['Demo, time not confirmed'],alt:[]},
{id:'nd',lane:'end',a:3,x:3.55,t:'Not after demo',r:['teacher','sales'],where:'Record result → Admission status',do:['Follow-up: Sales calls the family again from Calls.','Not Interested: stops here.'],auto:['Removes the student if no course was set up.'],today:['Follow-up call'],alt:[]},
{id:'fb',lane:'retry',a:5,b:8,t:'Balance due',r:['manager'],where:'Payments',do:['Remind, or send a payment link (Razorpay).','Mark paid when it arrives.'],auto:['Turns overdue after the due date.'],today:['Fee due','Fee overdue'],alt:[]}
];

const REF = { fu: 'follow-up', ni: 'not-interested', da: 'direct-admission', rs: 'reschedule', nd: 'not-after-demo', fb: 'fee-balance' };
const KEY = l => l.replace(/^--/, ''); // lane colour key: sales, manager, teacher, family, short, retry, end
const CW = 156, CH = 54, LH = 82, LW = 118;

export async function render(page) {
  const ALL = [...S.map((s, i) => ({ ...s, kind: 'step', i })), ...B.map(b => ({ ...b, kind: 'branch' }))];
  const laneKey = l => KEY(LANES[L[l]][2]);
  let cur = 0, geo = null, anim = null;
  let hi = { sales: 'sales', teacher: 'teacher' }[state.me && state.me.role] || null; // own role highlighted
  page.innerHTML = `<div class="page-head"><div><a class="small" href="#/dashboard">‹ Dashboard</a><h1>A student's journey</h1>
      <div class="sub">From the first call to the first class. Every step is a card on the rail of the person who does it; side paths are named branches that merge back or end.</div></div>
    <div class="actions jr-ctl"><button class="btn primary" type="button" id="jr-play">▶ Play</button></div></div>
    <div class="jr">
      <div class="jr-roles" role="group" aria-label="Highlight a role">${Object.entries(ROLE).map(([k, v]) => `<button class="jr-role jr-k-${k}" type="button" data-r="${k}" aria-pressed="${k === hi}"><i></i>${v}</button>`).join('')}</div>
      <div class="jr-wrap" id="jr-wrap"><svg id="jr-svg" role="img" aria-label="Journey from first call to first class, by role"></svg></div>
      <p class="jr-hint">Scroll sideways to see the whole journey →</p>
      <section class="jr-detail" id="jr-detail" aria-live="polite"></section>
    </div>`;
  const svg = page.querySelector('#jr-svg'), det = page.querySelector('#jr-detail'), wrap = page.querySelector('#jr-wrap'), playBtn = page.querySelector('#jr-play');
  const dimR = r => hi && !r.includes(hi);

  function draw() {
    if (!wrap.isConnected) return;
    const step = Math.max(184, (wrap.clientWidth - LW - CW / 2 - 40) / (S.length - 1));
    const W = Math.round(LW + CW / 2 + 16 + step * (S.length - 1) + CW / 2 + 24), H = LANES.length * LH + 20;
    const X = i => LW + CW / 2 + 16 + i * step, Y = l => 10 + L[l] * LH + LH / 2, xAt = v => LW + CW / 2 + 16 + v * step;
    geo = { X, Y };
    svg.setAttribute('width', W); svg.setAttribute('height', H); svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    let p = '';
    LANES.forEach(([, n], i) => { const y = 10 + i * LH + LH / 2; p += `<line class="jr-rail" x1="${LW - 6}" x2="${W - 10}" y1="${y}" y2="${y}"/><text class="jr-lname" x="16" y="${y + 4}">${esc(n)}</text>`; });
    // Branches: leave the card's top or bottom edge, run on their rail, come back into the target card's edge with an arrow.
    B.forEach(b => {
      const k = laneKey(b.lane), yb = Y(b.lane), xa = X(b.a), ya = Y(S[b.a].lane), up = yb < ya, sy = ya + (up ? -CH / 2 : CH / 2), dm = dimR(b.r) ? ' jr-dim' : '';
      const xe = b.b != null ? X(b.b) : xAt(b.x), x0 = xa + CW / 2 - 26;
      let path = `M${x0} ${sy}C${x0} ${(sy + yb) / 2} ${x0 + 10} ${yb} ${x0 + 40} ${yb}H${b.b != null ? xe - CW / 2 - 14 : xe}`;
      let arrow = '';
      if (b.b != null) {
        const yt = Y(S[b.b].lane), tu = yb < yt, ey = yt + (tu ? -CH / 2 : CH / 2), x1 = xe - CW / 2 + 26;
        path += `C${x1 - 10} ${yb} ${x1} ${(yb + ey) / 2} ${x1} ${ey}`;
        arrow = `<path class="jr-path jr-stroke jr-k-${k}${dm}" stroke-width="3" d="M${x1 - 5} ${ey + (tu ? -9 : 9)}L${x1} ${ey + (tu ? -2 : 2)}L${x1 + 5} ${ey + (tu ? -9 : 9)}"/>`;
      }
      p += `<path class="jr-path jr-stroke jr-k-${k}${dm}${b.lane === 'end' ? ' jr-dash' : ''}" stroke-width="3" d="${path}"/>${arrow}`;
    });
    // The journey: card edge to card edge.
    let d = `M${X(0) + CW / 2} ${Y(S[0].lane)}`;
    for (let i = 1; i < S.length; i++) {
      const ax = X(i - 1) + CW / 2, ay = Y(S[i - 1].lane), bx = X(i) - CW / 2, by = Y(S[i].lane);
      d += `L${ax} ${ay}` + (ay === by ? `H${bx}` : `C${(ax + bx) / 2} ${ay} ${(ax + bx) / 2} ${by} ${bx} ${by}`) + `M${X(i) + CW / 2} ${by}`;
    }
    p += `<path class="jr-path jr-main" stroke-width="6" d="${d}"/>`;
    // Branch names.
    B.forEach(b => {
      const k = ALL.findIndex(a => a.id === b.id), lk = laneKey(b.lane), yb = Y(b.lane), xe = b.b != null ? X(b.b) : xAt(b.x), xs = X(b.a) + CW / 2 + 14;
      const x = b.b != null ? (xs + xe - CW / 2 - 14) / 2 : xe, name = (b.lane === 'end' ? '✕ ' : '') + REF[b.id], w = name.length * 7.4 + 22, on = k === cur;
      p += `<g class="jr-hit jr-k-${lk}${dimR(b.r) ? ' jr-dim' : ''}${on ? ' on' : ''}" tabindex="0" role="button" data-k="${k}" aria-label="${esc(b.t)}">
        <rect class="jr-pill" x="${x - w / 2}" y="${yb - 13}" width="${w}" height="26" rx="13"/><text class="jr-ref" x="${x}" y="${yb + 0.5}">${esc(name)}</text><title>${esc(b.t)}</title></g>`;
    });
    // Commit cards.
    S.forEach((s, i) => {
      const x = X(i), y = Y(s.lane), on = i === cur;
      p += `<g class="jr-hit jr-k-${s.lane}${dimR(s.r) ? ' jr-dim' : ''}${on ? ' on' : ''}" tabindex="0" role="button" data-k="${i}" aria-label="Step ${i + 1}: ${esc(s.t)}">
        <rect class="jr-card" x="${x - CW / 2}" y="${y - CH / 2}" width="${CW}" height="${CH}" rx="12"/>
        <circle class="jr-fill" cx="${x - CW / 2 + 20}" cy="${y}" r="11"/><text class="jr-cn" x="${x - CW / 2 + 20}" y="${y + 0.5}">${s.star ? '★' : i + 1}</text>
        <text class="jr-ct" x="${x - CW / 2 + 38}" y="${y - 3}">${esc(s.t)}</text><text class="jr-cs" x="${x - CW / 2 + 38}" y="${y + 14}">${esc(s.r.map(r => ROLE[r]).join(' + '))}</text></g>`;
    });
    p += '<circle id="jr-token" class="jr-token" r="9" opacity="0"/>';
    svg.innerHTML = p;
  }

  function show(k, scroll) {
    cur = Math.max(0, Math.min(ALL.length - 1, k));
    const x = ALL[cur], step = x.kind === 'step';
    det.className = `jr-detail jr-k-${step ? x.lane : laneKey(x.lane)}`;
    const prev = step && x.i > 0 ? S[x.i - 1].t : null, next = step && x.i < S.length - 1 ? S[x.i + 1].t : null;
    det.innerHTML = `<div class="jr-dh"><div><h2>${step ? (x.i + 1) + '. ' : ''}${esc(x.t)}</h2><div class="jr-where">${esc(x.where)}${step ? '' : ` · branch ${esc(REF[x.id])}: ${x.b != null ? `from ${esc(S[x.a].t)}, merges into ${esc(S[x.b].t)}` : `leaves at ${esc(S[x.a].t)}`}`}</div></div>
      <div class="jr-who">${x.r.map(r => `<span class="jr-pillr jr-k-${r}">${ROLE[r]}</span>`).join('')}</div></div>
      <div class="jr-cols"><div><h3>What they do</h3><ol>${x.do.map(t => `<li>${esc(t)}</li>`).join('')}</ol></div>
      <div><div class="jr-box"><h3>The app does, automatically</h3><ul>${x.auto.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>
      ${x.today.length ? `<div class="jr-box"><h3>Shows on Today as</h3><div class="jr-today">${x.today.map(t => `<span>${esc(t)}</span>`).join('')}</div></div>` : ''}
      ${x.alt.length ? `<div class="jr-box alt"><h3>If it goes another way</h3><ul>${x.alt.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>` : ''}</div></div>
      ${step ? `<div class="jr-nav"><button type="button" data-step="-1" ${prev ? '' : 'disabled'}>‹ ${esc(prev || 'Back')}</button><span>${x.i + 1} of ${S.length}</span><button type="button" data-step="1" ${next ? '' : 'disabled'}>${esc(next || 'Next')} ›</button></div>` : ''}`;
    draw();
    if (scroll && step) wrap.scrollTo({ left: Math.max(0, geo.X(x.i) - wrap.clientWidth / 2), behavior: 'smooth' });
  }

  // ▶ Play: a dot runs along the journey and opens each card as it reaches it.
  function stop() { if (anim) cancelAnimationFrame(anim.raf); anim = null; playBtn.textContent = '▶ Play'; page.querySelector('#jr-token')?.setAttribute('opacity', 0); }
  function play() {
    if (anim) { stop(); return; }
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches, per = reduce ? 2200 : 1500;
    let i = 0, t0 = performance.now();
    playBtn.textContent = '■ Stop'; show(0, true); anim = { raf: 0 };
    const tick = now => {
      if (!anim) return;
      if (!wrap.isConnected) { anim = null; return; } // left the page
      const f = (now - t0) / per;
      if (f >= 1) { i++; t0 = now; if (i >= S.length) { stop(); return; } show(i, true); }
      const tok = page.querySelector('#jr-token');
      if (!reduce && tok && i < S.length - 1) {
        const ax = geo.X(i), ay = geo.Y(S[i].lane), bx = geo.X(i + 1), by = geo.Y(S[i + 1].lane), e = Math.min(1, f * 1.15), s = e < 0.5 ? 2 * e * e : 1 - ((-2 * e + 2) ** 2) / 2;
        tok.setAttribute('cx', ax + (bx - ax) * s); tok.setAttribute('cy', ay + (by - ay) * Math.min(1, Math.max(0, (s - 0.3) / 0.4))); tok.setAttribute('opacity', 1);
      }
      anim.raf = requestAnimationFrame(tick);
    };
    anim.raf = requestAnimationFrame(tick);
  }
  playBtn.addEventListener('click', play);
  svg.addEventListener('click', e => { const g = e.target.closest('[data-k]'); if (g) { stop(); show(+g.dataset.k, false); } });
  svg.addEventListener('keydown', e => { const g = e.target.closest('[data-k]'); if (g && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); stop(); show(+g.dataset.k, false); } });
  det.addEventListener('click', e => { const b = e.target.closest('[data-step]'); if (b) { stop(); show(ALL[cur].i + Number(b.dataset.step), true); } });
  page.querySelector('.jr-roles').addEventListener('click', e => {
    const b = e.target.closest('[data-r]'); if (!b) return;
    hi = hi === b.dataset.r ? null : b.dataset.r;
    page.querySelectorAll('.jr-role').forEach(x => x.setAttribute('aria-pressed', x.dataset.r === hi));
    if (hi && !ALL[cur].r.includes(hi)) show(ALL.findIndex(x => x.kind === 'step' && x.r.includes(hi)), true); else draw();
  });
  const ro = new ResizeObserver(() => { if (!wrap.isConnected) { ro.disconnect(); return; } draw(); });
  ro.observe(wrap);
  show(hi ? ALL.findIndex(x => x.kind === 'step' && x.r.includes(hi)) : 0, false);
}
