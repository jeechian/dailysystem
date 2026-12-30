import express, { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { admin, anon } from '../supabase.js';
import { requireAuth, setSession } from '../session.js';
import { checkBotUrl, normalizeBotUrl, testBot, syncCommunities, addChannelManually, isTelegram } from '../sender.js';

const r = Router();
r.use(requireAuth);

const bad = (res, error, status = 400) => res.status(status).json({ error });
const isUuid = (v) => /^[0-9a-f-]{36}$/i.test(String(v));
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };


// ---------- account ----------
r.get('/me', (req, res) => {
  res.json({ email: req.user.email, verified: Boolean(req.user.email_confirmed_at) });
});

// Change password while signed in: current password + new password.
r.post('/password', async (req, res) => {
  const current = String(req.body.current || '');
  const next = String(req.body.next || '');
  if (next.length < 8) return bad(res, 'New password must be at least 8 characters.');
  if (next === current) return bad(res, 'New password must be different from the current one.');

  const check = anon();
  const { error } = await check.auth.signInWithPassword({ email: req.user.email, password: current });
  if (error) return bad(res, 'Current password is wrong.', 401);
  await check.auth.signOut();

  const { error: uErr } = await admin.auth.admin.updateUserById(req.user.id, { password: next });
  if (uErr) return bad(res, uErr.message);
  // Supabase ends existing sessions on a password change: sign in again so the user stays in.
  const { data, error: sErr } = await anon().auth.signInWithPassword({ email: req.user.email, password: next });
  if (!sErr && data.session) setSession(res, data.session);
  res.json({ ok: true });
});

// ---------- bots ----------
async function readBot(body) {
  const name = String(body.name || '').trim();
  const api_url = normalizeBotUrl(body.api_url);
  if (!name || name.length > 60) throw new Error('Give the bot a name (up to 60 characters).');
  if (!api_url) throw new Error('Enter the bot token or HTTP API URL.');
  if (api_url.length > 500) throw new Error('The API URL is too long.');
  await checkBotUrl(api_url);
  return { name, api_url };
}

r.get('/bots', async (req, res) => {
  const [{ data: bots, error }, { data: queued }] = await Promise.all([
    admin.from('bots')
      .select('id,name,type,api_url,is_active,communities_synced_at,created_at,updated_at,bot_communities(chat_id,title,type,joined_at)')
      .eq('user_id', req.user.id).order('created_at'),
    admin.from('posts').select('bot_id').eq('user_id', req.user.id).eq('status', 'pending'),
  ]);
  if (error) throw error;
  const counts = {};
  for (const p of queued || []) counts[p.bot_id] = (counts[p.bot_id] || 0) + 1;
  res.json({
    bots: bots.map(({ bot_communities, ...b }) => ({
      ...b,
      telegram: isTelegram(b.api_url),
      communities: bot_communities || [],
      queued: counts[b.id] || 0,
    })),
  });
});

r.post('/bots/test', async (req, res) => {
  try {
    const bot = await readBot({ name: 'test', ...req.body });
    res.json({ ok: true, message: await testBot(bot) });
  } catch (e) {
    bad(res, e.message);
  }
});

// Look for new groups / channels the bot was added to (Telegram), right now.
r.post('/bots/:id/refresh', async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, 'Bot not found.', 404);
  const { data: bot } = await admin.from('bots').select('id,name,api_url,tg_update_offset')
    .eq('id', req.params.id).eq('user_id', req.user.id).maybeSingle();
  if (!bot) return bad(res, 'Bot not found.', 404);
  if (!isTelegram(bot.api_url)) return bad(res, 'Only Telegram bots list their channels here. Your webhook shares posts itself.');
  try {
    await syncCommunities(bot);
    const { count } = await admin.from('bot_communities').select('id', { count: 'exact', head: true }).eq('bot_id', bot.id);
    res.json({ ok: true, count: count || 0 });
  } catch (e) {
    bad(res, e.message);
  }
});

