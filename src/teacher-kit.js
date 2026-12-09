'use strict';
// Teacher settings kept together: the minimum gap between a teacher's classes, whether teachers see the Teacher kit,
// and the onboarding checklist for a new teacher (Teachers → Teacher kit).
const { str, int, bad } = require('./util');

const KEY = 'teacher_kit';
const GROUPS = ['Paperwork', 'Teacher kit', 'Ready to teach'];
// Automatic steps tick themselves from the teacher's record; they can't be removed or renamed.
const AUTO = [
  { id: 'registered', group: 'Paperwork', label: 'Registration form filled', auto: true },
  { id: 'id_proof', group: 'Paperwork', label: 'ID proof received', auto: true },
  { id: 'setup_check', group: 'Ready to teach', label: 'Setup check passed', auto: true },
];
const DEFAULT_STEPS = [
  { id: 'agreement', group: 'Paperwork', label: 'Engagement agreement signed' },
  { id: 'rule_book', group: 'Paperwork', label: 'Teacher Rule Book and Survival Kit shared' },
  { id: 'background', group: 'Teacher kit', label: 'Meet background set up with the Academy logo' },
  { id: 'whiteboard', group: 'Teacher kit', label: 'Whiteboard shown (four-line paper)' },
  { id: 'aids', group: 'Teacher kit', label: 'Learning aids for their levels shared' },
  { id: 'books', group: 'Teacher kit', label: 'Syllabus and books for their levels sent' },
  { id: 'trial', group: 'Ready to teach', label: 'Trial class watched by the Manager' },
];
const DEFAULTS = { class_gap_min: 10, kit_for_teachers: true, steps: DEFAULT_STEPS };

async function settings(db) {
  const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [KEY]);
  let v = {}; try { v = r && r.value ? JSON.parse(r.value) : {}; } catch { v = {}; }
  const out = { ...DEFAULTS, ...v };
  if (!Array.isArray(out.steps)) out.steps = DEFAULT_STEPS;
  return out;
}
/** Every step in order: the automatic ones first in their group, then the Academy's own. */
function allSteps(s) {
  return GROUPS.flatMap(g => [...AUTO.filter(a => a.group === g), ...s.steps.filter(x => x.group === g)]);
}
const slug = t => String(t).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'step';

/** Only the fields sent are changed (the gap, the kit switch, or the list of steps). */
function readSettings(b, before) {
  const out = { ...before };
  if (b.class_gap_min !== undefined) out.class_gap_min = int(b.class_gap_min, { min: 0, max: 60, name: 'Gap between classes (minutes)' });
  if (b.kit_for_teachers !== undefined) out.kit_for_teachers = b.kit_for_teachers === true || b.kit_for_teachers === 'true' || b.kit_for_teachers === 'on';
  if (b.steps !== undefined) {
    if (!Array.isArray(b.steps) || b.steps.length > 30) throw bad('Up to 30 steps');
    const seen = new Set(AUTO.map(a => a.id));
    out.steps = b.steps.map(x => {
      const label = str(x && x.label, { required: true, max: 120, name: 'Step' });
      const group = GROUPS.includes(x.group) ? x.group : GROUPS[0];
      let id = x.id && /^[a-z0-9_]{1,40}$/.test(x.id) ? x.id : slug(label);
      while (seen.has(id)) id = `${id}_2`.slice(0, 40);
      seen.add(id);
      return { id, group, label };
    });
  }
  return out;
}

module.exports = { KEY, GROUPS, AUTO, DEFAULT_STEPS, settings, allSteps, readSettings };
