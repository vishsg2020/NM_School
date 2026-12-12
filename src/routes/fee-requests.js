'use strict';
// Fee change requests (Dec 2026). Sales (or anyone who chases fees) ask the Admin to correct a pending fee: this fee only,
// or the whole course fee. The Admin gets a bell notification and a Today card; the rep can also send the request to the
// Admin's WhatsApp. On approval the fee plan changes (and links made for the old amount are cancelled).
const { audit } = require('../audit');
const { notify } = require('../notify');
const { setFeePlan } = require('../fee-plan');
const { bad, notFound, conflict, str, int, oneOf, idParam, inr, baseUrl } = require('../util');

const DEFAULT_ADMIN_WA = '+91 96452 09001';
const SELECT = `SELECT r.*, c.student_name, c.lead_id, s.id AS student_id, s.student_code, e.course, e.class_mode, e.total_fee,
    p.stage, p.inst_no, p.inst_of, p.date AS due_date, p.amount AS amount_now, p.status AS payment_status,
    u.name AS requested_by_name, d.name AS decided_by_name
  FROM fee_change_requests r JOIN enrollments e ON e.id = r.enrollment_id JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
  LEFT JOIN payments p ON p.id = r.payment_id LEFT JOIN users u ON u.id = r.requested_by LEFT JOIN users d ON d.id = r.decided_by`;

const feeName = p => (p.stage === 'Extra' ? 'Extra-class charge' : p.inst_of > 1 ? `Instalment ${p.inst_no} of ${p.inst_of}` : 'Course fee');

/** A request still waiting for this fee (its own, or one for the whole course): links and reminders wait for it. */
async function waitingFor(db, paymentId) {
  return db.get(`SELECT r.id FROM fee_change_requests r JOIN payments p ON p.id = ?
    WHERE r.status = 'Pending' AND (r.payment_id = p.id OR (r.scope = 'course' AND r.enrollment_id = p.enrollment_id AND p.stage <> 'Extra'))`, [paymentId]);
}
async function adminWhatsApp(db) {
  const r = await db.get(`SELECT value FROM app_settings WHERE key = 'admin_whatsapp'`);
  return (r && r.value && r.value.trim()) || DEFAULT_ADMIN_WA;
}
/** The message the rep sends to the Admin on WhatsApp. */
function whatsappText(r, base) {
  const change = r.scope === 'course'
    ? `Course fee ${inr(r.old_total)} → ${inr(r.new_total)}`
    : `${feeName(r)}: ${inr(r.old_amount)} → ${inr(r.new_amount)}${r.old_total !== r.new_total ? ` (course fee ${inr(r.old_total)} → ${inr(r.new_total)})` : ''}`;
  return [`Fee change request · Nalla Malayalam Language Academy`, `${r.student_name} (${r.lead_id}) · ${r.course} ${r.class_mode}`, change,
    `Why: ${r.reason}`, `From: ${r.requested_by_name || ''}`, `Approve or decline: ${base}/#/fee-requests/${r.id}`].join('\n');
}

