import { request, friendly } from './api.js';
import { el, setText, setHidden, setProp, foldOpen, foldClose, clearClosing, afterScreen } from './util.js';
import { asksYou, needOf, NEED } from './row-bits.js';
import { nameOf, isHidden } from './marks.js';
import { many, when, quietLine } from './read-bits.js';
import { noteEnded } from './ended.js';
import { noStore } from './fault.js';

const $ = (id) => document.getElementById(id);
const KEY = 'hub-look', AWAY = 10 * 60000, THERE = 60000, WRITE = 30000, SHOWN = 5;
let B = null; // the board's side: { S, onBoard, openPanel }
let usedAt = Date.now(), keptAt = 0, keptText = '';
let N = null; // what is shown: { at, needs, done, fresh, gone: [ids], ended: null | [rows], err }

const stateOf = (s) => (isHidden(s) ? 'h' : asksYou(s) ? 'n' : s.flag === 'working' ? 'w' : 'o');
function lastLook() {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) || 'null');
    return o && Number.isFinite(o.at) && o.s && typeof o.s === 'object' ? o : null;
  } catch (e) { noStore(e); return null; }
}
function keep() {
  const s = Object.fromEntries(B.S.all.map((x) => [x.id, stateOf(x)])), text = JSON.stringify(s), now = Date.now();
  if (text === keptText && now - keptAt < WRITE) return;
  keptText = text;
  keptAt = now;
  try { localStorage.setItem(KEY, JSON.stringify({ at: now, s })); } catch (e) { noStore(e); }
}
const own = (l) => l.sort((a, b) => Number(!!a.parentId) - Number(!!b.parentId));
function compare(was) {
  const now = B.S.all.filter((s) => !isHidden(s)), pick = (f) => own(now.filter(f)).map((s) => ({ id: s.id, title: nameOf(s), sub: s.project || s.cwd || s.accountLabel, asks: asksYou(s) ? (NEED[needOf(s)] || [])[1] || 'Needs you' : '' }));
  const before = (s) => was.s[s.id];
  return {
    at: was.at, ended: null, err: '',
    needs: pick((s) => asksYou(s) && before(s) !== 'n'),
    done: pick((s) => !asksYou(s) && before(s) === 'w' && (s.flag === 'idle' || s.flag === 'near_full')),
    fresh: pick((s) => !asksYou(s) && before(s) === undefined),
    gone: Object.keys(was.s).filter((id) => was.s[id] !== 'h' && !B.S.byId.has(id)),
  };
}
const empty = (n) => !n.needs.length && !n.done.length && !n.fresh.length && !n.gone.length;

/** After each reading of the board that was drawn. */
export function lookNow() {
  if (!B || document.hidden || !B.onBoard()) return;
  const now = Date.now();
  if (now - usedAt > THERE) return; // nobody is at it
  const was = lastLook();
  if (was && now - was.at >= AWAY) {
    const n = compare(was);
    if (!empty(n)) { close(true); N = n; line(); }
  }
  keep();
}

// ---------- the line ----------
function line() {
  const go = $('since-go'), n = N;
  setHidden($('since'), !n);
  if (!n) return;
  const gone = n.ended ? n.ended.length : n.gone.length;
  const words = [n.needs.length && many(n.needs.length, 'needs you', 'need you'), n.done.length && n.done.length + ' finished', n.fresh.length && n.fresh.length + ' new', gone && gone + ' ended'].filter(Boolean).map((t, i) => (i ? ' · ' : '') + t);
  setText(go.children[0], 'Since ' + when(n.at) + ': ');
  setProp(go, 'title', go.children[0].textContent + words.join(''));
  // a part of its own each: what has no room is left out whole, never cut in a word
  if (go.children[1].textContent !== words.join('')) go.children[1].replaceChildren(...words.map((t) => el('span', { text: t })));
}
const opened = (on) => { $('since-go').setAttribute('aria-expanded', String(on)); setText($('since-go').children[2], on ? 'Hide' : 'Show'); };
function close(quick = false) {
  const box = $('since-box');
  opened(false);
  if (quick) { clearClosing('since', box); box.hidden = true; } else if (!box.hidden) foldClose('since', box, () => { box.hidden = true; });
}
function dismiss() {
  const had = $('since').contains(document.activeElement) || $('since-box').contains(document.activeElement);
  N = null;
  close();
  line();
  if (had) $('search').focus({ preventScroll: true });
}
function toggle() {
  const box = $('since-box');
  if ($('since-go').getAttribute('aria-expanded') === 'true') return close();
  clearClosing('since', box);
  opened(true);
  draw();
  box.hidden = false;
  foldOpen('since', box);
  if (N.gone.length && !N.ended) readEnded();
}

