import { request, friendly, ApiError } from './api.js';
import { rights } from './role.js';
import { el, setText, toast, icon } from './util.js';
import { sentWords } from './out-words.js';
import { nameOf } from './marks.js';
import { sheet } from './marks-menu.js';
import { sessionPicker } from './pick-session.js';
import { until } from './later.js';
import { MOST, why } from './several.js';
import { taken, putAside, takenAside } from './panel-bits.js';
import { folderKey } from './order.js';

const LONGEST = 4000; // config textChars
let B = null; // the board's side: { S, loadOutbox }

const short = (t, n = 60) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
const called = (name) => '"' + short(name) + '"';
const title = (id, else_ = 'the first session') => { const s = B.S.byId.get(id); return s ? nameOf(s) : else_; };
const lately = (list) => [...list].sort((a, b) => (Number(b.lastActivityAt) || 0) - (Number(a.lastActivityAt) || 0) || nameOf(a).localeCompare(nameOf(b)));
const textBox = (text) => el('div', { class: 'pass-text', tabindex: '0', role: 'group', 'aria-label': 'The text that is sent', text });
const MASKED = '[redacted]'; // what the hub puts in place of a secret (redact.js)
const maskNote = (text) => (text.includes(MASKED) ? el('p', { class: 'note', text: 'A secret in it is hidden here. It goes out as "' + MASKED + '".' }) : null);

// ---------- to another session ----------
const open = (i) => i.status === 'queued' || i.status === 'waiting';
/** The button on a reply in the panel's list. Null for what is not a reply, and on a device that may only look. */
export function passOnBtn(it) {
  if (it.type !== 'reply' || !rights().canSend) return null;
  return el('button', { class: 'btn small pass-on', type: 'button', title: open(it) ? 'It is taken back from the first session before it goes out.' : null, on: { click: () => moveSheet({ from: it.targetId, name: title(it.targetId, it.targetTitle || undefined), text: String(it.text || ''), item: it }) } }, icon('right'), el('span', { text: 'Send to another session…' }));
}
/** A message that stands in a history. */
export function passOn({ from, name, text }) {
  if (!rights().canSend) return;
  const n = text.trim().length;
  if (n > LONGEST) return void toast('That message has ' + n.toLocaleString() + ' characters, and a reply can have ' + LONGEST.toLocaleString() + '. Copy the part you need.', 'warn');
  moveSheet({ from, name: title(from, name || undefined), text: text.trim(), item: null });
}

function moveSheet({ from, name, text, item }) {
  const { S } = B, now = () => (S.outItems || []).find((i) => i.id === item.id) || item;
  // back: it still has to be taken back at its first session. was: how it stood there then, for what it waited for
  let busy = false, back = !!item && open(now()), was = null, undo = null, shut = null;
  const says = el('p', { class: 'note' }), goes = el('p', { class: 'note for', role: 'status' }), textNode = textBox(text);
  const pick = sessionPicker({ groups: [{ title: '', list: lately(S.all.filter((s) => s.id !== from)) }], changed: () => aim() });
  const aim = () => { const [to] = pick.chosen(); setText(goes, 'To: ' + (to ? title(to) : 'pick a session')); };
  const waitsFor = (it, to) => {
    const w = it.status === 'waiting' ? it.when : null;
    if (!w) return null;
    if (w.at !== undefined) return w.at > Date.now() + 1000 ? { at: w.at } : null;
    if (w.after === undefined || w.after === to) return { idle: true };
    return S.byId.has(w.after) ? { after: w.after } : null; // (that one has ended: nothing to wait for any more)
  };
  const fate = () => {
    if (!item) return 'It stays in the history of ' + called(name) + '.';
    const it = now(), w = waitsFor(it, null);
    if (back) return called(name) + ' does not have it yet: it is taken back there first.' + (w ? ' Then it waits ' + until(w, 'the new session') + '.' : '');
    if (it.status === 'held') return 'It is held back at ' + called(name) + ' and can still arrive there.';
    return it.status === 'failed' ? 'It was not delivered to ' + called(name) + '.' : has();
  };
  const has = () => called(name) + ' already has it, and it stays there.';
  const tell = (t, bad) => { if (shut.isOpen()) shut.say(t, bad); else toast(t, bad ? 'error' : 'ok'); };
  aim();
  setText(says, fate());

  async function takeBack() {
    was = now();
    try {
      const d = await request('POST', '/api/outbox/' + encodeURIComponent(item.id) + '/cancel', null, { landed: (x) => takenAside(from, (x && x.text) || text) });
      taken.add(item.id);
      if (d && d.text) text = d.text;
      setText(textNode, text);
      // until it has gone to the other one it is in the reply box it came from, so closing or a lock loses nothing
      undo = putAside(from, text);
      setText(says, 'Taken back from ' + called(name) + '.');
      back = false;
      return true;
    } catch (e) {
      if (e.code !== 'already_picked' && e.code !== 'unknown_item') throw e;
      back = false;
      was = null;
      setText(says, e.code === 'already_picked' ? has() : 'It is no longer waiting for ' + called(name) + ': taken back elsewhere, or already gone out.');
      tell(e.code === 'already_picked' ? 'Too late to take it back: ' + has() + ' Press Send to send it to the other one too.' : 'It could not be taken back. Press Send to send it to the other one all the same.', true);
      return false;
    }
  }
  async function send(to) {
    if (!S.byId.has(to)) return tell('That session is no longer running. Pick another one.', true);
    // without an operator the second half would fail: then the first half is left alone too
    if (back && !waitsFor(now(), to) && S.operator && !S.operator.attached) return tell(friendly(new ApiError(503, 'no_operator')), true);
    busy = true;
    shut.look();
    shut.say('Sending…');
    try {
      if (back && !(await takeBack())) return;
      const w = was && waitsFor(was, to);
      await request('POST', '/api/sessions/' + encodeURIComponent(to) + '/reply', w ? { text, when: w } : { text }, { landed: () => { if (undo) undo.landed(); } });
      const moved = !!undo;
      if (undo) undo();
      undo = null;
      toast((moved ? 'Taken back from ' + called(name) + '. ' : '') + (w ? called(title(to)) + ' gets it later: it waits ' + until(w, 'that session') + '.' : sentWords(S.operator, called(title(to)))), 'ok');
      shut();
    } catch (e) {
      tell(friendly(e) + (undo ? ' It is taken back from ' + called(name) + ' and not sent; the text is in its reply box.' : ''), true);
    } finally {
      busy = false;
      shut.look();
      B.loadOutbox();
    }
  }
  shut = sheet({
    title: 'Send to another session', ok: 'Send', focus: pick.field, needs: () => !busy && pick.chosen().length > 0,
    body: [textNode, says, maskNote(text), ...pick.nodes, goes],
    save: () => { const [to] = pick.chosen(); if (to && !busy) send(to); return false; },
    closed: () => { if (undo && !busy) toast('Taken back from ' + called(name) + ' and not sent. The text is in its reply box.', 'warn'); },
  });
}

