import fs from 'node:fs';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { relayedText, UUID_RE, parseLines, messagesFromEntries, deriveState, homeDir, projectName } from './sessions/transcript.js';
import { bare, checkOf } from './sessions/pages.js';
import { titleOf } from './sessions/ended.js';
import { redact } from './sessions/redact.js';
import { LINE_CAP } from './sessions/scan.js';
import { warnOnce } from './warn.js';

const TAG = 'hub-search-job';
export const PIECE_BYTES = 1024 * 1024;
export { LINE_CAP };
export const MAX_HITS = 100;
export const PER_SESSION = 5;
const BEFORE_CHARS = 80;
const AFTER_CHARS = 160;
const REST_MAX_MS = 5000;
const TAILS = [256 * 1024, 1024 * 1024];

/** opts: { claudeDir, q, since, sliceMs, rest, pieceBytes?, lineCap? } (plain data). */
export function startSearchJob(opts) {
  const w = new Worker(new URL(import.meta.url), { workerData: { tag: TAG, opts }, resourceLimits: { maxOldGenerationSizeMb: 384 } });
  w.unref();
  return w;
}

/** The form both the words and the text are compared in. Plain text: no pattern is ever built from the words. */
export const fold = (s) => s.replace(/\r\n?/g, '\n').toLowerCase();

/** The longest stretch of the words that a history holds just as it is: JSON writes quotes, backslashes and controls
 *  another way. `ascii`: the longest such stretch of plain ASCII, which can be looked for in the bytes. */
