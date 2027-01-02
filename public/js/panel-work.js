// What a session does, in the panel (docs/features-build.md batch 5): where a limit or an error stopped it (G4), the
// sessions it gets in the way of (G11 same file, G13 doubled, G12 one Studio or Blender), and one quiet line with its
// agents (G2) and the files it changed (G8) as fold-outs; under the messages its context's history (G5) and the Studio or
// Blender it used (G12). A part with nothing to say is not there. An older hub knows none of it: then the panel looks as it did.
import { request } from './api.js';
import { el, trouble, reconcile, setText, setHidden, setAttr, setProp, foldOpen, foldClose, clearClosing, fmtK, toMs, clock, setMark, foldText } from './util.js';
import { APP, linksOf, modelName, stopOf, toolsOf } from './row-bits.js';
import { nameOf } from './marks.js';
import { at12 } from './later.js';
import { fitPanel, roomWords, twoPart } from './panel-room.js';

const $ = (id) => document.getElementById(id);
const AGAIN = 8000; // what changes with every step of a session is read again at most this often
let B = null; // the board's side: { S, openPanel }
const W = { id: null, sig: '', at: 0, data: null, none: false, open: null, done: false, file: null, texts: null };
const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const many = (n, one, more = one + 's') => n + ' ' + (n === 1 ? one : more);
/** "under a minute", "4 min", "2 h", "3 days": how long nothing came. */
function since(t, now = Date.now()) {
  const m = Math.floor(Math.max(0, now - (toMs(t) || now)) / 60000);
  return m < 1 ? 'under a minute' : m < 60 ? m + ' min' : m < 48 * 60 ? Math.floor(m / 60) + ' h' : Math.floor(m / 1440) + ' days';
}

// ---------- one read for every part, the steps too (panel-bits.js) ----------
const flying = new Map();
export function readDetail(id) {
  if (!flying.has(id)) flying.set(id, request('GET', '/api/sessions/' + encodeURIComponent(id) + '/detail').finally(() => flying.delete(id)));
  return flying.get(id);
}

// ---------- stopped by a limit or an error ----------
/** The limit that holds it and when that resets, if the usage figures know: { label, at } or null. */
export function resetOf(s, usage) {
  if (stopOf(s) !== 'limit') return null;
  const a = list(usage && usage.accounts).find((x) => x.id === s.account), m = String(s.model || '').toLowerCase();
  const own = (w) => { const f = ['opus', 'sonnet', 'haiku', 'fable'].find((n) => String(w.label || '').toLowerCase().includes(n)); return !f || m.includes(f); };
  // it goes on only when the last of the full ones has reset
  const full = list(a && a.windows).filter((w) => Number(w.percentUsed) >= 95 && own(w) && toMs(w.resetsAt) > Date.now()).sort((x, y) => toMs(y.resetsAt) - toMs(x.resetsAt))[0];
  return full ? { label: String(full.label || 'usage').replace('Weekly · all models', 'weekly').replace(/^Weekly · /, 'weekly '), at: toMs(full.resetsAt) } : null;
}
export function stopLines(s, usage) {
  const kind = stopOf(s), r = resetOf(s, usage), t = toMs(s.stopped.at);
  const first = (kind === 'limit' ? 'A usage limit stopped it' : 'An error stopped it') + (t ? ' ' + since(t) + ' ago.' : '.');
  if (kind === 'error') return [first, 'It does not go on by itself: write to it to try again.'];
  return r ? [first, 'The ' + r.label + ' limit resets ' + (/ at /.test(at12(r.at)) ? '' : 'at ') + at12(r.at) + '.', 'It does not go on by itself: write to it after that.']
    : [first, 'It does not go on by itself: write to it once the limit has reset.'];
}
/** The row's own words for it: the time, when it is known. */
export function stopNote(s, usage) {
  const r = resetOf(s, usage);
  return r ? 'Limit resets ' + (/ at /.test(at12(r.at)) ? '' : 'at ') + at12(r.at) : '';
}
function showStopped(s) {
  const n = $('panel-stopped'), kind = stopOf(s), was = !n.hidden;
  setHidden(n, !kind);
  if (!kind) return;
  setText(n.children[0], kind === 'limit' ? 'Stopped by a limit' : 'Stopped by an error');
  setText($('panel-stopped-line'), stopLines(s, B.S.usage).join(' '));
  const said = String(s.stopped.text || '');
  setHidden($('panel-stopped-text'), !said);
  setText($('panel-stopped-text'), said);
  if ($('panel-stopped-text')._for !== s.id) { $('panel-stopped-text')._for = s.id; setAttr($('panel-stopped-text'), 'aria-expanded', false); }
  if (!was) foldOpen('stopped', n);
}

