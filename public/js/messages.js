// The panel's list of messages (docs/features-build.md batch 3): reading them, the earlier ones (F13), the whole of a
// shortened one (G19), only the answers (G20). How a text is drawn: format.js. Finding in them: find.js.
import { request, friendly } from './api.js';
import { el, trouble, setText, setHidden, setAttr, setClass, say, clock, toMs, toast, copyText, mode, box, flatBar, clipRun, morphSelf, swCtl, icon, T } from './util.js';
import { withNewLine, newLine } from './panel-bits.js';
import { markSeen } from './row-bits.js';
import { formatted } from './format.js';
import { aloudBtn } from './aloud.js';
import { passOn } from './pass-on.js';
import { noStore } from './fault.js';

const $ = (id) => document.getElementById(id);
const LATEST = 30, EARLIER = 50, EMPTY = 5, KEEP = 600;
let S = null; // the board's state
// the open session's messages. keyed: this hub gives every message a key, so pages can be put together; older: the
// cursor before the first one, null at the start of the history; whole: key -> the message in full, once asked for
let M = fresh(null);
function fresh(id) { return { id, list: [], older: null, keyed: false, went: false, busy: false, none: false, end: true, sig: '', whole: new Map() }; }
const after = new Set();
/** fn runs after every change of the list on screen. */
export function onMsgs(fn) { after.add(fn); }
export const loaded = () => ({ list: M.list, older: M.older, keyed: M.keyed, busy: M.busy, whole: M.whole });

// ---------- only the answers ----------
const ONLY = 'hub-answers';
let only = false;
try { only = localStorage.getItem(ONLY) === '1'; } catch (e) { noStore(e); }
const isTalk = (m) => m.role === 'user' || m.role === 'assistant';
/** Is this message in view, or is it left out by "Only the answers"? */
export const inView = (m) => !only || isTalk(m);
export const onlyAnswers = () => only;
function setOnly(v) {
  only = v;
  try { localStorage.setItem(ONLY, v ? '1' : '0'); } catch (e) { noStore(e); }
  if (M.id && !$('msgs').querySelector('.loading')) draw();
}

// ---------- one message ----------
export const copyBtn = (t, what = 'Message copied') => el('button', { class: 'copy', type: 'button', text: 'Copy', title: 'Copy this message', on: { click: () => (typeof t === 'function' ? copyText(...t()) : copyText(String(t || ''), what)) } });
const textOf = (role, text) => (role === 'tool' ? el('p', { class: 'msg-t', text }) : formatted(text));
function msgNode(m) {
  if (m.role === 'new-line') return newLine();
  if (m.role === 'top') return topNode();
  if (m.role === 'none') return el('p', { class: 'muted', text: m.text });
  const role = ['user', 'assistant', 'tool', 'peer'].includes(m.role) ? m.role : 'tool';
  const who = role === 'peer' ? 'From ' + (m.from || 'another session') : { user: 'User', assistant: 'Claude', tool: 'Tool' }[role];
  const text = String(m.text || ''), cut = !!(m.cut && m.key);
  const n = el('div', { class: 'msg ' + role });
  n._key = m.key;
  const now = () => (n.classList.contains('whole') ? [M.whole.get(m.key).text, 'Message copied'] : [text, cut ? 'Copied the part that is shown' : 'Message copied']);
  n.append(el('div', { class: 'msg-h' }, el('span', { class: 'who', text: who, title: role === 'peer' ? who : null }), el('span', { class: 'msg-end' }, el('time', { text: clock(m.at) }), role === 'tool' ? null : aloudBtn(m.key || role + m.at, () => n.querySelector('.msg-t')), copyBtn(now))), textOf(role, text));
  if (cut) n.append(moreBtn(m, n, role, text));
  if (role === 'user') n.append(passBtn(m, text));
  return n;
}
/** The message in full; read once, then kept with the session's messages. */
async function wholeOf(own, key) {
  if (!own.whole.has(key)) {
    const d = await request('GET', '/api/sessions/' + encodeURIComponent(own.id) + '/message?key=' + encodeURIComponent(key));
    own.whole.set(key, { text: String((d && d.message && d.message.text) || ''), cut: !!(d && d.message && d.message.cut) });
  }
  return own.whole.get(key);
}
// typed into the wrong session: the same words to another one, the whole of them
function passBtn(m, text) {
  const b = el('button', { class: 'btn small msg-pass pass-on', type: 'button', title: 'Send this message to another session too: you choose which' }, icon('right'), el('span', { text: 'Send to another session…' })); // (on a line of its own: in the header it would break it, and the list moves)
  b.addEventListener('click', async () => {
    if (b._busy) return;
    b._busy = true;
    const own = M, name = S.openTitle;
    try {
      const t = m.cut && m.key ? (await wholeOf(own, m.key)).text : text;
      if (own === M) passOn({ from: own.id, name, text: t });
    } catch (e) { if (own === M) toast(friendly(e), 'error'); } finally { b._busy = false; }
  });
  return b;
}
// a shortened message opens to its whole length in place, and closes again
function moreBtn(m, n, role, text) {
  const b = el('button', { class: 'msg-more', type: 'button', 'aria-expanded': 'false', text: 'Show all' });
  const show = (whole) => {
    const list = $('msgs'), w = whole && M.whole.get(m.key), next = textOf(role, whole ? w.text : text);
    if (w && w.cut) next.append(el('p', { class: 'muted', text: 'Only the first ' + w.text.length.toLocaleString() + ' characters can be shown.' }));
    morphSelf('whole', n, () => { n.querySelector('.msg-t').replaceWith(next); setClass(n, 'whole', whole); });
    setText(b, whole ? 'Show less' : 'Show all');
    setAttr(b, 'aria-expanded', !!whole);
    // closed from far down in it: its start is what is looked at then
    const up = box(n).top - box(list).top;
    if (!whole && up < 0) list.scrollTop += up / scaleOf(list);
    M.end = atEnd(list);
    for (const fn of after) fn();
  };
  b.addEventListener('click', async () => {
    if (n.classList.contains('whole')) return show(false);
    if (M.whole.has(m.key)) return show(true);
    if (b._busy) return;
    b._busy = true;
    setText(b, 'Reading…');
    const own = M;
    try {
      await wholeOf(own, m.key);
      if (own !== M || !n.isConnected) return;
      show(true);
    } catch (e) {
      if (own !== M) return;
      setText(b, 'Show all');
      toast(friendly(e), 'error');
    } finally { b._busy = false; }
  });
  return b;
}

