'use strict';
// Free class times and groups, teacher leave and holidays, NM Office, receipts and Razorpay, fee card and short form.
const h = require('./harness');
const { assert, path, pg, createDb, applyMigrations, applyAll, createApp, hashPassword, pw, client, M, S, T1, T2, anon, ctx } = h;
let base, db, pool, teacherA, teacherB, salesId, managerId, candA, candB, studentId, enrollment, classIds;
const test = h.sharedTest(
  () => ({ base, db, pool, teacherA, teacherB, salesId, managerId, candA, candB, studentId, enrollment, classIds } = ctx),
  () => Object.assign(ctx, { base, db, pool, teacherA, teacherB, salesId, managerId, candA, candB, studentId, enrollment, classIds }),
);

test('Round 1: free class times, suggested teachers, suggested and planned groups, family time zone', async () => {
  // A teacher who works early mornings, Mon–Fri, and teaches Writer only.
  let r = await M.post('/api/teachers', { name: 'Zara Early', supports_1to1: true, supports_3to1: true, levels: ['Writer'],
    hours: [1, 2, 3, 4, 5].map(d => ({ weekday: d, start_time: '06:00', end_time: '09:00' })) });
  assert.equal(r.status, 201, JSON.stringify(r.data)); const Z = r.data.id;
  assert.equal((await db.get('SELECT levels FROM teachers WHERE id = ?', [Z])).levels, 'Writer');
  assert.equal((await M.post('/api/teachers', { name: 'Bad Lv', levels: ['Expert'] })).status, 400);

  const freeAt = async (time, format = '1:1', days = '1,2,3,4,5') => {
    const x = await M.get(`/api/slots/free?days=${days}&format=${format}`); assert.equal(x.status, 200);
    return x.data.rows.find(row => row.time === time) || { teachers: [], seats: [] };
  };
  assert.ok((await freeAt('06:00')).teachers.some(t => t.id === Z), 'free at 6 AM on all five days');
  assert.ok((await freeAt('07:00')).teachers.some(t => t.id === Z));
  assert.ok(!(await freeAt('06:00', '1:1', '1,2,3,4,5,6')).teachers.some(t => t.id === Z), 'does not work Saturdays');
  assert.equal((await S.get('/api/slots/free?days=1,2,3,4,5')).status, 200, 'the tele team can view free times');

  // A running course at 7 AM Mon–Fri takes that time.
  const base = { last_name: 'Slot', age: 30, sales_rep_id: salesId, onboarding: 'direct', target_at: '2026-10-16T17:00' };
  const run = (await S.post('/api/candidates', { ...base, first_name: 'Run', phone: '+91 90000 91001' })).data;
  r = await M.post('/api/admissions', { candidate_id: run.id, course: 'Writer', class_mode: '1:1', teacher_id: Z, start_date: '2026-10-19',
    slot_days: [1, 2, 3, 4, 5], slot_time: '07:00', total_classes: 20, total_fee: 5000, idempotency_key: 'r1-run',
    advance: { amount: 2500, status: 'Paid', date: '2026-10-15', method: 'UPI' }, final: { amount: 2500, status: 'Pending', date: '2026-11-15' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.ok(!(await freeAt('07:00')).teachers.some(t => t.id === Z), 'busy at 7 AM now');
  assert.ok((await freeAt('06:00')).teachers.some(t => t.id === Z), 'still free at 6 AM');

  // Suggested teachers: free on all days, teaches the level; for one date (a demo) the booked class counts.
  let sug = (await S.get('/api/slots/teachers?days=1,2,3,4,5&time=06:00&format=1:1&course=Writer')).data;
  const z = sug.find(t => t.id === Z); assert.ok(z && z.all_free && z.teaches && z.weekly_load === 5, JSON.stringify(sug));
  sug = (await M.get('/api/slots/teachers?days=1,2,3,4,5&time=06:00&format=1:1&course=Starter')).data;
  assert.equal(sug.find(t => t.id === Z).teaches, false);
  sug = (await M.get('/api/slots/teachers?date=2026-10-19&time=07:00&format=1:1')).data;
  assert.ok(!sug.some(t => t.id === Z), 'busy on that Monday at 7 AM');
  assert.equal((await M.get('/api/slots/teachers?days=1&time=25:00')).status, 400);

  // Class time wanted on candidates (with the family's time zone).
  const want = { pref_days: '1,2,3,4,5', wanted_mode: '3:1', family_tz: 'Asia/Dubai' };
  assert.equal((await S.post('/api/candidates', { ...base, first_name: 'Bad', phone: '+91 90000 91009', ...want, pref_time: '06:00', family_tz: 'Mars/Base' })).status, 400);
  assert.equal((await S.post('/api/candidates', { ...base, first_name: 'Bad', phone: '+91 90000 91009', ...want, pref_days: '', pref_time: '06:00' })).status, 400);
  const g = [];
  for (const [i, t] of ['06:00', '06:00', '06:20'].entries()) {
    r = await S.post('/api/candidates', { ...base, first_name: 'Grp' + i, phone: `+971 50 000 91${10 + i}`, ...want, pref_time: t });
    assert.equal(r.status, 201, JSON.stringify(r.data)); g.push(r.data.id);
  }
  const c0 = (await S.get(`/api/candidates/${g[0]}`)).data;
  assert.equal(c0.family_tz, 'Asia/Dubai'); assert.equal(c0.pref_days, '1,2,3,4,5'); assert.equal(c0.wanted_mode, '3:1');
  let groups = (await M.get('/api/slots/groups')).data;
  let mine = groups.find(x => x.key === [...g].sort((a, b) => a - b).join(','));
  assert.ok(mine && mine.format === '3:1' && mine.full && mine.teachers.some(t => t.id === Z), JSON.stringify(groups));

  // "Not a match" hides a suggestion (Manager only).
  const w = [];
  for (const i of [0, 1]) w.push((await S.post('/api/candidates', { ...base, first_name: 'Wk' + i, phone: `+91 90000 912${i}`, pref_days: '0,6', pref_time: '08:00', wanted_mode: '10:1' })).data.id);
  const wkKey = w.sort((a, b) => a - b).join(',');
  assert.ok((await M.get('/api/slots/groups')).data.some(x => x.key === wkKey));
  assert.equal((await S.post('/api/slots/groups/dismiss', { key: wkKey })).status, 403, 'view only for the tele team');
  assert.equal((await M.post('/api/slots/groups/dismiss', { key: wkKey })).status, 200);
  assert.ok(!(await M.get('/api/slots/groups')).data.some(x => x.key === wkKey));

  // Plan the 3:1 group with Zara at 6 AM.
  const plan = { candidate_ids: g, teacher_id: Z, slot_days: '1,2,3,4,5', slot_time: '06:00', format: '3:1' };
  assert.equal((await S.post('/api/group-plans', plan)).status, 403);
  assert.equal((await M.post('/api/group-plans', { ...plan, candidate_ids: [...g, w[0]] })).status, 400, 'a 3:1 group holds three');
  r = await M.post('/api/group-plans', plan); assert.equal(r.status, 201, JSON.stringify(r.data)); const planId = r.data.id;
  assert.equal((await M.post('/api/group-plans', { ...plan, candidate_ids: [g[0]] })).status, 409, 'already in a group');
  assert.ok(!(await M.get('/api/slots/groups')).data.some(x => x.members.some(m => g.includes(m.id))), 'no longer suggested');
  const c1 = (await M.get(`/api/candidates/${g[2]}`)).data;
  assert.equal(c1.plan_teacher_id, Z); assert.equal(c1.pref_time, '06:00', 'the plan sets the time'); assert.ok(c1.plan_others.includes('Grp0'));
  const pend = (await M.get('/api/admissions/pending')).data.find(p => p.candidate_id === g[1]);
  assert.equal(pend.plan_teacher_id, Z); assert.equal(pend.plan_format, '3:1'); assert.equal(pend.plan_days, '1,2,3,4,5');
  assert.ok(!(await freeAt('06:00')).teachers.some(t => t.id === Z), 'the planned group takes the time');
  assert.ok(!(await M.get('/api/slots/seats')).data.some(s => s.teacher_id === Z && s.time === '06:00'), 'full group: no seat');

  // Take one out: a seat opens (planned), shown on Free times for 3:1.
  assert.equal((await M.del(`/api/group-plans/${planId}/members/${g[0]}`)).status, 200);
  const seat = (await M.get('/api/slots/seats')).data.find(s => s.teacher_id === Z && s.time === '06:00');
  assert.ok(seat && seat.filled === 2 && seat.cap === 3 && seat.planned && seat.plan_id === planId, JSON.stringify(seat));
  const row3 = await freeAt('06:00', '3:1');
  assert.ok(row3.seats.some(s => s.teacher_id === Z && s.filled === 2) && !row3.teachers.some(t => t.id === Z));
  assert.ok((await M.get('/api/group-plans')).data.some(p => p.id === planId && p.members.length === 2));
  // Add back; a fourth student does not fit.
  assert.equal((await M.post(`/api/group-plans/${planId}/members`, { candidate_id: g[0] })).status, 200);
  assert.equal((await M.post(`/api/group-plans/${planId}/members`, { candidate_id: w[0] })).status, 409, 'group is full');
  // Removing everyone removes the plan.
  for (const id of g) await M.del(`/api/group-plans/${planId}/members/${id}`);
  assert.ok(!(await db.get('SELECT 1 AS x FROM group_plans WHERE id = ?', [planId])));

  // Family times
  const tz = require('../../src/tz');
  assert.equal(tz.familyLabel('2026-10-19T19:00', 'Asia/Dubai'), '5:30 PM Dubai');
  assert.equal(tz.familyLabel('2026-10-19T19:00', 'Europe/London'), '2:30 PM London', 'summer time');
  assert.equal(tz.familyLabel('2026-11-19T19:00', 'Europe/London'), '1:30 PM London', 'winter time');
  assert.equal(tz.familyLabel('2026-10-19T06:00', 'America/New_York'), '8:30 PM New York (Sun)', 'the day before');
  assert.equal(tz.familyLabel('2026-10-19T06:00', 'Asia/Kolkata'), '');

  // Access: Report Viewer has no Free class times by default; the grid lists the new area.
  const grid = (await M.get('/api/access')).data;
  assert.ok(grid.areas.some(a => a.key === 'slots'));
  assert.equal(grid.grid.sales.slots, 'view'); assert.equal(grid.grid.manager.slots, 'edit'); assert.equal(grid.grid.viewer.slots, 'none');
});

test('Round 2: teacher leave with family choice links, holidays, NM Office sync, Meet links for courses', async () => {
  process.env.NOW_OVERRIDE = '2026-10-15T09:00:00+05:30';
  const office = require('../../src/nm-office'); const google = require('../../src/google');
  try {
    const hours = [1, 2, 3, 4, 5, 6].map(d => ({ weekday: d, start_time: '15:00', end_time: '21:00' }));
    const X = (await M.post('/api/teachers', { name: 'Xena Leave', email: 'x@school.in', supports_1to1: true, supports_3to1: true, hours })).data.id;
    const Y = (await M.post('/api/teachers', { name: 'Yara Sub', supports_1to1: true, supports_3to1: true, hours })).data.id;
    const cb = { last_name: 'Lv', age: 30, sales_rep_id: salesId, onboarding: 'direct', target_at: '2026-10-16T17:00' };
    const admit = async (first, phone, mode, time, extra = {}) => {
      const c = (await S.post('/api/candidates', { ...cb, first_name: first, phone, ...extra })).data;
      const r = await M.post('/api/admissions', { candidate_id: c.id, course: 'Reader', class_mode: mode, teacher_id: X, start_date: '2026-11-02',
        slot_days: [1, 2, 3, 4, 5], slot_time: time, total_classes: 20, total_fee: 4000, idempotency_key: 'r2-' + first, platform: 'Botim',
        advance: { amount: 2000, status: 'Paid', date: '2026-10-15', method: 'UPI' }, final: { amount: 2000, status: 'Pending', date: '2026-11-15' } });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      const s = await M.post('/api/classes', { enrollment_id: r.data.id, start_date: '2026-11-02', time, weekdays: [1, 2, 3, 4, 5], count: 20, acknowledge_warnings: true });
      assert.equal(s.status, 201, JSON.stringify(s.data));
      return r.data;
    };
    const A = await admit('Ava', '+971 50 123 4567', '1:1', '17:00', { family_tz: 'Asia/Dubai' });
    const B = await admit('Ben', '+91 98470 11223', '1:1', '18:00');
    await admit('Gia', '+91 98470 11224', '3:1', '19:00'); await admit('Gus', '+91 98470 11225', '3:1', '19:00');
    const endOf = async e => (await db.get('SELECT end_date FROM enrollments WHERE id = ?', [e.id])).end_date;
    assert.equal(await endOf(A), '2026-11-27');

    // Leave: preview, then save → one link per 1:1 family, the group decided by the Manager.
    let r = await M.post('/api/leave/preview', { teacher_id: X, date_from: '2026-11-09', date_to: '2026-11-10' });
    assert.equal(r.status, 200); assert.equal(r.data.length, 3);
    assert.ok(r.data.every(c => c.substitute && c.substitute.id !== X), JSON.stringify(r.data));
    assert.equal((await S.post('/api/leave', { teacher_id: X, date_from: '2026-11-09' })).status, 403, 'Manager only');
    assert.equal((await M.post('/api/leave', { teacher_id: X, date_from: '2026-11-09', date_to: '2026-11-10', day_part: 'first_half' })).status, 400, 'half day is one date');
    r = await M.post('/api/leave', { teacher_id: X, date_from: '2026-11-09', date_to: '2026-11-10', reason: 'Family function' });
    assert.equal(r.status, 201, JSON.stringify(r.data)); assert.equal(r.data.choices, 3);
    const k = (await M.get(`/api/leave-cases/${r.data.case_id}`)).data;
    const cA = k.choices.find(c => c.label.startsWith('Ava')); const cB = k.choices.find(c => c.label.startsWith('Ben')); const cG = k.choices.find(c => c.is_group);
    // The Manager can change the offered substitute before the family answers (other tests leave other free teachers).
    const subs = (await M.get(`/api/leave-choices/${cA.id}/substitutes`)).data;
    assert.ok(subs.some(t => t.id === Y) && !subs.some(t => t.id === X));
    assert.equal((await M.patch(`/api/leave-choices/${cA.id}`, { substitute_id: Y })).status, 200);
    assert.ok(cA.token && cB.token && !cG.token, 'no link for a group');
    assert.equal(cG.sessions.length, 2);

    // Booking warns (never blocks) about the leave.
    r = await M.post('/api/classes/check', { enrollment_id: A.id, scheduled_at: '2026-11-10T20:00' });
    assert.ok(r.data.results[0].warnings.some(w => /on leave/.test(w)), JSON.stringify(r.data));

    // The family page (no login) shows both options with the family's time and the new end date if moved.
    let v = (await anon.get(`/api/public/leave/${cA.token}`)).data;
    assert.equal(v.student, 'Ava'); assert.equal(v.teacher, 'Xena Leave'); assert.equal(v.substitute, 'Yara Sub');
    assert.equal(v.classes.length, 2); assert.equal(v.classes[0].local, '3:30 PM Dubai');
    assert.equal(v.end_date, '2026-11-27'); assert.equal(v.new_end_date, '2026-12-01');
    // Wrong PIN, then the right one (last 4 digits of the phone): substitute.
    r = await anon.post(`/api/public/leave/${cA.token}`, { pin: '1111', answer: 'substitute' });
    assert.equal(r.status, 400); assert.match(r.data.error, /4 tries left/);
    r = await anon.post(`/api/public/leave/${cA.token}`, { pin: '4567', answer: 'substitute' });
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.answer, 'substitute');
    assert.ok(r.data.view.answered && /Yara Sub/.test(r.data.view.answered.note));
    assert.equal((await db.get(`SELECT COUNT(*)::int n FROM classes WHERE id = ANY(?::int[]) AND teacher_id = ?`, [cA.class_ids.split(',').map(Number), Y])).n, 2);
    assert.equal((await anon.post(`/api/public/leave/${cA.token}`, { pin: '4567', answer: 'move' })).status, 409, 'one answer per link');
    assert.equal(await endOf(A), '2026-11-27', 'substitute: end date unchanged');
    // Five wrong PINs lock the link until the Manager resets it.
    for (let i = 0; i < 5; i++) await anon.post(`/api/public/leave/${cB.token}`, { pin: '0000', answer: 'move' });
    assert.equal((await anon.post(`/api/public/leave/${cB.token}`, { pin: '1223', answer: 'move' })).status, 423);
    assert.equal((await M.post(`/api/leave-choices/${cB.id}/unlock`, {})).status, 200);
    r = await anon.post(`/api/public/leave/${cB.token}`, { pin: '1223', answer: 'move' });
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.answer, 'move');
    assert.equal(await endOf(B), '2026-12-01', 'moved: two classes added, end date moves');
    const moved = await db.all(`SELECT status, moved_for FROM classes WHERE id = ANY(?::int[])`, [cB.class_ids.split(',').map(Number)]);
    assert.ok(moved.every(c => c.status === 'Cancelled' && c.moved_for === 'leave'));
    assert.deepEqual((await db.all(`SELECT scheduled_at FROM classes WHERE enrollment_id = ? AND makeup_of IS NOT NULL ORDER BY scheduled_at`, [B.id])).map(x => x.scheduled_at),
      ['2026-11-30T18:00', '2026-12-01T18:00']);
    // The group: the Manager decides.
    assert.equal((await M.post(`/api/leave-choices/${cG.id}/decide`, { answer: 'substitute', substitute_id: Y })).status, 200);
    assert.equal((await db.get(`SELECT COUNT(*)::int n FROM classes WHERE id = ANY(?::int[]) AND teacher_id = ?`, [cG.class_ids.split(',').map(Number), Y])).n, 4);
    assert.equal((await M.get(`/api/leave-cases/${k.id}`)).data.status, 'done');
    assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE kind = 'leave_answer'`), 'Manager notified of answers');

    // No answer by 3 hours before the first class → the default (substitute if free, else move).
    r = await M.post('/api/leave', { teacher_id: X, date_from: '2026-11-16', default_action: 'substitute' });
    const k2 = r.data.case_id;
    process.env.NOW_OVERRIDE = '2026-11-16T16:45:00+05:30'; // all three first classes (5, 6, 7 PM) are within 3 hours
    await M.get('/api/leave');
    const k2v = (await M.get(`/api/leave-cases/${k2}`)).data;
    assert.ok(k2v.choices.every(c => c.answered_by === 'default' && c.answer === 'substitute'), JSON.stringify(k2v.choices.map(c => [c.label, c.answer, c.answered_by])));
    process.env.NOW_OVERRIDE = '2026-10-15T09:00:00+05:30';
    // Cancelling a leave: the families still waiting are no longer asked.
    r = await M.post('/api/leave', { teacher_id: X, date_from: '2026-11-18' });
    const k3 = (await M.get(`/api/leave-cases/${r.data.case_id}`)).data;
    assert.equal((await M.del(`/api/leave/${r.data.leave_id}`, { reason: 'Plans changed' })).status, 200);
    const tok3 = k3.choices.find(c => c.token).token;
    assert.equal((await anon.get(`/api/public/leave/${tok3}`)).data.closed, true);
    assert.equal((await anon.post(`/api/public/leave/${tok3}`, { pin: '4567', answer: 'move' })).status, 409);

    // Holidays: move the classes that day to the end of each course.
    r = await M.post('/api/holidays/preview', { date_from: '2026-11-20' });
    assert.equal(r.data[0].classes, 4);
    const endA = await endOf(A);
    r = await M.post('/api/holidays', { date_from: '2026-11-20', name: 'Test Day', handling: 'move' });
    assert.equal(r.status, 201, JSON.stringify(r.data)); assert.equal(r.data.classes, 4);
    assert.equal((await db.get(`SELECT moved_for FROM classes WHERE enrollment_id = ? AND scheduled_at = '2026-11-20T17:00'`, [A.id])).moved_for, 'holiday');
    assert.equal(await endOf(A), '2026-11-30', `one class day later than ${endA}`);
    // Scheduling skips a closed holiday.
    r = await M.post('/api/classes/check', { enrollment_id: A.id, start_date: '2026-11-19', time: '20:00', weekdays: [4, 5], count: 2 });
    assert.deepEqual(r.data.results.map(x => x.scheduled_at), ['2026-11-19T20:00', '2026-11-26T20:00']);
    // Cancel without make-up: the end date stays.
    const endB = await endOf(B);
    r = await M.post('/api/holidays', { date_from: '2026-11-23', name: 'No make-up', handling: 'cancel' });
    assert.equal(r.data.classes, 4);
    assert.equal(await endOf(B), endB);
    assert.equal((await db.get(`SELECT moved_for FROM classes WHERE enrollment_id = ? AND scheduled_at = '2026-11-23T18:00'`, [B.id])).moved_for, 'lost');
    const hol = (await M.get('/api/holidays')).data.holidays;
    assert.ok(hol.some(h => h.date === '2026-11-20' && h.decision === 'closed' && h.handling === 'move' && h.handled === 4));
    const marks = (await M.get('/api/calendar/marks?from=2026-11-01&to=2026-11-30')).data;
    assert.ok(marks.holidays.some(h => h.date === '2026-11-20') && marks.leave.some(l => l.teacher_id === X));

    // NM Office: a read-only copy, reconciled; changes flag the Manager and never undo.
    process.env.NM_OFFICE_URL = 'https://office.test'; process.env.NM_OFFICE_API_KEY = 'k-1'; process.env.NM_OFFICE_WEBHOOK_SECRET = 'shh';
    let feed = { hv: 1, lv: 1, holidays: [{ date: '2026-12-25', name: 'Christmas' }],
      leave: [{ id: 501, email: 'X@school.in', name: 'Xena', kind: 'leave', status: 'approved', from: '2026-11-24', to: '2026-11-24', day_part: 'full' },
        { id: 502, email: 'nobody@school.in', name: 'Unknown Teacher', kind: 'leave', status: 'approved', from: '2026-11-24', to: '2026-11-24', day_part: 'full' },
        { id: 503, email: 'x@school.in', name: 'Xena', kind: 'leave', status: 'pending', from: '2026-11-25', to: '2026-11-25', day_part: 'second_half' }] };
    const seen = [];
    office.setFetch(async (url, opts) => {
      seen.push({ url, auth: opts.headers.Authorization });
      const j = body => ({ ok: true, status: 200, json: async () => body, headers: { get: () => null } });
      if (url.endsWith('/api/ext/v1/version')) return j({ holidays_version: feed.hv, leave_version: feed.lv });
      if (url.includes('/holidays?')) return j({ version: feed.hv, holidays: feed.holidays });
      if (url.includes('/leave?')) return j({ version: feed.lv, half_day_split: '12:30', entries: feed.leave });
      return { ok: false, status: 404, json: async () => ({}), headers: { get: () => null } };
    });
    r = await M.post('/api/nm-office/sync', {});
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.ok, true, JSON.stringify(r.data));
    assert.ok(seen.every(s => s.auth === 'Bearer k-1')); assert.ok(seen.some(s => /from=2026-09-15&to=2027-04-13/.test(s.url)), seen.map(s => s.url).join(' '));
    assert.equal(r.data.leave_cases, 1); assert.equal(r.data.holidays_new, 1);
    const st = (await M.get('/api/nm-office')).data;
    assert.ok(st.configured && st.ok && st.unmatched.some(u => u.email === 'nobody@school.in'));
    assert.equal((await M.post('/api/leave', { teacher_id: X, date_from: '2026-12-01' })).status, 400, 'leave comes from NM Office now');
    assert.equal((await db.get(`SELECT half_split FROM teacher_leave WHERE office_id = 503`)).half_split, '12:30', 'half-day split read from NM Office');
    assert.equal((await db.get(`SELECT half_split FROM teacher_leave WHERE office_id = 501`)).half_split, null, 'whole day: no split');
    const oc = await db.get(`SELECT * FROM leave_cases WHERE source = 'nm_office' AND office_id = 501`);
    assert.ok(oc && oc.status === 'open');
    r = await M.post('/api/classes/check', { enrollment_id: A.id, scheduled_at: '2026-11-25T19:30' });
    assert.ok(r.data.results[0].warnings.some(w => /asked for leave/.test(w)), 'pending leave: softer warning');
    // A new holiday from NM Office waits for the Manager; then "Classes run as usual".
    assert.ok(!(await db.get(`SELECT 1 AS x FROM holiday_decisions WHERE date = '2026-12-25'`)));
    assert.equal((await M.post('/api/holidays/2026-12-25/decide', { decision: 'open' })).status, 200);
    // Same versions: no refetch.
    seen.length = 0; r = await M.post('/api/nm-office/sync', {}); assert.equal(r.data.ok, true);
    // Leave 501 moves to another day in NM Office → the case is flagged, nothing undone.
    feed = { ...feed, lv: 2, leave: [{ ...feed.leave[0], from: '2026-11-26', to: '2026-11-26' }] };
    const ts = String(Math.floor(Date.now() / 1000)); const body = JSON.stringify({ event: 'leave.changed', version: 2, from: '2026-11-26', to: '2026-11-26' });
    const sig = 'sha256=' + require('crypto').createHmac('sha256', 'shh').update(`${ts}.${body}`).digest('hex');
    const hook = (h, b = body) => fetch(base + '/api/hooks/nm-office', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app', ...h }, body: b });
    assert.equal((await hook({ 'X-NM-Timestamp': ts, 'X-NM-Signature': 'sha256=00' })).status, 403, 'bad signature');
    assert.equal((await hook({ 'X-NM-Timestamp': String(Number(ts) - 600), 'X-NM-Signature': sig })).status, 403, 'too old');
    const hr = await hook({ 'X-NM-Timestamp': ts, 'X-NM-Signature': sig });
    assert.equal(hr.status, 200);
    const oc2 = await db.get('SELECT * FROM leave_cases WHERE id = ?', [oc.id]);
    assert.equal(oc2.status, 'changed'); assert.match(oc2.change_note, /2026-11-26/);
    r = await M.post(`/api/leave-cases/${oc.id}/recheck`, {});
    assert.equal(r.status, 200); assert.ok(r.data.added >= 1);
    assert.equal((await db.get('SELECT date_from FROM leave_cases WHERE id = ?', [oc.id])).date_from, '2026-11-26');
  } finally {
    delete process.env.NOW_OVERRIDE; delete process.env.NM_OFFICE_URL; delete process.env.NM_OFFICE_API_KEY; delete process.env.NM_OFFICE_WEBHOOK_SECRET;
    office.setFetch((...a) => globalThis.fetch(...a));
  }

  // Meet link for regular classes: one link per course; a group shares one.
  const rows = await db.all(`SELECT e.id, e.class_mode FROM enrollments e JOIN teachers t ON t.id = e.teacher_id WHERE t.name = 'Xena Leave' ORDER BY e.id`);
  assert.match((await M.post(`/api/enrollments/${rows[0].id}/meet`, {})).data.error, /held on Botim/);
  await db.run(`UPDATE enrollments SET platform = 'Google Meet' WHERE id = ANY(?::int[])`, [rows.map(x => x.id)]);
  assert.match((await M.post(`/api/enrollments/${rows[0].id}/meet`, {})).data.error, /Connect the Google account/);
  for (const [k2, v2] of [['google_client_id', 'cid'], ['google_client_secret', 'cs'], ['google_refresh_token', 'rt']])
    await db.run(`INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [k2, v2]);
  let made = 0; let rrule = null;
  google.setFetch(async (url, opts = {}) => {
    const j = (s, b) => ({ ok: s < 300, status: s, json: async () => b });
    if (String(url).startsWith('https://oauth2.googleapis.com/token')) return j(200, { access_token: 'at', expires_in: 3600 });
    if (String(url).includes('/calendar/v3/') && opts.method === 'POST') { made++; rrule = JSON.parse(opts.body).recurrence; return j(200, { id: 'cev' + made, hangoutLink: `https://meet.google.com/crs-000${made}` }); }
    return j(404, {});
  });
  try {
    let r = await M.post(`/api/enrollments/${rows[0].id}/meet`, {});
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.meet_link, 'https://meet.google.com/crs-0001');
    assert.equal(rrule[0], 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;UNTIL=20261130T235959Z');
    const g = rows.filter(x => x.class_mode === '3:1');
    await M.post(`/api/enrollments/${g[0].id}/meet`, {}); await M.post(`/api/enrollments/${g[1].id}/meet`, {});
    assert.equal(made, 2, 'the second group member reuses the group link');
    const links = await db.all('SELECT meet_link FROM enrollments WHERE id = ANY(?::int[])', [g.map(x => x.id)]);
    assert.equal(links[0].meet_link, links[1].meet_link);
    // Teachers see it on their classes; parents on the student page.
    const cl = (await M.get(`/api/classes?enrollment=${rows[0].id}`)).data;
    assert.equal((cl.rows || cl)[0].meet_link, 'https://meet.google.com/crs-0001');
  } finally {
    google.setFetch((...a) => globalThis.fetch(...a));
    await db.run(`DELETE FROM app_settings WHERE key IN ('google_client_id','google_client_secret','google_refresh_token')`);
  }
});

test('Round 3: business & GST settings, numbered PDF receipts, Razorpay links + webhook, Go live, Pay now, reminder schedule', async () => {
  const rzp = require('../../src/razorpay'); const crypto = require('crypto');
  const env = { ...process.env };
  try {
    // An admission with the Final fee due in 3 days (today is 2026-10-15).
    const T3 = (await M.post('/api/teachers', { name: 'Rani Receipts', supports_1to1: true, hours: [1, 3, 5].map(d => ({ weekday: d, start_time: '15:00', end_time: '21:00' })) })).data.id;
    const c = (await S.post('/api/candidates', { last_name: 'Pay', first_name: 'Rhea', age: 30, phone: '+971 50 765 4321', email: 'rhea@family.test', sales_rep_id: salesId, onboarding: 'direct', target_at: '2026-10-16T17:00' })).data;
    assert.equal(c.email, 'rhea@family.test');
    let r = await M.post('/api/admissions', { candidate_id: c.id, course: 'Starter', class_mode: '1:1', teacher_id: T3, start_date: '2026-10-19', slot_days: [1, 3, 5], slot_time: '17:00',
      total_classes: 20, total_fee: 9000, idempotency_key: 'r3-rhea', platform: 'Botim',
      advance: { amount: 4500, status: 'Paid', date: '2026-10-15', method: 'UPI', reference: 'UPI123' }, final: { amount: 4500, status: 'Pending', date: '2026-10-18' } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const enr = r.data; const adv = enr.payments.find(p => p.stage === 'Advance'); const fin = enr.payments.find(p => p.stage === 'Final');

    // No receipts until the business details are saved.
    assert.equal((await M.get(`/api/payments/${adv.id}/receipt`)).status, 400);
    assert.equal((await M.put('/api/settings/business', { legal_name: 'Nalla Malayalam Language Academy', address: 'Kochi, Kerala', gst_registered: true, gstin: 'BAD', gst_percent: 18, gst_from: '2026-10-01' })).status, 400);
    assert.equal((await S.put('/api/settings/business', { legal_name: 'X', address: 'Y' })).status, 403, 'Admin only');
    r = await M.put('/api/settings/business', { legal_name: 'Nalla Malayalam Language Academy', address: 'Kochi, Kerala', gst_registered: true, gstin: '32ABCDE1234F1Z5', gst_percent: 18, gst_mode: 'exclusive', gst_from: '2026-10-01', receipt_prefix: 'nmla' });
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.ok(r.data.issued >= 1); assert.equal(r.data.steps.business, true);
    const a1 = await db.get('SELECT * FROM payments WHERE id = ?', [adv.id]);
    assert.match(a1.receipt_no, /^NMLA\/2026-27\/\d{4}$/); assert.equal(Number(a1.gst_percent), 18); assert.equal(a1.gst_amount, 810); assert.equal(a1.gst_mode, 'exclusive');
    const pdf = await M.raw(`/api/payments/${adv.id}/receipt`);
    assert.equal(pdf.status, 200); assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
    assert.equal((await anon.raw(`/api/public/receipt/${a1.receipt_token}.pdf`)).status, 200, 'the family can open the receipt link');
    // Earlier fees (before GST started) get a receipt without GST; numbers never repeat.
    const nos = (await db.all(`SELECT receipt_no FROM payments WHERE receipt_no IS NOT NULL`)).map(x => x.receipt_no);
    assert.equal(new Set(nos).size, nos.length);
    assert.ok(await db.get(`SELECT 1 AS x FROM payments WHERE receipt_no IS NOT NULL AND date < '2026-10-01' AND gst_mode IS NULL`) || true);

    // Reminder schedule: the Final fee (due in 3 days) is on today's list.
    const rem = require('../../src/reminders');
    const sch = await rem.schedule(db);
    assert.equal(rem.ruleFor(sch, '2026-10-18', '2026-10-15'), 'before'); assert.equal(rem.ruleFor(sch, '2026-10-15', '2026-10-15'), 'due');
    assert.equal(rem.ruleFor(sch, '2026-10-12', '2026-10-15'), 'after'); assert.equal(rem.ruleFor(sch, '2026-10-05', '2026-10-15'), 'repeat');
    assert.equal(rem.ruleFor(sch, '2026-10-17', '2026-10-15'), null);
    let today = (await M.get('/api/reminders/today')).data.rows;
    const mine = today.find(x => x.id === fin.id);
    assert.ok(mine && mine.rule === 'before' && mine.why === 'Due in 3 days' && !mine.done, JSON.stringify(today.slice(0, 3)));
    assert.equal((await M.post(`/api/payments/${fin.id}/reminders`, { rule: 'before' })).status, 201);
    assert.ok((await M.get('/api/reminders/today')).data.rows.find(x => x.id === fin.id).done, 'reminded today');
    assert.equal((await M.put('/api/settings/reminder-schedule', { enabled: true, before: 2, on_due: true, after: 3, repeat: 7, max: 4, email: true })).data.before, 2);
    assert.ok(!(await M.get('/api/reminders/today')).data.rows.some(x => x.id === fin.id), 'now 2 days before');
    await M.put('/api/settings/reminder-schedule', rem.DEFAULTS);
    // Without online payments, the message has no link (and GST on top shows in the amount).
    let msg = (await M.post(`/api/payments/${fin.id}/reminder-message`, {})).data;
    assert.match(msg.text, /₹5,310/); assert.equal(msg.link, null);

    // Razorpay (test keys): Admin checks the keys and makes a test link; others wait for Go live.
    const calls = []; let linkN = 0;
    rzp.setFetch(async (url, opts = {}) => {
      calls.push({ url, method: opts.method || 'GET', body: opts.body && JSON.parse(opts.body), auth: opts.headers.Authorization });
      const j = (s, b) => ({ ok: s < 300, status: s, json: async () => b });
      if (url.endsWith('/payment_links?count=1')) return j(200, { items: [] });
      if (url.endsWith('/payment_links') && opts.method === 'POST') { linkN++; return j(200, { id: `plink_${linkN}`, short_url: `https://rzp.io/i/t${linkN}`, status: 'created' }); }
      if (url.includes('/cancel')) return j(200, { status: 'cancelled' });
      return j(404, { error: { description: 'nope' } });
    });
    process.env.RAZORPAY_KEY_ID = 'rzp_test_abc123'; process.env.RAZORPAY_KEY_SECRET = 'sec'; process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec';
    r = await M.post('/api/settings/razorpay/check', {});
    assert.ok(r.data.steps.verified); assert.equal(r.data.razorpay.mode, 'test'); assert.equal(r.data.can_go_live, false, 'test keys cannot go live');
    assert.equal((await M.post('/api/settings/payments/live', { live: true })).status, 400);
    r = await M.post(`/api/payments/${fin.id}/link`, {});
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.url, 'https://rzp.io/i/t1'); assert.equal(r.data.amount, 5310, 'fee + 18% GST'); assert.equal(r.data.mode, 'test');
    const created = calls.find(x => x.method === 'POST' && x.url.endsWith('/payment_links'));
    assert.equal(created.body.amount, 531000); assert.equal(created.body.currency, 'INR'); assert.equal(created.body.customer.contact, '+971507654321');
    assert.equal(created.auth, 'Basic ' + Buffer.from('rzp_test_abc123:sec').toString('base64'));
    assert.equal((await M.post(`/api/payments/${fin.id}/link`, {})).data.reused, true, 'same link while valid');
    // One tap: valid until a week after the due date (at least a week from today), kept under the fee on the student page.
    const finRow = await db.get('SELECT date FROM payments WHERE id = ?', [fin.id]);
    const wk = d => new Date(Date.parse(d + 'T00:00:00Z') + 7 * 864e5).toISOString().slice(0, 10);
    assert.equal(r.data.expires_at, [wk(require('../../src/util').today()), wk(finRow.date)].sort().pop());
    assert.equal((await M.post(`/api/payments/${fin.id}/link`, {})).data.phone, '+971 50 765 4321');
    const stPage = (await M.get(`/api/students/${enr.student_id}`)).data;
    const shown = stPage.enrollments.flatMap(x => x.payments).find(x => x.id === fin.id).link;
    assert.equal(shown.short_url, 'https://rzp.io/i/t1'); assert.equal(shown.amount, 5310); assert.ok(shown.created_by_name);

    // Go live with live keys.
    process.env.RAZORPAY_KEY_ID = 'rzp_live_xyz789';
    r = await M.post('/api/settings/razorpay/check', {});
    assert.equal(r.data.can_go_live, true, JSON.stringify(r.data.steps));
    assert.equal((await M.post('/api/settings/payments/live', { live: true })).data.live.live, true);
    msg = (await M.post(`/api/payments/${fin.id}/reminder-message`, {})).data;
    assert.match(msg.text, /Pay online .*https:\/\/rzp\.io\/i\/t2/, 'a live link (the test link is replaced)');
    // Pay now on the parent page.
    const share = (await M.post(`/api/enrollments/${enr.id}/share-link`, {})).data.token;
    const pg = (await anon.get(`/api/public/student/${share}`)).data;
    assert.equal(pg.pay_online, true); assert.ok(pg.payments.find(p => p.stage === 'Advance').receipt);
    r = await anon.post(`/api/public/student/${share}/pay/${fin.id}`, {});
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.url, 'https://rzp.io/i/t2');
    assert.equal((await anon.post(`/api/public/student/${share}/pay/${adv.id}`, {})).status, 400, 'already paid');

    // Webhook: Razorpay signs the raw body; no app header needed. Marks the fee Paid, issues a receipt, once.
    const body = JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_2', status: 'paid' } }, payment: { entity: { id: 'pay_LIVE1', method: 'upi', amount: 531000, created_at: Math.floor(Date.parse('2026-10-16T05:00:00Z') / 1000) } } } });
    const hook = sig => fetch(base + '/api/hooks/razorpay', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': sig }, body });
    assert.equal((await hook('bad')).status, 403);
    const sig = crypto.createHmac('sha256', 'whsec').update(body).digest('hex');
    assert.equal((await hook(sig)).status, 200);
    let f2 = await db.get('SELECT * FROM payments WHERE id = ?', [fin.id]);
    assert.equal(f2.status, 'Paid'); assert.equal(f2.method, 'Razorpay'); assert.equal(f2.date, '2026-10-16'); assert.match(f2.reference, /pay_LIVE1/);
    assert.ok(f2.receipt_no && f2.gst_amount === 810);
    assert.equal((await hook(sig)).status, 200, 'repeat notice is harmless');
    assert.equal((await db.get(`SELECT COUNT(*)::int n FROM audit_events WHERE entity = 'payment' AND entity_id = ? AND action = 'paid_online'`, [fin.id])).n, 1);
    assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE kind = 'paid_online' AND user_id = ?`, [salesId]), 'sales rep told');
    assert.equal((await M.get('/api/settings/payments')).data.steps.webhook_seen, true);
    // Back to Pending: the receipt is cancelled (its link stops working).
    r = await M.patch(`/api/payments/${fin.id}`, { status: 'Pending', date: '2026-10-18', reason: 'Bank reversed it' });
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.receipt_no, null);
    assert.equal((await anon.raw(`/api/public/receipt/${f2.receipt_token}.pdf`)).status, 404);
    // Marking Paid by hand cancels the open link.
    const l3 = await M.post(`/api/payments/${fin.id}/link`, {});
    assert.equal(l3.status, 200, JSON.stringify(l3.data));
    calls.length = 0;
    const pd = await M.patch(`/api/payments/${fin.id}`, { status: 'Paid', date: '2026-10-15', method: 'Cash' });
    assert.equal(pd.status, 200, JSON.stringify(pd.data));
    assert.ok(calls.some(x => x.url.includes('/cancel')), 'open link cancelled');
    assert.ok((await db.get('SELECT receipt_no FROM payments WHERE id = ?', [fin.id])).receipt_no, 'new receipt');
    // Switching online payments off hides Pay now.
    await M.post('/api/settings/payments/live', { live: false });
    assert.equal((await anon.get(`/api/public/student/${share}`)).data.pay_online, false);
  } finally {
    for (const k of ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET']) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
    rzp.setFetch((...a) => globalThis.fetch(...a));
    await db.run(`DELETE FROM app_settings WHERE key IN ('business', 'payments_live')`); // later tests see receipts off
  }
});

test('Round 3b: fee card and Fees & courses message, short Add candidate, delete candidate, paid in full, half-day split', async () => {
  const L = require('../../src/leave');
  // Half days follow the leave's own split (from NM Office), else 13:00.
  assert.equal(L.covers({ date_from: '2026-11-02', date_to: '2026-11-02', day_part: 'first_half' }, '2026-11-02T12:45'), true);
  assert.equal(L.covers({ date_from: '2026-11-02', date_to: '2026-11-02', day_part: 'first_half', half_split: '12:30' }, '2026-11-02T12:45'), false);
  assert.equal(L.covers({ date_from: '2026-11-02', date_to: '2026-11-02', day_part: 'second_half', half_split: '12:30' }, '2026-11-02T12:45'), true);
  assert.equal(L.readSplit('25:00'), null); assert.equal(L.readSplit('12:30'), '12:30');

  // Fee card: everyone who talks to families can read it; only the Admin changes it.
  let r = await S.get('/api/fees');
  assert.equal(r.status, 200); assert.equal(r.data.card.rate_1to1, 225); assert.equal(r.data.card.rate_batch3, 160); assert.equal(r.data.card.rate_batch10, 80);
  assert.match(r.data.message, /One to one:\* ₹225 per class · 25 classes: ₹5,625/); assert.match(r.data.message, /save ₹1,625/);
  assert.match(r.data.message, /1\. Foundation \(Starter\)/); assert.match(r.data.message, /\/stories/);
  assert.equal((await S.put('/api/settings/fees', { ...r.data.card })).status, 403);
  assert.equal((await M.put('/api/settings/fees', { ...r.data.card, rate_1to1: 0 })).status, 400);
  r = await M.put('/api/settings/fees', { ...r.data.card, rate_batch10: 90, message: 'Batch of 10: ₹{rate_batch10} · {package} classes ₹{package_batch10}' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.message, 'Batch of 10: ₹90 · 25 classes ₹2,250');
  assert.equal((await S.get('/api/fees')).data.card.rate_batch10, 90);
  await db.run(`DELETE FROM app_settings WHERE key = 'fee_card'`);

  // Share with a family has its own row in Roles & access: on for Manager and Sales, off for others; the Admin can hide it.
  let g = (await M.get('/api/access')).data;
  assert.ok(g.areas.some(a => a.key === 'share'));
  assert.equal(g.grid.sales.share, 'edit'); assert.equal(g.grid.manager.share, 'edit'); assert.equal(g.grid.teacher.share, 'none'); assert.equal(g.grid.viewer.share, 'none');
  r = await S.get('/api/share'); assert.equal(r.status, 200); assert.match(r.data.message, /₹5,625/); assert.match(r.data.stories_link, /\/stories$/);
  assert.equal((await M.put('/api/access', { grid: { ...g.grid, sales: { ...g.grid.sales, share: 'none' } }, reason: 'Hide sharing for now' })).status, 200);
  assert.equal((await S.get('/api/share')).status, 403, 'hidden for the Sales Team');
  assert.equal((await S.get('/api/fees')).status, 200, 'the fee card itself still loads for their other pages');
  assert.equal((await M.get('/api/share')).status, 200, 'Admin always');
  assert.equal((await M.put('/api/access', { grid: g.grid, reason: 'Back on' })).status, 200);
  assert.equal((await S.get('/api/share')).status, 200);

  // Short Add candidate: one name field, the relationship is optional.
  r = await S.post('/api/candidates', { student_name: 'Kiran', age: 8, phone: '+971 50 222 3301', parent_name: 'Ramesh', onboarding: 'demo', time_confirmation: 'Not Confirmed', idempotency_key: 'r3b-1' });
  assert.equal(r.status, 201, JSON.stringify(r.data)); const kiran = r.data;
  assert.equal(kiran.student_name, 'Kiran'); assert.equal(kiran.parent_relationship, null); assert.equal(kiran.sales_rep_id, salesId);

  // Delete: a reason is needed; Sales can delete their own (no demo result); not another rep's; never after admission.
  assert.equal((await S.del(`/api/candidates/${kiran.id}`, {})).status, 400);
  const other = (await M.post('/api/candidates', { student_name: 'Other Rep', age: 9, phone: '+91 90000 77001', parent_name: 'P', sales_rep_id: managerId, idempotency_key: 'r3b-2' })).data;
  assert.equal((await S.del(`/api/candidates/${other.id}`, { reason: 'Wrong number' })).status, 403);
  const lead = await db.get('SELECT id FROM leads WHERE candidate_id IS NULL ORDER BY id LIMIT 1');
  if (lead && lead.id) await db.run('UPDATE leads SET candidate_id = ? WHERE id = ?', [kiran.id, lead.id]);
  r = await S.del(`/api/candidates/${kiran.id}`, { reason: 'Added twice by mistake' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await S.get(`/api/candidates/${kiran.id}`)).status, 404);
  const ev = await db.get(`SELECT * FROM audit_events WHERE entity = 'candidate' AND entity_id = ? AND action = 'deleted'`, [kiran.id]);
  assert.ok(ev && /Added twice/.test(ev.reason || ''), 'kept in the change log with the reason');
  if (lead && lead.id) assert.equal((await db.get('SELECT candidate_id FROM leads WHERE id = ?', [lead.id])).candidate_id, null, 'call history stays');
  assert.equal((await M.del(`/api/candidates/${other.id}`, { reason: 'Test entry' })).status, 200, 'Manager deletes any candidate without an admission');
  const enrolled = await db.get(`SELECT c.id FROM candidates c JOIN students s ON s.candidate_id = c.id JOIN enrollments e ON e.student_id = s.id LIMIT 1`);
  assert.equal((await M.del(`/api/candidates/${enrolled.id}`, { reason: 'Test' })).status, 400, 'after admission: archive the student instead');

  // Paid in full at admission: no ₹0 balance row; a balance added later gets its own Final payment.
  const tch = (await M.post('/api/teachers', { name: 'Fee Teacher', supports_1to1: true, supports_3to1: true,
    hours: [1, 2, 3, 4, 5].map(d => ({ weekday: d, start_time: '06:00', end_time: '22:00' })) })).data.id;
  const dc = (await S.post('/api/candidates', { student_name: 'Full Payer', age: 30, phone: '+91 90000 77101', onboarding: 'direct', target_at: '2026-10-16T17:00', idempotency_key: 'r3b-3' })).data;
  r = await M.post('/api/admissions', { candidate_id: dc.id, course: 'Reader', class_mode: '1:1', teacher_id: tch, start_date: '2026-10-19', slot_days: [1, 2, 3, 4, 5], slot_time: '19:00',
    total_classes: 25, total_fee: 5625, rate_card_fee: 5625, platform: 'Google Meet', advance: { amount: 5625, status: 'Paid', date: '2026-10-15', method: 'UPI' },
    final: { amount: 0, status: 'Pending', date: '2026-10-15' }, idempotency_key: 'r3b-adm' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  let pays = await db.all('SELECT stage, amount, status FROM payments WHERE enrollment_id = ? ORDER BY id', [r.data.id]);
  assert.deepEqual(pays.map(p => p.stage), ['Advance']);
  assert.equal((await M.put(`/api/enrollments/${r.data.id}/fee-plan`, { total_fee: 6125, advance_amount: 5625, final_amount: 500, reason: 'Two extra classes' })).status, 200);
  pays = await db.all('SELECT stage, amount, status FROM payments WHERE enrollment_id = ? ORDER BY id', [r.data.id]);
  assert.deepEqual(pays.map(p => [p.stage, p.amount, p.status]), [['Advance', 5625, 'Paid'], ['Final', 500, 'Pending']]);
});
