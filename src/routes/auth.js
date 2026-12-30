import { Router } from 'express';
import { admin, anon } from '../supabase.js';
import { config } from '../config.js';
import { setSession, clearSession } from '../session.js';

const r = Router();

const bad = (res, error, status = 400) => res.status(status).json({ error });
const cleanEmail = (v) => String(v || '').trim().toLowerCase();
const emailOk = (e) => e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// No sign-up route: accounts are created only in Supabase
// (supabase/seed-user.sql or Authentication > Users > Add user).

// Sign in with email + password.
r.post('/login', async (req, res) => {
  const email = cleanEmail(req.body.email);
  const password = String(req.body.password || '');
  if (!emailOk(email) || !password) return bad(res, 'Enter your email and password.');

  const { data, error } = await anon().auth.signInWithPassword({ email, password });
  if (error) return bad(res, 'Wrong email or password.', 401);
  setSession(res, data.session);
  res.json({ ok: true });
});

// Forgot password: Supabase emails a link that opens APP_URL/reset.
r.post('/forgot', async (req, res) => {
  const email = cleanEmail(req.body.email);
  if (!emailOk(email)) return bad(res, 'Enter a valid email address.');
  const { error } = await anon().auth.resetPasswordForEmail(email, { redirectTo: `${config.appUrl}/reset` });
  if (error?.status === 429) return bad(res, 'Too many emails sent. Please wait a few minutes and try again.', 429);
  if (error) console.warn('[forgot]', error.message);
  // Same answer whether or not the email has an account, so nobody can probe for accounts.
  res.json({ ok: true });
});

// Reset page sends the token from the email link + the new password.
r.post('/reset', async (req, res) => {
  const token = String(req.body.access_token || '');
  const password = String(req.body.password || '');
  if (password.length < 8) return bad(res, 'Password must be at least 8 characters.');

  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return bad(res, 'This reset link is invalid or has expired. Ask for a new one.', 401);

  // Only accept tokens that came from a password-reset email.
  let amr = [];
  try {
    amr = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).amr || [];
  } catch {}
  if (!amr.some((a) => a.method === 'recovery' || a.method === 'otp')) {
    return bad(res, 'This reset link is invalid or has expired. Ask for a new one.', 401);
  }

  const { error: uErr } = await admin.auth.admin.updateUserById(data.user.id, { password });
  if (uErr) return bad(res, uErr.message);
  clearSession(res);
  res.json({ ok: true });
});

r.post('/logout', (req, res) => {
  clearSession(res);
  res.set('Clear-Site-Data', '"cache"'); // also forget the post images kept by the browser
  res.json({ ok: true });
});

export default r;
