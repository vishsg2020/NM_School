// Suggested teachers (round 1): used on the candidate page and in Set up admission.
import { get, api, esc, fmtTime, fmtDate, WEEKDAYS, toast, canEdit, stateBox, todayLocal } from './core.js';
import { familyLabel } from './tz.js';

const daysText = csv => {
  const d = String(csv).split(',').map(Number);
  if (d.join(',') === '1,2,3,4,5') return 'Mon–Fri';
  if (d.join(',') === '1,2,3,4,5,6') return 'Mon–Sat';
  return d.map(x => WEEKDAYS[x]).join(', ');
};
export { daysText };

function chips(t, format) {
  const out = [];
  if (t.seat) out.push(`<span class="sg-c">Joins ${esc(format)} group (${t.seat.filled}/${t.seat.cap})</span>`);
  if (t.all_free && !t.seat) out.push(`<span class="sg-c">${t.free_days.length > 1 ? 'Free all days' : 'Free'}</span>`);
  if (!t.all_free) out.push(`<span class="sg-c am">Not free ${esc(t.missing_days.join(', '))}</span>`);
  if (t.levels) out.push(`<span class="sg-c ${t.teaches ? '' : 'am'}">${t.teaches ? 'Teaches this level' : 'Teaches ' + esc(t.levels.join(', '))}</span>`);
  out.push(`<span class="sg-c bl">${t.weekly_load} class${t.weekly_load === 1 ? '' : 'es'} a week</span>`);
  if (t.rating) out.push(`<span class="sg-c bl">★ ${t.rating}</span>`);
  return out.join('');
}

/**
 * Fills `box` with ranked teachers. params: { days, time, format, course, date }.
 * onUse(teacher) adds a "Use" button per teacher.
 */
export async function suggestTeachers(box, params, { onUse = null, useLabel = 'Use', title = 'Suggested teachers', selected = null } = {}) {
  if (!params.time || (!params.days && !params.date)) { box.innerHTML = ''; return; }
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null)).toString();
  box.innerHTML = `<div class="sg-box"><h3>${esc(title)}</h3>${stateBox('loading')}</div>`;
  let list;
  try { list = await get('/api/slots/teachers?' + q); } catch { box.innerHTML = ''; return; }
  const when = params.date ? `${fmtDate(params.date)}, ${fmtTime(params.time)} IST` : `${daysText(params.days)} · ${fmtTime(params.time)} IST`;
  box.innerHTML = `<div class="sg-box"><h3>${esc(title)}</h3><p class="small muted">For ${esc(when)} · ${esc(params.format || '1:1')}${params.course ? ' · ' + esc(params.course) : ''}</p>
    ${list.length ? list.map((t, i) => `<div class="sg-r"><span class="sg-n">${i + 1}</span><div><b>${esc(t.name)}</b><div>${chips(t, params.format || '1:1')}</div></div>
      ${onUse ? (String(selected) === String(t.id) ? '<span class="small ok-line">✓ Chosen</span>' : `<button class="btn small ${i === 0 ? 'primary' : ''}" type="button" data-use="${t.id}">${esc(useLabel)}</button>`) : '<span></span>'}</div>`).join('')
    : '<p class="small muted">No teacher is free at this time. Try another time on the Free class times page.</p>'}</div>`;
  box.querySelectorAll('[data-use]').forEach(b => b.addEventListener('click', () => onUse(list.find(t => String(t.id) === b.dataset.use))));
}

/** "Class time wanted" panel on the candidate page. */
export function wantPanel(c) {
  const fam = c.pref_time ? familyLabel(c.pref_time, c.family_tz) : '';
  const plan = c.group_plan_id ? `<div class="notice info"><b>Planned ${esc(c.plan_format)} group</b> · ${esc(c.plan_teacher_name)} · ${esc(daysText(c.plan_days))} ${fmtTime(c.plan_time)} IST
      ${c.plan_others ? `<div class="small">With ${esc(c.plan_others)}</div>` : '<div class="small">No other students yet</div>'}
      ${canEdit('slots') && !c.enrollment_count ? '<button class="btn small top-gap" type="button" id="plan-leave">Take out of this group</button>' : ''}</div>` : '';
  return `<section class="panel" id="want-panel"><h2>Class time wanted</h2>
    ${c.pref_time ? `<p><b>${esc(daysText(c.pref_days))} · ${fmtTime(c.pref_time)} IST</b>${fam ? ` <span class="muted">(${esc(fam)})</span>` : ''}${c.wanted_mode ? ` · ${esc(c.wanted_mode)}` : ''}</p>`
      : '<p class="muted small">Not set. Use Edit candidate to add the days and time the family wants.</p>'}
    ${plan}<div id="plan-join"></div><div id="want-suggest"></div></section>`;
}

export async function wireWantPanel(page, c, { isMgr, reload, assignDemo }) {
  const panel = page.querySelector('#want-panel'); if (!panel) return;
  panel.querySelector('#plan-leave')?.addEventListener('click', async () => {
    await api('DELETE', `/api/group-plans/${c.group_plan_id}/members/${c.id}`); toast('Taken out of the group'); reload();
  });
  // Join a planned group of the same type with room.
  if (!c.group_plan_id && ['3:1', '10:1'].includes(c.wanted_mode) && canEdit('slots') && !c.enrollment_count) {
    try {
      const plans = (await get('/api/group-plans')).filter(p => p.format === c.wanted_mode && p.members.length < p.cap);
      if (plans.length) {
        const box = panel.querySelector('#plan-join');
        box.innerHTML = `<div class="row top-gap"><select id="plan-pick" aria-label="Planned group">${plans.map(p => `<option value="${p.id}">${esc(p.format)}${p.course ? ' ' + esc(p.course) : ''} · ${esc(p.teacher_name)} · ${esc(daysText(p.slot_days))} ${fmtTime(p.slot_time)} (${p.members.length}/${p.cap})</option>`).join('')}</select>
          <button class="btn small" type="button" id="plan-add">Add to planned group</button></div>`;
        box.querySelector('#plan-add').addEventListener('click', async () => {
          await api('POST', `/api/group-plans/${box.querySelector('#plan-pick').value}/members`, { candidate_id: c.id }); toast('Added to the group'); reload();
        });
      }
    } catch { /* not allowed to see plans */ }
  }
  const box = panel.querySelector('#want-suggest');
  const course = c.result ? c.result.recommended_course : null;
  if (c.onboarding === 'demo' && c.pretest_at && c.pretest_at.slice(0, 10) >= todayLocal() && !c.result && isMgr && c.status !== 'Cancelled') {
    await suggestTeachers(box, { date: c.pretest_at.slice(0, 10), time: c.pretest_at.slice(11, 16), format: '1:1' },
      { title: 'Suggested demo teachers', useLabel: 'Assign', selected: c.pretest_teacher_id, onUse: assignDemo });
  } else if (c.pref_time && c.pref_days && !c.enrollment_count && c.status !== 'Cancelled' && !c.group_plan_id) {
    await suggestTeachers(box, { days: c.pref_days, time: c.pref_time, format: c.wanted_mode || '1:1', course }, { title: 'Suggested teachers for regular classes' });
  }
}
