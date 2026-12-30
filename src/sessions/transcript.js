import fs from 'node:fs/promises';
import path from 'node:path';
import { redact } from './redact.js';
import { LINE_CAP } from './scan.js';
import { notJson } from '../warn.js';

export const TAIL_STEPS = [256 * 1024, 1024 * 1024, 4 * 1024 * 1024];
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** First line the operator puts on a relayed reply (docs/operator-brief.md). */
export const RELAY_PREFIX = 'Message from the owner, sent through the Control Hub:';
/** The same line under the hub's new name; both are understood. */
export const RELAY_PREFIXES = [RELAY_PREFIX, 'Message from the owner, sent through Relay:'];
export function relayedText(t) {
  const p = RELAY_PREFIXES.find((x) => t.startsWith(x));
  return p ? t.slice(p.length).trim() : null;
}

const WANTED_BOOKKEEPING = new Set(['custom-title', 'agent-name', 'last-prompt', 'call-started', 'user', 'assistant']);

/** Read the last `bytes` of a file read-only; null when there is no such file. */
export async function readTail(file, bytes) {
  let fh;
  try {
    fh = await fs.open(file, 'r');
    const st = await fh.stat();
    const n = Math.min(st.size, bytes);
    const buf = Buffer.alloc(n);
    if (n > 0) await fh.read(buf, 0, n, st.size - n);
    let text = buf.toString('utf8');
    if (n < st.size) {
      const nl = text.indexOf('\n');
      text = nl < 0 ? '' : text.slice(nl + 1);
    }
    return { text, size: st.size, mtimeMs: st.mtimeMs, whole: n >= st.size };
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return null;
  } finally {
    await fh?.close();
  }
}

/** Read the complete lines that start at byte `from`, about `bytes` at a time; null when there is no such file.
 *  `next` is where to carry on: a half-written last line is left for the next call. A line over `lineCap` bytes is
 *  stepped over (`skipped`, no text), never held whole. */
export async function readForward(file, from, bytes, lineCap = LINE_CAP) {
  let fh;
  try {
    fh = await fs.open(file, 'r');
    const { size } = await fh.stat();
    const start = from > size ? 0 : from; // the file was rewritten shorter
    for (let want = bytes; ; want *= 2) { // grows only for a line longer than `bytes`
      const n = Math.min(size - start, want, Math.max(bytes, lineCap + 1));
      const buf = Buffer.alloc(n);
      if (n > 0) await fh.read(buf, 0, n, start);
      const end = buf.lastIndexOf(10) + 1;
      const done = start + n >= size;
      if (end === 0 && n > lineCap) return await stepOver(fh, start, start + n, size, bytes);
      if (end > 0 || done) return { text: buf.toString('utf8', 0, end), next: start + end, done };
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return null;
  } finally {
    await fh?.close();
  }
}

/** Past the end of the too long line that starts at `start`; while it is still being written, `next` stays there. */
async function stepOver(fh, start, from, size, bytes) {
  const buf = Buffer.alloc(bytes);
  for (let at = from; at < size; ) {
    const { bytesRead } = await fh.read(buf, 0, Math.min(bytes, size - at), at);
    if (!bytesRead) break;
    const nl = buf.subarray(0, bytesRead).indexOf(10);
    if (nl !== -1) return { text: '', next: at + nl + 1, done: at + nl + 1 >= size, skipped: true };
    at += bytesRead;
  }
  return { text: '', next: start, done: true };
}

/** Parse JSONL text. Skips bad lines (incl. a half-written last one) and
 *  bulky bookkeeping lines we never need. */
export function parseLines(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (line.length < 2) continue;
    if (line.startsWith('{"type":"')) {
      const end = line.indexOf('"', 9);
      if (end < 0 || !WANTED_BOOKKEEPING.has(line.slice(9, end))) continue;
    }
    try {
      const o = JSON.parse(line);
      if (o && typeof o === 'object') out.push(o);
    } catch (err) { notJson(err); }
  }
  return out;
}

// Redact first, cut afterwards, so a cut can never expose part of a token.
// (The 4000-character pre-slice is far past every output limit.)
export function safeLine(s, max) {
  const t = redact(String(s).slice(0, 4000).replace(/\s+/g, ' ').trim());
  return t.length > max ? t.slice(0, max - 1) + '\u2026' : t;
}

