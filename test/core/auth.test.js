import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DESKTOP_NAME } from '../../src/auth/devices.js';
import { startHub } from './helpers.js';
import { dataPath } from '../../src/config.js';

test('sign-in with the current code creates a device with HttpOnly SameSite=Strict cookie', async (t) => {
  const h = await startHub(t);
  const state0 = await h.request('GET', '/api/auth/state');
  assert.equal(state0.status, 200);
  assert.deepEqual(state0.json, { authenticated: false });

  const { res, cookie, csrf, device } = await h.login('My PC', true);
  assert.equal(res.status, 200);
  assert.equal(device.role, 'control');
  assert.equal(device.name, 'My PC');
  assert.ok(csrf);
  const sc = res.headers['set-cookie'][0];
  assert.match(sc, /^hub_session=[A-Za-z0-9_-]{43};/);
  assert.match(sc, /HttpOnly/);
  assert.match(sc, /SameSite=Strict/);
  assert.match(sc, /Max-Age=\d+/);

  const state = await h.request('GET', '/api/auth/state', { headers: { Cookie: cookie } });
  assert.equal(state.json.authenticated, true);
  assert.equal(state.json.device.id, device.id);
  assert.equal(state.json.csrfToken, csrf);

  // only the hash of the token is stored
  const token = cookie.split('=')[1];
  const stored = fs.readFileSync(dataPath(h.config, 'devices'), 'utf8');
  assert.ok(!stored.includes(token));
});

test('a code cannot be used twice', async (t) => {
  const h = await startHub(t);
  const code = h.currentCode();
  const a = await h.request('POST', '/api/auth/login', { body: { code, deviceName: 'a' } });
  assert.equal(a.status, 200);
  const b = await h.request('POST', '/api/auth/login', { body: { code, deviceName: 'b' } });
  assert.equal(b.status, 401);
  assert.deepEqual(b.json, { error: 'denied' });
});

test('"remember" off gives a browser-session cookie', async (t) => {
  const h = await startHub(t);
  const { res } = await h.login('Phone', false);
  assert.equal(res.status, 200);
  assert.doesNotMatch(res.headers['set-cookie'][0], /Max-Age/);
});

test('a sign-in and Away mode cut off by a stop are in the log all the same', async (t) => {
  for (const what of ['login_ok', 'away_on']) {
    const h = await startHub(t);
    const d = h.makeDevice('control');
    h.config.loginMinMs = 3000; // the answer is held back this long
    const body = { code: h.currentCode(), deviceName: 'PC', on: true };
    const cut = (what === 'login_ok' ? h.request('POST', '/api/auth/login', { body }) : h.as(d, 'POST', '/api/away', { body })).catch((e) => { if (e.code !== 'ECONNRESET') throw e; return null; });
    const done = () => (what === 'login_ok' ? h.hub.devices.list().length === 2 : h.hub.prompts.away().on);
    for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(done(), what + ': it took effect');
    const closed = new Promise((r) => h.server.once('close', r));
    h.hub.shutdown();
    await closed;
    await cut;
    const events = fs.readFileSync(dataPath(h.config, 'audit'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).event);
    assert.ok(events.includes(what), what + ' in ' + events);
  }
});

test('lockout after 5 failures, enforced before the code is checked', async (t) => {
  const h = await startHub(t);
  const bodies = new Set();
  for (let i = 0; i < 5; i++) {
    const r = await h.request('POST', '/api/auth/login', { body: { code: h.wrongCode(), deviceName: 'x' } });
    assert.equal(r.status, 401);
    bodies.add(r.text);
  }
  const malformed = await h.request('POST', '/api/auth/login', { body: { code: 'nope' } });
  assert.equal(malformed.status, 429, 'already locked');
  assert.equal(bodies.size, 1, 'every failure has the same body');

  h.hub.verifier.lastUsedStep = -1;
  const good = await h.request('POST', '/api/auth/login', { body: { code: h.currentCode(), deviceName: 'x' } });
  assert.equal(good.status, 429);
  assert.equal(good.json.error, 'locked');
  assert.ok(good.json.retryAfterSec > 250 && good.json.retryAfterSec <= 300);
  assert.equal(h.hub.verifier.lastUsedStep, -1, 'the code was never checked');

  const state = await h.request('GET', '/api/auth/state');
  assert.ok(state.json.lockedForSec > 0);

  const log = fs.readFileSync(dataPath(h.config, 'audit'), 'utf8');
  assert.equal((log.match(/"login_fail"/g) || []).length, 5);
  assert.match(log, /"lockout"/);
});

