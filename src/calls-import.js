'use strict';
// Imports the tele team's "Sales Management" Google Sheet (.xlsx) into Calls: the Leads tab becomes leads and the
// Activity History tab becomes their call history. Used by `npm run import:calls` and by the Manager's one-time
// import on Calls → Summary & targets.
// Safe to run again: leads already in (same Lead ID) and calls already in (same Activity ID) are skipped.
// Rows are written in a few batched statements so it finishes quickly against a remote database.
const crypto = require('crypto');
const ExcelJS = require('exceljs');
const { hashPassword } = require('./auth');
const { normPhone } = require('./util');

const GENDERS = ['Male', 'Female', 'Prefer not to say'];
const ACTIONS = ['Called', 'No Action'];
const blank = v => v === null || v === undefined || String(v).trim() === '' || /^nil$/i.test(String(v).trim());
const text = v => (blank(v) ? null : String(v).trim().replace(/\s+/g, ' '));
// The sheet's Name column sometimes holds placeholders like 1, 2 or NIL.
const nameOf = v => (blank(v) || /^\d+(\.0)?$/.test(String(v).trim()) ? null : text(v));
const phoneOf = v => (blank(v) ? null : typeof v === 'number' ? String(Math.round(v)) : String(v).trim());
/** Sheet times are India time without a zone; Excel stores them as if UTC. Returns a UTC ISO string. */
function istToUtc(v) {
  if (blank(v)) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  if (isNaN(d)) return null;
  return new Date(d.getTime() - 330 * 60000).toISOString();
}
function readSheet(ws) {
  let headerRow = null;
  ws.eachRow((row, n) => { if (!headerRow && /^(Lead ID|Activity ID)$/.test(String(row.getCell(1).value || '').trim())) headerRow = n; });
  if (!headerRow) return [];
  const heads = ws.getRow(headerRow).values.map(h => (h == null ? '' : String(h).trim()));
  const out = [];
  ws.eachRow((row, n) => {
    if (n <= headerRow) return;
    const o = {};
    heads.forEach((h, i) => { if (h) { let v = row.getCell(i).value; if (v && typeof v === 'object' && !(v instanceof Date)) v = v.result ?? v.text ?? null; o[h] = v; } });
    if (!blank(o['Lead ID']) || !blank(o['Activity ID'])) out.push(o);
  });
  return out;
}

class NotASheet extends Error {}

/**
 * Reads the workbook and writes leads and calls in one transaction. With { dry: true } everything is rolled back
 * and only the counts are returned. Returns { leads_in_sheet, leads_new, leads_skipped, calls_in_sheet, calls_new,
 * calls_skipped, calls_from_lead_row, calls_without_lead, reps_created }.
 */
