// The token count's numbers: data/tokens.db (node:sqlite, a Node built-in), and reading one session history into it.
// Runs only in the worker thread (src/tokens-job.js). Design: docs/token-count.md. Numbers and names, never message text.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { UUID_RE, folderKey, projectName } from './sessions/transcript.js';
import { redact } from './sessions/redact.js';
import { makeVisible } from './prompts.js';
import { ACCOUNT_ORDER, accountLabel } from './usage.js';
import { notJson } from './warn.js';

const SCHEMA = 1; // the burn tables came later and are only added: an older version of the hub opens the same file
export const BURN_STEP_MS = 5 * 60000;
export const BURN_KEEP_MS = 2 * 3600000;
export const WAKE_REST_MS = 3600000; // a reply this long after the one before it in the same history ...
export const WAKE_TOKENS = 100_000; // ... that wrote more than this to the cache is kept (GET /api/waste)
export const WASTE_KEEP_MS = 31 * 86400000; // the 30 days that can be asked for, and the day under way
const LOOK_BACK_BYTES = 256 * 1024;
const TABLES = `
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, off INTEGER NOT NULL, size INTEGER NOT NULL, mtime INTEGER NOT NULL, tail TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS totals(id INTEGER PRIMARY KEY, day TEXT NOT NULL, sid TEXT NOT NULL, folder TEXT NOT NULL, model TEXT NOT NULL, account TEXT NOT NULL,
  input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0, cache_read INTEGER NOT NULL DEFAULT 0,
  replies INTEGER NOT NULL DEFAULT 0, UNIQUE(day, sid, folder, model, account));
CREATE TABLE IF NOT EXISTS ids(h INTEGER PRIMARY KEY, t INTEGER NOT NULL, claim INTEGER NOT NULL,
  input INTEGER NOT NULL, output INTEGER NOT NULL, cache_write INTEGER NOT NULL, cache_read INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS folders(name TEXT PRIMARY KEY, path TEXT NOT NULL, sure INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS accounts(sid TEXT NOT NULL, account TEXT NOT NULL, PRIMARY KEY(sid, account)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS records(path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS burn(t INTEGER NOT NULL, sid TEXT NOT NULL, model TEXT NOT NULL,
  input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0, cache_read INTEGER NOT NULL DEFAULT 0,
  replies INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(t, sid, model)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS burnids(h INTEGER PRIMARY KEY, t INTEGER NOT NULL, sid TEXT NOT NULL, model TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS wakes(h INTEGER PRIMARY KEY, t INTEGER NOT NULL, sid TEXT NOT NULL, folder TEXT NOT NULL, model TEXT NOT NULL, cache_write INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS wakefiles(path TEXT PRIMARY KEY, h TEXT NOT NULL, t INTEGER NOT NULL, before INTEGER) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS parents(sid TEXT PRIMARY KEY, parent TEXT NOT NULL, t INTEGER NOT NULL) WITHOUT ROWID;
`;

const ASSISTANT = Buffer.from('"type":"assistant"'); // inside a text the quotes are escaped, so this only finds the key
const TAIL_BYTES = 256;
const MODEL_CHARS = 80;
const COPY_SLACK_MS = 60000; // a history made later than this after a reply holds a copy of it
const MAX_TOKENS = 1e12;
const NL = 10;

const pad = (n) => String(n).padStart(2, '0');
/** The local day of a time, "2026-12-22"; `back` days before it. */
export function dayOf(ms, back = 0) {
  const d = new Date(ms);
  const x = back ? new Date(d.getFullYear(), d.getMonth(), d.getDate() - back) : d;
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}

/** Is it the database file itself that cannot be read (not a full disk or another program holding it)? */
export const isBroken = (err) => err?.code === 'ERR_SQLITE_ERROR' && [11, 26].includes(err.errcode & 0xff); // CORRUPT, NOTADB

const count = (v) => (Number.isFinite(v) && v > 0 && v < MAX_TOKENS ? Math.floor(v) : 0);
const hashOf = (id) => crypto.createHash('sha256').update(id).digest().readBigUInt64BE(0) >> 1n;
const sessionId = (v) => (typeof v === 'string' && UUID_RE.test(v) ? v.toLowerCase() : null);
const tailOf = (bytes) => `${bytes.length}:${crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16)}`;

