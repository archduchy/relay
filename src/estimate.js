
const HOUR = 3600000;
const DAY = 24 * HOUR;

/** How long a limit's window is, from its label ("5-hour", "Weekly · Opus"); null when the label does not say. */
export function windowLength(label) {
  const s = String(label || '').toLowerCase();
  const h = /(\d+)\s*-?\s*h(ou)?r/.exec(s);
  if (h) return Number(h[1]) * HOUR;
  if (/week|7.?day/.test(s)) return 7 * DAY;
  if (/\bday|daily|24.?h/.test(s)) return DAY;
  return null;
}

const toMs = (v) => (typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN);

/**
 * @param {object} o
 * @param {Array<{t:number|string, p:number, r?:number|string|null}>} o.points  earlier figures of this limit (any order)
 * @param {{t:number|string, p:number, r?:number|string|null}} o.current  the figure on screen
 * @param {number} o.now  ms
 * @param {string} [o.label]  the limit's label (window length)
 * @param {number|null} [o.lengthMs]  window length, when known otherwise
 * @returns {{state:string, hitAt:string|null, resetsAt:string|null, perHour:number|null, basis:string|null,
 *            sinceAt:string|null, points:number, atReset:number|null, readAt:string|null}}
 */
export function estimateFull({ points = [], current, now, label = '', lengthMs, maxAgeMs, minSpanMs = 30 * 60000 } = {}) {
  const len = lengthMs === undefined ? windowLength(label) : lengthMs;
  const out = (state, extra = {}) => ({ state, hitAt: null, resetsAt: null, perHour: null, basis: null, sinceAt: null, points: 0, atReset: null, readAt: null, ...extra });
  const cur = current && { t: toMs(current.t), p: Number(current.p), r: current.r == null ? null : toMs(current.r) };
  if (!cur || !Number.isFinite(cur.t) || !Number.isFinite(cur.p)) return out('not_enough');
  const resetMs = Number.isFinite(cur.r) ? cur.r : null;
  const base = { resetsAt: resetMs ? new Date(resetMs).toISOString() : null, readAt: new Date(cur.t).toISOString() };
  // a figure from before a reset, or older than the limit is long, says nothing about now: not even that it is full
  if (resetMs && resetMs <= now) return out('reset_since', base);
  if (len && now - cur.t >= len) return out('too_old', base);
  if (cur.p >= 100) return out('full', base);
  const maxAge = maxAgeMs ?? (len ? Math.min(12 * HOUR, len / 2) : 12 * HOUR);
  if (now - cur.t > maxAge) return out('too_old', base);

  // the points of this window only, oldest first, the figure on screen last
  const start = resetMs && len ? resetMs - len : -Infinity;
  let pts = points
    .map((x) => ({ t: toMs(x.t), p: Number(x.p), r: x.r == null ? null : toMs(x.r) }))
    .filter((x) => Number.isFinite(x.t) && Number.isFinite(x.p) && x.t >= start && x.t < cur.t)
    .sort((a, b) => a.t - b.t);
  pts.push(cur);
  // a drop (beyond rounding), or a later reset time, means the window reset between two points: keep what follows
  for (let i = pts.length - 1; i > 0; i--) {
    const a = pts[i - 1], b = pts[i];
    const resetMoved = Number.isFinite(a.r) && Number.isFinite(b.r) && b.r - a.r > HOUR;
    if (b.p < a.p - 0.5 || resetMoved) { pts = pts.slice(i); break; }
  }

  const lookback = len ? Math.min(len, DAY) : DAY;
  const recent = pts.filter((x) => x.t >= cur.t - lookback);
  let perMs = null, basis = null, since = null, used = 0;
  if (recent.length >= 2 && cur.t - recent[0].t >= minSpanMs) {
    perMs = (cur.p - recent[0].p) / (cur.t - recent[0].t);
    basis = 'recent';
    since = recent[0].t;
    used = recent.length;
  } else if (Number.isFinite(start) && cur.t - start >= minSpanMs) {
    perMs = cur.p / (cur.t - start); // usage was 0 when the window began
    basis = 'since_start';
    since = start;
    used = 1;
  }
  if (perMs === null) return out('not_enough', { ...base, points: pts.length });
  const info = { ...base, perHour: Math.round(perMs * HOUR * 100) / 100, basis, sinceAt: new Date(since).toISOString(), points: used };
  if (!(perMs > 0)) return out('not_rising', info);
  const hit = cur.t + (100 - cur.p) / perMs;
  if (resetMs && hit >= resetMs) {
    return out('resets_first', { ...info, atReset: Math.min(100, Math.round((cur.p + perMs * (resetMs - cur.t)) * 10) / 10) });
  }
  return out(hit <= now ? 'likely_full' : 'projected', { ...info, hitAt: new Date(Math.round(hit)).toISOString() });
}
