import { $, esc, api, toast, fmt, dur, busy } from './common.js';

const PAGES = ['schedule', 'bots', 'history', 'account'];
const S = { page: 'schedule', bots: [], pending: [], history: [], keepMs: 3 * 864e5, file: null, editBot: null };
const pad = (n) => String(n).padStart(2, '0');
const toLocalInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const tomorrow8 = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 8, 0); };

// ---------- navigation ----------
function show(page) {
  if (!PAGES.includes(page)) page = 'schedule';
  S.page = page;
  for (const p of PAGES) $(`page-${p}`).hidden = p !== page;
  document.querySelectorAll('[data-nav]').forEach((b) =>
    b.dataset.nav === page ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (location.hash.slice(1) !== page) history.replaceState(null, '', `#${page}`);
  if (page === 'history') loadHistory();
}
document.querySelectorAll('[data-nav]').forEach((b) => (b.onclick = () => show(b.dataset.nav)));
addEventListener('hashchange', () => show(location.hash.slice(1)));

// ---------- dialog ----------
const dlg = $('dlg');
function openDialog(html) {
  dlg.innerHTML = html;
  dlg.showModal();
}
dlg.addEventListener('click', (e) => {
  if (e.target === dlg || e.target.closest('[data-close]')) dlg.close();
});
function confirmDialog(title, text, okLabel) {
  return new Promise((resolve) => {
    openDialog(`<h3 class="mb-2 text-xl">${esc(title)}</h3><p>${esc(text)}</p>
      <div class="mt-5 flex justify-end gap-2.5 max-sm:[&>*]:flex-1"><button class="btn" data-close>Cancel</button><button class="btn btn-pri" id="dlgOk">${esc(okLabel)}</button></div>`);
    $('dlgOk').onclick = () => { dlg.close(); resolve(true); };
    dlg.addEventListener('close', () => resolve(false), { once: true });
  });
}

// ---------- rendering ----------
const card = (p, right, extra) => `
  <div class="grid items-center gap-4 rounded-[14px] border border-line p-3.5 sm:grid-cols-[minmax(0,1fr)_auto]">
    <div class="min-w-0">
      <div class="truncate font-semibold">${esc(p.copyright)}</div>
      <div class="mt-0.5 flex flex-wrap gap-x-3.5 gap-y-1 text-sm text-mut"><span>${extra.when}</span><span>${esc(p.bot?.name || 'Removed bot')} → ${extra.where}</span></div>
      ${extra.below}
    </div>
    <div class="flex gap-1.5 max-sm:[&>*]:flex-1">${right}</div>
  </div>`;

function whereText(bot) {
  if (!bot) return '';
  if (!bot.telegram) return 'all its channels';
  const n = bot.communities.length;
  return n ? `${n} channel${n === 1 ? '' : 's'}` : 'no channels yet';
}

function renderPending() {
  $('cPend').textContent = S.pending.length || '';
  $('pendList').innerHTML = S.pending.length
    ? S.pending.map((p) => card(p,
        `<button class="btn btn-sm" data-view="${p.id}">View</button>` +
        (p.status === 'pending' ? `<button class="btn btn-sm btn-bad" data-del="${p.id}">Delete</button>` : ''),
        {
          when: esc(fmt(p.scheduled_at)),
          where: esc(whereText(p.bot)),
          below: `<div class="mt-1.5 flex flex-wrap gap-2">${p.status === 'sending'
            ? '<span class="pill bg-acc-soft text-acc">Sending now…</span>'
            : `<span class="pill bg-acc-soft text-acc">${new Date(p.scheduled_at) > Date.now() ? `Sends in ${dur(new Date(p.scheduled_at) - Date.now())}` : 'Time reached · press Refresh'}</span>`}
            ${p.attempts && p.error ? `<span class="pill bg-warn/15 text-warn" title="${esc(p.error)}">Retrying (${p.attempts}/3)</span>` : ''}</div>`,
        })).join('')
    : '<div class="rounded-[14px] border border-dashed border-line p-7 text-center text-mut">No scheduled posts. Add one with the form.</div>';
}

function renderHistory() {
  $('cHist').textContent = S.history.length || '';
  $('histList').innerHTML = S.history.length
    ? S.history.map((p) => {
        const sentAt = p.sent_at || p.scheduled_at;
        const age = Date.now() - new Date(sentAt);
        const left = S.keepMs - age;
        const failed = p.status === 'failed';
        return card(p, `<button class="btn btn-sm" data-view="${p.id}">View</button>`, {
          when: `${failed ? 'Failed' : 'Sent'} ${esc(fmt(sentAt))}`,
          where: failed ? 'not delivered' : esc(p.bot?.telegram ? `${p.delivered_to} channel${p.delivered_to === 1 ? '' : 's'}` : 'its channels'),
          below: `<div class="mt-1.5">${failed
              ? `<span class="pill bg-bad/10 text-bad" title="${esc(p.error || '')}">Not delivered · deletes in ${dur(left)}</span>`
              : `<span class="pill ${left < 864e5 ? 'bg-warn/15 text-warn' : 'bg-ok/10 text-ok'}">Delivered · deletes in ${dur(left)}</span>`}</div>
            <div class="mt-2 h-1.5 max-w-80 overflow-hidden rounded-full bg-pan"><i class="block h-full bg-warn" style="width:${Math.min(100, (age / S.keepMs) * 100)}%"></i></div>`,
        });
      }).join('')
    : '<div class="rounded-[14px] border border-dashed border-line p-7 text-center text-mut">Nothing sent in the last 3 days.</div>';
}

function ago(t) {
  if (!t) return 'not checked yet';
  const ms = Date.now() - new Date(t);
  return ms < 60_000 ? 'checked just now' : `checked ${dur(ms)} ago`;
}
const dateOnly = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

function channelList(b) {
  if (!b.telegram) {
    return `<p class="text-sm text-mut">This is your own webhook: it shares each post to its channels itself.</p>`;
  }
  const n = b.communities.length;
  const head = `<div class="mb-2 flex flex-wrap items-center justify-between gap-2">
      <b class="text-sm">Channels (${n})</b>
      <span class="text-xs text-mut">${esc(ago(b.communities_synced_at))}</span>
    </div>`;
  const addForm = `<form class="mt-2.5 flex gap-2" data-addch="${esc(b.id)}">
      <input class="field min-h-10 flex-1 py-2 text-sm" name="channel" placeholder="Add channel: @username, t.me link or ID" autocomplete="off" aria-label="Add channel">
      <button class="btn btn-sm min-h-10">Add</button>
    </form>`;
  if (!n) {
    return `${head}<p class="rounded-[10px] bg-warn/10 px-3 py-2.5 text-sm text-warn">Not in any channel yet. Make the bot an admin of your channel, then press Refresh, or type the channel below.</p>${addForm}`;
  }
  return `${head}<ul class="divide-y divide-line rounded-[10px] border border-line">${b.communities.map((c) => `
      <li class="flex items-center gap-3 px-3 py-2.5">
        <svg class="size-5 shrink-0 text-acc" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 11v2a1 1 0 0 0 1 1h2l5 4V6L7 10H5a1 1 0 0 0-1 1zM16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12"/></svg>
        <div class="min-w-0 flex-1">
          <div class="truncate font-medium">${esc(c.title || 'Untitled channel')}</div>
          <div class="truncate text-xs text-mut">${esc(c.chat_id)}${c.type && c.type !== 'channel' ? ' · group' : ''}</div>
        </div>
        <span class="shrink-0 text-xs text-mut max-sm:hidden">added ${esc(dateOnly(c.joined_at))}</span>
        <button class="btn btn-sm btn-bad min-h-8 px-2" data-rmch="${esc(b.id)}|${esc(c.chat_id)}" aria-label="Stop posting to ${esc(c.title || c.chat_id)}" title="Stop posting here">✕</button>
      </li>`).join('')}</ul>${addForm}`;
}

function renderBots() {
  $('cBots').textContent = S.bots.length || '';
  $('refreshAll').hidden = !S.bots.some((b) => b.telegram);
  $('botList').innerHTML = S.bots.length
    ? S.bots.map((b) => `
      <div class="rounded-[14px] border border-line p-3.5">
        <div class="grid grid-cols-[44px_minmax(0,1fr)] items-center gap-3.5 sm:grid-cols-[44px_minmax(0,1fr)_auto]">
          <div class="grid size-11 place-items-center rounded-xl bg-acc font-bold text-white">${esc(b.name[0]?.toUpperCase() || 'B')}</div>
          <div>
            <b>${esc(b.name)}</b> <span class="pill bg-ok/10 text-ok">Schedule bot · active</span>
            <div class="text-[13px] break-all text-mut">${esc(b.api_url.replace(/(\/bot\d+:)[^/]+/, '$1••••••'))}</div>
            <div class="text-sm text-mut">${b.queued} post${b.queued === 1 ? '' : 's'} queued</div>
          </div>
          <div class="col-span-full flex gap-1.5 sm:col-span-1 max-sm:[&>*]:flex-1">
            ${b.telegram ? `<button class="btn btn-sm" data-refresh="${b.id}">Refresh</button>` : ''}
            <button class="btn btn-sm" data-editbot="${b.id}">Edit</button>
            <button class="btn btn-sm btn-bad" data-rmbot="${b.id}">Remove</button>
          </div>
        </div>
        <div class="mt-3.5 border-t border-line pt-3.5">${channelList(b)}</div>
      </div>`).join('')
    : '<div class="rounded-[14px] border border-dashed border-line p-7 text-center text-mut">No bots yet. Add one to start scheduling.</div>';

  const sel = $('pBot');
  const keep = sel.value;
  sel.innerHTML = S.bots.length
    ? S.bots.map((b) => `<option value="${esc(b.id)}">${esc(b.name)} — ${esc(whereText(b))}</option>`).join('')
    : '<option value="">Add a bot first</option>';
  if (S.bots.some((b) => b.id === keep)) sel.value = keep;
}

// ---------- loading ----------
async function loadBots() {
  S.bots = (await api('/api/bots')).bots;
  renderBots();
}
async function loadPending() {
  const r = await api('/api/posts?status=pending');
  S.pending = r.posts;
  S.keepMs = r.keep_ms;
  renderPending();
}
async function loadHistory() {
  const r = await api('/api/posts?status=history');
  S.history = r.posts;
  renderHistory();
}
const safe = (fn) => fn().catch((e) => toast('Could not load', e.message, 'bad'));

// ---------- refresh (only when asked: nothing is downloaded while a page is just open) ----------
document.querySelectorAll('[data-reload]').forEach((b) => (b.onclick = async () => {
  try {
    await busy(b, 'Refreshing…', () => Promise.all([loadPending(), loadHistory(), loadBots()]));
  } catch (e) {
    toast('Could not refresh', e.message, 'bad');
  }
}));

// The image is downloaded only when View is pressed. The link is kept, so pressing View
// again shows the browser's own copy. (Links work for an hour.)
const imageLinks = new Map();
async function showPostImage(id, box) {
  try {
    let link = imageLinks.get(id);
    if (!link || Date.now() - link.at > 50 * 60_000) {
      link = { url: (await api(`/api/posts/${encodeURIComponent(id)}/image`)).image_url, at: Date.now() };
      imageLinks.set(id, link);
    }
    const img = new Image();
    img.alt = 'Image of this post';
    img.className = 'w-full';
    img.onload = () => box.replaceChildren(img);
    img.onerror = () => { imageLinks.delete(id); box.textContent = 'The image could not be loaded.'; };
    img.src = link.url;
  } catch (e) {
    box.textContent = e.message;
  }
}

// ---------- view / delete posts ----------
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  const { view, del, editbot, rmbot, refresh, rmch } = t.dataset;

  if (rmch) {
    const [botId, chatId] = rmch.split('|');
    const ch = S.bots.find((b) => b.id === botId)?.communities.find((c) => c.chat_id === chatId);
    if (!(await confirmDialog(`Stop posting to ${ch?.title || 'this channel'}?`, 'Scheduled posts from this bot will no longer go there. The bot stays in the channel on Telegram; add it back here any time.', 'Stop posting'))) return;
    try {
      await api(`/api/bots/${encodeURIComponent(botId)}/channels/${encodeURIComponent(chatId)}`, { method: 'DELETE' });
      safe(loadBots);
    } catch (e2) {
      toast('Could not remove', e2.message, 'bad');
    }
  }

  if (t.id === 'refreshAll') {
    const tg = S.bots.filter((b) => b.telegram);
    let total = 0;
    const errors = [];
    await busy(t, 'Checking…', async () => {
      for (const b of tg) {
        try {
          total += (await api(`/api/bots/${encodeURIComponent(b.id)}/refresh`, { method: 'POST' })).count;
        } catch (e2) {
          errors.push(`${b.name}: ${e2.message}`);
        }
      }
    });
    if (errors.length) toast('Some bots could not refresh', errors.join(' · '), 'bad');
    else toast('Channels updated', `${tg.length} bot${tg.length === 1 ? '' : 's'}, ${total} channel${total === 1 ? '' : 's'} in total.`);
    safe(loadBots);
  }

  if (refresh) {
    try {
      const r = await busy(t, 'Checking…', () => api(`/api/bots/${encodeURIComponent(refresh)}/refresh`, { method: 'POST' }));
      toast('Channels updated', `This bot is in ${r.count} channel${r.count === 1 ? '' : 's'}.`);
      safe(loadBots);
    } catch (e2) {
      toast('Could not refresh', e2.message, 'bad');
    }
  }

  if (view) {
    const p = [...S.pending, ...S.history].find((x) => x.id === view);
    if (!p) return;
    const sent = p.status === 'sent' || p.status === 'failed';
    openDialog(`${sent ? '' : '<div id="viewImg" class="mb-3.5 grid min-h-40 place-items-center overflow-hidden rounded-xl bg-pan text-sm text-mut">Loading image…</div>'}
      <h3 class="mb-2 text-xl">${sent ? (p.status === 'failed' ? 'Not delivered' : 'Sent post') : 'Scheduled post'}</h3>
      <p class="whitespace-pre-wrap">${esc(p.copyright)}</p>
      <p class="hint">${sent ? 'Sent' : 'Sends'} ${esc(fmt(p.sent_at || p.scheduled_at))} via ${esc(p.bot?.name || '—')} to ${esc(sent && p.bot?.telegram ? `${p.delivered_to} channel${p.delivered_to === 1 ? '' : 's'}` : whereText(p.bot))}</p>
      ${!sent && p.bot?.communities?.length ? `<p class="hint">${p.bot.communities.map(esc).join(' · ')}</p>` : ''}
      ${p.error ? `<p class="mt-2 text-sm text-bad">${esc(p.error)}</p>` : ''}
      <div class="mt-5 flex justify-end gap-2.5 max-sm:[&>*]:flex-1"><button class="btn" data-close>Close</button>
      ${p.status === 'pending' ? `<button class="btn btn-bad" data-del="${esc(p.id)}">Delete</button>` : ''}</div>`);
  }

  if (view && $('viewImg')) showPostImage(view, $('viewImg'));

  if (del) {
    if (dlg.open) dlg.close();
    if (!(await confirmDialog('Delete this scheduled post?', 'The image and copyright will be removed and the bot will not send it.', 'Delete post'))) return;
    try {
      await api(`/api/posts/${encodeURIComponent(del)}`, { method: 'DELETE' });
      toast('Deleted', 'The scheduled post and its image were removed.');
    } catch (e2) {
      toast('Could not delete', e2.message, 'bad');
    }
    safe(loadPending);
    safe(loadBots);
  }

  if (editbot) {
    const b = S.bots.find((x) => x.id === editbot);
    if (!b) return;
    S.editBot = b.id;
    $('bName').value = b.name;
    $('bApi').value = b.api_url;
    botMode();
    $('bName').focus();
    $('fBot').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  if (rmbot) {
    const b = S.bots.find((x) => x.id === rmbot);
    if (!(await confirmDialog(`Remove ${b?.name || 'this bot'}?`, 'Posts already sent keep their history. You cannot remove a bot that still has scheduled posts.', 'Remove bot'))) return;
    try {
      await api(`/api/bots/${encodeURIComponent(rmbot)}`, { method: 'DELETE' });
      if (S.editBot === rmbot) resetBot();
      toast('Bot removed');
      safe(loadBots);
    } catch (e2) {
      toast('Could not remove', e2.message, 'bad');
    }
  }
});

