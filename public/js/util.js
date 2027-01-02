
import { mountQuick } from './quick-card.js';
import { alertRow, quietRows, sizesCard } from './set-more.js';
import { accentRow } from './accent.js';
import { deskCard } from './desk-set.js';
import { stuckRows } from './stuck.js';
import { fault, works, noStore } from './fault.js';

export function el(tag, opts = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(opts)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined) n.append(kid);
  return n;
}

// writes that touch the node only when the value changes: a re-read that brings the same figures leaves the page as
// it is (every view re-reads after a change)
/** Text of which a part is left out where there is little room (.w: css/app.css). */
export function setWide(n, text, part) {
  if (n.textContent === text) return;
  const i = part ? text.indexOf(part) : -1;
  n.replaceChildren(...(i < 0 ? [text] : [text.slice(0, i), el('span', { class: 'w', text: part }), text.slice(i + part.length)]).filter(Boolean));
}
export function setText(n, v) { const s = v == null ? '' : String(v); if (n.textContent !== s) n.textContent = s; }
export function setHidden(n, v) { const b = !!v; if (n.hidden !== b) n.hidden = b; }
export function setClass(n, c, v = true) { if (n.classList.contains(c) !== !!v) n.classList.toggle(c, !!v); }
export function setProp(n, k, v) { if (n[k] !== v) n[k] = v; }
export function setAttr(n, k, v) { const s = String(v); if (n.getAttribute(k) !== s) n.setAttribute(k, s); }

// true when `parent`'s children are already exactly `nodes` as drawn (markup and form values), so a re-read that
// brings the same list can leave it alone instead of rebuilding it
// live: a selector for small parts whose words and attributes may differ (a "last seen" time): when they are the only
// difference, they take the new ones in place and the list counts as the same
export function sameNodes(parent, nodes, live = '') {
  const old = parent.children;
  if (old.length !== nodes.length) return false;
  const vals = (n) => Array.from(n.querySelectorAll('select, input, textarea'), (f) => f.value + (f.checked ? '+' : '')).join('\u0001');
  const bare = (n) => { const c = n.cloneNode(true); for (const q of c.querySelectorAll(live)) { for (const a of [...q.attributes]) if (a.name !== 'class') q.removeAttribute(a.name); q.textContent = ''; } return c.outerHTML; };
  for (let i = 0; i < nodes.length; i++) {
    if (vals(old[i]) !== vals(nodes[i])) return false;
    if (old[i].outerHTML !== nodes[i].outerHTML && (!live || bare(old[i]) !== bare(nodes[i]))) return false;
  }
  if (live) for (let i = 0; i < nodes.length; i++) {
    const a = old[i].querySelectorAll(live), b = nodes[i].querySelectorAll(live);
    a.forEach((q, j) => {
      const w = b[j];
      for (const x of [...q.attributes]) if (x.name !== 'class' && !w.hasAttribute(x.name)) q.removeAttribute(x.name);
      for (const x of [...w.attributes]) if (q.getAttribute(x.name) !== x.value) q.setAttribute(x.name, x.value);
      setText(q, w.textContent);
    });
  }
  return true;
}

// Keep `parent`'s children in the order of `items`, reusing nodes by key so nothing that
// did not change is rebuilt (keeps focus, scroll and open panels).
export function reconcile(parent, items, keyOf, make, update) {
  const existing = new Map();
  // what is gone leaves first: a moved node loses the focus of the field being typed in
  const keep = new Set(items.map((it) => String(keyOf(it))));
  for (const c of Array.from(parent.children)) if (keep.has(c.dataset.key)) existing.set(c.dataset.key, c); else c.remove();
  items.forEach((it, i) => {
    const k = String(keyOf(it));
    let node = existing.get(k);
    if (node) existing.delete(k);
    else {
      node = make(it);
      node.dataset.key = k;
    }
    update(node, it);
    if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] || null);
  });
  for (const n of existing.values()) n.remove();
}

// Run `fn` (which rebuilds a scrolling container) and keep the user's scroll position,
// or stay pinned to the bottom if they were already there.
export function stickScroll(box, fn, force = false) {
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  const top = box.scrollTop;
  fn();
  box.scrollTop = force || nearBottom ? box.scrollHeight : top;
}

export function toMs(t) {
  if (t === null || t === undefined || t === '') return null;
  if (typeof t === 'number') return t < 1e12 ? t * 1000 : t;
  const p = Date.parse(t);
  return Number.isNaN(p) ? null : p;
}

export function ago(t, now = Date.now()) {
  const ms = toMs(t);
  if (ms === null) return '—';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return s + 's ago';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}

// "3d 14h", "5h 20m", "12m", "under a minute" until time t; null when unknown or already past.
export function until(t, now = Date.now()) {
  const ms = toMs(t);
  if (ms === null) return null;
  const s = Math.round((ms - now) / 1000);
  if (s <= 0) return null;
  if (s < 60) return 'under a minute';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return d + 'd ' + h + 'h';
  if (h) return h + 'h ' + m + 'm';
  return m + 'm';
}

export const isoDay = (t) => { const d = new Date(t), two = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()); };
/** "2026-12-24 1:00 AM". */
export function clock(t) {
  const ms = toMs(t);
  if (ms === null) return '—';
  return isoDay(ms) + ' ' + new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });
}

export function fmtK(n) {
  const v = Number(n) || 0;
  return Math.round(v / 1000) + 'k';
}