/** What one history line adds, or null: `{ id, at, sid, model, cwd, use: [input, output, cacheWrite, cacheRead] }`. */
export function replyOf(line) {
  let o;
  try { o = JSON.parse(line); } catch (err) { notJson(err); return null; }
  const m = o?.type === 'assistant' ? o.message : null;
  if (!m || typeof m !== 'object' || typeof m.id !== 'string' || !m.id || m.model === '<synthetic>') return null;
  const u = m.usage;
  if (!u || typeof u !== 'object') return null;
  return {
    id: m.id,
    at: Date.parse(o.timestamp),
    sid: sessionId(o.sessionId),
    model: typeof m.model === 'string' ? m.model.slice(0, MODEL_CHARS) : '',
    cwd: typeof o.cwd === 'string' ? o.cwd.slice(0, 1000) : '',
    use: [u.input_tokens, u.output_tokens, u.cache_creation_input_tokens, u.cache_read_input_tokens].map(count),
  };
}

/** The folder a history belongs to, from its path below `projects`, and the session: an agent's is the one it ran under. */
function placeOf(rel) {
  const parts = rel.split('/');
  return { folder: parts.length > 1 ? parts[0] : '', sid: sessionId(parts.length === 2 ? parts[1].slice(0, -6) : parts[1]) };
}

