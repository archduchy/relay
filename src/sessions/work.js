import crypto from 'node:crypto';
import { redact } from './redact.js';
import { safeLine, readForward, parseLines, incoming } from './transcript.js';

export const EDIT_CHARS = 4000; // each side of one edit
export const EDITS_PER_FILE = 20;
export const MAX_FILES = 100;
export const SESSION_EDIT_CHARS = 1_500_000; // the edit texts kept for one session's own history
export const AGENT_EDIT_CHARS = 100_000; // and for each of its subagents
export const TOTAL_EDIT_CHARS = 20_000_000; // for all histories together (two bytes each)
const MAX_PENDING = 50;
const GROWTHS = 10;
const MAX_COMPACTIONS = 20;
const HEAD_PIECE = 256 * 1024;
const HEAD_BYTES = 4 * 1024 * 1024;

const stamp = (entry) => Date.parse(entry.timestamp || '') || 0;
const usageTokens = (u) => (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
const pathKey = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

// ---------- stopped by a limit or an error ----------
export const stopReducer = {
  init: () => ({ stop: null }),
  line(state, entry) {
    if (entry.isSidechain) return;
    if (entry.type === 'assistant') {
      if (entry.isApiErrorMessage) {
        const content = Array.isArray(entry.message?.content) ? entry.message.content : [];
        const text = content.filter((b) => b?.type === 'text').map((b) => b.text).join(' ');
        const limit = entry.error === 'rate_limit' || entry.apiErrorStatus === 429;
        state.stop = { kind: limit ? 'limit' : 'error', at: stamp(entry), text: safeLine(text, 200) };
      } else if (entry.message?.model !== '<synthetic>') state.stop = null;
    } else if (state.stop) {
      const content = entry.message?.content;
      const result = entry.type === 'user' && Array.isArray(content) && content.some((b) => b?.type === 'tool_result');
      const got = result ? null : incoming(entry);
      if (result || (got && got.kind !== 'system')) state.stop = null;
    }
  },
};

// ---------- the session that runs the operator's wait ----------
// `node <path>cli.js wait` as a command of its own, not one that only mentions it (a search, an echo)
const WAIT = /(?:^|[;&|\n(]\s*)node(?:\.exe)?["']?\s+(?:"[^"\n]*\bcli\.js"|'[^'\n]*\bcli\.js'|[^\s"';&|]*\bcli\.js)\s+wait\b/;

export const waitReducer = {
  init: () => ({ at: 0 }),
  line(state, entry) {
    if (entry.isSidechain || entry.type !== 'assistant' || !Array.isArray(entry.message?.content)) return;
    for (const b of entry.message.content) {
      if (b?.type !== 'tool_use' || (b.name !== 'Bash' && b.name !== 'PowerShell')) continue;
      if (typeof b.input?.command === 'string' && WAIT.test(b.input.command.slice(0, 2000))) state.at = Math.max(state.at, stamp(entry) || 1);
    }
  },
};

// ---------- context growth ----------
export const contextReducer = {
  init: () => ({ tokens: 0, compactions: [], growth: [], lastEnd: null, endId: null }),
  line(state, entry) {
    if (entry.isSidechain) return;
    if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
      state.compactions.push(stamp(entry));
      if (state.compactions.length > MAX_COMPACTIONS) state.compactions.shift();
      state.tokens = 0;
      state.lastEnd = null;
      return;
    }
    const m = entry.message;
    if (entry.type !== 'assistant' || !m?.usage || m.model === '<synthetic>') return;
    const tokens = usageTokens(m.usage);
    if (!tokens) return;
    state.tokens = tokens;
    // a turn ends where the model stops by itself; one reply can be written as several lines with one id
    if ((m.stop_reason !== 'end_turn' && m.stop_reason !== 'stop_sequence') || (m.id && m.id === state.endId)) return;
    if (state.lastEnd !== null && tokens > state.lastEnd) {
      state.growth.push(tokens - state.lastEnd);
      if (state.growth.length > GROWTHS) state.growth.shift();
    }
    state.lastEnd = tokens;
    state.endId = m.id || null;
  },
};