// ---------- add channel by name ----------
document.addEventListener('submit', async (e) => {
  const f = e.target.closest('[data-addch]');
  if (!f) return;
  e.preventDefault();
  const channel = f.channel.value.trim();
  if (!channel) return f.channel.focus();
  try {
    const r = await busy(f.querySelector('button'), 'Adding…', () =>
      api(`/api/bots/${encodeURIComponent(f.dataset.addch)}/channels`, { method: 'POST', body: { channel } }));
    toast('Channel added', `Posts will also go to ${r.channel.title}.`);
    safe(loadBots);
  } catch (e2) {
    toast('Could not add channel', e2.message, 'bad');
  }
});

// ---------- new post ----------
const drop = $('drop');
// Make any image fit Telegram + Vercel: long side <= 2560 px (the most Telegram shows),
// file <= 3.5 MB. Images that already fit are sent untouched.
const MAX_SIDE = 2560;
const MAX_BYTES = 3.5 * 1024 * 1024;
async function prepareImage(file) {
  let bmp;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    throw new Error('This browser cannot read that image (e.g. iPhone HEIC). Save or share it as JPG/PNG and try again.');
  }
  const { width: w0, height: h0 } = bmp;
  if (Math.max(w0, h0) / Math.min(w0, h0) > 20) {
    bmp.close?.();
    throw new Error('This image is too long and thin for Telegram (width/height ratio over 20). Crop it and try again.');
  }
  if (/^image\/(jpeg|png)$/.test(file.type) && file.size <= MAX_BYTES && Math.max(w0, h0) <= MAX_SIDE) {
    bmp.close?.();
    return file; // already fits: upload the original
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(w0, h0));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w0 * scale));
  canvas.height = Math.max(1, Math.round(h0 * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // transparent areas become white, like Telegram shows them
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  let out = null;
  for (const q of [0.92, 0.85, 0.75, 0.65, 0.5]) {
    out = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', q));
    if (out && out.size <= MAX_BYTES) break;
  }
  if (!out) throw new Error('Could not prepare the image. Try another image.');
  return out;
}

function pickFile(f) {
  if (!f) return;
  if (!f.type.startsWith('image/') && !/\.(heic|heif)$/i.test(f.name)) return toast('Not an image', 'Choose a photo or image file.', 'bad');
  S.file = f;
  if ($('dropImg').src) URL.revokeObjectURL($('dropImg').src);
  $('dropImg').src = URL.createObjectURL(f);
  $('dropImg').hidden = false;
  $('dropText').hidden = true;
}
function clearFile() {
  S.file = null;
  if ($('dropImg').src) URL.revokeObjectURL($('dropImg').src);
  $('dropImg').removeAttribute('src');
  $('dropImg').hidden = true;
  $('dropText').hidden = false;
  $('pFile').value = '';
}
$('pFile').onchange = (e) => pickFile(e.target.files[0]);
drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('pFile').click(); } };
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('border-acc'); };
drop.ondragleave = () => drop.classList.remove('border-acc');
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('border-acc'); pickFile(e.dataTransfer.files[0]); };