export class TokenStore {
  /** Throws when the file cannot be opened; `isBroken(err)` tells a damaged one. */
  constructor(file, { chunkBytes = 4 * 1024 * 1024, maxLineBytes = 64 * 1024 * 1024 } = {}) {
    this.chunkBytes = chunkBytes;
    this.maxLineBytes = maxLineBytes;
    this.bytesRead = 0; // of histories, by this store (tests, the "only added bytes" rule)
    this.db = new DatabaseSync(file, { timeout: 5000 });
    try {
      // rollback journal, emptied after each commit: nothing beside the one file while the hub rests
      this.db.exec('PRAGMA journal_mode=TRUNCATE; PRAGMA synchronous=FULL');
      const version = this.db.prepare('PRAGMA user_version').get().user_version;
      if (version > SCHEMA) throw Object.assign(new Error('tokens.db was written by a newer version of the hub'), { code: 'NEWER' });
      this.db.exec(TABLES);
      if (version < SCHEMA) this.db.exec(`PRAGMA user_version=${SCHEMA}`);
      const q = (sql) => this.db.prepare(sql);
      this.q = {
        meta: q('SELECT v FROM meta WHERE k=?'),
        setMeta: q('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v'),
        files: q('SELECT path, off, size, mtime FROM files'),
        file: q('SELECT off, size, mtime, tail FROM files WHERE path=?'),
        setFile: q('INSERT INTO files(path,off,size,mtime,tail) VALUES(?,?,?,?,?) ON CONFLICT(path) DO UPDATE SET off=excluded.off, size=excluded.size, mtime=excluded.mtime, tail=excluded.tail'),
        dropFile: q('DELETE FROM files WHERE path=?'),
        id: q('SELECT t, claim, input, output, cache_write, cache_read FROM ids WHERE h=?'),
        addId: q('INSERT INTO ids(h,t,claim,input,output,cache_write,cache_read) VALUES(?,?,?,?,?,?,?)'),
        setId: q('UPDATE ids SET t=?, claim=?, input=?, output=?, cache_write=?, cache_read=? WHERE h=?'),
        bucket: q('SELECT id FROM totals WHERE day=? AND sid=? AND folder=? AND model=? AND account=?'),
        addBucket: q('INSERT INTO totals(day,sid,folder,model,account) VALUES(?,?,?,?,?)'),
        add: q('UPDATE totals SET input=input+?, output=output+?, cache_write=cache_write+?, cache_read=cache_read+?, replies=replies+? WHERE id=?'),
        dropEmpty: q('DELETE FROM totals WHERE id=? AND replies=0'),
        folder: q('SELECT path, sure FROM folders WHERE name=?'),
        setFolder: q('INSERT INTO folders(name,path,sure) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET path=excluded.path, sure=excluded.sure'),
        folders: q('SELECT name, path FROM folders'),
        addAccount: q('INSERT OR IGNORE INTO accounts(sid,account) VALUES(?,?)'),
        record: q('SELECT size, mtime FROM records WHERE path=?'),
        setRecord: q('INSERT INTO records(path,size,mtime) VALUES(?,?,?) ON CONFLICT(path) DO UPDATE SET size=excluded.size, mtime=excluded.mtime'),
        oldest: q('SELECT min(day) AS day FROM totals'),
        anyId: q('SELECT 1 AS n FROM ids LIMIT 1'),
        // how far all histories are read: a count by a version without the burn tables moves it and not `burnMark`
        mark: q('SELECT total(off) AS n FROM files'),
        burnId: q('SELECT t, sid, model FROM burnids WHERE h=?'),
        setBurnId: q('INSERT INTO burnids(h,t,sid,model) VALUES(?,?,?,?) ON CONFLICT(h) DO UPDATE SET t=excluded.t, sid=excluded.sid, model=excluded.model'),
        burnAdd: q(`INSERT INTO burn(t,sid,model,input,output,cache_write,cache_read,replies) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(t,sid,model) DO UPDATE SET
          input=input+excluded.input, output=output+excluded.output, cache_write=cache_write+excluded.cache_write, cache_read=cache_read+excluded.cache_read, replies=replies+excluded.replies`),
        burnDropEmpty: q('DELETE FROM burn WHERE t=? AND sid=? AND model=? AND replies<=0'),
        pruneBurn: q('DELETE FROM burn WHERE t<?'),
        pruneBurnIds: q('DELETE FROM burnids WHERE t<?'),
        wakeAdd: q('INSERT INTO wakes(h,t,sid,folder,model,cache_write) VALUES(?,?,?,?,?,?) ON CONFLICT(h) DO UPDATE SET cache_write=max(cache_write, excluded.cache_write)'),
        wakeDrop: q('DELETE FROM wakes WHERE h=?'),
        pruneWakes: q('DELETE FROM wakes WHERE t<?'),
        wakeFile: q('SELECT h, t, before FROM wakefiles WHERE path=?'),
        setWakeFile: q('INSERT INTO wakefiles(path,h,t,before) VALUES(?,?,?,?) ON CONFLICT(path) DO UPDATE SET h=excluded.h, t=excluded.t, before=excluded.before'),
        dropWakeFile: q('DELETE FROM wakefiles WHERE path=?'),
        addParent: q('INSERT INTO parents(sid,parent,t) VALUES(?,?,?) ON CONFLICT(sid) DO UPDATE SET parent=excluded.parent, t=excluded.t'),
        pruneParents: q('DELETE FROM parents WHERE t<?'),
        burnRows: q('SELECT t, sid, model, input, output, cache_write AS cacheWrite, cache_read AS cacheRead, replies FROM burn WHERE t>=?'),
        // an account known when a reply was counted stands; else the session's one account in the app records, or none
        sums: q(`WITH one AS (SELECT sid, min(account) AS account FROM accounts GROUP BY sid HAVING count(*)=1)
          SELECT CASE WHEN t.day>=? THEN 'today' WHEN t.day>=? THEN 'week' ELSE 'all' END AS span, t.folder, t.model,
            CASE WHEN t.account<>'' THEN t.account ELSE coalesce(one.account,'') END AS acc,
            sum(input) AS i, sum(output) AS o, sum(cache_write) AS w, sum(cache_read) AS r, sum(replies) AS n
          FROM totals t LEFT JOIN one ON one.sid=t.sid GROUP BY 1,2,3,4`),
      };
    } catch (err) {
      try { this.db.close(); } catch { /* already closed */ }
      throw err;
    }
    this.sureFolders = new Set();
    this.openSince = null;
    try { this.startBurn(); this.startWakes(); } catch (err) { this.close(); throw err; }
  }

  /** From when on the 5-minute steps hold every reply: 0 for a database that was empty, else the moment they began, or began again after a count that did not keep them. */
  startBurn(now = Date.now()) {
    const from = this.meta('burnFrom');
    if (from !== null && this.meta('burnMark') === this.q.mark.get().n) return;
    this.begin(now);
    if (from !== null) this.db.exec('DELETE FROM burn; DELETE FROM burnids');
    this.q.setMeta.run('burnFrom', from === null && !this.q.anyId.get() ? 0 : now);
    this.commit();
  }