// ---------- an answer to several ----------
const oneLine = (t) => t.replace(/\s+/g, ' ').trim();
export function tellText(q, said) {
  const head = 'I answered a question from another session' + (q.project ? ' (' + short(oneLine(q.project), 80) + ')' : '') + ': "' + short(oneLine(q.text), 200) + '"\nMy answer: ';
  return head + short(said.trim(), LONGEST - head.length);
}
/** Every reason once, with the names of all it is true for. */
function notSent(bad, names) {
  const by = new Map();
  for (const r of bad) { const t = why(r.error); by.set(t, [...(by.get(t) || []), called(names.get(r.sessionId) || 'a session')]); }
  return [...by].map(([t, who]) => 'Not sent to ' + who.join(', ') + ': ' + t).join(' ');
}
const lastPart = (p) => String(p || '').split(/[\\/]+/).filter(Boolean).pop() || '';
/** The sessions of the asking session's own folder first. It may have ended: then the project's name has to do. */
function byNearness(q) {
  const { S } = B, asker = S.byId.get(q.session), rest = lately(S.all.filter((s) => s.id !== q.session)), p = String(q.project || '').trim().toLowerCase();
  const near = asker ? (s) => folderKey(s) === folderKey(asker) : (s) => !!p && [s.project, lastPart(s.cwd)].some((x) => String(x || '').toLowerCase() === p);
  const same = rest.filter(near), far = rest.filter((s) => !near(s));
  return [{ title: same.length ? 'In the same folder' : '', list: same }, { title: same.length ? 'Other folders' : '', list: far }];
}
export function tellSheet(q, said) {
  if (!rights().canSend) return;
  const text = tellText(q, said), names = new Map(B.S.all.map((s) => [s.id, nameOf(s)]));
  let busy = false, shut = null;
  const goes = el('p', { class: 'note for', role: 'status' });
  const pick = sessionPicker({ groups: byNearness(q), many: MOST, changed: (full) => { if (full) shut.say(MOST + ' sessions at a time is the most.', true); else if (shut) shut.say(''); aim(); } });
  const aim = () => setText(goes, 'To: ' + (pick.chosen().map((id) => names.get(id)).join(', ') || 'nobody yet'));
  const count = (n) => (n === 1 ? '1 session' : n + ' sessions');
  aim();
  async function send(ids) {
    busy = true;
    shut.look();
    shut.say('Sending…');
    const tell = (t) => { if (shut.isOpen()) shut.say(t, true); else toast(t, 'error'); };
    try {
      const res = ((await request('POST', '/api/replies', { ids, text })) || {}).results || [], bad = res.filter((r) => r.error);
      if (!bad.length) { toast(sentWords(B.S.operator, count(res.length)), 'ok'); return shut(); }
      // the ones it went to are done with; the others stay picked, so one more press tries only them
      pick.take(bad.map((r) => r.sessionId));
      tell((res.length > bad.length ? sentWords(B.S.operator, res.length - bad.length + ' of ' + res.length) + ' ' : '') + notSent(bad, names));
    } catch (e) {
      tell(friendly(e));
    } finally {
      busy = false;
      shut.look();
      B.loadOutbox();
    }
  }
  shut = sheet({
    title: 'Tell other sessions', focus: pick.field, needs: () => !busy && pick.chosen().length > 0,
    ok: () => (pick.chosen().length ? 'Send to ' + count(pick.chosen().length) : 'Send'),
    body: [textBox(text), maskNote(text), ...pick.nodes, goes],
    save: () => { const ids = pick.chosen(); if (ids.length && !busy) send(ids); return false; },
  });
}

export function initPassOn(board) { B = board; }