// ---------- the list ----------
// the messages that are still there keep their nodes, and with them a text selection and the focus on Copy
export function keepMsgs(box, list, make) {
  const have = new Map(), seen = new Map();
  for (const n of [...box.children]) if (n._k) have.set(n._k, n); else n.remove();
  const nodes = list.map((m) => {
    const k0 = [m.role, m.from, m.at, m.text].join('\u0001'), n = (seen.get(k0) || 0) + 1;
    seen.set(k0, n);
    const k = k0 + '\u0001' + n, was = have.get(k);
    have.delete(k);
    const node = was || make(m);
    node._k = k;
    return node;
  });
  for (const n of have.values()) n.remove();
  nodes.forEach((n, i) => { if (box.children[i] !== n) box.insertBefore(n, box.children[i] || null); });
}
// new messages (one to three at the end) open out of a flat bar where they land
const drawn = (boxEl) => [...boxEl.querySelectorAll('.msg')].filter((n) => n.getClientRects().length);
export function openNew(boxEl, before) {
  const all = drawn(boxEl);
  const added = all.length - before;
  if (mode() !== 'full' || before <= 0 || added < 1 || added > 3) return;
  for (const n of all.slice(-added)) clipRun('msg:' + all.indexOf(n), n, flatBar(box(n)), { r0: 3, pad: 12, duration: T.warp, still: true });
}
// at the newest message: at the end of the list or, when that message is taller than the list, at its start
const newest = (n) => { let x = n.lastElementChild; while (x && !(x.classList.contains('msg') && x.getClientRects().length)) x = x.previousElementSibling; return x; };
const atEnd = (n) => { const x = newest(n); return n.scrollHeight - n.scrollTop - n.clientHeight < 40 || (!!x && Math.abs(box(x).top - box(n).top) < 20); };
function toEnd(n) {
  n.scrollTop = n.scrollHeight;
  const x = newest(n), d = x ? box(x).top - box(n).top : 0;
  if (d < 0 && !x.classList.contains('whole')) n.scrollTop += d / scaleOf(n);
}
// (Settings › Text size, in whole percent: offsetHeight is rounded, and over thousands of px that would add up)
const scaleOf = (n) => Math.round(n.getBoundingClientRect().height / n.offsetHeight * 100) / 100 || 1;
/** The list was scrolled by a script: a list that changes its height in the same frame must not take it back to the end. */
export function scrolled() { M.end = atEnd($('msgs')); }
/** Runs fn, which changes the list; the message at the top of the view stays where it is on the screen. */
function hold(list, fn, end) {
  if (end) { fn(); toEnd(list); return; }
  const top = box(list).top, first = drawn(list).find((n) => { const r = box(n); return r.top + r.height > top + 1; }), was = first && box(first).top, y = list.scrollTop;
  fn();
  if (first && first.isConnected && first.getClientRects().length) list.scrollTop += (box(first).top - was) / scaleOf(list);
  else list.scrollTop = y;
}
/** fn changes the panel round the list: the message at the top of the view stays, or the newest if that was in view. */
export function holdMsgs(fn) { const list = $('msgs'); hold(list, fn, atEnd(list)); M.end = atEnd(list); }
// end: true goes to the newest message; null does so when the newest was in view already
function draw(end = null) {
  const list = $('msgs'), items = [...withNewLine(M.list, S.newFrom)];
  if (M.keyed && (M.list.length || M.older)) items.unshift({ role: 'top' });
  if (!M.list.length && !M.older) items.push({ role: 'none', text: 'No messages yet.' });
  else if (only && !M.list.some(isTalk)) items.push({ role: 'none', text: 'Only tool lines and messages between sessions here. "Only the answers" leaves them out.' });
  hold(list, () => { setClass(list, 'answers', only); keepMsgs(list, items, msgNode); showTop(); }, end === null ? atEnd(list) : end);
  M.end = atEnd(list);
  for (const fn of after) fn();
}
/** A session was opened: what was read of another one goes. */
export function resetMsgs(id) {
  M = fresh(id);
  $('msgs').replaceChildren(el('p', { class: 'muted loading', text: 'Reading the messages…' }));
  for (const fn of after) fn();
}
const pageOf = async (id, limit, before) => {
  const d = await request('GET', '/api/sessions/' + encodeURIComponent(id) + '/messages?limit=' + limit + (before ? '&before=' + encodeURIComponent(before) : '')), list = (d && d.messages) || [];
  return { list, older: (d && d.older) || null, keyed: list.every((m) => m.key) && (list.length > 0 || !!(d && d.older)) };
};
const sigNow = () => { const last = M.list[M.list.length - 1]; return [M.list.length, last ? [last.key, last.at, String(last.text).length] : '', !!M.older].join('|'); };
/** The newest page joins what is loaded already. False: there is a gap between them. */
function join(p) {
  const i = p.list.length ? M.list.findIndex((m) => m.key === p.list[0].key) : M.list.length;
  if (i < 0) return false;
  M.list = [...M.list.slice(0, i), ...p.list];
  return true;
}
const gone = (own) => own !== M || S.openId !== own.id; // another session was opened meanwhile, or this one closed
export async function loadMsgs(force) {
  const own = M, id = M.id;
  if (!id) return;
  try {
    let p = await pageOf(id, LATEST);
    if (gone(own)) return;
    clearLoadErr($('reply-status'));
    // an answer shown here is seen, also when the list of sessions does not have it yet
    const answer = p.list.findLast((m) => m.role === 'assistant');
    if (answer) markSeen(id, toMs(answer.at));
    const list = $('msgs'), before = force ? 0 : drawn(list).length;
    // a long wait between two reads: what lies between is read too when earlier ones were loaded, else it starts anew
    if (M.keyed && p.keyed && M.list.length && !(M.list.length > KEEP && !M.went && atEnd(list))) {
      for (let n = 0; !join(p); n++) {
        if (!M.went || !p.older || n >= EMPTY) { M.list = p.list; M.older = p.older; M.went = false; break; }
        const q = await pageOf(id, EARLIER, p.older);
        if (gone(own)) return;
        p = { ...q, list: [...q.list, ...p.list] };
      }
    } else { M.list = p.list; M.older = p.older; M.keyed = p.keyed; M.went = false; }
    const sig = sigNow();
    if (sig === M.sig) return;
    const first = !M.sig;
    M.sig = sig;
    draw(force || first ? true : null);
    openNew(list, before);
    if (M.want) return void seek();
    // nothing at all in the newest stretch of a long history, or nothing of what is asked for
    if (first && M.older && !M.list.some(inView)) loadEarlier();
  } catch (e) {
    if (gone(own)) return; // another session was opened meanwhile: not its error
    loadErr($('reply-status'), e);
    if ($('msgs').querySelector('.loading')) $('msgs').replaceChildren(el('p', { class: 'muted loading' }, ...trouble('Could not read the messages', 'Trying again…')));
  }
}
// a read that failed says so until the next one works
export function loadErr(n, e) { n._load = true; say(n, friendly(e), true); }
export function clearLoadErr(n) { if (n._load) { n._load = false; say(n, ''); } }