export function guessDevice(ua = '') {
  let os = 'Unknown device';
  if (/iPhone/.test(ua)) os = 'iPhone';
  else if (/iPad/.test(ua)) os = 'iPad';
  else if (/Android/.test(ua)) os = 'Android';
  else if (/Windows/.test(ua)) os = 'Windows PC';
  else if (/Mac OS X|Macintosh/.test(ua)) os = 'Mac';
  else if (/Linux/.test(ua)) os = 'Linux';
  let br = 'Browser';
  if (/Edg\//.test(ua)) br = 'Edge';
  else if (/OPR\//.test(ua)) br = 'Opera';
  else if (/Firefox\//.test(ua)) br = 'Firefox';
  else if (/Chrome\/|CriOS\//.test(ua)) br = 'Chrome';
  else if (/Safari\//.test(ua)) br = 'Safari';
  return os + ' · ' + br;
}

/** Something could not be read, as Keystone says it: what, in one bold line, and under it the reason, quiet. */
export const trouble = (what, why) => [el('b', { class: 'oops', text: what }), ' ', el('span', { class: 'oops-why', text: why })];
// A status line, drawn as a toast (Overarch .oatoast): it opens out of a thin bar at its left end, a new message
// reshapes it in place, and clearing it squeezes a stand-in back into that bar.
// what: a read that failed. Its message is then the quiet reason under a bold "Could not ..." line (trouble, below).
export function say(node, msg, isError = false, what = '') {
  const parts = msg && what ? trouble(what, msg) : null;
  const text = parts ? what + ' ' + msg : msg || '';
  const was = node.textContent;
  const err = Boolean(isError && text);
  if (was === text && node.classList.contains('error') === err) return;
  const full = mode() === 'full' && node.isConnected;
  const before = full && was ? box(node) : null;
  const ghost = full && was && !text && before.width ? standIn(node, true, 2050) : null;
  if (parts) node.replaceChildren(...parts); else node.textContent = text;
  node.classList.toggle('error', err);
  if (!full) return;
  if (ghost) {
    clipRun('say-x', ghost, endBar(before), { back: true, grow: true, r0: 3, pad: 30, duration: T.exit, exit: true, onEnd: () => ghost.remove() });
  } else if (text && !was) {
    const r = box(node);
    if (r.width) clipRun('say', node, endBar(r), { r0: 3, pad: 30, duration: T.warp, still: true });
  } else if (text && before) {
    const r = box(node);
    if (Math.abs(r.width - before.width) > 1 || Math.abs(r.height - before.height) > 1) clipRun('say', node, before, { pad: 30, duration: T.warp, still: true });
  }
}
const endBar = (r) => ({ left: r.left, top: r.top + r.height * 0.3, width: 6, height: r.height * 0.4 });

/* =====================================================================================================
   Motion: a port of Overarch's engine (tools/novelkit/page/95-motion.js). Its rules, kept here:
   - one curve (EASE) and one set of durations (T, nothing over 480 ms); every part of one change runs on them;
   - things change where they stand: a shape opens out of, and closes back into, the shape that caused it;
     nothing travels more than TRAVEL (40) px; a longer trip is a morph where it lands (pull());
   - only selection pills and switch thumbs glide; no plain fades of things; nothing passes its target (no bounce);
   - only transform, translate, scale, opacity, clip-path and the width of small pills are animated;
   - never in the way: no fill "forwards", a watchdog finishes anything still running, a failure only logs;
   - prefers-reduced-motion = a short fade (120 ms) or nothing; a hidden tab = no motion.
   ===================================================================================================== */
export const EASE = 'cubic-bezier(.35,0,.15,1)';
export const TRAVEL = 40;
export const T = { fast: 160, small: 220, mid: 280, panel: 320, slow: 360, exit: 220, warp: 440, cap: 480, fade: 120 };
const ALLOWED = new Set(['transform', 'translate', 'scale', 'rotate', 'opacity', 'clipPath', 'width', 'transformOrigin', 'offset', 'easing', 'composite']);
const HAS_DOC = typeof document !== 'undefined';
const mq = HAS_DOC && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
const chans = new Map();
const fail = (where, e) => { try { console.error('motion: ' + where, e); } catch (_) { /* nothing */ } };

// ---------- settings: kept in this browser only (localStorage "hub-settings"), never sent to the hub ----------
// Overarch keeps theme, text size and reduce motion in its Settings view (page/90-settings.js, 95-motion.js
// injectSetting); the hub keeps the same three plus a few board ones. Nothing here touches sign-in or security.
const SET_KEY = 'hub-settings';
export const FILTERS = ['all', 'needs', 'working', 'idle', 'stuck', 'near'];
export const REFRESH = [3, 10, 30];
// quick replies above the board's reply box (quick-card.js, panel-bits.js) and the text "Ask it to hand off" sends
const QUICK = ['Continue.', 'Yes, go ahead.', 'Stop here and write the handoff.', 'Give me a short status.'];
const HANDOFF = 'Your context is nearly full: write the handoff now, then stop.';
export const QUICK_MAX = 8, QUICK_LEN = 200;
const oneLine = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, QUICK_LEN).replace(/[\uD800-\uDBFF]$/, '').trim() : '');
const halfHour = (v, d) => (Number.isInteger(v) && v >= 0 && v < 1440 && v % 30 === 0 ? v : d);
export const ALERTS = [0, 70, 80, 90, 95];
export const ACCENTS = ['blue', 'violet', 'pink', 'ocean', 'slate']; // (accent.js)
function cleanSettings(o) {
  const x = o && typeof o === 'object' ? o : {};
  const ts = Math.round(Number(x.textSize) / 5) * 5;
  return {
    textSize: ts >= 80 && ts <= 140 ? ts : 100,
    reduceMotion: x.reduceMotion === true,
    refresh: REFRESH.includes(x.refresh) ? x.refresh : 3,
    startFilter: x.startFilter === 'last' || FILTERS.includes(x.startFilter) ? x.startFilter : 'last',
    compact: x.compact === true,
    rowsAll: x.rowsAll === true, // everything about a session in its row (board.js lay)
    titleCount: x.titleCount !== false,
    chime: x.chime === true,
    quick: Array.isArray(x.quick) ? x.quick.map(oneLine).filter(Boolean).slice(0, QUICK_MAX) : QUICK.slice(),
    handoff: oneLine(x.handoff) || HANDOFF,
    // quiet hours (quiet.js): minutes after midnight, in half hours
    usageAlert: ALERTS.includes(x.usageAlert) ? x.usageAlert : 90, // percent, 0 is off (usage-alert.js)
    quietOn: x.quietOn === true, quietFrom: halfHour(x.quietFrom, 1320), quietTo: halfHour(x.quietTo, 420),
    accent: ACCENTS.includes(x.accent) ? x.accent : 'blue',
    panelWidth: Number.isInteger(x.panelWidth) && x.panelWidth >= 360 && x.panelWidth <= 1400 ? x.panelWidth : 0, // px, 0 is the usual width (panel-width.js)
    badge: x.badge !== false, notices: x.notices === true, // the hub's own window (desk.js)
  };
}
function readSettings() {
  try { return cleanSettings(JSON.parse(localStorage.getItem(SET_KEY) || '{}')); } catch (e) { noStore(e); return cleanSettings({}); }
}
let SET = HAS_DOC ? readSettings() : cleanSettings({});
const setListeners = new Set();
export const setting = (k) => SET[k];
const NOT_KEPT = 'This setting couldn’t be saved. It counts until you close the window.';
export function onSettings(fn) { setListeners.add(fn); }
function applySettings() {
  if (!HAS_DOC) return;
  const r = document.documentElement;
  r.style.setProperty('--hub-zoom', String(SET.textSize / 100));
  r.classList.toggle('reduce-motion', SET.reduceMotion);
  r.classList.toggle('compact', SET.compact);
  if (SET.accent === 'blue') r.removeAttribute('data-accent'); else r.setAttribute('data-accent', SET.accent);
}
function tellSettings(k) { for (const f of setListeners) { try { f(SET, k); } catch (e) { fail('settings', e); } } }
export function saveSetting(k, v) {
  SET = cleanSettings(Object.assign({}, SET, { [k]: v }));
  try { localStorage.setItem(SET_KEY, JSON.stringify(SET)); } catch (e) { noStore(e); toast(NOT_KEPT, 'error'); }
  applySettings();
  tellSettings(k);
  return SET;
}
if (HAS_DOC) applySettings();

export function mode() {
  if (!HAS_DOC || document.hidden) return 'off';
  return mq.matches || SET.reduceMotion ? 'reduced' : 'full';
}
const allowed = (fr) => Array.isArray(fr) && fr.length > 0 && fr.every((k) => k && Object.keys(k).every((p) => ALLOWED.has(p)));
const opOnly = (fr) => {
  const o = fr.map((k) => (k && 'opacity' in k ? Object.assign({ opacity: k.opacity }, 'offset' in k ? { offset: k.offset } : {}) : null));
  return o.length && o.every(Boolean) ? o : null;
};
// A run whose keyframes are all the same is not composited by Chromium; a hair of difference in its first frame
// keeps it on the compositor (95-motion.js nudge()).
function nudge(fr) {
  if (fr.length < 2) return fr;
  const sig = (k) => JSON.stringify(Object.keys(k).filter((p) => p !== 'offset' && p !== 'easing').sort().map((p) => [p, k[p]]));
  const s0 = sig(fr[0]);
  if (!fr.every((k) => sig(k) === s0)) return fr;
  const k0 = Object.assign({}, fr[0]);
  if (typeof k0.transform === 'string') k0.transform = 'translateX(0.01px) ' + (k0.transform === 'none' ? '' : k0.transform);
  else if (k0.opacity != null) k0.opacity = +k0.opacity >= 0.5 ? +k0.opacity - 0.001 : +k0.opacity + 0.001;
  else return fr;
  return [k0, ...fr.slice(1)];
}
function ended(rec) {
  if (rec.ended) return;
  rec.ended = true;
  clearTimeout(rec.timer);
  if (rec.onEnd) try { rec.onEnd(); } catch (e) { fail('onEnd', e); }
}
function done(rec) {
  const s = chans.get(rec.c);
  if (!s || !s.has(rec)) return;
  s.delete(rec);
  ended(rec);
}
// run(channel, element, keyframes, {duration, delay, easing, exit, still, pseudo, onEnd}) -> Animation | null.
// exit: a closing run (skipped when reduced: the caller hides at once); still: pure movement (skipped when reduced).
// onEnd runs once, also when the run is skipped.
export function run(c, node, frames, o = {}) {
  const m = mode();
  const skip = () => { if (o.onEnd) try { o.onEnd(); } catch (e) { fail('onEnd', e); } return null; };
  if (!allowed(frames) || m === 'off' || !node || typeof node.animate !== 'function') return skip();
  let fr = frames;
  let dur = Math.min(T.cap, Math.max(0, o.duration == null ? T.warp : +o.duration));
  let delay = Math.max(0, +o.delay || 0);
  if (m === 'reduced') {
    if (o.exit || o.still) return skip();
    fr = opOnly(frames);
    if (!fr) return skip();
    dur = Math.min(dur, T.fade);
    delay = 0;
  }
  if (delay + dur > T.cap) delay = Math.max(0, T.cap - dur);
  fr = nudge(fr);
  const opts = { duration: dur, delay, easing: m === 'reduced' ? 'ease' : o.easing || EASE, fill: o.hold ? 'both' : 'backwards' };
  if (o.pseudo) opts.pseudoElement = o.pseudo;
  let a;
  try { a = node.animate(fr, opts); } catch (e) { fail('animate', e); return skip(); }
  const rec = { a, c, onEnd: o.onEnd || null, timer: 0, ended: false, hold: !!o.hold };
  if (!chans.has(c)) chans.set(c, new Set());
  chans.get(c).add(rec);
  const fin = () => (rec.hold ? ended(rec) : done(rec));
  a.onfinish = fin;
  a.oncancel = () => done(rec);
  // the watchdog: whatever is still running 150 ms after it should have ended is finished
  rec.timer = setTimeout(() => { try { a.finish(); } catch (e) { try { a.cancel(); } catch (_) { /* gone */ } } fin(); }, delay + dur + 150);
  return a;
}
export function cancel(c) {
  const s = chans.get(c);
  if (!s) return;
  for (const rec of [...s]) { try { rec.a.cancel(); } catch (e) { /* gone */ } done(rec); }
}
function finishAll() {
  for (const s of chans.values()) for (const rec of [...s]) { if (!s.has(rec)) continue; try { rec.a.finish(); } catch (e) { /* gone */ } if (rec.hold) ended(rec); else done(rec); }
}
if (HAS_DOC) document.addEventListener('visibilitychange', () => { if (document.hidden) finishAll(); });

// ---------- geometry (95-motion.js pull, flatBar, squeezeTo, warpSamples "one", warpClip, pillFrames) ----------
const px = (v) => +(+v).toFixed(1) + 'px';
const inset = (t, r, b, l, rad) => `inset(${px(t)} ${px(r)} ${px(b)} ${px(l)} round ${px(Math.max(0, rad))})`;
export const box = (n) => { const r = n.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; };
export const flatBar = (o) => ({ left: o.left, top: o.top, width: o.width, height: Math.min(o.height, 10) });
// rectangle F moved as little as possible so that it lies within G grown by cap on every side (centred where too big)
export function pull(F, G, cap = TRAVEL) {
  if (!F || !G) return F;
  const fit = (f, fw, g, gw) => { const lo = g - cap, hi = g + gw + cap; return fw >= hi - lo ? g + gw / 2 - fw / 2 : Math.min(Math.max(f, lo), hi - fw); };
  return { left: fit(F.left, F.width, G.left, G.width), top: fit(F.top, F.height, G.top, G.height), width: F.width, height: F.height };
}
// where a leaving box goes: a thin line on the edge that faces the nearest new piece
function squeezeTo(r, side) {
  if (side === 'top') return { left: r.left + r.width * 0.3, top: r.top, width: r.width * 0.4, height: 0 };
  if (side === 'bottom') return { left: r.left + r.width * 0.3, top: r.top + r.height, width: r.width * 0.4, height: 0 };
  if (side === 'left') return { left: r.left, top: r.top + r.height * 0.3, width: 0, height: r.height * 0.4 };
  return { left: r.left + r.width, top: r.top + r.height * 0.3, width: 0, height: r.height * 0.4 };
}
// the outline from F (corner r0) to G (r1): every edge and the corners go straight, evenly sampled; the run's
// easing (EASE) gives the timing (the "one" mode Overarch uses everywhere since 2026-12-19)
function warpSamples(F, G, r0, r1, n = 16) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, l = (a, b) => a + (b - a) * t;
    const s = { t, left: l(F.left, G.left), top: l(F.top, G.top), width: Math.max(0, l(F.width, G.width)), height: Math.max(0, l(F.height, G.height)) };
    s.r = Math.max(0, Math.min(l(r0, r1), s.width / 2, s.height / 2));
    out.push(s);
  }
  return out;
}
// the outline as clip-path keyframes on one element whose box is n, opening out of F (back: closing into F). The
// content stays at its size; where the outline lies outside the box (+pad) the element is moved along. The last
// opening frame lies pad outside the box so its shadow is never cut at rest.
function warpClip(F, n, r0, r1, pad = 48, back = false) {
  const S = back ? warpSamples(n, F, r1, r0) : warpSamples(F, n, r0, r1);
  const fr = S.map((s) => {
    const w = Math.min(s.width, n.width + 2 * pad), h = Math.min(s.height, n.height + 2 * pad);
    const l = s.left + (s.width - w) / 2, t = s.top + (s.height - h) / 2;
    let dx = 0, dy = 0;
    if (l < n.left - pad) dx = l - (n.left - pad); else if (l + w > n.left + n.width + pad) dx = l + w - (n.left + n.width + pad);
    if (t < n.top - pad) dy = t - (n.top - pad); else if (t + h > n.top + n.height + pad) dy = t + h - (n.top + n.height + pad);
    const il = l - dx - n.left, it = t - dy - n.top, r = Math.min(s.r, w / 2, h / 2);
    return { translate: `${px(dx)} ${px(dy)}`, clipPath: inset(it, n.width - il - w, n.height - (it + h), il, r), offset: +s.t.toFixed(4) };
  });
  if (!back) fr[fr.length - 1] = { translate: '0px 0px', clipPath: inset(-pad, -pad, -pad, -pad, r1 + pad), offset: 1 };
  return fr;
}
const radOf = (n) => { try { return parseFloat(getComputedStyle(n).borderTopLeftRadius) || 0; } catch (e) { return 0; } };

// el opens out of rectangle F (back: closes into it) through a clip-path outline (95-motion.js clipRun, without the
// rim shell: see docs/style-guide.md). o: duration, back, grow (closing: gone in the last 20 %), r0, rad, pad, exit,
// still, onEnd. F defaults to a flat bar at the element's top; F is first pulled to within TRAVEL px.
export function clipRun(ch, node, F, o = {}) {
  const r = box(node);
  if (!r.width || !r.height) { if (o.onEnd) o.onEnd(); return null; }
  const rad = o.rad != null ? o.rad : radOf(node);
  if (!F || (!F.width && !F.height)) F = { left: r.left + r.width * 0.3, top: r.top, width: r.width * 0.4, height: Math.min(10, r.height) };
  F = pull(F, r, TRAVEL);
  const fr = warpClip(F, r, o.r0 != null ? o.r0 : Math.min(rad, F.height / 2), rad, o.pad == null ? 48 : o.pad, !!o.back);
  if (o.grow && o.back) {
    const L = fr.length - 1, k = Math.round(L * 0.8);
    fr[0] = Object.assign({}, fr[0], { opacity: 1 });
    fr[k] = Object.assign({}, fr[k], { opacity: 1 });
    fr[L] = Object.assign({}, fr[L], { opacity: 0 });
  }
  cancel(ch);
  return run(ch, node, fr, { duration: o.duration || T.warp, exit: o.exit, still: o.still, onEnd: o.onEnd });
}
// a whole block opening in place out of a flat bar at its top (95-motion.js openWhole)
export function openWhole(node) {
  if (mode() !== 'full' || !node) return;
  const r = box(node);
  if (r.width && r.height) clipRun('whole', node, { left: r.left + r.width * 0.08, top: r.top, width: r.width * 0.84, height: 10 }, { r0: 3, duration: T.warp, still: true });
}
// a fold-out opening out of a flat bar at its top, or closing back into it (then `after`)
export function foldOpen(ch, node) {
  if (mode() !== 'full') return;
  const r = box(node);
  if (r.width && r.height) clipRun(ch, node, { left: r.left + r.width * 0.04, top: r.top, width: r.width * 0.92, height: 2 }, { r0: 1, pad: 8, duration: T.warp, still: true });
}
export function foldClose(ch, node, after) {
  if (mode() !== 'full') { after(); return; }
  const r = box(node);
  closeInPlace(node, (end) => clipRun(ch, node, { left: r.left + r.width * 0.04, top: r.top, width: r.width * 0.92, height: 2 }, { back: true, grow: true, r0: 1, pad: 8, duration: T.exit, exit: true, onEnd: end }), after);
}
// closing in place: the element keeps showing (inert) while it animates back, then `after` hides it
export function closeInPlace(node, start, after) {
  node.classList.add('m-closing');
  node.inert = true;
  let once = false;
  start(() => { if (once) return; once = true; node.classList.remove('m-closing'); node.inert = false; after(); });
}
export function clearClosing(ch, node) {
  cancel(ch);
  if (node) { node.classList.remove('m-closing'); node.inert = false; }
}
// the same element changed size in place (fn changes it): its outline warps from the old box into the new one
export function morphSelf(ch, node, fn) {
  if (mode() !== 'full' || !node || !node.isConnected) { fn(); return; }
  const a = box(node);
  fn();
  const b = box(node);
  if (Math.abs(a.width - b.width) > 1 || Math.abs(a.height - b.height) > 1) clipRun(ch, node, a, { duration: T.warp, still: true });
}
// a stand-in in an element's look at its place, for a thing that is already gone (95-motion.js ddStandIn and its
// ghost layer). content: also a copy of its content (ids, names, label targets removed; inert, hidden from AT)
export function standIn(node, content = true, z = 2000) {
  const cs = getComputedStyle(node), r = node.getBoundingClientRect();
  let b;
  if (content) {
    const c = node.cloneNode(true);
    for (const x of [c, ...c.querySelectorAll('*')]) { x.removeAttribute('id'); x.removeAttribute('name'); x.removeAttribute('for'); x.removeAttribute('autofocus'); }
    if (c.tagName === 'DIALOG') { b = document.createElement('div'); b.className = c.className; b.append(...c.childNodes); } else b = c;
  } else b = document.createElement('div');
  b.classList.add('m-stand');
  b.setAttribute('aria-hidden', 'true');
  b.inert = true;
  const set = (k, v) => b.style.setProperty(k, v);
  set('position', 'fixed'); set('left', px(r.left)); set('top', px(r.top)); set('width', px(r.width)); set('height', px(r.height));
  set('margin', '0'); set('z-index', String(z)); set('pointer-events', 'none'); set('box-sizing', 'border-box');
  set('border-radius', cs.borderTopLeftRadius); set('background', cs.backgroundColor); set('box-shadow', cs.boxShadow);
  set('border-left', `${cs.borderLeftWidth} ${cs.borderLeftStyle} ${cs.borderLeftColor}`);
  if (content) { set('padding', cs.padding); set('color', cs.color); set('font', cs.font); set('overflow', 'hidden'); set('display', cs.display === 'none' ? 'block' : cs.display); }
  document.body.appendChild(b);
  return b;
}

// a pill going from (x0,w0) to (x1,w1): it slides and changes its real width; the leading edge runs ahead, the
// trailing edge catches up (95-motion.js pillFrames). Only selection pills glide.
function pillFrames(x0, w0, x1, w1, y = 0) {
  const f = (x, w) => ({ transform: `translate(${+x.toFixed(1)}px,${y}px)`, width: `${+w.toFixed(1)}px` });
  const right = x1 > x0, l0 = x0, r0 = x0 + w0, l1 = x1, r1 = x1 + w1;
  const lm = right ? l0 + (l1 - l0) * 0.38 : l0 + (l1 - l0) * 0.72, rm = right ? r0 + (r1 - r0) * 0.72 : r0 + (r1 - r0) * 0.38;
  return [f(x0, w0), Object.assign(f(lm, Math.max(4, rm - lm)), { offset: 0.45 }), f(x1, w1)];
}
// put a lens (an absolutely placed pill) under `target`: it glides when the target changed and stretches when only
// the target's size did (a bar that stays but changes size never replays its opening)
// xOnly: the lens is placed 3 px from the top and bottom by CSS and only slides sideways (Overarch .tabs .lens)
export function placeLens(lens, target, xOnly = false) {
  if (!lens || !target || !target.offsetWidth) return;
  const x = target.offsetLeft, y = xOnly ? 0 : target.offsetTop, w = target.offsetWidth, h = target.offsetHeight;
  let p = lens._at;
  // the same pill in the same place: nothing to write (a re-read redraws its counts without touching the lens)
  if (p && p.t === target && p.x === x && p.y === y && p.w === w && p.h === h && lens.style.opacity === '1') return;
  lens._at = { x, y, w, h, t: target };
  // still on its way (a second press before it arrived): it goes on from where it is seen, never from where it was to end
  if (p && lens._run && lens._run.playState === 'running') { const g = getComputedStyle(lens), m = new DOMMatrixReadOnly(g.transform); p = { x: m.m41, y: p.y, w: parseFloat(g.width) || p.w, t: p.t }; }
  if (!xOnly) lens.style.setProperty('height', h + 'px');
  lens.style.setProperty('opacity', '1');
  lens.style.transform = `translate(${x}px,${y}px)`;
  lens.style.width = w + 'px';
  // a row that scrolls sideways brings the lit pill into view, 24 px clear of its faded edge (bible_page.html tabStrip)
  const row = lens.parentElement;
  if (row && row.classList.contains('ovf')) {
    const l = x - 24, r = x + w + 24;
    if (l < row.scrollLeft) row.scrollLeft = Math.max(0, l);
    else if (r > row.scrollLeft + row.clientWidth) row.scrollLeft = r - row.clientWidth;
  }
  if (!p || (p.x === x && p.w === w && p.y === y)) return;
  if (lens._run) lens._run.cancel(); // (this pill's own run only: another row's pill keeps gliding)
  // a new target: the pill glides on the engine's one clock (95-motion.js pillRun(..., T.warp) for tabs, segs, sub tabs)
  if (p.t !== target) lens._run = run('lens', lens, pillFrames(p.x, p.w, x, w, y), { duration: T.warp, still: true });
  else lens._run = run('lens', lens, [{ transform: `translate(${p.x}px,${y}px)`, width: p.w + 'px' }, { transform: `translate(${x}px,${y}px)`, width: w + 'px' }], { duration: T.warp, still: true });
}
// a meter whose fill changes size: it stretches or compresses from the old width (no reopening)
export function setMeter(fill, pct) {
  const w = Math.max(0, Math.min(100, +pct || 0));
  const old = fill._w;
  if (old === w) return;
  fill._w = w;
  fill.style.width = w + '%';
  if (old != null && Math.abs(old - w) > 0.05) run('meter', fill, [{ width: old + '%' }, { width: w + '%' }], { duration: T.warp, still: true });
}

// ---------- lists: what each piece does when a list changes (95-motion.js plan(), cut down) ----------
// still: same key, same box; slide: same key, about the same size, at most TRAVEL px away; warp: same key, other
// size or farther (the outline goes from the old box, pulled next to the new one, into the new one; the old spot of
// a far trip squeezes away); enter: new key, opens out of a flat bar at its top; leave: an old key with nothing
// taking it is a plain box in its colour behind the page that merges into the new piece it overlaps, or squeezes
// shut towards the nearest new piece, gone in the first 45 % of the time. At most 16 moving pieces, 4 squeezes.
// o.quiet (a refresh nobody asked for):
// only a key that was not in the list before opens, only a key that is gone from it closes, and a piece that stays
// never slides or warps (it takes its new place and size at once); a part that changes size in place (o.sub) still
// stretches, since that is the value itself changing.
const sameSize = (a, b) => Math.abs(a.width - b.width) <= Math.max(3, 0.04 * a.width) && Math.abs(a.height - b.height) <= Math.max(3, 0.04 * a.height);
const near = (a, b) => Math.abs(a.left - b.left) < 1.5 && Math.abs(a.top - b.top) < 1.5 && Math.abs(a.width - b.width) < 1.5 && Math.abs(a.height - b.height) < 1.5;
const centre = (r) => [r.left + r.width / 2, r.top + Math.min(r.height, 400) / 2];
const overlapArea = (a, b) => Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
const onScreen = (r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
export function morphList(root, sel, keyOf, mutate, o = {}) {
  if (mode() !== 'full' || !root) { mutate(); return; }
  const grab = () => {
    const out = [];
    for (const n of root.querySelectorAll(sel)) {
      const r = n.getBoundingClientRect();
      if (!onScreen(r)) continue;
      out.push({ n, key: keyOf(n), r: { left: r.left, top: r.top, width: r.width, height: r.height }, sub: o.sub ? o.sub(n) : null });
      if (out.length >= 40) break;
    }
    return out;
  };
  const keysIn = () => new Set(Array.from(root.querySelectorAll(sel), keyOf));
  const before = o.quiet ? keysIn() : null;
  const olds = grab();
  for (const x of olds) {
    const cs = getComputedStyle(x.n);
    x.look = { bg: cs.backgroundColor, rad: cs.borderTopLeftRadius, sh: cs.boxShadow };
    if (x.sub) x.subR = box(x.sub);
  }
  mutate();
  const after = o.quiet ? keysIn() : null;
  const news = grab();
  const byKey = new Map(olds.filter((x) => x.key != null).map((x) => [x.key, x]));
  const used = new Set();
  const leaving = [];
  let moving = 0;
  for (const nw of news) {
    const od = nw.key != null ? byKey.get(nw.key) : null;
    if (od) used.add(od);
    if (moving >= 16) continue;
    const ch = 'list:' + (nw.key || '');
    if (!od) { if (o.enter === false || (before && before.has(nw.key))) continue; moving++; clipRun(ch, nw.n, flatBar(nw.r), { r0: Math.min(radOf(nw.n), 5), pad: 24, duration: T.warp, still: true }); continue; }
    if (near(od.r, nw.r)) {
      // a part that stays but changes size (a flag pill) stretches or compresses in place
      if (od.subR && nw.sub && nw.sub.isConnected) {
        const b = box(nw.sub);
        if (Math.abs(b.width - od.subR.width) > 1) clipRun(ch + ':sub', nw.sub, { left: b.left, top: b.top, width: od.subR.width, height: od.subR.height }, { pad: 4, duration: T.warp, still: true });
      }
      continue;
    }
    if (o.quiet) continue;
    moving++;
    const dx = od.r.left - nw.r.left, dy = od.r.top - nw.r.top;
    if (sameSize(od.r, nw.r) && Math.hypot(dx, dy) <= TRAVEL) {
      cancel(ch);
      run(ch, nw.n, [{ transform: `translate(${px(dx)},${px(dy)})` }, { transform: 'none' }], { duration: T.warp, still: true });
      continue;
    }
    const F = pull(od.r, nw.r, TRAVEL);
    clipRun(ch, nw.n, F, { duration: T.warp, still: true });
    if (Math.abs(F.left - od.r.left) > 0.5 || Math.abs(F.top - od.r.top) > 0.5) leaving.push(od);
  }
  for (const od of olds) if (!used.has(od) && !(after && after.has(od.key))) leaving.push(od);
  let squeezes = 0;
  for (const od of leaving) {
    if (squeezes >= 4) break;
    squeezes++;
    let to = null, bd = 1e18;
    const [a, b] = centre(od.r);
    for (const nw of news) { const [c, d] = centre(nw.r), dd = (a - c) ** 2 + (b - d) ** 2; if (dd < bd) { bd = dd; to = nw; } }
    leave(od, to);
  }
}
function leave(od, to) {
  const s = document.createElement('div');
  s.className = 'm-squeeze';
  s.setAttribute('aria-hidden', 'true');
  const set = (k, v) => s.style.setProperty(k, v);
  set('left', px(od.r.left)); set('top', px(od.r.top)); set('width', px(od.r.width)); set('height', px(od.r.height));
  set('background', od.look.bg); set('border-radius', od.look.rad); set('box-shadow', od.look.sh);
  document.body.appendChild(s);
  let G;
  if (to && overlapArea(od.r, to.r) >= 0.25 * Math.max(1, od.r.width * od.r.height)) {
    // merge: it flows into the neighbour it overlaps
    const l = Math.max(od.r.left, to.r.left), t = Math.max(od.r.top, to.r.top);
    G = { left: l, top: t, width: Math.max(0, Math.min(od.r.left + od.r.width, to.r.left + to.r.width) - l), height: Math.max(0, Math.min(od.r.top + od.r.height, to.r.top + to.r.height) - t) };
  } else {
    const [a, b] = centre(od.r), [c, d] = to ? centre(to.r) : [a, b - 1];
    const dx = c - a, dy = d - b;
    G = squeezeTo(od.r, Math.abs(dy) >= Math.abs(dx) ? (dy >= 0 ? 'bottom' : 'top') : (dx >= 0 ? 'right' : 'left'));
  }
  const rad = parseFloat(od.look.rad) || 0;
  const fr = warpClip(G, od.r, rad, rad, 0, true).map((k) => Object.assign({}, k, { offset: +(k.offset * 0.45).toFixed(4) }));
  fr.push(Object.assign({}, fr[fr.length - 1], { offset: 1 }));
  if (!run('leave', s, fr, { duration: T.warp, exit: true, onEnd: () => s.remove() })) s.remove();
}

// ---------- screen changes: a tab (view) or Settings changes in place (95-motion.js morphScreen, cut down) ----------
// Overarch's rules kept here: one clock (every shape of a change starts in the same frame, one curve EASE, one
// duration T.warp); outlines go straight in time; pieces are grouped (a row of tiles is one group, at most MAXG) and
// paired in reading order; a group with a counterpart within TRAVEL px morphs into its new shape, both ways at once
// (sideways as well as up and down); a group with none splits out of the near edge of its nearest neighbour
// (edgeLine); an old group nothing took, or one farther than TRAVEL, closes into the near edge of its nearest new
// neighbour where it stands. Old content never vanishes at frame 0: the old screen is laid once more under the page
// (#m-screen, fixed, inert, ids stripped) and each old piece is cut on the same clock (a morphing group shows its old
// content below a line that runs down its outline, the new content above it, so the two never overlap). New panels
// are drawn by shapes in their own look under the old content of their own group only; every later shape and every
// real piece is drawn over it, so old text is never drawn over a new panel. At the end the real pieces take over in
// the frame the shapes go: same box, same fill, same shadow (no edge moves, no brightness changes).
// Left out (see docs/style-guide.md): Overarch's canvas shells (a shape here is a clipped fill under a drop-shadow),
// interrupting from the drawn shapes (a new change or a re-render mid-change ends the running one at rest first),
// the Loading hold and the union-shell hand-over.
const MAXG = 8, BUD = 0.65, NS = 16;
const clampv = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const unionOf = (rs) => { let l = 1e9, t = 1e9, r = -1e9, b = -1e9; for (const q of rs) { l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.left + q.width); b = Math.max(b, q.top + q.height); } return { left: l, top: t, width: Math.max(0, r - l), height: Math.max(0, b - t) }; };
const mapTo = (u, U, F) => ({ left: F.left + (u.left - U.left) / Math.max(1, U.width) * F.width, top: F.top + (u.top - U.top) / Math.max(1, U.height) * F.height, width: u.width / Math.max(1, U.width) * F.width, height: u.height / Math.max(1, U.height) * F.height });
// F with every edge kept within TRAVEL px of R's same edge (nothing is drawn farther than that from where it ends)
const within = (F, R) => {
  const k = (v, lo, hi) => Math.min(Math.max(v, lo), hi), Rr = R.left + R.width, Rb = R.top + R.height;
  const l = k(F.left, R.left - TRAVEL, Rr + TRAVEL), t = k(F.top, R.top - TRAVEL, Rb + TRAVEL);
  const r = k(F.left + F.width, R.left - TRAVEL, Rr + TRAVEL), b = k(F.top + F.height, R.top - TRAVEL, Rb + TRAVEL);
  return { left: Math.min(l, r), top: Math.min(t, b), width: Math.abs(r - l), height: Math.abs(b - t) };
};
// boxes side by side at about the same top and height are one group; the two neighbouring groups with the fewest
// boxes merge until there are at most MAXG (95-motion.js groupsOf)
export function groupsOf(list) {
  const gs = [];
  list.forEach((a, i) => {
    const g = gs[gs.length - 1];
    if (g && g.last === i - 1 && Math.abs(g.top - a.r.top) <= 6 && Math.abs(g.h - a.r.height) <= Math.max(24, 0.3 * g.h)) { g.m.push(i); g.last = i; } else gs.push({ m: [i], top: a.r.top, h: a.r.height, last: i });
  });
  while (gs.length > MAXG) {
    let best = 0, bc = 1e18;
    for (let k = 0; k + 1 < gs.length; k++) { const c = gs[k].m.length + gs[k + 1].m.length; if (c < bc) { bc = c; best = k; } }
    const b = gs.splice(best + 1, 1)[0];
    gs[best].m.push(...b.m); gs[best].last = b.last;
  }
  for (const g of gs) g.r = unionOf(g.m.map((i) => list[i].r));
  return gs;
}
// the tiles of a group with the gaps between neighbours closed (each takes half of the gap): joined edge to edge
export function closeGaps(rs) {
  return rs.map((a, i) => {
    const ar = a.left + a.width, ab = a.top + a.height;
    let l = a.left, t = a.top, r = ar, b = ab;
    rs.forEach((q, j) => {
      if (j === i) return;
      const qr = q.left + q.width, qb = q.top + q.height, vo = Math.min(ab, qb) - Math.max(a.top, q.top) > 0, ho = Math.min(ar, qr) - Math.max(a.left, q.left) > 0;
      if (vo) { if (qr <= a.left + 0.5 && a.left - qr < 48) l = Math.min(l, (qr + a.left) / 2); if (q.left >= ar - 0.5 && q.left - ar < 48) r = Math.max(r, (q.left + ar) / 2); }
      if (ho) { if (qb <= a.top + 0.5 && a.top - qb < 48) t = Math.min(t, (qb + a.top) / 2); if (q.top >= ab - 0.5 && q.top - ab < 48) b = Math.max(b, (q.top + ab) / 2); }
    });
    return { left: l, top: t, width: r - l, height: b - t };
  });
}
// F kept in the content column col ({left,right}): never wider than it, never past its sides
export function inCol(F, col) {
  if (!F || !col) return F;
  const W = Math.max(1, col.right - col.left), w = Math.min(F.width, W), l = clampv(F.left + (F.width - w) / 2, col.left, col.right - w);
  return { left: l, top: F.top, width: w, height: F.height };
}
// the line a shape o splits out of (or merges into): o collapsed along the axis that faces its neighbour N, at N's
// near edge but at most TRAVEL px past o, in the column; a bud of BUD of its length, centred, so a shape that opens or
// closes changes in width as well as in height (95-motion.js edgeLine, fourteenth pass)
export function edgeLine(o, N, col) {
  const L = edgeLine_(o, N, col);
  if (L.height < 0.5 && L.width > 1) { const w = L.width * BUD; return { left: L.left + (L.width - w) / 2, top: L.top, width: w, height: 0 }; }
  if (L.width < 0.5 && L.height > 1) { const h = L.height * BUD; return { left: L.left, top: L.top + (L.height - h) / 2, width: 0, height: h }; }
  return L;
}
function edgeLine_(o, N, col) {
  if (!N) return inCol(o.height <= o.width ? { left: o.left, top: o.top, width: o.width, height: 0 } : { left: o.left, top: o.top, width: 0, height: o.height }, col);
  const cx = N.left + N.width / 2 - (o.left + o.width / 2), cy = N.top + N.height / 2 - (o.top + o.height / 2);
  const vo = Math.min(o.top + o.height, N.top + N.height) - Math.max(o.top, N.top), ho = Math.min(o.left + o.width, N.left + N.width) - Math.max(o.left, N.left);
  const flat = !(vo > 0 && ho <= 0 ? true : ho > 0 && vo <= 0 ? false : Math.abs(cx) / Math.max(1, o.width) > Math.abs(cy) / Math.max(1, o.height));
  if (flat) {
    const into = N.top < o.top + o.height && N.top + N.height > o.top;
    const y = into ? clampv(N.top + N.height / 2, o.top, o.top + o.height) : clampv(cy > 0 ? N.top : N.top + N.height, o.top - TRAVEL, o.top + o.height + TRAVEL);
    return inCol({ left: o.left, top: y, width: o.width, height: 0 }, col);
  }
  const into = N.left < o.left + o.width && N.left + N.width > o.left;
  const x = into ? clampv(N.left + N.width / 2, o.left, o.left + o.width) : clampv(cx > 0 ? N.left : N.left + N.width, o.left - TRAVEL, o.left + o.width + TRAVEL);
  return inCol({ left: x, top: o.top, width: 0, height: o.height }, col);
}
// how far a shape's content rides with it: the part of the move from F to G that is not a change of size, capped at
// TRAVEL px; returned as the start offset (95-motion.js rideOf)
export function rideOf(F, G) {
  const ex = (c0, w0, c1, w1) => { const d = c0 - c1, k = Math.abs(w0 - w1) / 2; return Math.sign(d) * Math.max(0, Math.abs(d) - k); };
  const dx = ex(F.left + F.width / 2, F.width, G.left + G.width / 2, G.width), dy = ex(F.top + F.height / 2, F.height, G.top + G.height / 2, G.height);
  const k = Math.min(1, TRAVEL / Math.max(1e-9, Math.hypot(dx, dy)));
  return { dx: dx * k, dy: dy * k };
}
// old groups paired with new ones in reading order; then two paths that cross swap their old groups until none cross
// (boxes never pass through each other). Returns for each new group its old index, or -1 (a new group with none)
export function pairGroups(olds, news) {
  const out = news.map((n, i) => (i < olds.length ? i : -1));
  const cx = (r) => [r.left + r.width / 2, r.top + Math.min(r.height, 400) / 2];
  const P = (i) => { const [a, b] = cx(news[i].r), [c, d] = cx(olds[out[i]].r); return [c, d, a, b]; };
  const o = (ax, ay, bx, by, x, y) => Math.sign((bx - ax) * (y - ay) - (by - ay) * (x - ax));
  const crs = (p, q) => o(p[0], p[1], p[2], p[3], q[0], q[1]) * o(p[0], p[1], p[2], p[3], q[2], q[3]) < 0 && o(q[0], q[1], q[2], q[3], p[0], p[1]) * o(q[0], q[1], q[2], q[3], p[2], p[3]) < 0;
  const ord = out.map((j, i) => i).filter((i) => out[i] >= 0);
  for (let pass = 0, better = true; better && pass < 40; pass++) {
    better = false;
    for (let x = 0; x < ord.length; x++) for (let y = x + 1; y < ord.length; y++) { const i = ord[x], m = ord[y]; if (crs(P(i), P(m))) { const t = out[i]; out[i] = out[m]; out[m] = t; better = true; } }
  }
  return out;
}
// the outline samples from F to G (corners r0 -> r1), evenly spaced in time: every edge goes straight
const samples = (F, G, r0, r1) => warpSamples(F, G, r0, r1, NS);
const ins = (v) => px(Math.round(v * 10) / 10);
// clip-path keyframes that cut element box E (in page pixels, zoom z) to samples S, optionally only above (or below)
// a line that runs from the outline's top to its bottom, optionally moved by d(t) = ride * (1 - t)
const OPEN = 20, OPEN_AT = 0.75;
function cutFrames(S0, E, o = {}) {
  const z = o.z || 1, ride = o.ride || { dx: 0, dy: 0 };
  // the line at each sample; where the cut changes between two samples (the outline's top or bottom crosses the line)
  // a frame is added at the crossing, so between frames every edge is straight and nothing pokes past the line
  const lineAt = (s, i) => { const Ls = o.lineS ? o.lineS[i] : s; return o.line ? o.line.top + o.line.height * s.t : Ls.top + Ls.height * s.t; };
  const pts = S0.map((s, i) => ({ s, y: lineAt(s, i) }));
  let P = pts;
  if (o.side) {
    P = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], us = [];
      for (const f of [(q) => q.s.top - q.y, (q) => q.s.top + q.s.height - q.y]) { const fa = f(a), fb = f(b); if (fa * fb < 0) us.push(fa / (fa - fb)); }
      for (const u of us.sort((x, y) => x - y)) {
        if (u < 1e-3 || u > 1 - 1e-3) continue;
        const L = (k) => a.s[k] + (b.s[k] - a.s[k]) * u;
        P.push({ s: { left: L('left'), top: L('top'), width: L('width'), height: L('height'), r: L('r'), t: L('t') }, y: a.y + (b.y - a.y) * u });
      }
      P.push(b);
    }
  }
  return P.map(({ s, y: yL }) => {
    const t = s.t, dx = ride.dx * (1 - t), dy = ride.dy * (1 - t);
    let top = s.top, bot = s.top + s.height;
    if (o.side === 'above') bot = Math.min(bot, yL); else if (o.side === 'below') top = Math.max(top, yL);
    if (bot < top) bot = top;
    const ox = E.left + dx, oy = E.top + dy;
    // new content's outer glow and shadows (a primary button's glow, a pill's drop) reach past its outline: over the
    // last quarter the clip opens by up to OPEN px, so they grow in with the outline instead of appearing in one
    // step at the hand-over
    const g = o.open && t > OPEN_AT ? (OPEN * (t - OPEN_AT)) / (1 - OPEN_AT) : 0;
    // (never past the cut line: the old content is still drawn on its other side)
    const gt = o.side === 'below' ? 0 : g, gb = o.side === 'above' ? 0 : g;
    const it = (top - oy - gt) / z, il = (s.left - ox - g) / z, ib = (oy + E.height - bot - gb) / z, ir = (ox + E.width - s.left - s.width - g) / z;
    const r = (Math.max(0, Math.min(s.r, s.width / 2, (bot - top) / 2)) + g) / z;
    const rr = o.side === 'above' && t < 1 ? `${ins(r)} ${ins(r)} 0px 0px` : o.side === 'below' && t > 0 ? `0px 0px ${ins(r)} ${ins(r)}` : ins(r);
    const k = { clipPath: `inset(${ins(it)} ${ins(ir)} ${ins(ib)} ${ins(il)} round ${rr})`, offset: +t.toFixed(5) };
    if (o.ride) k.translate = `${px(dx / z)} ${px(dy / z)}`;
    return k;
  }).concat(o.open ? [{ ...{ clipPath: `inset(-48px -48px -48px -48px round ${ins(Math.max(0, S0[S0.length - 1].r) / z + 48)})`, offset: 1 }, ...(o.ride ? { translate: '0px 0px' } : {}) }] : []);
}
const NOFILL = /^(transparent|rgba\(0, 0, 0, 0\))$/;
// a piece's look as it is drawn at rest: its fill, corner and shadow (null: no panel of its own, a text piece)
function lookOf(n) {
  const cs = getComputedStyle(n);
  const img = cs.backgroundImage && cs.backgroundImage !== 'none' ? cs.backgroundImage : '';
  const fill = !NOFILL.test(cs.backgroundColor) || !!img;
  const sh = cs.boxShadow && cs.boxShadow !== 'none' ? cs.boxShadow : '';
  if (!fill) return null;
  const bf = cs.backdropFilter && cs.backdropFilter !== 'none' ? cs.backdropFilter : '';
  return { bg: cs.backgroundColor, img, rad: parseFloat(cs.borderTopLeftRadius) || 0, sh, op: +cs.opacity, bf };
}
// box-shadow as drop-shadow filters, so a clipped shape keeps its shadow on its moving outline (95-motion.js outerShadow)
// a computed box-shadow as its parts (the colour may be rgb(), rgba() or color(srgb ...) from a color-mix)
function shadowParts(bs) {
  const out = [];
  for (const s0 of String(bs || '').split(/,(?![^(]*\))/)) {
    const inset = /\binset\b/.test(s0), s = s0.replace(/\binset\b/, '');
    const n = (s.match(/-?[\d.]+px/g) || []).map(parseFloat), c = s.replace(/-?[\d.]+px/g, '').trim();
    if (n.length >= 2 && c) out.push({ inset, x: n[0], y: n[1], blur: n[2] || 0, spread: n[3] || 0, c });
  }
  return out;
}
const isRing = (p) => !p.x && !p.y && !p.blur && p.spread > 0;
function dropOf(bs) {
  // (a ring is no drop-shadow: it is drawn on the shape's moving outline by ringFrames)
  return shadowParts(bs).filter((p) => !p.inset && !isRing(p)).map((p) => `drop-shadow(${p.x}px ${p.y}px ${+(p.blur / 2).toFixed(1)}px ${p.c})`).join(' ');
}
// the panel's hairlines: box-shadow rings with no blur and no offset (the 1 px rim of every card, the blue ring of
// "This device", the red one of the lock card), bottom one first. A drop-shadow cannot draw them.
const ringsOf = (bs) => shadowParts(bs).filter(isRing).reverse();
// the outer soft shadows, and the inset shadows that are not rings (a glass control's top highlight and bottom glow)
const dropsOf = (bs) => shadowParts(bs).filter((p) => !p.inset && !isRing(p));
const insetsOf = (bs) => shadowParts(bs).filter((p) => p.inset && !isRing(p)).map((p) => `inset ${p.x}px ${p.y}px ${p.blur}px ${p.spread}px ${p.c}`).join(', ');
// a rounded outline as polygon points, always the same number (Chromium steps between path() shapes instead of
// gliding, which left the ring half a sample ahead of its fill; polygons with equal point counts glide)
// (12 points a corner: fewer cut into the ring)
const RSEG = 12;
const rrPts = (l, t, w0, h0, r0) => {
  const w = Math.max(0, w0), h = Math.max(0, h0), r = Math.max(0, Math.min(r0, w / 2, h / 2)), out = [];
  const cs = [[l + w - r, t + r, -90], [l + w - r, t + h - r, 0], [l + r, t + h - r, 90], [l + r, t + r, 180]];
  for (const [cx, cy, a0] of cs) for (let i = 0; i <= RSEG; i++) { const a = (a0 + 90 * i / RSEG) * Math.PI / 180; out.push((cx + r * Math.cos(a)).toFixed(2) + 'px ' + (cy + r * Math.sin(a)).toFixed(2) + 'px'); }
  return out;
};
// clip-path keyframes that cut element box E to a ring of width d on the outline samples S (outside it, or inside
// for an inset ring): the band between two rounded outlines, so nothing of it lies over the fill
// (free: the band keeps its width on a sliver too, for the shadow's band, which only bounds where a shadow may show)
function ringFrames(S0, E, d0, inset, free) {
  // every edge and corner goes straight between samples, so a few frames draw the same band as all of them; the
  // early ones are kept, where a sliver clamps its corner and its ring (fewer frames: the first frame comes sooner)
  const S = S0.filter((s, i) => i < 3 || i === 4 || i === 8 || i === S0.length - 1);
  return S.map((s) => {
    const x = s.left - E.left, y = s.top - E.top, d = free ? d0 : Math.min(d0, s.width / 2, s.height / 2);
    const big = inset ? [x, y, s.width, s.height, s.r] : [x - d, y - d, s.width + 2 * d, s.height + 2 * d, s.r > 0 ? s.r + d : 0];
    const small = inset ? [x + d, y + d, s.width - 2 * d, s.height - 2 * d, Math.max(0, s.r - d)] : [x, y, s.width, s.height, s.r];
    const o = rrPts(...big), i = rrPts(...small);
    return { clipPath: `polygon(evenodd, ${[...o, o[0], ...i, i[0]].join(', ')})`, offset: +s.t.toFixed(5) };
  });
}
const zoomOf = (n) => (n && n.currentCSSZoom) || 1;
const SKIPP = 'script,style,template,dialog,link';
const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
function screenBox() {
  const s = pageScroller();
  if (!s || s === document.scrollingElement || s === document.documentElement || s === document.body) return { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  const r = s.getBoundingClientRect();
  return { left: r.left, top: Math.max(0, r.top), right: r.right, bottom: Math.min(innerHeight, r.bottom) };
}
// the pieces of a screen: the shown children of its root, on screen; a wrapper with no panel of its own whose
// children are panels stands for them (the board's account grid, the devices list)
// a box as Chromium paints it: its edges on whole device pixels (a stand-in's clip has no snapping of its own, so a
// shape that ended on the measured, fractional box was drawn half a pixel off and soft, and the real panel took over
// one pixel crisper: the hand-over flicker the film saw on the devices cards and glass buttons)
const laidBox = (n, z = 1) => { const r = n.getBoundingClientRect(), t = String(getComputedStyle(n).translate || 'none').match(/-?[\d.]+(?:e-?\d+)?/g) || [], dx = (+t[0] || 0) * z, dy = (+t[1] || 0) * z; return { left: r.left - dx, top: r.top - dy, width: r.width, height: r.height }; };
const snapR = (r) => { const d = devicePixelRatio || 1, q = (v) => Math.round(v * d) / d, l = q(r.left), t = q(r.top); return { left: l, top: t, width: q(r.left + r.width) - l, height: q(r.top + r.height) - t }; };
// stay: parts of the page that are the same before and after (the row of buttons that was pressed): they are no pieces, and
// what holds them is opened, so that nothing cuts through them
function piecesOf(root, c, stay = []) {
  const holds = (e) => stay.some((s) => s !== e && e.contains(s)), piece = (x) => !x.matches(SKIPP) && !stay.includes(x) && shown(x);
  let lv = [...root.children].filter(piece);
  for (let d = 0; d < 3 || lv.some(holds); d++) {
    let opened = false;
    const next = [];
    for (const e of lv) {
      if (holds(e)) { next.push(...[...e.children].filter(piece)); opened = true; continue; }
      const k = lookOf(e) || d > 2 ? [] : [...e.children].filter(piece);
      if (k.length && k.some(lookOf) && next.length + k.length + lv.length <= 48) { next.push(...k); opened = true; } else next.push(e);
    }
    lv = next;
    if (!opened) break;
  }
  const out = [];
  for (const e of lv) {
    const r = e.getBoundingClientRect();
    if (r.bottom <= c.top || r.top >= c.bottom || r.right <= c.left || r.left >= c.right) continue;
    out.push({ el: e, r: snapR(r), look: lookOf(e), z: zoomOf(e), pos: getComputedStyle(e).position });
    if (out.length >= 40) break;
  }
  return out;
}
// the parts of a view outside its <main> (the board's filter row and ask bar)
const extrasOf = (v) => (v ? [...document.querySelectorAll('[data-view="' + v + '"]:not(html):not(body):not(main):not(a.skip):not(dialog):not(section.panel)')].filter(shown) : []);
const bareIds = (x) => { x.removeAttribute('id'); x.removeAttribute('name'); x.removeAttribute('for'); x.removeAttribute('autofocus'); x.removeAttribute('data-view'); };
const stripIds = (c) => { for (const x of [c, ...c.querySelectorAll('*')]) bareIds(x); };
// the copy of a screen, made from what shows of it: a long board has thousands of nodes below the window, and copying them
// held up the first frame. What shows nowhere is an empty hidden node, and what lies wholly off screen (c) an empty box of its
// size: both stay in their place, so the rest lies as it did. keep: the pieces and what holds them; copies: each node's copy;
// far: gets what lies wholly off screen (parkRows)
function copyScreen(main, keep, c, copies, far = []) {
  const copy = (e) => { const n = e.cloneNode(false); bareIds(n); copies.set(e, n); return n; };
  const fill = (e, n) => {
    for (const k of e.childNodes) {
      if (k.nodeType !== 1) { n.appendChild(k.cloneNode(false)); continue; }
      const m = n.appendChild(copy(k));
      if (!k.getClientRects().length) {
        if (getComputedStyle(k).display === 'contents') fill(k, m); else m.style.setProperty('display', 'none', 'important');
        continue;
      }
      if (!keep.has(k)) {
        const r = k.getBoundingClientRect();
        if ((r.bottom <= c.top || r.top >= c.bottom || r.right <= c.left || r.left >= c.right) && /^(block|flex|grid|flow-root|list-item)$/.test(getComputedStyle(k).display)) {
          const z = zoomOf(k);
          far.push({ el: k, w: r.width / z, h: r.height / z });
          m.style.setProperty('content-visibility', 'hidden');
          m.style.setProperty('contain-intrinsic-size', px(r.width / z) + ' ' + px(r.height / z));
          if (k.hasChildNodes()) m.append(' '); // (still not :empty for the style sheet)
          continue;
        }
      }
      fill(k, m);
    }
  };
  const root = copy(main);
  fill(main, root);
  return root;
}
// ---- a long board comes back with only what shows laid out. Its rows are thousands of nodes, and laying them all out held up
// the first frame of the change to it. When it is left, each card and row wholly off screen keeps its measured size and its
// inside is skipped (parkRows); when it is back, what shows is laid out at once (wakeShown) and the rest after the change, a few
// at a time (wakeInTurn), before anything that waits for the change to end reads or compares a list.
const ROWS = '.account, .session', parked = new Map(); // element -> had a style attribute
let parkKey = '';
const layoutKey = (main) => { const cs = getComputedStyle(main), h = document.documentElement; return [innerWidth, devicePixelRatio, main.clientWidth, zoomOf(main), cs.fontSize, cs.fontFamily, h.className, JSON.stringify({ ...h.dataset, view: '' })].join('|'); };
// measured with the old screen, written once it is hidden (written before, it would cost a layout of its own)
const rowSizes = (main, far) => {
  const rows = far.filter((f) => !parked.has(f.el) && f.el.matches(ROWS)).map((f) => {
    const cs = getComputedStyle(f.el), n = (k) => parseFloat(cs[k]) || 0;
    return { el: f.el, w: f.w - n('paddingLeft') - n('paddingRight') - n('borderLeftWidth') - n('borderRightWidth'), h: f.h - n('paddingTop') - n('paddingBottom') - n('borderTopWidth') - n('borderBottomWidth') };
  });
  return rows.length ? { rows, key: layoutKey(main) } : null;
};
// (only when nothing of them shows any more)
function parkRows(sizes) {
  if (sizes.key !== parkKey) for (const el of [...parked.keys()]) wake(el);
  parkKey = sizes.key;
  for (const { el, w, h } of sizes.rows) {
    parked.set(el, el.hasAttribute('style'));
    el.style.setProperty('contain-intrinsic-size', Math.max(0, w).toFixed(6) + 'px ' + Math.max(0, h).toFixed(6) + 'px');
    el.style.setProperty('content-visibility', 'hidden');
  }
}
// the first time a view shows nothing of it was measured: its rows stand at the least height a row can have, so those that show are
// found in one layout (laid out they only grow, which moves the next ones down, never up into the window)
const ROW_MIN = 40, ROW_FEW = 40, guess = new Set(); // guess: rows without a measured size, also those in a closed fold
function parkFirst(main) {
  const rows = main ? [...main.querySelectorAll('.session')].filter((el) => !parked.has(el)) : [];
  if (rows.length < ROW_FEW) return;
  for (const el of rows) {
    parked.set(el, el.hasAttribute('style'));
    guess.add(el);
    el.style.setProperty('contain-intrinsic-size', '0px ' + ROW_MIN + 'px');
    el.style.setProperty('content-visibility', 'hidden');
  }
  parkKey = layoutKey(main);
}
function wake(el) {
  if (!parked.has(el)) return;
  const had = parked.get(el);
  parked.delete(el);
  guess.delete(el);
  el.style.removeProperty('content-visibility');
  el.style.removeProperty('contain-intrinsic-size');
  if (!had && !el.style.length) el.removeAttribute('style'); // (lists are compared with their attributes)
}
const parkedHere = () => { for (const el of [...parked.keys()]) if (!el.isConnected) wake(el); return [...parked.keys()].filter((el) => el.getClientRects().length); };
const wakeAll = () => { for (const el of [...parkedHere(), ...guess]) wake(el); };
// what of it shows now; all of it when the window, the text size or the like changed since it was measured
function wakeShown(main) {
  if (!parked.size) return;
  const here = parkedHere();
  if (!here.length) return;
  const c = screenBox(), all = main && layoutKey(main) !== parkKey;
  for (const el of all ? here : here.filter((x) => { const r = x.getBoundingClientRect(); return r.bottom > c.top && r.top < c.bottom && r.right > c.left && r.left < c.right; })) wake(el);
}
function wakeInTurn(then) {
  const here = parkedHere(), t = performance.now();
  if (document.hidden) { for (const el of here) wake(el); here.length = 0; }
  while (here.length && performance.now() - t < 6) { const el = here.shift(); wake(el); void el.offsetHeight; }
  if (here.length) setTimeout(() => wakeInTurn(then), 0); else { for (const el of [...guess]) wake(el); then(); }
}
if (HAS_DOC) {
  document.addEventListener('scroll', () => wakeShown(null), { capture: true, passive: true });
  document.addEventListener('keydown', () => { if (parked.size) wakeAll(); }, true); // (a key may move to any row)
}
// before the change: the old screen measured at rest and copied (the copy is laid under the page by morphScreen)
// stay: see piecesOf; such a part keeps showing while the rest changes, and slides if the change moved it
export function snapScreen(main, extras = [], stay = []) {
  if (mode() !== 'full' || !main || !main.isConnected) return null;
  const t0 = performance.now();
  settleScreen();
  if (guess.size) wakeAll(); // (left again before all of it was laid out: the real sizes are needed now)
  stay = stay.filter(shown);
  const c = screenBox(), list = piecesOf(main, c, stay), kept = stay.map((el) => ({ el, r: snapR(el.getBoundingClientRect()) }));
  kept.forEach((k, i) => cancel('kept' + i)); // (measured where they are seen; from here on they are at rest)
  const mr = main.getBoundingClientRect(), cs = getComputedStyle(main);
  const held = new Set(list.map((p) => p.el)), copies = new Map();
  for (const p of list) for (let x = p.el.parentElement; x && x !== main; x = x.parentElement) held.add(x);
  const far = [], clone = copyScreen(main, held, c, copies, far);
  for (const p of list) p.cl = copies.get(p.el);
  const ex = extras.map((n) => { const r = box(n), k = n.cloneNode(true); stripIds(k); return { r, cl: k, look: lookOf(n), cs: getComputedStyle(n) }; });
  return { main, c, list, clone, rows: rowSizes(main, far), mr: { left: mr.left, top: mr.top, width: mr.width }, pad: cs.padding, z: zoomOf(main), ex, kept, t0, ms: performance.now() - t0 };
}
let SCR = null, PROBE = false;
const atRest = [];
// fn runs once the screen change is at rest (now if none runs)
let landing = false; // after a change, while its panels still carry m-notr (two frames) and the parked rows are laid out
export function afterScreen(fn) { if (SCR || landing) atRest.push(fn); else fn(); }
// the same as a promise, for a read whose answer lands while the screen changes: `await screenRest()` before drawing it
export async function screenRest() { while (SCR || landing) await new Promise((done) => atRest.push(done)); }
// what waited runs after this frame; one that finds the next change already running (a quick second click) waits for it too
function runAtRest() {
  if (!atRest.length) return;
  const q = atRest.splice(0);
  setTimeout(() => { for (const fn of q) { try { afterScreen(fn); } catch (e) { fail('after screen', e); } } }, 0);
}
// a running change ends at rest at once (a new change, a resize, or the new screen re-laid while it runs)
export function settleScreen() {
  const s = SCR;
  if (!s) return;
  if (s.dbg && !s.dbg.settledBy && s.pend > 0) s.dbg.settledBy = String(new Error().stack).split('\n').slice(2, 5).join(' | ');
  // (self-test) a stand-in whose run has finished must still show its end pose here, not its unclipped base look
  if (PROBE && s.dbg) s.dbg.unheld = s.items.filter((it) => it.a && it.a.playState === 'finished' && it.n.closest('#m-screen') && (it.kf || []).some((k) => k.offset === 1 && k.clipPath && k.clipPath !== 'none') && getComputedStyle(it.n).clipPath === 'none').length;
  SCR = null;
  cancel('screen');
  // the real panels take over without their CSS transitions for two frames (a fill or shadow must not fade in)
  for (const n of s.bare) { n.classList.add('m-notr'); n.classList.remove('m-bare'); }
  s.layer.remove();
  if (s.mo) s.mo.disconnect();
  window.removeEventListener('resize', settleScreen);
  // what waited (the views' re-reads) runs after these two frames: the hand-over frame shows the new screen exactly as
  // the change ended, and a list compared while its cards still carried m-notr read as changed and was built anew
  landing = true;
  let once = false;
  const land = () => {
    if (once) return;
    once = true;
    for (const n of s.bare) { void getComputedStyle(n).backgroundColor; n.classList.remove('m-notr'); }
    wakeInTurn(() => { landing = false; runAtRest(); });
  };
  requestAnimationFrame(() => requestAnimationFrame(land));
  setTimeout(land, 150); // (no frames come while the window is minimised)
}
// a change that fails while it is built ends at rest at once: nothing bare, no layer, the waiting re-reads run
export function morphScreen(old, main, extras = []) {
  try { const s = morphScreen_(old, main, extras); if (!s) wakeAll(); return s; } catch (e) {
    fail('screen', e);
    wakeAll();
    if (SCR) settleScreen();
    cancel('screen');
    for (const n of document.querySelectorAll('.m-bare')) n.classList.remove('m-bare');
    const l = document.getElementById('m-screen');
    if (l) l.remove();
    runAtRest();
    return null;
  }
}
function morphScreen_(old, main, extras = []) {
  if (!old || !main || mode() !== 'full') { settleScreen(); return null; }
  const m0 = performance.now();
  settleScreen();
  wakeShown(main);
  const c = screenBox(), news = piecesOf(main, c, old.kept.map((k) => k.el));
  if (!news.length && !old.list.length) return null;
  const mr = main.getBoundingClientRect();
  // everything is measured here, before the first write: a look at the page after the layer is in lays it all out at once
  const stays = old.kept.map(({ el: n, r }) => { const q = snapR(n.getBoundingClientRect()), z = zoomOf(n); return { n, dx: (r.left - q.left) / z, dy: (r.top - q.top) / z, on: shown(n) }; });
  const left = old.rows && !old.rows.rows.some((f) => f.el.getClientRects().length);
  // the parts of the new view outside its main (the board's filter row and ask bar) open out of their middle line
  const had = new Set(old.ex.map((x) => x.cl.className));
  for (const { n, r } of extras.filter((n) => !had.has(n.className)).map((n) => ({ n, r: box(n) }))) {
    clipRun('screen-x', n, { left: r.left + r.width * (1 - BUD) / 2, top: r.top + r.height / 2, width: r.width * BUD, height: 0 }, { duration: T.warp, still: true, r0: 0 });
  }
  const col = { left: Math.max(c.left, Math.min(mr.left, old.mr.left)), right: Math.min(c.right, Math.max(mr.right, old.mr.left + old.mr.width)) };
  const layer = document.createElement('div');
  layer.id = 'm-screen';
  layer.setAttribute('aria-hidden', 'true');
  layer.inert = true;
  const root = old.clone, set = (n, k, v) => n.style.setProperty(k, v);
  set(root, 'position', 'absolute'); set(root, 'margin', '0'); set(root, 'box-sizing', 'border-box'); set(root, 'padding', old.pad);
  set(root, 'left', px(old.mr.left / old.z)); set(root, 'top', px(old.mr.top / old.z)); set(root, 'width', px(old.mr.width / old.z));
  layer.appendChild(root);
  const s = { layer, bare: [], items: [], pend: 0, armed: false, t0: performance.now(), main, news };
  // every part of the old screen that is not a piece is gone at once (it is off screen or a gap between pieces)
  for (const n of root.querySelectorAll('*')) n.classList.add('m-off');
  for (const p of old.list) if (p.cl) { for (let x = p.cl; x && x !== root; x = x.parentElement) x.classList.remove('m-off'); for (const y of p.cl.querySelectorAll('*')) y.classList.remove('m-off'); }
  const end = () => { if (--s.pend <= 0 && s.armed && SCR === s) settleScreen(); };
  const go = (n, fr, kind, extra) => {
    s.pend++;
    const a = run('screen', n, fr, { duration: T.warp, still: true, hold: true, onEnd: end });
    s.items.push(Object.assign({ n, kind, a, kf: fr }, extra));
  };
  let z = 1;
  const close = (p, L, zi, line, lineS) => {
    // an old piece nothing took (or one that was farther than TRAVEL): its copy, in its own look, closes into L where it stands
    if (!p.cl) return;
    set(p.cl, 'position', p.pos === 'static' ? 'relative' : p.pos); set(p.cl, 'z-index', String(zi));
    go(p.cl, cutFrames(samples(p.r, L, p.look ? p.look.rad : 0, 0), p.r, { z: p.z, side: line || lineS ? 'below' : null, line, lineS }), 'leave', { E: p.r, z: p.z, side: line || lineS ? 'below' : null });
  };
  const og = groupsOf(old.list), ng = groupsOf(news);
  const pr = pairGroups(og, ng), taken = new Set();
  const nearNew = (r, skip) => { let k = -1, bd = 1e18; const cx = r.left + r.width / 2, cy = r.top + Math.min(r.height, 400) / 2; ng.forEach((g, i) => { if (i === skip) return; const dd = (g.r.left + g.r.width / 2 - cx) ** 2 + (g.r.top + Math.min(g.r.height, 400) / 2 - cy) ** 2; if (dd < bd) { bd = dd; k = i; } }); return k >= 0 ? ng[k].r : null; };
  const plans = ng.map((g, i) => {
    const j = pr[i];
    if (j < 0) return { g, F: edgeLine(g.r, nearNew(g.r, i), col), old: null };
    const O = og[j].r, F = inCol(pull(O, g.r, TRAVEL), col), G = g.r;
    const far = Math.abs(F.left - O.left) > 1 || Math.abs(F.top - O.top) > 1 || F.left < G.left - TRAVEL - 1 || F.top < G.top - TRAVEL - 1 || F.left + F.width > G.left + G.width + TRAVEL + 1 || F.top + F.height > G.top + G.height + TRAVEL + 1;
    if (far) return { g, F: edgeLine(G, nearNew(G, i), col), old: null, far: j };
    taken.add(j);
    return { g, F, old: og[j] };
  });
  // a leaving old group and the opening new groups it overlaps share one line that runs down all of them: the old
  // shows only below it, the new only above it, so new text is never drawn over old text
  const up = og.map((g, j) => j), root_ = (k) => (up[k] === k ? k : (up[k] = root_(up[k])));
  const ov = (a, b) => Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left) > 0.5 && Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top) > 0.5;
  const nOf = plans.map(() => -1);
  plans.forEach((pl, i) => {
    if (pl.old) return;
    og.forEach((g, j) => { if (taken.has(j) || !ov(g.r, pl.g.r)) return; if (nOf[i] < 0) nOf[i] = root_(j); else up[root_(j)] = root_(nOf[i]); });
  });
  const lines = new Map();
  plans.forEach((pl, i) => { if (nOf[i] < 0) return; const k = root_(nOf[i]); lines.set(k, unionOf([...(lines.has(k) ? [lines.get(k)] : []), pl.g.r])); });
  og.forEach((g, j) => { if (taken.has(j)) return; const k = root_(j); if (lines.has(k)) lines.set(k, unionOf([lines.get(k), g.r])); });
  const lineOf = (k) => { const U = lines.get(k); return U && { top: U.top, height: Math.min(U.height, c.bottom - U.top) }; };
  const areaOf = (a, b) => Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
  plans.forEach((pl) => { if (pl.old) pl.OS = samples(pl.F, pl.g.r, 0, 0); });
  const pairedLine = (r) => { let best = null, ba = 0.5; for (const pl of plans) if (pl.old) { const a = areaOf(r, pl.g.r); if (a > ba) { ba = a; best = pl.OS; } } return best; };
  plans.forEach((pl, i) => { if (nOf[i] >= 0) pl.line = lineOf(root_(nOf[i])); });
  // old groups that leave go first (under every new shape)
  og.forEach((g, j) => {
    if (taken.has(j)) return;
    const L = edgeLine(g.r, nearNew(g.r, -1), col), line = lineOf(root_(j)), lineS = line ? null : pairedLine(g.r);
    for (const i of g.m) { const p = old.list[i]; close(p, mapTo(p.r, g.r, L), z, line, lineS); }
  });
  for (const x of old.ex) {
    const L = { left: x.r.left + x.r.width * (1 - BUD) / 2, top: x.r.top + x.r.height / 2, width: x.r.width * BUD, height: 0 };
    set(x.cl, 'position', 'absolute'); set(x.cl, 'margin', '0'); set(x.cl, 'transform', 'none'); set(x.cl, 'translate', 'none'); set(x.cl, 'right', 'auto'); set(x.cl, 'bottom', 'auto'); set(x.cl, 'box-sizing', 'border-box');
    set(x.cl, 'left', px(x.r.left)); set(x.cl, 'top', px(x.r.top)); set(x.cl, 'width', px(x.r.width)); set(x.cl, 'height', px(x.r.height)); set(x.cl, 'z-index', String(z));
    layer.appendChild(x.cl);
    go(x.cl, cutFrames(samples(x.r, L, x.look ? x.look.rad : 0, 0), x.r), 'leave', { E: x.r, z: 1 });
  }
  z++;
  for (const pl of plans) {
    const g = pl.g, tiles = g.m.map((i) => news[i]), joined = closeGaps(tiles.map((p) => p.r));
    const zs = ++z, zo = ++z, OS = pl.OS || null;
    tiles.forEach((p, k) => {
      const F = within(mapTo(joined[k], g.r, pl.F), p.r), R = p.r, lk = p.look, zf = p.z;
      const S = samples(F, R, Math.min(lk ? lk.rad : 0, F.height / 2, F.width / 2), lk ? lk.rad : 0);
      if (lk) {
        // the panel's shape, in its own look, under the old content of its own group and over everything before it
        const U = unionOf([F, R]), w = document.createElement('div'), f = document.createElement('i');
        w.className = 'm-shape';
        set(w, 'left', px(U.left)); set(w, 'top', px(U.top)); set(w, 'width', px(U.width)); set(w, 'height', px(U.height)); set(w, 'z-index', String(zs));
        const fade = (n) => { if (lk.op < 1) set(n, 'opacity', String(lk.op)); };
        // drawn in the panel's own paint order, so its last frame is the panel at rest (a glass control's look is
        // mostly its backdrop filter and inset light): what lies behind, through its backdrop filter (<s>); its outer
        // shadows, only outside its outline, as box-shadow draws them (<u>: an opaque copy of the outline casts them
        // at full strength, the band around the outline keeps only the shadow); its fill (<i>); its inset shadows
        // (<em>, on its own box under the moving outline); its rings (<b>). The wrapper has no filter: a filter would
        // make it the backdrop root and the backdrop filter would see nothing.
        if (lk.bf) {
          const bd = document.createElement('s');
          set(bd, 'backdrop-filter', lk.bf); set(bd, '-webkit-backdrop-filter', lk.bf); fade(bd);
          w.appendChild(bd);
          go(bd, cutFrames(S, U), 'backdrop', { el: p.el });
        }
        const drops = dropsOf(lk.sh);
        if (drops.length) {
          const ext = Math.ceil(Math.max(...drops.map((q) => Math.abs(q.x) + Math.abs(q.y) + 1.5 * q.blur)) * zf) + 2;
          const u = document.createElement('u'), m = document.createElement('i');
          set(u, 'inset', px(-ext)); set(u, 'filter', dropOf(lk.sh)); fade(u);
          u.appendChild(m);
          w.appendChild(u);
          const Eu = { left: U.left - ext, top: U.top - ext, width: U.width + 2 * ext, height: U.height + 2 * ext };
          go(m, cutFrames(S, Eu), 'dropfill', { el: p.el });
          go(u, ringFrames(S, Eu, ext, false, true), 'drop', { el: p.el });
        }
        set(f, 'background-color', lk.bg);
        if (lk.img) set(f, 'background-image', lk.img);
        fade(f);
        w.appendChild(f);
        layer.appendChild(w);
        go(f, cutFrames(S, U), 'shape', { E: U, z: 1, R, look: lk, el: p.el, zs });
        const insets = insetsOf(lk.sh);
        if (insets) {
          const e = document.createElement('em');
          set(e, 'left', px(R.left - U.left)); set(e, 'top', px(R.top - U.top)); set(e, 'width', px(R.width)); set(e, 'height', px(R.height));
          set(e, 'border-radius', px(lk.rad)); set(e, 'box-shadow', insets); fade(e);
          w.appendChild(e);
          go(e, cutFrames(S, R), 'inset', { el: p.el });
        }
        // (the self-test checks every part of the panel's look was drawn: drawn)
        s.items.find((x) => x.n === f).drawn = { bf: lk.bf, insets, drops: drops.length, img: lk.img };
        // its hairline rings ride the same outline on the same clock, so the real panel takes over with nothing new
        for (const g of ringsOf(lk.sh)) {
          const d = g.spread * zf, pad = Math.ceil(d) + 1, b = document.createElement('b');
          set(b, 'inset', px(-pad)); set(b, 'background-color', g.c);
          if (lk.op < 1) set(b, 'opacity', String(lk.op));
          w.appendChild(b);
          const Er = { left: U.left - pad, top: U.top - pad };
          go(b, ringFrames(S, Er, d, g.inset), 'ring', { el: p.el, E: Er, d, inset: g.inset });
        }
        p.el.classList.add('m-bare');
        s.bare.push(p.el);
      }
      const side = pl.old || pl.line ? 'above' : null;
      go(p.el, cutFrames(S, R, { z: zf, side, line: pl.line, lineS: OS, ride: rideOf(F, R), open: true }), 'new', { E: R, z: zf, R, side, ride: rideOf(F, R), text: !lk, group: zs });
    });
    if (!pl.old) continue;
    // the old content of this group: shown below a line that runs down the group's outline, in the group's outline
    const hasShape = tiles.some((p) => p.look);
    for (const i of pl.old.m) {
      const p = old.list[i];
      if (!p.cl) continue;
      if (hasShape) p.cl.classList.add('m-bare');
      set(p.cl, 'position', p.pos === 'static' ? 'relative' : p.pos); set(p.cl, 'z-index', String(zo));
      go(p.cl, cutFrames(OS, p.r, { z: p.z, side: 'below' }), 'old', { E: p.r, z: p.z, side: 'below', group: zs });
    }
  }
  document.body.appendChild(layer);
  stays.forEach(({ n, dx, dy, on }, i) => {
    if (on && (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5)) run('kept' + i, n, [{ transform: `translate(${px(dx)},${px(dy)})` }, { transform: 'none' }], { duration: T.warp, still: true });
  });
  // (the page clock, not the timeline's: that one stands still while nothing is drawn)
  // started one frame back, so the first frame painted after the click already moves (EASE starts slowly: < 1 %)
  const now = performance.now() - 16;
  for (const it of s.items) if (it.a) it.a.startTime = now;
  firstFrames(s, now);
  s.dbg = { plans: plans.map((pl) => (pl.old ? 'morph' : 'open')), snapMs: +old.ms.toFixed(1), swapMs: +(m0 - old.t0 - old.ms).toFixed(1), morphMs: +(performance.now() - m0).toFixed(1), root }; // (root: the self-test counts the copied nodes after the change, not in it)
  if (left) parkRows(old.rows);
  SCR = s;
  s.armed = true;
  if (s.pend <= 0) { settleScreen(); return null; }
  // the new screen re-laid while it changes (data arriving): end at rest rather than draw shapes in the wrong place
  s.mo = new MutationObserver(() => requestAnimationFrame(() => {
    if (SCR !== s) return;
    // (a riding piece is moved by the change's own translate run: that is taken off, it is no re-layout)
    for (const p of news) { const r = laidBox(p.el, p.z); if (!p.el.isConnected || Math.abs(r.left - p.r.left) > 1 || Math.abs(r.top - p.r.top) > 1 || Math.abs(r.width - p.r.width) > 1 || Math.abs(r.height - p.r.height) > 1) { s.dbg.settledBy = p.el.tagName + '.' + p.el.className + ' ' + p.el.isConnected + ' ' + JSON.stringify([p.r, r]); settleScreen(); return; } }
  }));
  s.mo.observe(main, { childList: true, subtree: true, characterData: true });
  window.addEventListener('resize', settleScreen);
  return s;
}
// a frame carries the time it was due, not the time it is drawn: after 30 ms of building the change its first frame is
// dated before the start, stood still, and the change was seen one frame late. So the first frame drawn is put 16 ms into
// the change and the next one 33 ms, whatever they are dated; from then on it is the page's clock. Every run on the
// change's clock moves along (the tab lens, the gear), so there stays one clock.
function firstFrames(s, start) {
  let at = start;
  const put = (ms) => {
    const to = document.timeline.currentTime - ms;
    for (const l of chans.values()) for (const rec of l) if (rec.a && rec.a.playState === 'running' && Math.abs(rec.a.startTime - at) < 0.5) rec.a.startTime = to;
    at = to;
  };
  const gone = () => document.timeline.currentTime - at;
  requestAnimationFrame(() => {
    if (SCR !== s || gone() >= 16) return;
    put(16);
    requestAnimationFrame(() => { if (SCR === s && gone() > 33 && gone() < 120) put(33); });
  });
}
// in reduced motion a new screen comes in with a short fade (95-motion.js: 120 ms)
export function screenFade(main) { if (main && mode() === 'reduced') run('screen', main, [{ opacity: 0 }, { opacity: 1 }], { duration: T.fade }); }

