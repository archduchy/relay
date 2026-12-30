// Screen lock per device (docs/features-build.md G35): kept by the server, opened by a sign-in code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DeviceStore } from '../../src/auth/devices.js';
import { createServer } from '../../src/http/server.js';
import { dataPath } from '../../src/config.js';
import { startHub, stubSessions, SID1 } from './helpers.js';
import { WHILE_LOCKED, sample } from './routes.js';

const MIN = 60000;
const log = (h) => fs.readFileSync(dataPath(h.config, 'audit'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const events = (h, name) => log(h).filter((e) => e.event === name);
const setLock = (h, by, id, lockMinutes) => h.as(by, 'POST', `/api/devices/${id}`, { body: { lockMinutes } });
const unlock = (h, d, code) => h.as(d, 'POST', '/api/screen/unlock', { body: { code } });
const board = async (h, d) => (await h.as(d, 'GET', '/api/sessions')).status;

/** The devices' own clock, movable. */
function clock(h) {
  const c = { at: Date.now() };
  h.hub.devices.now = () => c.at;
  return c;
}

test('a locked device is refused on every route but three, with nothing in the answer', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('control');
  assert.equal((await h.as(d, 'POST', '/api/screen/lock')).status, 204);
  const open = [];
  for (const r of h.hub.routes) {
    const key = `${r.method} /${r.parts.join('/')}`;
    if (r.opts.whileLocked) { open.push(key); continue; }
    const res = await h.as(d, r.method, sample(r, d.id), r.method === 'POST' ? { body: { code: h.currentCode() } } : {});
    assert.deepEqual([res.status, res.json], [423, { error: 'screen_locked' }], key);
  }
  assert.deepEqual(open.sort(), [...WHILE_LOCKED].sort());
  assert.ok(h.hub.devices.get(d.id), 'nothing was done by them');
  const s = (await h.as(d, 'GET', '/api/auth/state')).json;
  assert.deepEqual(s, { authenticated: true, locked: true, device: { id: d.id, name: 'Made', role: 'control', desktop: false, lockMinutes: null, canDecide: true }, csrfToken: d.csrf });
  // other devices go on as before, and see it
  const other = h.makeDevice('view');
  const seen = (await h.as(other, 'GET', '/api/devices')).json.devices;
  assert.deepEqual(seen.map((x) => [x.id === d.id, x.locked]).sort(), [[false, false], [true, true]]);
  assert.equal((await h.as(d, 'POST', '/api/auth/logout')).status, 204);
  assert.equal(events(h, 'screen_locked').length, 1);
  assert.deepEqual(events(h, 'screen_locked')[0].detail, { by: 'device' });
});

test('idle: only the page\'s own "active" puts the lock off, never a poll or another request', async (t) => {
  const h = await startHub(t);
  const c = clock(h);
  const d = h.makeDevice('control');
  c.at += 60 * MIN; // long since the sign-in: the lock starts counting when it is switched on
  assert.deepEqual((await setLock(h, d, d.id, 5)).json.lockMinutes, 5);
  for (let i = 0; i < 4; i++) {
    c.at += MIN;
    assert.equal(await board(h, d), 200);
    assert.equal((await h.as(d, 'POST', `/api/sessions/${SID1}/marks`, { body: { pin: i % 2 === 0 } })).status, 200);
  }
  assert.equal((await h.as(d, 'POST', '/api/screen/active')).status, 204);
  c.at += 5 * MIN - 1;
  assert.equal(await board(h, d), 200);
  c.at += 1;
  assert.equal((await h.as(d, 'POST', '/api/screen/active')).status, 423, 'too late');
  assert.equal(await board(h, d), 423);
  assert.equal((await h.as(d, 'GET', '/api/auth/state')).json.locked, true);
  assert.deepEqual(events(h, 'screen_locked').map((e) => [e.deviceId, e.detail]), [[d.id, { by: 'idle', minutes: 5 }]]);
  c.at -= 60 * MIN; // the clock put back does not open it
  assert.equal(await board(h, d), 423);
  c.at += 60 * MIN;
  assert.equal((await unlock(h, d, h.currentCode())).status, 200);
  assert.equal(await board(h, d), 200, 'the minutes start again');
  assert.equal(events(h, 'screen_unlocked').length, 1);
  c.at += 5 * MIN;
  assert.equal(await board(h, d), 423);
});

test('unlock: wrong codes, the shared throttle, a used code, the minimum answer time', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('view');
  const code = h.currentCode();
  // the code that signed another browser in is used up
  assert.equal((await h.request('POST', '/api/auth/login', { body: { code } })).status, 200);
  await h.as(d, 'POST', '/api/screen/lock');
  const used = await unlock(h, d, code);
  assert.deepEqual([used.status, used.json], [401, { error: 'denied' }]);
  for (const c of [undefined, 1234567, '12']) assert.deepEqual((await unlock(h, d, c)).json, { error: 'denied' });
  h.config.loginMinMs = 150;
  const t0 = Date.now();
  assert.equal((await unlock(h, d, h.wrongCode())).status, 401);
  assert.ok(Date.now() - t0 >= 140);
  h.hub.verifier.lastUsedStep = -1;
  const t1 = Date.now();
  const shut = await unlock(h, d, h.currentCode());
  assert.ok(Date.now() - t1 >= 140);
  assert.deepEqual([shut.status, shut.json.error], [429, 'locked']);
  assert.ok(shut.json.retryAfterSec > 250 && Number(shut.headers['retry-after']) === shut.json.retryAfterSec);
  assert.equal(h.hub.verifier.lastUsedStep, -1, 'the code was never checked');
  assert.equal((await h.request('POST', '/api/auth/login', { body: { code: h.currentCode() } })).status, 429, 'sign-in shares it');
  assert.equal(await board(h, d), 423);
  assert.equal(events(h, 'screen_unlock_fail').length, 5);
  assert.ok(events(h, 'lockout').length >= 1);
  h.config.loginMinMs = 0;
  h.hub.throttle.success('127.0.0.1');
  h.hub.throttle.check = () => ({ locked: false });
  const now = h.currentCode();
  assert.deepEqual((await unlock(h, d, now)).json, { locked: false });
  assert.equal(await board(h, d), 200);
  // not locked: a second tab's try uses no code up, and one code opens once
  const step = h.hub.verifier.lastUsedStep;
  assert.equal((await unlock(h, d, 'x')).status, 200);
  assert.equal(h.hub.verifier.lastUsedStep, step);
  await h.as(d, 'POST', '/api/screen/lock');
  assert.equal((await unlock(h, d, now)).status, 401, 'reused');
  assert.ok(!JSON.stringify(log(h)).includes(now));
});

