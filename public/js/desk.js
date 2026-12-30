import { el, reconcile, setText, setHidden, setAttr, setProp, clock, ago, command, onSettings, setting, settingsOpen, toast, icon, setMark } from './util.js';
import { call, has, onDesk } from './desk-bridge.js';
import { NEED, asksYou, needOf } from './row-bits.js';
import { isDue, marksOf, nameOf } from './marks.js';
import { isQuiet } from './quiet.js';
import { stopAloud } from './aloud.js';
import { noStore } from './fault.js';

let B = null; // the board's side: { S, onBoard, refresh }
let readAt = 0;

// ---------- the count on the taskbar button ----------
let sent = null, retryAt = 0;
async function badge() {
  if (!B || !has('win_badge') || !B.S.counts || Date.now() < retryAt) return;
  const n = setting('badge') ? Math.max(0, Math.min(9999, Math.floor(Number(B.S.counts.needsYou) || 0))) : 0;
  if (n === sent) return;
  sent = n;
  const a = await call('win_badge', n);
  if (!(a && a.ok) && sent === n) { sent = null; retryAt = Date.now() + 30000; }
}

// ---------- notices ----------
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const cut = (t, n) => Array.from(String(t || '')).slice(0, n).join('');
let told = null; // sessions that need him and are dealt with: told, or waiting already when the page loaded
const held = new Set(); // new, but not now: quiet hours, or put out of sight for a while
const here = (id) => !document.hidden && !MINI.on && B.onBoard() && !settingsOpen() && (id === B.S.openId || id === B.S.sideId);
// (isHidden in marks.js is about the board, where one that needs him always shows; a notice respects what he hid)
function put(s) {
  const m = marksOf(s);
  return !!m.hide && !isDue(s) && (m.hide === 'change' ? !((Number(s.lastActivityAt) || 0) > (m.hideAt || 0)) : m.hide > Date.now());
}
function notices() {
  const { S } = B, needs = S.all.filter(asksYou);
  if (told === null) { told = new Set(needs.map((s) => s.id)); return; }
  // it went on, or it is dealt with: the next time is a new one. One that is only missing from this list keeps its place
  for (const id of [...told, ...held]) if (S.byId.has(id) && !asksYou(S.byId.get(id))) { told.delete(id); held.delete(id); }
  for (const s of needs) {
    if (told.has(s.id)) continue;
    if (!setting('notices') || !has('win_notify') || here(s.id)) { told.add(s.id); held.delete(s.id); continue; }
    if ((isQuiet() && !marksOf(s).pin) || put(s)) { held.add(s.id); continue; }
    told.add(s.id);
    held.delete(s.id);
    const why = NEED[needOf(s)];
    if (UUID.test(s.id)) call('win_notify', s.id, cut(nameOf(s).replace(/\s+/g, ' ').trim() || 'Session', 120), cut((why ? why[1] : 'Needs you') + (s.question ? ': ' + s.question : s.project ? ' · ' + s.project : ''), 500));
  }
}

