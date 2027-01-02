import { request, requireAuth, friendly, signedOut } from './api.js';
import { rights } from './role.js';
import { onLockKeep, sentAside, changeAside } from './lock.js';
import { drawHealth, initHealth } from './health.js';
import { isQuiet } from './quiet.js';
import { loadStuck } from './stuck.js';
import { initPrompts, setOpenSession, setRole } from './prompts.js';
import { initQuestions } from './questions.js';
import { initOrders } from './orders.js';
import { initQueue, syncQueue, drawQueueQuick, closeQueue } from './queue.js';
import { initSeveral, selecting, isTicked, toggle, setSelecting, drawSeveral, drawSeveralQuick } from './several.js';
import { initLater, laterList, clockEl, rowWait, drawWait, noteWaits, noteFailed, waitText } from './later.js';
import { initTemplates, forgetTyped } from './templates.js';
import { NEED, needOf, stopOf, asksYou, countStopped, linksOf, linkNote, modelName, usualModel, hasPlan, planLine, modelNote, seenAt, isUnread, markSeen, syncSeen } from './row-bits.js';
import { waitsLine, NONE } from './family.js';
import { goesOut, sentWords, stepWord } from './out-words.js';
import { initAsk, keepAsk, syncAsk } from './ask-bar.js';
import { operatorHow } from './operator-how.js';
import { initWork, showWork, stopNote } from './panel-work.js';
import { initRoom, resetRoom, roomWords } from './panel-room.js';
import { initPanelBits, showSteps, showFull, renderQuick, takeBtn, taken } from './panel-bits.js';
import { passOnBtn, initPassOn } from './pass-on.js';
import { readDrafts, startDrafts, keepDrafts, draftsText } from './drafts.js';
import { marksOf, initMarks, layMarks, nameOf, isDue, isHidden, markEls, drawMarks, showMarks } from './marks.js';
import { initMenu, sessionMenu, checkDue, notesList } from './marks-menu.js';
import { O, NEEDS, bySort, byFolder, cardsOf, foldCard, initOrder } from './order.js';
import { initKeys, keepFocus } from './board-keys.js';
import { initMessages, resetMsgs, holdMsgs, loadMsgs, keepMsgs, openNew, copyBtn, loadErr, clearLoadErr } from './messages.js';
import { initFind, closeFind } from './find.js';
import { initLink, syncLink, openLink } from './link.js';
import { noteUsage, initUsageAlert } from './usage-alert.js';
import { textItems } from './save-text.js';
import { initSide, openBeside, canBeside, sideFor, sideNext, askBox, laySide, drawSide, loadSide, besideItems, widthItems } from './side.js';
import { initDesk, noteDesk, deskEvery, deskLocked } from './desk.js';
import { initPast, searchMessages, closePast, pastPicked, openProject } from './past.js';
import { projectHead, projectCommands } from './project.js';
import { markEnded, endedTitle, endedLine } from './ended.js';
import { stopAloud } from './aloud.js';
import { initPanelView, openView, closeView } from './panel-view.js';
import { initSince, lookNow } from './since.js';
import {
  el, reconcile, stickScroll, ago, until, clock, fmtK, say,
  T, mode, box, clipRun, closeInPlace, clearClosing, foldOpen, foldClose,
  morphList, placeLens, ddOpen, ddClose, ddIsOpen, showDialog, closeDialog, wireDialog, onBeside,
  toast, chime, command, paletteSource, setting, onSettings, onSettingsClosed, FILTERS, edgeFade, pageScroller,
  openWhole, currentView, onView, afterScreen, screenRest, viewDrawn, goView, setText, setHidden, setProp, setClass, setAttr, icon, setMark, foldText } from './util.js';
import { fault, works, noStore } from './fault.js';

const $ = (id) => document.getElementById(id);
const FLAGS = {
  working: ['●', 'Working'],
  needs_you: ['alert', 'Needs you'],
  stuck: ['◆', 'Stuck'],
  idle: ['○', 'Idle'],
  near_full: ['◐', 'Near full'],
};
const CAT = { working: 'working', needs_you: 'needs', stuck: 'stuck', idle: 'idle', near_full: 'idle' };

const S = {
  byId: new Map(), kids: new Map(), accounts: [], all: [], counts: null, operator: null,
  filter: 'all', expanded: new Set(), famShut: new Set(), shut: new Set(), openId: null, chatOpen: false,
  canSend: true, canControl: true, // replies and marks; everything else (role.js)
  drafts: new Map(), sig: {},
  newFrom: 0, // the open session's newest seen answer when it was opened with newer ones waiting (row-bits.js)
  outItems: [],
  usage: null, // GET /api/usage: the accounts' order and each card's pointer to the Usage tab (public/js/usage.js)
  q: '', words: [],
};

// ---------- small helpers ----------
const mark = (n, k, v) => { if (v) setAttr(n, k, v); else if (n.hasAttribute(k)) n.removeAttribute(k); };
const flagEl = () => el('span', { class: 'flag' }, el('span', { class: 'ico', 'aria-hidden': 'true' }), el('span', { class: 'word' }));
// need: why it needs you, when the hub knows (row-bits.js): the pill then says that instead
function setFlag(n, flag, need = null) {
  const f = need ? NEED[need] : FLAGS[flag] || ['○', flag || 'Unknown'];
  setAttr(n, 'data-flag', flag || 'idle');
  setProp(n, 'title', need ? f[2] : '');
  mark(n, 'data-need', need);
  setMark(n.firstChild, f[0]);
  setText(n.lastChild, f[1]);
}
// the search box (Overarch's Explore bar, Ctrl+K): every word must appear in the session's title, own name, folder,
// model, account, activity or state
const hay = (s) => [s.title, (s.marks && s.marks.name) || '', s.project, s.cwd, s.activity, modelName(s.model), s.accountLabel, (FLAGS[s.flag] || [])[1], (NEED[needOf(s)] || [])[1]].join(' ').toLowerCase();
const matchQ = (s) => !S.words.length || S.words.every((w) => hay(s).includes(w));
const catOf = (s) => (asksYou(s) ? 'needs' : CAT[s.flag]); // (a stopped one is with those that need him, whatever its flag)
const inFilter = (s) => S.filter === 'all' || (S.filter === 'near' ? s.flag === 'near_full' : catOf(s) === S.filter);
const matches = (s) => inFilter(s) && matchQ(s);
const kidsOf = (s) => S.kids.get(s.id) || [];
const asks = (s) => asksYou(s) || under(s).some(asks);
const away = (s) => isHidden(s) && !under(s).some(asks);
const visible = (s, show) => (show || !away(s)) && (matches(s) || under(s).some((k) => visible(k, show)));
const hiddenIn = (list) => list.reduce((n, s) => n + (away(s) ? Number(visible(s, true)) : hiddenIn(under(s))), 0);
// every session that needs him stands in the first card, "Needs you", and is left out everywhere below it, also as a worker;
// by family the trees stay whole: there the one that needs him already lifts its family (family.js)
let lifted = new Set();
const under = (s) => kidsOf(s).filter((k) => !lifted.has(k.id));
function cards() {
  lifted = new Set(inTree() ? [] : S.all.filter(asksYou).map((s) => s.id));
  return cardsOf(S, lifted);
}
const pct = (v) => { const n = Math.max(0, Math.min(100, Number(v) || 0)); return Math.round(n).toLocaleString() + '%'; };
const level = (v) => (v >= 95 ? 'danger' : v >= 80 ? 'warn' : 'ok');

