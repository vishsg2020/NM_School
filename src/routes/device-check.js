'use strict';
// Family device check: Sales or the Manager sends a link on WhatsApp (best when the demo is booked); the family opens it
// on the device the student will use and runs the same checks as the teachers' setup check, plus the device and
// headphones. Nothing is recorded; only the results are kept, on the candidate and the student page.
const crypto = require('crypto');
const { audit } = require('../audit');
const { bad, notFound, oneOf, idParam, baseUrl } = require('../util');
const { linkToken } = require('../demo-context');

const CHECKS = ['camera', 'mic', 'speaker', 'internet', 'device', 'headphones', 'battery', 'browser'];
const STATES = ['ok', 'tip', 'bad', 'wait'];

/** The latest result for a candidate (for the candidate and student pages). */
async function forCandidate(db, candidateId) {
  const r = await db.get(`SELECT d.token, d.sent_at, d.done_at, d.result, d.details, u.name AS sent_by FROM family_device_checks d
    LEFT JOIN users u ON u.id = d.created_by WHERE d.candidate_id = ?`, [candidateId]);
  if (!r) return null;
  let details = null; try { details = r.details ? JSON.parse(r.details) : null; } catch { details = null; }
  return { token: r.token, sent_at: r.sent_at, sent_by: r.sent_by, done_at: r.done_at, result: r.result, details };
}

module.exports = (app, { db, access }) => {
  const P = access.perm('pretests');
  const canSee = (user, c) => user.role === 'manager' || user.role === 'sales' || (user.role === 'teacher' && c.pretest_teacher_id === user.teacher_id);

  app.get('/api/candidates/:id/device-check', P, async (req, res) => {
    const c = await db.get('SELECT id, pretest_teacher_id FROM candidates WHERE id = ?', [idParam(req.params.id)]);
    if (!c || !canSee(req.user, c)) throw notFound('Candidate');
    const r = await forCandidate(db, c.id);
    if (r && req.user.role === 'teacher') delete r.token;
    res.json(r);
  });
  // Make (or reuse) the link and say what to send on WhatsApp.
  app.post('/api/candidates/:id/device-check', P, async (req, res) => {
    if (!['manager', 'sales'].includes(req.user.role)) throw bad('Sales or the Manager sends the device check');
    const c = await db.get('SELECT id, student_name, parent_name, phone FROM candidates WHERE id = ?', [idParam(req.params.id)]);
    if (!c) throw notFound('Candidate');
    let r = await db.get('SELECT token FROM family_device_checks WHERE candidate_id = ?', [c.id]);
    await db.tx(async tx => {
      if (!r) r = await tx.get(`INSERT INTO family_device_checks (candidate_id, token, created_by, sent_at) VALUES (?, ?, ?, now_iso()) RETURNING token`,
        [c.id, linkToken(crypto.randomBytes(18).toString('base64url')), req.user.id]);
      else await tx.run('UPDATE family_device_checks SET sent_at = now_iso(), created_by = ? WHERE candidate_id = ?', [req.user.id, c.id]);
      await audit(tx, req.user, 'candidate', c.id, 'device_check_sent', null, null);
    });
    const first = String(c.student_name || '').split(' ')[0];
    const url = `${baseUrl(req)}/d/${r.token}`;
    const message = `Namaskaram${c.parent_name ? ` ${String(c.parent_name).split(' ')[0]}` : ''}! Before ${first}'s Malayalam class, please do this 1-minute device check on the phone, tablet or laptop ${first} will use for class. It tests the camera, microphone, sound and internet. Nothing is recorded.\n${url}\n- Nalla Malayalam Language Academy`;
    res.json({ token: r.token, url, message, phone: c.phone });
  });
};

/** No login: the family's check page. */
module.exports.publicRoutes = (app, { db }) => {
  const byToken = t => db.get(`SELECT d.id, d.candidate_id, d.done_at, d.result, c.student_name FROM family_device_checks d
    JOIN candidates c ON c.id = d.candidate_id WHERE d.token = ?`, [String(t || '').slice(0, 80)]);
  app.get('/api/public/device-check/:token', async (req, res) => {
    const d = await byToken(req.params.token); if (!d) throw notFound('Link');
    res.set('Cache-Control', 'no-store');
    res.json({ student: String(d.student_name || '').split(' ')[0], done_at: d.done_at, result: d.result });
  });
  app.get('/api/public/device-check/:token/speedtest', async (req, res) => {
    if (!(await byToken(req.params.token))) throw notFound('Link');
    res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Encoding': 'identity' });
    res.send(crypto.randomBytes(512 * 1024));
  });
  // The results (the family can run it again; the latest is kept).
  app.post('/api/public/device-check/:token', async (req, res) => {
    const d = await byToken(req.params.token); if (!d) throw notFound('Link');
    const result = oneOf(req.body.result, ['pass', 'tips', 'fail'], { required: true, name: 'Result' });
    const src = req.body.checks && typeof req.body.checks === 'object' ? req.body.checks : {};
    const checks = {};
    for (const k of CHECKS) if (src[k]) checks[k] = { s: STATES.includes(src[k].s) ? src[k].s : 'wait', text: String(src[k].text || '').slice(0, 160) };
    const info = {};
    for (const k of ['device', 'browser', 'mbps', 'ping_ms', 'resolution', 'battery_pct', 'headphones', 'platform']) if (req.body.info && req.body.info[k] != null) info[k] = String(req.body.info[k]).slice(0, 60);
    await db.run('UPDATE family_device_checks SET done_at = now_iso(), result = ?, details = ? WHERE id = ?', [result, JSON.stringify({ checks, info }), d.id]);
    res.json({ ok: true });
  });
};
module.exports.forCandidate = forCandidate;
/** The family app's device check: the student's link (made the first time the family opens the app). */
module.exports.ensureForCandidate = async (db, candidateId) => {
  let r = await forCandidate(db, candidateId);
  if (r) return r;
  await db.run(`INSERT INTO family_device_checks (candidate_id, token) VALUES (?, ?) ON CONFLICT (candidate_id) DO NOTHING`,
    [candidateId, linkToken(crypto.randomBytes(18).toString('base64url'))]);
  return forCandidate(db, candidateId);
};
/** "Google Meet", "WhatsApp video" or "Either is fine": what the family said suits them in the check. */
module.exports.PLATFORMS = { meet: 'Google Meet', whatsapp: 'WhatsApp video', either: 'Either is fine' };
