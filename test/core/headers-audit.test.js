import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startHub } from './helpers.js';
import { dataPath } from '../../src/config.js';
import { AuditLog } from '../../src/auth/audit.js';
import { IMAGES } from '../../src/http/static.js';

function checkHeaders(r, label) {
  const h = r.headers;
  const csp = h['content-security-policy'] || '';
  for (const part of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self'", "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'"]) {
    assert.ok(csp.includes(part), `${label}: CSP has ${part}`);
  }
  assert.ok(!csp.includes('unsafe-inline'), `${label}: no unsafe-inline`);
  assert.equal(h['x-content-type-options'], 'nosniff', label);
  assert.equal(h['referrer-policy'], 'no-referrer', label);
  assert.equal(h['cache-control'], 'no-store', label);
  assert.equal(h['cross-origin-opener-policy'], 'same-origin', label);
  assert.equal(h['cross-origin-resource-policy'], 'same-origin', label);
  assert.match(h['permissions-policy'] || '', /camera=\(\)/, label);
  assert.match(h['permissions-policy'] || '', /geolocation=\(\)/, label);
  assert.equal(h['x-frame-options'], 'DENY', label);
}

test('security headers on API, static, redirect and error responses', async (t) => {
  const h = await startHub(t);
  const cases = [
    ['api', await h.request('GET', '/api/auth/state')],
    ['static html', await h.request('GET', '/login.html')],
    ['static css', await h.request('GET', '/css/app.css')],
    ['static js', await h.request('GET', '/js/login.js')],
    ['redirect', await h.request('GET', '/index.html')],
    ['404', await h.request('GET', '/nope')],
    ['401', await h.request('GET', '/api/devices')],
    ['403 host', await h.request('GET', '/api/auth/state', { headers: { Host: 'evil' } })],
    ['405', await h.request('PUT', '/api/auth/state')],
    ['415', await h.request('POST', '/api/auth/login', { headers: { 'Content-Type': 'text/plain' } })],
    ['op 401', await h.request('GET', '/op/next', { headers: { Origin: null } })],
  ];
  for (const [label, r] of cases) checkHeaders(r, label);
});

test('audit chain verifies, and a tampered line is detected', async (t) => {
  const h = await startHub(t);
  await h.login();
  await h.request('POST', '/api/auth/login', { body: { code: h.wrongCode() } });
  const file = dataPath(h.config, 'audit');
  const audit = new AuditLog(file);
  assert.equal(audit.verify(), true);
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  assert.ok(lines.length >= 3);
  for (const l of lines) {
    const e = JSON.parse(l);
    assert.deepEqual(Object.keys(e).sort(), ['at', 'detail', 'deviceId', 'event', 'hash', 'ip', 'prev']);
  }

  const d = h.makeDevice('control');
  const ok = await h.as(d, 'GET', '/api/audit?limit=200');
  assert.equal(ok.status, 200);
  assert.equal(ok.json.chainOk, true);
  assert.ok(ok.json.entries.some((e) => e.event === 'login_ok'));
  assert.ok(ok.json.entries.every((e) => !('hash' in e)));

  const e1 = JSON.parse(lines[1]);
  e1.detail = { reason: 'edited' };
  lines[1] = JSON.stringify(e1);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  assert.equal(new AuditLog(file).verify(), false);
  const bad = await h.as(d, 'GET', '/api/audit');
  assert.equal(bad.json.chainOk, false);

  // deleting a line is detected too
  const orig = fs.readFileSync(file, 'utf8').trim().split('\n');
  orig.splice(1, 1);
  fs.writeFileSync(file, orig.join('\n') + '\n');
  assert.equal(new AuditLog(file).verify(), false);
});

test('audit detail strings are cut to 200 characters', async (t) => {
  const h = await startHub(t);
  const file = dataPath(h.config, 'audit');
  const log = new AuditLog(file);
  log.append('op_result', { detail: { long: 'x'.repeat(5000) } });
  const last = JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').pop());
  assert.equal(last.detail.long.length, 200);
  assert.equal(log.verify(), true);
});

test('the server refuses to listen anywhere but 127.0.0.1', async (t) => {
  const h = await startHub(t);
  const { createServer } = await import('../../src/http/server.js');
  assert.throws(() => createServer({ sessions: { scanSessions: async () => ({}), readMessages: async () => [] }, config: { ...h.config, host: '0.0.0.0' } }), /127\.0\.0\.1/);
  const s2 = createServer({ sessions: { scanSessions: async () => ({}), readMessages: async () => [] }, config: h.config, warn: () => {} });
  assert.throws(() => s2.listen(0, '0.0.0.0'), /127\.0\.0\.1/);
  assert.throws(() => s2.listen(0), /127\.0\.0\.1/);
  assert.throws(() => s2.listen({ port: 0, host: '::' }), /127\.0\.0\.1/);
  s2.hub.shutdown();
});

test('logo images: listed files only, right type, served signed out with the security headers', async (t) => {
  const h = await startHub(t);
  for (const [url, type] of [['/img/control-hub-lockup.svg', 'image/svg+xml'], ['/img/favicon.ico', 'image/x-icon'], ['/favicon.ico', 'image/x-icon']]) {
    const r = await h.request('GET', url);
    assert.equal(r.status, 200, url);
    assert.equal(r.headers['content-type'], type, url);
    checkHeaders(r, url);
  }
  for (const url of ['/img/', '/img/other.svg', '/logo/svg/control-hub-lockup.svg']) {
    assert.equal((await h.request('GET', url)).status, 404, url);
  }
  assert.equal((await h.request('GET', '/img/../css/app.css')).status, 400, 'traversal is refused before the map');
});

test('public/img holds every listed image, the same as the logo set it was copied from', () => {
  const root = new URL('../../', import.meta.url);
  for (const name of IMAGES) {
    const source = name === 'favicon.ico' ? 'desktop/control-hub-m2.ico' : `logo/relay/svg/${name.replace('control-hub-', 'relay-')}`;
    assert.ok(fs.readFileSync(new URL(`public/img/${name}`, root)).equals(fs.readFileSync(new URL(source, root))), name);
  }
});
