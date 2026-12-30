// The usage figures over time, for the chart: every sample the files already hold (data/usage-history.json and each
// Claude app's plan-usage-history.json, read-only), thinned to what a chart can show. Nothing is invented or filled in,
// and no Claude session is ever asked. A file is read again only when its time or size changed.
import fs from 'node:fs/promises';
import { ACCOUNT_ORDER, ACCOUNT_ID_RE, accountLabel, historyFiles, readHistoryFile, cleanSeries, cleanLabel, labelOf, clampPercent } from './usage.js';
import { warnOnce, warnUnlessMissing } from './warn.js';

export const MAX_POINTS = 400;
const DAY = 86400000;
const SAMPLES = 100000; // per limit and file: all of them (the file's size is bounded)
const DROP = 0.5; // less than this is rounding, not a reset
const GAP_MS = 3600000; // the app samples every ~15 min while it records at all

/**
 * At most `max` of the points ([t, percent], oldest first, one per time). Kept before anything else: the first, the last,
 * the highest, both sides of every reset drop and the high of every stretch between two; then where a high was first
 * reached and the edges of gaps; then the highest point of each equal slice of time. Only when the drops alone are more
 * than fit (hundreds of resets) do the smallest ones go.
 */
export function thin(points, max = MAX_POINTS) {
  const n = points.length;
  if (n <= max) return points;
  const p = (i) => points[i][1];
  const t = (i) => points[i][0];
  const keep = new Set();
  const add = (...list) => {
    const fresh = list.filter((i) => !keep.has(i));
    if (keep.size + fresh.length <= max) for (const i of fresh) keep.add(i);
  };
  const drops = [];
  const highs = []; // [first, last] place of each stretch's high
  let top = 0, first = 0, lastTop = 0, all = 0;
  for (let i = 1; i <= n; i++) {
    const dropped = i < n && p(i) < p(i - 1) - DROP;
    if (i === n || dropped) { highs.push([first, lastTop]); top = first = lastTop = i; if (dropped) drops.push(i); continue; }
    if (p(i) > p(first)) first = lastTop = i;
    else if (p(i) === p(first)) lastTop = i;
  }
  for (let i = 1; i < n; i++) if (p(i) > p(all)) all = i;
  add(0);
  add(n - 1);
  add(all);
  drops.sort((a, b) => (p(b - 1) - p(b)) - (p(a - 1) - p(a)));
  for (const i of drops) add(i - 1, i);
  for (const [, last] of highs) add(last);
  for (const [at] of highs) add(at);
  for (let i = 1; i < n; i++) if (t(i) - t(i - 1) > GAP_MS) add(i - 1, i);
  const room = max - keep.size;
  if (room > 0) {
    const span = (t(n - 1) - t(0)) / room || 1;
    const best = new Map();
    for (let i = 0; i < n; i++) {
      if (keep.has(i)) continue;
      const slot = Math.min(room - 1, Math.floor((t(i) - t(0)) / span));
      if (!best.has(slot) || p(i) > p(best.get(slot))) best.set(slot, i);
    }
    for (const i of best.values()) add(i);
  }
  return [...keep].sort((a, b) => a - b).map((i) => points[i]);
}

/** `root`: where the apps keep their data; `histFile`: data/usage-history.json or null. */
export function createUsageHistory({ root = null, fileBytes = 256 * 1024, histFile = null, now = () => Date.now() } = {}) {
  const cache = new Map(); // file -> { size, mtimeMs, data }

  async function cached(file, read) {
    let st;
    try { st = await fs.stat(file); } catch (err) { cache.delete(file); warnUnlessMissing('usage chart: a record was not read', err); return null; }
    const hit = cache.get(file);
    if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.data;
    const data = await read(st);
    if (data) cache.set(file, { size: st.size, mtimeMs: st.mtimeMs, data }); // a failed read is tried again
    return data;
  }

  /** The hub's own kept figures: account -> Map(label key -> [{ t, p }]). */
  async function kept() {
    if (!histFile) return new Map();
    const got = await cached(histFile, async (st) => {
      if (!st.isFile() || st.size > 4 * fileBytes) return null;
      try {
        const json = JSON.parse(await fs.readFile(histFile, 'utf8'));
        if (json?.version !== 1 || !json.accounts || typeof json.accounts !== 'object') return null;
        const out = new Map();
        for (const [id, obj] of Object.entries(json.accounts)) {
          if (ACCOUNT_ID_RE.test(id)) out.set(id, cleanSeries(obj, { maxPoints: SAMPLES, maxLabels: 12, oldest: 0 }));
        }
        return out;
      } catch (err) { warnOnce('usage chart: usage-history.json was not read', err); return null; }
    });
    return got || new Map();
  }

  return {
    /** The last `days` days: `[{ account, label, windows: [{ label, points: [[t, percent]] }] }]`. */
    async get(accounts, days) {
      const at = now();
      const oldest = at - days * DAY, newest = at + 60000;
      const mine = await kept();
      const ids = new Map(accounts.map((a) => [a.id, a.label]));
      for (const id of [...ACCOUNT_ORDER, ...mine.keys()]) if (!ids.has(id)) ids.set(id, accountLabel(id));
      const out = [];
      for (const [id, label] of ids) {
        const windows = new Map(); // label key -> { label, at: Map(time -> percent) }
        const put = (name, t, percent) => {
          if (!(t >= oldest && t <= newest)) return;
          const k = name.toLowerCase();
          let w = windows.get(k);
          if (!w) windows.set(k, w = { label: cleanLabel(name), at: new Map() });
          w.at.set(t, clampPercent(percent));
        };
        for (const [k, pts] of mine.get(id) || []) for (const x of pts) put(labelOf(k), x.t, x.p);
        // the app's own record last: where both have a time, its figure stands
        for (const file of historyFiles(root, id)) {
          const r = await cached(file, () => readHistoryFile(file, { maxBytes: fileBytes, seriesMax: SAMPLES }));
          for (const [name, pts] of Object.entries(r?.series || {})) for (const x of pts) put(name, x.t, x.p);
        }
        out.push({ account: id, label, windows: [...windows.values()].map((w) => ({ label: w.label, points: thin([...w.at].sort((a, b) => a[0] - b[0])) })) });
      }
      return out;
    },
  };
}
