'use strict';
const { audit, history } = require('../audit');
const { isUniqueViolation } = require('../db');
const google = require('../google');
const { notify, fmtWhen } = require('../notify');
const onboarding = require('../onboarding');
const tz = require('../tz');
const {
  bad, notFound, forbidden, conflict, str, int, oneOf, bool, isValidDateTime, isValidDate, normPhone, normName, idParam,
  addMinutes, weekdayOf, today, isValidTime, istDay, addDays,
} = require('../util');

const STATUSES = ['Scheduled', 'Time Required', 'Needs Review', 'Completed', 'Cancelled', 'Follow-up', 'Direct Admission', 'Group Demo'];
const PROCESSES = ['demo', 'direct', 'group'];
// Sort orders for the Student Onboarding list.
const SORTS = {
  soonest: `(COALESCE(c.pretest_at, c.target_at) IS NULL) DESC, COALESCE(c.pretest_at, c.target_at) ASC, c.id DESC`,
  newest: 'c.created_at DESC, c.id DESC',
  name: 'lower(c.student_name) ASC, c.id DESC',
  status: 'c.status ASC, COALESCE(c.pretest_at, c.target_at) ASC, c.id DESC',
};
const SALES_STATUSES = ['Scheduled', 'Time Required', 'Follow-up', 'Cancelled', 'Direct Admission', 'Group Demo'];
const CONFIRMATIONS = ['Not Confirmed', 'Confirmed', 'Reschedule Requested'];
const COURSES = ['Starter', 'Reader', 'Writer', 'Malayalam Master'];
const ADMISSION = ['Confirmed', 'Follow-up', 'Not Interested'];
const GENDERS = ['Male', 'Female', 'Prefer not to say'];
const RELATIONSHIPS = ['Mother', 'Father', 'Guardian', 'Other'];
const ADULT_AGE = 18;
const CHANNELS = ['WhatsApp', 'Call', 'Email'];
const FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'];
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 5;
const FILE_KINDS = ['test_paper', 'student_photo', 'id_proof'];
const PRETEST_MINUTES = 30; // assumed pre-test length, used for the teacher clash check

const SELECT = `
  SELECT c.*, r.name AS sales_rep_name, t.name AS teacher_name, t.active AS teacher_active,
         pr.id AS result_id, pr.admission_status, pr.recommended_course, pr.reviewed_at,
         pr.followup_date, pr.followup_time, pr.followup_channel,
         (SELECT COUNT(*) FROM pretest_files f WHERE f.candidate_id = c.id AND f.kind = 'test_paper') AS file_count,
         s.id AS student_id, s.student_code,
         tcu.name AS teacher_contacted_by_name, aru.name AS arranged_by_name, wgu.name AS whatsapp_group_by_name,
         (SELECT COUNT(*) FROM enrollments e WHERE e.student_id = s.id) AS enrollment_count,
         gp.format AS plan_format, gp.course AS plan_course, gp.slot_days AS plan_days, gp.slot_time AS plan_time, gp.teacher_id AS plan_teacher_id,
         gpt.name AS plan_teacher_name,
         (SELECT string_agg(o.student_name, ', ' ORDER BY o.student_name) FROM candidates o WHERE o.group_plan_id = c.group_plan_id AND o.id <> c.id) AS plan_others
  FROM candidates c
  JOIN users r ON r.id = c.sales_rep_id
  LEFT JOIN teachers t ON t.id = c.pretest_teacher_id
  LEFT JOIN pretest_results pr ON pr.candidate_id = c.id
  LEFT JOIN students s ON s.candidate_id = c.id
  LEFT JOIN users tcu ON tcu.id = c.teacher_contacted_by
  LEFT JOIN users aru ON aru.id = c.arranged_by
  LEFT JOIN users wgu ON wgu.id = c.whatsapp_group_by
  LEFT JOIN group_plans gp ON gp.id = c.group_plan_id
  LEFT JOIN teachers gpt ON gpt.id = gp.teacher_id`;
const withUrgency = c => ({ ...c, urgency: onboarding.urgency(c), whatsapp_group_name: onboarding.groupName(c) });

/** Onboarding process fields from a request (PT-03). Returns the fields that were sent. */
function readOnboarding(b, c) {
  if (b.onboarding !== undefined) c.onboarding = oneOf(b.onboarding, PROCESSES, { required: true, name: 'Student onboarding process' });
  if (b.target_at !== undefined) c.target_at = str(b.target_at, { name: 'Date', max: 16 });
  if (b.address !== undefined) c.address = str(b.address, { name: 'Address', max: 300 });
  if (b.whatsapp_link !== undefined) {
    c.whatsapp_link = str(b.whatsapp_link, { name: 'Group invite link', max: 300 });
    if (c.whatsapp_link && !/^https:\/\/\S+$/.test(c.whatsapp_link)) throw bad('The group invite link should start with https://', { field: 'Group invite link (optional)' });
  }
  // What the family wants (round 1): days, time (IST), class mode, time zone.
  if (b.pref_days !== undefined || b.pref_time !== undefined) {
    const time = str(b.pref_time ?? c.pref_time, { name: 'Preferred time', max: 5 });
    if (time && !isValidTime(time)) throw bad('Preferred time is not valid', { field: 'Preferred time (IST)' });
    const days = [...new Set(String(b.pref_days ?? c.pref_days ?? '').split(',').filter(x => x !== '').map(Number))].sort();
    if (days.some(d => !Number.isInteger(d) || d < 0 || d > 6)) throw bad('Preferred days are not valid');
    if (time && !days.length) throw bad('Choose the preferred days', { field: 'Preferred days' });
    c.pref_time = time || null; c.pref_days = time && days.length ? days.join(',') : null;
  }
  if (b.email !== undefined) {
    c.email = str(b.email, { max: 120, name: 'Email' }) || null;
    if (c.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) throw bad('Email address is not valid', { field: 'Email (optional)' });
  }
  if (b.wanted_mode !== undefined) c.wanted_mode = b.wanted_mode ? oneOf(b.wanted_mode, ['1:1', '3:1', '10:1'], { name: 'Class type wanted' }) : null;
  if (b.family_tz !== undefined) {
    c.family_tz = b.family_tz && b.family_tz !== 'Asia/Kolkata' ? str(b.family_tz, { max: 60, name: 'Family time zone' }) : null;
    if (c.family_tz && !tz.isZone(c.family_tz)) throw bad('Choose the family time zone from the list', { field: 'Family time zone' });
  }
  if (c.onboarding === 'direct') {
    // The first class date only: the class days and time are set once, in the admission form.
    if (c.target_at) c.target_at = String(c.target_at).slice(0, 10);
    if (!c.target_at || !isValidDate(c.target_at)) throw bad('Choose the first class date', { field: 'First class date *' });
  } else if (c.onboarding === 'group') {
    if (!c.target_at || !isValidDate(c.target_at)) throw bad('Choose the date to inform the family by', { field: 'Inform family by *' });
  } else c.target_at = null;
}
/** Direct admission and Group demo have their own status; a demo's status follows its date (and its result). */
function processStatus(c, before, result = null) {
  if (c.status === 'Cancelled') return 'Cancelled';
  if (c.onboarding === 'direct') return 'Direct Admission';
  if (c.onboarding === 'group') return 'Group Demo';
  const fromDate = c.pretest_at ? 'Scheduled' : 'Time Required';
  if (before && (before.onboarding !== 'demo' || before.status === 'Cancelled')) {
    if (result) return result.admission_status === 'Follow-up' ? 'Follow-up' : 'Completed';
    return fromDate;
  }
  return c.status;
}

// Teachers only see what they need to run the pre-test.
function redactForTeacher(c) {
  const { phone, phone_norm, student_phone, idempotency_key, email, ...rest } = c;
  return rest;
}

function canSee(user, c) {
  if (user.role === 'manager' || user.role === 'sales') return true;
  return user.role === 'teacher' && c.pretest_teacher_id === user.teacher_id;
}

async function nextLeadId(t) {
  for (;;) {
    const { id } = await t.get(`SELECT 'NM-' || lpad(nextval('lead_number_seq')::text, 5, '0') AS id`);
    if (!(await t.get('SELECT 1 AS x FROM candidates WHERE lower(lead_id) = lower(?)', [id]))) return id;
  }
}

