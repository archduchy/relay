import { request, requireAuth, friendly } from './api.js';
import { rights } from './role.js';
import {
  el, reconcile, ago, until, say, setMeter, morphList, command, setting, openWhole,
  viewMain, onView, currentView, afterScreen, screenRest, viewDrawn, setText, setHidden, setProp, setClass, setAttr, setMark
} from './util.js';
import { mountTokens } from './tokens.js';
import { mountWaste } from './waste.js';
import { mountPc } from './pc.js';
import { mountHistory } from './usage-history.js';
import { mountViews, mountResets } from './usage-views.js';
import { noteUsage as alertUsage, initUsageAlert } from './usage-alert.js';
import { initHealth } from './health.js';
import { pct, level, whenText, whenShort, limitWords, WEEK, FIVE, keyOf, byLimit, shortLabel, outdated, nextAccount } from './limits.js';

// The Usage tab. One card per account: each limit's share used (the biggest number), when it resets,
// and the estimated time it reaches 100 % (worked out by the
// hub from readings it already has: src/estimate.js). Every figure comes from files on this PC; no Claude session is
// ever asked. A Refresh reads the files again and updates the card in place: no dialog, no toast;
// what there is to say goes on the card's own status line, whose room is always kept.

// this page's nodes, looked up inside its own view: the board and the others may share this document (util.js views)
const ROOT = viewMain('usage');
const $ = (id) => ROOT.querySelector('#' + id);
const S = {
  usage: null, busy: new Set(), all: false,
  det: new Set(), // tiles whose Details are open
  slots: [], rest: [], planRoom: '', // drawn on every tile alike: the limits, the ones under Details, the pill's width
  note: new Map(), // per account: what the last Refresh had to say, for a short while
};

// ---------- words ----------
const span = (ms) => {
  const h = ms / 3600000;
  if (h < 1) return Math.max(1, Math.round(ms / 60000)) + ' min';
  if (h < 48) return Math.round(h) + (Math.round(h) === 1 ? ' hour' : ' hours');
  return Math.round(h / 24) + ' days';
};

/** The estimate in words: `big` the answer, `small` what it means, `basis` where it comes from. */
function estimateWords(e, w) {
  if (!e) return { big: 'Not worked out', small: 'This hub version gives no estimate.', basis: '', kind: 'none' };
  const old = e.readAt ? ago(e.readAt) : '';
  const basis = !e.basis ? '' : e.basis === 'recent'
    ? 'Estimate from the pace over the last ' + span(Date.parse(e.readAt) - Date.parse(e.sinceAt)) + ' (' + pct(e.perHour) + ' an hour).'
    : 'Estimate from the average pace since this limit started, ' + whenText(e.sinceAt) + ' (' + pct(e.perHour) + ' an hour).';
  switch (e.state) {
    case 'projected': return { big: until(e.hitAt) ? 'in ' + until(e.hitAt) : 'Any moment', small: 'around ' + whenText(e.hitAt), basis, kind: Date.parse(e.hitAt) - Date.now() < 3 * 3600000 ? 'soon' : 'later' };
    case 'likely_full': return { big: 'Likely full now', small: 'At that pace it got there around ' + whenText(e.hitAt) + '. The newest figure is from ' + old + '.', basis, kind: 'soon' };
    case 'resets_first': return { big: 'Not before it resets', small: 'At this pace it gets to about ' + pct(e.atReset) + ' by the reset.', basis, kind: 'safe' };
    case 'not_rising': return { big: 'Not going up', small: 'No use since ' + whenText(e.sinceAt) + ', so it is not running out.', basis: '', kind: 'safe' };
    case 'full': return { big: 'Now', small: w.resetsAt ? 'It is full until it resets.' : 'It is full.', basis: '', kind: 'soon' };
    case 'reset_since': return { big: 'Not known', small: 'It has reset since the newest figure.', basis: '', kind: 'none' };
    case 'too_old': return { big: 'Not known', small: 'The newest figure is from ' + old + ', too old to estimate from.', basis: '', kind: 'none' };
    default: return { big: 'Not enough readings yet', small: 'It needs two figures at least 30 minutes apart.', basis: '', kind: 'none' };
  }
}

/** Those two as one sentence: "Now. It is full until it resets.", "in 3h, around today 5:50 PM." */
const estimateLine = (x) => x.big + (!x.small ? '.' : x.small.endsWith('.') ? '. ' + x.small : ', ' + x.small + '.');

