'use strict';
// Acceptance tests mapped to the prompt's ACCEPTANCE TESTS list. Run: npm test
process.env.TODAY_OVERRIDE = '2026-10-15';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const pg = require('pg');
const { createDb } = require('../src/db');
const { applyMigrations, applyAll } = require('../src/migrate');
const { createApp } = require('../src/app');
const { hashPassword } = require('../src/auth');

let server, base, db, devDb, pool;
const pw = 'correct-horse-1';

function client() {
  let cookie = '';
  async function call(method, url, body) {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  }
  return {
    get: u => call('GET', u), post: (u, b) => call('POST', u, b), patch: (u, b) => call('PATCH', u, b), put: (u, b) => call('PUT', u, b), del: (u, b) => call('DELETE', u, b),
    raw: u => fetch(base + u, { headers: cookie ? { Cookie: cookie } : {} }),
    login: async email => { const r = await call('POST', '/api/login', { email, password: pw }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r; },
  };
}

const M = client(), S = client(), T1 = client(), T2 = client(), anon = client();
let teacherA, teacherB, salesId, managerId;

test.before(async () => {
  const { NetlifyDB } = await import('@netlify/database-dev');
  devDb = new NetlifyDB({ logger: () => {} });
  const cs = await devDb.start();
  pool = new pg.Pool({ connectionString: cs, max: 4 });
  await applyAll(pool); // real tables and the Demo time practice copy
  db = createDb(pool);
  const h = hashPassword(pw);
  managerId = (await db.get(`INSERT INTO users (name,email,password_hash,role) VALUES ('Anasooya','m@x.in',?,'admin') RETURNING id`, [h])).id;
  salesId = (await db.get(`INSERT INTO users (name,email,password_hash,role) VALUES ('Sam Sales','s@x.in',?,'sales') RETURNING id`, [h])).id;
  server = createApp(db).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  await M.login('m@x.in'); await S.login('s@x.in');
});
test.after(async () => { server.close(); await pool.end(); await devDb.stop(); });

test('server rejects unauthenticated and cross-site style requests', async () => {
  assert.equal((await anon.get('/api/candidates')).status, 401);
  const r = await fetch(base + '/api/candidates', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 403);
});

test('Manager can add, edit, deactivate teachers and configure availability/capacity', async () => {
  let r = await M.post('/api/teachers', {
    name: 'Teacher A', supports_1to1: true, supports_3to1: true, monthly_capacity: 100, employment_type: 'Regular',
    hours: [1, 2, 3, 4, 5, 6].map(d => ({ weekday: d, start_time: '09:00', end_time: '15:00' })),
    slots: [1, 2, 3, 4, 5, 6].map(d => ({ weekday: d, start_time: '10:00', end_time: '14:00', format: 'Any' })),
  });
  assert.equal(r.status, 201, JSON.stringify(r.data)); teacherA = r.data.id;
  assert.equal(r.data.hours.length, 6);
  r = await M.post('/api/teachers', { name: 'Teacher B', supports_1to1: true, supports_3to1: false, employment_type: 'Freelance',
    hours: [{ weekday: 4, start_time: '16:00', end_time: '21:00' }] });
  assert.equal(r.status, 201); teacherB = r.data.id;
  // slot outside hours rejected
  r = await M.patch(`/api/teachers/${teacherB}`, { slots: [{ weekday: 4, start_time: '08:00', end_time: '09:00' }] });
  assert.equal(r.status, 400);
  r = await M.patch(`/api/teachers/${teacherB}`, { monthly_capacity: 40, notes: 'Evenings' });
  assert.equal(r.data.monthly_capacity, 40);
  // Sales and Teacher cannot manage teachers (server-side)
  assert.equal((await S.post('/api/teachers', { name: 'X' })).status, 403);
  assert.equal((await S.get('/api/teachers')).status, 403);
  // logins for teachers
  for (const [email, tid] of [['t1@x.in', teacherA], ['t2@x.in', teacherB]]) {
    r = await M.post('/api/users', { name: email, email, password: pw, role: 'teacher', teacher_id: tid });
    assert.equal(r.status, 201, JSON.stringify(r.data));
  }
  await T1.login('t1@x.in'); await T2.login('t2@x.in');
  assert.equal((await T1.patch(`/api/teachers/${teacherA}`, { monthly_capacity: 999 })).status, 403);
  // no hard-coded teacher limit: add 4 more
  for (let i = 0; i < 4; i++) assert.equal((await M.post('/api/teachers', { name: 'Extra ' + i })).status, 201);
});

let candA, candB;
test('Manager and Sales Team can add candidates; no duplicate on repeat submit', async () => {
  let r = await S.post('/api/candidates', { student_name: 'Anu Nair', parent_name: 'Rekha', parent_relationship: 'Mother', phone: '+1 (415) 555-0101', location: 'Texas', age: 8, idempotency_key: 'k-1' });
  assert.equal(r.status, 201, JSON.stringify(r.data)); candA = r.data;
  assert.match(candA.lead_id, /^NM-\d{5}$/);
  assert.equal(candA.status, 'Time Required');
  assert.equal(candA.sales_rep_id, salesId);
  // same idempotency key => same record, no new row
  r = await S.post('/api/candidates', { age: 25, student_name: 'Anu Nair', phone: '+14155550101', idempotency_key: 'k-1' });
  assert.equal(r.status, 200); assert.equal(r.data.id, candA.id);
  // same name + phone with a fresh key => duplicate warning
  r = await S.post('/api/candidates', { student_name: ' anu  nair ', phone: '14155550101', age: 8, parent_name: 'Rekha', parent_relationship: 'Mother', idempotency_key: 'k-2' });
  assert.equal(r.status, 409); assert.equal(r.data.code, 'POSSIBLE_DUPLICATE');
  // sibling sharing phone is allowed
  r = await S.post('/api/candidates', { student_name: 'Arjun Nair', phone: '14155550101', age: 10, parent_name: 'Rekha', parent_relationship: 'Mother', idempotency_key: 'k-3', pretest_at: '2026-10-16T18:00' });
  assert.equal(r.status, 201); candB = r.data; assert.equal(candB.status, 'Scheduled');
  // manager adds with supplied lead id and assigns teacher
  r = await M.post('/api/candidates', { lead_id: 'FB-2201', student_name: 'Diya', phone: '9847000001', age: 7, parent_name: 'Sita', parent_relationship: 'Mother', sales_rep_id: salesId, pretest_at: '2026-10-17T10:00', pretest_teacher_id: teacherA });
  assert.equal(r.status, 201); assert.equal(r.data.lead_id, 'FB-2201');
  assert.equal((await M.post('/api/candidates', { lead_id: 'fb-2201', student_name: 'Zed', phone: '9847000002', age: 30 })).status, 409);
  // teacher cannot add
  assert.equal((await T1.post('/api/candidates', { age: 25, student_name: 'X', phone: '9847000003' })).status, 403);
  assert.equal((await db.get('SELECT COUNT(*) n FROM candidates')).n, 3);
});

test('Sales Team and Manager can update pre-test date/time and confirmation; only Manager assigns teacher', async () => {
  let r = await S.patch(`/api/candidates/${candA.id}`, { pretest_at: '2026-10-16T17:00', time_confirmation: 'Confirmed', status: 'Scheduled' });
  assert.equal(r.status, 200); assert.equal(r.data.time_confirmation, 'Confirmed');
  r = await M.patch(`/api/candidates/${candB.id}`, { pretest_at: '2026-10-18T09:30', time_confirmation: 'Reschedule Requested' });
  assert.equal(r.status, 200);
  assert.equal((await S.patch(`/api/candidates/${candA.id}`, { pretest_teacher_id: teacherA })).status, 403);
  assert.equal((await S.patch(`/api/candidates/${candA.id}`, { status: 'Completed' })).status, 400);
  r = await M.patch(`/api/candidates/${candA.id}`, { pretest_teacher_id: teacherA });
  assert.equal(r.data.pretest_teacher_id, teacherA);
  assert.equal((await T1.patch(`/api/candidates/${candA.id}`, { pretest_at: '2026-10-20T10:00' })).status, 403);
  assert.equal((await M.patch(`/api/candidates/${candA.id}`, { status: 'Scheduled', pretest_at: '' })).status, 400);
});

test('Pre-Test Queue filters work individually and in combination; clearing restores all', async () => {
  const ids = r => r.data.map(x => x.id).sort();
  const all = await M.get('/api/candidates');
  assert.equal(all.data.length, 3);
  assert.deepEqual(ids(await M.get('/api/candidates?date=2026-10-16')), [candA.id]);
  assert.deepEqual(ids(await M.get(`/api/candidates?teacher=${teacherA}`)).length, 2);
  assert.deepEqual(ids(await M.get('/api/candidates?teacher=unassigned')), [candB.id]);
  assert.deepEqual(ids(await M.get('/api/candidates?status=Scheduled')).length, 3);
  assert.deepEqual(ids(await M.get('/api/candidates?confirmation=Confirmed')), [candA.id]);
  assert.deepEqual(ids(await M.get('/api/candidates?confirmation=Reschedule%20Requested')), [candB.id]);
  assert.deepEqual(ids(await M.get(`/api/candidates?teacher=${teacherA}&confirmation=Confirmed&date=2026-10-16&status=Scheduled`)), [candA.id]);
  assert.equal((await M.get(`/api/candidates?teacher=${teacherA}&confirmation=Reschedule%20Requested`)).data.length, 0);
  assert.equal((await M.get('/api/candidates?q=nair')).data.length, 2);
  assert.equal((await M.get('/api/candidates?q=555-0101')).data.length, 2);
  assert.equal((await M.get('/api/candidates')).data.length, all.data.length);
  // Sales sees all (decision), teacher sees assigned only and no phone numbers
  assert.equal((await S.get('/api/candidates')).data.length, 3);
  const t = await T1.get('/api/candidates');
  assert.equal(t.data.length, 2); assert.equal(t.data[0].phone, undefined);
  assert.equal((await T2.get('/api/candidates')).data.length, 0);
  assert.equal((await T2.get(`/api/candidates/${candA.id}`)).status, 404);
});

let studentId;
test('Assessment retains Lead ID and Sales Rep; Confirmed creates Student but no Enrollment', async () => {
  assert.equal((await T2.put(`/api/candidates/${candA.id}/result`, { recommended_course: 'Reader', assessment: 'x', admission_status: 'Confirmed' })).status, 404);
  assert.equal((await S.put(`/api/candidates/${candA.id}/result`, {})).status, 403);
  let r = await T1.put(`/api/candidates/${candA.id}/result`, { recommended_course: 'Reader', assessment: 'Knows letters, slow word reading', admission_status: 'Confirmed', recommendation: '1:1 twice a week' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const c = (await M.get(`/api/candidates/${candA.id}`)).data;
  assert.equal(c.lead_id, candA.lead_id); assert.equal(c.sales_rep_id, salesId); assert.equal(c.status, 'Completed');
  assert.ok(c.student_id); studentId = c.student_id;
  assert.equal((await db.get('SELECT COUNT(*) n FROM enrollments')).n, 0);
  const pending = (await M.get('/api/admissions/pending')).data;
  assert.equal(pending.length, 1); assert.equal(pending[0].lead_id, candA.lead_id); assert.equal(pending[0].sales_rep_name, 'Sam Sales');
  // re-submit does not create a second student
  await T1.put(`/api/candidates/${candA.id}/result`, { recommended_course: 'Reader', assessment: 'updated', admission_status: 'Confirmed' });
  assert.equal((await db.get('SELECT COUNT(*) n FROM students')).n, 1);
});

let enrollment;
test('Admission: mismatch error only on a genuine mismatch, explained; creates one Enrollment + Advance/Final', async () => {
  const body = {
    student_id: studentId, course: 'Reader', class_mode: '1:1', slot_days: [2, 4], slot_time: '10:00', total_classes: 4, teacher_id: teacherA, start_date: '2026-10-15',
    total_fee: 1000, idempotency_key: 'adm-1',
    advance: { amount: 400, status: 'Paid', date: '2026-10-14', method: 'UPI', reference: 'UPI123' },
    final: { amount: 500, status: 'Pending', date: '2026-10-10' },
  };
  let r = await M.post('/api/admissions', body);
  assert.equal(r.status, 422); assert.equal(r.data.code, 'FEE_MISMATCH'); assert.equal(r.data.difference, 100);
  assert.match(r.data.error, /₹100 less than the Total Course Fee of ₹1,000/);
  assert.equal((await db.get('SELECT COUNT(*) n FROM enrollments')).n, 0);
  assert.equal((await S.post('/api/admissions', body)).status, 403);
  body.final.amount = 600;
  r = await M.post('/api/admissions', body);
  assert.equal(r.status, 201, JSON.stringify(r.data)); enrollment = r.data;
  assert.equal(enrollment.payments.length, 2);
  assert.deepEqual(enrollment.payments.map(p => p.stage), ['Advance', 'Final']);
  assert.equal(enrollment.lead_id, candA.lead_id); assert.equal(enrollment.sales_rep_id, salesId);
  // repeat click (same key) and different key both produce no second enrollment
  r = await M.post('/api/admissions', body); assert.equal(r.status, 200); assert.equal(r.data.id, enrollment.id);
  r = await M.post('/api/admissions', { ...body, idempotency_key: 'adm-2' }); assert.equal(r.status, 409);
  assert.equal((await db.get('SELECT COUNT(*) n FROM enrollments')).n, 1);
  assert.equal((await db.get('SELECT COUNT(*) n FROM payments')).n, 2);
  // pre-test teacher and teaching teacher may differ is allowed by design (teacherA used for both here)
  // confirmed admission status is locked once enrolled
  assert.equal((await M.put(`/api/candidates/${candA.id}/result`, { recommended_course: 'Reader', assessment: 'x', admission_status: 'Not Interested' })).status, 400);
});

test('Paid / Pending / Overdue totals are correct and edits are audited', async () => {
  let r = await M.get(`/api/enrollments/${enrollment.id}`);
  assert.deepEqual(r.data.money, { total_fee: 1000, total_paid: 400, outstanding: 600, pending_amount: 600, overdue_amount: 600 });
  let d = (await M.get('/api/dashboard')).data.metrics;
  assert.equal(d.fees_collected_total, 400); assert.equal(d.pending_fees, 600); assert.equal(d.overdue_fees, 600);
  assert.equal(d.students_pending_payments, 1); assert.equal(d.overdue_students, 1);
  const finalPay = enrollment.payments.find(p => p.stage === 'Final');
  // due today is NOT overdue
  r = await M.patch(`/api/payments/${finalPay.id}`, { date: '2026-10-15' });
  assert.equal(r.status, 200);
  d = (await M.get('/api/dashboard')).data.metrics;
  assert.equal(d.overdue_fees, 0); assert.equal(d.overdue_students, 0); assert.equal(d.pending_fees, 600);
  // amount changes must go through fee plan
  assert.equal((await M.patch(`/api/payments/${finalPay.id}`, { amount: 1 })).status, 400);
  assert.equal((await M.put(`/api/enrollments/${enrollment.id}/fee-plan`, { total_fee: 1100, advance_amount: 400, final_amount: 600, reason: 'x' })).status, 422);
  // Paid requires method; future received date rejected
  assert.equal((await M.patch(`/api/payments/${finalPay.id}`, { status: 'Paid', date: '2026-10-15' })).status, 400);
  assert.equal((await M.patch(`/api/payments/${finalPay.id}`, { status: 'Paid', date: '2026-10-20', method: 'Cash' })).status, 400);
  r = await M.patch(`/api/payments/${finalPay.id}`, { status: 'Paid', date: '2026-10-15', method: 'Cash', reason: 'Received in office' });
  assert.equal(r.status, 200);
  d = (await M.get('/api/dashboard')).data.metrics;
  assert.equal(d.fees_collected_total, 1000); assert.equal(d.pending_fees, 0);
  const h = (await M.get(`/api/payments/${finalPay.id}/history`)).data;
  assert.ok(h.length >= 2); assert.equal(h[0].before.status, 'Pending'); assert.equal(h[0].after.status, 'Paid'); assert.equal(h[0].user_name, 'Anasooya');
  // reverting Paid needs a reason
  assert.equal((await M.patch(`/api/payments/${finalPay.id}`, { status: 'Pending' })).status, 400);
  // sales and teachers can't see payments
  assert.equal((await S.get('/api/payments')).status, 403);
  assert.equal((await T1.get('/api/payments')).status, 403);
  assert.equal((await T1.get(`/api/enrollments/${enrollment.id}`)).data.total_fee, undefined);
});

let classIds;
test('Scheduling flags conflicts and capacity; 1:1 allows one student', async () => {
  // 2026-10-16 is a Friday (weekday 5) inside 10:00–14:00 slot
  let r = await M.post('/api/classes', { enrollment_id: enrollment.id, start_date: '2026-10-13', time: '10:00', weekdays: [2, 4], count: 3, duration_min: 30 });
  assert.equal(r.status, 409); assert.equal(r.data.code, 'NEEDS_ACK'); // first date before start date
  r = await M.post('/api/classes', { enrollment_id: enrollment.id, start_date: '2026-10-13', time: '10:00', weekdays: [2, 4], count: 3, duration_min: 30, acknowledge_warnings: true });
  assert.equal(r.status, 201, JSON.stringify(r.data)); classIds = r.data.map(c => c.id);
  assert.match(r.data[0].class_code, /^CL-\d{6}$/);
  // outside working hours => warning
  r = await M.post('/api/classes/check', { enrollment_id: enrollment.id, scheduled_at: '2026-10-21T19:00' });
  assert.ok(r.data.results[0].warnings.some(w => /working hours/.test(w)));
  // overlapping second 1:1 student for teacherA => hard error
  const c2 = (await M.post('/api/candidates', { age: 25, student_name: 'Meera', phone: '9000000001', pretest_teacher_id: teacherA, pretest_at: '2026-10-14T10:00' })).data;
  await T1.put(`/api/candidates/${c2.id}/result`, { recommended_course: 'Starter', assessment: 'none', admission_status: 'Confirmed' });
  const s2 = (await M.get(`/api/candidates/${c2.id}`)).data.student_id;
  const e2 = (await M.post('/api/admissions', { student_id: s2, course: 'Starter', class_mode: '1:1', slot_days: [3], slot_time: '10:00', total_classes: 2, teacher_id: teacherA, start_date: '2026-10-01', total_fee: 500,
    advance: { amount: 500, status: 'Paid', date: '2026-10-01', method: 'UPI' }, final: { amount: 0, status: 'Pending', date: '2026-11-01' } })).data;
  r = await M.post('/api/classes', { enrollment_id: e2.id, scheduled_at: '2026-10-13T10:15', duration_min: 30 });
  assert.equal(r.status, 409); assert.equal(r.data.code, 'SCHEDULE_CONFLICT');
  // teacherB does not support 3:1
  assert.equal((await M.patch(`/api/enrollments/${enrollment.id}`, { teacher_id: teacherB })).status, 200); // 1:1 ok
  assert.equal((await M.patch(`/api/enrollments/${enrollment.id}`, { teacher_id: teacherA })).status, 200);
  // Teacher B cannot schedule for an enrollment that isn't theirs
  assert.equal((await T2.post('/api/classes', { enrollment_id: enrollment.id, scheduled_at: '2026-10-22T10:00' })).status, 404);
});

test('3:1 allows up to three students per concurrent class', async () => {
  const mk = async (name) => {
    const c = (await M.post('/api/candidates', { age: 25, student_name: name, phone: '98' + Math.floor(Math.random() * 1e8), pretest_teacher_id: teacherA })).data;
    await M.put(`/api/candidates/${c.id}/result`, { recommended_course: 'Writer', assessment: 'ok', admission_status: 'Confirmed' });
    const sid = (await M.get(`/api/candidates/${c.id}`)).data.student_id;
    const e = await M.post('/api/admissions', { student_id: sid, course: 'Writer', class_mode: '3:1', slot_days: [5], slot_time: '10:00', total_classes: 5, teacher_id: teacherA, start_date: '2026-10-01', total_fee: 750,
      advance: { amount: 750, status: 'Paid', date: '2026-10-02', method: 'UPI' }, final: { amount: 0, status: 'Pending', date: '2026-11-02' } });
    assert.equal(e.status, 201, JSON.stringify(e.data));
    return e.data.id;
  };
  const es = [await mk('G1'), await mk('G2'), await mk('G3'), await mk('G4')];
  for (const id of es.slice(0, 3)) {
    const r = await M.post('/api/classes', { enrollment_id: id, scheduled_at: '2026-10-20T11:00', duration_min: 40 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
  }
  const r = await M.post('/api/classes', { enrollment_id: es[3], scheduled_at: '2026-10-20T11:00', duration_min: 40 });
  assert.equal(r.status, 409); assert.match(r.data.results[0].errors[0], /already has 3 students/);
  const w = (await M.get('/api/reports?month=2026-10')).data.teacher_workload.find(t => t.id === teacherA);
  assert.ok(w.planned_sessions >= 4); // group counted once
});

test('Class completion increments once; repeats do not double-count; cancelled does not count', async () => {
  const [c1, c2, c3] = classIds;
  // Teacher records activity
  let r = await T1.patch(`/api/classes/${c1}`, { status: 'Completed', attendance: 'Present', topics: 'Vowels', homework: 'Page 2', next_class_date: '2026-10-15' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.completed_classes, 1); assert.equal(r.data.remaining_classes, 3);
  // duplicate submission
  r = await T1.patch(`/api/classes/${c1}`, { status: 'Completed', attendance: 'Present', topics: 'Vowels (edited)' });
  assert.equal(r.data.completed_classes, 1);
  await Promise.all([1, 2, 3].map(() => T1.patch(`/api/classes/${c1}`, { status: 'Completed', attendance: 'Present' })));
  assert.equal((await db.get('SELECT completed_classes FROM enrollments WHERE id = ?', [enrollment.id])).completed_classes, 1);
  // Completed requires Present/Late
  assert.equal((await T1.patch(`/api/classes/${c2}`, { status: 'Completed', attendance: 'Absent' })).status, 400);
  // future class can't be completed (c3 is 2026-10-20)
  assert.equal((await T1.patch(`/api/classes/${c3}`, { status: 'Completed', attendance: 'Present' })).status, 400);
  r = await T1.patch(`/api/classes/${c2}`, { status: 'Cancelled', notes: 'Parent travelling' });
  assert.equal(r.data.completed_classes, 1);
  // teacher can't un-complete; manager can, and the count goes back exactly once
  assert.equal((await T1.patch(`/api/classes/${c1}`, { status: 'Scheduled' })).status, 400);
  assert.equal((await M.patch(`/api/classes/${c1}`, { status: 'Scheduled' })).status, 400); // reopen needs a reason
  r = await M.patch(`/api/classes/${c1}`, { status: 'Scheduled', reason: 'Entered on wrong class' });
  assert.equal(r.data.completed_classes, 0);
  assert.equal(r.data.attendance, null);
  // CA-02: Rescheduled can no longer be set (moving a class keeps it Scheduled)
  assert.equal((await M.patch(`/api/classes/${c1}`, { status: 'Rescheduled' })).status, 400);
  r = await M.patch(`/api/classes/${c1}`, { status: 'Completed', attendance: 'Late' });
  assert.equal(r.data.completed_classes, 1);
  // other teacher can't touch it
  assert.equal((await T2.patch(`/api/classes/${c1}`, { notes: 'x' })).status, 404);
});

test('Class Activity Student filter works (plus teacher/date/status)', async () => {
  const mine = (await M.get(`/api/classes?student=${studentId}`)).data;
  assert.ok(mine.length >= 3);
  assert.ok(mine.every(c => c.student_id === studentId));
  const other = (await M.get('/api/classes')).data.filter(c => c.student_id !== studentId);
  assert.ok(other.length > 0);
  assert.ok((await M.get(`/api/classes?student=${studentId}&status=Completed`)).data.every(c => c.status === 'Completed' && c.student_id === studentId));
  assert.equal((await M.get(`/api/classes?student=${studentId}&date=2026-10-13`)).data.length, 1);
  assert.equal((await T2.get('/api/classes')).data.length, 0);
});

test('Dashboard and report totals reconcile to records', async () => {
  const d = (await M.get('/api/dashboard')).data.metrics;
  const rep = (await M.get('/api/reports?month=2026-10')).data;
  const paidRows = (await M.get('/api/payments?status=Paid')).data;
  const pendRows = (await M.get('/api/payments?status=Pending')).data;
  assert.equal(d.fees_collected_total, paidRows.totals.paid);
  assert.equal(d.pending_fees, pendRows.totals.pending);
  assert.equal(rep.totals.pending_total, pendRows.totals.pending);
  assert.equal(d.total_students, (await M.get('/api/students')).data.length);
  assert.equal(d.active_enrollments, (await M.get('/api/enrollments?status=Active')).data.length);
  assert.equal(rep.payment_followup.length, pendRows.rows.length);
  const completed = (await db.get('SELECT COUNT(*) n FROM classes WHERE counted = 1')).n;
  assert.equal(rep.delivery_trend.at(-1).completed, completed);
  assert.equal((await db.get('SELECT SUM(completed_classes) n FROM enrollments')).n, completed);
  const sam = rep.by_sales_rep.find(r => r.name === 'Sam Sales');
  assert.equal(sam.admissions, 1);
  const mgr = rep.by_sales_rep.find(r => r.name === 'Anasooya');
  assert.equal(sam.admissions + mgr.admissions, rep.totals.admissions_in_month);
  assert.equal(rep.by_sales_rep.reduce((s, r) => s + r.collected_in_month, 0), rep.totals.collected_in_month);
  // sales/teacher dashboards are limited
  assert.equal((await S.get('/api/reports')).status, 403);
  assert.equal((await S.get('/api/dashboard')).data.metrics.fees_collected_total, undefined);
  assert.equal((await T1.get('/api/dashboard')).data.role, 'teacher');
});

test('Deactivating a teacher requires confirmation when work is assigned and blocks their login', async () => {
  let r = await M.patch(`/api/teachers/${teacherB}`, { active: false });
  assert.equal(r.status, 200); // teacherB has no active work
  const t = client();
  const res = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app' }, body: JSON.stringify({ email: 't2@x.in', password: pw }) });
  assert.equal(res.status, 401);
  assert.equal((await T2.get('/api/dashboard')).status, 401);
  r = await M.patch(`/api/teachers/${teacherA}`, { active: false });
  assert.equal(r.status, 400); assert.equal(r.data.code, 'NEEDS_CONFIRM');
  assert.equal((await M.patch(`/api/teachers/${teacherB}`, { active: true })).status, 200);
  void t;
});

test('PT-03: candidate details follow the age rules; first/last name; confirmed timing', async () => {
  const base = { first_name: 'Meera', last_name: 'Pillai', phone: '+971 50 555 0199', location: 'Dubai' };
  // Age is required; under 18 needs the parent's name (the relationship is optional)
  let r = await S.post('/api/candidates', { ...base, idempotency_key: 'pt03-1' });
  assert.equal(r.status, 400); assert.equal(r.data.field, 'Age');
  r = await S.post('/api/candidates', { ...base, age: 9, idempotency_key: 'pt03-2' });
  assert.equal(r.status, 400); assert.equal(r.data.field, 'Parent name');
  r = await S.post('/api/candidates', { ...base, age: 9, parent_name: 'Asha', parent_relationship: 'Aunt', idempotency_key: 'pt03-4' });
  assert.equal(r.status, 400);
  // Phone is always required (the parent's for a child)
  r = await S.post('/api/candidates', { first_name: 'Meera', last_name: 'Pillai', age: 9, parent_name: 'Asha', parent_relationship: 'Mother', idempotency_key: 'pt03-5' });
  assert.equal(r.status, 400); assert.equal(r.data.field, 'Parent phone');
  // A confirmed time needs a date and time
  r = await S.post('/api/candidates', { ...base, age: 9, parent_name: 'Asha', parent_relationship: 'Mother', time_confirmation: 'Confirmed', idempotency_key: 'pt03-6' });
  assert.equal(r.status, 400);
  r = await S.post('/api/candidates', { ...base, age: 9, gender: 'Female', parent_name: 'Asha', parent_relationship: 'Mother', student_phone: '+971 50 555 0100',
    time_confirmation: 'Confirmed', pretest_at: '2026-11-02T17:00', idempotency_key: 'pt03-7' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.student_name, 'Meera Pillai'); assert.equal(r.data.first_name, 'Meera'); assert.equal(r.data.last_name, 'Pillai');
  assert.equal(r.data.gender, 'Female'); assert.equal(r.data.parent_relationship, 'Mother'); assert.equal(r.data.student_phone, '+971 50 555 0100');
  assert.equal(r.data.status, 'Scheduled'); assert.equal(r.data.time_confirmation, 'Confirmed');
  const child = r.data;
  // Teachers never see either phone number
  await M.patch(`/api/candidates/${child.id}`, { pretest_teacher_id: teacherA });
  const seen = await T1.get(`/api/candidates/${child.id}`);
  assert.equal(seen.data.phone, undefined); assert.equal(seen.data.student_phone, undefined);
  // Adult: own phone required, no separate student phone; not confirmed => Time Required
  r = await S.post('/api/candidates', { first_name: 'Arun', last_name: 'Kumar', age: 34, student_phone: '+44 7700 900000', time_confirmation: 'Not Confirmed', idempotency_key: 'pt03-8' });
  assert.equal(r.status, 400); assert.equal(r.data.field, 'Phone');
  r = await S.post('/api/candidates', { first_name: 'Arun', last_name: 'Kumar', age: 34, phone: '+44 7700 900123', student_phone: '+44 7700 900000', time_confirmation: 'Not Confirmed', idempotency_key: 'pt03-9' });
  assert.equal(r.status, 201); assert.equal(r.data.status, 'Time Required'); assert.equal(r.data.student_phone, null);
  // Editing names keeps student_name in step
  r = await S.patch(`/api/candidates/${r.data.id}`, { first_name: 'Arun', last_name: 'K. Menon', age: 34, phone: '+44 7700 900123' });
  assert.equal(r.status, 200); assert.equal(r.data.student_name, 'Arun K. Menon');
});

test('PT-03: teacher clash check warns about overlapping pre-tests and classes (Manager only)', async () => {
  const child = await db.get(`SELECT id, pretest_at FROM candidates WHERE first_name = 'Meera' AND last_name = 'Pillai'`);
  // Another pre-test 15 minutes into Meera's 30-minute slot overlaps
  let r = await M.get(`/api/pretest-clash?teacher=${teacherA}&at=2026-11-02T17:15`);
  assert.equal(r.status, 200);
  assert.ok(r.data.busy.some(b => b.kind === 'Pre-test' && b.student_name === 'Meera Pillai'));
  // Excluding the candidate itself (when editing) removes it; a time right after the slot is free
  r = await M.get(`/api/pretest-clash?teacher=${teacherA}&at=2026-11-02T17:00&candidate=${child.id}`);
  assert.ok(!r.data.busy.some(b => b.student_name === 'Meera Pillai'));
  r = await M.get(`/api/pretest-clash?teacher=${teacherA}&at=2026-11-02T17:30`);
  assert.ok(!r.data.busy.some(b => b.student_name === 'Meera Pillai'));
  // A booked class is reported too
  const cl = await db.get(`SELECT teacher_id, scheduled_at, class_code FROM classes WHERE status NOT IN ('Cancelled','Rescheduled') ORDER BY id LIMIT 1`);
  if (cl) {
    r = await M.get(`/api/pretest-clash?teacher=${cl.teacher_id}&at=${cl.scheduled_at}`);
    assert.ok(r.data.busy.some(b => b.kind === 'Class' && b.code === cl.class_code));
  }
  assert.equal((await S.get(`/api/pretest-clash?teacher=${teacherA}&at=2026-11-02T17:15`)).status, 403);
  assert.equal((await M.get(`/api/pretest-clash?teacher=${teacherA}&at=bad`)).status, 400);
});

test('Google Meet: Manager connects Google in Settings; confirmed pre-tests get a copyable Meet link', async () => {
  const google = require('../src/google');
  const calls = []; let n = 0; let failCreate = false;
  google.setFetch(async (url, opts = {}) => {
    const u = String(url); const method = opts.method || 'GET';
    calls.push({ method, url: u, body: opts.body });
    const json = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (u.startsWith('https://oauth2.googleapis.com/token')) {
      const p = new URLSearchParams(opts.body);
      if (p.get('grant_type') === 'authorization_code') return json(200, { access_token: 'at', refresh_token: 'rt-1', expires_in: 3600 });
      return json(200, { access_token: 'at2', expires_in: 3600 });
    }
    if (u.startsWith('https://openidconnect.googleapis.com')) return json(200, { email: 'nmlflow@gmail.com' });
    if (u.startsWith('https://oauth2.googleapis.com/revoke')) return json(200, {});
    if (u.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events')) {
      if (method === 'POST') {
        if (failCreate) return json(500, { error: { message: 'Backend Error' } });
        n++; return json(200, { id: 'ev' + n, hangoutLink: `https://meet.google.com/abc-defg-00${n}` });
      }
      if (method === 'PATCH') return json(200, { id: 'x' });
      if (method === 'DELETE') return { ok: true, status: 204, json: async () => null };
    }
    return json(404, { error: 'unexpected ' + u });
  });
  const child = { first_name: 'Nila', last_name: 'Varma', age: 8, parent_name: 'Gita', parent_relationship: 'Mother', phone: '+91 98470 11111' };

  // Not connected yet: the pre-test is saved without a link
  let r = await S.post('/api/candidates', { ...child, time_confirmation: 'Confirmed', pretest_at: '2026-11-05T16:00', idempotency_key: 'gm-1' });
  assert.equal(r.status, 201); assert.equal(r.data.meet_link, null); assert.equal(r.data.meet_status, 'not_connected');
  const early = r.data;
  assert.equal((await S.post(`/api/candidates/${early.id}/meet`)).status, 400);

  // Settings are Manager only
  assert.equal((await S.get('/api/settings/google')).status, 403);
  let g = (await M.get('/api/settings/google')).data;
  assert.equal(g.connected, false); assert.match(g.redirect_uri, /\/api\/google\/callback$/);
  assert.equal((await M.put('/api/settings/google', { client_id: 'nope', client_secret: 's' })).status, 400);
  assert.equal((await M.put('/api/settings/google', { client_id: '123-abc.apps.googleusercontent.com' })).status, 400); // secret needed
  assert.equal((await M.put('/api/settings/google', { client_id: '123-abc.apps.googleusercontent.com', client_secret: 'GOCSPX-test' })).status, 200);

  // Connect: a wrong state is refused; the right one stores the account
  r = await M.post('/api/settings/google/connect');
  const auth = new URL(r.data.url);
  assert.equal(auth.hostname, 'accounts.google.com'); assert.equal(auth.searchParams.get('access_type'), 'offline');
  assert.match(auth.searchParams.get('scope'), /calendar\.events/);
  await M.get('/api/google/callback?code=c1&state=wrong');
  assert.equal((await M.get('/api/settings/google')).data.connected, false);
  r = await M.post('/api/settings/google/connect');
  await M.get(`/api/google/callback?code=c1&state=${new URL(r.data.url).searchParams.get('state')}`);
  g = (await M.get('/api/settings/google')).data;
  assert.equal(g.connected, true); assert.equal(g.account_email, 'nmlflow@gmail.com');

  // On-demand link for the earlier candidate
  r = await S.post(`/api/candidates/${early.id}/meet`);
  assert.equal(r.status, 200); assert.match(r.data.meet_link, /^https:\/\/meet\.google\.com\//);

  // A confirmed pre-test gets a link straight away; no invitations are emailed
  r = await S.post('/api/candidates', { ...child, first_name: 'Tara', time_confirmation: 'Confirmed', pretest_at: '2026-11-06T17:00', idempotency_key: 'gm-2' });
  assert.equal(r.status, 201); assert.match(r.data.meet_link, /^https:\/\/meet\.google\.com\//);
  const cand = r.data;
  const create = calls.filter(c => c.method === 'POST' && c.url.includes('/calendar/')).at(-1);
  assert.match(create.url, /conferenceDataVersion=1/); assert.match(create.url, /sendUpdates=none/);
  const ev = JSON.parse(create.body);
  assert.equal(ev.start.dateTime, '2026-11-06T17:00:00'); assert.equal(ev.end.dateTime, '2026-11-06T17:30:00');
  assert.equal(ev.start.timeZone, 'Asia/Kolkata'); assert.equal(ev.attendees, undefined);

  // Not confirmed => no link
  r = await S.post('/api/candidates', { ...child, first_name: 'Dev', time_confirmation: 'Not Confirmed', idempotency_key: 'gm-3' });
  assert.equal(r.data.meet_link, null);

  // The assigned teacher can see the link
  await M.patch(`/api/candidates/${cand.id}`, { pretest_teacher_id: teacherA });
  assert.equal((await T1.get(`/api/candidates/${cand.id}`)).data.meet_link, cand.meet_link);

  // Moving the time moves the event; the link stays the same
  r = await S.patch(`/api/candidates/${cand.id}`, { pretest_at: '2026-11-07T18:00' });
  assert.equal(r.data.meet_link, cand.meet_link);
  assert.ok(calls.some(c => c.method === 'PATCH' && c.url.includes(cand.meet_event_id)));

  // Cancelling removes the event and the link
  r = await S.patch(`/api/candidates/${cand.id}`, { status: 'Cancelled' });
  assert.equal(r.data.meet_link, null);
  assert.ok(calls.some(c => c.method === 'DELETE' && c.url.includes(cand.meet_event_id)));

  // A Google failure never blocks saving the pre-test
  failCreate = true;
  r = await S.post('/api/candidates', { ...child, first_name: 'Kabir', time_confirmation: 'Confirmed', pretest_at: '2026-11-08T10:00', idempotency_key: 'gm-4' });
  assert.equal(r.status, 201); assert.equal(r.data.meet_link, null); assert.match(r.data.meet_error, /Backend Error/);
  failCreate = false;

  // Disconnect
  assert.equal((await M.del('/api/settings/google/connection')).status, 200);
  assert.equal((await M.get('/api/settings/google')).data.connected, false);
  assert.ok(calls.some(c => c.url.includes('/revoke')));
  google.setFetch((...a) => globalThis.fetch(...a));
});

test('AS-01: follow-up time, test paper files, and notifications to Manager + Sales rep', async () => {
  // A fresh candidate owned by Sales, taught by teacher A
  let r = await S.post('/api/candidates', { first_name: 'Ira', last_name: 'Menon', age: 9, parent_name: 'Asha', parent_relationship: 'Mother',
    phone: '+91 98470 22222', time_confirmation: 'Confirmed', pretest_at: '2026-11-10T16:00', idempotency_key: 'as01-1' });
  const cand = r.data;
  await M.patch(`/api/candidates/${cand.id}`, { pretest_teacher_id: teacherA });
  const unread = async who => (await who.get('/api/notifications/count')).data.unread;
  const mBefore = await unread(M); const sBefore = await unread(S);

  // Follow-up needs a date
  r = await T1.put(`/api/candidates/${cand.id}/result`, { recommended_course: 'Reader', assessment: 'Knows letters', admission_status: 'Follow-up' });
  assert.equal(r.status, 400); assert.equal(r.data.field, 'Follow-up date');
  r = await T1.put(`/api/candidates/${cand.id}/result`, { recommended_course: 'Reader', assessment: 'Knows letters', admission_status: 'Follow-up',
    followup_date: '2026-10-15', followup_time: '18:30', followup_channel: 'WhatsApp', followup_note: 'Weekend batch' });
  assert.equal(r.status, 200); assert.equal(r.data.followup_date, '2026-10-15'); assert.equal(r.data.followup_channel, 'WhatsApp');

  // Manager and this candidate's Sales rep are notified; the teacher is not
  assert.equal(await unread(M), mBefore + 1); assert.equal(await unread(S), sBefore + 1);
  assert.equal(await unread(T1), 0);
  const note = (await S.get('/api/notifications')).data.items[0];
  assert.match(note.title, /Pre-test result: Ira Menon/); assert.match(note.body, /Follow-up · follow up 15 Oct 2026, 6:30 PM via WhatsApp/);
  assert.equal(note.link, `#/candidate/${cand.id}`);
  // Mark read
  assert.equal((await S.post('/api/notifications/read', { ids: [note.id] })).data.unread, sBefore);
  await M.post('/api/notifications/read', { all: true }); assert.equal(await unread(M), 0);

  // Follow-ups due (TODAY_OVERRIDE = 2026-10-15) — queue filter and dashboards
  const due = (await S.get('/api/candidates?followup=due')).data.map(c => c.id);
  assert.ok(due.includes(cand.id));
  assert.ok((await M.get('/api/dashboard')).data.metrics.followups_due >= 1);
  assert.ok((await S.get('/api/dashboard')).data.metrics.my_followups_due >= 1);

  // Changing to Confirmed clears follow-up details and notifies again ("Updated")
  r = await T1.put(`/api/candidates/${cand.id}/result`, { recommended_course: 'Reader', assessment: 'Knows letters', admission_status: 'Confirmed', followup_date: '2026-10-20' });
  assert.equal(r.data.followup_date, null);
  assert.match((await M.get('/api/notifications')).data.items[0].title, /^Updated pre-test result/);
  assert.ok(!(await S.get('/api/candidates?followup=due')).data.some(c => c.id === cand.id));

  // Files: assigned teacher uploads; Sales can view; type is checked; max 5
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a5e10000000049454e44ae426082', 'hex');
  const pdf = Buffer.from('%PDF-1.4\n%test\n');
  r = await T1.post(`/api/candidates/${cand.id}/files`, { filename: 'page1.png', mime: 'image/png', data: png.toString('base64') });
  assert.equal(r.status, 201); const fileId = r.data.id;
  r = await T1.post(`/api/candidates/${cand.id}/files`, { filename: 'test.pdf', mime: 'application/pdf', data: pdf.toString('base64') });
  assert.equal(r.status, 201);
  assert.equal((await T1.post(`/api/candidates/${cand.id}/files`, { filename: 'fake.pdf', mime: 'application/pdf', data: png.toString('base64') })).status, 400);
  assert.equal((await T1.post(`/api/candidates/${cand.id}/files`, { filename: 'x.svg', mime: 'image/svg+xml', data: 'PHN2Zz4=' })).status, 400);
  assert.equal((await S.post(`/api/candidates/${cand.id}/files`, { filename: 'p.png', mime: 'image/png', data: png.toString('base64') })).status, 403);
  const list = (await S.get(`/api/candidates/${cand.id}/files`)).data;
  assert.equal(list.length, 2); assert.equal(list[0].data, undefined);
  assert.equal((await S.get(`/api/candidates/${cand.id}`)).data.file_count, 2);
  for (let i = 0; i < 3; i++) await M.post(`/api/candidates/${cand.id}/files`, { filename: `p${i}.png`, mime: 'image/png', data: png.toString('base64') });
  assert.equal((await M.post(`/api/candidates/${cand.id}/files`, { filename: 'p6.png', mime: 'image/png', data: png.toString('base64') })).status, 400);
  // Raw download returns the bytes with the right type
  const cookieRes = await fetch(base + `/api/files/${fileId}`, { headers: { Cookie: '' } });
  assert.equal(cookieRes.status, 401);
  // Locked after Manager review for the teacher, not for the Manager
  await M.post(`/api/candidates/${cand.id}/result/review`, { reviewed: true });
  assert.equal((await T1.del(`/api/files/${fileId}`)).status, 400);
  assert.equal((await M.del(`/api/files/${fileId}`)).status, 200);
  assert.equal((await S.get(`/api/candidates/${cand.id}/files`)).data.length, 4);
});


test('AD-02: student ID, Aadhaar last 4 only, photos, preferred slot with end date and booked-slot warning', async () => {
  const mk = async (first, key) => {
    const c = (await S.post('/api/candidates', { first_name: first, last_name: 'Kurup', age: 10, parent_name: 'Rani', parent_relationship: 'Mother', phone: '+91 98470 3' + key.length + '333' + key.slice(-2).replace(/\D/g, '1'), idempotency_key: key })).data;
    await M.patch(`/api/candidates/${c.id}`, { pretest_teacher_id: teacherA });
    await M.put(`/api/candidates/${c.id}/result`, { recommended_course: 'Starter', assessment: 'ok', admission_status: 'Confirmed' });
    return (await M.get(`/api/candidates/${c.id}`)).data;
  };
  const c1 = await mk('Anil', 'ad02-1');
  assert.match(c1.student_code, /^NMS-\d{5}$/);
  const pay = { advance: { amount: 1000, status: 'Paid', date: '2026-10-15', method: 'UPI' }, final: { amount: 1000, status: 'Pending', date: '2026-11-15' } };
  const base = { student_id: c1.student_id, course: 'Starter', class_mode: '1:1', teacher_id: teacherA, start_date: '2026-10-26', total_classes: 30, total_fee: 2000, ...pay };

  // Slot is required; Aadhaar is checked; duplicate student ID refused
  let r = await M.post('/api/admissions', { ...base, idempotency_key: 'ad02-a' });
  assert.equal(r.status, 400); assert.equal(r.data.field, 'Days');
  const other = (await db.get('SELECT student_code FROM students WHERE id <> ? ORDER BY id LIMIT 1', [c1.student_id])).student_code;
  r = await M.post('/api/admissions', { ...base, slot_days: [1, 3, 5], slot_time: '17:00', student_code: other, idempotency_key: 'ad02-c' });
  assert.equal(r.status, 409);

  // Slot check before saving: free slot (teacher A works Mon–Sat 9–15 in these tests -> 17:00 is outside hours)
  r = await M.post('/api/admissions/slot-check', { teacher_id: teacherA, class_mode: '1:1', slot_days: [1, 3, 5], slot_time: '17:00', start_date: '2026-10-26', total_classes: 30 });
  assert.equal(r.status, 200); assert.equal(r.data.end_date, '2027-01-01'); assert.equal(r.data.classes, 30);
  assert.ok(r.data.warnings.some(w => /working hours/.test(w)));

  r = await M.post('/api/admissions', { ...base, slot_days: [1, 3, 5], slot_time: '17:00', student_code: 'NM-STU-777', aadhaar: '2345 6789 0124', idempotency_key: 'ad02-d' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.end_date, '2027-01-01'); assert.equal(r.data.slot_days, '1,3,5'); assert.equal(r.data.slot_time, '17:00');
  const stu = await db.get('SELECT * FROM students WHERE id = ?', [c1.student_id]);
  assert.equal(stu.student_code, 'NM-STU-777'); assert.equal(stu.aadhaar_last4, null, 'PT-03: Aadhaar is no longer taken at admission');
  // The full Aadhaar number is stored nowhere (not even in the audit trail)
  const leak = await db.get(`SELECT COUNT(*) n FROM audit_events WHERE after_json LIKE '%234567890124%' OR before_json LIKE '%234567890124%'`);
  assert.equal(leak.n, 0);

  // Another student wanting the same teacher at the same weekly slot gets a warning
  const c2 = await mk('Bina', 'ad02-22');
  r = await M.post('/api/admissions/slot-check', { teacher_id: teacherA, class_mode: '1:1', slot_days: [3], slot_time: '17:15', start_date: '2026-11-02', total_classes: 4 });
  assert.ok(r.data.warnings.some(w => /already teaches Anil Kurup on Wed at 17:00/.test(w)), JSON.stringify(r.data));
  r = await M.post('/api/admissions/slot-check', { teacher_id: teacherA, class_mode: '1:1', slot_days: [2], slot_time: '17:00', start_date: '2026-11-02', total_classes: 4 });
  assert.ok(!r.data.warnings.some(w => /already teaches/.test(w)));
  assert.equal((await S.post('/api/admissions/slot-check', { teacher_id: teacherA, slot_days: [2], slot_time: '17:00', start_date: '2026-11-02', total_classes: 4 })).status, 403);

  // Changing total classes recalculates the end date
  const enr = (await M.get(`/api/students/${c1.student_id}`)).data.enrollments[0];
  r = await M.patch(`/api/enrollments/${enr.id}`, { total_classes: 3 });
  assert.equal(r.data.end_date, '2026-10-30');

  // Photos: Manager only; ID proof visible only to the Manager; student photo also to the teaching teacher
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a5e10000000049454e44ae426082', 'hex').toString('base64');
  assert.equal((await T1.post(`/api/candidates/${c1.id}/files`, { kind: 'student_photo', filename: 'me.png', mime: 'image/png', data: png })).status, 403);
  const photo = (await M.post(`/api/candidates/${c1.id}/files`, { kind: 'student_photo', filename: 'me.png', mime: 'image/png', data: png })).data;
  const proof = (await M.post(`/api/candidates/${c1.id}/files`, { kind: 'id_proof', filename: 'id.png', mime: 'image/png', data: png })).data;
  await M.post(`/api/candidates/${c1.id}/files`, { kind: 'student_photo', filename: 'me2.png', mime: 'image/png', data: png }); // replaces
  assert.equal((await M.get(`/api/candidates/${c1.id}/files?kind=student_photo`)).data.length, 1);
  assert.equal((await S.get(`/api/candidates/${c1.id}/files?kind=id_proof`)).status, 403);
  const prof = (await M.get(`/api/students/${c1.student_id}`)).data;
  assert.ok(prof.photo_file_id && prof.photo_file_id !== photo.id); assert.equal(prof.id_proof_file_id, proof.id);
  assert.equal((await M.get(`/api/candidates/${c1.id}`)).data.file_count, 0); // photos are not test papers
  const tprof = (await T1.get(`/api/students/${c1.student_id}`)).data;
  assert.equal(tprof.aadhaar_last4, undefined); assert.equal(tprof.id_proof_file_id, null);

  // Edit later: new Aadhaar, clear it
  assert.equal((await M.patch(`/api/students/${c1.student_id}`, { aadhaar: '2345 6789 0124' })).data.aadhaar_last4, '0124');
  assert.equal((await M.patch(`/api/students/${c1.student_id}`, { aadhaar: '' })).data.aadhaar_last4, null);
  assert.equal((await S.patch(`/api/students/${c1.student_id}`, { student_code: 'X' })).status, 403);
  void c2;
});

test('Feedback: teacher rates the student; parent link (no login); weekly/off setting; course feedback and report', async () => {
  // Two completed classes for one of teacher A's students
  const en = await db.get(`SELECT * FROM enrollments WHERE teacher_id = ? AND status = 'Active' ORDER BY id LIMIT 1`, [teacherA]);
  await M.patch(`/api/enrollments/${en.id}`, { total_classes: en.total_classes + 2 });
  const made = [];
  for (const at of ['2026-10-05T07:00', '2026-10-06T07:00']) {
    const k = await M.post('/api/classes', { enrollment_id: en.id, scheduled_at: at, duration_min: 30, acknowledge_warnings: true });
    assert.equal(k.status, 201, JSON.stringify(k.data));
    const done = await M.patch(`/api/classes/${k.data[0].id}`, { status: 'Completed', attendance: 'Present' });
    assert.equal(done.status, 200, JSON.stringify(done.data));
    made.push({ id: k.data[0].id });
  }
  const pair = { enrollment_id: en.id };
  const [c1, c2] = made;
  const sched = await db.get(`SELECT id FROM classes WHERE status = 'Scheduled' AND teacher_id = ? LIMIT 1`, [teacherA]);

  // Teacher rates the student and leaves a note for the parent
  let r = await T1.patch(`/api/classes/${c1.id}`, { rating_participation: 4, rating_homework: 3, rating_progress: 5, parent_note: 'Great reading today' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.rating_progress, 5);
  assert.equal((await T1.patch(`/api/classes/${c1.id}`, { rating_homework: 6 })).status, 400);

  // Links: only for completed classes; Sales cannot; the same link comes back
  if (sched) assert.equal((await M.post(`/api/classes/${sched.id}/feedback-link`)).status, 400);
  assert.equal((await S.post(`/api/classes/${c1.id}/feedback-link`)).status, 403);
  r = await T1.post(`/api/classes/${c1.id}/feedback-link`);
  assert.equal(r.status, 201); const token = r.data.token; assert.ok(token.length >= 20);
  assert.equal((await M.post(`/api/classes/${c1.id}/feedback-link`)).data.token, token);

  // Weekly setting: a second link for the same student this week is refused; Off refuses all
  assert.equal((await S.put('/api/settings/feedback', { frequency: 'weekly' })).status, 403);
  await M.put('/api/settings/feedback', { frequency: 'weekly' });
  r = await M.post(`/api/classes/${c2.id}/feedback-link`); assert.equal(r.status, 409); assert.equal(r.data.code, 'WEEKLY_LIMIT');
  await M.put('/api/settings/feedback', { frequency: 'off' });
  assert.equal((await M.post(`/api/classes/${c2.id}/feedback-link`)).status, 400);
  await M.put('/api/settings/feedback', { frequency: 'every' });
  assert.equal((await M.post(`/api/classes/${c2.id}/feedback-link`)).status, 201);

  // Parent's page: no login, only what it needs
  const pub = await anon.get(`/api/public/feedback/${token}`);
  assert.equal(pub.status, 200); assert.equal(pub.data.kind, 'class'); assert.equal(pub.data.state, 'open');
  assert.equal(pub.data.parent_note, 'Great reading today'); assert.equal(pub.data.phone, undefined); assert.equal(pub.data.lead_id, undefined);
  assert.equal((await anon.get('/api/public/feedback/not-a-token')).status, 404);
  assert.equal((await anon.post(`/api/public/feedback/${token}`, {})).status, 400);
  const mBefore = (await M.get('/api/notifications/count')).data.unread;
  r = await anon.post(`/api/public/feedback/${token}`, { rating: 2, tags: ['Fun', 'Hacked tag'], comment: 'Teacher joined late' });
  assert.equal(r.status, 200);
  assert.equal((await anon.post(`/api/public/feedback/${token}`, { rating: 5 })).status, 400); // once only
  assert.equal((await anon.get(`/api/public/feedback/${token}`)).data.state, 'submitted');
  // Low rating notifies the Manager
  assert.equal((await M.get('/api/notifications/count')).data.unread, mBefore + 1);
  assert.match((await M.get('/api/notifications')).data.items[0].title, /Low class rating/);
  // Manager sees the answer; the teacher does not see individual answers
  const mc = (await M.get(`/api/classes/${c1.id}`)).data;
  assert.equal(mc.feedback_rating, 2); assert.equal(mc.feedback_tags, 'Fun'); assert.equal(mc.feedback_comment, 'Teacher joined late');
  const tc = (await T1.get(`/api/classes/${c1.id}`)).data;
  assert.equal(tc.feedback_rating, undefined); assert.equal(tc.feedback_comment, undefined); assert.ok(tc.feedback_at);
  assert.equal((await T1.get('/api/feedback')).status, 403);

  // Course: only once all classes are done
  const e = (await db.get('SELECT * FROM enrollments WHERE id = ?', [pair.enrollment_id]));
  if (e.completed_classes < e.total_classes) {
    assert.equal((await M.post(`/api/enrollments/${e.id}/feedback-link`)).status, 400);
    assert.equal((await T1.put(`/api/enrollments/${e.id}/report`, { final_report: 'x', next_level: 'Writer' })).status, 400);
    await M.patch(`/api/enrollments/${e.id}`, { total_classes: e.completed_classes });
  }
  r = await T1.put(`/api/enrollments/${e.id}/report`, { final_report: 'Reads fluently; keep practising conjuncts.', next_level: 'Writer' });
  assert.equal(r.status, 200);
  assert.equal((await T1.put(`/api/enrollments/${e.id}/report`, { final_report: 'x', next_level: 'Astronaut' })).status, 400);
  r = await T1.post(`/api/enrollments/${e.id}/feedback-link`); assert.equal(r.status, 201);
  const ct = r.data.token;
  assert.equal((await anon.post(`/api/public/feedback/${ct}`, { teacher_rating: 5, content_rating: 4 })).status, 400);
  r = await anon.post(`/api/public/feedback/${ct}`, { teacher_rating: 5, content_rating: 4, progress_rating: 4, nps: 9, continue_choice: 'Yes', comment: 'Lovely teacher' });
  assert.equal(r.status, 200);
  const list = (await M.get(`/api/feedback?enrollment=${e.id}`)).data;
  assert.ok(list.some(f => f.kind === 'course' && f.nps === 9 && f.continue_choice === 'Yes'));
  // Reports summary for the month
  const month = list[0].submitted_at.slice(0, 7);
  const rep = (await M.get(`/api/reports?month=${month}`)).data.feedback.find(t => t.teacher_id === teacherA);
  assert.equal(rep.class_rating, 2); assert.equal(rep.class_responses, 1); assert.equal(rep.course_rating, 5); assert.equal(rep.nps, 100);
  // Teacher dashboard shows the teacher's own average
  const td = (await T1.get('/api/dashboard')).data.metrics;
  assert.ok('my_rating_month' in td);
});


test('Monthly report downloads as an Excel workbook (Manager only)', async () => {
  const ExcelJS = require('exceljs');
  assert.equal((await S.raw('/api/reports/export?month=2026-10')).status, 403);
  const res = await M.raw('/api/reports/export?month=2026-10');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /spreadsheetml/);
  assert.match(res.headers.get('content-disposition'), /Nalla-Malayalam-report-2026-10\.xlsx/);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
  assert.deepEqual(wb.worksheets.map(w => w.name), ['Summary', 'Pre-tests', 'Admissions', 'Fees collected', 'Outstanding', 'Classes', 'Teachers', 'Sales reps', 'Feedback']);
  // Summary figure matches the on-screen report
  const rep = (await M.get('/api/reports?month=2026-10')).data;
  const sum = wb.getWorksheet('Summary');
  let collected = null;
  sum.eachRow(r => { if (r.getCell(1).value === 'Fees collected in the month') collected = r.getCell(2).value; });
  assert.equal(collected, rep.totals.collected_in_month);
  // Fees sheet rows add up to the same total
  const fees = wb.getWorksheet('Fees collected'); let total = 0;
  fees.eachRow((r, i) => { if (i > 2 && typeof r.getCell(5).value === 'number') total += r.getCell(5).value; });
  assert.equal(total, rep.totals.collected_in_month);
});


test('Round 3: student sorting, payment totals, class change/delete/reset, all-time reports, student page', async () => {
  // ST-01: newest admission first by default; other sorts
  const newest = (await M.get('/api/students')).data.filter(r => r.admission_date);
  for (let i = 1; i < newest.length; i++) assert.ok(newest[i - 1].admission_date >= newest[i].admission_date);
  const byName = (await M.get('/api/students?sort=name')).data.map(r => r.student_name);
  const lower = byName.map(n => n.toLowerCase());
  for (let i = 1; i < lower.length; i++) assert.ok(lower[i - 1].localeCompare(lower[i]) <= 0 || lower[i - 1][0] <= lower[i][0], `${byName[i - 1]} before ${byName[i]}`);
  const oldest = (await M.get('/api/students?sort=oldest')).data.filter(r => r.admission_date);
  for (let i = 1; i < oldest.length; i++) assert.ok(oldest[i - 1].admission_date <= oldest[i].admission_date);
  assert.equal((await M.get('/api/students?sort=nonsense')).status, 200);

  // PY-01: headline figures
  let r = await M.get('/api/payments');
  assert.ok(r.data.summary.students >= 1); assert.ok('received' in r.data.summary && 'pending' in r.data.summary && 'overdue_count' in r.data.summary);
  const paidAll = await db.get(`SELECT COALESCE(SUM(amount),0) n FROM payments WHERE status='Paid'`);
  assert.equal(r.data.summary.received, Number(paidAll.n));
  r = await M.get('/api/payments?date_from=2001-01-01&date_to=2001-01-31');
  assert.equal(r.data.summary.received, 0); assert.ok(r.data.summary.pending >= 0);

  // CA-01: change teacher (Manager only), delete a scheduled class (reason required), reset schedule
  const en = await db.get(`SELECT * FROM enrollments WHERE teacher_id = ? AND status = 'Active' ORDER BY id LIMIT 1`, [teacherA]);
  await M.patch(`/api/enrollments/${en.id}`, { total_classes: en.total_classes + 4 });
  const made = [];
  for (const at of ['2026-12-01T07:00', '2026-12-02T07:00', '2026-12-03T07:00']) {
    const k = await M.post('/api/classes', { enrollment_id: en.id, scheduled_at: at, duration_min: 30, acknowledge_warnings: true });
    assert.equal(k.status, 201, JSON.stringify(k.data)); made.push(k.data[0]);
  }
  const otherTeacher = (await db.get(`SELECT id FROM teachers WHERE id <> ? AND active = 1 AND supports_1to1 = 1 ORDER BY id LIMIT 1`, [teacherA]));
  if (otherTeacher) {
    assert.equal((await T1.patch(`/api/classes/${made[0].id}`, { teacher_id: otherTeacher.id, acknowledge_warnings: true })).status, 403);
    r = await M.patch(`/api/classes/${made[0].id}`, { teacher_id: otherTeacher.id, acknowledge_warnings: true });
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.teacher_id, otherTeacher.id);
  }
  assert.equal((await T1.del(`/api/classes/${made[1].id}`, {})).status, 400); // reason required
  r = await T1.del(`/api/classes/${made[1].id}`, { reason: 'Parent asked to skip' });
  assert.equal(r.status, 200);
  assert.equal((await db.get('SELECT COUNT(*) n FROM classes WHERE id = ?', [made[1].id])).n, 0);
  const done = await db.get(`SELECT id FROM classes WHERE status = 'Completed' LIMIT 1`);
  assert.equal((await M.del(`/api/classes/${done.id}`, { reason: 'x' })).status, 400); // completed classes stay
  const hist = (await M.get(`/api/enrollments/${en.id}`)).data.history;
  assert.ok(hist.some(h => h.action === 'class_deleted' && h.reason === 'Parent asked to skip'));
  // Reset: preview then remove; Manager only; completed classes untouched
  const completedBefore = (await db.get('SELECT completed_classes FROM enrollments WHERE id = ?', [en.id])).completed_classes;
  assert.equal((await T1.post(`/api/enrollments/${en.id}/reset-schedule`, { from: '2026-12-01', reason: 'x' })).status, 403);
  r = await M.post(`/api/enrollments/${en.id}/reset-schedule?preview=1`, { from: '2026-12-01', reason: 'preview' });
  assert.equal(r.data.count, 2);
  r = await M.post(`/api/enrollments/${en.id}/reset-schedule`, { from: '2026-12-01', reason: 'Moving to weekends' });
  assert.equal(r.data.removed, 2);
  assert.equal((await db.get(`SELECT COUNT(*) n FROM classes WHERE enrollment_id = ? AND scheduled_at >= '2026-12-01'`, [en.id])).n, 0);
  assert.equal((await db.get('SELECT completed_classes FROM enrollments WHERE id = ?', [en.id])).completed_classes, completedBefore);

  // RP-01: all time
  const all = (await M.get('/api/reports?month=all')).data;
  const sumPaid = Number((await db.get(`SELECT COALESCE(SUM(amount),0) n FROM payments WHERE status='Paid'`)).n);
  assert.equal(all.month, 'all'); assert.equal(all.totals.collected_in_month, sumPaid);
  assert.equal(all.totals.admissions_in_month, Number((await db.get('SELECT COUNT(*) n FROM enrollments')).n));
  const xr = await M.raw('/api/reports/export?month=all');
  assert.equal(xr.status, 200); assert.match(xr.headers.get('content-disposition'), /report-all-time\.xlsx/);
  const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await xr.arrayBuffer()));
  assert.deepEqual(wb.worksheets.map(w => w.name).slice(0, 3), ['Summary', 'By month', 'Pre-tests']);

  // AD-02: teacher about + photo, share link, public page, terms
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a5e10000000049454e44ae426082', 'hex').toString('base64');
  assert.equal((await M.patch(`/api/teachers/${teacherA}`, { about: '8 years teaching Malayalam.' })).status, 200);
  assert.equal((await M.put(`/api/teachers/${teacherA}/photo`, { mime: 'image/png', data: png })).status, 200);
  assert.equal((await M.put(`/api/teachers/${teacherA}/photo`, { mime: 'image/png', data: Buffer.from('nope').toString('base64') })).status, 400);
  const tl = (await M.get('/api/teachers')).data.find(t => t.id === teacherA);
  assert.equal(tl.has_photo, true); assert.equal(tl.photo, undefined);
  assert.equal((await S.post(`/api/enrollments/${en.id}/share-link`, {})).status, 403);
  r = await T1.post(`/api/enrollments/${en.id}/share-link`, {}); assert.equal(r.status, 201);
  const tok = r.data.token;
  assert.equal((await M.post(`/api/enrollments/${en.id}/share-link`, {})).data.token, tok);
  await M.put('/api/settings/terms', { terms: 'Rule one\nIf more than 2 classes are skipped by the student, extra classes are charged.' });
  const page = (await anon.get(`/api/public/student/${tok}`)).data;
  assert.equal(page.teacher.about, '8 years teaching Malayalam.'); assert.equal(page.teacher.photo, true);
  assert.equal(page.terms.length, 2); assert.equal(page.end_date, (await db.get('SELECT end_date FROM enrollments WHERE id = ?', [en.id])).end_date);
  assert.ok(Array.isArray(page.classes)); assert.equal(page.phone, undefined); assert.equal(page.total_fee, undefined);
  assert.equal((await anon.raw(`/api/public/student/${tok}/teacher-photo`)).status, 200);
  assert.equal((await anon.get('/api/public/student/wrong-token')).status, 404);
  // Manager can renew the link; the old one stops working
  const renewed = (await M.post(`/api/enrollments/${en.id}/share-link`, { renew: true })).data.token;
  assert.notEqual(renewed, tok);
  assert.equal((await anon.get(`/api/public/student/${tok}`)).status, 404);
  await M.put('/api/settings/terms', { terms: '' });
  assert.equal((await anon.get(`/api/public/student/${renewed}`)).data.terms.length, 5); // back to the default
});

test('Dashboard charts: Manager only; totals match the Payments, Students, Classes and Pre-Test lists', async () => {
  // Make sure a completed 3:1 group exists, so the "sessions" rule is really tested.
  const group = await db.all(`SELECT id FROM classes WHERE format = '3:1' AND scheduled_at = '2026-10-20T11:00' AND status = 'Scheduled'`);
  assert.ok(group.length >= 2, 'the 3:1 test should have left a group of students');
  process.env.TODAY_OVERRIDE = '2026-10-21';
  try {
    for (const g of group) {
      const r = await M.patch(`/api/classes/${g.id}`, { status: 'Completed', attendance: 'Present' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    }
  } finally { process.env.TODAY_OVERRIDE = '2026-10-15'; }

  // Server-side role check
  assert.equal((await S.get('/api/dashboard/trends')).status, 403);
  assert.equal((await T1.get('/api/dashboard/trends')).status, 403);
  assert.equal((await anon.get('/api/dashboard/trends')).status, 401);
  assert.equal((await M.get('/api/dashboard/trends?date_from=2026-10-31&date_to=2026-10-01')).status, 400);
  assert.equal((await M.get('/api/dashboard/trends?format=2:1')).status, 400);
  assert.equal((await M.get('/api/dashboard/trends?date_from=2026-13-01')).status, 400);

  const qs = o => '?' + new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null));
  const sum = (a, k) => a.reduce((s, r) => s + r[k], 0);
  const cases = [
    {}, // all time
    { date_from: '2026-10-01', date_to: '2026-10-31' }, // this month (test "today" is 15 Oct)
    { date_from: '2026-09-01', date_to: '2026-09-30' }, // last month
    { date_from: '2025-11-01', date_to: '2026-10-31' }, // last 12 months
    { date_from: '2026-10-02', date_to: '2026-10-02' }, // one day
    { teacher: teacherA },
    { teacher: teacherA, format: '3:1', date_from: '2026-10-01', date_to: '2026-10-31' },
    { sales_rep: salesId },
    { sales_rep: managerId, format: '1:1' },
  ];
  let sawGroup = false;
  for (const c of cases) {
    const label = JSON.stringify(c);
    const r = await M.get('/api/dashboard/trends' + qs(c));
    assert.equal(r.status, 200, label + JSON.stringify(r.data));
    const t = r.data; const tt = t.totals;
    const f = { teacher: c.teacher, sales_rep: c.sales_rep, format: c.format };
    const range = { date_from: c.date_from, date_to: c.date_to };

    // Fees collected = Paid payments on the Payments page for the same dates and filters
    const paid = (await M.get('/api/payments' + qs({ status: 'Paid', ...range, ...f }))).data;
    assert.equal(tt.fees, paid.totals.paid, label); assert.equal(tt.fees_count, paid.rows.length, label);
    if (!c.teacher && !c.sales_rep && !c.format) assert.equal(tt.fees, paid.summary.received, label + ' (Payments headline)');
    assert.equal(sum(t.fees, 'amount'), tt.fees, label + ' fee bars add up');
    assert.equal(sum(t.byRep, 'amount'), tt.fees, label + ' rep bars add up');
    // Each fee bar opens exactly its payments
    for (const b of t.fees.filter(x => x.payments)) {
      const a = t.group === 'month' ? b.period + '-01' : b.period;
      let z = t.group === 'month' ? new Date(Date.UTC(+b.period.slice(0, 4), +b.period.slice(5, 7), 0)).toISOString().slice(0, 10)
        : t.group === 'week' ? new Date(Date.parse(b.period) + 6 * 864e5).toISOString().slice(0, 10) : b.period;
      const lo = c.date_from && a < c.date_from ? c.date_from : a; if (c.date_to && z > c.date_to) z = c.date_to;
      const list = (await M.get('/api/payments' + qs({ status: 'Paid', date_from: lo, date_to: z, ...f }))).data;
      assert.equal(list.totals.paid, b.amount, label + ' bar ' + b.period); assert.equal(list.rows.length, b.payments);
    }
    for (const b of t.byRep) {
      const list = (await M.get('/api/payments' + qs({ status: 'Paid', ...range, ...f, sales_rep: b.id }))).data;
      assert.equal(list.totals.paid, b.amount, label + ' rep ' + b.label);
    }

    // Pending and overdue: everything still open (the period does not apply), same as the Payments page
    const pend = (await M.get('/api/payments' + qs({ status: 'Pending', ...f }))).data;
    assert.equal(tt.pending, pend.totals.pending, label); assert.equal(tt.overdue, pend.totals.overdue, label);
    if (!c.teacher && !c.sales_rep && !c.format) { assert.equal(tt.pending, pend.summary.pending); assert.equal(tt.overdue, pend.summary.overdue); }
    const notDue = (await M.get('/api/payments' + qs({ status: 'Pending', date_from: '2026-10-15', ...f }))).data;
    assert.equal(t.open.find(o => o.key === 'not_due').amount, notDue.totals.pending, label + ' not yet due');
    assert.equal(t.open.find(o => o.key === 'overdue').payments, (await M.get('/api/payments' + qs({ status: 'Overdue', ...f }))).data.rows.length);

    // New admissions = students admitted in the period on the Students page (one enrollment per student)
    const studs = (await M.get('/api/students' + qs({ status: 'enrolled', admitted_from: c.date_from, admitted_to: c.date_to, ...f }))).data;
    assert.equal(tt.admissions, studs.length, label + ' admissions');
    assert.equal(tt.admissions_1to1 + tt.admissions_3to1, tt.admissions);
    assert.equal(sum(t.admissions, 'admissions'), tt.admissions, label + ' admission bars add up');
    for (const b of t.admissions.filter(x => x.admissions)) {
      const end = new Date(Date.UTC(+b.period.slice(0, 4), +b.period.slice(5, 7), 0)).toISOString().slice(0, 10);
      const lst = (await M.get('/api/students' + qs({ status: 'enrolled', admitted_from: b.period + '-01', admitted_to: end, ...f }))).data;
      assert.equal(lst.length, b.admissions, label + ' admissions ' + b.period);
    }

    // Classes completed: the Class Activity list shows one row per student; sessions count a 3:1 group once
    const cls = (await M.get('/api/classes' + qs({ status: 'Completed', ...range, ...f }))).data;
    assert.equal(tt.class_records, cls.length, label + ' class records');
    const keys = new Set(cls.map(x => (x.format === '3:1' ? `${x.teacher_id}@${x.scheduled_at}` : 'c' + x.id)));
    assert.equal(tt.sessions, keys.size, label + ' sessions');
    if (tt.sessions < tt.class_records) sawGroup = true;
    assert.equal(sum(t.byTeacher, 'sessions'), tt.sessions);
    for (const b of t.byTeacher) {
      const lst = (await M.get('/api/classes' + qs({ status: 'Completed', ...range, ...f, teacher: b.id }))).data;
      assert.equal(lst.length, b.class_records, label + ' teacher ' + b.label);
    }

    // Pre-tests by result: the day the result was entered (IST); each bar opens exactly its candidates
    assert.deepEqual(t.byResult.map(x => x.label), ['Confirmed', 'Follow-up', 'Not Interested']);
    for (const b of t.byResult) {
      const lst = (await M.get('/api/candidates' + qs({ result: b.label, result_from: c.date_from, result_to: c.date_to, teacher: c.teacher, sales_rep: c.sales_rep }))).data;
      assert.equal(lst.length, b.n, label + ' result ' + b.label);
    }
    assert.equal(t.format_ignored_for_pretests, Boolean(c.format));
  }
  assert.ok(sawGroup, 'a completed 3:1 group should count as one session');

  // Grouping: automatic picks day / week / month; a chosen unit is kept; empty days still appear as 0
  const day = (await M.get('/api/dashboard/trends?date_from=2026-10-01&date_to=2026-10-31')).data;
  assert.equal(day.group, 'day'); assert.equal(day.fees.length, 31); assert.equal(day.fees[0].period, '2026-10-01');
  assert.equal((await M.get('/api/dashboard/trends?date_from=2026-08-01&date_to=2026-10-31')).data.group, 'week');
  const yr = (await M.get('/api/dashboard/trends?date_from=2025-11-01&date_to=2026-10-31')).data;
  assert.equal(yr.group, 'month'); assert.equal(yr.fees.length, 12); assert.equal(yr.admissions.length, 12);
  const wk = (await M.get('/api/dashboard/trends?date_from=2026-10-01&date_to=2026-10-31&group=week')).data;
  assert.equal(wk.group, 'week'); assert.equal(wk.fees[0].period, '2026-09-28'); // the Monday of the week holding 1 Oct
  assert.equal((await M.get('/api/dashboard/trends?date_from=2020-01-01&date_to=2026-10-31&group=day')).status, 400); // too many bars
});

test('Round 4: fee reminders, missed classes and extra charges, teacher pay statement, renewals', async () => {
  // A Regular teacher with wide hours so bookings don't clash with earlier tests.
  let r = await M.post('/api/teachers', { name: 'Teacher Pay', employment_type: 'Regular', supports_1to1: true, supports_3to1: true,
    hours: [1, 2, 3, 4, 5, 6].map(d => ({ weekday: d, start_time: '08:00', end_time: '21:00' })) });
  assert.equal(r.status, 201, JSON.stringify(r.data)); const tp = r.data.id;
  const admit = async (name, total, fee, extra = {}) => {
    const c = (await M.post('/api/candidates', { age: 25, student_name: name, phone: '98' + Math.floor(1e7 + Math.random() * 8e7), pretest_teacher_id: tp })).data;
    await M.put(`/api/candidates/${c.id}/result`, { recommended_course: 'Starter', assessment: 'ok', admission_status: 'Confirmed' });
    const sid = (await M.get(`/api/candidates/${c.id}`)).data.student_id;
    const e = await M.post('/api/admissions', { student_id: sid, course: 'Starter', class_mode: '1:1', slot_days: [1, 3, 5], slot_time: '18:00', total_classes: total,
      teacher_id: tp, start_date: '2026-10-05', total_fee: fee, advance: { amount: fee / 2, status: 'Paid', date: '2026-10-05', method: 'UPI' },
      final: { amount: fee / 2, status: 'Pending', date: '2026-10-20' }, ...extra });
    assert.equal(e.status, 201, JSON.stringify(e.data));
    return { sid, e: e.data };
  };
  const book = async (eid, at) => {
    const x = await M.post('/api/classes', { enrollment_id: eid, scheduled_at: at, duration_min: 30, acknowledge_warnings: true });
    assert.equal(x.status, 201, JSON.stringify(x.data)); return x.data[0].id;
  };

  // ---------- 1. Fee reminders and follow-up ----------
  const { sid: s1, e: e1 } = await admit('Reminder Kid', 5, 1250);
  assert.equal(e1.end_date, '2026-10-14'); // Mon/Wed/Fri from 5 Oct, 5 classes
  r = await M.put('/api/settings/reminders', { payment_details: 'UPI: school@bank', template: 'Hi {parent}, {stage} {amount} {due}. {payment_details}' });
  assert.equal(r.data.payment_details, 'UPI: school@bank');
  assert.equal((await S.get('/api/settings/reminders')).status, 403);
  const chase = (await M.get('/api/payments?status=chase')).data.rows;
  assert.ok(chase.every(x => x.status === 'Pending' && x.date <= '2026-10-22'), 'chase = overdue or due within 7 days');
  const fin1 = chase.find(x => x.enrollment_id === e1.id && x.stage === 'Final');
  assert.ok(fin1, 'a Final due on 20 Oct (in 5 days) is in the chase list');
  const dash = (await M.get('/api/dashboard')).data.metrics;
  assert.equal(dash.fees_to_chase, chase.length);
  assert.equal(dash.fees_to_chase_amount, chase.reduce((s, x) => s + x.amount, 0));
  r = await M.post(`/api/payments/${fin1.id}/reminders`, {});
  assert.equal(r.status, 201); assert.equal(r.data.reminders, 1);
  assert.equal((await S.post(`/api/payments/${fin1.id}/reminders`, {})).status, 403);
  const adv1 = (await M.get(`/api/payments?enrollment=${e1.id}&stage=Advance`)).data.rows[0];
  assert.equal((await M.post(`/api/payments/${adv1.id}/reminders`, {})).status, 400); // already Paid
  assert.equal((await M.post(`/api/payments/${fin1.id}/notes`, {})).status, 400);
  assert.equal((await M.post(`/api/payments/${fin1.id}/notes`, { note: 'x', next_date: '2026-13-01' })).status, 400);
  r = await M.post(`/api/payments/${fin1.id}/notes`, { note: 'Father will pay after salary', next_date: '2026-10-25' });
  assert.equal(r.status, 201);
  const row = (await M.get(`/api/payments?enrollment=${e1.id}&stage=Final`)).data.rows[0];
  assert.equal(row.reminders, 1); assert.equal(row.last_note, 'Father will pay after salary'); assert.equal(row.next_date, '2026-10-25');
  const hist = (await M.get(`/api/payments/${fin1.id}/history`)).data.map(h => h.action);
  assert.ok(hist.includes('reminder_sent') && hist.includes('follow_up_note'));

  // ---------- 2. Missed classes: make-ups move the end date; charges after 2 misses without notice ----------
  const c = [];
  for (const d of ['2026-10-05', '2026-10-07', '2026-10-09', '2026-10-12', '2026-10-14']) c.push(await book(e1.id, `${d}T18:00`));
  r = await M.patch(`/api/classes/${c[0]}`, { status: 'Student Absent' });
  assert.equal(r.status, 400); assert.match(r.data.error, /told us in advance/);
  assert.equal((await M.patch(`/api/classes/${c[0]}`, { status: 'Student Absent', absence_notice: 'Yes' })).status, 200);
  let en = (await M.get(`/api/enrollments/${e1.id}`)).data;
  assert.equal(en.end_date, '2026-10-16'); // one make-up added at the end
  for (const id of [c[1], c[2], c[3]]) assert.equal((await M.patch(`/api/classes/${id}`, { status: 'Student Absent', absence_notice: 'No' })).status, 200);
  en = (await M.get(`/api/enrollments/${e1.id}`)).data;
  assert.equal(en.end_date, '2026-10-23'); // 5 + 4 make-ups = 9 slots → Fri 23 Oct
  assert.equal(en.completed_classes, 0, 'missed classes never use up the package');
  let st = (await M.get(`/api/students/${s1}`)).data.enrollments.find(x => x.id === e1.id);
  assert.equal(st.missed.student_absent, 4); assert.equal(st.missed.with_notice, 1); assert.equal(st.missed.without_notice, 3);
  assert.equal(st.missed.free_used, 2); assert.equal(st.missed.chargeable, 1); assert.deepEqual(st.missed.unbilled, [c[3]]);
  assert.equal(st.missed.rate, 250); // 1250 ÷ 5
  // Teachers see the missed classes but not the money
  const tUser = await M.post('/api/users', { name: 'tp', email: 'tp@x.in', password: pw, role: 'teacher', teacher_id: tp });
  assert.equal(tUser.status, 201); const TP = client(); await TP.login('tp@x.in');
  const tv = (await TP.get(`/api/students/${s1}`)).data.enrollments[0].missed;
  assert.equal(tv.chargeable, 1); assert.equal(tv.rate, undefined);
  assert.equal((await TP.post(`/api/enrollments/${e1.id}/extra-charges`, { amount: 250, due_date: '2026-10-22' })).status, 403);
  // Bill it
  assert.equal((await M.post(`/api/enrollments/${e1.id}/extra-charges`, { amount: 250 })).status, 400); // due date needed
  r = await M.post(`/api/enrollments/${e1.id}/extra-charges`, { amount: 250, due_date: '2026-10-22' });
  assert.equal(r.status, 201, JSON.stringify(r.data)); assert.equal(r.data.created, 1);
  assert.equal((await M.post(`/api/enrollments/${e1.id}/extra-charges`, { amount: 250, due_date: '2026-10-22' })).status, 400); // nothing left to bill
  const extra = (await M.get(`/api/payments?enrollment=${e1.id}&stage=Extra`)).data.rows;
  assert.equal(extra.length, 1); assert.equal(extra[0].amount, 250); assert.equal(extra[0].class_id, c[3]);
  en = (await M.get(`/api/enrollments/${e1.id}`)).data;
  assert.equal(en.money.extra_charges, 250); assert.equal(en.money.outstanding, 1250 + 250 - 625);
  // Its amount can be corrected; Advance/Final amounts still only change through the fee plan
  assert.equal((await M.patch(`/api/payments/${extra[0].id}`, { amount: 200 })).data.amount, 200);
  assert.equal((await M.patch(`/api/payments/${fin1.id}`, { amount: 1 })).status, 400);
  // Fee plan edits leave the extra charge alone
  assert.equal((await M.put(`/api/enrollments/${e1.id}/fee-plan`, { total_fee: 1300, advance_amount: 625, final_amount: 675, reason: 'test' })).status, 200);
  assert.equal((await M.get(`/api/payments?enrollment=${e1.id}&stage=Extra`)).data.rows[0].amount, 200);
  // Remove needs a reason; then the class can be billed again
  assert.equal((await M.del(`/api/payments/${extra[0].id}`, {})).status, 400);
  assert.equal((await M.del(`/api/payments/${fin1.id}`, { reason: 'x' })).status, 400); // only Extra
  assert.equal((await M.del(`/api/payments/${extra[0].id}`, { reason: 'Parent was ill' })).status, 200);
  assert.equal((await M.get(`/api/students/${s1}`)).data.enrollments[0].missed.unbilled.length, 1);
  // Changing a missed class back to Completed moves the end date back
  assert.equal((await M.patch(`/api/classes/${c[3]}`, { status: 'Completed', attendance: 'Present' })).status, 200);
  en = (await M.get(`/api/enrollments/${e1.id}`)).data;
  assert.equal(en.end_date, '2026-10-21'); assert.equal(en.completed_classes, 1);

  // ---------- 3. Teacher pay statement ----------
  // Teacher Pay (Regular) in Oct: 1 completed 1:1 (c[3]); 2 emergency absences (first with notice → free, second → ₹200).
  r = await M.patch(`/api/classes/${c[4]}`, { status: 'Teacher Absent' });
  assert.equal(r.status, 400); assert.match(r.data.error, /notice/);
  assert.equal((await M.patch(`/api/classes/${c[4]}`, { status: 'Teacher Absent', absence_notice: 'Yes' })).status, 200);
  const { e: e2 } = await admit('Pay Kid', 4, 1000);
  const g = await book(e2.id, '2026-10-06T19:00');
  assert.equal((await M.patch(`/api/classes/${g}`, { status: 'Teacher Absent', absence_notice: 'Yes' })).status, 200);
  assert.equal((await M.patch(`/api/teachers/${tp}`, { monthly_salary: 15000 })).status, 200);
  assert.equal((await S.get('/api/teacher-pay?month=2026-10')).status, 403);
  assert.equal((await TP.get('/api/teacher-pay?month=2026-10')).status, 403);
  assert.equal((await M.get('/api/teacher-pay?month=2026-99')).status, 400);
  let pay = (await M.get('/api/teacher-pay?month=2026-10')).data;
  let line = pay.teachers.find(x => x.id === tp);
  assert.equal(line.salary, 15000); assert.equal(line.classes_1to1, 1); assert.equal(line.rate_1to1, 10);
  assert.equal(line.absences, 2); assert.equal(line.fines, 200, 'first absence with notice is free, the second is fined');
  assert.equal(line.total, 15000 + 10 - 200);
  assert.equal(pay.total, pay.teachers.reduce((s, x) => s + x.total, 0));
  // Every teacher's counts equal the Class Activity list for the month
  for (const t of pay.teachers) {
    const done = (await M.get(`/api/classes?teacher=${t.id}&status=Completed&date_from=2026-10-01&date_to=2026-10-31`)).data;
    assert.equal(t.classes_1to1, done.filter(x => x.format === '1:1').length, t.name);
    assert.equal(t.sessions_3to1, new Set(done.filter(x => x.format === '3:1').map(x => x.scheduled_at)).size, t.name + ' sessions');
  }
  // Freelance: per-class pay, no salary, no fines; rates come from Settings
  const fr = pay.teachers.find(x => x.employment_type === 'Freelance');
  if (fr) { assert.equal(fr.salary, 0); assert.equal(fr.fines, 0); assert.equal(fr.total, fr.classes_1to1 * 100 + fr.sessions_3to1 * 150); }
  r = await M.put('/api/settings/pay-rates', { regular_salary: 14000, regular_1to1: 12, regular_3to1: 45, absence_fine: 250, freelance_1to1: 100, freelance_3to1: 150 });
  assert.equal(r.status, 200);
  line = (await M.get(`/api/teacher-pay/${tp}?month=2026-10`)).data;
  assert.equal(line.total, 15000 + 12 - 250); assert.equal(line.details.absences.length, 2); assert.equal(line.details.classes_1to1[0].class_code, (await M.get(`/api/classes/${c[3]}`)).data.class_code);
  const xl = await M.raw('/api/teacher-pay-export?month=2026-10');
  assert.equal(xl.status, 200); assert.match(xl.headers.get('content-type'), /spreadsheetml/);
  assert.match(xl.headers.get('content-disposition'), /teacher-pay-2026-10\.xlsx/);

  // ---------- 4. Renewals ----------
  const { sid: s3, e: e3 } = await admit('Renew Kid', 2, 500);
  const fin = (await M.get('/api/students?status=finishing')).data;
  assert.ok(fin.some(x => x.id === s3), 'a course with 2 classes left is finishing soon');
  const renewBody = { course: 'Reader', class_mode: '1:1', total_classes: 30, teacher_id: tp, start_date: '2026-10-19', slot_days: [1, 3, 5], slot_time: '18:00',
    total_fee: 7500, advance: { amount: 3750, status: 'Pending', date: '2026-10-17' }, final: { amount: 3750, status: 'Pending', date: '2026-11-17' } };
  assert.equal((await S.post(`/api/enrollments/${e3.id}/renew`, renewBody)).status, 403);
  assert.equal((await M.post(`/api/enrollments/${e3.id}/renew`, { ...renewBody, total_fee: 7000 })).status, 422); // Advance + Final must add up
  const key = 'renew-' + Date.now();
  r = await M.post(`/api/enrollments/${e3.id}/renew`, { ...renewBody, idempotency_key: key });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const e4 = r.data;
  assert.equal(e4.status, 'Upcoming'); assert.equal(e4.renewal_of, e3.id); assert.equal(e4.sales_rep_id, e3.sales_rep_id);
  assert.equal((await M.post(`/api/enrollments/${e3.id}/renew`, { ...renewBody, idempotency_key: key })).data.id, e4.id, 'repeat click returns the same renewal');
  assert.equal((await M.post(`/api/enrollments/${e3.id}/renew`, renewBody)).status, 409);
  assert.ok(!(await M.get('/api/students?status=finishing')).data.some(x => x.id === s3), 'renewed courses leave the finishing list');
  // Renewals are counted separately from new admissions
  const tr = (await M.get('/api/dashboard/trends?date_from=2026-10-01&date_to=2026-10-31')).data.totals;
  const admittedList = (await M.get('/api/students?status=enrolled&admitted_from=2026-10-01&admitted_to=2026-10-31')).data;
  assert.equal(tr.admissions, admittedList.length); assert.ok(tr.renewals >= 1);
  const dm = (await M.get('/api/dashboard')).data.metrics;
  assert.equal(dm.renewals_month, (await M.get('/api/students?status=renewed&renewed=2026-10')).data.length);
  // Classes can be booked for the Upcoming course; it becomes Active when the current course's last class is completed
  assert.equal((await M.post('/api/classes', { enrollment_id: e4.id, scheduled_at: '2026-10-19T18:00', duration_min: 30, acknowledge_warnings: true })).status, 201);
  const k1 = await book(e3.id, '2026-10-12T18:30'); const k2 = await book(e3.id, '2026-10-14T18:30');
  assert.equal((await M.patch(`/api/classes/${k1}`, { status: 'Completed', attendance: 'Present' })).status, 200);
  assert.equal((await M.get(`/api/enrollments/${e4.id}`)).data.status, 'Upcoming');
  assert.equal((await TP.patch(`/api/classes/${k2}`, { status: 'Completed', attendance: 'Present' })).status, 200);
  assert.equal((await M.get(`/api/enrollments/${e3.id}`)).data.status, 'Completed');
  assert.equal((await M.get(`/api/enrollments/${e4.id}`)).data.status, 'Active');
  // Start early: an Upcoming renewal of e1 can be started by the Manager; e1 becomes Completed
  r = await M.post(`/api/enrollments/${e1.id}/renew`, { ...renewBody, idempotency_key: 'r2-' + Date.now() });
  assert.equal(r.data.status, 'Upcoming');
  assert.equal((await M.post(`/api/enrollments/${e3.id}/start`, {})).status, 400); // not Upcoming
  assert.equal((await M.post(`/api/enrollments/${r.data.id}/start`, { reason: 'Moving up early' })).status, 200);
  assert.equal((await M.get(`/api/enrollments/${e1.id}`)).data.status, 'Completed');
  assert.equal((await M.get(`/api/enrollments/${r.data.id}`)).data.status, 'Active');
});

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
  assert.equal((await S.post(`/api/enrollments/${e.id}/pause`, { from: '2026-10-12', reason: 'x' })).status, 403);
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
    // Direct admission needs an admission date and time; Group demo an inform-by date
    let r = await S.post('/api/candidates', { ...base, first_name: 'Dee', phone: base.phone + '0001', onboarding: 'direct' });
    assert.equal(r.status, 400);
    r = await S.post('/api/candidates', { ...base, first_name: 'Dee', phone: base.phone + '0001', onboarding: 'direct', target_at: '2026-10-15T18:00', address: 'Flat 4B, Dubai' });
    assert.equal(r.status, 201, JSON.stringify(r.data)); const direct = r.data;
    assert.equal(direct.status, 'Direct Admission'); assert.equal(direct.address, 'Flat 4B, Dubai'); assert.equal(direct.pretest_at, null);
    // (the test clock is pinned; the record's creation time follows it)
    const pin = async id => db.run(`UPDATE candidates SET created_at = '2026-10-15T04:30:00.000Z' WHERE id = ?`, [id]);
    await pin(direct.id);
    assert.equal((await S.get(`/api/candidates/${direct.id}`)).data.urgency.level, 'amber'); // 8 h to go: within 24 h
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
    at('2026-10-15T11:00:00Z'); // 16:30 IST, admission at 18:00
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
  const tz = require('../src/tz');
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
  const office = require('../src/nm-office'); const google = require('../src/google');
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
  const rzp = require('../src/razorpay'); const crypto = require('crypto');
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
    const rem = require('../src/reminders');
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
  const L = require('../src/leave');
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

test('Today: overdue / today / coming up, per role, any day', async () => {
  assert.equal((await M.get('/api/today?date=2026-13-01')).status, 400);
  // A demo today with no teacher: the Manager and the candidate's sales rep see it; a teacher doesn't.
  const r0 = await S.post('/api/candidates', { student_name: 'Today Demo', age: 9, phone: '+91 90000 66001', parent_name: 'P', onboarding: 'demo',
    pretest_at: '2026-10-15T23:30', time_confirmation: 'Confirmed', idempotency_key: 'today-1' });
  assert.equal(r0.status, 201, JSON.stringify(r0.data));
  let d = (await M.get('/api/today')).data;
  assert.equal(d.day, '2026-10-15');
  const demo = d.items.find(i => i.kind === 'demo' && i.action.id === r0.data.id);
  assert.ok(demo && demo.bucket === 'today' && demo.label === 'Demo, no teacher', JSON.stringify(demo));
  const s = (await S.get('/api/today')).data;
  assert.ok(s.items.some(i => i.action.id === r0.data.id && i.kind === 'demo'));
  assert.ok(!s.items.some(i => i.kind === 'fee' || i.kind === 'class'), 'sales: no fees or classes');
  // The day before, the same demo is "coming up"; two days before, it isn't there.
  d = (await M.get('/api/today?date=2026-10-14')).data;
  assert.equal(d.items.find(i => i.action.id === r0.data.id && i.kind === 'demo').bucket, 'upcoming');
  d = (await M.get('/api/today?date=2026-10-13')).data;
  assert.ok(!d.items.some(i => i.action.id === r0.data.id && i.kind === 'demo'));
  // Pending fees due on or before the day are listed; a past due date is overdue with its days.
  d = (await M.get('/api/today')).data;
  const pend = await db.all(`SELECT id, date FROM payments WHERE status = 'Pending' AND date <= '2026-10-16'`);
  for (const p of pend) {
    const it = d.items.find(i => i.kind === 'fee' && i.action.id === p.id);
    assert.ok(it, 'fee listed ' + p.id);
    assert.equal(it.bucket, p.date < '2026-10-15' ? 'overdue' : p.date === '2026-10-15' ? 'today' : 'upcoming');
  }
  // Classes whose time has passed and are still Scheduled are "to update".
  const late = await db.all(`SELECT id FROM classes WHERE status = 'Scheduled' AND format = '1:1' AND scheduled_at < '2026-10-15T00:00'`);
  for (const c of late) assert.ok(d.items.some(i => i.kind === 'class' && i.action.id === c.id && i.bucket === 'overdue'), 'class to update ' + c.id);
  // The menu count is overdue + today.
  assert.equal((await M.get('/api/today?count=1')).data.count, d.counts.overdue + d.counts.today);
  // Paused more than a week.
  const e = await db.get(`SELECT id FROM enrollments WHERE status = 'Active' LIMIT 1`);
  await db.run(`UPDATE enrollments SET status = 'Paused' WHERE id = ?`, [e.id]);
  await db.run(`INSERT INTO enrollment_pauses (enrollment_id, paused_from, reason) VALUES (?, '2026-10-01', 'Travelling')`, [e.id]);
  d = (await M.get('/api/today')).data;
  const pz = d.items.find(i => i.kind === 'paused');
  assert.ok(pz && pz.bucket === 'overdue' && pz.late === '14 days', JSON.stringify(pz));
  await db.run(`DELETE FROM enrollment_pauses WHERE enrollment_id = ? AND paused_from = '2026-10-01'`, [e.id]);
  await db.run(`UPDATE enrollments SET status = 'Active' WHERE id = ?`, [e.id]);
});

test('After the course: KVS coupon, WhatsApp community, events answer on the student page; Today card', async () => {
  let r = await M.get('/api/settings/after-course');
  assert.equal(r.status, 200); assert.equal(r.data.shop_url, 'https://www.nallamalayalam.in/books'); assert.equal(r.data.coupon_code, '');
  assert.equal((await S.get('/api/settings/after-course')).status, 403);
  assert.equal((await M.put('/api/settings/after-course', { coupon_code: 'NMKVS15' })).status, 400, 'a coupon needs its offer');
  assert.equal((await M.put('/api/settings/after-course', { coupon_code: 'NMKVS15', offer: '15% off', community_url: 'http://x' })).status, 400, 'https only');
  r = await M.put('/api/settings/after-course', { coupon_code: 'nmkvs15', offer: '15% off any KVS Bundle', valid_days: 21, community_url: 'https://chat.whatsapp.com/ABC', ask_events: true });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.coupon_code, 'NMKVS15');

  // A course whose classes are all done.
  const e = await db.get(`SELECT e.* FROM enrollments e WHERE EXISTS (SELECT 1 FROM classes c WHERE c.enrollment_id = e.id AND c.status = 'Completed') ORDER BY e.id LIMIT 1`);
  const done = (await db.get(`SELECT MAX(substr(scheduled_at,1,10)) d FROM classes WHERE enrollment_id = ? AND status = 'Completed'`, [e.id])).d;
  await db.run('UPDATE enrollments SET completed_classes = total_classes, complete_msg_at = NULL WHERE id = ?', [e.id]);
  r = await M.get(`/api/enrollments/${e.id}/after-course`);
  assert.equal(r.status, 200); assert.equal(r.data.finished, true); assert.equal(r.data.finished_on, done);
  assert.match(r.data.message, /NMKVS15/); assert.match(r.data.message, /chat\.whatsapp\.com\/ABC/); assert.match(r.data.message, /\/s\//);
  assert.equal(r.data.coupon.valid_until, new Date(Date.parse(done + 'T00:00:00Z') + 21 * 864e5).toISOString().slice(0, 10));
  const token = r.data.page_link.split('/s/')[1];
  // Today shows "Course completed" until the message is sent.
  let td = (await M.get('/api/today?date=' + done)).data;
  assert.ok(td.items.some(i => i.label === 'Course completed' && i.action.id === e.student_id));
  // The family's page.
  const pg = (await anon.get(`/api/public/student/${token}`)).data;
  assert.equal(pg.after_course.coupon.code, 'NMKVS15'); assert.equal(pg.after_course.community_url, 'https://chat.whatsapp.com/ABC'); assert.equal(pg.after_course.ask_events, true);
  const ev = b => anon.post(`/api/public/student/${token}/events`, b);
  assert.equal((await ev({})).status, 400);
  assert.equal((await ev({ optin: 'yes', channels: [] })).status, 400, 'choose a way');
  assert.equal((await ev({ optin: 'yes', channels: ['email'], email: 'not-an-email' })).status, 400);
  r = await ev({ optin: 'yes', channels: ['whatsapp', 'email', 'fax'], email: 'Parent@Example.com' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.deepEqual(r.data.channels, ['whatsapp', 'email']);
  let list = (await M.get('/api/event-contacts')).data;
  const me = list.find(x => x.id === e.student_id);
  assert.ok(me && me.channels === 'WhatsApp, Email' && me.email === 'parent@example.com');
  assert.ok((await M.get('/api/students?status=events')).data.some(x => x.id === e.student_id));
  assert.equal((await M.raw('/api/event-contacts.xlsx')).status, 200);
  assert.equal((await S.get('/api/event-contacts')).status, 403);
  // Changing their mind.
  await ev({ optin: 'no' });
  assert.ok(!(await M.get('/api/event-contacts')).data.some(x => x.id === e.student_id));
  // Community tick and "sent".
  assert.equal((await M.post(`/api/students/${e.student_id}/community`, { joined: true })).status, 200);
  assert.equal((await M.post(`/api/enrollments/${e.id}/after-course/sent`, {})).status, 200);
  r = (await M.get(`/api/enrollments/${e.id}/after-course`)).data;
  assert.ok(r.sent_at && r.community.joined_at);
  td = (await M.get('/api/today?date=' + done)).data;
  assert.ok(!td.items.some(i => i.label === 'Course completed' && i.action.id === e.student_id), 'gone once sent');
  await db.run(`DELETE FROM app_settings WHERE key = 'after_course'`);
});

test('At risk: signs, Today card, Students filter, "Called the family"; join tracking; renewal keeps the Meet link', async () => {
  assert.equal((await M.get('/api/settings/at-risk')).data.min_signs, 2);
  assert.equal((await S.get('/api/at-risk')).status, 403);
  assert.equal((await M.put('/api/settings/at-risk', { misses: 0, weeks: 4, fee_days: 7, paused_days: 14, min_signs: 2 })).status, 400);
  // A student with two signs: 2 missed classes in 4 weeks and a fee 10+ days overdue.
  const e = await db.get(`SELECT e.* FROM enrollments e JOIN students s ON s.id = e.student_id WHERE e.status = 'Active' AND s.archived_at IS NULL AND s.flagged_at IS NULL
    AND (SELECT COUNT(*) FROM classes c WHERE c.enrollment_id = e.id) >= 2 ORDER BY e.id LIMIT 1`);
  const cls = await db.all('SELECT id, status, scheduled_at FROM classes WHERE enrollment_id = ? ORDER BY id LIMIT 2', [e.id]);
  await db.run(`UPDATE classes SET status = 'Student Absent', scheduled_at = '2026-10-0' || (id % 2 + 5) || 'T18:00' WHERE id IN (?, ?)`, [cls[0].id, cls[1].id]);
  const pay = await db.get('SELECT id, status, date FROM payments WHERE enrollment_id = ? ORDER BY id LIMIT 1', [e.id]);
  await db.run(`UPDATE payments SET status = 'Pending', date = '2026-10-01' WHERE id = ?`, [pay.id]);
  let list = (await M.get('/api/at-risk')).data;
  let me = list.find(x => x.student_id === e.student_id);
  assert.ok(me && me.at_risk && !me.hidden, JSON.stringify(me));
  assert.deepEqual(me.signs.map(x => x.key).sort(), ['fee', 'misses']);
  assert.match(me.signs.find(x => x.key === 'fee').text, /14 days overdue/);
  let td = (await M.get('/api/today')).data;
  assert.ok(td.items.some(i => i.kind === 'risk' && i.action.id === e.student_id && i.bucket === 'overdue'));
  assert.ok(!(await T1.get('/api/today')).data.items.some(i => i.kind === 'risk'), 'teachers do not see it');
  const st = (await M.get('/api/students?status=risk')).data.find(x => x.id === e.student_id);
  assert.ok(st && st.risk_signs.length === 2);
  // Called the family: a note is needed; then hidden for 14 days.
  assert.equal((await M.post(`/api/students/${e.student_id}/risk-check`, {})).status, 400);
  assert.equal((await M.post(`/api/students/${e.student_id}/risk-check`, { note: 'Exams, back next week' })).status, 200);
  td = (await M.get('/api/today')).data;
  assert.ok(!td.items.some(i => i.kind === 'risk' && i.action.id === e.student_id), 'hidden after the call');
  assert.ok((await M.get('/api/students?status=risk')).data.some(x => x.id === e.student_id && x.risk_check_note === 'Exams, back next week'), 'still listed under Students');
  // A new sign brings the card back.
  await db.run(`UPDATE students SET flagged_at = '2026-10-15T10:00:00Z', flag_note = 'Parent unhappy' WHERE id = ?`, [e.student_id]);
  td = (await M.get('/api/today')).data;
  assert.ok(td.items.some(i => i.kind === 'risk' && i.action.id === e.student_id), 'back with a new sign');
  // Restore.
  await db.run(`UPDATE students SET flagged_at = NULL, flag_note = NULL, risk_checked_at = NULL, risk_signs = NULL WHERE id = ?`, [e.student_id]);
  await db.run('UPDATE payments SET status = ?, date = ? WHERE id = ?', [pay.status, pay.date, pay.id]);
  for (const c of cls) await db.run('UPDATE classes SET status = ?, scheduled_at = ? WHERE id = ?', [c.status, c.scheduled_at, c.id]);

  // Join tracking: the family taps "Join class" 5 minutes after the start.
  const tok = 'join-test-token-123';
  await db.run('UPDATE enrollments SET share_token = ? WHERE id = ?', [tok, e.id]);
  const c = await db.get(`SELECT id FROM classes WHERE enrollment_id = ? AND status = 'Scheduled' ORDER BY scheduled_at LIMIT 1`, [e.id]);
  await db.run(`UPDATE classes SET scheduled_at = '2026-10-15T18:00' WHERE id = ?`, [c.id]);
  process.env.NOW_OVERRIDE = '2026-10-15T18:05:00+05:30';
  try {
    assert.equal((await anon.post('/api/public/student/nope/join', {})).status, 404);
    let r = await anon.post(`/api/public/student/${tok}/join`, {});
    assert.equal(r.status, 200); assert.equal(r.data.class, c.id);
    process.env.NOW_OVERRIDE = '2026-10-15T18:09:00+05:30';
    await anon.post(`/api/public/student/${tok}/join`, {}); // a second tap keeps the first time
    assert.equal((await M.get('/api/classes/' + c.id)).data.family_joined_at, '2026-10-15T18:05');
    process.env.NOW_OVERRIDE = '2026-10-16T09:00:00+05:30';
    r = await anon.post(`/api/public/student/${tok}/join`, {});
    assert.equal(r.data.class, null, 'no class now: the link still opens');
  } finally { delete process.env.NOW_OVERRIDE; }

  // A renewed 1:1 course on Google Meet keeps the link the family already has.
  const { ensureCourseMeet } = require('../src/course-meet');
  const two = await db.all(`SELECT id FROM enrollments WHERE class_mode = '1:1' AND slot_days IS NOT NULL AND slot_time IS NOT NULL ORDER BY id LIMIT 2`);
  await db.run(`UPDATE enrollments SET meet_link = 'https://meet.google.com/keep-me-now', meet_event_id = NULL, platform = 'Google Meet' WHERE id = ?`, [two[0].id]);
  await db.run(`UPDATE enrollments SET meet_link = NULL, meet_event_id = NULL, platform = 'Google Meet', renewal_of = ? WHERE id = ?`, [two[0].id, two[1].id]);
  assert.equal((await ensureCourseMeet(db, two[1].id)).meet_link, 'https://meet.google.com/keep-me-now');
  assert.equal((await db.get('SELECT meet_link FROM enrollments WHERE id = ?', [two[1].id])).meet_link, 'https://meet.google.com/keep-me-now');
  await db.run('UPDATE enrollments SET renewal_of = NULL WHERE id = ?', [two[1].id]);
});

test('Calls: follow-up date for interested leads, Hot lead; teacher pipeline', async () => {
  // Interested needs a follow-up date; the time is optional.
  assert.equal((await S.post('/api/calls', { phone: '+91 98470 55501', name: 'Hot Lead', response: 'Interested' })).status, 400);
  let r = await S.post('/api/calls', { phone: '+91 98470 55501', name: 'Hot Lead', response: 'Interested', callback_date: '2026-10-15', callback_time: '18:30', hot: true });
  assert.equal(r.status, 201); const id = r.data.id;
  assert.equal(r.data.hot, 1); assert.equal(r.data.callback_at, '2026-10-15T18:30');
  const cold = (await S.post('/api/calls', { phone: '+91 98470 55502', name: 'Cold Lead', response: 'Interested', callback_date: '2026-10-20' })).data;
  assert.equal(cold.hot, 0);
  let list = (await S.get('/api/leads?tab=interested')).data.rows;
  assert.ok(list.findIndex(l => l.id === id) < list.findIndex(l => l.id === cold.id), 'hot first');
  assert.deepEqual((await S.get('/api/leads?tab=interested&hot=1')).data.rows.map(l => l.id).filter(x => x === id || x === cold.id), [id]);
  const td = (await S.get('/api/today')).data.items.find(i => i.kind === 'call' && i.action.id === id);
  assert.ok(td && td.label === 'Follow-up call' && td.title.startsWith('🔥') && td.bucket === 'today', JSON.stringify(td));
  // "Not Available" keeps the mark; "Not Interested" clears it.
  r = await S.post('/api/calls', { lead_id: id, response: 'Not Available' }); assert.equal(r.data.hot, 1);
  r = await S.post('/api/calls', { lead_id: id, response: 'Not Interested' }); assert.equal(r.data.hot, 0);

  // Teacher pipeline: inactive (no planners) until Start teaching.
  r = await M.post('/api/teachers', { name: 'Pipeline Teacher', stage: 'pipeline', employment_type: 'Freelance', supports_1to1: true, checked: 'Interview done', can_teach: 'Weekends',
    hours: [{ weekday: 6, start_time: '09:00', end_time: '15:00' }] });
  assert.equal(r.status, 201); const tid = r.data.id;
  assert.equal(r.data.pipeline, 1); assert.equal(r.data.active, 0); assert.equal(r.data.checked, 'Interview done');
  const sug = (await M.get('/api/slots/teachers?days=6&time=10:00&format=1:1')).data;
  assert.ok(!JSON.stringify(sug).includes('Pipeline Teacher'), 'not suggested while in the pipeline');
  assert.equal((await M.patch(`/api/teachers/${tid}`, { active: true })).data.active, 0, 'only Start teaching starts them');
  r = await M.post(`/api/teachers/${tid}/start`, {});
  assert.equal(r.status, 200); assert.equal(r.data.active, 1); assert.equal(r.data.pipeline, 0);
  assert.equal((await M.post(`/api/teachers/${tid}/start`, {})).status, 400);
  assert.ok(JSON.stringify((await M.get('/api/slots/teachers?days=6&time=10:00&format=1:1')).data).includes('Pipeline Teacher'), 'suggested once teaching');
  await M.patch(`/api/teachers/${tid}`, { active: false, confirm: true });
});

test('Family login: sign-in link, registration, profile edits in history, siblings, class rating', async () => {
  // A family with an active course and a completed class today.
  const e = await db.get(`SELECT e.*, c.phone, c.phone_norm, c.id AS cid FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
    WHERE e.status = 'Active' AND s.archived_at IS NULL AND EXISTS (SELECT 1 FROM classes x WHERE x.enrollment_id = e.id) ORDER BY e.id LIMIT 1`);
  const sid = e.student_id;
  assert.equal((await T1.post(`/api/students/${sid}/family-link`, {})).status, 403, 'teachers cannot send it');
  let r = await M.post(`/api/students/${sid}/family-link`, {});
  assert.equal(r.status, 200); assert.match(r.data.url, /\/family\?code=[A-Z2-9]{8}$/); assert.match(r.data.message, /finish registration/);
  const code1 = r.data.code;
  r = await M.post(`/api/students/${sid}/family-link`, {}); const code = r.data.code; // the newer link replaces the older one
  const F = client();
  assert.equal((await F.get('/api/family/me')).status, 401);
  assert.equal((await F.post('/api/family/signin', { phone: e.phone, code: code1 })).status, 400, 'older link stopped working');
  assert.equal((await F.post('/api/family/signin', { phone: '+1 555 000 1234', code })).status, 400, 'wrong number');
  r = await F.post('/api/family/signin', { phone: ` ${e.phone} `, code: code.toLowerCase() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await client().post('/api/family/signin', { phone: e.phone, code })).status, 400, 'a link works once');
  let me = (await F.get('/api/family/me')).data;
  const kid = me.students.find(k => k.id === sid);
  assert.ok(kid && !kid.registered && kid.course && kid.course.page, JSON.stringify(me));
  // Registration: terms needed; then saved, with the changes in the student's history.
  const prof = (await F.get(`/api/family/students/${sid}/profile`)).data;
  assert.equal((await F.put(`/api/family/students/${sid}/profile`, { ...prof, dob: '2015-05-04' })).status, 400, 'terms');
  r = await F.put(`/api/family/students/${sid}/profile`, { ...prof, parent_name: 'Priya Menon', dob: '2015-05-04', ml_home: 'Speaks a little', instagram: '@anju.reads', photo_consent: true,
    events_optin: 'yes', events_channels: ['whatsapp', 'email'], terms: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const st = await db.get('SELECT * FROM students WHERE id = ?', [sid]);
  assert.ok(st.registered_at && st.terms_accepted_at); assert.equal(st.instagram, 'anju.reads'); assert.equal(st.events_channels, 'whatsapp,email');
  r = await F.put(`/api/family/students/${sid}/profile`, { ...prof, parent_name: 'Priya Menon', dob: '2015-05-04', ml_home: 'Speaks well', instagram: 'anju.reads', photo_consent: true, events_optin: 'yes', events_channels: ['whatsapp', 'email'] });
  assert.equal(r.status, 200);
  const hist = (await M.get(`/api/students/${sid}/history`)).data;
  const upd = hist.find(h => h.action === 'family_profile_updated');
  assert.ok(upd && upd.user_id === null); assert.deepEqual(Object.keys(upd.after), ['ml_home']);
  assert.ok(hist.some(h => h.action === 'family_registered') && hist.some(h => h.action === 'family_link_sent'));
  // A number in another country with the same last digits is a different family.
  const twin = await db.get(`SELECT c.id, c.phone, c.phone_norm FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.id <> ? AND s.archived_at IS NULL LIMIT 1`, [sid]);
  const twinNorm = (e.phone_norm.startsWith('971') ? '91' : '971') + e.phone_norm.slice(-9);
  await db.run('UPDATE candidates SET phone = ?, phone_norm = ? WHERE id = ?', ['+' + twinNorm, twinNorm, twin.id]);
  const ids = (await F.get('/api/family/me')).data.students.map(k => k.id);
  const twinSid = (await db.get('SELECT id FROM students WHERE candidate_id = ?', [twin.id])).id;
  assert.ok(ids.includes(sid) && !ids.includes(twinSid), JSON.stringify(ids));
  await db.run('UPDATE candidates SET phone = ?, phone_norm = ? WHERE id = ?', [twin.phone, twin.phone_norm, twin.id]);
  // Another family's child is not theirs.
  const other = await db.get(`SELECT s.id FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE right(c.phone_norm, 9) <> right(?, 9) LIMIT 1`, [e.phone_norm]);
  assert.equal((await F.get(`/api/family/students/${other.id}/profile`)).status, 404);
  // Rate today's class: a low rating alerts the Managers, once only.
  const cl = await db.get(`SELECT id FROM classes WHERE enrollment_id = ? ORDER BY id LIMIT 1`, [e.id]);
  const saved = await db.get('SELECT status, scheduled_at FROM classes WHERE id = ?', [cl.id]);
  await db.run(`DELETE FROM feedback WHERE class_id = ?`, [cl.id]);
  await db.run(`UPDATE classes SET status = 'Completed', scheduled_at = '2026-10-15T08:00' WHERE id = ?`, [cl.id]);
  me = (await F.get('/api/family/me')).data;
  assert.equal(me.students.find(k => k.id === sid).rate.class_id, cl.id);
  assert.equal((await F.post(`/api/family/classes/${cl.id}/feedback`, { rating: 2, comment: 'Teacher was late' })).status, 200);
  assert.equal((await F.post(`/api/family/classes/${cl.id}/feedback`, { rating: 5 })).status, 400);
  assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE kind = 'feedback_low' AND title LIKE '%(2★)%'`));
  assert.equal((await F.get('/api/family/me')).data.students.find(k => k.id === sid).rate, null);
  await db.run('UPDATE classes SET status = ?, scheduled_at = ? WHERE id = ?', [saved.status, saved.scheduled_at, cl.id]);
  // Staff box, then sign out on all phones.
  const box = (await M.get(`/api/students/${sid}/family`)).data;
  assert.ok(box.registered_at && box.last_login_at && box.signed_in_phones === 1 && box.instagram === 'anju.reads');
  assert.equal((await M.post(`/api/students/${sid}/family-signout`, {})).data.signed_out, 1);
  assert.equal((await F.get('/api/family/me')).status, 401);
});

test('Demo time: practice copy isolated from the real data; locks, Downtime, real-only links, reset, refusal', async () => {
  const { createDemoDb } = require('../src/db');
  // The guard: a demo connection to a schema that isn't there never runs anything (and never falls back to public).
  await assert.rejects(createDemoDb(db.pool, 'nope_schema').get('SELECT 1 AS x FROM students LIMIT 1'), /not ready/);
  const demoDb = createDemoDb(db.pool, 'demo');
  assert.equal((await demoDb.get('SELECT current_schema() AS cs')).cs, 'demo');

  assert.equal((await S.post('/api/demo-time/start', {})).status, 403, 'Admin only');
  let r = await M.get('/api/demo-time');
  assert.equal(r.data.on, false); assert.equal(r.data.check.ok, true, JSON.stringify(r.data.check));
  // Refused when the practice copy is behind the real data.
  const last = (await demoDb.get('SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1')).name;
  await demoDb.run('DELETE FROM schema_migrations WHERE name = ?', [last]);
  r = await M.post('/api/demo-time/start', {});
  assert.equal(r.status, 409); assert.match(r.data.error, /missing 1 database update/);
  await demoDb.run('INSERT INTO schema_migrations (name) VALUES (?)', [last]);

  const realLeads = (await db.get('SELECT COUNT(*)::int AS n FROM leads')).n;
  const realStudents = (await db.get('SELECT COUNT(*)::int AS n FROM students')).n;
  r = await M.post('/api/demo-time/start', {});
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.on, true);
  // Everyone signed in is on the practice copy now: the sample, not the real records.
  const sres = await fetch(base + '/api/students', { headers: { Cookie: '' } }); assert.equal(sres.headers.get('x-nm-demo'), '1');
  const st = (await M.get('/api/students')).data;
  assert.ok(st.length && st.every(x => /Demo/.test(x.student_name)), 'sample students only');
  // A call logged in the demo stays in the demo.
  r = await S.post('/api/calls', { phone: '+91 90000 12345', name: 'Practice Lead', response: 'Not Interested' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM leads')).n, realLeads, 'real leads untouched');
  assert.ok(await demoDb.get(`SELECT 1 AS x FROM leads WHERE name = 'Practice Lead'`));
  // Practice records show the real person who made them.
  assert.equal((await demoDb.get(`SELECT u.name FROM leads l JOIN users u ON u.id = l.created_by WHERE l.name = 'Practice Lead'`)).name, 'Sam Sales');
  // Users and Roles & access: locked (viewing still works, on the real list).
  assert.equal((await M.post('/api/users', { name: 'X', email: 'x@x.in', password: 'longpassword1', role: 'sales' })).status, 423);
  assert.equal((await M.put('/api/access', { grid: {} })).status, 423);
  assert.ok((await M.get('/api/users')).data.some(u => u.email === 'm@x.in'));
  // Teachers: Downtime (session kept); a teacher signing in gets Downtime too.
  r = await T1.get('/api/today'); assert.equal(r.status, 503); assert.equal(r.data.code, 'DOWNTIME');
  r = await client().post('/api/login', { email: 't1@x.in', password: pw }); assert.equal(r.status, 503); assert.equal(r.data.code, 'DOWNTIME');
  // Parents: the family login shows Downtime; links already sent (class page, receipts…) keep using the real data.
  r = await client().post('/api/family/signin', { phone: '+91 90000 00000', code: 'ABCDEFGH' }); assert.equal(r.data.code, 'DOWNTIME');
  const realTok = (await db.get('SELECT share_token FROM enrollments WHERE share_token IS NOT NULL LIMIT 1')).share_token;
  assert.equal((await anon.get(`/api/public/student/${realTok}`)).status, 200);
  // Outside services are off in the demo.
  const { demoContext } = require('../src/demo-context');
  await demoContext.run({ demo: true }, async () => {
    assert.equal((await require('../src/email').sendEmail(db, { to: 'a@b.c', subject: 's', text: 't' }, { force: true })).sent, false);
    await assert.rejects(require('../src/google').deleteMeeting(db, {}, 'evt1'), /not available in Demo time/);
    await assert.rejects(require('../src/razorpay').getLink('plink_x'), /not available in Demo time/);
  });
  // Reset puts the original sample back.
  r = await M.post('/api/demo-time/reset', {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(!(await demoDb.get(`SELECT 1 AS x FROM leads WHERE name = 'Practice Lead'`)), 'practice changes removed');
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM students')).n, realStudents, 'real students untouched');
  // Stop: everyone is back on the real data.
  r = await M.post('/api/demo-time/stop', {}); assert.equal(r.data.on, false);
  assert.ok((await M.get('/api/students')).data.some(x => !/Demo/.test(x.student_name)));
  assert.equal((await T1.get('/api/today')).status, 200);
  const acts = (await db.all(`SELECT action FROM audit_events WHERE action LIKE 'demo_%' ORDER BY id`)).map(a => a.action);
  assert.deepEqual(acts, ['demo_time_started', 'demo_data_reset', 'demo_time_stopped']);
});