// ---------- the hidden motion self-test (desktop/hub_app.py --selftest motion): window.__hubMotion.test() ----------
// Drives tab and Settings changes on this page (no request other than the views' own reads; nothing is sent, started
// or decided) and measures every frame of each change from the drawn outlines (computed clip-path and translate):
// hand-over jump (the last drawn frame against the rest, <= 1 px), old content drawn over a new panel (<= 60 px2 a
// frame), new text drawn over old text (<= 60 px2), travel (<= 40 px outside the box a shape ends as), one clock (one
// start time, one duration), the panels' look at the hand-over (the shape draws every part of the panel's look),
// nothing left over, the first moved frame of a warm change (<= 50 ms after the click), and after the hand-over: no
// stand-in in its base look, each panel's look unchanged for 8 frames, no CSS transition, no unchanged node rebuilt,
// no disabled/hidden/class attribute changed and back.
const parseInset = (cp) => {
  const m = /inset\(([^)]*?)(?:\s+round[^)]*)?\)/.exec(cp || '');
  if (!m) return null;
  const v = m[1].trim().split(/\s+/).map(parseFloat);
  const t = v[0], r = v.length > 1 ? v[1] : t, b = v.length > 2 ? v[2] : t, l = v.length > 3 ? v[3] : r;
  return { t, r, b, l };
};
function drawnOf(it, k) {
  // (the parts of a shape other than its fill and rings follow its fill's outline and are not measured)
  if (!it.E) return null;
  const cs = k || getComputedStyle(it.n), q = parseInset(cs.clipPath);
  if (!q) return null;
  const tr = cs.translate && cs.translate !== 'none' ? cs.translate.split(/\s+/).map(parseFloat) : [0, 0];
  const z = it.z || 1, E = it.E, ox = E.left + (tr[0] || 0) * z, oy = E.top + (tr[1] || 0) * z;
  const left = ox + q.l * z, top = oy + q.t * z, right = ox + E.width - q.r * z, bottom = oy + E.height - q.b * z;
  return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top), tx: (tr[0] || 0) * z, ty: (tr[1] || 0) * z };
}
// overlap in px2, with half a pixel off each side (clip insets are rounded to a tenth of a pixel; a shared line is no overlap)
const shrink = (a) => a && { left: a.left + 0.5, top: a.top + 0.5, width: a.width - 1, height: a.height - 1 };
const ovl = (a0, b0, a = shrink(a0), b = shrink(b0)) => (a && b && a.width > 0 && b.width > 0 && a.height > 0 && b.height > 0 ? Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top)) : 0);
// the part of a drawn clip d that lies on its piece's own box E, where it rides now
const inked = (d, E) => { const l = Math.max(d.left, E.left + d.tx), t = Math.max(d.top, E.top + d.ty); return { left: l, top: t, width: Math.max(0, Math.min(d.left + d.width, E.left + d.tx + E.width) - l), height: Math.max(0, Math.min(d.top + d.height, E.top + d.ty + E.height) - t) }; };
const outside = (d, R) => Math.max(0, R.left - d.left, d.left + d.width - R.left - R.width, R.top - d.top, d.top + d.height - R.top - R.height);
// which views' parts are drawn now; right is one <main>, the current view's, and no part of any other view
function viewsShown() {
  const cur = currentView();
  const live = (n) => !n.closest('#m-screen') && getComputedStyle(n).display !== 'none';
  return {
    view: cur, path: location.pathname,
    mains: [...document.querySelectorAll('main.shell')].filter(live).map((m) => m.dataset.view || '?'),
    stray: [...document.querySelectorAll('[data-view]')].filter((n) => n !== document.documentElement && n.dataset.view !== cur && live(n)).map((n) => n.dataset.view + ':' + n.tagName.toLowerCase()),
    ready: Object.fromEntries(Object.keys(VPATH).map((v) => [v, VS.has(v) ? VS.get(v).state : 'none'])),
  };
}
const viewsWrong = (want) => { const w = viewsShown(); return w.view !== want || w.mains.join() !== want || w.stray.length ? JSON.stringify([w.view, w.mains, w.stray]) : null; };
async function motionTest() {
  const res = { ok: true, fails: [], numbers: {}, changes: [], mode: mode() };
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fail = (m) => { res.ok = false; res.fails.push(m); };
  PROBE = true;
  try {
    const t1 = performance.now();
    preloadViews();
    while (Object.keys(VPATH).some((v) => !viewReady(v)) && performance.now() - t1 < 20000) await sleep(200);
    if (Object.keys(VPATH).some((v) => !viewReady(v))) fail('views not loaded ahead: ' + JSON.stringify([...VS].map(([k, s]) => [k, s.state])));
    if (mode() !== 'full') fail('motion mode is ' + mode());
    // the layer under the page must be seen: nothing between it and the canvas may paint a fill
    const under = [document.documentElement, pageScroller(), viewMain()].filter((n) => n && n !== document.body && n !== document.scrollingElement);
    for (const n of under) if (!NOFILL.test(getComputedStyle(n).backgroundColor)) fail('a fill over the change layer: ' + (n.id || n.tagName));
    if (settingsOpen()) closeSettings(false);
    if (currentView() !== 'board') { showView('board'); await sleep(T.warp + 300); }
    { const w = viewsWrong('board'); if (w) fail('board: other views drawn too ' + w); }
    // every tab once cold (each change copies its screen for the first time), then the warm rounds
    const steps = ['usage', 'devices', 'audit', 'board', 'settings-open', 'settings-close', 'usage', 'devices', 'board', 'settings-open', 'settings-close'];
    let k = 0;
    for (const name of steps) {
      const warm = k++ >= 6;
      settleScreen();
      await sleep(T.warp + 250);
      await raf();
      // out of the frame again: a click is a task of its own. Begun inside a frame's callback, the change was first painted
      // by that same frame, unseen by this test, and the time of the frame after it was read as the first
      await sleep(0);
      const rec = { name, warm, firstMoveMs: null, frames: 0, items: 0, shapes: 0, clocks: 0, durations: [], handoverPx: 0, travelPx: 0, rideMaxPx: 0, oldOverNewPx2: 0, textOverOldPx2: 0, lookDiff: 0, left: 0 };
      const t0 = performance.now();
      if (name === 'settings-open') openSettings(); else if (name === 'settings-close') closeSettings(false); else showView(name);
      const s = SCR;
      if (!s) { rec.noMorph = true; res.changes.push(rec); fail(name + ': no screen change ran'); continue; }
      // what changes in the page from the hand-over on (records delivered while the change runs are its own)
      const muts = [], mo = new MutationObserver((l) => { if (SCR !== s) muts.push(...l); });
      mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ['disabled', 'hidden', 'class'] });
      rec.items = s.items.length;
      rec.plan = s.dbg;
      rec.shapes = s.items.filter((it) => it.kind === 'shape').length;
      let last = null;
      while (SCR === s) {
        await raf();
        if (SCR !== s) break;
        rec.frames++;
        { const a0 = s.items.find((it) => it.a); const tn = performance.now(); if (rec.frames <= 4 || !rec.fr) (rec.fr = rec.fr || []).push([+(tn - t0).toFixed(1), a0 && a0.a.currentTime != null ? +a0.a.currentTime.toFixed(1) : null]); rec.gapMax = Math.max(rec.gapMax || 0, tn - (rec._tl || tn)); rec._tl = tn; rec.lastP = a0 ? +(a0.a.effect.getComputedTiming().progress || 0).toFixed(3) : null; }
        if (rec.firstMoveMs == null && s.items.some((it) => it.a && it.a.currentTime > 0)) {
          rec.firstMoveMs = +(performance.now() - t0).toFixed(1);
          rec.clocks = new Set(s.items.filter((it) => it.a).map((it) => Math.round(it.a.startTime))).size;
          rec.durations = [...new Set(s.items.filter((it) => it.a).map((it) => it.a.effect.getTiming().duration))];
          // the runs set off beside the change (the tab lens, the gear's turn and colour) run on its clock
          const a0 = s.items.find((it) => it.a).a;
          rec.offClock = 0;
          for (const c of ['lens', 'gear', 'gear-c']) for (const r of chans.get(c) || []) if (r.a && r.a.playState === 'running' && Math.abs(r.a.startTime - a0.startTime) > 0.5) { rec.offClock++; rec.offClockAt = c + ' ' + (r.a.startTime - a0.startTime).toFixed(1) + ' ms'; }
        }
        // a write that moves nothing (a poll putting back the same text) must not end the change
        if (rec.frames === 6) { const h = viewMain() && viewMain().querySelector('h1'); if (h) h.textContent = h.textContent; }
        const D = s.items.map((it) => ({ it, d: drawnOf(it) }));
        let oo = 0, to = 0;
        for (const { it, d } of D) {
          if (!d) continue;
          if ((it.kind === 'shape' || it.kind === 'new') && d.width > 0.5 && d.height > 0.5 && it.R && it.a && (it.a.effect.getComputedTiming().progress || 0) < 0.999) {
            const o = outside(d, it.R);
            if (o > rec.travelPx) { rec.travelPx = o; rec.travelAt = { kind: it.kind, R: it.R, d, p: it.a.effect.getComputedTiming().progress, tag: (it.el || it.n).tagName + '.' + (it.el || it.n).className }; }
          }
          if (it.kind === 'new') rec.rideMaxPx = Math.max(rec.rideMaxPx, Math.hypot(d.tx, d.ty));
        }
        // a ring lies on its fill's outline in every frame (its drawn outer points against the fill's drawn box)
        for (const { it } of D) {
          if (it.kind !== 'ring' || !it.a) continue;
          const sh = D.find((e) => e.it.kind === 'shape' && e.it.el === it.el && e.d);
          const pts = (getComputedStyle(it.n).clipPath.match(/-?[\d.]+px\s+-?[\d.]+px/g) || []).slice(0, 4 * (RSEG + 1)).map((q) => q.split(/\s+/).map(parseFloat));
          if (!sh || !pts.length) { rec.ringGapPx = Math.max(rec.ringGapPx || 0, 99); continue; }
          const xs = pts.map((q) => q[0] + it.E.left), ys = pts.map((q) => q[1] + it.E.top), f = sh.d;
          // each side's outer edge lies on the fill's edge or up to the ring's width outside it (a sliver's ring is thinner)
          const de = it.inset ? 0 : it.d, off = (o) => Math.max(0, -o, o - de);
          rec.ringGapPx = Math.max(rec.ringGapPx || 0, off(f.left - Math.min(...xs)), off(f.top - Math.min(...ys)), off(Math.max(...xs) - f.left - f.width), off(Math.max(...ys) - f.top - f.height));
        }
        // old content of group G is drawn over the shapes of groups before it only (later shapes and every real piece cover it)
        for (const { it, d } of D) {
          if (!d || (it.kind !== 'old' && it.kind !== 'leave')) continue;
          for (const e of D) {
            if (!e.d) continue;
            if (e.it.kind === 'shape' && it.kind === 'old' && e.it.zs < it.group) oo += ovl(d, e.d);
            // (its text, not its clip: over the last quarter the clip opens past the piece, for a glow, and the text of a
            // piece never lies outside its own box)
            if (e.it.kind === 'new' && e.it.text) { const v = ovl(d, inked(e.d, e.it.E)); to += v; if (v > (rec._tw || 0)) { rec._tw = v; rec.textAt = { old: it.n.tagName + '.' + it.n.className, oldSide: it.side || null, od: d, nw: e.it.n.tagName + '.' + e.it.n.className, side: e.it.side, nd: e.d, p: +(e.it.a.effect.getComputedTiming().progress || 0).toFixed(3) }; } }
          }
        }
        rec.oldOverNewPx2 = Math.max(rec.oldOverNewPx2, Math.round(oo));
        rec.textOverOldPx2 = Math.max(rec.textOverOldPx2, Math.round(to));
        last = D;
      }
      // measured as the change ends, before anything the view re-reads afterwards (afterScreen) is laid out: the pose
      // each run ends on (its last frame before the open one) against the real piece at rest; and, for information, the
      // last frame this page drew (a stalled frame can land short of the end: lastP)
      const endK = (it) => { const ks = it.kf || []; const i = ks.findIndex((x) => x.offset === 1); return i >= 0 ? ks[i] : null; };
      for (const { it, d: dl } of last || []) {
        const k = endK(it), d = k ? drawnOf(it, { clipPath: k.clipPath, translate: k.translate || 'none' }) : null;
        if (!d) continue;
        if (it.kind === 'shape' && it.el && it.el.isConnected) {
          const r = it.el.getBoundingClientRect();
          rec.handoverPx = Math.max(rec.handoverPx, Math.abs(d.left - r.left), Math.abs(d.top - r.top), Math.abs(d.left + d.width - r.right), Math.abs(d.top + d.height - r.bottom));
          // and exactly on the device pixels the real panel is painted on (a clip does not snap by itself)
          const q = snapR(r);
          rec.snapPx = Math.max(rec.snapPx || 0, Math.abs(d.left - q.left), Math.abs(d.top - q.top), Math.abs(d.left + d.width - q.left - q.width), Math.abs(d.top + d.height - q.top - q.height));
          if (dl) rec.lastFramePx = Math.max(rec.lastFramePx || 0, Math.abs(dl.left - r.left), Math.abs(dl.top - r.top), Math.abs(dl.left + dl.width - r.right), Math.abs(dl.top + dl.height - r.bottom));
          // every hairline ring the panel has at rest was drawn on its shape during the change
          const rings = ringsOf(getComputedStyle(it.el).boxShadow).length, had = s.items.filter((x) => x.kind === 'ring' && x.el === it.el && x.a).length;
          rec.rings = (rec.rings || 0) + had;
          if (rings !== had) { rec.lookDiff++; rec.lookAt = [it.el.tagName + '.' + it.el.className, 'rings', rings, had]; }
          else if (getComputedStyle(it.el).backgroundColor !== it.look.bg || +getComputedStyle(it.el).opacity !== it.look.op) { rec.lookDiff++; rec.lookAt = [it.el.tagName + '.' + it.el.className, it.look.bg, getComputedStyle(it.el).backgroundColor, it.look.op, getComputedStyle(it.el).opacity]; }
          else {
            // and every other part of its look: its backdrop filter, sheen, inset light and outer shadows (a glass
            // control drawn without them brightened in one step as the change ended)
            const cs = getComputedStyle(it.el), dr = it.drawn || {};
            const real = { bf: cs.backdropFilter && cs.backdropFilter !== 'none' ? cs.backdropFilter : '', insets: insetsOf(cs.boxShadow), drops: dropsOf(cs.boxShadow).length, img: cs.backgroundImage && cs.backgroundImage !== 'none' ? cs.backgroundImage : '' };
            const off = Object.keys(real).filter((q) => real[q] !== (dr[q] == null ? '' : dr[q]));
            if (off.length) { rec.lookDiff++; rec.lookAt = [it.el.tagName + '.' + it.el.className, off.join(',')]; }
          }
        }
        if (it.kind === 'new' && it.n.isConnected) {
          // the content's place: its ride on the last drawn frame against where it is at rest
          const r = it.n.getBoundingClientRect();
          rec.handoverPx = Math.max(rec.handoverPx, Math.abs(it.E.left + d.tx - r.left), Math.abs(it.E.top + d.ty - r.top));
          if (dl) rec.lastFramePx = Math.max(rec.lastFramePx || 0, Math.abs(it.E.left + dl.tx - r.left), Math.abs(it.E.top + dl.ty - r.top));
        }
      }
      // after the hand-over:
      // each panel keeps the look it took over with in the next frames, no CSS transition runs, and the views'
      // re-reads touch nothing that does not change (no list rebuilt the same, no button disabled and back)
      rec.unheld = (s.dbg && s.dbg.unheld) || 0;
      const panels = s.items.filter((it) => it.kind === 'shape' && it.el && it.el.isConnected).map((it) => it.el);
      const lookStr = (q) => { const c = getComputedStyle(q); return [c.backgroundColor, c.backgroundImage, c.backdropFilter, c.boxShadow, c.opacity].join(' | '); };
      const look0 = panels.map(lookStr);
      rec.lookAfter = 0; rec.transAfter = 0;
      for (let i = 0; i < 8; i++) {
        await raf();
        panels.forEach((q, j) => { if (q.isConnected && lookStr(q) !== look0[j]) { rec.lookAfter++; rec.lookAfterAt = [q.tagName + '.' + q.className, i, look0[j], lookStr(q)]; } });
        const tr = document.getAnimations().filter((a) => typeof CSSTransition !== 'undefined' && a instanceof CSSTransition && a.playState === 'running');
        if (tr.length > rec.transAfter) { rec.transAfter = tr.length; rec.transAt = tr.slice(0, 3).map((a) => (a.effect && a.effect.target ? a.effect.target.tagName + '.' + a.effect.target.className : '?') + ':' + a.transitionProperty); }
      }
      rec.handoverPx = +rec.handoverPx.toFixed(2);
      rec.snapPx = +(rec.snapPx || 0).toFixed(3);
      rec.early = s.dbg && s.dbg.settledBy ? s.dbg.settledBy : null;
      rec.lastFramePx = +(rec.lastFramePx || 0).toFixed(2);
      rec.gapMaxMs = +(rec.gapMax || 0).toFixed(1);
      if (s.dbg && s.dbg.root) { const all = [...s.dbg.root.querySelectorAll('*')]; s.dbg.clones = all.length; s.dbg.laid = all.filter((n) => !n.closest('[style*="display: none"],[style*="content-visibility"]')).length; delete s.dbg.root; }
      delete rec.gapMax; delete rec._tl; delete rec._tw; delete rec.fr;
      rec.travelPx = +rec.travelPx.toFixed(1);
      rec.rideMaxPx = +rec.rideMaxPx.toFixed(1);
      await sleep(300);
      mo.disconnect();
      muts.push(...(SCR === s ? [] : mo.takeRecords()));
      rec.rebuilt = 0; rec.blinks = 0;
      for (const m of muts) {
        if (m.type !== 'childList' || !m.removedNodes.length || !m.addedNodes.length) continue;
        const gone = new Map();
        for (const q of m.removedNodes) if (q.nodeType === 1) gone.set(q.outerHTML, (gone.get(q.outerHTML) || 0) + 1);
        for (const q of m.addedNodes) if (q.nodeType === 1 && gone.get(q.outerHTML) > 0) { gone.set(q.outerHTML, gone.get(q.outerHTML) - 1); rec.rebuilt++; rec.rebuiltAt = q.tagName + '.' + q.className + ' in ' + (m.target.id || m.target.tagName); }
      }
      const seq = new Map();
      for (const m of muts) {
        if (m.type !== 'attributes') continue;
        const key = m.target, a = m.attributeName;
        if (!seq.has(key)) seq.set(key, new Map());
        const v = seq.get(key);
        if (!v.has(a)) v.set(a, []);
        v.get(a).push(m.oldValue);
      }
      for (const [q, v] of seq) for (const [a, olds] of v) {
        const now = q.getAttribute(a);
        if (now === olds[0] && olds.some((x) => x !== olds[0])) { rec.blinks++; rec.blinkAt = (q.id || q.tagName + '.' + q.className) + ' ' + a + ' ' + JSON.stringify(olds.slice(0, 4)) + ' -> ' + JSON.stringify(now); }
      }
      // what this change left: its layer, a bare panel, or one of its runs still going or still holding its end pose
      // (a held run that finished must be cancelled at the hand-over: left on, its clip stays on the real content)
      rec.left = document.querySelectorAll('#m-screen, .m-bare, .m-shape').length + s.items.filter((it) => it.a && it.a.playState !== 'idle').length;
      res.changes.push(rec);
      const n = name + (warm ? ' (warm)' : '');
      if (VPATH[name]) { const w = viewsWrong(name); if (w) fail(n + ': not only its own view drawn ' + w); }
      if (rec.handoverPx > 1) fail(n + ': hand-over jump ' + rec.handoverPx + ' px');
      if (rec.snapPx > 0.1) fail(n + ': a shape ends ' + rec.snapPx + ' px off the pixels its panel is painted on');
      if (rec.early) fail(n + ': the change ended before its runs did: ' + rec.early);
      if (rec.offClock) fail(n + ': ' + rec.offClock + ' runs beside the change not on its clock (' + rec.offClockAt + ')');
      if (rec.oldOverNewPx2 > 60) fail(n + ': old content over a new panel ' + rec.oldOverNewPx2 + ' px2');
      if (rec.textOverOldPx2 > 60) fail(n + ': new text over old text ' + rec.textOverOldPx2 + ' px2');
      if (rec.travelPx > 41 || rec.rideMaxPx > 41) fail(n + ': travel ' + rec.travelPx + ' / ride ' + rec.rideMaxPx + ' px');
      if (rec.clocks > 1 || rec.durations.length > 1 || (rec.durations[0] != null && rec.durations[0] !== T.warp)) fail(n + ': not one clock ' + JSON.stringify([rec.clocks, rec.durations]));
      if (rec.lookDiff) fail(n + ': ' + rec.lookDiff + ' panels change look at the hand-over');
      if (rec.ringGapPx > 0.5) fail(n + ': a ring ' + rec.ringGapPx.toFixed(1) + ' px off its fill');
      if (rec.left) fail(n + ': ' + rec.left + ' things left running, holding or bare');
      if (rec.unheld) fail(n + ': ' + rec.unheld + ' stand-ins showed their base look before the hand-over');
      if (rec.lookAfter) fail(n + ': a panel changes look ' + rec.lookAfter + ' times in the 8 frames after the hand-over: ' + JSON.stringify(rec.lookAfterAt));
      if (rec.transAfter) fail(n + ': ' + rec.transAfter + ' CSS transitions run after the hand-over: ' + (rec.transAt || []).join(', '));
      if (rec.rebuilt) fail(n + ': ' + rec.rebuilt + ' unchanged nodes rebuilt after the change: ' + rec.rebuiltAt);
      if (rec.blinks) fail(n + ': ' + rec.blinks + ' attributes change and come back after the change: ' + rec.blinkAt);
      if (warm && (rec.firstMoveMs == null || rec.firstMoveMs > 50)) fail(n + ': first moved frame at ' + rec.firstMoveMs + ' ms');
    }
    const ch = res.changes.filter((c) => !c.noMorph);
    const mx = (f) => Math.max(0, ...ch.map(f));
    res.numbers = { changes: ch.length, handoverMaxPx: mx((c) => c.handoverPx), oldOverNewMaxPx2: mx((c) => c.oldOverNewPx2), textOverOldMaxPx2: mx((c) => c.textOverOldPx2), travelMaxPx: mx((c) => c.travelPx), rideMaxPx: mx((c) => c.rideMaxPx), warmFirstMoveMaxMs: mx((c) => (c.warm ? c.firstMoveMs || 0 : 0)), coldFirstMoveMaxMs: mx((c) => (!c.warm ? c.firstMoveMs || 0 : 0)), shapesMax: mx((c) => c.shapes) };
  } catch (e) { fail('test threw: ' + (e && e.stack || e)); }
  PROBE = false;
  if (HAS_DOC) window.__hubMotionResult = res;
  return res;
}
if (HAS_DOC) window.__hubMotion = { test: () => { window.__hubMotionResult = null; return motionTest(); }, settle: settleScreen, views: viewsShown };

