import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hotp, totpAt, stepAt, TotpVerifier } from '../../src/auth/totp.js';

// RFC 6238 Appendix B, SHA-256 seed (32 ASCII bytes).
const SEED = Buffer.from('12345678901234567890123456789012', 'ascii');
const VECTORS = [
  [59, '46119246'],
  [1111111109, '68084774'],
  [1111111111, '67062674'],
  [1234567890, '91819424'],
  [2000000000, '90698825'],
  [20000000000, '77737706'],
];

test('RFC 6238 SHA-256 vectors, 8 digits', () => {
  for (const [t, code] of VECTORS) assert.equal(totpAt(SEED, t * 1000, { digits: 8 }), code, `t=${t}`);
});

test('7-digit codes are the 8-digit value modulo 10^7, zero-padded', () => {
  for (const [t, code] of VECTORS) {
    const expected = String(Number(code) % 1e7).padStart(7, '0');
    assert.equal(totpAt(SEED, t * 1000, { digits: 7 }), expected, `t=${t}`);
  }
  assert.equal(totpAt(SEED, 2000000000 * 1000, { digits: 7 }), '0698825'); // leading zero kept
});

test('hotp counter matches the step', () => {
  assert.equal(hotp(SEED, stepAt(59000), 8), '46119246');
});

test('verifier accepts current and previous step, refuses replay and older steps', () => {
  const t0 = 1111111111 * 1000; // inside step 37037037
  const cur = totpAt(SEED, t0);
  const prev = totpAt(SEED, t0 - 30000);
  const older = totpAt(SEED, t0 - 60000);

  const v1 = new TotpVerifier({ secret: SEED });
  assert.equal(v1.verify(older, t0), false, 'two steps back refused');
  assert.equal(v1.verify(prev, t0), true, 'previous step accepted');
  assert.equal(v1.verify(prev, t0), false, 'previous step replay refused');
  assert.equal(v1.verify(cur, t0), true, 'current step accepted after previous');
  assert.equal(v1.verify(cur, t0), false, 'current step replay refused');

  const v2 = new TotpVerifier({ secret: SEED });
  assert.equal(v2.verify(cur, t0), true);
  assert.equal(v2.verify(prev, t0), false, 'an older step than one already used is refused');
  assert.equal(v2.verify(cur, t0 + 30000), false, 'used step stays refused as previous step');
  assert.equal(v2.verify(totpAt(SEED, t0 + 30000), t0 + 30000), true, 'next step works');
});

test('verifier refuses malformed codes', () => {
  const v = new TotpVerifier({ secret: SEED });
  const t0 = 59000;
  const cur = totpAt(SEED, t0);
  for (const bad of ['', '123456', '12345678', cur + ' ', ' ' + cur, 'abcdefg', null, undefined, 1234567, [cur]]) {
    assert.equal(v.verify(bad, t0), false, `refused ${String(bad)}`);
  }
  assert.equal(v.verify(cur, t0), true);
});

test('clockBehind: only when the clock shows a time well before the last used code', () => {
  const v = new TotpVerifier({ secret: SEED });
  const t0 = 3_000_000;
  assert.equal(v.clockBehind(0), false, 'no code used yet');
  assert.equal(v.verify(totpAt(SEED, t0), t0), true);
  assert.equal(v.clockBehind(t0), false);
  assert.equal(v.clockBehind(t0 - 30000), false, 'one step back: over in a moment');
  assert.equal(v.clockBehind(t0 - 60000), true);
  assert.equal(v.verify(totpAt(SEED, t0 - 60000), t0 - 60000), false, 'the code stays refused');
});
