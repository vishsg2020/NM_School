'use strict';
// Push notifications: turn on or off on this device, choose kinds (My notifications), send a test.
// Staff under /api/push/* (always the real data, also in Demo time); families under /api/family/push/* (family login).
const P = require('../push');

function routes(app, db, base, guard, who) {
  app.get(`${base}/prefs`, guard, async (req, res) => {
    const w = who(req);
    res.set('Cache-Control', 'no-store');
    res.json(await P.prefs(db, w.owner, w, req.query.endpoint));
  });
  app.put(`${base}/prefs`, guard, async (req, res) => {
    const w = who(req);
    await P.setPrefs(db, w.owner, w, req.body);
    res.json(await P.prefs(db, w.owner, w));
  });
  app.post(`${base}/devices`, guard, async (req, res) => {
    if (!P.config()) return res.status(409).json({ error: 'Push notifications are not set up on the server yet' });
    await P.addDevice(db, who(req).owner, req.body, req.get('user-agent'));
    res.json({ ok: true });
  });
  app.post(`${base}/devices/remove`, guard, async (req, res) => {
    await P.removeDevice(db, who(req).owner, req.body && req.body.endpoint);
    res.json({ ok: true });
  });
  app.post(`${base}/test`, guard, async (req, res) => {
    res.json({ ok: true, sent: await P.sendTest(db, who(req).owner, who(req).family ? '/family' : '/#/today') });
  });
}

module.exports = (app, { db }) => {
  routes(app, db, '/api/push', (_req, _res, next) => next(), req => ({ owner: P.userOwner(req.user.id), role: req.user.role }));
};
module.exports.familyRoutes = (app, db, fam) => {
  routes(app, db, '/api/family/push', fam, req => ({ owner: P.familyOwner(req.family.id), family: true }));
};
