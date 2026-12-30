# Daily system

Upload an image with its copyright text, pick a time, and a **schedule bot** posts it to your channels (Telegram channels or your own webhook). The image is deleted right after sending, and the text **3 days after sending**.

Stack: Node.js (Express 5) · Tailwind CSS v4 · vanilla JS · Supabase (Auth, Postgres, Storage).

## 1. Set up Supabase

1. Create a project at https://supabase.com.
2. **SQL Editor** → paste and run [`supabase/schema.sql`](supabase/schema.sql). It creates the `profiles`, `bots` and `posts` tables, row level security, and the private `post-images` storage bucket. **It resets the app**: running it again deletes all bots and posts.
   - Optional: then run [`supabase/seed-user.sql`](supabase/seed-user.sql) to create a ready-to-use, verified user (edit the email/password at the top first).
3. **Authentication → Sign In / Providers**: turn **off** "Allow new users to sign up". Accounts are created only by you:
   - run [`supabase/seed-user.sql`](supabase/seed-user.sql) (edit email/password first), or
   - **Authentication → Users → Add user → Create new user** (tick *Auto Confirm User*).
4. **Authentication → URL Configuration**: set **Site URL** to your `APP_URL` and add `APP_URL/reset` to **Redirect URLs** (e.g. `http://localhost:3000/reset` and later `https://your-domain.com/reset`). The "Forgot password" email links there.
5. **Production:** set up custom SMTP (Authentication → Emails → SMTP settings). Supabase's built-in sender only allows a few emails per hour.
6. **Project Settings → API**: copy the Project URL, the `anon` key and the `service_role` key.

## 2. Run it

```bash
cp .env.example .env      # then fill in the Supabase values, COOKIE_SECRET and APP_URL
npm install
npm run build:css
npm run dev               # http://localhost:3000
```

While changing styles, run `npm run watch:css` in a second terminal.
For production: set `APP_URL=https://your-domain.com`, `SECURE_COOKIES=true`, `ALLOW_INSECURE_BOT_URLS=false`, and run `npm start` (builds the CSS first).

## How it works

| Feature | Where |
|---|---|
| Sign in with email + password (no public sign-up) | `src/routes/auth.js` (`/auth/login`) |
| Forgot password → email link → `APP_URL/reset` | `/auth/forgot`, `/auth/reset`, `public/reset.html` |
| Change password (signed in): current + new | `src/routes/api.js` (`/api/password`) |
| Add / edit / remove / test bots | `/api/bots` |
| Upload & schedule, view, delete before sending | `/api/posts` (images go to the private `post-images` bucket) |
| Send at the scheduled time | `src/scheduler.js`, checks every minute, 3 tries, then `failed` |
| Delete the image after sending, the text 3 days later | `src/scheduler.js` `dropImages` and `cleanup`, every minute |

The sessions are kept in httpOnly cookies. The browser never sees a Supabase key.

Database diagrams: [`supabase/database.mmd`](supabase/database.mmd) and [`supabase/post-lifecycle.mmd`](supabase/post-lifecycle.mmd) (open them in https://mermaid.live).

## Deploy on Vercel

Vercel has no always-on server, so the every-minute job runs through an endpoint:

1. Vercel → Settings → Environment Variables (Production): the Supabase keys, `COOKIE_SECRET`,
   `APP_URL=https://<your-domain>`, `SECURE_COOKIES=true`, `ALLOW_INSECURE_BOT_URLS=false`,
   and **`CRON_SECRET`** (a long random string). Then redeploy.
2. Supabase → SQL Editor: run `supabase/cron.sql` (put your domain and the same `CRON_SECRET` in it).
   Supabase `pg_cron` then calls `https://<your-domain>/cron/tick` every minute, which refreshes
   channels, sends due posts and deletes posts older than 3 days.
3. Images are uploaded from the browser straight to Supabase Storage (signed upload URL),
   so Vercel's 4.5 MB request limit does not apply.

Do not also keep `npm run dev` running against the same Supabase project and bot: two copies
reading the same Telegram bot at once get "409 Conflict" from Telegram.

## Bot HTTP API

A post is sent to **every channel the bot is in**; you never pick a channel.

**Telegram:** create a bot with @BotFather and use `https://api.telegram.org/bot<TOKEN>` as the Bot HTTP API. Then add the bot to your channels **as admin**.

- Telegram has no "list my chats" call, so Daily system watches the bot's updates (`getUpdates`, every minute): when the bot is added to a channel it is saved in `bot_communities`, when it is removed it is deleted. Bots → **Refresh** checks right away.
- Channels the bot joined *before* it was saved in Daily system are not known yet: post any message in that channel (or remove and re-add the bot), then Refresh.
- Each post is sent with `sendPhoto` (copyright as caption) to every saved channel. If the bot was removed from one, that channel is dropped.
- The bot must not have a webhook set, and no other program may read its updates. Use a bot made for Daily system.

**Your own webhook:** any other `https://` URL receives **one** `multipart/form-data` POST per post, and your bot shares it to all its channels:

| field | value |
|---|---|
| `image` | the image file |
| `copyright` | the copyright text |
| `post_id` | Daily system post id |

Answer with any 2xx status. *Test connection* sends a JSON `{ "type": "test", "text" }` POST.

For safety, the bot URL must be `https://` and a public address. For local testing set `ALLOW_INSECURE_BOT_URLS=true`.

## Notes

- The scheduler runs inside the web server process. Posts are claimed atomically, so running more than one instance will not double-send.
- Toto bot is shown as "coming in phase 2". The `bots.type` column already allows `toto`.
