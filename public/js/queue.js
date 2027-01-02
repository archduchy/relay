import { request } from './api.js';
import { sentAside } from './lock.js';
import { el, trouble, setText, setHidden, setAttr, setProp, setClass, say, toast, toMs, ago, clock, setting, command, ddIsOpen, settingsOpen, showDialog, closeDialog, wireDialog, onBeside, foldOpen, mode, edgeFade } from './util.js';
import { needOf, stopOf, asksYou } from './row-bits.js';
import { stopLines } from './panel-work.js';
import { sentWords } from './out-words.js';
import { nameOf } from './marks.js';
import { formatted } from './format.js';
import { promptsOf, setQueueSession, queueHooks, awayOn } from './prompts.js';
import { openAway } from './away.js';

const $ = (id) => document.getElementById(id);
const REST = 600; // after going on: a second press of a double click must not answer the next session
const ON_ITS_WAY = 30 * 60000, TAIL = 1500;
let B = null; // the board's side: { S, onBoard, send, syncSend, keepDrafts, setFlag, openPanel, loadOutbox, closed() }
const Q = { on: false, ids: [], done: new Map(), skipped: new Set(), gone: new Set(), id: null, end: false, rest: 0, read: '', title: '', quick: null };

// ---------- who is in it ----------
const RANK = { box: 0, prompt: 1, question: 2, error: 3, limit: 4, slow: 5 };
function rank(s) {
  const held = promptsOf(s.id);
  if (held.length) return held.some((p) => p.kind === 'question') ? 0 : 1;
  return RANK[needOf(s)] ?? 6;
}
// one that is not held here (Away mode is off) can only be decided there
const AT_PC = { box: 'Answer this in its own box, on the PC. With Away mode on, its next boxes come here. A reply here does not answer the box itself.', prompt: 'Its permission prompt is open at the PC. A reply here does not decide it.' };
const get = (id) => B.S.byId.get(id);
const needs = (s) => !!s && (asksYou(s) || promptsOf(s.id).length > 0);
/** A reply written since its last answer is on its way: nothing to do for it now. */
const answered = (s) => !promptsOf(s.id).length && (B.S.outItems || []).some((i) => i.type === 'reply' && i.targetId === s.id && ['queued', 'picked', 'sent'].includes(i.status)
  && i.createdAt > (toMs(s.answeredAt) || 0) && Date.now() - i.createdAt < ON_ITS_WAY);
const waiting = () => B.S.all.filter((s) => needs(s) && !answered(s))
  .sort((a, b) => rank(a) - rank(b) || (toMs(a.lastActivityAt) || 0) - (toMs(b.lastActivityAt) || 0) || nameOf(a).localeCompare(nameOf(b)));

// ---------- the control ----------
function drawButton() {
  const n = waiting().length, b = $('queue-btn');
  setText($('queue-n'), n || '');
  setProp(b, 'disabled', !n);
  // the page's one blue button is what there is to do now: answering first, a new session else
  const first = n > 0 && B.S.canSend;
  setClass(b, 'primary', first);
  setClass($('new-btn'), 'primary', !first);
  setAttr(b, 'aria-label', n ? 'Answer the ' + (n === 1 ? 'one session' : n + ' sessions') + ' that need' + (n === 1 ? 's' : '') + ' you, one after the other' : 'No session needs you');
}

// ---------- with every poll ----------
export function syncQueue() {
  drawButton();
  if (!Q.on) return;
  const back = [];
  for (const id of Q.ids) {
    const s = get(id);
    if (Q.gone.has(id)) { if (needs(s) && !answered(s)) back.push(id); } else if (Q.done.has(id)) {
      // it has answered since and asks again, or it has a prompt that was not there then
      const was = Q.done.get(id);
      if (needs(s) && ((toMs(s.answeredAt) || 0) > was.at || promptsOf(id).some((p) => !was.held.includes(p.id)))) back.push(id);
    } else if (id !== Q.id && !needs(s)) { Q.gone.add(id); Q.skipped.delete(id); }
  }
  for (const id of back) if (id !== Q.id) { Q.ids.splice(Q.ids.indexOf(id), 1); Q.gone.delete(id); Q.done.delete(id); Q.ids.push(id); }
  for (const s of waiting()) if (!Q.ids.includes(s.id)) Q.ids.push(s.id);
  if (Q.end) drawEnd(); else drawNow();
}

