// GET /api/waste (G29): where tokens went that need not have. From the token count; titles from the histories.
import { dayOf } from './tokens-store.js';
import { namer, shown, kept } from './report-bits.js';

const KEEP_MS = 30000;
const turn = () => new Promise((r) => setImmediate(r));

export function createWasteReport({ sessions, tokens, now }) {
  return { get: kept(KEEP_MS, now, async (days) => {
    const from = dayOf(now(), days - 1);
    const [y, m, d] = from.split('-').map(Number);
    const fromMs = new Date(y, m - 1, d).getTime();
    const count = await tokens.query('waste', { from, fromMs });
    if (!count) return { since: null, long: [], wakes: [], models: [] };

    const looked = new Map(); // session id -> what its history shows, or null when it is gone
    const look = async (sid) => {
      if (!looked.has(sid)) {
        const h = typeof sessions.findHistory === 'function' ? await sessions.findHistory(sid) : null;
        looked.set(sid, h ? await sessions.lookAtSession(h) : null);
        await turn();
      }
      return looked.get(sid);
    };
    const nameOf = namer(count.folders, []);
    const rows = async (list) => {
      const out = [];
      for (const r of list) {
        const s = await look(r.sid);
        const [ry, rm, rd] = (r.day || from).split('-').map(Number);
        out.push({ sessionId: r.sid, title: s?.title || '', project: nameOf(r.folder).label, model: shown(r.model), tokens: r.tokens, replies: r.replies,
          // a day is all the count keeps for a session: its last words where they are on that day or later
          at: r.at ?? Math.max(s?.endedAt || 0, new Date(ry, rm - 1, rd).getTime()) });
      }
      return out;
    };
    // wakes are kept from `wakeFrom` on, and nothing is older than what the count itself is complete from
    const since = count.ready && count.wakeFrom !== null ? Math.max(fromMs, count.wakeFrom, count.completeSinceMs || 0) : null;
    return { since, long: await rows(count.long), wakes: await rows(count.wakes), models: await rows(count.models) };
  }) };
}
