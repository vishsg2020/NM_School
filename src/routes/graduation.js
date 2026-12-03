'use strict';
// Graduation and post-test, per course level. Once all classes of a course are done (or its end date has passed),
// its teacher or the Manager marks the student Graduated; then the post-test is scheduled, or its result is added
// (score, level reached, notes, the paper or a photo).
const { audit } = require('../audit');
const { notify } = require('../notify');
const { bad, notFound, conflict, forbidden, idParam, int, str, oneOf, isValidDate, isValidDateTime, today } = require('../util');

const LEVELS = ['Ready for the next level', 'Needs a few more classes', 'Course finished'];
// The report card: 1–5 stars per skill (all optional), strengths, work on next and the recommended next step.
const SKILLS = [['speaking', 'Speaking'], ['listening', 'Listening'], ['reading', 'Reading'], ['writing', 'Writing'], ['vocabulary', 'Vocabulary'], ['effort', 'Effort'], ['homework', 'Homework']];
const NEXT_STEPS = ['Starter', 'Reader', 'Writer', 'Malayalam Master', 'Repeat this level', 'Course finished'];
/** Star ratings from a request: only known skills, whole numbers 1–5. */
function parseRatings(x) {
  const out = {};
  if (!x || typeof x !== 'object') return out;
  for (const [k] of SKILLS) {
    if (x[k] === undefined || x[k] === null || x[k] === '') continue;
    const n = Number(x[k]);
    if (!Number.isInteger(n) || n < 1 || n > 5) throw bad(`Rating for ${k} must be 1 to 5 stars`);
    out[k] = n;
  }
  return out;
}
const json = s => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
/** What the family may see of a report card (never the team notes). */
const familyCopy = (pt, e, teacherName) => ({ course: e.course, done_on: pt.done_on, score: pt.score, level: pt.level, ratings: json(pt.ratings) || {},
  strengths: pt.strengths || null, work_next: pt.work_next || null, next_step: pt.next_step || null, teacher: teacherName || null });
const FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'];
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 5;
const looksLike = (buf, mime) => {
  const h = buf.subarray(0, 12);
  if (mime === 'application/pdf') return h.subarray(0, 4).toString('latin1') === '%PDF';
  if (mime === 'image/jpeg') return h[0] === 0xFF && h[1] === 0xD8;
  if (mime === 'image/png') return h.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47]));
  if (mime === 'image/webp') return h.subarray(0, 4).toString('latin1') === 'RIFF' && h.subarray(8, 12).toString('latin1') === 'WEBP';
  return h.subarray(4, 8).toString('latin1') === 'ftyp';
};

/** Ready to graduate: every class done, or the end date has passed. */
const isReady = e => e.total_classes > 0 && (e.completed_classes >= e.total_classes || (!!e.end_date && e.end_date < today()));

/** May this user act on this enrollment? The Manager any; a teacher their own courses (or ones they taught). */
async function mayAct(db, user, e) {
  if (user.role === 'manager') return true;
  if (user.role !== 'teacher' || !user.teacher_id) return false;
  if (e.teacher_id === user.teacher_id) return true;
  return !!(await db.get('SELECT 1 AS ok FROM classes WHERE enrollment_id = ? AND teacher_id = ? LIMIT 1', [e.id, user.teacher_id]));
}

