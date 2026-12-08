'use strict';
// My profile: a teacher's personal details save at once; About, what they teach, the website card and photos wait for the
// Manager (one waiting change per part; a newer one replaces it). The Manager sees a Today card, approves or declines
// (a note is needed to decline); the teacher is told. Phone and sign-in email can't be changed here. A new ID proof saves
// at once and the teacher can't open it.
const h = require('./harness');
const { assert, M, client, pw } = h;
const test = h.sharedTest(() => {}, () => {});
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a5e10000000049454e44ae426082', 'hex').toString('base64');

test('teachers edit their profile; the photo, About, teaching and website changes wait for the Manager', async () => {
  const hours = [1, 2, 3, 4, 5, 6].map(d => ({ weekday: d, start_time: '09:00', end_time: '17:00' }));
  const tid = (await M.post('/api/teachers', { name: 'Priya Profile', phone: '+91 90000 11122', employment_type: 'Regular', supports_1to1: true, hours })).data.id;
  assert.equal((await M.post('/api/users', { name: 'Priya Profile', email: 'pp@x.in', password: pw, role: 'teacher', teacher_id: tid })).status, 201);
  const T = client(); await T.login('pp@x.in');

  let r = await T.get('/api/my/profile');
  assert.equal(r.status, 200); assert.equal(r.data.email, 'pp@x.in'); assert.equal(r.data.teacher.phone, '+91 90000 11122');
  assert.ok(r.data.choices.levels.includes('Starter'));
  assert.equal((await M.get('/api/my/profile')).status, 403, 'teachers only');

  // Personal details: saved at once (the sign-in name follows the new name).
  r = await T.put('/api/my/profile/personal', { name: 'Priya P', location: 'Kochi, India', time_zone: 'India', address: '1 MG Road', qualifications: 'MA', phone: '000', email: 'x@y.z' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.ok(r.data.changed.includes('name'));
  r = await T.get('/api/my/profile');
  assert.equal(r.data.teacher.name, 'Priya P'); assert.equal(r.data.teacher.location, 'Kochi, India');
  assert.equal(r.data.teacher.phone, '+91 90000 11122', 'phone is not changed here'); assert.equal(r.data.email, 'pp@x.in');
  assert.equal((await T.put('/api/my/profile/personal', { name: '' })).status, 400);
  assert.equal((await T.put('/api/my/profile/personal', { name: 'Priya P', dob: '2020-01-01' })).status, 400);

  // About: waits for the Manager; nothing changes yet. A second ask replaces the first.
  assert.equal((await T.post('/api/my/profile/requests', { section: 'about', experience: 'Over 10 years', about: 'First try' })).status, 201);
  r = await T.post('/api/my/profile/requests', { section: 'about', experience: '5–10 years', about: 'I teach with stories.' });
  assert.equal(r.status, 201, JSON.stringify(r.data)); const aboutId = r.data.id;
  r = await T.get('/api/my/profile');
  assert.equal(r.data.teacher.about, null, 'not changed until approved');
  const waiting = r.data.requests.filter(x => x.status === 'Waiting');
  assert.equal(waiting.length, 1); assert.deepEqual(waiting[0].rows.map(x => x.label).sort(), ['About', 'Experience']);
  assert.equal(waiting[0].rows.find(x => x.label === 'About').after, 'I teach with stories.');
  assert.equal((await T.post('/api/my/profile/requests', { section: 'about', experience: '5–10 years', about: null })).status, 201, 'only the experience differs');
  r = await T.get('/api/my/profile');
  const only = r.data.requests.find(x => x.status === 'Waiting');
  assert.deepEqual(only.rows.map(x => x.field), ['experience']);
  assert.equal((await T.del(`/api/my/profile/requests/${only.id}`)).status, 200);
  assert.equal((await T.post('/api/my/profile/requests', { section: 'about', experience: null, about: null })).status, 400, 'nothing changed');
  assert.equal((await T.post('/api/my/profile/requests', { section: 'about', experience: 'Forever' })).status, 400);
  r = await T.post('/api/my/profile/requests', { section: 'about', experience: '5–10 years', about: 'I teach with stories.' }); assert.equal(r.status, 201);
  const about2 = r.data.id; assert.notEqual(about2, aboutId);

  // What you teach and a new photo.
  r = await T.post('/api/my/profile/requests', { section: 'teach', levels: ['Starter', 'Reader'], ages: ['4–7'], languages: ['English'], supports_1to1: true, supports_3to1: true, classes_per_day: '4–6 classes a day' });
  assert.equal(r.status, 201, JSON.stringify(r.data)); const teachId = r.data.id;
  r = await T.put('/api/my/profile/file/photo', { mime: 'image/png', data: png }); assert.equal(r.status, 201); const photoId = r.data.id;
  assert.equal((await T.put('/api/my/profile/file/photo', { mime: 'image/png', data: Buffer.from('nope').toString('base64') })).status, 400);
  assert.equal((await T.raw(`/api/my/profile/requests/${photoId}/file`)).status, 200);
  assert.equal((await T.raw('/api/my/profile/photo/photo')).status, 404, 'no current photo yet');

  // The Manager: a Today card for each waiting change, the review, approve and decline.
  const today = (await M.get('/api/today')).data;
  const cards = (today.items || today).filter(x => x.action && x.action.type === 'profile');
  assert.equal(cards.length, 3); assert.ok(cards.every(x => x.title === 'Priya P'));
  assert.equal((await T.get(`/api/profile-requests/${about2}`)).status, 403);
  r = await M.get(`/api/profile-requests/${about2}`); assert.equal(r.status, 200); assert.equal(r.data.part, 'About you');
  assert.equal((await M.post(`/api/profile-requests/${teachId}/decide`, { approve: false })).status, 400, 'a note is needed to decline');
  assert.equal((await M.post(`/api/profile-requests/${teachId}/decide`, { approve: false, note: 'Groups later, please' })).status, 200);
  assert.equal((await M.post(`/api/profile-requests/${teachId}/decide`, { approve: true })).status, 400, 'already decided');
  assert.equal((await M.post(`/api/profile-requests/${about2}/decide`, { approve: true })).status, 200);
  assert.equal((await M.post(`/api/profile-requests/${photoId}/decide`, { approve: true })).status, 200);
  r = await T.get('/api/my/profile');
  assert.equal(r.data.teacher.about, 'I teach with stories.'); assert.equal(r.data.teacher.experience, '5–10 years');
  assert.equal(r.data.teacher.levels, null, 'declined: unchanged'); assert.equal(r.data.teacher.has_photo, true);
  assert.equal(r.data.requests.find(x => x.id === teachId).note, 'Groups later, please');
  assert.equal((await T.raw('/api/my/profile/photo/photo')).status, 200);
  const notes = (await T.get('/api/notifications')).data;
  const titles = (notes.items || notes.rows || notes).map(n => n.title);
  assert.ok(titles.some(x => /Approved: your about you change/.test(x)), JSON.stringify(titles));
  assert.ok(titles.some(x => /Not approved: your what you teach change/.test(x)));

  // Website card goes through the same way.
  r = await T.post('/api/my/profile/requests', { section: 'website', display_name: 'Priya Teacher', specialities: ['Story-telling'], show_on_website: true });
  assert.equal(r.status, 201); assert.equal((await M.post(`/api/profile-requests/${r.data.id}/decide`, { approve: true })).status, 200);
  assert.equal((await T.get('/api/my/profile')).data.teacher.display_name, 'Priya Teacher');

  // A new ID proof saves at once; the teacher can't open it.
  assert.equal((await T.put('/api/my/profile/file/id_proof', { mime: 'image/png', data: png, name: 'aadhaar.png' })).status, 200);
  assert.equal((await T.get('/api/my/profile')).data.teacher.has_id_proof, true);
  assert.equal((await T.raw(`/api/teachers/${tid}/id-proof`)).status, 403);
  assert.equal((await M.raw(`/api/teachers/${tid}/id-proof`)).status, 200);
});
