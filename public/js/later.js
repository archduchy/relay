import { isoDay, el, svg, setText, setHidden, setAttr, setProp, toast, copyText, ago, ICONS } from './util.js';
import { NEED, needOf, asksYou } from './row-bits.js';
import { nameOf, marksOf } from './marks.js';
import { menu, sheet, local } from './marks-menu.js';
import { timeField } from './pick-time.js';
import { isQuiet } from './quiet.js';

const $ = (id) => document.getElementById(id);
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR, AHEAD = 7 * DAY;
let B = null; // the board's side: { S, sendLater(id, when, ok), openPanel }

// ---------- words ----------
const midnight = (ms) => new Date(ms).setHours(0, 0, 0, 0);
/** "4:30 PM", "tomorrow at 9:00 AM", "2026-12-24 9:00 AM": always with AM or PM. */
export function at12(ms, now = Date.now()) {
  const time = new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });
  const days = Math.round((midnight(ms) - midnight(now)) / DAY);
  if (!days) return time;
  return days === 1 ? 'tomorrow at ' + time : days === -1 ? 'yesterday at ' + time : isoDay(ms) + ' ' + time;
}
const short = (t, n = 60) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
function until(when) {
  if (when.at !== undefined) return 'until ' + at12(when.at);
  if (when.after === undefined) return 'until this session is idle';
  const s = B && B.S.byId.get(when.after);
  return 'until ' + (s ? '"' + short(nameOf(s)) + '"' : 'another session') + ' is done';
}
/** What one waits for; '' for a message that never waited or is no longer waiting. */
export const waitText = (it) => (it.status === 'waiting' && it.when ? 'Waits ' + until(it.when) : '');

// ---------- on the row: a small clock beside the pill ----------
export const clockEl = () => el('span', { class: 'waitmark', hidden: true }, svg('0 0 24 24', [[ICONS.clock[1]]]), el('span', { class: 'sr' }));
let waits = new Map(); // session id -> its waiting items
/** The messages as the hub has them now. True when a row has to say something else than before. */
export function noteWaits(items) {
  const sig = (m) => JSON.stringify([...m].map(([id, l]) => [id, l.map((i) => i.id)]));
  const was = sig(waits);
  waits = new Map();
  for (const i of items) if (i.status === 'waiting') waits.set(i.targetId, [...(waits.get(i.targetId) || []), i]);
  return sig(waits) !== was;
}
export function rowWait(id) {
  const l = waits.get(id) || [];
  return !l.length ? '' : l.length === 1 ? 'A reply waits ' + until(l[0].when) + '. ' : l.length + ' replies wait to be sent. ';
}
export function drawWait(n, text) {
  setHidden(n, !text);
  setProp(n, 'title', text.trim());
  setText(n.lastChild, text);
}

// one that failed while a page is open: said, since its session may be off the board already
let open = new Set();
export function noteFailed(items) {
  // (in the quiet hours only for a pinned session; the others are told after them)
  const q = isQuiet(), held = (i) => q && !(B.S.byId.get(i.targetId) && marksOf(B.S.byId.get(i.targetId)).pin), failed = items.filter((i) => i.status === 'failed' && open.has(i.id));
  for (const i of failed) if (!held(i)) toast('Not sent to "' + short(titleOf(i)) + '": ' + (i.detail || 'it could not wait any longer.') + ' The text is under "Replies for later".', 'warn');
  open = new Set([...items.filter((i) => i.status === 'waiting'), ...failed.filter(held)].map((i) => i.id));
}

// ---------- the menu beside "Send reply" ----------
function tomorrow9() { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.getTime(); }
const cut = (ms) => Math.floor(ms / MIN) * MIN;
function laterMenu() {
  const { S } = B, id = S.openId, text = $('reply-text').value.trim(), s = S.byId.get(id), btn = $('later-btn');
  const off = !text || !s, now = Date.now(), n = list().length;
  // the time that is read here is the one that is kept, also when the menu stays open for a while
  const pick = (words, ms) => ({ text: words + ' · ' + at12(ms).replace(/^tomorrow at /, /^Tomorrow/.test(words) ? '' : 'tomorrow at '), disabled: off, run: () => send(id, { at: ms }) });
  menu(btn, [
    { head: true, text: off ? 'Write a reply first' : 'Send this reply' },
    { text: 'When it is idle', disabled: off, run: () => send(id, { idle: true }) },
    { text: 'When another session is done…', disabled: off, run: () => afterSheet(id) },
    { head: true, text: 'At a time' },
    pick('In 15 minutes', cut(now + 15 * MIN)), pick('In 1 hour', cut(now + HOUR)), pick('In 3 hours', cut(now + 3 * HOUR)), pick('Tomorrow morning', tomorrow9()),
    { text: 'Another time…', disabled: off, run: () => timeSheet(id) },
    ...(n ? [{ head: true, text: 'Written before' }, { text: 'Replies for later (' + n + ')…', run: laterList }] : []),
  ], { right: true });
}
const send = (id, when) => B.sendLater(id, when, 'Waits ' + until(when) + '. Take it back in the session.');

