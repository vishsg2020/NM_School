// Settings → Targets & awards (Admin): award amounts, the automatic renewal award, and the Project Manager families rate.
import { api, get, html, raw, onSubmit, toast, options } from '../core.js';

export async function render(page) {
  const a = await get('/api/settings/awards');
  page.innerHTML = html`<div class="page-head"><div><h1>Targets &amp; awards</h1>
      <div class="sub">Award amounts, the renewal award to teachers, and who families rate as Project Manager.</div></div></div>
    <section class="panel" id="aw-set"><h2>Awards</h2>
      <p class="small muted">Manage → Awards fills in these amounts; the Manager can change the amount on each award. Families' thank-yous to teachers carry no money until the Manager makes one a spot award.</p>
      <form id="aw-form" novalidate>
        <div class="grid3">
          <div class="field"><label for="as-spot">Spot award (₹)</label><input id="as-spot" name="spot" type="number" min="0" inputmode="numeric" value="${a.spot}"></div>
          <div class="field"><label for="as-star">Star of the month (₹)</label><input id="as-star" name="star_month" type="number" min="0" inputmode="numeric" value="${a.star_month}"></div>
          <div class="field"><label for="as-q">Teacher of the quarter (₹)</label><input id="as-q" name="teacher_quarter" type="number" min="0" inputmode="numeric" value="${a.teacher_quarter}"></div>
        </div>
        <div class="grid3">
          <div class="field"><label for="as-ren">Renewal award to the teacher (₹)</label><input id="as-ren" name="renewal" type="number" min="0" inputmode="numeric" value="${a.renewal}"></div>
          <div class="field"><label for="as-pm">Project Manager (families rate them)</label><select id="as-pm" name="pm_user_id">${raw(options(a.people.map(p => [p.id, p.name]), a.pm_user_id || '', 'Nobody yet'))}</select>
            <div class="hint">Shown to families as the person who looks after their classes.</div></div>
        </div>
        <label class="check"><input type="checkbox" name="renewal_auto" ${a.renewal_auto ? 'checked' : ''}> Give the renewal award automatically when a student renews (to the teacher of the course that was renewed)</label>
        <div class="row top-gap"><button class="btn primary" type="submit">Save</button></div>
      </form>
    </section>`;
  const f = page.querySelector('#aw-form');
  onSubmit(f, async v => { await api('PUT', '/api/settings/awards', { ...v, renewal_auto: f.renewal_auto.checked }); toast('Award settings saved'); });
}