// ---------- board ----------
// a filter or search that only a worker matches shows its parent with the workers open; `S.shut` are the ones closed again
const sifting = () => S.filter !== 'all' || S.words.length > 0;
const forcedOpen = (s) => sifting() && !matches(s);
// (by family the trees stand open, and are remembered closed)
const inTree = () => O.view === 'families';
const foldIsOpen = (s) => (forcedOpen(s) ? !S.shut.has(s.id) : inTree() ? !S.famShut.has(s.id) : S.expanded.has(s.id));
function setFold(s, open) { const f = forcedOpen(s), set = f ? S.shut : inTree() ? S.famShut : S.expanded; if (open !== (f || inTree())) set.add(s.id); else set.delete(s.id); }
// a folded card (G43) opens for a filter or search that matches inside, until it is closed again
const cardOpen = (key) => (sifting() ? !S.shut.has('card:' + key) : !O.folded.has(key));
function setCard(key, open) { foldCard(key, !open); if (open) S.shut.delete('card:' + key); else S.shut.add('card:' + key); }
function makeSession() {
  const r = {
    flag: flagEl(), title: el('span', { class: 'title' }), model: el('span', { class: 'model' }),
    ctxnum: el('span', { class: 'ctxnum' }), ago: el('span', { class: 'ago' }),
    bar: el('progress', { class: 'ctx', max: 240000, value: 0, 'aria-hidden': 'true' }),
    act: el('span', { class: 'act' }), link: el('span', { class: 'xmark', hidden: true }, el('span', { 'aria-hidden': 'true' }), el('span', { class: 'sr' })), waits: el('span', { class: 'waits', hidden: true }),
    dot: el('span', { class: 'newdot', title: 'New answer since you last had it open', hidden: true }, el('span', { class: 'sr', text: 'New answer. ' })),
    warn: el('span', { class: 'mmark', hidden: true }, el('span', { 'aria-hidden': 'true' }, icon('warn')), el('span', { class: 'sr' })),
    wait: clockEl(), steps: el('span', { class: 'pline', hidden: true }), acct: el('span', { class: 'acctn', hidden: true }), ...markEls(),
    more: el('button', { class: 'more', type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', title: 'Pin, name, tag, note, hide' }, icon('more')),
    toggle: el('button', { class: 'fold-toggle', type: 'button', 'aria-expanded': 'false' }),
    list: el('ul', { class: 'children' }),
  };
  r.flagw = el('span', { class: 'flagw' }, r.flag, r.dot, r.wait);
  r.side = el('span', { class: 'rside' });
  r.kidic = el('span', { class: 'fold-i', 'aria-hidden': 'true' }, icon('grid'));
  r.l1 = el('span', { class: 'l1' });
  r.l2 = el('span', { class: 'l2' });
  const main = el('button', { class: 'row-main', type: 'button' }, r.l1, r.l2, r.waits, r.act);
  r.fold = el('div', { class: 'fold' }, r.toggle, r.list);
  const li = el('li', { class: 'session' }, main, r.more, r.fold);
  li._r = r;
  main.addEventListener('click', (e) => (selecting() ? toggle(li.dataset.key) : (e.ctrlKey || e.metaKey) && canBeside(li.dataset.key) ? openBeside(li.dataset.key) : openPanel(li.dataset.key)));
  r.more.addEventListener('click', () => sessionMenu(r.more, li.dataset.key, besideItems(li.dataset.key)));
  // a right click on the row: the same menu (a long press on a phone is the browser's own)
  main.addEventListener('contextmenu', (e) => {
    if (selecting() || r.more.hidden || !S.canSend || ddIsOpen(r.more)) return;
    e.preventDefault();
    sessionMenu(r.more, li.dataset.key, besideItems(li.dataset.key));
  });
  r.toggle.addEventListener('click', () => {
    const s = S.byId.get(li.dataset.key);
    if (!s) return;
    setFold(s, !foldIsOpen(s));
    renderBoard();
  });
  return li;
}

/** Where a row's pieces stand. Calm: state, name, how long ago, what it does, and the unusual as small pictures at the right;
 *  full ("Show everything in rows"): every figure and mark in words. */
function lay(li, r, full) {
  if (r.full === full) return;
  r.full = full;
  setClass(li, 'calm', !full);
  setClass(r.ctxnum, 'sr', !full);
  if (full) {
    r.side.remove();
    r.l1.append(r.flagw, r.due, r.tag, r.pin, r.note, r.title);
    r.l2.append(r.acct, r.model, r.warn, r.link, r.ctxnum, r.bar, r.ago, r.steps);
  } else {
    r.side.append(r.link, r.tag, r.pin, r.note, r.ago);
    r.l1.append(r.flagw, r.due, r.title, r.side);
    r.l2.append(r.acct, r.model, r.warn, r.ctxnum, r.bar, r.steps);
  }
}
const LINKIC = { clash: 'file', shared: 'monitor', double: 'split' };
const BAR_FROM = 0.6; // of its context: under it the bar says nothing anyone has to act on
let usual = new Map(); // session -> the usual model of its account, with every drawing
let cmp = bySort(), showing = false; // the order of this drawing; whether the card being drawn has its hidden sessions in view
function updateSession(li, s) {
  const r = li._r;
  const need = needOf(s), steps = hasPlan(s) ? planLine(s.plan) : '', note = modelNote(s), full = setting('rowsAll');
  const acct = lifted.has(s.id) ? [s.accountLabel, s.project || s.cwd].filter(Boolean).join(' · ') : O.view === 'accounts' ? '' : s.accountLabel || '';
  const link = linkNote(linksOf(s, (id) => S.byId.has(id)), (id) => nameOf(S.byId.get(id))), reset = stopNote(s, S.usage), waits = inTree() ? waitsLine(S, s) : '';
  const sig = [s.title, acct, JSON.stringify(s.marks), isDue(s), s.flag, need, s.model, note, s.contextTokens, s.contextLimit, s.activity, steps, link && link.kind + link.word + link.tip, reset, waits, full, usual.get(s.id)].join('\u0001');
  if (r.sig !== sig) {
    r.sig = sig;
    lay(li, r, full);
    setFlag(r.flag, s.flag, need);
    drawMarks(r, s);
    setHidden(r.more, s.marks === undefined); // an older hub keeps no marks
    setAttr(r.more, 'aria-label', 'Pin, name, tag, note, hide: ' + nameOf(s));
    setHidden(r.acct, !acct);
    setText(r.acct, acct);
    setText(r.model, modelName(s.model));
    setHidden(r.model, !full && !note && (!s.model || modelName(s.model) === usual.get(s.id)));
    setHidden(r.warn, !note);
    setProp(r.warn, 'title', note);
    setText(r.warn.lastChild, note);
    setHidden(r.steps, !steps || !full);
    setText(r.steps, steps);
    setProp(r.steps, 'title', steps);
    setHidden(r.link, !link);
    if (link) {
      setAttr(r.link, 'data-k', link.kind);
      setProp(r.link, 'title', link.tip);
      setMark(r.link.firstChild, full ? link.word : LINKIC[link.kind]);
      setText(r.link.lastChild, link.tip + '. ');
    }
    setHidden(r.waits, !waits);
    setText(r.waits, waits);
    setProp(r.waits, 'title', waits);
    mark(li, 'data-need', need);
    const lim = s.contextLimit || 240000;
    const nums = fmtK(s.contextTokens) + '/' + fmtK(lim), much = full || (s.contextTokens || 0) / lim >= BAR_FROM;
    setText(r.ctxnum, full ? nums : 'Context ' + nums + '. ');
    setHidden(r.ctxnum, !much);
    setHidden(r.bar, !much);
    setProp(r.bar, 'title', full ? '' : 'Context: ' + nums);
    r.bar.max = lim;
    r.bar.value = s.contextTokens || 0;
    setClass(r.bar, 'hot', (s.contextTokens || 0) / lim > 0.8);
    const act = [reset, s.activity || (full ? '' : steps)].filter(Boolean).join(' · ');
    setText(r.act, act);
    setHidden(r.act, !act);
    setHidden(r.l2, [...r.l2.children].every((n) => n.hidden));
  }
  setAttr(li, 'data-flag', s.flag || 'idle');
  setText(r.ago, ago(s.lastActivityAt));
  setHidden(r.dot, !isUnread(s) || s.id === S.openId || s.id === S.sideId);
  drawWait(r.wait, rowWait(s.id));
  // while several are being chosen a row is a tick box
  setClass(li, 'ticked', isTicked(s.id));
  mark(li.firstChild, 'aria-pressed', selecting() ? String(isTicked(s.id)) : null);
  setClass(li, 'selected', s.id === S.openId || s.id === S.sideId);
  setClass(li, 'dim', away(s));
  const kids = under(s), up = kidsOf(s).length - kids.length;
  setHidden(r.fold, kids.length === 0);
  setClass(li, 'haskids', kids.length > 0);
  if (!kids.length) return;
  const open = foldIsOpen(s);
  // with a filter or search on, the fold counts what it shows: "1 of 3 workers"
  const shown = kids.filter((k) => visible(k, showing));
  const n = (c) => shown.filter((k) => catOf(k) === c).length;
  const parts = [[n('working'), 'working'], [n('needs'), n('needs') === 1 ? 'needs you' : 'need you'], [n('stuck'), 'stuck'], [n('idle'), 'done']]
    .filter((p) => p[0]).map((p) => p[0] + ' ' + p[1]);
  const words = (shown.length < kids.length ? shown.length + ' of ' : '') + kids.length + (kids.length === 1 ? ' worker' : ' workers') + (parts.length ? ' (' + parts.join(', ') + ')' : '') + (up ? ', ' + up + ' more above' : '');
  foldText(r.toggle, open, full ? words : String(shown.length));
  if (r.kidic.parentNode !== r.toggle) r.toggle.firstChild.after(r.kidic);
  setHidden(r.kidic, full);
  setProp(r.toggle, 'title', full ? '' : words);
  mark(r.toggle, 'aria-label', full ? '' : words);
  setClass(r.toggle, 'bad', !full && n('stuck') > 0);
  setAttr(r.toggle, 'aria-expanded', String(open));
  setHidden(r.list, !open);
  if (open) reconcile(r.list, shown.sort(cmp), (k) => k.id, makeSession, updateSession);
}

// the name a project's page is asked for by (a session outside any folder has none)
const projectOf = (list) => (list.find((s) => s.project) || {}).project || '';
function makeGroup(cls) {
  const h = el('h' + (cls === 'account' ? 2 : 3), { class: 'grp-h' });
  const body = el(cls === 'account' ? 'div' : 'ul', { class: cls === 'account' ? 'projects' : 'sessions' });
  if (cls !== 'account') {
    const n = el('section', { class: cls }, h, body);
    n._r = { h, body };
    return n;
  }
  // an account is one of Overarch's cards (bible_page.html .card + .chead): its name on top, then its projects as
  // uppercase labels over rows of sessions. Its usage is on the Usage tab; the card keeps one
  // quiet pointer there: its fullest limit.
  const none = el('p', { class: 'acct-empty muted', text: 'No live sessions in this account.' });
  const abv = el('p', { class: 'abv', hidden: true }); // the ones of it that stand under "Needs you"
  const up = el('a', { class: 'upoint', href: '/usage.html', hidden: true });
  up.addEventListener('click', (e) => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    goView('/usage.html');
  });
  const chev = el('button', { class: 'cfold', type: 'button', 'aria-expanded': 'true' }, el('span', { 'aria-hidden': 'true' }, icon('down')));
  chev.addEventListener('click', () => { const key = n.dataset.key; setCard(key, !cardOpen(key)); renderBoard(); });
  const sum = el('span', { class: 'csum' });
  const hid = el('button', { class: 'fold-toggle hid-line', type: 'button', hidden: true });
  hid.addEventListener('click', () => { const key = n.dataset.key; if (!O.show.delete(key)) O.show.add(key); renderBoard(); });
  // a family's card (family.js): what its sessions wrote to each other (panel-view.js)
  const talk = el('button', { class: 'btn small talk-btn', type: 'button', text: 'Messages', title: 'What these sessions wrote to each other', hidden: true });
  talk.addEventListener('click', () => { const id = n.dataset.key.slice(2); openPanel(id); openView($('panel'), id, 'family'); });
  const n = el('section', { class: cls + ' card span6 m12' }, el('div', { class: 'acct-head chead' }, chev, h, sum, up, talk), body, none, abv, hid);
  n._r = { h, body, none, abv, up, chev, sum, hid, talk };
  return n;
}

// ---------- usage: read for the accounts' order and each card's pointer; the figures and Refresh live on the Usage tab
// The hub keeps a reading for a minute, so asking with every board poll brought nothing new: once in 30 s is enough.
const USAGE_MS = 30000;
let usageAt = 0;
async function loadUsage() {
  if (usageAt && Date.now() - usageAt < USAGE_MS) return;
  try {
    S.usage = await request('GET', '/api/usage');
    usageAt = Date.now();
    noteUsage(S.usage);
    current('usage');
  } catch (e) {
    if (e.status === 404) S.usage = null; // an older hub has no usage route
    else old('usage', e); // the last reading stays
  }
}
/** The card's pointer: the account's fullest limit, or nothing when there is no figure. */
function renderPointer(up, acctId) {
  const a = ((S.usage && S.usage.accounts) || []).find((x) => x.id === acctId);
  const top = a && a.source ? (a.windows || []).filter((w) => w.percentUsed !== null).reduce((m, w) => (!m || (Number(w.percentUsed) || 0) > (Number(m.percentUsed) || 0) ? w : m), null) : null;
  setHidden(up, !top);
  if (!top) return;
  setText(up, 'Usage ' + pct(top.percentUsed));
  setAttr(up, 'data-level', level(Number(top.percentUsed) || 0));
  setProp(up, 'title', 'Fullest limit: ' + String(top.label || '') + '. Open the Usage tab for resets and estimates.');
}

// ---------- the board render, inside one morph: every piece that moves, appears or goes does so on one clock ----------
const pieceKey = (n) => {
  if (n.classList.contains('session')) return 's:' + n.dataset.key;
  if (n.classList.contains('account')) return 'c:' + n.dataset.key;
  const a = n.closest('.account'), p = n.closest('.project');
  return 'h:' + (a ? a.dataset.key : '') + '/' + (p && p.contains(n) && !n.classList.contains('acct-head') ? p.dataset.key : '');
};
// quiet: a refresh (the poll, a usage reading) updates rows and cards in place without replaying any motion
function renderBoard(pre, quiet = false) {
  morphList($('accounts'), '.account, .session, .acct-head, .project > .grp-h', pieceKey, () => { if (pre) pre(); drawBoard(); },
    { quiet, sub: (n) => (n.classList.contains('session') ? n.querySelector(':scope > .row-main .flag') : null) });
  drawSeveral();
}
const refreshBoard = () => renderBoard(null, true);
function drawBoard() {
  const back = keepFocus();
  cmp = bySort();
  usual = new Map(S.accounts.flatMap((a) => { const m = usualModel(a.sessions || []); return (a.sessions || []).map((s) => [s.id, m]); }));
  const list = !S.all.length ? [] : cards().map((c) => {
    const hid = hiddenIn(c.tops), show = hid > 0 && O.show.has(c.key);
    if (!hid) O.show.delete(c.key);
    return { ...c, hid, show, roots: c.tops.filter((s) => visible(s, show)).sort(cmp) };
  }).filter((c) => c.roots.length || c.hid || (!sifting() && (c.above || (c.account && S.usage))));
  const empty = $('empty');
  setHidden(empty, list.some((c) => c.roots.length || c.hid));
  setHidden($('empty-new'), S.all.length > 0);
  setText(empty.firstElementChild, S.all.length === 0
    ? 'No Claude session is running.'
    : S.q ? 'No sessions match "' + S.q + '"' + (S.filter === 'all' ? '.' : ' in this filter.') : 'No sessions match this filter.');
  reconcile($('accounts'), list, (c) => c.key, () => makeGroup('account'), (sec, c) => {
    const r = sec._r, open = cardOpen(c.key);
    projectHead(r.h, c.label, c.key.startsWith('p:') && c.key !== NONE ? projectOf(c.tops) : '', openProject);
    setProp(r.h, 'title', c.tip || '');
    setClass(sec, 'folded', !open);
    setClass(sec, 'needs', c.key === NEEDS);
    setAttr(r.chev, 'aria-expanded', open);
    setAttr(r.chev, 'aria-label', (open ? 'Fold ' : 'Open ') + c.label);
    const all = open ? [] : withKids(c.tops), need = all.filter(asksYou).length, above = sifting() ? 0 : c.above || 0;
    setHidden(r.sum, open);
    setText(r.sum, (c.more ? c.more + ' · ' : '') + (all.length + above) + ' live' + (need ? ' · ' + need + (need === 1 ? ' needs you' : ' need you') : '') + (above ? ' · ' + above + ' above' : ''));
    renderPointer(r.up, c.account);
    setHidden(r.talk, !open || !c.key.startsWith('f:') || c.key === NONE);
    setHidden(r.none, !open || c.roots.length > 0 || c.hid > 0 || c.above > 0);
    setHidden(r.abv, !open || !c.above || sifting());
    setText(r.abv, c.roots.length || c.hid ? c.above + ' more above' : c.above + ' above, under "Needs you"');
    setHidden(r.hid, !open || !c.hid);
    setText(r.hid, c.hid + ' hidden · ' + (c.show ? 'Hide' : 'Show'));
    setAttr(r.hid, 'aria-expanded', c.show);
    setHidden(r.body, !open);
    showing = c.show;
    if (open) {
      reconcile(r.body, c.folders ? byFolder(c.roots) : [{ key: c.key, label: c.label, items: c.roots }], (p) => p.key, () => makeGroup('project'), (pn, p) => {
        projectHead(pn._r.h, p.label, c.folders ? projectOf(p.items) : '', openProject);
        setProp(pn._r.h, 'title', p.in ? p.cwd : '');
        setHidden(pn._r.h, !c.folders); // (a project's card has the name on top already, a family's its project)
        reconcile(pn._r.body, p.items, (s) => s.id, makeSession, updateSession);
      });
    }
  });
  back();
}
const withKids = (list) => list.flatMap((s) => [s, ...withKids(under(s))]);
/** The sessions of the board in the order they are drawn in, the ones in closed folds too. */
function order() {
  cmp = bySort();
  const walk = (list, show) => list.filter((s) => visible(s, show)).sort(cmp).flatMap((s) => [s.id, ...walk(under(s), show)]);
  return cards().flatMap((c) => {
    const roots = c.tops.filter((s) => visible(s, O.show.has(c.key))).sort(cmp);
    return (c.folders ? byFolder(roots) : [{ items: roots }]).flatMap((p) => walk(p.items, O.show.has(c.key)));
  });
}
/** Opens what a session is folded away in: its card and the worker lists above it. */
function reveal(id) {
  const c = cards().find((x) => withKids(x.tops).some((s) => s.id === id));
  if (!c) return;
  if (!cardOpen(c.key)) setCard(c.key, true);
  for (let s = S.byId.get(id); s && !lifted.has(s.id);) { s = S.byId.get(s.parentId); if (s && !foldIsOpen(s)) setFold(s, true); }
  renderBoard();
}

function renderTitle() {
  const n = S.counts ? S.counts.needsYou : 0;
  if (onBoard()) setProp(document, 'title', setting('titleCount') && n > 0 ? '(' + n + ') Relay' : 'Relay');
}
function renderHeader() {
  const c = S.counts || { live: S.all.length, needsYou: 0 };
  renderTitle();
  const byFilter = { all: c.live, needs: c.needsYou, working: c.working, idle: c.idle, stuck: c.stuck, near: c.nearFull };
  let on = null;
  for (const b of document.querySelectorAll('.chip')) {
    const v = byFilter[b.dataset.filter];
    if (b.dataset.filter === 'near') setHidden(b, v === undefined && S.filter !== 'near'); // an older hub does not count them
    setText(b, b.dataset.label + (v === undefined ? '' : ' ' + v));
    mark(b, 'data-none', v === 0 ? '1' : ''); // with little room those give way (app.css)
    setAttr(b, 'aria-pressed', String(b.dataset.filter === S.filter));
    if (b.dataset.filter === S.filter) on = b;
  }
  placeLens(document.querySelector('.chips .lens'), on);
  // the filter row shows once it has its counts, so it never shifts in the bar when they arrive (app.css .subrow.ready)
  if (S.counts) { setClass($('subrow'), 'ready'); setClass(document.body, 'board-ready'); }
  const op = S.operator || {};
  const o = $('operator-status');
  setAttr(o, 'data-state', op.attached ? 'on' : 'off');
  const w = goesOut(op);
  setText(o.children[0], (w.on ? '● ' : '○ ') + w.first);
  setText(o.children[1], w.rest); // gives way whole on a narrow screen
  setHidden($('op-how'), w.on || !S.canControl);
  drawHealth(lastData || undefined);
}

// ---------- detail panel: grows out of its row, closes back into it ----------
const rowOf = (id) => [...document.querySelectorAll('.session')].find((li) => li.dataset.key === id) || null;
function openPanel(id) {
  const panel = $('panel');
  const wasOpen = !panel.hidden && !panel.classList.contains('m-closing');
  const row = rowOf(id);
  const src = row ? box(row.querySelector('.row-main')) : null;
  clearClosing('panel', panel);
  if (S.openId !== id) stopAloud();
  sideFor(id);
  S.openId = id;
  S.openTitle = '';
  const s = S.byId.get(id);
  S.newFrom = s && isUnread(s) ? seenAt(id) : 0;
  if (s) markSeen(id, s.answeredAt);
  setOpenSession(id);
  $('reply-text').value = S.drafts.get(id) || '';
  say($('reply-status'), '');
  S.sig.pout = null;
  closeFind(false);
  closeView(panel, true);
  markEnded(panel, !s && !S.drafts.get(id));
  resetMsgs(id);
  syncLink();
  updateCount();
  renderBoard(() => { panel.hidden = false; document.body.classList.add('panel-open'); laySide(); });
  showSteps(s, true);
  showWork(s, true);
  renderPanelHead();
  resetRoom();
  if (!wasOpen && mode() === 'full') clipRun('panel', panel, src, { duration: T.warp });
  loadMsgs(true);
  loadSide();
  loadOutbox();
  $('panel-close').focus({ preventScroll: true });
  pastPicked();
}

/** all: the second one goes too (side.js); else it takes the place of the one that closes. */
function closePanel(all = false) {
  const next = sideNext(all);
  if (next) return void openPanel(next);
  const id = S.openId;
  const panel = $('panel');
  stopAloud();
  S.openId = null;
  setOpenSession(null);
  closeFind(false);
  syncLink();
  const row = rowOf(id);
  const dest = row ? box(row.querySelector('.row-main')) : null;
  const after = () => {
    if (S.openId) return; // opened again while it was closing
    renderBoard(() => { panel.hidden = true; document.body.classList.remove('panel-open'); });
    closeView(panel, true);
    pastPicked();
    const r = rowOf(id);
    if (r) r.querySelector('.row-main').focus({ preventScroll: true });
  };
  for (const li of document.querySelectorAll('.session.selected')) li.classList.remove('selected');
  if (mode() !== 'full') { after(); return; }
  closeInPlace(panel, (end) => clipRun('panel', panel, dest, { back: true, grow: true, duration: T.exit, exit: true, onEnd: end }), after);
}

let sayAsk = null; // writes the open session's question (side.js)
function renderPanelHead() {
  const s = S.byId.get(S.openId);
  if (s) { S.openTitle = nameOf(s); markEnded($('panel'), false); } else S.openTitle ||= endedTitle(S.openId);
  showMarks(s);
  if (!S.sideId || !S.openTitle) setText($('panel-title'), S.openTitle || 'Session ended'); // (two open: drawSide, side.js)
  setProp($('panel-title'), 'title', S.openTitle || '');
  // two lines, each with its important word first; what an ended one says is one line
  const sub = s ? [[s.project || s.cwd, s.accountLabel], [modelName(s.model), fmtK(s.contextTokens) + '/' + fmtK(s.contextLimit || 240000)]].map((l) => l.filter(Boolean).join(' · '))
    : [endedLine(S.openId) || 'Session ended: it is no longer running.', ''];
  const subs = $('panel-sub').children;
  setText(subs[0], sub[0]);
  setText(subs[2], sub[1]);
  setHidden(subs[1], !sub[1]);
  setProp($('panel-sub'), 'title', s ? sub.join(' · ') : '');
  setFlag($('panel-flag'), s ? s.flag : 'idle', s ? needOf(s) : null);
  const q = $('panel-question');
  const show = !!(s && s.question && !stopOf(s));
  const was = !q.hidden;
  setHidden(q, !show);
  sayAsk ||= askBox(q, $('panel-question-text'), holdMsgs);
  sayAsk(show ? s.question : '');
  const slow = show && needOf(s) === 'slow'; // a guess: said as one, without the warning colour
  setText(q.querySelector('h3'), slow ? 'Perhaps waiting for you' : 'This session is asking');
  setClass(q, 'guess', slow);
  if (show && !was) foldOpen('question', q);
  showFull(s);
  showSteps(s);
  showWork(s);
  roomWords();
  syncSend();
  drawSide();
}

function syncSend() {
  const alive = S.byId.has(S.openId);
  for (const n of document.querySelectorAll('[data-send]')) {
    // the nearest one: <html> carries the view on screen, which may be another tab
    if ((n.closest('[data-view]')?.dataset.view || 'board') !== 'board') continue;
    const inPanel = $('panel').contains(n);
    // (_busy: its own request is still running; a poll must not switch the button back on meanwhile. _off: nothing to do now)
    // an ended session's half-written reply can still be selected and copied
    const text = n.id === 'reply-text';
    if (text) setProp(n, 'readOnly', !alive);
    const may = n.dataset.send === 'control' ? S.canControl : S.canSend;
    setProp(n, 'disabled', !!(!may || n._busy || n._off || (inPanel && !alive && !text)));
  }
}

const updateCount = () => { $('reply-count').textContent = $('reply-text').value.length + '/4000'; };

function outText(it) {
  if (it.type === 'new_session' && !it.text) return el('p', { class: 'out-text kind', text: 'New session' });
  const t = String(it.text || '');
  return el('p', { class: 'out-text', title: t.length > 120 ? t : null, text: t.length > 120 ? t.slice(0, 120) + '…' : t });
}
function renderOutbox(box, items, emptyText, key) {
  const sig = JSON.stringify(items.map((i) => [i.id, i.status, i.detail, waitText(i)]));
  if (S.sig[key] === sig) return;
  S.sig[key] = sig;
  morphList(box, '.out', (n) => n.dataset.key, () => {
    box.replaceChildren();
    if (!items.length) return void box.append(el('p', { class: 'muted', text: emptyText }));
    for (const it of items) {
      const stopped = it.status === 'held' || it.status === 'failed';
      // A reply has one more step than a question: handed over, then seen in the session.
      // One for later waits first; when that failed it was never handed over.
      const steps = it.when && it.status === 'failed' ? ['waiting', 'failed'] : [...(it.when ? ['waiting'] : []), 'queued', 'picked', ...(it.type === 'reply' && !stopped ? ['sent'] : []), stopped ? it.status : 'delivered'];
      const cur = Math.max(0, steps.indexOf(it.status));
      box.append(el('div', { class: 'out', 'data-key': String(it.id) },
        outText(it),
        el('ol', { class: 'track' }, steps.map((st, i) => el('li', {
          class: i < cur || (i === cur && st === 'delivered') ? 'done' : i === cur ? 'cur' : '',
          'data-status': st, 'aria-current': i === cur ? 'step' : null,
        }, i < cur || (i === cur && st === 'delivered') ? icon('check') : null, stepWord(st, it.type)))),
        waitText(it) ? el('p', { class: 'out-detail out-wait', text: waitText(it) }) : null,
        it.detail ? el('p', { class: 'out-detail', text: String(it.detail) }) : null, takeBtn(it), passOnBtn(it)));
    }
  }, { quiet: true });
}

// The list is in the hub's memory only, so a restart drops what still waited. That is said when the hub itself says it
// started anew (`startedAt`), never because something is missing: that may have been taken back on another device. A hub
// that does not say when it started is never said to have restarted.
let waiting = new Set(), soon = false, hubStart = null;
function noteDropped(items, startedAt) {
  soon = items.some((i) => i.status === 'queued' || i.status === 'picked');
  if (isQuiet()) return; // told once the quiet hours are over
  const ids = new Set(items.map((i) => i.id)), start = startedAt || null;
  if (start && hubStart && start !== hubStart && [...waiting].some((id) => !ids.has(id) && !taken.has(id))) toast('The hub restarted. Messages still waiting were dropped.', 'warn');
  if (start) hubStart = start;
  waiting = new Set(items.filter((i) => ['waiting', 'queued', 'picked'].includes(i.status)).map((i) => i.id));
}
const OPEN = new Set(['held', 'queued', 'picked']);
const OUT_MS = 15000;
let outAt = 0;
async function loadOutbox(now = true) {
  // one on its way is followed with everything closed too; else the rows only need to know what waits for later
  if (!now && !S.openId && !S.chatOpen && !soon && Date.now() - outAt < OUT_MS) return;
  outAt = Date.now();
  try {
    const d = await request('GET', '/api/outbox');
    const items = (d.items || []).filter((i) => !taken.has(i.id)).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    noteDropped(items, d.startedAt);
    noteFailed(items);
    S.outItems = items;
    if (noteWaits(items) && onBoard()) refreshBoard();
    syncQueue();
    if (S.openId) { showFull(S.byId.get(S.openId)); syncSend(); }
    renderOutbox($('panel-outbox'), items.filter((i) => S.openId && i.targetId === S.openId).filter((i, n) => n < 5 || i.status === 'waiting'), 'Nothing sent to this session yet.', 'pout');
    // Answered questions are already in the chat above; keep the room for new-session requests
    // (a held one carries what to type) and for questions that have not been answered.
    // what still waits comes first and is never cut off: a held request says what to type
    const reqs = items.filter((i) => !i.targetId && (i.type === 'new_session' || i.status !== 'delivered'));
    const first = reqs.filter((i) => OPEN.has(i.status)), rest = reqs.filter((i) => !OPEN.has(i.status));
    renderOutbox($('chat-outbox'), [...first, ...rest].slice(0, Math.max(3, first.length)), 'No requests yet.', 'cout');
    current('requests');
  } catch (e) { old('requests', e); }
}

// ---------- operator chat: a fold-out of the bottom bar ----------
function chatNode(m) {
  return el('div', { class: 'msg ' + (m.from === 'owner' ? 'user' : 'assistant') },
    el('div', { class: 'msg-h' }, el('span', { class: 'who', text: m.from === 'owner' ? 'You' : 'Operator' }), el('span', { class: 'msg-end' }, el('time', { text: clock(m.at) }), copyBtn(m.text))),
    el('p', { class: 'msg-t', text: String(m.text || '') }));
}
async function loadChat() {
  try {
    const list = (await request('GET', '/api/operator/chat')).messages || [];
    clearLoadErr($('ask-status'));
    const last = list[list.length - 1];
    const sig = list.length + '|' + (last ? last.at : '') + '|' + (S.operator && S.operator.attached);
    if (sig === S.sig.chat) return;
    S.sig.chat = sig;
    const before = S.sig.chatDone ? $('chat-log').querySelectorAll('.msg').length : 0;
    stickScroll($('chat-log'), () => {
      const box = $('chat-log');
      keepMsgs(box, list, chatNode);
      if (!(S.operator && S.operator.attached)) box.prepend(el('p', { class: 'empty' }, 'Messages wait: the operator session isn\'t running. ', S.canControl ? el('button', { class: 'btn small', type: 'button', text: 'How to start it', on: { click: operatorHow } }) : null));
      else if (!list.length) box.append(el('p', { class: 'muted', text: 'No messages yet. Ask the operator something below.' }));
    }, !S.sig.chatDone);
    if (S.sig.chatDone) openNew($('chat-log'), before);
    S.sig.chatDone = true;
  } catch (e) { loadErr($('ask-status'), e); }
}

function setChat(open) {
  const chat = $('chat');
  if (open === S.chatOpen && (open ? !chat.hidden && !chat.classList.contains('m-closing') : chat.hidden)) return;
  S.chatOpen = open;
  try { localStorage.setItem('hub-chat', open ? '1' : '0'); } catch (e) { noStore(e); }
  $('chat-toggle').setAttribute('aria-expanded', String(open));
  if (open) {
    clearClosing('chat', chat);
    setHidden(chat, false);
    syncAsk();
    S.sig.chat = S.sig.cout = null; S.sig.chatDone = false;
    foldOpen('chat', chat);
    loadChat(); loadOutbox();
  } else {
    clearLoadErr($('ask-status'));
    foldClose('chat', chat, () => { if (!S.chatOpen) chat.hidden = true; });
    keepAsk();
  }
}

// after a send: opened, or read again at once when it is open already
function showChat() { if (S.chatOpen) { loadChat(); loadOutbox(); } else setChat(true); }

// ---------- events ----------
// the outcome is a toast (Overarch OA.toast); inside a dialog, whose veil would hide a toast, it is the dialog's line
// landed: the hub took it, but the screen was locked before its answer came (api.js)
async function send(btnForm, path, body, ok, statusEl = null, landed = null) {
  const btns = Array.isArray(btnForm) ? btnForm : [...btnForm.querySelectorAll('button[type=submit]')];
  if (btns.some((b) => b._busy)) return false; // Ctrl+Enter submits also while the button is off
  btns.forEach((b) => { b._busy = true; b.disabled = true; });
  try {
    await request('POST', path, body, { landed });
    if (ok) toast(ok, 'ok');
    return true;
  } catch (e) {
    if (statusEl) say(statusEl, friendly(e), true); else toast(friendly(e), 'error');
    return false;
  } finally {
    btns.forEach((b) => { b._busy = false; });
    syncSend();
  }
}

/** The half-written reply of a session, sent now or, with `when`, for later (later.js). */
const sending = new Set(); // sessions with a reply on its way to the hub: the same text has two boxes it could go from
async function sendReply(id, when, ok, btns = [$('reply-form').querySelector('[type=submit]'), $('later-btn')]) {
  const text = (S.openId === id ? $('reply-text').value : S.drafts.get(id) || '').trim();
  if (!id || !text) return void toast('Write a reply first.', 'warn');
  if (!S.canSend || !S.byId.has(id) || sending.has(id)) return; // the button is off then; Ctrl+Enter comes here all the same
  sending.add(id);
  if (await send(btns, '/api/sessions/' + encodeURIComponent(id) + '/reply', when ? { text, when } : { text }, ok, null, () => sentAside(id, text)).finally(() => sending.delete(id))) {
    // another session may have been opened, or more typed, while it was being sent: that text stays
    if ((S.drafts.get(id) || '').trim() === text) S.drafts.delete(id);
    keepDrafts(true);
    if (S.openId === id && $('reply-text').value.trim() === text) { $('reply-text').value = ''; updateCount(); }
    drawSide();
    loadOutbox();
  }
}

// folder suggestions for a new session: the app's own menu under the field (replaces the browser's datalist)
function suggestCwd() {
  const inp = $('new-cwd');
  const q = inp.value.trim().toLowerCase();
  const all = [...new Set(S.all.map((s) => s.cwd).filter(Boolean))].sort();
  const list = all.filter((c) => !q || (c.toLowerCase().includes(q) && c.toLowerCase() !== q)).slice(0, 8);
  if (!list.length || document.activeElement !== inp) { if (ddIsOpen(inp)) ddClose(false); return; }
  ddOpen(inp, list.map((c) => ({ text: c })), (i) => { inp.value = list[i]; }, { active: -1 });
}

// ---------- filters: remembered, and a press on the pill that is already on goes back to the top ----------
const FKEY = 'hub-filter';
function startFilter() {
  const s = setting('startFilter');
  if (s !== 'last') return s;
  try { const v = localStorage.getItem(FKEY); return FILTERS.includes(v) ? v : 'all'; } catch (e) { noStore(e); return 'all'; }
}
function setFilter(f, pressed = false) {
  if (!FILTERS.includes(f)) return;
  if (f === S.filter) {
    if (pressed) { const sc = pageScroller(); if (sc) sc.scrollTo({ top: 0, behavior: mode() === 'full' ? 'smooth' : 'auto' }); }
    return;
  }
  S.filter = f;
  S.shut.clear();
  try { localStorage.setItem(FKEY, f); } catch (e) { noStore(e); }
  renderHeader();
  renderBoard();
}
/** A saved view (order.js): its filter and its search words. */
function lookAt(v) {
  S.filter = FILTERS.includes(v.filter) ? v.filter : 'all';
  try { localStorage.setItem(FKEY, S.filter); } catch (e) { noStore(e); }
  $('search').value = v.q;
  renderHeader();
  applySearch();
}

// ---------- search (Overarch's Explore bar: Ctrl+K or /, up to 8 suggestions, Enter jumps, Esc clears, then leaves) ----------
let sRaf = 0;
function applySearch() {
  sRaf = 0;
  S.q = $('search').value.trim();
  S.words = S.q.toLowerCase().split(/\s+/).filter(Boolean);
  S.shut.clear();
  renderBoard();
  suggest();
}
function suggest() {
  const inp = $('search');
  const list = S.words.length && document.activeElement === inp ? S.all.filter(matchQ).sort(bySort()).slice(0, 8) : [];
  // and what the board's own search does not do: look inside the messages (past.js)
  const inside = S.words.length && [...S.q].length >= 3 && document.activeElement === inp ? [{ text: 'Search messages for "' + S.q + '"' }] : [];
  if (!list.length && !inside.length) { if (ddIsOpen(inp)) ddClose(false); return; }
  ddOpen(inp, [...list.map((s) => ({ text: nameOf(s) + ' — ' + (s.project || s.cwd || s.accountLabel || '') })), ...inside], (i) => { if (list[i]) openPanel(list[i].id); else searchMessages(S.q); }, { active: list.length ? 0 : -1 });
}
function focusSearch() { closePast(false); const inp = $('search'); inp.focus(); inp.select(); }
function wireSearch() {
  const inp = $('search');
  inp.addEventListener('input', () => { if (!sRaf) sRaf = requestAnimationFrame(applySearch); });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && !ddIsOpen(inp)) { e.preventDefault(); suggest(); }
    else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (inp.value) { inp.value = ''; applySearch(); } else inp.blur();
    } else if (e.key === 'Enter' && !ddIsOpen(inp) && S.words.length) {
      const s = S.all.filter(matchQ).sort(bySort())[0];
      if (s) openPanel(s.id);
    }
  });
  inp.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== inp && ddIsOpen(inp)) ddClose(false); }, 150));
}

