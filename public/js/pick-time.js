// The app's own picker for a date and a time (Keystone's #dpmenu, tools/novelkit/bible_page.html "custom date, month and
// time picker"): a month, and columns for the hour, the minute and AM or PM, in the menus' look. The browser's own popup
// never opens. The field stays an input type=datetime-local with its value, min and max, and can be typed in as before.
import { el, icon, box, clipRun, clearClosing, standIn, mode, T, ddClose } from './util.js';

const MONTHS = 'January February March April May June July August September October November December'.split(' ');
const p2 = (n) => String(n).padStart(2, '0');
const dayOf = (d) => d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
const to12 = (h) => h % 12 || 12, from12 = (h, pm) => h % 12 + (pm ? 12 : 0);
const ICON_ROOM = 34; // the field's right end, where its calendar stands

/** The field with its calendar sign: { root, input }. */
export function timeField(props) {
  const input = el('input', { ...props, type: 'datetime-local', class: 'dt' });
  return { input, root: el('span', { class: 'dt-f' }, input, icon('calendar')) };
}

// day '2026-12-25' or '', h 0-23 or null, min; y and m: the month that shows; was: what the field held
const P = { m: null, inp: null, src: null, day: '', h: null, min: null, y: 0, mon: 0 };
const isField = (n) => !!n && n.tagName === 'INPUT' && n.type === 'datetime-local' && !n.disabled && !n.readOnly;
const isOpen = () => !!(P.inp && P.inp.isConnected && P.m && P.m.isConnected);

function menuEl() {
  if (P.m) return P.m;
  const m = P.m = el('div', { class: 'dpmenu', role: 'dialog', 'aria-label': 'Pick a date and time' });
  m.addEventListener('mousedown', (e) => e.preventDefault()); // the focus stays in the field
  m.addEventListener('click', (e) => { const b = e.target.closest('[data-dp]'); if (b && !b.disabled) act(b.dataset.dp, b.dataset.v); });
  return m;
}
function open(inp) {
  ddClose(false);
  close(false, true);
  const now = new Date(), t = /^(\d{4,})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(inp.value);
  Object.assign(P, { inp, day: t ? `${t[1]}-${t[2]}-${t[3]}` : '', h: t ? +t[4] : null, min: t ? +t[5] : null, y: t ? +t[1] : now.getFullYear(), mon: t ? +t[2] - 1 : now.getMonth() });
  const m = menuEl();
  clearClosing('dp', m);
  draw();
  // inside a modal dialog the rest of the page is inert and below it: the picker lives in the dialog then
  (inp.closest('dialog[open]') || document.body).appendChild(m);
  for (const c of m.querySelectorAll('.dpc')) centre(c);
  const r = P.src = box(inp), w = m.offsetWidth, h = m.offsetHeight, pad = 8, under = r.top + r.height + 4;
  const up = under + h > innerHeight - pad && r.top - 4 - h >= pad;
  m.style.setProperty('left', Math.max(pad, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - pad)) + 'px');
  m.style.setProperty('top', Math.max(pad, up ? r.top - 4 - h : Math.min(under, innerHeight - h - pad)) + 'px');
  if (mode() === 'full') clipRun('dp', m, r, { duration: T.warp });
}
/** The time picked is written once, when the picker closes; drop leaves the field as it was. */
function close(focus, drop) {
  const inp = P.inp, m = P.m;
  if (!inp) return;
  P.inp = null;
  if (!drop && P.day) write(inp, P.day + 'T' + p2(P.h === null ? 0 : P.h) + ':' + p2(P.min || 0));
  if (m && m.isConnected) {
    const host = m.parentNode, ghost = mode() === 'full' ? standIn(m, false, 2100) : null;
    m.remove();
    if (ghost) {
      if (host !== document.body) host.appendChild(ghost);
      clipRun('dp-x', ghost, P.src, { back: true, grow: true, duration: T.exit, exit: true, onEnd: () => ghost.remove() });
    }
  }
  if (focus && inp.isConnected) inp.focus({ preventScroll: true });
}
function write(inp, v) {
  if (!inp.isConnected || inp.value === v) return;
  inp.value = v;
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  inp.dispatchEvent(new Event('change', { bubbles: true }));
}
const centre = (c) => { const s = c.querySelector('.sel'); if (s) c.scrollTop = s.offsetTop - c.clientHeight / 2 + s.offsetHeight / 2; };

