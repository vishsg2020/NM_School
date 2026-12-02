'use strict';
// Sales targets and incentive (Calls → My target; Settings → Targets & awards).
// The number of new students a person admits in a month (renewals not counted) sets that month's rate from the slabs.
// The rate is paid on fees received from those students — in the month they join and later, as each instalment comes in,
// always at the rate of the month they joined. Reaching the students target in a month adds the bonus for that month.
const { today, thisMonth } = require('./util');

const KEY = 'sales_incentive';
const DEFAULTS = {
  students: 50, bonus: 2000,
  slabs: [{ from: 1, to: 10, pct: 0 }, { from: 11, to: 25, pct: 3 }, { from: 26, to: 40, pct: 4 }, { from: 41, to: null, pct: 5 }],
};

async function settings(db) {
  const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [KEY]);
  return { ...DEFAULTS, ...(r ? JSON.parse(r.value) : {}) };
}

/** Slabs from the settings form: consecutive, from 1, the last one open. */
function readSlabs(list) {
  const { bad, int } = require('./util');
  const rows = (Array.isArray(list) ? list : []).map((s, i) => ({
    from: int(s.from, { min: 1, max: 100000, required: true, name: `Slab ${i + 1} from` }),
    to: s.to === '' || s.to == null ? null : int(s.to, { min: 1, max: 100000, name: `Slab ${i + 1} to` }),
    pct: Number(s.pct),
  }));
  if (!rows.length) throw bad('Add at least one slab', { field: 'Slabs' });
  rows.forEach((s, i) => {
    if (!Number.isFinite(s.pct) || s.pct < 0 || s.pct > 50) throw bad(`Slab ${i + 1}: the % is 0 to 50`, { field: 'Slabs' });
    s.pct = Math.round(s.pct * 100) / 100;
    if (i === 0 && s.from !== 1) throw bad('The first slab starts at 1 student', { field: 'Slabs' });
    if (i > 0 && s.from !== rows[i - 1].to + 1) throw bad(`Slab ${i + 1} should start at ${rows[i - 1].to + 1}`, { field: 'Slabs' });
    if (i < rows.length - 1 && (s.to == null || s.to < s.from)) throw bad(`Slab ${i + 1} needs an end (only the last one is open)`, { field: 'Slabs' });
    if (i === rows.length - 1 && s.to != null) throw bad('The last slab has no end (e.g. 41 and above)', { field: 'Slabs' });
  });
  return rows;
}

const slabFor = (slabs, n) => (n < 1 ? null : slabs.find(s => n >= s.from && (s.to == null || n <= s.to)) || null);
const rateFor = (slabs, n) => { const s = slabFor(slabs, n); return s ? s.pct : 0; };
const money = n => Math.round(n);
const addMonths = (m, k) => { const [y, mm] = m.split('-').map(Number); const d = new Date(Date.UTC(y, mm - 1 + k, 1)); return d.toISOString().slice(0, 7); };

/** Everything Calls → My target shows for one person and one month. */
async function targetFor(db, userId, month = thisMonth()) {
  const s = await settings(db);
  const over = await db.get('SELECT target_count FROM rep_targets WHERE user_id = ? AND month = ?', [userId, month]);
  const target = over && over.target_count != null ? over.target_count : s.students;
  // Students admitted by month (new admissions, as in Calls → Summary and Reports).
  const counts = Object.fromEntries((await db.all(`SELECT substr(admission_date, 1, 7) AS m, COUNT(*)::int AS n FROM enrollments
    WHERE sales_rep_id = ? AND renewal_of IS NULL GROUP BY 1`, [userId])).map(r => [r.m, r.n]));
  const count = counts[month] || 0;
  const slab = slabFor(s.slabs, count);
  const rate = slab ? slab.pct : 0;
  const nextSlab = s.slabs.find(x => x.from > count && x.pct > rate) || null;

  // Fees received this month from this person's students, grouped by the month each student joined.
  const fees = await db.all(`SELECT substr(e.admission_date, 1, 7) AS m, SUM(p.amount)::float AS amount, COUNT(DISTINCT e.id)::int AS students_paying
    FROM payments p JOIN enrollments e ON e.id = p.enrollment_id
    WHERE e.sales_rep_id = ? AND e.renewal_of IS NULL AND p.status = 'Paid' AND substr(p.date, 1, 7) = ? AND substr(e.admission_date, 1, 7) <= ?
    GROUP BY 1 ORDER BY 1 DESC`, [userId, month, month]);
  const rows = fees.map(f => {
    const n = counts[f.m] || 0; const pct = rateFor(s.slabs, n);
    return { admission_month: f.m, students: n, rate: pct, fees: money(f.amount), students_paying: f.students_paying, incentive: money(f.amount * pct / 100) };
  });
  const feesTotal = rows.reduce((a, r) => a + r.fees, 0);
  const incentive = rows.reduce((a, r) => a + r.incentive, 0);
  const bonus = count >= target && target > 0 ? s.bonus : 0;

  // Pace (the current month only): where they should be by today for the target.
  let pace = null;
  if (month === thisMonth()) {
    const d = Number(today().slice(8, 10));
    const [y, mm] = month.split('-').map(Number);
    const days = new Date(Date.UTC(y, mm, 0)).getUTCDate();
    const expected = Math.round((target * d) / days);
    pace = { day: d, days, expected, ahead: count - expected, per_day_needed: count >= target ? 0 : Math.ceil(((target - count) / Math.max(1, days - d + 1)) * 10) / 10 };
  }
  const students = await db.all(`SELECT e.id, e.student_id, c.student_name, e.course, e.admission_date, e.total_fee::float AS total_fee,
      (SELECT COALESCE(SUM(p.amount), 0)::float FROM payments p WHERE p.enrollment_id = e.id AND p.status = 'Paid') AS paid,
      (SELECT COALESCE(SUM(p.amount), 0)::float FROM payments p WHERE p.enrollment_id = e.id AND p.status = 'Paid' AND substr(p.date, 1, 7) = @m) AS paid_this_month
    FROM enrollments e JOIN students st ON st.id = e.student_id JOIN candidates c ON c.id = st.candidate_id
    WHERE e.sales_rep_id = @u AND e.renewal_of IS NULL AND substr(e.admission_date, 1, 7) = @m ORDER BY e.admission_date DESC, e.id DESC`, { u: userId, m: month });
  const history = [];
  for (let i = 5; i >= 0; i--) { const m = addMonths(month, -i); const n = counts[m] || 0; history.push({ month: m, students: n, rate: rateFor(s.slabs, n) }); }
  return {
    month, target, target_from: over && over.target_count != null ? 'override' : 'settings', count, rate, slab, slabs: s.slabs, bonus_amount: s.bonus,
    next: nextSlab ? { at: nextSlab.from, pct: nextSlab.pct, need: nextSlab.from - count } : null,
    to_target: Math.max(0, target - count), pace, fees: feesTotal, incentive, bonus, total: incentive + bonus, rows, students, history,
  };
}

module.exports = { KEY, DEFAULTS, settings, readSlabs, slabFor, rateFor, targetFor, addMonths };
