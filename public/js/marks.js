import { request, friendly } from './api.js';
import { el, setText, setHidden, setAttr, setProp, clock, toast, icon } from './util.js';
import { asksYou } from './row-bits.js';

const $ = (id) => document.getElementById(id);
export const TAGS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'];
export const cap = (t) => t[0].toUpperCase() + t.slice(1);
const NONE = { pin: false, name: null, tag: null, note: null, remindAt: null, hide: null, hideAt: null };
export const marksOf = (s) => (s && s.marks) || NONE;
export const nameOf = (s) => marksOf(s).name || s.title || '(untitled)';
export const isDue = (s, now = Date.now()) => { const t = marksOf(s).remindAt; return !!t && t <= now; };
export function isHidden(s, now = Date.now()) {
  const m = marksOf(s);
  if (!m.hide || asksYou(s) || isDue(s, now)) return false;
  return m.hide === 'change' ? !((Number(s.lastActivityAt) || 0) > (m.hideAt || 0)) : m.hide > now;
}

// ---------- what the hub said last, and the changes made here that a list of sessions may not have yet ----------
let base = new Map(), all = new Map(), changed = () => {};
const pending = new Map(); // session id -> [{ fields, doneAt }]
const turn = new Map(); // session id -> its last request: they go out one after the other
export function initMarks(onChange) { changed = onChange; }
export const ownName = (id) => marksOf(all.get(id)).name;
function lay(s) {
  const list = pending.get(s.id);
  if (!list) { s.marks = base.get(s.id); return; }
  const m = Object.assign({}, NONE, base.get(s.id), ...list.map((e) => e.fields));
  s.marks = Object.keys(NONE).some((k) => k !== 'hideAt' && m[k] !== NONE[k]) ? m : null;
}
/** With every list of sessions read. asked: when it was asked for (performance.now()); a change the hub had taken by then is in it. */
export function layMarks(sessions, asked = 0) {
  base = new Map(sessions.map((s) => [s.id, s.marks]));
  all = new Map(sessions.map((s) => [s.id, s]));
  for (const [id, list] of pending) {
    const left = list.filter((e) => !e.doneAt || e.doneAt >= asked);
    if (left.length) pending.set(id, left); else pending.delete(id);
  }
  for (const s of sessions) lay(s);
}
/** Shown at once, then saved; put back with a toast when the hub refuses. */
export function changeMarks(id, fields) {
  const s = all.get(id);
  if (!s) return Promise.resolve(false);
  // (until the hub has said from when on it counts, nothing that happens in the session ends the hiding)
  const e = { fields: { ...fields, ...(fields.hide === 'change' ? { hideAt: Infinity } : {}) }, doneAt: 0 };
  const again = () => { const now = all.get(id); if (now) { lay(now); changed(id); } };
  pending.set(id, [...(pending.get(id) || []), e]);
  again();
  const go = async () => {
    try {
      const d = await request('POST', '/api/sessions/' + encodeURIComponent(id) + '/marks', fields);
      const m = (d && d.marks) || NONE;
      for (const k of Object.keys(e.fields)) e.fields[k] = m[k];
      e.doneAt = performance.now();
      const now = all.get(id);
      if (now) lay(now);
      return true;
    } catch (err) {
      const left = (pending.get(id) || []).filter((x) => x !== e);
      if (left.length) pending.set(id, left); else pending.delete(id);
      again();
      toast(friendly(err), 'error');
      return false;
    }
  };
  const p = (turn.get(id) || Promise.resolve()).then(go);
  turn.set(id, p);
  return p.finally(() => { if (turn.get(id) === p) turn.delete(id); });
}

// ---------- on a row ----------
const sr = (text = '') => el('span', { class: 'sr', text });
export function markEls() {
  return {
    tag: el('span', { class: 'tagdot', hidden: true }, sr()),
    pin: el('span', { class: 'mk', title: 'Pinned', hidden: true }, icon('pin'), sr('Pinned. ')),
    note: el('span', { class: 'mk', hidden: true }, icon('note'), sr()),
    due: el('span', { class: 'badge accent due', text: 'Reminder', hidden: true }),
  };
}
const whenLine = (m) => (m.remindAt ? 'Reminder: ' + clock(m.remindAt) : '');
export function drawTag(n, tag) {
  setHidden(n, !tag);
  if (!tag) return;
  setAttr(n, 'data-tag', tag);
  setProp(n, 'title', cap(tag) + ' tag');
  setText(n.lastChild, cap(tag) + ' tag. ');
}
export function drawMarks(r, s) {
  const m = marksOf(s), tip = [m.note, whenLine(m)].filter(Boolean).join('\n');
  setText(r.title, nameOf(s));
  setProp(r.title, 'title', m.name ? 'Original title: ' + (s.title || '(untitled)') : '');
  drawTag(r.tag, m.tag);
  setHidden(r.pin, !m.pin);
  setHidden(r.note, !tip);
  setProp(r.note, 'title', tip);
  setText(r.note.lastChild, m.note ? 'Has a note. ' : 'Has a reminder. ');
  setHidden(r.due, !isDue(s));
}

// ---------- in the panel: what the row only hints at, in full ----------
export function showMarks(s) {
  const m = marksOf(s);
  setHidden($('panel-more'), !!s && s.marks === undefined);
  const hid = s && isHidden(s) ? (m.hide === 'change' ? 'Hidden until it changes' : 'Hidden until ' + clock(m.hide)) : '';
  const line = [m.name ? 'Original title: ' + (s.title || '(untitled)') : '', m.pin ? 'Pinned' : '', m.tag ? cap(m.tag) + ' tag' : '', hid].filter(Boolean).join(' · ');
  const due = !!s && isDue(s);
  setHidden($('panel-marks'), !line && !m.note && !m.remindAt);
  setHidden($('pm-line'), !line);
  setText($('pm-text'), line);
  drawTag($('pm-dot'), m.tag);
  setText($('pm-dot').lastChild, ''); // (the line says the colour)
  setHidden($('pm-due'), !m.remindAt);
  setAttr($('pm-due'), 'data-due', due);
  setText($('pm-when'), whenLine(m));
  setText($('pm-done'), due ? 'Dismiss' : 'Remove');
  setHidden($('pm-note'), !m.note);
  setText($('pm-note'), m.note || '');
}
