// How wide a session's panel is (docs/features-build.md F33), from 900 px on: dragged at its left edge or set by the
// arrow keys there, kept in this browser, and always so that the board beside it stays usable. Both panels have the same
// width when two are open (side.js). The width is --panel-w, app.css "batch 8" does the rest.
import { el, setAttr, setClass, setting, saveSetting, onSettings } from './util.js';
import { fitPanel } from './panel-room.js';

const NORMAL = 440, LEAST = 360, MOST = 900, GAP = 12, BOARD = 440, BOARD_ONE = 520;
let two = () => false; // are two panels open? (side.js)
const view = () => document.documentElement.clientWidth; // (without a scroll bar)
const zoom = () => Math.max(1, setting('textSize') / 100);
/** With large text a panel needs more of it. */
const least = () => Math.min(NORMAL, Math.round(LEAST * zoom()));
export const wide = () => innerWidth >= 900;
/** Is there room for two panels and the board? */
export const roomForTwo = () => view() >= 2 * least() + 3 * GAP + BOARD;
const most = () => Math.max(least(), Math.min(MOST, two() ? Math.floor((view() - BOARD - 3 * GAP) / 2) : view() - Math.min(BOARD_ONE, view() - NORMAL - 2 * GAP) - 2 * GAP));
const fit = (w) => Math.round(Math.max(least(), Math.min(most(), w)));
export const widthNow = () => fit(setting('panelWidth') || NORMAL);

const grips = [];
function lay(w = widthNow()) {
  const b = document.body, taken = (two() ? 2 : 1) * (w + GAP) + GAP;
  document.documentElement.style.setProperty('--panel-w', w + 'px');
  // what is left for the board is less than the window's own width says
  setClass(b, 'board-narrow', wide() && view() - taken < 1237);
  for (const g of grips) { setAttr(g, 'aria-valuemin', least()); setAttr(g, 'aria-valuemax', most()); setAttr(g, 'aria-valuenow', w); setAttr(g, 'aria-valuetext', w + ' pixels' + (w === NORMAL ? ', the normal width' : '')); }
}
/** After the window, the number of panels or the width changed. */
export function layWidth() { lay(); fitPanel(); }
const keep = (w) => { saveSetting('panelWidth', w === NORMAL ? 0 : w); }; // (onSettings below lays it)
export const normalWidth = () => keep(NORMAL);
export const isNormal = () => !setting('panelWidth');

/** The edge of a panel to take hold of. n: how many panels, all of one width, lie from it to the window's right edge. */
export function gripOf(panel, n) {
  const g = el('div', { class: 'pgrip', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': 'Width of the session panel', title: 'Drag to change the width. Double-click: normal width.' });
  let from = null, w = 0, raf = 0;
  const end = (save) => {
    if (!from) return;
    const moved = from.moved;
    from = null;
    cancelAnimationFrame(raf);
    raf = 0;
    document.body.classList.remove('panel-drag');
    if (save && moved) keep(w); else layWidth();
  };
  g.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    g.focus({ preventScroll: true });
    g.setPointerCapture(e.pointerId);
    from = { x: e.clientX, off: e.clientX - panel.getBoundingClientRect().left, right: document.getElementById('panel').getBoundingClientRect().right, moved: false };
    w = widthNow();
  });
  g.addEventListener('pointermove', (e) => {
    if (!from || (!from.moved && Math.abs(e.clientX - from.x) < 3)) return;
    from.moved = true;
    document.body.classList.add('panel-drag');
    w = fit((from.right - (n - 1) * GAP - (e.clientX - from.off)) / n);
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; lay(w); });
  });
  g.addEventListener('pointerup', () => end(true));
  g.addEventListener('pointercancel', () => end(false));
  g.addEventListener('lostpointercapture', () => end(false));
  g.addEventListener('dblclick', normalWidth);
  g.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const now = widthNow(), step = e.shiftKey ? 80 : 20;
    if (e.key === 'Escape' && from) { e.stopPropagation(); e.preventDefault(); end(false); return; }
    // the arrow moves the edge: to the left the panel gets wider
    const to = { ArrowLeft: now + step, ArrowRight: now - step, Home: least(), End: most(), Enter: NORMAL }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    keep(fit(to));
  });
  grips.push(g);
  panel.append(g);
}
/** isTwo(): are two panels open? onResize runs before the width is laid. */
export function initWidth(isTwo, onResize) {
  two = isTwo;
  gripOf(document.getElementById('panel'), 1);
  onSettings((s, k) => { if (k === 'panelWidth' || k === 'textSize') { onResize(); layWidth(); } });
  window.addEventListener('resize', () => { onResize(); lay(); }); // (panel-room.js measures after this)
  lay();
}
