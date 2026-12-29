// Find in this conversation (G25): a line under the panel's head, opened with Ctrl+F or its button. It looks through the
// messages that are loaded and in view. The matches are marked with the CSS Custom Highlight API, which leaves the nodes
// of the messages alone; a browser without it gets the message marked instead.
import { setText, setHidden, setClass, setAttr, command, foldOpen, foldClose, clearClosing, ddIsOpen, settingsOpen } from './util.js';
import { loaded, inView, onMsgs, loadEarlier, scrolled } from './messages.js';

const $ = (id) => document.getElementById(id);
const MAX = 2000;
const HL = typeof Highlight === 'function' && typeof CSS !== 'undefined' && CSS.highlights ? CSS.highlights : null;
let B = null; // the board's side: { S, onBoard }
const F = { open: false, q: '', hits: [], at: -1, more: false };

// the same length as the text, so a place in one is a place in the other
const fold = (s) => { const l = s.toLowerCase(); return (l.length === s.length ? l : [...s].map((c) => { const x = c.toLowerCase(); return x.length === c.length ? x : c; }).join('')).replace(/\s/g, ' '); };
const BLOCK = 'p,li,h4,h5,h6,td,th,pre';
/** The places of `q` in one message: [{ msg, a, i, b, j }], from character i of text node a up to character j of b. */
function hitsIn(msg, q, room) {
  const body = msg.querySelector('.msg-t'), nodes = [], from = [], out = [];
  const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let hay = '', last = null;
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (n.parentElement.closest('.code-h')) continue; // a code box's name and its button
    const block = n.parentElement.closest(BLOCK);
    if (last && block !== last) hay += '\u0000'; // no match reaches from one paragraph into the next
    last = block;
    nodes.push(n);
    from.push(hay.length);
    hay += n.data;
  }
  hay = fold(hay);
  let k = 0;
  const place = (p) => { while (k + 1 < nodes.length && from[k + 1] <= p) k++; return [nodes[k], p - from[k]]; };
  for (let p = hay.indexOf(q); p >= 0 && out.length < room; p = hay.indexOf(q, p + q.length)) {
    const [a, i] = place(p), [b, j] = place(p + q.length - 1);
    out.push({ msg, a, i, b, j: j + 1 });
  }
  return out;
}
const markOf = (h) => new StaticRange({ startContainer: h.a, startOffset: h.i, endContainer: h.b, endOffset: h.j });
const rangeOf = (h) => { const r = document.createRange(); r.setStart(h.a, h.i); r.setEnd(h.b, h.j); return r; };
const shown = () => [...$('msgs').querySelectorAll('.msg')].filter((n) => n.getClientRects().length);