// ---------- the pointer highlight on glass controls (bible_page.html --mx/--my, 1126-1128): one listener, at most
// one write a frame, on the glass part under the pointer ----------
const HL = '.glass-hl,.tabs,.explore,.pill,.iconbtn,.lights';
if (HAS_DOC) {
  let hlEv = null, hlRaf = 0;
  const hlDraw = () => {
    hlRaf = 0;
    const e = hlEv;
    const g = e && e.target && e.target.closest ? e.target.closest(HL) : null;
    if (!g) return;
    const r = g.getBoundingClientRect();
    g.style.setProperty('--mx', (e.clientX - r.left).toFixed(0) + 'px');
    g.style.setProperty('--my', (e.clientY - r.top).toFixed(0) + 'px');
  };
  document.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    hlEv = e;
    if (!hlRaf) hlRaf = requestAnimationFrame(hlDraw);
  }, { passive: true });
  // refraction through the page's #lg filter, Chromium only (bible_page.html 1134)
  try {
    if (window.CSS && CSS.supports('backdrop-filter', 'url(#lg) blur(1px)') && /Chrome\/|Edg\//.test(navigator.userAgent) && document.getElementById('lg')) document.documentElement.classList.add('lgref');
  } catch (e) { /* no refraction */ }
  // a check box or radio that becomes ticked pops from .8 (95-motion.js "checkbox": scale .8 -> 1, T.small)
  document.addEventListener('change', (e) => {
    const c = e.target;
    if (c && c.tagName === 'INPUT' && (c.type === 'checkbox' || c.type === 'radio') && c.checked) run('check', c, [{ scale: '.8' }, { scale: '1' }], { duration: T.small, still: true });
  }, true);
  // the ask bar moves over when the detail panel opens or closes: its outline warps from where it was (95-motion.js
  // panels: a far trip warps instead of sliding), so it never jumps
  const xb = () => document.querySelector('footer.explore');
  let panelOn = null;
  const mo = new MutationObserver(() => {
    const b = document.body, on = b.classList.contains('panel-open');
    if (panelOn === null || on === panelOn) { panelOn = on; return; }
    panelOn = on;
    const x = xb();
    if (!x || mode() !== 'full' || x.hidden) return;
    b.classList.toggle('panel-open', !on);
    const F = box(x);
    b.classList.toggle('panel-open', on);
    mo.takeRecords();
    const G = box(x);
    if (F.width && G.width && !near(F, G)) clipRun('explore', x, F, { duration: T.warp, still: true });
  });
  const watch = () => { if (document.body) { panelOn = document.body.classList.contains('panel-open'); mo.observe(document.body, { attributes: true, attributeFilter: ['class'] }); } };
  if (document.body) watch(); else document.addEventListener('DOMContentLoaded', watch, { once: true });
  // Overarch's :root.bym: the last input was the mouse, so no keyboard ring
  document.addEventListener('pointerdown', () => document.documentElement.classList.add('bym'), true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Tab' || e.key.startsWith('Arrow')) document.documentElement.classList.remove('bym'); }, true);
}

// ---------- theme: dark by default, light on request, remembered on this device ----------
const THEME_KEY = 'hub-theme';
function storedTheme() { try { return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'; } catch (e) { noStore(e); return 'dark'; } }
function applyTheme(t) {
  document.documentElement.classList.toggle('light', t === 'light');
}
export const theme = () => (HAS_DOC && document.documentElement.classList.contains('light') ? 'light' : 'dark');
export function setTheme(next) {
  if (next !== 'light' && next !== 'dark') return;
  const was = theme();
  try { localStorage.setItem(THEME_KEY, next); } catch (err) { noStore(err); toast(NOT_KEPT, 'error'); }
  applyTheme(next);
  if (was === next) return;
  tellSettings('theme');
  if (chromeOn) refreshFs(); // the desktop window looks which theme the page has whenever it is asked for its state
}
// a switch's thumb glides 12 px to its new side (bible_page.html .gsw2)
export function slideThumb(s, on) {
  const a = 'translateX(0px)', b = 'translateX(12px)';
  run('switch', s, [{ transform: on ? a : b }, { transform: on ? b : a }], { duration: T.small, pseudo: '::after', still: true });
}
if (HAS_DOC) {
  applyTheme(storedTheme());
  // another tab or window of this browser changed a setting: follow it here too
  window.addEventListener('storage', (e) => {
    if (e.key === THEME_KEY) { applyTheme(storedTheme()); tellSettings('theme'); }
    if (e.key === SET_KEY) { SET = readSettings(); applySettings(); tellSettings(null); }
  });
}

// ---------- dropdown: the app's own menu instead of the browser's (bible_page.html #ddmenu + 95-motion.js) ----------
// Centred under its control and growing out of the control's middle; it squeezes back into the control on close;
// the highlight glides. Used for every <select> and for an input's suggestions.
const DD = { m: null, anchor: null, items: [], i: -1, pick: null, src: null, sel: null };
function ddEl() {
  if (DD.m) return DD.m;
  const m = el('div', { id: 'ddmenu', role: 'listbox', tabindex: '-1' });
  m.addEventListener('mousedown', (e) => e.preventDefault());
  m.addEventListener('click', (e) => { const it = e.target.closest('.ddi'); if (it && !it.hasAttribute('aria-disabled')) ddPick(+it.dataset.i); });
  m.addEventListener('mousemove', (e) => { const it = e.target.closest('.ddi'); if (it && +it.dataset.i !== DD.i) ddAct(+it.dataset.i, false); });
  document.body.appendChild(m);
  DD.m = m;
  return m;
}
function ddAct(i, scroll) {
  const m = DD.m;
  if (!m) return;
  DD.i = i;
  for (const x of m.querySelectorAll('.ddi.act')) x.classList.remove('act');
  const it = m.querySelector(`.ddi[data-i="${i}"]`);
  let gl = m.querySelector(':scope > .dd-glide');
  if (!it) { if (gl) gl.style.setProperty('opacity', '0'); return; }
  it.classList.add('act');
  // (the focus stays in the field or on the select, so that is where a screen reader looks for the row)
  if (DD.anchor) DD.anchor.setAttribute('aria-activedescendant', it.id);
  if (scroll) it.scrollIntoView({ block: 'nearest' });
  const fresh = !gl;
  if (fresh) { gl = el('b', { class: 'dd-glide', 'aria-hidden': 'true' }); m.prepend(gl); gl.style.setProperty('transition', 'none'); }
  gl.style.setProperty('opacity', '1');
  gl.style.width = it.offsetWidth + 'px';
  gl.style.height = it.offsetHeight + 'px';
  gl.style.transform = `translate(${it.offsetLeft}px,${it.offsetTop}px)`;
  if (fresh) { void gl.offsetWidth; gl.style.removeProperty('transition'); }
}
// items: [{text, selected, disabled}], or {text, head: true} for a heading, or with `tag`: a colour dot before the
// text (marks.js); anchor: the control; pick(i) on choice. Opening again on the same control
// (suggestions while typing) reshapes it in place instead of replaying its opening.
export function ddOpen(anchor, items, pick, o = {}) {
  const reopen = ddIsOpen(anchor);
  if (!items.length) { ddClose(false); return; }
  if (!reopen) ddClose(false);
  const m = ddEl();
  // inside a modal dialog the rest of the page is inert and below it: the menu lives in the dialog then
  const host = anchor.closest('dialog[open]') || document.body;
  if (m.parentNode !== host) host.appendChild(m);
  clearClosing('dd', m);
  const before = reopen ? box(m) : null;
  DD.anchor = anchor; DD.items = items; DD.pick = pick; DD.sel = o.select || null;
  m.replaceChildren(...items.map((it, i) => (it.head ? el('div', { class: 'ddh', role: 'presentation', text: String(it.text) }) : el('div', { class: 'ddi' + (it.selected ? ' sel' : ''), role: 'option', id: 'ddo' + i, 'data-i': i, 'aria-selected': String(!!it.selected), 'aria-disabled': it.disabled ? 'true' : null },
    el('i', { 'aria-hidden': 'true' }, icon('check')), it.tag ? el('b', { class: 'tagdot', 'data-tag': it.tag, 'aria-hidden': 'true' }) : null, el('span', { text: String(it.text) })))));
  for (const k of ['left', 'top', 'min-width', 'max-width', 'max-height']) m.style.removeProperty(k);
  m.classList.add('on');
  anchor.setAttribute('aria-expanded', 'true');
  anchor.setAttribute('aria-controls', 'ddmenu');
  const r = anchor.getBoundingClientRect(), vw = innerWidth, vh = innerHeight, pad = 8;
  const most = o.right ? r.right - pad : vw - 2 * pad; // right: its right edge stands under the control's
  m.style.setProperty('min-width', Math.min(Math.max(r.width, 160), most) + 'px');
  m.style.setProperty('max-width', Math.min(460, most) + 'px');
  const h = m.scrollHeight, below = vh - r.bottom - pad - 4, above = r.top - pad - 4, up = h > below && above > below, mh = Math.max(80, up ? above : below);
  m.style.setProperty('max-height', mh + 'px');
  const w = m.offsetWidth, hh = Math.min(h, mh);
  // centred under its control; it grows out of the control's middle even when the window edge pushes it sideways
  const cx = r.left + r.width / 2, left = Math.max(pad, o.right ? r.right - w : Math.min(cx - w / 2, vw - w - pad));
  m.style.setProperty('left', left + 'px');
  m.style.setProperty('top', (up ? Math.max(pad, r.top - 4 - hh) : r.bottom + 4) + 'px');
  DD.src = { left: r.left, top: r.top, width: r.width, height: r.height };
  const si = items.findIndex((x) => x.selected);
  ddAct(o.active != null ? o.active : Math.max(0, si), true);
  if (mode() !== 'full') return;
  if (!reopen) clipRun('dd', m, DD.src, { duration: T.warp, rad: radOf(m) });
  else { const b = box(m); if (Math.abs(b.height - before.height) > 1 || Math.abs(b.width - before.width) > 1) clipRun('dd', m, before, { duration: T.warp, rad: radOf(m), pad: 30 }); }
}
export function ddIsOpen(anchor) { return !!(DD.m && DD.m.classList.contains('on') && (!anchor || DD.anchor === anchor)); }
export function ddClose(focus) {
  const m = DD.m, a = DD.anchor;
  if (!m || !m.classList.contains('on')) { DD.anchor = null; return; }
  let ghost = null;
  if (mode() === 'full') { cancel('dd'); ghost = standIn(m, false, 2100); if (m.parentNode !== document.body) m.parentNode.appendChild(ghost); }
  m.classList.remove('on');
  if (a) { a.removeAttribute('aria-activedescendant'); a.setAttribute('aria-expanded', 'false'); if (focus) a.focus({ preventScroll: true }); }
  DD.anchor = null; DD.sel = null;
  if (ghost) clipRun('dd-x', ghost, DD.src, { back: true, grow: true, rad: radOf(m), duration: T.exit, exit: true, onEnd: () => ghost.remove() });
}
function ddPick(i) {
  const it = DD.items[i], pick = DD.pick;
  if (!it || it.disabled) return;
  ddClose(true);
  if (pick) pick(i);
}
// keys while a menu is open; true when the key was used
export function ddKey(e) {
  if (!ddIsOpen()) return false;
  const n = DD.items.length;
  // past the headings
  const step = (i, d) => { let k = (i + n) % n; for (let j = 0; j < n && DD.items[k].head; j++) k = (k + d + n) % n; return k; };
  if (e.key === 'ArrowDown') ddAct(step(DD.i + 1, 1), true);
  else if (e.key === 'ArrowUp') ddAct(step(DD.i - 1, -1), true);
  else if (e.key === 'Home' && DD.sel) ddAct(step(0, 1), true);
  else if (e.key === 'End' && DD.sel) ddAct(n - 1, true);
  else if (e.key === 'Enter' && DD.i < 0) { ddClose(false); return false; }
  else if (e.key === 'Enter' || (e.key === ' ' && DD.sel)) { if (DD.i >= 0) ddPick(DD.i); }
  else if (e.key === 'Escape') ddClose(true);
  else if (e.key === 'Tab') { ddClose(false); return false; }
  else return false;
  e.preventDefault();
  e.stopPropagation();
  return true;
}
function openSelect(s) {
  if (s.disabled) return;
  if (ddIsOpen(s)) { ddClose(true); return; }
  s.focus({ preventScroll: true });
  ddOpen(s, [...s.options].map((x) => ({ text: x.textContent, selected: x.selected, disabled: x.disabled })), (i) => {
    if (!s.isConnected || s.selectedIndex === i) return;
    s.selectedIndex = i;
    s.dispatchEvent(new Event('input', { bubbles: true }));
    s.dispatchEvent(new Event('change', { bubbles: true }));
  }, { select: s });
}
if (HAS_DOC) {
  document.addEventListener('mousedown', (e) => {
    const s = e.target.closest && e.target.closest('select');
    if (s && e.button === 0) { e.preventDefault(); openSelect(s); return; }
    if (DD.m && DD.m.classList.contains('on') && !DD.m.contains(e.target) && e.target !== DD.anchor) ddClose(false);
  }, true);
  document.addEventListener('keydown', (e) => {
    if (ddKey(e)) return;
    const s = e.target && e.target.tagName === 'SELECT' ? e.target : null;
    if (s && ['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); openSelect(s); }
  }, true);
  window.addEventListener('resize', () => ddClose(false));
  // and it goes once the focus really left the window (Keystone's, 50 ms later)
  window.addEventListener('blur', () => setTimeout(() => { if (ddIsOpen() && !document.hasFocus()) ddClose(false); }, 50));
  // only what the menu's own control scrolls with closes it (a chat or message list scrolling by itself does not)
  document.addEventListener('scroll', (e) => { if (DD.anchor && e.target.contains(DD.anchor) && !(DD.m && e.target === DD.m)) ddClose(false); }, true);
}

// ---------- dialogs: open out of what opened them, close back into it (95-motion.js openPop / closePop / veil) ----------
const lastPress = { r: null, t: 0 };
if (HAS_DOC) {
  document.addEventListener('pointerdown', (e) => {
    const n = e.target.closest && e.target.closest('button,a,li,[role=option]');
    if (n) { lastPress.r = box(n); lastPress.t = performance.now(); }
  }, true);
}
// the rectangle a dialog or panel grows out of: the control just pressed, else the focused one
export function source() {
  if (lastPress.r && performance.now() - lastPress.t < 1500) return lastPress.r;
  const a = document.activeElement;
  return a && a !== document.body && a.getBoundingClientRect ? box(a) : null;
}
export function showDialog(dlg, src) {
  dlg._src = src || source();
  // focus goes back to what opened it when it closes
  const a = document.activeElement;
  dlg._opener = a && a !== document.body && !dlg.contains(a) ? a : null;
  clearClosing('dlg', dlg);
  dlg.showModal();
  raiseToasts();
  if (mode() !== 'full') return;
  run('dlg-veil', dlg, [{ opacity: 0 }, { opacity: 1 }], { duration: T.warp, pseudo: '::backdrop', still: true });
  clipRun('dlg', dlg, dlg._src, { duration: T.warp });
}
// the dialog itself is closed at once; a stand-in in its look squeezes back into what opened it while its dim eases out
export function closeDialog(dlg, value) {
  if (!dlg.open) return;
  let ghost = null, veil = null;
  if (mode() === 'full') {
    cancel('dlg');
    veil = el('div', { class: 'm-veil', 'aria-hidden': 'true' });
    document.body.appendChild(veil);
    ghost = standIn(dlg, true, 2001);
  }
  dlg.close(value);
  const back = dlg._opener;
  dlg._opener = null;
  if (back && back.isConnected && !back.disabled) { try { back.focus({ preventScroll: true }); } catch (e) { /* gone */ } }
  if (!ghost) return;
  run('dlg-x-veil', veil, [{ opacity: 1 }, { opacity: 0 }], { duration: T.exit, exit: true, onEnd: () => veil.remove() });
  clipRun('dlg-x', ghost, dlg._src, { back: true, grow: true, duration: T.exit, exit: true, onEnd: () => ghost.remove() });
}
// Escape closes through closeDialog too, or through the dialog's own way out
export function wireDialog(dlg, shut = () => closeDialog(dlg)) {
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); shut(); });
}
/** A press beside a dialog, on its veil. The browser sends one on the dialog's own empty edge to the dialog as well: that one
 *  is in the sheet and does nothing. */
export function onBeside(dlg, fn) {
  dlg.addEventListener('mousedown', (e) => {
    const r = dlg.getBoundingClientRect();
    if (e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) fn();
  });
}
/** A dialog with something typed in it asks before it is lost (00-core.js close with `typed`). True: it may close. */
let asking = false;
export async function mayLose(dirty) {
  if (!dirty()) return true;
  if (asking) return false;
  asking = true;
  try { return await confirmBox({ title: 'Close this and lose what you typed?', ok: 'Close it', cancel: 'Keep writing', danger: true }); } finally { asking = false; }
}
// an Overarch-style confirmation (00-core.js confirm_): resolves true for the OK button, false otherwise
export function confirmBox({ title, text, ok = 'OK', cancel: no = 'Cancel', danger = false, body = null }) {
  return new Promise((resolve) => {
    const yes = el('button', { class: 'btn primary' + (danger ? ' solid-danger' : ''), type: 'button', text: ok });
    const nope = el('button', { class: 'btn', type: 'button', text: no });
    // Close, at the top right as in every dialog, answers no: the same as Cancel, Esc and a press beside the box
    const shut = el('button', { class: 'btn', type: 'button', title: 'Close (Esc)', text: 'Close' });
    const dlg = el('dialog', { class: 'sheet confirm', 'aria-labelledby': 'confirm-title' },
      el('div', { class: 'sheet-top' }, el('h2', { id: 'confirm-title', text: title || 'Are you sure?' }), shut), text ? el('p', { class: 'oaq', text }) : null, body, el('div', { class: 'row-end' }, nope, yes));
    document.body.appendChild(dlg);
    let answered = false;
    const finish = (v) => { if (answered) return; answered = true; closeDialog(dlg); setTimeout(() => dlg.remove(), T.exit + 200); resolve(v); };
    // closed from outside (Back, a tab change: showView): that answers no
    dlg.addEventListener('close', () => finish(false));
    yes.addEventListener('click', () => finish(true));
    nope.addEventListener('click', () => finish(false));
    shut.addEventListener('click', () => finish(false));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); });
    onBeside(dlg, () => finish(false));
    showDialog(dlg);
    (danger ? nope : yes).focus();
  });
}

