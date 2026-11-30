'use strict';
// Today filters: every card has a group; each person gets the groups their role can have cards in, with counts.
const h = require('./harness');
const { assert, M, S, T1, ctx } = h;
const test = h.sharedTest(() => {}, () => {});

test('Today filters: groups per role, counts match the cards, every card in one group', async () => {
  const d = (await M.get('/api/today')).data;
  assert.deepEqual(d.groups.map(g => g.key), ['classes', 'setup', 'calls', 'demos', 'fees', 'students', 'leave']);
  assert.equal(d.groups.find(g => g.key === 'setup').label, 'Admissions & setup');
  for (const i of d.items) assert.ok(d.groups.some(g => g.key === i.group), `${i.label} → ${i.group}`);
  for (const g of d.groups) assert.equal(g.count, d.items.filter(i => i.group === g.key).length, g.key);
  const label = l => d.items.filter(i => i.label === l).map(i => i.group);
  for (const g of label('Admission to set up')) assert.equal(g, 'setup');
  for (const g of label('Fee overdue').concat(label('Fee due'))) assert.equal(g, 'fees');
  for (const g of label('At risk')) assert.equal(g, 'students');
  assert.ok(d.items.length > 0, 'the shared test data has cards today');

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
