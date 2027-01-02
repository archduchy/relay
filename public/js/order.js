import { setAttr, toast, el } from './util.js';
import { needOf, asksYou, stopOf } from './row-bits.js';
import { familyCards } from './family.js';
import { marksOf, nameOf } from './marks.js';
import { menu, sheet, notesList, notesCount } from './marks-menu.js';
import { laterList, laterCount } from './later.js';
import { selecting, setSelecting } from './several.js';
import { rights } from './role.js';
import { noStore } from './fault.js';

const $ = (id) => document.getElementById(id);
export const SORTS = [['needs', 'Needs you first'], ['last', 'Last activity'], ['full', 'Fullest context'], ['wait', 'Longest wait'], ['old', 'Oldest']];
export const VIEWS = [['accounts', 'Accounts'], ['projects', 'Projects'], ['families', 'Main and side sessions']];
const MAX = 8, LEN = 40;
const known = (list, v) => (list.some(([k]) => k === v) ? v : list[0][0]);
const load = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { noStore(e); return null; } };
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { noStore(e); } };
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
// show: the cards whose hidden sessions are in view just now (this page only)
export const O = { sort: known(SORTS, load('hub-sort')), view: known(VIEWS, load('hub-view')), show: new Set(), folded: new Set(), saved: [] };
{
  const f = load('hub-folded'), v = load('hub-views');
  if (Array.isArray(f)) O.folded = new Set(f.filter((x) => typeof x === 'string').slice(0, 100));
  if (Array.isArray(v)) O.saved = v.filter((x) => x && typeof x === 'object' && str(x.name, LEN)).slice(0, MAX).map(cleanView);
}
function cleanView(x) { return { name: str(x.name, LEN), filter: str(x.filter, 10) || 'all', q: str(x.q, 200), view: known(VIEWS, x.view), sort: known(SORTS, x.sort) }; }
export function foldCard(key, on) { if (on) O.folded.add(key); else O.folded.delete(key); store('hub-folded', [...O.folded].slice(-100)); }

// ---------- the sort ----------
const RANK = { needs_you: 0, stopped: 0.3, slow: 0.5, stuck: 1, near_full: 2, working: 3, idle: 4 };
const rank = (s) => RANK[stopOf(s) ? 'stopped' : needOf(s) === 'slow' ? 'slow' : s.flag] ?? 9; // a guess comes after the sessions that really ask
const at = (s) => Number(s.lastActivityAt) || 0;
const waits = (s) => (asksYou(s) ? 0 : s.flag === 'working' ? 2 : 1);
const BY = {
  needs: () => (a, b) => rank(a) - rank(b),
  // active within the last two minutes is one group, by name: two sessions at work would swap places with every poll
  last: (now) => { const t = (s) => (now - at(s) < 120000 ? now : at(s)); return (a, b) => t(b) - t(a); },
  full: () => { const f = (s) => Math.round((s.contextTokens || 0) / (s.contextLimit || 240000) * 100); return (a, b) => f(b) - f(a); },
  wait: () => (a, b) => waits(a) - waits(b) || (waits(a) === 2 ? 0 : at(a) - at(b)),
  old: () => { const t = (s) => Number(s.startedAt) || Infinity; return (a, b) => (t(a) === t(b) ? 0 : t(a) - t(b)); },
};
/** The order of now: pinned first, then the sort, then the name. */
export function bySort() {
  const by = BY[O.sort](Date.now());
  return (a, b) => marksOf(b).pin - marksOf(a).pin || by(a, b) || nameOf(a).localeCompare(nameOf(b));
}

// ---------- cards ----------
export const folderKey = (s) => String(s.cwd || s.project || '').replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase() || 'unknown';
export function byFolder(list) {
  const out = [];
  for (const s of list) {
    const key = folderKey(s);
    let p = out.find((q) => q.key === key);
    if (!p) out.push((p = { key, name: s.project || s.cwd || 'Unknown folder', cwd: s.cwd || '', items: [] }));
    p.items.push(s);
  }
  // two folders with the same last name: each says which folder it is in
  for (const p of out.filter((x) => out.some((q) => q !== x && q.name === x.name))) p.in = p.cwd.split(/[\\/]+/).filter(Boolean).slice(0, -1).pop() || '';
  for (const p of out) p.label = p.name + (p.in ? ' · in ' + p.in : '');
  return out;
}
export const NEEDS = 'needs';
/** [{ key, label, tops, account | tip, folders, more, above }]: accounts in the Usage tab's order; projects by name, the ones
 *  with a pin first; families by the sort. folders: its sessions stand under their projects; more: what its folded line starts
 *  with. lifted: the ids that stand in the first card, "Needs you", and nowhere else; above: how many of a card's those are. */