// ---------- the desktop window's page-drawn title bar (bible_page.html .chromebar/.tbar, initChrome, full screen) ----------
// Only inside the desktop window (window.pywebview); absent in a browser or on a phone. The native frame stays; the
// bar carries the hub's logo centred on the window, full screen, and minimize / maximize-restore / close on
// the right. It calls the same pywebview.api names Overarch's page does: win_state, win_min, win_zoom, win_close,
// win_drag("move" or an edge), win_fullscreen, win_frame. The page's content then scrolls in #scroller below it.
/** The logo, mark and drawn wordmark (css .wlogo); its size is the place's own --m. */
export const logo = (id = null) => el('span', { class: 'wlogo', id, role: 'img', 'aria-label': 'Relay' }, el('i', { class: 'oam' }), el('i', { class: 'oaw' }));
export const ICONS = {
  gear: ['M9.671 4.136a2.34 2.34 0 0 1 4.659 0a2.34 2.34 0 0 0 3.319 1.915a2.34 2.34 0 0 1 2.33 4.033a2.34 2.34 0 0 0 0 3.831a2.34 2.34 0 0 1-2.33 4.033a2.34 2.34 0 0 0-3.319 1.915a2.34 2.34 0 0 1-4.659 0a2.34 2.34 0 0 0-3.32-1.915a2.34 2.34 0 0 1-2.33-4.033a2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915', 'M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0'],
  full: ['M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3'],
  unfull: ['M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3m8 0v-3a2 2 0 0 1 2-2h3'],
  mini: ['M21 9V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10c0 1.1.9 2 2 2h4', 'M14 13h6a2 2 0 0 1 2 2v3a2 2 0 0 1 -2 2h-6a2 2 0 0 1 -2 -2v-3a2 2 0 0 1 2 -2z'],
  note: ['M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z', 'M14 2v5a1 1 0 0 0 1 1h5M10 9H8m8 4H8m8 4H8'],
  pin: ['M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4a1 1 0 0 1 1 1z'],
  clock: ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0', 'M12 6v6l4 2'],
  next: ['m9 18l6-6l-6-6'],
  down: ['m6 9l6 6l6-6'],
  back: ['m15 18l-6-6l6-6'],
  check: ['M20 6L9 17l-5-5'],
  x: ['M18 6L6 18M6 6l12 12'],
  calendar: ['M8 2v3m8-3v3', 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2z', 'M3 9h18'],
  more: ['M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0', 'M18 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0', 'M4 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0'],
  left: ['m12 19l-7-7l7-7m7 7H5'],
  right: ['M5 12h14m-7-7l7 7l-7 7'],
  info: ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0', 'M12 16v-4m0-4h.01'],
  warn: ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0', 'M12 8v4m0 4h.01'],
  alert: ['M13.73 4a2 2 0 0 0-3.46 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z'],
  swap: ['M8 3L4 7l4 4M4 7h16m-4 14l4-4l-4-4m4 4H4'],
  file: ['M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z', 'M14 2v5a1 1 0 0 0 1 1h5'],
  split: ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2z', 'M12 3v18'],
  grid: ['M4 3h5a1 1 0 0 1 1 1v5a1 1 0 0 1 -1 1h-5a1 1 0 0 1 -1 -1v-5a1 1 0 0 1 1 -1z', 'M15 3h5a1 1 0 0 1 1 1v5a1 1 0 0 1 -1 1h-5a1 1 0 0 1 -1 -1v-5a1 1 0 0 1 1 -1z', 'M15 14h5a1 1 0 0 1 1 1v5a1 1 0 0 1 -1 1h-5a1 1 0 0 1 -1 -1v-5a1 1 0 0 1 1 -1z', 'M4 14h5a1 1 0 0 1 1 1v5a1 1 0 0 1 -1 1h-5a1 1 0 0 1 -1 -1v-5a1 1 0 0 1 1 -1z'],
  monitor: ['M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2h-16a2 2 0 0 1 -2 -2v-10a2 2 0 0 1 2 -2z', 'M8 21h8m-4-4v4'],
};
export function icon(name) {
  const s = svg('0 0 24 24', ICONS[name].map((d) => [d]));
  s.setAttribute('class', 'ic');
  s.setAttribute('data-ic', name);
  return s;
}
/** An icon's name becomes its shape; anything else (a state's dot, a "!") is text. Touched only when it changes. */
export function setMark(n, v) {
  const was = n.firstElementChild;
  if (!Object.hasOwn(ICONS, v)) { if (was) was.remove(); setText(n, v); return; }
  if (!was || was.getAttribute('data-ic') !== v) n.replaceChildren(icon(v));
}
/** A button that opens a list: its arrow, then its words. Gives the words' element. */
export function foldText(b, open, text) {
  let a = b.firstElementChild, w = b.lastElementChild;
  if (!a || a === w) { a = el('span', { class: 'fold-a', 'aria-hidden': 'true' }); w = el('span', { class: 'fold-w' }); b.replaceChildren(a, w); }
  setMark(a, open ? 'down' : 'next');
  setText(w, text);
  return w;
}
export function svg(viewBox, paths) {
  const NS = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', viewBox);
  s.setAttribute('aria-hidden', 'true');
  for (const [d, cls] of paths) { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); if (cls) p.setAttribute('class', cls); s.appendChild(p); }
  return s;
}
// a bridge call that tolerates a host without that method (a minimal bridge may carry only some of them)
function bridge(name, ...args) {
  const api = window.pywebview && window.pywebview.api;
  const f = api && api[name];
  if (typeof f !== 'function') return Promise.resolve(null);
  const none = (e) => { fault('window: ' + name, e); return null; };
  try { return Promise.resolve(f.apply(api, args)).catch(none); } catch (e) { return Promise.resolve(none(e)); }
}
let chromeOn = false;
// The window's chrome is remembered for this window only (sessionStorage), so the next page of the hub draws its title
// bar before its first paint instead of after the bridge is ready, and the content never shifts down under it. The bridge
// still confirms it on pywebviewready; the buttons do nothing until it is there.
const WIN = 'hub-win';
function winMemo() { try { return JSON.parse(sessionStorage.getItem(WIN) || 'null'); } catch (e) { noStore(e); return null; } }
function setWinMemo(s) { try { sessionStorage.setItem(WIN, JSON.stringify({ fs: !!(s && s.fullscreen), max: !!(s && s.max) })); } catch (e) { noStore(e); } }
async function initChrome() {
  // only in the desktop window's own top frame
  if (!window.pywebview || window.top !== window) return;
  const s = await bridge('win_state');
  if (s && s.chrome === false) {
    // drawn from the memo but this window has none: forget it and draw the page plain
    if (chromeOn) { try { sessionStorage.removeItem(WIN); } catch (e) { noStore(e); } location.reload(); }
    return;
  }
  setWinMemo(s);
  if (chromeOn) { refreshFs(); return; }
  buildChrome();
}
function buildChrome(memo) {
  if (chromeOn) return;
  chromeOn = true;
  const api = { win_drag: (k) => bridge('win_drag', k), win_zoom: zoom, win_close: () => bridge('win_close'), win_min: () => bridge('win_min') };
  const b = (id, cls, title, icon) => { const x = el('button', { id, class: cls, type: 'button', title, 'aria-label': title, tabindex: '-1' }); x.appendChild(icon); return x; };
  const wmin = b('wmin', 'm', 'Minimize', svg('0 0 8 8', [['M1.3 4h5.4']]));
  const wzoom = b('wzoom', 'z', 'Maximize', svg('0 0 8 8', [['M2 2h3.2L2 5.2zM6 6H2.8L6 2.8z', 'f']]));
  const wclose = b('wclose', 'c', 'Close', svg('0 0 8 8', [['M1.6 1.6l4.8 4.8M6.4 1.6L1.6 6.4']]));
  const wfull = b('wfull', 'iconbtn fsbtn glass-hl', 'Full screen (F11)', svg('0 0 24 24', [[ICONS.full[0], 'ex'], [ICONS.unfull[0], 'co']]));
  const title = el('div', { class: 'wtitle', id: 'wtitle' }, logo('wtt'));
  // the page's own #chromebar (header and tab pills, bible_page.html 503-515) gets the title bar on top; a page
  // without one gets a bar of its own
  const tbar = el('div', { class: 'tbar', id: 'tbar' }, el('div', { class: 'lights' }, wmin, wzoom, wclose), wfull, title);
  let bar = document.getElementById('chromebar');
  if (bar) bar.prepend(tbar);
  else bar = el('div', { class: 'chromebar', id: 'chromebar' }, tbar);
  const grips = ['n', 'nw', 'ne'].map((k) => el('i', { class: 'rz ' + k, 'data-rz': k, 'aria-hidden': 'true' }));
  const scroller = el('div', { class: 'scroller', id: 'scroller' });
  const keep = new Set(['SCRIPT', 'DIALOG']);
  for (const n of [...document.body.childNodes]) {
    if (n === bar) continue;
    if (n.nodeType === 1 && (keep.has(n.tagName) || n.id === 'ddmenu' || n.id === 'toasts' || n.id === 'explore' || n.classList.contains('panel') || n.classList.contains('m-stand') || n.classList.contains('m-squeeze') || n.classList.contains('m-veil'))) continue;
    scroller.appendChild(n);
  }
  document.body.prepend(bar, scroller, ...grips);
  document.body.classList.add('chrome');
  if (memo) { document.body.classList.toggle('fs', !!memo.fs); document.body.classList.toggle('maxed', !!memo.max); }
  // with nothing focused, the arrow and page keys scroll the page (bible_page.html: a key on body focuses #scroller)
  scroller.tabIndex = -1;
  document.addEventListener('keydown', (e) => {
    if ((document.activeElement === document.body || !document.activeElement) && /^(Arrow(Up|Down)|Page(Up|Down)|Home|End| )$/.test(e.key)) scroller.focus({ preventScroll: true });
  }, true);
  let down = null;
  const free = (t) => !t.closest('button,select,input,a,label,.tabs,.chips,.seg');
  bar.addEventListener('mousedown', (e) => { if (e.button === 0 && free(e.target)) down = [e.screenX, e.screenY]; });
  window.addEventListener('mousemove', (e) => { if (down && Math.abs(e.screenX - down[0]) + Math.abs(e.screenY - down[1]) > 3) { down = null; api.win_drag('move'); } });
  window.addEventListener('mouseup', () => { down = null; });
  bar.addEventListener('dblclick', (e) => { if (free(e.target)) api.win_zoom(); });
  wclose.addEventListener('click', () => api.win_close());
  wmin.addEventListener('click', () => api.win_min());
  wzoom.addEventListener('click', (e) => { if (e.altKey || document.body.classList.contains('fs')) toggleFs(); else api.win_zoom(); });
  wfull.addEventListener('click', () => toggleFs());
  for (const g of grips) g.addEventListener('mousedown', (e) => { if (e.button === 0) { e.preventDefault(); api.win_drag(g.dataset.rz); } });
  const act = () => document.body.classList.toggle('inactive', !document.hasFocus());
  window.addEventListener('focus', act);
  window.addEventListener('blur', act);
  act();
  if (memo) { const z = document.getElementById('wzoom'); if (z && memo.max) { z.title = 'Restore'; z.setAttribute('aria-label', 'Restore'); } fsTitle(!!memo.fs); }
  window.addEventListener('keydown', (e) => {
    if (e.key === 'F11') { e.preventDefault(); if (!e.repeat) toggleFs(); }
    else if (e.key === 'Escape' && !e.defaultPrevented && document.body.classList.contains('fs') && !document.querySelector('dialog[open]') && !ddIsOpen() && !document.body.classList.contains('panel-open')) toggleFs();
  });
  // A switch cloaks the window (Overarch app.py): on the resize it causes, the page sets body.fs, waits until a frame
  // at the new size has been drawn (two frames) and calls win_frame, which shows the window again.
  window.addEventListener('resize', () => {
    if (fsPend && performance.now() - fsPend < 1000) { if (fsWant !== null) document.body.classList.toggle('fs', fsWant); fsFrame(); }
    else { rsAt = performance.now(); fsFrame(); clearTimeout(rsT); rsT = setTimeout(refreshFs, 250); }
  });
  if (!memo) refreshFs();
}
// what the window answered to a size switch. off: it was minimized or closing, so there was nothing to switch
function turned(r, text) { if (!r || (r.ok === false && !r.off)) toast(text, 'error'); }
async function zoom() {
  if (!window.pywebview) return; // (drawn from the memo: the bridge is not there yet)
  turned(await bridge('win_zoom'), 'Couldn’t change the window’s size');
  setTimeout(refreshFs, 300);
}
let fsPend = 0, fsWant = null, fsBusy = 0, fsDone = null, rsAt = 0, rsT = 0;
function fsTitle(on) { const b = document.getElementById('wfull'); if (b) { b.title = on ? 'Exit full screen (F11)' : 'Full screen (F11)'; b.setAttribute('aria-label', b.title); } }
async function refreshFs() {
  const s = await bridge('win_state');
  if (!s) return false;
  const on = !!(s && s.fullscreen);
  setWinMemo(s);
  document.body.classList.toggle('fs', on);
  document.body.classList.toggle('maxed', !!(s && s.max));
  const z = document.getElementById('wzoom');
  if (z) { const t = s && s.max ? 'Restore' : 'Maximize'; z.title = t; z.setAttribute('aria-label', t); }
  fsTitle(on);
  return on;
}
function fsFrame() {
  if (fsBusy) { fsBusy = 2; return; }
  fsBusy = 1;
  requestAnimationFrame(() => requestAnimationFrame(async () => {
    const s = await bridge('win_frame', Math.round(innerWidth * devicePixelRatio), Math.round(innerHeight * devicePixelRatio), document.body.classList.contains('fs'));
    const again = fsBusy === 2;
    fsBusy = 0;
    if (s && document.body.classList.contains('fs') !== !!s.fullscreen) { fsWant = !!s.fullscreen; document.body.classList.toggle('fs', fsWant); fsTitle(fsWant); }
    // staged: the window morph (desktop/winmotion.py) has this frame and shows the window itself; stop asking
    if (s && s.hidden && !s.staged && performance.now() - Math.max(fsPend, rsAt) < 1000) fsFrame();
    else if (again) fsFrame();
    else if (fsDone) { fsDone(); fsDone = null; }
  }));
}
async function toggleFs() {
  if (!window.pywebview) return;
  const was = document.body.classList.contains('fs');
  fsWant = !was;
  fsPend = performance.now();
  const doneP = new Promise((r) => { fsDone = r; });
  const r = await bridge('win_fullscreen');
  turned(r, was ? 'Couldn’t leave full screen' : 'Couldn’t switch to full screen');
  if (!r || r.ok === false) { fsPend = 0; refreshFs(); return; }
  await Promise.race([doneP, new Promise((r) => setTimeout(r, 800))]);
  fsPend = 0;
  refreshFs();
}
if (HAS_DOC) {
  const memo = window.top === window ? winMemo() : null;
  if (memo) buildChrome(memo);
  if (window.pywebview) initChrome();
  else window.addEventListener('pywebviewready', initChrome);
}

