// RFC 6238 TOTP (HMAC-SHA-256 by default), used for the 7-digit sign-in code.
import crypto from 'node:crypto';

export function generateSecret(bytes = 32) {
  return crypto.randomBytes(bytes);
}

/** RFC 4226 HOTP with dynamic truncation; returns a zero-padded string. */
export function hotp(secret, counter, digits = 7, algorithm = 'sha256') {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac(algorithm, secret).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const bin =
    ((mac[offset] & 0x7f) << 24) |
    ((mac[offset + 1] & 0xff) << 16) |
    ((mac[offset + 2] & 0xff) << 8) |
    (mac[offset + 3] & 0xff);
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export function stepAt(timeMs, stepSec = 30) {
  return Math.floor(timeMs / 1000 / stepSec);
}

export function totpAt(secret, timeMs, { digits = 7, stepSec = 30, algorithm = 'sha256' } = {}) {
  return hotp(secret, stepAt(timeMs, stepSec), digits, algorithm);
}

/** Seconds left in the current step. */
export function secondsLeft(timeMs, stepSec = 30) {
  return stepSec - (Math.floor(timeMs / 1000) % stepSec);
}

function safeEqualStr(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) {
    crypto.timingSafeEqual(bb, bb); // keep the time similar
    return false;
  }
  return crypto.timingSafeEqual(ab, bb);
}

/**
 * Verifies codes for the current and the previous step. A step that was
 * already used, or any step older than it, is refused (replay protection).
 */
export class TotpVerifier {
  constructor({ secret, digits = 7, stepSec = 30, algorithm = 'sha256', lastUsedStep = -1, onUse } = {}) {
    this.secret = secret;
    this.digits = digits;
    this.stepSec = stepSec;
    this.algorithm = algorithm;
    this.lastUsedStep = lastUsedStep;
    this.onUse = onUse;
  }

  setSecret(secret) {
    this.secret = secret;
    this.lastUsedStep = -1;
  }

  /** The clock shows a time well before the last used code: every code is refused until it catches up. */
  clockBehind(nowMs = Date.now()) {
    return stepAt(nowMs, this.stepSec) < this.lastUsedStep - 1;
  }

  verify(code, nowMs = Date.now()) {
    const pattern = new RegExp(`^\\d{${this.digits}}$`);
    const wellFormed = typeof code === 'string' && pattern.test(code);
    const input = wellFormed ? code : '0'.repeat(this.digits);
    const cur = stepAt(nowMs, this.stepSec);
    let matched = -1;
    // Check both candidates every time so the time does not depend on which matched.
    for (const s of [cur, cur - 1]) {
      const expected = hotp(this.secret, s, this.digits, this.algorithm);
      const eq = safeEqualStr(input, expected);
      if (eq && wellFormed && s > this.lastUsedStep && matched === -1) matched = s;
    }
    if (matched === -1) return false;
    this.lastUsedStep = matched;
    if (this.onUse) this.onUse(matched);
    return true;
  }
}
