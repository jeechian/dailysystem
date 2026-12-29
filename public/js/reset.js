import { $, api, busy } from './common.js';

// Supabase sends the user here as APP_URL/reset#access_token=...&type=recovery
const hash = new URLSearchParams(location.hash.slice(1));
const token = hash.get('access_token');
history.replaceState(null, '', '/reset'); // keep the token out of history / copied links

function bad(msg) {
  $('resetBox').hidden = true;
  $('badLink').hidden = false;
  if (msg) $('badMsg').textContent = msg;
}

if (hash.get('error')) bad(hash.get('error_description')?.replace(/\+/g, ' '));
else if (!token || hash.get('type') !== 'recovery') bad();

$('fReset').addEventListener('submit', async (e) => {
  e.preventDefault();
  const password = $('rPass').value;
  let err = '';
  if (password.length < 8) err = 'Password must be at least 8 characters.';
  else if (password !== $('rPass2').value) err = 'Passwords do not match.';
  $('rErr').textContent = err;
  if (err) return;
  try {
    await busy($('rGo'), 'Saving…', () => api('/auth/reset', { method: 'POST', body: { access_token: token, password } }));
    location.href = '/?reset=done';
  } catch (e2) {
    $('rErr').textContent = e2.message;
  }
});