function scan() {
  F.hits = [];
  F.more = false;
  if (!F.q) return;
  for (const m of shown()) {
    F.hits.push(...hitsIn(m, F.q, MAX - F.hits.length));
    if (F.hits.length >= MAX) { F.more = true; break; }
  }
}
function paint() {
  const now = F.hits[F.at];
  if (HL) {
    if (F.hits.length) HL.set('hub-find', new Highlight(...F.hits.map(markOf))); else HL.delete('hub-find');
    if (now) { const h = new Highlight(markOf(now)); h.priority = 1; HL.set('hub-find-now', h); } else HL.delete('hub-find-now');
  } else {
    const has = new Set(F.hits.map((h) => h.msg));
    for (const m of $('msgs').querySelectorAll('.msg')) { setClass(m, 'found', has.has(m)); setClass(m, 'found-now', !!now && now.msg === m); }
  }
  const { list, older, busy } = loaded(), n = list.filter(inView).length;
  setText($('find-count'), !F.q ? '' : F.hits.length ? (F.at + 1).toLocaleString() + ' of ' + F.hits.length.toLocaleString() + (F.more ? '+' : '') : 'Not found');
  setText($('find-note'), 'Searches the ' + (n === 1 ? 'one loaded message' : n.toLocaleString() + ' loaded messages'));
  setHidden($('find-older'), !older);
  setText($('find-older'), busy ? 'Reading…' : 'Load earlier');
  for (const id of ['find-prev', 'find-next']) setAttr($(id), 'aria-disabled', !F.hits.length);
}
/** Scrolls whatever holds the match (its code box, its message, the list, the panel) so that it is in view. */
function reveal() {
  const h = F.hits[F.at];
  if (!h) return;
  const r = rangeOf(h);
  for (let n = h.a.parentElement; n && n.id !== 'panel'; n = n.parentElement) {
    const cs = getComputedStyle(n), b = n.getBoundingClientRect(), k = Math.round(b.height / n.offsetHeight * 100) / 100 || 1, x = r.getClientRects()[0] || r.getBoundingClientRect();
    if (/auto|scroll/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1 && (x.top < b.top + 8 || x.bottom > b.bottom - 8)) n.scrollTop += (x.top - b.top - b.height / 3) / k;
    if (/auto|scroll/.test(cs.overflowX) && n.scrollWidth > n.clientWidth + 1 && (x.left < b.left + 8 || x.right > b.right - 8)) n.scrollLeft += (x.left - b.left - b.width / 3) / k;
  }
  scrolled();
}
function go(by) {
  if (!F.hits.length) return;
  F.at = (F.at + by + F.hits.length) % F.hits.length;
  paint();
  reveal();
}
// what is typed: the first match from the top of the view on, else the last one before it
function typed() {
  F.q = fold($('find-text').value).trim();
  scan();
  const top = $('msgs').getBoundingClientRect().top, first = shown().find((n) => n.getBoundingClientRect().bottom > top + 1);
  const from = first ? F.hits.findIndex((h) => h.msg === first || !!(first.compareDocumentPosition(h.msg) & Node.DOCUMENT_POSITION_FOLLOWING)) : 0;
  F.at = from >= 0 ? from : F.hits.length - 1;
  paint();
  reveal();
}
// the list changed (a poll, earlier ones, a message opened whole): the match looked at stays the same one, nothing scrolls
function again() {
  if (!F.open) return;
  const was = F.hits[F.at], at = F.at;
  scan();
  const same = was ? F.hits.findIndex((h) => h.a === was.a && h.i === was.i) : -1;
  F.at = same >= 0 ? same : Math.min(Math.max(at, 0), F.hits.length - 1);
  paint();
}

export function openFind() {
  const bar = $('find'), box = $('find-text');
  if (!F.open) {
    F.open = true;
    clearClosing('find', bar);
    bar.hidden = false;
    setAttr($('find-btn'), 'aria-expanded', true);
    foldOpen('find', bar);
    typed();
  }
  box.focus({ preventScroll: true });
  box.select();
}
export function closeFind(focus = true) {
  if (!F.open) return;
  F.open = false;
  F.hits = [];
  F.at = -1;
  paint();
  const bar = $('find'), done = () => { if (!F.open) bar.hidden = true; };
  setAttr($('find-btn'), 'aria-expanded', false);
  if (focus) { foldClose('find', bar, done); $('find-btn').focus({ preventScroll: true }); } else { clearClosing('find', bar); $('find-text').value = ''; F.q = ''; done(); }
}
export function initFind(board) {
  B = board;
  const free = () => !!B.S.openId && B.onBoard() && !settingsOpen();
  command({ title: 'Find in this conversation', keys: 'Ctrl+F', run: openFind, when: free, view: 'board' });
  $('find-btn').addEventListener('click', () => (F.open ? closeFind() : openFind()));
  $('find-text').addEventListener('input', typed);
  $('find').addEventListener('submit', (e) => e.preventDefault());
  $('find-text').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); go(e.shiftKey ? -1 : 1); } });
  $('find-prev').addEventListener('click', () => go(-1));
  $('find-next').addEventListener('click', () => go(1));
  $('find-older').addEventListener('click', loadEarlier);
  $('find-close').addEventListener('click', () => closeFind());
  // Esc closes the search first, wherever in the panel the keyboard is; the panel's own Esc comes after it
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !F.open || !free() || ddIsOpen() || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    e.stopPropagation();
    closeFind();
  }, true);
  onMsgs(again);
}
