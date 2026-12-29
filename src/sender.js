import dns from 'node:dns/promises';
import net from 'node:net';
import { config } from './config.js';
import { admin } from './supabase.js';

// ---------- URL safety (the server calls URLs that users type in) ----------
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7));
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}

/**
 * Accepts what people actually paste and turns it into a full URL:
 * - a bare Telegram token from @BotFather: 123456789:AAH...  -> https://api.telegram.org/bot123456789:AAH...
 * - "bot123456789:AAH..."                                     -> same
 * - an address without https://: api.telegram.org/bot...      -> https://api.telegram.org/bot...
 */
export function normalizeBotUrl(raw) {
  const text = String(raw || '').trim();
  // Not a URL but contains a token (e.g. the whole BotFather message pasted): pick the token out.
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text) && !/^api\.telegram\.org/i.test(text)) {
    const token = text.match(/(?:^|[^\w])(?:bot)?(\d{5,}:[A-Za-z0-9_-]{20,})(?![\w-])/);
    if (token) return `https://api.telegram.org/bot${token[1]}`;
  }
  let v = text.replace(/\s+/g, '');
  if (v && !/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) v = `https://${v}`;
  return v;
}

export async function checkBotUrl(raw) {
  let url;
  try {
    url = new URL(normalizeBotUrl(raw));
  } catch {
    throw new Error('Enter the bot token from @BotFather, or a full URL starting with https://');
  }
  const allowed = config.allowInsecureBotUrls ? ['https:', 'http:'] : ['https:'];
  if (!allowed.includes(url.protocol)) throw new Error('The bot API must use https://');
  if (url.username || url.password) throw new Error('Remove the username/password from the URL.');
  if (!config.allowInsecureBotUrls) {
    let addrs;
    try {
      addrs = await dns.lookup(url.hostname, { all: true });
    } catch {
      throw new Error(`Cannot find the host ${url.hostname}.`);
    }
    if (addrs.some((a) => isPrivateIp(a.address))) throw new Error('The bot API must be a public internet address.');
  }
  return url;
}

export function telegramBase(apiUrl) {
  let url;
  try {
    url = new URL(apiUrl);
  } catch {
    return null;
  }
  if (url.hostname !== 'api.telegram.org') return null;
  const m = url.pathname.match(/^\/bot[^/]+/);
  return m ? `${url.origin}${m[0]}` : null;
}
export const isTelegram = (apiUrl) => Boolean(telegramBase(apiUrl));

class BotApiError extends Error {
  constructor(status, msg) {
    super(`Bot API answered ${status}: ${msg}`);
    this.status = status;
    this.detail = msg;
  }
}

async function call(url, init = {}) {
  const res = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {}
  if (!res.ok || (body && body.ok === false)) {
    throw new BotApiError(res.status, body?.description || body?.error || text.slice(0, 200) || res.statusText);
  }
  return body;
}

// ---------- Telegram: find every community the bot is in ----------
const COMMUNITY_TYPES = ['group', 'supergroup', 'channel'];

/**
 * Reads new Telegram updates for this bot and keeps bot_communities in step:
 * added to a group/channel -> saved, removed/kicked -> deleted.
 * Telegram has no "list my chats" call, so this is the only way to know them.
 */
const syncing = new Map(); // bot id -> running sync (never ask Telegram twice at once)

export function syncCommunities(bot) {
  if (!syncing.has(bot.id)) {
    syncing.set(bot.id, doSync(bot).finally(() => syncing.delete(bot.id)));
  }
  return syncing.get(bot.id);
}

async function doSync(bot) {
  const tg = telegramBase(bot.api_url);
  if (!tg) return;
  const params = new URLSearchParams({
    offset: String(bot.tg_update_offset || 0),
    timeout: '0',
    allowed_updates: JSON.stringify(['my_chat_member', 'message', 'channel_post']),
  });
  let res;
  try {
    res = await call(`${tg}/getUpdates?${params}`);
  } catch (e) {
    if (e.status === 409 && /webhook/i.test(e.detail || '')) {
      throw new Error('This Telegram bot has a webhook set, so Daily system cannot see its channels. Remove the webhook (deleteWebhook) or use a separate bot.');
    }
    if (e.status === 409) {
      // Another getUpdates call for this bot is running right now (another copy of the app,
      // or another program using the same token). Skip this round; the next one will catch up.
      throw new Error('Another program is reading this bot\'s updates at the same time (is the app also running somewhere else with the same bot?). Will retry.');
    }
    throw e;
  }

  const seen = new Map(); // chat_id -> { title, type } | null (= removed)
  let last = null;
  for (const u of res.result || []) {
    last = u.update_id;
    const m = u.my_chat_member;
    const msg = u.message || u.channel_post;
    if (m && COMMUNITY_TYPES.includes(m.chat.type)) {
      const status = m.new_chat_member?.status;
      seen.set(String(m.chat.id), ['member', 'administrator', 'creator', 'restricted'].includes(status)
        ? { title: m.chat.title, type: m.chat.type }
        : null);
    } else if (msg && COMMUNITY_TYPES.includes(msg.chat.type)) {
      if (msg.migrate_to_chat_id) {
        // group upgraded to supergroup: new id
        seen.set(String(msg.chat.id), null);
        seen.set(String(msg.migrate_to_chat_id), { title: msg.chat.title, type: 'supergroup' });
      } else if (!seen.has(String(msg.chat.id))) {
        // a message in the chat means the bot is there (join/leave come via my_chat_member)
        seen.set(String(msg.chat.id), { title: msg.chat.title, type: msg.chat.type });
      }
    }
  }

  const add = [...seen].filter(([, v]) => v).map(([chat_id, v]) => ({ bot_id: bot.id, chat_id, title: v.title, type: v.type }));
  const remove = [...seen].filter(([, v]) => !v).map(([id]) => id);
  if (add.length) await admin.from('bot_communities').upsert(add, { onConflict: 'bot_id,chat_id' });
  if (remove.length) await admin.from('bot_communities').delete().eq('bot_id', bot.id).in('chat_id', remove);

  const patch = { communities_synced_at: new Date().toISOString() };
  if (last !== null) patch.tg_update_offset = last + 1; // confirm these updates to Telegram
  await admin.from('bots').update(patch).eq('id', bot.id);
  bot.tg_update_offset = patch.tg_update_offset ?? bot.tg_update_offset;
}

