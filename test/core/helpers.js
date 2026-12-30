// Shared helpers for core tests: start a hub on an ephemeral port with a temp data dir.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { loadConfig, dataPath } from '../../src/config.js';
import { createServer } from '../../src/http/server.js';
import { totpAt } from '../../src/auth/totp.js';
import { readExistingKey } from '../../src/auth/secretstore.js';
import { csrfToken } from '../../src/http/cookies.js';

export const SID1 = '11111111-1111-4111-8111-111111111111';
export const SID2 = '22222222-2222-4222-8222-222222222222';
export const SID3 = '44444444-4444-4444-8444-444444444444';

export function stubSessions() {
  return {
    scanSessions: async () => ({
      generatedAt: Date.now(),
      sessions: [
        { id: SID1, title: 'Bleach effects', account: 'main', accountLabel: 'Main account', cwd: 'D:\\claude\\fx', flag: 'needs_you' },
        { id: SID3, title: 'Big context', account: 'main', accountLabel: 'Main account', flag: 'near_full' },
        { id: SID2, title: 'Feedback fixes', account: 'account3', accountLabel: 'Account 3', flag: 'working' },
      ],
    }),
    readMessages: async (id, { limit } = {}) => [{ role: 'user', text: `hello ${id}`, at: 1, limit }],
  };
}

function writePublic(dir) {
  const files = {
    'login.html': '<!doctype html><title>login</title>',
    'index.html': '<!doctype html><title>board</title>',
    'devices.html': '<!doctype html><title>devices</title>',
    'css/app.css': 'body{}',
    'img/control-hub-lockup.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    'img/favicon.ico': 'ico',
    'js/login.js': '// login',
    'js/board.js': '// board',
  };
  for (const [rel, body] of Object.entries(files)) {
    const f = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body);
  }
  // audit.html deliberately missing: must be a 404, not a crash
}

/** A tiny project tree for the code-version tests (src/backups.js). */
export function writeProject(root, extra = {}) {
  const files = {
    'package.json': '{"name":"fake"}',
    'src/cli.js': '// cli v1',
    'src/http/server.js': '// server v1',
    'public/index.html': '<!doctype html><title>v1</title>',
    'public/js/board.js': '// board v1',
    'desktop/hub_app.py': '# app v1',
    'docs/notes.md': 'notes v1',
    ...extra,
  };
  for (const [rel, body] of Object.entries(files)) {
    const f = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body);
  }
}

/** `now` (optional) is the clock for the outbox, usage store and usage cooldowns; sign-in keeps the real clock. */
export async function startHub(t, { overrides = {}, sessions = stubSessions(), now, warn = () => {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-test-'));
  const pub = path.join(dir, 'public');
  writePublic(pub);
  // code versions never touch the real project: a small fake project in the temp folder
  const project = path.join(dir, 'project');
  writeProject(project);
  const config = loadConfig({}, { port: 0, dataDir: path.join(dir, 'data'), publicDir: pub, loginMinMs: 0, ready: { work: true, health: true }, ...overrides,
    backups: { root: project, autoAtStart: false, ...(overrides.backups || {}) } });
  const server = createServer({ sessions, config, warn, ...(now ? { now } : {}) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const hub = server.hub;
  const closed = new Promise((r) => server.once('close', r));

  t.after(async () => {
    hub.shutdown();
    await closed;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function request(method, urlPath, { headers = {}, body, rawBody } = {}) {
    const h = { Host: `127.0.0.1:${port}`, ...headers };
    if (method === 'POST') {
      if (!('Origin' in h)) h.Origin = `http://127.0.0.1:${port}`;
      if (!('Content-Type' in h)) h['Content-Type'] = 'application/json';
    }
    for (const k of Object.keys(h)) if (h[k] === null) delete h[k];
    const payload = rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : method === 'POST' ? '{}' : '';
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers: h, agent: false }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      });
      req.on('error', reject);
      req.end(payload);
    });
  }

  function currentCode(at = Date.now()) {
    const secret = readExistingKey(dataPath(config, 'secret'), 32);
    return totpAt(secret, at, { digits: 7, stepSec: 30 });
  }

  function wrongCode() {
    const now = Date.now();
    const valid = new Set([currentCode(now), currentCode(now - 30000), currentCode(now + 30000)]);
    let c;
    do { c = String(Math.floor(Math.random() * 1e7)).padStart(7, '0'); } while (valid.has(c));
    return c;
  }

  /** Sign in with the real code. Resets replay state so tests can sign in more than once. */
  async function login(deviceName = 'Test PC', remember = true) {
    hub.verifier.lastUsedStep = -1;
    const r = await request('POST', '/api/auth/login', { body: { code: currentCode(), deviceName, remember } });
    const setCookie = r.headers['set-cookie']?.[0] || '';
    const cookie = setCookie.split(';')[0];
    return { res: r, cookie, csrf: r.json?.csrfToken, device: r.json?.device };
  }

  /** Create a device directly in the store with the given role. */
  function makeDevice(role = 'control', name = 'Made', desktop = false) {
    const { device, token } = hub.devices.create({ name, ip: '127.0.0.1', userAgent: 'test', remember: true, loopback: true, desktop });
    hub.devices.setRole(device.id, role);
    return { id: device.id, cookie: `hub_session=${token}`, csrf: csrfToken(hub.csrfKey, device.id) };
  }

  /** Authenticated request as a device. */
  function as(dev, method, urlPath, opts = {}) {
    const headers = { Cookie: dev.cookie, ...(method === 'POST' ? { 'X-CSRF-Token': dev.csrf } : {}), ...(opts.headers || {}) };
    return request(method, urlPath, { ...opts, headers });
  }

  function opKey() {
    return readExistingKey(dataPath(config, 'operator'), 32).toString('base64url');
  }

  function op(method, urlPath, opts = {}) {
    return request(method, urlPath, { ...opts, headers: { Authorization: `Bearer ${opKey()}`, Origin: null, ...(opts.headers || {}) } });
  }

  return { server, sessions, port, config, dir, project, hub, request, currentCode, wrongCode, login, makeDevice, as, op, opKey };
}
