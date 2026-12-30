// The follower: one reader per live session that goes further back than the board's tail and then only reads what is
// new. What it keeps is made by small reducers ({ init(), line(state, entry) }), so later features plug in here.
// A poll only starts it (follow); it never waits for it, and there is no timer.
import fs from 'node:fs/promises';
import { readForward, parseLines } from './transcript.js';
import { warnOnce, warnUnlessMissing } from '../warn.js';

export const WINDOW_BYTES = 8 * 1024 * 1024; // how far back the first visit starts
export const PIECE_BYTES = 1024 * 1024; // the event loop gets a turn between two pieces

const turn = () => new Promise((r) => setImmediate(r));

// `head(file)` (optional) looks at the start of a history; its answer is kept as `states.head` and asked for again only
// while it is undefined. A listed `size` and `mtimeMs` spare the stat of an unchanged history.
export function createFollower({ reducers, head = null, windowBytes = WINDOW_BYTES, pieceBytes = PIECE_BYTES, lineCap }) {
  const live = new Map(); // session id -> entry
  let running = null;

  const fresh = (file) => ({
    file, offset: null, size: 0, mtimeMs: 0, skip: false, ready: false,
    states: Object.fromEntries(Object.entries(reducers).map(([name, r]) => [name, r.init()])),
  });

  async function visit(id) {
    let e = live.get(id);
    if (e.ready && e.seen && e.seen.size === e.size && e.seen.mtimeMs === e.mtimeMs) return;
    let st;
    try { st = await fs.stat(e.file); } catch (err) { warnUnlessMissing('the history of a running session was not read', err); return; }
    if (st.size < e.size) { e = fresh(e.file); live.set(id, e); } // rewritten shorter: start again
    else if (e.ready && st.size === e.size && st.mtimeMs === e.mtimeMs) return;
    if (head && e.states.head === undefined) {
      try { e.states.head = await head(e.file); } catch (err) { warnOnce('the start of a history was not read', err); }
    }
    if (e.offset === null) {
      // one byte early: what is dropped up to the first line break is then never a whole wanted line
      e.skip = st.size > windowBytes;
      e.offset = e.skip ? st.size - windowBytes - 1 : 0;
    }
    for (;;) {
      const part = await readForward(e.file, e.offset, pieceBytes, lineCap);
      if (!part || live.get(id) !== e) return;
      let text = part.text;
      if (part.skipped) e.skip = false; // what was to be dropped went with the long line
      if (e.skip && text) {
        text = text.slice(text.indexOf('\n') + 1);
        e.skip = false;
      }
      for (const entry of parseLines(text)) {
        for (const [name, r] of Object.entries(reducers)) {
          try { r.line(e.states[name], entry); } catch (err) { warnOnce(`a line of a history was left out (${name})`, err); }
        }
      }
      e.offset = part.next;
      if (part.done) break;
      await turn();
    }
    e.size = st.size;
    e.mtimeMs = st.mtimeMs;
    e.ready = true;
  }

  async function run() {
    await turn(); // the caller's answer goes first
    // a Map's iteration also reaches what is added while it runs, and skips what was dropped
    for (const id of live.keys()) {
      try { await visit(id); } catch (err) { warnOnce('the history of a running session was not read', err); }
      await turn();
    }
  }

  return {
    /** The sessions that are live now: [{ id, file }]. Others are dropped; reading starts if it is not under way. */
    follow(list) {
      const wanted = new Set(list.map((s) => s.id));
      for (const id of live.keys()) if (!wanted.has(id)) live.delete(id);
      for (const { id, file, size, mtimeMs } of list) {
        if (live.get(id)?.file !== file) live.set(id, fresh(file));
        live.get(id).seen = size === undefined ? null : { size, mtimeMs };
      }
      running ||= run().finally(() => { running = null; });
    },
    /** The reducers' states, or null until the session has been read once. */
    get(id) {
      const e = live.get(id);
      return e?.ready ? e.states : null;
    },
    /** Resolves when the reading under way is done (tests, measurements). */
    idle: () => running || Promise.resolve(),
  };
}
