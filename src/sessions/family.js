// Who told whom what, inside one family of live sessions (a coordinator and its workers). A message is written twice, as
// a call in the sender's history and as an arrival in the receiver's; the two are matched and shown once. Each history
// is read from its last 8 MB, then on from there.
import fs from 'node:fs/promises';
import { redact } from './redact.js';
import { relayedText, incoming } from './transcript.js';
import { scanLines, parseLine } from './scan.js';
import { warnOnce } from '../warn.js';

export const MESSAGES_MAX = 200;
export const TEXT_CHARS = 2000;
const WINDOW_BYTES = 8 * 1024 * 1024;
const FILES_KEPT = 40;
const MAX_PENDING = 50;
const EARLY_MS = 10_000; // clocks: an arrival may be stamped a little before the call's line
const LATE_MS = 60 * 60_000; // a busy receiver takes a queued message later

const NEEDLES = ['"kind":"peer"', '"queued_command"', '"name":"SendMessage"', 'send_message"', 'Background (from the session', '"tool_use_id"'].map((s) => Buffer.from(s));
const RESULT = Buffer.from('"tool_use_id"');
const PEER = Buffer.from('"kind":"peer"');
const BRIEF = Buffer.from('Background (from the session');
const FAILED = [Buffer.from('"is_error":true'), Buffer.from('"success":false'), Buffer.from('\\"success\\":false')];

const flat = (s) => String(s).replace(/\s+/g, ' ').trim();

