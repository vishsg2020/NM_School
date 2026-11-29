'use strict';
// Email (optional): sent through Resend when RESEND_API_KEY and EMAIL_FROM are set and the Admin has switched email on
// (Settings → General → Email notifications). In-app notifications always work without it.
async function emailSettings(db) {
  const r = await db.get(`SELECT value FROM app_settings WHERE key = 'email'`).catch(() => null);
  let v = {}; try { v = r ? JSON.parse(r.value) : {}; } catch { v = {}; }
  return { enabled: Boolean(v.enabled), configured: Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM), from: process.env.EMAIL_FROM || null };
}

/** Sends one email; returns { sent, reason }. Never throws for a delivery problem. */
async function sendEmail(db, { to, subject, text }, { force = false } = {}) {
  if (require('./demo-context').inDemo()) return { sent: false, reason: 'Emails are not sent in Demo time.' };
  const s = await emailSettings(db);
  if (!s.configured) return { sent: false, reason: 'Email is not set up (RESEND_API_KEY and EMAIL_FROM in Netlify).' };
  if (!s.enabled && !force) return { sent: false, reason: 'Email is switched off in Settings.' };
  const list = [].concat(to).filter(Boolean);
  if (!list.length) return { sent: false, reason: 'Nobody to send to.' };
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to: list, subject, text }),
    });
    if (!res.ok) return { sent: false, reason: `The email service answered ${res.status}: ${(await res.text()).slice(0, 200)}` };
    return { sent: true };
  } catch (e) { return { sent: false, reason: 'Could not reach the email service: ' + e.message }; }
}

/** Email versions of in-app alerts. */
function emailHooks(db) {
  return {
    onboardingAlert: (c, u, staff) => sendEmail(db, {
      to: staff.map(s => s.email), subject: `Urgent onboarding: ${c.student_name} (${c.lead_id})`,
      text: `${u.reason}.\n${c.onboarding === 'direct' ? 'Direct admission' : 'Demo requested'} for ${c.student_name} (${c.lead_id}), ${u.due_at ? 'on ' + u.due_at.replace('T', ' ') + ' IST' : 'time not set'}.\nOpen the Student Onboarding list in the app to act on it.`,
    }),
    studyMaterial: (s, address, managers) => sendEmail(db, {
      to: managers.map(m => m.email), subject: `Send study material: ${s.student_name} (${s.student_code})`,
      text: `Please send the study material to:\n\n${s.student_name}\n${address}\n\nMark it Sent in the app (Students → Study material to send) once posted.`,
    }),
  };
}

module.exports = { emailSettings, sendEmail, emailHooks };