// ---------- sessions that get in each other's way ----------
const LINK = {
  clash: (l) => ['Same file as', l.files.slice(0, 3).join('\n') + (l.files.length > 3 ? '\nand ' + (l.files.length - 3) + ' more' : '') + '\nBoth changed it within the last hour.'],
  shared: (l) => ['Same ' + APP[l.tool.kind][0] + ' as', (l.tool.name ? '"' + l.tool.name + '". ' : '') + 'Both used it within the last hour.'],
  double: () => ['Perhaps the same task as', 'Same title and folder, or the same handoff file. If one took over from the other, the older one can be closed.'],
};
function showLinks(s) {
  const links = linksOf(s, (id) => B.S.byId.has(id)), ul = $('panel-links');
  setHidden(ul, !links.length);
  reconcile(ul, links, (l) => l.kind + ':' + l.id + ':' + (l.tool ? l.tool.kind + l.tool.id : ''), () => {
    const go = el('button', { class: 'goto', type: 'button' });
    const li = el('li', {}, el('span', { class: 'lk' }), go, el('p', {}));
    go.addEventListener('click', () => { if (B.S.byId.has(li._id)) B.openPanel(li._id); });
    return li;
  }, (li, l) => {
    const [head, text] = LINK[l.kind](l), name = nameOf(B.S.byId.get(l.id));
    li._id = l.id;
    setAttr(li, 'data-k', l.kind);
    setText(li.children[0], head);
    setText(li.children[1], name);
    setProp(li.children[1], 'title', 'Go to: ' + name);
    setText(li.children[2], text);
  });
}

// ---------- the quiet line ----------
export function contextLine(c) {
  if (!c || typeof c !== 'object') return '';
  const times = Array.isArray(c.compactions) ? c.compactions : [], out = [];
  if (times.length) out.push('compacted ' + (times.length === 1 ? 'once' : times.length + ' times'));
  if (c.perTurn > 0) out.push(fmtK(c.perTurn) + ' a turn');
  if (c.perTurn > 0 && Number.isFinite(c.turnsLeft)) out.push(c.turnsLeft > 0 ? 'about ' + many(c.turnsLeft, 'turn') + ' to the line' : 'at the line');
  const t = out.join(', ');
  return t && t[0].toUpperCase() + t.slice(1);
}
const whenTip = (c) => (c && Array.isArray(c.compactions) && c.compactions.length ? 'Compacted: ' + c.compactions.slice(-6).map((t) => clock(t)).join(', ') : '');
const toolLine = (s) => {
  const l = toolsOf(s).filter((t, i, all) => all.findIndex((x) => x.kind === t.kind) === i);
  return l.length ? 'Last used: ' + l.map((t) => APP[t.kind][0] + (t.name ? ' "' + t.name + '"' : '') + ', ' + since(t.lastAt) + ' ago').join(' · ') : '';
};
const agentsOf = () => { const l = list(W.data && W.data.agents); return { run: l.filter((a) => a.running), done: l.filter((a) => !a.running) }; };
const filesOf = () => list(W.data && W.data.files).filter((f) => typeof f.key === 'string');

function draw(s) {
  const { run, done } = agentsOf(), files = filesOf(), c = W.data && W.data.context;
  const ctx = contextLine(c), tools = toolLine(s);
  if (W.open === 'agents' && !run.length && !done.length || W.open === 'files' && !files.length) shut();
  const head = (key, on, text, rest = '') => {
    const b = $(key + '-toggle');
    setHidden(b, !on);
    twoPart(b, W.open === key, text, rest);
    setAttr(b, 'aria-expanded', W.open === key);
  };
  head('agents', run.length + done.length, 'Agents · ' + (run.length || done.length), run.length ? ' running' : ' finished');
  head('files', files.length, 'Files · ' + files.length);
  setHidden($('work-context'), !ctx);
  setText($('work-context'), ctx);
  setProp($('work-context'), 'title', whenTip(c));
  setHidden($('work-tools'), !tools);
  setText($('work-tools'), tools);
  setHidden($('work-notes'), !ctx && !tools);
  setHidden($('panel-work'), !run.length && !done.length && !files.length);
  if (W.open === 'agents') drawAgents(run, done);
  if (W.open === 'files') drawFiles(files);
  roomWords();
}

