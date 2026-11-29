'use strict';
// Today, after the course, at risk and join tracking, hot leads and teacher pipeline, family login, Demo time.
const h = require('./harness');
const { assert, path, pg, createDb, applyMigrations, applyAll, createApp, hashPassword, pw, client, M, S, T1, T2, anon, ctx } = h;
let base, db, pool, teacherA, teacherB, salesId, managerId, candA, candB, studentId, enrollment, classIds;
const test = h.sharedTest(
  () => ({ base, db, pool, teacherA, teacherB, salesId, managerId, candA, candB, studentId, enrollment, classIds } = ctx),
  () => Object.assign(ctx, { base, db, pool, teacherA, teacherB, salesId, managerId, candA, candB, studentId, enrollment, classIds }),
);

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
  const { ensureCourseMeet } = require('../../src/course-meet');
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
  const { createDemoDb } = require('../../src/db');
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
  const { demoContext } = require('../../src/demo-context');
  await demoContext.run({ demo: true }, async () => {
    assert.equal((await require('../../src/email').sendEmail(db, { to: 'a@b.c', subject: 's', text: 't' }, { force: true })).sent, false);
    await assert.rejects(require('../../src/google').deleteMeeting(db, {}, 'evt1'), /not available in Demo time/);
    await assert.rejects(require('../../src/razorpay').getLink('plink_x'), /not available in Demo time/);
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
