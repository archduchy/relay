import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, SID1 } from './helpers.js';

test('wrong Host header is refused (DNS rebinding)', async (t) => {
  const h = await startHub(t);
  for (const host of ['evil.example', `evil.example:${h.port}`, '127.0.0.1', `127.0.0.1:${h.port + 1}`, `localhost.evil:${h.port}`, `LOCALHOST:${h.port}x`]) {
    const r = await h.request('GET', '/api/auth/state', { headers: { Host: host } });
    assert.equal(r.status, 403, `host ${host}`);
    assert.equal(r.json.error, 'bad_host');
  }
  const ok = await h.request('GET', '/api/auth/state', { headers: { Host: `localhost:${h.port}` } });
  assert.equal(ok.status, 200);
});

test('POST needs a matching Origin', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('control');
  for (const origin of [null, 'http://evil.example', `http://localhost:${h.port}`, `https://127.0.0.1:${h.port}`, 'null']) {
    const r = await h.as(d, 'POST', '/api/devices/revoke-others', { headers: { Origin: origin } });
    assert.equal(r.status, 403, `origin ${origin}`);
    assert.equal(r.json.error, 'bad_origin');
  }
  const login = await h.request('POST', '/api/auth/login', { body: { code: h.currentCode() }, headers: { Origin: 'http://evil.example' } });
  assert.equal(login.status, 403);
  const ok = await h.as(d, 'POST', '/api/devices/revoke-others');
  assert.equal(ok.status, 200);
});

test('POST needs Content-Type application/json', async (t) => {
  const h = await startHub(t);
  for (const ct of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', null]) {
    const r = await h.request('POST', '/api/auth/login', { headers: { 'Content-Type': ct }, rawBody: '{"code":"1234567"}' });
    assert.equal(r.status, 415, `type ${ct}`);
  }
});

test('methods outside the allow-list are refused', async (t) => {
  const h = await startHub(t);
  for (const m of ['PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD', 'TRACE']) {
    const r = await h.request(m, '/api/auth/state');
    assert.equal(r.status, 405, m);
  }
});

test('CSRF token is required on every authenticated POST', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('control');
  const other = h.makeDevice('control');
  const routes = ['/api/auth/logout', '/api/devices/revoke-others', `/api/devices/${other.id}`, `/api/devices/${other.id}/revoke`, '/api/lock', `/api/sessions/${SID1}/reply`, '/api/operator/ask'];
  for (const p of routes) {
    for (const token of [null, '', 'x'.repeat(43), other.csrf]) {
      const headers = { 'X-CSRF-Token': token };
      const r = await h.as(d, 'POST', p, { headers, body: { text: 'hi', name: 'n' } });
      assert.equal(r.status, 403, `${p} token ${token}`);
      assert.equal(r.json.error, 'csrf');
    }
  }
  assert.equal((await h.as(d, 'GET', '/api/devices')).status, 200, 'device still signed in');
});

test('signed-out requests get 401 on every /api route except auth/state and auth/login', async (t) => {
  const h = await startHub(t);
  const routes = [
    ['POST', '/api/auth/logout'],
    ['GET', '/api/devices'],
    ['POST', '/api/devices/AAAAAAAAAAAAAAAA'],
    ['POST', '/api/devices/AAAAAAAAAAAAAAAA/revoke'],
    ['POST', '/api/devices/AAAAAAAAAAAAAAAA/approve'],
    ['POST', '/api/devices/revoke-others'],
    ['POST', '/api/lock'],
    ['GET', '/api/sessions'],
    ['GET', `/api/sessions/${SID1}/messages?limit=30`],
    ['POST', `/api/sessions/${SID1}/reply`],
    ['POST', '/api/sessions/new'],
    ['GET', '/api/outbox'],
    ['GET', '/api/operator/chat'],
    ['POST', '/api/operator/ask'],
    ['GET', '/api/audit?limit=200'],
  ];
  for (const [m, p] of routes) {
    for (const cookie of [undefined, 'hub_session=' + 'A'.repeat(43), 'hub_session=garbage']) {
      const r = await h.request(m, p, { headers: cookie ? { Cookie: cookie } : {} });
      assert.equal(r.status, 401, `${m} ${p} ${cookie}`);
      assert.deepEqual(r.json, { error: 'unauthenticated' });
    }
  }
  assert.equal((await h.request('GET', '/api/auth/state')).status, 200);
  assert.equal((await h.request('POST', '/api/auth/login', { body: { code: h.wrongCode() } })).status, 401);
});

test('body over 64 kB is refused', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('control');
  h.hub.outbox.heartbeat();
  const big = JSON.stringify({ text: 'a'.repeat(70 * 1024) });
  const r = await h.as(d, 'POST', `/api/sessions/${SID1}/reply`, { rawBody: big });
  assert.equal(r.status, 413);
  const login = await h.request('POST', '/api/auth/login', { rawBody: big });
  assert.equal(login.status, 413);
});

test('cross-site fetch metadata is refused on the API', async (t) => {
  const h = await startHub(t);
  const r = await h.request('GET', '/api/auth/state', { headers: { 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(r.status, 403);
});

test('bad JSON and oversize text are refused', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('control');
  h.hub.outbox.heartbeat();
  assert.equal((await h.as(d, 'POST', `/api/sessions/${SID1}/reply`, { rawBody: '{bad' })).status, 400);
  assert.equal((await h.as(d, 'POST', `/api/sessions/${SID1}/reply`, { rawBody: '[1]' })).status, 400);
  assert.equal((await h.as(d, 'POST', `/api/sessions/${SID1}/reply`, { body: { text: 'a'.repeat(4001) } })).status, 400);
  assert.equal((await h.as(d, 'POST', `/api/sessions/${SID1}/reply`, { body: { text: '   ' } })).status, 400);
  const name = await h.as(d, 'POST', `/api/devices/${d.id}`, { body: { name: 'n'.repeat(41) } });
  assert.equal(name.status, 400);
});

test('static files: fixed map, signed-out pages redirect, missing file is 404, no traversal', async (t) => {
  const h = await startHub(t);
  const login = await h.request('GET', '/login.html');
  assert.equal(login.status, 200);
  assert.match(login.headers['content-type'], /text\/html/);
  assert.equal((await h.request('GET', '/css/app.css')).status, 200);
  assert.equal((await h.request('GET', '/js/login.js')).status, 200);
  for (const p of ['/', '/index.html', '/devices.html']) {
    const r = await h.request('GET', p);
    assert.equal(r.status, 302, p);
    assert.equal(r.headers.location, '/login.html');
  }
  const d = h.makeDevice('control');
  assert.equal((await h.as(d, 'GET', '/')).status, 200);
  assert.equal((await h.as(d, 'GET', '/audit.html')).status, 404, 'mapped but missing file');
  for (const p of ['/../package.json', '/js/../../package.json', '/%2e%2e/package.json', '/js/%2e%2e%2fx.js', '/public/login.html', '/js/', '/data/secret.key', '/js\\login.js', '/./login.html', '/js/./login.js']) {
    const r = await h.request('GET', p);
    assert.ok(r.status === 404 || r.status === 400, `${p} -> ${r.status}`);
  }
});
