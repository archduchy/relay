// Append-only, hash-chained security log (JSON lines). The chain alone cannot tell that entries were cut off its end or
// that another valid log was put in its place, so a small file next to it (<log>.end.json) keeps how many entries
// there are and the last one's hash. Whoever can write both files can still forge the log.
// Node built-ins only: restore.js loads this file when the rest of the code may be broken.
import fs from 'node:fs';
import crypto from 'node:crypto';

export const GENESIS = '0'.repeat(64);

export const EVENTS = new Set([
  'start', 'stop', 'login_ok', 'login_fail', 'lockout',
  'device_pending', 'device_approved', 'device_renamed', 'device_role', 'device_revoked',
  'revoke_others', 'lock', 'logout', 'reply_queued', 'reply_waiting', 'reply_due', 'reply_expired', 'ask_queued', 'new_session_queued', 'op_result', 'outbox_cancelled', 'marks_changed', 'stuck_changed',
  'backup_made', 'backup_fail', 'revert_done', 'revert_fail', 'log_end_kept',
]);
// written once, when a log from before the end file is taken over: with this entry in the log, a missing end file is no old install
const ADOPTED = 'log_end_kept';

export function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}

export function lineHash(prev, body) {
  return crypto.createHash('sha256').update(prev + canonical(body)).digest('hex');
}

/** Cut every string in `detail` to `max` characters and drop anything exotic. */
function cleanDetail(detail, max, depth = 0) {
  if (detail === undefined || detail === null) return null;
  if (typeof detail === 'string') return detail.length > max ? detail.slice(0, max) : detail;
  if (typeof detail === 'number' || typeof detail === 'boolean') return Number.isFinite(detail) || typeof detail === 'boolean' ? detail : null;
  if (depth > 2) return null;
  if (Array.isArray(detail)) return detail.slice(0, 20).map((d) => cleanDetail(d, max, depth + 1));
  if (typeof detail === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(detail).slice(0, 20)) out[String(k).slice(0, 40)] = cleanDetail(v, max, depth + 1);
    return out;
  }
  return null;
}

export class AuditLog {
  constructor(file, { maxDetailChars = 200, now = () => Date.now() } = {}) {
    this.file = file;
    this.maxDetailChars = maxDetailChars;
    this.now = now;
    this.closed = false;
    this.checked = null; // the last chain check: { size, ok, sha (of those bytes), last (hash of the last entry) }
    this.endFile = file + '.end.json';
    const lines = this._readLines();
    this.lastHash = this._readLastHash(lines);
    this.count = lines.length; // entries in the file, as last written here
    this._readEnd(lines);
    this.cutLine = this._endsMidLine();
  }

  /**
   * Compare the log with the end file. Entries beyond the recorded end are fine (a stop between the two writes; the
   * chain check covers them), fewer or others are not: `endOk` false, and the end file is then left as it is, so a
   * restart or a new entry cannot hide it. No end file: an install from before it (taken over at the next entry), a new
   * log, or a deleted one: found when the log holds a takeover entry; otherwise it is taken over, and that entry shows it.
   */
  _readEnd(lines) {
    let end = null;
    this.adopt = false;
    try {
      end = JSON.parse(fs.readFileSync(this.endFile, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') {
        this.endOk = !lines.some((l) => { try { return JSON.parse(l).event === ADOPTED; } catch { return false; } });
        this.adopt = this.endOk && lines.length > 0;
        return;
      }
    }
    // (unreadable or not the expected shape: not confirmed)
    this.endOk = Boolean(end) && Number.isInteger(end.count) && end.count >= 0 && AuditLog._endsAt(lines, end.count, end.last);
  }

  /** Does the log hold at least `count` entries, the last of these with the hash `last`? */
  static _endsAt(lines, count, last) {
    if (count === 0) return true;
    if (lines.length < count) return false;
    try { return JSON.parse(lines[count - 1]).hash === last; } catch { return false; }
  }

  _writeEnd() {
    if (!this.endOk) return;
    const tmp = `${this.endFile}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, count: this.count, last: this.lastHash }), { flag: 'wx', mode: 0o600, flush: true });
      fs.renameSync(tmp, this.endFile);
    } catch (err) {
      console.warn(`warning: the security log's end file was not written (${err.code || err.name})`);
      try { fs.unlinkSync(tmp); } catch (e) { if (e.code !== 'ENOENT') console.warn(`warning: a temp file of the security log was not removed (${e.code || e.name})`); }
    }
  }

  _readBytes() {
    try {
      return fs.readFileSync(this.file);
    } catch (err) {
      if (err.code === 'ENOENT') return Buffer.alloc(0);
      throw err;
    }
  }

  _readLines(buf = this._readBytes()) {
    return buf.toString('utf8').split('\n').filter((l) => l.length > 0);
  }