export function toolTarget(input) {
  if (!input || typeof input !== 'object') return '';
  const v =
    input.file_path ?? input.path ?? input.notebook_path ?? input.command ?? input.pattern ??
    input.url ?? input.query ?? input.skill ?? input.description ?? input.subject ?? input.prompt ?? '';
  return typeof v === 'string' ? safeLine(v, 90) : '';
}

export function toolSummary(name, input) {
  const t = toolTarget(input);
  return t ? `${name} ${t}` : String(name);
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
}

/** Fold parsed lines into the state the flag rules need. */
export function deriveState(entries) {
  const s = {
    title: null, agentName: null, lastPrompt: null, cwd: null, model: null, permissionMode: null,
    contextTokens: 0, lastTs: 0, lastMain: null, turnText: null, openTools: [], activity: null, answeredAt: 0,
  };
  const open = new Map();
  const starts = new Map();
  for (const o of entries) {
    const ts = o.timestamp ? Date.parse(o.timestamp) : NaN;
    switch (o.type) {
      case 'custom-title': if (o.customTitle) s.title = String(o.customTitle); break;
      case 'agent-name': if (o.agentName) s.agentName = String(o.agentName); break;
      case 'last-prompt': if (o.lastPrompt) s.lastPrompt = String(o.lastPrompt); break;
      case 'call-started': if (o.toolUseId && !Number.isNaN(ts)) starts.set(o.toolUseId, ts); break;
      case 'assistant': {
        if (o.isSidechain) break;
        const m = o.message || {};
        if (!Number.isNaN(ts)) s.lastTs = Math.max(s.lastTs, ts);
        if (typeof o.cwd === 'string') s.cwd = o.cwd;
        const synthetic = m.model === '<synthetic>';
        if (m.model && !synthetic) s.model = m.model;
        if (m.usage && !synthetic) {
          const u = m.usage;
          const t = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
          if (t > 0) s.contextTokens = t;
        }
        for (const b of Array.isArray(m.content) ? m.content : []) {
          if (!b) continue;
          if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
            s.turnText = b.text;
            if (!Number.isNaN(ts)) s.answeredAt = Math.max(s.answeredAt, ts);
            s.activity = { kind: 'text', text: b.text };
          } else if (b.type === 'tool_use' && b.id) {
            const q = b.name === 'AskUserQuestion' ? b.input?.questions?.[0]?.question : null;
            open.set(b.id, { id: b.id, name: String(b.name || 'tool'), at: Number.isNaN(ts) ? 0 : ts, question: typeof q === 'string' ? q : null });
            s.activity = { kind: 'tool', text: toolSummary(b.name, b.input) };
          }
        }
        s.lastMain = { role: 'assistant', stop: m.stop_reason || null, at: Number.isNaN(ts) ? 0 : ts };
        break;
      }
      case 'user': {
        if (o.isSidechain) break;
        const m = o.message || {};
        if (!Number.isNaN(ts)) s.lastTs = Math.max(s.lastTs, ts);
        if (typeof o.cwd === 'string') s.cwd = o.cwd;
        if (o.permissionMode) s.permissionMode = String(o.permissionMode);
        let real = false;
        if (typeof m.content === 'string') real = m.content.trim().length > 0;
        else if (Array.isArray(m.content)) {
          for (const b of m.content) {
            if (b?.type === 'tool_result') open.delete(b.tool_use_id);
            else if (b?.type === 'text' || b?.type === 'image') real = true;
          }
        }
        if (real) {
          const txt = textOf(m.content).trim();
          s.turnText = null;
          s.lastMain = { role: txt.startsWith('[Request interrupted') ? 'interrupted' : 'user', at: Number.isNaN(ts) ? 0 : ts };
          if (s.lastMain.role === 'interrupted') open.clear();
        } else {
          s.lastMain = { role: 'toolresult', at: Number.isNaN(ts) ? 0 : ts };
        }
        break;
      }
      default: break;
    }
  }
  s.openTools = [...open.values()].map((t) => ({ ...t, at: starts.get(t.id) ?? t.at }));
  return s;
}

export function activityLine(state) {
  const a = state.activity;
  if (!a) return '';
  return safeLine(a.text, 140);
}

