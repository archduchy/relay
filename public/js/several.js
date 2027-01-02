// Reply to several sessions at once (docs/features-build.md F5). "Select" on the board turns a press on a row into a
// tick, and the ask bar at the bottom into one text box. One press on the button that names the number sends it; the
// answer says per session what became of it. The ticks are kept by session, so polls, filters and folds leave them.
import { request, friendly, ApiError } from './api.js';
import { sentAside } from './lock.js';
import { el, setText, setHidden, setProp, setClass, say, toast, setting, command, ddIsOpen, settingsOpen, foldOpen, edgeFade } from './util.js';
import { sentWords } from './out-words.js';
import { syncAsk } from './ask-bar.js';
import { nameOf } from './marks.js';

const $ = (id) => document.getElementById(id);
export const MOST = 20;
const DRAFT = 'several'; // its half-written text is kept with those of the sessions (drafts.js)
let B = null; // the board's side: { S, onBoard, syncSend, keepDrafts, closePanel, redraw(), loadOutbox }
let on = false, quickSig = null;
const ticked = new Set();

export const selecting = () => on;
export const isTicked = (id) => on && ticked.has(id);
const chosen = () => [...ticked].filter((id) => B.S.byId.has(id));
/** The rows that can be seen now, top to bottom. */
const shown = () => [...new Set([...$('accounts').querySelectorAll('.row-main')].filter((n) => n.getClientRects().length).map((n) => n.parentNode.dataset.key))];

export function toggle(id) {
  if (!on || !B.S.byId.has(id)) return;
  if (!ticked.delete(id)) {
    if (chosen().length >= MOST) return void toast(MOST + ' sessions at a time is the most.', 'warn');
    ticked.add(id);
  }
  clearResult();
  draw();
  B.redraw();
}
function allShown() {
  const rows = shown(), room = MOST - chosen().length, add = rows.filter((id) => !ticked.has(id));
  for (const id of add.slice(0, Math.max(0, room))) ticked.add(id);
  if (add.length > room) toast(MOST + ' sessions at a time is the most: ' + (rows.length - add.length + Math.max(0, room)) + ' of the ' + rows.length + ' shown are chosen.', 'warn');
  clearResult();
  draw();
  B.redraw();
}
function none() { ticked.clear(); clearResult(); draw(); B.redraw(); }

export function setSelecting(v) {
  if (on === v || (v && !B.S.canSend)) return;
  on = v;
  if (v && B.S.openId) B.closePanel();
  if (!v) { ticked.clear(); clearResult(); }
  setClass(document.body, 'selecting', v);
  setHidden($('several'), !v);
  syncAsk();
  if (v) { $('several-text').value = B.S.drafts.get(DRAFT) || ''; foldOpen('several', $('several')); }
  draw();
  B.redraw();
}

// ---------- the bar ----------
/** What the bar says; also run after every poll, which changes words only. */
export function drawSeveral() { if (on) draw(); }
function draw() {
  const ids = chosen(), seen = new Set(shown()), away = ids.filter((id) => !seen.has(id)).length, n = ids.length;
  setText($('several-count'), n ? n + ' chosen' + (away ? ' · ' + away + ' not in view' : '') : 'Press the sessions to choose');
  const names = ids.map((id) => nameOf(B.S.byId.get(id))).join(', ');
  setText($('several-names'), names || 'The operator hands each of them the same reply.');
  setProp($('several-names'), 'title', names);
  const b = $('several-send'), text = $('several-text').value;
  b._off = !n || !text.trim();
  if (!b._busy) setText(b, n === 1 ? 'Send to 1 session' : 'Send to ' + n + ' sessions');
  setText($('several-size'), text.length + '/4000');
  $('several-none')._off = !n;
  B.syncSend();
}
function drawQuick() {
  const list = setting('quick'), sig = JSON.stringify(list), row = $('several-quick');
  if (sig === quickSig) return;
  quickSig = sig;
  // a ready text goes into the box here, it is not sent: sending to several is the one button that names the number
  row.replaceChildren(el('span', { class: 'quick-l', text: 'Puts into the box:' }), ...list.map((t) => el('button', { class: 'btn small', type: 'button', 'data-send': '', title: 'Puts into the box: ' + t, on: { click: () => fill(t) } }, el('span', { text: t }))));
  setHidden(row, !list.length);
}
function fill(t) {
  const f = $('several-text'), had = f.value.trim();
  f.value = (had && had !== t ? f.value.replace(/\s+$/, '') + '\n' + t : t).slice(0, 4000);
  typed();
  f.focus({ preventScroll: true });
}
function typed() {
  B.S.drafts.set(DRAFT, $('several-text').value);
  B.keepDrafts();
  draw();
}