// ---------- earlier messages ----------
let top = null;
function topNode() {
  if (!top) top = el('div', { class: 'msgs-top' }, el('button', { class: 'btn small', type: 'button', text: 'Load earlier', on: { click: () => loadEarlier() } }), el('span', { class: 'muted' }));
  return top;
}
function showTop() {
  if (!top || !top.isConnected) return;
  const [b, t] = top.children;
  if (!M.older && document.activeElement === b) $('msgs').focus({ preventScroll: true });
  setHidden(b, !M.older);
  setText(b, M.busy ? 'Reading…' : 'Load earlier');
  setText(t, !M.older ? 'Start of this session' : M.none && !M.busy ? (only ? 'No answers in the last stretch' : 'Nothing in the last stretch') : '');
}
/** Reads the page before the first one. A stretch with nothing to show is passed over, five of them at most. */
export async function loadEarlier() {
  const own = M;
  if (M.busy || !M.older) return;
  M.busy = true;
  M.none = false;
  showTop();
  for (const fn of after) fn();
  try {
    for (let n = 0; n <= EMPTY && M.older; n++) {
      const from = M.older, p = await pageOf(M.id, EARLIER, from);
      if (own !== M) return;
      if (M.older !== from) break; // the list began anew meanwhile
      const bare = !M.list.some(inView); // nothing was in view: the newest of what comes is
      const have = new Set(M.list.map((m) => m.key)), more = p.list.filter((m) => !have.has(m.key));
      M.list = [...more, ...M.list];
      M.older = p.older;
      M.went = true;
      M.none = !more.some(inView);
      if (more.length) { draw(bare); M.sig = sigNow(); }
      if (!M.none) break;
    }
  } catch (e) {
    if (own !== M) return;
    // the history is not the one it was: read anew
    if (e.code === 'bad_cursor') { M.keyed = false; M.older = null; M.sig = ''; loadMsgs(true); } else toast(friendly(e), 'error');
  } finally {
    own.busy = false;
    if (own === M) draw(false);
  }
}

