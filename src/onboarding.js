'use strict';
// PT-03 Student Onboarding: how urgent a candidate is for the Manager, and the alerts when nothing has been done.
//
// "Needs attention" = Direct admission or Demo requested that is not yet arranged (and not cancelled or admitted).
//   red    no action 2 h after it was added, or less than 2 h to the date and not arranged → Admin and Manager are alerted
//   amber  within 24 h of the date, or no action 1 h after it was added
//   green  otherwise
// Group demo suggested is not urgent: the sales rep is reminded on the inform-by date.
const { notify } = require('./notify');
const { today } = require('./util');

const H = 3600e3;
const PROCESS = { demo: 'Demo requested', direct: 'Direct admission', group: 'Group demo suggested' };

/** Now, in ms. Tests can pin it with NOW_OVERRIDE (an ISO time). */
const nowMs = () => (process.env.NOW_OVERRIDE ? Date.parse(process.env.NOW_OVERRIDE) : Date.now());
/** 'YYYY-MM-DDTHH:MM' in IST → ms. A date alone counts from the start of that day (arrange it before the day). */
const istMs = s => (s && s.length >= 16 ? Date.parse(`${s.slice(0, 16)}:00+05:30`) : s && s.length === 10 ? Date.parse(`${s}T00:00:00+05:30`) : null);
/** The date the Manager works towards: the demo (pre-test) time or the first class date (Direct admission). */
const dueAt = c => (c.onboarding === 'direct' ? c.target_at : c.onboarding === 'demo' ? c.pretest_at : null);
/** A "Call again on" date still ahead: the sales rep has it in hand until then. */
const waiting = (c, now = nowMs()) => Boolean(c.call_again_at) && !c.call_reminded_at && istMs(c.call_again_at) > now;

function needsAttention(c) {
  // A demo booked with a teacher at a time is arranged (one step), also for candidates booked before that rule.
  const booked = c.onboarding === 'demo' && c.pretest_teacher_id && c.pretest_at;
  return (c.onboarding === 'demo' || c.onboarding === 'direct') && !c.arranged_at && !booked && !c.student_id
    && !['Cancelled', 'Completed', 'Needs Review'].includes(c.status);
}

/** { level, due_at, minutes_left, idle_minutes, reason } or null when the candidate needs nothing from the Manager. */
function urgency(c, now = nowMs()) {
  if (!needsAttention(c) || waiting(c, now)) return null;
  const due = istMs(dueAt(c));
  const left = due === null ? null : Math.round((due - now) / 60e3);
  const acted = Boolean(c.teacher_contacted_at);
  const idle = Math.round((now - Date.parse(c.created_at)) / 60e3);
  let level = 'green'; let reason = '';
  if (!acted && idle >= 120) { level = 'red'; reason = 'No action for 2 hours'; }
  else if (left !== null && left < 120) { level = 'red'; reason = left < 0 ? 'The time has passed' : 'Less than 2 hours left'; }
  else if (left !== null && left < 24 * 60) { level = 'amber'; reason = 'Within 24 hours'; }
  else if (!acted && idle >= 60) { level = 'amber'; reason = 'No action for an hour'; }
  return { level, due_at: dueAt(c), minutes_left: left, idle_minutes: idle, reason };
}

/**
 * Sends the alerts that are due: red items to every active Admin and Manager (once per candidate), and the inform-by
 * reminder for Group demo suggested to its sales rep (once, on the day). Safe to run often; run every 15 minutes by the
 * scheduled function and whenever the onboarding list is opened. onAlert(c, recipients) is for email.
 */
async function sendDueAlerts(db, { onAlert } = {}) {
  const now = nowMs(); let sent = 0;
  const open = await db.all(`SELECT c.*, s.id AS student_id FROM candidates c LEFT JOIN students s ON s.candidate_id = c.id
    WHERE c.onboarding IN ('demo','direct') AND c.arranged_at IS NULL AND c.alerted_at IS NULL AND s.id IS NULL
      AND c.status NOT IN ('Cancelled','Completed','Needs Review')`);
  const red = open.filter(c => urgency(c, now)?.level === 'red');
  if (red.length) {
    const staff = await db.all(`SELECT id, name, email FROM users WHERE role IN ('admin','manager') AND active = 1`);
    for (const c of red) {
      const u = urgency(c, now);
      const claimed = await db.tx(async t => {
        const r = await t.get(`UPDATE candidates SET alerted_at = now_iso() WHERE id = ? AND alerted_at IS NULL RETURNING id`, [c.id]);
        if (!r) return false; // another run got it first
        await notify(t, staff.map(s => s.id), {
          kind: 'onboarding_urgent', title: `Urgent: ${c.student_name} (${PROCESS[c.onboarding]})`,
          body: `${u.reason}. ${c.onboarding === 'direct' ? 'Admission' : 'Demo'} ${u.due_at ? 'on ' + u.due_at.replace('T', ' ') : 'time not set'} · ${c.lead_id}`,
          link: `#/candidate/${c.id}`,
        });
        return true;
      });
      if (claimed) { sent++; if (onAlert) await onAlert(c, u, staff).catch(() => {}); }
    }
  }
  const groups = await db.all(`SELECT id, student_name, lead_id, sales_rep_id, target_at FROM candidates
    WHERE onboarding = 'group' AND status = 'Group Demo' AND reminded_at IS NULL AND target_at <= ?`, [today()]);
  for (const c of groups) {
    await db.tx(async t => {
      const r = await t.get(`UPDATE candidates SET reminded_at = now_iso() WHERE id = ? AND reminded_at IS NULL RETURNING id`, [c.id]);
      if (r) await notify(t, [c.sales_rep_id], { kind: 'group_demo_due', title: `Inform ${c.student_name} about the group demo`,
        body: `Inform-by date ${c.target_at} · ${c.lead_id}`, link: `#/candidate/${c.id}` });
    });
    sent++;
  }
  sent += await callAgainDue(db, now);
  return sent;
}

/** "Call again on" that has come: one reminder to the sales rep (and nothing more until a new date is set). */
async function callAgainDue(db, now = nowMs()) {
  const day = new Date(now + 330 * 60000).toISOString().slice(0, 10);
  const rows = await db.all(`SELECT id, student_name, lead_id, sales_rep_id, call_again_at, outcome_reason, outcome_note, outcome FROM candidates
    WHERE call_again_at IS NOT NULL AND call_reminded_at IS NULL AND status <> 'Cancelled' AND substr(call_again_at, 1, 10) <= ?`, [day]);
  let n = 0;
  for (const c of rows.filter(r => istMs(r.call_again_at) <= now)) {
    await db.tx(async t => {
      const r = await t.get(`UPDATE candidates SET call_reminded_at = now_iso() WHERE id = ? AND call_reminded_at IS NULL RETURNING id`, [c.id]);
      if (!r) return;
      const why = [c.outcome === 'park' ? 'Parked for later' : c.outcome_reason, c.outcome_note].filter(Boolean).join(' · ');
      await notify(t, [c.sales_rep_id], { kind: 'call_again', title: `Call ${c.student_name}'s family again`,
        body: `${c.call_again_at.replace('T', ' ')}${why ? ' · ' + why : ''} · ${c.lead_id}`, link: `#/candidate/${c.id}` });
      n++;
    });
  }
  return n;
}

/** WhatsApp group helpers (WhatsApp does not let apps create groups for normal accounts). */
const groupName = c => `NM · ${c.lead_id} · ${c.student_name}`;

module.exports = { PROCESS, urgency, needsAttention, sendDueAlerts, callAgainDue, groupName, nowMs, istMs };