// ---------- agents: the running ones, the finished ones folded away ----------
function drawAgents(run, done) {
  const seen = new Map(), key = (a) => { const k = [a.startedAt, a.type, a.description].join('|'), n = (seen.get(k) || 0) + 1; seen.set(k, n); return k + '|' + n; };
  const rows = [...run.map((a) => ({ k: key(a), a })), ...(run.length && done.length ? [{ k: 'done', n: done.length }] : []), ...(W.done || !run.length ? done.map((a) => ({ k: key(a), a })) : [])];
  reconcile($('work-agents'), rows, (r) => (r.a ? 'a:' + r.k : 'done'), (r) => {
    if (!r.a) {
      const b = el('button', { class: 'fold-toggle', type: 'button' });
      b.addEventListener('click', () => { W.done = !W.done; const x = agentsOf(); drawAgents(x.run, x.done); });
      return el('li', { class: 'work-fold' }, b);
    }
    return el('li', {}, el('span', { class: 'ico', 'aria-hidden': 'true' }), el('span', { class: 'sr' }), el('span', { class: 'st' }, el('span', { class: 'job' }), el('span', { class: 'meta' })));
  }, (li, r) => {
    if (!r.a) {
      foldText(li.firstChild, W.done, r.n + ' finished');
      setAttr(li.firstChild, 'aria-expanded', W.done);
      return;
    }
    const { a } = r, job = a.description || a.type || 'Agent';
    setAttr(li, 'data-status', a.running ? 'in_progress' : 'completed');
    setMark(li.children[0], a.running ? '●' : 'check');
    setText(li.children[1], a.running ? 'Running: ' : 'Finished: ');
    setText(li.children[2].children[0], job);
    setProp(li, 'title', job);
    setText(li.children[2].children[1], [a.description && a.type, modelName(a.model), a.tokens > 0 ? fmtK(a.tokens) + ' tokens' : '',
      a.lastAt ? (a.running ? 'quiet for ' + since(a.lastAt) : since(a.lastAt) + ' ago') : ''].filter(Boolean).join(' · '));
  });
}

// ---------- files it changed, each with what stood there before and after ----------
function drawFiles(files) {
  setText($('work-files-note'), (files.length >= 100 ? 'The 100 newest. ' : '') + 'Changes made by shell commands are not seen here.');
  reconcile($('work-files-list'), files, (f) => f.key, () => {
    const b = el('button', { class: 'work-file', type: 'button', 'aria-expanded': 'false' }, el('span', { class: 'job' }), el('span', { class: 'meta' }));
    const li = el('li', {}, b, el('div', { class: 'edits', hidden: true }));
    b.addEventListener('click', () => openFile(li.dataset.key));
    return li;
  }, (li, f) => {
    const [b, box] = li.children, on = W.file === f.key;
    setText(b.children[0], f.file || f.key);
    setProp(b, 'title', f.file || f.key);
    setText(b.children[1], many(Math.max(0, Number(f.edits) || 0), 'edit') + (f.lastAt ? ' · ' + since(f.lastAt) + ' ago' : ''));
    setAttr(b, 'aria-expanded', on);
    if (!on) { if (!box.hidden && !box.classList.contains('m-closing')) { box.hidden = true; box.replaceChildren(); } return; }
    const sig = f.key + '|' + f.edits + '|' + f.lastAt;
    if (W.texts !== sig) { W.texts = sig; readEdits(W.id, f, sig, box); }
  });
}
function openFile(key) {
  const box = () => [...$('work-files-list').children].find((n) => n.dataset.key === key).children[1];
  if (W.file === key) {
    const n = box();
    W.file = W.texts = null;
    foldClose('edits', n, () => { if (W.file !== key) { n.hidden = true; n.replaceChildren(); } });
  } else {
    W.file = key;
    W.texts = null;
    const n = box();
    clearClosing('edits', n);
    n.replaceChildren(el('p', { class: 'note', text: 'Reading the changes…' }));
    n.hidden = false;
  }
  drawFiles(filesOf());
}
const side = (word, text, cls) => (text ? el('div', { class: 'side ' + cls }, el('span', { class: 'side-h', text: word }), el('pre', { text })) : null);
async function readEdits(id, f, sig, box) {
  const mine = () => W.id === id && W.texts === sig && box.isConnected;
  try {
    const d = await request('GET', '/api/sessions/' + encodeURIComponent(id) + '/edits?key=' + encodeURIComponent(f.key));
    if (!mine()) return;
    const edits = list(d && d.edits).slice().reverse(), fresh = !!box.querySelector(':scope > .note:only-child'), top = box.closest('.work-list').scrollTop;
    const parts = d && d.hidden ? [el('p', { class: 'note', text: 'This file holds secrets: the hub says that it was changed, not what is in it.' })] : [
      ...(edits.length < f.edits ? [el('p', { class: 'note', text: edits.length ? 'The ' + edits.length + ' newest of ' + f.edits + ' edits; older texts are not kept.' : 'The texts of these edits are not kept any more.' })] : []),
      ...edits.map((e) => el('div', { class: 'edit' }, el('time', { text: e.at ? clock(e.at) : '' }),
        side('Before', String(e.before || ''), 'was'), side(e.before ? 'After' : 'Written', String(e.after || ''), 'now'), e.after ? null : el('p', { class: 'note', text: 'Taken out.' })))];
    box.replaceChildren(...parts);
    box.closest('.work-list').scrollTop = top;
    if (fresh) foldOpen('edits', box);
  } catch (e) {
    if (!mine()) return;
    W.texts = null; // asked again with the next poll
    if (box.querySelector(':scope > .note:only-child')) box.replaceChildren(el('p', { class: 'note' }, ...(e.status === 404 ? ['The hub does not have these changes any more.'] : trouble('Could not read the changes', 'Trying again…'))));
    if (e.status === 404) W.texts = sig;
  }
}