// ---------- commands (Ctrl+Shift+K palette, keys) ----------
function refreshNow() { clearTimeout(tickT); tick(); }
// true unless Devices or the log is the view showing in this document (util.js views)
const onBoard = () => { const v = currentView(); return !v || v === 'board'; };
function wireCommands() {
  command({ title: 'Search sessions', keys: 'Ctrl+K', run: focusSearch, view: 'board' });
  command({ title: 'Search sessions', keys: '/', run: focusSearch, hidden: true, view: 'board' });
  [['all', 'All'], ['needs', 'Needs you'], ['working', 'Working'], ['idle', 'Idle'], ['stuck', 'Stuck'], ['near', 'Near full']]
    .forEach(([f, t], i) => command({ title: 'Filter: ' + t, keys: 'Alt+' + (i + 1), run: () => setFilter(f), view: 'board' }));
  command({ title: 'New session', run: () => $('new-btn').click(), when: () => S.canControl, view: 'board' });
  command({ title: 'Operator chat: open or close', run: () => setChat(!S.chatOpen), view: 'board' });
  command({ title: 'Refresh the board now', run: refreshNow, view: 'board' });
  command({ title: 'Notes and reminders', run: notesList, view: 'board' });
  command({ title: 'Replies for later', run: laterList, view: 'board' });
  paletteSource(() => S.all.slice().sort(bySort()).map((s) => ({ title: 'Open: ' + nameOf(s) + ' · ' + (s.project || s.cwd || ''), run: () => openPanel(s.id) })), 'board');
}