// ---------- sending ----------
function clearResult() { $('several-result').replaceChildren(); setHidden($('several-result'), true); say($('several-status'), ''); }
const STATUS = { no_operator: 503, outbox_full: 503, unknown_session: 404 };
export const why = (code) => friendly(new ApiError(STATUS[code] || 400, code));
async function sendAll() {
  const b = $('several-send'), ids = chosen().slice(0, MOST), text = $('several-text').value.trim();
  if (!on || b._busy || !B.S.canSend) return;
  if (!ids.length) return say($('several-status'), 'Choose at least one session.', true);
  if (!text) return say($('several-status'), 'Write the reply first.', true);
  const names = new Map(ids.map((id) => [id, nameOf(B.S.byId.get(id))]));
  clearResult();
  b._busy = true;
  setText(b, 'Sending…');
  B.syncSend();
  let res = null;
  try { res = ((await request('POST', '/api/replies', { ids, text }, { landed: (d) => { if (!((d && d.results) || []).some((r) => r.error)) sentAside(DRAFT, text); } })) || {}).results || []; } catch (e) {
    say($('several-status'), e.status === 404 ? 'This hub is an older one: restart it to reply to several.' : friendly(e), true);
  }
  b._busy = false;
  if (res) {
    const bad = res.filter((r) => r.error);
    // the ones it went to are done with; the others stay chosen and the text stays, so one more press tries them again
    for (const r of res) if (!r.error) ticked.delete(r.sessionId);
    if (!bad.length && $('several-text').value.trim() === text) { $('several-text').value = ''; B.S.drafts.delete(DRAFT); B.keepDrafts(true); }
    $('several-result').replaceChildren(
      el('p', { class: 'note', text: sentWords(B.S.operator, bad.length ? res.length - bad.length + ' of ' + res.length : res.length === 1 ? '1 session' : res.length + ' sessions') + (bad.length ? ' The others are still chosen.' : '') }),
      el('ul', {}, [...bad, ...res.filter((r) => !r.error)].map((r) => el('li', { 'data-bad': r.error ? 'true' : null }, el('b', { text: names.get(r.sessionId) || 'Session' }), el('span', { text: r.error ? 'Not sent. ' + why(r.error) : B.S.operator && B.S.operator.attached ? 'Sent' : 'Waiting' })))));
    setHidden($('several-result'), false);
    B.loadOutbox();
  }
  draw();
  B.redraw();
}

export function initSeveral(board) {
  B = board;
  $('several-all').addEventListener('click', allShown);
  $('several-none').addEventListener('click', none);
  $('several-close').addEventListener('click', () => { setSelecting(false); $('sort-btn').focus({ preventScroll: true }); });
  $('several-text').addEventListener('input', () => { say($('several-status'), ''); typed(); });
  $('several-text').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.repeat) { e.preventDefault(); sendAll(); } });
  $('several-form').addEventListener('submit', (e) => { e.preventDefault(); sendAll(); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !on || !B.onBoard() || B.S.openId || document.querySelector('dialog[open]') || ddIsOpen() || settingsOpen()) return;
    e.preventDefault();
    setSelecting(false);
  });
  const here = () => { const li = document.activeElement && document.activeElement.closest && document.activeElement.closest('#accounts .session'); return li ? li.dataset.key : null; };
  const free = () => B.S.canSend && !ddIsOpen() && !settingsOpen();
  command({ title: 'Reply to several sessions', run: () => setSelecting(!on), when: () => B.S.canSend, view: 'board' });
  command({ title: 'Choose this session for a reply to several', keys: 'X', hidden: true, view: 'board', when: free, run: () => { const id = here(); setSelecting(true); if (id) toggle(id); } });
  edgeFade($('several-quick'));
  drawQuick();
}
export { drawQuick as drawSeveralQuick };