// ---------- the one he is at ----------
const walk = () => Q.ids.filter((id) => id === Q.id || !Q.gone.has(id));
const left = () => Q.ids.filter((id) => !Q.gone.has(id) && !Q.done.has(id) && needs(get(id)));
const nextOf = (from) => Q.ids.slice(from + 1).find((id) => !Q.gone.has(id) && !Q.done.has(id) && needs(get(id)));
const prevOf = (from) => Q.ids.slice(0, from).findLast((id) => !Q.gone.has(id));
const at = () => (Q.end ? Q.ids.length : Q.ids.indexOf(Q.id));

function drawNow() {
  const s = get(Q.id), w = walk(), held = promptsOf(Q.id).length;
  if (s) Q.title = nameOf(s);
  setText($('queue-at'), w.indexOf(Q.id) + 1 + ' of ' + w.length);
  setText($('queue-title'), Q.title || 'Session ended');
  setText($('queue-sub'), s ? [s.accountLabel, s.project || s.cwd, 'waiting ' + ago(s.lastActivityAt).replace(' ago', '')].filter(Boolean).join(' · ') : 'This session has ended.');
  B.setFlag($('queue-flag'), s ? s.flag : 'idle', s ? needOf(s) : null);
  const over = Q.done.has(Q.id) ? 'You have answered this one. It gets the reply from the operator.' : !s ? 'It is no longer running. Your text stays here to copy.' : !needs(s) ? 'It no longer needs you.' : stopOf(s) ? stopLines(s, B.S.usage).join(' ') : !held && AT_PC[needOf(s)] || '';
  setText($('queue-over'), over);
  setHidden($('queue-over'), !over);
  const aw = $('queue-away'), offer = over === AT_PC.box && B.S.canControl && !awayOn(), keep = !offer && !aw.hidden && aw.dataset.id === Q.id; // (its room stays while he is at this one: nothing under it moves)
  setAttr(aw, 'data-id', Q.id);
  setHidden(aw, !offer && !keep);
  setClass(aw, 'kept', keep);
  const slow = !!s && needOf(s) === 'slow', q = s && !held && !stopOf(s) ? s.question : '';
  setHidden($('queue-question'), !q);
  setText($('queue-question-text'), q || '');
  setText($('queue-question').querySelector('h3'), slow ? 'Perhaps waiting for you' : 'This session is asking');
  setClass($('queue-question'), 'guess', slow);
  $('queue-send')._off = !s;
  setProp($('queue-open'), 'disabled', !s);
  for (const b of $('queue-quick').querySelectorAll('button')) b._off = !s;
  setProp($('queue-back'), 'disabled', !prevOf(at()));
  B.syncSend();
  const key = Q.id + '|' + (s ? s.answeredAt || '' : '');
  if (s && key !== Q.read) { const again = Q.read.startsWith(Q.id + '|'); Q.read = key; readLines(Q.id, key, again); }
}
/** The last thing he wrote and the last answer, the end of each: that is where the question is. */
async function readLines(id, key, again) {
  const host = $('queue-lines');
  if (!again) host.replaceChildren(el('p', { class: 'muted', text: 'Reading the last lines…' }));
  try {
    const d = await request('GET', '/api/sessions/' + encodeURIComponent(id) + '/messages?limit=20');
    if (!Q.on || Q.read !== key) return;
    const l = (d && d.messages) || [], a = l.findLastIndex((m) => m.role === 'assistant'), u = l.findLastIndex((m) => m.role === 'user');
    const show = [...new Set([Math.min(a, u), Math.max(a, u)])].filter((i) => i >= 0).map((i) => l[i]);
    host.replaceChildren(...(show.length ? show.map(line) : [el('p', { class: 'muted', text: 'No messages to show.' })]));
  } catch (e) {
    if (Q.read !== key) return;
    Q.read = Q.id + '|?'; // asked again with the next poll
    if (!again) host.replaceChildren(el('p', { class: 'muted' }, ...trouble('Could not read the last lines', 'Trying again…')));
  }
}
function tail(t) {
  if (t.length <= TAIL) return t;
  const end = t.slice(-TAIL), nl = end.indexOf('\n');
  return '…\n' + (nl >= 0 && nl < 300 ? end.slice(nl + 1) : end);
}
const line = (m) => el('div', { class: 'msg ' + m.role },
  el('div', { class: 'msg-h' }, el('span', { class: 'who', text: m.role === 'user' ? 'User' : 'Claude' }), el('time', { text: clock(m.at) })), formatted(tail(String(m.text || ''))));

