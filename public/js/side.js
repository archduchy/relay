// A second session beside the open one (docs/features-build.md F33), in wide windows: its messages and a reply box of its
// own, to the left of the panel, which keeps everything else (its lists, prompts, later replies). Rules:
// - it is only there while a session is open in the panel, and never the same one;
// - its box belongs to S.sideId and to nothing else: the text is that session's draft (S.drafts), and what is sent goes to
//   the id its box had when it was sent. Both boxes say to whom they send.
// - in a window that got too narrow it steps aside and comes back with the room.
import { request, friendly } from './api.js';
import { el, setText, setHidden, setProp, setAttr, setClass, say, clock, toast, box, clipRun, mode, ddIsOpen, stickScroll, command, T, icon } from './util.js';
import { gripOf, initWidth, isNormal, layWidth, normalWidth, roomForTwo } from './panel-width.js';
import { needOf, stopOf, modelName, markSeen } from './row-bits.js';
import { sentWords } from './out-words.js';
import { nameOf } from './marks.js';
import { copyBtn, keepMsgs } from './messages.js';
import { formatted } from './format.js';
import { endedTitle } from './ended.js';

const $ = (id) => document.getElementById(id);
let B = null; // the board's side: { S, onBoard, openPanel, setFlag, sendReply, keepDrafts, redraw(pre), rowOf }
let P = null; // the parts of the second panel
let parked = null; // the session that was beside, while the window is too narrow for two
let M = { id: null, sig: '', busy: false }; // what is drawn in its message list

// ---------- to whom a box sends ----------
/** What is seen of a name beside another one: where both begin alike, that start is cut short, never the part that tells
    them apart. head: how much of the start stays. */
export function telling(name, other, head = 10) {
  let n = 0;
  if (!other || name === other) return name;
  while (n < name.length && name[n] === other[n]) n += 1;
  if (n < 16) return name; // told apart by its first words
  if (n === name.length) n = name.length - 16; // the other one only goes on: this one's own end
  let at = n;
  while (at > n - 12 && /[\p{L}\p{N}]/u.test(name[at - 1])) at -= 1; // from the start of a word, if one is near
  if (at === n - 12) at = n;
  return name.slice(0, head).trimEnd() + '…' + (head && name[at - 1] === ' ' ? ' ' : '') + name.slice(at);
}
/** The two names; the same name twice gets in front what differs: the account, the project, or the start of the id. */
function names(s, a, t, b) {
  if (a !== b) return [a, b];
  const f = [(x) => x.accountLabel, (x) => x.project || x.cwd, (x) => String(x.id).slice(-6)].find((g) => s && t && g(s) !== g(t));
  return f ? [(f(s) || '?') + ' · ' + a, (f(t) || '?') + ' · ' + b] : [a, b];
}
/** The line at a reply box says to whom it sends; the box and its buttons have the whole name. */
function toLine(form, field, name, other) {
  const sum = form.querySelector('.reply-note summary');
  let b = sum.querySelector('.reply-to');
  if (!b) { b = el('b', { class: 'reply-to' }); sum.replaceChildren(icon('info'), b, el('span', { class: 'reply-how', text: ' · the operator passes it on as your message' })); }
  setText(b, 'To: ' + telling(name, other));
  setClass(sum, 'alike', telling(name, other) !== name);
  setProp(sum, 'title', 'To: ' + name);
  setText(form.querySelector('label[for="' + field.id + '"]'), 'Reply to ' + name);
  for (const x of form.querySelectorAll('.reply-row .btn')) setAttr(x, 'aria-label', x.type === 'submit' ? 'Send reply to ' + name : 'Later: when to send the reply to ' + name);
}
let used = null; // the session whose box was written in last
/** That box is marked, wherever its session stands now. */
function markUsed() {
  setClass($('panel'), 'used', !!used && B.S.openId === used);
  if (P) setClass(P.root, 'used', !!used && B.S.sideId === used);
}
const nameAt = (id) => { const s = B.S.byId.get(id); return s ? nameOf(s) : null; };
const goneName = (id) => (id === B.S.openId && B.S.openTitle) || endedTitle(id); // of one that no longer runs

