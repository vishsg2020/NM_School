'use strict';
const { audit, history } = require('../audit');
const { refreshEndDate, activateRenewal, closedDates } = require('../school-rules');
const {
  bad, notFound, forbidden, conflict, str, int, oneOf, bool, isValidDate, isValidDateTime, isValidTime,
  weekdayOf, addMinutes, today, idParam,
} = require('../util');
const { isGroup, GROUP_CAP } = require('../util');

const STATUSES = ['Scheduled', 'Completed', 'Cancelled', 'Student Absent', 'Teacher Absent', 'Rescheduled'];
const INACTIVE = `('Cancelled','Rescheduled')`;
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DEFAULT_DURATION = { '1:1': 30, '3:1': 40, '10:1': 40 };

const SELECT = `
  SELECT cl.*, t.name AS teacher_name, e.course, e.student_id, e.total_classes, e.completed_classes, e.meet_link, e.platform,
         (e.total_classes - e.completed_classes) AS remaining_classes, e.status AS enrollment_status,
         c.student_name, c.lead_id, rb.name AS recorded_by_name, (s.registered_at IS NOT NULL) AS family_registered,
         fb.token AS feedback_token, fb.submitted_at AS feedback_at, fb.rating AS feedback_rating, fb.tags AS feedback_tags, fb.comment AS feedback_comment
  FROM classes cl
  JOIN teachers t ON t.id = cl.teacher_id
  JOIN enrollments e ON e.id = cl.enrollment_id
  JOIN students s ON s.id = e.student_id
  JOIN candidates c ON c.id = s.candidate_id
  LEFT JOIN users rb ON rb.id = cl.recorded_by
  LEFT JOIN feedback fb ON fb.class_id = cl.id AND fb.kind = 'class'`;
// Teachers see their average rating (Dashboard) but not each parent's answer.
const forTeacher = r => { const { feedback_rating, feedback_tags, feedback_comment, ...rest } = r; return rest; };

/**
 * Checks one proposed class. Returns { errors: [], warnings: [] }.
 * errors block saving; warnings need explicit acknowledgement.
 * `pending` lets a batch check against classes proposed earlier in the same batch.
 */