function show(id, told = '', first = false) {
  Q.id = id;
  Q.end = false;
  Q.rest = Date.now() + REST;
  Q.title = '';
  const dlg = $('queue-dialog'), text = $('queue-text');
  setClass(dlg, 'ended', false);
  setQueueSession(id);
  text.value = B.S.drafts.get(id) || '';
  size();
  say($('queue-status'), told);
  drawNow();
  $('queue-body').scrollTop = 0;
  move($('queue-body'), first);
  focus();
}
// a touch screen would open its keyboard over the question
function focus() { ($('queue-text').disabled || !matchMedia('(pointer:fine)').matches ? $('queue-title') : $('queue-text')).focus({ preventScroll: true }); }
function move(n, first = false) {
  // what comes in takes no press until it has settled
  setClass($('queue-dialog'), 'rest', true);
  setTimeout(() => { if (Date.now() >= Q.rest - 20) setClass($('queue-dialog'), 'rest', false); }, REST);
  if (!first && mode() === 'full') foldOpen('queue', n);
}
const size = () => setText($('queue-count'), $('queue-text').value.length + '/4000');

// ---------- the end ----------
function finish(told = '') {
  Q.end = true;
  Q.id = null;
  Q.read = '';
  Q.rest = Date.now() + REST;
  setQueueSession(null);
  setClass($('queue-dialog'), 'ended', true);
  say($('queue-status'), told);
  drawEnd();
  move($('queue-end'));
  ($('queue-again').hidden ? $('queue-done') : $('queue-again')).focus({ preventScroll: true });
}
function drawEnd() {
  const l = left(), sent = Q.done.size, skipped = l.filter((id) => Q.skipped.has(id)).length;
  setText($('queue-at'), '');
  setText($('queue-title'), l.length ? 'That was the last one' : 'Nothing else needs you');
  setText($('queue-end-text'), [sent ? 'You answered ' + sent + (sent === 1 ? ' session.' : ' sessions.') : '',
    skipped ? skipped + (skipped === 1 ? ' skipped one still needs you.' : ' skipped ones still need you.') : '',
    l.length > skipped ? l.length - skipped + ' more since you started.' : ''].filter(Boolean).join(' ') || 'All of them were taken care of.');
  setHidden($('queue-again'), !l.length);
  setText($('queue-again'), l.length === 1 ? 'Go to it' : 'Go through these ' + l.length);
  setProp($('queue-back'), 'disabled', !prevOf(at()));
}

