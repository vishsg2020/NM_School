// Weekly hours picker, shared by teacher registration and the Manager's teacher form: the teaching days, one set of times
// for all of them (morning / afternoon / evening, or exact times), and optionally different times on some days. Saves as
// ordinary per-day times, so booking and Free class times work as before. Also the short summary used in lists.
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const PERIODS = [['morning', 'Morning', 360, 720, '6–12'], ['afternoon', 'Afternoon', 720, 1020, '12–5'], ['evening', 'Evening', 1020, 1320, '5–10']];
const e = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const mins = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const t12 = m => { const h = Math.floor(m / 60); const mm = m % 60; return `${((h + 11) % 12) + 1}${mm ? ':' + String(mm).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`; };
const t12full = m => { const h = Math.floor(m / 60); return `${((h + 11) % 12) + 1}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
/** "7–8 AM", "9 AM–3 PM". */
export function span(s, en) {
  const a = t12(s); const b = t12(en);
  return a.slice(-2) === b.slice(-2) ? `${a.slice(0, -3)}–${b}` : `${a}–${b}`;
}
const hrs = m => `${+(m / 60).toFixed(1)} h`;

/** Joins touching or overlapping times; list of [start, end] minutes. */
function join(list) {
  const out = [];
  for (const [s, en] of [...list].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], en); else out.push([s, en]);
  }
  return out;
}
const cut = (list, s, en) => list.flatMap(([a, b]) => (b <= s || en <= a ? [[a, b]] : [...(a < s ? [[a, s]] : []), ...(en < b ? [[en, b]] : [])]));
const key = list => list.map(x => x.join('-')).join(',');
const total = list => list.reduce((a, [s, en]) => a + en - s, 0);

/** Days grouped by identical times: [{days: [1,2,3], times: [[s,e]...]}], in week order. */
export function groupHours(hours) {
  const by = new Map();
  for (const wd of ORDER) {
    const t = join(hours.filter(h => h.weekday === wd).map(h => [mins(h.start_time), mins(h.end_time)]));
    if (!t.length) continue;
    const k = key(t);
    if (!by.has(k)) by.set(k, { days: [], times: t });
    by.get(k).days.push(wd);
  }
  return [...by.values()];
}
/** "Mon–Fri", "Mon, Wed, Fri", "Sat". */
export function daysText(days) {
  const idx = days.map(d => ORDER.indexOf(d)).sort((a, b) => a - b);
  const runs = []; for (const i of idx) { const r = runs[runs.length - 1]; if (r && i === r[1] + 1) r[1] = i; else runs.push([i, i]); }
  return runs.map(([a, b]) => (b - a >= 2 ? `${DAY[ORDER[a]]}–${DAY[ORDER[b]]}` : a === b ? DAY[ORDER[a]] : `${DAY[ORDER[a]]}, ${DAY[ORDER[b]]}`)).join(', ');
}
/** One line per group: "Mon–Fri · 7–8 AM, 5–10 PM". */
export const summaryLines = hours => groupHours(hours).map(g => `${daysText(g.days)} · ${g.times.map(([s, en]) => span(s, en)).join(', ')}`);

/**
 * Mounts the picker. hours: [{weekday, start_time, end_time}]. Options: regular (Regular teacher), minHours (6),
 * preset: [days, start, end] for a "Fill …" button. Returns { hours(), shortDays() }.
 */
export function mountHours(el, { hours = [], regular = false, minHours = 6, preset = null, onChange } = {}) {
  const groups = groupHours(hours);
  const main = groups.slice().sort((a, b) => b.days.length - a.days.length)[0];
  let days = new Set(groups.flatMap(g => g.days));
  let common = main ? main.times.map(x => [...x]) : [];
  const over = new Map(groups.filter(g => g !== main).flatMap(g => g.days.map(d => [d, g.times.map(x => [...x])])));
  let picking = false;
  const id = Math.random().toString(36).slice(2, 7);
  const times = []; for (let m = 300; m <= 1410; m += 30) times.push(m);
  const timesFor = wd => (over.has(wd) ? over.get(wd) : common);
  const result = () => ORDER.filter(wd => days.has(wd)).flatMap(wd => join(timesFor(wd)).map(([s, en]) => ({ weekday: wd, start_time: hhmm(s), end_time: hhmm(en) })));
  const short = () => (regular ? ORDER.filter(wd => days.has(wd)).map(wd => [wd, total(join(timesFor(wd)))]).filter(([, m]) => m < minHours * 60) : []);
  const addRow = (tag, from = 420, to = 480) => `<div class="hp-add"><label class="small" for="hp-f-${id}-${tag}">From</label><select id="hp-f-${id}-${tag}" data-from="${tag}">${times.map(m => `<option value="${m}" ${m === from ? 'selected' : ''}>${t12full(m)}</option>`).join('')}</select>
    <label class="small" for="hp-t-${id}-${tag}">To</label><select id="hp-t-${id}-${tag}" data-to="${tag}">${times.map(m => `<option value="${m}" ${m === to ? 'selected' : ''}>${t12full(m)}</option>`).join('')}</select>
    <button type="button" class="btn small" data-addt="${tag}">+ Add</button></div>`;
  const chipList = (list, tag) => `<div class="hp-chips">${join(list).map(([s, en]) => `<button type="button" class="hp-chip" data-cut="${tag}|${s}|${en}" aria-label="Remove ${e(span(s, en))}">${e(span(s, en))} ✕</button>`).join('') || '<span class="small muted">No times yet.</span>'}</div>`;
  const draw = () => {
    common = join(common);
    const has = ([, , s, en]) => common.some(([a, b]) => a <= s && en <= b);
    const free = ORDER.filter(wd => days.has(wd) && !over.has(wd));
    const sh = short(); const res = result();
    el.innerHTML = `<div class="hp-q">Which days?</div>
      <div class="hp-days" role="group" aria-label="Teaching days">${ORDER.map(wd => `<button type="button" class="hp-day ${days.has(wd) ? 'on' : ''}" data-day="${wd}" aria-pressed="${days.has(wd)}">${DAY[wd]}</button>`).join('')}</div>
      <div class="hp-q">What times? <span class="small muted">(the same every day you picked)</span></div>
      <div class="hp-per">${PERIODS.map(p => `<button type="button" class="hp-p ${has(p) ? 'on' : ''}" data-p="${p[0]}" aria-pressed="${has(p)}">${p[1]}<br>${p[4]}${has(p) ? ' ✓' : ''}</button>`).join('')}</div>
      <div class="small muted hp-or">or exact times:</div>${chipList(common, 'c')}${addRow('c')}
      ${preset ? `<button type="button" class="btn small hp-preset" data-preset>Fill ${e(daysText(preset[0]))}, ${e(span(preset[1], preset[2]))}</button>` : ''}
      ${[...over.keys()].filter(wd => days.has(wd)).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)).map(wd => `<div class="hp-over"><div class="hp-over-h"><b>${DAY[wd]}</b><button type="button" class="linklike small" data-same="${wd}">Same as other days</button></div>${chipList(over.get(wd), wd)}${addRow(wd)}</div>`).join('')}
      ${free.length > 1 || (free.length === 1 && over.size) ? (picking ? `<p class="small hp-pick">Pick a day to change: ${free.map(wd => `<button type="button" class="linklike" data-diff="${wd}">${DAY[wd]}</button>`).join(' · ')}</p>`
    : '<p class="small"><button type="button" class="linklike" data-picking>Different times on some days?</button></p>') : ''}
      <div class="hp-sum ${sh.length ? 'warn' : ''}" role="status">${res.length ? summaryLines(res).map(l => `<b>${e(l)}</b>`).join('<br>') : '<b>No hours yet</b>'}
        <div class="small">${hrs(total(res.map(r => [mins(r.start_time), mins(r.end_time)])))} a week${regular ? ` · Regular: at least ${minHours} hours each teaching day${sh.length ? ` <span class="hp-short">${sh.map(([wd, m]) => `${DAY[wd]} has ${hrs(m)}`).join(', ')}</span>` : ' ✓'}` : ''}</div></div>`;
    onChange && onChange();
  };
  el.addEventListener('click', ev => {
    const b = ev.target.closest('button'); if (!b || !el.contains(b)) return;
    const d = b.dataset;
    if (d.day) { const wd = Number(d.day); if (days.has(wd)) { days.delete(wd); over.delete(wd); } else days.add(wd); }
    else if (d.p) { const p = PERIODS.find(x => x[0] === d.p); common = common.some(([a, z]) => a <= p[2] && p[3] <= z) ? cut(common, p[2], p[3]) : [...common, [p[2], p[3]]]; }
    else if (d.cut) { const [tag, s, en] = d.cut.split('|'); if (tag === 'c') common = cut(common, +s, +en); else over.set(+tag, cut(over.get(+tag), +s, +en)); }
    else if (d.addt) {
      const tag = d.addt; const s = Number(el.querySelector(`[data-from="${tag}"]`).value); const en = Number(el.querySelector(`[data-to="${tag}"]`).value);
      if (en <= s) { b.setCustomValidity?.('The end must be after the start'); b.title = 'The end must be after the start'; return; }
      if (tag === 'c') common = [...common, [s, en]]; else over.set(+tag, join([...over.get(+tag), [s, en]]));
    } else if (d.same) over.delete(Number(d.same));
    else if (d.picking !== undefined) picking = true;
    else if (d.diff) { over.set(Number(d.diff), common.map(x => [...x])); picking = false; }
    else if (d.preset !== undefined) { days = new Set(preset[0]); common = [[preset[1], preset[2]]]; over.clear(); }
    else return;
    draw();
  });
  draw();
  return { hours: result, shortDays: short };
}
