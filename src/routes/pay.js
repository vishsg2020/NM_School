'use strict';
const { isGroup } = require('../util');
// Monthly teacher pay statement, worked out from the class records (the app does not pay anyone).
// Rules from the teacher notices:
//  Regular   – monthly salary + ₹10 per completed 1:1 class + ₹45 per conducted 3:1 session;
//              emergency absences ("Teacher Absent"): the first in the month is free with at least 10 minutes'
//              notice, every further one is a ₹200 fine.
//  Freelance – ₹100 per completed 1:1 class + ₹150 per conducted 3:1 session; no salary, no fines.
// A 3:1 session counts once when at least one student attended (one of its class rows is Completed).
const { bad, int, idParam, thisMonth } = require('../util');

const DEFAULT_RATES = { regular_salary: 14000, regular_1to1: 10, regular_3to1: 45, absence_fine: 200, freelance_1to1: 100, freelance_3to1: 150 };

async function payRates(db) {
  const r = await db.get(`SELECT value FROM app_settings WHERE key = 'pay_rates'`);
  let saved = {}; try { saved = r && r.value ? JSON.parse(r.value) : {}; } catch { saved = {}; }
  return { ...DEFAULT_RATES, ...saved };
}
const pickMonth = m => { if (m === undefined || m === '') return thisMonth(); if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw bad('Month is not valid'); return m; };

/** Pay lines for every teacher who is active or had a class in the month. */
async function statement(db, month) {
  const rates = await payRates(db);
  const teachers = await db.all(`SELECT t.id, t.name, t.employment_type, t.monthly_salary, t.active FROM teachers t
    WHERE t.active = 1 OR EXISTS (SELECT 1 FROM classes cl WHERE cl.teacher_id = t.id AND substr(cl.scheduled_at,1,7) = @m)
    ORDER BY t.active DESC, t.name`, { m: month });
  const rows = await db.all(`SELECT cl.id, cl.class_code, cl.teacher_id, cl.format, cl.scheduled_at, cl.status, cl.absence_notice, c.student_name
    FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
    WHERE substr(cl.scheduled_at,1,7) = @m AND cl.status IN ('Completed','Teacher Absent') ORDER BY cl.scheduled_at, cl.id`, { m: month });
  const lines = teachers.map(t => {
    const mine = rows.filter(r => r.teacher_id === t.id);
    const one = mine.filter(r => r.format === '1:1' && r.status === 'Completed');
    // Sessions: one per 3:1 time slot with a Completed row; absences: one per 1:1 class or 3:1 time slot.
    const groupKeys = [...new Set(mine.filter(r => isGroup(r.format) && r.status === 'Completed').map(r => r.scheduled_at))];
    const absMap = new Map();
    for (const r of mine.filter(x => x.status === 'Teacher Absent')) {
      const k = isGroup(r.format) ? 'g' + r.scheduled_at : 'c' + r.id;
      const a = absMap.get(k) || { scheduled_at: r.scheduled_at, format: r.format, notice: false, classes: [] };
      if (r.absence_notice === 'Yes') a.notice = true;
      a.classes.push(r.class_code); absMap.set(k, a);
    }
    const absences = [...absMap.values()].sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
    const regular = t.employment_type === 'Regular';
    // First absence of the month is free only with notice; every further one is fined (Regular teachers only).
    absences.forEach((a, i) => { a.fine = regular ? (i === 0 && a.notice ? 0 : rates.absence_fine) : 0; });
    const rate1 = regular ? rates.regular_1to1 : rates.freelance_1to1;
    const rate3 = regular ? rates.regular_3to1 : rates.freelance_3to1;
    const salary = regular ? (t.monthly_salary ?? rates.regular_salary) : 0;
    const classPay = one.length * rate1 + groupKeys.length * rate3;
    const fines = absences.reduce((s, a) => s + a.fine, 0);
    return {
      id: t.id, name: t.name, employment_type: t.employment_type, active: Boolean(t.active), salary,
      classes_1to1: one.length, rate_1to1: rate1, sessions_3to1: groupKeys.length, rate_3to1: rate3, class_pay: classPay,
      absences: absences.length, fines, total: salary + classPay - fines,
      details: {
        classes_1to1: one.map(r => ({ class_code: r.class_code, at: r.scheduled_at, student: r.student_name })),
        sessions_3to1: groupKeys.map(k => ({ at: k, students: mine.filter(r => isGroup(r.format) && r.scheduled_at === k && r.status === 'Completed').map(r => r.student_name) })),
        absences,
      },
    };
  });
  return { month, rates, teachers: lines, total: lines.reduce((s, l) => s + l.total, 0) };
}