  /** As startBurn, for the replies after a rest: `wakeFrom` 0 for a database that was empty. */
  startWakes(now = Date.now()) {
    const from = this.meta('wakeFrom');
    if (from !== null && this.meta('wakeMark') === this.q.mark.get().n) return;
    this.begin(now);
    if (from !== null) this.db.exec('DELETE FROM wakes; DELETE FROM wakefiles');
    this.q.setMeta.run('wakeFrom', from === null && !this.q.anyId.get() ? 0 : now);
    this.commit();
  }

  /** Who started which running session, as the board says it: `list` as sessions/index.js liveFiles(). */
  noteParents(list, now = Date.now()) {
    for (const s of list) {
      const sid = sessionId(s.sid);
      const parent = sessionId(s.parent);
      if (!sid || !parent) continue;
      this.begin();
      this.q.addParent.run(sid, parent, now);
    }
  }

  // ---------- one transaction for new ids, how far a file is read, and the totals ----------
  begin(now = Date.now()) {
    if (this.openSince === null) { this.db.exec('BEGIN IMMEDIATE'); this.openSince = now; }
  }

  commit() {
    if (this.openSince === null) return;
    this.q.pruneBurn.run(Date.now() - BURN_KEEP_MS);
    this.q.pruneBurnIds.run(Date.now() - BURN_KEEP_MS);
    this.q.setMeta.run('burnMark', this.q.mark.get().n);
    this.q.pruneWakes.run(Date.now() - WASTE_KEEP_MS);
    this.q.pruneParents.run(Date.now() - WASTE_KEEP_MS);
    this.q.setMeta.run('wakeMark', this.q.mark.get().n);
    this.db.exec('COMMIT');
    this.openSince = null;
  }

  close() {
    try { if (this.openSince !== null) this.db.exec('ROLLBACK'); } catch { /* nothing to undo */ }
    this.openSince = null;
    try { this.db.close(); } catch { /* already closed */ }
  }

  meta(k) { return this.q.meta.get(k)?.v ?? null; }
  setMeta(k, v) { this.begin(); this.q.setMeta.run(k, v); }

  /** Path below `projects` -> { off, size, mtime }. */
  known() { return new Map(this.q.files.all().map((f) => [f.path, f])); }
  forget(rel) { this.begin(); this.q.dropFile.run(rel); this.q.dropWakeFile.run(rel); }

  // ---------- replies ----------
  bucket(day, sid, folder, model, account) {
    const key = [day, sid, folder, model, account];
    return this.q.bucket.get(...key)?.id ?? this.q.addBucket.run(...key).lastInsertRowid;
  }

  /**
   * One reply, once. A repeat adds only what its figures grew by. `claim` says how well this history can call the reply
   * its own (0: surely; else how many ms after the reply the history was made): the better claim gets it, so a fork
   * read before its original gives the copied replies back.
   */
  count(r, { sid, folder, account, claim, prev = null }) {
    const h = hashOf(r.id);
    const had = this.q.id.get(h);
    // after a rest of over an hour in this history, the reply wrote a large cache anew
    const woke = (use) => {
      if (prev === null || r.at - prev <= WAKE_REST_MS || use[2] <= WAKE_TOKENS || r.at < Date.now() - WASTE_KEEP_MS) return;
      this.q.wakeAdd.run(h, r.at, sid, folder, r.model, use[2]);
    };
    const place = () => this.bucket(dayOf(r.at), sid, folder, r.model, account);
    if (!had) {
      const t = place();
      this.q.add.run(...r.use, 1, t);
      this.q.addId.run(h, t, claim, ...r.use);
      woke(r.use);
      if (r.at >= Date.now() - BURN_KEEP_MS) this.putBurn(h, Math.floor(r.at / BURN_STEP_MS) * BURN_STEP_MS, sid, r.model, r.use);
      return;
    }
    const old = [had.input, had.output, had.cache_write, had.cache_read];
    const use = old.map((v, i) => Math.max(v, r.use[i]));
    if (claim < had.claim) {
      this.q.add.run(...old.map((v) => -v), -1, had.t);
      const t = place();
      this.q.add.run(...use, 1, t);
      this.q.dropEmpty.run(had.t);
      this.q.setId.run(t, claim, ...use, h);
      this.q.wakeDrop.run(h); // it was the copy's
      woke(use);
      const b = this.q.burnId.get(h);
      if (b) { // the copy gives it back in the steps too
        this.q.burnAdd.run(b.t, b.sid, b.model, ...old.map((v) => -v), -1);
        this.q.burnDropEmpty.run(b.t, b.sid, b.model);
        this.putBurn(h, b.t, sid, r.model, use);
      }
    } else if (use.some((v, i) => v !== old[i])) {
      this.q.add.run(...use.map((v, i) => v - old[i]), 0, had.t);
      this.q.setId.run(had.t, had.claim, ...use, h);
      if (claim === had.claim) woke(use);
      const b = this.q.burnId.get(h);
      if (b) this.q.burnAdd.run(b.t, b.sid, b.model, ...use.map((v, i) => v - old[i]), 0);
    }
  }

