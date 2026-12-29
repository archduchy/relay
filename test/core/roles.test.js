import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DeviceStore, roleAllows, roleOf } from '../../src/auth/devices.js';
import { dataPath } from '../../src/config.js';
import { startHub, SID1 } from './helpers.js';
import { ROUTES, sample } from './routes.js';

test('a view device is refused on control routes but can read the board', async (t) => {
  const h = await startHub(t);
  h.makeDevice('control');
  const v = h.makeDevice('view');
  const other = h.makeDevice('control', 'Other');
  h.hub.outbox.heartbeat();
  const control = [
    ['POST', `/api/devices/${other.id}`, { name: 'x' }],
    ['POST', `/api/devices/${other.id}/revoke`],
    ['POST', `/api/devices/${other.id}/approve`],
    ['POST', '/api/devices/revoke-others'],
    ['POST', '/api/lock'],
    ['POST', `/api/sessions/${SID1}/reply`, { text: 'hi' }],
    ['POST', '/api/sessions/new', { cwd: 'D:\\x', prompt: 'hi' }],
    ['POST', '/api/operator/ask', { text: 'hi' }],
    ['GET', '/api/audit'],
  ];
  for (const [m, p, body] of control) {
    const r = await h.as(v, m, p, { body });
    assert.equal(r.status, 403, `${m} ${p}`);
    assert.equal(r.json.error, 'forbidden');
  }
  for (const p of ['/api/sessions', `/api/sessions/${SID1}/messages`, '/api/devices', '/api/outbox', '/api/operator/chat']) {
    assert.equal((await h.as(v, 'GET', p)).status, 200, p);
  }
  // a view device may log itself out
  assert.equal((await h.as(v, 'POST', `/api/devices/${v.id}/revoke`)).status, 204);
  assert.equal((await h.as(v, 'GET', '/api/sessions')).status, 401);
});

test('revoking a device takes effect on its very next request', async (t) => {
  const h = await startHub(t);
  const a = h.makeDevice('control');
  const b = h.makeDevice('control');
  assert.equal((await h.as(b, 'GET', '/api/devices')).status, 200);
  assert.equal((await h.as(a, 'POST', `/api/devices/${b.id}/revoke`)).status, 204);
  assert.equal((await h.as(b, 'GET', '/api/devices')).status, 401);
  assert.equal((await h.as(a, 'GET', '/api/devices')).status, 200);
});

test('revoke-others keeps only the current device', async (t) => {
  const h = await startHub(t);
  const a = h.makeDevice('control');
  const b = h.makeDevice('view');
  const c = h.makeDevice('control');
  const r = await h.as(a, 'POST', '/api/devices/revoke-others');
  assert.equal(r.status, 200);
  assert.equal(r.json.revoked, 2);
  assert.equal((await h.as(b, 'GET', '/api/devices')).status, 401);
  assert.equal((await h.as(c, 'GET', '/api/devices')).status, 401);
  const list = await h.as(a, 'GET', '/api/devices');
  assert.equal(list.json.devices.length, 1);
  assert.equal(list.json.devices[0].current, true);
});

test('rename and role change; the last control device cannot be demoted', async (t) => {
  const h = await startHub(t);
  const a = h.makeDevice('control');
  const b = h.makeDevice('control');
  const r = await h.as(a, 'POST', `/api/devices/${b.id}`, { body: { name: 'Tablet', role: 'view' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.name, 'Tablet');
  assert.equal(r.json.role, 'view');
  const keys = Object.keys(r.json).sort();
  assert.deepEqual(keys, ['createdAt', 'current', 'desktop', 'expiresAt', 'id', 'lastIp', 'lastSeenAt', 'lockMinutes', 'locked', 'name', 'pending', 'role', 'userAgent']);
  const last = await h.as(a, 'POST', `/api/devices/${a.id}`, { body: { role: 'view' } });
  assert.equal(last.status, 400);
  assert.equal(last.json.error, 'last_control');
  assert.equal((await h.as(a, 'POST', '/api/devices/AAAAAAAAAAAAAAAA', { body: { name: 'x' } })).status, 404);
});

test('sessions board groups by account and counts flags', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('control');
  const r = await h.as(d, 'GET', '/api/sessions');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.counts, { live: 3, needsYou: 1, working: 1, idle: 1, stuck: 0, nearFull: 1, prompts: 0 });
  assert.deepEqual(r.json.accounts.map((a) => a.id), ['main', 'account3']);
  assert.equal(r.json.accounts[1].label, 'Account 3');
  assert.deepEqual(r.json.operator, { attached: false, lastSeenAt: null });
  const m = await h.as(d, 'GET', `/api/sessions/${SID1}/messages?limit=5`);
  assert.equal(m.json.messages[0].limit, 5);
  assert.equal((await h.as(d, 'GET', `/api/sessions/${SID1}/messages?limit=abc`)).status, 400);
  assert.equal((await h.as(d, 'GET', '/api/sessions/..%2f..%2fx/messages')).status, 400);
});

