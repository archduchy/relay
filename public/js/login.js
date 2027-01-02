import { request, authState, setCsrf, ApiError, friendly, CLOCK_BEHIND } from './api.js';
import { guessDevice, say as sayLine, morphSelf, openWhole, commandBoxes } from './util.js';

// a signed-out page keeps no copy of the board (board.js CACHE) and no half-written texts (drafts.js)
try { sessionStorage.removeItem('hub-board'); sessionStorage.removeItem('hub-drafts'); } catch (e) { /* none */ }
const $ = (id) => document.getElementById(id);
const form = $('login-form');
const codeEl = $('code');
const msg = $('msg');
const card = $('card');
// every message reshapes the card in place (its outline warps to the new height) while the line opens out of a bar
const say = (n, m, err) => morphSelf('card', card, () => sayLine(n, m, err));
openWhole(card);
commandBoxes(card);
// the hub's own window signs itself in (desktop/hub_side.py): it opens this page as /login.html#window and shows the
// form only when that did not work. It then says so by taking the #window away; without a word from it, after 100 s
const WINDOW = '#window';
const signingIn = () => location.hash === WINDOW && !!window.pywebview;
if (signingIn()) {
  document.body.classList.add('signing');
  const shut = () => {
    if (!document.body.classList.contains('signing')) return;
    document.body.classList.remove('signing');
    history.replaceState(null, '', location.pathname);
    codeEl.focus();
  };
  addEventListener('hashchange', () => { if (!signingIn()) shut(); });
  setTimeout(shut, 100000);
  setTimeout(() => { document.querySelector('.login-busy p').textContent = 'Waiting for a new code. This takes up to 30 seconds.'; }, 5000);
}
let lockTimer = null;
let pollTimer = null;
let lockUntil = 0;

$('device').value = guessDevice(navigator.userAgent);

function go() {
  // a link to a session (link.js) was opened before signing in: there; else
  if (/^#s=[\w-]{1,64}$/.test(location.hash)) return void location.replace('/' + location.hash);
  location.replace('/usage.html'); // the first tab
}

function updateSubmit() {
  const locked = lockUntil > Date.now() || pollTimer !== null;
  card.classList.toggle('locked', lockUntil > Date.now());
  $('submit').disabled = locked || !/^\d{7}$/.test(codeEl.value);
}

function startLock(sec) {
  lockUntil = Date.now() + sec * 1000;
  clearInterval(lockTimer);
  // the seconds count for the eye only: a screen reader is told once, not every second
  msg.setAttribute('aria-live', 'polite');
  setTimeout(() => { if (lockTimer) msg.setAttribute('aria-live', 'off'); }, 900);
  const tick = () => {
    const left = Math.ceil((lockUntil - Date.now()) / 1000);
    if (left <= 0) {
      clearInterval(lockTimer);
      lockTimer = null;
      msg.setAttribute('aria-live', 'polite');
      say(msg, 'You can try again now.');
    } else {
      say(msg, 'Too many wrong codes. Try again in ' + left + ' s.', true);
    }
    updateSubmit();
  };
  tick();
  if (lockUntil > Date.now()) lockTimer = setInterval(tick, 1000);
}

function startPolling() {
  const WAIT = 'Waiting for approval on a signed-in device…';
  let away = false;
  say(msg, WAIT);
  codeEl.disabled = true;
  pollTimer = setInterval(async () => {
    try {
      const s = await authState();
      if (s.authenticated) {
        clearInterval(pollTimer);
        go();
      } else if (away) { away = false; say(msg, WAIT); }
    } catch (e) {
      if (!away) { away = true; say(msg, friendly(e) + ' Still waiting for approval.', true); }
    }
  }, 3000);
  updateSubmit();
}

codeEl.addEventListener('input', () => {
  codeEl.value = codeEl.value.replace(/\D/g, '').slice(0, 7);
  codeEl.classList.remove('bad');
  updateSubmit();
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('submit').disabled || !/^\d{7}$/.test(codeEl.value)) return;
  $('submit').disabled = true;
  say(msg, 'Checking…');
  try {
    const res = await request(
      'POST',
      '/api/auth/login',
      { code: codeEl.value, deviceName: $('device').value.trim() || 'Unnamed device', remember: $('remember').checked,
        ...(window.pywebview ? { window: true } : {}) }, // in the hub's own window the sign-in stays in memory only
      { noRedirect: true }
    );
    if (res && res.pending) return startPolling();
    if (res && res.csrfToken) setCsrf(res.csrfToken);
    go();
  } catch (err) {
    codeEl.value = '';
    if (err instanceof ApiError && err.status === 401) { codeEl.classList.add('bad'); say(msg, err.code === 'clock_behind' ? CLOCK_BEHIND : "That code didn't work. Each code works only once: if you just used it, wait for the next one.", true); }
    else if (err instanceof ApiError && err.status === 429) startLock(Number(err.data.retryAfterSec) || 60);
    else say(msg, friendly(err), true);
    updateSubmit();
    codeEl.focus();
  }
});

(async () => {
  try {
    const s = await authState();
    if (s.authenticated) return signingIn() ? undefined : go(); // the window goes to the tab it was on itself
    if (s.lockedForSec > 0) startLock(s.lockedForSec);
  } catch (e) {
    say(msg, friendly(e), true);
  }
  updateSubmit();
})();