// ---------- one message of a search (past.js) ----------
const FAR = 40, PAGE = 200;
const placeOf = (t) => parseInt(String(t).slice(1), 36); // where in the history a key or a cursor stands
/** After a session was opened: shows the message `key`, reading back to it. q: the words that were looked for in it. */
export function goToMsg(id, key, q = '') {
  if (M.id !== id || !key) return;
  M.want = { key, q };
  if (M.sig) seek();
}
async function seek() {
  const own = M, want = M.want;
  M.want = null;
  const has = () => own.list.some((m) => m.key === want.key);
  for (let n = 0; own.busy && n < 300; n++) { await new Promise((r) => setTimeout(r, 100)); if (gone(own)) return; } // another page is on its way
  if (!has() && own.older && !own.busy) {
    own.busy = true;
    showTop();
    say($('reply-status'), 'Reading back to that message…');
    try {
      for (let n = 0; n < FAR && own.older && !has() && placeOf(own.older) > placeOf(want.key); n++) {
        const from = own.older, p = await pageOf(own.id, PAGE, from);
        if (gone(own)) return;
        if (own.older !== from) break;
        const have = new Set(own.list.map((m) => m.key));
        own.list = [...p.list.filter((m) => !have.has(m.key)), ...own.list];
        own.older = p.older;
        own.went = true;
      }
      say($('reply-status'), '');
    } catch (e) {
      if (gone(own)) return;
      say($('reply-status'), '');
      own.busy = false;
      draw(false);
      return void toast(friendly(e), 'error');
    }
    own.busy = false;
    own.sig = sigNow();
    draw(false);
  }
  const m = own.list.find((x) => x.key === want.key);
  if (!m) return void toast(own.older && placeOf(own.older) > placeOf(want.key) ? 'That message is too far back to go to at once. "Load earlier" goes on from here.' : 'That message is no longer in this history.', 'warn');
  if (!inView(m)) { setOnly(false); $('only-answers')._sync(); toast('All messages are shown again: the one you looked for is between sessions.', 'ok'); }
  const list = $('msgs'), n = [...list.querySelectorAll('.msg')].find((x) => x._key === want.key);
  if (!n) return;
  // the words stand in the part that was left out: the whole of it
  if (m.cut && want.q && !String(m.text).replace(/\s+/g, ' ').toLowerCase().includes(want.q.replace(/\s+/g, ' ').toLowerCase())) { const b = n.querySelector('.msg-more'); if (b) b.click(); }
  list.scrollTop += (box(n).top - box(list).top) / scaleOf(list) - 8;
  scrolled();
  for (const x of list.querySelectorAll('.msg.sought')) x.classList.remove('sought');
  n.classList.add('sought');
  setTimeout(() => n.classList.remove('sought'), 4000);
}

export function initMessages(state) {
  S = state;
  // what loads below the list (the steps, the sent replies) makes it lower: who was at the newest message still is
  const list = $('msgs');
  let high = 0;
  list.addEventListener('scroll', () => { if (list.clientHeight === high) M.end = atEnd(list); }, { passive: true });
  if (window.ResizeObserver) new ResizeObserver(() => { high = list.clientHeight; if (M.end && M.id) toEnd(list); }).observe(list);
  const sw = swCtl('Only the answers', () => only, setOnly);
  sw.id = 'only-answers';
  sw._sync();
  $('msgs-tools').prepend(el('label', { class: 'only', title: 'Leaves out tool lines and messages between sessions' }, el('span', { text: 'Only the answers' }), sw));
}
