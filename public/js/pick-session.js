// The list of sessions to pick from in a dialog, with its search field: one of them ("Send later" after another session,
// "Send to another session"), or several ("Tell other sessions"). It is the list of the moment it was opened: no poll
// moves what is being read. Nothing is sent from here.
import { el, setText, setHidden, setAttr } from './util.js';
import { NEED, needOf } from './row-bits.js';
import { nameOf } from './marks.js';

const WORD = { working: 'Working', needs_you: 'Needs you', stuck: 'Stuck', near_full: 'Near full' };
/** groups: [{ title, list }], the title '' for a list without headings; many: the most that can be picked, 0 for a single
 *  one; changed(full): after every pick, `full` when one more was refused.
 *  { field, nodes, chosen(): ids, take(ids), typed() } */
export function sessionPicker({ groups, many = 0, changed = () => {} }) {
  const to = new Set();
  let alone = false;
  const field = el('input', { type: 'text', 'aria-label': 'Search sessions', placeholder: 'Search sessions', autocomplete: 'off', spellcheck: 'false', maxlength: 200 });
  const none = el('p', { class: 'note', text: 'No session matches.', hidden: true });
  const rowOf = (s) => {
    const words = (nameOf(s) + ' ' + (s.title || '') + ' ' + (s.project || s.cwd || '') + ' ' + (s.accountLabel || '')).toLowerCase(), need = needOf(s);
    const b = el('button', { class: 'note-i', type: 'button', 'aria-pressed': 'false', on: { click: () => press(s.id) } },
      el('span', { class: 'note-h' }, el('b', { text: nameOf(s) }), el('span', { class: 'badge', text: need ? NEED[need][1] : WORD[s.flag] || 'Idle' })),
      el('span', { class: 'note-t', text: [s.accountLabel, s.project || s.cwd].filter(Boolean).join(' · ') }));
    return { id: s.id, words, b, li: el('li', {}, b) };
  };
  const parts = groups.filter((g) => g.list.length).map((g) => ({ head: g.title ? el('li', { class: 'pick-h', text: g.title }) : null, rows: g.list.map(rowOf) }));
  const rows = parts.flatMap((p) => p.rows), shown = () => rows.filter((r) => !r.li.hidden);
  const draw = (full = false) => { for (const r of rows) setAttr(r.b, 'aria-pressed', to.has(r.id)); changed(full); };
  const only = (id) => { to.clear(); if (id) to.add(id); draw(); };
  function press(id) {
    alone = false;
    if (!many) return only(id);
    if (!to.delete(id)) { if (to.size >= many) return draw(true); to.add(id); }
    draw();
  }
  field.addEventListener('input', () => {
    const w = field.value.toLowerCase().split(/\s+/).filter(Boolean);
    for (const r of rows) setHidden(r.li, !w.every((x) => r.words.includes(x)));
    for (const p of parts) if (p.head) setHidden(p.head, p.rows.every((r) => r.li.hidden));
    setText(none, 'No session matches.');
    setHidden(none, shown().length > 0);
    if (many) return; // several are looked for one after the other: the ones picked before stay picked
    // what is out of sight is not chosen; the only one that is left is, until there are more again
    if (to.size && !shown().some((r) => to.has(r.id)) || alone && shown().length !== 1) { alone = false; only(null); }
    if (!to.size && w.length && shown().length === 1) { alone = true; only(shown()[0].id); }
  });
  if (!rows.length) { setText(none, 'No other session is running.'); setHidden(none, false); }
  return {
    field,
    nodes: [field, el('ul', { class: 'note-l later-pick' }, parts.flatMap((p) => [p.head, ...p.rows.map((r) => r.li)])), none],
    chosen: () => [...to],
    take: (ids) => { to.clear(); for (const id of ids) to.add(id); draw(); },
    typed: () => !!field.value || to.size > 0,
  };
}
