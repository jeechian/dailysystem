import { config } from './config.js';
import { admin, anon } from './supabase.js';

const base = { httpOnly: true, sameSite: 'lax', secure: config.secureCookies, path: '/' };

export function setSession(res, session) {
  res.cookie('ds_at', session.access_token, { ...base, maxAge: (session.expires_in || 3600) * 1000 });
  res.cookie('ds_rt', session.refresh_token, { ...base, maxAge: 30 * 24 * 3600 * 1000 });
}

export function clearSession(res) {
  res.clearCookie('ds_at', base);
  res.clearCookie('ds_rt', base);
}

// Returns { user, access_token, refresh_token } or null. Refreshes expired tokens.
export async function currentSession(req, res) {
  const at = req.cookies.ds_at;
  const rt = req.cookies.ds_rt;
  if (at) {
    const { data, error } = await admin.auth.getUser(at);
    if (!error && data.user) return { user: data.user, access_token: at, refresh_token: rt };
  }
  if (rt) {
    const { data, error } = await anon().auth.refreshSession({ refresh_token: rt });
    if (!error && data.session) {
      setSession(res, data.session);
      return {
        user: data.session.user,
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
      };
    }
  }
  return null;
}

export async function requireAuth(req, res, next) {
  const s = await currentSession(req, res);
  if (!s) {
    clearSession(res);
    return res.status(401).json({ error: 'Please sign in again.' });
  }
  req.user = s.user;
  req.session = s;
  next();
}
