'use strict';
// Tele team call tracking (from the Sales Management sheet): leads, every call logged against a lead,
// queues worked out from each lead's latest call, a monthly summary and rep targets.
// Visibility: the Manager sees every lead; a Sales Team member sees leads assigned to them and unassigned ones.
const { audit } = require('../audit');
const { isUniqueViolation } = require('../db');
const {
  bad, notFound, forbidden, conflict, str, int, oneOf, idParam, isValidDate, isValidTime, normPhone, today, thisMonth, istDay, bool,
} = require('../util');

// Options from the sheet's Config tab. The four responses with special handling are always kept.
const DEFAULT_OPTIONS = {
  categories: ['NM', 'KVS', 'Online Course', 'Other'],
  responses: ['Connected', 'Not Available', 'Call Later', 'Interested', 'Interested – Price Issue', 'Sent More Info', 'Not Interested',
    'Demo requested', 'Direct admission', 'Group demo suggested'],
};
// PT-03: "Demo requested" and "Direct admission" open Add candidate; "Group demo suggested" needs an inform-by date.
const SPECIAL = ['Not Available', 'Call Later', 'Demo requested', 'Direct admission', 'Group demo suggested', 'Not Interested'];
const TO_CANDIDATE = { 'Demo requested': 'demo', 'Direct admission': 'direct' };
const DEFAULT_CATEGORY = 'Online Course'; // the category is no longer asked: every lead is the online course
const INTERESTED = ['Interested', 'Interested – Price Issue', 'Sent More Info'];
const ACTIONS = ['Called', 'No Action'];
const GENDERS = ['Male', 'Female', 'Prefer not to say']; // the same list as candidates
const TABS = ['later', 'reconnect', 'interested', 'pretest', 'all'];

async function callOptions(db) {
  const r = await db.get(`SELECT value FROM app_settings WHERE key = 'call_options'`);
  let saved = {}; try { saved = r && r.value ? JSON.parse(r.value) : {}; } catch { saved = {}; }
  const categories = Array.isArray(saved.categories) && saved.categories.length ? saved.categories : DEFAULT_OPTIONS.categories;
  const responses = (Array.isArray(saved.responses) && saved.responses.length ? saved.responses : DEFAULT_OPTIONS.responses)
    .map(r => (r === 'Pre Test Booked' ? 'Demo requested' : r)).filter((r, i, a) => a.indexOf(r) === i);
  if (!categories.includes(DEFAULT_CATEGORY)) categories.push(DEFAULT_CATEGORY);
  for (const s of SPECIAL) if (!responses.includes(s)) responses.push(s);
  return { categories, responses, actions: ACTIONS, genders: GENDERS, special: SPECIAL, to_candidate: TO_CANDIDATE, interested: INTERESTED, not_positive: ['Not Available', 'Not Interested'] };
}

// Derived per lead: latest call, number of calls and status (Closed Won when the linked student is admitted).
const LEAD_SELECT = `
  SELECT l.*, u.name AS rep_name, lc.response AS last_response, lc.action AS last_action, lc.called_at AS last_called_at,
         lc.notes AS last_notes, lc.callback_at, lc.source AS last_source,
         (SELECT COUNT(*) FROM lead_calls x WHERE x.lead_id = l.id) AS calls,
         CASE WHEN EXISTS (SELECT 1 FROM students s JOIN enrollments e ON e.student_id = s.id WHERE s.candidate_id = l.candidate_id) THEN 'Closed Won'
              WHEN lc.response = 'Not Interested' THEN 'Closed Lost' ELSE 'Open' END AS status,
         cd.lead_id AS candidate_code, cd.status AS candidate_status, cd.student_name AS candidate_name
  FROM leads l
  LEFT JOIN users u ON u.id = l.assigned_rep_id
  LEFT JOIN candidates cd ON cd.id = l.candidate_id
  LEFT JOIN LATERAL (SELECT response, action, called_at, notes, callback_at, source FROM lead_calls WHERE lead_id = l.id
                     ORDER BY called_at DESC, id DESC LIMIT 1) lc ON true`;
