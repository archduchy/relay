// Sessions that ended a while ago: main histories only (subagent folders are never listed or opened), found by file time.
// Only the ends of the newest few hundred inside the period are read.
import fs from 'node:fs/promises';
import path from 'node:path';
import { redact } from './redact.js';
import { TAIL_STEPS, UUID_RE, readTail, parseLines, deriveState, safeLine, projectName, homeDir } from './transcript.js';
import { lastRecap } from './recap.js';
import { orNull, warnUnlessMissing } from '../warn.js';

export const ENDED_MAX = 200;
const AT_ONCE = 8; // the polls read files through the same few threads
const TEXT_CHARS = 300;

const turn = () => new Promise((r) => setImmediate(r));

/** Every main history changed at or after `since`, newest first: [{ id, file, dir, mtimeMs }]. Links are not followed. */
export async function mainHistories(claudeDir, since) {
  const root = path.join(claudeDir, 'projects');
  let dirs = [];
  try { dirs = (await fs.readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()); } catch (err) { warnUnlessMissing('the folder of the session histories was not read', err); }
  const found = [];
  for (const d of dirs) {
    let entries;
    try { entries = await fs.readdir(path.join(root, d.name), { withFileTypes: true }); } catch (err) { warnUnlessMissing('a folder of session histories was left out', err); continue; }
    const files = entries.filter((e) => e.isFile() && e.name.endsWith('.jsonl') && UUID_RE.test(e.name.slice(0, -6)));
    for (let i = 0; i < files.length; i += AT_ONCE) {
      const part = files.slice(i, i + AT_ONCE).map((e) => path.join(root, d.name, e.name));
      const stats = await Promise.all(part.map((f) => fs.stat(f).catch(orNull('a session history was left out'))));
      stats.forEach((st, n) => {
        if (st && st.mtimeMs >= since) found.push({ id: path.basename(part[n], '.jsonl').toLowerCase(), file: part[n], dir: d.name, mtimeMs: st.mtimeMs });
      });
    }
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export function titleOf(state) {
  return redact(state.title || state.agentName || (state.lastPrompt ? redact(state.lastPrompt.replace(/\s+/g, ' ')).slice(0, 80) : '')).slice(0, 120);
}

/** What one ended session shows, from the end of its history, or null when nothing was ever said in it. */
export async function lookAt(h) {
  let state = null;
  let said = null;
  let recap = null;
  for (const step of TAIL_STEPS.slice(0, 2)) {
    const tail = await readTail(h.file, step).catch(orNull('an ended session was left out: its history was not read'));
    if (!tail) return null;
    const entries = parseLines(tail.text);
    state = deriveState(entries);
    said = lastSaid(entries);
    recap = lastRecap(entries);
    if ((said && (state.title || state.agentName)) || tail.whole) break;
  }
  if (!state.lastMain) return null;
  const cwd = homeDir(state.cwd || '', h.dir);
  return {
    id: h.id,
    title: titleOf(state),
    project: projectName(cwd, h.dir),
    cwd,
    model: state.model || null,
    endedAt: Math.round(state.lastTs || h.mtimeMs),
    lastText: said ? safeLine(said, TEXT_CHARS) : '',
    recap,
  };
}

function lastSaid(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const o = entries[i];
    if (o.type !== 'assistant' || o.isSidechain || o.isApiErrorMessage || o.message?.model === '<synthetic>') continue;
    const content = Array.isArray(o.message?.content) ? o.message.content : [];
    const text = content.filter((b) => b?.type === 'text' && typeof b.text === 'string' && b.text.trim()).map((b) => b.text).join('\n');
    if (text) return text;
  }
  return null;
}

/** Sessions whose last words are inside the period, newest first, at most ENDED_MAX, without those in `skip`. */
export async function endedSessions(claudeDir, { since, skip = new Set() }) {
  const out = [];
  for (const h of await mainHistories(claudeDir, since)) {
    if (skip.has(h.id)) continue;
    const s = await lookAt(h);
    if (s && s.endedAt >= since) out.push(s);
    if (out.length >= ENDED_MAX) break;
    await turn();
  }
  return out.sort((a, b) => b.endedAt - a.endedAt);
}
