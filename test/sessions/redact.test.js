import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '../../src/sessions/index.js';

const cases = {
  'sk-ant': 'key sk-ant-api03-AbCdEf123456_-xyzABCDEF here',
  'sk-': 'key sk-proj1234567890abcdefghij here',
  ghp: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789 end',
  gho: 'gho_abcdefghijklmnopqrstuvwxyz0123456789',
  pat: 'github_pat_11ABCDEFG0abcdefghijklmnop_qrstuvwxyz',
  slack: 'xoxb-1234567890-abcdefghijk',
  aws: 'AKIAIOSFODNN7EXAMPLE',
  bearer: 'Authorization: Bearer abc123.def456-ghi789',
  jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.dBjftJeZ4CVPmB92K27uhbUJU1p1r',
  hex: 'hash 0123456789abcdef0123456789abcdef0123 end',
  b64: 'blob QWxhZGRpbjpvcGVuIHNlc2FtZTEyMzQ1Njc4OTBBQkNERUY= end',
};
for (const [name, input] of Object.entries(cases)) {
  test(`redact masks ${name}`, () => {
    const out = redact(input);
    assert.match(out, /\[redacted\]/);
    // nothing token-like survives
    assert.doesNotMatch(out, /AbCdEf123456|abcdefghijklmnopqrstuvwxyz0123|1234567890-abc|IOSFODNN7|dBjftJeZ4|0123456789abcdef0123|QWxhZGRpbjpv|def456-ghi789/);
  });
}

test('redact masks key=value forms but keeps the key name', () => {
  assert.equal(redact('password=hunter2 next'), 'password=[redacted] next');
  assert.equal(redact('token: abc123'), 'token: [redacted]');
  assert.equal(redact('{"api_key": "zzz"}'), '{"api_key": "[redacted]"}');
  assert.equal(redact('SECRET=abc&x=1'), 'SECRET=[redacted]&x=1');
});

test('redact leaves normal text, paths and uuids alone', () => {
  const t = 'Edit D:/claude/claude app/src/sessions/index.js for 4ab1510b-5800-4b0e-9d3c-1a2b3c4d5e6f (claude-opus-5-5)';
  assert.equal(redact(t), t);
});

test('redact handles non-strings', () => {
  assert.equal(redact(null), '');
  assert.equal(redact(undefined), '');
  assert.equal(redact(42), '42');
});

test('redact masks a token truncated at the very end of a string', () => {
  for (const s of ['see ghp_abcdef', 'x sk-ant-api03-AbC', 'k sk-abcdefgh', 'github_pat_11ABCDEF', 'tok xoxb-123456', 'id AKIAIOSFOD', 'Bearer abcd']) {
    const out = redact(s);
    assert.match(out, /\[redacted\]$/, s);
    assert.doesNotMatch(out, /abcdef|AbC|11ABCDEF|123456|IOSFOD|abcd$/);
  }
  assert.equal(redact('prefix sk-ab'), 'prefix sk-ab'); // too short to be a token tail
});

test('redaction time does not blow up on repeated token starts (a history can hold any text)', () => {
  for (const unit of ['eyJ-', 'eyJ-.', 'sk-', 'ghp_', 'Bearer ', 'token=', '-eyJabcde.']) {
    const text = unit.repeat(Math.ceil(200_000 / unit.length));
    const cpu = process.cpuUsage();
    redact(text);
    const used = process.cpuUsage(cpu);
    assert.ok((used.user + used.system) / 1000 < 1000, `${JSON.stringify(unit)}: ${(used.user + used.system) / 1000} ms of processor time`);
  }
});

test('a JWT is masked wherever it starts on a word boundary, also after a hyphen or inside a dotted run', () => {
  const jwt = 'eyJhbGciOi.eyJzdWIiOi.dBjftJeZ4C';
  assert.equal(redact(`x-${jwt}`), 'x-[redacted]');
  assert.equal(redact(`a.b.${jwt}.tail`), 'a.b.[redacted].tail');
  assert.equal(redact(`see ${jwt}, then ${jwt}`), 'see [redacted], then [redacted]');
  assert.equal(redact('www.example.com and v1.2.3'), 'www.example.com and v1.2.3');
});

test('redact masks longer names that end in a secret word, and a password in an address', () => {
  assert.equal(redact('DB_PASSWORD=hunter2'), 'DB_PASSWORD=[redacted]');
  assert.equal(redact('DISCORD_TOKEN: abc.def'), 'DISCORD_TOKEN: [redacted]');
  assert.equal(redact('const clientToken = "abc"'), 'const clientToken = "[redacted]"');
  assert.equal(redact('"adminPassword":"hunter2"'), '"adminPassword":"[redacted]"');
  assert.equal(redact('AWS_SECRET_ACCESS_KEY=xyz SECRET_KEY=abc'), 'AWS_SECRET_ACCESS_KEY=[redacted] SECRET_KEY=[redacted]');
  assert.equal(redact('postgres://u:pw@h/db'), 'postgres://[redacted]@h/db');
  for (const plain of ['maxTokens: 5', 'http://localhost:3000/@me', 'https://a.b/c?d=e', 'the token was there']) assert.equal(redact(plain), plain);
  const t = Date.now();
  redact('://a:'.repeat(40000));
  redact('token '.repeat(40000));
  assert.ok(Date.now() - t < 2000);
});