/* =====================================================================================================
   Quality of life, ported from Overarch (page/00-core.js, 80-extras.js, 90-settings.js, bible_page.html):
   toasts, keyboard commands and the command palette, the settings panel behind the gear, copy, the chime,
   overflow fades on pill rows, and a guard against dropped files.
   ===================================================================================================== */

// the page's own scroll box: #scroller inside the desktop window, else the document
export const pageScroller = () => (HAS_DOC ? document.getElementById('scroller') || document.scrollingElement : null);

// ---------- toasts (00-core.js toast, 00-core.css .oatoast, 95-motion.js toastSeen) ----------
// A column at the top right, 16 px from the edge and 12 px under the page's title row with its buttons (placeToasts), or
// under the bar where that is out of sight. They let every press through but the one on their own button. Each opens out of a thin bar at its right end and squeezes back into it by itself:
// after 3.4 s, an error after 6.5 s. The same words are never there twice. kind: '', 'ok', 'warn' or 'error'.
let TID = 0;
function toastBox() {
  let b = document.getElementById('toasts');
  if (!b) { b = el('div', { id: 'toasts', popover: 'manual', role: 'status', 'aria-live': 'polite' }); document.body.appendChild(b); }
  return b;
}
// A modal dialog and its veil lie in the browser's top layer, above every z-index. While one is open (or its veil still
// fades) the box goes there too, over it; else it is a plain box under the menus. (Not in the mini window, which is all dialog.)
function raiseToasts(fresh = false) {
  const b = document.getElementById('toasts');
  if (!b || !b.showPopover || !(fresh || b.children.length)) return;
  if (b.matches(':popover-open')) b.hidePopover();
  if (document.querySelector('dialog[open]:not(.mini),.m-veil')) b.showPopover();
  placeToasts();
}
// Never over an open dialog's title and its buttons: beside the dialog where there is room for one, else below it, else
// above it; a dialog that fills the window gets them over its text, right under the title. Without a dialog they begin
// under the buttons at the top: the title row with its two lines, and an open panel's head.
const TOPS = '.titlerow,.titlerow .health,.titlerow .since,.panel-head';
function placeToasts() {
  const b = document.getElementById('toasts'), d = [...document.querySelectorAll('dialog[open]:not(.mini)')].at(-1);
  if (!b) return;
  b.style.removeProperty('top');
  b.style.removeProperty('--toast-w');
  if (!b.children.length) return;
  if (!d) {
    const high = b.getBoundingClientRect().height, fits = [...document.querySelectorAll(TOPS)].filter((n) => n.getClientRects().length && getComputedStyle(n).visibility === 'visible')
      .map((n) => n.getBoundingClientRect().bottom).filter((y) => y > b.getBoundingClientRect().top - 12 && y + 12 + high + 8 <= innerHeight);
    if (fits.length) b.style.top = Math.max(...fits) + 12 + 'px';
    return;
  }
  const r = d.getBoundingClientRect(), beside = innerWidth - r.right - 32;
  if (beside >= 220) return void b.style.setProperty('--toast-w', beside + 'px');
  const q = b.getBoundingClientRect();
  if (r.bottom + 12 + q.height + 8 <= innerHeight) { b.style.top = r.bottom + 12 + 'px'; return; }
  if (q.bottom + 8 <= r.top) return;
  const head = d.querySelector('.sheet-top,.queue-head,h2,input');
  b.style.top = Math.max(r.top, head ? head.getBoundingClientRect().bottom : 0) + 8 + 'px';
}
if (HAS_DOC) window.addEventListener('resize', placeToasts);
const toastBar = (r) => ({ left: r.left + r.width - 6, top: r.top + r.height * 0.3, width: 6, height: r.height * 0.4 });
function toastGo(t) {
  if (!t.isConnected || t.classList.contains('m-closing')) return;
  const q = box(t), id = t.dataset.t;
  t.classList.add('m-closing');
  if (mode() !== 'full' || !q.width) return void run('toast-' + id, t, [{ opacity: 1 }, { opacity: 0 }], { duration: T.fade, exit: true, onEnd: () => t.remove() });
  clipRun('toast-' + id, t, toastBar(q), { back: true, r0: 3, pad: 30, duration: T.exit, exit: true, onEnd: () => t.remove() });
}
/** button: { text, run }: one thing to press in it; it then stays as long as an error. */
export function toast(text, kind = '', button = null) {
  if (!HAS_DOC) return null;
  const b = toastBox(), said = String(text);
  for (const n of [...b.children]) if (n._said === said) n.remove();
  raiseToasts(true);
  const id = ++TID, t = el('div', { class: 'toast' + (kind ? ' ' + kind : '') + (button ? ' has-btn' : ''), 'data-t': String(id), role: kind === 'error' ? 'alert' : null, text: said });
  t._said = said;
  if (button) t.append(el('button', { class: 'btn small', type: 'button', text: button.text, on: { click: () => { toastGo(t); button.run(); } } }));
  b.appendChild(t);
  placeToasts();
  const r = box(t);
  if (mode() === 'full' && r.width) clipRun('toast-' + id, t, toastBar(r), { r0: 3, pad: 30, duration: T.warp, still: true });
  else run('toast-' + id, t, [{ opacity: 0 }, { opacity: 1 }], { duration: T.fade });
  setTimeout(() => toastGo(t), kind === 'error' || button ? 6500 : 3400);
  return t;
}