test('malformed code counts as a failure with the same answer', async (t) => {
  const h = await startHub(t);
  const a = await h.request('POST', '/api/auth/login', { body: { code: '12' } });
  const b = await h.request('POST', '/api/auth/login', { body: { code: h.wrongCode() } });
  assert.equal(a.status, 401);
  assert.equal(a.text, b.text);
});

test('global lock after 20 failures from anywhere', async (t) => {
  const h = await startHub(t);
  const now = Date.now();
  for (let i = 0; i < 20; i++) h.hub.throttle.fail(`10.0.0.${i}`, now);
  const r = await h.request('POST', '/api/auth/login', { body: { code: h.currentCode() } });
  assert.equal(r.status, 429);
});

test('sign-in answers take a similar minimum time', async (t) => {
  const h = await startHub(t, { overrides: { loginMinMs: 150 } });
  const t0 = Date.now();
  await h.request('POST', '/api/auth/login', { body: { code: h.wrongCode() } });
  const failMs = Date.now() - t0;
  const t1 = Date.now();
  await h.login();
  const okMs = Date.now() - t1;
  assert.ok(failMs >= 140, `fail took ${failMs}`);
  assert.ok(okMs >= 140, `ok took ${okMs}`);
});

test('logout revokes the device', async (t) => {
  const h = await startHub(t);
  const { cookie, csrf } = await h.login();
  const r = await h.request('POST', '/api/auth/logout', { headers: { Cookie: cookie, 'X-CSRF-Token': csrf } });
  assert.equal(r.status, 204);
  assert.match(r.headers['set-cookie'][0], /Max-Age=0/);
  const after = await h.request('GET', '/api/devices', { headers: { Cookie: cookie } });
  assert.equal(after.status, 401);
});

test('lock signs out every device and replaces the code secret', async (t) => {
  const h = await startHub(t);
  const a = h.makeDevice('control');
  const b = h.makeDevice('view');
  const before = fs.readFileSync(dataPath(h.config, 'secret'), 'utf8');
  const r = await h.as(a, 'POST', '/api/lock');
  assert.equal(r.status, 204);
  assert.notEqual(fs.readFileSync(dataPath(h.config, 'secret'), 'utf8'), before);
  assert.equal((await h.as(a, 'GET', '/api/devices')).status, 401);
  assert.equal((await h.as(b, 'GET', '/api/devices')).status, 401);
  // the new secret works
  const { res } = await h.login();
  assert.equal(res.status, 200);
});

test('the cookie outlives the device by a day, and a device past its 90 days is refused all the same', async (t) => {
  const h = await startHub(t);
  const s = await h.login('Desktop app', true);
  const life = h.config.devices.absoluteMs, DAY = 86400000;
  assert.equal(life, 90 * DAY);
  const maxAge = Number(/Max-Age=(\d+)/.exec(s.res.headers['set-cookie'][0])[1]);
  assert.equal(maxAge * 1000, life + DAY, 'the browser still sends the cookie on the day after');
  const real = h.hub.devices.now, t0 = real();
  t.after(() => { h.hub.devices.now = real; });
  // in use every 29 days, so only the 90 days can end it
  for (const d of [29, 58, 87]) {
    h.hub.devices.now = () => t0 + d * DAY;
    assert.equal((await h.as(s, 'GET', '/api/devices')).status, 200, 'day ' + d);
  }
  h.hub.devices.now = () => t0 + life + 60000; // the cookie is good for a day more, the device is not
  assert.equal((await h.as(s, 'GET', '/api/devices')).status, 401);
  assert.equal((await h.as(s, 'POST', '/api/devices/revoke-others', { body: {} })).status, 401);
  assert.deepEqual((await h.as(s, 'GET', '/api/auth/state')).json, { authenticated: false, expired: true });
  assert.equal(h.hub.devices.list().length, 0);
});

