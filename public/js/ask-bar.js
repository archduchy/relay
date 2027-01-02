// "Ask the operator": a round button at the bottom right that opens the bar with the question and the chat, and folds back
// into it. The footer is both: `.open` makes it the bar. It stays open while text is in it, while the chat is open and
// while sessions are being selected (js/several.js shows its own part in it).
import { box, clipRun, command, ddIsOpen, mode, setAttr, setClass, T } from './util.js';

const $ = (id) => document.getElementById(id);
let B = null, open = false; // B: { S, setChat(open), onBoard() }
const needed = () => B.S.chatOpen || !!$('ask-text').value.trim() || document.body.classList.contains('selecting');

/** The box says what it is for in the words it has room for: the page's own, or fewer. */
const FEWER = 'Ask, or say what to do…';
let words = '', pen = null;
function fitWords([{ target: t }]) {
  if (!t.clientWidth) return; // (the bar is closed, or a lock took the page away)
  const c = getComputedStyle(t);
  pen ||= document.createElement('canvas').getContext('2d');
  pen.font = `${c.fontWeight} ${c.fontSize} ${c.fontFamily}`; // (c.font is empty: figures of one width have no place in it)
  pen.letterSpacing = c.letterSpacing;
  setAttr(t, 'placeholder', pen.measureText(words).width <= t.clientWidth - 2 ? words : FEWER);
}

/** After anything that may open or close the bar: text put into it, the chat, selecting. */
export function syncAsk() {
  if (!B) return;
  const x = $('explore'), on = open || needed();
  if (on === x.classList.contains('open')) return;
  const from = box(x);
  setClass(x, 'open', on);
  setAttr($('ask-btn'), 'aria-expanded', on);
  const to = box(x);
  if (mode() === 'full' && from.width && to.width) clipRun('explore', x, from, { duration: T.warp, still: true });
}
export function openAsk() {
  if (document.body.classList.contains('selecting')) return;
  open = true;
  syncAsk();
  const t = $('ask-text');
  (t.disabled ? $('chat-toggle') : t).focus({ preventScroll: true });
}
/** The chat was closed by its button: the bar it stands in stays until a press beside it or Esc. */
export function keepAsk() { open = true; syncAsk(); }

export function initAsk(board) {
  B = board;
  const x = $('explore');
  $('ask-btn').addEventListener('click', openAsk);
  $('ask-text').addEventListener('input', syncAsk);
  words = $('ask-text').placeholder;
  new ResizeObserver(fitWords).observe($('ask-text'));
  command({ title: 'Ask the operator', keys: 'O', run: openAsk, view: 'board' });
  document.addEventListener('pointerdown', (e) => {
    if (!open || !(e.target instanceof Element) || e.target.closest('#explore, #toasts, #ddmenu, dialog')) return;
    open = false;
    syncAsk();
  }, true);
  x.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || ddIsOpen() || document.body.classList.contains('selecting')) return;
    if (B.S.chatOpen) B.setChat(false);
    else if ($('ask-text').value.trim()) return;
    else { open = false; syncAsk(); $('ask-btn').focus({ preventScroll: true }); }
    e.preventDefault();
    e.stopPropagation(); // (the panel's own Esc)
  });
  syncAsk();
}