// ---------- copy (60-publish.js, 86-phone.js; the textarea fallback of 20-reading.js) ----------
async function putText(s) {
  try {
    await navigator.clipboard.writeText(s);
    return true;
  } catch (e) {
    const ta = el('textarea', { class: 'sr', 'aria-hidden': 'true', tabindex: '-1' });
    ta.value = s;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
    ta.remove();
    return ok;
  }
}
export async function copyText(text, what = 'Copied') {
  const ok = await putText(String(text == null ? '' : text));
  toast(ok ? what : 'Could not copy', ok ? 'ok' : 'error');
  return ok;
}
/** A command to type on the PC, in a box with Copy. What became of it stands on the button: the locked page has no toasts. */
export function commandBox(cmd) {
  let back = 0;
  const b = el('button', { class: 'btn small', type: 'button', text: 'Copy', 'aria-label': 'Copy the command', on: { click: async () => {
    const ok = await putText(cmd);
    clearTimeout(back);
    setText(b, ok ? 'Copied' : 'Not copied');
    setAttr(b, 'aria-label', ok ? 'Copied' : 'Not copied');
    back = setTimeout(() => { setText(b, 'Copy'); setAttr(b, 'aria-label', 'Copy the command'); }, 2000);
  } } });
  return el('div', { class: 'cmdbox' }, el('code', { text: cmd }), b);
}
/** The same for the boxes that stand in the html. */
export function commandBoxes(root) { for (const n of root.querySelectorAll('.cmdbox[data-cmd]')) n.replaceWith(commandBox(n.dataset.cmd)); }

// ---------- a soft chime (80-extras.js focus timer beep: 660, 880, 660 Hz) ----------
let AC = null;
const noSound = (e) => { if (fault('chime', e)) toast('The chime could not play on this PC.', 'warn'); };
export function chime() {
  try {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return;
    AC = AC || new C();
    // no sound is allowed before the first click: a chime that could not sound then is dropped, not kept for that click
    if (AC.state !== 'running') { const asked = Date.now(); AC.resume().then(() => { if (AC.state === 'running' && Date.now() - asked < 1000) ring(); }).catch(noSound); return; }
    ring();
  } catch (e) { noSound(e); }
}
function ring() {
  try {
    const t0 = AC.currentTime + 0.02;
    [660, 880, 660].forEach((f, i) => {
      const o = AC.createOscillator(), g = AC.createGain(), at = t0 + i * 0.17;
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(0.1, at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.15);
      o.connect(g).connect(AC.destination);
      o.start(at);
      o.stop(at + 0.17);
    });
    works('chime');
  } catch (e) { noSound(e); }
}

// ---------- keyboard commands (00-core.js command / evKeys) ----------
// command({title, keys, run, when, hidden, fallback}): keys like "Ctrl+Shift+K", "Alt+1" or "/". In a field a
// command fires only with Ctrl, Alt or Meta held; never while a dialog is open or for a held-down key. Meta counts
// as Ctrl. A fallback runs only when no other command takes the same keys. hidden: kept out of the palette.
const CMDS = [];
const SOURCES = [];
function normKeys(k) {
  const p = String(k || '').toLowerCase().split('+').map((s) => s.trim());
  if (p.length > 1 && p[p.length - 1] === '') { p.pop(); p[p.length - 1] = '+'; }
  const key = p.pop();
  if (!key) return '';
  const mods = ['ctrl', 'alt', 'shift'].filter((m) => p.includes(m) || (m === 'ctrl' && (p.includes('cmd') || p.includes('meta'))));
  return [...mods, key].join('+');
}
function evKeys(e) {
  // Shift counts for letters and named keys only: "/" or "?" already say which key it was
  const shift = e.shiftKey && (e.key.length > 1 || /^[a-z]$/i.test(e.key));
  return [(e.ctrlKey || e.metaKey) && 'ctrl', e.altKey && 'alt', shift && 'shift'].filter(Boolean).concat(e.key.toLowerCase()).join('+');
}
export function command(c) {
  const x = { title: String(c.title), keys: c.keys ? String(c.keys) : '', k: normKeys(c.keys), run: c.run, when: c.when || null, hidden: !!c.hidden, fallback: !!c.fallback, view: c.view || null };
  CMDS.push(x);
  return x;
}
// paletteSource(fn, view): fn() returns [{title, hint, run}] each time the palette opens (sessions, pages); with a
// view, only while that view shows (the tabs as views, below). A command's `view` works the same way.
export function paletteSource(fn, view = null) { SOURCES.push({ fn, view }); }
const inView = (v) => !v || v === currentView();
const cmdOk = (c) => { try { return inView(c.view) && (!c.when || c.when()); } catch (e) { fault('command', e); return false; } };
// a command of a page acts on that page: Settings, lying over it, closes first, and from another tab its own tab opens first
function runCmd(c) {
  if (!c.view) return void c.run();
  if (c.view !== currentView() && currentView()) { goView(VPATH[c.view]); if (currentView() !== c.view) return; } else if (settingsOpen()) closeSettings(false);
  afterScreen(() => { try { c.run(); } catch (e) { fail('command ' + c.title, e); } });
}
if (HAS_DOC) {
  document.addEventListener('keydown', (e) => {
    if (e.repeat || e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return;
    const a = document.activeElement;
    const typing = a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable);
    if (typing && !(e.ctrlKey || e.altKey || e.metaKey)) return;
    const k = evKeys(e);
    const hits = CMDS.filter((c) => c.k && c.k === k && cmdOk(c));
    const c = hits.find((x) => !x.fallback) || hits[0];
    if (!c) return;
    e.preventDefault();
    try { runCmd(c); } catch (err) { fail('command ' + c.title, err); }
  });
}

// ---------- command palette (80-extras.js: Ctrl+Shift+K) ----------
export function openPalette() {
  const last = document.querySelector('dialog.palette');
  if (last && last.open) return;
  if (last) last.remove(); // closed a moment ago, and only waiting to be taken out of the page
  const inp = el('input', { type: 'text', class: 'pal-q', placeholder: 'Go to a page, a filter or a session, or run a command', 'aria-label': 'Command', autocomplete: 'off', spellcheck: 'false', role: 'combobox', 'aria-controls': 'pal-list', 'aria-expanded': 'true', 'aria-autocomplete': 'list' });
  const list = el('div', { class: 'pal-list', id: 'pal-list', role: 'listbox', 'aria-label': 'Commands' });
  const dlg = el('dialog', { class: 'sheet palette', 'aria-label': 'Command palette' }, el('div', { class: 'pal-row' }, inp, el('kbd', { text: 'Esc' })), list);
  let items = [], act = 0, done = false;
  const all = () => [
    ...CMDS.filter((c) => !c.hidden && cmdOk(c)).map((c) => ({ title: c.title, hint: c.keys, run: c.run, view: c.view })),
    ...SOURCES.filter((x) => inView(x.view)).flatMap(rows),
    // then what the other tabs offer (the field says "a filter or a session", from every tab): the tab opens first
    ...CMDS.filter((c) => !c.hidden && !inView(c.view) && viewReady(c.view) && whenOk(c)
      && !(c.view === 'audit' && document.body.classList.contains('no-control'))).map((c) => ({ title: c.title, run: c.run, view: c.view })),
    ...SOURCES.filter((x) => !inView(x.view) && viewReady(x.view)).flatMap(rows),
  ];
  const rows = ({ fn: f, view }) => { try { return (f() || []).map((x) => ({ ...x, view })); } catch (e) { fail('palette', e); return []; } };
  const whenOk = (c) => { try { return !c.when || c.when(); } catch (e) { fault('command', e); return false; } };
  const paint = () => {
    const words = inp.value.toLowerCase().split(/\s+/).filter(Boolean);
    items = all().filter((x) => words.every((w) => String(x.title).toLowerCase().includes(w))).slice(0, 40);
    act = Math.max(0, Math.min(act, items.length - 1));
    list.replaceChildren(...(items.length
      ? items.map((x, i) => el('div', { class: 'pal-i' + (i === act ? ' on' : ''), role: 'option', id: 'pal-' + i, 'data-i': i, 'aria-selected': String(i === act) },
        el('span', { text: String(x.title) }), x.hint ? el('kbd', { text: String(x.hint) }) : null))
      : [el('p', { class: 'pal-none', text: 'Nothing matches.' })]));
    if (items.length) inp.setAttribute('aria-activedescendant', 'pal-' + act); else inp.removeAttribute('aria-activedescendant');
    const a = list.querySelector('.pal-i.on');
    if (a) a.scrollIntoView({ block: 'nearest' });
  };
  const finish = () => { if (done) return; done = true; closeDialog(dlg); setTimeout(() => dlg.remove(), T.exit + 200); };
  const choose = (i) => {
    const x = items[i];
    if (!x) return;
    finish();
    setTimeout(() => { try { runCmd(x); } catch (e) { fail('command ' + x.title, e); toast(x.title + ': ' + (e && e.message || e), 'error'); } }, 0);
  };
  inp.addEventListener('input', () => { act = 0; paint(); });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length) { act = (act + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; paint(); }
    } else if (e.key === 'Enter') { e.preventDefault(); choose(act); }
  });
  list.addEventListener('mousemove', (e) => { const it = e.target.closest('.pal-i'); if (it && +it.dataset.i !== act) { act = +it.dataset.i; paint(); } });
  list.addEventListener('click', (e) => { const it = e.target.closest('.pal-i'); if (it) choose(+it.dataset.i); });
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(); });
  onBeside(dlg, finish);
  // closed from outside (Back, a tab change: showView): finish here too
  dlg.addEventListener('close', finish);
  document.body.appendChild(dlg);
  paint();
  showDialog(dlg);
  inp.focus();
  // the board reads its sessions again if another tab was showing (board.js), and the list is drawn again then
  document.dispatchEvent(new CustomEvent('hub-palette', { detail: { repaint: () => { if (dlg.open) paint(); } } }));
}

