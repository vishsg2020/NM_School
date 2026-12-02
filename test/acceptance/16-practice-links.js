'use strict';
// Practice links: a link made during Demo time (student page, rating, monitor, leave choice, family sign-in) opens the
// practice copy with a "Practice link" mark (X-NM-Practice), never the real data, during and after the demo. Real links
// keep working on the real data.
const h = require('./harness');
const { assert, ctx, M } = h;
const test = h.sharedTest(() => {}, () => {});

test('Links made during Demo time open the practice copy; real links keep the real data', async () => {
  const { db, base } = ctx;
  const { createDemoDb } = require('../../src/db');
  const { demoContext } = require('../../src/demo-context');
  const leave = require('../../src/leave');
  const demoDb = createDemoDb(db.pool, 'demo');
  const open = (u, headers = {}) => fetch(base + u, { headers });

  // A real student page link, made before the demo.
  const realE = await db.get(`SELECT e.id FROM enrollments e JOIN students s ON s.id = e.student_id WHERE s.archived_at IS NULL ORDER BY e.id LIMIT 1`);
  const realTok = realE ? (await M.post(`/api/enrollments/${realE.id}/share-link`, {})).data.token : null; // none when run on its own
  if (realE) assert.ok(realTok && !realTok.startsWith('p~'));

  assert.equal((await M.post('/api/demo-time/start', {})).status, 200);
  let links = {};
  try {
    const st = (await M.get('/api/students')).data;
    const s = st.find(x => x.enrollment_id && x.enrollment_status === 'Active') || st[0];
    const e = s.enrollment_id;
    // Student page
    links.student = (await M.post(`/api/enrollments/${e}/share-link`, { renew: true })).data.token;
    // Rating (a completed class; older practice links for it cleared first)
    const done = await demoDb.get(`SELECT id, enrollment_id FROM classes WHERE status = 'Completed' ORDER BY scheduled_at DESC LIMIT 1`);
    await demoDb.run('DELETE FROM feedback WHERE enrollment_id = ?', [done.enrollment_id]);
    const fr = await M.post(`/api/classes/${done.id}/feedback-link`, {});
    assert.equal(fr.status, 201, JSON.stringify(fr.data));
    links.rating = fr.data.token;
    // Monitor
    links.monitor = (await M.post(`/api/students/${s.id}/monitor-link`, {})).data.token;
    // Family sign-in
    const fl = (await M.post(`/api/students/${s.id}/family-link`, {})).data;
    links.code = fl.code; links.phone = fl.phone;
    assert.match(fl.url, /[?&]code=0/, 'the family link carries the practice mark');
    // Leave choice (made by the same code the leave flow uses, inside Demo time)
    await demoContext.run({ demo: true }, async () => {
      const cl = await demoDb.get(`SELECT c.id, c.enrollment_id, c.teacher_id, c.scheduled_at FROM classes c WHERE c.enrollment_id = ? ORDER BY c.scheduled_at DESC LIMIT 1`, [e]);
      const k = await demoDb.get(`INSERT INTO leave_cases (teacher_id, date_from, date_to) VALUES (?, ?, ?) RETURNING id`, [cl.teacher_id, cl.scheduled_at.slice(0, 10), cl.scheduled_at.slice(0, 10)]);
      await leave.insertChoice(demoDb, k.id, { enrollment_id: e, is_group: false, label: 'Practice', classes: [{ id: cl.id }], first_at: cl.scheduled_at });
      links.leave = (await demoDb.get('SELECT token FROM leave_choices WHERE case_id = ?', [k.id])).token;
    });
    for (const k of ['student', 'rating', 'monitor', 'leave']) assert.ok(String(links[k]).startsWith('p~'), `${k} link is marked: ${links[k]}`);
    // None of them exists in the real data.
    assert.equal((await db.get('SELECT 1 AS x FROM enrollments WHERE share_token = ?', [links.student])), undefined);
    assert.equal((await db.get('SELECT 1 AS x FROM feedback WHERE token = ?', [links.rating])), undefined);
    assert.equal((await db.get('SELECT 1 AS x FROM leave_choices WHERE token = ?', [links.leave])), undefined);
  } finally { await M.post('/api/demo-time/stop', {}); }

  // After the demo: each practice link opens the practice copy, marked; the real link opens real data, unmarked.
  const check = async (u, what) => {
    const r = await open(u);
    assert.equal(r.status, 200, `${what}: ${r.status}`);
    assert.equal(r.headers.get('x-nm-practice'), '1', `${what} is marked as practice`);
    return r.json();
  };
  const sp = await check(`/api/public/student/${links.student}`, 'student page');
  assert.match(JSON.stringify(sp), /Demo/, 'practice student');
  await check(`/api/public/student/${links.student}/next`, 'next class');
  await check(`/api/public/feedback/${links.rating}`, 'rating');
  await check(`/api/public/monitor/${links.monitor}`, 'monitor');
  await check(`/api/public/leave/${links.leave}`, 'leave choice');
  if (realTok) {
    const real = await open(`/api/public/student/${realTok}`);
    assert.equal(real.status, 200); assert.equal(real.headers.get('x-nm-practice'), null);
    assert.doesNotMatch(JSON.stringify(await real.json()), /Demo/);
  }

  // Family sign-in from a practice link: signs in on the practice copy; the family session stays there.
  const si = await fetch(base + '/api/family/signin', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app', Origin: base },
    body: JSON.stringify({ code: links.code, phone: links.phone }) });
  assert.equal(si.status, 200, await si.clone().text()); assert.equal(si.headers.get('x-nm-practice'), '1');
  const cookie = si.headers.get('set-cookie').split(';')[0];
  assert.match(cookie, /^nm_family=p~/);
  const me = await open('/api/family/me', { Cookie: cookie });
  assert.equal(me.status, 200); assert.equal(me.headers.get('x-nm-practice'), '1');
  assert.match(JSON.stringify(await me.json()), /Demo/);
  assert.equal(await db.get('SELECT 1 AS x FROM family_codes WHERE used_at IS NOT NULL AND created_at > now_iso()'), undefined);

  // Pages show the band (the script is served, and the student page script loads it).
  const js = await (await open('/js/practice-band.js')).text();
  assert.match(js, /Practice link/);
  for (const p of ['student-page', 'feedback', 'leave-page', 'monitor-page', 'family']) assert.match(await (await open(`/js/${p}.js`)).text(), /practice-band\.js/, p);
});
