// Versions of the hub's own code: dated, labelled copies of the app, and putting one back.
//
// On disk (Node built-ins only, no git): <project>/backups/versions/<id>/manifest.json + files/<same tree as the
// project>. A version is a plain folder, so it can be copied back by hand if even the CLI is broken. A file that did
// not change since the version before is a hard link to that version's copy (falls back to a copy). Versions are
// built in a ".tmp-" folder and renamed into place once complete; a folder without a valid manifest is never listed.
//
// Only the fixed roots below are ever read or written. Paths come from the scan or a checked manifest, never from a
// request. Symbolic links and junctions are skipped when backing up and refused when restoring, on every folder on
// the way (in the project and inside a version). data/, backups/, .window and .webview (the window's profile), node_modules and caches are never
// included. Synchronous on purpose: one operation at a time, and a lock file keeps the hub and the CLI from running
// two at once. This file imports Node built-ins only, so src/restore.js can run it from a stored version's own copy.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const VERSION_ID_RE = /^\d{8}-\d{6}-[0-9a-f]{4}$/;
export const ROOT_DIRS = ['public', 'src', 'desktop', 'docs', 'test', 'logo'];
export const ROOT_FILES = ['package.json', 'ControlHub.pyw', 'CLAUDE.md'];
export const KINDS = new Set(['manual', 'auto', 'pre-revert']);
const SKIP_DIRS = new Set(['__pycache__', '.window', '.webview', 'node_modules', '.git', 'data', 'backups', '.pytest_cache']);
const TEMP_RE = /\.hub-restore-[0-9a-f]{8}$/;
const SKIP_FILE = /(\.py[co]$|^~\$|\.hub-restore-[0-9a-f]{8}$|^desktop\.ini$|^thumbs\.db$|^\.ds_store$)/i;
const SEG_RE = /^[A-Za-z0-9_ .()+,@&'=#~!-]{1,128}$/;
const RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i; // Windows device names, with or without an extension
const SHA_RE = /^[0-9a-f]{64}$/;
const FORMAT = 1;
const MARKER = '.revert-unfinished.json';
// A revert compares and saves the code without the total caps (a breakage may be what pushed the code over them);
// a pre-revert version may hold up to this many times the caps. The per-file cap always holds.
const REVERT_SCALE = 4;

export class BackupError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

function segOk(s) {
  return typeof s === 'string' && SEG_RE.test(s) && s !== '.' && s !== '..' && !/^[ ]|[ .]$/.test(s) && !RESERVED_RE.test(s);
}

/** Is `rel` ("src/cli.js") a path the store may hold? Exact case, '/' separators, inside a fixed root. */
export function validRel(rel) {
  if (typeof rel !== 'string' || rel.length > 400) return false;
  const segs = rel.split('/');
  if (!segs.every(segOk)) return false;
  if (segs.length === 1) return ROOT_FILES.includes(segs[0]);
  if (!ROOT_DIRS.includes(segs[0])) return false;
  if (segs.slice(0, -1).some((s) => SKIP_DIRS.has(s))) return false;
  return !SKIP_FILE.test(segs[segs.length - 1]);
}

/**
 * What changed paths need afterwards: reload (pages), hub_restart (server), app_restart (desktop window).
 * `addedOrRemoved`: paths that appear, vanish or change case; one under public/ also needs a hub restart, because the
 * hub builds its fixed file map at start.
 */
export function needsOf(paths, addedOrRemoved = []) {
  const out = new Set();
  for (const p of paths) {
    const top = p.split('/')[0];
    if (top === 'public') out.add('reload');
    else if (top === 'src' || p === 'package.json') out.add('hub_restart');
    else if (top === 'desktop' || p === 'ControlHub.pyw') out.add('app_restart');
  }
  if (addedOrRemoved.some((p) => p.split('/')[0] === 'public')) out.add('hub_restart');
  return ['reload', 'hub_restart', 'app_restart'].filter((n) => out.has(n));
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const fingerprint = (files) => sha(files.map((f) => f.path + '\0' + f.sha256 + '\n').sort().join(''));
const pad = (n, w = 2) => String(n).padStart(w, '0');
const lower = (p) => p.toLowerCase();
const skippedAny = (s) => Boolean(s && (s.links || s.names || s.big));

/** One line in the log for tidying that failed; a file or folder that is gone already needs no tidying. */
function tidyFailed(what, err) {
  if (err.code !== 'ENOENT') console.warn(`warning: code versions: ${what} (${err.code || err.name})`);
}

/** The names in a folder; none when there is no such folder. A folder that cannot be read is an error, never "empty". */
function readFolder(dir, opts) {
  try { return fs.readdirSync(dir, opts); } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw new BackupError(500, 'unreadable');
  }
}

// what linkSync answers where a hard link cannot be made (another drive, a disk without them, too many): a copy is made
const NO_LINK = new Set(['EXDEV', 'EPERM', 'EACCES', 'EMLINK', 'ENOENT', 'ENOSYS', 'ENOTSUP', 'EISDIR', 'EBUSY']);

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch (err) { if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null; throw err; }
}

