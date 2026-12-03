// Teacher handover: the old teacher writes a short note and taps Handed over; the new teacher reads it and taps
// Received. Start class stays locked for the new teacher until both are done (the Manager can remind or unlock).
import { api, get, esc, drawer, onSubmit, toast, fmtStamp, can } from './core.js';

const first = n => String(n || '').split(' ')[0];
const whenText = at => {
  if (!at) return '';
  const d = new Date(`${at.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const [h, m] = at.slice(11, 16).split(':').map(Number);
  return `${d}, ${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'} IST`;
};
const KIND = { demo: 'took the demo', change: 'taught before', renewal: 'taught the last course' };

/** The note as the new teacher (and the Manager) reads it. */
function noteHtml(h) {
  const part = (t, v) => (v ? `<div class="ho-part"><b>${t}</b><div class="pre-line">${esc(v)}</div></div>` : '');
  return `<div class="ho-note">${part('Level and what they can do', h.level)}${part(h.kind === 'demo' ? 'Covered in the demo' : 'Covered so far', h.covered)}${part('Tips about the student and the family', h.tips)}</div>
    ${h.demo ? `<p class="small muted">Demo result: ${esc(h.demo.recommended_course)}${h.demo.recommendation ? ` · ${esc(h.demo.recommendation)}` : ''}${h.demo.assessment ? ` · “${esc(h.demo.assessment)}”` : ''}</p>` : ''}
    <p class="small muted">${esc(h.handed_by_name || h.from_name)} · ${esc(fmtStamp(h.handed_at))}${h.spoken ? ` · spoke to ${esc(h.to_name)}` : ''}</p>`;
}

/** Old teacher (or the Manager): write the handover. */
export function writeDrawer(h, after) {
  const who = first(h.student_name); const to = h.to_name;
  drawer({
    title: `Hand over ${who} to ${to}`,
    body: `<form id="ho-form" novalidate>
      <p class="small muted">${esc(h.to_name)} ${h.first_at ? `starts ${esc(who)}'s classes on ${esc(whenText(h.first_at))}` : `is taking ${esc(who)}'s classes`}. ${esc(to)} can't start until you hand over and ${esc(to)} confirms.</p>
      <div class="field"><label for="ho-l">Level and what ${esc(who)} can do</label><textarea id="ho-l" name="level" rows="2" maxlength="1500">${esc(h.level || '')}</textarea></div>
      <div class="field"><label for="ho-c">${h.kind === 'demo' ? 'What we covered in the demo' : 'What we have covered so far'}</label><textarea id="ho-c" name="covered" rows="2" maxlength="1500">${esc(h.covered || '')}</textarea></div>
      <div class="field"><label for="ho-t">Tips about ${esc(who)} and the family</label><textarea id="ho-t" name="tips" rows="2" maxlength="1500" placeholder="What works, what to avoid, who joins the class, how they like to be contacted">${esc(h.tips || '')}</textarea></div>
      <label class="check"><input type="checkbox" name="spoken" ${h.spoken ? 'checked' : ''}> I've spoken to ${esc(to)} (call or message)</label></form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="ho-form">Handed over</button>',
    onMount: (d, close) => onSubmit(d.querySelector('#ho-form'), async v => {
      if (!String(v.level || '').trim() && !String(v.covered || '').trim()) throw Object.assign(new Error('Write the level or what was covered'), { data: { field: `Level and what ${who} can do` } });
      await api('PUT', `/api/handovers/${h.id}/note`, { level: v.level, covered: v.covered, tips: v.tips, spoken: !!v.spoken });
      close(); toast(`Handed over to ${to}. ${to} confirms next.`); after && after();
    }),
  });
}

/** New teacher: read the note and tap Received. */
export function readDrawer(h, after) {
  const who = first(h.student_name); const from = h.from_name;
  drawer({
    title: `Handover: ${who} (from ${from})`,
    body: `${noteHtml(h)}<form id="hr-form" novalidate>
      <div class="field"><label for="hr-q">Anything to ask ${esc(from)}? <span class="muted small">(optional)</span></label><input id="hr-q" name="question" maxlength="500" placeholder="${esc(from)} gets it in the bell"></div>
      <label class="check"><input type="checkbox" name="ok"> I've read this and I'm ready for ${esc(who)}'s ${h.kind === 'demo' ? 'first ' : ''}class</label></form>`,
    foot: '<button class="btn" type="button" data-close>Later</button><button class="btn primary" type="submit" form="hr-form">Received</button>',
    onMount: (d, close) => onSubmit(d.querySelector('#hr-form'), async v => {
      if (!v.ok) throw new Error('Tick that you have read the handover');
      await api('POST', `/api/handovers/${h.id}/receive`, { question: v.question });
      close(); toast(`Handover received. You can start ${who}'s classes.`); after && after();
    }),
  });
}

/** Start class was refused because of a handover: show what is needed. */
export async function handoverNeeded(id, after) {
  let h; try { h = await get(`/api/handovers/${id}`); } catch (e) { toast(e.message, 'error'); return; }
  if (h.status === 'receipt') return readDrawer(h, after);
  drawer({
    title: 'Start class is locked',
    body: `<p><b>${esc(h.from_name)}</b> ${esc(KIND[h.kind] || 'taught before')} and hasn't handed over ${esc(first(h.student_name))} yet.</p>
      <p class="small muted">You'll get a notification when the note is ready. The Manager can remind ${esc(h.from_name)} or unlock Start class.</p>`,
    foot: '<button class="btn primary" type="button" data-close>OK</button>',
  });
}

/** Teacher Today: notes to write, notes to read, and ones waiting for the other teacher. */
export async function mountMine(el) {
  if (!el) return;
  let d; try { d = await get('/api/handovers/mine'); } catch { el.hidden = true; return; }
  const n = d.to_write.length + d.to_read.length + d.waiting.length;
  el.hidden = !n; if (!n) return;
  const card = (h, lock, text, btn) => `<div class="ho-card${lock ? ' locked' : ''}">${lock ? '<span class="ho-lock" aria-hidden="true">🔒</span>' : '<span class="ho-lock" aria-hidden="true">✍️</span>'}
    <div class="ho-txt"><b>${text}</b><div class="small muted">${esc(h.course)} · ${esc(h.class_mode)}${h.first_at ? ` · first class ${esc(whenText(h.first_at))}` : ''}</div></div>${btn}</div>`;
  el.innerHTML = `<h2>Teacher handover</h2>
    ${d.to_read.map(h => card(h, true, `Handover from ${esc(h.from_name)}: read it and tap Received before you start ${esc(first(h.student_name))}`, `<button class="btn small primary" type="button" data-ho-read="${h.id}">Read handover</button>`)).join('')}
    ${d.to_write.map(h => card(h, false, `Hand over ${esc(first(h.student_name))} to ${esc(h.to_name)}`, `<button class="btn small primary" type="button" data-ho-write="${h.id}">Write handover</button>`)).join('')}
    ${d.waiting.map(h => card(h, h.to_teacher_id && h.status === 'note', h.status === 'note' ? `Waiting for ${esc(h.from_name)} to hand over ${esc(first(h.student_name))}. Start class is locked until then.` : `${esc(h.to_name)} hasn't tapped Received for ${esc(first(h.student_name))} yet`, '')).join('')}`;
  const reload = () => mountMine(el);
  el.onclick = async ev => {
    const r = ev.target.closest('[data-ho-read]'); const w = ev.target.closest('[data-ho-write]');
    if (r) readDrawer(d.to_read.find(h => String(h.id) === r.dataset.hoRead), reload);
    if (w) writeDrawer(d.to_write.find(h => String(h.id) === w.dataset.hoWrite), reload);
  };
}

/** Student page (Manager): the open handover on top; finished ones fold into a "Done ✓" line further down. */
export function managerPanel(h) {
  const title = `Teacher handover · ${esc(h.from_name)} → ${esc(h.to_name)}`;
  if (!['note', 'receipt'].includes(h.status)) {
    const tag = h.status === 'done' ? `Done ✓ ${esc(fmtStamp(h.received_at))}` : `Unlocked by ${esc(h.unlocked_by_name || 'the Manager')}`;
    return `<details class="panel fold ho-done" data-ho="${h.id}"><summary><h2>${title}</h2><span class="pill ${h.status === 'done' ? 'green' : 'amber'}">${tag}</span></summary>
      ${h.handed_at ? noteHtml(h) : '<p class="small muted">No note was written.</p>'}
      ${h.question ? `<p class="small"><b>${esc(h.to_name)} asked:</b> ${esc(h.question)}</p>` : ''}
      ${h.status === 'unlocked' ? `<p class="small"><b>Unlocked:</b> ${esc(h.unlock_reason)} · ${esc(fmtStamp(h.unlocked_at))}</p>` : ''}</details>`;
  }
  const s1 = h.handed_at ? `<span class="d g">✓</span>${esc(h.from_name)} handed over · ${esc(fmtStamp(h.handed_at))}` : `<span class="d a">1</span>${esc(h.from_name)}: not handed over yet`;
  const s2 = `<span class="d ${h.handed_at ? 'a' : 'n'}">2</span>${esc(h.to_name)}: not received yet${h.first_at ? ` · first class ${esc(whenText(h.first_at))}` : ''}`;
  return `<section class="panel ho-open" data-ho="${h.id}"><h2>${title}</h2>
    <div class="ho-steps"><div>${s1}</div><div>${s2}</div></div>
    <div class="row">${h.handed_at ? '<button class="btn small" type="button" data-ho-act="read">Read the note</button>' : '<button class="btn small" type="button" data-ho-act="write">Write it for them</button>'}
      <button class="btn small" type="button" data-ho-act="remind">Remind ${esc((h.handed_at ? h.to_name : h.from_name))}</button>
      <button class="btn small" type="button" data-ho-act="unlock">Unlock Start class…</button></div>
    <p class="small muted">Start class stays locked for ${esc(h.to_name)} until both confirm.${h.reminded_at ? ` Last reminder ${esc(fmtStamp(h.reminded_at))}.` : ''}</p></section>`;
}

export function wireManager(root, list, reload) {
  root.addEventListener('click', async ev => {
    const b = ev.target.closest('[data-ho-act]'); if (!b || !can('manager')) return;
    const h = list.find(x => String(x.id) === b.closest('[data-ho]').dataset.ho);
    const act = b.dataset.hoAct;
    if (act === 'read') drawer({ title: `Handover note · ${first(h.student_name)}`, body: noteHtml(h) });
    if (act === 'write') writeDrawer(h, reload);
    if (act === 'remind') {
      try { const r = await api('POST', `/api/handovers/${h.id}/remind`, {}); toast(`Reminder sent to ${first(r.to)}`); reload(); } catch (e) { toast(e.message, 'error'); }
    }
    if (act === 'unlock') {
      drawer({
        title: `Unlock Start class for ${h.to_name}?`,
        body: `<form id="hu-form" novalidate><p>${esc(h.to_name)} can start ${esc(first(h.student_name))}'s classes without a finished handover. The reason is kept in the history.</p>
          <div class="field"><label for="hu-r">Reason *</label><input id="hu-r" name="reason" maxlength="500" placeholder="e.g. ${esc(h.from_name)} has left; I briefed ${esc(h.to_name)} by phone"></div></form>`,
        foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="hu-form">Unlock Start class</button>',
        onMount: (d, close) => onSubmit(d.querySelector('#hu-form'), async v => {
          if (!String(v.reason || '').trim()) throw Object.assign(new Error('Give a reason'), { data: { field: 'Reason *' } });
          await api('POST', `/api/handovers/${h.id}/unlock`, v); close(); toast('Start class unlocked'); reload();
        }),
      });
    }
  });
}
