'use strict';
// Push notifications: devices and My notifications (staff and family), event pushes (started, running late, leave),
// timed class pushes (Join open, class in 10 minutes, update the class, not started), once only, switched-off kinds,
// phones that unsubscribed, the bell kinds that also push, and nothing without the server keys.
const h = require('./harness');
const { assert, ctx, M, S, client } = h;
const webpush = require('web-push');
const PUSH = require('../../src/push');
const { notify } = require('../../src/notify');
const test = h.sharedTest(() => {}, () => {});

const sub = n => ({ subscription: { endpoint: `https://push.example.test/${n}`, keys: { p256dh: `p256-${n}`, auth: `auth-${n}` } } });

test('Push notifications: devices, choices, events, timed class pushes, once only, switched off, gone phones, no keys', async () => {
  const { db, teacherA } = ctx;
  const keys = webpush.generateVAPIDKeys();
  const sent = [];
  const realSend = PUSH.sender.send;
  PUSH.sender.send = async (d, payload) => { sent.push({ endpoint: d.endpoint, ...payload }); return d.endpoint.endsWith('/gone') ? { gone: true } : { ok: true }; };
  const T1 = client(); await T1.login('t1@x.in');
  const to = n => sent.filter(x => x.endpoint === `https://push.example.test/${n}`);
  const at = ist => { process.env.NOW_OVERRIDE = new Date(Date.parse(`2029-04-12T${ist}:00+05:30`)).toISOString(); };
  const todayWas = process.env.TODAY_OVERRIDE;
  let cl = null;
  try {
    // Without the keys: no card, devices refused, the queue is cleared without sending.
    delete process.env.VAPID_PUBLIC_KEY; delete process.env.VAPID_PRIVATE_KEY;
    let r = await T1.get('/api/push/prefs');
    assert.equal(r.status, 200); assert.equal(r.data.key, null);
    assert.equal((await T1.post('/api/push/devices', sub('t1'))).status, 409);
    await PUSH.queue(db, ['u:999999'], 'class_soon', { title: 'x' });
    assert.equal(await PUSH.flush(db), 0);
    assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM push_queue')).n, 0);

    process.env.VAPID_PUBLIC_KEY = keys.publicKey; process.env.VAPID_PRIVATE_KEY = keys.privateKey;
    // Staff: each role sees only its own kinds.
    r = await T1.get('/api/push/prefs');
    assert.equal(r.data.key, keys.publicKey);
    assert.deepEqual(r.data.kinds.map(k => k.kind), ['class_soon', 'class_update', 'report_card', 'handover', 'award']);
    assert.deepEqual((await M.get('/api/push/prefs')).data.kinds.map(k => k.kind), ['class_not_started', 'onboarding_urgent', 'call_again', 'report_card', 'handover', 'award']);
    assert.deepEqual((await S.get('/api/push/prefs')).data.kinds.map(k => k.kind), ['group_demo_due', 'call_again', 'award']);
    assert.equal((await h.anon.get('/api/push/prefs')).status, 401);
    // Devices.
    assert.equal((await T1.post('/api/push/devices', { subscription: { endpoint: 'http://not-https', keys: { p256dh: 'a', auth: 'b' } } })).status, 400);
    assert.equal((await T1.post('/api/push/devices', sub('t1'))).status, 200);
    assert.equal((await T1.post('/api/push/devices', sub('t1'))).status, 200, 'the same phone again: no second device');
    assert.equal((await M.post('/api/push/devices', sub('m'))).status, 200);
    assert.equal((await S.post('/api/push/devices', sub('s'))).status, 200);
    r = await T1.get(`/api/push/prefs?endpoint=${encodeURIComponent('https://push.example.test/t1')}`);
    assert.equal(r.data.devices.length, 1); assert.equal(r.data.devices[0].this, true);
    // My notifications: switch one off (kinds of other roles are ignored).
    r = await T1.put('/api/push/prefs', { off: ['class_update', 'join_open'] });
    assert.deepEqual(r.data.kinds.map(k => `${k.kind}:${k.on}`), ['class_soon:true', 'class_update:false', 'report_card:true', 'handover:true', 'award:true']);
    assert.deepEqual((await db.all(`SELECT kind FROM push_off WHERE owner = ?`, [PUSH.userOwner((await db.get(`SELECT id FROM users WHERE email = 't1@x.in'`)).id)])).map(x => x.kind), ['class_update']);
    // Send me a test.
    r = await T1.post('/api/push/test', {});
    assert.equal(r.status, 200); assert.equal(to('t1').at(-1).title, 'Nalla Malayalam Language Academy: test notification');

    // A family signs in and turns notifications on.
    const e = await db.get(`SELECT e.id, e.student_id, c.phone FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
      WHERE e.status = 'Active' AND s.archived_at IS NULL ORDER BY e.id LIMIT 1`);
    const code = (await M.post(`/api/students/${e.student_id}/family-link`, {})).data.code;
    const F = client();
    assert.equal((await F.post('/api/family/signin', { phone: e.phone, code })).status, 200);
    r = await F.get('/api/family/push/prefs');
    assert.deepEqual(r.data.kinds.map(k => k.kind), ['join_open', 'class_started', 'running_late', 'leave_choice']);
    assert.equal((await F.post('/api/family/push/devices', sub('f'))).status, 200);
    assert.equal((await F.post('/api/family/push/devices', sub('gone'))).status, 200);
    assert.equal((await h.anon.get('/api/family/push/prefs')).status, 401);
    const fams = await PUSH.familiesOf(db, [e.id]);
    assert.equal(fams.length, 1); assert.match(fams[0], /^f:\d+$/);
    assert.equal((await db.get('SELECT owner FROM push_devices WHERE endpoint = ?', ['https://push.example.test/f'])).owner, fams[0]);

    // Timed class pushes around one class (19:30, 40 minutes) with teacher A.
    process.env.TODAY_OVERRIDE = '2029-04-12';
    cl = await db.get(`INSERT INTO classes (enrollment_id, teacher_id, format, scheduled_at, duration_min, created_by) VALUES (?, ?, '1:1', '2029-04-12T19:30', 40, ?) RETURNING id`,
      [e.id, teacherA, ctx.managerId]);
    const tick = async () => { await PUSH.classPushes(db); return PUSH.flush(db); };
    at('19:00'); await tick();
    assert.equal(to('t1').filter(x => x.kind === 'class_soon').length, 0, 'too early');
    at('19:20'); await tick();
    const soon = to('t1').filter(x => x.kind === 'class_soon');
    assert.equal(soon.length, 1); assert.match(soon[0].title, /starts in 10 minutes/); assert.equal(soon[0].url, '/#/today');
    at('19:21'); await tick();
    assert.equal(to('t1').filter(x => x.kind === 'class_soon').length, 1, 'once only');
    at('19:25'); await tick();
    const join = to('f').filter(x => x.kind === 'join_open');
    assert.equal(join.length, 1); assert.match(join[0].title, /^Join is open · .+'s class at 7:30 PM IST$/); assert.equal(join[0].url, '/family');
    assert.equal(await db.get('SELECT id FROM push_devices WHERE endpoint = ?', ['https://push.example.test/gone']), undefined, 'a phone that unsubscribed is removed');
    at('19:36'); await tick();
    const ns = to('m').filter(x => x.kind === 'class_not_started');
    assert.equal(ns.length, 1); assert.match(ns[0].title, /hasn't started the 7:30 PM class/);
    assert.equal(to('t1').length, 2, 'class not started is for Managers only');

    // The teacher starts the class (skipping the setup check): the family hears it, once.
    r = await T1.post(`/api/classes/${cl.id}/start`, { skip_reason: 'Testing' });
    assert.equal(r.status, 200);
    assert.equal(to('f').filter(x => x.kind === 'class_started').length, 1);
    r = await T1.post(`/api/classes/${cl.id}/start`, {});
    assert.equal(r.status, 200); assert.equal(to('f').filter(x => x.kind === 'class_started').length, 1, 'opening the Meet again sends nothing');
    // Update the class: 15 minutes after the end (20:10 + 15) if still not updated; switched off by this teacher.
    at('20:26'); await tick();
    assert.equal(to('t1').filter(x => x.kind === 'class_update').length, 0, 'switched off in My notifications');
    assert.ok(await db.get(`SELECT key FROM push_sent WHERE key LIKE 'upd:%'`), 'still counted as done');
    await T1.put('/api/push/prefs', { off: [] });

    // Running late (a second class, before it starts).
    const cl2 = await db.get(`INSERT INTO classes (enrollment_id, teacher_id, format, scheduled_at, duration_min, created_by) VALUES (?, ?, '1:1', '2029-04-12T21:00', 40, ?) RETURNING id`,
      [e.id, teacherA, ctx.managerId]);
    r = await T1.post(`/api/classes/${cl2.id}/late`, { minutes: 10 });
    assert.equal(r.status, 200);
    const late = to('f').filter(x => x.kind === 'running_late');
    assert.equal(late.length, 1); assert.match(late[0].title, /running about 10 minutes late/);
    await db.run('DELETE FROM classes WHERE id = ?', [cl2.id]);

    // Family switches one kind off.
    await F.put('/api/family/push/prefs', { off: ['running_late', 'class_soon'] });
    assert.deepEqual((await F.get('/api/family/push/prefs')).data.kinds.filter(k => !k.on).map(k => k.kind), ['running_late']);

    // Teacher leave: the 1:1 family gets "please choose" with their link.
    const k = await db.get(`INSERT INTO leave_cases (teacher_id, date_from, date_to) VALUES (?, '2029-04-20', '2029-04-21') RETURNING id`, [teacherA]);
    await db.run(`INSERT INTO leave_choices (case_id, enrollment_id, label, class_ids, first_at, token) VALUES (?, ?, 'x', '1', '2029-04-20T19:30', 'push-tok')`, [k.id, e.id]);
    await PUSH.leaveChoices(db, k.id); await PUSH.flush(db);
    const lv = to('f').filter(x => x.kind === 'leave_choice');
    assert.equal(lv.length, 1); assert.equal(lv[0].url, '/c/push-tok'); assert.match(lv[0].title, /on leave: please choose/);
    await db.run('DELETE FROM leave_cases WHERE id = ?', [k.id]);

    // Bell kinds that also push (onboarding urgent to Admin/Manager, group demo to Sales); others stay in the bell only.
    const before = sent.length;
    await db.tx(async t => {
      await notify(t, [ctx.managerId], { kind: 'onboarding_urgent', title: 'Urgent: Test', body: 'x', link: '#/candidate/1' });
      await notify(t, [ctx.salesId], { kind: 'group_demo_due', title: 'Inform Test', link: '#/candidate/2' });
      await notify(t, [ctx.managerId], { kind: 'evaluation', title: 'Evaluation done: Test' });
    });
    await PUSH.flush(db);
    const fresh = sent.slice(before);
    assert.deepEqual(fresh.map(x => `${x.endpoint.split('/').pop()}:${x.kind}`).sort(), ['m:onboarding_urgent', 's:group_demo_due']);
    assert.equal(fresh.find(x => x.kind === 'onboarding_urgent').url, '/#/candidate/1');

    // Turning off on a device removes it.
    assert.equal((await T1.post('/api/push/devices/remove', { endpoint: 'https://push.example.test/t1' })).status, 200);
    assert.equal((await T1.post('/api/push/test', {})).status, 409);
  } finally {
    PUSH.sender.send = realSend;
    delete process.env.NOW_OVERRIDE; delete process.env.VAPID_PUBLIC_KEY; delete process.env.VAPID_PRIVATE_KEY;
    if (todayWas === undefined) delete process.env.TODAY_OVERRIDE; else process.env.TODAY_OVERRIDE = todayWas;
    if (cl) { await db.run('DELETE FROM audit_log WHERE entity = ? AND entity_id = ?', ['class', cl.id]).catch(() => {}); await db.run('DELETE FROM classes WHERE id = ?', [cl.id]); }
    await db.run('DELETE FROM push_devices'); await db.run('DELETE FROM push_off'); await db.run('DELETE FROM push_queue'); await db.run('DELETE FROM push_sent');
    await db.run(`DELETE FROM setup_checks WHERE day = '2029-04-12'`).catch(() => {});
  }
});
