// Session cookie and CSRF helpers.
import crypto from 'node:crypto';
import { TOKEN_RE } from '../auth/devices.js';

export const COOKIE_NAME = 'hub_session';

/** Return the hub_session token from a Cookie header, or null. Duplicate cookies are refused. */
export function readSessionToken(header) {
  if (typeof header !== 'string' || header.length > 4096) return null;
  let found = null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== COOKIE_NAME) continue;
    if (found !== null) return null; // two hub_session cookies: refuse both
    found = part.slice(eq + 1).trim();
  }
  return found && TOKEN_RE.test(found) ? found : null;
}

export function sessionCookie(token, { remember, maxAgeSec, tls }) {
  const parts = [`${COOKIE_NAME}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict'];
  if (remember) parts.push(`Max-Age=${Math.floor(maxAgeSec)}`);
  if (tls) parts.push('Secure');
  return parts.join('; ');
}

export function clearCookie({ tls }) {
  const parts = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
  if (tls) parts.push('Secure');
  return parts.join('; ');
}

/** CSRF token = HMAC-SHA-256(server key, device id). */
export function csrfToken(key, deviceId) {
  return crypto.createHmac('sha256', key).update('csrf:' + deviceId).digest('base64url');
}

export function csrfOk(key, deviceId, given) {
  if (typeof given !== 'string' || given.length > 128) return false;
  const expected = Buffer.from(csrfToken(key, deviceId));
  const got = Buffer.from(given);
  if (got.length !== expected.length) {
    crypto.timingSafeEqual(expected, expected);
    return false;
  }
  return crypto.timingSafeEqual(got, expected);
}

/** Constant-time compare of two secrets of any length (hash first). */
export function secretEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