  /** A reply's figures into its 5-minute step, remembered so a later copy or repeat finds them. */
  putBurn(h, t, sid, model, use) {
    this.q.burnAdd.run(t, sid, model, ...use, 1);
    this.q.setBurnId.run(h, t, sid, model);
  }

  /** Where a project folder's sessions run, from a reply's working folder: `projects` only has a shortened name. */
  learnFolder(name, cwd) {
    if (!name || !cwd || this.sureFolders.has(name)) return;
    const lib = /^[a-z]:[\\/]/i.test(cwd) ? path.win32 : path.posix;
    let home = null;
    for (let dir = cwd, i = 0; i < 40; i++) {
      if (folderKey(dir) === name.toLowerCase()) { home = dir; break; }
      const up = lib.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
    const was = this.q.folder.get(name);
    if (home || was?.sure) this.sureFolders.add(name);
    if (was?.sure || (was && !home)) return;
    this.q.setFolder.run(name, home || cwd, home ? 1 : 0);
  }

  /**
   * Counts what a history gained. `rel`: its path below `projects`, with "/". `live` (optional): { account, since }, the
   * account whose app runs this session and since when. `pause` is awaited between two pieces and may commit.
   */
  async countFile(file, rel, { live = null, pause = async () => {} } = {}) {
    const fd = fs.openSync(file, 'r');
    try {
      const st = fs.fstatSync(fd);
      const mtime = Math.floor(st.mtimeMs);
      const row = this.q.file.get(rel);
      if (row && row.size === st.size && row.mtime === mtime) return;
      const place = placeOf(rel);
      const born = st.birthtimeMs;
      let pos = row && st.size >= row.off && this.sameTail(fd, row) ? row.off : 0;
      let tail = pos ? row.tail : '';
      // the last two replies of the part already counted (read back once where an older hub counted it)
      let seq = !pos ? null : this.q.wakeFile.get(rel) || this.lookBack(fd, pos);
      // until the end is reached the size stays "not known": a run cut off here must not take the rest for read
      const save = (done) => {
        this.begin();
        this.q.setFile.run(rel, pos, done ? st.size : -1, done ? mtime : -1, tail);
        if (seq) this.q.setWakeFile.run(rel, seq.h, seq.t, seq.before);
        else this.q.dropWakeFile.run(rel);
      };
      let buf = Buffer.allocUnsafe(Math.min(this.chunkBytes, Math.max(64 * 1024, st.size - pos + 1)));
      let held = 0; // bytes at the start of `buf`: a line that is not complete yet
      let skipping = null; // inside a line longer than any reply can be: where that line starts
      for (;;) {
        const n = fs.readSync(fd, buf, held, buf.length - held, pos + held);
        if (!n) break;
        this.bytesRead += n;
        const have = held + n;
        let from = 0;
        if (skipping !== null) {
          from = buf.subarray(0, have).indexOf(NL) + 1;
          if (!from) { pos += have; held = 0; await pause(n); continue; }
          skipping = null;
        }
        const end = buf.subarray(0, have).lastIndexOf(NL) + 1;
        if (!end) {
          held = have;
          if (have === buf.length) {
            if (buf.length >= this.maxLineBytes) { skipping = pos; pos += have; held = 0; } else {
              const bigger = Buffer.allocUnsafe(Math.min(buf.length * 2, this.maxLineBytes));
              buf.copy(bigger, 0, 0, have);
              buf = bigger;
            }
          }
          await pause(n);
          continue;
        }
        this.begin();
        seq = this.scan(buf.subarray(from, end), { ...place, born, mtime, live, seq });
        tail = tailOf(buf.subarray(Math.max(0, end - TAIL_BYTES), end));
        pos += end;
        buf.copy(buf, 0, end, have);
        held = have - end;
        save(false);
        await pause(n);
      }
      if (skipping !== null) pos = skipping;
      save(true); // also with nothing complete in it: not opened again until it changes
    } finally {
      fs.closeSync(fd);
    }
  }

  sameTail(fd, row) {
    const n = parseInt(row.tail, 10) || 0;
    if (!n) return row.off === 0;
    const b = Buffer.alloc(n);
    return fs.readSync(fd, b, 0, n, row.off - n) === n && tailOf(b) === row.tail;
  }

  /** `{ h, t, before }` of the replies just before byte `end`, from the last piece of the history, or null. */
  lookBack(fd, end) {
    const buf = Buffer.alloc(Math.min(end, LOOK_BACK_BYTES));
    const n = fs.readSync(fd, buf, 0, buf.length, end - buf.length);
    let seq = null;
    const bytes = buf.subarray(0, n);
    for (let at = bytes.indexOf(ASSISTANT); at !== -1;) {
      const start = bytes.lastIndexOf(NL, at) + 1;
      let stop = bytes.indexOf(NL, at);
      if (stop === -1) stop = bytes.length;
      const r = replyOf(bytes.toString('utf8', start, stop));
      if (r && Number.isFinite(r.at)) seq = nextSeq(seq, String(hashOf(r.id)), r.at);
      at = bytes.indexOf(ASSISTANT, stop);
    }
    return seq;
  }

  /** Complete lines: only those that can hold a reply are parsed. Returns the last two replies seen. */
  scan(bytes, { folder, sid: own, born, mtime, live, seq = null }) {
    for (let at = bytes.indexOf(ASSISTANT); at !== -1;) {
      const start = bytes.lastIndexOf(NL, at) + 1;
      const end = bytes.indexOf(NL, at);
      const r = replyOf(bytes.toString('utf8', start, end));
      if (r) {
        let prev = null; // when the reply before this one was, in this history
        if (Number.isFinite(r.at)) {
          seq = nextSeq(seq, String(hashOf(r.id)), r.at);
          prev = seq.before;
        } else r.at = mtime;
        // a fork keeps the first session's id on most copied lines; where it does not, it was made after the reply
        const copied = r.sid && r.sid !== own;
        const late = born - r.at > COPY_SLACK_MS ? Math.floor(born - r.at) : 0;
        this.learnFolder(folder, r.cwd);
        this.count(r, {
          sid: r.sid || own || '',
          folder,
          account: live && !copied && r.at >= live.since ? live.account : '',
          claim: copied ? 0 : late,
          prev,
        });
      }
      at = bytes.indexOf(ASSISTANT, end);
    }
    return seq;
  }

  // ---------- accounts ----------
  /** The session one app record names. Only `cliSessionId` is taken from it; the record is never parsed or kept. */
  readRecord(file, key, st, account) {
    const mtime = Math.floor(st.mtimeMs);
    const row = this.q.record.get(key);
    if (row && row.size === st.size && row.mtime === mtime) return false;
    const m = /"cliSessionId"\s*:\s*"([0-9a-fA-F-]{36})"/.exec(fs.readFileSync(file, 'latin1')); // the record's own comes first
    this.begin();
    const sid = sessionId(m?.[1]);
    if (sid) this.q.addAccount.run(sid, account);
    this.q.setRecord.run(key, st.size, mtime);
    return true;
  }

  // ---------- what the page gets ----------
  summary(now = Date.now()) {
    const today = dayOf(now);
    const folders = projectNames(this.q.folders.all());
    const spans = { today: ['today', 'week', 'all'], week: ['week', 'all'], all: ['all'] };
    const ranges = Object.fromEntries(['today', 'week', 'all'].map((k) => [k, { total: sumRow(), accounts: new Map(), projects: new Map(), models: new Map() }]));
    for (const s of this.q.sums.all(today, dayOf(now, 6))) {
      const project = folders(s.folder);
      for (const k of spans[s.span]) {
        const R = ranges[k];
        addTo(R.total, s);
        addTo(rowOf(R.accounts, s.acc || 'unknown', () => ({ id: s.acc || 'unknown', label: s.acc ? accountLabel(s.acc) : 'Unknown account' })), s);
        addTo(rowOf(R.projects, project.key, () => ({ id: shortId(project.key), label: project.label, ...(project.folder ? { folder: project.folder } : {}) })), s);
        addTo(rowOf(R.models, s.model, () => ({ id: shortId(s.model), label: shown(s.model) || 'Unknown model' })), s);
      }
    }
    const rank = (id) => (ACCOUNT_ORDER.includes(id) ? ACCOUNT_ORDER.indexOf(id) : id === 'unknown' ? 200 : 100);
    for (const R of Object.values(ranges)) {
      R.accounts = [...R.accounts.values()].sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
      for (const k of ['projects', 'models']) R[k] = [...R[k].values()].sort((a, b) => b.output - a.output);
    }
    const since = this.meta('completeSince');
    const oldest = this.q.oldest.get().day;
    const first = this.meta('firstDone') === null;
    return {
      today,
      completeSince: first || since === null ? null : oldest && oldest > dayOf(since) ? oldest : dayOf(since),
      countedAt: this.meta('countedAt'),
      restarted: this.meta('restarted'),
      first,
      ranges,
      burn: { from: this.meta('burnFrom') ?? now, rows: this.q.burnRows.all(now - BURN_KEEP_MS).map((r) => ({ ...r, model: shown(r.model) })) },
    };
  }
}

/** A further line of the same reply keeps what came before it. */
const nextSeq = (seq, h, t) => (seq?.h === h ? seq : { h, t, before: seq ? seq.t : null });

const sumRow = () => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, replies: 0 });
function addTo(row, s) {
  row.input += s.i;
  row.output += s.o;
  row.cacheWrite += s.w;
  row.cacheRead += s.r;
  row.replies += s.n;
}
function rowOf(map, key, make) {
  if (!map.has(key)) map.set(key, { ...make(), ...sumRow() });
  return map.get(key);
}
/** The ranges with nothing in them, before the first figures. */
export const noRanges = () => Object.fromEntries(['today', 'week', 'all'].map((k) => [k, { total: sumRow(), accounts: [], projects: [], models: [] }]));

