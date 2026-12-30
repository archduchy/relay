// The stuck time (docs/features-build.md F17): after how many quiet minutes a working session counts as stuck, for all
// folders in Settings and for one folder from a session's menu (marks-menu.js). The hub keeps them (data/stuck.json);
// only a device with control changes them. Only functions at the top level: util.js and this file import each other.
import { request, friendly } from './api.js';
import { el, reconcile, setProp, setText, setHidden, setAttr, setRow, settingsOpen, toast } from './util.js';
import { rights } from './role.js';
import { fault, works } from './fault.js';

const MINS = [3, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240];
let ST = null, none = false, at = 0, drawn = null; // none: an older hub, it said 404; the hub's answer: { minutes, standard, folders: [{ folder, minutes }] }
/** The hub keeps stuck times (an older one does not). */
export const hasStuck = () => !!ST;
export const minWords = (m) => (m < 60 ? m + ' min' : m % 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m / 60 + ' h');
/** Fills a select with the usual steps and the value it has, if that is another one. first: a line before them. */
export function minOptions(sel, now, first = null, steps = MINS) {
  const list = [...new Set([...steps, ...(now ? [now] : [])])].sort((a, b) => a - b), sig = JSON.stringify([list, first]);
  if (sel._sig !== sig) { sel._sig = sig; sel.replaceChildren(...(first ? [el('option', { value: '', text: first })] : []), ...list.map((m) => el('option', { value: String(m), text: minWords(m) }))); }
  setProp(sel, 'value', now ? String(now) : '');
}
export async function loadStuck() {
  at = Date.now();
  try { ST = await request('GET', '/api/stuck'); none = false; works('stuck times'); } catch (e) {
    if (e.status === 404) { ST = null; none = true; } else if (fault('stuck times', e)) toast('The stuck times could not be read. ' + friendly(e), 'error');
  }
  if (drawn) drawn();
  return ST;
}
export async function saveStuck(folder, minutes) {
  try {
    ST = await request('POST', '/api/stuck', { folder, minutes });
    toast(folder === null ? 'Stuck after ' + minWords(ST.minutes) + ' without news.' : minutes === null ? 'That folder has the usual time again.' : 'Stuck after ' + minWords(minutes) + ' in that folder.', 'ok');
  } catch (e) { toast(friendly(e), 'error'); }
  if (drawn) drawn();
}
export const stuckNow = () => ST;
const keyOf = (p) => String(p || '').replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase(); // as src/stuck.js folderKey
export const folderMinutes = (cwd) => { const f = ST && ST.folders.find((x) => keyOf(x.folder) === keyOf(cwd)); return f ? f.minutes : null; };

/** Settings › Board: the row for all folders and, under it, the folders with a time of their own. */
export function stuckRows(add) {
  const sel = el('select', { class: 'set-sel', 'aria-label': 'Stuck after', disabled: true });
  minOptions(sel, 10);
  sel.addEventListener('change', () => saveStuck(null, Number(sel.value)));
  const row = setRow('Stuck after', 'Working, but silent for this long. One folder: "Stuck time" in a session\'s ⋯ menu.', sel);
  const list = el('ul', { class: 'stuck-l', 'aria-label': 'Folders with their own stuck time', hidden: true });
  row.classList.add('stuck-row');
  const makeLi = () => {
    const r = { name: el('span', { class: 'f' }), min: el('span', { class: 'm' }), del: el('button', { class: 'btn small', type: 'button', text: 'Remove' }) };
    const li = el('li', {}, r.name, r.min, r.del);
    r.del.addEventListener('click', () => saveStuck(li.dataset.key, null));
    li._r = r;
    return li;
  };
  drawn = () => {
    const may = rights().canControl;
    setHidden(row, !ST);
    if (!ST) return void setHidden(list, true);
    minOptions(sel, ST.minutes);
    setProp(sel, 'disabled', !may);
    setHidden(list, !ST.folders.length);
    reconcile(list, ST.folders, (f) => f.folder, makeLi, (li, f) => {
      setText(li._r.name, f.folder);
      setText(li._r.min, minWords(f.minutes));
      setHidden(li._r.del, !may);
      setAttr(li._r.del, 'aria-label', 'Remove the stuck time of ' + f.folder);
    });
  };
  // the row stands from the start, so it moves nothing when the answer comes; only a hub without it takes it away
  add({ _sync: () => { if (ST || none) drawn(); if (Date.now() - at > 2000) loadStuck(); } });
  document.addEventListener('hub-role', () => { if (settingsOpen()) drawn(); });
  return [row, list];
}