// redacted first, then cut
function cut(text) {
  const t = redact(String(text).slice(0, TEXT_CHARS * 4).trim());
  if (t.length <= TEXT_CHARS) return t;
  const head = t.slice(0, TEXT_CHARS - 1);
  return (/[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head) + '\u2026';
}

function item(state, dir, other, name, text, at) {
  if (typeof text !== 'string' || !text.trim()) return null;
  let t = text.trim();
  if (relayedText(t) !== null) return null;
  const made = { dir, other: String(other || '').slice(0, 300), name: redact(String(name || '').slice(0, 300)), match: flat(t).slice(0, 300), text: cut(t), at };
  state.items.push(made);
  if (state.items.length > MESSAGES_MAX * 2) state.items.shift();
  return made;
}

export function familyLine(state, line) {
  if (line.includes(RESULT) && !line.includes(PEER)) {
    for (const [id, made] of state.pending) {
      if (!line.includes(id)) continue;
      state.pending.delete(id);
      if (FAILED.some((f) => line.includes(f))) state.items.splice(state.items.indexOf(made) >>> 0, 1);
    }
    if (!line.includes(BRIEF)) return;
  }
  const o = parseLine(line);
  if (!o || o.isSidechain) return;
  const at = Date.parse(o.timestamp || o.attachment?.timestamp || '') || 0;
  if (o.type === 'assistant') {
    for (const b of Array.isArray(o.message?.content) ? o.message.content : []) {
      if (b?.type !== 'tool_use' || !b.id) continue;
      const input = b.input || {};
      let made = null;
      if (b.name === 'SendMessage') {
        const text = typeof input.message === 'string' ? input.message : input.content;
        if (input.recipient_kind !== 'agent') made = item(state, 'out', input.to ?? input.recipient, '', text, at);
      } else if (/(?:^|__)send_message$/.test(b.name)) {
        made = item(state, 'out', input.session_id, '', input.message, at);
      }
      if (made) {
        state.pending.set(b.id, made);
        if (state.pending.size > MAX_PENDING) state.pending.delete(state.pending.keys().next().value);
      }
    }
    return;
  }
  const origin = o.type === 'attachment' ? o.attachment?.origin : o.origin;
  if (origin?.senderTaskId) return; // a subagent's report, not another session
  const got = incoming(o);
  if (got?.kind === 'brief') item(state, 'brief', '', '', got.text, at);
  else if (got?.kind === 'peer') {
    const bodies = typeof origin.body !== 'string' && Array.isArray(origin.members) ? origin.members.map((m) => m?.body) : [got.text];
    for (const body of bodies) item(state, 'in', origin.from, origin.name, body, at);
  }
}

export function createFamilyReader({ pieceBytes, windowBytes = WINDOW_BYTES } = {}) {
  const kept = new Map(); // file -> { offset, size, state, running }
  let stopped = false;

  async function update(file, e) {
    let st;
    try { st = await fs.stat(file); } catch (err) { if (err.code !== 'ENOENT') throw err; return; }
    if (st.size < e.offset) Object.assign(e, { offset: null, state: { items: [], pending: new Map() } });
    if (e.offset !== null && st.size === e.size) return;
    let skip = false;
    if (e.offset === null) {
      skip = st.size > windowBytes; // one byte early: what is dropped up to the first break is never a whole wanted line
      e.offset = skip ? st.size - windowBytes - 1 : 0;
    }
    const got = await scanLines(file, e.offset, {
      pieceBytes, needles: NEEDLES, stopped: () => stopped,
      onLine: (line) => { try { familyLine(e.state, line); } catch (err) { warnOnce('a line of a history was left out (family)', err); } },
    }).catch((err) => { kept.delete(file); throw err; });
    if (!got) { kept.delete(file); return; }
    e.offset = got.next;
    e.size = got.size;
  }

  return {
    async items(file) {
      let e = kept.get(file);
      if (!e) e = { offset: null, size: 0, state: { items: [], pending: new Map() }, running: null };
      kept.delete(file);
      kept.set(file, e);
      if (kept.size > FILES_KEPT) kept.delete(kept.keys().next().value);
      e.running ||= update(file, e).finally(() => { e.running = null; });
      await e.running;
      return e.state.items;
    },
    stop() {
      stopped = true;
      kept.clear();
    },
  };
}

/** `members`: [{ id, title (raw), parentId, items }]. The messages between them, oldest first, the newest MESSAGES_MAX. */
export function joinMessages(members) {
  const byId = new Set(members.map((m) => m.id));
  const names = new Map(); // title -> id, or null when two have it
  for (const m of members) if (m.title) { const t = redact(m.title); names.set(t, names.has(t) ? null : m.id); }
  const address = new Map(); // what the app calls a session (not its history's id) -> id, learnt from matched pairs
  const sent = members.flatMap((m) => m.items.filter((i) => i.dir === 'out').map((i) => ({ ...i, from: m.id })));
  const arrived = members.flatMap((m) => m.items.filter((i) => i.dir !== 'out').map((i) => ({ ...i, to: m.id, parentId: m.parentId })));
  sent.sort((a, b) => a.at - b.at);
  arrived.sort((a, b) => a.at - b.at);
  const out = [];
  const open = [];
  for (const got of arrived) {
    const pair = sent.find((s) => !s.used && s.from !== got.to && s.match === got.match && got.at >= s.at - EARLY_MS && got.at <= s.at + LATE_MS);
    if (!pair) { open.push(got); continue; }
    pair.used = true;
    if (got.other) address.set(got.other, pair.from);
    if (pair.other) address.set(pair.other, got.to);
    out.push({ at: pair.at, from: pair.from, to: got.to, text: got.text, sessionId: got.to });
  }
  const who = (other, name) => address.get(other) ?? names.get(name) ?? names.get(redact(other)) ?? (byId.has(other) ? other : null);
  for (const got of open) {
    const from = got.dir === 'brief' ? got.parentId : who(got.other, got.name);
    if (byId.has(from) && from !== got.to) out.push({ at: got.at, from, to: got.to, text: got.text, sessionId: got.to });
  }
  for (const s of sent) {
    if (s.used) continue;
    const to = who(s.other, '');
    if (byId.has(to) && to !== s.from) out.push({ at: s.at, from: s.from, to, text: s.text, sessionId: s.from });
  }
  // one arrival written both as a queued command and as a message
  out.sort((a, b) => a.at - b.at);
  const once = out.filter((m, i) => !out.slice(Math.max(0, i - 5), i).some((p) => p.from === m.from && p.to === m.to && p.text === m.text && m.at - p.at < 5000));
  return once.slice(-MESSAGES_MAX);
}