function wire() {
  for (const b of document.querySelectorAll('.chip')) {
    b.addEventListener('click', () => setFilter(b.dataset.filter, true));
  }
  edgeFade(document.querySelector('.chips'));
  wireSearch();
  wireCommands();
  onSettings((set, k) => {
    if (k === 'rowsAll' || k == null) refreshBoard();
    if (k === 'refresh' || k == null) { clearTimeout(tickT); if (!ticking) tickT = setTimeout(tick, 300); }
    renderHeader();
    renderQuick();
    drawSeveralQuick();
    drawQueueQuick();
  });
  // the board's scroll position comes back after a reload of this tab
  window.addEventListener('pagehide', () => { saveCache(); if (!onBoard()) return; const sc = pageScroller(); try { sessionStorage.setItem('hub-scroll', String(sc ? sc.scrollTop : 0)); } catch (e) { noStore(e); } });
  const relens = () => {
    const lens = document.querySelector('.chips .lens');
    if (lens) { lens._at = null; placeLens(lens, document.querySelector('.chip[aria-pressed=true]')); }
  };
  window.addEventListener('resize', relens);
  onSettingsClosed(relens);
  $('panel-close').addEventListener('click', () => closePanel());
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && onBoard() && S.openId && !document.querySelector('dialog[open]') && !ddIsOpen()) { e.preventDefault(); closePanel(); }
  });
  $('reply-text').addEventListener('input', () => {
    S.drafts.set(S.openId, $('reply-text').value);
    updateCount();
    keepDrafts();
  });
  $('reply-text').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.repeat) $('reply-form').requestSubmit();
  });
  $('reply-form').addEventListener('submit', (e) => { e.preventDefault(); sendReply(S.openId, null, sentWords(S.operator)); });
  $('ask-text').addEventListener('input', keepDrafts);
  $('op-how').addEventListener('click', operatorHow);
  initAsk({ S, setChat });
  $('chat-toggle').addEventListener('click', () => setChat(!S.chatOpen));
  $('ask-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('ask-text').value.trim();
    if (!text) return toast('Write a question first.', 'warn');
    if (await send($('ask-form'), '/api/operator/ask', { text }, 'Sent to the operator.', null, () => changeAside((d) => { if (d.ask.trim() === text) d.ask = ''; }))) {
      if ($('ask-text').value.trim() === text) $('ask-text').value = '';
      keepDrafts(true);
      showChat();
    }
  });
  // back from a minimised or covered window: fresh at once, not at the next tick (up to 30 s later)
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveCache(); else if (onBoard()) refreshNow(); });
  const dlg = $('new-dialog');
  wireDialog(dlg);
  onBeside(dlg, () => closeDialog(dlg));
  $('new-btn').addEventListener('click', () => {
    say($('new-status'), '');
    showDialog(dlg);
    $('new-cwd').focus();
  });
  $('empty-new').addEventListener('click', () => $('new-btn').click());
  $('new-cwd').addEventListener('input', suggestCwd);
  $('new-cwd').addEventListener('click', suggestCwd);
  $('new-cwd').addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' && !ddIsOpen($('new-cwd'))) suggestCwd(); });
  $('new-cwd').addEventListener('blur', () => { if (ddIsOpen($('new-cwd'))) ddClose(false); });
  $('new-cancel').addEventListener('click', () => closeDialog(dlg));
  $('new-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { cwd: $('new-cwd').value.trim(), model: $('new-model').value, prompt: $('new-prompt').value.trim() };
    if (!body.cwd || !body.prompt) return say($('new-status'), 'Folder and what to do are required.', true);
    if (await send($('new-form'), '/api/sessions/new', body, null, $('new-status'))) {
      closeDialog(dlg);
      $('new-prompt').value = '';
      forgetTyped();
      toast('New session requested. How far it is stands under Ask the operator › Chat › Requests.', 'ok');
      showChat();
    }
  });
}

