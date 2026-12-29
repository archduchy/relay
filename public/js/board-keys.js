import { command, ddIsOpen, settingsOpen, toast } from './util.js';
import { marksOf, changeMarks } from './marks.js';
import { asksYou } from './row-bits.js';

const $ = (id) => document.getElementById(id);
let B = null; // the board's side: { S, onBoard, openPanel, isOpen(id), setOpen(id, open), order() }
let last = null; // the row the keyboard was on
const rows = () => [...$('accounts').querySelectorAll('.row-main')].filter((n) => n.getClientRects().length);
const idOf = (n) => { const li = n && n.closest && n.closest('#accounts .session'); return li ? li.dataset.key : null; };
const rowOf = (id) => rows().find((n) => n.parentNode.dataset.key === id) || null;
const here = () => idOf(document.activeElement);
function goTo(n) {
  n.focus({ preventScroll: true });
  n.scrollIntoView({ block: 'nearest' });
}
const free = () => !ddIsOpen() && !settingsOpen();
function arrows(e) {
  if (!/^Arrow/.test(e.key) || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || !B.onBoard() || !free() || (B.S.openId && innerWidth < 900) || document.querySelector('dialog[open]')) return;
  const a = document.activeElement;
  // (under 900 px the open panel covers the rows) a field keeps its arrows, and so does what scrolls or lies over the board
  if (a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.closest('.panel, .explore'))) return;
  const at = here();
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    const l = rows();
    if (!l.length) return;
    e.preventDefault();
    const i = l.findIndex((n) => n.parentNode.dataset.key === (at || last));
    // from elsewhere on the page the first press goes back to the row it was on
    goTo(i < 0 ? l[0] : at ? l[Math.max(0, Math.min(l.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))] : l[i]);
    return;
  }
  const s = at && B.S.byId.get(at);
  if (!s) return;
  const own = (B.S.kids.get(at) || []).length > 0, open = own && B.isOpen(at);
  if (e.key === 'ArrowRight' ? own && !open : open) { e.preventDefault(); B.setOpen(at, !open); } else if (e.key === 'ArrowLeft') {
    const up = document.activeElement.closest('.children'), top = up && up.closest('.session');
    if (!top) return;
    // on a worker: its list closes and the keyboard goes back to the session it belongs to
    e.preventDefault();
    B.setOpen(top.dataset.key, false);
    const n = rowOf(top.dataset.key);
    if (n) goTo(n);
  }
}
const target = () => { const id = here() || B.S.openId || last; return id && B.S.byId.has(id) ? id : null; };
function reply() {
  const id = target();
  if (!id) return void toast('Go to a session first, with the arrow keys.', 'warn');
  if (B.S.openId !== id) B.openPanel(id);
  $('reply-text').focus();
}
function pin() {
  const id = target();
  if (!id) return void toast('Go to a session first, with the arrow keys.', 'warn');
  if (B.S.byId.get(id).marks !== undefined) changeMarks(id, { pin: !marksOf(B.S.byId.get(id)).pin });
}
function nextNeeds() {
  const { S } = B, l = B.order(), asks = l.filter((id) => asksYou(S.byId.get(id)));
  if (!asks.length) return void toast(S.all.some(asksYou) ? 'No session in this filter needs you.' : 'No session needs you.');
  const from = l.indexOf(here() || S.openId || last);
  const id = asks.find((x) => l.indexOf(x) > from) || asks[0];
  B.reveal(id);
  if (S.openId) B.openPanel(id); // the panel goes along
  const n = rowOf(id);
  if (n) goTo(n);
  last = id;
}

/** Before the board is drawn: what gives the keyboard back to the same control when its row was moved, or to the
 *  "hidden" line of the card when the row left. */
export function keepFocus() {
  const a = document.activeElement, id = idOf(a);
  if (!id) return () => {};
  const cls = ['row-main', 'more', 'fold-toggle'].find((c) => a.classList.contains(c)), card = a.closest('.account');
  return () => {
    if (document.activeElement !== document.body && document.activeElement !== a) return;
    if (a.isConnected && a.getClientRects().length) { if (document.activeElement !== a) a.focus({ preventScroll: true }); return; }
    const li = [...$('accounts').querySelectorAll('.session')].find((n) => n.dataset.key === id && n.getClientRects().length);
    const to = li ? li.querySelector('.' + cls) : card && card.isConnected ? card.querySelector('.hid-line:not([hidden])') : null;
    if (to) to.focus({ preventScroll: true });
  };
}

export function initKeys(board) {
  B = board;
  document.addEventListener('keydown', arrows);
  document.addEventListener('focusin', (e) => { const id = idOf(e.target); if (id) last = id; });
  command({ title: 'Next session that needs you', keys: 'N', run: nextNeeds, when: free, view: 'board' });
  command({ title: 'Reply to this session', keys: 'R', run: reply, when: () => free() && B.S.canSend, view: 'board' });
  command({ title: 'Pin or unpin this session', keys: 'P', run: pin, when: () => free() && B.S.canSend, view: 'board' });
}