let N = 0;
function timeSheet(id) {
  const first = local(cut(Date.now() + HOUR)), n = 'later-at-' + ++N;
  const { root, input: f } = timeField({ id: n, min: local(Date.now()), max: local(Date.now() + AHEAD) });
  const says = el('p', { class: 'note later-says', role: 'status' });
  const ms = () => (f.value ? new Date(f.value).getTime() : NaN);
  const show = () => setText(says, ms() > Date.now() ? 'Goes ' + at12(ms()) + ', when the operator is there.' : 'Pick a time that is still to come, at most 7 days ahead.');
  f.value = first;
  f.addEventListener('input', show);
  show();
  sheet({
    title: 'Send at a time', focus: f, ok: 'Wait until then', dirty: () => f.value !== first,
    body: [el('p', { class: 'note for', text: forWhom(id) }), el('label', { for: n, text: 'Date and time' }), el('div', { class: 'dt-row' }, root), says],
    save: (bad) => {
      const at = ms();
      if (!(at > Date.now())) return bad(f.value ? 'That time has passed. Pick a later one.' : 'Fill in the whole date and time.'), false;
      if (at > Date.now() + AHEAD) return bad('At most 7 days ahead.'), false;
      send(id, { at });
    },
  });
}
const forWhom = (id) => 'To: ' + nameOf(B.S.byId.get(id) || { id });

const WORD = { working: 'Working', needs_you: 'Needs you', stuck: 'Stuck', near_full: 'Near full' };
const busy = (s) => (asksYou(s) || s.flag === 'stuck' ? 1 : s.flag === 'working' ? 0 : 2);
/** The list is the one of the moment it was opened: no poll moves what is being read. */
function afterSheet(id) {
  const all = B.S.all.filter((s) => s.id !== id).sort((a, b) => busy(a) - busy(b) || nameOf(a).localeCompare(nameOf(b)));
  let to = null, alone = false;
  const q = el('input', { type: 'text', 'aria-label': 'Search sessions', placeholder: 'Search sessions', autocomplete: 'off', spellcheck: 'false', maxlength: 200 });
  const none = el('p', { class: 'note', text: 'No session matches.', hidden: true });
  const rows = all.map((s) => {
    const words = (nameOf(s) + ' ' + (s.title || '') + ' ' + (s.project || s.cwd || '') + ' ' + (s.accountLabel || '')).toLowerCase(), need = needOf(s);
    const b = el('button', { class: 'note-i', type: 'button', 'aria-pressed': 'false', on: { click: () => { alone = false; choose(s.id); } } },
      el('span', { class: 'note-h' }, el('b', { text: nameOf(s) }), el('span', { class: 'badge', text: need ? NEED[need][1] : WORD[s.flag] || 'Idle' })),
      el('span', { class: 'note-t', text: [s.accountLabel, s.project || s.cwd].filter(Boolean).join(' · ') }));
    return { id: s.id, words, b, li: el('li', {}, b) };
  });
  const choose = (v) => { to = v; for (const r of rows) setAttr(r.b, 'aria-pressed', r.id === v); };
  const shown = () => rows.filter((r) => !r.li.hidden);
  q.addEventListener('input', () => {
    const w = q.value.toLowerCase().split(/\s+/).filter(Boolean);
    for (const r of rows) setHidden(r.li, !w.every((x) => r.words.includes(x)));
    setHidden(none, shown().length > 0);
    // what is out of sight is not chosen; the only one that is left is, until there are more again
    if (to && !shown().some((r) => r.id === to) || alone && shown().length !== 1) { alone = false; choose(null); }
    if (!to && w.length && shown().length === 1) { alone = true; choose(shown()[0].id); }
  });
  sheet({
    title: 'Send when another session is done', focus: q, ok: 'Wait for it', dirty: () => !!q.value || !!to, needs: () => !!to,
    body: [el('p', { class: 'note for', text: forWhom(id) }), q, el('ul', { class: 'note-l later-pick' }, rows.map((r) => r.li)), none],
    save: (bad) => {
      if (!to) return bad('Pick the session to wait for.'), false;
      send(id, { after: to });
    },
  });
}

// ---------- all of them: the waiting ones, and why one failed (its session may have ended) ----------
const titleOf = (i) => { const s = B.S.byId.get(i.targetId); return s ? nameOf(s) : i.targetTitle || 'Session ended'; };
const list = () => (B.S.outItems || []).filter((i) => i.when && (i.status === 'waiting' || i.status === 'failed'));
export function laterList() {
  let shut = null;
  const rows = list().map((i) => {
    const live = B.S.byId.has(i.targetId);
    const go = () => { if (!live) return void copyText(String(i.text || ''), 'Reply copied'); shut(); B.openPanel(i.targetId); };
    return el('li', {}, el('button', { class: 'note-i', type: 'button', title: live ? 'Open the session' : 'Copy the text', on: { click: go } },
      el('span', { class: 'note-h' }, el('b', { text: titleOf(i) }), el('span', { class: 'badge', text: i.status === 'waiting' ? waitText(i) : 'Not sent' })),
      el('span', { class: 'note-t', text: String(i.text || '') }),
      i.status === 'failed' ? el('span', { class: 'note-t', text: [i.detail, 'Written ' + ago(i.createdAt) + '.', live ? '' : 'Press to copy the text.'].filter(Boolean).join(' ') }) : null));
  });
  const body = rows.length ? el('ul', { class: 'note-l later-l' }, rows) : el('p', { class: 'note', text: 'No reply is waiting. Write one in a session and press Later.' });
  shut = sheet({ title: 'Replies for later', body: [body] });
}

export function initLater(board) {
  B = board;
  $('later-btn').addEventListener('click', laterMenu);
}
