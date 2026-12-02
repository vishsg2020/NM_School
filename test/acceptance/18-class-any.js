'use strict';
// One class page for every class: Today, the calendar and Class Activity open #/class/ID, which shows that class in the
// "Update" page (any day). Past classes to update (Manager and Admin) lists every past class still Scheduled.
const h = require('./harness');
const { assert, ctx, M, client } = h;
const test = h.sharedTest(() => {}, () => {});

test('Class page for a chosen class, and Past classes to update', async () => {
  const { db, teacherA, base } = ctx;
  const T1 = client(); await T1.login('t1@x.in');
  const T2 = client(); await T2.login('t2@x.in');
  const e = await db.get(`SELECT e.id, e.student_id FROM enrollments e JOIN students s ON s.id = e.student_id
    WHERE e.teacher_id = ? AND e.status = 'Active' AND s.archived_at IS NULL ORDER BY e.id LIMIT 1`, [teacherA]);
  const past = await db.get(`INSERT INTO classes (enrollment_id, teacher_id, format, scheduled_at, duration_min, created_by)
    VALUES (?, ?, '1:1', '2026-09-01T09:15', 30, ?) RETURNING id`, [e.id, teacherA, ctx.managerId]);
  const past2 = await db.get(`INSERT INTO classes (enrollment_id, teacher_id, format, scheduled_at, duration_min, created_by)
    VALUES (?, ?, '1:1', '2026-09-02T09:15', 30, ?) RETURNING id`, [e.id, teacherA, ctx.managerId]);
  try {
    // The page for that class: the teacher of the class, or the Manager; not another teacher.
    let r = await T1.get(`/api/students/${e.student_id}/class-day?class=${past.id}`);
    assert.equal(r.status, 200);
    assert.equal(r.data.picked, true); assert.equal(r.data.today.id, past.id); assert.equal(r.data.today.status, 'Scheduled');
    assert.equal(r.data.course.id, e.id);
    assert.equal(r.data.next_todo, past2.id, 'the next class still to update');
    assert.equal((await T2.get(`/api/students/${e.student_id}/class-day?class=${past.id}`)).status, 404);
    assert.equal((await M.get(`/api/students/${e.student_id}/class-day?class=${past.id}`)).status, 200);
    assert.equal((await T1.get(`/api/students/${e.student_id + 9999}/class-day?class=${past.id}`)).status, 404, 'class of another student');
    // Without ?class the page is today's class, as before.
    assert.equal((await T1.get(`/api/students/${e.student_id}/class-day`)).data.picked, false);

    // Past classes to update: Manager and Admin only, oldest first, filter by teacher.
    assert.equal((await T1.get('/api/past-classes')).status, 403);
    let list = (await M.get('/api/past-classes')).data;
    const mine = list.filter(x => [past.id, past2.id].includes(x.id));
    assert.deepEqual(mine.map(x => x.id), [past.id, past2.id]);
    assert.ok(mine[0].student_name && mine[0].teacher_name && mine[0].course);
    assert.ok(list.every((x, i) => i === 0 || list[i - 1].scheduled_at <= x.scheduled_at), 'oldest first');
    list = (await M.get(`/api/past-classes?teacher=${teacherA}`)).data;
    assert.ok(list.every(x => x.teacher_id === teacherA));
    // Saving each row (same rules as the class page): one Held, one Absent with notice; both leave the list.
    const before = (await db.get('SELECT completed_classes FROM enrollments WHERE id = ?', [e.id])).completed_classes;
    assert.equal((await M.patch(`/api/classes/${past.id}`, { status: 'Completed', attendance: 'Present' })).status, 200);
    assert.equal((await M.patch(`/api/classes/${past2.id}`, { status: 'Student Absent', attendance: 'Absent' })).status, 400, 'notice is required');
    assert.equal((await M.patch(`/api/classes/${past2.id}`, { status: 'Student Absent', attendance: 'Absent', absence_notice: 'Yes' })).status, 200);
    assert.equal((await db.get('SELECT completed_classes FROM enrollments WHERE id = ?', [e.id])).completed_classes, before + 1, 'counted once');
    list = (await M.get('/api/past-classes')).data;
    assert.equal(list.some(x => [past.id, past2.id].includes(x.id)), false);

    // The app opens the class page from Today, the calendar and Class Activity; Teacher pay is out of the menu.
    const app = await (await fetch(base + '/js/app.js')).text();
    assert.match(app, /'past-classes'/); assert.match(app, /class: async/);
    assert.doesNotMatch(app, /label: 'Teacher pay'/);
    const cls = await (await fetch(base + '/js/pages/classes.js')).text();
    assert.match(cls, /location\.hash = `#\/class\/\$\{b\.dataset\.open\}`/);
    assert.doesNotMatch(await (await fetch(base + '/js/pages/today.js')).text(), /activityForm/);
  } finally {
    await db.run('UPDATE classes SET counted = 0 WHERE id = ANY(?::int[]) AND counted = 1', [[past.id, past2.id]]);
    await db.run('UPDATE enrollments SET completed_classes = completed_classes - (SELECT COUNT(*) FROM classes WHERE id = ? AND status = \'Completed\') WHERE id = ?', [past.id, e.id]);
    await db.run('DELETE FROM classes WHERE id = ANY(?::int[])', [[past.id, past2.id]]);
  }
});
