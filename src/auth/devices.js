// Saved devices: token hash, role, expiry, screen lock. Only SHA-256 hashes of tokens are stored.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWrite } from './secretstore.js';
import { codeOf, warnOnce } from '../warn.js';

export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // 32 bytes base64url
export const DEVICE_ID_RE = /^[A-Za-z0-9_-]{16}$/;
export const ROLES = new Set(['view', 'answer', 'control']); // each may do what the ones before it may
const LEVELS = [...ROLES];
export const LOCK_MINUTES_MAX = 240;
// The name of the hub's own window. It signs itself in (desktop/hub_side.py), so a screen lock on it would open itself.
export const DESKTOP_NAME = 'Desktop app';

/** A role as it counts: anything that is not one of the three is `view`. */
export const roleOf = (v) => (ROLES.has(v) ? v : 'view');

/** May a device with `role` use something that needs `need`? Nobody may use what needs a role that does not exist. */
export function roleAllows(role, need) {
  return ROLES.has(need) && LEVELS.indexOf(roleOf(role)) >= LEVELS.indexOf(need);
}

const IN_USE_MS = 5 * 60 * 1000; // a sign-in seen this lately was still in use when another took its place

export const isLockMinutes = (v) => Number.isInteger(v) && v >= 1 && v <= LOCK_MINUTES_MAX;