async function checkSlot(db, { enrollment, teacher, start, duration, excludeId = 0, pending = [] }) {
  const errors = []; const warnings = [];
  const end = addMinutes(start, duration);
  const fmt = enrollment.class_mode;
  if (!teacher.active) errors.push(`${teacher.name} is inactive`);
  if (fmt === '1:1' && !teacher.supports_1to1) errors.push(`${teacher.name} is not configured for 1:1 classes`);
  if (isGroup(fmt) && !teacher.supports_3to1) errors.push(`${teacher.name} is not configured for group classes (3:1 / 10:1)`);

  const rows = await db.all(`SELECT cl.id, cl.enrollment_id, cl.teacher_id, cl.scheduled_at, cl.duration_min, cl.format, e.student_id
    FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id
    WHERE substr(cl.scheduled_at,1,10) = ? AND cl.status NOT IN ${INACTIVE} AND cl.id <> ?
      AND (cl.teacher_id = ? OR e.student_id = ?)`, [start.slice(0, 10), excludeId, teacher.id, enrollment.student_id]);
  for (const p of pending) rows.push(p);

  const overlaps = r => r.scheduled_at < end && start < addMinutes(r.scheduled_at, r.duration_min);
  for (const r of rows.filter(overlaps)) {
    if (r.student_id === enrollment.student_id) { errors.push(`Student already has a class at ${r.scheduled_at.slice(11)} on ${r.scheduled_at.slice(0, 10)}`); break; }
  }
  const teacherOverlaps = rows.filter(r => r.teacher_id === teacher.id && overlaps(r) && r.student_id !== enrollment.student_id);
  if (teacherOverlaps.length) {
    if (fmt === '1:1') errors.push(`${teacher.name} already has a class overlapping ${start.slice(11)} on ${start.slice(0, 10)} (1:1 allows one student)`);
    else {
      const sameGroup = teacherOverlaps.every(r => r.format === fmt && isGroup(fmt) && r.scheduled_at === start && r.duration_min === duration);
      if (!sameGroup) errors.push(`${teacher.name} has a different class overlapping ${start.slice(11)} on ${start.slice(0, 10)}`);
      else if (teacherOverlaps.length >= GROUP_CAP[fmt]) errors.push(`The ${fmt} group at ${start.slice(11)} on ${start.slice(0, 10)} already has ${GROUP_CAP[fmt]} students`);
    }
  }

  // A short break between a teacher's classes (Settings → Teachers): warn, and say the first time that leaves the gap.
  const gap = (await require('../teacher-kit').settings(db)).class_gap_min;
  if (gap > 0) {
    const mins = (a, b) => (Date.parse(`${b}:00Z`) - Date.parse(`${a}:00Z`)) / 60000;
    for (const r of rows) {
      if (r.teacher_id !== teacher.id || overlaps(r) || r.student_id === enrollment.student_id) continue;
      const rEnd = addMinutes(r.scheduled_at, r.duration_min);
      const before = mins(rEnd, start); const after = mins(end, r.scheduled_at);
      if (before >= 0 && before < gap) { warnings.push(`Too close to another class: ${teacher.name}'s class on ${start.slice(0, 10)} ends at ${rEnd.slice(11)} and this one starts at ${start.slice(11)}. Teachers need ${gap} minutes between classes; ${addMinutes(rEnd, gap).slice(11)} would leave the gap.`); break; }
      if (after >= 0 && after < gap) { warnings.push(`Too close to another class: this one ends at ${end.slice(11)} and ${teacher.name}'s next class on ${start.slice(0, 10)} starts at ${r.scheduled_at.slice(11)}. Teachers need ${gap} minutes between classes.`); break; }
    }
  }
  // Soft checks (configuration-based).
  const wd = weekdayOf(start); const st = start.slice(11); const et = end.slice(11);
  const crossesMidnight = end.slice(0, 10) !== start.slice(0, 10);
  const hours = await db.all('SELECT * FROM teacher_hours WHERE teacher_id = ? AND weekday = ?', [teacher.id, wd]);
  if (crossesMidnight || !hours.some(h => h.start_time <= st && et <= h.end_time))
    warnings.push(`${DAY[wd]} ${st}–${et} is outside ${teacher.name}'s working hours`);
  const allSlots = (await db.get('SELECT COUNT(*) n FROM teacher_slots WHERE teacher_id = ?', [teacher.id])).n;
  if (allSlots) {
    const slots = await db.all('SELECT * FROM teacher_slots WHERE teacher_id = ? AND weekday = ?', [teacher.id, wd]);
    if (!slots.some(s => s.start_time <= st && et <= s.end_time && (s.format === 'Any' || s.format === fmt)))
      warnings.push(`${DAY[wd]} ${st}–${et} is not inside one of ${teacher.name}'s ${fmt} availability slots`);
  }
  if (teacher.monthly_capacity != null) {
    const month = start.slice(0, 7);
    const joinsExistingGroup = isGroup(fmt) && teacherOverlaps.length > 0;
    const existing = (await db.get(`SELECT COUNT(DISTINCT scheduled_at) n FROM classes
      WHERE teacher_id = ? AND substr(scheduled_at,1,7) = ? AND status NOT IN ${INACTIVE} AND id <> ?`, [teacher.id, month, excludeId])).n;
    const pendingSessions = new Set(pending.filter(p => p.teacher_id === teacher.id && p.scheduled_at.slice(0, 7) === month).map(p => p.scheduled_at)).size;
    const total = existing + pendingSessions + (joinsExistingGroup ? 0 : 1);
    if (total > teacher.monthly_capacity)
      warnings.push(`${teacher.name} would have ${total} sessions in ${month}, above the configured monthly capacity of ${teacher.monthly_capacity}`);
  }
  // Holidays and teacher leave: warn, never block.
  warnings.push(...await require('../leave').bookingWarnings(db, teacher.id, start, teacher.name));
  if (start.slice(0, 10) < enrollment.start_date) warnings.push(`${start.slice(0, 10)} is before the enrollment start date (${enrollment.start_date})`);
  return { errors, warnings };
}

// A Regular teacher on a course of 1-3 days a week waits for the Admin (see admission-helpers).
const WAITING_MSG = 'Classes are on hold: a Regular teacher for 1-3 days a week needs the Admin\'s approval first';