$('fPost').addEventListener('submit', async (e) => {
  e.preventDefault();
  const copyright = $('pCr').value.trim();
  const when = new Date($('pAt').value);
  const bot = $('pBot').value;
  let err = '';
  if (!S.file) err = 'Choose an image.';
  else if (!copyright) err = 'Add the copyright text.';
  else if (Number.isNaN(when.getTime())) err = 'Pick a date and time.';
  else if (when <= new Date()) err = 'Pick a time in the future.';
  else if (!bot) err = 'Add a bot first (Bots tab).';
  $('pErr').textContent = err;
  if (err) return;

  try {
    await busy($('pGo'), 'Uploading…', async () => {
      // 1. resize if needed, 2. upload to our own site, 3. save the post
      const image = await prepareImage(S.file);
      const up = await api('/api/posts/image', { method: 'POST', blob: image });
      await api('/api/posts', {
        method: 'POST',
        body: { image_path: up.path, copyright, scheduled_at: when.toISOString(), bot_id: bot },
      });
    });
    toast('Scheduled', `Will send ${fmt(when)}.`);
    clearFile();
    $('pCr').value = '';
    $('pAt').value = toLocalInput(tomorrow8());
    safe(loadPending);
    safe(loadBots);
  } catch (e2) {
    $('pErr').textContent = e2.message;
  }
});