test('unlock needs the CSRF token and a signed-in device', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('control');
  await h.as(d, 'POST', '/api/screen/lock');
  const body = { code: h.currentCode() };
  assert.equal((await h.as({ ...d, csrf: 'x' }, 'POST', '/api/screen/unlock', { body })).json.error, 'csrf');
  assert.equal((await h.request('POST', '/api/screen/unlock', { body })).status, 401);
  assert.equal(await board(h, d), 423);
});

test('while locked its minutes cannot be raised or taken away, by anyone; shorter is fine', async (t) => {
  const h = await startHub(t);
  const c = clock(h);
  const boss = h.makeDevice('control');
  const d = h.makeDevice('view');
  assert.equal((await setLock(h, boss, d.id, 10)).status, 200);
  c.at += 10 * MIN; // nobody has asked since: locked all the same
  for (const m of [null, 11, 240]) {
    const r = await setLock(h, boss, d.id, m);
    assert.deepEqual([r.status, r.json.error], [409, 'device_locked'], String(m));
  }
  assert.equal((await setLock(h, boss, d.id, 3)).json.locked, true);
  assert.equal(await board(h, d), 423);
  assert.equal((await setLock(h, d, d.id, null)).status, 423);
  await unlock(h, d, h.currentCode());
  assert.equal((await setLock(h, d, d.id, null)).status, 403, 'a view device does not change its own either');
  assert.equal((await setLock(h, boss, d.id, null)).json.lockMinutes, null);
  c.at += 600 * MIN;
  assert.equal(await board(h, d), 200);
  for (const m of [0, 241, 1.5, '5', true, [5], -1]) assert.equal((await setLock(h, boss, d.id, m)).json.error, 'bad_minutes', String(m));
  // all or nothing: a bad time changes no name
  await h.as(boss, 'POST', `/api/devices/${d.id}`, { body: { name: 'New', lockMinutes: 0 } });
  assert.equal(h.hub.devices.get(d.id).name, 'Made');
  assert.deepEqual(events(h, 'screen_lock_set').map((e) => e.detail.minutes), [10, 3, null]);
});