// Add a channel by @username / t.me link / ID (for channels joined long ago).
r.post('/bots/:id/channels', async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, 'Bot not found.', 404);
  const { data: bot } = await admin.from('bots').select('id,api_url')
    .eq('id', req.params.id).eq('user_id', req.user.id).maybeSingle();
  if (!bot) return bad(res, 'Bot not found.', 404);
  try {
    res.json({ ok: true, channel: await addChannelManually(bot, req.body.channel) });
  } catch (e) {
    bad(res, e.message);
  }
});

// Stop posting to one channel (the bot stays in it on Telegram).
r.delete('/bots/:id/channels/:chatId', async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, 'Bot not found.', 404);
  const { data: bot } = await admin.from('bots').select('id').eq('id', req.params.id).eq('user_id', req.user.id).maybeSingle();
  if (!bot) return bad(res, 'Bot not found.', 404);
  await admin.from('bot_communities').delete().eq('bot_id', bot.id).eq('chat_id', String(req.params.chatId));
  res.json({ ok: true });
});

r.post('/bots', async (req, res) => {
  let fields;
  try {
    fields = await readBot(req.body);
  } catch (e) {
    return bad(res, e.message);
  }
  const { data, error } = await admin.from('bots')
    .insert({ ...fields, type: 'schedule', user_id: req.user.id }).select().single();
  if (error) throw error;
  res.status(201).json({ bot: data });
});

r.put('/bots/:id', async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, 'Bot not found.', 404);
  let fields;
  try {
    fields = await readBot(req.body);
  } catch (e) {
    return bad(res, e.message);
  }
  const { data: old } = await admin.from('bots').select('api_url')
    .eq('id', req.params.id).eq('user_id', req.user.id).maybeSingle();
  if (!old) return bad(res, 'Bot not found.', 404);
  const changedBot = old.api_url !== fields.api_url;
  const { data, error } = await admin.from('bots')
    .update(changedBot ? { ...fields, tg_update_offset: 0, communities_synced_at: null } : fields)
    .eq('id', req.params.id).eq('user_id', req.user.id).select().maybeSingle();
  if (error) throw error;
  if (!data) return bad(res, 'Bot not found.', 404);
  // A different bot URL = a different bot: forget the old bot's communities.
  if (changedBot) await admin.from('bot_communities').delete().eq('bot_id', data.id);
  res.json({ bot: data });
});

r.delete('/bots/:id', async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, 'Bot not found.', 404);
  const { count } = await admin.from('posts').select('id', { count: 'exact', head: true })
    .eq('bot_id', req.params.id).eq('user_id', req.user.id).in('status', ['pending', 'sending']);
  if (count) return bad(res, `This bot has ${count} scheduled post${count > 1 ? 's' : ''}. Delete them first.`, 409);
  const { error } = await admin.from('bots').delete().eq('id', req.params.id).eq('user_id', req.user.id);
  if (error) throw error;
  res.json({ ok: true });
});

// ---------- posts ----------
r.get('/posts', async (req, res) => {
  const history = req.query.status === 'history';
  let q = admin.from('posts')
    .select('id,copyright,scheduled_at,status,sent_at,delivered_to,error,attempts,bot_id,bots(name,api_url,bot_communities(title))')
    .eq('user_id', req.user.id);
  q = history
    ? q.in('status', ['sent', 'failed']).order('scheduled_at', { ascending: false })
    : q.in('status', ['pending', 'sending']).order('scheduled_at');
  const { data, error } = await q.limit(200);
  if (error) throw error;

  res.json({
    posts: data.map(({ bots, ...p }) => ({
      ...p,
      bot: bots && {
        name: bots.name,
        telegram: isTelegram(bots.api_url),
        communities: (bots.bot_communities || []).map((c) => c.title).filter(Boolean),
      },
    })),
    keep_ms: config.keepMs,
  });
});

// Step 1: the browser sends the (already resized) image to OUR site, which stores it
// in Supabase Storage. Same address as the page, so no extension or network filter
// blocks it, and it stays under Vercel's 4.5 MB request limit.
r.post('/posts/image', express.raw({ type: ['image/jpeg', 'image/png'], limit: '4mb' }), async (req, res) => {
  const type = String(req.get('Content-Type') || '').split(';')[0];
  if (!EXT[type] || !Buffer.isBuffer(req.body) || !req.body.length) return bad(res, 'Choose an image.');
  const path = `${req.user.id}/${randomUUID()}.${EXT[type]}`;
  const { error } = await admin.storage.from(config.bucket).upload(path, req.body, { contentType: type, upsert: false });
  if (error) throw error;
  res.json({ path });
});

