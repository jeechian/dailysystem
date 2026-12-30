import { config } from './config.js';
import { admin } from './supabase.js';
import { sendToBot, syncCommunities, isTelegram } from './sender.js';

let sending = false;
let cleaning = false;

// Send every post whose time has come.
async function sendDue() {
  if (sending) return;
  sending = true;
  try {
    const now = new Date().toISOString();

    // Posts stuck in "sending" (server crashed mid-send) go back to the queue.
    await admin.from('posts').update({ status: 'pending' })
      .eq('status', 'sending').lt('claimed_at', new Date(Date.now() - 10 * 60_000).toISOString());

    const { data: due, error } = await admin.from('posts').select('id,attempts')
      .eq('status', 'pending').lte('scheduled_at', now).order('scheduled_at').limit(20);
    if (error) throw error;

    for (const d of due) {
      // Claim atomically so two server instances never send the same post.
      const { data: post } = await admin.from('posts')
        .update({ status: 'sending', claimed_at: new Date().toISOString(), attempts: d.attempts + 1 })
        .eq('id', d.id).eq('status', 'pending')
        .select('id,image_path,copyright,attempts,bots(id,name,api_url,tg_update_offset)')
        .maybeSingle();
      if (post) await sendOne(post);
    }
  } catch (e) {
    console.error('[scheduler] send loop failed:', e.message || e);
  } finally {
    sending = false;
  }
}

async function sendOne(post) {
  try {
    if (!post.bots) throw new Error('The bot for this post was removed.');
    const { data: blob, error } = await admin.storage.from(config.bucket).download(post.image_path);
    if (error) throw new Error(`Image missing from storage: ${error.message}`);
    const { delivered, failed } = await sendToBot(post.bots, {
      blob,
      filename: post.image_path.split('/').pop(),
      copyright: post.copyright,
      postId: post.id,
    });
    if (!delivered) throw new Error(`Not delivered: ${failed.map((f) => `${f.title}: ${f.error}`).join('; ')}`);
    // At least one community got it: mark as sent (no retry, or the others would get it twice).
    await admin.from('posts').update({
      status: 'sent',
      sent_at: new Date().toISOString(),
      delivered_to: delivered,
      error: failed.length ? `Not delivered to ${failed.map((f) => `${f.title} (${f.error})`).join(', ')}`.slice(0, 500) : null,
    }).eq('id', post.id);
    console.log(`[scheduler] sent post ${post.id} via ${post.bots.name} to ${delivered} channel${delivered === 1 ? '' : 's'}`);
  } catch (e) {
    const failed = post.attempts >= config.maxAttempts;
    await admin.from('posts')
      .update({ status: failed ? 'failed' : 'pending', error: String(e.message || e).slice(0, 500) })
      .eq('id', post.id);
    console.warn(`[scheduler] post ${post.id} attempt ${post.attempts} failed${failed ? ' (giving up)' : ''}: ${e.message}`);
  }
}

// Sent, or given up: the image is not needed any more. The text stays in History.
// An empty image_path means the image is gone. If this fails, the next round tries again.
async function dropImages() {
  try {
    const { data: done, error } = await admin.from('posts').select('id,image_path')
      .in('status', ['sent', 'failed']).neq('image_path', '').limit(100);
    if (error) throw error;
    if (!done.length) return;
    const { error: sErr } = await admin.storage.from(config.bucket).remove(done.map((p) => p.image_path));
    if (sErr) throw sErr;
    const { error: uErr } = await admin.from('posts').update({ image_path: '' }).in('id', done.map((p) => p.id));
    if (uErr) throw uErr;
  } catch (e) {
    console.error('[cleanup] images failed:', e.message || e);
  }
}

// Delete history (the row, and the image if it is still there) 3 days after sending.
async function cleanup() {
  if (cleaning) return;
  cleaning = true;
  try {
    const cutoff = new Date(Date.now() - config.keepMs).toISOString();
    const [sent, failed] = await Promise.all([
      admin.from('posts').select('id,image_path').eq('status', 'sent').lt('sent_at', cutoff).limit(500),
      admin.from('posts').select('id,image_path').eq('status', 'failed').lt('scheduled_at', cutoff).limit(500),
    ]);
    const old = [...(sent.data || []), ...(failed.data || [])];
    if (!old.length) return;
    const files = old.map((p) => p.image_path).filter(Boolean);
    if (files.length) {
      const { error: sErr } = await admin.storage.from(config.bucket).remove(files);
      if (sErr) throw sErr;
    }
    const { error } = await admin.from('posts').delete().in('id', old.map((p) => p.id));
    if (error) throw error;
    console.log(`[cleanup] deleted ${old.length} post(s) older than 3 days`);
  } catch (e) {
    console.error('[cleanup] failed:', e.message || e);
  } finally {
    cleaning = false;
  }
}

// Keep each Telegram bot's community list fresh (groups it was added to / removed from).
let syncing = false;
async function syncAll() {
  if (syncing) return;
  syncing = true;
  try {
    const { data: bots } = await admin.from('bots').select('id,name,api_url,tg_update_offset').eq('is_active', true);
    for (const b of (bots || []).filter((x) => isTelegram(x.api_url))) {
      await syncCommunities(b).catch((e) => console.warn(`[sync] ${b.name}: ${e.message}`));
    }
  } finally {
    syncing = false;
  }
}

// One full round of work. Called every minute: by the timer below on a normal
// server, or by the /cron/tick endpoint on Vercel (Supabase pg_cron calls it).
export async function runTick() {
  const started = Date.now();
  await syncAll().catch((e) => console.warn('[tick] sync failed:', e.message));
  await sendDue();
  await dropImages();
  await cleanup();
  return { ms: Date.now() - started };
}

// Normal always-on server (npm run dev / npm start): run the round every minute.
export function startScheduler() {
  runTick();
  setInterval(runTick, config.sendIntervalMs);
  console.log(`[scheduler] running every ${config.sendIntervalMs / 1000}s (send due posts, refresh channels, 3-day cleanup)`);
}
