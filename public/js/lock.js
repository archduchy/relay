// The screen lock of one device (docs/features-build.md G35). The hub locks it: after its minutes without use, or at
// "Lock this screen now"; from then on it answers nothing but "locked". The page then
// - takes everything out of the document (the other tabs' views, dialogs, menus and toasts with it), out of the title
//   and out of sessionStorage, stops its timers and drops every answer still under way;
// - shows a code box in the look of the sign-in page.
// Half-written texts and the place he was at are kept in this file's memory alone, on no page and in no storage. They go
// back into sessionStorage once the code was right, and the page loads anew at the same address. A locked page that is
// reloaded or closed loses them.
// Only functions at the top level: api.js and this file import each other.
import { request, authState, setCsrf, forget, toLogin, friendly, CLOCK_BEHIND } from './api.js';
import { el, say, morphSelf, openWhole, command, toast, logo, commandBox } from './util.js';
import { fault, works, noStore } from './fault.js';

let on = false;
export const isLocked = () => on;

// ---------- what is put aside (in memory) ----------
let keepers = null, aside = null, opened = false;
/** fn() -> { <sessionStorage key>: text or null }: what the board wants back after the code. */
export function onLockKeep(fn) { keepers = fn; }
/** The hub's answer to something sent before the lock came after it: `change({ replies, ask, answers })` brings the
 *  half-written texts that are put aside (drafts.js) up to date. */
export function changeAside(change) {
  if (!aside) return;
  let kept = null;
  try { kept = JSON.parse(aside['hub-drafts'] || 'null'); } catch (e) { return void fault('half-written texts', new Error('damaged')); } // (not `e`: its words quote the text)
  const d = { replies: {}, ask: '', answers: {}, ...kept };
  change(d);
  aside['hub-drafts'] = d.ask || Object.keys(d.replies).length || Object.keys(d.answers).length ? JSON.stringify(d) : null;
  if (opened) putBack();
}
/** A reply went out: its text leaves the box it was written in, unless something else stands there by now. */
export function sentAside(id, text) { changeAside((d) => { if ((d.replies[id] || '').trim() === text) delete d.replies[id]; }); }
function putBack() {
  try { for (const [k, v] of Object.entries(aside)) { if (v) sessionStorage.setItem(k, v); else sessionStorage.removeItem(k); } } catch (e) { noStore(e); } // the page opens without them
}

// ---------- the other tabs of this browser share the sign-in, so they share the lock ----------
let chan = null;
function channel() {
  if (chan || typeof BroadcastChannel === 'undefined') return chan;
  chan = new BroadcastChannel('hub-screen');
  chan.onmessage = (e) => {
    if (e.data === 'used') sentAt = Date.now();
    else if (e.data === 'locked' && !on) ask(); // the hub is asked: nothing another page says locks or opens this one
    else if (e.data === 'open' && on) ask();
  };
  return chan;
}
const tell = (what) => { const c = channel(); if (c) c.postMessage(what); };

// ---------- use, and running out of it ----------
// `D`: this device as the hub last described it. Only real input counts as use, never a poll or a script's click.
let D = null, watching = false, usedAt = 0, sentAt = 0, sendT = 0, askedAt = 0;
const every = () => (D && D.lockMinutes === 1 ? 20000 : D && D.lockMinutes === 2 ? 40000 : 60000);
const minutes = () => (D && !D.desktop && Number(D.lockMinutes)) || 0;
export const lockable = () => !!D && !D.desktop && D.lockMinutes !== undefined && !on;
function used(e) {
  if (!e.isTrusted) return;
  usedAt = Date.now();
  if (on || !minutes() || sendT) return;
  sendT = setTimeout(send, Math.max(0, sentAt + every() - usedAt));
}
async function send() {
  sendT = 0;
  if (on || !minutes()) return;
  sentAt = Date.now();
  tell('used');
  try { await request('POST', '/api/screen/active', {}); } catch (e) { fault('screen lock', e); } // the next input tries again
}
/** Asks the hub how this device stands now. It says "locked" once the minutes are over (api.js then calls lockScreen). */
async function ask() {
  askedAt = Date.now();
  try {
    const s = await authState({ background: document.hidden || on });
    if (!s.authenticated) { forget(); toLogin(); }
    else if (on && !s.locked) back();
    works('screen lock');
  } catch (e) { fault('screen lock', e); } // asked again by the timer
}
function look() {
  const now = Date.now(), quiet = now - Math.max(usedAt, sentAt), m = minutes();
  // about to be locked, or just locked: asked at once, so a page nobody looks at does not keep its text on screen.
  // Else once a minute, for a role or minutes changed on another device
  if (now - askedAt >= (on || (m && quiet >= m * 60000) ? 5000 : 60000)) ask();
}
/** With every answer of auth/state. */
export function watchDevice(device) {
  D = device || null;
  if (watching || !D) return;
  watching = true;
  usedAt = askedAt = Date.now();
  channel();
  for (const k of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) window.addEventListener(k, used, { capture: true, passive: true });
  setInterval(look, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) look(); });
  command({ title: 'Lock this screen now', run: lockNow, when: lockable });
}
export async function lockNow() {
  try { await request('POST', '/api/screen/lock', {}); } catch (e) { return void toast(friendly(e), 'error'); }
  lockScreen();
}

