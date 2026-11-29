'use strict';
// Settings → General → Demo time (Admin). These routes always use the REAL data (the switch, the audit log) and the
// practice copy explicitly (counts, reset).
const D = require('../demo');

module.exports = (app, { realDb, demoDb, access }) => {
  const { requireAdmin: admin } = access;
  // Everyone signed in: is Demo time on? (also sent on every API answer as X-NM-Demo)
  app.get('/api/demo-time', async (req, res) => {
    const st = await D.state(realDb);
    if (req.user.access_role !== 'admin') return res.json({ on: st.on });
    res.json({ ...st, check: await D.check(realDb, demoDb) });
  });
  // The answer carries the NEW state, so the Admin's own screen switches at once.
  app.post('/api/demo-time/start', admin, async (req, res) => { const v = await D.start(realDb, demoDb, req.user); res.set('X-NM-Demo', '1').json(v); });
  app.post('/api/demo-time/stop', admin, async (req, res) => { const v = await D.stop(realDb, req.user); res.set('X-NM-Demo', '0').json(v); });
  app.post('/api/demo-time/reset', admin, async (req, res) => res.json(await D.reset(realDb, demoDb, req.user)));
};