test('the desktop window cannot be locked; its name on another device changes nothing', async (t) => {
  const h = await startHub(t);
  const c = clock(h);
  const win = h.makeDevice('control', 'Desktop app', true);
  const d = h.makeDevice('control', 'Phone');
  for (const m of [5, null]) assert.deepEqual((await setLock(h, d, win.id, m)).json, { error: 'not_for_desktop' });
  assert.equal((await h.as(win, 'POST', '/api/screen/lock')).json.error, 'not_for_desktop');
  // renamed, the window is still the window
  await h.as(d, 'POST', `/api/devices/${win.id}`, { body: { name: 'My window' } });
  assert.equal((await setLock(h, d, win.id, 5)).json.error, 'not_for_desktop');
  // taking the name: the lock stays, and so does the way out of it
  await setLock(h, d, d.id, 5);
  const named = await h.as(d, 'POST', `/api/devices/${d.id}`, { body: { name: 'Desktop app' } });
  assert.deepEqual([named.json.name, named.json.desktop, named.json.lockMinutes], ['Desktop app', false, 5]);
  c.at += 5 * MIN;
  assert.equal(await board(h, d), 423);
  // signing in anew under that name is no way out either
  const again = await h.as(d, 'POST', '/api/auth/login', { body: { code: h.currentCode(), deviceName: 'Desktop app' } });
  assert.equal(again.status, 423);
  assert.equal((await unlock(h, d, h.currentCode())).status, 200);
  assert.equal(await board(h, d), 200);
  // only a sign-in in the window sets the mark, and only on this PC
  assert.equal(h.hub.devices.create({ name: 'Desktop app', ip: '127.0.0.1', loopback: true }).device.desktop, false);
  assert.equal(h.hub.devices.create({ name: 'Desktop app', ip: '10.0.0.1', loopback: false, desktop: true }).device.desktop, false);
});

test('what was asked for before the lock is not shown after it; nothing is queued either', async (t) => {
  const histories = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-lock-search-'));
  t.after(() => fs.rmSync(histories, { recursive: true, force: true }));
  const h = await startHub(t, { overrides: { search: { claudeDir: histories } } });
  h.hub.outbox.heartbeat();
  const d = h.makeDevice('control');
  const rec = h.hub.devices.get(d.id);
  const scan = h.sessions.scanSessions;
  h.sessions.scanSessions = async (o) => { h.hub.devices.lockScreen(rec); return scan(o); };
  const r = await h.as(d, 'GET', '/api/sessions');
  assert.deepEqual([r.status, r.json], [423, { error: 'screen_locked' }]);
  h.hub.devices.unlockScreen(rec);
  const s = await h.as(d, 'POST', '/api/search', { body: { q: 'hello', days: 1 } });
  assert.deepEqual([s.status, s.json], [423, { error: 'screen_locked' }], 'a POST that only reads');
  h.hub.devices.unlockScreen(rec);
  assert.equal((await h.as(d, 'POST', `/api/sessions/${SID1}/reply`, { body: { text: 'x' } })).status, 423);
  assert.equal(h.hub.outbox.items.length, 0);
});

test('locked while the request\'s body was still on its way: nothing is changed', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('control');
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: h.port, path: `/api/devices/${d.id}`, method: 'POST', agent: false,
      headers: { Host: `127.0.0.1:${h.port}`, Origin: `http://127.0.0.1:${h.port}`, 'Content-Type': 'application/json', Cookie: d.cookie, 'X-CSRF-Token': d.csrf } },
    (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.write('{"name":');
    const seen = h.hub.devices.get(d.id);
    const wait = setInterval(() => {
      if (seen.userAgent !== undefined && seen.userAgent !== '') return; // the hub has read the headers (this request sends no browser name)
      clearInterval(wait);
      h.hub.devices.lockScreen(seen);
      req.end('"Late"}');
    }, 5);
  });
  assert.equal(status, 423);
  assert.equal(h.hub.devices.get(d.id).name, 'Made');
});

test('a locked device\'s waiting replies go on waiting', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('control');
  assert.equal((await h.as(d, 'POST', `/api/sessions/${SID1}/reply`, { body: { text: 'later', when: { at: Date.now() + 60 * MIN } } })).status, 202);
  await h.as(d, 'POST', '/api/screen/lock');
  assert.equal(await board(h, d), 423);
  assert.deepEqual(h.hub.outbox.items.map((i) => i.status), ['waiting']);
  assert.equal(h.hub.waiting.running(), true);
});

