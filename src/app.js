'use strict';
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const { createAuth, requireAuth } = require('./auth');
const { createAccess } = require('./access');
const { HttpError } = require('./util');

function createApp(db) {
  const app = express();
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
  app.use('/api/calls/import', express.json({ limit: '6mb' })); // sheet .xlsx as base64
  // NM Office change notices are signed over the raw body.
  app.use('/api/hooks/nm-office', express.json({ limit: '50kb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use('/api/hooks/razorpay', express.json({ limit: '200kb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use(express.json({ limit: '200kb' }));
  app.use(cookieParser());

  const auth = createAuth(db);
  app.use(auth.loadUser);

  // CSRF defence: state-changing API calls must be JSON and carry a custom header,
  // which browsers will not send cross-site without a CORS preflight (none is allowed).
  app.use('/api', (req, _res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && req.path !== '/hooks/razorpay') { // Razorpay signs its webhook instead
      if (req.get('X-Requested-With') !== 'nm-app') return next(new HttpError(403, 'Missing request header'));
    }
    next();
  });

  const access = createAccess(db);
  app.locals.onboardingEmail = require('./email').emailHooks(db).onboardingAlert;
  const ctx = { db, auth, access };
  app.post('/api/login', async (req, res) => {
    const user = await auth.login(req, res, req.body.email, req.body.password);
    res.json({ user });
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
  app.use('/api', requireAuth);
  require('./routes/users')(app, ctx);
  require('./routes/teachers')(app, ctx);
  require('./routes/candidates')(app, ctx);
  require('./routes/admissions')(app, ctx);
  require('./routes/classes')(app, ctx);
  require('./routes/reports')(app, ctx);
  require('./routes/trends')(app, ctx);
  require('./routes/followups')(app, ctx);
  require('./routes/pay')(app, ctx);
  require('./routes/leads')(app, ctx);
  require('./routes/royalty')(app, ctx);
  require('./routes/settings')(app, ctx);
  require('./routes/notifications')(app, ctx);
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

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));
  app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html', maxAge: '1h' }));
  app.get('/f/:token', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'feedback.html')));
  app.get(/^\/family\/?$/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'family.html')));
  app.get('/s/:token', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'student.html')));
  app.get('/m/:token', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'monitor.html')));
  app.get('/c/:token', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'leave.html')));
  app.get(/^\/stories\/teachers\/?$/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'stories-teachers.html')));
  app.get(/^\/stories\/before-now\/?$/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'stories-before-now.html')));
  app.get(/^\/stories\/(simple|v2)\/?$/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'stories-simple.html')));
  app.get(/^\/stories(\/.*)?$/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'stories.html')));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...err.extra });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
    if (err.code === '22P02' || err.code === '22007' || err.code === '22008') return res.status(400).json({ error: 'A value has the wrong format' });
    if (err.code === '23505') return res.status(409).json({ error: 'This record already exists' });
    if (['23503', '23514', '23502'].includes(err.code)) return res.status(400).json({ error: 'The data violates a database rule: ' + err.message });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server' });
  });
  return app;
}

module.exports = { createApp };
