// A session that has ended, opened to be read (F15): what the hub knows of it, and the panel without anything that
// sends. One that ends while it is open keeps its reply box, so that a half-written text can still be copied.
import { el, setText } from './util.js';
import { modelName } from './row-bits.js';
import { when } from './read-bits.js';

const known = new Map(); // id -> { title, project, accountLabel, model, endedAt }, in memory only
export function noteEnded(r) {
  const id = r.id || r.sessionId;
  known.set(id, { ...known.get(id), ...Object.fromEntries(['title', 'project', 'accountLabel', 'model', 'endedAt'].filter((k) => r[k]).map((k) => [k, r[k]])) });
}
export const endedTitle = (id) => (known.get(id) || {}).title || '';
export function endedLine(id) {
  const r = known.get(id);
  return r ? [r.accountLabel, r.project, r.model && modelName(r.model), r.endedAt ? 'ended ' + when(r.endedAt).replace(/\s([AP]M)$/, '\u00a0$1') : 'ended'].filter(Boolean).join(' · ') : '';
}
/** With every opening of a session in `panel`. readOnly: it is not running, and nothing half-written waits for it. */
export function markEnded(panel, readOnly) {
  panel.classList.toggle('ended', readOnly);
  let n = panel.querySelector(':scope > .ended-note');
  if (!readOnly) return void (n && n.remove());
  if (!n) { n = el('p', { class: 'ended-note' }); panel.append(n); }
  setText(n, 'This session has ended. It can be read here, not replied to.');
}
