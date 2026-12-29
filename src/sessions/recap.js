// A session's recap: the `recap` a wrap-up call was given, or (rarely there) an away summary. Text from a history:
// redacted before it is cut.
import { safeLine } from './transcript.js';

export const RECAP_CHARS = 300;
export const WRAP_UP = /wrap_up$/; // as plan.js matches it

/** The recap a content block of an assistant line carries, or null. */
export function recapOfBlock(b) {
  if (b?.type !== 'tool_use' || !WRAP_UP.test(String(b.name))) return null;
  const text = b.input?.recap;
  return typeof text === 'string' && text.trim() ? text : null;
}

/** `{ at, text }` of the newest recap in these lines, or null. A call whose result was an error does not count. */
export function lastRecap(entries, max = RECAP_CHARS) {
  const failed = new Set();
  for (let i = entries.length - 1; i >= 0; i--) {
    const o = entries[i];
    if (o.isSidechain) continue;
    const at = Date.parse(o.timestamp || '') || 0;
    if (o.type === 'system') {
      if (o.subtype === 'away_summary' && typeof o.content === 'string' && o.content.trim()) return { at, text: safeLine(o.content, max) };
      continue;
    }
    const content = o.message?.content;
    if (!Array.isArray(content)) continue;
    for (let n = content.length - 1; n >= 0; n--) {
      const b = content[n];
      if (o.type === 'user' && b?.type === 'tool_result' && b.is_error) failed.add(b.tool_use_id);
      else if (o.type === 'assistant') {
        const text = failed.has(b?.id) ? null : recapOfBlock(b);
        if (text) return { at, text: safeLine(text, max) };
      }
    }
  }
  return null;
}