export function contextDetail(state, limit) {
  if (!state) return null;
  let perTurn = null;
  if (state.growth.length) {
    const sorted = [...state.growth].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    perTurn = Math.round(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
  }
  const turnsLeft = perTurn && state.tokens ? Math.floor(Math.max(0, limit - state.tokens) / perTurn) : null;
  return { compactions: [...state.compactions], perTurn, turnsLeft };
}

// ---------- files edited ----------
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

// a slice can keep the whole text it was cut from alive: what is kept is a copy
const own = (s) => Buffer.from(s, 'utf16le').toString('utf16le');

/** One side of an edit. The pre-slice is far past the cut, so a token on the cut is still seen whole. */
export function editText(value) {
  if (typeof value !== 'string' || !value) return '';
  const t = redact(value.slice(0, EDIT_CHARS * 8));
  if (t.length <= EDIT_CHARS) return own(t);
  const head = t.slice(0, EDIT_CHARS - 1);
  return own(/[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head) + '\u2026';
}

function pairsOf(name, input, original) {
  if (name === 'Write') return [[original, input.content]];
  if (name === 'NotebookEdit') return [['', input.new_source]];
  if (name === 'MultiEdit') return (Array.isArray(input.edits) ? input.edits : []).map((e) => [e?.old_string, e?.new_string]);
  return [[input.old_string, input.new_string]];
}

const sizeOf = (e) => e.before.length + e.after.length;

// files that hold nothing but secrets: that they were edited is told, never what is in them
const SECRET_FILE = /(?:^|\/)(?:\.env[^/]*|[^/]*\.(?:env|pem|key|pfx|p12)|id_(?:rsa|dsa|ecdsa|ed25519)[^/]*|\.?credentials[^/]*|\.npmrc|\.netrc|\.pgpass)$/;
export const secretFile = (key) => SECRET_FILE.test(key);

function addEdits(state, call, at, original, maxChars) {
  const file = call.input.file_path ?? call.input.notebook_path;
  if (typeof file !== 'string' || !file || file.length > 1000) return;
  const key = pathKey(file);
  let f = state.files.get(key);
  if (!f) {
    if (state.files.size >= MAX_FILES) {
      const oldest = [...state.files].reduce((a, b) => (b[1].lastAt < a[1].lastAt ? b : a));
      for (const e of oldest[1].list) state.chars -= sizeOf(e);
      state.files.delete(oldest[0]);
    }
    state.files.set(key, (f = { path: file, edits: 0, lastAt: 0, list: [] }));
  }
  const secret = secretFile(key);
  for (const [before, after] of pairsOf(call.name, call.input, original)) {
    const e = secret ? { at, before: '', after: '' } : { at, before: editText(before), after: editText(after) };
    f.edits++;
    f.lastAt = Math.max(f.lastAt, at);
    f.list.push(e);
    state.chars += sizeOf(e);
    if (f.list.length > EDITS_PER_FILE) state.chars -= sizeOf(f.list.shift());
  }
  while (state.chars > maxChars) { // the oldest texts go first; the file and its count stay
    let from = null;
    for (const g of state.files.values()) if (g.list.length && (!from || g.list[0].at < from.list[0].at)) from = g;
    if (!from) break;
    state.chars -= sizeOf(from.list.shift());
  }
}

export function filesReducer({ maxChars = SESSION_EDIT_CHARS } = {}) {
  return {
    init: () => ({ files: new Map(), calls: new Map(), chars: 0 }),
    line(state, entry) {
      const content = entry.message?.content;
      if (!Array.isArray(content)) return;
      for (const b of content) {
        if (entry.type === 'assistant' && b?.type === 'tool_use' && b.id && EDIT_TOOLS.has(b.name)) {
          state.calls.set(b.id, { name: b.name, input: b.input || {}, at: stamp(entry) });
          if (state.calls.size > MAX_PENDING) state.calls.delete(state.calls.keys().next().value);
        } else if (entry.type === 'user' && b?.type === 'tool_result') {
          const call = state.calls.get(b.tool_use_id);
          if (!call) continue;
          state.calls.delete(b.tool_use_id);
          if (!b.is_error) addEdits(state, call, stamp(entry) || call.at, entry.toolUseResult?.originalFile, maxChars);
        }
      }
    },
  };
}

/** Keeps the edit texts of all histories together under `max`: the oldest go first, down to nine tenths of it. */
export function trimEdits(states, max = TOTAL_EDIT_CHARS) {
  const kept = states.filter(Boolean);
  let total = kept.reduce((n, s) => n + s.chars, 0);
  if (total <= max) return;
  const all = kept.flatMap((s) => [...s.files.values()].flatMap((f) => f.list.map((e) => [e.at, sizeOf(e)])));
  all.sort((a, b) => a[0] - b[0]);
  let until = -Infinity;
  for (const [at, size] of all) {
    if (total <= max * 0.9) break;
    total -= size;
    until = at;
  }
  for (const s of kept) {
    for (const f of s.files.values()) {
      f.list = f.list.filter((e) => {
        if (e.at > until) return true;
        s.chars -= sizeOf(e);
        return false;
      });
    }
  }
}

/** One view of the files of several histories (a session and its subagents): path key -> { path, edits, lastAt, lists }. */
export function mergeFiles(states) {
  const out = new Map();
  for (const state of states) {
    for (const [key, f] of state?.files || []) {
      let m = out.get(key);
      if (!m) out.set(key, (m = { path: f.path, edits: 0, lastAt: 0, lists: [] }));
      m.edits += f.edits;
      m.lastAt = Math.max(m.lastAt, f.lastAt);
      m.lists.push(f.list);
    }
  }
  return out;
}

export const fileId = (key) => crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
export const FILE_ID_RE = /^[0-9a-f]{16}$/;

/** The path as shown: inside the session's folder relative to it. Redacted name by name, so a long path stays readable. */
export function shownPath(file, cwd) {
  let p = String(file).replace(/\\/g, '/');
  const root = pathKey(cwd || '');
  if (root && p.toLowerCase().startsWith(root + '/')) p = p.slice(root.length + 1);
  return p.split('/').map((part) => redact(part)).join('/').slice(0, 400);
}

export function filesList(merged, cwd) {
  return [...merged].sort((a, b) => b[1].lastAt - a[1].lastAt).slice(0, MAX_FILES)
    .map(([key, f]) => ({ key: fileId(key), file: shownPath(f.path, cwd), edits: f.edits, lastAt: f.lastAt }));
}

export function fileEdits(merged, id, cwd) {
  for (const [key, f] of merged) {
    if (fileId(key) !== id) continue;
    const edits = f.lists.flat().sort((a, b) => a.at - b.at).slice(-EDITS_PER_FILE);
    return { file: shownPath(f.path, cwd), edits: edits.map((e) => ({ ...e })), ...(secretFile(key) ? { hidden: true } : {}) };
  }
  return null;
}

// ---------- a subagent ----------
export const agentReducer = {
  init: () => ({ model: null, tokens: 0 }),
  line(state, entry) {
    const m = entry.message;
    if (entry.type !== 'assistant' || !m || m.model === '<synthetic>') return;
    if (typeof m.model === 'string') state.model = m.model;
    if (m.usage) state.tokens = usageTokens(m.usage) || state.tokens;
  },
};

/** When a history began (its first line that says), or undefined while it has none. */
export async function startedAtOf(file) {
  const part = await readForward(file, 0, 64 * 1024);
  if (!part) return undefined;
  for (const entry of parseLines(part.text)) {
    const at = stamp(entry);
    if (at) return at;
  }
  return part.text ? null : undefined;
}

const CONTINUE = /\b(?:continu(?:e|es|ing)|resum(?:e|es|ing)|pick(?:s|ing)?(?: (?:it|this|the work|things))? up|carry(?:ing)? on|tak(?:e|es|ing) over)\b/i;
const HANDOFF = /(?:(?<![A-Za-z])[A-Za-z]:[\\/](?:[^\\/:*?"'<>|`\r\n]+[\\/])*|(?:[\w.-]+[\\/])*)[\w.-]*handoff[\w.-]*\.md\b/i;

export function handoffIn(text) {
  const t = String(text).slice(0, 8000);
  const from = CONTINUE.exec(t);
  if (!from) return null;
  return HANDOFF.exec(t.slice(from.index + from[0].length, from.index + from[0].length + 300))?.[0] ?? null;
}

export async function handoffOf(file) {
  for (let at = 0; at < HEAD_BYTES; ) {
    const part = await readForward(file, at, HEAD_PIECE);
    if (!part) return undefined;
    for (const entry of parseLines(part.text)) {
      const got = incoming(entry);
      if (got && got.kind !== 'system' && got.text.trim()) return handoffIn(got.text);
    }
    if (part.done) return undefined;
    at = part.next;
  }
  return null;
}

// ---------- between the live sessions ----------
export const CLASH_WINDOW_MS = 60 * 60 * 1000;
const MAX_CLASHES = 20;
const MAX_WITH = 10;

/** `list`: [{ id, cwd, files: mergeFiles(...) }] -> Map id -> [{ file, with, at }]: one file, two live sessions, this hour. */
export function clashes(list, now) {
  const byFile = new Map();
  for (const s of list) {
    for (const [key, f] of s.files) {
      if (now - f.lastAt > CLASH_WINDOW_MS) continue;
      let hit = byFile.get(key);
      if (!hit) byFile.set(key, (hit = []));
      hit.push({ s, f });
    }
  }
  const out = new Map(list.map((s) => [s.id, []]));
  for (const hit of byFile.values()) {
    if (hit.length < 2) continue;
    const at = Math.max(...hit.map((h) => h.f.lastAt));
    for (const { s, f } of hit) {
      out.get(s.id).push({ file: shownPath(f.path, s.cwd), with: hit.filter((h) => h.s !== s).map((h) => h.s.id).slice(0, MAX_WITH), at });
    }
  }
  for (const [id, found] of out) out.set(id, found.sort((a, b) => b.at - a.at).slice(0, MAX_CLASHES));
  return out;
}

export function doubles(list) {
  const groups = new Map();
  const put = (key, id) => {
    let g = groups.get(key);
    if (!g) groups.set(key, (g = []));
    g.push(id);
  };
  for (const s of list) {
    if (s.cwd && s.name) put(`t\n${pathKey(s.cwd)}\n${s.name}`, s.id);
    if (s.handoff) {
      const named = pathKey(s.handoff).replace(/^(?:\.\/)+/, '');
      const full = /^([a-z]:)?\//.test(named) ? named : s.cwd ? `${pathKey(s.cwd)}/${named}` : null;
      if (full) put(`h\n${full}`, s.id);
    }
  }
  const out = new Map(list.map((s) => [s.id, new Set()]));
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    for (const id of g) for (const other of g) if (other !== id) out.get(id).add(other);
  }
  return new Map([...out].map(([id, set]) => [id, [...set].sort().slice(0, MAX_WITH)]));
}
