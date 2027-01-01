// Half-written texts of this window (F3): the replies by session, the operator box and the answers to questions. They outlive a reload, nothing
// more: sessionStorage only, gone with the window and cleared with the sign-in (api.js forget, login.js).
import { signedOut } from './api.js';
import { toast } from './util.js';
import { fault, noStore } from './fault.js';

const KEY = 'hub-drafts', MAX = 40, LEN = 12000; // (more than a reply may have: one taken back stands under what is being written, panel-bits.js)
const usable = (t) => typeof t === 'string' && t !== '' && t.length <= LEN;
/** An answer is its text and the number of the choice picked (0: none). */
const answered = (a) => !!a && typeof a === 'object' && typeof a.text === 'string' && a.text.length <= LEN && Number.isInteger(a.picked) && (a.picked > 0 || a.text !== '');
/** { replies: Map(session id -> text), ask, answers: Map(question id -> { text, picked }) } */
export function readDrafts() {
  let o = null;
  try { o = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch (e) { noStore(e); o = null; }
  const some = (x, ok) => new Map(x && typeof x === 'object' ? Object.entries(x).filter(([, v]) => ok(v)) : []);
  return { replies: some(o && o.replies, usable), ask: o && usable(o.ask) ? o.ask : '', answers: some(o && o.answers, answered) };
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
  const { replies, ask, answers } = last(), r = [...replies].filter(([id, t]) => id && usable(t)).slice(-MAX), a = [...answers].filter(([, v]) => answered(v)).slice(-MAX);
  return r.length || ask || a.length ? JSON.stringify({ replies: Object.fromEntries(r), ask, answers: Object.fromEntries(a) }) : null;
}
/** From now on `get()` ({ replies, ask, answers }) is what is kept: written a moment after `keepDrafts()`, at once after `keepDrafts(true)`, and when the page goes. */
export function startDrafts(get) {
  last = get;
  window.addEventListener('pagehide', write);
}
/** sent === true: a text went out, so what is kept loses it at once. */
export function keepDrafts(sent) { if (sent === true) write(); else if (!timer) timer = setTimeout(write, 300); }
