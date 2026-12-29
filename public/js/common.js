export const $ = (id) => document.getElementById(id);

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export async function api(path, { method = 'GET', body, form, blob } = {}) {
  const opts = { method, credentials: 'same-origin', headers: { 'X-Requested-With': 'fetch' } };
  if (blob) {
    opts.headers['Content-Type'] = blob.type;
    opts.body = blob;
  } else if (form) opts.body = form;
  else if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new Error('Cannot reach the server. Check your connection.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path.startsWith('/api/')) {
    location.href = '/';
    throw new Error('Please sign in again.');
  }
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

export function toast(title, msg = '', kind = 'ok') {
  let box = $('toasts');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toasts';
    box.setAttribute('aria-live', 'polite');
    box.className = 'fixed right-4 bottom-4 z-50 flex max-w-[min(380px,calc(100vw-32px))] flex-col gap-2 max-md:bottom-24';
    document.body.append(box);
  }
  const el = document.createElement('div');
  el.className = `rounded-xl px-4 py-3 text-sm text-white shadow-lg ${kind === 'bad' ? 'bg-bad' : 'bg-ink'}`;
  el.innerHTML = `<b class="block">${esc(title)}</b>${esc(msg)}`;
  box.append(el);
  setTimeout(() => el.remove(), 4500);
}

export const fmt = (t) =>
  new Date(t).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function dur(ms) {
  ms = Math.max(0, ms);
  const d = Math.floor(ms / 864e5), h = Math.floor((ms % 864e5) / 36e5), m = Math.floor((ms % 36e5) / 6e4);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

// Disable a button while an async action runs.
export async function busy(btn, label, fn) {
  const old = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = label;
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    btn.innerHTML = old;
  }
}
