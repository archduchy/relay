// Parts of the board's detail panel (docs/features-build.md batch 1): the steps (G1), the near-full line with "Ask it to
// hand off" (F16), the quick replies (F4), the "New since you looked" line (G6) and taking a queued message back (G23).
import { request, friendly } from './api.js';
import { changeAside } from './lock.js';
import { el, trouble, reconcile, setText, setHidden, setAttr, setProp, foldOpen, foldClose, clearClosing, fmtK, toMs, toast, setting, edgeFade } from './util.js';
import { sentWords } from './out-words.js';
import { syncAsk } from './ask-bar.js';
import { hasPlan, planCount } from './row-bits.js';
import { readDetail } from './panel-work.js';
import { fitPanel, twoPart } from './panel-room.js';

const $ = (id) => document.getElementById(id);
let B = null; // the board's side: { S, send, syncSend, loadOutbox, loadChat, updateCount, keepDrafts }

// ---------- steps: a fold-out, read when the panel opens and when the session's plan changes ----------
const STEP = { more: ['', 'And'], completed: ['check', 'Done'], in_progress: ['●', 'Now'], pending: ['○', 'To do'] };
const P = { id: null, sig: '', open: false, plan: null };
const note = (t) => $('steps-list').replaceChildren(el('li', { class: 'muted note-li' }, ...[t].flat()));
function stepsHead() {
  twoPart($('steps-toggle'), P.open, 'Steps ' + planCount(P.plan).replace(' of ', '/'), !P.open && P.plan && P.plan.current ? ' · ' + P.plan.current : '');
  setAttr($('steps-toggle'), 'aria-expanded', P.open);
}
function showCurrent() {
  const ol = $('steps-list'), li = ol.querySelector('[aria-current]');
  if (li) ol.scrollTop = Math.max(0, li.offsetTop - ol.offsetTop - ol.clientHeight / 3);
}
/** again: the panel was opened, so the list is read anew. */
export function showSteps(s, again = false) {
  const id = s ? s.id : null;
  if (again || id !== P.id) {
    if (id !== P.id) note('Reading the steps…');
    P.id = id;
    P.sig = '';
  }
  setHidden($('panel-steps'), !hasPlan(s));
  if (!hasPlan(s)) { P.sig = ''; return; }
  P.plan = s.plan;
  stepsHead();
  const sig = JSON.stringify(s.plan);
  if (sig !== P.sig) { P.sig = sig; readSteps(id, sig); }
}
async function readSteps(id, sig) {
  const mine = () => id === P.id && sig === P.sig;
  try {
    const d = await readDetail(id);
    if (!mine()) return;
    const items = ((d && d.plan && d.plan.items) || []).map((x, i) => ({ ...x, i }));
    if (!items.length) return note('No steps to show.');
    // the hub lists the first 30 steps, the count is of all of them
    const more = P.plan.total - items.length;
    if (more > 0) items.push({ i: 'more', status: 'more', text: more + ' more not listed' });
    const ol = $('steps-list'), first = !!ol.querySelector('.note-li');
    reconcile(ol, items, (x) => x.i, () => el('li', {}, el('span', { class: 'ico', 'aria-hidden': 'true' }), el('span', { class: 'sr' }), el('span', { class: 'st' })), (li, x) => {
      const st = Object.hasOwn(STEP, String(x.status)) ? x.status : 'pending', [ico, word] = STEP[st];
      setAttr(li, 'data-status', st);
      if (st === 'in_progress') setAttr(li, 'aria-current', 'step'); else li.removeAttribute('aria-current');
      setText(li.children[0], ico);
      setText(li.children[1], word + ': ');
      setText(li.children[2], x.text);
    });
    if (first) showCurrent();
  } catch (e) {
    if (!mine()) return;
    // a hub without this route says 404: asked again when the plan changes, anything else with the next poll
    if (e.status !== 404) P.sig = '';
    if ($('steps-list').querySelector('.note-li')) note(trouble('Could not read the steps', 'Trying again…'));
  }
}
function toggleSteps() {
  const ol = $('steps-list');
  P.open = !P.open;
  stepsHead();
  if (P.open) { clearClosing('steps', ol); ol.hidden = false; fitPanel(); showCurrent(); foldOpen('steps', ol); }
  else foldClose('steps', ol, () => { if (!P.open) { ol.hidden = true; fitPanel(); } });
}

// ---------- ready texts: one tap sends, what is typed stays ----------
let lastTap = '', lastTapAt = 0;
async function sendNow(text, btn) {
  const { S } = B, id = S.openId, key = id + '\n' + text;
  if (!id || !S.canSend || !S.byId.has(id)) return;
  if (key === lastTap && Date.now() - lastTapAt < 1500) return; // a double click is one message
  lastTap = key;
  lastTapAt = Date.now();
  const btns = [...$('quick').querySelectorAll('button'), $('panel-full-btn')];
  if (await B.send(btns, '/api/sessions/' + encodeURIComponent(id) + '/reply', { text }, sentWords(S.operator))) B.loadOutbox();
  else lastTap = '';
  if (btn.isConnected && !btn.disabled && document.activeElement === document.body) btn.focus({ preventScroll: true });
}
let quickSig = null;
export function renderQuick() {
  const list = setting('quick'), sig = JSON.stringify(list), row = $('quick');
  if (sig === quickSig) return;
  quickSig = sig;
  row.replaceChildren(el('span', { class: 'quick-l', text: 'Sends at once:' }), ...list.map((t) => el('button', { class: 'btn small', type: 'button', 'data-send': '', title: 'Sends at once: ' + t, on: { click: (e) => sendNow(t, e.currentTarget) } }, el('span', { text: t }))));
  setHidden(row, !list.length);
  B.syncSend();
}

