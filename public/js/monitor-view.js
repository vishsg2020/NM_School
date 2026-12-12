// The Monitor page's content (no login, for grandparents or a sponsor), also shown in the family app (Me → Progress page).
import { esc, MONTHS } from './shared.js';
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const time12 = t => { const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const dateText = d => { const [y, m, dd] = d.split('-').map(Number); return `${DAYS[new Date(Date.UTC(y, m - 1, dd)).getUTCDay()]} ${dd} ${MONTHS[m - 1]} ${y}`; };
const when = at => `${dateText(at.slice(0, 10))}, ${time12(at.slice(11, 16))}`;
const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN');

/** HTML for GET /api/public/monitor/:token's data. */
export function monitorHtml(d) {
  const s = d.student;
  const course = c => `<section class="mon-sec">
      <h2>${esc(c.course)} · ${esc(c.class_mode)} <span class="mon-st">${esc(c.status)}</span></h2>
      <dl class="mon-facts">
        <dt>Teacher</dt><dd>${esc(c.teacher)}</dd>
        <dt>Weekly slot</dt><dd>${c.slot_days ? esc(c.slot_days.split(',').map(x => DAYS[x]).join(', ')) + ' at ' + esc(time12(c.slot_time)) + ' IST' : '—'}</dd>
        <dt>Classes held on</dt><dd>${esc(c.platform || '—')}</dd>
        <dt>Dates</dt><dd>${esc(dateText(c.start_date))} → ${c.end_date ? esc(dateText(c.end_date)) : '—'}</dd>
        <dt>Progress</dt><dd><progress max="${c.total_classes}" value="${c.completed_classes}"></progress> ${c.completed_classes} of ${c.total_classes} classes</dd>
        <dt>Attendance</dt><dd>${c.attendance.completed} done · ${c.attendance.student_absent} student absent · ${c.attendance.teacher_absent} teacher absent · ${c.attendance.cancelled} cancelled</dd>
        <dt>Fees</dt><dd>${inr(c.payments.paid)} paid of ${inr(c.payments.total)}${c.payments.pending ? ` · ${inr(c.payments.pending)} pending` : ''}${c.payments.overdue ? ` · <b class="mon-bad">${inr(c.payments.overdue)} overdue</b>` : ''}</dd>
      </dl>
      ${c.upcoming.length ? `<h3>Next classes</h3><ul class="mon-list">${c.upcoming.map(x => `<li>${esc(when(x.at))} · ${x.minutes} min${x.teacher !== c.teacher ? ' · ' + esc(x.teacher) : ''}</li>`).join('')}</ul>` : ''}
      ${c.recent.length ? `<h3>Recent classes</h3><ul class="mon-list">${c.recent.map(x => `<li>${esc(when(x.at))} · <b>${esc(x.status)}</b>${x.topics ? ' · ' + esc(x.topics) : ''}</li>`).join('')}</ul>` : ''}
    </section>`;
  return `<dl class="mon-facts"><dt>Student</dt><dd><b>${esc(s.name)}</b>${s.age ? ', age ' + esc(s.age) : ''}</dd>
      <dt>Student ID</dt><dd>${esc(s.code)} · ${esc(s.lead_id)}</dd>
      ${s.parent ? `<dt>Parent</dt><dd>${esc(s.parent)}</dd>` : ''}${s.location ? `<dt>Location</dt><dd>${esc(s.location)}</dd>` : ''}</dl>
    ${d.courses.length ? d.courses.map(course).join('') : '<p class="muted">No course yet.</p>'}
    <p class="small muted">Updated ${esc(new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }))} IST.</p>`;
}
