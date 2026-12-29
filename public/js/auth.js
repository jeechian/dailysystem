import { $, api, toast, busy } from './common.js';

function showForgot(on) {
  $('authForm').hidden = on;
  $('forgotBox').hidden = !on;
  if (on) {
    $('fEmail').value = $('aEmail').value;
    $('fOk').hidden = true;
    $('fErr').textContent = '';
    $('fEmail').focus();
  }
}

$('toForgot').onclick = () => showForgot(true);
$('backAuth').onclick = () => showForgot(false);

$('fAuth').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('aEmail').value.trim();
  const password = $('aPass').value;
  let err = '';
  if (!/^\S+@\S+\.\S+$/.test(email)) err = 'Enter a valid email address.';
  else if (!password) err = 'Enter your password.';
  $('aErr').textContent = err;
  if (err) return;
  try {
    await busy($('aGo'), 'Signing in…', () => api('/auth/login', { method: 'POST', body: { email, password } }));
    location.href = '/app';
  } catch (e2) {
    $('aErr').textContent = e2.message;
  }
});

$('fForgot').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('fEmail').value.trim();
  if (!/^\S+@\S+\.\S+$/.test(email)) return ($('fErr').textContent = 'Enter a valid email address.');
  $('fErr').textContent = '';
  try {
    await busy($('fGo'), 'Sending…', () => api('/auth/forgot', { method: 'POST', body: { email } }));
    $('fOk').hidden = false;
  } catch (e2) {
    $('fErr').textContent = e2.message;
  }
});

// Coming back from the reset page
if (new URLSearchParams(location.search).get('reset') === 'done') {
  toast('Password changed', 'Sign in with your new password.');
  history.replaceState(null, '', '/');
}

