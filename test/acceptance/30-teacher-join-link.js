'use strict';
// Teacher registration link like the family sign-in: the page shows the number with only its country code and the
// teacher types its last 4 digits; the same link again carries on where they stopped (on a new phone after the digits);
// after finishing the link says so. Also: a larger photo from the family app is accepted (it used to hit the size limit).
const h = require('./harness');
const { assert, ctx, M, client } = h;
const test = h.sharedTest(() => {}, () => {});

test('Teacher registration link: last 4 digits, carry on where they stopped, finished link; family photo size', async () => {
  const { db } = ctx;
  const q = (await M.post('/api/teachers/quick', { name: 'Link Teacher', phone: '+91 98470 66123', employment_type: 'Freelance', send_link: true })).data;
  const code = q.link.code;

  // The link page: country code and dots only.
  const A = client();
  let r = await A.get(`/api/teacher-join/link?code=${code}`);
  assert.equal(r.data.state, 'ok'); assert.equal(r.data.name, 'Link'); assert.ok(r.data.number.startsWith('+91 ')); assert.ok(!/\d{2,}/.test(r.data.number.slice(4)));
  assert.equal((await A.get('/api/teacher-join/link?code=NOPE1234')).data.state, 'unknown');

  // Last 4 digits.
  assert.equal((await A.post('/api/teacher-join/start', { code, last4: '61' })).status, 400);
  r = await A.post('/api/teacher-join/start', { code, last4: '6124' });
  assert.equal(r.status, 400); assert.match(r.data.error, /last 4 digits/);
  assert.equal((await A.post('/api/teacher-join/start', { code, last4: '6123' })).status, 200);
  let me = (await A.get('/api/teacher-join/me')).data; assert.equal(me.steps_done, 0);

  // Save two steps; the same link again on this phone: signed in, carry on at step 3.
  assert.equal((await A.put('/api/teacher-join/step/about', { name: 'Link Teacher' })).status, 200);
  assert.equal((await A.put('/api/teacher-join/step/teach', { levels: ['Starter'], supports_1to1: true })).status, 200);
  assert.equal((await A.put('/api/teacher-join/step/about', { name: 'Link Teacher' })).status, 200, 'saving an earlier step again');
  r = await A.get(`/api/teacher-join/link?code=${code}`);
  assert.equal(r.data.state, 'signed_in'); assert.equal(r.data.steps_done, 2);
  assert.equal((await A.post('/api/teacher-join/start', { code, last4: '6123' })).data.already, true);

  // A new phone: asks for the digits, then carries on there; the first phone is signed out of the registration.
  const B = client();
  assert.equal((await B.get(`/api/teacher-join/link?code=${code}`)).data.state, 'ok');
  assert.equal((await B.post('/api/teacher-join/start', { code, last4: '6123' })).status, 200);
  assert.equal((await B.get('/api/teacher-join/me')).data.steps_done, 2);
  assert.equal((await A.get('/api/teacher-join/me')).status, 401);

  // Finished: the link says so (on any phone).
  assert.equal((await B.put('/api/teacher-join/step/hours', { hours: [{ weekday: 1, start_time: '17:00', end_time: '19:00' }] })).status, 200);
  r = await B.post('/api/teacher-join/finish', { terms: true, email: 'link.teacher@x.in', password: 'long-password-1', password2: 'long-password-1' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await B.get(`/api/teacher-join/link?code=${code}`)).data.state, 'finished');
  assert.equal((await client().get(`/api/teacher-join/link?code=${code}`)).data.state, 'finished');
  assert.equal((await client().post('/api/teacher-join/start', { code, last4: '6123' })).status, 400);

  // The whole number still works on a new link.
  const l2 = (await M.post('/api/teachers/quick', { name: 'Typed Teacher', phone: '+971 50 123 9876', send_link: true })).data.link;
  assert.equal((await client().post('/api/teacher-join/start', { code: l2.code, phone: '+971501239876' })).status, 200);

  // Family photo: ~400 KB arrives as ~540 KB of base64 (over the old 200 KB limit for requests).
  const e = await db.get(`SELECT e.student_id FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
    WHERE e.status = 'Active' AND s.archived_at IS NULL AND c.phone IS NOT NULL ORDER BY e.id DESC LIMIT 1`);
  const ph = await db.get(`SELECT c.phone_norm FROM students s JOIN candidates c ON c.id = s.candidate_id WHERE s.id = ?`, [e.student_id]);
  const link = (await M.post(`/api/students/${e.student_id}/family-link`, {})).data;
  const F = client();
  assert.equal((await F.post('/api/family/signin', { code: link.code, last4: String(ph.phone_norm).replace(/\D/g, '').slice(-4) })).status, 200);
  const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400 * 1024, 7)]).toString('base64');
  r = await F.post(`/api/family/students/${e.student_id}/photo`, { mime: 'image/jpeg', data: big });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal((await F.get(`/api/family/students/${e.student_id}/photo`)).status, 200);
});