// ---------- its panel ----------
function build() {
  const b = (id, ic, label, run) => el('button', { id, class: 'btn icon', type: 'button', 'aria-label': label, title: label, on: { click: run } }, icon(ic));
  P = {
    title: el('h2', { id: 'side-title', text: 'Session' }), sub: el('p', { class: 'muted' }),
    flag: el('span', { class: 'flag' }, el('span', { class: 'ico', 'aria-hidden': 'true' }), el('span', { class: 'word' })),
    ask: el('p'), msgs: el('div', { id: 'side-msgs', class: 'msgs', tabindex: '0', role: 'group', 'aria-label': 'Messages' }),
    text: el('textarea', { id: 'side-text', maxlength: '4000', rows: '2' }), count: el('span', { class: 'count', text: '0/4000' }),
    go: el('button', { class: 'btn primary', type: 'submit', text: 'Send reply' }), st: el('p', { class: 'status', role: 'status', 'aria-live': 'polite' }),
    close: b('side-close', 'left', 'Close this session, keep the other', () => closeSide(true)),
    swap: b('side-swap', 'swap', 'Let the two sessions change places', swap),
  };
  P.asking = el('div', { class: 'question', hidden: true }, el('h3', { text: 'This session is asking' }), P.ask);
  P.sayAsk = askBox(P.asking, P.ask);
  P.form = el('form', { id: 'side-form', class: 'reply' }, el('label', { for: 'side-text', text: 'Reply' }), P.text,
    el('details', { class: 'note reply-note' }, el('summary', {}, icon('info')), el('p', { text: 'Permission prompts, question boxes, its lists and a reply for later are in the other panel: let the two change places (⇄).' })),
    el('p', { class: 'viewonly-note', text: "View only: this device can't send." }),
    el('div', { class: 'reply-row' }, P.count, P.go), P.st);
  P.root = el('section', { id: 'side', class: 'panel beside', role: 'dialog', 'aria-labelledby': 'side-title', 'data-view': 'board', hidden: true },
    el('div', { class: 'panel-head' }, P.close, el('div', { class: 'panel-titles' }, P.title, el('div', { class: 'panel-line' }, P.flag, P.sub)), P.swap),
    el('div', { class: 'panel-body side-body' }, el('p', { class: 'side-about', text: 'Messages and reply only. ⇄ brings the rest.' }), P.asking, P.msgs), P.form);
  $('panel').before(P.root);
  gripOf(P.root, 2);
  P.text.addEventListener('input', () => {
    const { S } = B;
    if (!S.sideId) return;
    S.drafts.set(S.sideId, P.text.value);
    setText(P.count, P.text.value.length + '/4000');
    B.keepDrafts();
  });
  P.text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.repeat) { e.preventDefault(); P.form.requestSubmit(); } });
  P.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = B.S.sideId; // the session of this box, whatever is opened while it is being sent
    if (!id) return;
    B.S.drafts.set(id, P.text.value);
    await B.sendReply(id, null, sentWords(B.S.operator, nameAt(id) ? '"' + nameAt(id) + '"' : 'the session'), [P.go]);
    drawSide();
  });
}

/** A long question shows its first lines (css); "Show all" is there only when something is cut. Gives back what writes its text. */
export function askBox(asking, p, hold = (f) => f()) {
  const all = el('button', { class: 'msg-more', type: 'button', 'aria-expanded': 'false', hidden: true, text: 'Show all', on: { click: () => hold(() => whole(!asking.classList.contains('whole'))) } });
  const whole = (on) => { setClass(asking, 'whole', on); setText(all, on ? 'Show less' : 'Show all'); setAttr(all, 'aria-expanded', on); };
  const fits = () => { if (p.clientHeight && !asking.classList.contains('whole')) setHidden(all, p.scrollHeight <= p.clientHeight + 1); };
  asking.append(all);
  new ResizeObserver(fits).observe(p);
  return (text) => { if (p.textContent !== text) { whole(false); setText(p, text); fits(); } };
}