test('a restart does not open a locked screen, nor one whose minutes ran out meanwhile', async (t) => {
  const h = await startHub(t);
  const boss = h.makeDevice('control');
  const tapped = h.makeDevice('control');
  const idle = h.makeDevice('control');
  await setLock(h, boss, idle.id, 1);
  await h.as(tapped, 'POST', '/api/screen/lock');
  const again = createServer({ sessions: stubSessions(), config: h.config, warn: () => {} });
  await new Promise((r) => again.listen(0, '127.0.0.1', r));
  const port = again.address().port;
  const ask = (d) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/api/sessions', agent: false, headers: { Host: `127.0.0.1:${port}`, Cookie: d.cookie } },
      (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  try {
    assert.equal(await ask(tapped), 423);
    assert.equal(await ask(boss), 200);
    assert.equal(await ask(idle), 200);
    const t0 = Date.now();
    again.hub.devices.now = () => t0 + MIN;
    assert.equal(await ask(idle), 423);
  } finally {
    const closed = new Promise((r) => again.once('close', r));
    again.hub.shutdown();
    await closed;
  }
});

function store(t, devices, now) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-lock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'devices.json');
  const base = (i) => ({ id: String(i).padStart(16, 'A'), tokenHash: String(i).padStart(64, '0'), name: 'x', role: 'control', createdAt: now, lastSeenAt: now });
  fs.writeFileSync(file, JSON.stringify({ version: 1, everCreated: true, totpLastStep: 7, devices: devices.map((d, i) => ({ ...base(i), ...d })) }));
  const make = () => new DeviceStore(file, { idleMs: 1e9, absoluteMs: 1e9, lastSeenWriteMs: MIN }, { now: () => now });
  return { file, make, s: make() };
}

test('a devices file from before the lock: all stay, unlocked, the desktop window known by its name', (t) => {
  const { s, make } = store(t, [{}, { name: 'Desktop app' }], 1e12);
  const [a, b] = s.list();
  for (const d of [a, b]) assert.deepEqual([d.role, d.lockMinutes, d.locked], ['control', null, false]);
  assert.deepEqual([a.desktop, b.desktop], [false, true]);
  assert.equal(s.totpLastStep, 7);
  // renamed after that, saved and read again: still told apart by what it is
  s.rename(a.id, 'Desktop app');
  s.rename(b.id, 'Window');
  assert.deepEqual(make().list().map((d) => [d.name, d.desktop]), [['Desktop app', false], ['Window', true]]);
});

test('odd lock values in the file count the stricter way', (t) => {
  const now = 1e12;
  const { s } = store(t, [
    { lockMinutes: 9999, activeAt: now }, { lockMinutes: 'off', activeAt: now }, { lockMinutes: 0, activeAt: 'x' }, { lockMinutes: 5 },
    { lockedAt: 'yes' }, { lockedAt: false }, { lockedAt: 0 }, { name: 'Desktop app', lockMinutes: 5 }, { name: 'Desktop app', lockMinutes: 5, activeAt: now },
  ], now);
  assert.deepEqual([...s.devices.values()].map((d) => [d.lockMinutes, s.screenLocked(d), d.desktop]), [
    [1, false, false], [1, false, false], [1, true, false], [5, true, false],
    [null, true, false], [null, true, false], [null, true, false], [5, true, false], [5, false, false],
  ]);
});

test('"active" is written seldom: with the next last-seen write', (t) => {
  let now = 1e12;
  const { file } = store(t, [{}], now);
  const s = new DeviceStore(file, { idleMs: 1e9, absoluteMs: 1e9, lastSeenWriteMs: MIN, shortIdleMs: 1e9, maxDevices: 9 }, { now: () => now });
  const { device, token } = s.create({ name: 'a', ip: '127.0.0.1', loopback: true });
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).devices.find((d) => d.id === device.id).activeAt;
  now += 30000;
  s.active(device);
  assert.equal(saved(), 1e12);
  now += 30000;
  s.authenticate(token, { ip: '127.0.0.1', background: true }); // also when only a minimised page asks
  assert.equal(saved(), 1e12 + 30000);
  s.lockScreen(device);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).devices.find((d) => d.id === device.id).lockedAt, now);
});
