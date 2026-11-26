'use strict';
// Free class times, suggested teachers, suggested groups and planned groups (round 1).
const { audit } = require('../audit');
const { bad, notFound, conflict, str, int, oneOf, idParam, isValidDate, isValidTime, GROUP_CAP, weekdayOf } = require('../util');
const slots = require('../slots');

const FORMATS = ['1:1', '3:1', '10:1'];
const COURSES = ['Starter', 'Reader', 'Writer', 'Malayalam Master'];

function readDays(v, { required = true } = {}) {
  const list = [...new Set(String(v ?? '').split(',').filter(x => x !== '').map(Number))];
  if (!list.length) { if (required) throw bad('Choose the class days', { field: 'Class days' }); return []; }
  if (list.some(d => !Number.isInteger(d) || d < 0 || d > 6)) throw bad('Class days are not valid', { field: 'Class days' });
  return list.sort((a, b) => a - b);
}
const readCourse = v => (v ? oneOf(v, COURSES, { name: 'Course' }) : null);

module.exports = (app, { db, access }) => {
  const { perm } = access;

  // Free weekly times for a plan (e.g. Mon–Fri, 1:1).
  app.get('/api/slots/free', perm('slots'), async (req, res) => {
    const days = readDays(req.query.days || '1,2,3,4,5');
    const format = oneOf(req.query.format || '1:1', FORMATS, { name: 'Class type' });
    res.json({ days, format, rows: await slots.freeTimes(db, { days, format, course: readCourse(req.query.course) }) });
  });

  // Suggested teachers for days + time (weekly), or one date (a demo).
  app.get('/api/slots/teachers', perm(['slots', 'pretests', 'admissions']), async (req, res) => {
    const q = req.query;
    const format = oneOf(q.format || '1:1', FORMATS, { name: 'Class type' });
    const time = str(q.time, { required: true, name: 'Time', max: 5 });
    if (!isValidTime(time)) throw bad('Time is not valid');
    let days; let date = null;
    if (q.date) { if (!isValidDate(q.date)) throw bad('Date is not valid'); date = q.date; days = [weekdayOf(date)]; } else days = readDays(q.days);
    res.json(await slots.suggestTeachers(db, { days, time, format, course: readCourse(q.course), date }));
  });

  app.get('/api/slots/groups', perm('slots'), async (_req, res) => res.json(await slots.suggestedGroups(db)));
  app.get('/api/slots/seats', perm('slots'), async (_req, res) => res.json(await slots.openSeats(db)));

  // "Not a match": hide this exact suggestion.
  app.post('/api/slots/groups/dismiss', perm('slots'), async (req, res) => {
    const key = str(req.body.key, { required: true, max: 400, name: 'Group' });
    if (!/^\d+(,\d+)+$/.test(key)) throw bad('Group is not valid');
    await db.run('INSERT INTO group_dismissals (key, dismissed_by) VALUES (?, ?) ON CONFLICT (key) DO NOTHING', [key, req.user.id]);
    res.json({ ok: true });
  });

  async function readPlanMembers(t, ids, { planId = null } = {}) {
    const waiting = new Map((await slots.waitingCandidates(t)).map(c => [c.id, c]));
    return ids.map(id => {
      const c = waiting.get(id);
      if (!c) throw bad('One of the students is no longer waiting for classes');
      if (c.group_plan_id && c.group_plan_id !== planId) throw conflict(`${c.student_name} is already in a planned group`);
      return c;
    });
  }

  // Plan a group: the chosen candidates, one teacher, one weekly time.
  app.post('/api/group-plans', perm('slots'), async (req, res) => {
    const b = req.body;
    const format = oneOf(b.format, ['3:1', '10:1'], { required: true, name: 'Class type' });
    const ids = [...new Set((Array.isArray(b.candidate_ids) ? b.candidate_ids : []).map(x => idParam(x)))];
    if (ids.length < 1) throw bad('Choose the students for the group');
    if (ids.length > GROUP_CAP[format]) throw bad(`A ${format} group has at most ${GROUP_CAP[format]} students`);
    const teacherId = int(b.teacher_id, { min: 1, required: true, name: 'Teacher' });
    const days = readDays(b.slot_days);
    const time = str(b.slot_time, { required: true, max: 5, name: 'Time (IST)' });
    if (!isValidTime(time)) throw bad('Time is not valid', { field: 'Time (IST)' });
    const course = readCourse(b.course);
    const teacher = await db.get('SELECT id, name, active, supports_3to1 FROM teachers WHERE id = ?', [teacherId]);
    if (!teacher || !teacher.active) throw notFound('Teacher');
    if (!teacher.supports_3to1) throw bad(`${teacher.name} is not set up for group classes`);
    const id = await db.tx(async t => {
      const members = await readPlanMembers(t, ids);
      const g = await t.get(`INSERT INTO group_plans (format, course, teacher_id, slot_days, slot_time, notes, created_by)
        VALUES (?,?,?,?,?,?,?) RETURNING id`, [format, course, teacherId, days.join(','), time, str(b.notes, { max: 500, name: 'Notes' }), req.user.id]);
      for (const m of members) {
        await t.run(`UPDATE candidates SET group_plan_id = ?, wanted_mode = ?, pref_days = ?, pref_time = ?, updated_at = now_iso() WHERE id = ?`,
          [g.id, format, days.join(','), time, m.id]);
      }
      await audit(t, req.user, 'group_plan', g.id, 'created', null, { format, course, teacher: teacher.name, days: days.join(','), time, students: members.map(m => m.student_name) });
      return g.id;
    });
    res.status(201).json({ id });
  });

  // Add a waiting student to a planned group / take one out (an empty plan is removed).
  app.post('/api/group-plans/:id/members', perm('slots'), async (req, res) => {
    const g = await db.get('SELECT * FROM group_plans WHERE id = ?', [idParam(req.params.id)]);
    if (!g) throw notFound('Planned group');
    const cid = idParam(req.body.candidate_id);
    await db.tx(async t => {
      const [m] = await readPlanMembers(t, [cid], { planId: g.id });
      const n = (await t.get(`SELECT COUNT(*)::int n FROM candidates c WHERE c.group_plan_id = ? AND c.status <> 'Cancelled'
        AND NOT EXISTS (SELECT 1 FROM students s JOIN enrollments e ON e.student_id = s.id WHERE s.candidate_id = c.id)`, [g.id])).n;
      const running = (await t.get(`SELECT COUNT(DISTINCT e.student_id)::int n FROM enrollments e WHERE e.teacher_id = ? AND e.class_mode = ?
        AND e.slot_time = ? AND e.status IN ('Active','Upcoming')`, [g.teacher_id, g.format, g.slot_time])).n;
      if (m.group_plan_id !== g.id && n + running >= GROUP_CAP[g.format]) throw conflict('This group is full');
      await t.run('UPDATE candidates SET group_plan_id = ?, wanted_mode = ?, pref_days = ?, pref_time = ?, updated_at = now_iso() WHERE id = ?',
        [g.id, g.format, g.slot_days, g.slot_time, m.id]);
      await audit(t, req.user, 'group_plan', g.id, 'member_added', null, { candidate_id: m.id, student: m.student_name });
    });
    res.json({ ok: true });
  });
  app.delete('/api/group-plans/:id/members/:cid', perm('slots'), async (req, res) => {
    const g = await db.get('SELECT * FROM group_plans WHERE id = ?', [idParam(req.params.id)]);
    if (!g) throw notFound('Planned group');
    const cid = idParam(req.params.cid);
    await db.tx(async t => {
      const c = await t.get('SELECT id, student_name FROM candidates WHERE id = ? AND group_plan_id = ?', [cid, g.id]);
      if (!c) throw notFound('Student in this group');
      await t.run('UPDATE candidates SET group_plan_id = NULL, updated_at = now_iso() WHERE id = ?', [c.id]);
      await audit(t, req.user, 'group_plan', g.id, 'member_removed', { candidate_id: c.id, student: c.student_name }, null);
      const left = (await t.get('SELECT COUNT(*)::int n FROM candidates WHERE group_plan_id = ?', [g.id])).n;
      if (!left) { await t.run('DELETE FROM group_plans WHERE id = ?', [g.id]); await audit(t, req.user, 'group_plan', g.id, 'removed', g, null); }
    });
    res.json({ ok: true });
  });

  // Planned groups (for the candidate page's "Add to a planned group").
  app.get('/api/group-plans', perm(['slots', 'pretests']), async (_req, res) => {
    const model = await slots.loadModel(db);
    res.json(model.plans.map(p => ({ id: p.id, format: p.format, course: p.course, teacher_id: p.teacher_id, teacher_name: p.teacher_name,
      slot_days: p.slot_days, slot_time: p.slot_time, members: p.member_list, cap: GROUP_CAP[p.format] })));
  });
};
