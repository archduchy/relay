// What GET /api/project, /api/day and /api/waste read from the histories: what one session shows (from the end of its
// history, kept while the file is unchanged), and which files it edited between two moments, where that is cheap to know.
import fs from 'node:fs/promises';
import path from 'node:path';
import { lookAt } from './ended.js';
import { readTail, parseLines, UUID_RE } from './transcript.js';
import { orNull, warnUnlessMissing } from '../warn.js';

const KEEP = 4000;
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const EDIT_STEPS = [256 * 1024, 1024 * 1024, 4 * 1024 * 1024];
const AGENT_FILES = 100;
const AGENT_DEPTH = 3;

const looked = new Map(); // file -> { mtimeMs, promise }

/** As a row of the ended sessions, without the account. `h`: { id, file, dir, mtimeMs } from mainHistories. */
export function lookAtHistory(h) {
  let hit = looked.get(h.file);
  if (!hit || hit.mtimeMs !== h.mtimeMs) {
    looked.delete(h.file);
    hit = { mtimeMs: h.mtimeMs, promise: lookAt(h) };
    looked.set(h.file, hit);
    hit.promise.catch(() => { if (looked.get(h.file) === hit) looked.delete(h.file); });
    if (looked.size > KEEP) looked.delete(looked.keys().next().value);
  }
  return hit.promise;
}

/** The history of one session id, as mainHistories lists it, or null. */
export async function historyOf(id, file) {
  try {
    const st = await fs.stat(file);
    return { id, file, dir: path.basename(path.dirname(file)), mtimeMs: st.mtimeMs };
  } catch (err) {
    warnUnlessMissing('a session history was not read', err);
    return null;
  }
}

/** The histories of a session's agents that changed since `from`, or null when they cannot all be looked at. */
async function agentFiles(root, from) {
  const found = [];
  let whole = true;
  async function walk(dir, depth) {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch (err) {
      warnUnlessMissing('a folder of agent histories was not read', err);
      if (err.code !== 'ENOENT') whole = false;
      return;
    }
    for (const e of entries) { // links are not followed
      if (found.length > AGENT_FILES) return;
      const at = path.join(dir, e.name);
      if (e.isDirectory() && depth < AGENT_DEPTH) await walk(at, depth + 1);
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        const st = await fs.stat(at).catch(orNull('an agent history was not read'));
        if (!st) whole = false;
        else if (st.mtimeMs >= from) found.push(at);
      }
    }
  }
  await walk(root, 0);
  return whole && found.length <= AGENT_FILES ? found : null;
}

/** The end of a history reaching back before `from`, as lines; null when that takes more than is allowed. */
async function reachingBack(file, from, budget) {
  for (const step of EDIT_STEPS) {
    if (budget.bytes <= 0) return null;
    const tail = await readTail(file, step).catch(orNull('a session history was not read'));
    if (!tail) return null;
    budget.bytes -= Math.min(step, tail.size);
    const entries = parseLines(tail.text);
    if (tail.whole) return entries;
    const first = entries.find((o) => Date.parse(o.timestamp || ''));
    if (first && Date.parse(first.timestamp) < from) return entries;
  }
  return null;
}

function addEdits(entries, from, to, files) {
  const calls = new Map();
  for (const o of entries) {
    const content = o.message?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (o.type === 'assistant' && b?.type === 'tool_use' && EDIT_TOOLS.has(b.name)) {
        const at = Date.parse(o.timestamp || '');
        const file = b.input?.file_path ?? b.input?.notebook_path;
        if (at >= from && at < to && typeof file === 'string' && file) calls.set(b.id, file.replace(/\\/g, '/').toLowerCase());
      } else if (o.type === 'user' && b?.type === 'tool_result' && b.is_error) calls.delete(b.tool_use_id);
    }
  }
  for (const file of calls.values()) files.add(file);
}

/**
 * The files (lower-case paths) a session and its agents edited with the edit tools in [from, to), or null when not all of
 * that time can be read within `budget.bytes`. A part is never given for the whole.
 */
export async function editsOn(h, from, to, budget) {
  if (!UUID_RE.test(h.id)) return null;
  const agents = await agentFiles(path.join(path.dirname(h.file), h.id, 'subagents'), from);
  if (!agents) return null;
  const files = new Set();
  for (const file of [h.file, ...agents]) {
    const entries = await reachingBack(file, from, budget);
    if (!entries) return null;
    addEdits(entries, from, to, files);
  }
  return files;
}
