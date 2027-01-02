import { el, ddOpen, ddClose, ddIsOpen, showDialog, closeDialog, wireDialog, onBeside, mayLose, say, toast, clock, T, setText, copyText } from './util.js';
import { timeField } from './pick-time.js';
import { linkOf } from './link.js';
import { isQuiet, quietEnd } from './quiet.js';
import { hasStuck, stuckNow, folderMinutes, saveStuck, minOptions, minWords } from './stuck.js';
import { asksYou } from './row-bits.js';
import { TAGS, cap, marksOf, nameOf, isDue, isHidden, changeMarks } from './marks.js';
import { noStore } from './fault.js';

const $ = (id) => document.getElementById(id);
let B = null; // the board's side: { S, openPanel, onDue, extra: the panel menu's own lines (save-text.js) }
const get = (id) => B.S.byId.get(id);

// ---------- the menu ----------
/** items: as ddOpen's, each with its own `run`; o: ddOpen's own wishes. A press on the button of an open menu closes it. */
export function menu(btn, items, o = {}) {
  if (ddIsOpen(btn)) return void ddClose(true);
  const sel = items.findIndex((x) => x.selected);
  ddOpen(btn, items, (i) => items[i].run(), { ...o, select: btn, active: sel >= 0 ? sel : items.findIndex((x) => !x.head && !x.disabled) });
}
export function sessionMenu(btn, id, extra = []) {
  const s = get(id), more = [{ text: 'Copy link', run: () => copyText(linkOf(id), 'Link copied') }, ...extra];
  if (!id || !B.S.canSend) return;
  if (!s) return void menu(btn, more); // it has ended: what is left is to read
  const m = marksOf(s), asks = asksYou(s);
  menu(btn, [
    { text: m.pin ? 'Unpin' : 'Pin', run: () => changeMarks(id, { pin: !m.pin }) },
    { text: 'Rename…', run: () => rename(id) },
    { text: 'Colour tag…', run: () => tagMenu(btn, id) },
    { text: 'Note and reminder…', run: () => noteSheet(id) },
    ...(B.S.canControl && s.cwd && hasStuck() ? [{ text: 'Stuck time of its folder…', run: () => stuckSheet(s.cwd) }] : []),
    ...(isDue(s) ? [{ text: 'Dismiss reminder', run: () => changeMarks(id, { remindAt: null }) }] : []),
    ...(isHidden(s) ? [{ text: 'Show again', run: () => changeMarks(id, { hide: null }) }] : [
      { text: 'Hide until it changes', disabled: asks, run: () => changeMarks(id, { hide: 'change' }) },
      { text: 'Hide for an hour', disabled: asks, run: () => changeMarks(id, { hide: Date.now() + 3600000 }) }]),
    ...more,
  ]);
}
function tagMenu(btn, id) {
  const now = marksOf(get(id)).tag;
  menu(btn, [null, ...TAGS].map((t) => ({ text: t ? cap(t) : 'No tag', tag: t, selected: t === now, run: () => { if (t !== now) changeMarks(id, { tag: t }); } })));
}

// ---------- dialogs ----------
let N = 0;
/** A small form in the app's dialog. save(sayBad) returns false to stay open; dirty(): something typed, so closing it asks first. */
/** needs: false while there is nothing to save; it is asked after every key and press in the sheet. ok: a text, or a function that
 *  gives it, asked at the same moments. Returns the way to close it, with .look() to ask both now, .say(text, bad), .isOpen(). closed():
 *  runs once it is closed, however that came about. */
