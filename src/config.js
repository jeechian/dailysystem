const required = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'COOKIE_SECRET'];
const missing = required.filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`Missing environment variables: ${missing.join(', ')}. Copy .env.example to .env and fill them in.`);
  process.exit(1);
}

export const config = {
  supabaseUrl: process.env.SUPABASE_URL.replace(/\/$/, ''),
  anonKey: process.env.SUPABASE_ANON_KEY,
  serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  cookieSecret: process.env.COOKIE_SECRET,
  port: Number(process.env.PORT) || 3000,
  secureCookies: process.env.SECURE_COOKIES === 'true',
  sendIntervalMs: Math.max(10_000, Number(process.env.SEND_INTERVAL_MS) || 60_000),
  allowInsecureBotUrls: process.env.ALLOW_INSECURE_BOT_URLS === 'true',
  // Public address of the site. Password-reset emails link to APP_URL/reset.
  appUrl: (process.env.APP_URL || `http://localhost:${Number(process.env.PORT) || 3000}`).replace(/\/$/, ''),
  // Secret that the every-minute cron call must send (Vercel / Supabase pg_cron).
  cronSecret: process.env.CRON_SECRET || '',
  bucket: 'post-images',
  keepMs: 3 * 24 * 60 * 60 * 1000, // history is kept for 3 days after sending
  maxAttempts: 3,
  maxImageBytes: 10 * 1024 * 1024,
};