export function cardsOf(S, lifted = new Set()) {
  const up = S.all.filter((s) => lifted.has(s.id)), first = up.length ? [{ key: NEEDS, label: 'Needs you', tops: up }] : [];
  const top = (list) => list.filter((s) => !lifted.has(s.id) && !(s.parentId && S.byId.has(s.parentId)));
  if (O.view === 'projects') {
    const pinned = (p) => p.items.some((s) => marksOf(s).pin);
    return [...first, ...byFolder(top(S.all)).sort((a, b) => pinned(b) - pinned(a) || a.label.localeCompare(b.label))
      .map((p) => ({ key: 'p:' + p.key, label: p.label, tip: p.cwd, tops: p.items, above: up.filter((s) => folderKey(s) === p.key).length }))];
  }
  if (O.view === 'families') return familyCards(S, top(S.all), bySort());
  const byId = new Map(S.accounts.map((a) => [a.id, a])), known = (S.usage && S.usage.accounts) || [];
  const order = [...known.map((u) => byId.get(u.id) || { id: u.id, label: u.label, sessions: [] }), ...S.accounts.filter((a) => !known.some((u) => u.id === a.id))];
  return [...first, ...order.map((a) => ({ key: a.id, account: a.id, folders: true, label: a.label || (known.find((u) => u.id === a.id) || {}).label || a.id, tops: top(a.sessions || []), above: (a.sessions || []).filter((s) => lifted.has(s.id)).length }))];
}

// ---------- the View menu in the filter row ----------
let B = null; // B: { look() -> { filter, q }, apply({ filter, q }), redraw() }
const now = () => ({ ...B.look(), view: O.view, sort: O.sort });
const same = (a, b) => ['filter', 'q', 'view', 'sort'].every((k) => a[k] === b[k]);
function set(o) {
  for (const k of ['view', 'sort']) if (o[k] && o[k] !== O[k]) { O[k] = o[k]; store('hub-' + k, o[k]); }
  drawOrder();
}
function pick(o) { if (Object.entries(o).every(([k, v]) => O[k] === v)) return; set(o); B.redraw(); }
export function drawOrder() {
  setAttr($('sort-btn'), 'aria-label', 'View. Sorted by: ' + SORTS.find(([k]) => k === O.sort)[1] + '. Cards: ' + VIEWS.find(([k]) => k === O.view)[1]);
}
const counted = (text, n) => text + (n ? ' (' + n + ')' : '');
function sortMenu() {
  const btn = $('sort-btn'), cur = now(), full = O.saved.length >= MAX;
  menu(btn, [
    { head: true, text: 'Sort by' },
    ...SORTS.map(([k, text]) => ({ text, selected: O.sort === k, run: () => pick({ sort: k }) })),
    { head: true, text: 'Cards' },
    ...VIEWS.map(([k, text]) => ({ text, selected: O.view === k, run: () => pick({ view: k }) })),
    { head: true, text: 'Sessions' },
    ...(rights().canSend ? [{ text: selecting() ? 'Stop selecting' : 'Select several…', run: () => setSelecting(!selecting()) }] : []),
    { text: counted('Replies for later', laterCount()), run: laterList },
    { text: counted('Notes and reminders', notesCount()), run: notesList },
    { head: true, text: 'Saved views' },
    ...O.saved.map((v) => ({ text: v.name, selected: same(v, cur), run: () => { set(v); B.apply(v); } })),
    { text: full ? 'Save this view… (' + MAX + ' is the most)' : 'Save this view…', disabled: full, run: saveView },
    ...(O.saved.length ? [{ text: 'Delete a saved view…', run: () => menu(btn, [{ head: true, text: 'Delete' }, ...O.saved.map((v) => ({ text: v.name, run: () => dropView(v) }))]) }] : []),
  ]);
}
function saveView() {
  const f = el('input', { type: 'text', maxlength: LEN, 'aria-label': 'Name of the view', placeholder: 'For example: art sessions that need me' });
  const c = now(), words = c.q ? 'the search "' + c.q + '"' : 'no search';
  sheet({
    title: 'Save this view', focus: f, dirty: () => !!f.value.trim(),
    body: [f, el('p', { class: 'note', text: 'Keeps the filter, ' + words + ', the cards and the sort, in this browser only.' })],
    save: (bad) => {
      const name = f.value.replace(/\s+/g, ' ').trim();
      if (!name) return bad('Give it a name.'), false;
      const i = O.saved.findIndex((v) => v.name.toLowerCase() === name.toLowerCase());
      const v = cleanView({ ...c, name });
      if (i >= 0) O.saved[i] = v; else O.saved.push(v);
      store('hub-views', O.saved);
      toast('View saved. It is in the View menu.', 'ok');
    },
  });
}
function dropView(v) {
  O.saved = O.saved.filter((x) => x !== v);
  store('hub-views', O.saved);
  toast('Deleted the view "' + v.name + '"', 'ok');
}
export function initOrder(board) {
  B = board;
  $('sort-btn').addEventListener('click', sortMenu);
  drawOrder();
}
