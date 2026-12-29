// Quiet hours (docs/features-build.md F26), kept with the other settings in this browser: in that time a session that
// is not pinned makes no sound and brings no notice. What was held back is told once they are over (the callers keep it).
import { setting } from './util.js';
const of = (ms) => { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); };
export function isQuiet(now = Date.now()) {
  const from = setting('quietFrom'), to = setting('quietTo'), t = of(now);
  if (!setting('quietOn') || from === to) return false;
  return from < to ? t >= from && t < to : t >= from || t < to;
}
/** When they end, in ms from the epoch (only asked while they run). */
export function quietEnd(now = Date.now()) {
  const d = new Date(now), to = setting('quietTo');
  d.setHours(Math.floor(to / 60), to % 60, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}
