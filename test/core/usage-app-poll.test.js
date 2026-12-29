// The Claude app's own usage record, read without prompting any session: every window key of
// plan-usage-history.json, the reading's age, and whether that app's background poll is paused
// (from the [plan-usage] lines of its logs/main.log). Fixtures only; never the real account folders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UsageStore, readHistoryFile, readPollState, logFiles } from '../../src/usage.js';

const ORG = '0f0f0f0f-1111-4222-8333-444444444444';
const MIN = 60000;
const NOW = Date.parse('2026-12-20T12:00:00Z');

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-usage-poll-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function accountDir(root, account) {
  return account === 'main' ? path.join(root, 'Claude') : path.join(root, `Claude-Account${account.replace('account', '')}`);
}

function writeHistory(root, account, content) {
  const dir = accountDir(root, account);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plan-usage-history.json'), typeof content === 'string' ? content : JSON.stringify(content));
}

/** The app writes local time: "YYYY-MM-DD HH:MM:SS [level] message". */
function stamp(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
const CONFIG = '[info] [plan-usage] config: poll requires tray open within 86400000ms';
const PAUSED = '[info] [plan-usage] background poll paused: tray not opened recently';
const RESUMED = '[info] [plan-usage] background poll resumed';

function writeLog(root, account, lines, { pad = 0 } = {}) {
  const dir = path.join(accountDir(root, account), 'logs');
  fs.mkdirSync(dir, { recursive: true });
  const body = lines.map(([ms, msg]) => `${stamp(ms)} ${msg}`).join('\n') + '\n';
  const filler = pad ? `${stamp(NOW - 3 * 24 * 3600000)} [info] filler ${'x'.repeat(200)}\n`.repeat(Math.ceil(pad / 230)) : '';
  fs.writeFileSync(path.join(dir, 'main.log'), filler + body);
  return path.join(dir, 'main.log');
}

// ------------------------------------------------------------------ every window

test('app file: every window key of the newest sample, labelled like the app', async (t) => {
  const root = tmpDir(t);
  writeHistory(root, 'account2', {
    version: 2,
    samples: [
      { t: NOW - 3 * 3600000, org: ORG, u: { sd: 10, fh: 99, so: 1 } },
      { t: NOW - 2 * 3600000, org: ORG, u: { sd: 50, fh: 12, so: 30, sn: 40, oa: 2, cw: 3, om: 4, op: 5, xu: 6.25, zz: 7, sd2: 'x' } },
    ],
  });
  const r = await readHistoryFile(path.join(accountDir(root, 'account2'), 'plan-usage-history.json'));
  assert.deepEqual(r.windows, [
    { label: 'Weekly · all models', percentUsed: 50, resetsAt: null },
    { label: '5-hour', percentUsed: 12, resetsAt: null },
    { label: 'Weekly · Opus', percentUsed: 30, resetsAt: null },
    { label: 'Weekly · Sonnet', percentUsed: 40, resetsAt: null },
    { label: 'Weekly · OAuth apps', percentUsed: 2, resetsAt: null },
    { label: 'Weekly · Cowork', percentUsed: 3, resetsAt: null },
    { label: 'Weekly · Claude Design', percentUsed: 4, resetsAt: null },
    { label: 'Claude Design grant', percentUsed: 5, resetsAt: null },
    { label: 'Extra usage', percentUsed: 6.3, resetsAt: null },
  ], 'unknown keys are ignored; order is fixed');
  assert.equal(r.readAt, new Date(NOW - 2 * 3600000).toISOString());
});

test('app file: a window missing from the newest sample is not carried over from an older one', async (t) => {
  // The app writes a whole snapshot per sample; a key it leaves out has no figure right now.
  const root = tmpDir(t);
  writeHistory(root, 'account4', { version: 2, samples: [{ t: NOW - 20 * 24 * 3600000, u: { sd: 10, fh: 100 } }, { t: NOW - 3600000, u: { sd: 66 } }] });
  const r = await readHistoryFile(path.join(accountDir(root, 'account4'), 'plan-usage-history.json'));
  assert.deepEqual(r.windows.map((w) => w.label), ['Weekly · all models']);
});

test('app file: null utilisations are skipped and the old version-1 file is still read', async (t) => {
  const root = tmpDir(t);
  writeHistory(root, 'account3', { version: 2, samples: [{ t: NOW - MIN, u: { sd: null, fh: 7, so: null } }] });
  const a3 = await readHistoryFile(path.join(accountDir(root, 'account3'), 'plan-usage-history.json'));
  assert.deepEqual(a3.windows, [{ label: '5-hour', percentUsed: 7, resetsAt: null }]);
  writeHistory(root, 'account5', { version: 1, samples: [{ t: NOW - 2 * MIN, fh: null, sd: 33 }, { t: NOW - 3 * MIN, fh: 1, sd: 2 }] });
  const a5 = await readHistoryFile(path.join(accountDir(root, 'account5'), 'plan-usage-history.json'));
  assert.deepEqual(a5.windows, [{ label: 'Weekly · all models', percentUsed: 33, resetsAt: null }]);
  assert.equal(a5.readAt, new Date(NOW - 2 * MIN).toISOString());
});

// ------------------------------------------------------------------ age

test('store: the reading reports its age; a newer saved reading still wins, an older one does not', async (t) => {
  const root = tmpDir(t);
  let now = NOW;
  writeHistory(root, 'account2', { version: 2, samples: [{ t: NOW - 2 * 24 * 3600000, org: ORG, u: { sd: 50 } }] });
  let store = new UsageStore({ root, cacheMs: 0 }, { now: () => now });
  const fromFile = await store.get('account2');
  assert.equal(fromFile.source, 'app_file');
  assert.equal(fromFile.ageSec, 2 * 24 * 3600);
  assert.equal(fromFile.stale, true);

  const liveFile = path.join(root, 'usage.json');
  fs.writeFileSync(liveFile, JSON.stringify({ version: 1, accounts: { account2: { plan: 'Max', readAt: new Date(now).toISOString(), windows: [{ label: '5-hour', percentUsed: 9, resetsAt: null }] } } }));
  store = new UsageStore({ root, cacheMs: 0, liveFile }, { now: () => now });
  now += 90000;
  const live = await store.get('account2');
  assert.equal(live.source, 'live');
  assert.equal(live.ageSec, 90);

  // the app file catches up later: it is newer, so it wins
  writeHistory(root, 'account2', { version: 2, samples: [{ t: now - 1000, org: ORG, u: { sd: 51, fh: 9 } }] });
  const caught = await store.get('account2');
  assert.equal(caught.source, 'app_file');
  assert.equal(caught.ageSec, 1);
  assert.equal(caught.windows.length, 2);

  const none = await store.get('account5');
  assert.equal(none.readAt, null);
  assert.equal('ageSec' in none, false, 'no reading, no age');
});

// ------------------------------------------------------------------ poll state

test('log files: account folders, packaged copies, and the main account under Claude\\logs', () => {
  const root = path.join('X:', 'local');
  assert.deepEqual(logFiles(root, 'main'), [path.join(root, 'Claude', 'logs', 'main.log'), path.join(root, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Local', 'Claude', 'logs', 'main.log')]);
  assert.deepEqual(logFiles(root, 'account3'), [path.join(root, 'Claude-Account3', 'logs', 'main.log'), path.join(root, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Local', 'Claude-Account3', 'logs', 'main.log')]);
  assert.deepEqual(logFiles(root, '../x'), []);
  assert.deepEqual(logFiles(null, 'account2'), []);
});

test('poll state from the log: paused, resumed, restarted, and a long log read from the end', async (t) => {
  const root = tmpDir(t);
  const pausedAt = NOW - 44 * 3600000;
  const f2 = writeLog(root, 'account2', [[NOW - 45 * 3600000, CONFIG], [pausedAt, PAUSED], [NOW - 3600000, '[info] [other] unrelated line']], { pad: 3 * 1024 * 1024 });
  assert.deepEqual(await readPollState([f2], { nowMs: NOW }), { event: 'paused', at: new Date(Math.floor(pausedAt / 1000) * 1000).toISOString() });

  const f3 = writeLog(root, 'account3', [[NOW - 50 * MIN, PAUSED], [NOW - 10 * MIN, RESUMED]]);
  assert.equal((await readPollState([f3], { nowMs: NOW })).event, 'resumed');

  // the app restarted after the pause: polling runs until its next check
  const f4 = writeLog(root, 'account4', [[NOW - 5 * 3600000, PAUSED], [NOW - 2 * 3600000, CONFIG]]);
  assert.equal((await readPollState([f4], { nowMs: NOW })).event, 'started');

  const f5 = writeLog(root, 'account5', [[NOW - MIN, '[info] nothing about usage']]);
  assert.equal(await readPollState([f5], { nowMs: NOW }), null);
  assert.equal(await readPollState([path.join(root, 'missing.log')], { nowMs: NOW }), null);

  // a pause line further back than the scan limit is not found; within it, it is
  const far = path.join(root, 'far.log');
  const noise = `${stamp(NOW - 3600000)} [info] [other] ${'y'.repeat(200)}\n`.repeat(1000); // ~230 kB after the pause
  fs.writeFileSync(far, `${stamp(pausedAt)} ${PAUSED}\n${noise}`);
  assert.equal(await readPollState([far], { nowMs: NOW, maxBytes: 64 * 1024 }), null);
  assert.equal((await readPollState([far], { nowMs: NOW })).event, 'paused');
});

test('store: appPoll paused with a plain message, and nothing from the log leaks out', async (t) => {
  const root = tmpDir(t);
  const pausedAt = NOW - 44 * 3600000;
  writeHistory(root, 'account2', { version: 2, samples: [{ t: pausedAt - 15 * MIN, org: ORG, u: { sd: 50 } }] });
  writeLog(root, 'account2', [[pausedAt - 30 * MIN, '[info] [oauth] token sk-ant-oat01-SECRETSECRET user C:\\Users\\someone\\x'], [pausedAt, PAUSED]]);
  const store = new UsageStore({ root }, { now: () => NOW });
  const a2 = await store.get('account2');
  assert.equal(a2.appPoll.state, 'paused');
  assert.equal(a2.appPoll.since, new Date(Math.floor(pausedAt / 1000) * 1000).toISOString());
  assert.match(a2.appPoll.message, /stopped updating/);
  assert.match(a2.appPoll.message, /tray icon once a day/);
  assert.match(a2.appPoll.message, /Account 2/);
  assert.deepEqual(Object.keys(a2.appPoll).sort(), ['message', 'since', 'state']);
  const text = JSON.stringify(a2);
  for (const bad of ['SECRET', 'someone', 'oauth', 'plan-usage', root, ORG, 'main.log']) assert.ok(!text.includes(bad), `no ${bad} in the answer`);
});

test('store: running only when the log and the file agree; otherwise no appPoll at all', async (t) => {
  const root = tmpDir(t);
  // started 2 h ago, never paused, file fresh → running
  writeHistory(root, 'account3', { version: 2, samples: [{ t: NOW - 10 * MIN, u: { sd: 8 } }] });
  writeLog(root, 'account3', [[NOW - 2 * 3600000, CONFIG]]);
  // resumed, but the file has not moved for 5 h → cannot tell
  writeHistory(root, 'account4', { version: 2, samples: [{ t: NOW - 5 * 3600000, u: { sd: 66 } }] });
  writeLog(root, 'account4', [[NOW - 4 * 3600000, RESUMED]]);
  // started 5 min ago after a pause → too early to tell
  writeHistory(root, 'account5', { version: 2, samples: [{ t: NOW - 3 * 24 * 3600000, u: { sd: 95 } }] });
  writeLog(root, 'account5', [[NOW - 4 * 24 * 3600000, PAUSED], [NOW - 5 * MIN, CONFIG]]);
  // main: a log but no history file anywhere
  writeLog(root, 'main', [[NOW - 3600000, CONFIG]]);
  const store = new UsageStore({ root }, { now: () => NOW });
  assert.deepEqual((await store.get('account3')).appPoll, { state: 'running', since: null, message: null });
  assert.equal('appPoll' in (await store.get('account4')), false);
  assert.equal('appPoll' in (await store.get('account5')), false);
  assert.equal('appPoll' in (await store.get('main')), false);
  assert.equal('appPoll' in (await store.get('account2')), false, 'no folder at all');
});

test('store: poll state is cached like the file and re-read after the cache time', async (t) => {
  const root = tmpDir(t);
  let now = NOW;
  writeHistory(root, 'account2', { version: 2, samples: [{ t: NOW - 3 * 3600000, u: { sd: 1 } }] });
  writeLog(root, 'account2', [[NOW - 2 * 3600000, PAUSED]]);
  const store = new UsageStore({ root, cacheMs: 60000 }, { now: () => now });
  assert.equal((await store.get('account2')).appPoll.state, 'paused');
  writeHistory(root, 'account2', { version: 2, samples: [{ t: NOW - MIN, u: { sd: 2 } }] });
  writeLog(root, 'account2', [[NOW - 2 * 3600000, PAUSED], [NOW - 2 * MIN, RESUMED]]);
  assert.equal((await store.get('account2')).appPoll.state, 'paused', 'still cached');
  now += 60001;
  assert.equal((await store.get('account2')).appPoll.state, 'running');
});
