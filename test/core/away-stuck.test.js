// "Away until" (G34), stuck times per folder (F17), "ready to leave" (G33) and history sizes (G40).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startHub, stubSessions, SID1, SID2 } from './helpers.js';
import { dataPath } from '../../src/config.js';
import { StuckStore } from '../../src/stuck.js';
import { hookInstalled } from '../../src/health.js';
import { mainsSleepSeconds, runPowercfg, POWERCFG_ARGS } from '../../src/powercfg.js';

const MIN = 60000;
const HOUR = 60 * MIN;

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-away-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('away until: only shortens; too long, too short and past are refused before the code is used', async (t) => {
  let clock = Date.now();
  const h = await startHub(t, { now: () => clock });
  const dev = h.makeDevice();
  const code = h.currentCode();
  const arm = (until, c = code) => h.as(dev, 'POST', '/api/away', { body: { on: true, code: c, until } });
  for (const until of [clock + 4 * MIN, clock - HOUR, clock + 12 * HOUR + MIN, 'soon', 1.5]) {
    const r = await arm(until);
    assert.equal(r.status, 400, String(until));
    assert.equal(r.json.error, 'bad_until');
  }
  const until = clock + 2 * HOUR;
  const r = await arm(until); // the same code still works: none of the refusals used it
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.away, { on: true, until });
  assert.deepEqual((await h.as(dev, 'GET', '/api/prompts')).json.away, { on: true, until });
  clock = until;
  assert.deepEqual((await h.as(dev, 'GET', '/api/prompts')).json.away, { on: false, until: null });
  const wrong = await arm(clock + HOUR, h.wrongCode());
  assert.equal(wrong.status, 401);
  h.hub.verifier.lastUsedStep = -1;
  const whole = await arm(null, h.currentCode());
  assert.equal(whole.json.away.until, clock + 12 * HOUR);
});

test('stuck times: per folder, without case and with either slash; kept, and a damaged file set aside', async (t) => {
  const file = path.join(tmp(t), 'stuck.json');
  const s = new StuckStore(file, { warn: () => {} });
  assert.equal(s.msFor('D:\\a'), 10 * MIN);
  assert.equal(s.set(null, 20), true);
  assert.equal(s.set('D:\\Claude\\Fx', 60), true);
  assert.equal(s.set('d:/claude/fx/', 60), false);
  assert.equal(s.msFor('d:/CLAUDE/fx'), 60 * MIN);
  assert.equal(s.msFor('D:\\other'), 20 * MIN);
  const again = new StuckStore(file);
  assert.equal(again.msFor('D:\\claude\\fx\\'), 60 * MIN);
  assert.equal(again.set('D:/claude/fx', null), true);
  assert.equal(again.msFor('D:\\claude\\fx'), 20 * MIN);
  again.set(null, 10);
  assert.deepEqual(again.view(), { minutes: 10, standard: 10, folders: [] });
  fs.writeFileSync(file, '{not json');
  const warned = [];
  const damaged = new StuckStore(file, { warn: (m) => warned.push(m) });
  assert.equal(damaged.msFor('D:\\a'), 10 * MIN);
  assert.equal(warned.length, 1);
  assert.ok(fs.readdirSync(path.dirname(file)).some((n) => n.startsWith('stuck.json.damaged-')));
  damaged.set(null, 5);
  assert.equal(damaged.msFor('x'), 5 * MIN);
});

test('stuck route: control changes, view reads; the scan is given the folder times; audit', async (t) => {
  let asked;
  const sessions = { ...stubSessions(), scanSessions: async (opts) => { asked = opts; return { generatedAt: 1, sessions: [] }; } };
  const h = await startHub(t, { sessions });
  const dev = h.makeDevice();
  const view = h.makeDevice('view');
  const post = (body, who = dev) => h.as(who, 'POST', '/api/stuck', { body });
  assert.equal((await post({ folder: null, minutes: 30 }, view)).status, 403);
  for (const [body, code] of [
    [{ folder: null, minutes: 2 }, 'bad_minutes'], [{ folder: null, minutes: 241 }, 'bad_minutes'], [{ folder: null, minutes: 3.5 }, 'bad_minutes'],
    [{ folder: null }, 'bad_minutes'], [{ minutes: 5 }, 'bad_folder'], [{ folder: 'relative', minutes: 5 }, 'bad_folder'], [{ folder: 'D:\\a\nb', minutes: 5 }, 'bad_folder'],
  ]) assert.equal((await post(body)).json.error, code, JSON.stringify(body));
  const r = await post({ folder: 'D:\\claude\\fx', minutes: 90 });
  assert.deepEqual(r.json, { minutes: 10, standard: 10, folders: [{ folder: 'D:\\claude\\fx', minutes: 90 }] });
  assert.deepEqual((await h.as(view, 'GET', '/api/stuck')).json, r.json);
  await post({ folder: 'D:\\claude\\fx', minutes: 90 }); // no change, no line
  await h.as(dev, 'GET', '/api/sessions');
  assert.equal(asked.stuckMs('d:/claude/FX'), 90 * MIN);
  assert.equal(asked.stuckMs('D:\\else'), 10 * MIN);
  const log = fs.readFileSync(dataPath(h.config, 'audit'), 'utf8').split('\n').filter((l) => l.includes('stuck_changed'));
  assert.equal(log.length, 1);
  assert.deepEqual(JSON.parse(log[0]).detail, { folder: 'D:\\claude\\fx', minutes: 90 });
});

