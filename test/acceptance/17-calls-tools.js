'use strict';
// Tele team tools: quick date buttons in Log a call; best time to call (Summary & targets); WhatsApp to many families.
const h = require('./harness');
const { assert, ctx } = h;
const test = h.sharedTest(() => {}, () => {});

test('Log a call: Tomorrow / In 3 days / In a week fill the call-back date (IST), the time stays optional', async () => {
  const js = await (await fetch(ctx.base + '/js/pages/calls.js')).text();
  for (const [n, l] of [[1, 'Tomorrow'], [3, 'In 3 days'], [7, 'In a week']]) assert.ok(js.includes(`[${n}, '${l}']`), l);
  assert.match(js, /addDays\(todayLocal\(\), Number\(b\.dataset\.days\)\)/, 'counted from today in IST');
  const core = await (await fetch(ctx.base + '/js/core.js')).text();
  assert.match(core, /timeZone: 'Asia\/Kolkata'/, 'todayLocal is the IST day');
});
