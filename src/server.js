import express from 'express';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';
import { timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { currentSession } from './session.js';
import authRoutes from './routes/auth.js';
import apiRoutes from './routes/api.js';
import { startScheduler, runTick } from './scheduler.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Security headers
const supabaseOrigin = new URL(config.supabaseUrl).origin;
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': [
      "default-src 'self'",
      `img-src 'self' blob: data: ${supabaseOrigin}`,
      "style-src 'self' https://fonts.googleapis.com",
      "font-src https://fonts.gstatic.com",
      "script-src 'self'",
      `connect-src 'self' ${supabaseOrigin}`, // direct image upload to Supabase Storage
      "frame-ancestors 'none'",
      "form-action 'self'",
    ].join('; '),
  });
  next();
});

app.use(express.json({ limit: '100kb' }));
app.use((req, res, next) => {
  req.body ??= {}; // Express 5 leaves body undefined when there is none
  next();
});
app.use(cookieParser(config.cookieSecret));

// CSRF guard: every state-changing request must come from our own fetch() calls.
app.use(['/auth', '/api'], (req, res, next) => {
  if (req.method !== 'GET' && req.get('X-Requested-With') !== 'fetch') {
    return res.status(403).json({ error: 'Forbidden' });
  }
  next();
});

app.use('/auth', rateLimit({ windowMs: 10 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait a few minutes.' } }), authRoutes);
app.use('/api', apiRoutes);

// Every-minute job (Vercel has no always-on server). Called by Supabase pg_cron
// (supabase/cron.sql) with header  Authorization: Bearer <CRON_SECRET>.
const sameSecret = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
app.all('/cron/tick', async (req, res) => {
  const got = (req.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!config.cronSecret || !sameSecret(got, config.cronSecret)) return res.status(401).json({ error: 'Unauthorized' });
  res.json({ ok: true, ...(await runTick()) });
});

// Pages
app.get('/', async (req, res) => {
  if (await currentSession(req, res)) return res.redirect('/app');
  res.sendFile(path.join(publicDir, 'index.html'));
});
app.get('/reset', (req, res) => res.sendFile(path.join(publicDir, 'reset.html')));
app.get('/app', async (req, res) => {
  if (!(await currentSession(req, res))) return res.redirect('/');
  res.sendFile(path.join(publicDir, 'app.html'));
});
app.use(express.static(publicDir, { index: false, extensions: [] }));

// Errors
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'The image is too large to upload. Please try again.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on the server.' });
});

// On Vercel the platform runs the app per request; the minute job comes from /cron/tick.
// Everywhere else (your computer, Render, Railway…) run a normal server + timer.
if (!process.env.VERCEL) {
  app.listen(config.port, () => {
    console.log(`Daily system running at http://localhost:${config.port}`);
    console.log(`Password-reset emails link to ${config.appUrl}/reset (APP_URL)`);
    if (/localhost|127\.0\.0\.1/.test(config.appUrl) && config.secureCookies) console.warn('!! APP_URL still points to localhost. Set it to your real https:// address.');
    startScheduler();
  });
}

export default app;
