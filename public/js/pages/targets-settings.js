// Settings → Targets & awards (Admin): award amounts, the automatic renewal award, the Project Manager families rate,
// and the sales target, bonus and incentive slabs.
import { api, get, html, raw, onSubmit, toast, options } from '../core.js';

export async function render(page) {
  const [a, si] = await Promise.all([get('/api/settings/awards'), get('/api/settings/sales-incentive')]);
  page.innerHTML = html`<div class="page-head"><div><h1>Targets &amp; awards</h1>
      <div class="sub">Award amounts, the renewal award to teachers, who families rate as Project Manager, and the sales target and incentive.</div></div></div>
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
    </section>
    <section class="panel" id="si-set"><h2>Sales target and incentive</h2>
      <p class="small muted">The number of new students a person admits in a month (renewals not counted) sets that month's rate. The rate is paid on fees received from those students, in the month they join and later as each instalment comes in, always at the rate of the month they joined. Calls → Summary &amp; targets can set a different students target for one person and month.</p>
      <form id="si-form" novalidate>
        <div class="grid3">
          <div class="field"><label for="si-n">Students a month (target)</label><input id="si-n" name="students" type="number" min="1" inputmode="numeric" value="${si.students}"></div>
          <div class="field"><label for="si-b">Bonus at the target (₹)</label><input id="si-b" name="bonus" type="number" min="0" inputmode="numeric" value="${si.bonus}"></div>
        </div>
        <fieldset><legend>Slabs</legend><div id="si-slabs"></div>
          <div class="row"><button class="btn small" type="button" id="si-add">Add a slab</button><button class="btn small" type="button" id="si-std">Use the standard slabs</button></div></fieldset>
        <div class="row top-gap"><button class="btn primary" type="submit">Save</button></div>
      </form>
    </section>`;
  const f = page.querySelector('#aw-form');
  onSubmit(f, async v => { await api('PUT', '/api/settings/awards', { ...v, renewal_auto: f.renewal_auto.checked }); toast('Award settings saved'); });
  // Slabs: each starts where the one before ends; the last one has no end.
  let slabs = si.slabs.map(x => ({ ...x }));
  const box = page.querySelector('#si-slabs');
  const draw = () => {
    box.innerHTML = slabs.map((x, i) => `<div class="si-slab"><span class="small">${i === 0 ? 'From 1' : `From <b data-from="${i}">${x.from}</b>`}</span>
      <div class="field"><label for="si-to${i}">to (students)</label><input id="si-to${i}" data-to="${i}" type="number" min="${x.from}" inputmode="numeric" value="${x.to ?? ''}" ${i === slabs.length - 1 ? 'disabled placeholder="and above"' : ''}></div>
      <div class="field"><label for="si-p${i}">Rate %</label><input id="si-p${i}" data-pct="${i}" type="number" min="0" max="50" step="0.5" inputmode="decimal" value="${x.pct}"></div>
      ${slabs.length > 1 ? `<button class="btn small" type="button" data-rm="${i}" aria-label="Remove slab ${i + 1}">Remove</button>` : ''}</div>`).join('');
  };
  const fix = () => { slabs.forEach((x, i) => { x.from = i === 0 ? 1 : (Number(slabs[i - 1].to) || slabs[i - 1].from) + 1; if (i === slabs.length - 1) x.to = null; }); };
  draw();
  box.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.to) { slabs[Number(t.dataset.to)].to = t.value === '' ? null : Number(t.value); fix(); draw(); }
    if (t.dataset.pct) slabs[Number(t.dataset.pct)].pct = Number(t.value);
  });
  box.addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (!b) return; slabs.splice(Number(b.dataset.rm), 1); fix(); draw(); });
  page.querySelector('#si-add').addEventListener('click', () => { const last = slabs[slabs.length - 1]; last.to = last.from + 9; slabs.push({ from: last.to + 1, to: null, pct: last.pct }); fix(); draw(); });
  page.querySelector('#si-std').addEventListener('click', () => { slabs = si.defaults.slabs.map(x => ({ ...x })); draw(); });
  onSubmit(page.querySelector('#si-form'), async v => {
    await api('PUT', '/api/settings/sales-incentive', { students: v.students, bonus: v.bonus, slabs });
    toast('Sales target and incentive saved');
  });
}
