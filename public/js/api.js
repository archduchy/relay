// Shared fetch helper. All calls go to same-origin /api/*; non-GET calls carry the CSRF token.
import { setRights } from './role.js';
import { isLocked, lockScreen, watchDevice } from './lock.js';

let csrfToken = null;

// the board's cached copy (board.js) and the half-written texts (drafts.js) go with the sign-in; signedOut keeps the page that is being left from writing it again
export let signedOut = false;
export function forget() { signedOut = true; try { sessionStorage.removeItem('hub-board'); sessionStorage.removeItem('hub-drafts'); } catch (e) { /* none */ } }
// to the sign-in page; the session in the address (link.js) goes along, so signing in leads back to it
export function toLogin() { location.assign('/login.html' + (/^#s=[\w-]{1,64}$/.test(location.hash) ? location.hash : '')); }
export class ApiError extends Error {
  constructor(status, code, data) {
    super(code || String(status));
    this.status = status;
    this.code = code || '';
    this.data = data || {};
  }
}

export function setCsrf(token) {
  csrfToken = token || null;
}

// what a refused code means when this PC's clock was set back (sign-in, Away mode, revert)
export const CLOCK_BEHIND = "This PC's clock is behind the last sign-in, so no code can work. Set the clock right, then try again.";

// a locked screen (lock.js) asks for these only; everything else would be refused, and an answer still under way is dropped
const LOCKED_OK = new Set(['/api/auth/state', '/api/auth/logout', '/api/screen/unlock']);
const never = () => new Promise(() => {});
const GET_MS = 30000; // a hub that accepts and never answers counts as not reachable after this
async function raw(method, path, body, opts) {
  if (isLocked() && !LOCKED_OK.has(path)) return never();
  const headers = { Accept: 'application/json' };
  const init = { method, credentials: 'same-origin', cache: 'no-store', headers };
  // a read nobody is there for (a minimised board's count): the hub does not take it for activity (idle sign-out)
  if (opts.background) headers['X-Hub-Background'] = '1';
  if (method === 'GET' && AbortSignal.timeout) init.signal = AbortSignal.timeout(opts.timeoutMs || GET_MS);
  if (method !== 'GET') {
    if (!csrfToken) {
      try {
        await authState();
      } catch (e) {
        /* the request below will report the real problem */
      }
    }
    if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body === undefined || body === null ? {} : body);
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch (e) {
    if (isLocked() && !LOCKED_OK.has(path)) return never();
    throw new ApiError(0, 'network');
  }
  let data = null;
  if (res.status !== 204) {
    try {
      data = await res.json();
    } catch (e) {
      if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw new ApiError(0, 'network');
      data = null;
    }
  }
  if (res.status === 423 && data && data.error === 'screen_locked') lockScreen();
  if (isLocked() && !LOCKED_OK.has(path)) {
    // the hub did it all the same: what is put aside for after the code must know (`landed`), nothing else hears of it
    if (res.ok && opts.landed) opts.landed(data);
    return never();
  }
  // signed in again in another tab: the cookie is shared, the token is per sign-in. The hub refused before doing
  // anything, so the same request goes once more with the new token
  if (res.status === 403 && data && data.error === 'csrf' && method !== 'GET' && !opts.again) {
    await authState();
    return raw(method, path, body, { ...opts, again: true });
  }
  if (res.status === 401 && !opts.noRedirect) {
    forget();
    toLogin();
    throw new ApiError(401, 'unauthorized', data);
  }
  if (!res.ok) throw new ApiError(res.status, data && data.error, data);
  return data;
}

/** opts.landed(data): for an ok answer that comes once the screen is locked. The caller itself never hears of that one. */
export function request(method, path, body, opts = {}) {
  return raw(method, path, body, opts);
}

export async function authState(opts = {}) {
  const d = await raw('GET', '/api/auth/state', null, { ...opts, noRedirect: true });
  setCsrf(d && d.csrfToken);
  if (d && d.authenticated) {
    if (d.locked && !isLocked() && !document.getElementById('login-form')) lockScreen();
    if (!isLocked()) setRights(d.device);
    watchDevice(d.device);
  }
  return d || { authenticated: false };
}

// For every page except login: returns the auth state, or sends the browser to the login page. A hub that is away or
// stumbles is asked again (`waiting(err)` lets the page say so): only its own answer "not signed in" leaves the page.
export async function requireAuth(waiting) {
  let state;
  for (;;) {
    try {
      state = await authState();
      break;
    } catch (e) {
      if (!(e instanceof ApiError) || (e.status !== 0 && e.status !== 429 && e.status < 500)) { state = { authenticated: false }; break; }
      try { if (waiting) waiting(e); } catch (x) { /* the words are optional */ }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  if (!state.authenticated) {
    forget();
    toLogin();
    return never();
  }
  return state.locked ? never() : state; // (locked: the page starts anew once the code was right)
}

// refusals with a reason of their own: said in words, never as the bare code
const WHY = {
  last_control: 'This is the only device with control. Give another device control first.',
  too_long: 'That text is too long. Shorten it and try again.',
  unreadable: 'The hub could not read a file it needs. Nothing was changed.',
  cooldown: 'That was just done. Wait a few seconds and try again.',
  busy: 'The hub is still busy with the last one. Try again in a moment.',
  outbox_full: 'Too many requests are waiting for the operator. Try again when some of them are done.',
  bad_cwd: 'Give the whole folder path, for example D:\\claude\\my project.',
  name_too_long: 'That name is too long. Shorten it and try again.',
  unknown_session: 'That session is no longer running.',
  already_picked: 'The operator already has that message, so it can no longer be taken back.',
  unknown_message: 'That message is no longer in the history.',
  unknown_item: 'That message is no longer waiting.',
  empty: 'There is nothing to send yet.',
  bad_model: 'Pick one of the listed models.',
  bad_text: 'That text has a hidden character (some emoji do). Remove it and try again.',
  clock_behind: CLOCK_BEHIND,
  stopping: 'The hub is shutting down. Start it again on the PC.',
  stopped: 'The hub was stopped before that was finished. Start it again on the PC, then try again.',
  marks_unavailable: 'The hub could not save that. Try again in a moment.',
  bad_tag: 'Pick one of the listed colours.',
  bad_time: 'That date and time do not work. Pick another one.',
  too_large: 'That text is too long. Shorten it and try again.',
  bad_when: 'That time does not work. Pick one that is still to come, at most 7 days ahead.',
  unknown_after: 'The session to wait for is no longer running.',
  too_many_waiting: 'Too many replies are waiting already. Take one back first.',
  bad_ids: 'Choose at least one session, 20 at most.',
  bad_until: 'That time does not work. Pick one at least 5 minutes and at most 12 hours ahead.',
  bad_minutes: 'That number of minutes does not work. Pick another one.',
  bad_folder: 'That folder does not work.',
  stuck_unavailable: 'The hub could not save that. Try again in a moment.',
  too_many_folders: 'Too many folders have a time of their own. Set one back to the usual time first.',
  not_for_desktop: "The hub's own window signs itself in, so it has no screen lock.",
  unknown_question: 'That question is no longer there.',
  answered: 'That question was already answered.',
  withdrawn: 'The session took that question back.',
  bad_choice: 'Pick one of the listed answers.',
  questions_unavailable: 'The answer could not be saved. Try again in a moment.',
  device_locked: 'That device is locked right now. Unlock it there first.',
};
export function friendly(err) {
  if (!(err instanceof ApiError)) return 'Something went wrong.';
  const d = err.data || {};
  if (err.status !== 401 && Object.hasOwn(WHY, err.code)) return WHY[err.code];
  switch (err.status) {
    case 0:
      return "Can't reach the hub. Is it running on this PC?";
    case 401:
      return 'Signed out. Please sign in again.';
    case 403:
      return "This device isn't allowed to do that (it may only look or answer), or the request was refused.";
    case 404:
      return 'Not found. It may have ended.';
    case 429:
      return d.retryAfterSec
        ? 'Too many attempts. Try again in ' + d.retryAfterSec + ' s.'
        : 'Too many requests. Wait a moment and try again.';
    case 503:
      return err.code === 'no_operator'
        ? 'Nothing can be sent right now: the operator session isn\'t running. "How to start it" stands at the top of the Board.'
        : 'The hub is not ready yet. Try again in a moment.';
    default:
      return 'The hub could not do that. Try again.';
  }
}