// ---------- one card per account ----------
// One tile per account. Every tile has the same size and the same rows whatever its account's source, limits or
// state: name and Refresh; the limits, one under another over the full width, the same ones in the same order on
// every tile (`slotOrder`), each the same five one-line rows (label and share used, meter, reset, time to 100 %, its
// clock time; "no figure" where there is none); one meta line (source, plan pill, age, Details); one status line.
// Longer words sit in tooltips and under Details. Gate `usageSameBoxes` in `--selftest motion`.
const EST_LONG = 'Estimated time until usage hits 100%';
const EXPLAIN = 'Estimated times use the pace of the last readings and assume it stays the same. They are worked out on this PC from figures the hub already has.';
/** The estimate in a tile's two short lines, one row each in every state: `a` the answer, `b` the clock time or why.
 *  The whole sentence is in the tooltip and under Details. */
function estimateShort(e) {
  const few = { a: 'no estimate yet', b: '', kind: 'none' }; // one plain line; what is missing is in the tooltip and under Details
  if (!e) return few;
  switch (e.state) {
    case 'projected': return { a: '100% in ' + (until(e.hitAt) || '1m').replace('under a minute', '1m'), b: 'around ' + whenShort(e.hitAt), kind: Date.parse(e.hitAt) - Date.now() < 3 * 3600000 ? 'soon' : 'later' };
    case 'likely_full': return { a: 'likely full now', b: 'going by its pace', kind: 'soon' };
    case 'resets_first': return { a: 'resets first', b: 'before 100%', kind: 'safe' };
    case 'not_rising': return { a: 'not going up', b: 'no use lately', kind: 'safe' };
    case 'full': return { a: 'full now', b: 'until it resets', kind: 'soon' };
    case 'reset_since': return { a: 'no estimate', b: 'reset since', kind: 'none' };
    case 'too_old': return { a: 'no estimate', b: 'figure too old', kind: 'none' };
    default: return few;
  }
}

// The limits every tile draws, in this order; a limit not named here comes after these, by name.
const SLOT_MAX = 3; // three fit a tile without the page scrolling; any others are under Details on every tile
/** One ordered list of limits from all accounts together: { slots, rest }, each [{ key, label }]. */
function slotOrder(list) {
  const all = new Map([[WEEK, 'Weekly · all models'], [FIVE, '5-hour']]);
  for (const a of list) for (const w of a.windows || []) if (!all.has(keyOf(w.label))) all.set(keyOf(w.label), w.label);
  const sorted = [...all].map(([key, label]) => ({ key, label })).sort((a, b) => byLimit(a.key, b.key));
  return { slots: sorted.slice(0, SLOT_MAX), rest: sorted.slice(SLOT_MAX) };
}
/** This account's figure for one of those limits. `none`: never had one here, or the last one is outdated (`over`). */
function slotOf(a, { key, label }) {
  const w = (a.source && (a.windows || []).find((x) => keyOf(x.label) === key)) || null;
  const reset = !!w && !!w.resetsAt && Date.parse(w.resetsAt) <= Date.now(); // it has started over since this figure
  const none = !w || w.percentUsed === null || outdated(a, w);
  return { key, w: none ? { label: w ? w.label : label, percentUsed: 0, resetsAt: null } : w, e: none ? null : (a.estimates || {})[w.label] || null,
    none, reset, over: !!w && none, readAt: (w && w.older && w.readAt) || (none && w && a.readAt) || null };
}

/** The plan as the pill says it, without the words that say nothing: "Enterprise Plan" -> "Enterprise", "Max (20x)" -> "Max 20x" (whole: title). */
const planShort = (p) => String(p || '').replace(/[()]/g, '').replace(/^Claude (?=\S)|(?<=\S) plan$/gi, '');