export function anchorOf(needle) {
  const longest = (re) => needle.split(re).reduce((a, b) => (b.length > a.length ? b : a), '');
  const plain = longest(/[^ !#-[\]-~]+/);
  return plain.length >= 2 ? { text: plain, ascii: true } : { text: longest(/["\\\u0000-\u001f]+/), ascii: false };
}

/** The lines of `data` (whole lines) that may hold the words: [start, end) in bytes. */
function candidates(data, anchor) {
  const out = [];
  if (anchor.text && anchor.ascii) {
    const low = data.toString('latin1').toLowerCase(); // one character a byte: places are the same
    for (let at = low.indexOf(anchor.text); at !== -1; at = low.indexOf(anchor.text, at)) {
      const start = at ? low.lastIndexOf('\n', at - 1) + 1 : 0;
      let end = low.indexOf('\n', at);
      if (end === -1) end = data.length;
      out.push([start, end]);
      at = end;
    }
    return out;
  }
  for (let start = 0; start < data.length;) {
    let end = data.indexOf(10, start);
    if (end === -1) end = data.length;
    if (!anchor.text || data.toString('utf8', start, end).toLowerCase().includes(anchor.text)) out.push([start, end]);
    start = end + 1;
  }
  return out;
}

const lowHalf = (s, i) => (s.charCodeAt(i) & 0xfc00) === 0xdc00;

/** A piece of already redacted text around the place found. */
export function snippet(text, at, length) {
  let from = Math.max(0, Math.min(at, text.length) - BEFORE_CHARS);
  let to = Math.min(text.length, at + length + AFTER_CHARS);
  if (from > 0 && lowHalf(text, from)) from++;
  if (to < text.length && lowHalf(text, to)) to--;
  return (from > 0 ? '\u2026' : '') + text.slice(from, to).replace(/\s+/g, ' ').trim() + (to < text.length ? '\u2026' : '');
}

/** The hits of one line that starts at byte `start`. */
export function hitsOfLine(raw, start, needle, since) {
  const line = bare(raw);
  const entries = parseLines(line.toString('utf8'));
  if (!entries.length) return [];
  const out = [];
  let check = null;
  messagesFromEntries(entries, { max: Infinity }).forEach((m, i) => {
    if (m.role === 'tool' || (m.at && m.at < since)) return;
    let { role, text } = m; // redacted already
    const relayed = role === 'peer' ? relayedText(text) : null;
    if (relayed !== null) { role = 'user'; text = relayed; }
    text = text.replace(/\r\n?/g, '\n');
    const at = text.toLowerCase().indexOf(needle);
    if (at === -1) return;
    check ||= checkOf(line);
    out.push({ at: m.at, role, text: snippet(text, at, needle.length), key: `k${start.toString(36)}.${i}.${check}` });
  });
  return out;
}

/** Main histories changed at or after `since`, newest first. Links are not followed. `failed(err)`: one that could not be read. */
function histories(claudeDir, since, failed) {
  const root = path.join(claudeDir, 'projects');
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (err) { failed(err); }
  const found = [];
  for (const d of dirs) {
    let entries;
    try { entries = fs.readdirSync(path.join(root, d.name), { withFileTypes: true }); } catch (err) { failed(err); continue; }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith('.jsonl') || !UUID_RE.test(e.name.slice(0, -6))) continue;
      const file = path.join(root, d.name, e.name);
      try {
        const st = fs.statSync(file);
        if (st.mtimeMs >= since) found.push({ id: e.name.slice(0, -6).toLowerCase(), file, dir: d.name, mtimeMs: st.mtimeMs });
      } catch (err) { failed(err); }
    }
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** Title and project, from the end of the history. */
function about(h, failed) {
  let state = null;
  let fd;
  try {
    fd = fs.openSync(h.file, 'r');
    const { size } = fs.fstatSync(fd);
    for (const step of TAILS) {
      const n = Math.min(size, step);
      const buf = Buffer.allocUnsafe(n);
      const got = fs.readSync(fd, buf, 0, n, size - n);
      const from = n < size ? buf.indexOf(10) + 1 : 0;
      state = deriveState(parseLines(buf.toString('utf8', from, got)));
      if (state.title || state.agentName || n === size) break;
    }
  } catch (err) { failed(err); } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  if (!state) return { title: '', project: redact(h.dir) };
  return { title: titleOf(state), project: redact(projectName(homeDir(state.cwd || '', h.dir), h.dir)) };
}

/** The newest hits of one history: `{ hits, dropped }`. */
async function searchFile(h, { needle, anchor, since, pieceBytes, lineCap, pause, failed }) {
  const hits = []; // oldest first, at most PER_SESSION
  let dropped = false;
  const take = (data, offset) => {
    for (const [a, b] of candidates(data, anchor)) {
      if (b - a > lineCap) continue;
      let found = [];
      try { found = hitsOfLine(data.subarray(a, b), offset + a, needle, since); } catch (err) { warnOnce('search: a line of a history was left out', { code: err.name }); }
      for (const hit of found) {
        hits.push(hit);
        if (hits.length > PER_SESSION) { hits.shift(); dropped = true; }
      }
    }
  };
  let fd;
  try {
    fd = fs.openSync(h.file, 'r');
    const { size } = fs.fstatSync(fd);
    let pos = 0;
    let carry = []; // the start of a line longer than what has been read of it
    let held = 0;
    let lineStart = 0;
    let tooLong = false;
    while (pos < size) {
      const buf = Buffer.allocUnsafe(Math.min(pieceBytes, size - pos));
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (!n) break; // got shorter while it was read
      let piece = buf.subarray(0, n);
      let at = pos; // where `piece` starts
      pos += n;
      if (tooLong) {
        const nl = piece.indexOf(10);
        if (nl === -1) { await pause(); continue; }
        tooLong = false;
        piece = piece.subarray(nl + 1);
        at += nl + 1;
        lineStart = at;
      }
      const last = piece.lastIndexOf(10);
      if (last === -1) {
        carry.push(piece);
        held += piece.length;
        if (held > lineCap) { tooLong = true; carry = []; held = 0; }
      } else {
        const head = piece.subarray(0, last + 1);
        const data = carry.length ? Buffer.concat([...carry, head]) : head;
        take(data, carry.length ? lineStart : at);
        const rest = piece.subarray(last + 1);
        carry = rest.length ? [rest] : [];
        held = rest.length;
        lineStart = at + last + 1;
      }
      await pause();
    }
    if (carry.length) take(Buffer.concat(carry), lineStart); // a last line without its break
  } catch (err) { failed(err); } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return { hits: hits.reverse(), dropped };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Posts `{ done, total, hits, more, unread }` (the hits new since the last one; `unread`: folders and histories that
 *  could not be read) and at the end `finished: true`. */
export async function runSearch({ claudeDir, q, since, sliceMs, rest, pieceBytes = PIECE_BYTES, lineCap = LINE_CAP }, post) {
  const needle = fold(q);
  const anchor = anchorOf(needle);
  let worked = performance.now();
  let fresh = [];
  let done = 0;
  let count = 0;
  let more = false;
  let total = 0;
  let unread = 0;
  const failed = (err) => {
    if (err.code === 'ENOENT') return; // gone since it was listed
    unread++;
    warnOnce('search: a history or a folder was not read', { code: err.code || err.name });
  };
  const tell = (finished = false) => {
    post({ done, total, more, unread, hits: fresh, ...(finished ? { finished: true } : {}) });
    fresh = [];
  };
  async function pause() {
    const t = performance.now();
    if (t - worked < sliceMs) return;
    tell();
    await sleep(Math.min(REST_MAX_MS, (t - worked) * rest));
    worked = performance.now();
  }
  const list = histories(claudeDir, since, failed);
  total = list.length;
  tell();
  for (const h of list) {
    if (count >= MAX_HITS) { more = true; break; }
    const got = await searchFile(h, { needle, anchor, since, pieceBytes, lineCap, pause, failed });
    done++;
    if (got.dropped) more = true;
    if (got.hits.length) {
      const room = MAX_HITS - count;
      if (got.hits.length > room) more = true;
      const meta = about(h, failed);
      for (const hit of got.hits.slice(0, room)) fresh.push({ sessionId: h.id, ...meta, ...hit });
      count += Math.min(room, got.hits.length);
    }
    await pause();
  }
  tell(true);
}

if (!isMainThread && workerData?.tag === TAG) {
  try {
    await runSearch(workerData.opts, (m) => parentPort.postMessage(m));
  } catch (err) { parentPort.postMessage({ failed: err.code || err.name }); } // never the message: it can name a path or hold the words
  parentPort.close();
}