// ---------- bots ----------
function botMode() {
  const editing = Boolean(S.editBot);
  $('bHead').textContent = editing ? 'Edit bot' : 'Add a bot';
  $('bSave').textContent = editing ? 'Save changes' : 'Save bot';
  $('bCancel').hidden = !editing;
  $('bErr').textContent = '';
  $('bOk').hidden = true;
}
function resetBot() {
  S.editBot = null;
  $('bName').value = $('bApi').value = '';
  botMode();
}
$('bCancel').onclick = resetBot;
const botBody = () => ({ name: $('bName').value.trim(), api_url: $('bApi').value.trim() });

$('bTest').onclick = async () => {
  const b = botBody();
  $('bOk').hidden = true;
  if (!b.api_url) return ($('bErr').textContent = 'Enter the bot token or HTTP API URL first.');
  $('bErr').textContent = '';
  try {
    const r = await busy($('bTest'), 'Testing…', () => api('/api/bots/test', { method: 'POST', body: b }));
    $('bOk').textContent = `✓ ${r.message}`;
    $('bOk').hidden = false;
  } catch (e) {
    $('bErr').textContent = e.message;
  }
};

$('fBot').addEventListener('submit', async (e) => {
  e.preventDefault();
  const b = botBody();
  let err = '';
  if (!b.name) err = 'Give the bot a name.';
  else if (!b.api_url) err = 'Enter the bot token or HTTP API URL.';
  $('bErr').textContent = err;
  if (err) return;
  try {
    const editing = S.editBot;
    await busy($('bSave'), 'Saving…', () =>
      editing
        ? api(`/api/bots/${encodeURIComponent(editing)}`, { method: 'PUT', body: b })
        : api('/api/bots', { method: 'POST', body: b }));
    toast(editing ? 'Bot updated' : 'Bot saved', `${b.name} will post to every channel it is in.`);
    resetBot();
    safe(loadBots);
  } catch (e2) {
    $('bErr').textContent = e2.message;
  }
});