// ---------- open and shut: one of the two at a time ----------
const LISTS = { agents: 'work-agents', files: 'work-files' };
function shut() { for (const id of Object.values(LISTS)) $(id).hidden = true; W.open = W.file = W.texts = null; }
function toggle(key) {
  const n = $(LISTS[key]), s = B.S.byId.get(W.id);
  if (!W.data) return;
  if (W.open === key) {
    W.open = null;
    if (s) draw(s);
    foldClose('work', n, () => { if (W.open !== key) { n.hidden = true; W.file = W.texts = null; fitPanel(); } });
    return;
  }
  if (W.open) shut();
  clearClosing('work', n);
  W.open = key;
  W.done = false;
  n.hidden = false;
  n.scrollTop = 0;
  if (s) draw(s);
  fitPanel();
  foldOpen('work', n);
}

// ---------- with every poll ----------
/** again: the panel was opened. */
export function showWork(s, again = false) {
  const id = s ? s.id : null, now = Date.now();
  if (id !== W.id) { shut(); Object.assign(W, { id, sig: '', at: 0, data: null, none: false }); }
  if (again) W.at = 0;
  showStopped(s);
  showLinks(s);
  if (!s) { setHidden($('work-notes'), true); return void setHidden($('panel-work'), !W.data || !W.open); }
  draw(s);
  const sig = JSON.stringify([s.plan, s.lastActivityAt, s.subagents, s.flag]), wait = now - W.at < AGAIN;
  if (again || (!wait && !W.none && (sig !== W.sig || agentsOf().run.length))) { W.sig = sig; W.at = now; read(id); }
}
async function read(id) {
  try {
    const d = await readDetail(id);
    if (W.id !== id) return;
    const first = !W.data;
    W.data = d && typeof d === 'object' ? d : null;
    W.none = false;
    const s = B.S.byId.get(id);
    if (s) draw(s);
    if (first && W.data) fitPanel(); // its chips are there now
  } catch (e) {
    if (W.id !== id) return;
    // a hub without this route says 404: not asked again until the session is opened again; anything else with a later poll
    if (e.status === 404) W.none = true; else W.sig = '';
  }
}

export function initWork(board) {
  B = board;
  // its last words: one line, all of them after a press
  $('panel-stopped-text').addEventListener('click', (e) => { if (!String(getSelection())) setAttr(e.currentTarget, 'aria-expanded', e.currentTarget.getAttribute('aria-expanded') !== 'true'); });
  for (const key of Object.keys(LISTS)) $(key + '-toggle').addEventListener('click', () => toggle(key));
}