// ---------- refresh loop ----------
// asked: when this list was asked for (performance.now()), so a mark set meanwhile is not lost (marks.js)
function ingest(d, asked) {
  S.accounts = d.accounts || [];
  S.all = S.accounts.flatMap((a) => a.sessions || []);
  layMarks(S.all, asked);
  S.byId = new Map(S.all.map((s) => [s.id, s]));
  S.kids = new Map();
  // two sessions that are each other's parent (a reused process id) would have no top row: the first becomes one
  for (const s of S.all) {
    const seen = new Set([s.id]);
    let p = S.byId.get(s.parentId);
    while (p && !seen.has(p.id)) { seen.add(p.id); p = S.byId.get(p.parentId); }
    if (p && p.id === s.id) s.parentId = null;
  }
  for (const s of S.all) {
    if (s.parentId && S.byId.has(s.parentId)) S.kids.set(s.parentId, [...(S.kids.get(s.parentId) || []), s]);
  }
  syncSeen(S.all, S.openId, d.generatedAt);
  S.counts = countStopped(d.counts, S.all);
  S.operator = d.operator;
}

// The last board, kept for this window or tab only (sessionStorage, gone when it closes; cleared on a 401 and on the
// sign-in page), so going back to the Board from Devices or the log shows it at once while a fresh poll runs. It is
// drawn only after the sign-in check has passed.
const CACHE = 'hub-board', CACHE_MS = 10 * 60 * 1000;
// written when the page is left or hidden (only the next page reads it), not on every poll
let lastData = null;
function saveCache() {
  const d = lastData;
  if (signedOut || !d) return; // signed out: the copy went with the sign-in and stays gone
  try { sessionStorage.setItem(CACHE, JSON.stringify({ t: readAt, d, u: S.usage })); } catch (e) { noStore(e); }
}
function fromCache() {
  let c = null;
  try { c = JSON.parse(sessionStorage.getItem(CACHE) || 'null'); } catch (e) { noStore(e); c = null; }
  if (!c || !c.d || !(Date.now() - c.t < CACHE_MS)) return false;
  try {
    ingest(lastData = c.d);
    S.usage = c.u || null;
    renderHeader();
    drawBoard();
  } catch (e) {
    // kept by another version of the page: not used, the first read draws the board
    try { sessionStorage.removeItem(CACHE); } catch (x) { /* none */ }
    S.counts = S.usage = null;
    $('accounts').replaceChildren();
    return false;
  }
  restoreScroll();
  openWhole(document.querySelector('main.shell'));
  return true;
}
// Where he is, put aside while the screen is locked (lock.js, in memory only) and taken up again after the code. The tab
// and the open session are in the address, the filter is in localStorage.
const BACK = 'hub-back';
let back = null;
function placeNow() {
  const sc = pageScroller();
  return {
    'hub-drafts': draftsText(),
    [BACK]: JSON.stringify({ q: S.q, open: [...S.expanded], y: onBoard() && sc ? sc.scrollTop : 0 }),
  };
}
function takeBack() {
  let b = null;
  try { b = JSON.parse(sessionStorage.getItem(BACK) || 'null'); sessionStorage.removeItem(BACK); } catch (e) { noStore(e); b = null; }
  if (!b) return null;
  if (Array.isArray(b.open)) S.expanded = new Set(b.open);
  if (typeof b.q === 'string' && b.q) { $('search').value = S.q = b.q; S.words = b.q.toLowerCase().split(/\s+/).filter(Boolean); }
  return b;
}
function restoreScroll() {
  if (restored) return;
  restored = true;
  if (!onBoard()) return;
  let y = 0;
  try { y = back ? Number(back.y) || 0 : Number(sessionStorage.getItem('hub-scroll')) || 0; } catch (e) { noStore(e); y = 0; }
  const sc = pageScroller();
  if (y > 0 && sc) sc.scrollTop = y;
}

