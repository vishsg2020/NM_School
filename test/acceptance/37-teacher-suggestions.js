'use strict';
// Teachers' suggestions (Dec 2026): study books before class 1 (a Today card), a gap between a teacher's classes (a booking
// warning, set by the Admin), the family device check (a link, no login, results on the candidate and student pages),
// and the Teacher kit (learning aids teachers can suggest, the Meet background and logo, the Admin's switch) with the
// onboarding checklist for a new teacher.
const h = require('./harness');
const { assert, ctx, M, S, client, anon, pw } = h;
const test = h.sharedTest(() => {}, () => {});
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a5e10000000049454e44ae426082', 'hex').toString('base64');
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64');

test('Books not sent before class 1, the gap between classes, and the family device check', async () => {
  const { db, salesId } = ctx;
  const hours = [1, 2, 3, 4, 5, 6].map(d => ({ weekday: d, start_time: '15:00', end_time: '21:00' }));
  const T = (await M.post('/api/teachers', { name: 'Gita Gap', employment_type: 'Freelance', supports_1to1: true, hours })).data.id;
  const cand = async (first, phone) => { const x = await S.post('/api/candidates', { last_name: 'Kit', first_name: first, age: 30, phone, sales_rep_id: salesId, onboarding: 'direct', target_at: '2026-10-16T17:00' }); assert.equal(x.status, 201, JSON.stringify(x.data)); return x.data; };
  const adm = (cid, key, extra = {}) => ({ candidate_id: cid, course: 'Starter', class_mode: '1:1', teacher_id: T, start_date: '2026-10-19', slot_days: [1, 3], slot_time: '17:00',
    total_classes: 10, total_fee: 2250, idempotency_key: key, plan: [{ amount: 2250, status: 'Pending', date: '2026-10-19' }], ...extra });

  // Books: classes start in 4 days and the books aren't sent -> a card on Today until they are.
  const c1 = await cand('Bina', '+91 98470 40001');
  let r = await M.post('/api/admissions', adm(c1.id, 'kit-1', { send_material: true, material_address: 'Thilakam House, Poonkunnam, Thrissur 680002' }));
  assert.equal(r.status, 201, JSON.stringify(r.data)); const e1 = r.data;
  let today = (await M.get('/api/today')).data;
  let card = today.items.find(i => i.label === 'Books not sent' && i.action.id === e1.id);
  assert.ok(card, 'Books not sent card'); assert.match(card.sub, /Class 1 on 19 Oct · in 4 days/); assert.match(card.sub, /Thrissur/);
  assert.equal(card.action.type, 'material');
  assert.equal((await M.patch(`/api/enrollments/${e1.id}/material`, { status: 'Sent', reference: 'DTDC 123' })).status, 200);
  today = (await M.get('/api/today')).data;
  assert.ok(!today.items.some(i => i.label === 'Books not sent' && i.action.id === e1.id), 'gone once sent');

  // Gap: the same teacher at 17:00 (30 min) and 17:30 -> warning; 17:40 is fine. The Admin can change the gap.
  const c2 = await cand('Chitra', '+91 98470 40002');
  const e2 = (await M.post('/api/admissions', adm(c2.id, 'kit-2'))).data;
  assert.equal((await M.post('/api/classes', { enrollment_id: e1.id, scheduled_at: '2026-10-19T17:00', duration_min: 30 })).status, 201);
  r = await M.post('/api/classes', { enrollment_id: e2.id, scheduled_at: '2026-10-19T17:30', duration_min: 30 });
  assert.equal(r.status, 409); assert.equal(r.data.code, 'NEEDS_ACK');
  assert.match(JSON.stringify(r.data), /Too close to another class.*ends at 17:30 and this one starts at 17:30.*10 minutes.*17:40 would leave the gap/);
  r = await M.post('/api/classes', { enrollment_id: e2.id, scheduled_at: '2026-10-19T16:25', duration_min: 30 });
  assert.equal(r.status, 409, 'ends 5 minutes before the next class'); assert.match(JSON.stringify(r.data), /next class .* starts at 17:00/);
  assert.equal((await M.post('/api/classes', { enrollment_id: e2.id, scheduled_at: '2026-10-19T17:40', duration_min: 30 })).status, 201);
  const Mg = client();
  assert.equal((await M.post('/api/users', { name: 'Kit Manager', email: 'kitm@x.in', password: pw, role: 'manager' })).status, 201);
  await Mg.login('kitm@x.in');
  assert.equal((await Mg.put('/api/settings/teachers', { class_gap_min: 0 })).status, 403, 'the Admin sets the gap');
  assert.equal((await M.put('/api/settings/teachers', { class_gap_min: 0 })).status, 200);
  assert.equal((await M.post('/api/classes', { enrollment_id: e1.id, scheduled_at: '2026-10-21T17:00', duration_min: 30 })).status, 201);
  assert.equal((await M.post('/api/classes', { enrollment_id: e2.id, scheduled_at: '2026-10-21T17:30', duration_min: 30 })).status, 201, 'no gap needed: back to back is fine');
  assert.equal((await M.put('/api/settings/teachers', { class_gap_min: 10 })).status, 200);

  // Device check: Sales sends the link; the family opens it (no login) and sends the results.
  r = await S.post(`/api/candidates/${c2.id}/device-check`, {});
  assert.equal(r.status, 200, JSON.stringify(r.data)); const tok = r.data.token;
  assert.match(r.data.message, new RegExp(`/d/${tok}`)); assert.match(r.data.message, /Chitra/); assert.equal(r.data.phone, '+91 98470 40002');
  assert.equal((await S.post(`/api/candidates/${c2.id}/device-check`, {})).data.token, tok, 'the same link again');
  r = await anon.get(`/api/public/device-check/${tok}`);
  assert.equal(r.status, 200); assert.equal(r.data.student, 'Chitra'); assert.equal(r.data.done_at, null);
  assert.equal((await anon.get('/api/public/device-check/nope')).status, 404);
  assert.equal((await anon.raw(`/api/public/device-check/${tok}/speedtest`)).status, 200);
  assert.equal((await anon.post(`/api/public/device-check/${tok}`, { result: 'great' })).status, 400);
  r = await anon.post(`/api/public/device-check/${tok}`, { result: 'tips', checks: { camera: { s: 'ok', text: '1280×720' }, internet: { s: 'tip', text: '2.1 Mbps · 180 ms: video may freeze' }, device: { s: 'tip', text: 'Phone, small screen' }, evil: { s: 'ok', text: 'x' } },
    info: { device: 'Phone', mbps: '2.1', headphones: 'yes' } });
  assert.equal(r.status, 200);
  r = await M.get(`/api/candidates/${c2.id}/device-check`);
  assert.equal(r.data.result, 'tips'); assert.ok(r.data.done_at); assert.equal(r.data.details.checks.internet.s, 'tip');
  assert.ok(!r.data.details.checks.evil, 'only known checks are kept'); assert.equal(r.data.details.info.device, 'Phone');
  const st = await db.get('SELECT s.id FROM students s WHERE s.candidate_id = ?', [c2.id]);
  r = await M.get(`/api/students/${st.id}`);
  assert.equal(r.data.device_check.result, 'tips');
  // A teacher who isn't the demo teacher can't see the candidate's check.
  const Tc = client();
  assert.equal((await M.post('/api/users', { name: 'Gita Gap', email: 'gita@x.in', password: pw, role: 'teacher', teacher_id: T })).status, 201);
  await Tc.login('gita@x.in');
  assert.equal((await Tc.get(`/api/candidates/${c2.id}/device-check`)).status, 404);
  assert.equal((await Tc.post(`/api/candidates/${c2.id}/device-check`, {})).status, 403);
});