async function importCallsWorkbook(db, source, { dry = false } = {}) {
  const wb = new ExcelJS.Workbook();
  try {
    if (Buffer.isBuffer(source)) await wb.xlsx.load(source); else await wb.xlsx.readFile(source);
  } catch { throw new NotASheet('This is not an Excel (.xlsx) file. In Google Sheets use File → Download → Microsoft Excel.'); }
  const leadsWs = wb.getWorksheet('Leads'); const histWs = wb.getWorksheet('Activity History');
  if (!leadsWs || !histWs) throw new NotASheet('The file needs the "Leads" and "Activity History" tabs of the Sales Management sheet.');
  const leads = readSheet(leadsWs).filter(r => /^NM-/.test(String(r['Lead ID'])));
  const hist = readSheet(histWs).filter(r => /^ACT-/.test(String(r['Activity ID'])));
  const stats = { leads_in_sheet: leads.length, calls_in_sheet: hist.length, leads_new: 0, leads_skipped: 0, calls_new: 0, calls_skipped: 0,
    calls_from_lead_row: 0, calls_without_lead: 0, reps_created: [] };

  const run = async t => {
    // Reps by name (case-insensitive) among Sales Team and Manager logins; missing ones become inactive Sales users.
    const users = await t.all(`SELECT id, name FROM users WHERE role IN ('sales','manager','admin')`);
    const repIds = new Map(users.map(u => [u.name.trim().toLowerCase(), u.id]));
    const names = new Set([...leads.map(r => text(r['Assigned Rep'])), ...hist.map(h => text(h['Assigned Rep']))].filter(Boolean));
    for (const n of names) {
      if (repIds.has(n.toLowerCase())) continue;
      const email = `${n.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '') || 'rep'}.imported@nallamalayalam.local`;
      const same = await t.get('SELECT id FROM users WHERE lower(email) = lower(?)', [email]);
      const r = same || await t.get(`INSERT INTO users (name, email, password_hash, role, active) VALUES (?, ?, ?, 'sales', 0) RETURNING id`,
        [n, email, hashPassword(crypto.randomBytes(24).toString('hex'))]);
      repIds.set(n.toLowerCase(), r.id); if (!same) stats.reps_created.push(n);
    }
    const repOf = v => { const n = text(v); return n ? repIds.get(n.toLowerCase()) ?? null : null; };

    // Leads (one batched insert)
    const existing = new Map((await t.all('SELECT id, lead_code FROM leads')).map(l => [l.lead_code, l.id]));
    const cols = { code: [], phone: [], pn: [], name: [], loc: [], gender: [], age: [], cat: [], rep: [], at: [] };
    const seenCodes = new Set();
    for (const r of leads) {
      const code = String(r['Lead ID']).trim();
      if (existing.has(code) || seenCodes.has(code)) { stats.leads_skipped++; continue; }
      seenCodes.add(code);
      const phone = phoneOf(r['Phone Number']); const age = Number(r.Age); const gender = text(r.Gender);
      cols.code.push(code); cols.phone.push(phone); cols.pn.push(phone ? normPhone(phone) : null); cols.name.push(nameOf(r.Name));
      cols.loc.push(text(r.Location)); cols.gender.push(GENDERS.includes(gender) ? gender : gender === 'Other' ? 'Prefer not to say' : null);
      cols.age.push(Number.isInteger(age) && age >= 1 && age <= 120 ? age : null); cols.cat.push(text(r.Category) || 'Other');
      cols.rep.push(repOf(r['Assigned Rep'])); cols.at.push(istToUtc(r['Created Date/Time']) || new Date().toISOString());
    }
    if (cols.code.length) {
      const rows = await t.all(`INSERT INTO leads (lead_code, phone, phone_norm, name, location, gender, age, category, assigned_rep_id, source, created_at, updated_at)
        SELECT x.code, x.phone, x.pn, x.name, x.loc, x.gender, x.age, x.cat, x.rep, 'import', x.at, x.at
        FROM unnest(@code::text[], @phone::text[], @pn::text[], @name::text[], @loc::text[], @gender::text[], @age::int[], @cat::text[], @rep::int[], @at::text[])
          AS x(code, phone, pn, name, loc, gender, age, cat, rep, at)
        RETURNING id, lead_code`, cols);
      for (const r of rows) existing.set(r.lead_code, r.id);
      stats.leads_new = rows.length;
    }

    // Calls (one batched insert), plus one call for a lead whose latest response has no history row.
    const seen = new Set((await t.all('SELECT ext_id FROM lead_calls WHERE ext_id IS NOT NULL')).map(c => c.ext_id));
    const c = { lead: [], at: [], action: [], response: [], notes: [], rep: [], ext: [] };
    const leadsWithCalls = new Set();
    for (const h of hist) {
      const ext = String(h['Activity ID']).trim(); const code = text(h['Lead ID']);
      if (code) leadsWithCalls.add(code);
      if (seen.has(ext)) { stats.calls_skipped++; continue; }
      const lid = existing.get(code);
      if (!lid) { stats.calls_without_lead++; continue; }
      const action = text(h.Action);
      c.lead.push(lid); c.at.push(istToUtc(h['Date/Time']) || new Date().toISOString()); c.action.push(ACTIONS.includes(action) ? action : 'Called');
      c.response.push(text(h.Response)); c.notes.push(text(h.Notes)); c.rep.push(repOf(h['Assigned Rep'])); c.ext.push(ext);
      seen.add(ext); stats.calls_new++;
    }
    for (const r of leads) {
      const code = String(r['Lead ID']).trim(); const ext = `LEAD-${code}`;
      if (leadsWithCalls.has(code) || blank(r['Latest Response']) || seen.has(ext) || !existing.has(code)) continue;
      const action = text(r['Latest Action']);
      c.lead.push(existing.get(code)); c.at.push(istToUtc(r['Last Called Date/Time']) || istToUtc(r['Created Date/Time']) || new Date().toISOString());
      c.action.push(ACTIONS.includes(action) ? action : 'Called'); c.response.push(text(r['Latest Response'])); c.notes.push(null);
      c.rep.push(repOf(r['Assigned Rep'])); c.ext.push(ext);
      seen.add(ext); stats.calls_from_lead_row++;
    }
    if (c.lead.length) {
      await t.run(`INSERT INTO lead_calls (lead_id, called_at, action, response, notes, rep_id, source, ext_id)
        SELECT x.lead, x.at, x.action, x.response, x.notes, x.rep, 'import', x.ext
        FROM unnest(@lead::int[], @at::text[], @action::text[], @response::text[], @notes::text[], @rep::int[], @ext::text[])
          AS x(lead, at, action, response, notes, rep, ext)`, c);
    }
    if (dry) throw Object.assign(new Error('dry run'), { dryRun: true });
  };
  try { await db.tx(run); } catch (e) { if (!e.dryRun) throw e; }
  return stats;
}

module.exports = { importCallsWorkbook, NotASheet };