// The hub cannot read which sessions run (Windows did not answer): the cards may be old, so the board says so.
function listOld(since) {
  if (typeof since !== 'number') return '';
  if (!since) return 'The hub does not know yet which sessions are running. Retrying…';
  const min = Math.floor((Date.now() - since) / 60000);
  return min < 1 ? '' : 'The list below is ' + min + ' min old. Retrying…';
}

// parts of the board that could not be read again: what they show is the last that was read
const OLD = new Map([['usage', false], ['requests', false]]);
let oldSince = null; // of the last answer: from when its list of running sessions is
const old = (part, e) => { OLD.set(part, true); fault(part, e); };
const current = (part) => { OLD.set(part, false); works(part); };
/** The board's own line: what on it may be old. */
function sayOld() {
  const list = listOld(oldSince), parts = [...OLD].filter(([, is]) => is).map(([p]) => p);
  if (list) say($('conn'), list, true, 'Could not read the running sessions');
  else say($('conn'), parts.length ? 'What it shows of them may be old. Retrying…' : '', true, parts.length ? 'Could not read the ' + parts.join(' and the ') : '');
}

const AWAY_MS = 30000, NO_BOARD = 'Could not read the board';
let readAt = 0, askedAt = 0; // when the data on hand was read; when it was last asked for
function noteNeeds() {
  // by session, not by count: one answered and another asking in the same read is still news
  const needs = new Set(S.all.filter(asksYou).map((s) => s.id));
  if (lastNeeds !== null && setting('chime') && [...needs].some((id) => !lastNeeds.has(id) && (!isQuiet() || marksOf(S.byId.get(id)).pin))) chime();
  lastNeeds = needs;
  noteDesk();
}
let tickT = 0, ticking = false, lastNeeds = null, restored = false;
async function tick() {
  clearTimeout(tickT);
  if (ticking) return;
  ticking = true;
  // minimised, covered or on another tab: the title's count and the chime are for just then, so the counts are still
  // read, at most every 30 s, and nothing is drawn until the board shows again
  const away = !!S.counts && (document.hidden || !onBoard());
  if (away) {
    const every = deskEvery(AWAY_MS); // (the count on the taskbar, notices and the mini window: desk.js)
    if ((setting('chime') || (setting('titleCount') && onBoard()) || every !== null) && Date.now() - Math.max(readAt, askedAt) >= (every ?? AWAY_MS)) {
      askedAt = Date.now();
      // (background: nobody is there, so it does not keep an idle sign-in alive)
      try { const t = performance.now(); ingest(lastData = await request('GET', '/api/sessions', null, { background: document.hidden }), t); readAt = Date.now(); noteNeeds(); renderTitle(); checkDue(); works('board'); } catch (e) { fault('board', e); }
    }
  } else {
    try {
      // (an answer that lands while the board comes in is drawn once the change is at rest)
      const t = performance.now();
      const [d] = await Promise.all([request('GET', '/api/sessions'), loadUsage()]).finally(() => (onBoard() ? screenRest() : null));
      ingest(d, t);
      lastData = d;
      readAt = Date.now();
      oldSince = d.listOldSince;
      sayOld();
      works('board');
      noteNeeds();
      renderHeader();
      refreshBoard();
      restoreScroll();
      checkDue();
      lookNow();
      openLink(true);
      if (S.openId) { renderPanelHead(); loadSide(); await loadMsgs(false); }
      syncQueue();
      await loadOutbox(false);
      sayOld();
      if (S.chatOpen) await loadChat();
    } catch (e) {
      fault('board', e);
      say($('conn'), friendly(e) + ' Retrying…', true, NO_BOARD);
      $('subrow').classList.add('ready');
      document.body.classList.add('board-ready');
    }
  }
  ticking = false;
  // shown again while an away read ran: that one drew nothing, so the next comes at once
  tickT = setTimeout(tick, away && !document.hidden && onBoard() ? 0 : setting('refresh') * 1000);
}

