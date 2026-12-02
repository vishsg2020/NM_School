'use strict';
// Family login as an app: the Feedback tab (course feedback, leave choices, post-test, earlier ratings), class history,
// what is waiting; parent accounts (one record per family, kept up to date) and the Parents list for the Manager.
const h = require('./harness');
const { assert, ctx, M, S, client } = h;
const test = h.sharedTest(() => {}, () => {});

test('Family app: Feedback tab items, class history, parent accounts and the Parents list', async () => {
  const { db, base } = ctx;
  const T1 = client(); await T1.login('t1@x.in');
  // A registered family with a course (signed in through a fresh link).
  const e = await db.get(`SELECT e.*, c.phone, c.id AS cid FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
    WHERE e.status = 'Active' AND s.archived_at IS NULL AND c.phone IS NOT NULL ORDER BY e.id LIMIT 1`);
  const sid = e.student_id;
  const link = (await M.post(`/api/students/${sid}/family-link`, {})).data;
  const F = client();
  assert.equal((await F.post('/api/family/signin', { phone: e.phone, code: link.code })).status, 200);
  let kid = (await F.get('/api/family/me')).data.students.find(k => k.id === sid);
  assert.ok(kid.feedback, 'Feedback tab data'); assert.ok(Array.isArray(kid.history)); assert.equal(typeof kid.waiting, 'number');
  assert.ok(Array.isArray(kid.feedback.leave) && Array.isArray(kid.feedback.ratings));

  // A finished course: course feedback appears in the login (no separate link), once; after sending, it shows as sent.
  const keep = await db.get('SELECT total_classes, completed_classes FROM enrollments WHERE id = ?', [e.id]);
  await db.run('UPDATE enrollments SET completed_classes = total_classes WHERE id = ?', [e.id]);
  await db.run(`DELETE FROM feedback WHERE enrollment_id = ? AND kind = 'course'`, [e.id]);
  try {
    kid = (await F.get('/api/family/me')).data.students.find(k => k.id === sid);
    assert.ok(kid.feedback.course && kid.feedback.course.token, JSON.stringify(kid.feedback));
    assert.ok(kid.waiting >= 1, 'counted as waiting');
    const again = (await F.get('/api/family/me')).data.students.find(k => k.id === sid);
    assert.equal(again.feedback.course.token, kid.feedback.course.token, 'the same link, made once');
    const page = await fetch(`${base}/api/public/feedback/${kid.feedback.course.token}`);
    assert.equal(page.status, 200, 'opens the course feedback page');
    await db.run(`UPDATE feedback SET submitted_at = now_iso(), teacher_rating = 5 WHERE token = ?`, [kid.feedback.course.token]);
    kid = (await F.get('/api/family/me')).data.students.find(k => k.id === sid);
    assert.deepEqual([kid.feedback.course.done, kid.feedback.course.token], [true, null]);
  } finally {
    await db.run('UPDATE enrollments SET completed_classes = ? WHERE id = ?', [keep.completed_classes, e.id]);
  }

  // A post-test result shows on the Feedback tab.
  await db.run(`INSERT INTO post_tests (enrollment_id, teacher_id, status, done_on, score, level) VALUES (?, ?, 'Done', '2026-10-10', 77, 'Ready for the next level')
    ON CONFLICT (enrollment_id) DO UPDATE SET status = 'Done', score = 77, level = 'Ready for the next level'`, [e.id, e.teacher_id]);
  kid = (await F.get('/api/family/me')).data.students.find(k => k.id === sid);
  assert.deepEqual([kid.feedback.post_test.score, kid.feedback.post_test.level], [77, 'Ready for the next level']);
  await db.run('DELETE FROM post_tests WHERE enrollment_id = ?', [e.id]);

  // Parent accounts: every family with a student has a record; the family's own details keep it current.
  assert.equal((await T1.get('/api/parents')).status, 403);
  assert.equal((await S.get('/api/parents')).status, 403);
  let list = (await M.get('/api/parents')).data;
  const students = (await db.get(`SELECT COUNT(DISTINCT right(c.phone_norm, 9))::int AS n FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.archived_at IS NULL AND c.phone_norm IS NOT NULL`)).n;
  assert.ok(list.length >= students - 1 && list.length > 0, `${list.length} parents for ${students} numbers`);
  const fam = list.find(p => p.children.some(c => c.id === sid));
  assert.ok(fam && fam.phone && fam.last_login_at, 'the signed-in family');
  assert.ok(!('phone_norm' in fam));
  const prof = (await F.get(`/api/family/students/${sid}/profile`)).data;
  assert.equal((await F.put(`/api/family/students/${sid}/profile`, { ...prof, parent_name: 'Parent Account Test', email: 'parent.account@x.in', terms: true, events_optin: 'yes', events_channels: ['whatsapp'] })).status, 200);
  const row = await db.get(`SELECT * FROM families WHERE id = ?`, [fam.id]);
  assert.deepEqual([row.parent_name, row.email, row.events_optin, row.events_channels], ['Parent Account Test', 'parent.account@x.in', 'yes', 'whatsapp']);
  list = (await M.get('/api/parents?q=parent.account@')).data;
  assert.equal(list.length, 1); assert.equal(list[0].parent_name, 'Parent Account Test');
  assert.equal((await M.get('/api/parents?q=zzzz-nobody')).data.length, 0);

  // The family app: bottom menu and tabs; the staff profile gives out only the family login (and the monitor page).
  const js = await (await fetch(base + '/js/family.js')).text();
  for (const t of ['Home', 'Classes', 'Offers', 'Feedback', 'Me']) assert.ok(js.includes(`'${t}']`), t);
  assert.match(js, /fam-bar/); assert.match(js, /id="fam-fees"/, 'Fees opens from Me');
  const sp = await (await fetch(base + '/js/student-page.js')).text();
  assert.match(sp, /parts = ALL_PARTS/);
  const prof2 = await (await fetch(base + '/js/pages/students.js')).text();
  assert.doesNotMatch(prof2, /id="lk-page"|id="lk-rate"|id="lk-pay"|Copy course feedback link/);
});
