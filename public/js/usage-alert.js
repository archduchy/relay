// A notice when a limit gets close (docs/features-build.md F20): one per account, limit and period, from the
// figures a page has read anyway. It is a line under the title (js/health.js), where it covers nothing, until it is
// dismissed or the limit starts over. The line it is told at is kept in this browser (Settings › Usage alert), and so is
// what was told, for every window of it. In the quiet hours and in a hidden window it waits.
import { setting, onSettings } from './util.js';
import { isQuiet, quietEnd } from './quiet.js';
import { pct, limitWords, keyOf, lengthMs, outdated, whenText } from './limits.js';
import { noStore } from './fault.js';

const TOLD = 'hub-alert-told'; // localStorage: { "<account>|<limit>": <until when this period runs> }
const GONE = 'hub-alert-gone'; // the same, for those he has dismissed
let last = null, timer = 0;
const mem = {};
const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch (e) { noStore(e); return mem[k] || {}; } };
function keep(k, o) { mem[k] = o; try { localStorage.setItem(k, JSON.stringify(o)); } catch (e) { noStore(e); } }
const told = () => read(TOLD);
const drawn = () => document.dispatchEvent(new CustomEvent('hub-limit-notes'));
const name = ({ a, w }) => { const x = limitWords(w.label); return (a.label || a.id) + ': ' + x.name.toLowerCase() + (x.sub && x.sub !== 'All models' ? ' (' + x.sub + ')' : '') + ' ' + pct(w.percentUsed) + ' used'; };
/** The limits that were told, are still over the line and were not dismissed: for the line under the title. */
export function usageNotes() {
  const line = setting('usageAlert'), was = told(), gone = read(GONE), out = [];
  if (!line || !last || isQuiet()) return out;
  for (const a of last.accounts || []) {
    for (const w of a.source ? a.windows || [] : []) {
      const k = a.id + '|' + keyOf(w.label), reset = Date.parse(w.resetsAt) || 0;
      if (!was[k] || gone[k] || typeof w.percentUsed !== 'number' || w.percentUsed < line || outdated(a, w)) continue;
      out.push({ key: k, line: name({ a, w }), what: reset ? 'It starts over ' + whenText(reset) + '.' : 'When it starts over is not known.' });
    }
  }
  return out;
}
export function dismissNote(k) { keep(GONE, { ...read(GONE), [k]: told()[k] || Date.now() }); drawn(); }

/** With every reading of GET /api/usage, on whichever tab. */
export function noteUsage(usage) {
  if (usage) last = usage;
  clearTimeout(timer);
  const line = setting('usageAlert'), now = Date.now();
  if (!line || !last || document.hidden) return void drawn();
  if (isQuiet(now)) { drawn(); timer = setTimeout(noteUsage, Math.min(quietEnd(now) - now + 50, 2 ** 31 - 1)); return; }
  const was = told(), out = {}, gone = read(GONE);
  for (const [k, end] of Object.entries(was)) if (Number(end) > now) out[k] = end; // a period that is over is forgotten
  for (const a of last.accounts || []) {
    for (const w of a.source ? a.windows || [] : []) {
      if (typeof w.percentUsed !== 'number' || outdated(a, w)) continue;
      const k = a.id + '|' + keyOf(w.label), reset = Date.parse(w.resetsAt) || 0, len = lengthMs(w.label);
      // the next period has begun already: it resets well after the one that was told
      if (out[k] && reset && reset > out[k] + len / 2) delete out[k];
      if (w.percentUsed < line) { if (!reset) delete out[k]; continue; } // (without a known reset, a fall says that it has started over)
      if (out[k]) { if (reset > out[k]) out[k] = reset; continue; }
      out[k] = reset || now + len;
      delete gone[k]; // what was dismissed was the period before
    }
  }
  for (const k of Object.keys(gone)) if (!out[k]) delete gone[k];
  keep(GONE, gone);
  if (JSON.stringify(out) !== JSON.stringify(was)) keep(TOLD, out);
  drawn();
}
let wired = false;
export function initUsageAlert() {
  if (wired) return; // the board and the Usage tab share one document
  wired = true;
  document.addEventListener('visibilitychange', () => noteUsage());
  onSettings((s, k) => { if (['usageAlert', 'quietOn', 'quietFrom', 'quietTo'].includes(k)) noteUsage(); });
}