// ---------- locked ----------
// events the pages listen for on the window or the document: nothing of theirs runs any more
const DEAF = ['popstate', 'hashchange', 'visibilitychange', 'resize', 'storage', 'focus', 'blur', 'pagehide', 'scroll', 'hub-role', 'hub-usage', 'hub-palette', 'hub-open-session'];
const INNER = ['keydown', 'keyup', 'click', 'input', 'change', 'submit', 'pointerdown', 'pointermove', 'mousedown', 'focusin', 'visibilitychange', 'hub-role', 'hub-usage', 'hub-palette'];
export function lockScreen() {
  if (on) return;
  on = true;
  window.dispatchEvent(new Event('hub-locked')); // (a message that is read aloud: aloud.js)
  aside = {};
  try {
    aside['hub-drafts'] = sessionStorage.getItem('hub-drafts'); // (a page that opens locked has them there only)
    for (const k of ['hub-board', 'hub-drafts', 'hub-back']) sessionStorage.removeItem(k);
  } catch (e) { /* none */ }
  try { if (keepers) Object.assign(aside, keepers()); } catch (e) { /* the page was not that far yet */ }
  // every timer of the pages (their ids are counted up); this file starts its own again below
  for (let i = setTimeout(() => {}, 0); i > 0; i--) { clearTimeout(i); clearInterval(i); }
  sendT = 0;
  for (const k of DEAF) window.addEventListener(k, (e) => e.stopImmediatePropagation(), true);
  for (const k of INNER) document.documentElement.addEventListener(k, (e) => e.stopPropagation());
  try { for (const a of document.getAnimations()) a.cancel(); } catch (e) { /* none running */ }
  for (const d of document.querySelectorAll('dialog[open]')) {
    d.addEventListener('close', (e) => e.stopImmediatePropagation(), true); // told later, when what the page's own step works on is gone
    d.close();
  }
  const root = document.documentElement;
  delete root.dataset.view;
  const card = lockCard(), wrap = el('div', { class: 'login-wrap' }, card);
  const bare = () => {
    if (document.title !== TITLE) document.title = TITLE;
    if (document.body.childNodes.length !== 1 || document.body.firstChild !== wrap) document.body.replaceChildren(wrap);
  };
  document.body.className = 'page-login page-locked';
  bare();
  // a page's step that was already under way could still put something back: it goes at once
  new MutationObserver(bare).observe(document.body, { childList: true });
  new MutationObserver(bare).observe(document.head, { childList: true, subtree: true, characterData: true });
  tell('locked');
  setInterval(look, 5000);
  openWhole(card);
  const code = document.getElementById('unlock-code');
  code.focus({ preventScroll: true });
}
const TITLE = 'Relay';

/** Opened, here or in another tab: the same address loads anew, with what was put aside. */
function back() {
  opened = true;
  if (aside) putBack();
  location.reload();
}

function lockCard() {
  const code = el('input', { id: 'unlock-code', class: 'code-input', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '40', placeholder: '0000000', 'aria-describedby': 'unlock-msg' });
  const go = el('button', { class: 'btn primary wide', type: 'submit', text: 'Unlock', disabled: true });
  const msg = el('p', { id: 'unlock-msg', class: 'status', role: 'status', 'aria-live': 'polite' });
  const out = el('button', { class: 'btn wide', type: 'button', text: 'Sign out' });
  const form = el('form', { novalidate: true, autocomplete: 'off' }, el('label', { for: 'unlock-code', text: '7-digit code' }), code, go, msg);
  const card = el('main', { class: 'login-card', id: 'card' },
    el('h1', {}, logo()),
    el('p', { class: 'lock-line', text: 'This screen is locked' }), form, out,
    el('p', { class: 'hint', text: 'The code is shown on the PC, with this command. It changes every 30 seconds.' }), commandBox('npm run code'));
  const tellHim = (t, bad) => morphSelf('card', card, () => say(msg, t, bad));
  let until = 0, timer = 0, busy = false;
  const sync = () => {
    const wait = until > Date.now();
    card.classList.toggle('locked', wait);
    go.disabled = wait || busy || !/^\d{7}$/.test(code.value);
  };
  const waitFor = (sec) => {
    until = Date.now() + sec * 1000;
    clearInterval(timer);
    // the seconds count for the eye only: a screen reader is told once
    msg.setAttribute('aria-live', 'polite');
    setTimeout(() => { if (timer) msg.setAttribute('aria-live', 'off'); }, 900);
    const tick = () => {
      const left = Math.ceil((until - Date.now()) / 1000);
      if (left > 0) tellHim('Too many wrong codes. Try again in ' + left + ' s.', true);
      else { clearInterval(timer); timer = 0; msg.setAttribute('aria-live', 'polite'); tellHim('You can try again now.'); }
      sync();
    };
    timer = setInterval(tick, 1000);
    tick();
  };
  code.addEventListener('input', () => { code.value = code.value.replace(/\D/g, '').slice(0, 7); code.classList.remove('bad'); sync(); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (go.disabled) return;
    busy = true;
    sync();
    tellHim('Checking…');
    try {
      await request('POST', '/api/screen/unlock', { code: code.value }, { noRedirect: true });
      tell('open');
      return void back();
    } catch (err) {
      code.value = '';
      if (err.status === 401 && err.code !== 'denied') { forget(); return void toLogin(); }
      if (err.status === 401) { code.classList.add('bad'); tellHim("That code didn't work. Each code works only once: if you just used it, wait for the next one.", true); }
      else if (err.status === 429) waitFor(Number(err.data.retryAfterSec) || 60);
      else tellHim(err.code === 'clock_behind' ? CLOCK_BEHIND : friendly(err), true);
    }
    busy = false;
    sync();
    code.focus();
  });
  out.addEventListener('click', async () => {
    out.disabled = true;
    try { await request('POST', '/api/auth/logout', {}, { noRedirect: true }); } catch (e) {
      if (e.status !== 401) { out.disabled = false; return void tellHim('Not signed out. ' + friendly(e), true); }
    }
    aside = null;
    setCsrf(null);
    forget();
    toLogin();
  });
  return card;
}