/** What a saved record says about role and lock, made safe: missing means "from before", anything odd the stricter way. */
function settle(d, now) {
  d.role = roleOf(d.role);
  // The mark is set at sign-in and never by a rename, so a name taken later changes nothing. Records from before it: by their name.
  if (typeof d.desktop !== 'boolean') d.desktop = d.name === DESKTOP_NAME && d.lockMinutes === undefined && d.lockedAt === undefined;
  if (d.lockMinutes === undefined) d.lockMinutes = null;
  else if (d.lockMinutes !== null && !isLockMinutes(d.lockMinutes)) d.lockMinutes = 1;
  if (d.lockedAt === undefined) d.lockedAt = null;
  else if (d.lockedAt !== null && !(Number.isSafeInteger(d.lockedAt) && d.lockedAt > 0)) d.lockedAt = now;
  if (!Number.isSafeInteger(d.activeAt)) d.activeAt = 0;
  if (d.desktop) d.lockMinutes = d.lockedAt = null;
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function isLoopback(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

export class DeviceStore {
  constructor(file, opts, { now = () => Date.now(), warn = (m) => console.warn(m) } = {}) {
    this.file = file;
    this.opts = opts; // config.devices
    this.now = now;
    this.devices = new Map(); // id -> record
    this.byHash = new Map(); // tokenHash -> id
    this.everCreated = false;
    this.totpLastStep = -1;
    this.unsaved = new Set(); // ids whose address or browser changed since the last write
    this.expired = new Set(); // token hashes that ran out by themselves since the start (newest 50)
    this._load(warn);
  }

  _load(warn) {
    let raw;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    try {
      const data = JSON.parse(raw);
      this.everCreated = Boolean(data.everCreated);
      this.totpLastStep = Number.isInteger(data.totpLastStep) ? data.totpLastStep : -1;
      for (const d of Array.isArray(data.devices) ? data.devices : []) {
        if (!d || !DEVICE_ID_RE.test(d.id) || !/^[0-9a-f]{64}$/.test(d.tokenHash)) continue;
        settle(d, this.now());
        this.devices.set(d.id, d);
        this.byHash.set(d.tokenHash, d.id);
      }
    } catch {
      // The next save writes this file again: keep the damaged one next to it.
      let kept = '';
      try {
        const aside = `${this.file}.damaged-${this.now()}`;
        fs.renameSync(this.file, aside);
        kept = `; the damaged file is kept as ${path.basename(aside)}`;
      } catch (e) { kept = `; the damaged file could not be renamed (${codeOf(e)}), the next save replaces it`; }
      warn(`warning: devices file unreadable; starting with no saved devices${kept}`);
    }
  }

  save() {
    const data = {
      version: 1,
      everCreated: this.everCreated,
      totpLastStep: this.totpLastStep,
      devices: [...this.devices.values()],
    };
    atomicWrite(this.file, JSON.stringify(data, null, 2));
    this.unsaved.clear();
  }

  /** For bookkeeping only (last seen, an expired device dropped): never fails the request. */
  _saveQuietly() {
    try { this.save(); } catch (err) { warnOnce('the devices were not saved', err); }
  }

  setTotpLastStep(step) {
    this.totpLastStep = step;
    this.save();
  }

  expiresAt(d) {
    const idle = d.remember ? this.opts.idleMs : this.opts.shortIdleMs;
    return Math.min(d.lastSeenAt + idle, d.createdAt + this.opts.absoluteMs);
  }

  /**
   * Create a device after a valid code. Returns { device, token, dropped } (dropped: the device signed out to make room, or null).
   * `desktop`: the sign-in came from the hub's own window. It counts on this PC only, and no name ever sets it.
   */
  create({ name, ip, userAgent, remember, loopback, desktop = false }) {
    const now = this.now();
    // Make room: drop expired devices, then refuse if still full.
    this.purgeExpired();
    let dropped = null;
    if (this.devices.size >= this.opts.maxDevices) {
      // remove the least recently seen device to stay bounded
      dropped = [...this.devices.values()].sort((a, b) => a.lastSeenAt - b.lastSeenAt)[0] || null;
      if (dropped) this._remove(dropped.id);
    }
    const token = crypto.randomBytes(32).toString('base64url');
    let id;
    do { id = crypto.randomBytes(12).toString('base64url'); } while (this.devices.has(id));
    const first = !this.everCreated;
    const d = {
      id,
      name,
      role: loopback || first ? 'control' : 'view',
      pending: !loopback,
      tokenHash: hashToken(token),
      createdAt: now,
      lastSeenAt: now,
      lastWrittenAt: now,
      lastIp: ip,
      userAgent,
      remember: Boolean(remember),
      desktop: desktop === true && Boolean(loopback),
      lockMinutes: null, // screen lock: minutes without use, null = off
      activeAt: now, // last use the page reported, the sign-in or the last unlock
      lockedAt: null, // set while the screen is locked, kept across restarts
    };
    this.everCreated = true;
    this.devices.set(id, d);
    this.byHash.set(d.tokenHash, id);
    this.save();
    return { device: d, token, dropped };
  }

  /** The hub's own window's device: the one used last, or null. Signed out (here or by another device) it is gone. */
  desktopDevice() {
    this.purgeExpired();
    return [...this.devices.values()].filter((d) => d.desktop && !d.pending).sort((a, b) => b.lastSeenAt - a.lastSeenAt)[0] || null;
  }

  /**
   * A valid code from the hub's own window, which keeps its token in memory only: the same device goes on with a new
   * token (the old one is refused from now on). Its id, name and role stay, so replies meant for later stay too.
   * `replaced`: 'in use' when the sign-in it takes the place of was used in the last 5 minutes, else 'idle'.
   */
  renew(id, { ip, userAgent, remember }) {
    const d = this.devices.get(id);
    const now = this.now();
    const token = crypto.randomBytes(32).toString('base64url');
    const replaced = now - d.lastSeenAt < IN_USE_MS ? 'in use' : 'idle';
    this.byHash.delete(d.tokenHash);
    Object.assign(d, { tokenHash: hashToken(token), createdAt: now, lastSeenAt: now, lastWrittenAt: now, activeAt: now, lastIp: ip, userAgent, remember: Boolean(remember) });
    this.byHash.set(d.tokenHash, id);
    this.save();
    return { device: d, token, dropped: null, replaced };
  }

  /** Look up a device by cookie token; enforces expiry and refreshes last-seen (a page's `background` read is nobody's activity: only its address and browser are kept). */
  authenticate(token, { ip, userAgent, background = false } = {}) {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
    const id = this.byHash.get(hashToken(token));
    if (!id) return null;
    const d = this.devices.get(id);
    if (!d) return null;
    const now = this.now();
    if (now >= this.expiresAt(d)) {
      this._expire(d);
      this._saveQuietly();
      return null;
    }
    // where it came from is kept for a background read too: a copied cookie must show on the Devices page
    if ((ip && d.lastIp !== ip) || (userAgent !== undefined && d.userAgent !== userAgent)) this.unsaved.add(d.id);
    if (ip) d.lastIp = ip;
    if (userAgent !== undefined) d.userAgent = userAgent;
    if (!background) d.lastSeenAt = now;
    if ((!background || this.unsaved.has(d.id)) && now - (d.lastWrittenAt || 0) >= this.opts.lastSeenWriteMs) {
      d.lastWrittenAt = now;
      this._saveQuietly();
    }
    return d;
  }

  _expire(d) {
    this.expired.add(d.tokenHash);
    if (this.expired.size > 50) this.expired.delete(this.expired.values().next().value);
    return this._remove(d.id);
  }

  /** Did this token's sign-in run out by itself (not: logged out here, or by another device)? */
  ranOut(token) {
    return typeof token === 'string' && TOKEN_RE.test(token) && this.expired.has(hashToken(token));
  }

  get(id) {
    return this.devices.get(id) || null;
  }

  _remove(id) {
    const d = this.devices.get(id);
    if (!d) return false;
    this.devices.delete(id);
    this.byHash.delete(d.tokenHash);
    return true;
  }

  purgeExpired() {
    const now = this.now();
    let changed = false;
    for (const d of [...this.devices.values()]) {
      if (now >= this.expiresAt(d)) changed = this._expire(d) || changed;
    }
    if (changed) this._saveQuietly();
  }

  publicView(d, currentId) {
    return {
      id: d.id,
      name: d.name,
      role: d.role,
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
      lastIp: d.lastIp,
      userAgent: d.userAgent,
      expiresAt: this.expiresAt(d),
      current: d.id === currentId,
      pending: Boolean(d.pending),
      desktop: d.desktop,
      lockMinutes: d.lockMinutes,
      locked: this.screenLocked(d),
    };
  }

  list(currentId) {
    this.purgeExpired();
    return [...this.devices.values()].sort((a, b) => b.lastSeenAt - a.lastSeenAt).map((d) => this.publicView(d, currentId));
  }

  pending() {
    return [...this.devices.values()].filter((d) => d.pending);
  }

  activeControlCount() {
    return [...this.devices.values()].filter((d) => d.role === 'control' && !d.pending).length;
  }

  rename(id, name) {
    const d = this.devices.get(id);
    if (!d) return null;
    d.name = name;
    this.save();
    return d;
  }

  setRole(id, role) {
    const d = this.devices.get(id);
    if (!d) return null;
    d.role = roleOf(role);
    this.save();
    return d;
  }

  // ---- screen lock (docs/features-build.md G35)

  /** Is this device's screen locked: by its own tap, or because its minutes without use are over? */
  screenLocked(d) {
    if (d.desktop) return false;
    if (d.lockedAt !== null) return true;
    if (d.lockMinutes === null) return false;
    const now = this.now();
    if (d.activeAt > now) d.activeAt = now; // the clock was put back
    return now - d.activeAt >= d.lockMinutes * 60000;
  }

  /** Written down at once, so a restart does not open it. A disk error leaves it locked in memory. */
  lockScreen(d) {
    d.lockedAt = this.now();
    this._saveQuietly();
  }

  unlockScreen(d) {
    d.lockedAt = null;
    d.activeAt = this.now();
    this._saveQuietly(); // on a disk error a restart finds it locked: the safe side
  }

  active(d) {
    d.activeAt = this.now();
    this.unsaved.add(d.id);
  }

  /** `own`: set on the device itself, which is a use of it. A lock switched on starts counting now. */
  setLockMinutes(d, minutes, own) {
    if (own || d.lockMinutes === null) d.activeAt = this.now();
    d.lockMinutes = minutes;
    this.save();
  }

  approve(id) {
    const d = this.devices.get(id);
    if (!d || !d.pending) return null;
    d.pending = false;
    d.activeAt = this.now();
    this.save();
    return d;
  }

  revoke(id) {
    const ok = this._remove(id);
    if (ok) this.save();
    return ok;
  }

  revokeOthers(keepId) {
    let n = 0;
    this.expired.clear(); // signed out on purpose now: no window may sign itself in again
    for (const id of [...this.devices.keys()]) if (id !== keepId && this._remove(id)) n++;
    this.save();
    return n;
  }

  revokeAll() {
    const n = this.devices.size;
    this.devices.clear();
    this.byHash.clear();
    this.expired.clear();
    this.save();
    return n;
  }
}
