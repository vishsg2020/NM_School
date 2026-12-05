'use strict';
// A course of 1-3 days a week should go to a Freelance teacher. With a Regular teacher, a Manager's save is kept but waits
// for the Admin ('waiting'): no classes can be booked, the Admin gets a Today card and a notification, and approving
// lets the classes be booked. The Admin's own save is the approval. Changing to a Freelance teacher clears the wait.
const h = require('./harness');
const { assert, ctx, M, S, client, pw } = h;
const test = h.sharedTest(() => {}, () => {});

test('Regular teacher on 1-3 days a week needs the Admin; classes wait until approved', async () => {
  const { db, salesId } = ctx;
  const Mg = client();
  assert.equal((await M.post('/api/users', { name: 'Approval Manager', email: 'apm@x.in', password: pw, role: 'manager' })).status, 201);
  await Mg.login('apm@x.in');
  const hours = [1, 2, 3, 4, 5, 6].map(d => ({ weekday: d, start_time: '15:00', end_time: '21:00' }));
  const R = (await M.post('/api/teachers', { name: 'Rhea Regular', employment_type: 'Regular', supports_1to1: true, hours })).data.id;
  const F = (await M.post('/api/teachers', { name: 'Fara Freelance', employment_type: 'Freelance', supports_1to1: true, hours })).data.id;
  const opts = (await Mg.get('/api/teachers/options')).data;
  assert.equal(opts.find(t => t.id === R).employment_type, 'Regular');
  const cand = async (first, phone) => { const x = await S.post('/api/candidates', { last_name: 'Week', first_name: first, age: 30, phone, sales_rep_id: salesId, onboarding: 'direct', target_at: '2026-10-16T17:00' }); assert.equal(x.status, 201, JSON.stringify(x.data)); return x.data; };
  const adm = (cid, key, teacher, days) => ({ candidate_id: cid, course: 'Starter', class_mode: '1:1', teacher_id: teacher, start_date: '2026-10-19', slot_days: days, slot_time: '17:00',
    total_classes: 10, total_fee: 2250, idempotency_key: key, plan: [{ amount: 2250, status: 'Pending', date: '2026-10-19' }] });

  // Manager: Regular teacher, 2 days a week -> saved, waiting; classes can't be booked.
  const c1 = await cand('Wren', '+91 98470 30001');
  let r = await Mg.post('/api/admissions', adm(c1.id, 'tok-1', R, [1, 4]));
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.teacher_ok, 'waiting');
  const e1 = r.data;
  r = await Mg.post('/api/classes/auto', { enrollment_id: e1.id, start_date: e1.start_date, time: '17:00', weekdays: [1, 4], count: 10 });
  assert.equal(r.status, 409); assert.equal(r.data.code, 'NEEDS_APPROVAL');
  r = await Mg.post('/api/classes', { enrollment_id: e1.id, scheduled_at: '2026-10-19T17:00', duration_min: 30, acknowledge_warnings: true });
  assert.equal(r.status, 409); assert.equal(r.data.code, 'NEEDS_APPROVAL');

  // The Admin is told, and sees an Approval card on Today; the Manager doesn't.
  const adminId = ctx.managerId;
  assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE user_id = ? AND kind = 'teacher_ok'`, [adminId]));
  let today = (await M.get('/api/today?day=2026-10-15')).data;
  const card = today.items.find(i => i.action && i.action.type === 'teacher_ok' && i.action.id === e1.id);
  assert.ok(card, 'Admin sees the approval card');
  assert.match(card.title, /Regular teacher for 2 days a week/);
  today = (await Mg.get('/api/today?day=2026-10-15')).data;
  assert.ok(!today.items.some(i => i.action && i.action.type === 'teacher_ok'));

  // Only the Admin can approve; then classes can be booked and the Manager is told.
  assert.equal((await Mg.post(`/api/enrollments/${e1.id}/teacher-ok`, {})).status, 403);
  r = await M.post(`/api/enrollments/${e1.id}/teacher-ok`, {});
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.teacher_ok, 'approved');
  assert.equal((await M.post(`/api/enrollments/${e1.id}/teacher-ok`, {})).status, 400);
  r = await Mg.post('/api/classes/auto', { enrollment_id: e1.id, start_date: e1.start_date, time: '17:00', weekdays: [1, 4], count: 1 });
  assert.equal(r.status, 201, JSON.stringify(r.data)); assert.equal(r.data.booked.length, 1);
  assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE kind = 'teacher_ok' AND title LIKE 'Teacher approved%'`));

  // 4 days a week, or a Freelance teacher: nothing to approve.
  const c2 = await cand('Ivy', '+91 98470 30002');
  r = await Mg.post('/api/admissions', adm(c2.id, 'tok-2', R, [1, 2, 3, 4]));
  assert.equal(r.status, 201); assert.equal(r.data.teacher_ok, null);
  const c3 = await cand('Jude', '+91 98470 30003');
  r = await Mg.post('/api/admissions', adm(c3.id, 'tok-3', F, [2]));
  assert.equal(r.status, 201); assert.equal(r.data.teacher_ok, null);

  // The Admin's own save is the approval.
  const c4 = await cand('Kai', '+91 98470 30004');
  r = await M.post('/api/admissions', adm(c4.id, 'tok-4', R, [6]));
  assert.equal(r.status, 201); assert.equal(r.data.teacher_ok, 'approved');

  // Editing: fewer days with the Regular teacher waits again; changing to the Freelance teacher clears it.
  const e2 = (await db.get('SELECT e.id FROM enrollments e JOIN students s ON s.id = e.student_id WHERE s.candidate_id = ?', [c2.id])).id;
  r = await Mg.patch(`/api/enrollments/${e2}`, { slot_days: '1,3', reason: 'family asked' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.teacher_ok, 'waiting');
  r = await Mg.patch(`/api/enrollments/${e2}`, { teacher_id: F, reason: 'Freelance for a short week' });
  assert.equal(r.status, 200); assert.equal(r.data.teacher_ok, null);

  // Same teacher and number of days after approval: stays approved (e.g. a time change).
  r = await Mg.patch(`/api/enrollments/${e1.id}`, { slot_time: '18:00', reason: 'later' });
  assert.equal(r.status, 200); assert.equal(r.data.teacher_ok, 'approved');
});
