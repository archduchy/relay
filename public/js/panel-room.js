import { el, setText, setAttr, setProp, setClass, setting, onSettings, setMark, foldText } from './util.js';
import { holdMsgs, onlyAnswers } from './messages.js';

const $ = (id) => document.getElementById(id);
const LISTS = ['steps-list', 'work-agents', 'work-files'];
const SHARE = 0.505; // of the panel's height, for the messages
let open = false, two = false, said = ''; // open: the one line; two: it may take two lines; said: what it was last drawn from
const zoom = () => setting('textSize') / 100;
const shows = (n) => !!n && n.getClientRects().length > 0;
const listOpen = () => LISTS.some((id) => shows($(id)) && !$(id).classList.contains('m-closing'));

/** A chip's words in two parts: the first is always whole, the second gives way where there is no room. */
export function twoPart(b, open, first, rest) {
  if (!b.querySelector('.fold-a')) b.replaceChildren(el('span', { class: 'fold-a', 'aria-hidden': 'true' }), el('span', { class: 'pt' }), el('span', { class: 'pr' }));
  setMark(b.children[0], open ? 'down' : 'next');
  setText(b.children[1], first);
  setText(b.children[2], rest);
}
/** What the one line says: only parts that are there. Read from the parts themselves, so with every poll it is right. */
function words(short) {
  const on = (id) => !$(id).hidden, first = (n) => (short && n.querySelector('.pt')) || n, text = (id) => first($(id)).textContent;
  const stop = $('panel-stopped').firstElementChild.textContent, waits = $('panel-outbox').querySelectorAll('.take').length;
  return [on('panel-stopped') && (short ? stop.split(' ')[0] : stop),
    on('panel-full') && (/\d+% full/.exec($('panel-full-text').textContent) || [''])[0],
    on('panel-marks') && (short ? 'Note' : 'Your note'),
    on('panel-steps') && (/\d+\/\d+/.exec($('steps-toggle').textContent) || [''])[0] + ' steps',
    ...['agents-toggle', 'files-toggle'].map((id) => !$('panel-work').hidden && on(id) && text(id).replace(' · ', ' ')),
    on('panel-links') && $('panel-links').children.length + ' in its way',
    waits && (waits === 1 ? '1 reply waits' : waits + ' replies wait'),
    onlyAnswers() && 'only the answers'].filter(Boolean);
}
export function roomWords(fit = false) {
  const p = $('panel'), b = $('about-toggle');
  if (!p.classList.contains('tight')) return;
  const w = words(false), t = w.join(' · ') || 'More', sig = [open, t, fit ? Math.random() : ''].join('|');
  if (sig === said) return;
  said = [open, t, ''].join('|');
  const say = (x) => foldText(b, open, x), cut = () => b.scrollWidth > b.clientWidth + 1;
  if (fit) { two = false; setClass(b, 'two', false); }
  say(t);
  // opened, its parts stand right under it: it names the first only, and leaves them the room of a second line
  if (!two && cut()) say((open ? words(true)[0] : words(true).join(' · ')) || 'More');
  if (fit && !open && cut()) { two = true; setClass(b, 'two', true); }
  setProp(b, 'title', t);
  setAttr(b, 'aria-expanded', open);
  setAttr(b, 'data-k', $('panel-stopped').hidden ? (w.length && !$('panel-full').hidden ? 'full' : '') : 'stopped');
}
/** What stands under the messages goes into the fold where the panel is tight, so that nothing scrolls beside them. */
function under(into) {
  const box = $('panel-outbox'), l = [$('work-notes'), box.previousElementSibling, box];
  if (box.parentNode !== into) into.append(...l);
}
export function fitPanel() {
  const p = $('panel');
  if (p.hidden) return;
  holdMsgs(() => {
    const body = p.querySelector('.panel-body'), msgs = $('msgs'), only = document.querySelector('#panel .only'), z = zoom(), was = body.scrollTop;
    const px = (n) => n.getBoundingClientRect(), H = px(p).height, list = listOpen(), writes = p.classList.contains('writing');
    p.classList.remove('tight', 'lean', 'listing', 'nobar', 'slim', 'writing');
    under(body);
    if (only && only.parentNode !== $('msgs-tools')) $('msgs-tools').prepend(only);
    body.scrollTop = 0;
    // the room there is as the panel would be by itself
    const b = px(body), room = Math.min(b.bottom - px(msgs).top - 12 * z, Math.max(0.4 * innerHeight, 0.64 * b.height));
    const tight = room < H * SHARE - 4 && (list || room < 200 * z * z);
    if (!tight || list) open = false;
    if (!tight) { body.scrollTop = was; setClass(p, 'writing', writes); return; }
    if (only) $('panel-about').prepend(only);
    under($('panel-about'));
    p.style.setProperty('--half', Math.round((H * SHARE) / z) + 'px');
    p.style.setProperty('--fold', 'none');
    setClass(p, 'tight', true);
    setClass(p, 'listing', list);
    setClass(p, 'lean', list || open);
    setClass(p, 'slim', list || open);
    roomWords(true);
    if (list) {
      // the list takes what the messages leave; with little of it, the line with "Find" goes too
      p.style.setProperty('--list', '0px');
      const left = () => (px($('panel-first')).height - px($('panel-facts')).height + px(LISTS.map($).find(shows)).height) / z - (H * SHARE) / z - (innerHeight > 620 ? 5 : 4.5);
      let l = left() - 34;
      if (l < 150) { p.classList.add('nobar'); l = left(); }
      const row = shows($('work-files')) && document.querySelector('#work-files .work-file'), one = row ? px(row).height / z : 0; // whole rows only
      p.style.setProperty('--list', Math.max(48, one && l > one + 4 ? Math.floor(4 + Math.floor((l - 4) / one) * one) : Math.floor(l)) + 'px');
    } else if (open) {
      const about = $('panel-about'), line = $('panel-stopped-line');
      p.style.setProperty('--fold', Math.round(px(about).height / z) + 'px');
      // why it stopped is read whole: the messages give what is missing for it
      const more = shows(line) ? px(line).bottom + 6 * z - px(about).bottom : 0;
      if (more > 0) {
        p.style.setProperty('--half', Math.round((H * SHARE - more) / z) + 'px');
        p.style.setProperty('--fold', Math.round((px(about).height + more) / z) + 'px');
      }
    }
    else if (Math.min(px(msgs).bottom, px(body).bottom) - px(msgs).top < H * 0.49) setClass(p, 'slim', true);
    setClass(p, 'writing', writes); // measured as if nothing were written: what is open keeps its size
  });
}