// ---------- near full ----------
const ASKED_MS = 30 * 60000;
export function showFull(s) {
  const lim = (s && s.contextLimit) || 240000, used = (s && s.contextTokens) || 0, on = used / lim > 0.8;
  setHidden($('panel-full'), !on);
  if (!on) return;
  setText($('panel-full-text'), 'Context ' + Math.floor(used / lim * 100) + '% full: ' + fmtK(used) + ' of ' + fmtK(lim));
  // asked already and on its way: not a second time by mistake
  const asked = (B.S.outItems || []).some((i) => i.targetId === s.id && i.text === setting('handoff') && ['queued', 'picked', 'sent'].includes(i.status) && Date.now() - i.createdAt < ASKED_MS);
  const btn = $('panel-full-btn');
  btn._off = asked;
  setText(btn, asked ? 'Asked to hand off' : 'Ask it to hand off');
  setProp(btn, 'title', 'Sends: ' + setting('handoff'));
}

// ---------- "New since you looked" ----------
const NEW = { role: 'new-line' };
/** The messages with the line above the first one newer than `from` (0: no line). */
export function withNewLine(list, from) {
  const i = from ? list.findIndex((m) => toMs(m.at) > from) : -1;
  return i < 0 ? list : [...list.slice(0, i), NEW, ...list.slice(i)];
}
export const newLine = () => el('p', { class: 'new-line', text: 'New since you looked' });

// ---------- take back a queued message ----------
export const taken = new Set(); // ids taken back here: a list asked for before that does not bring them back
export function takeBtn(it) {
  if (it.status !== 'queued' && it.status !== 'waiting' || it.type !== 'reply' && !B.S.canControl) return null;
  const b = el('button', { class: 'btn small take', type: 'button', text: 'Take back', title: 'The operator does not have it yet' });
  b.addEventListener('click', () => takeBack(it, b));
  return b;
}
async function takeBack(it, b) {
  if (b.disabled || !B.S.canSend) return;
  b.disabled = true;
  try {
    const d = await request('POST', '/api/outbox/' + encodeURIComponent(it.id) + '/cancel', null, { landed: (x) => {
      const text = String((x && x.text) || it.text || '');
      if (it.type === 'reply' && it.targetId) takenAside(it.targetId, text);
      else if (it.type === 'ask') changeAside((a) => { a.ask = a.ask.trim() ? a.ask.replace(/\s+$/, '') + '\n\n' + text : text; });
    } });
    taken.add(it.id);
    putBack(it, String((d && d.text) || it.text || ''));
  } catch (e) {
    b.disabled = false;
    toast(friendly(e), e.code === 'already_picked' ? 'warn' : 'error');
  }
  B.loadOutbox();
  if (it.type === 'ask' && B.S.chatOpen) B.loadChat(); // the hub took its line out of the chat too
}
const draftOf = (id) => (B.S.openId === id ? $('reply-text').value : B.S.drafts.get(id) || '');
function setDraft(id, text, sent = false) {
  if (text) B.S.drafts.set(id, text); else B.S.drafts.delete(id);
  if (B.S.openId === id) { $('reply-text').value = text; B.updateCount(); }
  B.keepDrafts(sent);
}
/** A text taken back that is on its way to another session (pass-on.js) stands in its old reply box meanwhile, under
 *  what is being written there. Returns the way to take it out again. */
export function putAside(id, text) {
  const was = draftOf(id), now = was.trim() ? was.replace(/\s+$/, '') + '\n\n' + text : text;
  setDraft(id, now);
  const there = draftOf(id); // (a text box writes line ends its own way)
  // .landed: the same while the screen is locked (lock.js)
  return Object.assign(() => { if (draftOf(id) === there) setDraft(id, was, true); },
    { landed: () => changeAside((d) => { if (![now, there].includes(d.replies[id])) return; if (was) d.replies[id] = was; else delete d.replies[id]; }) });
}
/** Taken back at the hub, and the screen was locked before its answer came: the text is in its old box after the code. */
export const takenAside = (id, text) => changeAside((d) => { const was = (d.replies[id] || '').replace(/\s+$/, ''); d.replies[id] = was ? was + '\n\n' + text : text; });
/** Its text goes where it was written, unless something else is being written there. */
function putBack(it, text) {
  const { S } = B;
  if (it.type === 'reply' && it.targetId) {
    if (!draftOf(it.targetId).trim()) {
      setDraft(it.targetId, text);
      if (S.openId === it.targetId) $('reply-text').focus({ preventScroll: true });
      return;
    }
  } else if (it.type === 'ask' && !$('ask-text').value.trim()) {
    $('ask-text').value = text;
    syncAsk();
    $('ask-text').focus({ preventScroll: true });
    B.keepDrafts();
    return;
  } else if (it.type === 'new_session' && !$('new-prompt').value.trim() && !$('new-cwd').value.trim()) {
    $('new-prompt').value = text;
    $('new-cwd').value = it.cwd || '';
    return void toast('Taken back. It is in "New session" again.', 'ok');
  }
  toast('Taken back, not sent: "' + (text.length > 80 ? text.slice(0, 80) + '…' : text) + '"', 'ok');
}

export function initPanelBits(board) {
  B = board;
  $('steps-toggle').addEventListener('click', toggleSteps);
  $('panel-full-btn').addEventListener('click', (e) => sendNow(setting('handoff'), e.currentTarget));
  renderQuick();
  edgeFade($('quick')); // one line that scrolls in a low window
}
