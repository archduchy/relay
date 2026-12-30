// Half-written texts of this window (F3): the replies by session and the operator box. They outlive a reload, nothing
// more: sessionStorage only, gone with the window and cleared with the sign-in (api.js forget, login.js).
import { signedOut } from './api.js';
import { toast } from './util.js';
import { fault, noStore } from './fault.js';

const KEY = 'hub-drafts', MAX = 40, LEN = 4000;
const usable = (t) => typeof t === 'string' && t !== '' && t.length <= LEN;
/** { replies: Map(session id -> text), ask } */
export function readDrafts() {
  let o = null;
  try { o = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch (e) { noStore(e); o = null; }
  const r = o && o.replies && typeof o.replies === 'object' ? Object.entries(o.replies).filter(([, t]) => usable(t)) : [];
  return { replies: new Map(r), ask: o && usable(o.ask) ? o.ask : '' };
}
let timer = 0, last = null;
function write() {
  clearTimeout(timer);
  timer = 0;
  if (!last || signedOut) return;
  const text = draftsText();
  try {
    if (text) sessionStorage.setItem(KEY, text);
    else sessionStorage.removeItem(KEY);
  } catch (e) { if (fault('half-written texts', e)) toast('This browser cannot keep half-written texts: a reload loses them.', 'warn'); }
}
/** They as they are kept, or null: also what a locked screen puts aside, in memory only (lock.js). */
export function draftsText() {
  if (!last) return null;
  const { replies, ask } = last(), r = [...replies].filter(([id, t]) => id && usable(t)).slice(-MAX);
  return r.length || ask ? JSON.stringify({ replies: Object.fromEntries(r), ask }) : null;
}
/** From now on `get()` ({ replies, ask }) is what is kept: written a moment after `keepDrafts()` and when the page goes. */
export function startDrafts(get) {
  last = get;
  window.addEventListener('pagehide', write);
}
export function keepDrafts() { if (!timer) timer = setTimeout(write, 300); }
