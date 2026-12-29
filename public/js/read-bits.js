// Small parts that the History page (past.js), the reader of the panel (panel-view.js) and the summary after an absence
// (since.js) share. Text of a session only ever becomes a text node here.
import { el, trouble, setText, setAttr, toMs, isoDay } from './util.js';
import { hhmm, daysTo } from './limits.js';
import { formatted } from './format.js';

export const many = (n, one, more = one + 's') => n.toLocaleString() + ' ' + (n === 1 ? one : more);
export function when(t) {
  const ms = toMs(t);
  if (!ms) return '';
  const d = daysTo(ms), at = hhmm(ms);
  return d === 0 ? at : d === -1 ? 'yesterday ' + at : isoDay(ms) + ' ' + at;
}
/** "Today", "Yesterday", "2026-12-20": the heading over a day's lines. */
export function dayName(t) { const ms = toMs(t); if (!ms) return ''; const d = daysTo(ms); return d === 0 ? 'Today' : d === -1 ? 'Yesterday' : isoDay(ms); }

/** The text with every place of `q` in a <mark>: a list for el(). */
export function marked(text, q) {
  const t = String(text || ''), low = t.toLowerCase(), k = String(q || '').toLowerCase().replace(/\s+/g, ' ').trim(), out = [];
  if (!k || low.length !== t.length) return [t];
  let from = 0;
  for (let p = low.indexOf(k); p >= 0; p = low.indexOf(k, from)) {
    if (p > from) out.push(t.slice(from, p));
    out.push(el('mark', { text: t.slice(p, p + k.length) }));
    from = p + k.length;
  }
  if (from < t.length) out.push(t.slice(from));
  return out;
}

/** A text that may be long: some lines of it, and a button for the rest. plain: without formatting. */
export function longText(text, plain = false) {
  const t = String(text || ''), long = t.length > 420 || t.split('\n').length > 6;
  const body = plain ? el('p', { class: 'msg-t', text: t }) : formatted(t);
  if (!long) return [body];
  body.classList.add('rd-cut');
  const b = el('button', { class: 'msg-more', type: 'button', 'aria-expanded': 'false', text: 'Show all' });
  b.addEventListener('click', () => {
    const whole = body.classList.toggle('rd-cut');
    setText(b, whole ? 'Show all' : 'Show less');
    setAttr(b, 'aria-expanded', !whole);
  });
  return [body, b];
}
/** One quiet line for "loading", "nothing" and "failed"; again: a button that tries once more; what: what could not be
    read, bold above its reason. */
export const quietLine = (text, again = null, what = '') => el('div', { class: 'rd-say' }, el('p', { class: 'muted', role: 'status' }, ...(what ? trouble(what, text) : [text])), again ? el('button', { class: 'btn small', type: 'button', text: 'Try again', on: { click: again } }) : null);
/** How far a long read is. */
export function progress(label) {
  const bar = el('progress', { class: 'ctx rd-bar', max: 100, value: 0, 'aria-label': label });
  bar._to = (v) => { if (bar.value !== v) bar.value = v; };
  return bar;
}
