'use strict';
// Graduation and post-test, per course level: ready once every class is done (or past the end date); the teacher of the
// course or the Manager marks it Graduated (the course becomes Completed); then the post-test is scheduled or its result
// added with the paper. The Graduated list, the ready flag on Students, and the Today cards.
const h = require('./harness');
const { assert, ctx, M, client } = h;
const test = h.sharedTest(() => {}, () => {});

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64');

test('Graduation: ready rules, teacher and Manager, post-test schedule and result, files, lists and Today', async () => {
  const { db, teacherA } = ctx;
  const T1 = client(); await T1.login('t1@x.in');
  const T2 = client(); await T2.login('t2@x.in');
  const e = await db.get(`SELECT e.*, s.id AS sid FROM enrollments e JOIN students s ON s.id = e.student_id
    WHERE e.status = 'Active' AND e.teacher_id = ? AND s.archived_at IS NULL ORDER BY e.id LIMIT 1`, [teacherA]);
  assert.ok(e, 'an active enrollment with teacher A');
  const keep = { total: e.total_classes, done: e.completed_classes, end: e.end_date, status: e.status };
  const left = await db.all(`SELECT id FROM classes WHERE enrollment_id = ? AND status = 'Scheduled'`, [e.id]);
  const url = p => `/api/enrollments/${e.id}${p}`;
  try {
    // Not ready yet.
    await db.run('UPDATE enrollments SET total_classes = 10, completed_classes = 4, end_date = ? WHERE id = ?', ['2099-01-01', e.id]);
    let r = await T1.get(url('/graduation'));
    assert.equal(r.status, 200); assert.equal(r.data.enrollment.ready, false);
    assert.equal((await T1.post(url('/graduate'), {})).status, 400);
    assert.equal((await T2.get(url('/graduation'))).status, 404, 'another teacher\'s course');

    // All classes done, but one is still on the calendar → 409 until it is recorded or cancelled.
    await db.run('UPDATE enrollments SET completed_classes = 10 WHERE id = ?', [e.id]);
    const extra = await db.get(`INSERT INTO classes (enrollment_id, teacher_id, format, scheduled_at, duration_min, status, created_by)
      VALUES (?, ?, '1:1', '2099-02-01T19:00', 40, 'Scheduled', ?) RETURNING id`, [e.id, teacherA, ctx.managerId]);
    r = await T1.get(url('/graduation'));
    assert.equal(r.data.enrollment.ready, true); assert.ok(r.data.enrollment.scheduled_left >= 1);
    const list = (await M.get('/api/students?status=active')).data.find(x => x.enrollment_id === e.id);
    assert.equal(list.ready_to_graduate, true, 'Students list shows Ready to graduate');
    const today = JSON.stringify((await M.get('/api/today')).data);
    assert.ok(today.includes('Ready to graduate'), 'Today card for the Manager');
    r = await T1.post(url('/graduate'), {});
    assert.equal(r.status, 409); assert.equal(r.data.code, 'CLASSES_LEFT');
    await db.run(`UPDATE classes SET status = 'Cancelled' WHERE enrollment_id = ? AND status = 'Scheduled'`, [e.id]);

    // Post-test before graduation is refused.
    assert.equal((await T1.put(url('/post-test'), { mode: 'schedule', scheduled_at: '2099-03-01T18:30', teacher_id: teacherA })).status, 400);

    // The teacher graduates the student: course Completed.
    r = await T1.post(url('/graduate'), {});
    assert.equal(r.status, 200);
    assert.ok(r.data.enrollment.graduated_at); assert.equal(r.data.enrollment.status, 'Completed');
    assert.equal((await T1.post(url('/graduate'), {})).status, 400, 'twice');
    // A graduated course counts as finished for the course-complete message (even with classes not used).
    assert.equal((await M.get(`/api/enrollments/${e.id}/after-course`)).data.finished, true);
    assert.equal((await db.get(`SELECT COUNT(*)::int AS n FROM audit_events WHERE entity = 'enrollment' AND entity_id = ? AND action = 'graduated'`, [e.id])).n, 1);

    // Schedule the post-test, then it shows on Today for its teacher on the day.
    r = await T1.put(url('/post-test'), { mode: 'schedule', scheduled_at: '2026-10-15T18:30', teacher_id: teacherA });
    assert.equal(r.status, 200); assert.equal(r.data.post_test.status, 'Scheduled');
    assert.ok(JSON.stringify((await T1.get('/api/today')).data).includes('Post-test'), 'Today card for the teacher');
    assert.equal((await T1.put(url('/post-test'), { mode: 'schedule', scheduled_at: 'soon', teacher_id: teacherA })).status, 400);

    // The result: level required, no future date, score 0–100.
    assert.equal((await T1.put(url('/post-test'), { mode: 'result', done_on: '2026-10-15', score: 82 })).status, 400, 'level required');
    assert.equal((await T1.put(url('/post-test'), { mode: 'result', done_on: '2099-01-01', level: 'Course finished' })).status, 400, 'future');
    assert.equal((await T1.put(url('/post-test'), { mode: 'result', done_on: '2026-10-15', score: 140, level: 'Course finished' })).status, 400, 'score');
    r = await T1.put(url('/post-test'), { mode: 'result', done_on: '2026-10-15', score: 82, level: 'Ready for the next level', notes: 'Reads two-letter words' });
    assert.equal(r.status, 200);
    assert.deepEqual([r.data.post_test.status, r.data.post_test.score, r.data.post_test.level, r.data.post_test.scheduled_at.slice(0, 10)],
      ['Done', 82, 'Ready for the next level', '2026-10-15']);

    // The paper: upload, view (teacher of the course and Manager only), remove.
    assert.equal((await T1.post(url('/post-test/files'), { filename: 'x.pdf', mime: 'application/pdf', data: Buffer.from('nope').toString('base64') })).status, 400);
    r = await T1.post(url('/post-test/files'), { filename: 'paper.pdf', mime: 'application/pdf', data: PDF });
    assert.equal(r.status, 201);
    const fid = r.data.id;
    assert.equal((await T1.get(url('/graduation'))).data.files.length, 1);
    assert.equal((await T1.get(`/api/files/${fid}`)).status, 200);
    assert.equal((await M.get(`/api/files/${fid}`)).status, 200);
    assert.equal((await T2.get(`/api/files/${fid}`)).status, 404, 'another teacher');
    assert.equal((await T2.del(url(`/post-test/files/${fid}`))).status, 404);
    assert.equal((await T1.del(url(`/post-test/files/${fid}`))).status, 200);

    // The Graduated list: the Manager sees it; teacher A sees their own; teacher B doesn't.
    let g = (await M.get('/api/graduates')).data.find(x => x.id === e.id);
    assert.ok(g); assert.equal(g.pt_status, 'Done'); assert.equal(g.pt_score, 82);
    assert.ok((await T1.get('/api/graduates')).data.some(x => x.id === e.id));
    assert.equal((await T2.get('/api/graduates')).data.some(x => x.id === e.id), false);
    g = (await M.get('/api/graduates?q=zzzz-nobody')).data;
    assert.equal(g.length, 0);

    // Undo: Manager only, with a reason; back to Active.
    assert.equal((await T1.post(url('/ungraduate'), { reason: 'x' })).status, 403);
    assert.equal((await M.post(url('/ungraduate'), {})).status, 400, 'reason required');
    r = await M.post(url('/ungraduate'), { reason: 'Marked by mistake' });
    assert.equal(r.status, 200); assert.equal(r.data.enrollment.graduated_at, null); assert.equal(r.data.enrollment.status, 'Active');

    // The Manager can graduate too, and the class page offers it.
    r = await M.post(url('/graduate'), {});
    assert.equal(r.status, 200);
    const cd = (await T1.get(`/api/students/${e.sid}/class-day`)).data;
    assert.ok(cd.grad_ids.includes(e.id), 'class page offers the graduated course');
    assert.ok(extra.id);
  } finally {
    await db.run('DELETE FROM post_tests WHERE enrollment_id = ?', [e.id]);
    await db.run(`DELETE FROM classes WHERE enrollment_id = ? AND scheduled_at = '2099-02-01T19:00'`, [e.id]);
    if (left.length) await db.run(`UPDATE classes SET status = 'Scheduled' WHERE id = ANY(?::int[])`, [left.map(x => x.id)]);
    await db.run('UPDATE enrollments SET total_classes = ?, completed_classes = ?, end_date = ?, status = ?, graduated_at = NULL, graduated_by = NULL WHERE id = ?',
      [keep.total, keep.done, keep.end, keep.status, e.id]);
  }
});
