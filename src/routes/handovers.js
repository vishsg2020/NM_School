'use strict';
// Teacher handover: the old teacher's note, the new teacher's Received, and the Manager's Remind / Unlock Start class.
const { audit } = require('../audit');
const { notify } = require('../notify');
const { bad, notFound, forbidden, str, bool, idParam } = require('../util');
const H = require('../handover');
const { teacherUser } = require('../awards');

const SELECT = `SELECT h.*, f.name AS from_name, tt.name AS to_name, e.course, e.class_mode, e.student_id, c.student_name, c.id AS candidate_id,
    hb.name AS handed_by_name, ub.name AS unlocked_by_name,
    (SELECT MIN(cl.scheduled_at) FROM classes cl WHERE cl.enrollment_id = h.enrollment_id AND cl.teacher_id = h.to_teacher_id AND cl.status = 'Scheduled') AS first_at
  FROM teacher_handovers h JOIN teachers f ON f.id = h.from_teacher_id JOIN teachers tt ON tt.id = h.to_teacher_id
  JOIN enrollments e ON e.id = h.enrollment_id JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
  LEFT JOIN users hb ON hb.id = h.handed_by LEFT JOIN users ub ON ub.id = h.unlocked_by`;

module.exports = (app, { db, access }) => {
  const { perm } = access;
  const P = perm('classes');
  const isMgr = u => u.role === 'manager';
  const involved = (u, h) => isMgr(u) || (u.teacher_id && (u.teacher_id === h.from_teacher_id || u.teacher_id === h.to_teacher_id));
  // The demo result helps the new teacher (recommended course and the assessment).
  const withDemo = async h => {
    if (h.kind !== 'demo') return h;
    const r = await db.get('SELECT recommended_course, assessment, recommendation FROM pretest_results WHERE candidate_id = ?', [h.candidate_id]);
    return { ...h, demo: r || null };
  };
  const byId = async (req) => {
    const h = await db.get(`${SELECT} WHERE h.id = ?`, [idParam(req.params.id)]);
    if (!h || !involved(req.user, h)) throw notFound('Handover');
    return h;
  };

  // A teacher's handovers: notes to write, notes to read, and ones waiting for the other teacher.
  app.get('/api/handovers/mine', P, async (req, res) => {
    if (!req.user.teacher_id) return res.json({ to_write: [], to_read: [], waiting: [] });
    const tid = req.user.teacher_id;
    const rows = await db.all(`${SELECT} WHERE h.status IN ('note', 'receipt') AND (h.from_teacher_id = ? OR h.to_teacher_id = ?) ORDER BY h.id`, [tid, tid]);
    const out = { to_write: [], to_read: [], waiting: [] };
    for (const h of rows) {
      if (h.status === 'note' && h.from_teacher_id === tid) out.to_write.push(h);
      else if (h.status === 'receipt' && h.to_teacher_id === tid) out.to_read.push(await withDemo(h));
      else out.waiting.push(h);
    }
    res.json(out);
  });

  // The handovers of one course (student page, class page).
  app.get('/api/enrollments/:id/handovers', P, async (req, res) => {
    const rows = await db.all(`${SELECT} WHERE h.enrollment_id = ? AND h.status <> 'replaced' ORDER BY h.id DESC`, [idParam(req.params.id)]);
    const mine = rows.filter(h => involved(req.user, h));
    res.json(await Promise.all(mine.map(withDemo)));
  });
  app.get('/api/handovers/:id', P, async (req, res) => res.json(await withDemo(await byId(req))));

  // The old teacher (or the Manager for them) writes the note and taps Handed over.
  app.put('/api/handovers/:id/note', P, async (req, res) => {
    const h = await byId(req);
    if (!isMgr(req.user) && req.user.teacher_id !== h.from_teacher_id) throw forbidden(`Only ${h.from_name} or the Manager writes this handover`);
    if (!H.OPEN.includes(h.status)) throw bad('This handover is already finished');
    const b = req.body || {};
    const v = { level: str(b.level, { name: 'Level', max: 1500 }), covered: str(b.covered, { name: 'Covered', max: 1500 }), tips: str(b.tips, { name: 'Tips', max: 1500 }), spoken: bool(b.spoken) ? 1 : 0 };
    if (!v.level && !v.covered) throw bad('Write the level or what was covered', { field: 'Level' });
    await db.tx(async t => {
      await t.run(`UPDATE teacher_handovers SET level = @level, covered = @covered, tips = @tips, spoken = @spoken, status = 'receipt',
        handed_at = COALESCE(handed_at, now_iso()), handed_by = @by WHERE id = @id`, { ...v, by: req.user.id, id: h.id });
      await audit(t, req.user, 'enrollment', h.enrollment_id, h.status === 'note' ? 'handover_written' : 'handover_edited', { level: h.level, covered: h.covered, tips: h.tips }, v);
      const first = String(h.student_name).split(' ')[0];
      await notify(t, [await teacherUser(t, h.to_teacher_id)], { kind: 'handover', title: `${h.from_name} handed over ${first}`,
        body: `Read the note and tap Received before ${first}'s first class.`, link: '#/today' }, req.user.id);
    });
    res.json(await withDemo(await db.get(`${SELECT} WHERE h.id = ?`, [h.id])));
  });

  // The new teacher reads it and taps Received (with an optional question for the old teacher).
  app.post('/api/handovers/:id/receive', P, async (req, res) => {
    const h = await byId(req);
    if (req.user.teacher_id !== h.to_teacher_id) throw forbidden(`Only ${h.to_name} can confirm receiving this handover`);
    if (h.status === 'note') throw bad(`${h.from_name} hasn't handed over yet`);
    if (h.status !== 'receipt') throw bad('This handover is already finished');
    const question = str(req.body && req.body.question, { name: 'Question', max: 500 });
    await db.tx(async t => {
      await t.run(`UPDATE teacher_handovers SET status = 'done', received_at = now_iso(), received_by = ?, question = ? WHERE id = ?`, [req.user.id, question || null, h.id]);
      await audit(t, req.user, 'enrollment', h.enrollment_id, 'handover_received', null, { handover_id: h.id, question: question || null });
      const first = String(h.student_name).split(' ')[0];
      await notify(t, [await teacherUser(t, h.from_teacher_id)], { kind: 'handover', title: `${h.to_name} received your handover for ${first}`,
        body: question ? `Question: ${question}` : 'Thank you!', link: '#/today' }, req.user.id);
      await notify(t, await H.managers(t), { kind: 'handover', title: `Handover done: ${h.student_name}`, body: `${h.from_name} → ${h.to_name}${question ? `. Question: ${question}` : ''}`,
        link: `#/student/${h.student_id}` }, req.user.id);
    });
    res.json(await db.get(`${SELECT} WHERE h.id = ?`, [h.id]));
  });

  // Manager: remind whoever has to act next.
  app.post('/api/handovers/:id/remind', P, async (req, res) => {
    if (!isMgr(req.user)) throw forbidden();
    const h = await byId(req);
    if (!H.OPEN.includes(h.status)) throw bad('This handover is already finished');
    const sent = await db.tx(async t => {
      await t.run('UPDATE teacher_handovers SET reminded_at = now_iso() WHERE id = ?', [h.id]);
      await audit(t, req.user, 'enrollment', h.enrollment_id, 'handover_reminded', null, { handover_id: h.id, to: h.status === 'note' ? h.from_name : h.to_name });
      return H.remind(t, h, req.user);
    });
    res.json({ ok: true, sent, to: h.status === 'note' ? h.from_name : h.to_name });
  });

  // Manager: unlock Start class without a finished handover (with a reason, kept in the history).
  app.post('/api/handovers/:id/unlock', P, async (req, res) => {
    if (!isMgr(req.user)) throw forbidden();
    const h = await byId(req);
    if (!H.OPEN.includes(h.status)) throw bad('This handover is already finished');
    const reason = str(req.body && req.body.reason, { required: true, name: 'Reason', max: 500 });
    await db.tx(async t => {
      await t.run(`UPDATE teacher_handovers SET status = 'unlocked', unlocked_at = now_iso(), unlocked_by = ?, unlock_reason = ? WHERE id = ?`, [req.user.id, reason, h.id]);
      await audit(t, req.user, 'enrollment', h.enrollment_id, 'handover_unlocked', { status: h.status }, { status: 'unlocked' }, reason);
      await notify(t, [await teacherUser(t, h.to_teacher_id)], { kind: 'handover', title: `You can start ${String(h.student_name).split(' ')[0]}'s classes`,
        body: 'The Manager unlocked Start class.', link: '#/today' }, req.user.id);
    });
    res.json(await db.get(`${SELECT} WHERE h.id = ?`, [h.id]));
  });
};