// Step 2: save the post, pointing at the uploaded image.
r.post('/posts', async (req, res) => {
  const imagePath = String(req.body.image_path || '');
  const copyright = String(req.body.copyright || '').trim();
  const when = new Date(String(req.body.scheduled_at || ''));
  const botId = String(req.body.bot_id || '');
  const fail = async (msg) => {
    if (imagePath.startsWith(`${req.user.id}/`)) await admin.storage.from(config.bucket).remove([imagePath]);
    return bad(res, msg);
  };
  const m = imagePath.match(/^([0-9a-f-]{36})\/([0-9a-f-]{36}\.(jpg|png|webp|gif))$/i);
  if (!m || m[1] !== req.user.id) return bad(res, 'Upload the image first.');
  if (!copyright || copyright.length > 1000) return fail('Add the copyright text (up to 1000 characters).');
  if (Number.isNaN(when.getTime())) return fail('Pick a date and time.');
  if (when.getTime() < Date.now() - 60_000) return fail('Pick a time in the future.');
  if (!isUuid(botId)) return fail('Choose a bot.');

  const { data: bot } = await admin.from('bots').select('id')
    .eq('id', botId).eq('user_id', req.user.id).maybeSingle();
  if (!bot) return fail('Choose one of your bots.');

  // Make sure the image really arrived in storage.
  const { data: found } = await admin.storage.from(config.bucket).list(req.user.id, { search: m[2], limit: 1 });
  if (!found?.some((f) => f.name === m[2])) return bad(res, 'The image upload did not finish. Please try again.');

  const { data, error } = await admin.from('posts').insert({
    user_id: req.user.id, bot_id: bot.id, image_path: imagePath, copyright, scheduled_at: when.toISOString(),
  }).select('id,scheduled_at').single();
  if (error) {
    await admin.storage.from(config.bucket).remove([imagePath]);
    throw error;
  }
  res.status(201).json({ post: data });
});

// The image of one waiting post, only when somebody presses View. Lists never include
// images: loading them again and again used up the Supabase download limit (egress).
r.get('/posts/:id/image', async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, 'Post not found.', 404);
  const { data, error } = await admin.from('posts').select('image_path')
    .eq('id', req.params.id).eq('user_id', req.user.id).in('status', ['pending', 'sending']).maybeSingle();
  if (error) throw error;
  if (!data) return bad(res, 'This post was already sent, so its image is gone.', 404);
  const bucket = admin.storage.from(config.bucket);
  const { data: file, error: fErr } = await bucket.download(data.image_path);
  if (fErr) return bad(res, 'The image could not be loaded.', 404);
  // Vercel cannot answer with more than 4.5 MB: send the browser to the file itself.
  if (file.size > 4.3 * 1024 * 1024) {
    const { data: signed } = await bucket.createSignedUrl(data.image_path, 3600);
    return signed?.signedUrl ? res.redirect(signed.signedUrl) : bad(res, 'The image could not be loaded.', 404);
  }
  // The image of a post never changes, so the browser keeps it and View shows that copy first.
  // private = only this person's browser. Signing out clears it (see /auth/logout).
  res.set('Cache-Control', 'private, max-age=2592000, immutable');
  res.type(data.image_path.split('.').pop()).send(Buffer.from(await file.arrayBuffer()));
});

// Only posts that have not been sent can be deleted by the user.
r.delete('/posts/:id', async (req, res) => {
  if (!isUuid(req.params.id)) return bad(res, 'Post not found.', 404);
  const { data, error } = await admin.from('posts').delete()
    .eq('id', req.params.id).eq('user_id', req.user.id).eq('status', 'pending')
    .select('image_path').maybeSingle();
  if (error) throw error;
  if (!data) return bad(res, 'This post was already sent or no longer exists.', 409);
  await admin.storage.from(config.bucket).remove([data.image_path]);
  res.json({ ok: true });
});

export default r;
