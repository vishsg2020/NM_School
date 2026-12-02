'use strict';
// Which data a request works on. Demo time runs signed-in staff requests inside demoContext.run({ demo: true }, ...);
// everything else (public links, sign-in, users, background jobs) has no store and uses the real data.
// Practice links: a link made during Demo time (student page, rating, leave choice, monitor, receipt, family sign-in)
// carries a mark, and opening it runs on the practice copy ({ demo: true, practice: true }), even after the demo ends.
const { AsyncLocalStorage } = require('async_hooks');

const demoContext = new AsyncLocalStorage();
const inDemo = () => !!(demoContext.getStore() && demoContext.getStore().demo);
/** Outside services (Google, Razorpay, email, NM Office) are switched off in Demo time. */
function notInDemo(what) {
  if (inDemo()) { const e = new Error(`${what} is not available in Demo time (practice data).`); e.status = 409; e.code = 'DEMO_TIME'; throw e; }
}

// The mark: link tokens start with "p~" ("~" is never in a real token); family sign-in codes start with "0" (never in
// a real code, whose letters leave out 0, O, 1 and I).
const PRACTICE = 'p~';
/** A new link token: marked as a practice link when made during Demo time. */
const linkToken = t => (inDemo() ? PRACTICE + t : t);
const familyCode = c => (inDemo() ? '0' + c.slice(1) : c);
const isPracticeToken = t => typeof t === 'string' && t.startsWith(PRACTICE);
const isPracticeCode = c => typeof c === 'string' && /^0/.test(c.toUpperCase().replace(/[^A-Z0-9]/g, ''));

module.exports = { demoContext, inDemo, notInDemo, linkToken, familyCode, isPracticeToken, isPracticeCode, PRACTICE };
