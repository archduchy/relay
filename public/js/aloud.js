// Read aloud (G49): one message of the open session, read by a voice that is on this device. Only voices that say
// `localService === true` are ever used: the others send the text to a service outside this PC. Without one there is no
// button, and Settings says why. It starts by a press only, one message at a time, and stops with the panel, another
// session, another tab of the hub, Settings, the mini window, or the lock.
import { el, toast, setText, setHidden, setClass, setAttr, setRow, currentView } from './util.js';
import { isLocked } from './lock.js';

const synth = () => window.speechSynthesis || null;
const PIECE = 220;
let R = null; // what is read now: { key, list, i, u, watch }

/** The voice that reads: on this device, in the browser's language if there is one, else English. */
export function voice() {
  const s = synth(), own = s ? s.getVoices().filter((v) => v.localService === true) : [];
  const lang = String(navigator.language || 'en').slice(0, 2).toLowerCase(), of = (l) => own.filter((v) => String(v.lang).toLowerCase().startsWith(l));
  const best = [of(lang), of('en'), own].find((l) => l.length) || [];
  return best.find((v) => v.default) || best[0] || null;
}

// ---------- what is said: the message as it is shown, without code and addresses ----------
function pieces(node) {
  const c = node.cloneNode(true), out = [];
  for (const n of c.querySelectorAll('.code')) n.replaceWith(el('p', { text: 'Code left out.' }));
  for (const n of c.querySelectorAll('.url')) n.remove();
  for (const n of c.querySelectorAll('p,h4,h5,h6,li,th,td,blockquote,br')) n.append('\n');
  for (const line of c.textContent.replace(/https?:\/\/([^\s/]+)\S*/g, 'a link to $1').split('\n')) {
    let rest = line.replace(/\s+/g, ' ').trim();
    while (rest.length > PIECE) {
      const part = rest.slice(0, PIECE), at = Math.max(part.lastIndexOf('. '), part.lastIndexOf('? '), part.lastIndexOf('! ')), cut = at > 40 ? at + 1 : part.lastIndexOf(' ') > 40 ? part.lastIndexOf(' ') : PIECE;
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (/[\p{L}\p{N}]/u.test(rest)) out.push(rest);
  }
  return out;
}

// ---------- the buttons ----------
function show() {
  const can = !!voice();
  for (const b of document.querySelectorAll('.aloud')) look(b, can);
}
function look(b, can = !!voice()) {
  const on = !!R && R.key === b._key;
  setHidden(b, !can);
  setClass(b, 'on', on);
  setText(b, on ? 'Stop reading' : 'Listen');
  setAttr(b, 'aria-label', on ? 'Stop reading aloud' : 'Read this message aloud');
  b.title = on ? 'Stop reading aloud' : 'Read this message aloud, with a voice on this device';
}
/** key: the message, also when its node is made again; body(): the node whose text is read. */
export function aloudBtn(key, body) {
  if (!synth()) return null;
  start();
  const b = el('button', { class: 'copy aloud', type: 'button', on: { click: () => (R && R.key === key ? stopAloud() : read(key, body())) } });
  b._key = key;
  look(b);
  return b;
}

// ---------- reading ----------
function read(key, node) {
  stopAloud();
  const list = node ? pieces(node) : [];
  if (!voice()) return show();
  if (!list.length) return void toast('There is nothing to read aloud in this message.', 'warn');
  // out of sight it stops: another tab of the hub, or Settings over the page
  const watch = new MutationObserver(() => { const v = currentView(); if ((v && v !== 'board') || document.body.classList.contains('set-view')) stopAloud(); });
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-view'] });
  watch.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  R = { key, list, i: 0, u: null, watch };
  next(R);
  show();
}
function next(r) {
  if (r !== R) return;
  const v = isLocked() ? null : voice(); // asked for every piece: the list of voices can change
  if (!v || r.i >= r.list.length) return stopAloud();
  const u = r.u = new SpeechSynthesisUtterance(r.list[r.i++]);
  u.voice = v;
  u.lang = v.lang;
  u.onend = () => next(r);
  u.onerror = (e) => { if (r !== R) return; stopAloud(); if (!['canceled', 'interrupted'].includes(e.error)) toast('This browser could not read it aloud.', 'error'); };
  synth().speak(u);
}
export function stopAloud() {
  if (!R) return;
  const r = R;
  R = null;
  r.watch.disconnect();
  synth().cancel();
  show();
}
let started = false;
function start() {
  if (started) return;
  started = true;
  synth().addEventListener('voiceschanged', show); // (the list comes a moment after the page)
  window.addEventListener('hub-locked', stopAloud);
  window.addEventListener('pagehide', stopAloud);
}

/** The row in Settings: which voice reads, or why none does. */
const READS = 'The Listen button of a message reads it with this voice, the one on this device that fits its language. There is nothing to choose here.';
const NOVOICE = 'No voice on this device, so messages have no Listen button. Online voices are not used: they would send the text away.';
export function aloudRow(add) {
  const row = setRow('Read aloud', ' ', el('span', { class: 'set-val aloud-v' })), room = row.querySelector('.set-hint'), hint = el('span'), val = row.querySelector('.aloud-v');
  // the list of voices can come while Settings opens: the longer of the two texts keeps its room, so nothing gets higher then
  room.classList.add('aloud-h');
  room.replaceChildren(hint);
  setAttr(room, 'data-room', READS.length > NOVOICE.length ? READS : NOVOICE);
  const sync = () => {
    const v = voice();
    setText(val, v ? String(v.name).replace(/^Microsoft /, '').replace(/ - .*$/, '') : 'Off');
    setText(hint, v ? READS : NOVOICE);
  };
  if (synth()) synth().addEventListener('voiceschanged', sync);
  add({ _sync: sync });
  sync();
  return row;
}