// ---------- which ones ----------
// asked for only when the list is open: the names of those that ended are in the histories alone
async function readEnded() {
  const n = N;
  n.err = '';
  draw();
  try {
    const d = await request('GET', '/api/ended?hours=' + Math.min(168, Math.max(1, Math.ceil((Date.now() - n.at) / 3600000) + 1)), null, { timeoutMs: 90000 });
    if (n !== N) return;
    const here = new Set(n.gone), rows = ((d && d.sessions) || []).filter((x) => here.has(x.id) || x.endedAt > n.at);
    const named = new Set(rows.map((x) => x.id)), rest = n.gone.filter((id) => !named.has(id));
    n.ended = [...rows.map((x) => ({ id: x.id, row: x, title: x.title || '(untitled)', sub: [x.project, 'ended ' + when(x.endedAt)].filter(Boolean).join(' · ') })), ...rest.map((id) => ({ id, title: 'A session with no history to show', sub: '', dead: true }))];
  } catch (e) {
    if (n !== N) return;
    n.err = friendly(e);
  }
  afterScreen(() => { if (n === N) { line(); draw(); } });
}
function group(name, list) {
  if (!list.length) return null;
  const ul = el('ul', {}), item = (x) => el('li', {}, x.dead ? el('span', { class: 'since-one' }, el('b', { text: x.title }))
    : el('button', { class: 'since-one' + (x.row ? ' gone' : ''), type: 'button', on: { click: () => { if (x.row) noteEnded(x.row); B.openPanel(x.id); } } }, el('b', { text: x.title }), el('span', { class: 'muted', text: [x.asks, x.sub].filter(Boolean).join(' · ') })));
  ul.append(...list.slice(0, SHOWN).map(item));
  const more = list.length - SHOWN;
  if (more > 0) ul.append(el('li', {}, el('button', { class: 'btn small', type: 'button', text: 'Show ' + more + ' more', on: { click: (e) => {
    const li = e.currentTarget.parentNode, rest = list.slice(SHOWN).map(item);
    li.replaceWith(...rest);
    const b = rest[0].querySelector('button');
    if (b) b.focus({ preventScroll: true });
  } } })));
  return el('section', {}, el('h3', { class: 'sect', text: name + ' ' + list.length }), ul);
}
function draw() {
  const n = N, box = $('since-box');
  if (!n) return;
  const parts = [group('Needs you', n.needs), group('Finished', n.done), group('New', n.fresh), n.ended && group('Ended', n.ended)].filter(Boolean);
  if (n.gone.length && !n.ended) parts.push(el('section', {}, el('h3', { class: 'sect', text: 'Ended ' + n.gone.length }), n.err ? quietLine(n.err, readEnded, 'Could not read which ones ended') : quietLine('Reading which ones ended…')));
  box.dataset.n = parts.length; // (how many columns: app.css)
  box.replaceChildren(el('p', { class: 'since-at muted', text: 'Since ' + when(n.at) }), ...parts); // (on a phone the line has no room for it)
}

export function initSince(board) {
  B = board;
  const used = (e) => { if (e.isTrusted) usedAt = Date.now(); };
  for (const k of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) window.addEventListener(k, used, { capture: true, passive: true });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) usedAt = Date.now();
    // left with the board in view: as it is now is what was seen last (not when nobody was at it for long already)
    else if (B.onBoard() && keptAt && Date.now() - keptAt < AWAY) { keptText = ''; keep(); }
  });
  $('since-go').addEventListener('click', toggle);
  $('since-x').addEventListener('click', dismiss);
}
