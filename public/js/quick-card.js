import { el, reconcile, setProp, setAttr, setText, setting, saveSetting, toast, QUICK_MAX, QUICK_LEN } from './util.js';

const field = (label, onSave) => {
  const f = el('input', { type: 'text', maxlength: QUICK_LEN, 'aria-label': label, autocomplete: 'off' });
  if (onSave) f.addEventListener('change', () => onSave(f.value.trim()));
  return f;
};
// what is being typed is never overwritten by a re-read
const put = (f, v) => { if (document.activeElement !== f) setProp(f, 'value', v); };

export function mountQuick(card) {
  const list = el('div', { class: 'q-list' });
  const add = field('New quick reply');
  add.placeholder = 'Another text';
  const addB = el('button', { class: 'btn small', type: 'button', text: 'Add' });
  const hand = field('Hand-off text', (v) => { if (v) saveSetting('handoff', v); else hand.value = setting('handoff'); });
  const save = (fn) => { const l = setting('quick').slice(); fn(l); saveSetting('quick', l); };

  const makeRow = () => {
    const row = el('div', { class: 'set-row q-row' });
    const i = () => Number(row.dataset.key);
    const f = field('', (v) => {
      if (v) save((l) => { l[i()] = v; });
      else { f.value = setting('quick')[i()]; toast('To take a quick reply away, press Remove.', 'warn'); }
    });
    const del = el('button', { class: 'btn small', type: 'button', text: 'Remove' });
    del.addEventListener('click', () => { f.blur(); save((l) => { l.splice(i(), 1); }); add.focus({ preventScroll: true }); });
    row._r = { f, del };
    row.append(f, del);
    return row;
  };
  function sync() {
    const l = setting('quick');
    reconcile(list, l.map((text, i) => ({ text, i })), (x) => x.i, makeRow, (row, x) => {
      put(row._r.f, x.text);
      setAttr(row._r.f, 'aria-label', 'Quick reply ' + (x.i + 1));
      setAttr(row._r.del, 'aria-label', 'Remove quick reply ' + (x.i + 1));
    });
    const full = l.length >= QUICK_MAX;
    setProp(add, 'disabled', full);
    setProp(addB, 'disabled', full);
    setText(hint, full ? QUICK_MAX + ' is the most. Remove one to add another.' : 'Buttons above the reply box. One tap sends the text to the open session.');
    put(hand, setting('handoff'));
  }
  const addNow = () => {
    const v = add.value.trim();
    if (!v || setting('quick').length >= QUICK_MAX) return;
    add.value = '';
    save((l) => { l.push(v); });
    add.focus({ preventScroll: true });
  };
  addB.addEventListener('click', addNow);
  add.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addNow(); } });

  const hint = el('p', { class: 'set-hint' });
  card.append(hint, list, el('div', { class: 'set-row q-row' }, add, addB),
    el('div', { class: 'set-row q-hand' },
      el('div', { class: 'set-text' }, el('div', { class: 'set-lab', text: 'Hand-off text' }), el('div', { class: 'set-hint', text: 'What "Ask it to hand off" sends when a session\'s context is over 80% full.' })),
      hand));
  return sync;
}