// ---------- the mini window ----------
const MINI = { on: false, dlg: null, r: null, t: 0, asked: 0 };
const RANK = { prompt: 0, box: 1, question: 2, limit: 4, error: 4, slow: 5 };
const urgent = () => B.S.all.filter(asksYou).map((s) => [RANK[needOf(s)] ?? 3, Number(s.answeredAt) || Number(s.lastActivityAt) || 0, s]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
const small = () => innerWidth <= 660 && innerHeight <= 440; // (its limits are 640 x 420)
function build() {
  const back = el('button', { class: 'btn small mini-back', type: 'button', title: 'Back to the normal window', text: 'Back', on: { click: () => leave() } });
  const r = MINI.r = { n: el('b', { class: 'mini-n' }), word: el('span', { class: 'mini-w' }), list: el('ul', { class: 'mini-l' }), line: el('p', { class: 'mini-s', role: 'status' }), back };
  const head = el('div', { class: 'mini-h' }, el('span', { class: 'mini-c', role: 'status' }, r.n, ' ', r.word), back);
  const dlg = MINI.dlg = el('dialog', { class: 'mini', 'aria-label': 'Mini window' }, head, r.list, r.line, ...['n', 'nw', 'ne'].map((k) => {
    const g = el('i', { class: 'rz ' + k, 'aria-hidden': 'true' });
    g.addEventListener('mousedown', (e) => { if (e.button === 0) { e.preventDefault(); call('win_drag', k); } });
    return g;
  }));
  dlg.addEventListener('cancel', (e) => e.preventDefault());
  dlg.addEventListener('close', () => { if (MINI.on && dlg.isConnected) dlg.showModal(); }); // (a tab change closes every dialog)
  let down = null;
  dlg.addEventListener('mousedown', (e) => { down = e.button === 0 && !e.target.closest('button,.rz') ? [e.screenX, e.screenY] : null; });
  dlg.addEventListener('mousemove', (e) => { if (down && e.buttons === 1 && Math.abs(e.screenX - down[0]) + Math.abs(e.screenY - down[1]) > 3) { down = null; call('win_drag', 'move'); } });
  document.body.append(dlg);
}
function row() {
  const r = { word: el('span', { class: 'mini-why' }, el('span', { class: 'ico', 'aria-hidden': 'true' }), el('span', { class: 'w' })), name: el('span', { class: 'mini-name' }), ago: el('span', { class: 'mini-ago' }) };
  const li = el('li', {}, el('button', { type: 'button', on: { click: () => leave(li.dataset.key) } }, r.word, r.name, r.ago));
  li._r = r;
  return li;
}
function drawMini() {
  if (!MINI.on || !MINI.dlg) return;
  const { S } = B, r = MINI.r, c = S.counts, n = c ? c.needsYou : 0;
  setText(r.n, c ? String(n) : '…');
  setText(r.word, !c ? 'Reading…' : n === 1 ? 'needs you' : 'need you');
  setAttr(r.n, 'data-some', n > 0);
  let list = urgent();
  // under the pointer nothing changes places: what is new comes last
  if (r.list.matches(':hover')) { const was = [...r.list.children].map((x) => x.dataset.key), at = (s) => { const i = was.indexOf(s.id); return i < 0 ? was.length : i; }; list = list.map((s, i) => [at(s), i, s]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]); }
  reconcile(r.list, list.slice(0, 20), (s) => s.id, row, (li, s) => {
    // (a box with answers to choose from, and a reply that ends in a question, are told apart in a glance here)
    const need = needOf(s), w = need ? NEED[need][1] : 'Needs you';
    setText(li._r.word.lastChild, w);
    setAttr(li._r.word, 'data-need', need || 'you');
    setMark(li._r.word.firstChild, need ? NEED[need][0] : 'alert');
    setProp(li._r.word, 'title', w);
    setText(li._r.name, nameOf(s));
    setText(li._r.ago, ago(s.lastActivityAt).replace(' ago', ''));
    setAttr(li.firstChild, 'title', nameOf(s) + (s.question ? '\n' + s.question : ''));
  });
  setHidden(r.list, !list.length);
  const old = readAt && Date.now() - readAt > Math.max(20000, setting('refresh') * 3000);
  setText(r.line, MINI.bad ? 'The window did not answer. Its icon beside the clock has Open.' : old ? 'No news from the hub since ' + clock(readAt) : list.length || !c ? '' : (c.working || 0) + ' working · ' + (c.idle || 0) + ' idle');
  setHidden(r.line, !r.line.textContent);
}
function setMini(on) {
  if (on === MINI.on) return;
  MINI.on = on;
  MINI.bad = false;
  if (on) {
    stopAloud(); // (its Stop is under this)
    if (!MINI.dlg) build();
    if (!MINI.dlg.open) MINI.dlg.showModal();
    drawMini();
    MINI.r.back.focus({ preventScroll: true });
    MINI.t = setInterval(drawMini, 5000);
    B.refresh();
  } else {
    clearInterval(MINI.t);
    if (MINI.dlg.open) MINI.dlg.close();
  }
  for (const f of waits.splice(0)) f();
}
const waits = [];
/** The window says whether it is small; until it has, its size does. */
async function look() {
  if (!B || !has('win_mini')) return;
  if (small() !== MINI.on) setMini(small());
  const my = ++MINI.asked, s = await call('win_state');
  if (s && my === MINI.asked) setMini(!!s.mini);
}
/** Back to the normal window, and to a session when a row was pressed. */
async function leave(id) {
  const a = await call('win_mini', false);
  if (a && a.ok && MINI.on) await Promise.race([new Promise((r) => waits.push(r)), new Promise((r) => setTimeout(r, 1500))]);
  if (MINI.on) await look();
  if (MINI.on) { MINI.bad = true; drawMini(); return; }
  if (id) window.dispatchEvent(new CustomEvent('hub-open-session', { cancelable: true, detail: { id } })); // (link.js)
}
async function openMini() {
  if (!has('win_mini')) return;
  const a = await call('win_mini', true);
  if (!(a && a.ok)) toast('The mini window did not open. Try again.', 'warn');
}
// the button left of the gear; remembered for this window, so the next page has it from its first paint
const MEMO = 'hub-win-mini';
function miniButton() {
  const gear = document.getElementById('gear');
  if (!gear || document.getElementById('mini-btn')) return;
  const b = el('button', { id: 'mini-btn', class: 'iconbtn glass-hl', type: 'button', title: 'Mini window', 'aria-label': 'Mini window', on: { click: openMini } });
  b.appendChild(icon('mini'));
  gear.before(b);
}

/** With every list of sessions read from the hub. */
export function noteDesk() {
  if (!B) return;
  readAt = Date.now();
  badge();
  notices();
  drawMini();
}
/** The screen locks (lock.js): nothing is said about the sessions any more. */
export function deskLocked() { B = null; MINI.on = false; call('win_badge', 0); }
/** How often the list is wanted while the board is not on screen: ms, or null for not at all. */
export function deskEvery(away) {
  if (MINI.on && !document.hidden) return 0;
  return (setting('badge') && has('win_badge')) || (setting('notices') && has('win_notify')) ? away : null;
}
export function initDesk(board) {
  B = board;
  let memo = null;
  try { memo = sessionStorage.getItem(MEMO); } catch (e) { noStore(e); }
  if (memo) miniButton();
  window.addEventListener('hub-mini', openMini);
  command({ title: 'Mini window', run: openMini, when: () => has('win_mini') });
  onSettings((s, k) => {
    if (k === 'badge') { retryAt = 0; badge(); }
    // what waits already when they are switched on is not news
    if (k === 'notices') { held.clear(); told = B.S.counts ? new Set(B.S.all.filter(asksYou).map((x) => x.id)) : null; }
  });
  onDesk(() => {
    const m = has('win_mini');
    try { if (m) sessionStorage.setItem(MEMO, '1'); else sessionStorage.removeItem(MEMO); } catch (e) { noStore(e); }
    if (m) miniButton(); else document.getElementById('mini-btn')?.remove();
    badge();
    look();
    window.addEventListener('resize', look);
  });
}
