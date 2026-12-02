'use strict';
// The class page: today's class for one student (teacher's own; Manager any), last class, next classes, suggestions,
// a draft save that keeps the class Scheduled, and late starts recorded quietly for the Manager (Teachers list).
const h = require('./harness');
const { assert, ctx, M, client } = h;
const test = h.sharedTest(() => {}, () => {});

test('Class page: today, last and next classes, suggestions, access, draft, late starts for Managers only', async () => {
  const { db, teacherA } = ctx;
  const T1 = client(); await T1.login('t1@x.in');
  const T2 = client(); await T2.login('t2@x.in');
  const e = await db.get(`SELECT e.id, e.student_id, e.course FROM enrollments e JOIN students s ON s.id = e.student_id
    WHERE e.status = 'Active' AND e.teacher_id = ? AND s.archived_at IS NULL ORDER BY e.id LIMIT 1`, [teacherA]);
  assert.ok(e, 'an active enrollment with teacher A');
  const ins = (at, status = 'Scheduled', extra = {}) => db.get(`INSERT INTO classes (enrollment_id, teacher_id, format, scheduled_at, duration_min, status, attendance, topics, homework, created_by)
    VALUES (?, ?, '1:1', ?, 40, ?, ?, ?, ?, ?) RETURNING id`, [e.id, teacherA, at, status, extra.attendance || null, extra.topics || null, extra.homework || null, ctx.managerId]);
  const at = ist => { process.env.NOW_OVERRIDE = new Date(Date.parse(`2030-05-14T${ist}:00+05:30`)).toISOString(); };
  const todayWas = process.env.TODAY_OVERRIDE; process.env.TODAY_OVERRIDE = '2030-05-14';
  const made = [];
  try {
    made.push((await ins('2030-05-12T19:30', 'Completed', { attendance: 'Present', topics: 'Letters ക ഖ', homework: 'Write ക five times' })).id);
    const today = await ins('2030-05-14T19:30'); made.push(today.id);
    made.push((await ins('2030-05-16T19:30')).id);
    at('19:00');
    let r = await T1.get(`/api/students/${e.student_id}/class-day`);
    assert.equal(r.status, 200);
    const d = r.data;
    assert.equal(d.today.id, today.id); assert.equal(d.today.status, 'Scheduled');
    assert.equal(d.today.start_ms, Date.parse('2030-05-14T19:30:00+05:30')); assert.equal(d.today.open_ms, Date.parse('2030-05-14T19:20:00+05:30'));
    assert.equal(d.last.topics, 'Letters ക ഖ'); assert.equal(d.last.homework, 'Write ക five times');
    assert.equal(d.next[0].scheduled_at.slice(0, 16), '2030-05-16T19:30');
    assert.ok(d.tips.topics.includes('Revision: Letters ക ഖ'), 'last class as revision');
    assert.ok(d.tips.homework.includes('Write ക five times'), 'the teacher\'s own recent homework');
    assert.equal(d.course.course, e.course); assert.ok(d.student.first);
    assert.equal((await T2.get(`/api/students/${e.student_id}/class-day`)).status, 404, 'another teacher\'s student');
    assert.equal((await M.get(`/api/students/${e.student_id}/class-day`)).status, 200);
    assert.equal((await T1.get('/api/students/999999/class-day')).status, 404);

    // Draft while teaching: no status, the class stays Scheduled.
    at('19:40');
    r = await T1.patch(`/api/classes/${today.id}`, { topics: 'ങ, ച', homework: 'Read page 12', parent_note: 'Great reading', rating_progress: 4 });
    assert.equal(r.status, 200);
    let row = await db.get('SELECT status, topics, rating_progress FROM classes WHERE id = ?', [today.id]);
    assert.deepEqual(row, { status: 'Scheduled', topics: 'ങ, ച', rating_progress: 4 });

    // Starting 7 minutes after the time works as usual; only the Manager sees it as a late start.
    at('19:37');
    r = await T1.post(`/api/classes/${today.id}/start`, { skip_reason: 'Testing' });
    assert.equal(r.status, 200);
    assert.equal(r.data.late, undefined, 'nothing about lateness to the teacher');
    const tl = (await M.get('/api/teachers')).data.find(t => t.id === teacherA);
    assert.ok(tl.late_starts >= 1); assert.equal(typeof tl.late_avg_min, 'number');
    assert.equal((await T1.get('/api/teachers')).status, 403, 'teachers don\'t see the Teachers list');
    r = await T1.get(`/api/students/${e.student_id}/class-day`);
    assert.ok(r.data.today.teacher_started_at); assert.equal(JSON.stringify(r.data).includes('late_start'), false);

    // Save the class: Completed with attendance.
    at('20:15');
    r = await T1.patch(`/api/classes/${today.id}`, { status: 'Completed', attendance: 'Present', topics: 'ങ, ച' });
    assert.equal(r.status, 200);
    r = await T1.get(`/api/students/${e.student_id}/class-day`);
    assert.equal(r.data.today.status, 'Completed', 'still today\'s class, now saved');
  } finally {
    delete process.env.NOW_OVERRIDE;
    if (todayWas === undefined) delete process.env.TODAY_OVERRIDE; else process.env.TODAY_OVERRIDE = todayWas;
    for (const id of made) {
      const c = await db.get('SELECT counted FROM classes WHERE id = ?', [id]);
      if (c && c.counted === 1) await db.run('UPDATE enrollments SET completed_classes = completed_classes - 1 WHERE id = ? AND completed_classes > 0', [e.id]);
      await db.run('DELETE FROM audit_log WHERE entity = ? AND entity_id = ?', ['class', id]).catch(() => {});
      await db.run('DELETE FROM classes WHERE id = ?', [id]);
    }
    await db.run(`DELETE FROM setup_checks WHERE day = '2030-05-14'`).catch(() => {});
  }
});
