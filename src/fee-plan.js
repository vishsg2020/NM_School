'use strict';
// Changing a course's fee plan (Dec 2026: shared by "Edit fee plan" and approved fee change requests).
// Paid rows keep their amounts; Pending rows past the new count are removed; new rows are added a month after the one before.
const { audit } = require('./audit');
const { bad, today, addMinutes, inr } = require('./util');
const { stageOf } = require('./admission-helpers');
const addMonths = (d, m) => { const [y, mo, da] = d.split('-').map(Number); const t = new Date(Date.UTC(y, mo - 1 + m, 1)); const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(da, last)).padStart(2, '0')}`; };

/** want: [{ amount, date? }] adding up to fee. Returns the ids of payments whose amount changed. */
async function setFeePlan(db, e, fee, want, reason, user) {
  const current = await db.all(`SELECT * FROM payments WHERE enrollment_id = ? AND stage <> 'Extra' ORDER BY inst_no NULLS LAST, id`, [e.id]);
  const changed = [];
  const n = want.length;
  const label = (k, of) => (of > 1 ? `Instalment ${k + 1}` : 'The payment');
  current.forEach((p, k) => {
    if (p.status === 'Pending') return;
    if (k >= n) throw bad(`${label(k, current.length)} is already ${p.status}, so the plan can't have fewer than ${k + 1} payments`);
    if (want[k].amount !== p.amount) throw bad(`${label(k, current.length)} is already marked ${p.status} (${inr(p.amount)}); change its status to Pending first if the received amount was wrong`);
  });
  await db.tx(async tx => {
    await tx.all(`SELECT id FROM payments WHERE enrollment_id = ? AND stage <> 'Extra' FOR UPDATE`, [e.id]);
    await tx.run('UPDATE enrollments SET total_fee = ?, full_pay_discount = CASE WHEN ? > 1 THEN NULL ELSE full_pay_discount END, updated_at=now_iso() WHERE id = ?', [fee, n, e.id]);
    if (fee !== e.total_fee) await audit(tx, user, 'enrollment', e.id, 'fee_changed', { total_fee: e.total_fee }, { total_fee: fee }, reason);
    for (const p of current.slice(n)) {
      await tx.run('DELETE FROM payments WHERE id = ?', [p.id]);
      await audit(tx, user, 'payment', p.id, 'removed', { amount: p.amount, date: p.date }, null, reason);
    }
    // Stages move with the count (first 'Advance', last 'Final'): clear them first so the one-Advance/one-Final rule holds.
    await tx.run(`UPDATE payments SET stage = 'Instalment', inst_no = NULL WHERE enrollment_id = ? AND stage <> 'Extra'`, [e.id]);
    let prevDue = null;
    for (let k = 0; k < n; k++) {
      const p = current[k]; const w = want[k];
      if (p) {
        const date = p.status === 'Pending' && w.date ? w.date : p.date;
        await tx.run(`UPDATE payments SET amount = ?, date = ?, stage = ?, inst_no = ?, inst_of = ?, updated_at = now_iso() WHERE id = ?`, [w.amount, date, stageOf(k + 1, n), k + 1, n, p.id]);
        if (w.amount !== p.amount) changed.push(p.id);
        if (w.amount !== p.amount || date !== p.date) await audit(tx, user, 'payment', p.id, 'amount_changed', { amount: p.amount, date: p.date }, { amount: w.amount, date }, reason);
        prevDue = date;
      } else {
        const date = w.date || (prevDue ? addMonths(prevDue, 1) : addMinutes(`${today()}T00:00`, 14 * 1440).slice(0, 10));
        const x = await tx.get(`INSERT INTO payments (enrollment_id, stage, amount, status, date, inst_no, inst_of) VALUES (?, ?, ?, 'Pending', ?, ?, ?) RETURNING id`, [e.id, stageOf(k + 1, n), w.amount, date, k + 1, n]);
        await audit(tx, user, 'payment', x.id, 'created', null, { stage: stageOf(k + 1, n), amount: w.amount, date }, reason);
        prevDue = date;
      }
    }
  });
  // A link made for the old amount must not stay open on the parent's page.
  for (const id of changed) await require('./paylinks').closeLinks(db, id).catch(() => {});
  return changed;
}
module.exports = { setFeePlan };