test('Teacher kit: aids, suggestions, the Meet background, the Admin\'s switch, and the onboarding checklist', async () => {
  const { db } = ctx;
  const T = (await M.post('/api/teachers', { name: 'Kavya Kit', employment_type: 'Freelance', supports_1to1: true, hours: [] })).data.id;
  assert.equal((await M.post('/api/users', { name: 'Kavya Kit', email: 'kavya@x.in', password: pw, role: 'teacher', teacher_id: T })).status, 201);
  const Tk = client(); await Tk.login('kavya@x.in');
  assert.equal((await Tk.get('/api/me')).data.user.kit, true);

  // The Manager adds an aid with a file; the teacher sees it and can open the file.
  let r = await M.post('/api/kit/aids', { title: 'Vowel flashcards', description: 'അ–ഔ with pictures', levels: ['Starter'], lessons: 'lessons 1-3', file: { mime: 'application/pdf', data: pdf, name: 'vowels.pdf' } });
  assert.equal(r.status, 201, JSON.stringify(r.data)); const a1 = r.data.id;
  assert.equal((await M.post('/api/kit/aids', { title: 'No link' })).status, 400, 'a link or a file');
  assert.equal((await M.post('/api/kit/aids', { title: 'Bad', url: 'http://x.y' })).status, 400, 'https only');
  assert.equal((await M.post('/api/kit/aids', { title: 'Bad level', url: 'https://x.y', levels: ['Expert'] })).status, 400);
  r = await Tk.get('/api/kit');
  assert.equal(r.status, 200); assert.equal(r.data.enabled, true);
  const seen = r.data.aids.find(a => a.id === a1); assert.ok(seen.has_file); assert.deepEqual(seen.levels, ['Starter']); assert.ok(!('file' in seen));
  assert.equal((await Tk.raw(`/api/kit/aids/${a1}/file`)).status, 200);

  // The teacher suggests one; it waits for the Manager, who declines (needs a note) or approves.
  r = await Tk.post('/api/kit/aids/suggest', { title: 'Alphabet song', url: 'https://youtu.be/abc', levels: ['Starter'] });
  assert.equal(r.status, 201); const s1 = r.data.id;
  r = await Tk.post('/api/kit/aids/suggest', { title: 'Fruit cards', url: 'https://drive.google.com/x' });
  const s2 = r.data.id;
  assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE kind = 'kit_aid' AND title LIKE 'Kavya Kit suggested%'`));
  r = await Tk.get('/api/kit');
  assert.equal(r.data.aids.find(a => a.id === s1).status, 'Suggested', 'the teacher sees their own suggestion');
  assert.equal((await M.get('/api/kit?all=1')).data.aids.filter(a => a.status === 'Suggested').length, 2);
  assert.equal((await M.put(`/api/kit/aids/${s2}`, { status: 'Declined' })).status, 400);
  assert.equal((await M.put(`/api/kit/aids/${s2}`, { status: 'Declined', note: 'Already in the kit' })).status, 200);
  assert.equal((await M.put(`/api/kit/aids/${s1}`, { status: 'Active' })).status, 200);
  r = await Tk.get('/api/kit');
  assert.equal(r.data.aids.find(a => a.id === s1).status, 'Active'); assert.equal(r.data.aids.find(a => a.id === s2).note, 'Already in the kit');
  assert.ok(await db.get(`SELECT 1 AS x FROM notifications WHERE kind = 'kit_aid' AND title LIKE 'Your learning aid is in the Teacher kit%'`));
  assert.equal((await Tk.put(`/api/kit/aids/${s1}`, { status: 'Archived' })).status, 403, 'teachers only suggest');
  assert.equal((await M.put(`/api/kit/aids/${a1}`, { title: 'Vowel flashcards (new)', levels: ['Starter', 'Reader'] })).status, 200);
  assert.equal((await M.put(`/api/kit/aids/${a1}`, { status: 'Archived' })).status, 200);
  assert.ok(!(await Tk.get('/api/kit')).data.aids.some(a => a.id === a1), 'removed');

  // The Meet background and logo: built-in until the Manager uploads the Academy's own.
  r = await Tk.raw('/api/kit/file/background');
  assert.equal(r.status, 200); assert.match(r.url, /kit-meet-background\.jpg$/);
  assert.equal((await M.put('/api/kit/file/background', { mime: 'image/png', data: png })).status, 200);
  r = await Tk.raw('/api/kit/file/background'); assert.equal(r.headers.get('content-type'), 'image/png');
  assert.equal((await Tk.put('/api/kit/file/logo', { mime: 'image/png', data: png })).status, 403);

  // The Admin hides the kit from teachers (the Manager can't).
  const Mg = client();
  assert.equal((await M.post('/api/users', { name: 'Kit Manager 2', email: 'kitm2@x.in', password: pw, role: 'manager' })).status, 201);
  await Mg.login('kitm2@x.in');
  assert.equal((await Mg.put('/api/settings/teachers', { kit_for_teachers: false })).status, 403);
  assert.equal((await M.put('/api/settings/teachers', { kit_for_teachers: false })).status, 200);
  assert.equal((await Tk.get('/api/kit')).status, 403);
  assert.equal((await Tk.get('/api/me')).data.user.kit, false);
  assert.equal((await Mg.get('/api/kit')).status, 200, 'the Manager still sees it');
  assert.equal((await M.put('/api/settings/teachers', { kit_for_teachers: true })).status, 200);

  // Onboarding checklist: automatic steps tick themselves, the rest are ticked with who and when.
  const P = (await M.post('/api/teachers', { name: 'Pooja Pipeline', stage: 'pipeline', supports_1to1: true, hours: [] })).data.id;
  r = await M.get(`/api/teachers/${P}/onboarding`);
  assert.equal(r.status, 200); assert.equal(r.data.done, 0); assert.equal(r.data.total, 10);
  assert.ok(r.data.steps.find(x => x.id === 'registered').auto);
  assert.equal((await M.put(`/api/teachers/${P}/onboarding/registered`, { done: true })).status, 400, 'automatic');
  r = await M.put(`/api/teachers/${P}/onboarding/agreement`, { done: true });
  assert.equal(r.status, 200); assert.equal(r.data.done, 1); assert.equal(r.data.steps.find(x => x.id === 'agreement').done_by, 'Anasooya');
  await db.run('UPDATE teachers SET registered_at = now_iso() WHERE id = ?', [P]);
  r = await M.get('/api/teacher-onboarding'); assert.deepEqual(r.data[P], { done: 2, total: 10 });
  assert.equal((await M.put(`/api/teachers/${P}/onboarding/agreement`, { done: false })).data.done, 1);
  assert.equal((await Tk.get(`/api/teachers/${P}/onboarding`)).status, 403);
  // The Admin edits the steps; the automatic ones stay.
  r = await M.put('/api/settings/teachers', { steps: [{ group: 'Paperwork', label: 'Agreement signed', id: 'agreement' }, { group: 'Ready to teach', label: 'Met the Manager' }] });
  assert.equal(r.status, 200); assert.equal(r.data.all_steps.length, 5); assert.ok(r.data.all_steps.some(x => x.id === 'met_the_manager'));
  assert.equal((await M.put('/api/settings/teachers', { steps: [{ group: 'Paperwork', label: '' }] })).status, 400);
});
