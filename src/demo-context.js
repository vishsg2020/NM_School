'use strict';
// Which data a request works on. Demo time runs signed-in staff requests inside demoContext.run({ demo: true }, ...);
// everything else (public links, sign-in, users, background jobs) has no store and uses the real data.
const { AsyncLocalStorage } = require('async_hooks');

const demoContext = new AsyncLocalStorage();
const inDemo = () => !!(demoContext.getStore() && demoContext.getStore().demo);
/** Outside services (Google, Razorpay, email, NM Office) are switched off in Demo time. */
function notInDemo(what) {
  if (inDemo()) { const e = new Error(`${what} is not available in Demo time (practice data).`); e.status = 409; e.code = 'DEMO_TIME'; throw e; }
}

module.exports = { demoContext, inDemo, notInDemo };