/** With every reading, a role change and every change of the panels: what is in the boxes and round them. */
export function drawSide() {
  if (!B) return;
  const { S } = B, one = S.byId.get(S.openId), own = S.openId && (nameAt(S.openId) || S.openTitle || 'a session that has ended');
  const s = S.sideId && P ? S.byId.get(S.sideId) : null;
  // one that has ended keeps the name it had here; one that came here ended has the name the panel knew
  if (P && S.sideId && (s || P.id !== S.sideId)) { P.name = s ? nameOf(s) : endedTitle(S.sideId); P.id = S.sideId; }
  const [main, name] = S.sideId && P ? names(one, own, s, P.name || 'a session that has ended') : [own, null];
  if (main) toLine($('reply-form'), $('reply-text'), main, name);
  if (main && (one || S.openTitle)) setText($('panel-title'), telling(main, name, 0));
  markUsed();
  if (!S.sideId || !P) return;
  setText(P.title, P.name ? telling(name, main, 0) : 'Session ended');
  setProp(P.title, 'title', P.name || '');
  setText(P.sub, s ? [s.accountLabel, s.project || s.cwd, modelName(s.model)].filter(Boolean).join(' · ') : 'Session ended: it is no longer running.');
  B.setFlag(P.flag, s ? s.flag : 'idle', s ? needOf(s) : null);
  setHidden(P.asking, !(s && s.question && !stopOf(s)));
  P.sayAsk(s && s.question ? s.question : '');
  setProp(P.ask, 'title', s && s.question ? s.question : '');
  toLine(P.form, P.text, name, main);
  // the draft is the truth: it also changes elsewhere (taken back, sent from the answer queue)
  const d = S.drafts.get(S.sideId) || '';
  if (P.text.value !== d) P.text.value = d;
  setText(P.count, d.length + '/4000');
  setProp(P.text, 'disabled', !S.canSend);
  setProp(P.text, 'readOnly', !s);
  setProp(P.go, 'disabled', !S.canSend || !s || !!P.go._busy);
  if (s) markSeen(s.id, s.answeredAt);
}

// ---------- its messages: the newest ones, the rest is in the panel ----------
function msgNode(m) {
  const role = ['user', 'assistant', 'tool', 'peer'].includes(m.role) ? m.role : 'tool', id = M.id;
  const who = role === 'peer' ? 'From ' + (m.from || 'another session') : { user: 'User', assistant: 'Claude', tool: 'Tool' }[role];
  let text = String(m.text || '');
  const draw = () => (role === 'tool' ? el('p', { class: 'msg-t', text }) : formatted(text));
  const n = el('div', { class: 'msg ' + role }, el('div', { class: 'msg-h' }, el('span', { class: 'who', text: who, title: role === 'peer' ? who : null }), el('span', { class: 'msg-end' }, el('time', { text: clock(m.at) }), copyBtn(() => [text, 'Message copied']))), draw());
  if (m.cut && m.key) {
    const b = el('button', { class: 'msg-more', type: 'button', text: 'Show all' });
    b.addEventListener('click', async () => {
      if (b.disabled) return;
      b.disabled = true;
      try {
        const d = await request('GET', '/api/sessions/' + encodeURIComponent(id) + '/message?key=' + encodeURIComponent(m.key));
        if (!n.isConnected || !d || !d.message) return;
        text = String(d.message.text || '');
        n.querySelector('.msg-t').replaceWith(draw());
        b.remove();
      } catch (e) { b.disabled = false; toast(friendly(e), 'error'); }
    });
    n.append(b);
  }
  return n;
}
export async function loadSide() {
  const id = B && B.S.sideId;
  if (!id || !P) return;
  const first = M.id !== id;
  if (first) { M = { id, sig: '', busy: false }; P.msgs.replaceChildren(el('p', { class: 'muted loading', text: 'Reading the messages…' })); say(P.st, ''); }
  const own = M;
  if (own.busy) return;
  own.busy = true;
  try {
    const list = (await request('GET', '/api/sessions/' + encodeURIComponent(id) + '/messages?limit=30')).messages || [];
    if (own !== M || B.S.sideId !== id) return;
    if (own.failed) { own.failed = false; say(P.st, ''); }
    const last = list[list.length - 1], sig = [list.length, last ? [last.key, last.at, String(last.text).length] : ''].join('|');
    if (sig === own.sig) return;
    const fresh = !own.sig;
    own.sig = sig;
    stickScroll(P.msgs, () => { keepMsgs(P.msgs, list, msgNode); if (!list.length) P.msgs.append(el('p', { class: 'muted', text: 'No messages yet.' })); }, fresh);
  } catch (e) {
    if (own === M) { own.failed = true; say(P.st, friendly(e), true); }
  } finally { own.busy = false; }
}

