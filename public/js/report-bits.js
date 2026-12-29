// What the reports share: the project page (project.js), the day report (day.js), "Waste" (waste.js) and "PC" (pc.js).
// Names and texts of sessions only ever become text nodes here.
import { el } from './util.js';
import { when } from './read-bits.js';
import { modelName } from './row-bits.js';
import { noteEnded } from './ended.js';

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
/** 950 -> "950", 12,345,678 -> "12.3M"; the exact figure belongs in the tooltip. */
export const short = (n) => compact.format(Number(n) || 0);
export const exact = (n) => (Number(n) || 0).toLocaleString('en');
/** 1.5 GB, 320 MB. */
export const size = (b) => ((b = Number(b) || 0) >= 1e9 ? (b / 1e9).toFixed(b >= 1e10 ? 0 : 1) + ' GB' : Math.max(b ? 1 : 0, Math.round(b / 1e6)) + ' MB');

export const KINDS = [['input', 'Input'], ['output', 'Output'], ['cacheWrite', 'Cache write'], ['cacheRead', 'Cache read']];
/** The four kinds side by side. They cost differently, so they are never added up. */
export const fourFigures = (t) => el('dl', { class: 'rp-four' }, ...KINDS.map(([k, name]) => el('div', {}, el('dt', { text: name }), el('dd', { text: short(t[k]), title: exact(t[k]) }))));
export const fourWords = (t) => KINDS.map(([k, name]) => name.toLowerCase() + ' ' + short(t[k])).join(', ');

/** On the board, in its panel: the board does it when it is in this document (hub-open-session), else by the address. */
export function openSession(id) {
  if (window.dispatchEvent(new CustomEvent('hub-open-session', { detail: { id }, cancelable: true }))) location.assign('/#s=' + encodeURIComponent(id));
}
/** The first `n` of a list, and one button for the others. */
export function some(list, n, make, cls = 'past-list') {
  const ul = el('ul', { class: cls }, ...list.slice(0, n).map(make)), rest = list.slice(n);
  if (rest.length) {
    const b = el('button', { class: 'btn small', type: 'button', text: 'Show ' + rest.length + ' more' }), li = el('li', { class: 'rp-more' }, b);
    b.addEventListener('click', () => {
      const all = rest.map(make);
      li.replaceWith(...all);
      const f = all[0].querySelector('button');
      if (f) f.focus({ preventScroll: true });
    });
    ul.append(li);
  }
  return ul;
}
/** One session that has ended, as on the History page; a press opens it to be read. `r`: { id, title, endedAt, … } */
export function endedRow(r, open) {
  noteEnded(r);
  const text = (r.recap && r.recap.text) || r.lastText || '';
  return el('li', {}, el('button', { class: 'past-row', type: 'button', on: { click: () => open(r.id) } }, el('b', { text: r.title || '(untitled)' }),
    el('span', { class: 'muted', text: ['Ended ' + when(r.endedAt), r.accountLabel, r.model && modelName(r.model)].filter(Boolean).join(' · ') }), text ? el('span', { class: 'past-x', text }) : null));
}
/** A line that says why, or what is under way. Only written when it changed. */
export function sayLine(box, text, make) { if (box._t !== text) { box._t = text; box.replaceChildren(...(text ? [make(text)] : [])); } }
