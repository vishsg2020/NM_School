'use strict';
// Onboarding outcomes and "one detail, one place": the first class date (date only) for a Direct admission; a demo booked
// with a teacher at a time is arranged in one step; what happened next (call again, park, not interested, other, book the
// demo again, skip the demo, after a group demo webinar, family ready) with one "Call again" reminder for the sales rep.
const h = require('./harness');
const { assert, ctx, M, S } = h;
const test = h.sharedTest(() => {}, () => {});
const onboarding = require('../../src/onboarding');

test('Onboarding outcomes: one-step arranged, call again reminder, park, not interested, rebook, skip demo, webinar, family ready', async () => {
  const { db, teacherA } = ctx;
  const TA = h.client(); await TA.login('t1@x.in');
  const phone = () => '93' + Math.floor(1e7 + Math.random() * 8e7);
  const base = { last_name: 'Out', age: 30, sales_rep_id: ctx.salesId };
  const at = iso => { process.env.NOW_OVERRIDE = iso; };
  const today0 = process.env.TODAY_OVERRIDE;
  try {
    at('2026-10-15T04:30:00Z'); // 10:00 IST

    // Direct admission: the first class date only.
    let r = await S.post('/api/candidates', { ...base, first_name: 'Dir', phone: phone(), onboarding: 'direct', target_at: 'x' });
    assert.equal(r.status, 400); assert.equal(r.data.field, 'First class date *');
    r = await S.post('/api/candidates', { ...base, first_name: 'Dir', phone: phone(), onboarding: 'direct', target_at: '2026-10-20' });
    assert.equal(r.status, 201, JSON.stringify(r.data)); const direct = r.data;
    assert.equal(direct.target_at, '2026-10-20'); assert.equal(direct.urgency.level, 'green');

    // Edit's one tick: Cancelled (not joining), and untick to reopen.
    r = await S.patch(`/api/candidates/${direct.id}`, { cancelled: true });
    assert.equal(r.data.status, 'Cancelled');
    r = await S.patch(`/api/candidates/${direct.id}`, { cancelled: false });
    assert.equal(r.data.status, 'Direct Admission');

    // A demo booked with a teacher at a time is arranged (no separate "Demo arranged" tick).
    r = await M.post('/api/candidates', { ...base, first_name: 'Booked', phone: phone(), onboarding: 'demo', pretest_at: '2026-10-16T18:00', time_confirmation: 'Confirmed', pretest_teacher_id: teacherA });
    assert.equal(r.status, 201); const booked = r.data;
    assert.ok(booked.arranged_at, 'arranged'); assert.equal(booked.urgency, null);
    r = await S.post('/api/candidates', { ...base, first_name: 'Later', phone: phone(), onboarding: 'demo', pretest_at: '2026-10-17T18:00', time_confirmation: 'Confirmed' });
    const later = r.data; assert.ok(!later.arranged_at);
    r = await M.patch(`/api/candidates/${later.id}`, { pretest_teacher_id: teacherA });
    assert.ok(r.data.arranged_at, 'booking the teacher arranges it');

    // Outcomes: not for teachers; Call again needs a date.
    assert.equal((await TA.post(`/api/candidates/${booked.id}/outcome`, { kind: 'park' })).status, 403);
    assert.equal((await S.post(`/api/candidates/${booked.id}/outcome`, { kind: 'call_again' })).status, 400);
    assert.equal((await S.post(`/api/candidates/${booked.id}/outcome`, { kind: 'bogus' })).status, 400);

    // A demo request not yet booked: call again on a date → leaves Needs attention until then, then one reminder.
    r = await S.post('/api/candidates', { ...base, first_name: 'Callme', phone: phone(), onboarding: 'demo' });
    const callme = r.data;
    await db.run(`UPDATE candidates SET created_at = '2026-10-15T04:30:00.000Z' WHERE id = ?`, [callme.id]);
    r = await S.post(`/api/candidates/${callme.id}/outcome`, { kind: 'call_again', date: '2026-10-16', time: '18:00', reason: 'Busy / not answering', note: 'Call after work' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.call_again_at, '2026-10-16T18:00'); assert.equal(r.data.outcome, 'call_again'); assert.equal(r.data.urgency, null);
    assert.ok(!(await M.get('/api/candidates?attention=1')).data.some(c => c.id === callme.id), 'off Needs attention while waiting');
    const bells = async () => (await db.get(`SELECT COUNT(*)::int n FROM notifications WHERE kind = 'call_again' AND link = ?`, [`#/candidate/${callme.id}`])).n;
    await onboarding.callAgainDue(db, Date.parse('2026-10-16T12:00:00Z')); // 17:30 IST: not yet
    assert.equal(await bells(), 0);
    at('2026-10-16T12:31:00Z'); // 18:01 IST
    assert.ok(await onboarding.callAgainDue(db) >= 1);
    assert.equal(await bells(), 1);
    const bell = await db.get(`SELECT user_id, title, body FROM notifications WHERE kind = 'call_again' AND link = ?`, [`#/candidate/${callme.id}`]);
    assert.equal(bell.user_id, ctx.salesId); assert.match(bell.title, /Call Callme Out's family again/); assert.match(bell.body, /Busy \/ not answering · Call after work/);
    assert.equal(await onboarding.callAgainDue(db), 0, 'only once');
    assert.ok((await M.get(`/api/candidates/${callme.id}`)).data.urgency, 'back on Needs attention after the date');
    at('2026-10-15T04:30:00Z');

    // Park for later: a reminder in 30 days.
    process.env.TODAY_OVERRIDE = '2026-10-15';
    r = await S.post(`/api/candidates/${callme.id}/outcome`, { kind: 'park', note: 'After the exams' });
    assert.equal(r.data.call_again_at, '2026-11-14'); assert.equal(r.data.outcome, 'park'); assert.equal(r.data.call_reminded_at, null);

    // Other: a note is needed.
    assert.equal((await S.post(`/api/candidates/${callme.id}/outcome`, { kind: 'other' })).status, 400);
    r = await S.post(`/api/candidates/${callme.id}/outcome`, { kind: 'other', note: 'Father will call us' });
    assert.equal(r.status, 200); assert.equal(r.data.call_again_at, null);

    // Not interested: a reason, the candidate is Cancelled; nothing more until reopened.
    assert.equal((await S.post(`/api/candidates/${callme.id}/outcome`, { kind: 'not_interested' })).status, 400);
    r = await S.post(`/api/candidates/${callme.id}/outcome`, { kind: 'not_interested', reason: 'Fees too high' });
    assert.equal(r.data.status, 'Cancelled'); assert.equal(r.data.outcome_reason, 'Fees too high');
    assert.equal((await S.post(`/api/candidates/${callme.id}/outcome`, { kind: 'park' })).status, 400, 'reopen first');
    r = await S.patch(`/api/candidates/${callme.id}`, { cancelled: false });
    assert.equal(r.data.status, 'Time Required'); assert.equal(r.data.outcome, null);
    const log = await db.get(`SELECT reason FROM audit_events WHERE entity = 'candidate' AND entity_id = ? AND action = 'outcome' ORDER BY id DESC LIMIT 1`, [callme.id]);
    assert.equal(log.reason, 'Not interested · Fees too high');

    // The demo didn't happen: book it again (the teacher is told), or skip the demo and go to admission.
    r = await S.post(`/api/candidates/${booked.id}/outcome`, { kind: 'rebook', date: '2026-10-19' });
    assert.equal(r.status, 400, 'date and time');
    r = await S.post(`/api/candidates/${booked.id}/outcome`, { kind: 'rebook', date: '2026-10-19', time: '17:30' });
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.pretest_at, '2026-10-19T17:30'); assert.equal(r.data.status, 'Scheduled');
    const moved = await db.get(`SELECT n.title, n.body FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.email = 't1@x.in' AND n.kind = 'pretest_moved' ORDER BY n.id DESC LIMIT 1`);
    assert.match(moved.title, /Demo moved: Booked Out/); assert.match(moved.body, /19 Oct 2026, 5:30 PM IST \(was 16 Oct 2026, 6:00 PM\)/);
    r = await S.post(`/api/candidates/${booked.id}/outcome`, { kind: 'to_direct', date: '2026-10-21' });
    assert.equal(r.data.onboarding, 'direct'); assert.equal(r.data.status, 'Direct Admission'); assert.equal(r.data.target_at, '2026-10-21');
    assert.equal(r.data.pretest_at, null); assert.equal(r.data.pretest_teacher_id, teacherA, 'the demo teacher is kept for the admission');
    const pend = (await M.get('/api/admissions/pending')).data.find(p => p.candidate_id === booked.id);
    assert.ok(pend); assert.equal(pend.first_date, '2026-10-21'); assert.equal(pend.demo_teacher_id, teacherA);

    // Group demo (a webinar): afterwards the family wants classes → a 1:1 demo, or a Direct admission.
    r = await S.post('/api/candidates', { ...base, first_name: 'Web', phone: phone(), onboarding: 'group', target_at: '2026-10-18' });
    const web = r.data;
    assert.equal((await S.post(`/api/candidates/${web.id}/outcome`, { kind: 'rebook', date: '2026-10-19', time: '10:00' })).status, 400);
    r = await S.post(`/api/candidates/${web.id}/outcome`, { kind: 'to_demo', date: '2026-10-22', time: '11:00' });
    assert.equal(r.data.onboarding, 'demo'); assert.equal(r.data.status, 'Scheduled'); assert.equal(r.data.target_at, null); assert.equal(r.data.time_confirmation, 'Confirmed');
    r = await S.post('/api/candidates', { ...base, first_name: 'Web2', phone: phone(), onboarding: 'group', target_at: '2026-10-18' });
    r = await S.post(`/api/candidates/${r.data.id}/outcome`, { kind: 'to_direct', date: '2026-10-25' });
    assert.equal(r.data.status, 'Direct Admission');

    // Demo result "Not ready yet": the same Call again reminder; later the family is ready → Confirmed, ready for admission.
    r = await M.post('/api/candidates', { ...base, first_name: 'Decide', phone: phone(), onboarding: 'demo', pretest_at: '2026-10-14T10:00', time_confirmation: 'Confirmed', pretest_teacher_id: teacherA });
    const dec = r.data;
    r = await TA.put(`/api/candidates/${dec.id}/result`, { recommended_course: 'Reader', assessment: 'Reads slowly', admission_status: 'Follow-up', objection: 'Fees', followup_date: '2026-10-20', followup_time: '19:00' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    let cd = (await S.get(`/api/candidates/${dec.id}`)).data;
    assert.equal(cd.call_again_at, '2026-10-20T19:00'); assert.equal(cd.outcome_reason, 'Fees'); assert.equal(cd.status, 'Follow-up');
    assert.equal((await S.post(`/api/candidates/${booked.id}/outcome`, { kind: 'ready' })).status, 400);
    r = await S.post(`/api/candidates/${dec.id}/outcome`, { kind: 'ready', note: 'Paying in full' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    cd = (await M.get(`/api/candidates/${dec.id}`)).data;
    assert.equal(cd.result.admission_status, 'Confirmed'); assert.ok(cd.student_id); assert.equal(cd.status, 'Completed'); assert.equal(cd.call_again_at, null);
    assert.ok((await M.get('/api/admissions/pending')).data.some(p => p.candidate_id === dec.id), 'ready for admission');

    // Calls: the child's name and the parent's name, separately.
    r = await S.post('/api/calls', { phone: '+91 98470 66601', name: 'Anu', parent_name: 'Sreeja', response: 'Demo requested' });
    assert.equal(r.status, 201, JSON.stringify(r.data)); assert.equal(r.data.name, 'Anu'); assert.equal(r.data.parent_name, 'Sreeja');
    r = await S.patch(`/api/leads/${r.data.id}`, { parent_name: 'Sreeja Nair' });
    assert.equal(r.data.parent_name, 'Sreeja Nair');
  } finally {
    delete process.env.NOW_OVERRIDE; if (today0 === undefined) delete process.env.TODAY_OVERRIDE; else process.env.TODAY_OVERRIDE = today0;
  }
});