const WRAP = sql => `SELECT * FROM (${sql}) v`;
const OPEN = `v.status = 'Open'`;
const TAB_WHERE = {
  later: `${OPEN} AND v.last_response IN ('Call Later', 'Group demo suggested')`,
  reconnect: `${OPEN} AND v.last_response = 'Not Available'`,
  interested: `${OPEN} AND v.last_response IN ('Interested', 'Interested – Price Issue', 'Sent More Info')`,
  pretest: `(v.last_response IN ('Demo requested', 'Direct admission', 'Group demo suggested') OR v.candidate_id IS NOT NULL)`,
  all: 'TRUE',
};
const TAB_ORDER = {
  later: `COALESCE(v.callback_at, '0000') ASC, v.last_called_at ASC`,
  reconnect: 'v.last_called_at ASC',
  interested: `COALESCE(v.callback_at, '9999') ASC, v.last_called_at DESC`, // by follow-up date
  pretest: 'v.last_called_at DESC NULLS LAST, v.id DESC',
  all: 'COALESCE(v.last_called_at, v.created_at) DESC, v.id DESC',
};
const phoneTail = p => { const d = normPhone(p); return d.length >= 6 ? d.slice(-10) : ''; };
const monthOf = m => { if (!m) return thisMonth(); if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw bad('Month is not valid'); return m; };
const prevMonth = m => { let [y, mm] = m.split('-').map(Number); mm -= 1; if (!mm) { mm = 12; y -= 1; } return `${y}-${String(mm).padStart(2, '0')}`; };