// ---------- Freelance pay by half-month (Dec 2026) ----------
// Freelancers are paid twice a month through NM Office: classes from the 1st to the 15th on the 25th, and from the
// 16th to the month end on the 10th of the next month. Two views: every class booked in the period (as if all are
// taught), and only the classes the teacher has updated as Completed (what is owed now).
const BOOKED = ['Scheduled', 'Completed', 'Student Absent', 'Teacher Absent'];
const lastDay = m => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).getUTCDate(); };
const nextMonth = m => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; };
const prevMonth = m => { const [y, mo] = m.split('-').map(Number); return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`; };
/** '2026-12-1' = 1–15 Dec, '2026-12-2' = 16–31 Dec. */
function period(key) {
  const today = require('../util').today();
  if (!key) key = `${today.slice(0, 7)}-${Number(today.slice(8)) <= 15 ? 1 : 2}`;
  const m = /^(\d{4}-(0[1-9]|1[0-2]))-([12])$/.exec(key);
  if (!m) throw bad('Period is not valid');
  const month = m[1]; const half = Number(m[3]);
  const from = `${month}-${half === 1 ? '01' : '16'}`; const to = `${month}-${half === 1 ? '15' : String(lastDay(month)).padStart(2, '0')}`;
  const payDay = half === 1 ? `${month}-25` : `${nextMonth(month)}-10`;
  return { key, month, half, from, to, pay_day: payDay };
}
/** The last 6 periods up to the current one, newest first. */
function periods() {
  const cur = period(); const out = [cur];
  let m = cur.month; let h = cur.half;
  while (out.length < 6) { if (h === 2) h = 1; else { h = 2; m = prevMonth(m); } out.push(period(`${m}-${h}`)); }
  return out;
}
async function freelance(db, key) {
  const pr = period(key);
  const rates = await payRates(db);
  const nowIst = new Date((process.env.NOW_OVERRIDE ? Date.parse(process.env.NOW_OVERRIDE) : Date.now()) + 330 * 60000).toISOString().slice(0, 16);
  const teachers = await db.all(`SELECT t.id, t.name, t.active FROM teachers t WHERE t.employment_type <> 'Regular'
    AND (t.active = 1 OR EXISTS (SELECT 1 FROM classes cl WHERE cl.teacher_id = t.id AND substr(cl.scheduled_at,1,10) BETWEEN @f AND @t))
    ORDER BY t.active DESC, t.name`, { f: pr.from, t: pr.to });
  const rows = await db.all(`SELECT cl.id, cl.class_code, cl.teacher_id, cl.format, cl.scheduled_at, cl.status, c.student_name
    FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
    WHERE substr(cl.scheduled_at,1,10) BETWEEN @f AND @t AND cl.status IN ('Scheduled','Completed','Student Absent','Teacher Absent')
    ORDER BY cl.scheduled_at, cl.id`, { f: pr.from, t: pr.to });
  const lines = teachers.map(t => {
    const mine = rows.filter(r => r.teacher_id === t.id);
    // 1:1: one per class; group: one per time slot (however many students).
    const ones = mine.filter(r => !isGroup(r.format));
    const slots = new Map();
    for (const r of mine.filter(x => isGroup(x.format))) { const g = slots.get(r.scheduled_at) || { at: r.scheduled_at, format: r.format, rows: [] }; g.rows.push(r); slots.set(r.scheduled_at, g); }
    const groups = [...slots.values()];
    const done1 = ones.filter(r => r.status === 'Completed');
    const doneG = groups.filter(g => g.rows.some(r => r.status === 'Completed'));
    const open1 = ones.filter(r => r.status === 'Scheduled' && r.scheduled_at < nowIst);
    const openG = groups.filter(g => g.rows.every(r => r.status === 'Scheduled') && g.at < nowIst);
    const booked1 = ones.filter(r => BOOKED.includes(r.status) && r.status !== 'Teacher Absent');
    const bookedG = groups.filter(g => g.rows.some(r => r.status !== 'Teacher Absent'));
    return {
      id: t.id, name: t.name, active: Boolean(t.active),
      one_done: done1.length, one_booked: booked1.length, group_done: doneG.length, group_booked: bookedG.length,
      not_updated: open1.length + openG.length,
      if_all: booked1.length * rates.freelance_1to1 + bookedG.length * rates.freelance_3to1,
      owed: done1.length * rates.freelance_1to1 + doneG.length * rates.freelance_3to1,
      details: [
        ...ones.map(r => ({ at: r.scheduled_at, what: '1:1 class', who: `${r.class_code} · ${r.student_name}`, status: r.status, pay: r.status === 'Completed' ? rates.freelance_1to1 : 0 })),
        ...groups.map(g => { const done = g.rows.some(r => r.status === 'Completed');
          return { at: g.at, what: `${g.format} session`, who: g.rows.map(r => `${r.student_name}${r.status === 'Completed' ? '' : ` (${r.status === 'Scheduled' ? 'not updated' : r.status.toLowerCase()})`}`).join(', '),
            status: done ? 'Completed' : g.rows.every(r => r.status === 'Scheduled') ? 'Scheduled' : g.rows[0].status, pay: done ? rates.freelance_3to1 : 0 }; }),
      ].sort((a, b) => a.at.localeCompare(b.at)),
    };
  }).filter(l => l.active || l.one_booked || l.group_booked || l.one_done || l.group_done);
  const sum = k => lines.reduce((a, l) => a + l[k], 0);
  return { period: pr, periods: periods(), now: nowIst, rates: { one: rates.freelance_1to1, group: rates.freelance_3to1 }, teachers: lines,
    total: { one_done: sum('one_done'), one_booked: sum('one_booked'), group_done: sum('group_done'), group_booked: sum('group_booked'), not_updated: sum('not_updated'), if_all: sum('if_all'), owed: sum('owed') } };
}

module.exports = (app, { db , access }) => {
  const { perm, requireAdmin: admin } = access;
  app.get('/api/freelance-pay', perm('teachers'), async (req, res) => {
    const r = await freelance(db, req.query.period);
    res.json({ ...r, teachers: r.teachers.map(({ details, ...rest }) => rest) });
  });
  app.get('/api/freelance-pay/:id', perm('teachers'), async (req, res) => {
    const r = await freelance(db, req.query.period);
    const t = r.teachers.find(x => x.id === idParam(req.params.id));
    if (!t) throw bad('No classes for this teacher in that period');
    res.json({ period: r.period, rates: r.rates, ...t });
  });
  // Ask a freelancer to update their past classes (bell + phone notification).
  app.post('/api/freelance-pay/:id/remind', perm('teachers'), async (req, res) => {
    const r = await freelance(db, req.body.period);
    const t = r.teachers.find(x => x.id === idParam(req.params.id));
    if (!t || !t.not_updated) throw bad('Nothing to update for this teacher');
    const users = (await db.all(`SELECT id FROM users WHERE teacher_id = ? AND active = 1`, [t.id])).map(u => u.id);
    if (!users.length) throw bad(`${t.name} has no login yet`);
    await require('../notify').notify(db, users, { kind: 'classes_to_update', title: `Please update ${t.not_updated} class${t.not_updated === 1 ? '' : 'es'}`,
      body: `Classes between ${r.period.from} and ${r.period.to} are still Scheduled. Pay is worked out from updated classes.`, link: '#/classes?tab=update' }, req.user.id);
    res.json({ ok: true, sent_to: users.length });
  });
  app.get('/api/freelance-pay-export', perm('teachers'), async (req, res) => {
    const r = await freelance(db, req.query.period);
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook(); wb.creator = 'Nalla Malayalam Language Academy';
    const money = '"₹"#,##0';
    const sum = wb.addWorksheet('Summary');
    sum.columns = [{ header: 'Teacher', key: 'name', width: 24 }, { header: '1:1 done', key: 'one_done', width: 9 }, { header: '1:1 booked', key: 'one_booked', width: 10 },
      { header: 'Group done', key: 'group_done', width: 10 }, { header: 'Group booked', key: 'group_booked', width: 12 }, { header: 'Not updated', key: 'not_updated', width: 11 },
      { header: 'If all booked are taught', key: 'if_all', width: 20 }, { header: 'Owed (updated)', key: 'owed', width: 15 }];
    r.teachers.forEach(t => sum.addRow(t));
    sum.addRow({ name: 'Total', ...r.total }).font = { bold: true };
    sum.getRow(1).font = { bold: true };
    ['if_all', 'owed'].forEach(k => { sum.getColumn(k).numFmt = money; });
    sum.addRow([]);
    sum.addRow([`Freelance pay ${r.period.from} to ${r.period.to}, pay day ${r.period.pay_day}. ₹${r.rates.one} per completed 1:1 class, ₹${r.rates.group} per completed group session.`]).font = { italic: true };
    for (const t of r.teachers) {
      const ws = wb.addWorksheet(t.name.replace(/[*?:\\/[\]]/g, ' ').slice(0, 31) || `Teacher ${t.id}`);
      ws.columns = [{ header: 'Date & time (IST)', key: 'at', width: 20 }, { header: 'What', key: 'what', width: 14 }, { header: 'Class / students', key: 'who', width: 44 }, { header: 'Status', key: 'status', width: 15 }, { header: 'Pay', key: 'pay', width: 9 }];
      ws.getRow(1).font = { bold: true };
      t.details.forEach(x => ws.addRow({ ...x, at: x.at.replace('T', ' ') }));
      ws.addRow({ what: 'Owed', pay: t.owed }).font = { bold: true };
      ws.getColumn('pay').numFmt = money;
    }
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="Nalla-Malayalam-freelance-pay-${r.period.from}-to-${r.period.to}.xlsx"`, 'Cache-Control': 'no-store' });
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  });

  app.get('/api/teacher-pay', perm('teachers'), async (req, res) => {
    const s = await statement(db, pickMonth(req.query.month));
    res.json({ ...s, teachers: s.teachers.map(({ details, ...rest }) => rest) });
  });
  app.get('/api/teacher-pay/:id', perm('teachers'), async (req, res) => {
    const s = await statement(db, pickMonth(req.query.month));
    const t = s.teachers.find(x => x.id === idParam(req.params.id));
    if (!t) throw bad('No pay lines for this teacher in that month');
    res.json({ month: s.month, ...t });
  });
  app.get('/api/teacher-pay-export', perm('teachers'), async (req, res) => {
    const month = pickMonth(req.query.month);
    const s = await statement(db, month);
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook(); wb.creator = 'Nalla Malayalam Language Academy';
    const money = '"₹"#,##0';
    const sum = wb.addWorksheet('Summary');
    sum.columns = [
      { header: 'Teacher', key: 'name', width: 24 }, { header: 'Type', key: 'employment_type', width: 11 },
      { header: 'Salary', key: 'salary', width: 11 }, { header: '1:1 classes', key: 'classes_1to1', width: 11 }, { header: '1:1 rate', key: 'rate_1to1', width: 9 },
      { header: '3:1 sessions', key: 'sessions_3to1', width: 12 }, { header: '3:1 rate', key: 'rate_3to1', width: 9 }, { header: 'Class pay', key: 'class_pay', width: 11 },
      { header: 'Absences', key: 'absences', width: 10 }, { header: 'Fines', key: 'fines', width: 9 }, { header: 'Total', key: 'total', width: 12 },
    ];
    s.teachers.forEach(t => sum.addRow(t));
    sum.addRow({ name: 'Total', total: s.total }).font = { bold: true };
    sum.getRow(1).font = { bold: true };
    ['salary', 'rate_1to1', 'rate_3to1', 'class_pay', 'fines', 'total'].forEach(k => { sum.getColumn(k).numFmt = money; });
    sum.addRow([]);
    sum.addRow([`Teacher pay for ${month}, worked out from completed classes. Statement only; nothing is paid by the app.`]).font = { italic: true };
    for (const t of s.teachers) {
      const ws = wb.addWorksheet(t.name.replace(/[*?:\\/[\]]/g, ' ').slice(0, 31) || `Teacher ${t.id}`);
      ws.columns = [{ header: 'Date & time (IST)', key: 'at', width: 20 }, { header: 'What', key: 'what', width: 16 }, { header: 'Class / students', key: 'who', width: 44 }, { header: 'Amount', key: 'amount', width: 11 }];
      ws.getRow(1).font = { bold: true };
      t.details.classes_1to1.forEach(c => ws.addRow({ at: c.at.replace('T', ' '), what: '1:1 class', who: `${c.class_code} · ${c.student}`, amount: t.rate_1to1 }));
      t.details.sessions_3to1.forEach(g => ws.addRow({ at: g.at.replace('T', ' '), what: '3:1 session', who: g.students.join(', '), amount: t.rate_3to1 }));
      t.details.absences.forEach(a => ws.addRow({ at: a.scheduled_at.replace('T', ' '), what: 'Teacher absent', who: `${a.classes.join(', ')}${a.notice ? ' · notice given' : ' · no notice'}`, amount: -a.fine }));
      if (t.salary) ws.addRow({ what: 'Monthly salary', amount: t.salary });
      ws.addRow({ what: 'Total', amount: t.total }).font = { bold: true };
      ws.getColumn('amount').numFmt = money;
    }
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="Nalla-Malayalam-teacher-pay-${month}.xlsx"`,
      'Cache-Control': 'no-store',
    });
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  });

  app.get('/api/settings/pay-rates', perm('teachers'), async (_req, res) => res.json({ rates: await payRates(db), defaults: DEFAULT_RATES }));
  app.put('/api/settings/pay-rates', admin, async (req, res) => {
    const out = {};
    for (const k of Object.keys(DEFAULT_RATES)) out[k] = int(req.body[k], { min: 0, max: 1_000_000, required: true, name: k.replace(/_/g, ' ') });
    await db.run(`INSERT INTO app_settings (key, value, updated_by) VALUES ('pay_rates', ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [JSON.stringify(out), req.user.id]);
    res.json({ rates: await payRates(db), defaults: DEFAULT_RATES });
  });
};
module.exports.freelance = freelance;
module.exports.statement = statement;
module.exports.DEFAULT_RATES = DEFAULT_RATES;
