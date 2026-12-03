'use strict';
// Save admission books the classes: a past time moves to the next day, a clash skips to a later free day, warnings are
// noted. The family WhatsApp group is just its link. Family feedback on the student page. The Admin can delete an
// admitted test entry with everything, only before any money or completed class.
const h = require('./harness');
const { assert, ctx, M, S } = h;
const test = h.sharedTest(() => {}, () => {});

test('Auto-booking after admission, WhatsApp group link, family feedback, delete a test entry', async () => {
  const { db } = ctx;
  let r = await M.post('/api/teachers', { name: 'Teacher Auto', employment_type: 'Regular', supports_1to1: true, supports_3to1: true,
    hours: [1, 2, 3, 4, 5, 6].map(d => ({ weekday: d, start_time: '08:00', end_time: '21:00' })) });
  assert.equal(r.status, 201, JSON.stringify(r.data)); const tid = r.data.id;
  const admit = async (name, { paid = false, start = '2030-03-04', days = [1, 3, 5], time = '18:00', total = 6 } = {}) => {
    const c = (await M.post('/api/candidates', { first_name: name.split(' ')[0], last_name: 'Kid', age: 30, sales_rep_id: ctx.salesId, onboarding: 'direct',
      target_at: '2026-10-16T17:00', phone: '97' + Math.floor(1e7 + Math.random() * 8e7) })).data;
    assert.ok(c.id, JSON.stringify(c));
    const e = await M.post('/api/admissions', { candidate_id: c.id, idempotency_key: 'auto-' + name, course: 'Starter', class_mode: '1:1', slot_days: days, slot_time: time, total_classes: total,
      teacher_id: tid, start_date: start, total_fee: 1500, advance: { amount: 750, status: paid ? 'Paid' : 'Pending', date: paid ? '2026-10-15' : start, method: paid ? 'UPI' : null },
      final: { amount: 750, status: 'Pending', date: start } });
    assert.equal(e.status, 201, JSON.stringify(e.data));
    return { cid: c.id, sid: e.data.student_id, e: e.data };
  };

  // A clash on the first day: another student already has 18:00 on Mon 4 Mar with this teacher.
  const other = await admit('Clash Kid');
  r = await M.post('/api/classes', { enrollment_id: other.e.id, scheduled_at: '2030-03-04T18:00', duration_min: 30, acknowledge_warnings: true });
  assert.equal(r.status, 201, JSON.stringify(r.data));

  const a = await admit('Auto Kid');
  r = await M.post('/api/classes/auto', { enrollment_id: a.e.id, start_date: '2030-03-04', time: '18:00', weekdays: [1, 3, 5], count: 6 });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.booked.length, 6, 'all six booked');
  assert.equal(r.data.booked[0].scheduled_at, '2030-03-06T18:00', 'the clash day is skipped');
  assert.equal(r.data.skipped.length, 1); assert.match(r.data.skipped[0].reason, /already has a class/);
  assert.equal(r.data.booked[5].scheduled_at, '2030-03-18T18:00', 'a later free day takes its place');
  assert.equal((await db.get('SELECT COUNT(*)::int n FROM classes WHERE enrollment_id = ?', [a.e.id])).n, 6);
  // Nothing more fits in the package: no extra classes.
  r = await M.post('/api/classes/auto', { enrollment_id: a.e.id, start_date: '2030-03-04', time: '18:00', weekdays: [1, 3, 5], count: 6 });
  assert.equal(r.status, 201); assert.equal(r.data.wanted, 0); assert.equal(r.data.booked.length, 0);

  // A time that has already passed today moves to the next day; outside working hours is booked and noted.
  const istToday = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const b = await admit('Early Kid', { start: istToday, days: [0, 1, 2, 3, 4, 5, 6], time: '00:01', total: 2 });
  r = await M.post('/api/classes/auto', { enrollment_id: b.e.id, start_date: istToday, time: '00:01', weekdays: [0, 1, 2, 3, 4, 5, 6], count: 2 });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.skipped[0].scheduled_at, `${istToday}T00:01`); assert.match(r.data.skipped[0].reason, /already passed/);
  assert.ok(r.data.booked.every(x => x.scheduled_at > `${istToday}T00:01`));
  assert.ok(r.data.booked.some(x => x.warnings.some(w => /working hours/.test(w))), 'outside hours is noted');
  const note = await db.get(`SELECT reason AS note FROM audit_events WHERE entity = 'class' AND entity_id = ? AND action = 'scheduled'`, [r.data.booked[0].id]);
  assert.match(note.note, /Booked automatically; warnings noted/);
  // WhatsApp group: only the link; saving it ticks "group created".
  assert.equal((await M.put(`/api/candidates/${a.cid}/whatsapp-link`, { link: 'chat.whatsapp.com/x' })).status, 400);
  r = await M.put(`/api/candidates/${a.cid}/whatsapp-link`, { link: 'https://chat.whatsapp.com/AbcDef' });
  assert.equal(r.status, 200); assert.equal(r.data.whatsapp_link, 'https://chat.whatsapp.com/AbcDef'); assert.ok(r.data.whatsapp_group_at);
  r = await M.put(`/api/candidates/${a.cid}/whatsapp-link`, { link: '' });
  assert.equal(r.data.whatsapp_link, null); assert.ok(r.data.whatsapp_group_at, 'clearing the link keeps the step');

  // Family feedback: the Manager sees it; Sales do not.
  assert.equal((await S.get(`/api/students/${a.sid}/family-feedback`)).status, 403);
  r = await M.get(`/api/students/${a.sid}/family-feedback`);
  assert.equal(r.status, 200); assert.deepEqual(Object.keys(r.data).sort(), ['class_avg', 'class_count', 'classes', 'courses', 'team', 'thanks']);

  // Delete a test entry: Admin only, typed confirmation, only before money or a completed class.
  assert.equal((await S.get(`/api/candidates/${a.cid}/everything`)).status, 403);
  r = await M.get(`/api/candidates/${a.cid}/everything`);
  assert.equal(r.data.allowed, true); assert.equal(r.data.classes, 6); assert.equal(r.data.confirm_text, 'DELETE AUTO');
  assert.equal((await S.del(`/api/candidates/${a.cid}/everything`, { reason: 'Test entry', confirm: 'DELETE AUTO' })).status, 403);
  assert.equal((await M.del(`/api/candidates/${a.cid}/everything`, { reason: 'Test entry', confirm: 'DELETE KID' })).status, 400);
  assert.equal((await M.del(`/api/candidates/${a.cid}/everything`, { confirm: 'DELETE AUTO' })).status, 400, 'a reason is needed');
  r = await M.del(`/api/candidates/${a.cid}/everything`, { reason: 'Test entry', confirm: 'delete auto' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.classes, 6); assert.equal(r.data.payments, 2);
  assert.equal((await M.get(`/api/candidates/${a.cid}`)).status, 404);
  assert.equal((await M.get(`/api/students/${a.sid}`)).status, 404);
  assert.equal((await db.get('SELECT COUNT(*)::int n FROM classes WHERE enrollment_id = ?', [a.e.id])).n, 0);
  assert.equal((await db.get('SELECT COUNT(*)::int n FROM payments WHERE enrollment_id = ?', [a.e.id])).n, 0);
  const log = await db.get(`SELECT reason FROM audit_events WHERE entity = 'candidate' AND entity_id = ? AND action = 'deleted_everything'`, [a.cid]);
  assert.equal(log.reason, 'Test entry');

  // Money received: not allowed (archive the student instead).
  const p = await admit('Paid Kid', { paid: true });
  r = await M.get(`/api/candidates/${p.cid}/everything`); assert.equal(r.data.allowed, false);
  r = await M.del(`/api/candidates/${p.cid}/everything`, { reason: 'Test entry', confirm: 'DELETE PAID' });
  assert.equal(r.status, 400); assert.match(r.data.error, /Money has been received/);
  // A completed class: not allowed either.
  r = await M.post('/api/classes/auto', { enrollment_id: other.e.id, start_date: '2030-03-04', time: '19:00', weekdays: [2], count: 1 });
  await db.run(`UPDATE classes SET status = 'Completed' WHERE enrollment_id = ? AND scheduled_at = '2030-03-04T18:00'`, [other.e.id]);
  r = await M.del(`/api/candidates/${other.cid}/everything`, { reason: 'Test entry', confirm: 'DELETE CLASH' });
  assert.equal(r.status, 400); assert.match(r.data.error, /completed/);
});