async function validateSalesRep(db, id) {
  const r = await db.get(`SELECT id FROM users WHERE id = ? AND active = 1 AND role IN ('sales','manager','admin')`, [id]);
  if (!r) throw bad('Assigned Sales Representative must be an active Sales Team member or Manager', { field: 'Assigned Sales Representative' });
}
async function validateTeacher(db, id) {
  if (id == null) return;
  const t = await db.get('SELECT active FROM teachers WHERE id = ?', [id]);
  if (!t) throw bad('Pre-test teacher not found');
  if (!t.active) throw bad('Pre-test teacher is inactive');
}
async function findDuplicates(db, phoneNorm, studentName, excludeId = 0) {
  const rows = await db.all('SELECT id, lead_id, student_name, status FROM candidates WHERE phone_norm = ? AND id <> ?', [phoneNorm, excludeId]);
  return rows.filter(d => normName(d.student_name) === normName(studentName));
}


function splitName(full) {
  const s = String(full || '').trim().replace(/\s+/g, ' ');
  const i = s.indexOf(' ');
  return i < 0 ? [s, null] : [s.slice(0, i), s.slice(i + 1)];
}

/**
 * Reads the student's and parent's details into `c`.
 * The form sends first_name + last_name; older clients may still send student_name (split on the first space).
 * Returns true when the request touched these details, so the age-based rules must be checked.
 */
function readPerson(b, c, { creating }) {
  let touched = creating;
  if (b.first_name !== undefined || b.last_name !== undefined) {
    c.first_name = str(b.first_name, { required: true, name: 'First name', max: 60 });
    c.last_name = str(b.last_name, { required: true, name: 'Last name', max: 60 });
    touched = true;
  } else if (b.student_name !== undefined || creating) {
    [c.first_name, c.last_name] = splitName(str(b.student_name, { required: true, name: 'Student name', max: 100 }));
    touched = true;
  }
  c.student_name = [c.first_name, c.last_name].filter(Boolean).join(' ');
  if (b.age !== undefined) { c.age = int(b.age, { min: 2, max: 99, name: 'Age' }); touched = true; }
  if (b.gender !== undefined) c.gender = oneOf(b.gender, GENDERS, { name: 'Gender' });
  if (b.parent_name !== undefined) c.parent_name = str(b.parent_name, { name: 'Parent name', max: 100 });
  if (b.parent_relationship !== undefined) c.parent_relationship = oneOf(b.parent_relationship, RELATIONSHIPS, { name: 'Relationship' });
  if (b.student_phone !== undefined) {
    c.student_phone = str(b.student_phone, { name: 'Student phone', max: 30 });
    const n = normPhone(c.student_phone);
    if (c.student_phone && (n.length < 6 || n.length > 15)) throw bad('Enter a valid student phone number (6–15 digits)', { field: 'Student phone' });
  }
  if (b.phone !== undefined || creating) {
    const minor = c.age != null && c.age < ADULT_AGE;
    const label = minor ? 'Parent phone' : 'Phone';
    c.phone = str(b.phone, { required: true, name: label, max: 30 });
    c.phone_norm = normPhone(c.phone);
    if (c.phone_norm.length < 6 || c.phone_norm.length > 15) throw bad(`Enter a valid ${label.toLowerCase()} number (6–15 digits, country code allowed)`, { field: label });
  }
  return touched;
}

/** Age decides which contact details are required. */
function checkPersonRules(c) {
  if (c.age == null) throw bad('Age is required', { field: 'Age' });
  if (c.age < ADULT_AGE) {
    if (!c.parent_name) throw bad('Parent name is required for a student under 18', { field: 'Parent name' });
  } else {
    // An adult's own number is the main phone; there is no separate student phone.
    c.student_phone = null;
  }
}

/**
 * Keeps the candidate's Google Meet event in step with the pre-test (best effort, never blocks a save).
 * Creates a meeting once the time is confirmed, moves it when the time or name changes,
 * and removes it when the pre-test is cancelled or its time is cleared.
 * Returns { meet_error } or { meet_status: 'not_connected' } for the browser to show, or {}.
 */
async function syncMeet(db, before, c) {
  const wants = !!c.pretest_at && c.status !== 'Cancelled' && (c.time_confirmation === 'Confirmed' || !!c.meet_event_id);
  const s = await google.readSettings(db);
  if (!google.isConnected(s)) return wants && !c.meet_event_id ? { meet_status: 'not_connected' } : {};
  const save = (link, eventId) => db.run('UPDATE candidates SET meet_link = ?, meet_event_id = ? WHERE id = ?', [link, eventId, c.id]);
  try {
    if (c.meet_event_id && !wants) {
      await google.deleteMeeting(db, s, c.meet_event_id);
      await save(null, null);
    } else if (c.meet_event_id && before && (before.pretest_at !== c.pretest_at || before.student_name !== c.student_name)) {
      try { await google.moveMeeting(db, s, c, PRETEST_MINUTES); } catch (e) {
        if (e.status !== 404 && e.status !== 410) throw e;
        const m = await google.createMeeting(db, s, c, PRETEST_MINUTES); // removed in Google Calendar: make a new one
        await save(m.meet_link, m.meet_event_id);
      }
    } else if (!c.meet_event_id && wants) {
      const m = await google.createMeeting(db, s, c, PRETEST_MINUTES);
      await save(m.meet_link, m.meet_event_id);
    }
    return {};
  } catch (e) {
    console.error('Google Meet sync failed:', e.message);
    return { meet_error: `The pre-test was saved, but the Google Meet link could not be ${c.meet_event_id ? 'updated' : 'created'}: ${e.message}` };
  }
}