module.exports = (app, { db , access }) => {
  const { perm, requireAdmin: admin } = access;
  const isMgr = u => u.role === 'manager';
  const visible = (u, l) => isMgr(u) || !l.assigned_rep_id || l.assigned_rep_id === u.id;
  const visSql = u => (isMgr(u) ? 'TRUE' : '(v.assigned_rep_id = @me OR v.assigned_rep_id IS NULL)');
  const leadById = id => db.get(`${WRAP(LEAD_SELECT)} WHERE v.id = ?`, [id]);
  async function validRep(id) {
    const u = await db.get(`SELECT id FROM users WHERE id = ? AND role IN ('sales','manager','admin')`, [id]);
    if (!u) throw bad('Choose a Sales Team member or the Manager', { field: 'Assigned rep' });
  }

  app.get('/api/call-options', perm('calls'), async (_req, res) => res.json(await callOptions(db)));
  app.put('/api/settings/call-options', admin, async (req, res) => {
    const list = (v, name) => {
      const items = [...new Set(String(v ?? '').split('\n').map(x => x.trim()).filter(Boolean))];
      if (!items.length) throw bad(`${name}: add at least one`, { field: name });
      if (items.some(x => x.length > 60)) throw bad(`${name}: keep each option under 60 characters`, { field: name });
      return items.slice(0, 40);
    };
    const value = { categories: list(req.body.categories, 'Categories'), responses: list(req.body.responses, 'Responses') };
    await db.run(`INSERT INTO app_settings (key, value, updated_by) VALUES ('call_options', ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [JSON.stringify(value), req.user.id]);
    res.json(await callOptions(db));
  });

  // ---------- Lists ----------
  app.get('/api/leads', perm('calls'), async (req, res) => {
    const q = req.query; const tab = TABS.includes(q.tab) ? q.tab : 'later';
    const p = { me: req.user.id, t: today() };
    const where = [visSql(req.user)];
    if (q.q) {
      const d = normPhone(q.q);
      where.push(`(v.name ILIKE @q OR v.lead_code ILIKE @q OR v.location ILIKE @q${d.length >= 3 ? ' OR v.phone_norm LIKE @qp' : ''})`);
      p.q = `%${String(q.q).trim()}%`; if (d.length >= 3) p.qp = `%${d}%`;
    }
    if (q.category) { where.push('v.category = @cat'); p.cat = q.category; }
    if (q.response) { where.push('v.last_response = @resp'); p.resp = q.response; }
    if (q.status && ['Open', 'Closed Won', 'Closed Lost'].includes(q.status)) { where.push('v.status = @st'); p.st = q.status; }
    if (q.rep && isMgr(req.user)) {
      if (q.rep === 'none') where.push('v.assigned_rep_id IS NULL');
      else { where.push('v.assigned_rep_id = @rep'); p.rep = idParam(q.rep); }
    }
    if (q.from && isValidDate(q.from)) { where.push(`${istDay('v.last_called_at')} >= @from`); p.from = q.from; }
    if (q.to && isValidDate(q.to)) { where.push(`${istDay('v.last_called_at')} <= @to`); p.to = q.to; }
    if (q.created_month && /^\d{4}-\d{2}$/.test(q.created_month)) { where.push(`substr(${istDay('v.created_at')},1,7) = @cm`); p.cm = q.created_month; }
    if (q.hot === '1') where.push('v.hot = 1');
    if (q.due === '1') where.push(`(v.callback_at IS NULL OR substr(v.callback_at,1,10) <= @t)`);
    const rows = await db.all(`${WRAP(LEAD_SELECT)} WHERE ${TAB_WHERE[tab]} AND ${where.join(' AND ')} ORDER BY v.hot DESC, ${TAB_ORDER[tab]} LIMIT 1000`, p);
    // Tab badges: what needs a call (visibility only, no other filters).
    const counts = await db.get(`SELECT
        COUNT(*) FILTER (WHERE ${TAB_WHERE.later} AND (v.callback_at IS NULL OR substr(v.callback_at,1,10) <= @t)) AS later_due,
        COUNT(*) FILTER (WHERE ${TAB_WHERE.later}) AS later,
        COUNT(*) FILTER (WHERE ${TAB_WHERE.reconnect}) AS reconnect,
        COUNT(*) FILTER (WHERE ${TAB_WHERE.interested}) AS interested
      FROM (${LEAD_SELECT}) v WHERE ${visSql(req.user)}`, p);
    res.json({ tab, today: p.t, rows, counts });
  });

  // Is this number known? Used by "Log a call" as the phone is typed.
  app.get('/api/leads/lookup', perm('calls'), async (req, res) => {
    const tail = phoneTail(req.query.phone);
    if (!tail) return res.json({ lead: null });
    const l = await db.get(`${WRAP(LEAD_SELECT)} WHERE right(v.phone_norm, 10) = @tail ORDER BY v.id DESC LIMIT 1`, { tail });
    if (!l) return res.json({ lead: null });
    if (!visible(req.user, l)) return res.json({ lead: null, other_rep: l.rep_name });
    res.json({ lead: l });
  });

  app.get('/api/leads/:id', perm('calls'), async (req, res) => {
    const l = await leadById(idParam(req.params.id));
    if (!l || !visible(req.user, l)) throw notFound('Lead');
    const calls = await db.all(`SELECT c.*, u.name AS rep_name FROM lead_calls c LEFT JOIN users u ON u.id = c.rep_id
      WHERE c.lead_id = ? ORDER BY c.called_at DESC, c.id DESC`, [l.id]);
    const student = l.candidate_id ? await db.get('SELECT id FROM students WHERE candidate_id = ?', [l.candidate_id]) : null;
    res.json({ ...l, calls, student_id: student ? student.id : null });
  });

  // ---------- Log a call (creates the lead for a new number) ----------
  app.post('/api/calls', perm('calls'), async (req, res) => {
    const b = req.body; const opts = await callOptions(db);
    const key = str(b.idempotency_key, { max: 80, name: 'Request key' });
    if (key) {
      const prior = await db.get('SELECT lead_id FROM lead_calls WHERE idempotency_key = ?', [key]);
      if (prior) return res.status(200).json({ ...(await leadById(prior.lead_id)), replayed: true });
    }
    const call = {
      action: oneOf(b.action || 'Called', ACTIONS, { name: 'Call status' }),
      response: oneOf(b.response, opts.responses, { required: true, name: 'Response' }),
      notes: str(b.notes, { name: 'Notes', max: 2000 }),
      callback_at: null,
    };
    if (call.response === 'Call Later' || call.response === 'Group demo suggested') {
      const label = call.response === 'Call Later' ? 'Call back on' : 'Inform family by';
      const d = str(b.callback_date, { required: true, name: label, max: 10 });
      if (!isValidDate(d)) throw bad(`${label}: the date is not valid`, { field: label });
      const tm = str(b.callback_time, { name: 'Time', max: 5 });
      if (tm && !isValidTime(tm)) throw bad('Call-back time is not valid', { field: 'Time (IST)' });
      call.callback_at = tm ? `${d}T${tm}` : d;
    } else if (INTERESTED.includes(call.response)) {
      // Interested: the follow-up call date (time optional). Shown on Today on that day.
      const d = str(b.callback_date, { required: true, name: 'Follow-up call on', max: 10 });
      if (!isValidDate(d)) throw bad('Follow-up call on: the date is not valid', { field: 'Follow-up call on' });
      const tm = str(b.callback_time, { name: 'Time', max: 5 });
      if (tm && !isValidTime(tm)) throw bad('Follow-up time is not valid', { field: 'Time (IST)' });
      call.callback_at = tm ? `${d}T${tm}` : d;
    }
    // Hot lead: set or cleared on each positive call; "Not Interested" clears it; "Not Available" leaves it as it was.
    const hot = call.response === 'Not Interested' ? 0 : call.response === 'Not Available' ? null : (bool(b.hot) ? 1 : 0);
    const details = {};
    if (b.name !== undefined) details.name = str(b.name, { name: "Child's name", max: 100 });
    if (b.parent_name !== undefined) details.parent_name = str(b.parent_name, { name: "Parent's name", max: 100 });
    if (b.location !== undefined) details.location = str(b.location, { name: 'Location', max: 100 });
    if (b.gender !== undefined) details.gender = oneOf(b.gender || null, GENDERS, { name: 'Gender' });
    if (b.age !== undefined && b.age !== '' && b.age !== null) details.age = int(b.age, { min: 1, max: 120, name: 'Age' });
    if (b.category !== undefined && b.category !== '') details.category = oneOf(b.category, opts.categories, { name: 'Category' });

    let lead;
    if (b.lead_id) {
      lead = await db.get('SELECT * FROM leads WHERE id = ?', [idParam(b.lead_id)]);
      if (!lead || !visible(req.user, lead)) throw notFound('Lead');
    } else {
      const phone = str(b.phone, { required: true, name: 'Phone number', max: 30 });
      const tail = phoneTail(phone);
      if (!tail) throw bad('Enter a valid phone number', { field: 'Phone number' });
      lead = await db.get('SELECT * FROM leads WHERE right(phone_norm, 10) = ? ORDER BY id DESC LIMIT 1', [tail]);
      if (lead && !visible(req.user, lead)) {
        const rep = await db.get('SELECT name FROM users WHERE id = ?', [lead.assigned_rep_id]);
        throw conflict(`This number is already a lead of ${rep ? rep.name : 'another rep'}. Ask the Manager to reassign it.`, { field: 'Phone number' });
      }
      if (!lead) {
        if (!details.category) details.category = DEFAULT_CATEGORY;
        let rep = isMgr(req.user) ? (b.assigned_rep_id ? int(b.assigned_rep_id, { min: 1, name: 'Assigned rep' }) : null) : req.user.id;
        if (rep) await validRep(rep);
        lead = { phone, phone_norm: normPhone(phone), assigned_rep_id: rep, ...details, isNew: true };
      }
    }
    let leadId;
    try {
      leadId = await db.tx(async t => {
        let id = lead.id;
        if (lead.isNew) {
          const r = await t.get(`INSERT INTO leads (phone, phone_norm, name, parent_name, location, gender, age, category, assigned_rep_id, created_by)
            VALUES (@phone, @phone_norm, @name, @parent_name, @location, @gender, @age, @category, @assigned_rep_id, @by) RETURNING id`,
          { name: null, parent_name: null, location: null, gender: null, age: null, ...lead, by: req.user.id });
          id = r.id;
          await audit(t, req.user, 'lead', id, 'created', null, { phone: lead.phone, ...details, assigned_rep_id: lead.assigned_rep_id });
        } else {
          const changes = Object.fromEntries(Object.entries(details).filter(([k, v]) => v !== null && v !== undefined && v !== lead[k]));
          // A Sales Team member who calls an unassigned lead takes it.
          if (!lead.assigned_rep_id && !isMgr(req.user)) changes.assigned_rep_id = req.user.id;
          if (Object.keys(changes).length) {
            await t.run(`UPDATE leads SET ${Object.keys(changes).map(k => `${k} = @${k}`).join(', ')}, updated_at = now_iso() WHERE id = @id`, { ...changes, id });
            await audit(t, req.user, 'lead', id, 'updated', Object.fromEntries(Object.keys(changes).map(k => [k, lead[k]])), changes);
          }
        }
        if (hot !== null) {
          const was = lead.isNew ? 0 : (lead.hot || 0);
          if (hot !== was) {
            await t.run(`UPDATE leads SET hot = ?, hot_at = ? WHERE id = ?`, [hot, hot ? new Date().toISOString() : null, id]);
            await audit(t, req.user, 'lead', id, hot ? 'marked_hot' : 'unmarked_hot', { hot: was }, { hot });
          }
        }
        await t.run(`INSERT INTO lead_calls (lead_id, action, response, notes, callback_at, rep_id, idempotency_key)
          VALUES (@lead, @action, @response, @notes, @callback_at, @rep, @key)`, { ...call, lead: id, rep: req.user.id, key });
        return id;
      });
    } catch (e) {
      if (isUniqueViolation(e) && key) {
        const prior = await db.get('SELECT lead_id FROM lead_calls WHERE idempotency_key = ?', [key]);
        if (prior) return res.status(200).json({ ...(await leadById(prior.lead_id)), replayed: true });
      }
      throw e;
    }
    res.status(201).json(await leadById(leadId));
  });

  app.patch('/api/leads/:id', perm('calls'), async (req, res) => {
    const before = await db.get('SELECT * FROM leads WHERE id = ?', [idParam(req.params.id)]);
    if (!before || !visible(req.user, before)) throw notFound('Lead');
    const b = req.body; const opts = await callOptions(db); const l = { ...before };
    if (b.name !== undefined) l.name = str(b.name, { name: "Child's name", max: 100 });
    if (b.parent_name !== undefined) l.parent_name = str(b.parent_name, { name: "Parent's name", max: 100 });
    if (b.location !== undefined) l.location = str(b.location, { name: 'Location', max: 100 });
    if (b.gender !== undefined) l.gender = oneOf(b.gender || null, GENDERS, { name: 'Gender' });
    if (b.age !== undefined) l.age = b.age === '' || b.age === null ? null : int(b.age, { min: 1, max: 120, name: 'Age' });
    if (b.category !== undefined) l.category = oneOf(b.category, opts.categories, { required: true, name: 'Category' });
    if (b.phone !== undefined) {
      l.phone = str(b.phone, { required: true, name: 'Phone number', max: 30 }); l.phone_norm = normPhone(l.phone);
      if (!phoneTail(l.phone)) throw bad('Enter a valid phone number', { field: 'Phone number' });
    }
    if (b.assigned_rep_id !== undefined) {
      if (!isMgr(req.user)) throw forbidden();
      l.assigned_rep_id = b.assigned_rep_id ? int(b.assigned_rep_id, { min: 1, name: 'Assigned rep' }) : null;
      if (l.assigned_rep_id) await validRep(l.assigned_rep_id);
    }
    await db.tx(async t => {
      await t.run(`UPDATE leads SET name=@name, parent_name=@parent_name, location=@location, gender=@gender, age=@age, category=@category, phone=@phone,
        phone_norm=@phone_norm, assigned_rep_id=@assigned_rep_id, updated_at=now_iso() WHERE id=@id`, l);
      await audit(t, req.user, 'lead', l.id, before.assigned_rep_id !== l.assigned_rep_id ? 'reassigned' : 'updated', before, l, str(b.reason, { max: 500 }));
    });
    res.json(await leadById(l.id));
  });

  // ---------- Monthly summary and rep targets ----------
  // Admissions use the existing attribution (first enrollments by Assigned Sales Representative, renewals excluded),
  // so they equal the Reports and dashboard figures. Conversion = admissions ÷ new leads assigned to the rep that month.
  async function repRows(month, onlyUser) {
    const p = { m: month, t: today(), only: onlyUser || null };
    const rows = await db.all(`SELECT u.id, u.name, u.role, u.active,
        (SELECT COUNT(*) FROM leads l WHERE l.assigned_rep_id = u.id AND substr(${istDay('l.created_at')},1,7) = @m) AS new_leads,
        (SELECT COUNT(*) FROM lead_calls c WHERE c.rep_id = u.id AND substr(${istDay('c.called_at')},1,7) = @m) AS calls,
        (SELECT COUNT(*) FROM lead_calls c WHERE c.rep_id = u.id AND c.response IN ('Demo requested', 'Direct admission') AND substr(${istDay('c.called_at')},1,7) = @m) AS pretests_booked,
        (SELECT COUNT(*) FROM enrollments e WHERE e.sales_rep_id = u.id AND e.renewal_of IS NULL AND substr(e.admission_date,1,7) = @m) AS admissions,
        (SELECT COALESCE(SUM(p.amount),0) FROM payments p JOIN enrollments e ON e.id = p.enrollment_id WHERE e.sales_rep_id = u.id AND p.status = 'Paid' AND substr(p.date,1,7) = @m) AS fees_collected,
        (SELECT COUNT(*) FROM (${LEAD_SELECT}) v WHERE v.assigned_rep_id = u.id AND ${TAB_WHERE.later}
           AND (v.callback_at IS NULL OR substr(v.callback_at,1,10) <= @t)) AS call_later_due,
        (SELECT COUNT(*) FROM (${LEAD_SELECT}) v WHERE v.assigned_rep_id = u.id AND ${TAB_WHERE.reconnect}) AS reconnect,
        rt.target_count, rt.min_conversion, rt.fee_target, rt.notes AS target_notes
      FROM users u LEFT JOIN rep_targets rt ON rt.user_id = u.id AND rt.month = @m
      WHERE u.role IN ('sales','manager','admin') AND (@only::int IS NULL OR u.id = @only)
      ORDER BY u.role DESC, u.name`, p);
    return rows.map(r => {
      const conversion = r.new_leads ? Math.round((r.admissions / r.new_leads) * 1000) / 10 : null;
      let target_status = null;
      if (r.target_count != null) {
        const countOk = r.admissions >= r.target_count;
        // No new leads that month: conversion is n.a., so only the count is checked.
        const convOk = r.min_conversion == null || conversion == null || conversion >= Number(r.min_conversion);
        target_status = countOk && convOk ? 'On track' : !countOk && !convOk ? 'Needs attention' : !countOk ? 'Behind on count' : 'Low conversion';
      }
      const fee_pct = r.fee_target ? Math.round((r.fees_collected / r.fee_target) * 100) : null;
      return { ...r, min_conversion: r.min_conversion == null ? null : Number(r.min_conversion), conversion, target_status, fee_pct };
    }).filter(r => onlyUser || r.active || r.new_leads || r.calls || r.admissions || r.fees_collected || r.target_count != null);
  }

  app.get('/api/calls/summary', perm('calls'), async (req, res) => {
    const month = monthOf(req.query.month);
    const reps = await repRows(month, isMgr(req.user) ? null : req.user.id);
    if (!isMgr(req.user)) return res.json({ month, reps });
    const p = { m: month };
    const totals = await db.get(`SELECT
        (SELECT COUNT(*) FROM leads l WHERE substr(${istDay('l.created_at')},1,7) = @m) AS new_leads,
        (SELECT COUNT(*) FROM lead_calls c WHERE substr(${istDay('c.called_at')},1,7) = @m) AS calls,
        (SELECT COUNT(DISTINCT c.rep_id) FROM lead_calls c WHERE substr(${istDay('c.called_at')},1,7) = @m) AS callers,
        (SELECT COUNT(*) FROM lead_calls c WHERE c.response IN ('Demo requested', 'Direct admission') AND substr(${istDay('c.called_at')},1,7) = @m) AS pretests_booked,
        (SELECT COUNT(*) FROM enrollments e WHERE e.renewal_of IS NULL AND substr(e.admission_date,1,7) = @m) AS admissions`, p);
    totals.conversion = totals.new_leads ? Math.round((totals.admissions / totals.new_leads) * 1000) / 10 : null;
    const byCategory = await db.all(`SELECT l.category AS label, COUNT(*) AS n FROM leads l WHERE substr(${istDay('l.created_at')},1,7) = @m GROUP BY 1 ORDER BY n DESC`, p);
    const byResponse = await db.all(`SELECT c.response AS label, COUNT(*) AS n FROM lead_calls c WHERE substr(${istDay('c.called_at')},1,7) = @m GROUP BY 1 ORDER BY n DESC`, p);
    res.json({ month, totals, byCategory, byResponse, reps });
  });

  // ---------- Best time to call (Manager and Admin): share answered by weekday and hour ----------
  app.get('/api/calls/best-times', perm('calls'), async (req, res) => {
    if (!['manager', 'admin'].includes(req.user.access_role)) throw forbidden('Only the Manager and Admin see this');
    const { bestTimes, MIN_CALLS } = require('../best-time');
    const total = (await db.get(`SELECT COUNT(*)::int AS n FROM lead_calls WHERE action = 'Called' AND response IS NOT NULL`)).n;
    const PERIODS = { '1m': 30, '3m': 91, '6m': 182, '12m': 365, all: null };
    const period = Object.prototype.hasOwnProperty.call(PERIODS, req.query.period) ? req.query.period : '3m';
    const view = ['ist', 'family', 'country'].includes(req.query.view) ? req.query.view : 'ist';
    const country = view === 'country' ? String(req.query.country || '').replace(/\D/g, '').slice(0, 4) || null : null;
    const rep = Number(req.query.rep) || null;
    if (total < MIN_CALLS) return res.json({ enough: false, total, need: MIN_CALLS, period, view, country, rep });
    const since = PERIODS[period] ? new Date(Date.now() - PERIODS[period] * 864e5).toISOString() : '0000';
    const rows = await db.all(`SELECT c.called_at, c.response, l.phone, ca.family_tz FROM lead_calls c JOIN leads l ON l.id = c.lead_id
      LEFT JOIN candidates ca ON ca.id = l.candidate_id
      WHERE c.action = 'Called' AND c.response IS NOT NULL AND c.called_at >= @since ${rep ? 'AND c.rep_id = @rep' : ''}`, { since, rep });
    res.json({ enough: true, total, need: MIN_CALLS, period, rep, ...bestTimes(rows, { view, country }) });
  });

  // ---------- One-time import of the old Sales Management sheet (Manager) ----------
  app.get('/api/calls/import', perm('calls', { level: 'edit', manager: true }), async (_req, res) => {
    const r = await db.get(`SELECT value FROM app_settings WHERE key = 'calls_import_last'`);
    let last = null; try { last = r && r.value ? JSON.parse(r.value) : null; } catch { last = null; }
    res.json({ last });
  });
  app.post('/api/calls/import', perm('calls', { manager: true }), async (req, res) => {
    const { importCallsWorkbook, NotASheet } = require('../calls-import');
    const data = String(req.body.data || '');
    if (!data) throw bad('Choose the sheet file (.xlsx)', { field: 'Sheet file (.xlsx)' });
    const buf = Buffer.from(data, 'base64');
    if (buf.length > 4 * 1024 * 1024) throw bad('The file is larger than 4 MB');
    if (buf.subarray(0, 2).toString() !== 'PK') throw bad('This is not an Excel (.xlsx) file. In Google Sheets use File → Download → Microsoft Excel.', { field: 'Sheet file (.xlsx)' });
    const dry = req.body.dry === true || req.body.dry === 'true';
    let stats;
    try { stats = await importCallsWorkbook(db, buf, { dry }); }
    catch (e) { if (e instanceof NotASheet) throw bad(e.message, { field: 'Sheet file (.xlsx)' }); throw e; }
    if (!dry) {
      const last = { at: new Date().toISOString(), by: req.user.name, filename: str(req.body.filename, { max: 200 }) || null,
        leads_new: stats.leads_new, calls_new: stats.calls_new + stats.calls_from_lead_row, reps_created: stats.reps_created };
      await db.tx(async t => {
        await t.run(`INSERT INTO app_settings (key, value, updated_by) VALUES ('calls_import_last', ?, ?)
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [JSON.stringify(last), req.user.id]);
        await audit(t, req.user, 'calls_import', null, 'sheet_imported', null, { ...stats, filename: last.filename });
      });
    }
    res.json({ dry, stats });
  });

  app.put('/api/targets', perm('calls', { manager: true }), async (req, res) => {
    const b = req.body; const month = monthOf(b.month);
    const userId = int(b.user_id, { min: 1, required: true, name: 'Sales rep' }); await validRep(userId);
    const target = int(b.target_count, { min: 0, max: 100000, required: true, name: 'Admissions target' });
    const minConv = b.min_conversion === '' || b.min_conversion === null || b.min_conversion === undefined ? null : Number(b.min_conversion);
    if (minConv !== null && (!Number.isFinite(minConv) || minConv < 0 || minConv > 100)) throw bad('Minimum conversion must be 0–100%', { field: 'Minimum conversion (%)' });
    const notes = str(b.notes, { name: 'Notes', max: 500 });
    const feeTarget = b.fee_target === '' || b.fee_target === null || b.fee_target === undefined ? null : int(b.fee_target, { min: 0, max: 100_000_000, name: 'Fees collected target (₹)' });
    await db.tx(async t => {
      const before = await t.get('SELECT * FROM rep_targets WHERE month = ? AND user_id = ?', [month, userId]);
      await t.run(`INSERT INTO rep_targets (month, user_id, target_count, min_conversion, fee_target, notes, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (month, user_id) DO UPDATE SET target_count = EXCLUDED.target_count, min_conversion = EXCLUDED.min_conversion,
        fee_target = EXCLUDED.fee_target, notes = EXCLUDED.notes, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [month, userId, target, minConv, feeTarget, notes, req.user.id]);
      await audit(t, req.user, 'rep_target', userId, before ? 'target_changed' : 'target_set', before, { month, target_count: target, min_conversion: minConv, fee_target: feeTarget, notes });
    });
    res.json({ month, reps: await repRows(month) });
  });

  app.post('/api/targets/copy', perm('calls', { manager: true }), async (req, res) => {
    const month = monthOf(req.body.month); const from = prevMonth(month);
    const r = await db.run(`INSERT INTO rep_targets (month, user_id, target_count, min_conversion, fee_target, notes, updated_by)
      SELECT @m, user_id, target_count, min_conversion, fee_target, notes, @by FROM rep_targets WHERE month = @from
      ON CONFLICT (month, user_id) DO NOTHING`, { m: month, from, by: req.user.id });
    res.json({ month, copied: r.rowCount, from, reps: await repRows(month) });
  });
};

module.exports.callOptions = callOptions;
module.exports.DEFAULT_OPTIONS = DEFAULT_OPTIONS;