test('every route has the role written down in routes.js, and there is no other route', async (t) => {
  const h = await startHub(t);
  const table = Object.fromEntries(h.hub.routes.map((r) => [`${r.method} /${r.parts.join('/')}`, r.opts.auth === 'device' ? r.opts.role : r.opts.auth]));
  assert.deepEqual(table, ROUTES);
});

test('every route against every role: refused below its role, never above it', async (t) => {
  const h = await startHub(t, { overrides: { health: { settingsFile: path.join(os.tmpdir(), 'hub-roles-none.json'), powercfg: async () => null } } });
  const RANK = { view: 1, answer: 2, control: 3 };
  const other = h.makeDevice('control', 'Other');
  for (const r of h.hub.routes) {
    const key = `${r.method} /${r.parts.join('/')}`;
    if (r.opts.auth === 'none') continue;
    for (const role of ['view', 'answer', 'control', 'admin']) {
      if (!h.hub.devices.get(other.id)) Object.assign(other, h.makeDevice('control', 'Other')); // the lock and "revoke others" took it
      const d = h.makeDevice(role);
      const need = ROUTES[key];
      const allowed = need === 'any' || (RANK[role] ?? 1) >= (need === 'control_or_self' ? 3 : RANK[need]);
      const res = await h.as(d, r.method, sample(r, other.id));
      if (allowed) assert.notEqual(res.status, 403, `${role} ${key}: ${res.text}`);
      else assert.deepEqual([res.status, res.json], [403, { error: 'forbidden' }], `${role} ${key}`);
      assert.notEqual(res.status, 401, `${role} ${key}`);
      assert.notEqual(res.status, 500, `${role} ${key}`);
      h.hub.devices.revoke(d.id);
    }
    const nobody = await h.request(r.method, sample(r, other.id));
    assert.equal(nobody.status, 401, 'signed out ' + key);
  }
});

test('an answer device replies, marks and takes back replies; everything else that acts is refused', async (t) => {
  const h = await startHub(t);
  const c = h.makeDevice('control');
  const a = h.makeDevice('answer');
  h.hub.outbox.heartbeat();
  const one = await h.as(a, 'POST', `/api/sessions/${SID1}/reply`, { body: { text: 'hi' } });
  assert.equal(one.status, 202);
  const two = await h.as(a, 'POST', '/api/replies', { body: { ids: [SID1], text: 'hi' } });
  assert.ok(two.json.results[0].id);
  assert.equal((await h.as(a, 'POST', `/api/sessions/${SID1}/marks`, { body: { pin: true } })).status, 200);
  assert.equal((await h.as(a, 'POST', `/api/outbox/${one.json.id}/cancel`)).status, 200);
  const fresh = await h.as(c, 'POST', '/api/sessions/new', { body: { cwd: 'D:\\x', prompt: 'hi' } });
  const ask = await h.as(c, 'POST', '/api/operator/ask', { body: { text: 'hi' } });
  for (const id of [fresh.json.id, ask.json.id]) assert.equal((await h.as(a, 'POST', `/api/outbox/${id}/cancel`)).status, 403);
  assert.equal((await h.as(a, 'POST', `/api/devices/${a.id}`, { body: { role: 'control' } })).status, 403);
  assert.equal((await h.as(a, 'POST', '/api/away', { body: { on: true, code: h.currentCode() } })).status, 403);
  assert.equal(h.hub.devices.get(a.id).role, 'answer');
  // made an answer device: its replies stay, a new session and a question it wrote are not sent any more
  const mine = await h.as(c, 'POST', `/api/sessions/${SID1}/reply`, { body: { text: 'stay' } });
  const boss = h.makeDevice('control');
  assert.equal((await h.as(boss, 'POST', `/api/devices/${c.id}`, { body: { role: 'answer' } })).json.role, 'answer');
  const status = (id) => h.hub.outbox.items.find((i) => i.id === id).status;
  assert.deepEqual([mine, fresh, ask].map((r) => status(r.json.id)), ['queued', 'failed', 'failed']);
  assert.match(fs.readFileSync(dataPath(h.config, 'audit'), 'utf8'), /"device_role".*"role":"answer"/);
});

