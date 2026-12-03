'use strict';
// Report card with the post-test: the teacher rates the skills and writes strengths / work on next / next step; the
// Manager approves before the family sees it; an edit after approval waits again while the family keeps the approved copy.
const h = require('./harness');
const { assert, ctx, M } = h;
const test = h.sharedTest(() => {}, () => {});

test('Report card: teacher ratings, Manager approval, family sees only the approved copy, never team notes', async () => {
  const { db, teacherA } = ctx;
  const TA = h.client(); await TA.login('t1@x.in');
  const phone = '95' + Math.floor(1e7 + Math.random() * 8e7);
  const c = (await M.post('/api/candidates', { first_name: 'Card', last_name: 'Kid', age: 30, sales_rep_id: ctx.salesId, onboarding: 'direct', target_at: '2026-10-16T17:00', phone })).data;
  let r = await M.post('/api/admissions', { candidate_id: c.id, idempotency_key: 'rc-1', course: 'Starter', class_mode: '1:1', slot_days: [2], slot_time: '11:00', total_classes: 2,
    teacher_id: teacherA, start_date: '2026-09-01', total_fee: 600, advance: { amount: 300, status: 'Pending', date: '2026-09-01' }, final: { amount: 300, status: 'Pending', date: '2026-09-20' } });
  assert.equal(r.status, 201, JSON.stringify(r.data)); const e = r.data;
  await db.run('UPDATE enrollments SET completed_classes = total_classes WHERE id = ?', [e.id]);
  r = await TA.post(`/api/enrollments/${e.id}/graduate`, {}); assert.equal(r.status, 200, JSON.stringify(r.data));

  const base = { mode: 'result', done_on: '2026-10-14', score: 82, level: 'Ready for the next level', notes: 'team secret' };
  assert.equal((await TA.put(`/api/enrollments/${e.id}/post-test`, { ...base, ratings: { speaking: 6 } })).status, 400);
  r = await TA.put(`/api/enrollments/${e.id}/post-test`, { ...base, ratings: { speaking: 4, reading: 3, bogus: 5 }, strengths: 'Loves rhymes', work_next: 'ഴ and ള', next_step: 'Reader' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  let pt = r.data.post_test;
  assert.equal(pt.card_status, 'waiting'); assert.deepEqual(pt.ratings, { speaking: 4, reading: 3 }); assert.equal(pt.shared, null);
  assert.ok(r.data.skills.length === 7 && r.data.next_steps.includes('Reader'));
  const bell = await db.get(`SELECT title FROM notifications WHERE user_id = ? AND kind = 'report_card' ORDER BY id DESC LIMIT 1`, [ctx.managerId]);
  assert.match(bell.title, /Report card to approve: Card Kid/);
  // One form: it is also the end-of-course report.
  const en = await db.get('SELECT final_report, next_level FROM enrollments WHERE id = ?', [e.id]);
  assert.match(en.final_report, /Strengths: Loves rhymes/); assert.equal(en.next_level, 'Reader');

  // The family sees nothing until the Manager approves.
  const link = (await M.post(`/api/students/${e.student_id}/family-link`, {})).data;
  const F = h.client(); assert.equal((await F.post('/api/family/signin', { phone, code: link.code })).status, 200);
  const kid = async () => (await F.get('/api/family/me')).data.students.find(s => s.id === e.student_id);
  assert.equal((await kid()).feedback.report, null);
  assert.equal((await TA.post(`/api/enrollments/${e.id}/report-card/approve`, {})).status, 403, 'only the Manager approves');
  r = await M.post(`/api/enrollments/${e.id}/report-card/approve`, {});
  assert.equal(r.status, 200); assert.equal(r.data.post_test.card_status, 'approved');
  let rep = (await kid()).feedback.report;
  assert.equal(rep.strengths, 'Loves rhymes'); assert.equal(rep.score, 82); assert.equal(rep.ratings.speaking, 4); assert.equal(rep.next_step, 'Reader');
  assert.doesNotMatch(JSON.stringify((await F.get('/api/family/me')).data), /team secret/, 'team notes never reach the family');
  assert.equal((await M.post(`/api/enrollments/${e.id}/report-card/approve`, {})).status, 400, 'already approved');

  // An edit after approval waits again; the family keeps the approved copy until then.
  r = await TA.put(`/api/enrollments/${e.id}/post-test`, { ...base, ratings: { speaking: 5 }, strengths: 'Reads two-letter words', work_next: 'ഴ', next_step: 'Reader' });
  assert.equal(r.data.post_test.card_status, 'waiting'); assert.equal(r.data.post_test.shared.strengths, 'Loves rhymes');
  assert.equal((await kid()).feedback.report.strengths, 'Loves rhymes');
  await M.post(`/api/enrollments/${e.id}/report-card/approve`, {});
  rep = (await kid()).feedback.report; assert.equal(rep.strengths, 'Reads two-letter words'); assert.equal(rep.ratings.speaking, 5);
  // The Manager's own save is the approval.
  r = await M.put(`/api/enrollments/${e.id}/post-test`, { ...base, strengths: 'Manager wrote this', next_step: 'Reader' });
  assert.equal(r.data.post_test.card_status, 'approved'); assert.equal((await kid()).feedback.report.strengths, 'Manager wrote this');

  // The demo can rate the starting level too (shown as progress on the report card).
  const dc = (await M.post('/api/candidates', { age: 25, student_name: 'Pre Rated', phone: '94' + Math.floor(1e7 + Math.random() * 8e7), pretest_teacher_id: teacherA })).data;
  assert.equal((await M.put(`/api/candidates/${dc.id}/result`, { recommended_course: 'Starter', assessment: 'ok', admission_status: 'Confirmed', ratings: { speaking: 0 } })).status, 400);
  r = await M.put(`/api/candidates/${dc.id}/result`, { recommended_course: 'Starter', assessment: 'ok', admission_status: 'Confirmed', ratings: { speaking: 2, effort: 5 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(JSON.parse((await db.get('SELECT ratings FROM pretest_results WHERE candidate_id = ?', [dc.id])).ratings), { speaking: 2 });
});