// A history line that brought something into the session from outside the model:
// { kind: 'peer'|'brief'|'human'|'system', name, text }, or null when the line is something else.
export function incoming(o) {
  if (o.isSidechain) return null;
  const queued = o.type === 'attachment' && o.attachment?.type === 'queued_command';
  if (!queued && o.type !== 'user') return null;
  const origin = (queued ? o.attachment.origin : o.origin) || null;
  const raw = textOf(queued ? o.attachment.prompt : o.message?.content);
  if (origin?.kind === 'peer') {
    return { kind: 'peer', name: typeof origin.name === 'string' ? origin.name : '', text: typeof origin.body === 'string' ? origin.body : raw };
  }
  const text = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  const system =
    o.isMeta || o.isCompactSummary || (origin && origin.kind !== 'human') ||
    (queued && !origin && o.attachment.commandMode !== 'prompt') ||
    /^<(command-name|command-message|local-command-|task-notification|side-sessions-event)/.test(text) ||
    text.startsWith('[Cross-session delivery notice]');
  if (!system && !origin && text.startsWith('Background (from the session')) {
    return { kind: 'brief', name: 'the session that started this one', text };
  }
  return { kind: system ? 'system' : 'human', name: '', text };
}

const flat = (s) => String(s).replace(/\s+/g, ' ').trim();

export function hasRelayed(entries, text, since, used) {
  const want = flat(text);
  if (!want) return false;
  return entries.some((o) => {
    const m = incoming(o);
    if (m?.kind !== 'peer') return false;
    const at = Date.parse(o.timestamp || o.attachment?.timestamp || '');
    if (!(at >= since)) return false;
    const got = flat(m.text);
    if (relayedText(got) !== want) return false;
    if (!used || !o.uuid) return true;
    if (used.has(o.uuid)) return false;
    used.add(o.uuid);
    return true;
  });
}

/** Last user/assistant text + one-line tool summaries from the main chain. */
export function messagesFromEntries(entries, { max = 2000 } = {}) {
  const out = [];
  // `{ text }`, with `cut: true` when it was shortened
  const body = (t) => {
    const r = redact(String(t));
    if (r.length <= max) return { text: r };
    const head = r.slice(0, max - 1);
    return { text: (/[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head) + '\u2026', cut: true };
  };
  for (const o of entries) {
    if (o.isSidechain) continue;
    const at = o.timestamp ? Date.parse(o.timestamp) : 0;
    const m = o.message || {};
    if (o.type !== 'assistant') {
      const got = incoming(o);
      if (!got || got.kind === 'system' || !got.text.trim()) continue;
      if (got.kind === 'peer' || got.kind === 'brief') out.push({ role: 'peer', from: redact(got.name).slice(0, 120), ...body(got.text.trim()), at: at || 0 });
      else out.push({ role: 'user', ...body(got.text.trim()), at: at || 0 });
    } else {
      for (const b of Array.isArray(m.content) ? m.content : []) {
        if (b?.type === 'text' && b.text?.trim()) out.push({ role: 'assistant', ...body(b.text.trim()), at: at || 0 });
        else if (b?.type === 'tool_use') out.push({ role: 'tool', ...body(toolSummary(b.name, b.input)), at: at || 0 });
      }
    }
  }
  return out;
}

// Claude names a history folder after the folder the session started in, with every other
// character turned into "-". A session that later moves into a sub-folder still belongs there.
export const folderKey = (p) => p.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();

export function homeDir(cwd, dirName) {
  if (!cwd) return '';
  const lib = /^[a-z]:[\\/]/i.test(cwd) ? path.win32 : path.posix;
  const want = String(dirName || '').toLowerCase();
  for (let dir = cwd, i = 0; i < 40; i++) {
    if (folderKey(dir) === want) return dir;
    const up = lib.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return cwd;
}

export function projectName(cwd, dirName) {
  if (cwd) {
    const base = path.basename(String(cwd).replace(/[\\/]+$/, ''));
    if (base && !/^[a-z]:$/i.test(base)) return base;
    if (/^[a-z]:[\\/]*$/i.test(cwd)) return cwd.slice(0, 2) + '\\'; // a drive's root has no last part
  }
  return dirName || '';
}