module.exports = (app, { db, access }) => {
  const { perm, requireAdmin: admin } = access;
  const one = id => db.get(`${SELECT} WHERE r.id = ?`, [id]);

  // Ask for a change (Sales see only their own students: the Sales guard covers /api/payments/:id/...).
  app.post('/api/payments/:id/fee-change', perm(['payments', 'chase']), async (req, res) => {
    const p = await db.get(`SELECT p.*, e.total_fee, e.id AS enr_id FROM payments p JOIN enrollments e ON e.id = p.enrollment_id WHERE p.id = ?`, [idParam(req.params.id)]);
    if (!p) throw notFound('Payment');
    if (p.status !== 'Pending') throw bad(`This fee is already ${p.status}`);
    const scope = oneOf(req.body.scope || 'fee', ['fee', 'course'], { required: true, name: 'What should change' });
    const reason = str(req.body.reason, { required: true, max: 500, name: 'Why' });
    if (await waitingFor(db, p.id)) throw conflict('A fee change for this fee is already waiting for the Admin');
    let v;
    if (scope === 'fee') {
      const amount = int(req.body.amount, { min: 1, max: 10_000_000, required: true, name: 'New amount' });
      if (amount === p.amount) throw bad('That is the amount now', { field: 'New amount' });
      v = { old_amount: p.amount, new_amount: amount, old_total: p.total_fee, new_total: p.stage === 'Extra' ? p.total_fee : p.total_fee - p.amount + amount };
    } else {
      if (p.stage === 'Extra') throw bad('An extra-class charge is not part of the course fee: choose “This fee only”');
      const total = int(req.body.total, { min: 0, max: 10_000_000, required: true, name: 'New course fee' });
      if (total === p.total_fee) throw bad('That is the course fee now', { field: 'New course fee' });
      const rows = await db.all(`SELECT amount, status FROM payments WHERE enrollment_id = ? AND stage <> 'Extra'`, [p.enr_id]);
      const paid = rows.filter(x => x.status !== 'Pending').reduce((t, x) => t + x.amount, 0);
      const open = rows.filter(x => x.status === 'Pending').length;
      if (total - paid < open) throw bad(`${inr(paid)} is already paid, so the course fee can't be less than ${inr(paid + open)}`, { field: 'New course fee' });
      v = { old_amount: null, new_amount: null, old_total: p.total_fee, new_total: total };
    }
    const r = await db.get(`INSERT INTO fee_change_requests (payment_id, enrollment_id, scope, old_amount, new_amount, old_total, new_total, reason, requested_by)
      VALUES (?,?,?,?,?,?,?,?,?) RETURNING id`, [p.id, p.enr_id, scope, v.old_amount, v.new_amount, v.old_total, v.new_total, reason, req.user.id]);
    const full = await one(r.id);
    await audit(db, req.user, 'payment', p.id, 'fee_change_asked', null, { scope, ...v }, reason);
    const admins = (await db.all(`SELECT id FROM users WHERE role = 'admin' AND active = 1`)).map(x => x.id);
    await notify(db, admins, { kind: 'fee_request', title: `Fee change: ${full.student_name}`,
      body: `${scope === 'course' ? `Course fee ${inr(v.old_total)} → ${inr(v.new_total)}` : `${feeName(full)} ${inr(v.old_amount)} → ${inr(v.new_amount)}`} · ${req.user.name}`, link: `#/fee-requests/${r.id}` }, req.user.id);
    res.status(201).json({ request: full, whatsapp: { phone: await adminWhatsApp(db), text: whatsappText(full, baseUrl(req)) } });
  });

  // The Admin's list and one request; the rep who asked can open their own.
  app.get('/api/fee-requests', admin, async (req, res) => {
    const status = req.query.status ? oneOf(req.query.status, ['Pending', 'Approved', 'Declined', 'Withdrawn'], { name: 'Status' }) : null;
    res.json(await db.all(`${SELECT} ${status ? 'WHERE r.status = ?' : ''} ORDER BY (r.status = 'Pending') DESC, r.requested_at DESC LIMIT 200`, status ? [status] : []));
  });
  app.get('/api/fee-requests/:id', perm(['payments', 'chase']), async (req, res) => {
    const r = await one(idParam(req.params.id));
    if (!r) throw notFound('Request');
    if (req.user.access_role !== 'admin' && r.requested_by !== req.user.id) throw notFound('Request');
    res.json({ ...r, whatsapp: { phone: await adminWhatsApp(db), text: whatsappText(r, baseUrl(req)) } });
  });
  // The rep takes it back while it is waiting.
  app.post('/api/fee-requests/:id/withdraw', perm(['payments', 'chase']), async (req, res) => {
    const r = await one(idParam(req.params.id));
    if (!r || (r.requested_by !== req.user.id && req.user.access_role !== 'admin')) throw notFound('Request');
    if (r.status !== 'Pending') throw bad(`This request is already ${r.status.toLowerCase()}`);
    await db.run(`UPDATE fee_change_requests SET status = 'Withdrawn', decided_by = ?, decided_at = now_iso() WHERE id = ?`, [req.user.id, r.id]);
    res.json(await one(r.id));
  });

  app.post('/api/fee-requests/:id/approve', admin, async (req, res) => {
    const r = await one(idParam(req.params.id));
    if (!r) throw notFound('Request');
    if (r.status !== 'Pending') throw bad(`This request is already ${r.status.toLowerCase()}`);
    const note = str(req.body.note, { max: 500, name: 'Note' }) || null;
    const e = await db.get('SELECT * FROM enrollments WHERE id = ?', [r.enrollment_id]);
    const reason = `Fee change request #${r.id}: ${r.reason}`;
    let approved;
    if (r.scope === 'fee') {
      const p = r.payment_id && await db.get('SELECT * FROM payments WHERE id = ?', [r.payment_id]);
      if (!p) throw bad('This fee no longer exists');
      if (p.status !== 'Pending') throw bad(`This fee is already ${p.status}, so it can't be changed`);
      approved = req.body.amount != null && req.body.amount !== '' ? int(req.body.amount, { min: 1, max: 10_000_000, name: 'Amount to approve' }) : r.new_amount;
      if (p.stage === 'Extra') {
        await db.run('UPDATE payments SET amount = ?, updated_at = now_iso() WHERE id = ?', [approved, p.id]);
        await audit(db, req.user, 'payment', p.id, 'amount_changed', { amount: p.amount }, { amount: approved }, reason);
        await require('../paylinks').closeLinks(db, p.id).catch(() => {});
      } else {
        const rows = await db.all(`SELECT id, amount, date FROM payments WHERE enrollment_id = ? AND stage <> 'Extra' ORDER BY inst_no NULLS LAST, id`, [e.id]);
        const want = rows.map(x => ({ amount: x.id === p.id ? approved : x.amount, date: x.date }));
        await setFeePlan(db, e, want.reduce((t, x) => t + x.amount, 0), want, reason, req.user);
      }
    } else {
      approved = req.body.amount != null && req.body.amount !== '' ? int(req.body.amount, { min: 0, max: 10_000_000, name: 'Course fee to approve' }) : r.new_total;
      const rows = await db.all(`SELECT id, amount, date, status FROM payments WHERE enrollment_id = ? AND stage <> 'Extra' ORDER BY inst_no NULLS LAST, id`, [e.id]);
      const paid = rows.filter(x => x.status !== 'Pending').reduce((t, x) => t + x.amount, 0);
      const open = rows.filter(x => x.status === 'Pending');
      if (!open.length) throw bad('Every instalment is already paid, so the course fee can’t be changed here');
      const rest = approved - paid;
      if (rest < open.length) throw bad(`${inr(paid)} is already paid, so the course fee can't be less than ${inr(paid + open.length)}`);
      // The unpaid part is split equally over the pending instalments (any odd rupees on the last one).
      const each = Math.floor(rest / open.length);
      const want = rows.map(x => (x.status !== 'Pending' ? { amount: x.amount, date: x.date } : { amount: x === open.at(-1) ? rest - each * (open.length - 1) : each, date: x.date }));
      await setFeePlan(db, e, approved, want, reason, req.user);
    }
    await db.run(`UPDATE fee_change_requests SET status = 'Approved', decided_by = ?, decided_at = now_iso(), approved_amount = ?, decision_note = ? WHERE id = ?`, [req.user.id, approved, note, r.id]);
    await notify(db, [r.requested_by], { kind: 'fee_request', title: `Fee change approved: ${r.student_name}`,
      body: `${r.scope === 'course' ? 'Course fee' : feeName(r)} is now ${inr(approved)}${note ? ` · ${note}` : ''}`, link: `#/student/${r.student_id}` }, req.user.id);
    res.json(await one(r.id));
  });

  app.post('/api/fee-requests/:id/decline', admin, async (req, res) => {
    const r = await one(idParam(req.params.id));
    if (!r) throw notFound('Request');
    if (r.status !== 'Pending') throw bad(`This request is already ${r.status.toLowerCase()}`);
    const note = str(req.body.note, { required: true, max: 500, name: 'Why not' });
    await db.run(`UPDATE fee_change_requests SET status = 'Declined', decided_by = ?, decided_at = now_iso(), decision_note = ? WHERE id = ?`, [req.user.id, note, r.id]);
    if (r.payment_id) await audit(db, req.user, 'payment', r.payment_id, 'fee_change_declined', null, null, note);
    await notify(db, [r.requested_by], { kind: 'fee_request', title: `Fee change declined: ${r.student_name}`, body: note, link: `#/student/${r.student_id}` }, req.user.id);
    res.json(await one(r.id));
  });

  // The Admin's WhatsApp number for these requests (Settings → Fee reminders).
  app.get('/api/settings/admin-whatsapp', perm(['payments', 'chase']), async (_req, res) => res.json({ phone: await adminWhatsApp(db), default: DEFAULT_ADMIN_WA }));
};
module.exports.waitingFor = waitingFor;