/** Remove control, bidi and zero-width characters; one line; at most `max` characters (null if longer). */
export function cleanVersionLabel(value, max = 80) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const s = value.replace(/[\p{Cc}\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu, '').replace(/\s+/g, ' ').trim();
  return [...s].length > max ? null : s;
}

export class BackupStore {
  /**
   * opts: { root (project folder), dir (where versions live), keep, maxFiles, maxBytes, maxFileBytes, labelChars,
   * lockStaleMs }; `now` is the clock.
   */
  constructor(opts, { now = () => Date.now() } = {}) {
    if (!opts || !opts.root || !opts.dir) throw new Error('BackupStore needs root and dir');
    this.root = path.resolve(opts.root);
    this.dir = path.resolve(opts.dir);
    this.keep = opts.keep ?? 30;
    this.maxFiles = opts.maxFiles ?? 5000;
    this.maxBytes = opts.maxBytes ?? 100 * 1024 * 1024;
    this.maxFileBytes = opts.maxFileBytes ?? 20 * 1024 * 1024;
    this.labelChars = opts.labelChars ?? 80;
    this.lockStaleMs = opts.lockStaleMs ?? 10 * 60 * 1000;
    this.now = now;
    const rel = path.relative(this.root, this.dir);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('the versions folder must be inside the project');
  }

  // ------------------------------------------------------------ the project's code as it is now

