// Sign-in throttling: per remote address and global. In memory only, no timers.

export class LoginThrottle {
  constructor(opts) {
    this.perIp = opts.perIp;
    this.global = opts.global;
    this.maxTracked = opts.maxTrackedIps ?? 10000;
    this.ips = new Map(); // ip -> { failures: number[], lockedUntil, strikes, lastLockAt }
    this.globalFailures = [];
    this.globalLockedUntil = 0;
  }

  _entry(ip, now) {
    let e = this.ips.get(ip);
    if (!e) {
      if (this.ips.size >= this.maxTracked) this._prune(now, true);
      e = { failures: [], lockedUntil: 0, strikes: 0, lastLockAt: 0 };
      this.ips.set(ip, e);
    }
    if (e.strikes && now - e.lastLockAt > this.perIp.strikeResetMs) e.strikes = 0;
    return e;
  }

  _prune(now, force = false) {
    for (const [ip, e] of this.ips) {
      e.failures = e.failures.filter((t) => now - t < this.perIp.windowMs);
      const idle = e.lockedUntil <= now && e.failures.length === 0 && (e.strikes === 0 || now - e.lastLockAt > this.perIp.strikeResetMs);
      if (idle || (force && e.lockedUntil <= now)) this.ips.delete(ip);
      if (force && this.ips.size < this.maxTracked * 0.9) break;
    }
  }

  /** Is sign-in locked for this address (or globally)? Checked before the code. */
  check(ip, now = Date.now()) {
    const e = this.ips.get(ip);
    const ipLeft = e && e.lockedUntil > now ? e.lockedUntil - now : 0;
    const globalLeft = this.globalLockedUntil > now ? this.globalLockedUntil - now : 0;
    const left = Math.max(ipLeft, globalLeft);
    return left > 0 ? { locked: true, retryAfterSec: Math.ceil(left / 1000), scope: globalLeft >= ipLeft ? 'global' : 'ip' } : { locked: false, retryAfterSec: 0 };
  }

  /** Record a failure. Returns the lockouts this failure started. */
  fail(ip, now = Date.now()) {
    const started = [];
    const e = this._entry(ip, now);
    e.failures = e.failures.filter((t) => now - t < this.perIp.windowMs);
    e.failures.push(now);
    if (e.failures.length >= this.perIp.maxFailures) {
      const ms = Math.min(this.perIp.lockMs * 2 ** e.strikes, this.perIp.maxLockMs);
      e.lockedUntil = now + ms;
      e.strikes += 1;
      e.lastLockAt = now;
      e.failures = [];
      started.push({ scope: 'ip', forSec: Math.ceil(ms / 1000) });
    }
    this.globalFailures = this.globalFailures.filter((t) => now - t < this.global.windowMs);
    this.globalFailures.push(now);
    if (this.globalFailures.length >= this.global.maxFailures) {
      this.globalLockedUntil = now + this.global.lockMs;
      this.globalFailures = [];
      started.push({ scope: 'global', forSec: Math.ceil(this.global.lockMs / 1000) });
    }
    if (this.ips.size > 100) this._prune(now);
    return started;
  }

  success(ip) {
    const e = this.ips.get(ip);
    if (e) e.failures = [];
  }
}