export const shortId = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);
export const shown = (s) => makeVisible(redact(s)).slice(0, 200);

/** The folder a worktree was made from: Claude Code puts them in `<folder>/.claude/worktrees/<name>`. */
export function mainFolder(dir) {
  const m = /^(.+?)[\\/]\.claude[\\/]worktrees[\\/]/i.exec(dir);
  return m ? m[1] : dir;
}

/** Folder name under `projects` -> { key, label, folder }: one key per main folder, and two folders of one name told apart. */
export function projectNames(list) {
  const paths = new Map(list.map((f) => [f.name.toLowerCase(), mainFolder(f.path)]));
  const find = (name) => {
    const n = name.toLowerCase();
    const cut = n.indexOf('--claude-worktrees-'); // a worktree whose replies named no folder
    const dir = paths.get(n) ?? (cut > 0 ? paths.get(n.slice(0, cut)) : undefined);
    if (dir === undefined) return { key: cut > 0 ? n.slice(0, cut) : n, name: (cut > 0 ? name.slice(0, cut) : name) || 'Unknown project', dir: '' };
    return { key: folderKey(dir), name: projectName(dir, name), dir };
  };
  const keys = new Map(); // shown name -> the folders that have it
  for (const f of list) {
    const p = find(f.name);
    const same = p.name.toLowerCase();
    keys.set(same, (keys.get(same) || new Set()).add(p.key));
  }
  const made = new Map();
  return (name) => {
    let out = made.get(name);
    if (!out) {
      const p = find(name);
      const twice = p.dir && keys.get(p.name.toLowerCase())?.size > 1;
      const up = twice ? (/^[a-z]:/i.test(p.dir) ? path.win32 : path.posix).dirname(p.dir) : '';
      out = { key: p.key, label: shown(p.name) + (up ? ` (${shown(up)})` : ''), folder: shown(p.dir) };
      made.set(name, out);
    }
    return out;
  };
}
