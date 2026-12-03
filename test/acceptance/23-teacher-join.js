'use strict';
// Teacher registration: the Manager adds a teacher with a name and WhatsApp number and makes a link with a code; the
// teacher fills in five steps (hours with the Regular 6-hours-a-day rule), uploads an ID proof only the Manager sees,
// and creates their login; they wait in Pipeline until Start teaching. The website list shows approved teachers only.
// Then My hours requests (Remove only where nothing is booked) and suggestions.
const h = require('./harness');
const { assert, ctx, M, S, client } = h;
const test = h.sharedTest(() => {}, () => {});

const JPEG = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 74, 70, 73, 70, 0, 1]).toString('base64');
const PDF = Buffer.from('%PDF-1.4\n% id proof\n').toString('base64');

test('Teacher registration: link and code, five steps, Pipeline review, website list, My hours, suggestions', async () => {
  const { db, base } = ctx;
  const T1 = client(); await T1.login('t1@x.in');

  // Quick add (Manager): name and WhatsApp number; starts in Pipeline; the link and code.
  assert.equal((await T1.post('/api/teachers/quick', { name: 'X', phone: '+919800000000' })).status, 403);
  assert.equal((await M.post('/api/teachers/quick', { name: 'No phone', phone: '12' })).status, 400);
  const q = await M.post('/api/teachers/quick', { name: 'Reg Teacher', phone: '+91 98470 55501', employment_type: 'Regular', send_link: true });
  assert.equal(q.status, 201, JSON.stringify(q.data));
  const tid = q.data.id; const code = q.data.link.code;
  assert.match(q.data.link.message, /teacher-join\?code=/); assert.match(q.data.link.message, /96452 09001/);
  let row = await db.get('SELECT * FROM teachers WHERE id = ?', [tid]);
  assert.deepEqual([row.pipeline, row.active, row.employment_type], [1, 0, 'Regular']);

  // A newer code stops the older one.
  const again = (await M.post(`/api/teachers/${tid}/registration-link`, {})).data;
  const F = client();
  assert.equal((await F.post('/api/teacher-join/start', { phone: '+91 98470 55501', code })).status, 400, 'old code stopped');
  assert.equal((await F.post('/api/teacher-join/start', { phone: '+91 90000 00000', code: again.code })).status, 400, 'wrong number');
  assert.equal((await F.get('/api/teacher-join/me')).status, 401);
  assert.equal((await F.post('/api/teacher-join/start', { phone: '9847055501', code: again.pretty })).status, 200, 'Indian number without +91 and the spaced code');
  const me = (await F.get('/api/teacher-join/me')).data;
  assert.equal(me.teacher.name, 'Reg Teacher'); assert.ok(!('id_proof' in me.teacher) && !('photo' in me.teacher));
  assert.equal(me.choices.regular_min_hours, 6);
  let list = (await M.get('/api/teachers')).data.find(t => t.id === tid);
  assert.ok(list.reg_sent_at && list.reg_opened_at && !list.registered_at); assert.ok(!('id_proof' in list));

  // Steps.
  assert.equal((await F.put('/api/teacher-join/step/about', { name: 'Reg Teacher', dob: '2024-01-01' })).status, 400, 'date of birth');
  assert.equal((await F.put('/api/teacher-join/step/about', { name: 'Reg Teacher', dob: '1990-04-12', location: 'Kochi, India', time_zone: 'Asia/Kolkata', address: 'Kochi 682036',
    qualifications: 'MA Malayalam', experience: '5–10 years', about: 'Stories and songs.' })).status, 200);
  assert.equal((await F.put('/api/teacher-join/step/teach', { levels: ['Starter', 'Nope'] })).status, 400);
  assert.equal((await F.put('/api/teacher-join/step/teach', { levels: ['Starter', 'Reader'], ages: ['8–12'], languages: ['English'], supports_1to1: true, supports_3to1: true, classes_per_day: '4–6 classes a day' })).status, 200);
  const hrs = (d, s, e) => ({ weekday: d, start_time: s, end_time: e });
  let r = await F.put('/api/teacher-join/step/hours', { hours: [hrs(1, '17:00', '22:00'), hrs(2, '17:00', '22:00')] });
  assert.equal(r.status, 400, 'Regular: 5 hours is too few'); assert.match(r.data.error, /Mon has 5 h/);
  r = await F.put('/api/teacher-join/step/hours', { hours: [hrs(1, '07:00', '08:00'), hrs(1, '08:00', '09:00'), hrs(1, '17:00', '21:00'), hrs(2, '06:00', '12:00')] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.teacher.hours.map(x => `${x.weekday} ${x.start_time}-${x.end_time}`), ['1 07:00-09:00', '1 17:00-21:00', '2 06:00-12:00'], 'touching times joined');
  assert.equal((await F.put('/api/teacher-join/step/website', { display_name: 'Reg Teacher', name_ml: 'ടീച്ചർ', web_bio: 'Bio', specialities: ['Story-telling'], show_on_website: true })).status, 200);
  assert.equal((await F.put('/api/teacher-join/file/photo', { mime: 'image/jpeg', data: PDF })).status, 400, 'not an image');
  assert.equal((await F.put('/api/teacher-join/file/photo', { mime: 'image/jpeg', data: JPEG })).status, 200);
  assert.equal((await F.put('/api/teacher-join/file/id_proof', { mime: 'application/pdf', data: PDF, name: 'aadhaar.pdf' })).status, 200);

  // Finish: terms, matching passwords; a login is made; they wait in Pipeline and can't sign in yet.
  assert.equal((await F.post('/api/teacher-join/finish', { email: 'reg.teacher@x.in', password: 'long-password-1', password2: 'long-password-1' })).status, 400, 'terms');
  assert.equal((await F.post('/api/teacher-join/finish', { terms: true, email: 'reg.teacher@x.in', password: 'long-password-1', password2: 'other-password-1' })).status, 400);
  assert.equal((await F.post('/api/teacher-join/finish', { terms: true, email: 't1@x.in', password: 'long-password-1', password2: 'long-password-1' })).status, 409, 'email taken');
  r = await F.post('/api/teacher-join/finish', { terms: true, parents_consent: true, email: 'reg.teacher@x.in', password: 'long-password-1', password2: 'long-password-1', suggestion: 'A worksheet group' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.active, false);
  row = await db.get('SELECT * FROM teachers WHERE id = ?', [tid]);
  assert.ok(row.registered_at && row.terms_at); assert.deepEqual([row.pipeline, row.active, row.email, row.parents_consent], [1, 0, 'reg.teacher@x.in', 1]);
  assert.ok(await db.get(`SELECT 1 AS x FROM users WHERE teacher_id = ? AND role = 'teacher' AND lower(email) = 'reg.teacher@x.in'`, [tid]));
  assert.ok(await db.get(`SELECT 1 AS x FROM teacher_suggestions WHERE teacher_id = ? AND source = 'registration'`, [tid]));
  assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE kind = 'teacher_registered' AND user_id = ?`, [ctx.managerId]));
  assert.equal((await F.get('/api/teacher-join/me')).status, 401, 'finished');
  assert.equal((await client().post('/api/teacher-join/start', { phone: '+919847055501', code: again.code })).status, 400, 'code used');
  const R = client(); assert.notEqual((await R.post('/api/login', { email: 'reg.teacher@x.in', password: 'long-password-1' })).status, 200, 'no sign-in while in Pipeline');

  // ID proof: Manager and Admin only.
  const idp = await M.raw(`/api/teachers/${tid}/id-proof`); assert.equal(idp.status, 200); assert.equal(idp.headers.get('content-type'), 'application/pdf');
  assert.equal((await S.raw(`/api/teachers/${tid}/id-proof`)).status, 403);
  assert.equal((await T1.raw(`/api/teachers/${tid}/id-proof`)).status, 403);

  // Website list: only teaching, said yes and approved.
  const pub = async () => (await (await fetch(`${base}/api/public/teachers`)).json()).map(t => t.id);
  assert.ok(!(await pub()).includes(tid));
  assert.equal((await S.put(`/api/teachers/${tid}/website`, { website_approved: true })).status, 403);
  assert.equal((await M.put(`/api/teachers/${tid}/website`, { website_approved: true })).status, 200);
  assert.ok(!(await pub()).includes(tid), 'not while in Pipeline');
  assert.equal((await M.post(`/api/teachers/${tid}/start`, {})).status, 200);
  const web = (await (await fetch(`${base}/api/public/teachers`, { headers: { Origin: 'https://www.nallamalayalam.in' } })));
  assert.equal(web.headers.get('access-control-allow-origin'), 'https://www.nallamalayalam.in');
  const mine = (await web.json()).find(t => t.id === tid);
  assert.ok(mine && mine.name === 'Reg Teacher' && mine.name_ml === 'ടീച്ചർ' && mine.photo);
  assert.ok(!JSON.stringify(mine).includes('98470'), 'no phone');
  assert.equal((await fetch(`${base}/api/public/teachers/${tid}/photo`)).status, 200);

  // My hours: the teacher signs in now; Remove only where nothing is booked; Regular keeps 6 hours a day.
  assert.equal((await R.post('/api/login', { email: 'reg.teacher@x.in', password: 'long-password-1' })).status, 200);
  assert.equal((await M.get('/api/my/hours')).status, 403, 'teachers only');
  const e = await db.get(`SELECT id FROM enrollments ORDER BY id LIMIT 1`);
  const cl = await db.get(`INSERT INTO classes (enrollment_id, teacher_id, format, scheduled_at, duration_min, created_by) VALUES (?, ?, '1:1', '2026-10-19T07:30', 40, ?) RETURNING id`, [e.id, tid, ctx.managerId]);
  try {
    let mh = (await R.get('/api/my/hours')).data;
    const morning = mh.hours.find(x => x.weekday === 1 && x.start_time === '07:00'); const evening = mh.hours.find(x => x.weekday === 1 && x.start_time === '17:00');
    assert.deepEqual([morning.booked, evening.booked], [1, 0]);
    assert.equal((await R.post('/api/my/hour-requests', { kind: 'remove', hour_id: morning.id })).status, 400, 'has classes');
    r = await R.post('/api/my/hour-requests', { kind: 'remove', hour_id: evening.id });
    assert.equal(r.status, 400, 'Regular: Mon would be under 6 hours'); assert.match(r.data.error, /6 hours/);
    assert.equal((await R.post('/api/my/hour-requests', { kind: 'add', weekday: 6, start_time: '07:00', end_time: '09:00' })).status, 400, 'Sat would have 2 hours');
    assert.equal((await R.post('/api/my/hour-requests', { kind: 'add', weekday: 1, start_time: '20:00', end_time: '22:00' })).status, 400, 'overlaps');
    const add = await R.post('/api/my/hour-requests', { kind: 'add', weekday: 6, start_time: '07:00', end_time: '13:00', reason: 'Saturdays free now' });
    assert.equal(add.status, 201);
    assert.equal((await M.get('/api/teacher-attention')).data.hour_requests >= 1, true);
    assert.equal((await S.post(`/api/hour-requests/${add.data.batch}/decide`, { approve: true })).status, 403);
    assert.equal((await M.post(`/api/hour-requests/${add.data.batch}/decide`, { approve: true })).status, 200);
    assert.ok(await db.get(`SELECT 1 AS x FROM teacher_hours WHERE teacher_id = ? AND weekday = 6 AND start_time = '07:00' AND end_time = '13:00'`, [tid]));
    assert.equal((await M.post(`/api/hour-requests/${add.data.batch}/decide`, { approve: true })).status, 400, 'decided once');
    // Freelance: no minimum. A removal is checked again when approved.
    await db.run(`UPDATE teachers SET employment_type = 'Freelance' WHERE id = ?`, [tid]);
    const rm = await R.post('/api/my/hour-requests', { kind: 'remove', hour_id: evening.id, reason: 'Evening college' });
    assert.equal(rm.status, 201);
    assert.equal((await R.post('/api/my/hour-requests', { kind: 'remove', hour_id: evening.id })).status, 400, 'asked already');
    const late = await db.get(`INSERT INTO classes (enrollment_id, teacher_id, format, scheduled_at, duration_min, created_by) VALUES (?, ?, '1:1', '2026-10-26T18:00', 40, ?) RETURNING id`, [e.id, tid, ctx.managerId]);
    assert.equal((await M.get('/api/hour-requests')).data.find(x => x.batch === rm.data.batch).booked, 1);
    r = await M.post(`/api/hour-requests/${rm.data.batch}/decide`, { approve: true });
    assert.equal(r.status, 400, 'booked since they asked');
    await db.run('DELETE FROM classes WHERE id = ?', [late.id]);
    assert.equal((await M.post(`/api/hour-requests/${rm.data.batch}/decide`, { approve: true, note: 'OK' })).status, 200);
    mh = (await R.get('/api/my/hours')).data;
    assert.ok(!mh.hours.some(x => x.weekday === 1 && x.start_time === '17:00'));
    assert.ok(mh.requests.some(x => x.batch === rm.data.batch && x.status === 'Approved' && x.note === 'OK'));
    // The same time on several days: one ask, approved together.
    const multi = await R.post('/api/my/hour-requests', { kind: 'add', weekdays: [3, 4], start_time: '13:00', end_time: '14:00' });
    assert.equal(multi.status, 201); assert.equal(multi.data.n, 2);
    const line = (await M.get('/api/hour-requests')).data.find(x => x.batch === multi.data.batch);
    assert.deepEqual(line.days, [3, 4]); assert.match(line.label, /^Wed, Thu 1:00 PM–2:00 PM$/);
    assert.equal((await M.post(`/api/hour-requests/${multi.data.batch}/decide`, { approve: true })).status, 200);
    assert.equal((await db.get(`SELECT COUNT(*)::int AS n FROM teacher_hours WHERE teacher_id = ? AND weekday IN (3, 4) AND start_time = '13:00'`, [tid])).n, 2);
    const wd = await R.post('/api/my/hour-requests', { kind: 'add', weekday: 0, start_time: '09:00', end_time: '10:00' });
    assert.equal((await R.del(`/api/my/hour-requests/${wd.data.batch}`)).status, 200);
  } finally { await db.run('DELETE FROM classes WHERE id = ?', [cl.id]); }

  // Suggestions: sent without a name, answered with a status and reply.
  assert.equal((await R.post('/api/my/suggestions', { body: '' })).status, 400);
  const sg = await R.post('/api/my/suggestions', { body: 'Rhymes video for warm-ups', topic: 'Classes & materials', anonymous: true });
  assert.equal(sg.status, 201);
  assert.equal((await T1.get('/api/suggestions')).status, 403);
  const all = (await M.get('/api/suggestions?status=New')).data;
  const it = all.suggestions.find(x => x.id === sg.data.id);
  assert.deepEqual([it.teacher_name, it.teacher_id], [null, null], 'no name for the Manager');
  assert.ok((await M.get('/api/teacher-attention')).data.suggestions >= 1);
  assert.equal((await M.patch(`/api/suggestions/${sg.data.id}`, { status: 'Planned', reply: 'Starting next week' })).status, 200);
  const back = (await R.get('/api/my/suggestions')).data.find(x => x.id === sg.data.id);
  assert.deepEqual([back.status, back.reply], ['Planned', 'Starting next week']);
  const ru = await db.get('SELECT id FROM users WHERE teacher_id = ?', [tid]);
  assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE user_id = ? AND kind = 'suggestion_answered'`, [ru.id]));
});