// ---------- the reply box is written in ----------
let down = false, ends = 0;
/** Left again: its other parts go, but not under a finger or a mouse button that is on its way to something. */
function leave() {
  clearTimeout(ends);
  ends = setTimeout(() => {
    if (down || !$('msgs')) return; // (its release asks again; the page may be locked)
    const a = document.activeElement;
    if (a && (a.closest('#reply-form,#quick') || a === document.body && document.querySelector('#ddmenu.on'))) return;
    holdMsgs(() => $('panel').classList.remove('writing'));
  }, 60);
}
export function initRoom() {
  $('about-toggle').addEventListener('click', () => { open = !open; fitPanel(); });
  $('reply-text').addEventListener('focus', () => { clearTimeout(ends); const p = $('panel'); if (!p.classList.contains('writing')) holdMsgs(() => p.classList.add('writing')); });
  for (const id of ['reply-form', 'quick']) $(id).addEventListener('focusout', leave);
  addEventListener('pointerdown', () => { down = true; }, true);
  for (const k of ['pointerup', 'pointercancel']) addEventListener(k, () => { down = false; const p = $('panel'); if (p && p.classList.contains('writing')) leave(); }, true);
  addEventListener('resize', () => requestAnimationFrame(fitPanel));
  onSettings((s, k) => { if (k === 'textSize' || k === 'quick') fitPanel(); });
}
/** Another session was opened. */
export function resetRoom() { open = false; $('panel').classList.remove('writing'); fitPanel(); }