/**
 * Add a channel by @username, t.me link or numeric ID: asks Telegram whether
 * the bot is in it (admin for channels) and saves it. Works for channels the bot
 * joined long ago, when Telegram no longer has the "added" update.
 */
export async function addChannelManually(bot, input) {
  const tg = telegramBase(bot.api_url);
  if (!tg) throw new Error('Only Telegram bots can add channels here.');
  let v = String(input || '').trim();
  const link = v.match(/^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:s\/)?([A-Za-z0-9_]{4,})\/?$/i);
  if (link) v = `@${link[1]}`;
  else if (/^[A-Za-z][A-Za-z0-9_]{3,}$/.test(v)) v = `@${v}`;
  if (!/^@[A-Za-z0-9_]{4,}$/.test(v) && !/^-?\d{5,}$/.test(v)) {
    throw new Error('Enter the channel as @username, a t.me/... link, or its ID (like -1001234567890). Private channels: use the ID.');
  }

  let chat;
  try {
    chat = (await call(`${tg}/getChat?chat_id=${encodeURIComponent(v)}`)).result;
  } catch (e) {
    throw new Error(`Telegram cannot find ${v} for this bot. Check the name, and that the bot is an admin of the channel.`);
  }
  const me = (await call(`${tg}/getMe`)).result;
  let status = 'left';
  try {
    status = (await call(`${tg}/getChatMember?chat_id=${chat.id}&user_id=${me.id}`)).result.status;
  } catch {}
  const okStatus = chat.type === 'channel' ? ['administrator', 'creator'] : ['administrator', 'creator', 'member', 'restricted'];
  if (!okStatus.includes(status)) {
    throw new Error(chat.type === 'channel'
      ? `@${me.username} is not an admin of "${chat.title}". In the channel: Administrators > Add Admin > @${me.username} (with "Post messages").`
      : `@${me.username} is not a member of "${chat.title}". Add it first.`);
  }
  if (!COMMUNITY_TYPES.includes(chat.type)) throw new Error('That is not a channel or group.');
  const { error } = await admin.from('bot_communities')
    .upsert({ bot_id: bot.id, chat_id: String(chat.id), title: chat.title, type: chat.type }, { onConflict: 'bot_id,chat_id' });
  if (error) throw new Error(error.message);
  return { title: chat.title, type: chat.type };
}

export async function listCommunities(botId) {
  const { data } = await admin.from('bot_communities').select('chat_id,title,type').eq('bot_id', botId).order('joined_at');
  return data || [];
}

// ---------- sending ----------
/**
 * Send one image + copyright to every community of the bot.
 * - Telegram: sendPhoto to each saved community (caption = copyright).
 * - Anything else: ONE multipart POST to api_url (fields image, copyright, post_id);
 *   the bot's own server shares it to its communities.
 * Returns { delivered, failed: [{ title, error }] }.
 */
export async function sendToBot(bot, { blob, filename, copyright, postId }) {
  await checkBotUrl(bot.api_url);
  const tg = telegramBase(bot.api_url);

  if (!tg) {
    const form = new FormData();
    form.append('copyright', copyright);
    form.append('post_id', postId);
    form.append('image', blob, filename);
    await call(bot.api_url, { method: 'POST', body: form });
    return { delivered: 1, failed: [] };
  }

  try {
    await syncCommunities(bot);
  } catch (e) {
    console.warn(`[sender] could not refresh communities for ${bot.name}: ${e.message}`);
  }
  const communities = await listCommunities(bot.id);
  if (!communities.length) {
    throw new Error('The bot is not in any channel yet. Add it to your channels as admin, then press Refresh on the Bots page.');
  }

  let delivered = 0;
  const failed = [];
  for (const c of communities) {
    const form = new FormData();
    form.append('chat_id', c.chat_id);
    form.append('caption', copyright.slice(0, 1024));
    form.append('photo', blob, filename);
    try {
      await call(`${tg}/sendPhoto`, { method: 'POST', body: form });
      delivered++;
    } catch (e) {
      failed.push({ title: c.title || c.chat_id, error: e.detail || e.message });
      // Bot was removed / chat gone: forget the community.
      if (e.status === 403 || /chat not found|kicked|not a member/i.test(e.detail || '')) {
        await admin.from('bot_communities').delete().eq('bot_id', bot.id).eq('chat_id', c.chat_id);
      }
    }
  }
  return { delivered, failed };
}

// "Test connection": checks the bot works and lists the communities it is in.
export async function testBot({ api_url }) {
  api_url = normalizeBotUrl(api_url);
  await checkBotUrl(api_url);
  const tg = telegramBase(api_url);
  if (tg) {
    const me = await call(`${tg}/getMe`);
    return `Connected as @${me?.result?.username || 'bot'}. Save the bot, then add it to your groups and channels.`;
  }
  await call(api_url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'test', text: 'Daily system connection test' }),
  });
  return 'Connected. The bot API accepted a test request.';
}
