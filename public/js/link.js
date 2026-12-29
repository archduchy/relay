import { goView, afterScreen } from './util.js';
// The open session is in the address (G26): /#s=<id>. The address is only replaced, never added to the history, so Back
// goes where it always went. What stands after the # never leaves the browser.
const RE = /^#s=([A-Za-z0-9_-]{1,64})$/;
let B = null; // the board's side: { S, onBoard, openPanel, closePanel }
let wanted = null; // the session of the address this page was opened with, until the board has its sessions

export const linkOf = (id) => location.origin + '/#s=' + id;
const inHash = () => (RE.exec(location.hash) || [])[1] || null;
/** After a session was opened or closed, and when the board shows again: the address says which one it is. */
export function syncLink() {
  if (!B || !B.onBoard()) return;
  if (B.S.openId) wanted = null;
  const id = B.S.openId || wanted;
  if (id !== inHash()) history.replaceState(history.state, '', location.pathname + location.search + (id ? '#s=' + id : ''));
}
/** Opens the session of the address. all: the list was read just now, so one that is not in it has ended (the panel says so). */
export function openLink(all) {
  if (!wanted || !B.onBoard() || !(all || B.S.byId.has(wanted))) return;
  const id = wanted;
  wanted = null;
  B.openPanel(id);
}
export function initLink(board) {
  B = board;
  wanted = B.onBoard() ? inHash() : null;
  window.addEventListener('hashchange', () => {
    if (!B.onBoard()) return;
    const id = inHash();
    if (id === B.S.openId) return;
    if (!id) { wanted = null; if (!location.hash) B.closePanel(); return; }
    wanted = id;
    if (B.S.counts) openLink(true);
  });
  // from another tab of the hub, or a click on a Windows notice (desktop/BRIDGE.md)
  window.addEventListener('hub-open-session', (e) => {
    const id = e.detail && e.detail.id;
    if (!RE.test('#s=' + id)) return;
    e.preventDefault();
    goView('/'); // (on the board already: only Settings closes)
    // one this board does not know yet opens with its next reading (or is said to have ended)
    afterScreen(() => { if (B.S.openId !== id) { wanted = id; openLink(false); } });
  });
}