// ---------- going on ----------
const resting = () => Date.now() < Q.rest;
function next(told) {
  const id = nextOf(at());
  if (id) show(id, told); else finish(told);
}
function skip() {
  if (Q.end || resting() || $('queue-send')._busy) return;
  if (!Q.done.has(Q.id) && needs(get(Q.id))) Q.skipped.add(Q.id); else if (!Q.done.has(Q.id)) Q.gone.add(Q.id);
  next();
}
function back() {
  const id = prevOf(at());
  if (id && !resting() && !$('queue-send')._busy) show(id);
}
function settle(id) {
  const s = get(id);
  Q.done.set(id, { at: toMs(s && s.answeredAt) || 0, held: promptsOf(id).map((p) => p.id) });
  Q.skipped.delete(id);
}
async function answer(text, typed) {
  const id = Q.id, btns = [$('queue-send'), $('queue-skip'), ...$('queue-quick').querySelectorAll('button')];
  if (Q.end || resting() || !B.S.canSend || !get(id)) return;
  if (!text) return say($('queue-status'), 'Write a reply first, or press Skip.', true);
  const name = Q.title;
  setProp($('queue-back'), 'disabled', true);
  const ok = await B.send(btns, '/api/sessions/' + encodeURIComponent(id) + '/reply', { text }, null, $('queue-status'), () => { if (typed) sentAside(id, text); });
  setProp($('queue-skip'), 'disabled', false); // (it sends nothing, so syncSend leaves it alone)
  if (ok) {
    settle(id);
    // more typed while it was being sent stays
    if (typed && (B.S.drafts.get(id) || '').trim() === text) { B.S.drafts.delete(id); B.keepDrafts(true); }
    B.loadOutbox();
  }
  if (!Q.on || Q.id !== id) return;
  if (ok) next(sentWords(B.S.operator, '"' + (name.length > 60 ? name.slice(0, 59) + '…' : name) + '"')); else drawNow();
}
function drawQuick() {
  const list = setting('quick'), sig = JSON.stringify(list), row = $('queue-quick');
  if (sig === Q.quick) return;
  Q.quick = sig;
  row.replaceChildren(el('span', { class: 'quick-l', text: 'Sends at once:' }), ...list.map((t) => el('button', { class: 'btn small', type: 'button', 'data-send': '', title: 'Sends at once and goes on: ' + t, on: { click: () => answer(t, false) } }, el('span', { text: t }))));
  setHidden(row, !list.length);
}
export { drawQuick as drawQueueQuick };

function open() {
  const l = waiting();
  if (Q.on || !B.S.canSend) return;
  if (!l.length) return void toast('No session needs you.');
  Object.assign(Q, { on: true, ids: l.map((s) => s.id), done: new Map(), skipped: new Set(), gone: new Set(), read: '' });
  drawQuick();
  showDialog($('queue-dialog'));
  show(Q.ids[0], '', true);
}
const close = () => { if (Q.on) closeDialog($('queue-dialog')); };
export { close as closeQueue };

export function initQueue(board) {
  B = board;
  const dlg = $('queue-dialog');
  wireDialog(dlg);
  onBeside(dlg, () => { if (!resting()) close(); });
  dlg.addEventListener('close', () => { Q.on = false; Q.id = null; setQueueSession(null); B.closed(); });
  $('queue-btn').addEventListener('click', open);
  for (const id of ['queue-close', 'queue-done']) $(id).addEventListener('click', close);
  $('queue-open').addEventListener('click', () => { const id = Q.id; close(); if (id) B.openPanel(id); });
  $('queue-skip').addEventListener('click', skip);
  $('queue-away').addEventListener('click', () => { close(); openAway(); });
  $('queue-back').addEventListener('click', back);
  $('queue-again').addEventListener('click', () => { if (resting()) return; const id = left()[0]; if (id) show(id); });
  $('queue-form').addEventListener('submit', (e) => { e.preventDefault(); answer($('queue-text').value.trim(), true); });
  $('queue-text').addEventListener('input', () => { B.S.drafts.set(Q.id, $('queue-text').value); B.keepDrafts(); size(); });
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.repeat && e.target === $('queue-text')) { e.preventDefault(); $('queue-form').requestSubmit(); }
    if (!e.altKey || e.ctrlKey || e.metaKey || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    e.preventDefault();
    if (e.repeat) return;
    if (e.key === 'ArrowDown') skip(); else back();
  });
  // a prompt was answered on its card: on to the next, unless it has another one or a reply is being written
  queueHooks({
    onNews: syncQueue,
    onGone: (id) => {
      if (!Q.on || Q.id !== id) return;
      if (promptsOf(id).length || $('queue-text').value.trim()) { drawNow(); return void focus(); }
      settle(id);
      next();
    },
  });
  command({ title: 'Answer the ones that need you', keys: 'A', run: open, when: () => B.S.canSend && !ddIsOpen() && !settingsOpen(), view: 'board' });
  edgeFade($('queue-quick'));
  drawQuick();
}