test('expired devices are refused (idle expiry enforced server-side)', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('control');
  const rec = h.hub.devices.get(d.id);
  rec.lastSeenAt = Date.now() - 31 * 24 * 3600 * 1000;
  assert.equal((await h.as(d, 'GET', '/api/devices')).status, 401);
  const e = h.makeDevice('control');
  h.hub.devices.get(e.id).createdAt = Date.now() - 91 * 24 * 3600 * 1000;
  assert.equal((await h.as(e, 'GET', '/api/devices')).status, 401, 'absolute expiry');
  // the desktop window may sign itself in again after a sign-in that ran out, never after a log-out
  assert.equal((await h.as(e, 'GET', '/api/auth/state')).json.expired, true);
  const f = h.makeDevice('control');
  assert.equal((await h.as(f, 'POST', '/api/auth/logout', { body: {} })).status, 204);
  const out = (await h.as(f, 'GET', '/api/auth/state')).json;
  assert.equal(out.authenticated, false);
  assert.equal('expired' in out, false);
});

test('non-loopback sign-in is held as pending until approved', async (t) => {
  const h = await startHub(t);
  h.makeDevice('control'); // not the first device
  const { device, token } = h.hub.devices.create({ name: 'Remote', ip: '192.168.1.5', userAgent: 'x', remember: true, loopback: false });
  assert.equal(device.pending, true);
  assert.equal(device.role, 'view');
  const cookie = `hub_session=${token}`;
  const s = await h.request('GET', '/api/auth/state', { headers: { Cookie: cookie } });
  assert.equal(s.json.authenticated, false);
  assert.equal(s.json.pending, true);
  assert.equal((await h.request('GET', '/api/sessions', { headers: { Cookie: cookie } })).status, 401);
  const r = await h.op('POST', '/op/approve', { body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.json.approved.id, device.id);
  assert.equal((await h.request('GET', '/api/sessions', { headers: { Cookie: cookie } })).status, 200);
});

test('audit log never contains the code, token or secrets', async (t) => {
  const h = await startHub(t);
  const code = h.currentCode();
  const { cookie } = await h.login();
  await h.request('POST', '/api/auth/login', { body: { code: h.wrongCode() } });
  const log = fs.readFileSync(dataPath(h.config, 'audit'), 'utf8');
  assert.ok(!log.includes(code));
  assert.ok(!log.includes(cookie.split('=')[1]));
  assert.ok(!log.includes(fs.readFileSync(dataPath(h.config, 'secret'), 'utf8').trim()));
  assert.ok(!log.includes(h.opKey()));
});

test('parallel sign-ins cannot bypass the lockout', async (t) => {
  const h = await startHub(t);
  let verified = 0;
  const realVerify = h.hub.verifier.verify.bind(h.hub.verifier);
  h.hub.verifier.verify = (...a) => { verified++; return realVerify(...a); };
  const tries = Array.from({ length: 30 }, () => h.request('POST', '/api/auth/login', { body: { code: h.wrongCode(), deviceName: 'x' } }));
  const results = await Promise.all(tries);
  assert.ok(verified <= 5, `verified ${verified}`);
  assert.equal(results.filter((r) => r.status === 401).length, verified);
  assert.equal(results.filter((r) => r.status === 429).length, 30 - verified);
  h.hub.verifier.lastUsedStep = -1;
  const good = await h.request('POST', '/api/auth/login', { body: { code: h.currentCode(), deviceName: 'x' } });
  assert.equal(good.status, 429, 'a correct code during a lock is refused');
  assert.equal(h.hub.devices.list().length, 0);
});

test('X-Hub-Background: a read is answered but is no activity; it opens nothing and does nothing on a POST', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('view');
  const rec = h.hub.devices.get(d.id);
  const mark = { 'X-Hub-Background': '1' };
  const old = Date.now() - 3600_000;
  rec.lastSeenAt = old;
  assert.equal((await h.as(d, 'GET', '/api/sessions', { headers: mark })).status, 200);
  assert.equal(rec.lastSeenAt, old);
  assert.equal((await h.as(d, 'GET', '/api/audit', { headers: mark })).status, 403, 'the role still counts');
  assert.equal((await h.request('GET', '/api/sessions', { headers: mark })).status, 401);
  assert.equal(rec.lastSeenAt > old, false);
  assert.equal((await h.as(d, 'POST', '/api/lock', { headers: { ...mark, 'X-CSRF-Token': 'x' } })).status, 403);
  assert.equal(rec.lastSeenAt > old, true, 'a POST is always activity');
  rec.lastSeenAt = Date.now() - 31 * 24 * 3600_000;
  assert.equal((await h.as(d, 'GET', '/api/sessions', { headers: mark })).status, 401);
});

