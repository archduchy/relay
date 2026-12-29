// The `health` part of GET /api/sessions: restart needed, the operator, sign-in warnings, usage readings ending.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startHub, stubSessions, SID1, SID2 } from './helpers.js';
import { background, codeWatch, signinOf } from '../../src/health.js';
import { loadConfig } from '../../src/config.js';

const MIN = 60000;
const HOUR = 60 * MIN;

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-health-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const write = (root, rel, body) => {
  const f = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, body);
  return f;
};

test('a background value answers at once and is made again after 30 s at most', async () => {
  let t = 0;
  let made = 0;
  const v = background(async () => ++made, { now: () => t });
  assert.equal(v.get(), null);
  await v.idle();
  assert.equal(v.get(), 1);
  t = 29999;
  v.get();
  await v.idle();
  assert.equal(made, 1);
  t = 30000;
  assert.equal(v.get(), 1);
  await v.idle();
  assert.equal(v.get(), 2);
  const bad = background(() => { throw new Error('no'); }, { now: () => t });
  bad.get();
  await bad.idle();
  assert.equal(bad.get(), null);
});

test('restart: only changed content, new and removed files count', async (t) => {
  const src = path.join(tmp(t), 'src');
  const a = write(src, 'a.js', 'one');
  write(src, 'http/b.js', 'two');
  const code = codeWatch(src);
  assert.deepEqual(await code.changed(), { needed: false, files: [] });
  fs.utimesSync(a, new Date(), new Date(Date.now() - HOUR)); // touched, same content
  assert.deepEqual(await code.changed(), { needed: false, files: [] });
  fs.writeFileSync(a, 'six'); // same size
  fs.utimesSync(a, new Date(), new Date(Date.now() - 2 * HOUR));
  write(src, 'c.js', 'new');
  fs.rmSync(path.join(src, 'http', 'b.js'));
  assert.deepEqual(await code.changed(), { needed: true, files: ['src/a.js', 'src/c.js', 'src/http/b.js'] });
  fs.writeFileSync(a, 'one');
  assert.deepEqual((await code.changed()).files, ['src/c.js', 'src/http/b.js']);
  assert.equal(codeWatch(path.join(src, 'nothing')).known, false);
  assert.equal(await codeWatch(path.join(src, 'nothing')).changed(), null);
});

test('signin: the last 24 h of wrong codes and new devices; a broken log says so', () => {
  const now = 100 * HOUR;
  const e = (event, at, detail = null) => ({ event, at, detail });
  const entries = [
    e('login_ok', now - HOUR), e('device_pending', now - 2 * HOUR), e('login_fail', now - 3 * HOUR, { reason: 'bad_code' }),
    e('away_fail', now - 4 * HOUR, { reason: 'bad_code' }), e('revert_fail', now - 5 * HOUR, { reason: 'damaged' }),
    e('device_renamed', now - 1), e('login_ok', now - 25 * HOUR), e('login_fail', now - 25 * HOUR, { reason: 'bad_code' }),
  ];
  assert.deepEqual(signinOf({ chainOk: true, entries }, now), { wrongCodes: 2, newDevices: 2, desktop: 0, logBroken: false, lastAt: now - HOUR });
  assert.deepEqual(signinOf({ chainOk: false, entries: [] }, now), { wrongCodes: 0, newDevices: 0, desktop: 0, logBroken: true, lastAt: 0 });
});

const liveSessions = (operator) => ({
  ...stubSessions(),
  scanSessions: async () => ({
    generatedAt: 1,
    sessions: [{ id: SID1, account: 'account3', flag: 'idle', contextTokens: 1200, contextLimit: 240000 }, { id: SID2, account: 'main', flag: 'idle' }],
  }),
  ...(operator ? { operatorSession: () => SID1 } : {}),
});

const sample = (at, p) => JSON.stringify({ version: 2, samples: [{ t: at, u: { sd: p, fh: 3 } }] });
const stamp = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
/** An account whose paused poll resumed `ago` ms before `now`, with a fresh sample. */
function account(root, n, now, ago, percent = 40) {
  write(root, `Claude-Account${n}/plan-usage-history.json`, sample(now - 5 * MIN, percent));
  write(root, `Claude-Account${n}/logs/main.log`, `${stamp(now - ago)} [info] [plan-usage] background poll resumed\n`);
}

