// History (F12, F15, F25): what is not on the board any more or never was. It takes the board's place in the page, under
// its own title: "Finished" sessions, "Search messages" (inside what was said, not the board's own search by name) and
// the "Prompts" the hub held. Nothing is asked for before a part is opened, nor while it is closed, on another tab or in
// a hidden window. What was read stays in memory only.
import { request, friendly } from './api.js';
import { el, trouble, reconcile, segCtl, command, setText, setHidden, setClass, setAttr, setProp, snapScreen, morphScreen, onClock, screenFade, afterScreen, onSettingsClosed, onView, settingsOpen, pageScroller, ddIsOpen } from './util.js';
import { hhmm } from './limits.js';
import { modelName } from './row-bits.js';
import { noteEnded } from './ended.js';
import { goToMsg } from './messages.js';
import { many, when, dayName, marked, quietLine, progress } from './read-bits.js';
import { wanted, askedNodes, saidNodes } from './prompt-words.js';
import { dayPart } from './day.js';
import { projectPart } from './project.js';

const VIEWS = [['ended', 'Finished'], ['day', 'Day'], ['search', 'Search messages'], ['prompts', 'Prompts']];
const FRESH = 60000, ASK = 1200;
let B = null; // the board's side: { S, onBoard, openPanel }
let ROOT = null, main = null, seg = null, open = false, view = 'ended', boardY = 0;
let hist = 'ended', from = null, opener = null; // the History part shown last; where a project's page leads back to; what opened it
export const pastOpen = () => open;
const showing = (v) => open && view === v && !document.hidden && B.onBoard();
const PARTS = {};

// ---------- finished sessions ----------
const E = { days: 1, by: new Map(), busy: 0, err: '' }; // by: days -> { at, list }
function endedPart() {
  const days = segCtl('How far back', [['1', '24 hours'], ['3', '3 days'], ['7', '7 days']], () => String(E.days), (v) => { if (E.days !== Number(v)) { E.days = Number(v); E.err = ''; days._sync(); draw(); read(); } });
  const at = el('span', { class: 'muted' }), again = el('button', { class: 'btn small', type: 'button', text: 'Refresh', on: { click: () => read(true) } });
  const list = el('ul', { class: 'past-list' }), say = el('div', {}), hint = el('p', { class: 'uhow past-hint', text: 'Open one to read it. Ended sessions can be read, not answered.', hidden: true });
  const node = el('section', { class: 'past-part card', 'data-v': 'ended', 'aria-label': 'Finished sessions' },
    el('div', { class: 'past-bar' }, days, el('span', { class: 'past-at' }, at, again)), hint, say, list);
  async function read(force = false) {
    const d = E.days, have = E.by.get(d);
    if (!showing('ended') || E.busy === d || (!force && have && Date.now() - have.at < FRESH)) return;
    E.busy = d;
    E.err = '';
    draw();
    let got = null, err = '';
    // the first look goes through every history of these days, so it gets a long time limit
    try { got = await request('GET', '/api/ended?hours=' + d * 24, null, { timeoutMs: 120000 }); } catch (e) { err = friendly(e); }
    if (got) { E.by.set(d, { at: Date.now(), read: got.at || Date.now(), list: got.sessions || [] }); for (const r of got.sessions || []) noteEnded(r); }
    if (E.busy === d) E.busy = 0;
    if (E.days === d) E.err = err;
    afterScreen(draw);
  }
  function make() {
    const r = { t: el('b', {}), m: el('span', { class: 'muted' }), x: el('span', { class: 'past-x' }) };
    const b = el('button', { class: 'past-row', type: 'button' }, r.t, r.m, r.x), li = el('li', {}, b);
    b.addEventListener('click', () => B.openPanel(li.dataset.key));
    li._r = { ...r, b };
    return li;
  }
  function draw() {
    const have = E.by.get(E.days), busy = E.busy === E.days, l = have ? have.list : [];
    setText(at, have ? 'Read ' + hhmm(have.read) : '');
    setProp(again, 'disabled', busy);
    setText(again, busy && have ? 'Reading…' : 'Refresh');
    const text = E.err || (!have ? 'Reading the histories. The first time this can take a minute.' : l.length ? '' : 'No session ended in the last ' + (E.days === 1 ? '24 hours.' : E.days + ' days.'));
    if (say._t !== text) { say._t = text; say.replaceChildren(...(text ? [quietLine(text, E.err ? () => read(true) : null, E.err ? 'Could not read the ended sessions' : '')] : [])); }
    setHidden(hint, !l.length);
    const items = [];
    let day = '';
    for (const r of l) { const d = dayName(r.endedAt); if (d !== day) { day = d; items.push({ day: d }); } items.push(r); }
    reconcile(list, items, (r) => (r.day ? 'day:' + r.day : r.id), (r) => (r.day ? el('li', { class: 'past-day' }, el('h2', { class: 'sect' })) : make()), (n, r) => {
      if (r.day) return void setText(n.firstChild, r.day);
      setText(n._r.t, r.title || '(untitled)');
      setText(n._r.m, ['Ended ' + when(r.endedAt), r.accountLabel, r.project, r.model && modelName(r.model)].filter(Boolean).join(' · '));
      setText(n._r.x, r.lastText || (r.recap && r.recap.text) || '');
      setHidden(n._r.x, !n._r.x.textContent);
      setClass(n._r.b, 'on', B.S.openId === r.id);
    });
  }
  return { node, draw, show: () => read(), sync: () => days._sync() };
}

