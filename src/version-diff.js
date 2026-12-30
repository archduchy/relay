// What one file of a code version differs in from another version, or from the code as it is now (runs in the backup
// worker, src/backup-job.js). A path is taken only when a manifest lists it or the code now holds it, spelled exactly so;
// links are never followed. Reads only.
import fs from 'node:fs';
import path from 'node:path';
import { BackupError, validRel } from './backups.js';
import { diffHunks, splitLines } from './line-diff.js';

export const DIFF_MAX_BYTES = 1024 * 1024;
export const DIFF_MAX_LINES = 20000;

/** Is `rel` a file of the code now, every part spelled exactly as given? Links and junctions are no folders and no files here. */
function inCode(root, rel) {
  let p = root;
  const segs = rel.split('/');
  for (let i = 0; i < segs.length; i++) {
    let names;
    try { names = fs.readdirSync(p); } catch (err) { if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return false; throw err; }
    if (!names.includes(segs[i])) return false;
    p = path.join(p, segs[i]);
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink() || !(i === segs.length - 1 ? st.isFile() : st.isDirectory())) return false;
  }
  return true;
}

/** { size, buf } of a file, `buf` null when it is over the size limit; null when there is none. */
function read(file) {
  let st;
  try { st = fs.lstatSync(file); } catch (err) { if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null; throw err; }
  if (st.isSymbolicLink() || !st.isFile()) return null;
  return { size: st.size, buf: st.size > DIFF_MAX_BYTES ? null : fs.readFileSync(file) };
}

/** One side from a version: null when its manifest does not list the file, 409 damaged when the copy is not what it says. */
function fromVersion(store, m, rel) {
  const f = m.files.find((x) => x.path === rel);
  if (!f) return null;
  const src = store._versionFile(m.id, f.path);
  if (!src || src.st.size !== f.size) throw new BackupError(409, 'damaged');
  return { ...read(src.abs), sha256: f.sha256 };
}

/** `{ path, state, hunks, cut }`: from version `id` to version `to`, or to the code as it is now when `to` is null. */
export function versionDiff(store, { id, path: rel, to = null }) {
  if (!validRel(rel)) throw new BackupError(400, 'bad_path');
  const from = store.load(id);
  const other = to === null ? null : store.load(to);
  const listed = from.files.some((f) => f.path === rel) || Boolean(other?.files.some((f) => f.path === rel));
  const now = other ? false : inCode(store.root, rel);
  if (!listed && !now) throw new BackupError(404, 'unknown_path');
  const a = fromVersion(store, from, rel);
  const b = other ? fromVersion(store, other, rel) : read(store._dest(rel));
  const out = (state, more = {}) => ({ path: rel, state, hunks: [], cut: false, ...more });
  if (!a && !b) return out('same');
  if (a && b && a.size === b.size && (a.buf && b.buf ? a.buf.equals(b.buf) : other && a.sha256 === b.sha256)) return out('same');
  if ([a, b].some((s) => s && !s.buf)) return out('too_big');
  if ([a, b].some((s) => s?.buf.includes(0))) return out('binary');
  const [ta, tb] = [a, b].map((s) => (s ? s.buf.toString('utf8') : ''));
  if ([ta, tb].some((s) => splitLines(s).length > DIFF_MAX_LINES)) return out('too_big');
  return out(!a ? 'added' : !b ? 'removed' : 'changed', diffHunks(ta, tb));
}
