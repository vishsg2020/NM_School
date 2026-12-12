'use strict';
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const { createAuth, requireAuth } = require('./auth');
const sso = require('./sso');
const { createAccess } = require('./access');
const { HttpError } = require('./util');
const { createDemoDb, createSwitchDb } = require('./db');
const { demoContext, isPracticeToken, isPracticeCode } = require('./demo-context');
const demoTime = require('./demo');

// Demo time: these always use the real data — sign-in, users and Roles & access, the Demo time switch itself, and
// everything parents, customers and other services open (public links, family login, webhooks).
const REAL_PATHS = /^\/(login|logout|health|me(\/.*)?|sso\/.*|push\/.*|demo-time(\/.*)?|users(\/.*)?|access|public\/.*|family\/.*|hooks\/.*)$/;
// Sign out everywhere stays open during Demo time (a lost phone can't wait for the demo to end).
const LOCKED = req => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && /^\/(users(\/.*)?|access)$/.test(req.path) && !/^\/users\/\d+\/sign-out$/.test(req.path);
const downtime = () => new HttpError(503, 'Downtime: the app is in Demo time for training. Please try again later.', { code: 'DOWNTIME' });

function createApp(realDb) {
  const app = express();
  const demoDb = createDemoDb(realDb.pool, demoTime.SCHEMA);
  const db = createSwitchDb(realDb, demoDb);
  app.disable('x-powered-by');
  // Netlify (and most hosts) sit behind a proxy; trust it so req.ip is the visitor's address.
  if (process.env.TRUST_PROXY || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME) app.set('trust proxy', process.env.TRUST_PROXY || true);

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'",
    });
    next();
  });
  // Test-paper uploads arrive as base64 JSON (4 MB file -> ~5.4 MB); everything else stays small.
  app.use('/api/candidates/:id/files', express.json({ limit: '6mb' }));
  app.use('/api/teachers/:id/photo', express.json({ limit: '3mb' }));
  app.use('/api/family/students/:sid/photo', express.json({ limit: '3mb' })); // the child's photo from the family app
  app.use('/api/calls/import', express.json({ limit: '6mb' })); // sheet .xlsx as base64
  app.use('/api/teacher-join/file', express.json({ limit: '6mb' })); // teacher registration: photos and the ID proof
  app.use('/api/my/profile/file', express.json({ limit: '6mb' })); // My profile: photos and the ID proof
  app.use('/api/kit', express.json({ limit: '6mb' })); // Teacher kit: learning aid files, the Meet background and logo
  // NM Office change notices are signed over the raw body.
  app.use('/api/hooks/nm-office', express.json({ limit: '50kb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use('/api/hooks/razorpay', express.json({ limit: '200kb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use(express.json({ limit: '200kb' }));
  app.use(cookieParser());

  const auth = createAuth(realDb);
  app.use(auth.loadUser);

  // CSRF defence, two layers. State-changing API calls (POST, PUT, PATCH, DELETE) must
  // 1. carry a custom header, which browsers will not send cross-site without a CORS preflight (none is allowed), and
  // 2. come from this app's own pages: the Origin header (or, without one, the Referer) must be this site.
  // Razorpay and NM Office call from their servers and sign their notices instead (routes/billing.js, routes/leave.js).
  const SIGNED_HOOKS = new Set(['/hooks/razorpay', '/hooks/nm-office']);
  app.use('/api', (req, _res, next) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) || SIGNED_HOOKS.has(req.path)) return next();
    if (req.get('X-Requested-With') !== 'nm-app') return next(new HttpError(403, 'Missing request header'));
    if (!sameSite(req)) return next(new HttpError(403, 'This request did not come from the app', { code: 'CROSS_SITE' }));
    next();
  });

  const access = createAccess(realDb);
  app.locals.onboardingEmail = require('./email').emailHooks(db).onboardingAlert;
  const ctx = { db, realDb, demoDb, auth, access };

  // Practice links: a link made during Demo time (its token starts with "p~", a family sign-in code with "0", or the family
  // sign-in it started) opens the practice copy, never the real data, during and after the demo. Pages show a
  // "Practice link" band when the answer carries X-NM-Practice.
  app.use('/api', (req, res, next) => {
    const seg = req.path.split('/').some(x => { try { return isPracticeToken(decodeURIComponent(x)); } catch { return false; } });
    const fam = req.cookies && req.cookies.nm_family;
    const treg = /^\/teacher-join\//.test(req.path) && req.cookies && req.cookies.nm_treg; // teacher registration (same marks as the family login)
    const practice = seg || isPracticeToken(fam) || isPracticeToken(treg) || (['/family/signin', '/teacher-join/start'].includes(req.path) && isPracticeCode(req.body && req.body.code));
    if (!practice) return next();
    res.set('X-NM-Practice', '1');
    demoContext.run({ demo: true, practice: true }, next);
  });

  // Demo time switch: checked on every API request (in the REAL settings), so everyone moves over on their next click.
  app.use('/api', async (req, res, next) => {
    if (demoContext.getStore() && demoContext.getStore().practice) return next(); // practice links: already on the practice copy
    try {
      const st = await demoTime.state(realDb);
      res.set('X-NM-Demo', st.on ? '1' : '0');
      if (!st.on) return next();
      if (/^\/(family|teacher-join)\//.test(req.path)) throw downtime(); // parents' family login: Downtime (links already sent keep working)
      if (req.user && req.user.access_role === 'teacher' && req.path !== '/logout') throw downtime(); // teachers: Downtime, session kept
      if (LOCKED(req)) throw new HttpError(423, 'Locked during Demo time. Users and Roles & access can be changed after the Admin stops the demo.', { code: 'DEMO_LOCKED' });
      if (REAL_PATHS.test(req.path) || !req.user) return next();
      demoContext.run({ demo: true }, next);
    } catch (e) { next(e); }
  });
  // Teachers can't sign in during Demo time (they see Downtime).
  const refuse = async u => { if (u.role === 'teacher' && (await demoTime.state(realDb)).on) throw downtime(); };
  app.post('/api/login', async (req, res) => {
    const user = await auth.login(req, res, req.body.email, req.body.password, { refuse });
    res.json({ user });
  });
  // Single sign-in with NM Office (docs/sso.md). config: whether it is on and where to send people to sign in.
  app.get('/api/sso/config', (_req, res) => { const c = sso.config(); res.json({ on: c.on, office_url: c.on ? c.url : null }); });
  // The /sso page sends the one-time pass here. Never logged.
  app.post('/api/sso/exchange', async (req, res) => {
    const user = await auth.ssoLogin(res, req.body && req.body.ticket, { refuse, req });
    res.json({ user, back: sso.safeBack(req.body && req.body.back) });
  });
  app.post('/api/logout', async (req, res) => { await auth.logout(req, res); res.json({ ok: true }); });
  app.get('/api/health', async (_req, res) => { await db.get('SELECT 1 AS ok'); res.json({ ok: true }); });

  // Parents' feedback page works without a login (the link's random token is the key).
  require('./routes/feedback').publicRoutes(app, ctx);
  require('./routes/student-page').publicRoutes(app, ctx);
  require('./routes/student-actions').publicRoutes(app, ctx);
  require('./routes/leave').publicRoutes(app, ctx);
  require('./routes/billing').publicRoutes(app, ctx);
  require('./routes/after-course').publicRoutes(app, ctx);
  require('./routes/at-risk').publicRoutes(app, ctx);
  require('./routes/family').publicRoutes(app, ctx);
  require('./routes/teacher-join').publicRoutes(app, ctx);
  require('./routes/royalty').publicRoutes(app, ctx);
  require('./routes/device-check').publicRoutes(app, ctx);
  app.use('/api', requireAuth);
  app.use(require('./sales-scope').guard(ctx.db)); // Sales: only their own students, enrollments and payments
  require('./routes/users')(app, ctx);
  require('./routes/teachers')(app, ctx);
  require('./routes/teacher-join')(app, ctx);
  require('./routes/teacher-requests')(app, ctx);
  require('./routes/teacher-profile')(app, ctx);
  require('./routes/teacher-kit')(app, ctx);
  require('./routes/device-check')(app, ctx);
  require('./routes/candidates')(app, ctx);
  require('./routes/admissions')(app, ctx);
  require('./routes/payments')(app, ctx);
  require('./routes/students')(app, ctx);
  require('./routes/graduation')(app, ctx);
  require('./routes/classes')(app, ctx);
  require('./routes/reports')(app, ctx);
  require('./routes/usage')(app, ctx);
  require('./routes/class-live')(app, ctx);
  require('./routes/trends')(app, ctx);
  require('./routes/insights')(app, ctx);
  require('./routes/followups')(app, ctx);
  require('./routes/pay')(app, ctx);
  require('./routes/leads')(app, ctx);
  require('./routes/wa-rounds')(app, ctx);
  require('./routes/royalty')(app, ctx);
  require('./routes/settings')(app, ctx);
  require('./routes/notifications')(app, ctx);
  require('./routes/push')(app, ctx);
  require('./routes/feedback')(app, ctx);
  require('./routes/student-page')(app, ctx);
  require('./routes/student-actions')(app, ctx);
  require('./routes/email-settings')(app, ctx);
  require('./routes/slots')(app, ctx);
  require('./routes/leave')(app, ctx);
  require('./routes/billing')(app, ctx);
  require('./routes/today')(app, ctx);
  require('./routes/after-course')(app, ctx);
  require('./routes/at-risk')(app, ctx);
  require('./routes/family')(app, ctx);
  require('./routes/offers')(app, ctx);
  require('./routes/well-wishers')(app, ctx);
  require('./routes/business')(app, ctx);
  require('./routes/fee-requests')(app, ctx);
  require('./routes/awards')(app, ctx);
  require('./routes/handovers')(app, ctx);
  require('./routes/targets')(app, ctx);
  require('./routes/demo-time')(app, ctx);

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));
  app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html', maxAge: '1h' }));
  app.get('/f/:token', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'feedback.html')));
  app.get(/^\/family\/?$/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'family.html')));
  app.get(/^\/teacher-join\/?$/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'teacher-join.html')));
  app.get(/^\/sso\/?$/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'sso.html')));
  app.get('/s/:token', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'student.html')));
  app.get('/m/:token', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'monitor.html')));
  app.get('/c/:token', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'leave.html')));
  app.get('/r/:token', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'royalty.html'))); // royalty receiver approves a payment
  app.get('/d/:token', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'device-check.html'))); // family device check
  app.get(/^\/whiteboard\/?$/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'whiteboard.html'))); // Teacher kit whiteboard
  app.get(/^\/stories\/books\/?$/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'stories-books.html')));
  app.get(/^\/stories\/teachers\/?$/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'stories-teachers.html')));
  app.get(/^\/stories\/before-now\/?$/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'stories-before-now.html')));
  app.get(/^\/stories\/(simple|v2)\/?$/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'stories-simple.html')));
  app.get(/^\/stories(\/.*)?$/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'stories.html')));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...err.extra });
    if (['DEMO_TIME', 'DEMO_NOT_READY'].includes(err.code) && err.status) return res.status(err.status).json({ error: err.message, code: err.code });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
    if (err.code === '22P02' || err.code === '22007' || err.code === '22008') return res.status(400).json({ error: 'A value has the wrong format' });
    if (err.code === '23505') return res.status(409).json({ error: 'This record already exists' });
    if (['23503', '23514', '23502'].includes(err.code)) return res.status(400).json({ error: 'The data violates a database rule: ' + err.message });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server' });
  });
  return app;
}

/** True when a changing request comes from this site's own pages: Origin, or (without one) Referer, names this host
 *  (or the site's address in URL, which Netlify sets). Requests with neither header are refused. */
function sameSite(req) {
  const from = req.get('Origin') || req.get('Referer');
  if (!from || from === 'null') return false;
  let host;
  try { host = new URL(from).host.toLowerCase(); } catch { return false; }
  const own = new Set([String(req.get('host') || '').toLowerCase()]);
  for (const u of [process.env.URL, process.env.DEPLOY_PRIME_URL, process.env.DEPLOY_URL]) { try { if (u) own.add(new URL(u).host.toLowerCase()); } catch { /* not a URL */ } }
  return own.has(host);
}

module.exports = { createApp };