test('a clock set back: sign-in says so, and that is no failed try', async (t) => {
  const h = await startHub(t);
  h.hub.verifier.lastUsedStep = Math.floor(Date.now() / 30000) + 100;
  for (let i = 0; i < 7; i++) {
    const r = await h.request('POST', '/api/auth/login', { body: { code: h.currentCode(), deviceName: 'PC' } });
    assert.equal(r.status, 409);
    assert.equal(r.json.error, 'clock_behind');
    assert.equal(r.headers['set-cookie'], undefined);
  }
  const { res } = await h.login(); // the clock is right again
  assert.equal(res.status, 200);
});

test('signed in again in another tab: the old tab\'s CSRF token is refused as "csrf", and /api/auth/state gives the new one', async (t) => {
  const h = await startHub(t);
  const one = await h.login();
  assert.equal((await h.request('POST', '/api/auth/logout', { headers: { Cookie: one.cookie, 'X-CSRF-Token': one.csrf } })).status, 204);
  const two = await h.login(); // the browser's tabs share this cookie
  const sync = (token) => h.request('POST', '/api/usage/refresh', { body: { account: 'main' }, headers: { Cookie: two.cookie, 'X-CSRF-Token': token } });
  const stale = await sync(one.csrf);
  assert.equal(stale.status, 403);
  assert.equal(stale.json.error, 'csrf');
  const fresh = (await h.request('GET', '/api/auth/state', { headers: { Cookie: two.cookie } })).json.csrfToken;
  assert.notEqual(fresh, one.csrf);
  assert.equal((await sync(fresh)).status, 200);
  assert.equal((await sync(one.csrf)).status, 403, 'the old token never works again');
});

test('an error inside the hub is a 500, never a 401: a page must not take it for a sign-out', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('control');
  const real = h.hub.devices.authenticate;
  h.hub.devices.authenticate = () => { throw new Error('disk'); };
  for (const url of ['/api/auth/state', '/api/sessions', '/']) assert.equal((await h.as(d, 'GET', url)).status, 500, url);
  h.hub.devices.authenticate = real;
  assert.equal((await h.as(d, 'GET', '/api/auth/state')).json.authenticated, true);
});

test('the device signed out to make room for a new one is in the security log', async (t) => {
  const h = await startHub(t, { overrides: { devices: { maxDevices: 2 } } });
  const a = h.makeDevice('control', 'Oldest');
  h.hub.devices.get(a.id).lastSeenAt -= 1000;
  h.makeDevice('control', 'Other');
  const { device } = await h.login('New');
  const e = h.hub.audit.read(10).entries.find((x) => x.event === 'device_revoked');
  assert.deepEqual([e.deviceId, e.detail], [device.id, { target: a.id, name: 'Oldest', reason: 'too_many_devices' }]);
});

/** Sign in as the hub's own window does: its cookie stays in memory (window: true), and it signs in at every start. */
async function windowLogin(h, extra = {}, headers = {}) {
  h.hub.verifier.lastUsedStep = -1;
  const r = await h.request('POST', '/api/auth/login', { headers, body: { code: h.currentCode(), deviceName: DESKTOP_NAME, remember: true, window: true, ...extra } });
  return { r, set: r.headers['set-cookie']?.[0] || '', cookie: (r.headers['set-cookie']?.[0] || '').split(';')[0], device: r.json?.device };
}

test('the hub\'s own window: a cookie with no lifetime, so no browser writes it to disk', async (t) => {
  const h = await startHub(t);
  const { r, set, device } = await windowLogin(h);
  assert.equal(r.status, 200);
  assert.match(set, /^hub_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict$/);
  assert.equal(h.hub.devices.get(device.id).remember, true); // the hub keeps it as long as a remembered one
  const bad = await h.request('POST', '/api/auth/login', { body: { code: h.currentCode(), deviceName: DESKTOP_NAME, window: 'yes' } });
  assert.equal(bad.status, 400);
});