  /** True when a write was cut off (power loss, full disk): the next entry must start on its own line, not in the rest of that one. */
  _endsMidLine() {
    let fd;
    try {
      fd = fs.openSync(this.file, 'r');
      const { size } = fs.fstatSync(fd);
      if (!size) return false;
      const b = Buffer.alloc(1);
      fs.readSync(fd, b, 0, 1, size - 1);
      return b[0] !== 10;
    } catch {
      return false;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  _readLastHash(lines) {
    if (!lines.length) return GENESIS;
    try {
      const h = JSON.parse(lines[lines.length - 1]).hash;
      return typeof h === 'string' && /^[0-9a-f]{64}$/.test(h) ? h : GENESIS;
    } catch {
      return GENESIS; // a broken last line; chainOk will report it
    }
  }

  /** The hub has stopped: another hub may write this file now, and a line from here would break its chain for good. */
  close() {
    this.closed = true;
  }

  append(event, { deviceId = null, ip = null, detail = null } = {}) {
    if (this.closed) return null;
    if (this.adopt) {
      this.adopt = false;
      try { this.append(ADOPTED, { detail: { entries: this.count } }); } catch (err) { this.adopt = true; throw err; }
    }
    const body = {
      at: this.now(),
      event: String(event),
      deviceId: deviceId ? String(deviceId).slice(0, 64) : null,
      ip: ip ? String(ip).slice(0, 64) : null,
      detail: cleanDetail(detail, this.maxDetailChars),
    };
    const prev = this.lastHash;
    const hash = lineHash(prev, body);
    let synced = false;
    try {
      const fd = fs.openSync(this.file, 'a', 0o600);
      try {
        fs.writeFileSync(fd, (this.cutLine ? '\n' : '') + JSON.stringify({ ...body, prev, hash }) + '\n');
        // on the disk before the end file says so: after a power cut the end may be behind the log, never ahead of it
        try { fs.fsyncSync(fd); synced = true; } catch (err) { console.warn(`warning: a security log entry was not flushed to the disk (${err.code || err.name})`); }
      } finally { fs.closeSync(fd); }
      this.cutLine = false;
    } catch (err) {
      this.cutLine = this._endsMidLine();
      throw err;
    }
    this.lastHash = hash;
    this.count++;
    if (synced) this._writeEnd();
    return hash;
  }

  /** Verify the chain: all of it, or the lines after an entry whose hash is `prev`. */
  verify(lines = this._readLines(), prev = GENESIS) {
    for (const line of lines) {
      let e;
      try { e = JSON.parse(line); } catch { return false; }
      if (!e || typeof e !== 'object' || e.prev !== prev) return false;
      const body = { at: e.at, event: e.event, deviceId: e.deviceId, ip: e.ip, detail: e.detail };
      const extra = Object.keys(e).filter((k) => !['at', 'event', 'deviceId', 'ip', 'detail', 'prev', 'hash'].includes(k));
      if (extra.length) return false;
      if (lineHash(prev, body) !== e.hash) return false;
      prev = e.hash;
    }
    return true;
  }

  /** How many entries of each of `events` were written in [from, to). */
  countBetween(events, from, to) {
    const out = Object.fromEntries(events.map((e) => [e, 0]));
    for (const line of this._readLines()) {
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (e && e.at >= from && e.at < to && Object.hasOwn(out, e.event)) out[e.event]++;
    }
    return out;
  }

  /** The details of every entry of `event`, oldest first. */
  detailsOf(event) {
    const out = [];
    for (const line of this._readLines()) {
      if (!line.includes(event)) continue;
      let e = null;
      try { e = JSON.parse(line); } catch (err) { if (!(err instanceof SyntaxError)) throw err; } // `read` and `verify` report a broken line
      if (e && e.event === event) out.push(e.detail);
    }
    return out;
  }

  /** Newest first. */
  read(limit = 200) {
    const buf = this._readBytes();
    const lines = this._readLines(buf);
    const out = [];
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
      try {
        const e = JSON.parse(lines[i]);
        out.push({ at: e.at, event: e.event, deviceId: e.deviceId ?? null, ip: e.ip ?? null, detail: e.detail ?? null });
      } catch {
        out.push({ at: null, event: 'unreadable_line', deviceId: null, ip: null, detail: null });
      }
    }
    // whole: the entries follow on from each other, and the log still ends where it was last written
    const ends = this.endOk && (this.count === 0 || this.lastHash === GENESIS || AuditLog._endsAt(lines, this.count, this.lastHash));
    return { chainOk: this._chainOk(buf, lines) && ends, entries: out };
  }

  /**
   * Is the chain whole? The same bytes (by one hash over them all, never by size or file time, which an editor can put
   * back) keep their answer. When entries were only added, only the new lines are checked; anything else in full.
   */
  _chainOk(buf, lines) {
    const c = this.checked;
    const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
    const sha = sha256(buf);
    if (c && c.size === buf.length && c.sha === sha) return c.ok;
    const added = c && c.ok && c.size > 0 && buf.length > c.size && buf[c.size - 1] === 10 && sha256(buf.subarray(0, c.size)) === c.sha;
    const ok = added ? this.verify(this._readLines(buf.subarray(c.size)), c.last) : this.verify(lines);
    let last = GENESIS;
    if (ok && lines.length) last = JSON.parse(lines[lines.length - 1]).hash;
    this.checked = { size: buf.length, ok, sha, last };
    return ok;
  }
}