test('the last control device stays one: neither answer nor an unknown role, which counts as view', async (t) => {
  const h = await startHub(t);
  const a = h.makeDevice('control');
  const b = h.makeDevice('answer');
  for (const role of ['view', 'answer', 'admin', null, ['control']]) {
    const r = await h.as(a, 'POST', `/api/devices/${a.id}`, { body: { role } });
    assert.deepEqual([r.status, r.json.error], [400, 'last_control'], String(role));
  }
  assert.equal(h.hub.devices.get(a.id).role, 'control');
  assert.equal((await h.as(a, 'POST', `/api/devices/${b.id}`, { body: { role: 'Control' } })).json.role, 'view');
});

test('made smaller while a request was under way: nothing is done', async (t) => {
  const h = await startHub(t);
  h.hub.outbox.heartbeat();
  const a = h.makeDevice('answer');
  const scan = h.sessions.scanSessions;
  h.sessions.scanSessions = async (o) => { h.hub.devices.setRole(a.id, 'view'); return scan(o); };
  assert.equal((await h.as(a, 'POST', `/api/sessions/${SID1}/reply`, { body: { text: 'x' } })).status, 401);
  assert.equal(h.hub.outbox.items.length, 0);
});

test('a role changed in the file by hand is view only', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-roles-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'devices.json');
  const roles = ['admin', 'CONTROL', ['control'], { toString: 'control' }, null, 3, 'constructor', undefined, 'answer', 'control'];
  const now = 1e12;
  fs.writeFileSync(file, JSON.stringify({ version: 1, everCreated: true, devices: roles.map((role, i) => ({
    id: String(i).padStart(16, 'A'), tokenHash: String(i).padStart(64, '0'), name: 'x', role, createdAt: now, lastSeenAt: now })) }));
  const s = new DeviceStore(file, { idleMs: 1e9, absoluteMs: 1e9 }, { now: () => now });
  assert.deepEqual([...s.devices.values()].map((d) => d.role), [...Array(8).fill('view'), 'answer', 'control']);
  assert.equal(s.activeControlCount(), 1);
  assert.equal(roleOf('admin'), 'view');
  for (const need of [undefined, null, 'admin', 'control_or_self']) assert.equal(roleAllows('control', need), false);
  assert.equal(roleAllows('admin', 'answer'), false);
});

test('a held prompt: an answer device may answer it (owner, 2026-12-23) unless the config says no; its Away and codes never', async (t) => {
  for (const on of [false, true]) {
    const h = await startHub(t, on ? {} : { overrides: { prompts: { answerDevices: false } } });
    const c = h.makeDevice('control');
    const a = h.makeDevice('answer');
    const v = h.makeDevice('view');
    const decide = (d, id) => h.as(d, 'POST', `/api/prompts/${id}/decision`, { body: { decision: 'allow' } });
    const hold = () => h.op('POST', '/hook/ask', { body: { event: 'PermissionRequest', sessionId: SID1, toolName: 'Bash', toolInput: { command: 'ls' }, cwd: 'D:\\x' } });
    assert.equal((await hold()).status, 204, 'Away is off: nothing is held, for nobody');
    assert.equal((await h.as(a, 'POST', '/api/away', { body: { on: true, code: h.currentCode() } })).status, 403);
    assert.equal((await h.as(c, 'POST', '/api/away', { body: { on: true, code: h.currentCode() } })).status, 200);
    const id = (await hold()).json.id;
    assert.ok(id);
    assert.equal((await decide(v, id)).status, 403);
    assert.equal((await decide(a, id)).status, on ? 204 : 403);
    assert.equal((await decide(c, id)).status, on ? 409 : 204, on ? 'answered already' : 'still open for a control device');
    const can = async (d) => (await h.as(d, 'GET', '/api/auth/state')).json.device.canDecide;
    assert.deepEqual([await can(c), await can(a), await can(v)], [true, on, false]);
  }
});
