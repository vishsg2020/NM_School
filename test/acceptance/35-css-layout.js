'use strict';
// .stack is the column that holds the cards on the student and candidate pages. A chart style once reused the name with a
// fixed 20px height and hidden overflow, which cut every card off below its title. Keep .stack a plain layout column.
const fs = require('fs');
const path = require('path');
const h = require('./harness');
const { assert } = h;
const test = h.sharedTest(() => {}, () => {});

test('the page column class .stack is never given a fixed height or hidden overflow', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../public/styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, sel]) => sel.split(',').some(s => /(^|\s)\.stack(?![\w-])\s*$/.test(s.trim())));
  for (const [, sel, body] of rules) {
    assert.doesNotMatch(body, /(^|;|\s)(height|max-height)\s*:/, `${sel.trim()} sets a height`);
    assert.doesNotMatch(body, /overflow\s*:\s*hidden/, `${sel.trim()} hides overflow`);
  }
  const dash = fs.readFileSync(path.join(__dirname, '../../public/js/pages/dashboard.js'), 'utf8');
  assert.doesNotMatch(dash, /class="stack"/, 'the dashboard must not reuse the page column class');
});