module.exports = (app, { db, access }) => {
  const { perm } = access;
  const P = perm('students', { alsoRoles: ['teacher'] }); // teachers: their own courses only (mayAct)

  async function load(req) {
    const e = await db.get(`SELECT e.*, s.candidate_id, c.student_name, t.name AS teacher_name, gu.name AS graduated_by_name
      FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id JOIN teachers t ON t.id = e.teacher_id
      LEFT JOIN users gu ON gu.id = e.graduated_by WHERE e.id = ?`, [idParam(req.params.id)]);
    if (!e || !(await mayAct(db, req.user, e))) throw notFound('Course');
    return e;
  }
  async function state(e) {
    const pt = await db.get(`SELECT p.*, t.name AS teacher_name, au.name AS approved_by_name FROM post_tests p LEFT JOIN teachers t ON t.id = p.teacher_id
      LEFT JOIN users au ON au.id = p.approved_by WHERE p.enrollment_id = ?`, [e.id]);
    const files = pt ? await db.all(`SELECT id, filename, mime, size_bytes, created_at FROM pretest_files WHERE post_test_id = ? ORDER BY id`, [pt.id]) : [];
    const pre = await db.get(`SELECT pr.recommended_course, pr.assessment, pr.ratings, t.name AS teacher_name FROM pretest_results pr JOIN teachers t ON t.id = pr.teacher_id
      WHERE pr.candidate_id = ?`, [e.candidate_id]);
    const left = (await db.get(`SELECT COUNT(*)::int AS n FROM classes WHERE enrollment_id = ? AND status = 'Scheduled'`, [e.id])).n;
    return {
      enrollment: { id: e.id, student_id: e.student_id, student_name: e.student_name, course: e.course, class_mode: e.class_mode, status: e.status,
        total: e.total_classes, done: e.completed_classes, end_date: e.end_date, teacher_id: e.teacher_id, teacher_name: e.teacher_name,
        graduated_at: e.graduated_at, graduated_by_name: e.graduated_by_name, ready: isReady(e), scheduled_left: left },
      post_test: pt ? { id: pt.id, status: pt.status, scheduled_at: pt.scheduled_at, teacher_id: pt.teacher_id, teacher_name: pt.teacher_name,
        done_on: pt.done_on, score: pt.score, level: pt.level, notes: pt.notes,
        ratings: json(pt.ratings) || {}, strengths: pt.strengths, work_next: pt.work_next, next_step: pt.next_step,
        card_status: pt.card_status, approved_at: pt.approved_at, approved_by_name: pt.approved_by_name || null, shared: json(pt.card_shared) } : null,
      files, pretest: pre ? { ...pre, ratings: json(pre.ratings) || {} } : null, levels: LEVELS, skills: SKILLS, next_steps: NEXT_STEPS,
    };
  }

  app.get('/api/enrollments/:id/graduation', P, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await state(await load(req)));
  });

  // Mark as graduated: the course becomes Completed. Classes still Scheduled must be recorded or cancelled first.
  app.post('/api/enrollments/:id/graduate', P, async (req, res) => {
    const e = await load(req);
    if (e.graduated_at) throw bad(`Already graduated on ${e.graduated_at}`);
    if (!isReady(e)) throw bad('Graduation opens once all classes are done or the end date has passed');
    const left = (await db.get(`SELECT COUNT(*)::int AS n FROM classes WHERE enrollment_id = ? AND status = 'Scheduled'`, [e.id])).n;
    if (left) throw conflict(`${left} class${left === 1 ? ' is' : 'es are'} still scheduled. Record or cancel ${left === 1 ? 'it' : 'them'} first.`, { code: 'CLASSES_LEFT' });
    const day = today();
    await db.tx(async t => {
      const r = await t.get(`UPDATE enrollments SET graduated_at = ?, graduated_by = ?, status = CASE WHEN status = 'Active' THEN 'Completed' ELSE status END,
        updated_at = now_iso() WHERE id = ? AND graduated_at IS NULL RETURNING id`, [day, req.user.id, e.id]);
      if (!r) throw bad('Already graduated');
      await audit(t, req.user, 'enrollment', e.id, 'graduated', { status: e.status, graduated_at: null }, { graduated_at: day, course: e.course });
    });
    res.json(await state(await load(req)));
  });

  // Undo a graduation (Manager): back to Active when nothing else is active for the student.
  app.post('/api/enrollments/:id/ungraduate', P, async (req, res) => {
    if (req.user.role !== 'manager') throw forbidden();
    const e = await load(req);
    if (!e.graduated_at) throw bad('This course is not graduated');
    const reason = str(req.body && req.body.reason, { required: true, name: 'Reason', max: 300 });
    await db.tx(async t => {
      const other = await t.get(`SELECT 1 AS x FROM enrollments WHERE student_id = ? AND id <> ? AND status IN ('Active', 'Paused')`, [e.student_id, e.id]);
      await t.run(`UPDATE enrollments SET graduated_at = NULL, graduated_by = NULL, status = CASE WHEN ? THEN status ELSE 'Active' END, updated_at = now_iso() WHERE id = ?`, [!!other, e.id]);
      await audit(t, req.user, 'enrollment', e.id, 'graduation_undone', { graduated_at: e.graduated_at }, { graduated_at: null }, reason);
    });
    res.json(await state(await load(req)));
  });

  // Post-test: schedule it, or add the result (score, level reached, notes).
  app.put('/api/enrollments/:id/post-test', P, async (req, res) => {
    const e = await load(req);
    if (!e.graduated_at) throw bad('Mark the student as graduated first');
    const b = req.body || {};
    const mode = oneOf(b.mode, ['schedule', 'result'], { required: true, name: 'Post-test' });
    const v = {};
    if (mode === 'schedule') {
      v.scheduled_at = str(b.scheduled_at, { required: true, name: 'Date and time', max: 16 });
      if (!isValidDateTime(v.scheduled_at)) throw bad('Date and time is not valid', { field: 'Date' });
      v.teacher_id = int(b.teacher_id, { min: 1, required: true, name: 'Teacher' });
      if (!(await db.get('SELECT id FROM teachers WHERE id = ?', [v.teacher_id]))) throw bad('Teacher not found');
      v.status = 'Scheduled'; v.done_on = null; v.score = null; v.level = null;
      v.notes = str(b.notes, { name: 'Notes', max: 2000 });
    } else {
      v.done_on = str(b.done_on, { required: true, name: 'Date done', max: 10 });
      if (!isValidDate(v.done_on)) throw bad('Date done is not valid', { field: 'Date done' });
      if (v.done_on > today()) throw bad('Date done cannot be in the future', { field: 'Date done' });
      v.score = b.score === '' || b.score == null ? null : int(b.score, { min: 0, max: 100, name: 'Score' });
      v.level = oneOf(b.level, LEVELS, { required: true, name: 'Level reached' });
      v.notes = str(b.notes, { name: 'Notes', max: 2000 });
      v.status = 'Done';
      v.teacher_id = b.teacher_id ? int(b.teacher_id, { min: 1, name: 'Teacher' }) : (req.user.teacher_id || e.teacher_id);
      v.scheduled_at = undefined;
      const ratings = parseRatings(b.ratings);
      v.ratings = Object.keys(ratings).length ? JSON.stringify(ratings) : null;
      v.strengths = str(b.strengths, { name: 'Strengths', max: 2000 });
      v.work_next = str(b.work_next, { name: 'Work on next', max: 2000 });
      v.next_step = b.next_step ? oneOf(b.next_step, NEXT_STEPS, { name: 'Recommended next step' }) : null;
      v.card = !!(v.ratings || v.strengths || v.work_next || v.next_step);
    }
    await db.tx(async t => {
      const before = await t.get('SELECT * FROM post_tests WHERE enrollment_id = ? FOR UPDATE', [e.id]);
      if (mode === 'result') {
        // The report card goes to the Manager first. A Manager's own save is the approval.
        const mgr = req.user.role === 'manager';
        v.card_status = v.card ? (mgr ? 'approved' : 'waiting') : null;
        const teacherName = (await t.get('SELECT name FROM teachers WHERE id = ?', [v.teacher_id]) || {}).name;
        v.card_shared = v.card && mgr ? JSON.stringify(familyCopy(v, e, teacherName)) : (before ? before.card_shared : null);
        v.approved_at = v.card && mgr ? new Date().toISOString() : (before ? before.approved_at : null);
        v.approved_by = v.card && mgr ? req.user.id : (before ? before.approved_by : null);
      } else Object.assign(v, { ratings: null, strengths: null, work_next: null, next_step: null, card_status: null, card_shared: before ? before.card_shared : null, approved_at: before ? before.approved_at : null, approved_by: before ? before.approved_by : null });
      if (before) {
        await t.run(`UPDATE post_tests SET teacher_id = @teacher_id, scheduled_at = COALESCE(@scheduled_at, scheduled_at), status = @status, done_on = @done_on,
          score = @score, level = @level, notes = @notes, ratings = @ratings, strengths = @strengths, work_next = @work_next, next_step = @next_step,
          card_status = @card_status, card_shared = @card_shared, approved_at = @approved_at, approved_by = @approved_by,
          updated_by = @by, updated_at = now_iso() WHERE id = @id`, { ...v, scheduled_at: v.scheduled_at ?? null, by: req.user.id, id: before.id });
      } else {
        await t.run(`INSERT INTO post_tests (enrollment_id, teacher_id, scheduled_at, status, done_on, score, level, notes, ratings, strengths, work_next, next_step,
            card_status, card_shared, approved_at, approved_by, updated_by)
          VALUES (@eid, @teacher_id, @scheduled_at, @status, @done_on, @score, @level, @notes, @ratings, @strengths, @work_next, @next_step,
            @card_status, @card_shared, @approved_at, @approved_by, @by)`, { ...v, scheduled_at: v.scheduled_at ?? null, eid: e.id, by: req.user.id });
      }
      const { card, ...logged } = v;
      await audit(t, req.user, 'enrollment', e.id, mode === 'schedule' ? 'post_test_scheduled' : 'post_test_result', before || null, { ...logged, scheduled_at: v.scheduled_at ?? null });
      if (card) {
        // One form: the report card is also the end-of-course report.
        const summary = [v.strengths && `Strengths: ${v.strengths}`, v.work_next && `Work on next: ${v.work_next}`].filter(Boolean).join('\n');
        if (summary || v.next_step) await t.run(`UPDATE enrollments SET final_report = COALESCE(?, final_report), next_level = COALESCE(?, next_level), final_report_by = ?,
          final_report_at = now_iso(), updated_at = now_iso() WHERE id = ?`, [summary || null, v.next_step, req.user.id, e.id]);
        if (v.card_status === 'waiting') {
          const mgrs = (await t.all(`SELECT id FROM users WHERE role IN ('admin', 'manager') AND active = 1`)).map(x => x.id);
          await notify(t, mgrs, { kind: 'report_card', title: `Report card to approve: ${e.student_name}`,
            body: `${e.course}${v.score != null ? ` · ${v.score}/100` : ''} · ${v.level}. The family sees it after you approve.`, link: `#/student/${e.student_id}` }, req.user.id);
        }
      }
    });
    res.json(await state(e));
  });

  // Manager: approve the report card; the family sees this copy (an edit later waits for approval again).
  app.post('/api/enrollments/:id/report-card/approve', P, async (req, res) => {
    if (req.user.role !== 'manager') throw forbidden('Only the Manager approves report cards');
    const e = await load(req);
    await db.tx(async t => {
      const pt = await t.get(`SELECT p.*, t.name AS teacher_name FROM post_tests p LEFT JOIN teachers t ON t.id = p.teacher_id WHERE p.enrollment_id = ? FOR UPDATE OF p`, [e.id]);
      if (!pt || pt.status !== 'Done' || !pt.card_status) throw bad('There is no report card to approve');
      if (pt.card_status === 'approved') throw bad('Already approved');
      await t.run(`UPDATE post_tests SET card_status = 'approved', card_shared = ?, approved_at = now_iso(), approved_by = ? WHERE id = ?`,
        [JSON.stringify(familyCopy(pt, e, pt.teacher_name)), req.user.id, pt.id]);
      await audit(t, req.user, 'enrollment', e.id, 'report_card_approved', { card_status: 'waiting' }, { card_status: 'approved' });
      const tu = await require('../awards').teacherUser(t, pt.teacher_id);
      await notify(t, [tu], { kind: 'report_card', title: `Report card approved: ${e.student_name}`, body: 'The family can see it now.', link: `#/student/${e.student_id}` }, req.user.id);
    });
    res.json(await state(await load(req)));
  });

  // The post-test paper or a photo (up to 5 files, 4 MB each).
  app.post('/api/enrollments/:id/post-test/files', P, async (req, res) => {
    const e = await load(req);
    if (!e.graduated_at) throw bad('Mark the student as graduated first');
    const b = req.body || {};
    const filename = str(b.filename, { required: true, name: 'File name', max: 150 }).replace(/[\\/\r\n"]/g, '_');
    const mime = oneOf(b.mime, FILE_TYPES, { required: true, name: 'File type' });
    const buf = Buffer.from(String(b.data || ''), 'base64');
    if (!buf.length) throw bad('The file is empty');
    if (buf.length > MAX_FILE_BYTES) throw bad(`${filename} is larger than 4 MB. Please upload a smaller file.`);
    if (!looksLike(buf, mime)) throw bad(`${filename} does not look like a valid ${mime === 'application/pdf' ? 'PDF' : 'image'}`);
    const id = await db.tx(async t => {
      let pt = await t.get('SELECT id FROM post_tests WHERE enrollment_id = ? FOR UPDATE', [e.id]);
      if (!pt) pt = await t.get(`INSERT INTO post_tests (enrollment_id, teacher_id, status, updated_by) VALUES (?, ?, 'Scheduled', ?) RETURNING id`, [e.id, req.user.teacher_id || e.teacher_id, req.user.id]);
      const { n } = await t.get(`SELECT COUNT(*)::int AS n FROM pretest_files WHERE post_test_id = ?`, [pt.id]);
      if (n >= MAX_FILES) throw bad(`At most ${MAX_FILES} files per post-test. Remove one first.`);
      const r = await t.get(`INSERT INTO pretest_files (candidate_id, kind, post_test_id, filename, mime, size_bytes, data, uploaded_by)
        VALUES (?, 'post_test', ?, ?, ?, ?, ?, ?) RETURNING id`, [e.candidate_id, pt.id, filename, mime, buf.length, buf, req.user.id]);
      await audit(t, req.user, 'enrollment', e.id, 'post_test_file', null, { file: filename, size: buf.length });
      return r.id;
    });
    res.status(201).json({ id, filename, mime, size_bytes: buf.length });
  });
  app.delete('/api/enrollments/:id/post-test/files/:fid', P, async (req, res) => {
    const e = await load(req);
    const f = await db.get(`SELECT f.id, f.filename FROM pretest_files f JOIN post_tests p ON p.id = f.post_test_id WHERE f.id = ? AND p.enrollment_id = ?`, [idParam(req.params.fid), e.id]);
    if (!f) throw notFound('File');
    await db.run('DELETE FROM pretest_files WHERE id = ?', [f.id]);
    await audit(db, req.user, 'enrollment', e.id, 'post_test_file_removed', { file: f.filename }, null);
    res.json({ ok: true });
  });

  // The Graduated list (Students → Graduated, and under All): one row per graduated course.
  app.get('/api/graduates', P, async (req, res) => {
    const mine = req.user.role === 'teacher' ? 'AND (e.teacher_id = @tid OR EXISTS (SELECT 1 FROM classes x WHERE x.enrollment_id = e.id AND x.teacher_id = @tid))' : '';
    const q = String(req.query.q || '').trim().toLowerCase().slice(0, 80);
    const rows = await db.all(`SELECT e.id, e.student_id, e.course, e.class_mode, e.graduated_at, s.student_code, c.student_name, t.name AS teacher_name,
        p.status AS pt_status, p.scheduled_at AS pt_at, p.score AS pt_score, p.level AS pt_level,
        (SELECT y.course FROM enrollments y WHERE y.renewal_of = e.id ORDER BY y.id DESC LIMIT 1) AS renewed_to
      FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id JOIN teachers t ON t.id = e.teacher_id
      LEFT JOIN post_tests p ON p.enrollment_id = e.id
      WHERE e.graduated_at IS NOT NULL AND s.archived_at IS NULL ${mine}
        ${q ? "AND (lower(c.student_name) LIKE @q OR lower(s.student_code) LIKE @q OR lower(c.lead_id) LIKE @q)" : ''}
      ORDER BY e.graduated_at DESC, e.id DESC LIMIT 500`, { tid: req.user.teacher_id || -1, q: `%${q}%` });
    res.json(rows);
  });
};
module.exports.isReady = isReady;
module.exports.LEVELS = LEVELS;