test('the hub\'s own window signs in again: the same device goes on, its old token is refused', async (t) => {
  const h = await startHub(t);
  const other = h.makeDevice('control', 'Phone');
  const a = await windowLogin(h);
  h.hub.devices.setRole(a.device.id, 'answer');
  h.hub.devices.rename(a.device.id, 'My window');
  const b = await windowLogin(h);
  assert.equal(b.r.status, 200);
  assert.equal(b.device.id, a.device.id);
  assert.notEqual(b.cookie, a.cookie);
  const d = h.hub.devices.get(a.device.id);
  assert.deepEqual([d.role, d.name, d.desktop], ['answer', 'My window', true]);
  assert.equal(h.hub.devices.list().length, 2);
  const state = async (cookie) => (await h.request('GET', '/api/auth/state', { headers: { Cookie: cookie } })).json;
  assert.deepEqual(await state(a.cookie), { authenticated: false }); // and not `expired`: it may not sign itself in on that
  assert.equal((await state(b.cookie)).authenticated, true);
  assert.equal((await state(other.cookie)).authenticated, true);
  // the same while it still sends its old cookie (a page of it that is open), and after a restart of the hub's store
  const c = await windowLogin(h, {}, { Cookie: b.cookie });
  assert.equal(c.device.id, a.device.id);
  const stored = fs.readFileSync(dataPath(h.config, 'devices'), 'utf8');
  for (const x of [a, b, c]) assert.ok(!stored.includes(x.cookie.split('=')[1]));
  // logged out it is gone: the next start is a new device
  h.hub.devices.revoke(a.device.id);
  assert.notEqual((await windowLogin(h)).device.id, a.device.id);
});

test('only the hub\'s own window takes its device up again', async (t) => {
  const h = await startHub(t);
  const own = await windowLogin(h);
  const m = await windowLogin(h, { window: undefined }); // a browser that calls itself that
  assert.equal(m.r.status, 200);
  assert.notEqual(m.device.id, own.device.id);
  assert.equal(m.device.desktop, false);
  h.hub.verifier.lastUsedStep = -1;
  const wrong = await h.request('POST', '/api/auth/login', { body: { code: h.wrongCode(), deviceName: DESKTOP_NAME, remember: true, window: true } });
  assert.equal(wrong.status, 401);
  assert.equal((await h.request('GET', '/api/auth/state', { headers: { Cookie: own.cookie } })).json.authenticated, true);
});

test('a sign-in by hand in the window is the window\'s own device: no screen lock, and no second device after the next start', async (t) => {
  const h = await startHub(t);
  const boss = h.makeDevice('control', 'Phone');
  const first = await windowLogin(h);
  const signOut = await h.request('POST', '/api/auth/logout', { headers: { Cookie: first.cookie, 'X-CSRF-Token': first.r.json.csrfToken } });
  assert.equal(signOut.status, 204);
  // the form sends the browser's guessed name
  const hand = await windowLogin(h, { deviceName: 'Chrome on Windows', remember: false });
  assert.deepEqual([hand.r.status, hand.device.desktop, hand.device.name], [200, true, DESKTOP_NAME]);
  assert.ok(!/Max-Age|Expires/i.test(hand.set));
  const lock = await h.as(boss, 'POST', `/api/devices/${hand.device.id}`, { body: { lockMinutes: 5 } });
  assert.equal(lock.json.error, 'not_for_desktop');
  const self = await h.request('POST', '/api/screen/lock', { headers: { Cookie: hand.cookie, 'X-CSRF-Token': hand.r.json.csrfToken } });
  assert.equal(self.json.error, 'not_for_desktop');
  // closed and opened again: the same device; and by hand once more while it is there
  const again = await windowLogin(h);
  const more = await windowLogin(h, { deviceName: 'Chrome on Windows' });
  assert.deepEqual([again.device.id, more.device.id], [hand.device.id, hand.device.id]);
  assert.deepEqual(h.hub.devices.list().map((d) => d.id).sort(), [boss.id, hand.device.id].sort());
  // its role is the one it had, never a higher one
  h.hub.devices.setRole(hand.device.id, 'view');
  assert.equal((await windowLogin(h, { deviceName: 'Chrome on Windows' })).device.role, 'view');
});