const button = (dp, v, text, sel, more = {}) => el('button', { type: 'button', tabindex: '-1', 'data-dp': dp, 'data-v': String(v), 'aria-pressed': String(!!sel), ...more, class: [sel ? 'sel' : '', more.class || ''].filter(Boolean).join(' ') || null, text: String(text) });
function draw() {
  const { inp, m } = P, now = dayOf(new Date()), lo = (inp.min || '').slice(0, 10), hi = (inp.max || '').slice(0, 10);
  const step = (v, name, ic) => el('button', { type: 'button', tabindex: '-1', 'data-dp': 'step', 'data-v': String(v), 'aria-label': name }, icon(ic));
  const off = (new Date(P.y, P.mon, 1).getDay() + 6) % 7; // the week starts on Monday
  const days = Array.from({ length: 42 }, (_, k) => {
    const c = new Date(P.y, P.mon, 1 - off + k), s = dayOf(c);
    return button('day', s, c.getDate(), s === P.day, { class: (s === now ? 'now ' : '') + (c.getMonth() === P.mon ? '' : 'oth'), disabled: (lo && s < lo) || (hi && s > hi), 'aria-label': c.getDate() + ' ' + MONTHS[c.getMonth()] + ' ' + c.getFullYear() });
  });
  const col = (dp, name, list, on) => el('div', { class: 'dpc', role: 'group', 'aria-label': name }, list.map(([v, t]) => button(dp, v, t, v === on)));
  const set = P.h !== null, was = [...m.querySelectorAll('.dpc')].map((c) => c.scrollTop);
  m.replaceChildren(
    el('div', { class: 'dpw' },
      el('div', {},
        el('div', { class: 'dph' }, step(-1, 'Month before', 'back'), el('b', { text: MONTHS[P.mon] + ' ' + P.y }), step(1, 'Month after', 'next')),
        el('div', { class: 'dpg' }, ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => el('i', { text: d })), days)),
      el('div', { class: 'dpt' },
        col('h', 'Hour', Array.from({ length: 12 }, (_, x) => [x || 12, x || 12]), set ? to12(P.h) : null), el('span', { text: ':' }),
        col('min', 'Minute', Array.from({ length: 12 }, (_, x) => [x * 5, p2(x * 5)]), P.min),
        col('ap', 'AM or PM', [[0, 'AM'], [1, 'PM']], set ? +(P.h >= 12) : null))),
    el('div', { class: 'dpf' }, el('button', { class: 'btn small', type: 'button', tabindex: '-1', 'data-dp': 'clear', text: 'Clear' }), el('button', { class: 'btn small', type: 'button', tabindex: '-1', 'data-dp': 'today', text: 'Today' })));
  m.querySelectorAll('.dpc').forEach((c, i) => { if (was.length) c.scrollTop = was[i]; });
}
function act(a, v) {
  const now = new Date();
  if (a === 'step') { const c = new Date(P.y, P.mon + Number(v), 1); P.y = c.getFullYear(); P.mon = c.getMonth(); return draw(); }
  if (a === 'clear') { const inp = P.inp; close(true, true); return write(inp, ''); }
  // a day without a time gets the next full hour, a time without a day is today's
  if (a === 'day' || a === 'today') {
    P.day = a === 'day' ? v : dayOf(now);
    [P.y, P.mon] = [+P.day.split('-')[0], +P.day.split('-')[1] - 1];
    if (P.h === null) { P.h = Math.min(23, now.getHours() + 1); P.min = 0; }
    return draw();
  }
  const h = P.h === null ? now.getHours() : P.h;
  if (!P.day) P.day = dayOf(now);
  if (P.min === null) P.min = 0;
  if (a === 'h') P.h = from12(+v, h >= 12);
  else if (a === 'min') { P.min = +v; P.h = h; }
  else { P.h = from12(to12(h), +v); return close(true); } // the last column closes it
  draw();
}

// the calendar at the right end opens it, and F4, Space and Alt with an arrow; the rest of the field is for typing
document.addEventListener('mousedown', (e) => { if (P.inp && e.target !== P.inp && !P.m.contains(e.target)) close(false); }, true);
document.addEventListener('click', (e) => {
  if (!isField(e.target) || !(e.clientX > e.target.getBoundingClientRect().right - ICON_ROOM)) return;
  e.preventDefault();
  if (isOpen() && P.inp === e.target) close(true); else open(e.target);
}, true);
document.addEventListener('keydown', (e) => {
  if (isOpen()) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(true, true); }
    else if (e.key === 'Enter' || e.key === 'Tab') { if (e.key === 'Enter') e.preventDefault(); close(false); }
    else if (e.target === P.inp && /^[0-9]$|^Arrow|^Backspace$|^Delete$/.test(e.key)) close(false, true);
    else if (e.target === P.inp && (e.key === ' ' || e.key === 'F4')) { e.preventDefault(); close(true); }
  } else if (isField(e.target) && (e.key === 'F4' || e.key === ' ' || (e.altKey && /^Arrow(Up|Down)$/.test(e.key)))) { e.preventDefault(); e.stopPropagation(); open(e.target); }
}, true);
// it goes when the focus really left the window, the window changed size or the field scrolled away
window.addEventListener('blur', () => setTimeout(() => { if (P.inp && !document.hasFocus()) close(false); }, 50));
window.addEventListener('resize', () => close(false));
document.addEventListener('scroll', (e) => { if (P.inp && e.target.contains(P.inp)) close(false); }, true);
