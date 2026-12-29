// Checks that Supabase is set up correctly: runs create / read / update / delete
// on every table and the storage bucket, using a temporary test user, then cleans up.
// Run: npm run check:db
import { admin } from '../src/supabase.js';
import { config } from '../src/config.js';

const steps = [];
const ok = (msg) => { steps.push(msg); console.log(`  ✓ ${msg}`); };
const must = ({ data, error }, what) => {
  if (error) throw new Error(`${what}: ${error.message}${error.hint ? ` (${error.hint})` : ''}`);
  return data;
};

// 1x1 transparent PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

let userId, imagePath;
console.log(`\nChecking Supabase at ${config.supabaseUrl}\n`);
try {
  // auth (admin API = service role key works)
  const email = `check-db-${Date.now()}@example.com`;
  userId = must(await admin.auth.admin.createUser({ email, password: crypto.randomUUID(), email_confirm: true }), 'Create test user').user.id;
  ok('Service role key works (created a temporary test user)');

  // profiles trigger
  const profile = must(await admin.from('profiles').select('id').eq('id', userId).maybeSingle(), 'Read profiles');
  if (!profile) throw new Error('profiles row was not created: the on_auth_user_created trigger is missing. Run supabase/schema.sql.');
  ok('profiles: trigger created a row for the new user');

  // bots CRUD
  const bot = must(await admin.from('bots').insert({
    user_id: userId, name: 'Check bot', api_url: 'https://example.com/hook',
  }).select().single(), 'Create bot');
  ok('bots: create');
  must(await admin.from('bots').select('*').eq('id', bot.id).single(), 'Read bot');
  ok('bots: read');
  const upd = must(await admin.from('bots').update({ name: 'Check bot (edited)' }).eq('id', bot.id).select().single(), 'Update bot');
  if (upd.name !== 'Check bot (edited)') throw new Error('Bot update did not save');
  ok(`bots: update (updated_at ${upd.updated_at !== bot.updated_at ? 'changed' : 'unchanged'})`);

  // bot_communities
  must(await admin.from('bot_communities').insert({ bot_id: bot.id, chat_id: '-100123', title: 'Check group', type: 'supergroup' }), 'Create bot community');
  const comms = must(await admin.from('bots').select('bot_communities(title)').eq('id', bot.id).single(), 'Read bot communities');
  if (comms.bot_communities.length !== 1) throw new Error('bot_communities join did not return the row');
  ok('bot_communities: create + read (via bot)');

  // storage
  imagePath = `${userId}/check.png`;
  must(await admin.storage.from(config.bucket).upload(imagePath, PNG, { contentType: 'image/png' }), `Upload to bucket "${config.bucket}"`);
  ok(`storage: upload to "${config.bucket}"`);
  const signed = must(await admin.storage.from(config.bucket).createSignedUrl(imagePath, 60), 'Signed URL');
  const r = await fetch(signed.signedUrl);
  if (!r.ok) throw new Error(`Signed URL returned ${r.status}`);
  ok('storage: signed URL can be opened');

  // posts CRUD
  const post = must(await admin.from('posts').insert({
    user_id: userId, bot_id: bot.id, image_path: imagePath, copyright: '© check', scheduled_at: new Date(Date.now() + 864e5).toISOString(),
  }).select().single(), 'Create post');
  ok(`posts: create (status = ${post.status})`);
  must(await admin.from('posts').select('*, bots(name)').eq('id', post.id).single(), 'Read post with bot');
  ok('posts: read (with bot join)');
  must(await admin.from('posts').update({ status: 'sent', sent_at: new Date().toISOString() }).eq('id', post.id), 'Update post');
  ok('posts: update (mark as sent)');
  const badStatus = await admin.from('posts').update({ status: 'nonsense' }).eq('id', post.id);
  if (!badStatus.error) throw new Error('status check constraint is missing');
  ok('posts: status constraint rejects bad values');
  must(await admin.from('posts').delete().eq('id', post.id), 'Delete post');
  ok('posts: delete');

  must(await admin.storage.from(config.bucket).remove([imagePath]), 'Remove image');
  imagePath = null;
  ok('storage: delete');
  must(await admin.from('bots').delete().eq('id', bot.id), 'Delete bot');
  ok('bots: delete');

  console.log(`\nAll ${steps.length} checks passed. The database is ready.\n`);
} catch (e) {
  console.error(`\n  ✗ ${e.message}\n`);
  if (/relation .* does not exist|Could not find the table/i.test(e.message)) console.error('  → Run supabase/schema.sql in the Supabase SQL Editor.\n');
  if (/Bucket not found/i.test(e.message)) console.error('  → The post-images bucket is missing. Run supabase/schema.sql.\n');
  if (/Invalid API key|JWT/i.test(e.message)) console.error('  → Check SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.\n');
  process.exitCode = 1;
} finally {
  if (imagePath) await admin.storage.from(config.bucket).remove([imagePath]);
  if (userId) await admin.auth.admin.deleteUser(userId); // cascades to profiles/bots/posts
}