test('from another address `window: true` gives nothing: no device taken over, no mark, it waits for approval', async (t) => {
  const h = await startHub(t);
  const own = await windowLogin(h);
  h.server.prependListener('connection', (s) => Object.defineProperty(s, 'remoteAddress', { value: '192.168.1.5' }));
  const { r } = await windowLogin(h);
  assert.deepEqual([r.status, r.json], [202, { pending: true }]);
  const [far] = h.hub.devices.pending();
  assert.deepEqual([far.lastIp, far.role, far.desktop, far.id === own.device.id], ['192.168.1.5', 'view', false, false]);
  assert.equal(h.hub.devices.desktopDevice().id, own.device.id);
  assert.equal(h.hub.devices.authenticate(own.cookie.split('=')[1])?.id, own.device.id); // still signed in
});

test('the security log says when the window\'s sign-in took the place of another, and whether that one was in use', async (t) => {
  const h = await startHub(t);
  const last = () => h.hub.audit.read(20).entries.filter((e) => e.event === 'login_ok').sort((a, b) => b.at - a.at)[0].detail;
  const a = await windowLogin(h);
  const plain = { name: DESKTOP_NAME, role: 'control', remember: true };
  assert.deepEqual(last(), plain);
  await windowLogin(h);
  assert.deepEqual(last(), { ...plain, renewed: true, replaced: 'in use' });
  h.hub.devices.get(a.device.id).lastSeenAt -= 6 * 60 * 1000;
  await windowLogin(h);
  assert.deepEqual(last(), { ...plain, renewed: true, replaced: 'idle' });
});

test('code --once --unused waits for the next code when this one was used', async (t) => {
  const h = await startHub(t);
  const cli = fileURLToPath(new URL('../../src/cli.js', import.meta.url));
  const run = (...args) => new Promise((resolve) => {
    const p = spawn(process.execPath, [cli, 'code', '--once', ...args], { env: { ...process.env, HUB_DATA_DIR: h.config.dataDir }, windowsHide: true });
    let out = '';
    p.stdout.on('data', (c) => { out += c; });
    p.on('close', () => resolve({ code: out.trim(), at: Date.now() }));
  });
  const step = () => Math.floor(Date.now() / 30000);
  const codes = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => h.currentCode((from + i) * 30000));
  // not used yet: at once
  let from = step();
  let got = await run('--unused');
  assert.ok(codes(from, step()).includes(got.code));
  // used: the next one, which the hub takes at the first try
  while (30000 - (Date.now() % 30000) < 8000) await new Promise((r) => setTimeout(r, 200)); // room to use it in its own step
  const used = await h.request('POST', '/api/auth/login', { body: { code: h.currentCode(), deviceName: 'a' } });
  assert.equal(used.status, 200);
  const last = h.hub.verifier.lastUsedStep;
  got = await run('--unused');
  assert.ok(Math.floor(got.at / 30000) > last);
  assert.ok(codes(last + 1, step()).includes(got.code));
  assert.equal((await h.request('POST', '/api/auth/login', { body: { code: got.code, deviceName: 'b' } })).status, 200);
  // the clock was put back far: no wait, the hub itself says so; and the file is only read
  const file = dataPath(h.config, 'devices');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const text = JSON.stringify({ ...data, totpLastStep: step() + 1000 });
  fs.writeFileSync(file, text);
  const t0 = Date.now();
  assert.match((await run('--unused')).code, /^\d{7}$/);
  assert.ok(Date.now() - t0 < 20000);
  fs.writeFileSync(file, '{damaged');
  assert.match((await run('--unused')).code, /^\d{7}$/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{damaged');
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((n) => n.includes('damaged')), []);
});

test('/api/auth/state tells the desktop app that this hub keeps its cookie in memory, whatever the state', async (t) => {
  const h = await startHub(t);
  const own = await windowLogin(h);
  for (const cookie of ['', own.cookie, 'hub_session=nonsense']) {
    const r = await h.request('GET', '/api/auth/state', { headers: cookie ? { Cookie: cookie } : {} });
    assert.equal(r.headers['x-hub-window'], '1', cookie.slice(0, 12));
  }
  assert.equal((await h.request('GET', '/login.html')).headers['x-hub-window'], undefined);
});
