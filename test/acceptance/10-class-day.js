'use strict';
// Class day: next class with countdown and Join window, the class calendar, the Join setting, and the links card data.
const h = require('./harness');
const { assert, ctx, M, S } = h;
const { ensureShareToken } = require('../../src/share-token');
const test = h.sharedTest(() => {}, () => {});

test('Next class: Join opens N minutes before (setting), Meet link only once open, running, joined; calendar; links card data', async () => {
  const { db, base } = ctx;
  // Settings → General → Classes.
  assert.equal((await M.get('/api/settings/class-join')).data.open_minutes, 5);
  assert.equal((await S.get('/api/settings/class-join')).status, 403);
  assert.equal((await M.put('/api/settings/class-join', { open_minutes: 40 })).status, 400);

  const e = await db.get(`SELECT e.id, e.teacher_id, e.student_id FROM enrollments e WHERE e.status = 'Active' ORDER BY e.id LIMIT 1`);
  await db.run(`UPDATE enrollments SET meet_link = 'https://meet.google.com/abc-defg-hij' WHERE id = ?`, [e.id]);
  const token = await ensureShareToken(db, e.id);
  const cl = await db.get(`INSERT INTO classes (enrollment_id, teacher_id, format, scheduled_at, duration_min, created_by)
    VALUES (?, ?, '1:1', '2027-03-10T19:10', 40, ?) RETURNING id`, [e.id, e.teacher_id, ctx.managerId]);
  const at = ist => { process.env.NOW_OVERRIDE = new Date(Date.parse(`2027-03-10T${ist}:00+05:30`)).toISOString(); };
  const next = async () => (await fetch(`${base}/api/public/student/${token}/next`)).json();
  try {
    at('19:00');
    let n = await next();
    assert.equal(n.next.class_id, cl.id);
    assert.equal(n.open_minutes, 5);
    assert.equal(n.next.open, false); assert.equal(n.next.meet_link, null, 'no Meet link before Join opens');
    assert.equal(n.next.open_ms, Date.parse('2027-03-10T19:05:00+05:30'));
    at('19:06'); n = await next();
    assert.equal(n.next.open, true); assert.equal(n.next.running, false); assert.equal(n.next.meet_link, 'https://meet.google.com/abc-defg-hij');
    assert.equal((await M.put('/api/settings/class-join', { open_minutes: 3 })).data.open_minutes, 3);
    n = await next(); assert.equal(n.next.open, false, 'with 3 minutes, 19:06 is too early'); assert.equal(n.next.open_ms, Date.parse('2027-03-10T19:07:00+05:30'));
    at('19:20'); n = await next();
    assert.equal(n.next.running, true); assert.equal(n.next.open, true);
    const j = await fetch(`${base}/api/public/student/${token}/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app', Origin: base }, body: '{}' });
    assert.equal((await j.json()).class, cl.id);
    n = await next(); assert.equal(n.next.joined_at.slice(0, 16), '2027-03-10T19:20');
    at('19:55'); n = await next();
    assert.ok(!n.next || n.next.class_id !== cl.id, 'after the class it moves on');

    // The calendar a family adds to their phone.
    const ics = await fetch(`${base}/api/public/student/${token}/calendar.ics`);
    assert.match(ics.headers.get('content-type'), /text\/calendar/);
    const body = await ics.text();
    assert.match(body, /BEGIN:VCALENDAR/); assert.match(body, new RegExp(`UID:nm-class-${cl.id}@`)); assert.match(body, /DTSTART:20270310T134000Z/); assert.match(body, /DTEND:20270310T142000Z/);
    assert.equal((await fetch(`${base}/api/public/student/nope/calendar.ics`)).status, 404);

    // Links for this family (staff): student page, outstanding, monitor, rating.
    const f = await M.get(`/api/students/${e.student_id}/family`);
    assert.equal(f.status, 200);
    assert.equal(f.data.links.page.token, token);
    assert.equal(typeof f.data.links.outstanding, 'number');
    assert.ok(Array.isArray(f.data.links.leave));
    assert.ok([403, 404].includes((await S.get(`/api/students/${e.student_id}/family`)).status), 'not for Sales');
    assert.equal(typeof (await M.get(`/api/classes/${cl.id}`)).data.family_registered, 'boolean');
    // The family home installs like an app.
    const mf = await fetch(`${base}/family.webmanifest`); assert.equal(mf.status, 200);
    assert.equal((await mf.json()).start_url, '/family');
  } finally {
    delete process.env.NOW_OVERRIDE;
    await M.put('/api/settings/class-join', { open_minutes: 5 });
    await db.run('DELETE FROM audit_log WHERE entity = ? AND entity_id = ?', ['class', cl.id]).catch(() => {});
    await db.run('DELETE FROM classes WHERE id = ?', [cl.id]);
  }
});

test('Class day 2: Start class (setup check once a day, or skip with a reason), join confirm, running late, no-show, Manager Today, Teachers', async () => {
  const { db, base, teacherA, teacherB } = ctx;
  // Fresh sign-ins (earlier tests may have ended the shared teacher sessions).
  const T1 = h.client(), T2 = h.client();
  await T1.login('t1@x.in'); await T2.login('t2@x.in');
  const e = await db.get(`SELECT e.id FROM enrollments e WHERE e.status = 'Active' ORDER BY e.id LIMIT 1`);
  const e2 = await db.get(`SELECT e.id FROM enrollments e WHERE e.status = 'Active' AND e.id <> ? ORDER BY e.id LIMIT 1`, [e.id]);
  await db.run(`UPDATE enrollments SET meet_link = 'https://meet.google.com/abc-defg-hij' WHERE id = ?`, [e.id]);
  const token = await ensureShareToken(db, e.id);
  const ins = (eid, tid, at) => db.get(`INSERT INTO classes (enrollment_id, teacher_id, format, scheduled_at, duration_min, created_by) VALUES (?, ?, '1:1', ?, 40, ?) RETURNING id`, [eid, tid, at, ctx.managerId]);
  const a = await ins(e.id, teacherA, '2028-03-10T19:10');
  const a2 = await ins(e2.id, teacherA, '2028-03-10T19:10'); // a second student at the same time: one group on the teacher's screen
  const b = await ins(e2.id, teacherB, '2028-03-10T19:00');
  const at = ist => { process.env.NOW_OVERRIDE = new Date(Date.parse(`2028-03-10T${ist}:00+05:30`)).toISOString(); };
  const todayWas = process.env.TODAY_OVERRIDE; process.env.TODAY_OVERRIDE = '2028-03-10';
  const next = async () => (await (await fetch(`${base}/api/public/student/${token}/next`)).json()).next;
  try {
    at('18:40');
    let live = (await T1.get('/api/live')).data;
    const g = live.classes.find(x => x.students.some(s => s.class_id === a.id));
    assert.ok(g, 'the class is on the teacher\'s screen'); assert.equal(g.students.length, 2, 'same time, same format: one group');
    assert.equal(live.setup, null);
    let r = await T1.post(`/api/classes/${a.id}/start`, {});
    assert.equal(r.status, 400); assert.match(r.data.error, /opens 10 minutes before/);
    assert.equal((await T2.post(`/api/classes/${a.id}/start`, {})).status, 404, 'another teacher\'s class');

    // I'm running late (before the class): the family sees it.
    assert.equal((await T1.post(`/api/classes/${a.id}/late`, { minutes: 7 })).status, 400);
    assert.equal((await T1.post(`/api/classes/${a.id}/late`, { minutes: 10 })).status, 200);
    assert.equal((await next()).late_minutes, 10);

    // Start class: the first of the day asks for the setup check.
    at('19:02');
    r = await T1.post(`/api/classes/${a.id}/start`, {});
    assert.equal(r.status, 409); assert.equal(r.data.code, 'SETUP_NEEDED');
    r = await T1.post('/api/setup-checks', { result: 'pass', details: { camera: 'ok', mbps: 23.456, ping_ms: 61, picture: 'x'.repeat(5000) } });
    assert.equal(r.status, 201);
    const saved = JSON.parse((await db.get('SELECT details FROM setup_checks WHERE teacher_id = ? ORDER BY id DESC LIMIT 1', [teacherA])).details);
    assert.deepEqual(saved, { camera: 'ok', mbps: 23.5, ping_ms: 61 }, 'only known short values are kept (never pictures)');
    assert.equal((await T1.post('/api/setup-checks', { result: 'great' })).status, 400);
    assert.equal((await M.post('/api/setup-checks', { result: 'pass' })).status, 400, 'teacher logins only');
    r = await T1.post(`/api/classes/${a.id}/start`, {});
    assert.equal(r.status, 200); assert.equal(r.data.meet_link, 'https://meet.google.com/abc-defg-hij');
    const rows = await db.all('SELECT id, teacher_started_at FROM classes WHERE id IN (?, ?)', [a.id, a2.id]);
    assert.ok(rows.every(x => x.teacher_started_at === '2028-03-10T19:02'), 'the whole group is started');
    assert.equal((await next()).teacher_started, true);
    assert.equal((await T1.get('/api/live')).data.setup.result, 'pass');

    // The family taps Join; the teacher answers; Update class is filled in from it.
    at('19:12');
    await fetch(`${base}/api/public/student/${token}/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app', Origin: base }, body: '{}' });
    live = (await T1.get('/api/live')).data;
    const sa = live.classes.flatMap(x => x.students).find(s => s.class_id === a.id);
    assert.equal(sa.family_joined_at.slice(0, 16), '2028-03-10T19:12'); assert.equal(sa.join_confirmed, null); assert.equal(sa.phone, null);
    assert.equal((await T1.post(`/api/classes/${a.id}/join-confirm`, { answer: 'maybe' })).status, 400);
    assert.equal((await T1.post(`/api/classes/${a.id}/join-confirm`, { answer: 'yes' })).status, 200);
    assert.equal((await next()).join_confirmed, 'yes');
    assert.equal((await T1.get(`/api/classes/${a.id}`)).data.join_confirmed, 'yes');

    // Not joined 5 minutes after the start: the teacher gets the family's number to call.
    at('19:16');
    live = (await T1.get('/api/live')).data;
    const s2 = live.classes.flatMap(x => x.students).find(s => s.class_id === a2.id);
    assert.ok(s2.phone, 'number shown for Call the family');
    assert.equal(live.classes.flatMap(x => x.students).find(s => s.class_id === a.id).phone, null, 'not for the family that joined');

    // Manager's Today: teacher B hasn't started 19:00; then B skips the setup check with a reason.
    let td = (await M.get('/api/today?date=2028-03-10')).data;
    let nb = td.items.find(i => i.label === 'Class not started' && i.action.id === b.id);
    assert.ok(nb, 'Class not started shows'); assert.equal(nb.group, 'classes');
    assert.ok(!td.items.some(i => i.label === 'Class not started' && i.action.id === a.id), 'teacher A started');
    r = await T2.post(`/api/classes/${b.id}/start`, {});
    assert.equal(r.data.code, 'SETUP_NEEDED');
    r = await T2.post(`/api/classes/${b.id}/start`, { skip_reason: 'Camera broken, teaching from my phone' });
    assert.equal(r.status, 200);
    td = (await M.get('/api/today?date=2028-03-10')).data;
    assert.ok(!td.items.some(i => i.label === 'Class not started' && i.action.id === b.id));
    const sk = td.items.find(i => i.label === 'Setup check skipped');
    assert.ok(sk); assert.match(sk.sub, /Camera broken/);
    const tl = (await M.get('/api/teachers')).data;
    assert.equal(tl.find(x => x.id === teacherA).setup_result, 'pass');
    assert.equal(tl.find(x => x.id === teacherB).setup_result, 'skipped');
    assert.equal((await T1.get('/api/speedtest')).status, 200);
    assert.equal((await M.get('/api/live')).status, 400, 'the live list is for teacher logins');
  } finally {
    delete process.env.NOW_OVERRIDE;
    if (todayWas === undefined) delete process.env.TODAY_OVERRIDE; else process.env.TODAY_OVERRIDE = todayWas;
    for (const c of [a, a2, b]) await db.run('DELETE FROM classes WHERE id = ?', [c.id]);
    await db.run('DELETE FROM setup_checks WHERE day = ?', ['2028-03-10']);
  }
});