(async () => {
  await requireAuth((e) => say($('conn'), friendly(e) + ' Retrying…', true, NO_BOARD));
  Object.assign(S, { canSend: rights().canSend, canControl: rights().canControl });
  S.filter = startFilter();
  // half-written texts from before a reload of this window
  back = takeBack();
  const kept = readDrafts();
  S.drafts = kept.replies;
  if (kept.ask && !$('ask-text').value) { $('ask-text').value = kept.ask; syncAsk(); }
  S.answers = kept.answers;
  startDrafts(() => ({ replies: S.drafts, ask: $('ask-text').value, answers: S.answers }));
  onLockKeep(() => { deskLocked(); return placeNow(); });
  initMarks((id) => { renderBoard(); if (S.openId === id) renderPanelHead(); checkDue(); });
  initMenu({ S, openPanel, extra: () => [...textItems(S.byId.get(S.openId), S.openTitle), ...widthItems()], onDue: () => { if (onBoard()) refreshBoard(); if (S.openId) renderPanelHead(); } });
  const keepAll = (sent) => { keepDrafts(sent); drawSide(); }; // (a draft changed: the second panel's box too)
  initSide({ S, onBoard, openPanel, setFlag, sendReply, keepDrafts, rowOf, redraw: (pre) => renderBoard(pre) });
  initDesk({ S, onBoard, refresh: refreshNow });
  initOrder({ look: () => ({ filter: S.filter, q: S.q }), apply: lookAt, redraw: () => renderBoard() });
  initKeys({ S, onBoard, openPanel, isOpen: (id) => foldIsOpen(S.byId.get(id)), setOpen: (id, open) => { setFold(S.byId.get(id), open); renderBoard(); }, order, reveal });
  initMessages(S);
  initFind({ S, onBoard });
  initLink({ S, onBoard, openPanel, closePanel });
  initUsageAlert();
  initPanelBits({ S, send, syncSend, loadOutbox, loadChat, updateCount, keepDrafts: keepAll });
  initPassOn({ S, loadOutbox });
  initWork({ S, openPanel });
  initPast({ S, onBoard, openPanel, shown: renderHeader });
  projectCommands(S, openProject);
  initPanelView({ S, onBoard, openPanel });
  initSince({ S, onBoard, openPanel });
  initRoom();
  initLater({ S, openPanel, sendLater: sendReply });
  initSeveral({ S, onBoard, syncSend, keepDrafts, closePanel: () => closePanel(true), loadOutbox, redraw: refreshBoard });
  initQueue({ S, onBoard, send, syncSend, keepDrafts: keepAll, setFlag, openPanel, loadOutbox, closed: () => { if (S.openId) { $('reply-text').value = S.drafts.get(S.openId) || ''; updateCount(); } } });
  initTemplates();
  initHealth();
  syncSend();
  wire();
  initPrompts();
  initQuestions({ S, openPanel });
  initOrders({ S, openPanel });
  // this device's role changed on the Devices tab, which lives in this document too
  document.addEventListener('hub-role', (e) => {
    Object.assign(S, { canSend: e.detail.canSend, canControl: e.detail.canControl });
    if (!S.canSend) { setSelecting(false); closeQueue(); }
    if (!S.canControl && $('new-dialog').open) closeDialog($('new-dialog'));
    S.sig.pout = S.sig.cout = null; // (which ones can be taken back or passed on)
    syncSend();
    drawSide();
    setRole();
    loadOutbox();
  });
  // the Usage tab read newer figures: the pointers show the same ones
  document.addEventListener('hub-usage', (e) => { S.usage = e.detail; usageAt = Date.now(); });
  // the palette lists sessions from every tab: not from a list read long ago
  document.addEventListener('hub-palette', async (e) => {
    if (onBoard() || ticking || Date.now() - readAt < 5000) return;
    try { const t = performance.now(); ingest(lastData = await request('GET', '/api/sessions'), t); readAt = Date.now(); noteNeeds(); e.detail.repaint(); } catch (x) { fault('board', x); }
  });
  // shown again by a tab click: the copy on screen is refreshed at once
  onView('board', () => { document.body.classList.toggle('panel-open', !$('panel').hidden); syncLink(); afterScreen(refreshNow); });
  // loaded ahead as a tab: it counts as loaded once its sessions are drawn (util.js viewDrawn)
  const drawn = () => { if (S.counts) viewDrawn('board'); };
  if (fromCache()) { drawn(); openLink(false); }
  tick().then(() => { drawn(); loadStuck(); });
  let chat = '0';
  try { chat = localStorage.getItem('hub-chat') || '0'; } catch (e) { noStore(e); }
  if (chat === '1') setChat(true);
})();
