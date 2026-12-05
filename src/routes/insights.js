'use strict';
// Dashboard insights (Manager, Admin, Report Viewer): headline figures with their trend, and the charts on the
// Dashboard — fees against the sales team's fee target, enquiry → admission, active students, unpaid fees by age,
// students by level, teacher load and the sales team this month. Worked out from the records each time.
const { today, addDays, istDay } = require('../util');

const SESSION_KEY = `CASE WHEN cl.format IN ('3:1','10:1') THEN 'g' || cl.teacher_id || '@' || cl.scheduled_at ELSE 'c' || cl.id END`;
const monthKey = d => d.slice(0, 7);
const monthsBack = (t, n) => { const out = []; let [y, m] = t.slice(0, 7).split('-').map(Number); for (let i = 0; i < n; i++) { out.unshift(`${y}-${String(m).padStart(2, '0')}`); if (--m < 1) { m = 12; y--; } } return out; };
const monthEnd = k => { const [y, m] = k.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);

module.exports = (app, { db, access }) => {
  const { perm } = access;
  app.get('/api/dashboard/insights', perm('reports'), async (_req, res) => {
    const t = today(); const months = monthsBack(t, 12); const from = `${months[0]}-01`;
    const thisMonth = months.at(-1); const day = Number(t.slice(8));
    const prevMonth = months.at(-2); const prevSame = `${prevMonth}-${String(Math.min(day, Number(monthEnd(prevMonth).slice(8)))).padStart(2, '0')}`;
    const byMonth = (rows, key = 'v') => months.map(k => Number((rows.find(r => r.m === k) || {})[key] || 0));

    // Fees collected (Paid, by date received) and the sales team's fee target, per month.
    const fees = await db.all(`SELECT substr(date,1,7) AS m, SUM(amount)::int AS v FROM payments WHERE status = 'Paid' AND date >= ? AND date <= ? GROUP BY 1`, [from, t]);
    const targets = await db.all(`SELECT month AS m, SUM(fee_target)::int AS v FROM rep_targets WHERE month >= ? AND fee_target IS NOT NULL GROUP BY 1`, [months[0]]);
    // New admissions (not renewals) per month.
    const adm = await db.all(`SELECT substr(admission_date,1,7) AS m, COUNT(*)::int AS v FROM enrollments WHERE renewal_of IS NULL AND admission_date >= ? GROUP BY 1`, [from]);
    // Students with a running course on a day: admitted by then and not yet finished (graduated, terminated or ended).
    const activeOn = async d => (await db.get(`SELECT COUNT(DISTINCT student_id)::int AS n FROM enrollments e
      WHERE e.admission_date <= ? AND e.status NOT IN ('Cancelled', 'Upcoming')
        AND (e.status IN ('Active', 'Paused') AND e.graduated_at IS NULL OR COALESCE(e.graduated_at, e.terminated_on, e.end_date, '9999') > ?)`, [d, d])).n;
    const active = []; for (const k of months) active.push(await activeOn(k === thisMonth ? t : monthEnd(k)));
    // Attendance: classes held of the classes the student was due at (teacher absence and cancellations left out).
    const att = await db.all(`SELECT substr(scheduled_at,1,7) AS m, COUNT(*) FILTER (WHERE status = 'Completed')::int AS held,
      COUNT(*) FILTER (WHERE status = 'Student Absent')::int AS missed FROM classes WHERE scheduled_at >= ? AND scheduled_at <= ? GROUP BY 1`, [from, `${t}T23:59`]);
    const attWindow = async (a, b) => { const r = await db.get(`SELECT COUNT(*) FILTER (WHERE status = 'Completed')::int AS held, COUNT(*) FILTER (WHERE status = 'Student Absent')::int AS missed
      FROM classes WHERE scheduled_at >= ? AND scheduled_at <= ?`, [a, `${b}T23:59`]); return pct(r.held, r.held + r.missed); };
    // Renewal rate: of the courses that finished in a window, how many have a next course.
    const renWindow = async (a, b) => { const r = await db.get(`SELECT COUNT(*)::int AS done, COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM enrollments n WHERE n.renewal_of = e.id))::int AS renewed
      FROM enrollments e WHERE COALESCE(e.graduated_at, CASE WHEN e.status = 'Completed' THEN e.end_date END) BETWEEN ? AND ?`, [a, b]); return { rate: pct(r.renewed, r.done), done: r.done }; };
    const renewal = []; for (const k of months) renewal.push((await renWindow(`${k}-01`, monthEnd(k))).rate);
    const sum = async (sql, a, b) => (await db.get(sql, [a, b])).v || 0;
    const feeSql = `SELECT COALESCE(SUM(amount),0)::int AS v FROM payments WHERE status = 'Paid' AND date >= ? AND date <= ?`;
    const admSql = `SELECT COUNT(*)::int AS v FROM enrollments WHERE renewal_of IS NULL AND admission_date >= ? AND admission_date <= ?`;
    const ren90 = await renWindow(addDays(t, -89), t); const renPrev = await renWindow(addDays(t, -179), addDays(t, -90));
    const kpi = {
      fees_mtd: await sum(feeSql, `${thisMonth}-01`, t), fees_prev: await sum(feeSql, `${prevMonth}-01`, prevSame),
      adm_mtd: await sum(admSql, `${thisMonth}-01`, t), adm_prev: await sum(admSql, `${prevMonth}-01`, prevSame),
      active_now: active.at(-1), active_prev: active.at(-2),
      att_30: await attWindow(addDays(t, -29), t), att_prev: await attWindow(addDays(t, -59), addDays(t, -30)),
      ren_90: ren90.rate, ren_90_done: ren90.done, ren_prev: renPrev.rate,
    };

    // Enquiry → admission over the 12 months.
    const n = async (sql, args) => (await db.get(sql, args)).n;
    const funnel = [
      ['Enquiries', await n(`SELECT ((SELECT COUNT(*) FROM candidates WHERE ${istDay('created_at')} >= ?) + (SELECT COUNT(*) FROM leads WHERE candidate_id IS NULL AND ${istDay('created_at')} >= ?))::int AS n`, [from, from])],
      ['Demos booked', await n(`SELECT COUNT(*)::int AS n FROM candidates WHERE pretest_at IS NOT NULL AND ${istDay('created_at')} >= ?`, [from])],
      ['Demos held', await n(`SELECT COUNT(*)::int AS n FROM pretest_results WHERE ${istDay('submitted_at')} >= ?`, [from])],
      ['Confirmed', await n(`SELECT COUNT(*)::int AS n FROM pretest_results WHERE admission_status = 'Confirmed' AND ${istDay('submitted_at')} >= ?`, [from])],
      ['Admitted', await n(`SELECT COUNT(*)::int AS n FROM enrollments WHERE renewal_of IS NULL AND admission_date >= ?`, [from])],
    ].map(([label, v]) => ({ label, n: v }));

    // Unpaid fees by how late they are.
    const pend = await db.all(`SELECT amount, date FROM payments p JOIN enrollments e ON e.id = p.enrollment_id WHERE p.status = 'Pending' AND e.status <> 'Cancelled'`);
    const aging = [['Not yet due', -1e9, 0], ['1–7 days late', 1, 7], ['8–30 days late', 8, 30], ['30+ days late', 31, 1e9]].map(([label, lo, hi]) => {
      const rows = pend.filter(p => { const late = Math.round((Date.parse(t) - Date.parse(p.date)) / 864e5); return late >= lo && late <= hi && (lo > 0 || late <= 0); });
      return { label, amount: rows.reduce((x, p) => x + p.amount, 0), n: rows.length };
    });
    // Students on a running course, by level.
    const levels = await db.all(`SELECT course, COUNT(DISTINCT student_id)::int AS n FROM enrollments WHERE status IN ('Active', 'Paused') AND graduated_at IS NULL GROUP BY course ORDER BY 2 DESC`);
    // Teacher load this month: sessions booked (not cancelled) of the monthly capacity.
    const teachers = await db.all(`SELECT tc.id, tc.name, tc.monthly_capacity AS cap,
        (SELECT COUNT(DISTINCT ${SESSION_KEY})::int FROM classes cl WHERE cl.teacher_id = tc.id AND cl.status <> 'Cancelled' AND substr(cl.scheduled_at,1,7) = ?) AS used
      FROM teachers tc WHERE tc.active = 1 ORDER BY 4 DESC, tc.name`, [thisMonth]);
    // Sales team this month: new admissions against the target, fees from their students; demos held in the last 90 days
    // that led to an admission (so it can't pass 100%).
    const reps = await db.all(`SELECT u.id, u.name,
        (SELECT COUNT(*)::int FROM enrollments e WHERE e.sales_rep_id = u.id AND e.renewal_of IS NULL AND substr(e.admission_date,1,7) = @m) AS admissions,
        (SELECT target_count FROM rep_targets rt WHERE rt.user_id = u.id AND rt.month = @m) AS target,
        (SELECT COUNT(*)::int FROM pretest_results pr JOIN candidates c ON c.id = pr.candidate_id WHERE c.sales_rep_id = u.id AND ${istDay('pr.submitted_at')} >= @since) AS held,
        (SELECT COUNT(*)::int FROM pretest_results pr JOIN candidates c ON c.id = pr.candidate_id WHERE c.sales_rep_id = u.id AND ${istDay('pr.submitted_at')} >= @since
          AND EXISTS (SELECT 1 FROM students s JOIN enrollments e ON e.student_id = s.id WHERE s.candidate_id = c.id)) AS held_admitted,
        (SELECT COALESCE(SUM(p.amount),0)::int FROM payments p JOIN enrollments e ON e.id = p.enrollment_id WHERE e.sales_rep_id = u.id AND p.status = 'Paid' AND substr(p.date,1,7) = @m) AS fees
      FROM users u WHERE u.active = 1 AND (u.role = 'sales' OR EXISTS (SELECT 1 FROM enrollments e WHERE e.sales_rep_id = u.id AND substr(e.admission_date,1,7) = @m))
      ORDER BY 3 DESC, u.name`, { m: thisMonth, since: addDays(t, -89) });

    res.json({ today: t, months, fees: byMonth(fees), fee_target: byMonth(targets), admissions: byMonth(adm), active,
      attendance: months.map(k => { const r = att.find(x => x.m === k); return r ? pct(r.held, r.held + r.missed) : null; }), renewal, kpi,
      funnel, aging, levels, teachers: teachers.filter(x => x.used || x.cap).map(x => ({ id: x.id, name: x.name, used: x.used, cap: x.cap })),
      reps: reps.map(r => ({ ...r, conversion: pct(r.held_admitted, r.held) })) });
  });
};
