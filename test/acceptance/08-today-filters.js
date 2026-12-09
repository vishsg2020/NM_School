'use strict';
// Today filters: every card has a group; each person gets the groups their role can have cards in, with counts.
const h = require('./harness');
const { assert, M, S, T1, ctx } = h;
const test = h.sharedTest(() => {}, () => {});

test('Today filters: groups per role, counts match the cards, every card in one group', async () => {
  const d = (await M.get('/api/today')).data;
  assert.deepEqual(d.groups.map(g => g.key), ['classes', 'setup', 'calls', 'demos', 'fees', 'students', 'wellwishers', 'leave']);
  assert.equal(d.groups.find(g => g.key === 'setup').label, 'Admissions');
  for (const i of d.items) assert.ok(d.groups.some(g => g.key === i.group), `${i.label} → ${i.group}`);
  for (const g of d.groups) assert.equal(g.count, d.items.filter(i => i.group === g.key).length, g.key);
  const label = l => d.items.filter(i => i.label === l).map(i => i.group);
  for (const g of label('Admission to set up')) assert.equal(g, 'setup');
  for (const g of label('Fee overdue').concat(label('Fee due'))) assert.equal(g, 'fees');
  for (const g of label('At risk')) assert.equal(g, 'students');
  assert.ok(d.items.length > 0, 'the shared test data has cards today');
  // Only important items: no registration or study-material cards (they're counted in a line instead).
  assert.ok(!d.items.some(i => /^Registration|Study material/.test(i.label)), 'not on Today');
  assert.ok(d.also && typeof d.also.unregistered === 'number' && typeof d.also.material === 'number', JSON.stringify(d.also));
  assert.equal((await M.get('/api/students?status=unregistered')).status, 200);
  // Classes from earlier days: one card per teacher (2+ classes) that opens Past classes to update.
  const earlier = d.items.filter(i => i.kind === 'class' && i.bucket === 'overdue');
  const perTeacher = new Map(); for (const i of earlier) perTeacher.set(i.title + i.sub, (perTeacher.get(i.title + i.sub) || 0) + 1);
  for (const i of earlier.filter(x => x.action.type === 'past')) { assert.match(i.label, /^Classes to update · \d+$/); assert.ok(i.count >= 2); assert.equal(i.action.label, `Update all ${i.count}`); }
  const singles = earlier.filter(x => x.action.type === 'class');
  assert.equal(new Set(singles.map(x => x.sub)).size, singles.length, 'one single card per teacher at most');

  const s = (await S.get('/api/today')).data;
  assert.deepEqual(s.groups.map(g => g.key), ['calls', 'demos'], 'Sales: calls and demos only');
  const t = (await T1.get('/api/today')).data;
  assert.ok(t.groups.some(g => g.key === 'classes') && !t.groups.some(g => ['fees', 'setup', 'calls', 'leave'].includes(g.key)), JSON.stringify(t.groups));
});

test('Student journey page: served with the app, linked from every Dashboard, counted in Feature use', async () => {
  const js = await fetch(ctx.base + '/js/pages/journey.js');
  assert.equal(js.status, 200);
  const src = await js.text();
  for (const t of ["A student's journey", 'Arrange demo', 'Registration', 'direct-admission']) assert.ok(src.includes(t), t);
  assert.ok(!/style="/.test(src), 'no inline styles (the Content-Security-Policy blocks them)');
  const dash = await (await fetch(ctx.base + '/js/pages/dashboard.js')).text();
  assert.ok(dash.includes('#/journey'));
  assert.equal(require('../../src/feature-use').FEATURES.journey[0], 'Student journey');
});