module.exports = (app, { db , access }) => {
  const { perm, requireAdmin: admin } = access;
  const byId = id => db.get(`${SELECT} WHERE c.id = ?`, [id]);

  // ---------- Pre-Test Queue ----------
  app.get('/api/candidates', perm('pretests'), async (req, res) => {
    const q = req.query;
    const where = [];
    const p = {};
    if (req.user.role === 'teacher') { where.push('c.pretest_teacher_id = @me'); p.me = req.user.teacher_id; }
    if (q.q) {
      const digits = normPhone(q.q);
      const byPhone = req.user.role !== 'teacher' && digits.length >= 3;
      where.push(`(c.student_name ILIKE @q OR c.parent_name ILIKE @q OR c.lead_id ILIKE @q OR c.location ILIKE @q
        ${byPhone ? 'OR c.phone_norm LIKE @qp' : ''})`);
      p.q = `%${String(q.q).trim()}%`;
      if (byPhone) p.qp = `%${digits}%`;
    }
    if (q.status) {
      const list = String(q.status).split(',').filter(s => STATUSES.includes(s));
      if (list.length) { where.push(`c.status IN (${list.map((_, i) => `@st${i}`).join(',')})`); list.forEach((s, i) => { p['st' + i] = s; }); }
    }
    if (q.teacher) {
      if (q.teacher === 'unassigned') where.push('c.pretest_teacher_id IS NULL');
      else { where.push('c.pretest_teacher_id = @tid'); p.tid = idParam(q.teacher); }
    }
    if (q.confirmation && CONFIRMATIONS.includes(q.confirmation)) { where.push('c.time_confirmation = @conf'); p.conf = q.confirmation; }
    if (q.date) {
      if (q.date === 'none') where.push('c.pretest_at IS NULL');
      else if (isValidDate(q.date)) { where.push('substr(c.pretest_at,1,10) = @date'); p.date = q.date; }
    }
    if (q.date_from && isValidDate(q.date_from)) { where.push('substr(c.pretest_at,1,10) >= @df'); p.df = q.date_from; }
    if (q.date_to && isValidDate(q.date_to)) { where.push('substr(c.pretest_at,1,10) <= @dt'); p.dt = q.date_to; }
    if (q.sales_rep && req.user.role !== 'teacher') { where.push('c.sales_rep_id = @rep'); p.rep = idParam(q.sales_rep); }
    if (q.onboarding && PROCESSES.includes(q.onboarding)) { where.push('c.onboarding = @ob'); p.ob = q.onboarding; }
    if (q.attention === '1') where.push(`c.onboarding IN ('demo','direct') AND c.arranged_at IS NULL AND s.id IS NULL AND c.status NOT IN ('Cancelled','Completed','Needs Review')`);
    if (q.result === 'none') where.push('pr.id IS NULL');
    if (q.followup === 'due') { where.push(`c.status = 'Follow-up' AND pr.admission_status = 'Follow-up' AND pr.followup_date <= @today`); p.today = today(); }
    if (q.review === 'pending') where.push('pr.id IS NOT NULL AND pr.reviewed_at IS NULL');
    if (q.result && ADMISSION.includes(q.result)) { where.push('pr.admission_status = @res'); p.res = q.result; }
    // Day the result was entered (IST); used by the dashboard's "Pre-tests by result" chart.
    if (q.result_from && isValidDate(q.result_from)) { where.push(`pr.id IS NOT NULL AND ${istDay('pr.submitted_at')} >= @rf`); p.rf = q.result_from; }
    if (q.result_to && isValidDate(q.result_to)) { where.push(`pr.id IS NOT NULL AND ${istDay('pr.submitted_at')} <= @rt`); p.rt = q.result_to; }
    // Alerts that are due go out now too (the scheduled function also runs every 15 minutes).
    if (req.user.role !== 'teacher') await onboarding.sendDueAlerts(db, { onAlert: app.locals.onboardingEmail }).catch(e => console.error('onboarding alerts', e.message));
    const sort = SORTS[q.sort] || SORTS.soonest;
    const sql = `${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${sort} LIMIT 1000`;
    let rows = (await db.all(sql, p)).map(withUrgency);
    if (q.attention === '1') rows = rows.filter(r => r.urgency);
    if (q.attention === '1') { const rank = { red: 0, amber: 1, green: 2 }; rows.sort((a, b) => rank[a.urgency?.level] - rank[b.urgency?.level] || String(a.urgency?.due_at || '9').localeCompare(String(b.urgency?.due_at || '9'))); }
    if (req.user.role === 'teacher') rows = rows.map(redactForTeacher);
    res.json(rows);
  });

  app.get('/api/candidates/:id', perm('pretests'), async (req, res) => {
    const c = await byId(idParam(req.params.id));
    if (!c || !canSee(req.user, c)) throw notFound('Candidate');
    const result = (await db.get(`SELECT pr.*, t.name AS teacher_name, u.name AS submitted_by_name, rv.name AS reviewed_by_name
      FROM pretest_results pr JOIN teachers t ON t.id = pr.teacher_id JOIN users u ON u.id = pr.submitted_by
      LEFT JOIN users rv ON rv.id = pr.reviewed_by WHERE pr.candidate_id = ?`, [c.id])) || null;
    const out = req.user.role === 'teacher' ? redactForTeacher(c) : withUrgency(c);
    res.json({ ...out, result, history: req.user.role === 'manager' ? await history(db, 'candidate', c.id) : undefined });
  });

  app.post('/api/candidates', perm('pretests'), async (req, res) => {
    const b = req.body;
    const key = str(b.idempotency_key, { max: 80, name: 'Request key' });
    const replay = async () => {
      const prior = key && (await db.get('SELECT id FROM candidates WHERE idempotency_key = ?', [key]));
      return prior ? { ...(await byId(prior.id)), replayed: true } : null;
    };
    const earlier = await replay();
    if (earlier) return res.status(200).json(earlier);

    const c = {
      first_name: null, last_name: null, gender: null, parent_name: null, parent_relationship: null, student_phone: null, age: null,
      location: str(b.location, { name: 'Location', max: 100 }),
      sales_rep_id: int(b.sales_rep_id, { min: 1, name: 'Assigned Sales Representative' }) || req.user.id,
      pretest_at: str(b.pretest_at, { name: 'Pre-test date/time', max: 16 }),
      time_confirmation: oneOf(b.time_confirmation || 'Not Confirmed', CONFIRMATIONS, { name: 'Time confirmation' }),
      pretest_teacher_id: null,
      notes: str(b.notes, { name: 'Notes', max: 2000 }),
      onboarding: 'demo', target_at: null, address: null, whatsapp_link: null,
      pref_days: null, pref_time: null, wanted_mode: null, family_tz: null, email: null,
    };
    readPerson(b, c, { creating: true });
    readOnboarding(b, c);
    if (c.onboarding !== 'demo') { c.pretest_at = null; c.time_confirmation = 'Not Confirmed'; }
    checkPersonRules(c);
    if (c.pretest_at && !isValidDateTime(c.pretest_at)) throw bad('Pre-test date/time is not valid', { field: 'Pre-test date/time' });
    if (c.time_confirmation === 'Confirmed' && !c.pretest_at) throw bad('A confirmed pre-test needs a date and time', { field: 'Date' });
    await validateSalesRep(db, c.sales_rep_id);
    if (b.pretest_teacher_id) {
      if (req.user.role !== 'manager') throw forbidden();
      c.pretest_teacher_id = int(b.pretest_teacher_id, { min: 1, name: 'Pre-test teacher' });
      await validateTeacher(db, c.pretest_teacher_id);
    }
    let status = b.status ? oneOf(b.status, ['Scheduled', 'Time Required', 'Follow-up'], { name: 'Status' }) : null;
    if (!status) status = c.pretest_at ? 'Scheduled' : 'Time Required';
    if (status === 'Scheduled' && !c.pretest_at) throw bad('A Scheduled pre-test needs a date and time', { field: 'Pre-test date/time' });
    c.status = processStatus({ ...c, status });
    // One step: a demo booked with a teacher at a time is arranged.
    c.arranged_at = c.onboarding === 'demo' && c.pretest_teacher_id && c.pretest_at ? new Date().toISOString() : null;
    c.arranged_by = c.arranged_at ? req.user.id : null;

    const leadId = str(b.lead_id, { name: 'Lead ID', max: 30 });
    if (leadId) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_\-/]*$/.test(leadId)) throw bad('Lead ID may contain letters, numbers, - _ / only', { field: 'Lead ID' });
      if (await db.get('SELECT 1 AS x FROM candidates WHERE lower(lead_id) = lower(?)', [leadId])) throw conflict(`Lead ID ${leadId} is already used`, { field: 'Lead ID' });
    }

    // Duplicate guard: same phone AND same student name (siblings may share a phone).
    if (!bool(b.confirm_duplicate)) {
      const dups = await findDuplicates(db, c.phone_norm, c.student_name);
      if (dups.length) {
        throw conflict(`A candidate named ${dups[0].student_name} with this phone already exists (${dups[0].lead_id}, ${dups[0].status}).`,
          { code: 'POSSIBLE_DUPLICATE', duplicates: dups });
      }
    }

    let id;
    try {
      id = await db.tx(async t => {
        c.lead_id = leadId || (await nextLeadId(t));
        const r = await t.get(`INSERT INTO candidates (lead_id, student_name, first_name, last_name, gender, parent_name,
          parent_relationship, phone, phone_norm, student_phone, location, age,
          sales_rep_id, pretest_at, time_confirmation, pretest_teacher_id, status, notes, idempotency_key, created_by,
          onboarding, target_at, address, whatsapp_link, pref_days, pref_time, wanted_mode, family_tz, email, arranged_at, arranged_by)
          VALUES (@lead_id, @student_name, @first_name, @last_name, @gender, @parent_name,
          @parent_relationship, @phone, @phone_norm, @student_phone, @location, @age, @sales_rep_id, @pretest_at,
          @time_confirmation, @pretest_teacher_id, @status, @notes, @key, @by, @onboarding, @target_at, @address, @whatsapp_link, @pref_days, @pref_time, @wanted_mode, @family_tz, @email, @arranged_at, @arranged_by) RETURNING id`, { ...c, key, by: req.user.id });
        await audit(t, req.user, 'candidate', r.id, 'created', null, c);
        // Started from a call lead ("Demo requested" / "Direct admission"): link the lead so its call history stays with the candidate.
        if (b.call_lead_id) {
          const lead = await t.get('SELECT id, assigned_rep_id, candidate_id FROM leads WHERE id = ? FOR UPDATE', [idParam(b.call_lead_id)]);
          if (!lead || (req.user.role !== 'manager' && lead.assigned_rep_id && lead.assigned_rep_id !== req.user.id)) throw notFound('Lead');
          if (lead.candidate_id) throw conflict('This lead already has a pre-test candidate');
          await t.run('UPDATE leads SET candidate_id = ?, updated_at = now_iso() WHERE id = ?', [r.id, lead.id]);
          await audit(t, req.user, 'lead', lead.id, 'candidate_added', null, { candidate_id: r.id, lead_id: c.lead_id });
        }
        return r.id;
      });
    } catch (e) {
      // A simultaneous identical submission won the race: return that record.
      if (isUniqueViolation(e)) { const again = await replay(); if (again) return res.status(200).json(again); }
      throw e;
    }
    const meet = await syncMeet(db, null, await db.get('SELECT * FROM candidates WHERE id = ?', [id]));
    res.status(201).json({ ...withUrgency(await byId(id)), ...meet });
  });

  app.patch('/api/candidates/:id', perm('pretests'), async (req, res) => {
    const before = await db.get('SELECT * FROM candidates WHERE id = ?', [idParam(req.params.id)]);
    if (!before) throw notFound('Candidate');
    const b = req.body;
    const isMgr = req.user.role === 'manager';
    const c = { ...before };
    if (readPerson(b, c, { creating: false })) checkPersonRules(c);
    if (b.location !== undefined) c.location = str(b.location, { name: 'Location', max: 100 });
    if (b.notes !== undefined) c.notes = str(b.notes, { name: 'Notes', max: 2000 });
    if (b.sales_rep_id !== undefined) {
      c.sales_rep_id = int(b.sales_rep_id, { min: 1, required: true, name: 'Assigned Sales Representative' });
      if (c.sales_rep_id !== before.sales_rep_id) await validateSalesRep(db, c.sales_rep_id);
    }
    if (b.pretest_at !== undefined) {
      c.pretest_at = str(b.pretest_at, { name: 'Pre-test date/time', max: 16 });
      if (c.pretest_at && !isValidDateTime(c.pretest_at)) throw bad('Pre-test date/time is not valid', { field: 'Pre-test date/time' });
    }
    if (b.time_confirmation !== undefined) c.time_confirmation = oneOf(b.time_confirmation, CONFIRMATIONS, { required: true, name: 'Time confirmation' });
    readOnboarding(b, c);
    if (c.onboarding !== before.onboarding) {
      if (await db.get('SELECT 1 AS x FROM pretest_results WHERE candidate_id = ?', [before.id])) throw bad('The demo result is already recorded; the process can no longer be changed');
      if (c.onboarding !== 'demo') { c.pretest_at = null; c.time_confirmation = 'Not Confirmed'; c.pretest_teacher_id = null; }
      c.arranged_at = null; c.arranged_by = null; c.alerted_at = null; c.reminded_at = null; // a new process starts again
    }
    if (c.onboarding === 'group' && c.target_at !== before.target_at) c.reminded_at = null;
    const hasResult = !!(await db.get('SELECT 1 AS x FROM pretest_results WHERE candidate_id = ?', [before.id]));
    if (b.pretest_teacher_id !== undefined) {
      if (!isMgr) throw forbidden();
      c.pretest_teacher_id = b.pretest_teacher_id === null || b.pretest_teacher_id === '' ? null : int(b.pretest_teacher_id, { min: 1, name: 'Pre-test teacher' });
      if (c.pretest_teacher_id !== before.pretest_teacher_id) {
        await validateTeacher(db, c.pretest_teacher_id);
        if (hasResult) throw bad('The assessment is already recorded; the pre-test teacher can no longer be changed');
      }
    }
    if (b.status !== undefined) {
      c.status = oneOf(b.status, isMgr ? STATUSES : SALES_STATUSES, { required: true, name: 'Status' });
      if (!isMgr && ['Completed', 'Needs Review'].includes(before.status) && c.status !== before.status)
        throw bad('Only a Manager can change the status of an assessed pre-test');
      if (c.status === 'Completed' && !hasResult) throw bad('Status can be Completed only after the assessment is recorded');
    }
    // One form for every process: "Cancelled (not joining)" is a tick; the rest of the status follows the process.
    if (b.cancelled !== undefined && b.status === undefined) {
      if (bool(b.cancelled)) c.status = 'Cancelled';
      else if (before.status === 'Cancelled') { c.status = 'Scheduled'; c.outcome = null; c.outcome_reason = null; c.outcome_note = null; }
    }
    if (c.onboarding === 'demo' && c.pretest_teacher_id && c.pretest_at && !c.arranged_at
      && (c.pretest_teacher_id !== before.pretest_teacher_id || c.pretest_at !== before.pretest_at)) {
      c.arranged_at = new Date().toISOString(); c.arranged_by = req.user.id; // booking the teacher is the "Arranged" step
    }
    if (b.status === undefined && c.onboarding === 'demo' && ['Scheduled', 'Time Required'].includes(c.status)) c.status = c.pretest_at ? 'Scheduled' : 'Time Required';
    const result = hasResult ? await db.get('SELECT admission_status FROM pretest_results WHERE candidate_id = ?', [before.id]) : null;
    c.status = processStatus(c, before, result);
    if (c.status === 'Scheduled' && !c.pretest_at) throw bad('A Scheduled pre-test needs a date and time', { field: 'Pre-test date/time' });

    if ((c.phone_norm !== before.phone_norm || normName(c.student_name) !== normName(before.student_name)) && !bool(b.confirm_duplicate)) {
      const d = await findDuplicates(db, c.phone_norm, c.student_name, before.id);
      if (d.length) throw conflict(`Another candidate (${d[0].lead_id}) has the same name and phone.`, { code: 'POSSIBLE_DUPLICATE', duplicates: d });
    }
    await db.tx(async t => {
      await t.run(`UPDATE candidates SET student_name=@student_name, first_name=@first_name, last_name=@last_name, gender=@gender,
        parent_name=@parent_name, parent_relationship=@parent_relationship, phone=@phone, phone_norm=@phone_norm,
        student_phone=@student_phone, location=@location, age=@age, sales_rep_id=@sales_rep_id, pretest_at=@pretest_at, time_confirmation=@time_confirmation,
        pretest_teacher_id=@pretest_teacher_id, status=@status, notes=@notes, onboarding=@onboarding, target_at=@target_at,
        address=@address, whatsapp_link=@whatsapp_link, arranged_at=@arranged_at, arranged_by=@arranged_by, alerted_at=@alerted_at,
        reminded_at=@reminded_at, pref_days=@pref_days, pref_time=@pref_time, wanted_mode=@wanted_mode, family_tz=@family_tz, email=@email,
        outcome=@outcome, outcome_reason=@outcome_reason, outcome_note=@outcome_note, updated_at=now_iso() WHERE id=@id`, c);
      await audit(t, req.user, 'candidate', before.id, 'updated', before, c, str(b.reason, { max: 500 }));
    });
    const meet = await syncMeet(db, before, c);
    res.json({ ...withUrgency(await byId(before.id)), ...meet });
  });

  // Delete a candidate (with a reason). Admin / Manager: any candidate without an admission.
  // Sales Team: their own candidates, before a demo result is recorded. After admission: Students → archive instead.
  app.delete('/api/candidates/:id', perm('pretests'), async (req, res) => {
    const c = await byId(idParam(req.params.id));
    if (!c || !canSee(req.user, c)) throw notFound('Candidate');
    const reason = str(req.body && req.body.reason, { required: true, max: 300, name: 'Reason' });
    if (Number(c.enrollment_count)) throw bad('This candidate has an admission. Archive the student in Students instead (fees and classes are kept).');
    const isMgr = ['admin', 'manager'].includes(req.user.access_role);
    if (!isMgr) {
      if (req.user.role !== 'sales' || c.sales_rep_id !== req.user.id) throw forbidden('Only the Manager can delete another rep\'s candidate');
      if (c.result_id) throw forbidden('The demo result is recorded. Ask the Manager to delete this candidate.');
    }
    const before = await db.get('SELECT * FROM candidates WHERE id = ?', [c.id]);
    const result = await db.get('SELECT * FROM pretest_results WHERE candidate_id = ?', [c.id]);
    await db.tx(async t => {
      const files = (await t.get('SELECT COUNT(*)::int AS n FROM pretest_files WHERE candidate_id = ?', [c.id])).n;
      await t.run('DELETE FROM pretest_files WHERE candidate_id = ?', [c.id]);
      await t.run('DELETE FROM pretest_results WHERE candidate_id = ?', [c.id]);
      await t.run('DELETE FROM students WHERE candidate_id = ?', [c.id]);
      await t.run('UPDATE leads SET candidate_id = NULL, updated_at = now_iso() WHERE candidate_id = ?', [c.id]);
      await t.run('DELETE FROM notifications WHERE link = ?', [`#/candidate/${c.id}`]);
      await t.run('DELETE FROM candidates WHERE id = ?', [c.id]);
      const { phone_norm, idempotency_key, ...kept } = before;
      await audit(t, req.user, 'candidate', c.id, 'deleted', { ...kept, result, files }, null, reason);
    });
    if (before.meet_event_id) {
      const s = await google.readSettings(db);
      if (google.isConnected(s)) await google.deleteMeeting(db, s, before.meet_event_id).catch(e => console.error('Meet delete failed:', e.message));
    }
    res.json({ ok: true, lead_id: c.lead_id });
  });

  // Admin only: delete an admitted test entry (or one admitted by mistake) with everything made for it.
  // Allowed only while no money has been received and no class has been completed; otherwise archive the student.
  async function wholeRecord(h, c) {
    const st = await h.get('SELECT id FROM students WHERE candidate_id = ?', [c.id]);
    const enr = st ? (await h.all('SELECT id, meet_event_id FROM enrollments WHERE student_id = ?', [st.id])) : [];
    const ids = enr.map(e => e.id);
    const n = async (sql) => (ids.length ? (await h.get(sql, [ids])).n : 0);
    return {
      student_id: st ? st.id : null, enrollment_ids: ids, meet_events: enr.map(e => e.meet_event_id).filter(Boolean),
      classes: await n('SELECT COUNT(*)::int AS n FROM classes WHERE enrollment_id = ANY(?::int[])'),
      completed: await n(`SELECT COUNT(*)::int AS n FROM classes WHERE enrollment_id = ANY(?::int[]) AND (status = 'Completed' OR counted = 1)`),
      payments: await n('SELECT COUNT(*)::int AS n FROM payments WHERE enrollment_id = ANY(?::int[])'),
      received: await n(`SELECT COALESCE(SUM(amount),0)::int AS n FROM payments WHERE enrollment_id = ANY(?::int[]) AND status = 'Paid'`),
    };
  }
  app.get('/api/candidates/:id/everything', admin, async (req, res) => {
    const c = await db.get('SELECT * FROM candidates WHERE id = ?', [idParam(req.params.id)]);
    if (!c) throw notFound('Candidate');
    const w = await wholeRecord(db, c);
    res.json({ ...w, meet_events: undefined, confirm_text: `DELETE ${String(c.student_name).trim().split(/\s+/)[0].toUpperCase()}`,
      allowed: !w.completed && !w.received });
  });
  app.delete('/api/candidates/:id/everything', admin, async (req, res) => {
    const before = await db.get('SELECT * FROM candidates WHERE id = ?', [idParam(req.params.id)]);
    if (!before) throw notFound('Candidate');
    const reason = str(req.body && req.body.reason, { required: true, max: 300, name: 'Reason' });
    const want = `DELETE ${String(before.student_name).trim().split(/\s+/)[0].toUpperCase()}`;
    if (String(req.body.confirm || '').trim().toUpperCase() !== want) throw bad(`Type ${want} to confirm`, { field: 'Confirm' });
    const w = await db.tx(async t => {
      await t.get('SELECT id FROM candidates WHERE id = ? FOR UPDATE', [before.id]);
      const w = await wholeRecord(t, before);
      if (w.completed) throw bad(`${w.completed} class${w.completed === 1 ? ' is' : 'es are'} completed. Archive the student in Students instead.`);
      if (w.received) throw bad('Money has been received for this student. Archive the student in Students instead.');
      const ids = w.enrollment_ids;
      if (ids.length) {
        await t.run('DELETE FROM feedback WHERE enrollment_id = ANY(?::int[])', [ids]);
        await t.run('DELETE FROM leave_choices WHERE enrollment_id = ANY(?::int[])', [ids]);
        await t.run('DELETE FROM payments WHERE enrollment_id = ANY(?::int[])', [ids]);
        await t.run('UPDATE classes SET makeup_of = NULL WHERE makeup_of IN (SELECT id FROM classes WHERE enrollment_id = ANY(?::int[]))', [ids]);
        await t.run('DELETE FROM classes WHERE enrollment_id = ANY(?::int[])', [ids]);
        await t.run('UPDATE enrollments SET renewal_of = NULL WHERE renewal_of = ANY(?::int[])', [ids]);
        await t.run('DELETE FROM enrollments WHERE id = ANY(?::int[])', [ids]);
      }
      if (w.student_id) await t.run('DELETE FROM notifications WHERE link LIKE ?', [`#/student/${w.student_id}%`]);
      await t.run('DELETE FROM pretest_files WHERE candidate_id = ?', [before.id]);
      await t.run('DELETE FROM pretest_results WHERE candidate_id = ?', [before.id]);
      await t.run('DELETE FROM students WHERE candidate_id = ?', [before.id]);
      await t.run('UPDATE leads SET candidate_id = NULL, updated_at = now_iso() WHERE candidate_id = ?', [before.id]);
      await t.run('DELETE FROM notifications WHERE link = ?', [`#/candidate/${before.id}`]);
      await t.run('DELETE FROM candidates WHERE id = ?', [before.id]);
      const { phone_norm, idempotency_key, ...kept } = before;
      await audit(t, req.user, 'candidate', before.id, 'deleted_everything', { ...kept, classes: w.classes, payments: w.payments, enrollments: ids.length }, null, reason);
      return w;
    });
    const s = await google.readSettings(db);
    if (google.isConnected(s)) {
      for (const ev of [before.meet_event_id, ...w.meet_events].filter(Boolean)) await google.deleteMeeting(db, s, ev).catch(e => console.error('Meet delete failed:', e.message));
    }
    res.json({ ok: true, lead_id: before.lead_id, classes: w.classes, payments: w.payments });
  });

  // Onboarding steps (PT-03). The Manager: Teacher contacted, Demo / First class arranged. The tele team too: WhatsApp group.
  const STEPS = { teacher_contacted: ['teacher_contacted_at', 'teacher_contacted_by', 'Teacher contacted'],
    arranged: ['arranged_at', 'arranged_by', 'Arranged'], whatsapp_group: ['whatsapp_group_at', 'whatsapp_group_by', 'WhatsApp group created'] };
  app.post('/api/candidates/:id/step', perm('pretests'), async (req, res) => {
    const step = oneOf(req.body.step, Object.keys(STEPS), { required: true, name: 'Step' });
    if (step !== 'whatsapp_group' && req.user.role !== 'manager') throw forbidden('Only the Manager records this step');
    const c = await db.get('SELECT * FROM candidates WHERE id = ?', [idParam(req.params.id)]);
    if (!c || !canSee(req.user, c)) throw notFound('Candidate');
    const [at, by, label] = STEPS[step]; const undo = bool(req.body.undo);
    if (!undo && c[at]) return res.json(withUrgency(await byId(c.id))); // already done (double click)
    if (step === 'arranged' && !undo && c.onboarding === 'demo' && !c.pretest_at) throw bad('Set the demo date and time first (Edit)');
    await db.tx(async t => {
      await t.run(`UPDATE candidates SET ${at} = ${undo ? 'NULL' : 'now_iso()'}, ${by} = ?, updated_at = now_iso() WHERE id = ?`, [undo ? null : req.user.id, c.id]);
      await audit(t, req.user, 'candidate', c.id, undo ? `undo_${step}` : step, { [at]: c[at] }, { [at]: undo ? null : 'now' }, undo ? `Undo: ${label}` : label);
    });
    res.json(withUrgency(await byId(c.id)));
  });

  // The family WhatsApp group: just its invite link. Saving a link also ticks "WhatsApp group created".
  app.put('/api/candidates/:id/whatsapp-link', perm('pretests'), async (req, res) => {
    const c = await db.get('SELECT * FROM candidates WHERE id = ?', [idParam(req.params.id)]);
    if (!c || !canSee(req.user, c)) throw notFound('Candidate');
    const link = str(req.body.link, { name: 'Group invite link', max: 300 });
    if (link && !/^https:\/\/\S+$/.test(link)) throw bad('The group invite link should start with https://', { field: 'Group invite link' });
    await db.tx(async t => {
      await t.run('UPDATE candidates SET whatsapp_link = ?, updated_at = now_iso() WHERE id = ?', [link || null, c.id]);
      if (link && !c.whatsapp_group_at) await t.run('UPDATE candidates SET whatsapp_group_at = now_iso(), whatsapp_group_by = ? WHERE id = ?', [req.user.id, c.id]);
      await audit(t, req.user, 'candidate', c.id, 'whatsapp_link', { whatsapp_link: c.whatsapp_link }, { whatsapp_link: link || null });
    });
    res.json(withUrgency(await byId(c.id)));
  });

  // What happened next (sales rep or Manager): a demo that didn't happen, a family not ready yet, after a group demo
  // webinar. Every "Call again on" makes one reminder for the sales rep on that date (see onboarding.callAgainDue).
  const OUTCOMES = ['call_again', 'park', 'not_interested', 'other', 'rebook', 'to_direct', 'to_demo', 'ready'];
  const PARK_DAYS = 30;
  app.post('/api/candidates/:id/outcome', perm('pretests'), async (req, res) => {
    if (req.user.role === 'teacher') throw forbidden();
    const before = await db.get('SELECT * FROM candidates WHERE id = ?', [idParam(req.params.id)]);
    if (!before) throw notFound('Candidate');
    const b = req.body;
    const kind = oneOf(b.kind, OUTCOMES, { required: true, name: 'What happened' });
    const enrolled = await db.get('SELECT 1 AS x FROM students s JOIN enrollments e ON e.student_id = s.id WHERE s.candidate_id = ? LIMIT 1', [before.id]);
    if (enrolled) throw bad('This student is already admitted');
    if (before.status === 'Cancelled') throw bad('This candidate is cancelled. Reopen it with Edit first.');
    const hasResult = !!(await db.get('SELECT 1 AS x FROM pretest_results WHERE candidate_id = ?', [before.id]));
    const date = str(b.date, { name: 'Date', max: 10 });
    const time = str(b.time, { name: 'Time', max: 5 });
    if (date && !isValidDate(date)) throw bad('The date is not valid', { field: 'Date' });
    if (time && !isValidTime(time)) throw bad('The time is not valid', { field: 'Time' });
    const reason = str(b.reason, { name: 'Reason', max: 120 });
    const note = str(b.note, { name: 'Note', max: 1000 });
    const c = { ...before, outcome: kind, outcome_reason: reason || null, outcome_note: note || null, call_again_at: null, call_reminded_at: null };
    const at = date ? (time ? `${date}T${time}` : date) : null;
    if (kind === 'call_again') {
      if (!date) throw bad('Choose the date to call again', { field: 'Call again on *' });
      c.call_again_at = at;
    } else if (kind === 'park') {
      c.call_again_at = addDays(today(), PARK_DAYS);
    } else if (kind === 'not_interested') {
      if (!reason) throw bad('Give a reason', { field: 'Reason *' });
      c.status = 'Cancelled';
    } else if (kind === 'other') {
      if (!note) throw bad('Write what happened', { field: 'What happened *' });
      c.call_again_at = at;
    } else if (kind === 'rebook') {
      if (before.onboarding !== 'demo' || hasResult) throw bad('Only a demo without a result can be booked again');
      if (!date || !time) throw bad('Choose the new demo date and time', { field: 'Demo date *' });
      Object.assign(c, { pretest_at: `${date}T${time}`, time_confirmation: 'Confirmed', status: 'Scheduled', outcome: 'rebooked', alerted_at: null });
    } else if (kind === 'to_direct') {
      if (hasResult) throw bad('The demo result is recorded: use Set up admission');
      if (!date) throw bad('Choose the first class date', { field: 'First class date *' });
      Object.assign(c, { onboarding: 'direct', target_at: date, pretest_at: null, time_confirmation: 'Not Confirmed', status: 'Direct Admission',
        arranged_at: null, arranged_by: null, alerted_at: null, reminded_at: null });
    } else if (kind === 'ready') {
      // "Not ready yet" in the demo result, and now the family wants to join: the result becomes Confirmed.
      const r = await db.get('SELECT admission_status FROM pretest_results WHERE candidate_id = ?', [before.id]);
      if (!r || r.admission_status !== 'Follow-up') throw bad('Only a family that was not ready yet can be marked ready');
      Object.assign(c, { status: 'Completed', outcome: null, outcome_reason: null });
    } else if (kind === 'to_demo') {
      if (before.onboarding === 'demo') throw bad('This is already a demo: use Book the demo again');
      if (time && !date) throw bad('Choose the demo date', { field: 'Demo date *' });
      Object.assign(c, { onboarding: 'demo', target_at: null, pretest_at: date && time ? `${date}T${time}` : null,
        time_confirmation: date && time ? 'Confirmed' : 'Not Confirmed', status: date && time ? 'Scheduled' : 'Time Required',
        arranged_at: null, arranged_by: null, alerted_at: null, reminded_at: null });
    }
    await db.tx(async t => {
      await t.run(`UPDATE candidates SET onboarding=@onboarding, target_at=@target_at, pretest_at=@pretest_at, time_confirmation=@time_confirmation,
        status=@status, arranged_at=@arranged_at, arranged_by=@arranged_by, alerted_at=@alerted_at, reminded_at=@reminded_at,
        call_again_at=@call_again_at, call_reminded_at=@call_reminded_at, outcome=@outcome, outcome_reason=@outcome_reason,
        outcome_note=@outcome_note, outcome_at=now_iso(), outcome_by=@by, updated_at=now_iso() WHERE id=@id`, { ...c, by: req.user.id });
      if (kind === 'ready') {
        await t.run(`UPDATE pretest_results SET admission_status = 'Confirmed', followup_date = NULL, followup_time = NULL, updated_at = now_iso() WHERE candidate_id = ?`, [before.id]);
        if (!(await t.get('SELECT 1 AS x FROM students WHERE candidate_id = ?', [before.id]))) await t.run('INSERT INTO students (candidate_id) VALUES (?)', [before.id]);
        const mgrs = (await t.all(`SELECT id FROM users WHERE active = 1 AND role IN ('manager','admin')`)).map(u => u.id);
        await notify(t, mgrs, { kind: 'pretest_result', title: `Ready for admission: ${before.student_name} (${before.lead_id})`,
          body: `The family has decided to join${note ? ' · ' + note : ''}`, link: `#/candidate/${before.id}` }, req.user.id);
      }
      const label = { ready: 'Family is ready to join', call_again: 'Call again', park: 'Parked for later', not_interested: 'Not interested', other: 'Other', rebook: 'Demo booked again',
        to_direct: 'Moved to Direct admission', to_demo: 'Moved to a 1:1 demo' }[kind];
      await audit(t, req.user, 'candidate', before.id, 'outcome', before, c, [label, reason, note].filter(Boolean).join(' · '));
      // The demo teacher hears about a new demo time.
      if (kind === 'rebook' && before.pretest_teacher_id) {
        const tu = await t.get('SELECT id FROM users WHERE teacher_id = ? AND active = 1', [before.pretest_teacher_id]);
        if (tu) {
          await notify(t, [tu.id], { kind: 'pretest_moved', title: `Demo moved: ${before.student_name}`,
            body: `New time ${fmtWhen(date, time)} IST (was ${before.pretest_at ? fmtWhen(before.pretest_at.slice(0, 10), before.pretest_at.slice(11, 16)) : 'not set'})`, link: `#/candidate/${before.id}` }, req.user.id);
        }
      }
    });
    const meet = await syncMeet(db, before, await db.get('SELECT * FROM candidates WHERE id = ?', [before.id]));
    res.json({ ...withUrgency(await byId(before.id)), ...meet });
  });

  // Create the Meet link on demand (older candidates, or after connecting Google / fixing an error).
  app.post('/api/candidates/:id/meet', perm('pretests'), async (req, res) => {
    const c = await db.get('SELECT * FROM candidates WHERE id = ?', [idParam(req.params.id)]);
    if (!c) throw notFound('Candidate');
    if (!c.pretest_at) throw bad('Set the pre-test date and time first');
    if (c.status === 'Cancelled') throw bad('This pre-test is cancelled');
    if (!google.isConnected(await google.readSettings(db))) throw bad('Google is not connected yet. The Manager can connect it in Settings.', { code: 'GOOGLE_NOT_CONNECTED' });
    const meet = await syncMeet(db, c, { ...c, time_confirmation: 'Confirmed' });
    if (meet.meet_error) throw bad(meet.meet_error);
    res.json(await byId(c.id));
  });

  // ---------- Test paper files ----------
  const canUpload = async (user, cand) => {
    if (user.role === 'manager') return true;
    if (user.role !== 'teacher' || cand.pretest_teacher_id !== user.teacher_id) return false;
    const r = await db.get('SELECT reviewed_at FROM pretest_results WHERE candidate_id = ?', [cand.id]);
    return !(r && r.reviewed_at);
  };
  const looksLike = (buf, mime) => {
    const h = buf.subarray(0, 12);
    if (mime === 'application/pdf') return h.subarray(0, 4).toString('latin1') === '%PDF';
    if (mime === 'image/jpeg') return h[0] === 0xFF && h[1] === 0xD8;
    if (mime === 'image/png') return h.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47]));
    if (mime === 'image/webp') return h.subarray(0, 4).toString('latin1') === 'RIFF' && h.subarray(8, 12).toString('latin1') === 'WEBP';
    return h.subarray(4, 8).toString('latin1') === 'ftyp'; // heic / heif
  };

  // ID proof: Manager only. Student photo: also the student's teaching teacher.
  const canSeeFile = async (user, c, f) => {
    if (f.kind === 'id_proof') return user.role === 'manager';
    // A post-test paper: the Manager, or a teacher of that course.
    if (f.kind === 'post_test') return user.role === 'manager' || (user.role === 'teacher' && !!(await db.get(`SELECT 1 AS x FROM post_tests p
      JOIN enrollments e ON e.id = p.enrollment_id WHERE p.id = ? AND (e.teacher_id = ? OR EXISTS (SELECT 1 FROM classes x WHERE x.enrollment_id = e.id AND x.teacher_id = ?))`,
    [f.post_test_id, user.teacher_id, user.teacher_id])));
    if (canSee(user, c)) return true;
    return f.kind === 'student_photo' && user.role === 'teacher' && !!(await db.get(`SELECT 1 AS x FROM enrollments e JOIN students s ON s.id = e.student_id
      WHERE s.candidate_id = ? AND e.teacher_id = ?`, [c.id, user.teacher_id]));
  };

  app.get('/api/candidates/:id/files', perm('pretests'), async (req, res) => {
    const c = await db.get('SELECT * FROM candidates WHERE id = ?', [idParam(req.params.id)]);
    if (!c || !canSee(req.user, c)) throw notFound('Candidate');
    const kind = oneOf(req.query.kind || 'test_paper', FILE_KINDS, { name: 'Kind' });
    if (kind === 'id_proof' && req.user.role !== 'manager') throw forbidden();
    res.json(await db.all(`SELECT f.id, f.kind, f.filename, f.mime, f.size_bytes, f.created_at, u.name AS uploaded_by_name
      FROM pretest_files f JOIN users u ON u.id = f.uploaded_by WHERE f.candidate_id = ? AND f.kind = ? ORDER BY f.id`, [c.id, kind]));
  });

  app.post('/api/candidates/:id/files', perm('results'), async (req, res) => {
    const c = await db.get('SELECT * FROM candidates WHERE id = ?', [idParam(req.params.id)]);
    if (!c || !canSee(req.user, c)) throw notFound('Candidate');
    const b = req.body;
    const kind = oneOf(b.kind || 'test_paper', FILE_KINDS, { name: 'Kind' });
    if (kind !== 'test_paper' && req.user.role !== 'manager') throw forbidden();
    if (kind === 'test_paper' && !(await canUpload(req.user, c))) throw bad('This result has been reviewed by the Manager and is now locked');
    if (kind !== 'test_paper' && !(await db.get('SELECT 1 AS x FROM students WHERE candidate_id = ?', [c.id]))) throw bad('Photos can be added once the student is Confirmed');
    const filename = str(b.filename, { required: true, name: 'File name', max: 150 }).replace(/[\\/\r\n"]/g, '_');
    const mime = oneOf(b.mime, FILE_TYPES, { required: true, name: 'File type' });
    const buf = Buffer.from(String(b.data || ''), 'base64');
    if (!buf.length) throw bad('The file is empty');
    if (buf.length > MAX_FILE_BYTES) throw bad(`${filename} is larger than 4 MB. Please upload a smaller file.`);
    if (!looksLike(buf, mime)) throw bad(`${filename} does not look like a valid ${mime === 'application/pdf' ? 'PDF' : 'image'}`);
    const id = await db.tx(async t => {
      await t.get('SELECT id FROM candidates WHERE id = ? FOR UPDATE', [c.id]);
      if (kind === 'test_paper') {
        const { n } = await t.get(`SELECT COUNT(*) n FROM pretest_files WHERE candidate_id = ? AND kind = 'test_paper'`, [c.id]);
        if (n >= MAX_FILES) throw bad(`At most ${MAX_FILES} files per pre-test. Remove one first.`);
      } else {
        if (mime === 'application/pdf' && kind === 'student_photo') throw bad('The student photo must be an image');
        await t.run('DELETE FROM pretest_files WHERE candidate_id = ? AND kind = ?', [c.id, kind]); // one photo / one ID proof: replace
      }
      const r = await t.get(`INSERT INTO pretest_files (candidate_id, kind, filename, mime, size_bytes, data, uploaded_by)
        VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`, [c.id, kind, filename, mime, buf.length, buf, req.user.id]);
      await audit(t, req.user, 'candidate', c.id, 'file_uploaded', null, { kind, file: filename, size: buf.length });
      return r.id;
    });
    res.status(201).json({ id, kind, filename, mime, size_bytes: buf.length });
  });

  app.get('/api/files/:id', perm(['pretests', 'students']), async (req, res) => {
    const f = await db.get('SELECT * FROM pretest_files WHERE id = ?', [idParam(req.params.id)]);
    const c = f && await db.get('SELECT * FROM candidates WHERE id = ?', [f.candidate_id]);
    if (!f || !c || !(await canSeeFile(req.user, c, f))) throw notFound('File');
    res.set({
      'Content-Type': f.mime,
      'Content-Disposition': `${req.query.download ? 'attachment' : 'inline'}; filename="${f.filename.replace(/[^\x20-\x7E]/g, '_')}"`,
      'Cache-Control': 'private, max-age=3600',
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    });
    res.send(f.data);
  });

  app.delete('/api/files/:id', perm('results'), async (req, res) => {
    const f = await db.get('SELECT id, candidate_id, filename, kind FROM pretest_files WHERE id = ?', [idParam(req.params.id)]);
    const c = f && await db.get('SELECT * FROM candidates WHERE id = ?', [f.candidate_id]);
    if (!f || !c || !(await canSeeFile(req.user, c, f))) throw notFound('File');
    if (f.kind !== 'test_paper' && req.user.role !== 'manager') throw forbidden();
    if (f.kind === 'test_paper' && !(await canUpload(req.user, c))) throw bad('This result has been reviewed by the Manager and is now locked');
    await db.tx(async t => {
      await t.run('DELETE FROM pretest_files WHERE id = ?', [f.id]);
      await audit(t, req.user, 'candidate', c.id, 'file_removed', { file: f.filename }, null);
    });
    res.json({ ok: true });
  });

  // ---------- Teacher clash check for a pre-test time (warning only, never blocks) ----------
  app.get('/api/pretest-clash', perm('pretests', { level: 'edit', manager: true }), async (req, res) => {
    const q = req.query;
    const teacherId = idParam(q.teacher);
    const at = String(q.at || '');
    if (!isValidDateTime(at)) throw bad('Choose a valid pre-test date and time');
    const teacher = await db.get('SELECT id, name, active FROM teachers WHERE id = ?', [teacherId]);
    if (!teacher) throw notFound('Teacher');
    const end = addMinutes(at, PRETEST_MINUTES);
    const date = at.slice(0, 10);
    const overlaps = (s, mins) => s < end && at < addMinutes(s, mins);
    const busy = [];
    const classes = await db.all(`SELECT cl.class_code, cl.scheduled_at, cl.duration_min, c.student_name
      FROM classes cl JOIN enrollments e ON e.id = cl.enrollment_id JOIN students s ON s.id = e.student_id
      JOIN candidates c ON c.id = s.candidate_id
      WHERE cl.teacher_id = ? AND substr(cl.scheduled_at,1,10) = ? AND cl.status NOT IN ('Cancelled','Rescheduled')`, [teacherId, date]);
    for (const r of classes) if (overlaps(r.scheduled_at, r.duration_min))
      busy.push({ kind: 'Class', code: r.class_code, student_name: r.student_name, start: r.scheduled_at, end: addMinutes(r.scheduled_at, r.duration_min) });
    const pretests = await db.all(`SELECT id, lead_id, student_name, pretest_at FROM candidates
      WHERE pretest_teacher_id = ? AND substr(pretest_at,1,10) = ? AND status <> 'Cancelled' AND id <> ?`,
    [teacherId, date, q.candidate ? idParam(q.candidate) : 0]);
    for (const r of pretests) if (overlaps(r.pretest_at, PRETEST_MINUTES))
      busy.push({ kind: 'Pre-test', code: r.lead_id, student_name: r.student_name, start: r.pretest_at, end: addMinutes(r.pretest_at, PRETEST_MINUTES) });
    const warnings = [];
    if (!teacher.active) warnings.push(`${teacher.name} is inactive`);
    const hours = await db.all('SELECT start_time, end_time FROM teacher_hours WHERE teacher_id = ? AND weekday = ?', [teacherId, weekdayOf(at)]);
    const st = at.slice(11); const et = end.slice(11);
    if (end.slice(0, 10) !== date || !hours.some(h => h.start_time <= st && et <= h.end_time)) warnings.push('outside working hours');
    busy.sort((a, b) => a.start.localeCompare(b.start));
    const notes = await require('../leave').bookingWarnings(db, teacherId, at, teacher.name); // holidays, leave
    res.json({ teacher: teacher.name, minutes: PRETEST_MINUTES, busy, warnings, notes });
  });

  // ---------- Pre-Test Result ----------
  app.put('/api/candidates/:id/result', perm('results'), async (req, res) => {
    const cand = await db.get('SELECT * FROM candidates WHERE id = ?', [idParam(req.params.id)]);
    if (!cand || !canSee(req.user, cand)) throw notFound('Candidate');
    if (!cand.pretest_teacher_id) throw bad('Assign a pre-test teacher before recording the assessment');
    if (cand.status === 'Cancelled') throw bad('This pre-test is cancelled. Change its status before recording a result.');
    const b = req.body;
    const r = {
      candidate_id: cand.id,
      teacher_id: cand.pretest_teacher_id,
      recommended_course: oneOf(b.recommended_course, COURSES, { required: true, name: 'Recommended course' }),
      assessment: str(b.assessment, { required: true, name: 'Assessment', max: 4000 }),
      admission_status: oneOf(b.admission_status, ADMISSION, { required: true, name: 'Admission status' }),
      objection: str(b.objection, { name: 'Objection', max: 2000 }),
      recommendation: str(b.recommendation, { name: 'Recommendation', max: 2000 }),
      notes: str(b.notes, { name: 'Notes', max: 4000 }),
      followup_date: null, followup_time: null, followup_channel: null, followup_note: null,
      ratings: null,
    };
    // Optional star ratings (the same skills as the post-test report card), to show progress later.
    if (b.ratings && typeof b.ratings === 'object') {
      const out = {};
      for (const k of ['speaking', 'listening', 'reading', 'writing', 'vocabulary']) {
        if (b.ratings[k] === undefined || b.ratings[k] === null || b.ratings[k] === '') continue;
        const n = Number(b.ratings[k]); if (!Number.isInteger(n) || n < 1 || n > 5) throw bad('Ratings are 1 to 5 stars');
        out[k] = n;
      }
      r.ratings = Object.keys(out).length ? JSON.stringify(out) : null;
    }
    if (r.admission_status === 'Follow-up') {
      r.followup_date = str(b.followup_date, { required: true, name: 'Follow-up date', max: 10 });
      if (!isValidDate(r.followup_date)) throw bad('Follow-up date is not valid', { field: 'Follow-up date' });
      r.followup_time = str(b.followup_time, { name: 'Follow-up time', max: 5 });
      if (r.followup_time && !isValidTime(r.followup_time)) throw bad('Follow-up time is not valid', { field: 'Follow-up time' });
      r.followup_channel = oneOf(b.followup_channel, CHANNELS, { name: 'Contact by' });
      r.followup_note = str(b.followup_note, { name: 'Follow-up note', max: 500 });
    }

    await db.tx(async t => {
      // Lock the candidate row so concurrent submissions are applied one after another.
      await t.get('SELECT id FROM candidates WHERE id = ? FOR UPDATE', [cand.id]);
      const prior = await t.get('SELECT * FROM pretest_results WHERE candidate_id = ?', [cand.id]);
      if (prior && prior.reviewed_at && req.user.role !== 'manager') throw bad('This result has been reviewed by the Manager and is now locked');
      const student = await t.get('SELECT * FROM students WHERE candidate_id = ?', [cand.id]);
      const enrolled = student ? (await t.get('SELECT COUNT(*) n FROM enrollments WHERE student_id = ?', [student.id])).n : 0;
      if (enrolled && r.admission_status !== 'Confirmed') throw bad('This student already has an enrollment; admission status must stay Confirmed');

      if (prior) {
        await t.run(`UPDATE pretest_results SET recommended_course=@recommended_course, assessment=@assessment,
          admission_status=@admission_status, objection=@objection, recommendation=@recommendation, notes=@notes, ratings=@ratings,
          followup_date=@followup_date, followup_time=@followup_time, followup_channel=@followup_channel, followup_note=@followup_note,
          updated_at=now_iso() WHERE id=@id`, { ...r, id: prior.id });
        await audit(t, req.user, 'pretest_result', prior.id, 'updated', prior, { ...prior, ...r });
      } else {
        const ins = await t.get(`INSERT INTO pretest_results (candidate_id, teacher_id, recommended_course, assessment,
          admission_status, objection, recommendation, notes, ratings, followup_date, followup_time, followup_channel, followup_note, submitted_by)
          VALUES (@candidate_id, @teacher_id, @recommended_course, @assessment, @admission_status, @objection, @recommendation, @notes, @ratings,
          @followup_date, @followup_time, @followup_channel, @followup_note, @by)
          RETURNING id`, { ...r, by: req.user.id });
        await audit(t, req.user, 'pretest_result', ins.id, 'submitted', null, r);
      }
      // Confirmed => create/link Student (no Enrollment). Not confirmed => unlink a student that has no enrollment.
      if (r.admission_status === 'Confirmed' && !student) {
        await t.run('INSERT INTO students (candidate_id) VALUES (?)', [cand.id]);
      } else if (r.admission_status !== 'Confirmed' && student && !enrolled) {
        await t.run('DELETE FROM students WHERE id = ?', [student.id]);
      }
      // "Not ready yet": the follow-up date is the same "Call again on" reminder as everywhere else.
      if (r.admission_status === 'Follow-up') {
        await t.run(`UPDATE candidates SET call_again_at = ?, call_reminded_at = NULL, outcome = 'call_again', outcome_reason = ?, outcome_note = ?,
          outcome_at = now_iso(), outcome_by = ? WHERE id = ?`, [r.followup_time ? `${r.followup_date}T${r.followup_time}` : r.followup_date,
          r.objection || 'Not ready yet', r.followup_note, req.user.id, cand.id]);
      } else if (cand.outcome === 'call_again' && cand.call_again_at) {
        await t.run(`UPDATE candidates SET call_again_at = NULL, call_reminded_at = NULL, outcome = NULL WHERE id = ?`, [cand.id]);
      }
      const newStatus = r.admission_status === 'Follow-up' ? 'Follow-up' : 'Completed';
      if (cand.status !== newStatus) {
        await t.run('UPDATE candidates SET status = ?, updated_at=now_iso() WHERE id = ?', [newStatus, cand.id]);
        await audit(t, req.user, 'candidate', cand.id, 'status_from_assessment', { status: cand.status }, { status: newStatus });
      }
      // Tell every Manager and this candidate's Sales rep.
      const teacher = await t.get('SELECT name FROM teachers WHERE id = ?', [cand.pretest_teacher_id]);
      const recipients = (await t.all(`SELECT id FROM users WHERE active = 1 AND (role IN ('manager','admin') OR id = ?)`, [cand.sales_rep_id])).map(u => u.id);
      const extra = r.admission_status === 'Follow-up'
        ? ` · follow up ${fmtWhen(r.followup_date, r.followup_time)}${r.followup_channel ? ' via ' + r.followup_channel : ''}`
        : r.admission_status === 'Confirmed' ? ' · ready for admission setup' : '';
      await notify(t, recipients, {
        kind: 'pretest_result',
        title: `${prior ? 'Updated pre-test result' : 'Pre-test result'}: ${cand.student_name} (${cand.lead_id})`,
        body: `${teacher ? teacher.name : 'Teacher'} · ${r.recommended_course} · ${r.admission_status}${extra}`,
        link: `#/candidate/${cand.id}`,
      }, req.user.id);
    });
    res.json(await db.get('SELECT * FROM pretest_results WHERE candidate_id = ?', [cand.id]));
  });

  app.post('/api/candidates/:id/result/review', perm('results', { manager: true }), async (req, res) => {
    const r = await db.get('SELECT * FROM pretest_results WHERE candidate_id = ?', [idParam(req.params.id)]);
    if (!r) throw notFound('Assessment');
    const reviewed = bool(req.body.reviewed ?? true);
    await db.run('UPDATE pretest_results SET reviewed_by = ?, reviewed_at = ? WHERE id = ?',
      [reviewed ? req.user.id : null, reviewed ? new Date().toISOString() : null, r.id]);
    await audit(db, req.user, 'pretest_result', r.id, reviewed ? 'reviewed' : 'review_cleared');
    res.json(await db.get('SELECT * FROM pretest_results WHERE id = ?', [r.id]));
  });
};

module.exports.COURSES = COURSES;
module.exports.PRETEST_MINUTES = PRETEST_MINUTES;
