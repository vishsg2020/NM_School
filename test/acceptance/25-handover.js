'use strict';
// Teacher handover: demo teacher → course teacher (and any later teacher change). Start class is locked for the new
// teacher until the old teacher hands over and the new teacher taps Received; the Manager can remind or unlock.
const h = require('./harness');
const { assert, ctx, M, S } = h;
const test = h.sharedTest(() => {}, () => {});

test('Teacher handover: note, Received, Start class locked until both confirm, Manager remind and unlock', async () => {
  const { db, teacherA, teacherB } = ctx;
  const TA = h.client(), TB = h.client();
  await TA.login('t1@x.in'); await TB.login('t2@x.in');
  const tA = (await db.get('SELECT teacher_id FROM users WHERE email = ?', ['t1@x.in'])).teacher_id;
  const tB = (await db.get('SELECT teacher_id FROM users WHERE email = ?', ['t2@x.in'])).teacher_id;
  assert.equal(tA, teacherA); assert.equal(tB, teacherB);
  for (const id of [tA, tB]) await db.run('UPDATE teachers SET supports_1to1 = 1, active = 1 WHERE id = ?', [id]);

  // A demo with teacher A; the course goes to teacher B.
  const c = (await M.post('/api/candidates', { age: 25, student_name: 'Handover Kid', phone: '96' + Math.floor(1e7 + Math.random() * 8e7), pretest_teacher_id: tA })).data;
  assert.ok(c.id, JSON.stringify(c));
  await M.put(`/api/candidates/${c.id}/result`, { recommended_course: 'Starter', assessment: 'Knows vowels', admission_status: 'Confirmed' });
  const sid = (await M.get(`/api/candidates/${c.id}`)).data.student_id;
  let r = await M.post('/api/admissions', { student_id: sid, course: 'Starter', class_mode: '1:1', slot_days: [4], slot_time: '10:00', total_classes: 4,
    teacher_id: tB, start_date: '2029-01-04', total_fee: 1000, advance: { amount: 500, status: 'Pending', date: '2029-01-04' }, final: { amount: 500, status: 'Pending', date: '2029-01-20' } });
  assert.equal(r.status, 201, JSON.stringify(r.data)); const eid = r.data.id;
  let list = (await M.get(`/api/enrollments/${eid}/handovers`)).data;
  assert.equal(list.length, 1); const ho = list[0];
  assert.equal(ho.kind, 'demo'); assert.equal(ho.status, 'note'); assert.equal(ho.from_teacher_id, tA); assert.equal(ho.to_teacher_id, tB);
  const bell = await db.get(`SELECT n.title FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.email = 't1@x.in' AND n.kind = 'handover' ORDER BY n.id DESC LIMIT 1`);
  assert.match(bell.title, /Hand over Handover/);
  assert.equal((await TA.get('/api/handovers/mine')).data.to_write.length >= 1, true);
  assert.ok((await TB.get('/api/handovers/mine')).data.waiting.some(x => x.id === ho.id));
  // Sales: no access to the handover itself.
  assert.notEqual((await S.get(`/api/handovers/${ho.id}`)).status, 200);

  // Start class is locked for teacher B.
  const cl = await db.get(`INSERT INTO classes (enrollment_id, teacher_id, format, scheduled_at, duration_min, created_by) VALUES (?, ?, '1:1', '2029-01-04T10:00', 30, ?) RETURNING id`, [eid, tB, ctx.managerId]);
  const at = ist => { process.env.NOW_OVERRIDE = new Date(Date.parse(`2029-01-04T${ist}:00+05:30`)).toISOString(); };
  try {
    at('09:55');
    r = await TB.post(`/api/classes/${cl.id}/start`, {});
    assert.equal(r.status, 409); assert.equal(r.data.code, 'HANDOVER_PENDING'); assert.match(r.data.error, /hasn't handed over/);

    // Only the old teacher (or the Manager) writes; the new teacher can't receive before that.
    r = await TB.post(`/api/handovers/${ho.id}/receive`, {}); assert.equal(r.status, 400); assert.match(r.data.error, /hasn't handed over/);
    assert.equal((await TB.put(`/api/handovers/${ho.id}/note`, { level: 'x' })).status, 403);
    assert.equal((await TA.put(`/api/handovers/${ho.id}/note`, {})).status, 400, 'level or covered needed');
    r = await TA.put(`/api/handovers/${ho.id}/note`, { level: 'Reads 2-letter words', covered: 'Vowels', tips: 'Shy at first', spoken: true });
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.status, 'receipt'); assert.equal(r.data.spoken, 1);
    const mine = (await TB.get('/api/handovers/mine')).data;
    const toRead = mine.to_read.find(x => x.id === ho.id);
    assert.ok(toRead && toRead.demo && toRead.demo.recommended_course === 'Starter', 'the demo result comes with the note');
    r = await TB.post(`/api/classes/${cl.id}/start`, {});
    assert.equal(r.status, 409); assert.match(r.data.error, /tap Received/);
    assert.equal((await TA.post(`/api/handovers/${ho.id}/receive`, {})).status, 403, 'only the new teacher confirms');
    assert.equal((await M.post(`/api/handovers/${ho.id}/receive`, {})).status, 403, 'not even the Manager');
    r = await TB.post(`/api/handovers/${ho.id}/receive`, { question: 'Which book?' });
    assert.equal(r.status, 200); assert.equal(r.data.status, 'done'); assert.equal(r.data.question, 'Which book?');
    const q = await db.get(`SELECT n.body FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.email = 't1@x.in' AND n.kind = 'handover' ORDER BY n.id DESC LIMIT 1`);
    assert.match(q.body, /Which book\?/);
    r = await TB.post(`/api/classes/${cl.id}/start`, { skip_reason: 'test' });
    assert.notEqual(r.data && r.data.code, 'HANDOVER_PENDING'); assert.equal(r.status, 200, JSON.stringify(r.data));

    // A teacher change opens a new handover (B → A); the Manager reminds, then unlocks with a reason.
    r = await M.patch(`/api/enrollments/${eid}`, { teacher_id: tA, reason: 'B moves to evenings' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    list = (await M.get(`/api/enrollments/${eid}/handovers`)).data;
    const ch = list.find(x => x.kind === 'change'); assert.ok(ch); assert.equal(ch.from_teacher_id, tB); assert.equal(ch.to_teacher_id, tA);
    const cl2 = await db.get(`INSERT INTO classes (enrollment_id, teacher_id, format, scheduled_at, duration_min, created_by) VALUES (?, ?, '1:1', '2029-01-11T10:00', 30, ?) RETURNING id`, [eid, tA, ctx.managerId]);
    process.env.NOW_OVERRIDE = new Date(Date.parse('2029-01-11T09:55:00+05:30')).toISOString();
    assert.equal((await TA.post(`/api/classes/${cl2.id}/start`, { skip_reason: 'test' })).data.code, 'HANDOVER_PENDING');
    assert.equal((await TA.post(`/api/handovers/${ch.id}/remind`, {})).status, 403, 'Manager only');
    r = await M.post(`/api/handovers/${ch.id}/remind`, {}); assert.equal(r.status, 200); assert.equal(r.data.sent, 1);
    assert.equal((await M.post(`/api/handovers/${ch.id}/unlock`, {})).status, 400, 'a reason is needed');
    r = await M.post(`/api/handovers/${ch.id}/unlock`, { reason: 'B is away; briefed A by phone' });
    assert.equal(r.status, 200); assert.equal(r.data.status, 'unlocked');
    r = await TA.post(`/api/classes/${cl2.id}/start`, { skip_reason: 'test' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const log = await db.get(`SELECT reason FROM audit_events WHERE entity = 'enrollment' AND entity_id = ? AND action = 'handover_unlocked'`, [eid]);
    assert.equal(log.reason, 'B is away; briefed A by phone');
    assert.equal((await M.post(`/api/handovers/${ch.id}/unlock`, { reason: 'again' })).status, 400, 'already finished');

    // The day before the first class: an automatic reminder, once.
    r = await M.patch(`/api/enrollments/${eid}`, { teacher_id: tB, reason: 'Back to B' });
    const back = (await M.get(`/api/enrollments/${eid}/handovers`)).data.find(x => x.status === 'note');
    await db.run(`INSERT INTO classes (enrollment_id, teacher_id, format, scheduled_at, duration_min, created_by) VALUES (?, ?, '1:1', '2029-01-18T10:00', 30, ?)`, [eid, tB, ctx.managerId]);
    const H = require('../../src/handover');
    const flag = async () => (await db.get('SELECT auto_reminded FROM teacher_handovers WHERE id = ?', [back.id])).auto_reminded;
    await H.remindDue(db, '2029-01-15T10:00'); // other open handovers may be reminded; this one not yet
    assert.equal(await flag(), 0, 'not yet');
    assert.ok(await H.remindDue(db, '2029-01-17T11:00') >= 1, 'within a day');
    assert.equal(await flag(), 1);
    assert.equal(await H.remindDue(db, '2029-01-17T12:00'), 0, 'only once');
    // Direct admission or the same teacher: no handover.
    assert.equal((await db.get(`SELECT COUNT(*)::int n FROM teacher_handovers WHERE enrollment_id = ? AND status = 'replaced'`, [eid])).n, 0);
  } finally {
    delete process.env.NOW_OVERRIDE;
    await db.run(`DELETE FROM classes WHERE enrollment_id = ?`, [eid]);
    await db.run(`UPDATE enrollments SET status = 'Cancelled' WHERE id = ?`, [eid]);
  }
});
