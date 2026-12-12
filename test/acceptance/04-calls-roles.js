'use strict';
// Calls and the sheet import, royalty and targets, pause / restart / terminate, Roles & access, Student Onboarding, direct admission, student flags.
const h = require('./harness');
const { assert, path, pg, createDb, applyMigrations, applyAll, createApp, hashPassword, pw, client, M, S, T1, T2, anon, ctx } = h;
let base, db, pool, teacherA, teacherB, salesId, managerId, candA, candB, studentId, enrollment, classIds;
const test = h.sharedTest(
  () => ({ base, db, pool, teacherA, teacherB, salesId, managerId, candA, candB, studentId, enrollment, classIds } = ctx),
  () => Object.assign(ctx, { base, db, pool, teacherA, teacherB, salesId, managerId, candA, candB, studentId, enrollment, classIds }),
);

test('Calls: tele team logs calls, queues, pre-test hand-off, visibility, summary and rep targets', async () => {
  assert.equal((await T1.get('/api/call-options')).status, 403);
  const opts = (await S.get('/api/call-options')).data;
  assert.deepEqual(opts.categories, ['NM', 'KVS', 'Online Course', 'Other']);
  assert.ok(opts.responses.includes('Interested – Price Issue'));
  // A second Sales Team member
  assert.equal((await M.post('/api/users', { name: 'Megha', email: 'megha@x.in', password: pw, role: 'sales' })).status, 201);
  const S2 = client(); await S2.login('megha@x.in');

  // New number, Call Later needs a date
  let r = await S.post('/api/calls', { phone: '+91 98470 11111', name: 'Anitha', category: 'Online Course', response: 'Call Later' });
  assert.equal(r.status, 400); assert.match(r.data.error, /Call back/);
  assert.equal((await S.post('/api/calls', { phone: '12', response: 'Connected' })).status, 400); // not a phone number
  const key = 'call-' + Date.now();
  r = await S.post('/api/calls', { phone: '+91 98470 11111', name: 'Anitha', location: 'Dubai', age: 8, gender: 'Female', category: 'Online Course',
    response: 'Call Later', callback_date: '2026-10-14', callback_time: '18:30', notes: 'Busy, call evening', idempotency_key: key });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const lead = r.data;
  assert.match(lead.lead_code, /^LD-\d{5}$/); assert.equal(lead.assigned_rep_id, salesId); assert.equal(lead.status, 'Open');
  assert.equal(lead.last_response, 'Call Later'); assert.equal(lead.callback_at, '2026-10-14T18:30'); assert.equal(lead.calls, 1);
  assert.equal((await S.post('/api/calls', { phone: '+91 98470 11111', name: 'Anitha', category: 'Online Course', response: 'Call Later', callback_date: '2026-10-14', idempotency_key: key })).data.id, lead.id);
  assert.equal((await S.get(`/api/leads/${lead.id}`)).data.calls.length, 1, 'repeat click saves one call');
  // The same number written differently finds the lead
  assert.equal((await S.get('/api/leads/lookup?phone=09847011111')).data.lead.id, lead.id);
  assert.equal((await S.get('/api/leads/lookup?phone=9847011111')).data.lead.id, lead.id);
  // Queues
  let list = (await S.get('/api/leads?tab=later')).data;
  assert.ok(list.rows.some(x => x.id === lead.id)); assert.ok(list.counts.later_due >= 1);
  // Another rep cannot see or call it
  assert.equal((await S2.get('/api/leads/lookup?phone=+919847011111')).data.lead, null);
  assert.equal((await S2.get('/api/leads/lookup?phone=+919847011111')).data.other_rep, 'Sam Sales');
  assert.equal((await S2.get(`/api/leads/${lead.id}`)).status, 404);
  assert.equal((await S2.post('/api/calls', { phone: '9847011111', response: 'Connected' })).status, 409);
  assert.ok(!(await S2.get('/api/leads?tab=all')).data.rows.some(x => x.id === lead.id));
  // Second call: Not Available → Reconnect; Interested → Interested; Not Interested closes; a later call reopens
  r = await S.post('/api/calls', { lead_id: lead.id, response: 'Not Available' });
  assert.equal(r.status, 201); assert.equal(r.data.calls, 2);
  assert.ok((await S.get('/api/leads?tab=reconnect')).data.rows.some(x => x.id === lead.id));
  assert.ok(!(await S.get('/api/leads?tab=later')).data.rows.some(x => x.id === lead.id));
  assert.equal((await S.post('/api/calls', { lead_id: lead.id, response: 'Interested – Price Issue' })).status, 400, 'needs a follow-up date');
  await S.post('/api/calls', { lead_id: lead.id, response: 'Interested – Price Issue', notes: 'Asked for discount', callback_date: '2026-10-18' });
  assert.ok((await S.get('/api/leads?tab=interested')).data.rows.some(x => x.id === lead.id));
  r = await S.post('/api/calls', { lead_id: lead.id, response: 'Not Interested' });
  assert.equal(r.data.status, 'Closed Lost');
  assert.ok(!(await S.get('/api/leads?tab=interested')).data.rows.some(x => x.id === lead.id));
  assert.equal((await S.get('/api/leads?tab=all&status=Closed%20Lost')).data.rows.filter(x => x.id === lead.id).length, 1);
  // Unassigned lead (Manager) is taken by the rep who calls it
  r = await M.post('/api/calls', { phone: '+91 90000 22222', name: 'Joy', category: 'NM', response: 'Connected' });
  assert.equal(r.status, 201); assert.equal(r.data.assigned_rep_id, null);
  const un = r.data;
  assert.ok((await S2.get('/api/leads?tab=all')).data.rows.some(x => x.id === un.id), 'unassigned leads are visible to all reps');
  r = await S2.post('/api/calls', { lead_id: un.id, response: 'Demo requested', notes: 'Saturday 4 PM' });
  assert.equal(r.data.assigned_rep_id, (await M.get('/api/users')).data.find(u => u.email === 'megha@x.in').id);
  assert.equal((await S.get(`/api/leads/${un.id}`)).status, 404, 'now Megha’s lead');
  // Reassign: Manager only
  assert.equal((await S2.patch(`/api/leads/${un.id}`, { assigned_rep_id: salesId })).status, 403);
  // Pre-test hand-off: the candidate is linked to the lead; admission makes the lead Closed Won
  r = await S2.post('/api/candidates', { first_name: 'Joy', last_name: 'Thomas', age: 30, phone: '+91 90000 22222', call_lead_id: un.id, idempotency_key: 'cl-' + Date.now() });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const cand = r.data;
  let ld = (await S2.get(`/api/leads/${un.id}`)).data;
  assert.equal(ld.candidate_id, cand.id); assert.equal(ld.candidate_code, cand.lead_id);
  assert.ok((await S2.get('/api/leads?tab=pretest')).data.rows.some(x => x.id === un.id));
  assert.equal((await S2.post('/api/candidates', { first_name: 'Joy', last_name: 'T', age: 30, phone: '+91 90000 22223', call_lead_id: un.id, idempotency_key: 'cl2-' + Date.now() })).status, 409);
  await M.patch(`/api/candidates/${cand.id}`, { pretest_teacher_id: teacherA });
  await M.put(`/api/candidates/${cand.id}/result`, { recommended_course: 'Starter', assessment: 'ok', admission_status: 'Confirmed' });
  const sid = (await M.get(`/api/candidates/${cand.id}`)).data.student_id;
  r = await M.post('/api/admissions', { student_id: sid, course: 'Starter', class_mode: '1:1', slot_days: [2], slot_time: '20:00', total_classes: 4, teacher_id: teacherA,
    start_date: '2026-10-20', total_fee: 1000, advance: { amount: 500, status: 'Paid', date: '2026-10-15', method: 'UPI' }, final: { amount: 500, status: 'Pending', date: '2026-11-15' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  ld = (await M.get(`/api/leads/${un.id}`)).data;
  assert.equal(ld.status, 'Closed Won'); assert.equal(ld.student_id, sid);
  assert.ok(!(await M.get('/api/leads?tab=later')).data.rows.some(x => x.id === un.id));
  // Manager reassigns
  r = await M.patch(`/api/leads/${lead.id}`, { assigned_rep_id: (await M.get('/api/users')).data.find(u => u.email === 'megha@x.in').id, reason: 'Rasika on leave' });
  assert.equal(r.status, 200); assert.equal(r.data.rep_name, 'Megha');
  assert.equal((await S2.get(`/api/leads/${lead.id}`)).status, 200);

  // Monthly summary: numbers equal the lists
  const month = (await M.get(`/api/leads/${lead.id}`)).data.calls[0].called_at; // UTC; IST month below
  const m = new Date(Date.parse(month) + 330 * 60000).toISOString().slice(0, 7);
  const sum = (await M.get(`/api/calls/summary?month=${m}`)).data;
  const created = (await M.get(`/api/leads?tab=all&created_month=${m}`)).data.rows.length;
  assert.equal(sum.totals.new_leads, created);
  assert.equal(sum.totals.calls, sum.reps.reduce((s, x) => s + x.calls, 0));
  assert.equal(sum.reps.find(x => x.id === salesId).calls, 4);
  const mEnd = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10);
  const adm = (await M.get(`/api/dashboard/trends?date_from=${m}-01&date_to=${mEnd}`)).data.totals.admissions;
  assert.equal(sum.totals.admissions, adm, 'admissions match the dashboard');
  assert.equal(sum.byCategory.reduce((s, x) => s + x.n, 0), sum.totals.new_leads);
  // Sales see only their own row
  const own = (await S.get(`/api/calls/summary?month=${m}`)).data;
  assert.equal(own.reps.length, 1); assert.equal(own.reps[0].id, salesId); assert.equal(own.totals, undefined);

  // Rep targets
  assert.equal((await S.put('/api/targets', { month: '2026-10', user_id: salesId, target_count: 20 })).status, 403);
  assert.equal((await M.put('/api/targets', { month: '2026-10', user_id: salesId, target_count: 20, min_conversion: 150 })).status, 400);
  r = await M.put('/api/targets', { month: '2026-10', user_id: salesId, target_count: 2, min_conversion: 0, notes: 'Focus on Online Course' });
  assert.equal(r.status, 200);
  let row = r.data.reps.find(x => x.id === salesId);
  const admOct = (await M.get('/api/reports?month=2026-10')).data.by_sales_rep.find(x => x.id === salesId)?.admissions || 0;
  assert.equal(row.admissions, admOct, 'actual admissions equal the Reports page');
  assert.equal(row.target_status, admOct >= 2 ? 'On track' : 'Behind on count');
  r = await M.post('/api/targets/copy', { month: '2026-11' });
  assert.equal(r.data.copied, 1); assert.equal(r.data.reps.find(x => x.id === salesId).target_count, 2);
  assert.equal((await M.post('/api/targets/copy', { month: '2026-11' })).data.copied, 0, 'copying twice adds nothing');

  // Options in Settings: the four special responses are always kept
  r = await M.put('/api/settings/call-options', { categories: 'NM\nKVS\nOnline Course\nOther\nSchool visit', responses: 'Connected\nInterested' });
  assert.equal(r.status, 200); assert.ok(r.data.categories.includes('School visit'));
  for (const sp of ['Not Available', 'Call Later', 'Demo requested', 'Direct admission', 'Group demo suggested', 'Not Interested']) assert.ok(r.data.responses.includes(sp));
  assert.equal((await S.put('/api/settings/call-options', { categories: 'x', responses: 'y' })).status, 403);
  // A rep added by the import (inactive, no real email) can be given a login by the Manager
  const meghaId = (await M.get('/api/users')).data.find(u => u.email === 'megha@x.in').id;
  assert.equal((await M.patch(`/api/users/${meghaId}`, { email: 'm@x.in' })).status, 409);
  r = await M.patch(`/api/users/${meghaId}`, { email: 'megha.n@x.in', password: 'another-pass-1' });
  assert.equal(r.status, 200); assert.equal(r.data.email, 'megha.n@x.in');
});

test('Calls: Manager imports the old Sales Management sheet (check first, then import; repeat adds nothing)', async () => {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const L = wb.addWorksheet('Leads'); L.addRow(['Leads']); L.addRow(['Manager master data.']);
  L.addRow(['Lead ID', 'Assigned Rep', 'Created Date/Time', 'Phone Number', 'Name', 'Location', 'Gender', 'Age', 'Category', 'Latest Action', 'Latest Response', 'Last Called Date/Time', 'Queue Status', 'Sale Amount', 'Order ID', 'Current Status']);
  L.addRow(['NM-20261001-AAA111', 'Test Rep', new Date(Date.UTC(2026, 9, 1, 10, 30)), 9800000001, 'Ammu', 'Kerala', 'Female', 7, 'Online Course', 'Called', 'Call Later', new Date(Date.UTC(2026, 9, 1)), 'Call Later', null, null, 'Open']);
  L.addRow(['NM-20261002-BBB222', 'Sam Sales', new Date(Date.UTC(2026, 9, 2, 9, 0)), 9800000002, 'NIL', 'NIL', null, 0, 'NM', 'Called', 'Not Available', new Date(Date.UTC(2026, 9, 2)), 'Reconnect', null, null, 'Open']);
  L.addRow(['NM-20261003-CCC333', 'Sam Sales', new Date(Date.UTC(2026, 9, 3, 9, 0)), 9800000003, 2, null, null, null, 'KVS', 'Called', 'Interested', new Date(Date.UTC(2026, 9, 3)), null, null, null, 'Open']);
  const H = wb.addWorksheet('Activity History'); H.addRow(['Activity History']); H.addRow(['Append-only audit trail.']);
  H.addRow(['Activity ID', 'Date/Time', 'Lead ID', 'Lead Name', 'Assigned Rep', 'Action', 'Response', 'Notes', 'Sale Amount', 'Order ID', 'Updated By']);
  H.addRow(['ACT-0001', new Date(Date.UTC(2026, 9, 1)), 'NM-20261001-AAA111', 'Ammu', 'Test Rep', 'Called', 'Call Later', 'First call', null, null, 'Form']);
  H.addRow(['ACT-0002', new Date(Date.UTC(2026, 9, 2)), 'NM-20261002-BBB222', 'NIL', 'Sam Sales', 'Called', 'Not Available', null, null, null, 'Form']);
  const data = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');

  assert.equal((await S.post('/api/calls/import', { data, dry: true })).status, 403);
  assert.equal((await M.post('/api/calls/import', { data: Buffer.from('hello').toString('base64'), dry: true })).status, 400);
  let r = await M.post('/api/calls/import', { data, filename: 'sheet.xlsx', dry: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.stats.leads_new, r.data.stats.calls_new, r.data.stats.calls_from_lead_row], [3, 2, 1]);
  assert.deepEqual(r.data.stats.reps_created, ['Test Rep']);
  assert.equal((await M.get('/api/leads?tab=all&q=AAA')).data.rows.length, 0, 'the check saves nothing');
  assert.equal((await M.get('/api/calls/import')).data.last, null);
  r = await M.post('/api/calls/import', { data, filename: 'sheet.xlsx', dry: false });
  assert.equal(r.status, 200); assert.equal(r.data.stats.leads_new, 3);
  const ammu = (await M.get('/api/leads?tab=all&q=AAA')).data.rows[0];
  assert.equal(ammu.name, 'Ammu'); assert.equal(ammu.last_response, 'Call Later'); assert.equal(ammu.rep_name, 'Test Rep'); assert.equal(ammu.source, 'import');
  assert.equal(ammu.created_at, '2026-10-01T05:00:00.000Z', 'sheet times are India time');
  const nil = (await M.get('/api/leads?tab=all&q=BBB')).data.rows[0];
  assert.equal(nil.name, null); assert.equal(nil.location, null); assert.equal(nil.age, null);
  assert.ok((await S.get('/api/leads?tab=reconnect')).data.rows.some(x => x.lead_code === 'NM-20261002-BBB222'), 'Sam sees his imported lead');
  assert.ok((await S.get('/api/leads?tab=interested')).data.rows.some(x => x.lead_code === 'NM-20261003-CCC333'), 'latest response with no history row becomes one call');
  const users = (await M.get('/api/users')).data;
  assert.equal(users.find(u => u.name === 'Test Rep').active, 0);
  const last = (await M.get('/api/calls/import')).data.last;
  assert.equal(last.leads_new, 3); assert.equal(last.calls_new, 3); assert.equal(last.filename, 'sheet.xlsx');
  r = await M.post('/api/calls/import', { data, dry: false });
  assert.deepEqual([r.data.stats.leads_new, r.data.stats.calls_new, r.data.stats.calls_from_lead_row, r.data.stats.leads_skipped], [0, 0, 0, 3]);
  assert.deepEqual(r.data.stats.reps_created, []);
});

test('Royalty, fee targets per rep, and ST-07 pause / restart / terminate', async () => {
  // ---------- Royalty ----------
  assert.equal((await S.get('/api/royalty?month=2026-10')).status, 403);
  let r = await M.get('/api/royalty?month=2026-10');
  assert.equal(r.data.rate, null); assert.equal(r.data.royalty, null);
  assert.equal((await M.put('/api/settings/royalty', { from: '2026-10', rate: 150 })).status, 400);
  assert.equal((await M.put('/api/settings/royalty', { from: '2026-10', rate: 10, payee: 'Nalla Malayalam' })).status, 200);
  assert.equal((await M.put('/api/settings/royalty', { from: '2026-11', rate: 12.5, payee: 'Nalla Malayalam' })).status, 200);
  for (const [m, rate] of [['2026-10', 10], ['2026-11', 12.5], ['2026-09', null]]) {
    const end = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 0)).toISOString().slice(0, 10);
    const paid = (await M.get(`/api/payments?status=Paid&date_from=${m}-01&date_to=${end}`)).data;
    r = (await M.get('/api/royalty?month=' + m)).data;
    assert.equal(r.fees_received, paid.summary.received, m + ' fees received match the Payments page');
    assert.equal(r.payments, paid.rows.length);
    assert.equal(r.rate, rate); assert.equal(r.royalty, rate == null ? null : Math.round(paid.summary.received * rate / 100));
  }

  // ---------- Fee targets ----------
  r = await M.put('/api/targets', { month: '2026-10', user_id: salesId, target_count: 2, fee_target: 5000 });
  assert.equal(r.status, 200);
  let row = r.data.reps.find(x => x.id === salesId);
  const repPaid = (await M.get(`/api/payments?status=Paid&date_from=2026-10-01&date_to=2026-10-31&sales_rep=${salesId}`)).data.totals.paid;
  assert.equal(row.fees_collected, repPaid); assert.equal(row.fee_target, 5000); assert.equal(row.fee_pct, Math.round(repPaid / 5000 * 100));
  let tr = (await M.get('/api/dashboard/trends?date_from=2026-10-01&date_to=2026-10-31')).data;
  assert.equal(tr.target_month, '2026-10'); assert.equal(tr.byRep.find(x => x.id === salesId).fee_target, 5000);
  tr = (await M.get('/api/dashboard/trends?date_from=2026-09-01&date_to=2026-10-31')).data;
  assert.equal(tr.target_month, null); assert.ok(tr.byRep.every(x => x.fee_target === undefined));
  assert.equal((await M.post('/api/targets/copy', { month: '2026-12' })).status, 200);

  // ---------- ST-07 ----------
  r = await M.post('/api/teachers', { name: 'Teacher Pause', employment_type: 'Regular', supports_1to1: true, supports_3to1: true,
    hours: [1, 2, 3, 4, 5, 6].map(d => ({ weekday: d, start_time: '08:00', end_time: '21:00' })) });
  const tid = r.data.id;
  const c = (await M.post('/api/candidates', { age: 25, student_name: 'Pause Kid', phone: '9876500001', pretest_teacher_id: tid })).data;
  await M.put(`/api/candidates/${c.id}/result`, { recommended_course: 'Starter', assessment: 'ok', admission_status: 'Confirmed' });
  const sid = (await M.get(`/api/candidates/${c.id}`)).data.student_id;
  const e = (await M.post('/api/admissions', { student_id: sid, course: 'Starter', class_mode: '1:1', slot_days: [1, 3, 5], slot_time: '17:00', total_classes: 6,
    teacher_id: tid, start_date: '2026-10-05', total_fee: 1200, advance: { amount: 600, status: 'Paid', date: '2026-10-05', method: 'UPI' },
    final: { amount: 600, status: 'Pending', date: '2026-11-05' } })).data;
  const book = async at => (await M.post('/api/classes', { enrollment_id: e.id, scheduled_at: at, duration_min: 30, acknowledge_warnings: true })).data[0].id;
  const ids = {};
  for (const d of ['2026-10-05', '2026-10-07', '2026-10-09', '2026-10-12', '2026-10-14', '2026-10-16', '2026-10-19']) ids[d] = await book(`${d}T17:00`);
  for (const d of ['2026-10-05', '2026-10-07']) assert.equal((await M.patch(`/api/classes/${ids[d]}`, { status: 'Completed', attendance: 'Present' })).status, 200);
  assert.ok([403, 404].includes((await S.post(`/api/enrollments/${e.id}/pause`, { from: '2026-10-12', reason: 'x' })).status), 'Sales cannot pause');
  // Pause: preview, then remove the scheduled classes from that date
  r = await M.post(`/api/enrollments/${e.id}/pause?preview=1`, { from: '2026-10-12' });
  assert.equal(r.data.preview, true); assert.equal(r.data.classes_removed, 4);
  assert.equal((await M.get(`/api/classes?student=${sid}`)).data.length, 7, 'preview saves nothing');
  assert.equal((await M.post(`/api/enrollments/${e.id}/pause`, { from: '2026-10-12' })).status, 400); // reason required
  r = await M.post(`/api/enrollments/${e.id}/pause`, { from: '2026-10-12', reason: 'Family travelling' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.status, 'Paused'); assert.equal(r.data.end_date, null); assert.equal(r.data.classes_removed, 4);
  const left = (await M.get(`/api/classes?student=${sid}`)).data;
  assert.equal(left.length, 3); assert.equal(left.filter(x => x.status === 'Completed').length, 2);
  assert.equal((await M.post('/api/classes', { enrollment_id: e.id, scheduled_at: '2026-10-21T17:00', duration_min: 30, acknowledge_warnings: true })).status, 400, 'no booking while paused');
  assert.equal((await M.post(`/api/enrollments/${e.id}/pause`, { from: '2026-10-13', reason: 'again' })).status, 400);
  assert.ok(!(await M.get('/api/students?status=finishing')).data.some(x => x.id === sid));
  // Restart: 4 classes left from Mon 2 Nov on Mon/Wed/Fri → Mon 9 Nov
  assert.equal((await M.post(`/api/enrollments/${e.id}/restart`, { on: '2026-10-01' })).status, 400); // before the pause
  r = await M.post(`/api/enrollments/${e.id}/restart?preview=1`, { on: '2026-11-02' });
  assert.equal(r.data.classes_left, 4); assert.equal(r.data.end_date, '2026-11-09');
  r = await M.post(`/api/enrollments/${e.id}/restart?preview=1`, { on: '2026-11-03', slot_days: [2, 4], slot_time: '18:00' });
  assert.equal(r.data.end_date, '2026-11-12'); // Tue/Thu: 3, 5, 10, 12 Nov
  r = await M.post(`/api/enrollments/${e.id}/restart`, { on: '2026-11-02' });
  assert.equal(r.status, 200); assert.equal(r.data.status, 'Active'); assert.equal(r.data.end_date, '2026-11-09');
  // A class missed after the restart adds a make-up
  const nov2 = await book('2026-11-02T17:00');
  process.env.TODAY_OVERRIDE = '2026-11-03';
  try { assert.equal((await M.patch(`/api/classes/${nov2}`, { status: 'Student Absent', absence_notice: 'Yes' })).status, 200); }
  finally { process.env.TODAY_OVERRIDE = '2026-10-15'; }
  assert.equal((await M.get(`/api/enrollments/${e.id}`)).data.end_date, '2026-11-11');
  // Terminate: later scheduled classes go; pending fees stay until waived
  const nov6 = await book('2026-11-06T17:00');
  assert.equal((await M.post(`/api/payments/${(await M.get(`/api/payments?enrollment=${e.id}&stage=Final`)).data.rows[0].id}/waive`, { reason: 'x' })).status, 400, 'only terminated courses');
  r = await M.post(`/api/enrollments/${e.id}/terminate?preview=1`, { last_day: '2026-11-04' });
  assert.equal(r.data.classes_removed, 1); assert.deepEqual(r.data.pending, [{ stage: 'Final', amount: 600 }]);
  r = await M.post(`/api/enrollments/${e.id}/terminate`, { last_day: '2026-11-04', reason: 'Moved to another school' });
  assert.equal(r.status, 200); assert.equal(r.data.status, 'Terminated'); assert.equal(r.data.end_date, '2026-11-04');
  assert.equal((await M.get(`/api/classes/${nov6}`)).status, 404);
  assert.equal((await M.get(`/api/classes/${nov2}`)).status, 200, 'past classes stay');
  assert.equal((await M.post(`/api/enrollments/${e.id}/pause`, { from: '2026-11-05', reason: 'x' })).status, 400);
  let en = (await M.get(`/api/enrollments/${e.id}`)).data;
  assert.equal(en.money.outstanding, 600); assert.equal(en.money.pending_amount, 600);
  const fin = (await M.get(`/api/payments?enrollment=${e.id}&stage=Final`)).data.rows[0];
  assert.equal((await M.post(`/api/payments/${fin.id}/waive`, {})).status, 400); // reason required
  r = await M.post(`/api/payments/${fin.id}/waive`, { reason: 'Family moved; agreed to waive' });
  assert.equal(r.data.status, 'Waived');
  en = (await M.get(`/api/enrollments/${e.id}`)).data;
  assert.equal(en.money.outstanding, 0); assert.equal(en.money.pending_amount, 0); assert.equal(en.money.waived, 600);
  assert.ok((await M.get('/api/payments?status=Waived')).data.rows.some(x => x.id === fin.id));
  assert.ok(!(await M.get('/api/payments?status=Pending')).data.rows.some(x => x.id === fin.id));
  const hist = (await M.get(`/api/enrollments/${e.id}`)).data.history.map(h => h.action);
  assert.ok(['paused', 'restarted', 'terminated'].every(a => hist.includes(a)));
  // Parent page shows the course ended
  const tok = (await M.post(`/api/enrollments/${e.id}/share-link`, {})).data.token;
  const pub = (await anon.get('/api/public/student/' + tok)).data;
  assert.equal(pub.status, 'Terminated'); assert.equal(pub.terminated_on, '2026-11-04');
});

test('Roles & access: Admin, Manager, Report Viewer and the access grid', async () => {
  const Mg = client(), V = client();
  // Only the Admin manages users; new roles can be given
  let r = await M.post('/api/users', { name: 'Office Manager', email: 'mgr@x.in', password: pw, role: 'manager' });
  assert.equal(r.status, 201, JSON.stringify(r.data)); const mgrId = r.data.id;
  r = await M.post('/api/users', { name: 'Accountant', email: 'view@x.in', password: pw, role: 'viewer' });
  assert.equal(r.status, 201); const viewerId = r.data.id;
  await Mg.login('mgr@x.in'); await V.login('view@x.in');

  // /api/me carries the role and its access
  const me = (await V.get('/api/me')).data.user;
  assert.equal(me.access_role, 'viewer'); assert.equal(me.role, 'manager', 'sees all records, like the Manager');
  assert.deepEqual([me.perms.dashboard, me.perms.reports, me.perms.payments, me.perms.students], ['view', 'view', 'none', 'none']);
  assert.equal((await M.get('/api/me')).data.user.perms.payments, 'edit');

  // Report Viewer: figures only, no changes
  for (const u of ['/api/dashboard', '/api/reports?month=2026-10', '/api/dashboard/trends', '/api/royalty?month=2026-10']) assert.equal((await V.get(u)).status, 200, u);
  for (const u of ['/api/payments', '/api/students', '/api/candidates', '/api/classes', '/api/users', '/api/access', '/api/settings/royalty']) assert.equal((await V.get(u)).status, 403, u);
  assert.equal((await V.post('/api/candidates', { student_name: 'X' })).status, 403);

  // Manager: runs the school, but no users, roles or settings
  for (const u of ['/api/payments', '/api/students', '/api/candidates', '/api/reports?month=2026-10']) assert.equal((await Mg.get(u)).status, 200, u);
  for (const u of ['/api/users', '/api/access', '/api/settings/royalty', '/api/settings/terms', '/api/settings/google']) assert.equal((await Mg.get(u)).status, 403, u);
  assert.equal((await Mg.put('/api/access', { grid: {} })).status, 403);
  assert.equal((await Mg.patch(`/api/users/${viewerId}`, { role: 'admin' })).status, 403);
  // Teacher and Sales keep their access (the defaults equal the old fixed roles)
  assert.equal((await S.get('/api/users')).status, 403);
  assert.equal((await T1.get('/api/payments')).status, 403);
  assert.equal((await T1.get('/api/reports?month=2026-10')).status, 403);

  // The Admin changes the grid: Report Viewer may now view payments, but not change them
  const g = (await M.get('/api/access')).data;
  assert.equal(g.customised, false); assert.equal(g.grid.viewer.payments, 'none');
  assert.equal((await M.put('/api/access', { grid: { viewer: { payments: 'edit-all' } } })).status, 400);
  r = await M.put('/api/access', { grid: { ...g.grid, viewer: { ...g.grid.viewer, payments: 'view' } }, reason: 'Accountant checks fees' });
  assert.equal(r.status, 200); assert.equal(r.data.grid.viewer.payments, 'view'); assert.equal(r.data.grid.manager.payments, 'edit');
  const saved = r.data.grid;
  const pays = await V.get('/api/payments');
  assert.equal(pays.status, 200);
  const anyPay = pays.data.rows[0];
  r = await V.patch(`/api/payments/${anyPay.id}`, { status: anyPay.status });
  assert.equal(r.status, 403); assert.match(r.data.error, /view-only/);
  assert.equal((await V.get('/api/me')).data.user.perms.payments, 'view');
  assert.ok((await db.get(`SELECT 1 AS x FROM audit_events WHERE action = 'role_access_changed'`)), 'the change is audited');
  // Taking Edit away from the Manager blocks Manager changes
  await M.put('/api/access', { grid: { ...saved, manager: { ...saved.manager, payments: 'view' } } });
  assert.equal((await Mg.patch(`/api/payments/${anyPay.id}`, { status: anyPay.status })).status, 403);
  assert.equal((await M.patch(`/api/payments/${anyPay.id}`, { status: anyPay.status })).status, 200, 'Admin always has full access');
  await M.put('/api/access', { grid: g.defaults });
  assert.equal((await V.get('/api/payments')).status, 403, 'back to the defaults');

  // Role changes: never your own; the person is signed out; a teacher role needs a teacher record
  assert.equal((await M.patch(`/api/users/${managerId}`, { role: 'manager' })).status, 400);
  assert.equal((await M.patch(`/api/users/${viewerId}`, { role: 'teacher' })).status, 400);
  r = await M.patch(`/api/users/${viewerId}`, { role: 'sales' });
  assert.equal(r.status, 200); assert.equal(r.data.role, 'sales');
  assert.equal((await V.get('/api/me')).status, 401, 'signed out after a role change');
  // An Admin added later can be demoted while another Admin remains
  r = await M.post('/api/users', { name: 'Second Admin', email: 'a2@x.in', password: pw, role: 'admin' });
  assert.equal((await M.patch(`/api/users/${r.data.id}`, { role: 'manager' })).status, 200);
  assert.equal((await M.patch(`/api/users/${mgrId}`, { active: false })).status, 200);
});

test('PT-03 Student Onboarding: processes, Needs attention, colours, alerts, steps, calls', async () => {
  const at = iso => { process.env.NOW_OVERRIDE = iso; };
  try {
    at('2026-10-15T04:30:00Z'); // 10:00 IST
    const base = { last_name: 'Onb', age: 30, phone: '+91 90000 7', sales_rep_id: salesId };
    // Direct admission needs the first class date (a time sent with it is dropped: the time is set in the admission); Group demo an inform-by date
    let r = await S.post('/api/candidates', { ...base, first_name: 'Dee', phone: base.phone + '0001', onboarding: 'direct' });
    assert.equal(r.status, 400);
    r = await S.post('/api/candidates', { ...base, first_name: 'Dee', phone: base.phone + '0001', onboarding: 'direct', target_at: '2026-10-16T18:00', address: 'Flat 4B, Dubai' });
    assert.equal(r.status, 201, JSON.stringify(r.data)); const direct = r.data;
    assert.equal(direct.target_at, '2026-10-16', 'date only');
    assert.equal(direct.status, 'Direct Admission'); assert.equal(direct.address, 'Flat 4B, Dubai'); assert.equal(direct.pretest_at, null);
    // (the test clock is pinned; the record's creation time follows it)
    const pin = async id => db.run(`UPDATE candidates SET created_at = '2026-10-15T04:30:00.000Z' WHERE id = ?`, [id]);
    await pin(direct.id);
    assert.equal((await S.get(`/api/candidates/${direct.id}`)).data.urgency.level, 'amber'); // 14 h before the first class day: within 24 h
    r = await S.post('/api/candidates', { ...base, first_name: 'Gee', phone: base.phone + '0002', onboarding: 'group' });
    assert.equal(r.status, 400);
    r = await S.post('/api/candidates', { ...base, first_name: 'Gee', phone: base.phone + '0002', onboarding: 'group', target_at: '2026-10-17' });
    assert.equal(r.status, 201); const group = r.data;
    assert.equal(group.status, 'Group Demo'); assert.equal(group.urgency, null, 'group demo is not urgent');
    r = await S.post('/api/candidates', { ...base, first_name: 'Demo', phone: base.phone + '0003', onboarding: 'demo', pretest_at: '2026-10-20T10:00', time_confirmation: 'Confirmed' });
    assert.equal(r.status, 201); const demo = r.data;
    await pin(demo.id); await pin(group.id);
    assert.equal(demo.status, 'Scheduled'); assert.equal((await S.get(`/api/candidates/${demo.id}`)).data.urgency.level, 'green');
    assert.equal(demo.whatsapp_group_name, `NM · ${demo.lead_id} · Demo Onb`);

    // Needs attention (Manager): direct + demo, not group
    let list = (await M.get('/api/candidates?attention=1')).data;
    assert.deepEqual(list.map(c => c.id).filter(id => [direct.id, group.id, demo.id].includes(id)).sort(), [direct.id, demo.id].sort());
    // Process filter and phone-digit search
    assert.ok((await S.get('/api/candidates?onboarding=group')).data.every(c => c.onboarding === 'group'));
    assert.ok((await S.get('/api/candidates?q=900007000')).data.some(c => c.id === direct.id), 'number search');
    assert.equal((await S.get('/api/candidates?sort=name')).status, 200);

    // Colours with time: 1 h idle → amber; 2 h idle → red and alerted once (Admin + Manager)
    at('2026-10-15T05:35:00Z');
    assert.equal((await M.get(`/api/candidates/${direct.id}`)).data.urgency.level, 'amber');
    const before = (await db.get(`SELECT COUNT(*) n FROM notifications WHERE kind = 'onboarding_urgent'`)).n;
    at('2026-10-15T06:40:00Z');
    list = (await M.get('/api/candidates?attention=1')).data; // also sends due alerts
    const d1 = list.find(c => c.id === direct.id);
    assert.equal(d1.urgency.level, 'red'); assert.match(d1.urgency.reason, /No action/);
    assert.ok(d1.alerted_at, 'alerted');
    assert.equal(list[0].urgency.level, 'red', 'most urgent first');
    const sentNow = (await db.get(`SELECT COUNT(*) n FROM notifications WHERE kind = 'onboarding_urgent'`)).n - before;
    const staff = (await db.get(`SELECT COUNT(*) n FROM users WHERE role IN ('admin','manager') AND active = 1`)).n;
    assert.equal(sentNow, 2 * staff, 'direct and demo, to every Admin and Manager');
    await M.get('/api/candidates?attention=1');
    assert.equal((await db.get(`SELECT COUNT(*) n FROM notifications WHERE kind = 'onboarding_urgent'`)).n - before, sentNow, 'only once');

    // Steps: only the Manager records teacher contacted / arranged; WhatsApp group by the sales rep too
    assert.equal((await S.post(`/api/candidates/${demo.id}/step`, { step: 'teacher_contacted' })).status, 403);
    r = await S.post(`/api/candidates/${demo.id}/step`, { step: 'whatsapp_group' });
    assert.equal(r.status, 200); assert.ok(r.data.whatsapp_group_at);
    r = await M.post(`/api/candidates/${demo.id}/step`, { step: 'teacher_contacted' });
    assert.ok(r.data.teacher_contacted_at); assert.equal(r.data.urgency.level, 'green', 'acted; demo is 5 days away');
    r = await M.post(`/api/candidates/${demo.id}/step`, { step: 'arranged' });
    assert.equal(r.data.urgency, null, 'arranged: leaves Needs attention');
    assert.ok(!(await M.get('/api/candidates?attention=1')).data.some(c => c.id === demo.id));
    // Close to the date with no arrangement → red
    at('2026-10-15T17:00:00Z'); // 22:30 IST, the first class day starts at midnight
    await M.post(`/api/candidates/${direct.id}/step`, { step: 'teacher_contacted' });
    assert.match((await M.get(`/api/candidates/${direct.id}`)).data.urgency.reason, /Less than 2 hours/);

    // Group demo: the sales rep is reminded on the inform-by date
    process.env.TODAY_OVERRIDE = '2026-10-17';
    await M.get('/api/candidates?attention=1');
    assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE kind = 'group_demo_due' AND user_id = ?`, [salesId]));
    process.env.TODAY_OVERRIDE = '2026-10-15';

    // Switching the process; cancelling a group demo
    r = await S.patch(`/api/candidates/${group.id}`, { onboarding: 'demo', pretest_at: '2026-10-22T11:00', time_confirmation: 'Confirmed' });
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.status, 'Scheduled'); assert.equal(r.data.target_at, null);
    r = await S.patch(`/api/candidates/${direct.id}`, { status: 'Cancelled' });
    assert.equal(r.data.status, 'Cancelled'); assert.equal(r.data.urgency, null);
    assert.equal((await S.patch(`/api/candidates/${demo.id}`, { whatsapp_link: 'chat.whatsapp.com/x' })).status, 400);
    assert.equal((await S.patch(`/api/candidates/${demo.id}`, { whatsapp_link: 'https://chat.whatsapp.com/AbC' })).data.whatsapp_link, 'https://chat.whatsapp.com/AbC');

    // Calls: no category needed; new responses; group demo needs an inform-by date
    r = await S.post('/api/calls', { phone: '+91 98470 55555', name: 'Kiran', response: 'Direct admission' });
    assert.equal(r.status, 201); assert.equal(r.data.category, 'Online Course');
    assert.equal((await S.post('/api/calls', { phone: '+91 98470 55556', response: 'Group demo suggested' })).status, 400);
    r = await S.post('/api/calls', { phone: '+91 98470 55556', response: 'Group demo suggested', callback_date: '2026-10-18' });
    assert.equal(r.status, 201); assert.equal(r.data.callback_at, '2026-10-18');
    const opts = (await S.get('/api/call-options')).data;
    assert.ok(!opts.responses.includes('Pre Test Booked')); assert.equal(opts.to_candidate['Direct admission'], 'direct');
  } finally { delete process.env.NOW_OVERRIDE; }
});

test('PT-03 Admission: direct admission, 10:1 batch, class platform, discount, study material, evaluation', async () => {
  const base = { last_name: 'Adm', age: 30, sales_rep_id: salesId };
  // A Direct admission is admitted without a demo; the Student is created with the admission
  let r = await S.post('/api/candidates', { ...base, first_name: 'Dia', phone: '+91 90000 81001', onboarding: 'direct', target_at: '2026-10-16T17:00', address: 'Villa 2, Sharjah' });
  assert.equal(r.status, 201); const cand = r.data;
  const pending = (await M.get('/api/admissions/pending')).data;
  const row = pending.find(p => p.candidate_id === cand.id);
  assert.ok(row && row.student_id === null && row.address === 'Villa 2, Sharjah', 'listed for setup without a demo');
  const adm = (extra = {}) => ({ candidate_id: cand.id, course: 'Starter', class_mode: '1:1', teacher_id: teacherA, start_date: '2026-10-19',
    slot_days: [1, 3, 5], slot_time: '17:00', total_classes: 20, total_fee: 4500,
    advance: { amount: 2000, status: 'Paid', date: '2026-10-15', method: 'UPI' }, final: { amount: 2500, status: 'Pending', date: '2026-11-15' },
    platform: 'Botim', price_type: 'discount', rate_card_fee: 5000, discount_kind: 'percent', discount_value: 10, price_reason: 'Sibling joining',
    send_material: true, material_address: 'Villa 2, Sharjah', idempotency_key: 'adm-' + Math.random(), ...extra });
  assert.equal((await M.post('/api/admissions', adm({ price_reason: '' }))).status, 400, 'a discount needs a reason');
  assert.equal((await M.post('/api/admissions', adm({ total_fee: 4000, final: { amount: 2000, status: 'Pending', date: '2026-11-15' } }))).status, 400, 'fee must match the discount');
  assert.equal((await M.post('/api/admissions', adm({ send_material: true, material_address: '' }))).status, 400, 'address needed');
  assert.equal((await M.post('/api/admissions', adm({ platform: 'Other', platform_other: '' }))).status, 400);
  r = await M.post('/api/admissions', adm());
  assert.equal(r.status, 201, JSON.stringify(r.data)); const e = r.data;
  assert.equal(e.platform, 'Botim'); assert.equal(e.price_type, 'discount'); assert.equal(e.rate_card_fee, 5000);
  assert.equal(e.material_status, 'Pending'); assert.equal(e.evaluation, 'pending');
  const cnow = (await M.get(`/api/candidates/${cand.id}`)).data;
  assert.ok(cnow.student_id && cnow.arranged_at && !cnow.urgency, 'admitted: leaves Needs attention');
  assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE kind = 'study_material'`), 'Manager told to send material');
  assert.ok((await M.get('/api/study-material')).data.some(x => x.id === e.id));
  // Teachers do not see price details
  const te = (await T1.get(`/api/enrollments/${e.id}`)).data;
  assert.equal(te.rate_card_fee, undefined); assert.equal(te.material_address, undefined); assert.equal(te.platform, 'Botim');
  // Auto-schedule books just the evaluation class (the client sends count 1)
  r = await M.post('/api/classes', { enrollment_id: e.id, start_date: e.start_date, time: '17:00', weekdays: [1, 3, 5], count: 1, acknowledge_warnings: true });
  assert.equal(r.status, 201); assert.equal(r.data.length, 1);
  // Evaluation: the teacher records it, the Manager applies it
  assert.equal((await M.post(`/api/enrollments/${e.id}/evaluation/apply`, {})).status, 400, 'nothing recorded yet');
  r = await T1.put(`/api/enrollments/${e.id}/evaluation`, { course: 'Reader', classes: 36, notes: 'Knows letters' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.evaluation, 'submitted');
  assert.equal((await S.post(`/api/enrollments/${e.id}/evaluation/apply`, {})).status, 403);
  r = await M.post(`/api/enrollments/${e.id}/evaluation/apply`, {});
  assert.equal(r.data.course, 'Reader'); assert.equal(r.data.total_classes, 36); assert.equal(r.data.evaluation, 'done');
  // Study material sent
  r = await M.patch(`/api/enrollments/${e.id}/material`, { status: 'Sent', reference: 'DHL 123' });
  assert.equal(r.data.material_status, 'Sent'); assert.ok(r.data.material_sent_at);
  assert.ok(!(await M.get('/api/study-material')).data.some(x => x.id === e.id));
  // 10:1 batch: a group format (teacher must take group classes)
  r = await S.post('/api/candidates', { ...base, first_name: 'Ten', phone: '+91 90000 81002', onboarding: 'direct', target_at: '2026-10-16T18:00' });
  r = await M.post('/api/admissions', adm({ candidate_id: r.data.id, class_mode: '10:1', send_material: false, price_type: 'special', discount_kind: undefined, discount_value: undefined, price_reason: 'Batch offer', total_fee: 4500 }));
  assert.equal(r.status, 201, JSON.stringify(r.data)); assert.equal(r.data.class_mode, '10:1'); assert.equal(r.data.price_type, 'special');
  // A Demo requested candidate without a result still cannot be admitted directly
  const demo = (await S.post('/api/candidates', { ...base, first_name: 'Nod', phone: '+91 90000 81003', onboarding: 'demo' })).data;
  assert.equal((await M.post('/api/admissions', adm({ candidate_id: demo.id }))).status, 400);
});

test('PT-03 Students: flag, remove (archive) and restore, monitor link, email settings', async () => {
  const sid = (await db.get(`SELECT s.id FROM students s JOIN enrollments e ON e.student_id = s.id WHERE e.status = 'Active' ORDER BY s.id LIMIT 1`)).id;
  const Mg = client(); await M.post('/api/users', { name: 'Mgr Three', email: 'mgr3@x.in', password: pw, role: 'manager' }); await Mg.login('mgr3@x.in');
  // Flag: the Manager flags, the Admin is alerted; teachers never see it
  assert.equal((await Mg.post(`/api/students/${sid}/flag`, {})).status, 400, 'a note is needed');
  assert.equal((await S.post(`/api/students/${sid}/flag`, { note: 'x' })).status, 403);
  let r = await Mg.post(`/api/students/${sid}/flag`, { note: 'Parent unhappy with timing' });
  assert.equal(r.status, 200); assert.ok(r.data.flagged_at);
  assert.ok(await db.get(`SELECT 1 AS x FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.kind = 'student_flag' AND u.role = 'admin'`));
  assert.ok((await M.get('/api/students?status=flagged')).data.some(x => x.id === sid));
  const tv = await db.get('SELECT e.teacher_id FROM enrollments e WHERE e.student_id = ? LIMIT 1', [sid]);
  if (tv.teacher_id === teacherA) assert.equal((await T1.get(`/api/students/${sid}`)).data.flag_note, undefined);
  r = await Mg.del(`/api/students/${sid}/flag`, {});
  assert.equal(r.data.flagged_at, null);

  // Monitor link: no login; can be switched off or replaced
  r = await Mg.post(`/api/students/${sid}/monitor-link`, {});
  assert.equal(r.status, 201); const tok = r.data.token;
  assert.equal((await Mg.post(`/api/students/${sid}/monitor-link`, {})).data.token, tok, 'same link again');
  let pub = await anon.get(`/api/public/monitor/${tok}`);
  assert.equal(pub.status, 200); assert.ok(pub.data.courses.length); assert.ok('teacher' in pub.data.courses[0] && 'payments' in pub.data.courses[0]);
  const fresh = (await Mg.post(`/api/students/${sid}/monitor-link`, { renew: true })).data.token;
  assert.notEqual(fresh, tok); assert.equal((await anon.get(`/api/public/monitor/${tok}`)).status, 404, 'old link stops working');
  await Mg.post(`/api/students/${sid}/monitor-link`, { off: true });
  assert.equal((await anon.get(`/api/public/monitor/${fresh}`)).status, 404, 'switched off');
  assert.equal((await anon.raw(`/m/${fresh}`)).status, 200, 'the page itself loads (and says not found)');

  // Remove: preview, future classes cancelled, courses closed, hidden from lists; only the Admin restores
  const p = await Mg.post(`/api/students/${sid}/remove?preview=1`, {});
  assert.equal(p.status, 200); assert.ok(p.data.classes_removed >= 0);
  assert.equal((await Mg.post(`/api/students/${sid}/remove`, {})).status, 400, 'reason needed');
  r = await Mg.post(`/api/students/${sid}/remove`, { reason: 'Family moved' });
  assert.equal(r.status, 200); assert.ok(r.data.archived_at); assert.equal(r.data.classes_removed, p.data.classes_removed);
  assert.equal((await db.get(`SELECT COUNT(*) n FROM enrollments WHERE student_id = ? AND status IN ('Active','Paused','Upcoming')`, [sid])).n, 0);
  assert.equal((await db.get(`SELECT COUNT(*) n FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id WHERE e.student_id = ? AND cl.status = 'Scheduled' AND substr(cl.scheduled_at,1,10) > '2026-10-15'`, [sid])).n, 0);
  assert.ok(!(await M.get('/api/students')).data.some(x => x.id === sid), 'hidden');
  assert.ok((await M.get('/api/students?status=archived')).data.some(x => x.id === sid));
  assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE kind = 'student_removed'`));
  assert.equal((await Mg.post(`/api/students/${sid}/restore`, {})).status, 403);
  r = await M.post(`/api/students/${sid}/restore`, {});
  assert.equal(r.status, 200); assert.equal(r.data.archived_at, null);

  // Email settings (Admin): off by default; not configured in tests, so nothing is sent
  let em = (await M.get('/api/settings/email')).data;
  assert.equal(em.enabled, false); assert.equal(em.configured, false);
  em = (await M.put('/api/settings/email', { enabled: true })).data;
  assert.equal(em.enabled, true);
  r = await M.post('/api/settings/email/test', {});
  assert.equal(r.data.sent, false); assert.match(r.data.reason, /not set up/);
  assert.equal((await Mg.get('/api/settings/email')).status, 403);
  await M.put('/api/settings/email', { enabled: false });
});
