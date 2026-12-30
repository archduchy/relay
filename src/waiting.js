import { warnOnce } from './warn.js';

export const MAX_WAITING = 50;
export const CHECK_MS = 15000;
export const LATE_MS = 30 * 60 * 1000; // a time may pass by this much while no operator is there
export const MAX_AHEAD_MS = 7 * 24 * 60 * 60 * 1000;
const CHECKS = 2; // a session has to be seen idle, or gone, this often in a row
const BUSY = new Set(['working', 'needs_you', 'stuck']);

/** `look()` resolves to Map id -> session, or null when the running sessions could not be read (that counts for nothing). */
export function createWaiting({ outbox, look, historySize, onQueued, onFailed, now, intervalMs = CHECK_MS }) {
  let timer = null;
  let checking = null;

  const stop = () => {
    clearInterval(timer);
    timer = null;
  };
  /** Start or end the timer, as the outbox says. */
  function arm() {
    if (outbox.closed || !outbox.waiting().length) return stop();
    if (!timer) {
      timer = setInterval(() => { check(); }, intervalMs);
      timer.unref();
    }
    return undefined;
  }

  async function queue(item) {
    const offset = await historySize(item.targetId); // now, not when it was written: only later lines are searched
    if (outbox.closed || !outbox.release(item, offset)) return; // taken back meanwhile
    onQueued(item);
  }

  /** `live`: the running sessions, or null while they are not known. */
  async function one(item, live) {
    const seen = item.checks;
    if (item.when.at !== undefined) {
      // a time that has come needs no good scan: only a session known to be gone stops it
      if (live && !live.has(item.targetId)) {
        seen.gone++;
        if (seen.gone >= CHECKS) drop(item, 'The session ended before this was due.');
        return;
      }
      seen.gone = 0;
      if (now() < item.when.at) return;
      if (outbox.attached()) await queue(item);
      else if (now() > item.when.at + LATE_MS) drop(item, 'No operator was there when this was due.');
      return;
    }
    if (!live) {
      seen.gone = 0;
      seen.idle = 0;
      return;
    }
    if (!live.has(item.targetId)) {
      seen.idle = 0;
      seen.gone++;
      if (seen.gone >= CHECKS) drop(item, 'The session ended before this was due.');
      return;
    }
    seen.gone = 0;
    const watched = live.get(item.when.after ?? item.targetId);
    const free = watched ? !BUSY.has(watched.flag) && !watched.need : item.when.after !== undefined; // ended
    seen.idle = free ? seen.idle + 1 : 0;
    if (seen.idle >= CHECKS && outbox.attached()) await queue(item);
  }

  async function run() {
    let live = null;
    try { live = await look(); } catch (err) { warnOnce('replies for later: the running sessions were not read', err); }
    if (outbox.closed) return;
    for (const item of outbox.waiting()) {
      try { await one(item, live); } catch (err) { warnOnce('a reply for later could not be sent on; it is tried again', err); }
    }
  }

  function drop(item, detail) {
    if (outbox.drop(item, detail)) onFailed(item);
  }

  /** One check now; checks never overlap. */
  function check() {
    checking ||= run().catch((err) => warnOnce('the replies for later were not checked', err)).finally(() => {
      checking = null;
      arm();
    });
    return checking;
  }

  return { arm, check, stop, running: () => timer !== null, full: () => outbox.waiting().length >= MAX_WAITING };
}
