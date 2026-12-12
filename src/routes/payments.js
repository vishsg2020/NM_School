'use strict';
// Payments: list, edit, delete, history, waive, missed-class charges.
const { audit, history } = require('../audit');
const { bad, notFound, str, int, oneOf, isValidDate, today, idParam, addDays } = require('../util');
const { missedSummary } = require('../school-rules');
const { METHODS, MODES, checkPaymentRules } = require('../admission-helpers');

module.exports = (app, { db, access }) => {
  const { perm } = access;
  const paymentsOf = (id, t = db) => t.all(`SELECT * FROM payments WHERE enrollment_id = ? ORDER BY inst_no NULLS LAST, id`, [id]);

  app.post('/api/payments/:id/waive', perm('payments'), async (req, res) => {
    const before = await db.get('SELECT p.*, e.status AS enrollment_status FROM payments p JOIN enrollments e ON e.id = p.enrollment_id WHERE p.id = ?', [idParam(req.params.id)]);
    if (!before) throw notFound('Payment');
    if (before.enrollment_status !== 'Terminated') throw bad('Only fees of a terminated course can be waived');
    if (before.status !== 'Pending') throw bad(`This payment is ${before.status}`);
    const reason = str(req.body.reason, { required: true, name: 'Reason', max: 500 });
    await db.tx(async t => {
      await t.run(`UPDATE payments SET status = 'Waived', updated_at = now_iso() WHERE id = ?`, [before.id]);
      await audit(t, req.user, 'payment', before.id, 'waived', { status: 'Pending' }, { status: 'Waived' }, reason);
    });
    await require('../paylinks').closeLinks(db, idParam(req.params.id));
    res.json(await db.get('SELECT * FROM payments WHERE id = ?', [before.id]));
  });

  // ---------- Missed classes: extra-class charges ----------
  app.post('/api/enrollments/:id/extra-charges', perm('payments'), async (req, res) => {
    const e = await db.get('SELECT * FROM enrollments WHERE id = ?', [idParam(req.params.id)]);
    if (!e) throw notFound('Enrollment');
    const amount = int(req.body.amount, { min: 1, max: 1_000_000, required: true, name: 'Amount per class' });
    const due = str(req.body.due_date, { required: true, name: 'Due date', max: 10 });
    if (!isValidDate(due)) throw bad('Due date is not valid', { field: 'Due date' });
    const created = await db.tx(async tx => {
      await tx.get('SELECT id FROM enrollments WHERE id = ? FOR UPDATE', [e.id]); // one charge run at a time
      const classes = await tx.all('SELECT id, class_code, scheduled_at, status, absence_notice FROM classes WHERE enrollment_id = ?', [e.id]);
      const extras = await tx.all(`SELECT * FROM payments WHERE enrollment_id = ? AND stage = 'Extra'`, [e.id]);
      const m = missedSummary(e, classes, extras);
      let ids = m.unbilled;
      if (Array.isArray(req.body.class_ids)) ids = ids.filter(x => req.body.class_ids.map(Number).includes(x));
      if (!ids.length) throw bad('There are no chargeable missed classes left to bill');
      const out = [];
      for (const cid of ids) {
        const r = await tx.get(`INSERT INTO payments (enrollment_id, stage, amount, status, date, class_id) VALUES (?, 'Extra', ?, 'Pending', ?, ?) RETURNING id`, [e.id, amount, due, cid]);
        out.push(r.id);
      }
      await audit(tx, req.user, 'enrollment', e.id, 'extra_charges_added', null,
        { classes: ids.map(x => classes.find(c => c.id === x).class_code), amount_per_class: amount, due_date: due }, str(req.body.reason, { max: 500 }));
      return out;
    });
    res.status(201).json({ created: created.length, payments: await paymentsOf(e.id) });
  });

  // ---------- Payments ----------
  app.get('/api/payments', perm(['payments', 'chase']), async (req, res) => {
    await require('../billing').issueReceipts(db).catch(() => {}); // receipts for fees paid since the last look
    const q = req.query; const where = []; const p = { today: today() };
    if (['Paid', 'Pending', 'Waived'].includes(q.status)) { where.push('p.status = @status'); p.status = q.status; }
    if (q.status === 'Overdue') where.push(`p.status = 'Pending' AND p.date < @today`);
    // To chase: overdue, or due within the next 7 days.
    if (q.status === 'chase') { where.push(`p.status = 'Pending' AND p.date <= @soon`); p.soon = addDays(p.today, 7); }
    if (['Advance', 'Instalment', 'Final', 'Extra'].includes(q.stage)) { where.push('p.stage = @stage'); p.stage = q.stage; }
    if (q.stage === 'fee') where.push(`p.stage <> 'Extra'`);
    if (q.student) { where.push('e.student_id = @sid'); p.sid = idParam(q.student); }
    if (q.enrollment) { where.push('e.id = @eid'); p.eid = idParam(q.enrollment); }
    if (q.date_from && isValidDate(q.date_from)) { where.push('p.date >= @df'); p.df = q.date_from; }
    if (q.date_to && isValidDate(q.date_to)) { where.push('p.date <= @dt'); p.dt = q.date_to; }
    if (q.sales_rep) { where.push('e.sales_rep_id = @rep'); p.rep = idParam(q.sales_rep); }
    if (q.teacher) { where.push('e.teacher_id = @tid'); p.tid = idParam(q.teacher); }
    if (MODES.includes(q.format)) { where.push('e.class_mode = @fmt'); p.fmt = q.format; }
    if (q.q) { where.push('(c.student_name ILIKE @q OR c.lead_id ILIKE @q OR p.reference ILIKE @q)'); p.q = `%${q.q}%`; }
    const sales = req.user.access_role === 'sales'; // Sales: their own students' fees only
    if (sales) { where.push(require('../sales-scope').OWN_SQL); p.me = req.user.id; }
    const rows = await db.all(`
      SELECT p.*, e.student_id, e.course, e.total_fee, e.lead_id, c.student_name, c.parent_name, c.phone,
             r.name AS sales_rep_name, (p.status = 'Pending' AND p.date < @today) AS overdue,
             (SELECT COUNT(*) FROM payment_followups f WHERE f.payment_id = p.id AND f.kind = 'reminder') AS reminders,
             (SELECT MAX(f.created_at) FROM payment_followups f WHERE f.payment_id = p.id AND f.kind = 'reminder') AS last_reminder_at,
             (SELECT f.note FROM payment_followups f WHERE f.payment_id = p.id AND f.kind = 'note' ORDER BY f.id DESC LIMIT 1) AS last_note,
             (SELECT f.next_date FROM payment_followups f WHERE f.payment_id = p.id AND f.next_date IS NOT NULL ORDER BY f.id DESC LIMIT 1) AS next_date,
             (SELECT f.follow_status FROM payment_followups f WHERE f.payment_id = p.id AND f.kind = 'note' ORDER BY f.id DESC LIMIT 1) AS last_status,
             (SELECT fr.id FROM fee_change_requests fr WHERE fr.status = 'Pending' AND (fr.payment_id = p.id OR (fr.scope = 'course' AND fr.enrollment_id = p.enrollment_id AND p.stage <> 'Extra')) LIMIT 1) AS fee_request_id,
             (SELECT f.contacted_on FROM payment_followups f WHERE f.payment_id = p.id AND f.kind = 'note' AND f.contacted_on IS NOT NULL ORDER BY f.id DESC LIMIT 1) AS last_contacted_on
      FROM payments p JOIN enrollments e ON e.id = p.enrollment_id
      JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
      JOIN users r ON r.id = e.sales_rep_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY (p.status = 'Pending') DESC, p.date ASC, p.id`, p);
    const totals = {
      paid: rows.filter(r => r.status === 'Paid').reduce((s, r) => s + r.amount, 0),
      pending: rows.filter(r => r.status === 'Pending').reduce((s, r) => s + r.amount, 0),
      overdue: rows.filter(r => r.overdue).reduce((s, r) => s + r.amount, 0),
      count: rows.length,
    };
    // Headline figures (PY-01): received follows the date range only; pending/overdue are everything still open.
    const rng = []; const rp = { today: p.today };
    if (p.df) { rng.push('date >= @df'); rp.df = p.df; }
    if (p.dt) { rng.push('date <= @dt'); rp.dt = p.dt; }
    const summary = sales ? { // Sales: the figures for their own students
      students: new Set(rows.map(r => r.student_id)).size,
      received: rows.filter(r => r.status === 'Paid' && (!p.df || r.date >= p.df) && (!p.dt || r.date <= p.dt)).reduce((a, r) => a + r.amount, 0),
      received_count: rows.filter(r => r.status === 'Paid' && (!p.df || r.date >= p.df) && (!p.dt || r.date <= p.dt)).length,
      pending: totals.pending, pending_count: rows.filter(r => r.status === 'Pending').length,
      overdue: totals.overdue, overdue_count: rows.filter(r => r.overdue).length,
    } : await db.get(`SELECT
        (SELECT COUNT(DISTINCT student_id) FROM enrollments) AS students,
        (SELECT COALESCE(SUM(amount),0) FROM payments WHERE status='Paid' ${rng.length ? 'AND ' + rng.join(' AND ') : ''}) AS received,
        (SELECT COUNT(*) FROM payments WHERE status='Paid' ${rng.length ? 'AND ' + rng.join(' AND ') : ''}) AS received_count,
        (SELECT COALESCE(SUM(amount),0) FROM payments WHERE status='Pending') AS pending,
        (SELECT COUNT(*) FROM payments WHERE status='Pending') AS pending_count,
        (SELECT COALESCE(SUM(amount),0) FROM payments WHERE status='Pending' AND date < @today) AS overdue,
        (SELECT COUNT(*) FROM payments WHERE status='Pending' AND date < @today) AS overdue_count`, rp);
    res.json({ rows, totals, summary, today: p.today });
  });

  app.patch('/api/payments/:id', perm('payments'), async (req, res) => {
    const before = await db.get('SELECT * FROM payments WHERE id = ?', [idParam(req.params.id)]);
    if (!before) throw notFound('Payment');
    const b = req.body; const p = { ...before };
    if (b.amount !== undefined && Number(b.amount) !== before.amount) {
      if (before.stage !== 'Extra') throw bad('Change amounts with “Edit fee plan” so the instalments stay equal to the course fee');
      if (before.status === 'Paid') throw bad('This charge is already Paid; change it to Pending first');
      p.amount = int(b.amount, { min: 1, max: 1_000_000, required: true, name: 'Amount' });
    }
    if (b.status !== undefined) p.status = oneOf(b.status, ['Paid', 'Pending'], { required: true, name: 'Status' });
    if (b.date !== undefined) p.date = str(b.date, { name: 'Date', max: 10 });
    if (b.method !== undefined) p.method = oneOf(b.method || null, METHODS, { name: 'Method' });
    if (b.reference !== undefined) p.reference = str(b.reference, { name: 'Reference', max: 100 });
    checkPaymentRules(p, p.stage);
    const reason = str(b.reason, { name: 'Reason', max: 500 });
    if (before.status === 'Paid' && p.status === 'Pending' && !reason) throw bad('Give a reason when reverting a Paid payment to Pending', { field: 'Reason' });
    await db.tx(async tx => {
      await tx.run(`UPDATE payments SET amount=@amount, status=@status, date=@date, method=@method, reference=@reference, updated_at=now_iso() WHERE id=@id`, p);
      // A Paid fee put back to Pending: its receipt is cancelled (the number is not reused; the history keeps it).
      if (before.status === 'Paid' && p.status === 'Pending' && before.receipt_no)
        await tx.run('UPDATE payments SET receipt_no = NULL, receipt_token = NULL, receipt_at = NULL, gst_percent = NULL, gst_amount = NULL, gst_mode = NULL WHERE id = ?', [p.id]);
      await audit(tx, req.user, 'payment', p.id, before.status !== p.status ? `status_${p.status.toLowerCase()}` : 'updated', before, p, reason);
    });
    if (p.status !== 'Pending') { await require('../paylinks').closeLinks(db, p.id); await require('../billing').issueReceipts(db, { paymentId: p.id }); }
    res.json(await db.get('SELECT * FROM payments WHERE id = ?', [p.id]));
  });

  // An extra-class charge entered by mistake can be removed while it is still Pending.
  app.delete('/api/payments/:id', perm('payments'), async (req, res) => {
    const before = await db.get('SELECT * FROM payments WHERE id = ?', [idParam(req.params.id)]);
    if (!before) throw notFound('Payment');
    if (before.stage !== 'Extra') throw bad('Only extra-class charges can be removed');
    if (before.status !== 'Pending') throw bad('This charge is already Paid; change it to Pending first');
    const reason = str(req.body?.reason, { required: true, name: 'Reason', max: 500 });
    await db.tx(async tx => {
      await tx.run('DELETE FROM payment_followups WHERE payment_id = ?', [before.id]);
      await tx.run('DELETE FROM payments WHERE id = ?', [before.id]);
      await audit(tx, req.user, 'enrollment', before.enrollment_id, 'extra_charge_removed', before, null, reason);
    });
    res.json({ ok: true });
  });

  app.get('/api/payments/:id/history', perm(['payments', 'chase']), async (req, res) => {
    res.json(await history(db, 'payment', idParam(req.params.id)));
  });
};
