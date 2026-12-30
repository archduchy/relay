// How much room the session histories take: file sizes and times only. The one thing read from inside is the end of a
// few files, for a folder's name and the title of the largest sessions.
import fs from 'node:fs/promises';
import path from 'node:path';
import { redact } from './redact.js';
import { readTail, parseLines, deriveState, projectName, homeDir } from './transcript.js';
import { orNull, warnOnce, warnUnlessMissing } from '../warn.js';

const LARGEST = 10;
const AT_ONCE = 8; // the polls read files through the same few threads
const DEPTH = 6;
const TAIL_BYTES = 128 * 1024;

/** Every history under one project folder; links are not followed. */
async function walk(dir, depth, out) {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch (err) { warnUnlessMissing('history sizes: a folder was left out', err); return out; }
  for (const e of entries) {
    const file = path.join(dir, e.name);
    if (e.isDirectory() && depth < DEPTH) await walk(file, depth + 1, out);
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push({ file, top: depth === 0 });
  }
  return out;
}

async function tailState(file) {
  try {
    const tail = await readTail(file, TAIL_BYTES);
    return tail ? deriveState(parseLines(tail.text)) : null;
  } catch (err) {
    warnOnce('history sizes: a history was not read', err);
    return null;
  }
}

export async function historiesReport(claudeDir, { now = () => Date.now() } = {}) {
  const root = path.join(claudeDir, 'projects');
  let dirs = [];
  try { dirs = (await fs.readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()); } catch (err) { warnUnlessMissing('history sizes: the folder of the histories was not read', err); }
  const projects = [];
  const sessions = [];
  for (const d of dirs) {
    const found = await walk(path.join(root, d.name), 0, []);
    let bytes = 0;
    let oldestAt = Infinity;
    let newestAt = 0;
    let count = 0;
    let newest = null;
    for (let i = 0; i < found.length; i += AT_ONCE) {
      const part = found.slice(i, i + AT_ONCE);
      const stats = await Promise.all(part.map((f) => fs.stat(f.file).catch(orNull('history sizes: a history was left out'))));
      part.forEach((f, n) => {
        const st = stats[n];
        if (!st) return;
        const at = Math.round(st.mtimeMs);
        count++;
        bytes += st.size;
        oldestAt = Math.min(oldestAt, at);
        newestAt = Math.max(newestAt, at);
        if (f.top) {
          const s = { file: f.file, bytes: st.size, lastAt: at, dir: d.name };
          sessions.push(s);
          if (!newest || at > newest.lastAt) newest = s;
        }
      });
    }
    if (!count) continue;
    const cwd = newest ? (await tailState(newest.file))?.cwd : null;
    projects.push({ dir: d.name, project: redact(projectName(homeDir(cwd || '', d.name), d.name)), files: count, bytes, oldestAt, newestAt });
  }
  const names = new Map(projects.map((p) => [p.dir, p.project]));
  const largest = [];
  for (const s of sessions.sort((a, b) => b.bytes - a.bytes).slice(0, LARGEST)) {
    const st = await tailState(s.file);
    const title = redact(st?.title || st?.agentName || (st?.lastPrompt ? redact(st.lastPrompt.replace(/\s+/g, ' ')).slice(0, 80) : '')).slice(0, 120);
    largest.push({ project: names.get(s.dir), title, bytes: s.bytes, lastAt: s.lastAt });
  }
  return { at: now(), projects: projects.sort((a, b) => b.bytes - a.bytes).map(({ dir, ...p }) => p), largest };
}
