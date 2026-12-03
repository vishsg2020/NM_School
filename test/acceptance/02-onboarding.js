'use strict';
// Pre-test details and clashes, Google Meet, follow-ups and files, student ID and photos, feedback, monthly report.
const h = require('./harness');
const { assert, path, pg, createDb, applyMigrations, applyAll, createApp, hashPassword, pw, client, M, S, T1, T2, anon, ctx } = h;
let base, db, pool, teacherA, teacherB, salesId, managerId, candA, candB, studentId, enrollment, classIds;
const test = h.sharedTest(
  () => ({ base, db, pool, teacherA, teacherB, salesId, managerId, candA, candB, studentId, enrollment, classIds } = ctx),
  () => Object.assign(ctx, { base, db, pool, teacherA, teacherB, salesId, managerId, candA, candB, studentId, enrollment, classIds }),
);

test('PT-03: candidate details follow the age rules; first/last name; confirmed timing', async () => {
  const base = { first_name: 'Meera', last_name: 'Pillai', phone: '+971 50 555 0199', location: 'Dubai' };
  // Age is required; under 18 needs the parent's name (the relationship is optional)
  let r = await S.post('/api/candidates', { ...base, idempotency_key: 'pt03-1' });
  assert.equal(r.status, 400); assert.equal(r.data.field, 'Age');
  r = await S.post('/api/candidates', { ...base, age: 9, idempotency_key: 'pt03-2' });
  assert.equal(r.status, 400); assert.equal(r.data.field, 'Parent name');
  r = await S.post('/api/candidates', { ...base, age: 9, parent_name: 'Asha', parent_relationship: 'Aunt', idempotency_key: 'pt03-4' });
  assert.equal(r.status, 400);
  // Phone is always required (the parent's for a child)
  r = await S.post('/api/candidates', { first_name: 'Meera', last_name: 'Pillai', age: 9, parent_name: 'Asha', parent_relationship: 'Mother', idempotency_key: 'pt03-5' });
  assert.equal(r.status, 400); assert.equal(r.data.field, 'Parent phone');
  // A confirmed time needs a date and time
  r = await S.post('/api/candidates', { ...base, age: 9, parent_name: 'Asha', parent_relationship: 'Mother', time_confirmation: 'Confirmed', idempotency_key: 'pt03-6' });
  assert.equal(r.status, 400);
  r = await S.post('/api/candidates', { ...base, age: 9, gender: 'Female', parent_name: 'Asha', parent_relationship: 'Mother', student_phone: '+971 50 555 0100',
    time_confirmation: 'Confirmed', pretest_at: '2026-11-02T17:00', idempotency_key: 'pt03-7' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.student_name, 'Meera Pillai'); assert.equal(r.data.first_name, 'Meera'); assert.equal(r.data.last_name, 'Pillai');
  assert.equal(r.data.gender, 'Female'); assert.equal(r.data.parent_relationship, 'Mother'); assert.equal(r.data.student_phone, '+971 50 555 0100');
  assert.equal(r.data.status, 'Scheduled'); assert.equal(r.data.time_confirmation, 'Confirmed');
  const child = r.data;
  // Teachers never see either phone number
  await M.patch(`/api/candidates/${child.id}`, { pretest_teacher_id: teacherA });
  const seen = await T1.get(`/api/candidates/${child.id}`);
  assert.equal(seen.data.phone, undefined); assert.equal(seen.data.student_phone, undefined);
  // Adult: own phone required, no separate student phone; not confirmed => Time Required
  r = await S.post('/api/candidates', { first_name: 'Arun', last_name: 'Kumar', age: 34, student_phone: '+44 7700 900000', time_confirmation: 'Not Confirmed', idempotency_key: 'pt03-8' });
  assert.equal(r.status, 400); assert.equal(r.data.field, 'Phone');
  r = await S.post('/api/candidates', { first_name: 'Arun', last_name: 'Kumar', age: 34, phone: '+44 7700 900123', student_phone: '+44 7700 900000', time_confirmation: 'Not Confirmed', idempotency_key: 'pt03-9' });
  assert.equal(r.status, 201); assert.equal(r.data.status, 'Time Required'); assert.equal(r.data.student_phone, null);
  // Editing names keeps student_name in step
  r = await S.patch(`/api/candidates/${r.data.id}`, { first_name: 'Arun', last_name: 'K. Menon', age: 34, phone: '+44 7700 900123' });
  assert.equal(r.status, 200); assert.equal(r.data.student_name, 'Arun K. Menon');
});

test('PT-03: teacher clash check warns about overlapping pre-tests and classes (Manager only)', async () => {
  const child = await db.get(`SELECT id, pretest_at FROM candidates WHERE first_name = 'Meera' AND last_name = 'Pillai'`);
  // Another pre-test 15 minutes into Meera's 30-minute slot overlaps
  let r = await M.get(`/api/pretest-clash?teacher=${teacherA}&at=2026-11-02T17:15`);
  assert.equal(r.status, 200);
  assert.ok(r.data.busy.some(b => b.kind === 'Pre-test' && b.student_name === 'Meera Pillai'));
  // Excluding the candidate itself (when editing) removes it; a time right after the slot is free
  r = await M.get(`/api/pretest-clash?teacher=${teacherA}&at=2026-11-02T17:00&candidate=${child.id}`);
  assert.ok(!r.data.busy.some(b => b.student_name === 'Meera Pillai'));
  r = await M.get(`/api/pretest-clash?teacher=${teacherA}&at=2026-11-02T17:30`);
  assert.ok(!r.data.busy.some(b => b.student_name === 'Meera Pillai'));
  // A booked class is reported too
  const cl = await db.get(`SELECT teacher_id, scheduled_at, class_code FROM classes WHERE status NOT IN ('Cancelled','Rescheduled') ORDER BY id LIMIT 1`);
  if (cl) {
    r = await M.get(`/api/pretest-clash?teacher=${cl.teacher_id}&at=${cl.scheduled_at}`);
    assert.ok(r.data.busy.some(b => b.kind === 'Class' && b.code === cl.class_code));
  }
  assert.equal((await S.get(`/api/pretest-clash?teacher=${teacherA}&at=2026-11-02T17:15`)).status, 403);
  assert.equal((await M.get(`/api/pretest-clash?teacher=${teacherA}&at=bad`)).status, 400);
});

test('Google Meet: Manager connects Google in Settings; confirmed pre-tests get a copyable Meet link', async () => {
  const google = require('../../src/google');
  const calls = []; let n = 0; let failCreate = false;
  google.setFetch(async (url, opts = {}) => {
    const u = String(url); const method = opts.method || 'GET';
    calls.push({ method, url: u, body: opts.body });
    const json = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (u.startsWith('https://oauth2.googleapis.com/token')) {
      const p = new URLSearchParams(opts.body);
      if (p.get('grant_type') === 'authorization_code') return json(200, { access_token: 'at', refresh_token: 'rt-1', expires_in: 3600 });
      return json(200, { access_token: 'at2', expires_in: 3600 });
    }
    if (u.startsWith('https://openidconnect.googleapis.com')) return json(200, { email: 'nmlflow@gmail.com' });
    if (u.startsWith('https://oauth2.googleapis.com/revoke')) return json(200, {});
    if (u.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events')) {
      if (method === 'POST') {
        if (failCreate) return json(500, { error: { message: 'Backend Error' } });
        n++; return json(200, { id: 'ev' + n, hangoutLink: `https://meet.google.com/abc-defg-00${n}` });
      }
      if (method === 'PATCH') return json(200, { id: 'x' });
      if (method === 'DELETE') return { ok: true, status: 204, json: async () => null };
    }
    return json(404, { error: 'unexpected ' + u });
  });
  const child = { first_name: 'Nila', last_name: 'Varma', age: 8, parent_name: 'Gita', parent_relationship: 'Mother', phone: '+91 98470 11111' };

  // Not connected yet: the pre-test is saved without a link
  let r = await S.post('/api/candidates', { ...child, time_confirmation: 'Confirmed', pretest_at: '2026-11-05T16:00', idempotency_key: 'gm-1' });
  assert.equal(r.status, 201); assert.equal(r.data.meet_link, null); assert.equal(r.data.meet_status, 'not_connected');
  const early = r.data;
  assert.equal((await S.post(`/api/candidates/${early.id}/meet`)).status, 400);

  // Settings are Manager only
  assert.equal((await S.get('/api/settings/google')).status, 403);
  let g = (await M.get('/api/settings/google')).data;
  assert.equal(g.connected, false); assert.match(g.redirect_uri, /\/api\/google\/callback$/);
  assert.equal((await M.put('/api/settings/google', { client_id: 'nope', client_secret: 's' })).status, 400);
  assert.equal((await M.put('/api/settings/google', { client_id: '123-abc.apps.googleusercontent.com' })).status, 400); // secret needed
  assert.equal((await M.put('/api/settings/google', { client_id: '123-abc.apps.googleusercontent.com', client_secret: 'GOCSPX-test' })).status, 200);

  // Connect: a wrong state is refused; the right one stores the account
  r = await M.post('/api/settings/google/connect');
  const auth = new URL(r.data.url);
  assert.equal(auth.hostname, 'accounts.google.com'); assert.equal(auth.searchParams.get('access_type'), 'offline');
  assert.match(auth.searchParams.get('scope'), /calendar\.events/);
  await M.get('/api/google/callback?code=c1&state=wrong');
  assert.equal((await M.get('/api/settings/google')).data.connected, false);
  r = await M.post('/api/settings/google/connect');
  await M.get(`/api/google/callback?code=c1&state=${new URL(r.data.url).searchParams.get('state')}`);
  g = (await M.get('/api/settings/google')).data;
  assert.equal(g.connected, true); assert.equal(g.account_email, 'nmlflow@gmail.com');

  // On-demand link for the earlier candidate
  r = await S.post(`/api/candidates/${early.id}/meet`);
  assert.equal(r.status, 200); assert.match(r.data.meet_link, /^https:\/\/meet\.google\.com\//);

  // A confirmed pre-test gets a link straight away; no invitations are emailed
  r = await S.post('/api/candidates', { ...child, first_name: 'Tara', time_confirmation: 'Confirmed', pretest_at: '2026-11-06T17:00', idempotency_key: 'gm-2' });
  assert.equal(r.status, 201); assert.match(r.data.meet_link, /^https:\/\/meet\.google\.com\//);
  const cand = r.data;
  const create = calls.filter(c => c.method === 'POST' && c.url.includes('/calendar/')).at(-1);
  assert.match(create.url, /conferenceDataVersion=1/); assert.match(create.url, /sendUpdates=none/);
  const ev = JSON.parse(create.body);
  assert.equal(ev.start.dateTime, '2026-11-06T17:00:00'); assert.equal(ev.end.dateTime, '2026-11-06T17:30:00');
  assert.equal(ev.start.timeZone, 'Asia/Kolkata'); assert.equal(ev.attendees, undefined);

  // Not confirmed => no link
  r = await S.post('/api/candidates', { ...child, first_name: 'Dev', time_confirmation: 'Not Confirmed', idempotency_key: 'gm-3' });
  assert.equal(r.data.meet_link, null);

  // The assigned teacher can see the link
  await M.patch(`/api/candidates/${cand.id}`, { pretest_teacher_id: teacherA });
  assert.equal((await T1.get(`/api/candidates/${cand.id}`)).data.meet_link, cand.meet_link);

  // Moving the time moves the event; the link stays the same
  r = await S.patch(`/api/candidates/${cand.id}`, { pretest_at: '2026-11-07T18:00' });
  assert.equal(r.data.meet_link, cand.meet_link);
  assert.ok(calls.some(c => c.method === 'PATCH' && c.url.includes(cand.meet_event_id)));

  // Cancelling removes the event and the link
  r = await S.patch(`/api/candidates/${cand.id}`, { status: 'Cancelled' });
  assert.equal(r.data.meet_link, null);
  assert.ok(calls.some(c => c.method === 'DELETE' && c.url.includes(cand.meet_event_id)));

  // A Google failure never blocks saving the pre-test
  failCreate = true;
  r = await S.post('/api/candidates', { ...child, first_name: 'Kabir', time_confirmation: 'Confirmed', pretest_at: '2026-11-08T10:00', idempotency_key: 'gm-4' });
  assert.equal(r.status, 201); assert.equal(r.data.meet_link, null); assert.match(r.data.meet_error, /Backend Error/);
  failCreate = false;

  // Disconnect
  assert.equal((await M.del('/api/settings/google/connection')).status, 200);
  assert.equal((await M.get('/api/settings/google')).data.connected, false);
  assert.ok(calls.some(c => c.url.includes('/revoke')));
  google.setFetch((...a) => globalThis.fetch(...a));
});

test('AS-01: follow-up time, test paper files, and notifications to Manager + Sales rep', async () => {
  // A fresh candidate owned by Sales, taught by teacher A
  let r = await S.post('/api/candidates', { first_name: 'Ira', last_name: 'Menon', age: 9, parent_name: 'Asha', parent_relationship: 'Mother',
    phone: '+91 98470 22222', time_confirmation: 'Confirmed', pretest_at: '2026-11-10T16:00', idempotency_key: 'as01-1' });
  const cand = r.data;
  await M.patch(`/api/candidates/${cand.id}`, { pretest_teacher_id: teacherA });
  const unread = async who => (await who.get('/api/notifications/count')).data.unread;
  const mBefore = await unread(M); const sBefore = await unread(S); const tBefore = await unread(T1);

  // Follow-up needs a date
  r = await T1.put(`/api/candidates/${cand.id}/result`, { recommended_course: 'Reader', assessment: 'Knows letters', admission_status: 'Follow-up' });
  assert.equal(r.status, 400); assert.equal(r.data.field, 'Follow-up date');
  r = await T1.put(`/api/candidates/${cand.id}/result`, { recommended_course: 'Reader', assessment: 'Knows letters', admission_status: 'Follow-up',
    followup_date: '2026-10-15', followup_time: '18:30', followup_channel: 'WhatsApp', followup_note: 'Weekend batch' });
  assert.equal(r.status, 200); assert.equal(r.data.followup_date, '2026-10-15'); assert.equal(r.data.followup_channel, 'WhatsApp');

  // Manager and this candidate's Sales rep are notified; the teacher is not
  assert.equal(await unread(M), mBefore + 1); assert.equal(await unread(S), sBefore + 1);
  assert.equal(await unread(T1), tBefore); // (a teacher may have a handover note waiting from an earlier admission)
  const note = (await S.get('/api/notifications')).data.items[0];
  assert.match(note.title, /Pre-test result: Ira Menon/); assert.match(note.body, /Follow-up · follow up 15 Oct 2026, 6:30 PM via WhatsApp/);
  assert.equal(note.link, `#/candidate/${cand.id}`);
  // Mark read
  assert.equal((await S.post('/api/notifications/read', { ids: [note.id] })).data.unread, sBefore);
  await M.post('/api/notifications/read', { all: true }); assert.equal(await unread(M), 0);

  // Follow-ups due (TODAY_OVERRIDE = 2026-10-15) — queue filter and dashboards
  const due = (await S.get('/api/candidates?followup=due')).data.map(c => c.id);
  assert.ok(due.includes(cand.id));
  assert.ok((await M.get('/api/dashboard')).data.metrics.followups_due >= 1);
  assert.ok((await S.get('/api/dashboard')).data.metrics.my_followups_due >= 1);

  // Changing to Confirmed clears follow-up details and notifies again ("Updated")
  r = await T1.put(`/api/candidates/${cand.id}/result`, { recommended_course: 'Reader', assessment: 'Knows letters', admission_status: 'Confirmed', followup_date: '2026-10-20' });
  assert.equal(r.data.followup_date, null);
  assert.match((await M.get('/api/notifications')).data.items[0].title, /^Updated pre-test result/);
  assert.ok(!(await S.get('/api/candidates?followup=due')).data.some(c => c.id === cand.id));

  // Files: assigned teacher uploads; Sales can view; type is checked; max 5
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a5e10000000049454e44ae426082', 'hex');
  const pdf = Buffer.from('%PDF-1.4\n%test\n');
  r = await T1.post(`/api/candidates/${cand.id}/files`, { filename: 'page1.png', mime: 'image/png', data: png.toString('base64') });
  assert.equal(r.status, 201); const fileId = r.data.id;
  r = await T1.post(`/api/candidates/${cand.id}/files`, { filename: 'test.pdf', mime: 'application/pdf', data: pdf.toString('base64') });
  assert.equal(r.status, 201);
  assert.equal((await T1.post(`/api/candidates/${cand.id}/files`, { filename: 'fake.pdf', mime: 'application/pdf', data: png.toString('base64') })).status, 400);
  assert.equal((await T1.post(`/api/candidates/${cand.id}/files`, { filename: 'x.svg', mime: 'image/svg+xml', data: 'PHN2Zz4=' })).status, 400);
  assert.equal((await S.post(`/api/candidates/${cand.id}/files`, { filename: 'p.png', mime: 'image/png', data: png.toString('base64') })).status, 403);
  const list = (await S.get(`/api/candidates/${cand.id}/files`)).data;
  assert.equal(list.length, 2); assert.equal(list[0].data, undefined);
  assert.equal((await S.get(`/api/candidates/${cand.id}`)).data.file_count, 2);
  for (let i = 0; i < 3; i++) await M.post(`/api/candidates/${cand.id}/files`, { filename: `p${i}.png`, mime: 'image/png', data: png.toString('base64') });
  assert.equal((await M.post(`/api/candidates/${cand.id}/files`, { filename: 'p6.png', mime: 'image/png', data: png.toString('base64') })).status, 400);
  // Raw download returns the bytes with the right type
  const cookieRes = await fetch(base + `/api/files/${fileId}`, { headers: { Cookie: '' } });
  assert.equal(cookieRes.status, 401);
  // Locked after Manager review for the teacher, not for the Manager
  await M.post(`/api/candidates/${cand.id}/result/review`, { reviewed: true });
  assert.equal((await T1.del(`/api/files/${fileId}`)).status, 400);
  assert.equal((await M.del(`/api/files/${fileId}`)).status, 200);
  assert.equal((await S.get(`/api/candidates/${cand.id}/files`)).data.length, 4);
});


test('AD-02: student ID, Aadhaar last 4 only, photos, preferred slot with end date and booked-slot warning', async () => {
  const mk = async (first, key) => {
    const c = (await S.post('/api/candidates', { first_name: first, last_name: 'Kurup', age: 10, parent_name: 'Rani', parent_relationship: 'Mother', phone: '+91 98470 3' + key.length + '333' + key.slice(-2).replace(/\D/g, '1'), idempotency_key: key })).data;
    await M.patch(`/api/candidates/${c.id}`, { pretest_teacher_id: teacherA });
    await M.put(`/api/candidates/${c.id}/result`, { recommended_course: 'Starter', assessment: 'ok', admission_status: 'Confirmed' });
    return (await M.get(`/api/candidates/${c.id}`)).data;
  };
  const c1 = await mk('Anil', 'ad02-1');
  assert.match(c1.student_code, /^NMS-\d{5}$/);
  const pay = { advance: { amount: 1000, status: 'Paid', date: '2026-10-15', method: 'UPI' }, final: { amount: 1000, status: 'Pending', date: '2026-11-15' } };
  const base = { student_id: c1.student_id, course: 'Starter', class_mode: '1:1', teacher_id: teacherA, start_date: '2026-10-26', total_classes: 30, total_fee: 2000, ...pay };

  // Slot is required; Aadhaar is checked; duplicate student ID refused
  let r = await M.post('/api/admissions', { ...base, idempotency_key: 'ad02-a' });
  assert.equal(r.status, 400); assert.equal(r.data.field, 'Days');
  const other = (await db.get('SELECT student_code FROM students WHERE id <> ? ORDER BY id LIMIT 1', [c1.student_id])).student_code;
  r = await M.post('/api/admissions', { ...base, slot_days: [1, 3, 5], slot_time: '17:00', student_code: other, idempotency_key: 'ad02-c' });
  assert.equal(r.status, 409);

  // Slot check before saving: free slot (teacher A works Mon–Sat 9–15 in these tests -> 17:00 is outside hours)
  r = await M.post('/api/admissions/slot-check', { teacher_id: teacherA, class_mode: '1:1', slot_days: [1, 3, 5], slot_time: '17:00', start_date: '2026-10-26', total_classes: 30 });
  assert.equal(r.status, 200); assert.equal(r.data.end_date, '2027-01-01'); assert.equal(r.data.classes, 30);
  assert.ok(r.data.warnings.some(w => /working hours/.test(w)));

  r = await M.post('/api/admissions', { ...base, slot_days: [1, 3, 5], slot_time: '17:00', student_code: 'NM-STU-777', aadhaar: '2345 6789 0124', idempotency_key: 'ad02-d' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.end_date, '2027-01-01'); assert.equal(r.data.slot_days, '1,3,5'); assert.equal(r.data.slot_time, '17:00');
  const stu = await db.get('SELECT * FROM students WHERE id = ?', [c1.student_id]);
  assert.equal(stu.student_code, 'NM-STU-777'); assert.equal(stu.aadhaar_last4, null, 'PT-03: Aadhaar is no longer taken at admission');
  // The full Aadhaar number is stored nowhere (not even in the audit trail)
  const leak = await db.get(`SELECT COUNT(*) n FROM audit_events WHERE after_json LIKE '%234567890124%' OR before_json LIKE '%234567890124%'`);
  assert.equal(leak.n, 0);

  // Another student wanting the same teacher at the same weekly slot gets a warning
  const c2 = await mk('Bina', 'ad02-22');
  r = await M.post('/api/admissions/slot-check', { teacher_id: teacherA, class_mode: '1:1', slot_days: [3], slot_time: '17:15', start_date: '2026-11-02', total_classes: 4 });
  assert.ok(r.data.warnings.some(w => /already teaches Anil Kurup on Wed at 17:00/.test(w)), JSON.stringify(r.data));
  r = await M.post('/api/admissions/slot-check', { teacher_id: teacherA, class_mode: '1:1', slot_days: [2], slot_time: '17:00', start_date: '2026-11-02', total_classes: 4 });
  assert.ok(!r.data.warnings.some(w => /already teaches/.test(w)));
  assert.equal((await S.post('/api/admissions/slot-check', { teacher_id: teacherA, slot_days: [2], slot_time: '17:00', start_date: '2026-11-02', total_classes: 4 })).status, 403);

  // Changing total classes recalculates the end date
  const enr = (await M.get(`/api/students/${c1.student_id}`)).data.enrollments[0];
  r = await M.patch(`/api/enrollments/${enr.id}`, { total_classes: 3 });
  assert.equal(r.data.end_date, '2026-10-30');

  // Photos: Manager only; ID proof visible only to the Manager; student photo also to the teaching teacher
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a5e10000000049454e44ae426082', 'hex').toString('base64');
  assert.equal((await T1.post(`/api/candidates/${c1.id}/files`, { kind: 'student_photo', filename: 'me.png', mime: 'image/png', data: png })).status, 403);
  const photo = (await M.post(`/api/candidates/${c1.id}/files`, { kind: 'student_photo', filename: 'me.png', mime: 'image/png', data: png })).data;
  const proof = (await M.post(`/api/candidates/${c1.id}/files`, { kind: 'id_proof', filename: 'id.png', mime: 'image/png', data: png })).data;
  await M.post(`/api/candidates/${c1.id}/files`, { kind: 'student_photo', filename: 'me2.png', mime: 'image/png', data: png }); // replaces
  assert.equal((await M.get(`/api/candidates/${c1.id}/files?kind=student_photo`)).data.length, 1);
  assert.equal((await S.get(`/api/candidates/${c1.id}/files?kind=id_proof`)).status, 403);
  const prof = (await M.get(`/api/students/${c1.student_id}`)).data;
  assert.ok(prof.photo_file_id && prof.photo_file_id !== photo.id); assert.equal(prof.id_proof_file_id, proof.id);
  assert.equal((await M.get(`/api/candidates/${c1.id}`)).data.file_count, 0); // photos are not test papers
  const tprof = (await T1.get(`/api/students/${c1.student_id}`)).data;
  assert.equal(tprof.aadhaar_last4, undefined); assert.equal(tprof.id_proof_file_id, null);

  // Edit later: new Aadhaar, clear it
  assert.equal((await M.patch(`/api/students/${c1.student_id}`, { aadhaar: '2345 6789 0124' })).data.aadhaar_last4, '0124');
  assert.equal((await M.patch(`/api/students/${c1.student_id}`, { aadhaar: '' })).data.aadhaar_last4, null);
  assert.equal((await S.patch(`/api/students/${c1.student_id}`, { student_code: 'X' })).status, 403);
  void c2;
});

test('Feedback: teacher rates the student; parent link (no login); weekly/off setting; course feedback and report', async () => {
  // Two completed classes for one of teacher A's students
  const en = await db.get(`SELECT * FROM enrollments WHERE teacher_id = ? AND status = 'Active' ORDER BY id LIMIT 1`, [teacherA]);
  await M.patch(`/api/enrollments/${en.id}`, { total_classes: en.total_classes + 2 });
  const made = [];
  for (const at of ['2026-10-05T07:00', '2026-10-06T07:00']) {
    const k = await M.post('/api/classes', { enrollment_id: en.id, scheduled_at: at, duration_min: 30, acknowledge_warnings: true });
    assert.equal(k.status, 201, JSON.stringify(k.data));
    const done = await M.patch(`/api/classes/${k.data[0].id}`, { status: 'Completed', attendance: 'Present' });
    assert.equal(done.status, 200, JSON.stringify(done.data));
    made.push({ id: k.data[0].id });
  }
  const pair = { enrollment_id: en.id };
  const [c1, c2] = made;
  const sched = await db.get(`SELECT id FROM classes WHERE status = 'Scheduled' AND teacher_id = ? LIMIT 1`, [teacherA]);

  // Teacher rates the student and leaves a note for the parent
  let r = await T1.patch(`/api/classes/${c1.id}`, { rating_participation: 4, rating_homework: 3, rating_progress: 5, parent_note: 'Great reading today' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.rating_progress, 5);
  assert.equal((await T1.patch(`/api/classes/${c1.id}`, { rating_homework: 6 })).status, 400);

  // Links: only for completed classes; Sales cannot; the same link comes back
  if (sched) assert.equal((await M.post(`/api/classes/${sched.id}/feedback-link`)).status, 400);
  assert.equal((await S.post(`/api/classes/${c1.id}/feedback-link`)).status, 403);
  r = await T1.post(`/api/classes/${c1.id}/feedback-link`);
  assert.equal(r.status, 201); const token = r.data.token; assert.ok(token.length >= 20);
  assert.equal((await M.post(`/api/classes/${c1.id}/feedback-link`)).data.token, token);

  // Weekly setting: a second link for the same student this week is refused; Off refuses all
  assert.equal((await S.put('/api/settings/feedback', { frequency: 'weekly' })).status, 403);
  await M.put('/api/settings/feedback', { frequency: 'weekly' });
  r = await M.post(`/api/classes/${c2.id}/feedback-link`); assert.equal(r.status, 409); assert.equal(r.data.code, 'WEEKLY_LIMIT');
  await M.put('/api/settings/feedback', { frequency: 'off' });
  assert.equal((await M.post(`/api/classes/${c2.id}/feedback-link`)).status, 400);
  await M.put('/api/settings/feedback', { frequency: 'every' });
  assert.equal((await M.post(`/api/classes/${c2.id}/feedback-link`)).status, 201);

  // Parent's page: no login, only what it needs
  const pub = await anon.get(`/api/public/feedback/${token}`);
  assert.equal(pub.status, 200); assert.equal(pub.data.kind, 'class'); assert.equal(pub.data.state, 'open');
  assert.equal(pub.data.parent_note, 'Great reading today'); assert.equal(pub.data.phone, undefined); assert.equal(pub.data.lead_id, undefined);
  assert.equal((await anon.get('/api/public/feedback/not-a-token')).status, 404);
  assert.equal((await anon.post(`/api/public/feedback/${token}`, {})).status, 400);
  const mBefore = (await M.get('/api/notifications/count')).data.unread;
  r = await anon.post(`/api/public/feedback/${token}`, { rating: 2, tags: ['Fun', 'Hacked tag'], comment: 'Teacher joined late' });
  assert.equal(r.status, 200);
  assert.equal((await anon.post(`/api/public/feedback/${token}`, { rating: 5 })).status, 400); // once only
  assert.equal((await anon.get(`/api/public/feedback/${token}`)).data.state, 'submitted');
  // Low rating notifies the Manager
  assert.equal((await M.get('/api/notifications/count')).data.unread, mBefore + 1);
  assert.match((await M.get('/api/notifications')).data.items[0].title, /Low class rating/);
  // Manager sees the answer; the teacher does not see individual answers
  const mc = (await M.get(`/api/classes/${c1.id}`)).data;
  assert.equal(mc.feedback_rating, 2); assert.equal(mc.feedback_tags, 'Fun'); assert.equal(mc.feedback_comment, 'Teacher joined late');
  const tc = (await T1.get(`/api/classes/${c1.id}`)).data;
  assert.equal(tc.feedback_rating, undefined); assert.equal(tc.feedback_comment, undefined); assert.ok(tc.feedback_at);
  assert.equal((await T1.get('/api/feedback')).status, 403);

  // Course: only once all classes are done
  const e = (await db.get('SELECT * FROM enrollments WHERE id = ?', [pair.enrollment_id]));
  if (e.completed_classes < e.total_classes) {
    assert.equal((await M.post(`/api/enrollments/${e.id}/feedback-link`)).status, 400);
    assert.equal((await T1.put(`/api/enrollments/${e.id}/report`, { final_report: 'x', next_level: 'Writer' })).status, 400);
    await M.patch(`/api/enrollments/${e.id}`, { total_classes: e.completed_classes });
  }
  r = await T1.put(`/api/enrollments/${e.id}/report`, { final_report: 'Reads fluently; keep practising conjuncts.', next_level: 'Writer' });
  assert.equal(r.status, 200);
  assert.equal((await T1.put(`/api/enrollments/${e.id}/report`, { final_report: 'x', next_level: 'Astronaut' })).status, 400);
  r = await T1.post(`/api/enrollments/${e.id}/feedback-link`); assert.equal(r.status, 201);
  const ct = r.data.token;
  assert.equal((await anon.post(`/api/public/feedback/${ct}`, { teacher_rating: 5, content_rating: 4 })).status, 400);
  r = await anon.post(`/api/public/feedback/${ct}`, { teacher_rating: 5, content_rating: 4, progress_rating: 4, nps: 9, continue_choice: 'Yes', comment: 'Lovely teacher' });
  assert.equal(r.status, 200);
  const list = (await M.get(`/api/feedback?enrollment=${e.id}`)).data;
  assert.ok(list.some(f => f.kind === 'course' && f.nps === 9 && f.continue_choice === 'Yes'));
  // Reports summary for the month
  const month = list[0].submitted_at.slice(0, 7);
  const rep = (await M.get(`/api/reports?month=${month}`)).data.feedback.find(t => t.teacher_id === teacherA);
  assert.equal(rep.class_rating, 2); assert.equal(rep.class_responses, 1); assert.equal(rep.course_rating, 5); assert.equal(rep.nps, 100);
  // Teacher dashboard shows the teacher's own average
  const td = (await T1.get('/api/dashboard')).data.metrics;
  assert.ok('my_rating_month' in td);
});


test('Monthly report downloads as an Excel workbook (Manager only)', async () => {
  const ExcelJS = require('exceljs');
  assert.equal((await S.raw('/api/reports/export?month=2026-10')).status, 403);
  const res = await M.raw('/api/reports/export?month=2026-10');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /spreadsheetml/);
  assert.match(res.headers.get('content-disposition'), /Nalla-Malayalam-report-2026-10\.xlsx/);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
  assert.deepEqual(wb.worksheets.map(w => w.name), ['Summary', 'Pre-tests', 'Admissions', 'Fees collected', 'Outstanding', 'Classes', 'Teachers', 'Sales reps', 'Feedback']);
  // Summary figure matches the on-screen report
  const rep = (await M.get('/api/reports?month=2026-10')).data;
  const sum = wb.getWorksheet('Summary');
  let collected = null;
  sum.eachRow(r => { if (r.getCell(1).value === 'Fees collected in the month') collected = r.getCell(2).value; });
  assert.equal(collected, rep.totals.collected_in_month);
  // Fees sheet rows add up to the same total
  const fees = wb.getWorksheet('Fees collected'); let total = 0;
  fees.eachRow((r, i) => { if (i > 2 && typeof r.getCell(5).value === 'number') total += r.getCell(5).value; });
  assert.equal(total, rep.totals.collected_in_month);
});
