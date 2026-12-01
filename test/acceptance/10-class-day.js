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
    const j = await fetch(`${base}/api/public/student/${token}/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app' }, body: '{}' });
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
    assert.equal((await S.get(`/api/students/${e.student_id}/family`)).status, 403);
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
