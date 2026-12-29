// Settings › Look › Accent: the colour of buttons, links, bars and marks, for this browser only. The colours themselves
// are CSS (app.css "batch 8", by the data-accent of <html>, set in util.js); the status colours never change.
// (util.js and this file load each other: nothing but functions at the top here)
import { el, setRow, setting, saveSetting, setText, ACCENTS } from './util.js';

export function accentRow(add) {
  const name = { blue: 'Blue', violet: 'Violet', pink: 'Pink', ocean: 'Ocean', slate: 'Slate' };
  const now = el('span', { class: 'set-val acc-n' });
  const g = el('div', { class: 'accents', role: 'group', 'aria-label': 'Accent' },
    ...ACCENTS.map((a) => el('button', { class: 'acc-b', type: 'button', 'data-a': a, 'aria-pressed': 'false', 'aria-label': name[a], title: name[a], on: { click: () => { saveSetting('accent', a); g._sync(); } } })));
  g._sync = () => {
    for (const b of g.children) b.setAttribute('aria-pressed', String(b.dataset.a === setting('accent')));
    setText(now, name[setting('accent')]);
  };
  return setRow('Accent', 'Buttons, links and marks. The colours of a state stay as they are.', add(g), now);
}