async function hub(t, { operator = true, root = tmp(t), now = () => Date.now(), src = null } = {}) {
  const code = src || path.join(tmp(t), 'src');
  if (!src) write(code, 'a.js', 'one');
  const h = await startHub(t, { sessions: liveSessions(operator), now, overrides: { usage: { root }, health: { codeDir: code } } });
  const dev = h.makeDevice();
  const health = async (who = dev) => (await h.as(who, 'GET', '/api/sessions')).json.health;
  const settled = async (who = dev) => { await health(who); await h.hub.health.idle(); return health(who); };
  return { h, dev, health, settled };
}

test('health in the poll: nothing is waited for, then every part', async (t) => {
  const start = Math.floor(Date.now() / 1000) * 1000;
  let clock = start;
  const root = tmp(t);
  account(root, 3, start, 24 * HOUR - 30 * MIN, 85); // stops in 30 min
  account(root, 2, start, 2 * HOUR); // stops in 22 h
  const { h, health, settled } = await hub(t, { root, now: () => clock });
  const first = await health();
  assert.deepEqual(first, { restart: { needed: false, files: [] }, operator: null, signin: null, readings: null });
  await h.hub.health.idle();
  let got = await settled();
  assert.deepEqual(got.readings, [{ account: 'account3', label: 'Account 3', stopsAt: start + 30 * MIN }]);
  assert.equal(got.operator, null); // not attached
  h.hub.outbox.heartbeat();
  got = await health();
  assert.deepEqual(got.operator, { sessionId: SID1, contextTokens: 1200, contextLimit: 240000, account: 'account3', usage: 85 });
  assert.equal(got.signin.wrongCodes, 0);
  await h.request('POST', '/api/auth/login', { body: { code: h.wrongCode() } });
  assert.equal((await health()).signin.wrongCodes, 0); // kept for 30 s
  clock += 30000;
  got = await settled();
  assert.equal(got.signin.wrongCodes, 1);
  assert.ok(got.signin.lastAt > 0);
  clock += 31 * MIN; // the app has stopped by now
  got = await settled();
  assert.deepEqual(got.readings, []);
  clock += 25 * HOUR;
  got = await settled();
  assert.equal(got.signin.wrongCodes, 0);
});

test('a view device gets no sign-in figures; no operator session known gives null', async (t) => {
  const { h, settled } = await hub(t, { operator: false });
  h.hub.outbox.heartbeat();
  const view = await settled(h.makeDevice('view'));
  assert.equal(view.signin, null);
  assert.equal(view.operator, null);
  assert.ok(Array.isArray(view.readings));
  assert.ok(view.restart);
});

test('sign-in warning: a sign-in under the desktop window\'s name counts like any other and is told apart', () => {
  const now = 100 * HOUR;
  const own = { event: 'login_ok', at: now - HOUR, ip: '127.0.0.1', detail: { name: 'Desktop app' } };
  const seen = (e) => { const r = signinOf({ chainOk: true, entries: [e] }, now); return [r.newDevices, r.desktop]; };
  assert.deepEqual(seen(own), [1, 1]);
  assert.deepEqual(seen({ ...own, event: 'device_pending' }), [1, 1]);
  assert.deepEqual(seen({ ...own, detail: { name: 'Edge' } }), [1, 0]);
});

test('parts without a page are off: the board says null for health and asks the scan for no more than it shows', async (t) => {
  const off = { ready: { work: false, health: false } };
  assert.deepEqual(loadConfig({}, off).ready, off.ready);
  const asked = [];
  const h = await startHub(t, {
    sessions: { ...stubSessions(), scanSessions: async (o) => { asked.push(o.work); return { generatedAt: 1, sessions: [] }; } },
    overrides: off,
  });
  const r = await h.as(h.makeDevice(), 'GET', '/api/sessions');
  assert.equal(r.status, 200);
  assert.equal(r.json.health, null);
  assert.deepEqual([...new Set(asked)], [false]);
});