function makeCard() {
  const u = {
    name: el('h3', { class: 'uname' }),
    meters: el('div', { class: 'meters' }),
    src: el('span', { class: 'usrc' }),
    plan: el('span', { class: 'badge accent' }),
    room: el('span', { class: 'uplan' }), // as wide as the widest plan on the page, so the age starts at one place
    age: el('span', { class: 'age' }),
    stat: el('p', { class: 'uline ustat', role: 'status' }),
    tri: el('span', { class: 'tri' }),
    dbtn: el('button', { class: 'fold-toggle dtoggle', type: 'button', 'aria-expanded': 'false' }),
    det: el('div', { class: 'udet', hidden: true }),
    dlim: el('div', { class: 'udlim' }),
    srcText: el('p'), fresh: el('p', { class: 'ufresh' }),
    btn: el('button', { class: 'btn small', type: 'button', text: 'Refresh', title: "Read this account's newest figure from this PC again", 'data-send': '' }),
  };
  u.room.append(u.plan);
  u.det.append(u.dlim, u.srcText, u.fresh, el('p', { class: 'uexp', text: EXPLAIN }));
  const n = el('section', { class: 'usage utile card kpi ucard' },
    el('div', { class: 'uh' }, u.name, u.btn),
    u.meters, el('div', { class: 'usage-meta' }, u.src, u.room, u.age, u.dbtn), u.det, u.stat);
  n._u = u;
  u.btn.addEventListener('click', () => refreshUsage(n.dataset.key));
  u.dbtn.append(u.tri, 'Details');
  u.dbtn.addEventListener('click', () => { if (!S.det.delete(n.dataset.key)) S.det.add(n.dataset.key); render(); });
  return n;
}