const HOOK = [{ hooks: [{ type: 'command', command: 'node "D:/x/src/hook-client.js"' }] }];

test('hook block: only yes, no or unknown', async (t) => {
  const file = path.join(tmp(t), 'settings.json');
  assert.equal(await hookInstalled(file), false); // no file
  const set = (v) => fs.writeFileSync(file, typeof v === 'string' ? v : JSON.stringify(v));
  set('{ "env": { "KEY": "private" ');
  assert.equal(await hookInstalled(file), null);
  set({ hooks: { PermissionRequest: HOOK } });
  assert.equal(await hookInstalled(file), false);
  set({ hooks: { PreToolUse: HOOK } });
  assert.equal(await hookInstalled(file), false);
  set({ hooks: { PermissionRequest: HOOK, PreToolUse: [{ matcher: 'AskUserQuestion', ...HOOK[0] }] } });
  assert.equal(await hookInstalled(file), true);
  set({});
  assert.equal(await hookInstalled(file), false);
});

const power = (ac, dc) => `GUID: x\n Kleinste: 0x00000000\n Grootste: 0xffffffff\n Stap: 0x00000001\n Netstroom: ${ac}\n Accu: ${dc}\n`;

test('powercfg: the numbers only, a fixed argument list, null when it fails', async () => {
  assert.equal(mainsSleepSeconds(power('0x00000708', '0x0000012c')), 1800);
  assert.equal(mainsSleepSeconds(power('0x00000000', '0x0000012c')), 0);
  assert.equal(mainsSleepSeconds('0x00000000 0xffffffff 0x00000001'), null);
  assert.equal(mainsSleepSeconds(null), null);
  let call;
  assert.equal(await runPowercfg((exe, args, opts, cb) => { call = { exe, args, opts }; cb(new Error('no'), ''); }), null);
  assert.deepEqual(call.args, POWERCFG_ARGS);
  assert.equal(call.args[0], '/query');
  assert.equal(call.opts.windowsHide, true);
  assert.ok(call.opts.timeout > 0);
  assert.equal(await runPowercfg(() => { throw new Error('spawn'); }), null);
});

test('ready to leave: the five items, for control devices only', async (t) => {
  let clock = Date.now();
  const settingsFile = path.join(tmp(t), 'settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify({ env: { SECRET: 'do-not-send' }, hooks: { PermissionRequest: HOOK, PreToolUse: HOOK } }));
  let output = power('0x00000000', '0x00000000');
  let need = null;
  const root = tmp(t);
  fs.mkdirSync(path.join(root, 'Claude-Account3'));
  fs.writeFileSync(path.join(root, 'Claude-Account3', 'plan-usage-history.json'), JSON.stringify({ version: 2, samples: [{ t: clock, u: { sd: 92 } }] }));
  const sessions = { ...stubSessions(), scanSessions: async () => ({ generatedAt: 1, sessions: [{ id: SID1, account: 'main', need }, { id: SID2, account: 'main' }] }) };
  const h = await startHub(t, { sessions, now: () => clock, overrides: { usage: { root }, health: { settingsFile, powercfg: () => { if (output === null) throw new Error('failed'); return output; } } } });
  const dev = h.makeDevice();
  assert.equal((await h.as(h.makeDevice('view'), 'GET', '/api/away/check')).status, 403);
  const check = async () => {
    const r = await h.as(dev, 'GET', '/api/away/check');
    assert.equal(r.status, 200);
    assert.doesNotMatch(r.text, /do-not-send|hook-client/);
    return Object.fromEntries(r.json.items.map((i) => [i.id, i]));
  };
  let got = await check();
  assert.deepEqual(Object.keys(got), ['hook', 'operator', 'sleep', 'usage', 'prompts']);
  assert.deepEqual([got.hook.ok, got.operator.ok, got.sleep.ok, got.usage.ok, got.prompts.ok], [true, false, true, false, true]);
  assert.match(got.usage.text, /Account 3 \(92%\)/);
  h.hub.outbox.heartbeat();
  need = 'box';
  output = power('0x00000708', '0x0');
  got = await check();
  assert.equal(got.sleep.ok, true); // kept for a minute
  clock += MIN;
  got = await check();
  assert.deepEqual([got.operator.ok, got.sleep.ok, got.prompts.ok], [true, false, false]);
  assert.match(got.sleep.text, /30 min/);
  need = 'slow';
  output = null;
  clock += MIN;
  fs.writeFileSync(settingsFile, 'broken');
  got = await check();
  assert.deepEqual([got.hook.ok, got.sleep.ok, got.prompts.ok], [null, null, null]);
});

test('histories: kept 10 min, shared by both roles, and empty without a reader', async (t) => {
  let clock = 1000;
  let made = 0;
  const h = await startHub(t, { now: () => clock, sessions: { ...stubSessions(), readHistories: async () => ({ at: clock, projects: [], largest: [], n: ++made }) } });
  const view = h.makeDevice('view');
  const get = async () => (await h.as(view, 'GET', '/api/histories')).json;
  assert.equal((await get()).n, 1);
  clock += 10 * MIN - 1;
  assert.equal((await get()).n, 1);
  clock += 1;
  assert.equal((await get()).n, 2);
  assert.equal((await h.request('GET', '/api/histories')).status, 401);
  const bare = await startHub(t);
  assert.deepEqual((await bare.as(bare.makeDevice(), 'GET', '/api/histories')).json.projects, []);
});