// ---------- open, change places, close ----------
/** Inside the board's own drawing: the second panel is there or not. */
export function laySide() {
  if (!B) return;
  const on = !!B.S.sideId;
  if (on && !P) build();
  if (P) setHidden(P.root, !on);
  setClass(document.body, 'side-open', on);
  layWidth();
  if (!on) drawSide(); // (alone again: its whole name)
}
function move(fn) {
  // the ask bar goes along from where it was (as it does for the first panel, util.js)
  const x = document.querySelector('footer.explore'), F = x && box(x);
  fn();
  const G = x && box(x);
  if (x && mode() === 'full' && F.width && G.width && Math.abs(F.left - G.left) + Math.abs(F.width - G.width) > 2) clipRun('explore', x, F, { duration: T.warp, still: true });
}
export const canBeside = (id) => !!B.S.openId && B.S.openId !== id && roomForTwo();
export function openBeside(id) {
  const { S } = B;
  if (!S.byId.has(id)) return;
  if (!S.openId || S.openId === id) return void B.openPanel(id);
  if (!roomForTwo()) return void toast('This window is too narrow for two sessions side by side.', 'warn');
  if (S.sideId !== id) {
    const src = B.rowOf(id), F = src ? box(src) : null, was = !!S.sideId;
    S.sideId = id;
    parked = null;
    move(() => B.redraw(laySide));
    drawSide();
    if (!was && mode() === 'full') clipRun('side', P.root, F, { duration: T.warp });
    loadSide();
  }
  P.close.focus({ preventScroll: true });
}
export function closeSide(focus = false) {
  const { S } = B, id = S.sideId;
  parked = null;
  if (!id) return;
  S.sideId = null;
  move(() => B.redraw(laySide));
  const li = focus && B.rowOf(id);
  if (li) li.querySelector('.row-main').focus({ preventScroll: true });
}
/** The panel is about to show `id`: when that is the one beside, the two change places. */
export function sideFor(id) {
  const { S } = B || {};
  if (!S) return;
  if (S.sideId === id) {
    const to = S.openId && S.openId !== id ? S.openId : null;
    if (to && P) { P.name = nameAt(to) || goneName(to); P.id = to; }
    S.sideId = to;
  }
  if (parked === id) parked = null;
}
/** The panel closes: gives the session that takes its place, or null. */
export function sideNext(all) {
  const id = B && !all ? B.S.sideId : null;
  parked = null;
  if (B) B.S.sideId = null;
  if (B && all && P && !P.root.hidden) laySide();
  return id;
}
function swap() {
  const { S } = B;
  if (!S.sideId) return;
  B.openPanel(S.sideId);
  P.swap.focus({ preventScroll: true });
}
/** The window's size changed: with too little room the second one steps aside, and it is back with the room. */
function room() {
  const { S } = B;
  if (S.sideId && !roomForTwo()) { parked = S.sideId; S.sideId = null; B.redraw(laySide); } else if (parked && S.openId && roomForTwo()) {
    if (S.openId !== parked && S.byId.has(parked)) { S.sideId = parked; B.redraw(laySide); drawSide(); loadSide(); }
    parked = null;
  }
}
/** What the "⋯" of a row or of the panel offers. */
export const besideItems = (id) => (B && B.S.openId && B.S.openId !== id && id !== B.S.sideId ? [{ text: roomForTwo() ? 'Open beside the other' : 'Open beside (window too narrow)', disabled: !roomForTwo(), run: () => openBeside(id) }] : []);
export const widthItems = () => (isNormal() || innerWidth < 900 ? [] : [{ text: 'Normal panel width', run: normalWidth }]);

export function initSide(board) {
  B = board;
  B.S.sideId = null;
  document.addEventListener('focusin', (e) => {
    if (!e.target.matches('#reply-text,#side-text')) return;
    used = e.target.id === 'side-text' ? B.S.sideId : B.S.openId;
    markUsed();
  });
  initWidth(() => !!B.S.sideId, room);
  // first of all listeners for Escape: with the keyboard in it, that closes this one
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || !B.onBoard() || !B.S.sideId || ddIsOpen() || document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape' && P.root.contains(document.activeElement)) { e.preventDefault(); e.stopImmediatePropagation(); closeSide(true); }
  });
  command({ title: 'The two open sessions: change places', run: swap, when: () => !!B.S.sideId, view: 'board' });
  command({ title: 'Close the second session', run: () => closeSide(true), when: () => !!B.S.sideId, view: 'board' });
  command({ title: 'Normal panel width', run: normalWidth, when: () => !isNormal() && innerWidth >= 900, view: 'board' });
}