// ---------- settings panel behind the gear (00-core.js #oagear, 90-settings.js rows) ----------
export const KEYS = [
  ['Ctrl K', 'Search this page (also /)'],
  ['Ctrl Shift K', 'Command palette'],
  ['Ctrl ,', 'Settings'],
  ['Alt U', 'Usage'],
  ['Alt 1 – 6', 'Board filters'],
  ['↑ ↓', 'Move between sessions'],
  ['→ ←', "Open or close a session's workers"],
  ['Enter', 'Open the session'],
  ['R', 'Reply to it'],
  ['P', 'Pin or unpin it'],
  ['N', 'Next session that needs you'],
  ['A', 'Answer the ones that need you, one after the other'],
  ['O', 'Ask the operator'],
  ['Alt ↓ ↑', 'The next or the one before, while answering'],
  ['X', 'Choose it for a reply to several'],
  ['Ctrl F', 'Find in the open conversation'],
  ['Ctrl Enter', 'Send a reply'],
  ['Esc', 'Close what is open'],
  ['F11', 'Full screen (desktop window)'],
];
let SP = null;
export function setRow(label, hint, ...ctl) {
  return el('div', { class: 'set-row' },
    el('div', { class: 'set-text' }, el('div', { class: 'set-lab', text: label }), hint ? el('div', { class: 'set-hint', text: hint }) : null),
    el('div', { class: 'set-ctl' }, ...ctl));
}
export function segCtl(name, opts, get, set) {
  const lens = el('span', { class: 'lens', 'aria-hidden': 'true' });
  const g = el('div', { class: 'seg', role: 'group', 'aria-label': name }, lens,
    ...opts.map(([v, t]) => el('button', { class: 'seg-b', type: 'button', 'data-v': String(v), 'aria-pressed': 'false', text: t, on: { click: () => set(v) } })));
  g._sync = () => {
    let on = null;
    for (const b of g.querySelectorAll('.seg-b')) { const p = b.dataset.v === String(get()); setAttr(b, 'aria-pressed', String(p)); if (p) on = b; }
    placeLens(lens, on);
  };
  return g;
}
export function swCtl(label, get, set) {
  const b = el('button', { class: 'sw', type: 'button', role: 'switch', 'aria-checked': 'false', 'aria-label': label });
  b.addEventListener('click', () => { const v = !get(); set(v); b.setAttribute('aria-checked', String(v)); slideThumb(b, v); });
  b._sync = () => b.setAttribute('aria-checked', String(!!get()));
  return b;
}
function buildSettings() {
  if (SP) return SP;
  const gear = document.getElementById('gear');
  if (!gear) return null;
  const syncers = [];
  const add = (c) => { syncers.push(c); return c; };
  const themeSeg = add(segCtl('Theme', [['dark', 'Dark'], ['light', 'Light']], theme, setTheme));
  const size = el('input', { type: 'range', class: 'set-range', min: '80', max: '140', step: '5', 'aria-label': 'Text size' });
  const sizeV = el('b', { class: 'set-val' });
  const showSize = (v) => { sizeV.textContent = v + '%'; size.style.setProperty('--p', ((v - 80) / 60 * 100).toFixed(1) + '%'); };
  size.addEventListener('input', () => { showSize(+size.value); document.documentElement.style.setProperty('--hub-zoom', String(size.value / 100)); });
  size.addEventListener('change', () => saveSetting('textSize', +size.value));
  size._sync = () => { size.value = String(SET.textSize); showSize(SET.textSize); };
  add(size);
  const motion = add(swCtl('Reduce motion', () => SET.reduceMotion, (v) => { saveSetting('reduceMotion', v); if (v) finishAll(); toast(v ? 'Less motion' : 'Full motion', 'ok'); }));
  const refresh = add(segCtl('Refresh every', REFRESH.map((s) => [s, s + ' s']), () => SET.refresh, (v) => saveSetting('refresh', v)));
  const start = el('select', { class: 'set-sel', 'aria-label': 'Filter at start' },
    ...[['last', 'Last used'], ['all', 'All'], ['needs', 'Needs you'], ['working', 'Working'], ['idle', 'Idle'], ['stuck', 'Stuck'], ['near', 'Near full']].map(([v, t]) => el('option', { value: v, text: t })));
  start.addEventListener('change', () => saveSetting('startFilter', start.value));
  start._sync = () => { start.value = SET.startFilter; };
  add(start);
  const rowsAll = add(swCtl('Show everything in rows', () => SET.rowsAll, (v) => saveSetting('rowsAll', v)));
  const compact = add(swCtl('Compact rows', () => SET.compact, (v) => saveSetting('compact', v)));
  const count = add(swCtl('Count in the tab title', () => SET.titleCount, (v) => saveSetting('titleCount', v)));
  const ding = add(swCtl('Chime', () => SET.chime, (v) => { saveSetting('chime', v); if (v) chime(); }));
  // Versions of the hub's code (versions.js, loaded when Settings is first built): shown only once the hub answers,
  // so a view-only device (403) never sees it
  const verCard = el('section', { class: 'card span12 set-card ver-card', 'aria-label': 'Versions', hidden: true });
  verCard._sync = () => {};
  add(verCard);
  import('./versions.js').then((m) => m.mountVersions(verCard)).catch((e) => fail('versions', e));
  // Overarch's Settings is a page of its own behind the gear (00-core.js tab "Settings", 90-settings.js): a title row,
  // then a grid of cards (.card.span6 + .chead) whose rows are .oasrow. Here it takes the place of the page's content.
  const card = (title, ...rows) => el('section', { class: 'card span6 m12 set-card' }, el('div', { class: 'chead' }, el('h3', { text: title })), ...rows);
  const quick = card('Quick replies');
  quick.classList.add('quick-card');
  quick._sync = mountQuick(quick);
  add(quick);
  const panel = el('section', { id: 'setpanel', class: 'setview', 'aria-labelledby': 'set-title', hidden: true },
    el('div', { class: 'titlerow' }, el('h1', { id: 'set-title', text: 'Settings' }),
      el('span', { class: 'cmp', text: 'Saved in this browser only. The hub itself keeps the stuck time and Versions, for devices that may send replies.' })),
    el('div', { class: 'ov' },
      card('Look',
        setRow('Theme', 'Dark is the default.', themeSeg),
        accentRow(add),
        setRow('Text size', 'Sessions, the detail panel, devices and the log.', size, sizeV),
        setRow('Reduce motion', "Short fades instead of shapes that morph. Your computer's own setting also counts.", motion)),
      card('Board',
        setRow('Refresh every', 'How often the board asks the hub for news.', refresh),
        setRow('Filter at start', 'Which pill is on when the board opens.', start),
        setRow('Compact rows', 'Tighter session rows with one line of activity.', compact),
        setRow('Show everything in rows', 'Model, context and every mark, also when there is nothing unusual about them.', rowsAll),
        setRow('Count in the tab title', 'Shows "(2) Relay" while sessions need you.', count),
        setRow('Chime', 'A soft sound when a session starts needing you, while the board is open.', ding),
        alertRow(add), ...quietRows(add), ...stuckRows(add)),
      deskCard(add, card),
      card('Keys', el('div', { class: 'set-keys' }, ...KEYS.map(([k, t]) => el('div', { class: 'set-key' }, el('kbd', { text: k }), el('span', { text: t }))))),
      quick,
      sizesCard(),
      verCard));
  (viewMain() || document.body).appendChild(panel);
  gear.setAttribute('aria-controls', 'setpanel');
  SP = { panel, gear, sync: () => { for (const c of syncers) c._sync(); } };
  return SP;
}
export const settingsOpen = () => !!(SP && !SP.panel.hidden);
let setY = 0;
let hdrPage = '', hdrSet = ''; // the bar's height under the page and under Settings (syncHdr: the board's filter row goes)
// the view swaps with the page's content in place: the page is hidden (not removed), so its state, drafts and
// scroll position are all still there when Settings closes; the new view opens out of a flat bar (openWhole)
export function openSettings() {
  const p = buildSettings();
  if (!p || settingsOpen()) return;
  const vm = viewMain();
  if (vm && p.panel.parentNode !== vm) vm.appendChild(p.panel);
  const sc = pageScroller();
  setY = sc ? sc.scrollTop : 0;
  ddClose(false);
  const snap = snapScreen(vm);
  const tint = gearTint(p.gear, true); // (it reads the gear's colours: after the panel shows, that would lay out the page once more)
  for (const b of p.panel.querySelectorAll('.sw')) b._sync(); // still hidden: they stand as they are set from the first frame, with no slide
  p.panel.hidden = false;
  document.body.classList.add('set-view');
  p.gear.setAttribute('aria-expanded', 'true');
  if (syncHdr) hdrPage = syncHdr(hdrSet);
  if (sc) sc.scrollTop = 0;
  p.sync();
  tabsLens();
  gearTurn(p.gear, -90);
  // (before the change is built: a focus or a measured lens after it lays the whole page out once more, which kept
  // the first moving frame waiting)
  const f = p.panel.querySelector('.seg-b[aria-pressed=true]') || p.panel.querySelector('button');
  if (f) f.focus({ preventScroll: true });
  const sc0 = morphScreen(snap, vm);
  if (!sc0 && mode() === 'full') openWhole(p.panel);
  tint(sc0);
  screenFade(vm);
  onClock(sc0, 'lens', 'gear');
}
export function closeSettings(focus = true, morph = true) {
  const p = SP;
  if (!settingsOpen()) return;
  ddClose(false);
  const vm = viewMain(), snap = morph ? snapScreen(vm) : null;
  const tint = gearTint(p.gear, false);
  p.gear.setAttribute('aria-expanded', 'false');
  p.panel.hidden = true;
  document.body.classList.remove('set-view');
  if (syncHdr) hdrSet = syncHdr(hdrPage, morph);
  const sc = pageScroller();
  if (sc) sc.scrollTop = setY;
  tabsLens();
  gearTurn(p.gear, 90);
  if (focus) p.gear.focus({ preventScroll: true });
  for (const f of closeListeners) { try { f(); } catch (e) { fail('settings', e); } }
  const sc0 = morph ? morphScreen(snap, vm) : null;
  if (morph) { if (!sc0 && mode() === 'full') openWhole(vm); screenFade(vm); }
  tint(sc0);
  onClock(sc0, 'lens', 'gear');
}
// the gear's lit colour changes on the screen change's own clock and ends with it (a CSS transition of its own could
// still be running when a change ends early, after the hand-over): the class flips with transitions held off, and a
// run from the old colours to the new ones starts with the change's runs; without a change it is a plain short run
// the runs a screen change sets off beside it (the tab lens, a page's own lenses placed again, the gear's quarter turn)
// start before the change is built: they are moved onto its clock, so they land on the frame it hands over and not
// a frame or two after
export function onClock(s, ...cs) {
  const a0 = s && SCR === s ? s.items.find((it) => it.a) : null;
  if (!a0) return;
  for (const c of cs) for (const rec of chans.get(c) || []) if (rec.a && rec.a.playState === 'running') rec.a.startTime = a0.a.startTime;
}
function gearTint(gear, on) {
  const cs = getComputedStyle(gear), from = { color: cs.color, backgroundColor: cs.backgroundColor };
  gear.classList.add('m-notr');
  gear.classList.toggle('on', on);
  const cs2 = getComputedStyle(gear), to = { color: cs2.color, backgroundColor: cs2.backgroundColor };
  requestAnimationFrame(() => requestAnimationFrame(() => gear.classList.remove('m-notr')));
  return (s) => {
    if (from.color === to.color && from.backgroundColor === to.backgroundColor) return;
    const a0 = s && SCR === s ? s.items.find((it) => it.a) : null;
    const a = run(a0 ? 'screen' : 'gear-c', gear, [from, to], { duration: T.warp, hold: !!a0 });
    if (a && a0) a.startTime = a0.a.startTime;
  };
}
// the gear turns a quarter into place as Settings opens (from -90°) or closes (from 90°) (95-motion.js 1485)
function gearTurn(gear, from) {
  const g = gear && gear.querySelector('svg');
  if (g) run('gear', g, [{ rotate: from + 'deg' }, { rotate: '0deg' }], { duration: T.warp, still: true });
}
const closeListeners = new Set();
// a page whose own lenses were measured while hidden places them again when Settings closes
export function onSettingsClosed(fn) { closeListeners.add(fn); }
function mountGear() {
  if (document.body.classList.contains('page-login')) return;
  const end = document.querySelector('header.top .tright') || document.querySelector('header.top .top-row .end');
  if (!end || document.getElementById('gear')) return;
  const gear = el('button', { id: 'gear', class: 'iconbtn glass-hl', type: 'button', title: 'Settings (Ctrl+,)', 'aria-label': 'Settings', 'aria-expanded': 'false' });
  gear.appendChild(icon('gear'));
  // Overarch puts the gear first among the buttons on the right of its bar
  end.insertBefore(gear, end.querySelector('.btn, a') || null);
  gear.addEventListener('click', () => (settingsOpen() ? closeSettings(true) : openSettings()));
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.body.classList.contains('page-locked') && settingsOpen() && !ddIsOpen() && !document.querySelector('dialog[open]')) { e.preventDefault(); e.stopImmediatePropagation(); closeSettings(true); }
  }, true);
  onSettings(() => { if (settingsOpen()) SP.sync(); });
  command({ title: 'Settings', keys: 'Ctrl+,', run: () => (settingsOpen() ? closeSettings(true) : openSettings()) });
  // the Usage tab has its own key (the palette lists it as "Go to Usage" with the other pages)
  command({ title: 'Go to Usage', keys: 'Alt+U', run: () => goView('/usage.html'), hidden: true });
  command({ title: 'Command palette', keys: 'Ctrl+Shift+K', run: openPalette, hidden: true });
  command({ title: 'Command palette', keys: 'Ctrl+K', run: openPalette, hidden: true, fallback: true });
  paletteSource(() => {
    const here = location.pathname === '/index.html' ? '/' : location.pathname;
    const pages = [['/usage.html', 'Usage'], ['/', 'Board'], ['/devices.html', 'Devices'], ['/audit.html', 'Security log']]
      .filter(([p]) => (p !== here || settingsOpen()) && !(p === '/audit.html' && document.body.classList.contains('no-control')));
    return [
      { title: theme() === 'light' ? 'Switch to the dark theme' : 'Switch to the light theme', run: () => setTheme(theme() === 'light' ? 'dark' : 'light') },
      ...pages.map(([p, t]) => ({ title: 'Go to ' + t, run: () => goView(p) })),
    ];
  });
}

// ---------- the page tabs (bible_page.html .tabs 60-68, 469-476): the lens sits under the page you are on and glides
// to the one you press before that page opens; while Settings is open no tab is lit ----------
export function tabsLens() {
  const nav = document.getElementById('tabs');
  const lens = nav && nav.querySelector('.lens');
  if (!lens) return;
  const cur = settingsOpen() ? null : nav.querySelector('a[aria-current=page]');
  if (!cur) { lens.style.setProperty('opacity', '0'); lens._at = null; return; }
  placeLens(lens, cur, true);
}
// --hdr-h: where the top bar ends, for what sits under it (the detail panel; bible_page.html placeReader --rtop)
// set again by showView in the same step as the view swap: the board's filter row makes the bar taller, and a height
// that follows the bar (the Usage tab fills the window, app.css main.ushell) must not change during the screen change
let syncHdr = null;
function trackHeader() {
  const b = document.getElementById('chromebar');
  if (!b) return;
  let at = '';
  const put = (h) => { if (h !== at) document.documentElement.style.setProperty('--hdr-h', at = h); };
  const set = () => { put(Math.max(0, Math.ceil(b.getBoundingClientRect().bottom)) + 'px'); return at; };
  // last: the height this view had when it was left. Written first, it is nearly always right, and then the measuring
  // finds nothing to change (a new height lays the whole page out a second time)
  syncHdr = (last, measure = true) => { const was = at; if (last) put(last); if (measure) set(); return was; };
  if (window.ResizeObserver) new ResizeObserver(set).observe(b);
  window.addEventListener('resize', set);
  set();
}
// ---------- the four tabs as views of one document ----------
// Usage is the first tab and where the app opens; the order below is the tabs' order.
// Each tab is still its own page: /usage.html, /, /devices.html and /audit.html each load and work on their own. Once a
// page is idle it fetches the other three pages from the hub (same origin, signed in; a redirect to the sign-in page is refused),
// adds their parts to this document marked with data-view (app.css shows only the current view's), and runs their
// scripts, which do their own sign-in check and load their data in the background. A tab click then only swaps which
// view shows, puts the new address in the history and tells that view to refresh (onView), so its data is fresh
// right after the switch. Nothing replays an entrance; the tab lens glides as before. A view that is not ready yet
// (or failed to load) is still a normal page change.
const VIEWS = { '/usage.html': 'usage', '/': 'board', '/index.html': 'board', '/devices.html': 'devices', '/audit.html': 'audit' };
const VPATH = { usage: '/usage.html', board: '/', devices: '/devices.html', audit: '/audit.html' };
const VSCRIPT = { usage: '/js/usage.js', board: '/js/board.js', devices: '/js/devices.js', audit: '/js/audit.js' };
const VCLS = { usage: 'page-usage', board: 'page-board', devices: 'page-devices', audit: 'page-audit' };
// body classes that belong to one view's state and must not shape the others (the board's open detail panel)
const VBODY = ['panel-open'];
const VS = new Map(); // view -> { state: 'loading' | 'ready' | 'failed', title, y, body: [], p }
const VPARTS = 'main.shell, a.skip, section.panel, footer.explore, dialog';
export function currentView() { return (HAS_DOC && document.documentElement.dataset.view) || null; }
export const viewOf = (path) => VIEWS[path] || null;
const viewReady = (v) => !!(VS.get(v) && VS.get(v).state === 'ready');
// A view loaded ahead is ready once its page script has drawn its first data (the script says so: viewDrawn), not
// when the script has only started.
const DRAWN = new Map();
function drawnP(v) {
  let d = DRAWN.get(v);
  if (!d) { d = {}; d.p = new Promise((r) => { d.done = r; }); DRAWN.set(v, d); }
  return d;
}
export function viewDrawn(v) { if (HAS_DOC) drawnP(v).done(); }
// A tab asked for while it is still loading ahead is waited for (a moment at most) and then shown as a view, rather
// than opened as a page change onto placeholders; the newest request wins.
let wantView = null;
function whenView(v, href) {
  const s = VS.get(v);
  if (!s || s.state !== 'loading' || !s.p) return false;
  wantView = v;
  Promise.race([s.p, new Promise((r) => setTimeout(r, 1500))]).then(() => {
    if (wantView !== v) return;
    wantView = null;
    if (currentView() === v) return;
    if (viewReady(v)) showView(v); else location.assign(href);
  });
  return true;
}
// the view's own <main>; a page script looks up its nodes inside it, since the board and the page itself have more of the same classes
export function viewMain(v = currentView()) {
  if (!HAS_DOC) return null;
  return (v && document.querySelector('main.shell[data-view="' + v + '"]')) || document.querySelector('main.shell');
}
const viewListeners = [];
// fn runs each time view `v` is shown again by a tab click (refresh what it shows)
export function onView(v, fn) { viewListeners.push({ v, fn }); }
export function goView(path) {
  const v = viewOf(path);
  if (v && v === currentView()) { if (settingsOpen()) closeSettings(false); return; }
  if (v && viewReady(v)) showView(v); else if (!v || !whenView(v, path)) location.assign(path);
}
function initViews() {
  const v = viewOf(location.pathname);
  const main = document.querySelector('main.shell');
  if (!v || !main || !document.getElementById('tabs') || !document.body.classList.contains(VCLS[v])) return;
  for (const n of [main, document.getElementById('subrow'), ...main.parentNode.querySelectorAll(':scope > a.skip'),
    ...document.querySelectorAll('body > :is(section.panel, footer.explore, dialog)')]) if (n) n.dataset.view = v;
  document.documentElement.dataset.view = v;
  VS.set(v, { state: 'ready', title: document.title, y: 0, body: [] });
  // each view keeps its own scroll (showView); the browser's own restore on Back would undo it
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  window.addEventListener('popstate', () => {
    const to = viewOf(location.pathname);
    if (!to || to === currentView()) return;
    if (viewReady(to)) showView(to, false); else location.reload();
  });
  const idle = () => (window.requestIdleCallback ? requestIdleCallback(preloadViews, { timeout: 1500 }) : setTimeout(preloadViews, 500));
  if (document.readyState === 'complete') idle(); else window.addEventListener('load', idle, { once: true });
}
function preloadViews() { for (const v of Object.keys(VPATH)) loadView(v); }
function loadView(v) {
  if (!v || VS.has(v)) return;
  const s = { state: 'loading', y: 0, body: [] };
  VS.set(v, s);
  s.p = (async () => {
    const res = await fetch(VPATH[v], { credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { Accept: 'text/html' } });
    if (!res.ok) throw new Error('page ' + res.status);
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    if (!doc.body.classList.contains(VCLS[v])) throw new Error('not that page');
    for (const l of doc.querySelectorAll('head link[rel=stylesheet]')) {
      const href = l.getAttribute('href');
      if (/^\/css\/[a-z-]+\.css$/.test(href) && !document.querySelector('link[rel=stylesheet][href="' + href + '"]')) document.head.appendChild(el('link', { rel: 'stylesheet', href }));
    }
    // the board's parts go first, so the board's own lookups (by id, in document order) find its nodes
    const mains = [...document.querySelectorAll('main.shell')].filter((m) => !m.closest('#m-screen'));
    const at = v === 'board' ? mains[0] : null, last = mains[mains.length - 1];
    let after = last;
    for (const n0 of [...doc.body.children].filter((n) => n.matches(VPARTS))) {
      const n = document.adoptNode(n0);
      n.dataset.view = v;
      if (n.matches('main.shell, a.skip')) {
        if (at) at.parentNode.insertBefore(n, at); else { after.after(n); after = n; }
      } else document.body.appendChild(n);
    }
    const sub = doc.getElementById('subrow'), bar = document.getElementById('chromebar');
    if (sub && bar) { const n = document.adoptNode(sub); n.dataset.view = v; bar.appendChild(n); }
    s.title = doc.title;
    await import(VSCRIPT[v]);
    // its first data drawn (viewDrawn), or 5 s at most (a view that cannot read its data still opens)
    await Promise.race([drawnP(v).p, new Promise((r) => setTimeout(r, 5000))]);
    s.state = 'ready';
  })().catch((e) => {
    fail('view ' + v + ' not loaded ahead', e);
    s.state = 'failed';
    for (const n of document.querySelectorAll('[data-view="' + v + '"]')) if (n !== document.documentElement) n.remove();
  });
}
function showView(v, push = true) {
  const from = currentView(), s = VS.get(v), f = VS.get(from);
  if (!s || v === from) return;
  wantView = null;
  // the screen as it is drawn now (Settings, if open) is measured and copied before anything changes (morphScreen)
  const snap = snapScreen(viewMain(from), settingsOpen() ? [] : extrasOf(from));
  // an open dialog (a board form, a confirm box) belongs to the view being left: it closes, a confirm answers no
  for (const d of document.querySelectorAll('dialog[open]')) closeDialog(d);
  if (settingsOpen()) closeSettings(false, false);
  ddClose(false);
  const b = document.body.classList, sc = pageScroller();
  if (f) { f.y = sc ? sc.scrollTop : 0; f.hdr = document.documentElement.style.getPropertyValue('--hdr-h'); f.body = VBODY.filter((c) => b.contains(c)); }
  for (const c of VBODY) b.toggle(c, s.body.includes(c));
  for (const c of Object.values(VCLS)) b.toggle(c, c === VCLS[v]);
  document.documentElement.dataset.view = v;
  if (snap && !s.y && !s.shown) parkFirst(viewMain(v));
  s.shown = true;
  // every write first, then one layout (the bar measured), then the scroll
  const nav = document.getElementById('tabs');
  for (const a of nav.querySelectorAll('a[href]')) {
    a.classList.remove('going');
    if (viewOf(new URL(a.href).pathname) === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  if (syncHdr) syncHdr(s.hdr);
  if (s.title) document.title = s.title;
  if (sc && sc.scrollTop !== (s.y || 0)) sc.scrollTop = s.y || 0;
  if (push) history.pushState({ view: v }, '', VPATH[v]);
  bridge('win_state'); // the hub's own window notes the tab, to come back to it (hub_app.py look_at_page)
  tabsLens();
  // lenses and fades measured while the view was hidden are placed again (as when Settings closes)
  for (const fn of closeListeners) { try { fn(); } catch (e) { fail('view', e); } }
  // the old screen's panels merge and warp into the new one's in place (one clock: T.warp, EASE)
  const sc0 = morphScreen(snap, viewMain(v), extrasOf(v));
  screenFade(viewMain(v));
  // then the view refreshes (its listeners put the re-read after the change with afterScreen)
  for (const l of viewListeners) if (l.v === v) { try { l.fn(); } catch (e) { fail('view ' + v, e); } }
  onClock(sc0, 'lens');
}
function initTabs() {
  trackHeader();
  const nav = document.getElementById('tabs');
  if (!nav) return;
  edgeFade(nav);
  tabsLens();
  // a page brought back by Back/Forward still has the tab you left by marked
  window.addEventListener('pageshow', () => { for (const x of nav.querySelectorAll('a.going')) x.classList.remove('going'); document.documentElement.classList.remove('vt'); });
  window.addEventListener('resize', () => { const l = nav.querySelector('.lens'); if (l) l._at = null; tabsLens(); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { const l = nav.querySelector('.lens'); if (l) l._at = null; tabsLens(); });
  // pointing at or focusing a tab starts loading it if the idle preload has not yet
  const early = (e) => { const a = e.target.closest && e.target.closest('a[href]'); if (a && VS.size) loadView(viewOf(new URL(a.href).pathname)); };
  nav.addEventListener('pointerover', early);
  nav.addEventListener('focusin', early);
  // on a narrow window the strip scrolls: the focused tab is brought fully into it
  nav.addEventListener('focusin', (e) => e.target.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  nav.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    if (a.getAttribute('aria-current') === 'page') {
      // the page you are on: closes Settings, or goes back to the top
      e.preventDefault();
      if (settingsOpen()) closeSettings(false);
      else { const sc = pageScroller(); if (sc) sc.scrollTo({ top: 0, behavior: mode() === 'full' ? 'smooth' : 'auto' }); }
      return;
    }
    // a tab loaded ahead of time (the tabs as views, below) shows at once; the others are still a page change
    const to = viewOf(new URL(a.href).pathname);
    if (to && viewReady(to)) { e.preventDefault(); showView(to); return; }
    // still loading ahead: it shows as a view the moment its text is in (whenView)
    if (to && whenView(to, a.href)) { e.preventDefault(); return; }
    if (mode() !== 'full') return;
    // with page transitions (app.css @view-transition) the next page opens at once and the browser glides the lens
    // from this tab to that one while the top bar stays put; without them the lens glides first, then the page opens
    if (window.CSSViewTransitionRule) { a.classList.add('going'); return; }
    e.preventDefault();
    for (const x of nav.querySelectorAll('a')) x.classList.toggle('going', x === a);
    const lens = nav.querySelector('.lens');
    if (lens) { if (!lens._at) { lens.style.setProperty('opacity', '1'); } placeLens(lens, a, true); }
    setTimeout(() => location.assign(a.href), T.warp);
  });
}

// ---------- pill rows that scroll sideways: faded edges, and the mouse wheel scrolls them (bible_page.html .tabs.ovf) ----------
export function edgeFade(row) {
  if (!row) return;
  const check = () => {
    const over = row.scrollWidth - row.clientWidth;
    row.classList.toggle('ovf', over > 1);
    row.classList.toggle('ovf-l', over > 1 && row.scrollLeft > 1);
    row.classList.toggle('ovf-r', over > 1 && row.scrollLeft < over - 1);
  };
  row.addEventListener('scroll', check, { passive: true });
  if (window.ResizeObserver) new ResizeObserver(check).observe(row);
  // a row filled after load (the usage strip) keeps its own size while its content grows: check again then too
  if (window.MutationObserver) new MutationObserver(() => requestAnimationFrame(check)).observe(row, { childList: true });
  window.addEventListener('resize', check);
  row.addEventListener('wheel', (e) => {
    if (!row.classList.contains('ovf') || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.preventDefault();
    row.scrollLeft += e.deltaY;
  }, { passive: false });
  check();
}

if (HAS_DOC) {
  toastBox();
  mountGear();
  initViews();
  initTabs();
  // a file dropped on the window would make the browser open it and throw the page away, drafts included
  for (const k of ['dragover', 'drop']) {
    window.addEventListener(k, (e) => {
      const d = e.dataTransfer, f = d && [...(d.types || [])].includes('Files');
      if (f && !e.defaultPrevented) { e.preventDefault(); if (k === 'dragover') d.dropEffect = 'none'; }
    });
  }
}