// ---------- password ----------
$('fPw').addEventListener('submit', async (e) => {
  e.preventDefault();
  const current = $('pw0').value, next = $('pw1').value;
  let err = '';
  if (!current) err = 'Enter your current password.';
  else if (next.length < 8) err = 'New password must be at least 8 characters.';
  else if (next !== $('pw2').value) err = 'New passwords do not match.';
  $('pwErr').textContent = err;
  if (err) return;
  try {
    await busy($('pwGo'), 'Updating…', () => api('/api/password', { method: 'POST', body: { current, next } }));
    ['pw0', 'pw1', 'pw2'].forEach((i) => ($(i).value = ''));
    toast('Password updated', 'Use your new password next time you sign in.');
  } catch (e2) {
    $('pwErr').textContent = e2.message;
  }
});

$('signOut').onclick = async () => {
  await api('/auth/logout', { method: 'POST' }).catch(() => {});
  location.href = '/';
};

// ---------- start ----------
$('pAt').value = toLocalInput(tomorrow8());
show(location.hash.slice(1) || 'schedule');
safe(async () => {
  const me = await api('/api/me');
  $('me').textContent = me.email;
  $('sEmail').textContent = me.email;
});
safe(loadBots);
safe(loadPending);
if (S.page !== 'history') safe(loadHistory);

// Keep the countdowns right. This only redraws the page, it downloads nothing.
setInterval(renderPending, 60_000);