module.exports = (app, { db , access }) => {
  const { perm, requireAdmin: admin } = access;
  const getClass = id => db.get(`${SELECT} WHERE cl.id = ?`, [id]);
  const own = (user, cl) => user.role === 'manager' || (user.role === 'teacher' && cl.teacher_id === user.teacher_id);

  app.get('/api/classes', perm('classes'), async (req, res) => {
    const q = req.query; const where = []; const p = {};
    if (req.user.role === 'teacher') { where.push('cl.teacher_id = @me'); p.me = req.user.teacher_id; }
    if (q.student) { where.push('e.student_id = @sid'); p.sid = idParam(q.student); }
    if (q.teacher && req.user.role === 'manager') { where.push('cl.teacher_id = @tid'); p.tid = idParam(q.teacher); }
    if (q.enrollment) { where.push('cl.enrollment_id = @eid'); p.eid = idParam(q.enrollment); }
    if (q.status) {
      if (q.status === 'needs_update') { where.push(`cl.status = 'Scheduled' AND substr(cl.scheduled_at,1,10) < @today`); p.today = today(); }
      else if (STATUSES.includes(q.status)) { where.push('cl.status = @status'); p.status = q.status; }
    }
    if (q.date && isValidDate(q.date)) { where.push('substr(cl.scheduled_at,1,10) = @date'); p.date = q.date; }
    if (q.date_from && isValidDate(q.date_from)) { where.push('substr(cl.scheduled_at,1,10) >= @df'); p.df = q.date_from; }
    if (q.date_to && isValidDate(q.date_to)) { where.push('substr(cl.scheduled_at,1,10) <= @dt'); p.dt = q.date_to; }
    if (q.sales_rep && req.user.role === 'manager') { where.push('e.sales_rep_id = @rep'); p.rep = idParam(q.sales_rep); }
    if (['1:1', '3:1', '10:1'].includes(q.format)) { where.push('cl.format = @fmt'); p.fmt = q.format; }
    if (q.q) { where.push('(c.student_name ILIKE @q OR cl.class_code ILIKE @q OR c.lead_id ILIKE @q)'); p.q = `%${q.q}%`; }
    const order = q.order === 'asc' ? 'ASC' : 'DESC';
    const rows = await db.all(`${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY cl.scheduled_at ${order}, cl.id LIMIT 2000`, p);
    res.json(req.user.role === 'teacher' ? rows.map(forTeacher) : rows);
  });

  app.get('/api/classes/:id', perm('classes'), async (req, res) => {
    const cl = await getClass(idParam(req.params.id));
    if (!cl || !own(req.user, cl)) throw notFound('Class');
    res.json({ ...(req.user.role === 'teacher' ? forTeacher(cl) : cl), history: await history(db, 'class', cl.id) });
  });

  /** Validates the request and works out the class times. Runs the checks on `h` (pool or transaction). */
  async function plan(req, h) {
    const b = req.body;
    const enrollmentId = int(b.enrollment_id, { min: 1, required: true, name: 'Enrollment' });
    const enrollment = await h.get('SELECT * FROM enrollments WHERE id = ?', [enrollmentId]);
    if (!enrollment) throw notFound('Enrollment');
    if (req.user.role === 'teacher' && enrollment.teacher_id !== req.user.teacher_id) throw notFound('Enrollment');
    if (!['Active', 'Upcoming'].includes(enrollment.status)) throw bad(`Enrollment is ${enrollment.status}; classes can only be scheduled for Active or Upcoming courses`);
    let teacherId = enrollment.teacher_id;
    if (b.teacher_id && Number(b.teacher_id) !== enrollment.teacher_id) {
      if (req.user.role !== 'manager') throw forbidden();
      teacherId = int(b.teacher_id, { min: 1, name: 'Teacher' });
    }
    const teacher = await h.get('SELECT * FROM teachers WHERE id = ?', [teacherId]);
    if (!teacher) throw bad('Teacher not found');
    const duration = int(b.duration_min ?? DEFAULT_DURATION[enrollment.class_mode], { min: 5, max: 240, name: 'Duration (minutes)' });

    let starts = [];
    if (b.scheduled_at) {
      if (!isValidDateTime(b.scheduled_at)) throw bad('Class date/time is not valid');
      starts = [b.scheduled_at];
    } else {
      if (!isValidDate(b.start_date)) throw bad('Choose a valid first date');
      if (!isValidTime(b.time)) throw bad('Choose a valid class time (HH:MM)');
      const days = Array.isArray(b.weekdays) ? b.weekdays.map(Number).filter(d => d >= 0 && d <= 6) : [];
      if (!days.length) throw bad('Choose at least one weekday');
      const count = int(b.count, { min: 1, max: 200, required: true, name: 'Number of classes' });
      let d = b.start_date;
      const closed = await closedDates(h); // closed academy holidays are skipped
      for (let guard = 0; starts.length < count && guard < 1500; guard++) {
        if (days.includes(weekdayOf(d)) && !closed.has(d)) starts.push(`${d}T${b.time}`);
        d = addMinutes(`${d}T00:00`, 1440).slice(0, 10);
      }
    }
    const upcoming = (await h.get(`SELECT COUNT(*) n FROM classes WHERE enrollment_id = ? AND status = 'Scheduled'`, [enrollment.id])).n;
    const results = []; const pending = [];
    for (const s of starts) {
      const r = await checkSlot(h, { enrollment, teacher, start: s, duration, pending });
      results.push({ scheduled_at: s, ...r });
      pending.push({ id: -1, enrollment_id: enrollment.id, scheduled_at: s, duration_min: duration, format: enrollment.class_mode, student_id: enrollment.student_id, teacher_id: teacher.id });
    }
    const remaining = enrollment.total_classes - enrollment.completed_classes;
    const general = [];
    if (upcoming + starts.length > remaining)
      general.push(`This makes ${upcoming + starts.length} scheduled classes but only ${remaining} classes remain in the package`);
    return { enrollment, teacher, duration, results, general };
  }

  app.post('/api/classes/check', perm('classes'), async (req, res) => {
    const { results, general } = await plan(req, db);
    res.json({ results, general });
  });

  app.post('/api/classes', perm('classes'), async (req, res) => {
    const ids = await db.tx(async t => {
      // Serialise bookings for the same teacher and student so two people can't take the same slot at once.
      const enr = await t.get('SELECT student_id, teacher_id FROM enrollments WHERE id = ?', [idParam(req.body.enrollment_id)]);
      if (enr) {
        await t.get('SELECT id FROM students WHERE id = ? FOR UPDATE', [enr.student_id]);
        await t.get('SELECT id FROM teachers WHERE id = ? FOR UPDATE', [req.body.teacher_id ? idParam(req.body.teacher_id) : enr.teacher_id]);
      }
      const { enrollment, teacher, duration, results, general } = await plan(req, t);
      if (enrollment.teacher_ok === 'waiting') throw conflict(WAITING_MSG, { code: 'NEEDS_APPROVAL' });
      const errs = results.filter(r => r.errors.length);
      if (errs.length) throw conflict(`${errs.length} of ${results.length} class(es) cannot be scheduled`, { code: 'SCHEDULE_CONFLICT', results, general });
      const warns = results.some(r => r.warnings.length) || general.length;
      if (warns && !bool(req.body.acknowledge_warnings))
        throw conflict('Please review the scheduling warnings', { code: 'NEEDS_ACK', results, general });
      const out = [];
      for (const r of results) {
        const x = await t.get(`INSERT INTO classes (enrollment_id, teacher_id, format, scheduled_at, duration_min, created_by)
          VALUES (?,?,?,?,?,?) RETURNING id`, [enrollment.id, teacher.id, enrollment.class_mode, r.scheduled_at, duration, req.user.id]);
        await audit(t, req.user, 'class', x.id, 'scheduled', null, { scheduled_at: r.scheduled_at, teacher_id: teacher.id, duration_min: duration },
          r.warnings.length ? 'Warnings acknowledged: ' + r.warnings.join('; ') : null);
        out.push(x.id);
      }
      return out;
    });
    const rows = [];
    for (const id of ids) rows.push(await getClass(id));
    res.status(201).json(rows);
  });

  // Book a course's classes in one go, right after an admission or a renewal.
  // A time already past and a clash are skipped (the next free day is taken instead); warnings are accepted and noted.
  app.post('/api/classes/auto', perm('classes'), async (req, res) => {
    const b = req.body;
    const out = await db.tx(async t => {
      const enrollment = await t.get('SELECT * FROM enrollments WHERE id = ?', [int(b.enrollment_id, { min: 1, required: true, name: 'Enrollment' })]);
      if (!enrollment) throw notFound('Enrollment');
      if (req.user.role === 'teacher' && enrollment.teacher_id !== req.user.teacher_id) throw notFound('Enrollment');
      if (!['Active', 'Upcoming'].includes(enrollment.status)) throw bad(`Enrollment is ${enrollment.status}; classes can only be booked for Active or Upcoming courses`);
      if (enrollment.teacher_ok === 'waiting') throw conflict(WAITING_MSG, { code: 'NEEDS_APPROVAL' });
      await t.get('SELECT id FROM students WHERE id = ? FOR UPDATE', [enrollment.student_id]);
      const teacher = await t.get('SELECT * FROM teachers WHERE id = ? FOR UPDATE', [enrollment.teacher_id]);
      if (!teacher) throw bad('Teacher not found');
      if (!teacher.active) throw bad(`${teacher.name} is inactive`);
      if (enrollment.class_mode === '1:1' && !teacher.supports_1to1) throw bad(`${teacher.name} is not set up for 1:1 classes`);
      if (isGroup(enrollment.class_mode) && !teacher.supports_3to1) throw bad(`${teacher.name} is not set up for group classes`);
      if (!isValidDate(b.start_date)) throw bad('Choose a valid first date');
      if (!isValidTime(b.time)) throw bad('Choose a valid class time (HH:MM)');
      const days = Array.isArray(b.weekdays) ? [...new Set(b.weekdays.map(Number).filter(d => d >= 0 && d <= 6))] : [];
      if (!days.length) throw bad('Choose at least one weekday');
      const upcoming = (await t.get(`SELECT COUNT(*) n FROM classes WHERE enrollment_id = ? AND status = 'Scheduled'`, [enrollment.id])).n;
      const room = enrollment.total_classes - enrollment.completed_classes - upcoming;
      const count = Math.min(int(b.count, { min: 1, max: 200, required: true, name: 'Number of classes' }), Math.max(0, room));
      const duration = DEFAULT_DURATION[enrollment.class_mode] || 30;
      const now = new Date((process.env.NOW_OVERRIDE ? Date.parse(process.env.NOW_OVERRIDE) : Date.now()) + 330 * 60000).toISOString().slice(0, 16);
      const closed = await closedDates(t);
      const booked = []; const skipped = []; const pending = [];
      let d = b.start_date;
      for (let guard = 0; booked.length < count && guard < 1500 && skipped.length < 60; guard++) {
        if (days.includes(weekdayOf(d)) && !closed.has(d)) {
          const s = `${d}T${b.time}`;
          if (s <= now) skipped.push({ scheduled_at: s, reason: 'This time had already passed' });
          else {
            const r = await checkSlot(t, { enrollment, teacher, start: s, duration, pending });
            if (r.errors.length) skipped.push({ scheduled_at: s, reason: r.errors[0] });
            else {
              booked.push({ scheduled_at: s, warnings: r.warnings });
              pending.push({ id: -1, enrollment_id: enrollment.id, scheduled_at: s, duration_min: duration, format: enrollment.class_mode, student_id: enrollment.student_id, teacher_id: teacher.id });
            }
          }
        }
        d = addMinutes(`${d}T00:00`, 1440).slice(0, 10);
      }
      for (const r of booked) {
        const x = await t.get(`INSERT INTO classes (enrollment_id, teacher_id, format, scheduled_at, duration_min, created_by)
          VALUES (?,?,?,?,?,?) RETURNING id`, [enrollment.id, teacher.id, enrollment.class_mode, r.scheduled_at, duration, req.user.id]);
        await audit(t, req.user, 'class', x.id, 'scheduled', null, { scheduled_at: r.scheduled_at, teacher_id: teacher.id, duration_min: duration },
          r.warnings.length ? 'Booked automatically; warnings noted: ' + r.warnings.join('; ') : 'Booked automatically');
        r.id = x.id;
      }
      return { teacher_name: teacher.name, duration_min: duration, wanted: count, booked, skipped };
    });
    res.status(201).json(out);
  });

  // Update schedule and/or record class activity.
  // Delete one class that has not happened yet (still Scheduled). Completed classes are the record and stay.
  app.delete('/api/classes/:id', perm('classes'), async (req, res) => {
    const id = idParam(req.params.id);
    const first = await db.get('SELECT * FROM classes WHERE id = ?', [id]);
    if (!first || !own(req.user, first)) throw notFound('Class');
    const reason = str(req.body?.reason, { required: true, name: 'Reason', max: 500 });
    await db.tx(async t => {
      const cl = await t.get('SELECT * FROM classes WHERE id = ? FOR UPDATE', [id]);
      if (cl.status !== 'Scheduled' || cl.counted) throw bad('Only classes that are still Scheduled can be deleted');
      await t.run('DELETE FROM classes WHERE id = ?', [id]);
      await audit(t, req.user, 'enrollment', cl.enrollment_id, 'class_deleted', cl, null, reason);
    });
    res.json({ ok: true });
  });

  // Past classes to update (Manager and Admin): every class before now that is still Scheduled, oldest first.
  app.get('/api/past-classes', perm('classes', { manager: true }), async (req, res) => {
    const tid = Number(req.query.teacher) || null;
    const nowIst = new Date((process.env.NOW_OVERRIDE ? Date.parse(process.env.NOW_OVERRIDE) : Date.now()) + 330 * 60000).toISOString().slice(0, 16);
    const rows = await db.all(`SELECT cl.id, cl.class_code, cl.scheduled_at, cl.duration_min, cl.format, cl.teacher_id, t.name AS teacher_name,
        e.id AS enrollment_id, e.course, e.student_id, c.student_name
      FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
      JOIN teachers t ON t.id = cl.teacher_id
      WHERE cl.status = 'Scheduled' AND cl.scheduled_at < @now ${tid ? 'AND cl.teacher_id = @tid' : ''}
      ORDER BY cl.scheduled_at LIMIT 300`, { now: nowIst, tid });
    res.json(rows);
  });

  // Reset schedule (Manager): remove every upcoming Scheduled class of an enrollment from a date, to schedule again.
  app.post('/api/enrollments/:id/reset-schedule', perm('classes', { manager: true }), async (req, res) => {
    const e = await db.get('SELECT * FROM enrollments WHERE id = ?', [idParam(req.params.id)]);
    if (!e) throw notFound('Enrollment');
    const from = str(req.body.from, { required: true, name: 'From date', max: 10 });
    if (!isValidDate(from)) throw bad('From date is not valid', { field: 'From date' });
    const reason = str(req.body.reason, { required: true, name: 'Reason', max: 500 });
    const where = `enrollment_id = ? AND status = 'Scheduled' AND counted = 0 AND substr(scheduled_at,1,10) >= ?`;
    if (bool(req.query.preview)) {
      const r = await db.get(`SELECT COUNT(*) n, MIN(scheduled_at) first, MAX(scheduled_at) last FROM classes WHERE ${where}`, [e.id, from]);
      return res.json({ count: r.n, first: r.first, last: r.last });
    }
    const removed = await db.tx(async t => {
      await t.get('SELECT id FROM enrollments WHERE id = ? FOR UPDATE', [e.id]);
      const gone = await t.all(`DELETE FROM classes WHERE ${where} RETURNING class_code, scheduled_at`, [e.id, from]);
      await audit(t, req.user, 'enrollment', e.id, 'schedule_reset', { from, classes: gone.map(g => `${g.class_code} ${g.scheduled_at}`) }, null, reason);
      return gone.length;
    });
    res.json({ removed });
  });

  app.patch('/api/classes/:id', perm('classes'), async (req, res) => {
    const id = idParam(req.params.id);
    const first = await db.get('SELECT * FROM classes WHERE id = ?', [id]);
    if (!first || !own(req.user, first)) throw notFound('Class');
    const isMgr = req.user.role === 'manager';
    const b = req.body;

    await db.tx(async t => {
      // Lock the class row: concurrent submissions for the same class run one after the other.
      const before = await t.get('SELECT * FROM classes WHERE id = ? FOR UPDATE', [id]);
      const c = { ...before };
      const enrollment = await t.get('SELECT * FROM enrollments WHERE id = ?', [before.enrollment_id]);

      if (b.scheduled_at !== undefined || b.duration_min !== undefined || b.teacher_id !== undefined) {
        if (before.status !== 'Scheduled') throw bad('Only Scheduled classes can be moved');
        if (b.teacher_id !== undefined && Number(b.teacher_id) !== before.teacher_id) {
          if (!isMgr) throw forbidden('Only the Manager can change the teacher of a class');
          c.teacher_id = int(b.teacher_id, { min: 1, required: true, name: 'Teacher' });
        }
        if (b.scheduled_at !== undefined) {
          if (!isValidDateTime(b.scheduled_at)) throw bad('Class date/time is not valid');
          c.scheduled_at = b.scheduled_at;
        }
        if (b.duration_min !== undefined) c.duration_min = int(b.duration_min, { min: 5, max: 240, required: true, name: 'Duration' });
        const teacher = await t.get('SELECT * FROM teachers WHERE id = ? FOR UPDATE', [c.teacher_id]);
        if (!teacher) throw bad('Teacher not found');
        const r = await checkSlot(t, { enrollment, teacher, start: c.scheduled_at, duration: c.duration_min, excludeId: before.id });
        if (r.errors.length) throw conflict(r.errors.join('; '), { code: 'SCHEDULE_CONFLICT', results: [{ scheduled_at: c.scheduled_at, ...r }] });
        if (r.warnings.length && !bool(b.acknowledge_warnings)) throw conflict('Please review the scheduling warnings', { code: 'NEEDS_ACK', results: [{ scheduled_at: c.scheduled_at, ...r }], general: [] });
      }
      for (const f of ['topics', 'homework', 'notes', 'progress']) if (b[f] !== undefined) c[f] = str(b[f], { name: f, max: 4000 });
      // Teacher's quick rating of the student (1–5 stars) and a note shown on the parent's feedback page.
      for (const f of ['rating_participation', 'rating_homework', 'rating_progress']) if (b[f] !== undefined) c[f] = int(b[f], { min: 1, max: 5, name: 'Rating' });
      if (b.parent_note !== undefined) c.parent_note = str(b.parent_note, { name: 'Note for parent', max: 500 });
      if (b.next_class_date !== undefined) {
        c.next_class_date = str(b.next_class_date, { name: 'Next class date', max: 10 });
        if (c.next_class_date && !isValidDate(c.next_class_date)) throw bad('Next class date is not valid');
      }
      if (b.attendance !== undefined) c.attendance = oneOf(b.attendance || null, ['Present', 'Late', 'Absent'], { name: 'Attendance' });
      if (b.status !== undefined) {
        c.status = oneOf(b.status, STATUSES, { required: true, name: 'Class status' });
        if (before.status === 'Completed' && c.status !== 'Completed' && !isMgr)
          throw bad('This class is already completed. Ask the Manager to correct its status.');
        // CA-02: "Rescheduled" is kept on old records only; a class is moved with Change date / time instead.
        if (c.status === 'Rescheduled' && before.status !== 'Rescheduled') throw bad('To move a class, use Change date / time', { field: 'Class status' });
        // Putting a class back to Scheduled is the Manager's "Reopen class", with a reason.
        if (c.status === 'Scheduled' && before.status !== 'Scheduled') {
          if (!isMgr) throw bad('Only the Manager can reopen a class');
          if (!str(b.reason, { max: 500 })) throw bad('Give a reason for reopening the class', { field: 'Reason' });
          c.attendance = null; c.absence_notice = null;
        }
      }
      if (c.status === 'Completed') {
        if (!['Present', 'Late'].includes(c.attendance)) throw bad('A Completed class needs attendance Present or Late', { field: 'Attendance' });
        if (c.scheduled_at.slice(0, 10) > today()) throw bad('A class cannot be marked Completed before its date');
      }
      // Missed classes: did the family / teacher tell us in advance? (Needed for extra charges and teacher pay.)
      if (b.absence_notice !== undefined) c.absence_notice = oneOf(b.absence_notice || null, ['Yes', 'No'], { name: 'Notice given' });
      const absent = ['Student Absent', 'Teacher Absent'].includes(c.status);
      if (!absent) c.absence_notice = null;
      else if (!c.absence_notice && c.status !== before.status)
        throw bad(c.status === 'Student Absent' ? 'Say whether the family told us in advance' : 'Say whether the teacher gave at least 10 minutes\' notice', { field: 'Notice given' });
      if (c.status === 'Student Absent' && !c.attendance) c.attendance = 'Absent';
      if (c.status === 'Student Absent' && c.attendance !== 'Absent') throw bad('Student Absent requires attendance Absent');
      if (c.status !== before.status || c.attendance !== before.attendance || c.topics !== before.topics) {
        c.recorded_by = req.user.id; c.recorded_at = new Date().toISOString();
      }

      await t.run(`UPDATE classes SET scheduled_at=@scheduled_at, duration_min=@duration_min, teacher_id=@teacher_id, status=@status, attendance=@attendance,
        topics=@topics, homework=@homework, notes=@notes, progress=@progress, next_class_date=@next_class_date,
        rating_participation=@rating_participation, rating_homework=@rating_homework, rating_progress=@rating_progress, parent_note=@parent_note,
        absence_notice=@absence_notice, recorded_by=@recorded_by, recorded_at=@recorded_at, updated_at=now_iso() WHERE id=@id`, c);
      // Exactly-once accounting, guarded by the `counted` flag in the same transaction.
      if (c.status === 'Completed') {
        const flip = await t.run('UPDATE classes SET counted = 1 WHERE id = ? AND counted = 0', [c.id]);
        if (flip.rowCount) {
          const inc = await t.run(`UPDATE enrollments SET completed_classes = completed_classes + 1, updated_at=now_iso()
            WHERE id = ? AND completed_classes < total_classes`, [c.enrollment_id]);
          if (!inc.rowCount) throw bad('All classes in this enrollment are already completed. Increase total classes first.');
          await activateRenewal(t, c.enrollment_id, req.user, audit); // last class done → a waiting renewal starts
        }
      } else {
        const flip = await t.run('UPDATE classes SET counted = 0 WHERE id = ? AND counted = 1', [c.id]);
        if (flip.rowCount) await t.run('UPDATE enrollments SET completed_classes = completed_classes - 1, updated_at=now_iso() WHERE id = ?', [c.enrollment_id]);
      }
      if (c.status !== before.status) await refreshEndDate(t, c.enrollment_id); // missed classes move the end date
      await audit(t, req.user, 'class', c.id, before.status !== c.status ? `status_${c.status}` : 'updated', before, c, str(b.reason, { max: 500 }));
    });
    const saved = await getClass(id);
    res.json(req.user.role === 'teacher' ? forTeacher(saved) : saved);
  });

  // Calendar: classes grouped into sessions, plus pre-tests and working hours.
  app.get('/api/calendar', perm('classes'), async (req, res) => {
    const q = req.query;
    const from = isValidDate(q.from) ? q.from : today();
    const to = isValidDate(q.to) ? q.to : addMinutes(`${from}T00:00`, 6 * 1440).slice(0, 10);
    let teacherId = q.teacher ? idParam(q.teacher) : null;
    if (req.user.role === 'teacher') teacherId = req.user.teacher_id;
    const tw = teacherId ? 'AND cl.teacher_id = @tid' : '';
    const p = { from, to, tid: teacherId };
    const classes = await db.all(`${SELECT} WHERE substr(cl.scheduled_at,1,10) BETWEEN @from AND @to ${tw}
      AND cl.status <> 'Rescheduled' ORDER BY cl.scheduled_at, cl.teacher_id`, teacherId ? p : { from, to });
    const pretests = await db.all(`SELECT c.id, c.lead_id, c.student_name, c.pretest_at, c.status, c.time_confirmation,
        c.pretest_teacher_id, t.name AS teacher_name
      FROM candidates c LEFT JOIN teachers t ON t.id = c.pretest_teacher_id
      WHERE c.pretest_at IS NOT NULL AND substr(c.pretest_at,1,10) BETWEEN @from AND @to AND c.status <> 'Cancelled'
      ${teacherId ? 'AND c.pretest_teacher_id = @tid' : ''} ORDER BY c.pretest_at`, teacherId ? p : { from, to });
    const hours = teacherId ? await db.all('SELECT weekday, start_time, end_time FROM teacher_hours WHERE teacher_id = ? ORDER BY weekday, start_time', [teacherId]) : [];
    res.json({ from, to, classes, pretests, hours, ...(await marks(from, to, teacherId)) });
  });

  // Holidays and teacher leave for the calendars (a teacher sees only their own leave).
  async function marks(from, to, teacherId) {
    await require('../nm-office').maybeSync(db).catch(() => {});
    const holidays = await db.all(`SELECT h.date, string_agg(DISTINCT h.name, ' / ') AS name, d.decision, d.handling FROM holidays h
      LEFT JOIN holiday_decisions d ON d.date = h.date WHERE h.date BETWEEN ? AND ? GROUP BY h.date, d.decision, d.handling ORDER BY h.date`, [from, to]);
    const leave = (await require('../leave').leaveBetween(db, from, to, teacherId)).map(l => ({ teacher_id: l.teacher_id, teacher_name: l.teacher_name,
      date_from: l.date_from, date_to: l.date_to, day_part: l.day_part, kind: l.kind, status: l.status }));
    return { holidays, leave };
  }
  app.get('/api/calendar/marks', perm('classes'), async (req, res) => {
    const from = isValidDate(req.query.from) ? req.query.from : today();
    const to = isValidDate(req.query.to) ? req.query.to : from;
    res.json(await marks(from, to, req.user.role === 'teacher' ? req.user.teacher_id : (req.query.teacher ? idParam(req.query.teacher) : null)));
  });
};

module.exports.checkSlot = checkSlot;

