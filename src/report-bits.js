// What the project, day and waste answers share: project names as /api/tokens gives them, and answers kept a short while.
import path from 'node:path';
import { projectNames, shown } from './tokens-store.js';
import { folderKey } from './sessions/transcript.js';

export { shown };

export const FIGURES = ['input', 'output', 'cacheWrite', 'cacheRead', 'replies'];
export const noFigures = () => Object.fromEntries(FIGURES.map((k) => [k, 0]));
export function addFigures(into, row) {
  for (const k of FIGURES) into[k] += row[k] || 0;
  return into;
}

/** The folder under `projects` that Claude Code keeps the sessions of `cwd` in. */
export const dirOf = (cwd) => folderKey(String(cwd || ''));

/**
 * `(dir) -> { key, label, folder }` for folders under `projects`: what the count has learned (`counted`), and for the
 * ones it has not, where their sessions say they run (`sessions`: [{ dir, cwd }]). Worktrees count under their main folder.
 */
export function namer(counted, sessions) {
  const list = new Map(counted.map((f) => [f.name.toLowerCase(), f]));
  for (const s of sessions) {
    const name = s.dir.toLowerCase();
    if (s.cwd && !list.has(name)) list.set(name, { name: s.dir, path: s.cwd });
  }
  return projectNames([...list.values()]);
}

/** The last part of a folder, as the board names a project (shown the same way as a label). */
export const baseName = (folder) => shown(path.basename(String(folder).replace(/[\\/]+$/, '')));

/** `make(key)` once for everyone who asks within `keepMs`; a failed one is not kept. */
export function kept(keepMs, now, make) {
  const held = new Map();
  return (key) => {
    const at = now();
    let hit = held.get(key);
    if (!hit || at - hit.at >= keepMs) {
      hit = { at, promise: make(key) };
      held.set(key, hit);
      hit.promise.catch(() => { if (held.get(key) === hit) held.delete(key); });
      for (const [k, v] of held) if (at - v.at >= keepMs) held.delete(k);
    }
    return hit.promise;
  };
}