// ---------- the words inside the messages ----------
const Q = { q: '', days: 7, asked: '', askedDays: 0, got: null, err: '', timer: 0, run: 0 };
const ROLE = { user: 'You', assistant: 'Claude', peer: 'Another session' };
function searchPart() {
  const f = el('input', { type: 'text', id: 'past-q', maxlength: 100, placeholder: 'Words from a message', 'aria-label': 'Words to find in the messages', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search' });
  const days = segCtl('How far back', [['1', '1 day'], ['7', '7 days'], ['30', '30 days']], () => String(Q.days), (v) => { Q.days = Number(v); days._sync(); if (Q.asked) start(); });
  const go = el('button', { class: 'btn primary', type: 'submit', text: 'Search' });
  const form = el('form', { class: 'past-form', role: 'search', 'aria-label': 'Search inside the messages', autocomplete: 'off' }, f, go, days);
  const line = el('p', { class: 'muted', role: 'status' }), bar = progress('How much was searched'), again = el('button', { class: 'btn small', type: 'button', text: 'Search again', on: { click: () => start() } });
  const say = el('div', { class: 'past-say' }, line, again, bar), list = el('ul', { class: 'past-list hits' });
  const node = el('section', { class: 'past-part card', 'data-v': 'search', 'aria-label': 'Search messages' },
    form, el('p', { class: 'note', text: 'Looks inside what was said in every session, also those that have ended. The search on the board looks for names, folders and states.' }), say, list);
  f.addEventListener('input', () => { Q.q = f.value; });
  f.addEventListener('keydown', (e) => { if (e.key === 'Escape' && f.value) { e.preventDefault(); e.stopPropagation(); f.value = Q.q = ''; } });
  form.addEventListener('submit', (e) => { e.preventDefault(); start(); });
  function start() {
    const q = Q.q.trim(), n = [...q].length;
    if (n < 3) { Q.asked = ''; Q.got = null; Q.err = ''; stop(); draw(); setText(line, n ? 'Write at least 3 characters.' : 'Write what to look for.'); f.focus(); return; }
    stop();
    Object.assign(Q, { asked: q, askedDays: Q.days, got: null, err: '' });
    draw();
    ask();
  }
  function stop() { clearTimeout(Q.timer); Q.timer = 0; Q.run++; }
  // the same question asked again is the progress of that search
  async function ask() {
    if (!Q.asked || !showing('search')) return;
    clearTimeout(Q.timer);
    const run = ++Q.run;
    try {
      const d = await request('POST', '/api/search', { q: Q.asked, days: Q.askedDays });
      if (run !== Q.run) return;
      Q.got = d;
      Q.err = '';
    } catch (e) {
      if (run !== Q.run) return;
      Q.err = e.code === 'bad_q' ? 'Write 3 to 100 characters.' : e.code === 'search_unavailable' ? 'This hub cannot search messages.' : friendly(e);
      Q.never = e.code === 'search_unavailable';
      Q.hint = e.code === 'bad_q';
    }
    if (Q.got && Q.got.state === 'running' && !Q.err && open) Q.timer = setTimeout(ask, ASK);
    afterScreen(draw);
  }
  const makeHit = () => {
    const r = { m: el('span', { class: 'muted' }), x: el('span', { class: 'past-x' }) }, b = el('button', { class: 'past-row', type: 'button' }, r.m, r.x), li = el('li', {}, b);
    b.addEventListener('click', () => { const h = li._h; if (!h.live) noteEnded(h); B.openPanel(h.sessionId); goToMsg(h.sessionId, h.key, Q.asked); });
    li._r = r;
    return li;
  };
  const makeGroup = () => { const r = { t: el('h2', { class: 'past-t' }), m: el('span', { class: 'muted' }), l: el('ul', { class: 'past-hits' }) }, li = el('li', { class: 'past-group' }, r.t, r.m, r.l); li._r = r; return li; };
  function draw() {
    if (f.value !== Q.q) f.value = Q.q;
    const g = Q.got, run = !!g && g.state === 'running', hits = g ? g.hits || [] : [], span = Q.askedDays === 1 ? 'the last day' : 'the last ' + Q.askedDays + ' days';
    const found = hits.length ? many(hits.length, 'place') + ' in ' + many(new Set(hits.map((h) => h.sessionId)).size, 'session') : '';
    // (a search that failed says so in bold, with its reason; words too short or too long are only a hint)
    const bad = Q.err && !Q.hint ? 'Could not search the messages' : '';
    if (bad) { if (line.textContent !== bad + ' ' + Q.err) line.replaceChildren(...trouble(bad, Q.err)); } else setText(line, Q.err || (!Q.asked ? '' : !g ? 'Searching…'
      : run ? 'Searching' + (g.total ? ': ' + g.done.toLocaleString() + ' of ' + many(g.total, 'history', 'histories') : '…') + (found ? ' · ' + found + ' so far' : '')
        : g.failed ? 'This search broke off before the end. The hub\'s log says why.' + (found ? ' ' + found + ' until then.' : '')
        : g.state === 'stopped' ? 'This search was stopped before the end, for example by a newer one on another device.' + (found ? ' ' + found + ' until then.' : '')
          : hits.length ? found + ', newest first' + (g.more ? '. There are more: add a word to narrow it down.' : '.') : 'Nothing found in ' + span + '.')
        + (g && !run && g.unread ? ' ' + many(g.unread, 'history or folder', 'histories or folders') + ' could not be read and ' + (g.unread === 1 ? 'was' : 'were') + ' left out.' : ''));
    setHidden(bar, !(run || (Q.asked && !g && !Q.err)));
    bar._to(g && g.total ? Math.round(g.done / g.total * 100) : 0);
    setHidden(again, (Q.err && Q.never) || !(Q.err || (g && g.state === 'stopped')) || !Q.asked);
    const by = new Map();
    for (const h of hits) { if (!by.has(h.sessionId)) by.set(h.sessionId, []); by.get(h.sessionId).push(h); }
    reconcile(list, [...by], ([id]) => id, makeGroup, (n, [, l]) => {
      setText(n._r.t, l[0].title || '(untitled)');
      setText(n._r.m, [l[0].project, l[0].live ? 'still running' : 'has ended'].filter(Boolean).join(' · '));
      reconcile(n._r.l, l, (h) => h.key, makeHit, (li, h) => {
        li._h = h;
        setText(li._r.m, (ROLE[h.role] || 'Session') + (h.at ? ' · ' + when(h.at) : ''));
        if (li._t !== h.text + '\n' + Q.asked) { li._t = h.text + '\n' + Q.asked; li._r.x.replaceChildren(...marked(h.text, Q.asked)); }
      });
    });
  }
  return { node, draw, focus: f, start, show: () => { if (Q.asked && (!Q.got || Q.got.state === 'running')) ask(); }, hide: () => clearTimeout(Q.timer), sync: () => days._sync() };
}

// ---------- the prompts this hub held ----------
const P = { got: null, at: 0, busy: false, err: '' };
function promptsPart() {
  const at = el('span', { class: 'muted' }), again = el('button', { class: 'btn small', type: 'button', text: 'Refresh', on: { click: () => read() } });
  const since = el('p', { class: 'past-since' }), say = el('div', {}), list = el('ul', { class: 'past-list' });
  const node = el('section', { class: 'past-part card', 'data-v': 'prompts', 'aria-label': 'Prompts' }, el('div', { class: 'past-bar' }, since, el('span', { class: 'past-at' }, at, again)), say, list);
  async function read() {
    if (!showing('prompts') || P.busy) return;
    P.busy = true;
    P.err = '';
    draw();
    try { P.got = await request('GET', '/api/prompts/history'); P.at = Date.now(); } catch (e) { P.err = friendly(e); }
    P.busy = false;
    afterScreen(draw);
  }
  function make(i) {
    const s = B.S.byId.get(i.sessionId), name = i.title || 'A session that has ended';
    if (!s && i.title) noteEnded(i);
    return el('li', { class: 'past-prompt' },
      el('div', { class: 'past-h' }, el('button', { class: 'goto', type: 'button', text: name, on: { click: () => B.openPanel(i.sessionId) } }), el('span', { class: 'muted', text: wanted(i) + ' · ' + when(i.at) })),
      ...askedNodes(i), el('p', { class: 'past-a' }, ...saidNodes(i), el('span', { class: 'muted', text: i.decidedAt ? ' · ' + when(i.decidedAt) : '' })));
  }
  function draw() {
    const g = P.got, l = g ? g.items || [] : [];
    setText(at, g ? 'Read ' + hhmm(P.at) : '');
    setProp(again, 'disabled', P.busy);
    setText(since, g ? 'Since ' + when(g.since) + ', when the hub started. A restart of the hub empties this list.' : '');
    const text = P.err || (!g ? 'Reading…' : l.length ? '' : 'The hub has held no prompt since then. It holds them while Away mode is on.');
    if (say._t !== text) { say._t = text; say.replaceChildren(...(text ? [quietLine(text, P.err ? read : null, P.err ? 'Could not read the prompts' : '')] : [])); }
    reconcile(list, l, (i) => i.id, make, () => {});
  }
  return { node, draw, show: read, sync: () => {} };
}

// ---------- the page ----------
// 'glide': another button was pressed, so its pill slides there; else it is just put in its place
const lenses = (how) => { if (!open) return; if (how !== 'glide') seg.querySelector('.lens')._at = null; seg._sync(); PARTS[view].sync(); };
function place(v) {
  if (PARTS[view].hide && v !== view) PARTS[view].hide();
  view = v;
  const p = v === 'project';
  if (!p) hist = v;
  setHidden(seg, p);
  if (!p) setText(document.getElementById('past-h'), 'History');
  setText(document.getElementById('past-back'), p && from ? 'Back to History' : 'Back to the board');
  for (const [k, p] of Object.entries(PARTS)) setHidden(p.node, k !== v);
  PARTS[v].draw();
}
/** The page of a project (project.js), from the board, the palette or a report. */
export function openProject(name) { if (name) openPast('project', String(name)); }
export function openPast(v = hist, name = '') {
  if (open && v === view && !name) return;
  if (v === 'project') { from = !open ? null : view === 'project' ? from : view; if (!open) opener = document.activeElement; }
  const how = open && v !== 'project' && view !== 'project' ? 'glide' : '';
  const old = snapScreen(main, [], how ? [document.getElementById('past-h'), seg] : []), sc = pageScroller();
  if (!open) {
    boardY = sc ? sc.scrollTop : 0;
    open = true;
    main.classList.add('past-on');
    ROOT.hidden = false;
    setAttr(document.getElementById('past-btn'), 'aria-expanded', true);
  }
  if (name) PARTS.project.pick(name);
  place(v);
  if (sc) sc.scrollTop = 0;
  lenses(how);
  onClock(morphScreen(old, main), 'lens', 'kept0', 'kept1');
  screenFade(main);
  PARTS[v].show();
  const to = v === 'search' && innerWidth > 640 ? PARTS.search.focus : v === 'project' ? document.getElementById('past-back') : seg.querySelector('[aria-pressed=true]');
  if (to) to.focus({ preventScroll: true });
}
export function closePast(focus = true) {
  if (!open) return;
  const old = snapScreen(main), sc = pageScroller();
  open = false;
  if (PARTS[view].hide) PARTS[view].hide();
  main.classList.remove('past-on');
  ROOT.hidden = true;
  setAttr(document.getElementById('past-btn'), 'aria-expanded', false);
  if (sc) sc.scrollTop = boardY;
  B.shown();
  morphScreen(old, main);
  screenFade(main);
  const to = view === 'project' && opener && opener.isConnected && opener.getClientRects().length ? opener : document.getElementById('past-btn');
  opener = null;
  if (focus) to.focus({ preventScroll: true });
}
/** One step back: from a project's page to the part of History it was opened from, else to the board. */
const stepBack = () => (view === 'project' && from ? openPast(from) : closePast());
/** The board's search box offers this with what is written in it. */
export function searchMessages(q) {
  Q.q = String(q || '').trim().slice(0, 100);
  openPast('search');
  PARTS.search.draw();
  PARTS.search.start();
}
/** A session was opened or closed: its row here shows it. */
export function pastPicked() { if (open && view === 'ended') PARTS.ended.draw(); }

export function initPast(board) {
  B = board;
  main = document.getElementById('accounts').closest('main');
  Object.assign(PARTS, { ended: endedPart(), day: null, search: searchPart(), prompts: promptsPart() });
  const ctx = (v) => ({ S: B.S, showing: () => showing(v), openPanel: B.openPanel, openProject, title: (t) => { if (view === 'project') setText(document.getElementById('past-h'), t); } });
  Object.assign(PARTS, { day: dayPart(ctx('day')), project: projectPart(ctx('project')) });
  seg = segCtl('What to show', VIEWS, () => view, (v) => openPast(v));
  seg.classList.add('past-seg');
  const s = seg.querySelector('[data-v=search]'); // a phone shows the first word
  s.replaceChildren('Search', el('span', { class: 'past-w', text: ' messages' }));
  const back = el('button', { class: 'btn', id: 'past-back', type: 'button', text: 'Back to the board', on: { click: stepBack } });
  ROOT = el('section', { class: 'past', id: 'past', 'aria-labelledby': 'past-h', hidden: true }, el('div', { class: 'titlerow' }, el('h1', { id: 'past-h', text: 'History' }), seg, back), ...Object.values(PARTS).map((p) => p.node));
  main.append(ROOT);
  document.getElementById('past-btn').addEventListener('click', () => openPast());
  command({ title: 'Finished sessions', run: () => openPast('ended'), view: 'board' });
  command({ title: 'Day report', run: () => openPast('day'), view: 'board' });
  command({ title: 'Search inside messages', run: () => openPast('search'), view: 'board' });
  command({ title: 'Prompt history', run: () => openPast('prompts'), view: 'board' });
  command({ title: 'Back to the board', run: () => closePast(), when: pastOpen, view: 'board' });
  // Escape: first what lies over it (the panel, a menu, a dialog), then the page
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !open || !B.onBoard() || settingsOpen() || B.S.openId || ddIsOpen() || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    stepBack();
  });
  // the Board tab, pressed while it is the one that shows, leads back to the board
  const tab = document.querySelector('#tabs a[href="/"]');
  if (tab) tab.addEventListener('click', () => { if (open && B.onBoard() && !settingsOpen()) closePast(false); });
  const again = () => { if (open && !document.hidden && B.onBoard()) PARTS[view].show(); };
  document.addEventListener('visibilitychange', () => { if (view !== 'prompts') again(); });
  onView('board', () => { lenses(); if (view !== 'prompts') afterScreen(again); });
  onSettingsClosed(lenses);
  addEventListener('resize', () => requestAnimationFrame(lenses));
}
