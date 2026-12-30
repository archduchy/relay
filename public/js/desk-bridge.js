// The methods of the hub's own window (desktop/BRIDGE.md). In a browser there are none, and an older window lacks the
// newer ones, so each is asked for by itself. A call the window does not take gets no answer at all: every call has a
// time limit here, and "no answer" is null, like "no such method".
import { fault } from './fault.js';

const LIMIT_MS = 3000;
export const has = (name) => typeof window !== 'undefined' && typeof window.pywebview?.api?.[name] === 'function';
export function call(name, ...args) {
  if (!has(name)) return Promise.resolve(null);
  return new Promise((done) => {
    const t = setTimeout(() => done(null), LIMIT_MS), end = (v) => { clearTimeout(t); done(v ?? null); };
    const none = (e) => { fault('window: ' + name, e); end(null); };
    try { Promise.resolve(window.pywebview.api[name](...args)).then(end, none); } catch (e) { none(e); }
  });
}
/** fn runs once the window's methods are there: now, or with its event. Never in a browser. */
export function onDesk(fn) {
  if (has('win_state')) fn();
  else window.addEventListener('pywebviewready', () => { if (has('win_state')) fn(); }, { once: true });
}