function makeMeter() {
  const r = { label: el('span', { class: 'ml' }), fill: el('i'), val: el('b'), reset: el('span'), old: el('small', { class: 'mold' }), estA: el('span', { class: 'mest' }), estB: el('span', { class: 'mest2' }) };
  const meter = el('div', { class: 'meter', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, r.fill);
  const row = el('div', { class: 'meter-row' }, r.label, meter, el('span', { class: 'mv' }, r.val, r.reset, r.old), r.estA, r.estB);
  row._r = r;
  row._m = meter;
  return row;
}
const longLabel = (label) => { const x = limitWords(label); return x.name + (x.sub ? ' · ' + x.sub : ''); };
const noneWords = (x) => (x.over ? 'The last figure is from ' + ago(x.readAt) + ' (' + whenText(x.readAt) + '). That limit has started over since, so it says nothing about now.'
  : 'No figure for this limit on this PC.');
function updateMeter(row, x) {
  const { w, e } = x, r = row._r, v = Math.max(0, Math.min(100, Number(w.percentUsed) || 0));
  const name = shortLabel(w.label), all = ' · All models';
  // ("All models" goes first where a tile is narrow: app.css .am)
  if (r.label.textContent !== name) r.label.replaceChildren(...(name.endsWith(all) ? [name.slice(0, -all.length), el('span', { class: 'am', text: all })] : [name]));
  setProp(r.label, 'title', longLabel(w.label) + '. ' + limitWords(w.label).hint);
  setText(r.val, x.none ? '–' : pct(v));
  const left = until(w.resetsAt), tipNone = x.none ? noneWords(x) : '';
  setText(r.reset, x.none ? (x.reset ? 'has reset' : x.over ? 'no recent figure' : 'no figure') : w.resetsAt ? (left ? 'resets in ' + left.replace('under a minute', '1m') : 'has reset') : 'reset not known');
  setProp(r.reset, 'title', x.none ? tipNone : w.resetsAt ? (left ? 'Resets ' : 'It reset after this figure was taken, ') + whenText(w.resetsAt) : "The Claude app's record does not say when this limit resets.");
  // a figure older than the tile's others says so itself
  const old = !x.none && x.readAt ? ago(x.readAt) : '';
  if (r.old.textContent !== (old && 'from ' + old)) r.old.replaceChildren(...(old ? [el('i', { text: 'from ' }), old] : [])); // ("from" goes where a tile is narrow: app.css .mold i)
  setProp(r.old, 'title', old ? 'This figure is from ' + whenText(x.readAt) + ", the last time it was read. The newer figures on this tile do not include this limit." : '');
  setAttr(row, 'data-level', x.none ? 'none' : level(v));
  setAttr(row._m, 'aria-valuenow', String(v));
  setAttr(row._m, 'aria-label', longLabel(w.label) + ' ' + (x.none ? 'no figure' : pct(v) + (old ? ', from ' + old : '')));
  setMeter(r.fill, v);
  const es = x.none ? { a: '', b: '', kind: 'none' } : estimateShort(e);
  setText(r.estA, es.a);
  setText(r.estB, es.b);
  setAttr(r.estA, 'data-kind', es.kind);
  const ew = estimateWords(e, w);
  const tip = x.none ? tipNone : EST_LONG + ': ' + estimateLine(ew) + (ew.basis ? ' ' + ew.basis : '');
  setProp(r.estA, 'title', tip);
  setProp(r.estB, 'title', tip);
}
// Details: per limit its share, when it resets, and the estimate in whole words; what the limit is and where the pace
// comes from are in the tooltips
function makeDetail() {
  const r = { head: el('b'), reset: el('span'), est: el('span') };
  const n = el('div', { class: 'udl' }, r.head, r.reset, r.est);
  n._r = r;
  return n;
}
function updateDetail(n, x) {
  const { w, e } = x, r = n._r, ew = estimateWords(e, w), left = until(w.resetsAt);
  setText(r.head, longLabel(w.label) + ': ' + (x.none ? 'no figure' : pct(w.percentUsed) + ' used'));
  setProp(r.head, 'title', limitWords(w.label).hint);
  setText(r.reset, x.none ? noneWords(x) : (x.readAt ? 'Figure from ' + ago(x.readAt) + ' (' + whenText(x.readAt) + '). ' : '')
    + (w.resetsAt ? 'Resets ' + whenText(w.resetsAt) + (left ? ', in ' + left : '') + '.' : 'Reset time not known.'));
  setHidden(r.est, x.none);
  setText(r.est, x.none ? '' : 'Full (100%): ' + estimateLine(ew));
  setProp(r.est, 'title', x.none ? '' : ew.basis);
}

// How to get a newer figure: the Claude app only records usage by itself for a day after its tray menu was opened.
const HOWTO = "Right-click this account's Claude icon by the clock: its app then records usage every 15 minutes for a day.";
// (the main account has no such file: src/usage.js)
const NO_RECORD = "The hub cannot read this account's usage from a file on this PC.";
/** The tile's one status line (its room is always kept): [text, tooltip, level]. */
function statusLine(a, note, rest) {
  if (note) return [note.text, note.title || note.text];
  // a nearly full limit that has no slot must not go unseen
  const top = rest.filter((x) => !x.none && x.w.percentUsed >= 80).sort((x, y) => y.w.percentUsed - x.w.percentUsed)[0];
  if (top) return [shortLabel(top.w.label) + ' ' + pct(top.w.percentUsed) + ', see Details', longLabel(top.w.label) + ' ' + pct(top.w.percentUsed) + ' used.', level(top.w.percentUsed)];
  const poll = a.appPoll && a.appPoll.state;
  if (poll === 'running') return ['Its app records every 15 min', 'The Claude app is recording this account by itself right now.'];
  if (a.id === 'main' && (a.stale || !a.source)) return ['Its app keeps no record', NO_RECORD];
  if (poll === 'paused' || a.stale || !a.source) return ['Its app is not recording', HOWTO];
  return ['', ''];
}

function renderCard(n, a) {
  const u = n._u;
  const busy = S.busy.has(a.id);
  setText(u.name, a.label || a.id);
  setProp(u.name, 'title', a.label || a.id);
  setClass(n, 'stale', !!a.stale);
  setClass(n, 'longplan', S.planRoom.length > 5);
  setAttr(n, 'aria-busy', String(busy));
  const slots = S.slots.map((x) => slotOf(a, x)), rest = S.rest.map((x) => slotOf(a, x));
  reconcile(u.meters, slots, (x) => x.key, makeMeter, updateMeter);
  // the meta line: source, plan, age, Details; the pill's room is kept where the plan is not known
  const app = a.source === 'app_file';
  const readWhen = a.readAt ? (Number.isFinite(a.ageSec) ? Date.now() - a.ageSec * 1000 : Date.parse(a.readAt)) : null;
  setText(u.src, !a.source ? 'No record' : app ? 'App record' : 'Saved');
  setAttr(u.src, 'data-source', !a.source ? 'none' : app ? a.source : 'saved');
  setProp(u.src, 'title', !a.source ? 'No figure for this account on this PC yet.' : app ? "From the Claude app's own record on this PC" : 'The last reading the hub kept');
  setAttr(u.room, 'data-room', S.planRoom);
  setHidden(u.plan, !a.plan);
  setText(u.plan, planShort(a.plan));
  setProp(u.plan, 'title', a.plan ? "This account's Claude plan: " + a.plan : '');
  setText(u.age, readWhen ? ago(readWhen) : '–');
  setProp(u.age, 'title', readWhen ? (a.stale ? 'Old figures, from ' : 'Figures from ') + whenText(readWhen) : 'No reading yet');
  let note = S.note.get(a.id);
  if (note && (note.readAt !== (a.readAt || null) || Date.now() > note.end)) { S.note.delete(a.id); note = null; }
  const [st, tip, lv] = statusLine(a, busy ? null : note, rest);
  setText(u.stat, st);
  setAttr(u.stat, 'data-level', lv || 'ok');
  setProp(u.stat, 'title', tip);
  // Details, right under the meta line
  const dOpen = S.det.has(a.id);
  setHidden(u.det, !dOpen);
  setMark(u.tri, dOpen ? 'down' : 'next');
  setAttr(u.dbtn, 'aria-expanded', String(dOpen));
  reconcile(u.dlim, [...slots, ...rest], (x) => x.key, makeDetail, updateDetail);
  setText(u.srcText, !a.source ? 'No figure for this account on this PC yet.' : app
    ? "From the Claude app's own record on this PC."
    : 'The last reading the hub kept. It stays until the Claude app records a newer one.');
  setHidden(u.fresh, !readWhen);
  setText(u.fresh, readWhen ? (a.stale ? 'Old figures: ' : 'Figures from ') + ago(readWhen) + ' (' + whenText(readWhen) + ').' : '');
  setHidden(u.btn, !rights().canControl);
  setProp(u.btn, 'disabled', busy);
  setText(u.btn, busy ? 'Reading…' : 'Refresh');
}

/** The title row's pill: the limit that would run out first, so the most urgent thing reads at a glance. */
function renderSoonest(list) {
  let best = null;
  for (const a of list) {
    for (const w of a.windows || []) {
      const e = (a.estimates || {})[w.label];
      if (!e || w.percentUsed === null || outdated(a, w)) continue; // no figure for now, so nothing to say about it
      const t = e.state === 'full' ? 0 : e.state === 'likely_full' || e.state === 'projected' ? Date.parse(e.hitAt) : null;
      if (t !== null && (!best || t < best.t)) best = { t, a, w, e };
    }
  }
  const p = $('soonest');
  setHidden(p, !best);
  if (!best) return;
  const name = (best.a.label || best.a.id) + ', ' + limitWords(best.w.label).name.toLowerCase();
  setAttr(p, 'data-kind', best.t - Date.now() < 3 * 3600000 ? 'soon' : 'later');
  const text = best.e.state === 'full' ? 'Full now: ' + name
    : best.e.state === 'likely_full' ? 'Likely full now: ' + name
      : 'First to run out: ' + name + ', in ' + (until(best.e.hitAt) || 'a moment') + ' (estimate)';
  // (a last "limit" goes where the title row is narrow: app.css .soonest i)
  if (p.textContent !== text) p.replaceChildren(...(text.endsWith(' limit') ? [text.slice(0, -6), el('i', { text: ' limit' })] : [text]));
}

// ---------- the whole page ----------
function draw() {
  const U = S.usage, list = (U && U.accounts) || [];
  const all = $('usage-all'), allBusy = S.all || (list.length > 0 && list.every((a) => S.busy.has(a.id)));
  setHidden(all, !rights().canControl || !list.length);
  setProp(all, 'disabled', !!(allBusy));
  setText(all, allBusy ? 'Reading…' : 'Refresh all');
  renderSoonest(list);
  Object.assign(S, slotOrder(list));
  S.planRoom = list.map((a) => planShort(a.plan)).sort((x, y) => y.length - x.length)[0] || '';
  setHidden($('use-empty'), list.length > 0);
  if (!list.length) setText($('use-empty'), U ? 'No accounts found on this PC.' : 'Loading usage…');
  reconcile($('ucards'), list, (a) => a.id, makeCard, renderCard);
  // which account has most room (F18): one line under the tiles, its room there from the first figures on
  const next = nextAccount(list);
  setHidden($('use-next'), !list.length);
  setText($('use-next-name'), next.name ? 'Most room now: ' + next.name : '');
  setText($('use-next-why'), next.text);
  setProp($('use-next'), 'title', next.title);
}
// quiet: a refresh nobody asked for updates the cards in place without replaying any motion
const render = (quiet = true) => morphList($('ucards'), '.ucard', (n) => n.dataset.key, draw, { quiet });

function noteUsage(acct, text, title = '') {
  const a = ((S.usage && S.usage.accounts) || []).find((x) => x.id === acct);
  S.note.set(acct, { text: String(text).slice(0, 160), title, readAt: (a && a.readAt) || null, end: Date.now() + 8000 });
  setTimeout(() => afterScreen(render), 8100); // and it goes by itself
}

const COOLDOWN_MS = 1000; // the hub refuses a second refresh of an account within this, too
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
async function refreshUsage(acct) {
  if (!acct || !rights().canControl || !S.usage || S.busy.has(acct)) return;
  const held = pause(COOLDOWN_MS); // the button stays busy at least this long
  S.busy.add(acct);
  S.note.delete(acct);
  render();
  const old = (S.usage.accounts || []).find((x) => x.id === acct);
  let note = '', tip = '';
  try {
    const r = await request('POST', '/api/usage/refresh', { account: acct });
    if (((r && r.reading && r.reading.readAt) || null) === ((old && old.readAt) || null)) { note = 'Nothing newer recorded'; tip = acct === 'main' ? NO_RECORD : HOWTO; }
  } catch (e) {
    const code = e.code || (e.data && e.data.error) || '';
    if (code !== 'cooldown') { note = 'Could not refresh'; tip = friendly(e); } // read a second ago: the card shows that by itself
  }
  await load();
  if (note) { noteUsage(acct, note, tip); render(); }
  await held;
  S.busy.delete(acct);
  render();
}
/** Every account at once, each on its own: one that fails does not hold up the others. */
async function refreshAll() {
  if (S.all || !rights().canControl || !S.usage) return;
  const held = pause(COOLDOWN_MS);
  S.all = true;
  render();
  await Promise.allSettled([held, ...(S.usage.accounts || []).map((a) => refreshUsage(a.id))]);
  S.all = false;
  render();
}
async function load() {
  let got = null, bad = null;
  try { got = await request('GET', '/api/usage'); } catch (e) { bad = e; }
  // an answer that lands while this view comes in is drawn once the change is at rest
  if (showing()) await screenRest();
  if (got) {
    S.usage = got;
    say($('use-status'), '');
    alertUsage(got);
    document.dispatchEvent(new CustomEvent('hub-usage', { detail: S.usage })); // the board's "Usage 99%" shows the same
  } else {
    // other errors keep the last figures on screen, with a line saying why they are not updating
    say($('use-status'), friendly(bad) + (S.usage ? ' Showing the last figures.' : ' Trying again…'), true, NO_USAGE);
  }
  render();
}

// ---------- refresh loop: only while this view shows ----------
const showing = () => { const v = currentView(); return !v || v === 'usage'; };
const NO_USAGE = 'Could not read the usage figures';
let tickT = 0;
async function tick() {
  clearTimeout(tickT);
  if (!document.hidden && showing()) await load();
  tickT = setTimeout(tick, Math.max(10, setting('refresh')) * 1000);
}

(async () => {
  await requireAuth((e) => say($('use-status'), friendly(e) + ' Retrying…', true, NO_USAGE));
  // the role changed (role.js): a Refresh is for control only
  document.addEventListener('hub-role', () => render());
  // back from a minimised window: read at once
  document.addEventListener('visibilitychange', () => { if (!document.hidden && showing()) { clearTimeout(tickT); tick(); } });
  initUsageAlert();
  initHealth('uhealth');
  // "Limits | Resets | History | Tokens": the tiles and three places of their own (usage-views.js)
  const resets = mountResets(ROOT, () => S.usage);
  document.addEventListener('hub-usage', () => resets.draw());
  mountViews(ROOT, { resets, history: mountHistory(ROOT), tokens: mountTokens(ROOT), waste: mountWaste(ROOT), pc: mountPc(ROOT) });
  $('usage-all').addEventListener('click', refreshAll);
  command({ title: 'Refresh all usage figures', run: refreshAll, when: () => rights().canControl, view: 'usage' });
  await load();
  viewDrawn('usage');
  openWhole(ROOT);
  // shown again by a tab click: the figures are read again right after the change
  onView('usage', () => afterScreen(() => { clearTimeout(tickT); tick(); }));
  tickT = setTimeout(tick, Math.max(10, setting('refresh')) * 1000);
  // the "in 2h 10m" times count down between reads
  setInterval(() => { if (!document.hidden && showing() && S.usage) afterScreen(render); }, 30000);
})();
