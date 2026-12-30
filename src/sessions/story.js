import fs from 'node:fs/promises';
import { redact } from './redact.js';
import { relayedText, incoming, safeLine } from './transcript.js';
import { scanLines, parseLine } from './scan.js';
import { warnOnce } from '../warn.js';
import { startedAtOf } from './work.js';
import { recapOfBlock } from './recap.js';

export const EVENTS_MAX = 300;
const KEEP = 6; // stories held in memory
const QUEUE_MAX = 5; // waiting to be read
const SMALL_GROWTH = 4 * 1024 * 1024; // this little is read while the request waits
const TEXT_CHARS = 200;
const MAX_PENDING = 50;
const MAX_FILES = 2000;

const EDITS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
const NEEDLES = [
  '"type":"user"', '"queued_command"', '"compact_boundary"', '"away_summary"', '"name":"Agent"', '"name":"Task"', 'start_session"', 'wrap_up"',
  ...EDITS.map((n) => `"name":"${n}"`),
].map((s) => Buffer.from(s));
const RESULT = Buffer.from('"tool_use_id"');
const FAILED = Buffer.from('"is_error":true');

const fresh = () => ({ offset: 0, events: [], more: 0, files: new Set(), agents: 0, pending: new Map(), startedAt: 0 });

function add(state, at, kind, text) {
  const e = { at, kind, text: safeLine(text, TEXT_CHARS) };
  state.events.push(e);
  if (state.events.length > EVENTS_MAX) { state.events.shift(); state.more++; }
  return e;
}

/** A call's effect, taken back when its result says it failed. */
function settle(state, line) {
  for (const [id, call] of state.pending) {
    if (!line.includes(id)) continue;
    state.pending.delete(id);
    if (line.includes(FAILED)) {
      if (call.event) state.events.splice(state.events.indexOf(call.event) >>> 0, 1);
      if (call.agent) state.agents--;
    } else if (call.file && state.files.size < MAX_FILES) state.files.add(call.file);
  }
}

function wait(state, id, call) {
  state.pending.set(id, call);
  if (state.pending.size > MAX_PENDING) state.pending.delete(state.pending.keys().next().value);
}

export function storyLine(state, line) {
  if (line.includes(RESULT)) {
    if (state.pending.size) settle(state, line);
    return;
  }
  const o = parseLine(line);
  if (!o || o.isSidechain) return;
  const at = Date.parse(o.timestamp || '') || 0;
  if (o.type === 'system') {
    if (o.subtype === 'compact_boundary') add(state, at, 'compact', '');
    else if (o.subtype === 'away_summary' && typeof o.content === 'string') add(state, at, 'recap', o.content);
    return;
  }
  if (o.type === 'assistant') {
    for (const b of Array.isArray(o.message?.content) ? o.message.content : []) {
      if (b?.type !== 'tool_use' || !b.id) continue;
      const input = b.input || {};
      const recap = recapOfBlock(b);
      if (recap) {
        wait(state, b.id, { event: add(state, at, 'recap', recap) });
      } else if (b.name === 'Agent' || b.name === 'Task') {
        state.agents++;
        wait(state, b.id, { agent: true, event: add(state, at, 'agent', String(input.description || input.prompt || '')) });
      } else if (/(?:^|__)start_session$/.test(b.name)) {
        if (input.initiation && input.initiation !== 'user_asked') continue; // only a proposal: nothing was started
        wait(state, b.id, { event: add(state, at, 'child', String(input.title || input.prompt || '')) });
      } else if (EDITS.includes(b.name)) {
        const file = input.file_path ?? input.notebook_path;
        if (typeof file === 'string' && file) wait(state, b.id, { file: file.replace(/\\/g, '/').toLowerCase().slice(0, 1000) });
      }
    }
    return;
  }
  const got = incoming(o);
  if (!got || got.kind === 'brief' || got.kind === 'system') return;
  let text = got.text.trim();
  if (got.kind === 'peer') {
    const relayed = relayedText(text);
    if (relayed === null) return;
    text = relayed;
  }
  if (text && !text.startsWith('[Request interrupted')) add(state, at, 'task', text);
}

export function createStories({ pieceBytes, keep = KEEP } = {}) {
  const kept = new Map(); // file -> { state, size, mtimeMs, percent, running, queued }, the oldest used first
  const queue = [];
  let busy = null;
  let stopped = false;

  async function read(file, e) {
    if (!e.state.startedAt) e.state.startedAt = (await startedAtOf(file)) || 0;
    const from = e.state.offset;
    const got = await scanLines(file, from, {
      pieceBytes, needles: NEEDLES, stopped: () => stopped,
      onLine: (line) => { try { storyLine(e.state, line); } catch (err) { warnOnce('a line of a history was left out (story)', err); } },
      onPiece: (read, size) => { e.percent = Math.min(99, Math.floor((read / size) * 100)); },
    });
    if (!got) { kept.delete(file); return; } // part of it may be in the state: read afresh next time
    e.state.offset = got.next;
    e.size = got.size;
    e.done = true;
  }

  function pump() {
    if (busy || stopped || !queue.length) return;
    const file = queue.shift();
    const e = kept.get(file);
    if (!e) return pump();
    busy = read(file, e).catch((err) => { e.failed = err; }).finally(() => { busy = null; e.queued = null; e.release(); pump(); });
  }

  function ask(file, e) {
    if (!e.queued) {
      e.queued = new Promise((r) => { e.release = r; });
      e.done = false;
      queue.push(file);
      while (queue.length > QUEUE_MAX) { // nobody is looking at those any more
        const old = queue.shift();
        kept.get(old)?.release();
        kept.delete(old);
      }
    }
    pump();
    return e.queued;
  }

  return {
    /** `{ state: 'reading'|'done', percent, startedAt, events, more, files, agents }`, or null for a file that is gone.
     *  Throws when the history could not be read; asked again, it is read afresh. */
    async get(file) {
      let st;
      try { st = await fs.stat(file); } catch (err) { kept.delete(file); if (err.code !== 'ENOENT') throw err; return null; }
      let e = kept.get(file);
      if (e?.failed) { kept.delete(file); throw e.failed; }
      const first = !e;
      if (!e || (!e.queued && st.size < e.state.offset)) e = { state: fresh(), size: -1, percent: 0, done: false, queued: null }; // shorter: start again
      kept.delete(file);
      kept.set(file, e);
      for (const [k, v] of kept) {
        if (kept.size <= keep) break;
        if (k !== file && !v.queued) kept.delete(k);
      }
      if (e.queued || e.size !== st.size) {
        const small = !first && e.size >= 0 && st.size - e.size <= SMALL_GROWTH;
        const done = ask(file, e);
        if (small) await done;
      }
      const whole = e.done && !e.queued;
      const s = e.state;
      return {
        state: whole ? 'done' : 'reading', percent: whole ? 100 : e.percent, startedAt: s.startedAt,
        events: whole ? s.events.map((v) => ({ ...v, text: redact(v.text) })) : [], more: whole ? s.more : 0,
        files: whole ? s.files.size : 0, agents: whole ? s.agents : 0,
      };
    },
    /** Resolves when nothing is being read (tests, measurements). */
    async idle() { while (busy) await busy; },
    stop() {
      stopped = true;
      queue.length = 0;
      kept.clear();
    },
  };
}