  /**
   * Every file the store would save, sorted: { files: [{ path, abs, size }], skipped: { links, names, big },
   * big: Set of lower-cased paths over the per-file cap, leftovers: [abs] (temp files of a revert that was cut off) }.
   * Links and junctions are skipped. caps:false raises the total caps to REVERT_SCALE times (used by a revert).
   */
  scan({ caps = true } = {}) {
    const files = [];
    const skipped = { links: 0, names: 0, big: 0 };
    const big = new Set();
    const leftovers = [];
    const maxFiles = caps ? this.maxFiles : this.maxFiles * REVERT_SCALE;
    const maxBytes = caps ? this.maxBytes : this.maxBytes * REVERT_SCALE;
    let total = 0;
    const take = (rel, abs, st) => {
      if (st.size > this.maxFileBytes) { skipped.big++; big.add(lower(rel)); return; }
      files.push({ path: rel, abs, size: st.size });
      total += st.size;
      if (files.length > maxFiles) throw new BackupError(413, 'too_many_files');
      if (total > maxBytes) throw new BackupError(413, 'too_large');
    };
    const walk = (absDir, relDir) => {
      const entries = readFolder(absDir, { withFileTypes: true });
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const e of entries) {
        const rel = relDir + '/' + e.name;
        const abs = path.join(absDir, e.name);
        const st = lstatOrNull(abs); // lstat: a junction or symlink reports itself, it is never followed
        if (!st) continue;
        if (st.isSymbolicLink() || e.isSymbolicLink()) { skipped.links++; continue; }
        if (st.isFile() && TEMP_RE.test(e.name)) { leftovers.push(abs); continue; }
        if (!segOk(e.name)) { skipped.names++; continue; }
        if (st.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(abs, rel); continue; }
        if (st.isFile() && validRel(rel)) take(rel, abs, st);
      }
    };
    for (const d of ROOT_DIRS) {
      const abs = path.join(this.root, d);
      const st = lstatOrNull(abs);
      if (!st) continue;
      if (st.isSymbolicLink()) { skipped.links++; continue; }
      if (st.isDirectory()) walk(abs, d);
    }
    for (const f of ROOT_FILES) {
      const abs = path.join(this.root, f);
      const st = lstatOrNull(abs);
      if (!st) continue;
      if (st.isSymbolicLink()) { skipped.links++; continue; }
      if (st.isFile()) take(f, abs, st);
    }
    for (const n of readFolder(this.root)) {
      if (TEMP_RE.test(n)) { const abs = path.join(this.root, n); const st = lstatOrNull(abs); if (st && st.isFile()) leftovers.push(abs); }
    }
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return { files, skipped, big, leftovers };
  }

  /** The current code with hashes: { files: [{path, abs, size, sha256}], fingerprint, skipped, big, leftovers }. */
  current(opts) {
    const s = this.scan(opts);
    for (const f of s.files) f.sha256 = sha(fs.readFileSync(f.abs));
    return { ...s, fingerprint: fingerprint(s.files) };
  }

  /** Remove temp files a revert cut off by power loss left in the project (".hub-restore-xxxxxxxx"). */
  _cleanLeftovers(list) {
    let n = 0;
    for (const abs of list || []) {
      const st = lstatOrNull(abs);
      if (st && st.isFile() && !st.isSymbolicLink() && TEMP_RE.test(abs)) { try { fs.unlinkSync(abs); n++; } catch (err) { tidyFailed('a temp file of a revert was not removed', err); } }
    }
    return n;
  }

  // ------------------------------------------------------------ versions

  _versionDir(id) {
    if (!VERSION_ID_RE.test(String(id))) throw new BackupError(400, 'bad_id');
    return path.join(this.dir, id);
  }

  /** A version's copy of `rel`, after checking that the version folder, files/ and every folder on the way are real folders. */
  _versionFile(id, rel) {
    let p = this._versionDir(id);
    const segs = rel.split('/');
    for (const s of [null, 'files', ...segs.slice(0, -1)]) {
      if (s !== null) p = path.join(p, s);
      const st = lstatOrNull(p);
      if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
    }
    const abs = path.join(p, segs[segs.length - 1]);
    const st = lstatOrNull(abs);
    if (!st || st.isSymbolicLink() || !st.isFile()) return null;
    return { abs, st };
  }

  _readManifest(id) {
    const vdir = this._versionDir(id);
    const st = lstatOrNull(vdir);
    if (!st || !st.isDirectory() || st.isSymbolicLink()) return null;
    const mf = path.join(vdir, 'manifest.json');
    const ms = lstatOrNull(mf);
    if (!ms || !ms.isFile() || ms.isSymbolicLink() || ms.size > 4 * 1024 * 1024) return { damaged: true };
    let m;
    try { m = JSON.parse(fs.readFileSync(mf, 'utf8')); } catch { return { damaged: true }; }
    return this._checkManifest(m, id) ? m : { damaged: true };
  }

  _checkManifest(m, id) {
    if (!m || typeof m !== 'object' || m.format !== FORMAT || m.id !== id) return false;
    if (typeof m.label !== 'string' || [...m.label].length > this.labelChars || cleanVersionLabel(m.label, this.labelChars) !== m.label) return false;
    if (!KINDS.has(m.kind) || !Number.isFinite(m.createdAt) || !Array.isArray(m.files)) return false;
    if (!(m.by === null || m.by === undefined || (typeof m.by === 'string' && m.by.length <= 20 && /^[\w-]*$/.test(m.by)))) return false;
    if (m.revertOf !== undefined && !(typeof m.revertOf === 'string' && VERSION_ID_RE.test(m.revertOf))) return false;
    if (m.skipped !== undefined) {
      const s = m.skipped;
      if (!s || typeof s !== 'object' || Array.isArray(s) || Object.keys(s).some((k) => !['links', 'names', 'big'].includes(k))) return false;
      if (!['links', 'names', 'big'].every((k) => Number.isInteger(s[k]) && s[k] >= 0 && s[k] < 1e7)) return false;
    }
    const scale = m.kind === 'pre-revert' ? REVERT_SCALE : 1;
    if (m.files.length > this.maxFiles * scale) return false;
    const seen = new Set();
    let total = 0;
    for (const f of m.files) {
      if (!f || typeof f !== 'object' || !validRel(f.path) || !SHA_RE.test(f.sha256)) return false;
      if (!Number.isInteger(f.size) || f.size < 0 || f.size > this.maxFileBytes) return false;
      const key = lower(f.path); // Windows: one file whatever the case
      if (seen.has(key)) return false;
      seen.add(key);
      total += f.size;
    }
    return total <= this.maxBytes * scale && typeof m.fingerprint === 'string' && SHA_RE.test(m.fingerprint);
  }

  static summary(m) {
    return {
      id: m.id, label: m.label, kind: m.kind, by: typeof m.by === 'string' ? m.by : null, createdAt: m.createdAt,
      files: m.files.length, bytes: m.files.reduce((n, f) => n + f.size, 0),
      ...(m.revertOf ? { revertOf: m.revertOf } : {}),
      ...(skippedAny(m.skipped) ? { skipped: { links: m.skipped.links, names: m.skipped.names, big: m.skipped.big } } : {}),
    };
  }

  /** Every complete version, newest first. Hand copies elsewhere in backups/ are not listed. */
  list() {
    const out = [];
    for (const n of readFolder(this.dir)) {
      if (!VERSION_ID_RE.test(n)) continue;
      const m = this._readManifest(n);
      if (m && !m.damaged) out.push(m);
    }
    out.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
    return out;
  }

  versions() { return this.list().map(BackupStore.summary); }

  load(id) {
    const m = this._readManifest(id);
    if (!m) throw new BackupError(404, 'not_found');
    if (m.damaged) throw new BackupError(409, 'damaged');
    return m;
  }

  /** Does the current code differ from the newest version? (true when there is none) */
  changed(cur = this.current()) {
    const newest = this.list()[0];
    return !newest || newest.fingerprint !== cur.fingerprint;
  }

  _newId() {
    const d = new Date(this.now());
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    for (let i = 0; i < 20; i++) {
      const id = stamp + '-' + crypto.randomBytes(2).toString('hex');
      if (!lstatOrNull(path.join(this.dir, id))) return id;
    }
    throw new BackupError(500, 'no_id');
  }

  /** Create the versions folder one level at a time, refusing a link or a file anywhere on the way (checked first). */
  _ensureDir() {
    let p = this.root;
    for (const s of path.relative(this.root, this.dir).split(path.sep)) {
      p = path.join(p, s);
      let st = lstatOrNull(p);
      if (!st) {
        try { fs.mkdirSync(p); } catch (err) { if (err.code !== 'EEXIST') throw err; }
        st = lstatOrNull(p);
      }
      if (!st || st.isSymbolicLink() || !st.isDirectory()) throw new BackupError(500, 'unsafe_versions_folder');
    }
  }

  _lockStale(raw) {
    try {
      const info = JSON.parse(raw);
      const alive = (() => { try { process.kill(info.pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } })();
      return !alive || !(this.now() - info.at < this.lockStaleMs);
    } catch { return true; }
  }

  _lock() {
    this._ensureDir();
    const file = path.join(this.dir, '.lock');
    for (let attempt = 0; attempt < 3; attempt++) {
      const mine = JSON.stringify({ pid: process.pid, at: this.now(), n: crypto.randomBytes(4).toString('hex') });
      try {
        const fd = fs.openSync(file, 'wx', 0o600);
        try { fs.writeSync(fd, mine); } finally { fs.closeSync(fd); }
        return () => {
          try { if (fs.readFileSync(file, 'utf8') === mine) fs.unlinkSync(file); } catch (err) { tidyFailed('the lock file was not removed', err); }
        };
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        let raw;
        try { raw = fs.readFileSync(file, 'utf8'); } catch { continue; } // released meanwhile: try again
        if (!this._lockStale(raw)) throw new BackupError(409, 'busy');
        // take a stale lock over without a race: move it aside under a unique name, check that what moved is the
        // stale one judged above (not a fresh lock another process just made), then create our own
        const aside = file + '.stale-' + crypto.randomBytes(4).toString('hex');
        try { fs.renameSync(file, aside); } catch { continue; }
        let moved = null;
        try { moved = fs.readFileSync(aside, 'utf8'); } catch (err) { tidyFailed('a stale lock file was not read', err); }
        if (moved !== raw) {
          try { fs.linkSync(aside, file); } catch (err) { if (err.code !== 'EEXIST') tidyFailed('a lock file was not put back', err); }
          try { fs.unlinkSync(aside); } catch (err) { tidyFailed('a stale lock file was not removed', err); }
          throw new BackupError(409, 'busy');
        }
        try { fs.unlinkSync(aside); } catch (err) { tidyFailed('a stale lock file was not removed', err); }
      }
    }
    throw new BackupError(409, 'busy');
  }

  /** Is process `pid` saving a version or reverting right now (it holds the lock)? */
  busyIn(pid) {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, '.lock'), 'utf8')).pid === pid; } catch { return false; }
  }

  /** Wait until process `pid` no longer writes, or is gone: true. False: it still does after `limitMs`. `onWait` is called once if there is anything to wait for. */
  async waitWhileBusy(pid, { limitMs, alive, onWait = () => {}, stepMs = 200 }) {
    const end = Date.now() + limitMs;
    for (let said = false; alive(pid) && this.busyIn(pid); said = true) {
      if (!said) onWait(Boolean(this.unfinished()));
      if (Date.now() >= end) return false;
      await new Promise((r) => setTimeout(r, stepMs));
    }
    return true;
  }

  /**
   * Save the current code as a new version. kind: manual | auto | pre-revert. Returns its summary plus `same` (true:
   * the code equals the newest version, which is returned and nothing new is saved) and `pruned` (ids removed).
   */
  create({ label = '', kind = 'manual', by = null, revertOf = null } = {}) {
    const unlock = this._lock();
    try {
      const cur = this.current();
      this._cleanLeftovers(cur.leftovers);
      const r = this._create({ label, kind, by, revertOf }, cur);
      return { ...BackupStore.summary(r.m), same: r.same, pruned: r.pruned };
    } finally { unlock(); }
  }

  _create({ label, kind, by, revertOf }, cur) {
    if (!KINDS.has(kind)) throw new BackupError(400, 'bad_kind');
    const clean = cleanVersionLabel(label, this.labelChars);
    if (clean === null) throw new BackupError(400, 'label_too_long');
    if (revertOf !== null && revertOf !== undefined && !VERSION_ID_RE.test(String(revertOf))) throw new BackupError(400, 'bad_id');
    this._ensureDir();
    const prev = this.list()[0] || null;
    // the same code as the newest version: no new version, so pressing "Back up now" again never pushes older ones out
    if (kind !== 'pre-revert' && prev && prev.fingerprint === cur.fingerprint) return { m: prev, same: true, pruned: [] };
    const prevBy = new Map(prev ? prev.files.map((f) => [f.path, f.sha256]) : []);
    const id = this._newId();
    const tmp = path.join(this.dir, '.tmp-' + id);
    fs.mkdirSync(tmp);
    try {
      const files = [];
      for (const f of cur.files) {
        const dest = path.join(tmp, 'files', ...f.path.split('/'));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        let linked = false;
        if (prev && prevBy.get(f.path) === f.sha256) {
          // link only to a real file under real folders whose bytes still match (the manifest alone is not trusted)
          const src = this._versionFile(prev.id, f.path);
          if (src && src.st.size === f.size && sha(fs.readFileSync(src.abs)) === f.sha256) {
            try { fs.linkSync(src.abs, dest); linked = true; } catch (err) { if (!NO_LINK.has(err.code)) throw err; }
          }
        }
        if (!linked) {
          const buf = fs.readFileSync(f.abs);
          if (sha(buf) !== f.sha256) throw new BackupError(409, 'changed_while_saving');
          fs.writeFileSync(dest, buf, { flag: 'wx' });
        }
        files.push({ path: f.path, size: f.size, sha256: f.sha256 });
      }
      const skipped = { links: cur.skipped.links, names: cur.skipped.names, big: cur.skipped.big };
      const m = {
        format: FORMAT, id, label: clean, kind, by: by ? String(by).replace(/[^\w-]/g, '').slice(0, 20) : null, createdAt: this.now(),
        files, fingerprint: fingerprint(files), skipped, ...(revertOf ? { revertOf } : {}),
      };
      fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(m, null, 1), { flag: 'wx' });
      fs.renameSync(tmp, path.join(this.dir, id));
      const pruned = this._prune(id, ...(revertOf ? [revertOf] : []));
      return { m, same: false, pruned };
    } catch (err) {
      // (what stays is removed by a later _prune)
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { tidyFailed('an unfinished version was not removed', e); }
      throw err;
    }
  }

  /** Keep the newest `keep` versions: the oldest automatic ones go first, then the oldest of any kind. Returns removed ids. */
  _prune(...keepIds) {
    // leftovers of a save that was cut off, and of a stale lock taken over: tidied first, whatever the count
    try {
      for (const n of fs.readdirSync(this.dir)) {
        const p = path.join(this.dir, n);
        if (n.startsWith('.tmp-') && VERSION_ID_RE.test(n.slice(5))) {
          const st = lstatOrNull(p);
          if (st && st.isDirectory() && !st.isSymbolicLink() && this.now() - st.mtimeMs > this.lockStaleMs) fs.rmSync(p, { recursive: true, force: true });
        } else if (/^\.lock\.stale-[0-9a-f]{8}$/.test(n)) {
          const st = lstatOrNull(p);
          if (st && st.isFile()) fs.unlinkSync(p);
        }
      }
    } catch (err) { tidyFailed('leftovers were not removed', err); }
    const all = this.list();
    let extra = all.length - this.keep;
    if (extra <= 0) return [];
    const oldestFirst = [...all].reverse().filter((m) => !keepIds.includes(m.id));
    const order = [...oldestFirst.filter((m) => m.kind === 'auto'), ...oldestFirst.filter((m) => m.kind !== 'auto')];
    const removed = [];
    for (const m of order) {
      if (extra <= 0) break;
      const vdir = this._versionDir(m.id);
      const st = lstatOrNull(vdir);
      if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
      fs.rmSync(vdir, { recursive: true, force: true });
      removed.push(m.id);
      extra--;
    }
    return removed;
  }

  // ------------------------------------------------------------ a revert that was cut off

  /** The marker a revert writes before it changes any file and removes once done: { to, safety, at } or null. */
  unfinished() {
    const f = path.join(this.dir, MARKER);
    const st = lstatOrNull(f);
    if (!st) return null;
    if (!st.isFile() || st.isSymbolicLink() || st.size > 4096) return { to: null, safety: null, at: null };
    try {
      const m = JSON.parse(fs.readFileSync(f, 'utf8'));
      return {
        to: VERSION_ID_RE.test(m.to) ? m.to : null,
        safety: VERSION_ID_RE.test(m.safety) ? m.safety : null,
        at: Number.isFinite(m.at) ? m.at : null,
      };
    } catch { return { to: null, safety: null, at: null }; }
  }

  _writeMarker(info) {
    const f = path.join(this.dir, MARKER);
    const st = lstatOrNull(f);
    if (st) { if (st.isSymbolicLink() || !st.isFile()) throw new BackupError(409, 'unsafe_path'); fs.unlinkSync(f); }
    fs.writeFileSync(f, JSON.stringify(info), { flag: 'wx' });
  }

  _clearMarker() {
    const f = path.join(this.dir, MARKER);
    const st = lstatOrNull(f);
    if (st && st.isFile() && !st.isSymbolicLink()) { try { fs.unlinkSync(f); } catch (err) { tidyFailed('the marker of a finished revert was not removed', err); } }
  }

  // ------------------------------------------------------------ putting a version back

  /** Read and check every file of a version; throws 409 damaged if one is missing, altered or behind a link. */
  _readVersion(m) {
    const out = [];
    for (const f of m.files) {
      const src = this._versionFile(m.id, f.path);
      if (!src || src.st.size !== f.size) throw new BackupError(409, 'damaged');
      const buf = fs.readFileSync(src.abs);
      if (buf.length !== f.size || sha(buf) !== f.sha256) throw new BackupError(409, 'damaged');
      out.push({ path: f.path, sha256: f.sha256, buf });
    }
    return out;
  }

  /**
   * What a revert to `id` would change: { write: [path], added: [path] (writes that do not exist now), remove: [path],
   * tooLarge: [path] (writes onto a live file over the per-file cap; the revert refuses them), needs } (nothing is written).
   */
  plan(id, cur = this.current({ caps: false })) {
    const m = this.load(id);
    return this._plan(m, cur);
  }

  // Paths are compared without case (Windows): a path that differs only in case is a write, never a remove.
  _plan(m, cur) {
    const now = new Map(cur.files.map((f) => [lower(f.path), f]));
    const want = new Set(m.files.map((f) => lower(f.path)));
    const write = [];
    const added = [];
    const recased = [];
    for (const f of m.files) {
      const c = now.get(lower(f.path));
      if (!c) { write.push(f.path); added.push(f.path); } else if (c.sha256 !== f.sha256 || c.path !== f.path) {
        write.push(f.path);
        if (c.path !== f.path) recased.push(f.path, c.path);
      }
    }
    const remove = cur.files.filter((f) => !want.has(lower(f.path))).map((f) => f.path);
    // writes onto a live file over the per-file cap: that file is not in the safety copy, so a revert refuses them
    const tooLarge = cur.big ? write.filter((p) => cur.big.has(lower(p))) : [];
    return { write, added, remove, tooLarge, needs: needsOf([...write, ...remove], [...added, ...remove, ...recased]) };
  }

  /** The project path for `rel`, after checking that no folder on the way is a link and the file is not one. */
  _dest(rel) {
    if (!validRel(rel)) throw new BackupError(409, 'unsafe_path');
    const segs = rel.split('/');
    const dest = path.join(this.root, ...segs);
    const r = path.relative(this.root, dest);
    if (!r || r.startsWith('..') || path.isAbsolute(r)) throw new BackupError(409, 'unsafe_path');
    let p = this.root;
    for (const s of segs.slice(0, -1)) {
      p = path.join(p, s);
      const st = lstatOrNull(p);
      if (!st) break; // the rest is created
      if (st.isSymbolicLink() || !st.isDirectory()) throw new BackupError(409, 'unsafe_path');
    }
    const st = lstatOrNull(dest);
    if (st && (st.isSymbolicLink() || !st.isFile())) throw new BackupError(409, 'unsafe_path');
    return dest;
  }

  /** Give every existing folder and the file on the way to `rel` the stored casing (a case-only rename). */
  _fixCase(rel) {
    let p = this.root;
    for (const s of rel.split('/')) {
      const hit = readFolder(p).find((n) => lower(n) === lower(s));
      if (!hit) return; // the rest is created with the stored casing
      if (hit !== s) {
        const st = lstatOrNull(path.join(p, hit));
        if (!st || st.isSymbolicLink()) throw new BackupError(409, 'unsafe_path');
        fs.renameSync(path.join(p, hit), path.join(p, s));
      }
      p = path.join(p, s);
    }
  }

  _apply(files, plan) {
    const byPath = new Map(files.map((f) => [f.path, f]));
    const writes = plan.write.map((p) => ({ rel: p, dest: this._dest(p), f: byPath.get(p) }));
    const removes = plan.remove.map((p) => this._dest(p));
    let written = 0;
    let removed = 0;
    for (const { rel, dest, f } of writes) {
      this._fixCase(rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = dest + '.hub-restore-' + crypto.randomBytes(4).toString('hex');
      fs.writeFileSync(tmp, f.buf, { flag: 'wx' });
      try { fs.renameSync(tmp, dest); } catch (err) { try { fs.unlinkSync(tmp); } catch (e) { tidyFailed('a temp file of a revert was not removed', e); } throw err; }
      written++;
    }
    const dirs = new Set();
    for (const dest of removes) {
      const st = lstatOrNull(dest);
      if (st && st.isFile() && !st.isSymbolicLink()) { fs.unlinkSync(dest); removed++; }
      dirs.add(path.dirname(dest));
    }
    // folders that the removals left empty, deepest first, never a root folder itself
    const tops = new Set(ROOT_DIRS.map((d) => path.join(this.root, d)));
    for (const d of [...dirs].sort((a, b) => b.length - a.length)) {
      for (let p = d; !tops.has(p) && p.startsWith(this.root + path.sep); p = path.dirname(p)) {
        const st = lstatOrNull(p);
        if (!st || !st.isDirectory() || st.isSymbolicLink()) break;
        try { if (fs.readdirSync(p).length) break; fs.rmdirSync(p); } catch (err) { tidyFailed('an empty folder was not removed', err); break; }
      }
    }
    return { written, removed };
  }

  /**
   * Put version `id` back. The current code is saved first as its own version (kind pre-revert), unless it is
   * already the newest version, so a revert can be undone. Every file of `id` is checked before anything is written.
   * A marker in the versions folder says a revert is under way until it ends. If writing fails half-way, the saved
   * current code is put back. Returns { restored, safety, written, removed, needs, pruned }.
   */
  revert(id, { by = null } = {}) {
    const unlock = this._lock();
    try {
      const target = this.load(id);
      const files = this._readVersion(target);
      const cur = this.current({ caps: false });
      this._cleanLeftovers(cur.leftovers);
      const plan = this._plan(target, cur);
      // a live file over the per-file cap is not in the safety copy, so it must never be overwritten
      if (plan.tooLarge.length) throw new BackupError(409, 'live_too_large', { paths: plan.tooLarge.slice(0, 5) });
      for (const p of [...plan.write, ...plan.remove]) this._dest(p); // every path checked before any write
      const newest = this.list()[0];
      let safety = newest;
      let pruned = [];
      if (!newest || newest.fingerprint !== cur.fingerprint) {
        const made = this._create({ label: 'Before revert to ' + target.id, kind: 'pre-revert', by, revertOf: target.id }, cur);
        safety = made.m;
        pruned = made.pruned;
      }
      const base = { restored: BackupStore.summary(target), safety: BackupStore.summary(safety), pruned };
      if (!plan.write.length && !plan.remove.length) {
        this._clearMarker();
        return { ...base, written: 0, removed: 0, needs: [] };
      }
      this._writeMarker({ to: target.id, safety: safety.id, at: this.now() });
      try {
        const done = this._apply(files, plan);
        this._clearMarker();
        return { ...base, ...done, needs: plan.needs };
      } catch (err) {
        let rolledBack = false;
        try {
          const back = this._readVersion(safety);
          this._apply(back, this._plan(safety, this.current({ caps: false })));
          rolledBack = true;
          this._clearMarker();
        } catch (e) { console.warn(`warning: code versions: the code from before was not put back (${e.code || e.name})`); }
        throw new BackupError(500, 'revert_failed', { rolledBack, safety: safety.id, cause: String(err.code || 'error') });
      }
    } finally {
      unlock();
    }
  }
}