export function sheet({ title, body, ok = 'Save', save, dirty = () => false, focus, needs = null, closed = null }) {
  const id = 'sheet-' + ++N, status = el('p', { class: 'status', role: 'status', 'aria-live': 'polite' });
  const no = el('button', { class: 'btn', type: 'button', title: 'Close (Esc)', text: 'Close' }); // Keystone's dialogs: the title, and "Close" at its right
  const go = save ? el('button', { class: 'btn primary', type: 'submit' }) : null;
  const form = el('form', { novalidate: true, autocomplete: 'off' }, el('div', { class: 'sheet-top' }, el('h2', { id, text: title }), no), ...body, status, go ? el('div', { class: 'row-end' }, go) : null);
  const words = typeof ok === 'function' ? ok : () => ok;
  const look = () => { if (needs) go.disabled = !needs(); if (go) setText(go, words()); };
  if (needs) { form.addEventListener('input', look); form.addEventListener('click', look); }
  look();
  const dlg = el('dialog', { class: 'sheet', 'aria-labelledby': id }, form);
  const shut = () => closeDialog(dlg), leave = async () => { if (await mayLose(dirty)) shut(); };
  form.addEventListener('submit', (e) => { e.preventDefault(); if (!save || save((t) => say(status, t, true)) !== false) shut(); });
  form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.repeat) { e.preventDefault(); form.requestSubmit(); } });
  no.addEventListener('click', leave);
  wireDialog(dlg, leave);
  onBeside(dlg, leave);
  // closed from outside too (a tab change): it never stays in the page
  dlg.addEventListener('close', () => setTimeout(() => dlg.remove(), T.exit + 200));
  if (closed) dlg.addEventListener('close', closed);
  document.body.appendChild(dlg);
  showDialog(dlg);
  if (focus) { focus.focus(); if (focus.select && focus.type === 'text') focus.select(); }
  return Object.assign(shut, { look, say: (t, bad = false) => say(status, t, bad), isOpen: () => dlg.open });
}
const oneLine = (t) => t.replace(/\s+/g, ' ').trim();
function rename(id) {
  const s = get(id);
  if (!s) return;
  const own = marksOf(s).name, was = own || oneLine(String(s.title || '')).slice(0, 80);
  const f = el('input', { type: 'text', maxlength: 80, 'aria-label': 'Name', placeholder: s.title || '(untitled)' });
  f.value = was;
  sheet({
    title: 'Rename', focus: f, dirty: () => f.value !== was,
    body: [f, el('p', { class: 'note', text: 'Your own name for it, on these pages only. Leave it empty for the original title.' })],
    save: () => {
      const v = oneLine(f.value), name = !v || v === s.title || (!own && v === was) ? null : v;
      if (name !== own) changeMarks(id, { name });
    },
  });
}
/** The stuck time of one folder (F17), from one of its sessions. */
function stuckSheet(cwd) {
  const own = folderMinutes(cwd), all = stuckNow().minutes, n = 'stuck-' + (N + 1), sel = el('select', { id: n });
  minOptions(sel, own, 'As everywhere (' + minWords(all) + ')');
  sheet({
    title: 'Stuck time of this folder', focus: sel, dirty: () => sel.value !== String(own || ''),
    body: [el('p', { class: 'note for', text: cwd }), el('label', { for: n, text: 'Working, but silent for' }), sel,
      el('p', { class: 'note', text: 'After that a session in this folder counts as stuck, on every device. A long render or build needs more.' })],
    save: () => { const v = sel.value ? Number(sel.value) : null; if (v !== own) saveStuck(cwd, v); },
  });
}
// a time as the date field writes it: this PC's own time, to the minute
const pad = (n) => String(n).padStart(2, '0');
export const local = (ms) => { const d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const lost = new Map(); // session id -> a note the hub refused: it is in the dialog again
function noteSheet(id) {
  const s = get(id);
  if (!s) return;
  const m = marksOf(s), had = lost.get(id) || m, at0 = had.remindAt ? local(had.remindAt) : '';
  const text = el('textarea', { rows: 4, maxlength: 500, 'aria-label': 'Note' });
  const count = el('span', { class: 'count' });
  const size = () => setText(count, text.value.length + '/500');
  text.value = had.note || '';
  text.addEventListener('input', size);
  size();
  const n = 'remind-' + (N + 1);
  const { root, input: when } = timeField({ id: n, min: local(Date.now()), max: '2099-12-31T23:59' });
  when.value = at0;
  const none = el('button', { class: 'btn small', type: 'button', text: 'No reminder', on: { click: () => { when.value = ''; when.focus(); } } });
  sheet({
    title: 'Note and reminder', focus: text, dirty: () => text.value !== (had.note || '') || when.value !== at0,
    body: [el('p', { class: 'note for', text: nameOf(s) }), text, count, el('label', { for: n, text: 'Remind me (optional)' }), el('div', { class: 'dt-row' }, root, none)],
    save: (bad) => {
      if (when.validity.badInput) return bad('Fill in the whole date and time, or press No reminder.'), false;
      const remindAt = when.value === at0 ? had.remindAt : when.value ? new Date(when.value).getTime() : null;
      if (when.value !== at0 && remindAt !== null && !(remindAt > Date.now())) return bad('That time has passed. Pick a later one.'), false;
      const note = text.value.replace(/\r\n?/g, '\n').trim() || null, out = {};
      if (note !== m.note) out.note = note;
      if (remindAt !== m.remindAt) out.remindAt = remindAt;
      lost.delete(id);
      if (Object.keys(out).length) changeMarks(id, out).then((ok) => { if (!ok) lost.set(id, { note, remindAt }); });
    },
  });
}

// ---------- reminders that come due while a page is open (whichever tab shows; a hidden window tells it once it is back) ----------
const TOLD = 'hub-reminded'; // sessionStorage: { <session id>: <the time told> }, so a reload does not tell it again
let timer = 0;
export function checkDue() {
  clearTimeout(timer);
  if (document.hidden) return;
  const now = Date.now(), quiet = isQuiet(now), keep = {}, news = [];
  let told = {}, next = quiet ? quietEnd(now) : Infinity;
  try { told = JSON.parse(sessionStorage.getItem(TOLD) || '{}') || {}; } catch (e) { noStore(e); told = {}; }
  for (const s of B.S.all) {
    const t = marksOf(s).remindAt;
    if (!t) continue;
    if (t > now) { next = Math.min(next, t); continue; }
    if (told[s.id] !== t) { if (quiet && !marksOf(s).pin) continue; news.push(s); } // (told when the quiet hours are over)
    keep[s.id] = t;
  }
  try { sessionStorage.setItem(TOLD, JSON.stringify(keep)); } catch (e) { noStore(e); }
  for (const s of news.slice(0, 3)) { const n = oneLine(marksOf(s).note || ''); toast('Reminder: ' + nameOf(s) + (n ? ': ' + (n.length > 120 ? n.slice(0, 120) + '…' : n) : ''), 'warn', { text: 'Show', run: notesList }); }
  if (news.length > 3) toast('And ' + (news.length - 3) + ' more reminders are due.', 'warn', { text: 'Show', run: notesList });
  if (next < Infinity) timer = setTimeout(checkDue, Math.min(next - now + 20, 2 ** 31 - 1));
  if (news.length) B.onDue();
}

// ---------- the list of all of them ----------
const noted = () => B.S.all.filter((s) => marksOf(s).note || marksOf(s).remindAt);
export const notesCount = () => noted().length;
export function notesList() {
  const has = noted()
    .sort((a, b) => (marksOf(a).remindAt || Infinity) - (marksOf(b).remindAt || Infinity) || nameOf(a).localeCompare(nameOf(b)));
  let shut = null;
  const rows = has.map((s) => {
    const m = marksOf(s);
    return el('li', {}, el('button', { class: 'note-i', type: 'button', on: { click: () => { shut(); B.openPanel(s.id); } } },
      el('span', { class: 'note-h' }, el('b', { text: nameOf(s) }), m.remindAt ? el('span', { class: 'badge' + (isDue(s) ? ' accent' : ''), text: (isDue(s) ? 'Reminder: ' : '') + clock(m.remindAt) }) : null),
      m.note ? el('span', { class: 'note-t', text: m.note }) : null));
  });
  const list = has.length ? el('ul', { class: 'note-l' }, rows) : el('p', { class: 'note', text: 'No running session has a note or a reminder. Add one from the ⋯ menu of a session.' });
  shut = sheet({ title: 'Notes and reminders', body: [list] });
}

export function initMenu(board) {
  B = board;
  $('panel-more').addEventListener('click', (e) => sessionMenu(e.currentTarget, B.S.openId, B.extra()));
  $('pm-done').addEventListener('click', () => { if (B.S.openId) changeMarks(B.S.openId, { remindAt: null }); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkDue(); });
}
