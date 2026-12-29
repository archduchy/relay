import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { UsageStore, readHistoryFile, historyFiles } from '../../src/usage.js';
import { startHub, stubSessions } from './helpers.js';
import { buildStaticMap } from '../../src/http/static.js';

const PUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');
const A2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const A4 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

/** A clock the test moves by hand. */
function fakeClock(start = Date.parse('2026-12-20T12:00:00Z')) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-usage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeHistory(root, n, content, { packaged = false } = {}) {
  const base = packaged ? path.join(root, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Local') : root;
  const dir = path.join(base, `Claude-Account${n}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plan-usage-history.json'), typeof content === 'string' ? content : JSON.stringify(content));
}

const ORG = '0f0f0f0f-1111-4222-8333-444444444444';

/** data/usage.json as the hub kept it: readings from before 2026-12-21, only ever read now. */
function saveLive(dir, accounts) {
  const file = path.join(dir, 'usage.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, accounts }));
  return file;
}

/** Idle and working sessions the old Refresh would have asked. */
function usageSessions() {
  const base = stubSessions();
  return {
    ...base,
    scanSessions: async () => {
      const snap = await base.scanSessions();
      snap.sessions.push(
        { id: A2, title: 'Idle', account: 'account2', accountLabel: 'Account 2', cwd: 'D:\\a', flag: 'idle', contextTokens: 20000, contextLimit: 240000, permissionMode: 'auto', parentId: null },
        { id: A4, title: 'Busy', account: 'account4', accountLabel: 'Account 4', cwd: 'D:\\b', flag: 'working', contextTokens: 1000, parentId: null },
      );
      return snap;
    },
  };
}

// ------------------------------------------------------------------ store

test('store: a newer saved reading wins over the app file; stale after 6 hours', async (t) => {
  const root = tmpDir(t);
  let now = Date.parse('2026-12-20T12:00:00Z');
  writeHistory(root, 2, { version: 2, samples: [{ t: now - 3600000, org: ORG, u: { sd: 50, fh: 12 } }] });
  const fromFile = await new UsageStore({ root }, { now: () => now }).get('account2');
  assert.equal(fromFile.source, 'app_file');
  assert.equal(fromFile.label, 'Account 2');
  assert.equal(fromFile.plan, null);
  assert.deepEqual(fromFile.windows, [{ label: 'Weekly · all models', percentUsed: 50, resetsAt: null }, { label: '5-hour', percentUsed: 12, resetsAt: null }]);
  assert.equal(fromFile.stale, false);
  assert.ok(!JSON.stringify(fromFile).includes(ORG), 'org id never exposed');
  assert.ok(!JSON.stringify(fromFile).includes(root), 'path never exposed');

  const liveFile = saveLive(root, { account2: { plan: 'Ultra', readAt: new Date(now).toISOString(), windows: [{ label: 'Weekly · all models', percentUsed: 47, resetsAt: '2026-12-24T00:00:00.000Z' }], extraUsage: { enabled: false } } });
  const store = new UsageStore({ root, liveFile }, { now: () => now });
  const live = await store.get('account2');
  assert.equal(live.source, 'live');
  assert.equal(live.plan, 'Ultra');
  assert.equal(live.windows[0].percentUsed, 47);
  now += 6 * 3600000 + 1;
  assert.equal((await store.get('account2')).stale, true);

  const main = await store.get('main');
  assert.deepEqual(main, { id: 'main', label: 'Main account', plan: null, windows: [], extraUsage: null, readAt: null, source: null, stale: false });
});

test('app file: newest sample, packaged folder, cache, damaged and oversized files', async (t) => {
  const root = tmpDir(t);
  let now = Date.parse('2026-12-20T12:00:00Z');
  const t1 = Date.parse('2026-12-18T10:00:00Z');
  const t2 = Date.parse('2026-12-18T11:00:00Z');
  writeHistory(root, 3, { version: 2, samples: [{ t: t2, org: ORG, u: { sd: 61 } }, { t: t1, org: ORG, u: { sd: 40, fh: 5 } }, { t: t2 + 5, u: {} }, null, { t: 'x', u: { sd: 1 } }] }, { packaged: true });
  writeHistory(root, 4, '{"version":2,"samples":[{"t":');
  writeHistory(root, 5, JSON.stringify({ version: 2, samples: [{ t: t1, u: { sd: 9 } }], pad: 'x'.repeat(300 * 1024) }));
  const store = new UsageStore({ root, cacheMs: 60000 }, { now: () => now });

  const a3 = await store.get('account3');
  assert.equal(a3.source, 'app_file');
  assert.equal(a3.readAt, new Date(t2).toISOString());
  assert.deepEqual(a3.windows, [{ label: 'Weekly · all models', percentUsed: 61, resetsAt: null }], 'no fh in the newest sample');
  assert.equal(a3.stale, true);
  assert.equal((await store.get('account4')).source, null, 'damaged file tolerated');
  assert.equal((await store.get('account5')).source, null, 'oversized file skipped');
  assert.equal((await store.get('account2')).source, null, 'missing file tolerated');
  assert.equal(await readHistoryFile(path.join(root, 'nope.json')), null);
  assert.deepEqual(historyFiles(root, 'main'), [], 'no file for the main account');

  // cached for 60 s
  writeHistory(root, 2, { version: 2, samples: [{ t: t2, u: { sd: 70 } }] });
  assert.equal((await store.get('account2')).source, null, 'still the cached miss');
  now += 60001;
  assert.equal((await store.get('account2')).windows[0].percentUsed, 70);
});

// ------------------------------------------------------------------ routes

test('GET /api/usage: signed in only; every account in board order', async (t) => {
  const root = tmpDir(t);
  writeHistory(root, 2, { version: 2, samples: [{ t: Date.now() - 1000, org: ORG, u: { sd: 50, fh: 12 } }] });
  const h = await startHub(t, { sessions: usageSessions(), overrides: { usage: { root } } });
  assert.equal((await h.request('GET', '/api/usage')).status, 401);
  const view = h.makeDevice('view');
  const r = await h.as(view, 'GET', '/api/usage');
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json).sort(), ['accounts', 'generatedAt'], 'no pending asks, waits or readers any more');
  assert.deepEqual(r.json.accounts.map((a) => a.id), ['main', 'account2', 'account3', 'account4', 'account5']);
  const a2 = r.json.accounts[1];
  assert.equal(a2.source, 'app_file');
  assert.equal(a2.windows[0].percentUsed, 50);
  assert.equal('reader' in a2, false);
  assert.equal(r.json.accounts[0].readAt, null);
  assert.deepEqual(r.json.accounts[0].windows, []);
  assert.ok(Number.isFinite(r.json.generatedAt));
});

test('POST /api/usage/refresh: guards, then reads the file again past the cache and answers at once', async (t) => {
  const root = tmpDir(t);
  const now = fakeClock();
  const sample = (sd) => writeHistory(root, 2, { version: 2, samples: [{ t: now() - 1000, u: { sd } }] });
  sample(50);
  const h = await startHub(t, { sessions: usageSessions(), now, overrides: { usage: { root } } });
  const ctl = h.makeDevice('control');
  const view = h.makeDevice('view');
  const refresh = (account = 'account2') => h.as(ctl, 'POST', '/api/usage/refresh', { body: { account } });
  assert.equal((await h.request('POST', '/api/usage/refresh', { body: { account: 'account2' } })).status, 401);
  assert.equal((await h.as(view, 'POST', '/api/usage/refresh', { body: { account: 'account2' } })).status, 403);
  const noCsrf = await h.as(ctl, 'POST', '/api/usage/refresh', { body: { account: 'account2' }, headers: { 'X-CSRF-Token': 'bad' } });
  assert.equal(noCsrf.status, 403);
  assert.equal(noCsrf.json.error, 'csrf');
  for (const account of ['account9', 'x', 7, undefined]) {
    const r = await refresh(account === undefined ? null : account);
    assert.equal(r.status, 400, String(account));
    assert.equal(r.json.error, 'unknown_account');
  }

  assert.equal((await h.as(ctl, 'GET', '/api/usage')).json.accounts[1].windows[0].percentUsed, 50);
  sample(63);
  assert.equal((await h.as(ctl, 'GET', '/api/usage')).json.accounts[1].windows[0].percentUsed, 50, 'cached for a minute');
  const r = await refresh();
  assert.equal(r.status, 200);
  assert.equal(r.json.reading.windows[0].percentUsed, 63);

  // one refresh a second per account; spamming writes one audit line; the others have their own second
  now.advance(400);
  const cool = await refresh();
  assert.equal(cool.status, 429);
  assert.deepEqual(cool.json, { error: 'cooldown', retryAfterSec: 1 });
  assert.equal(cool.headers['retry-after'], '1');
  assert.equal((await refresh()).status, 429);
  const audits = (await h.as(ctl, 'GET', '/api/audit')).json.entries.filter((e) => e.event === 'usage_refresh_cooldown');
  assert.equal(audits.length, 1);
  assert.equal((await refresh('account5')).status, 200, 'an account with nothing recorded answers too');
  now.advance(601);
  assert.equal((await refresh()).status, 200);
});

test('the Usage tab: its own page, served signed-in only, and Refresh all wired to refreshAll (read the page script)', () => {
  const js = fs.readFileSync(path.join(PUB, 'js', 'usage.js'), 'utf8');
  assert.match(js, /\$\('usage-all'\)\.addEventListener\('click', refreshAll\)/);
  const html = fs.readFileSync(path.join(PUB, 'usage.html'), 'utf8');
  assert.match(html, /<body class="page-usage">/);
  assert.match(html, /<script type="module" src="\/js\/usage\.js"/);
  const map = buildStaticMap(PUB);
  assert.equal(map.get('/usage.html').public, false, 'only for a signed-in device');
  // every page carries the same four tabs, in the same order
  for (const page of ['index.html', 'usage.html', 'devices.html', 'audit.html']) {
    const tabs = [...fs.readFileSync(path.join(PUB, page), 'utf8').matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => m[2]);
    assert.deepEqual(tabs, ['Usage', 'Board', 'Devices', 'Security log'], page);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(PUB, 'js', 'board.js'), 'utf8'), /refreshUsage|usage-strip/, 'usage left the board');
});

test('saved readings are read at start with the time they were taken; damaged or future entries are dropped', async (t) => {
  const dir = tmpDir(t);
  const now = Date.parse('2026-12-20T14:59:00Z');
  const liveFile = saveLive(dir, { account2: { plan: 'Max', readAt: '2026-12-20T12:00:00.000Z', windows: [{ label: '5-hour', percentUsed: 12, resetsAt: '2026-12-20T15:00:00.000Z' }], extraUsage: { enabled: false } } });
  const before = fs.readFileSync(liveFile, 'utf8');
  const r = await new UsageStore({ liveFile }, { now: () => now }).get('account2');
  assert.equal(r.source, 'live');
  assert.equal(r.plan, 'Max');
  assert.equal(r.readAt, '2026-12-20T12:00:00.000Z', 'keeps the time it was read');
  assert.deepEqual(r.windows, [{ label: '5-hour', percentUsed: 12, resetsAt: '2026-12-20T15:00:00.000Z' }]);
  assert.equal(fs.readFileSync(liveFile, 'utf8'), before, 'never written');

  fs.writeFileSync(liveFile, JSON.stringify({ version: 1, accounts: {
    account4: { readAt: '2027-06-01T00:00:00.000Z', windows: [{ label: '5-hour', percentUsed: 1, resetsAt: null }] },
    account5: { readAt: '2026-12-20T10:00:00.000Z', windows: [{ label: 7, percentUsed: 1 }] },
    'bad id': { readAt: '2026-12-20T10:00:00.000Z', windows: [{ label: 'x', percentUsed: 1, resetsAt: null }] },
    main: { readAt: '2026-12-20T10:00:00.000Z', plan: 'Pro', windows: [{ label: 'Weekly · all models', percentUsed: 140, resetsAt: null }] },
  } }));
  const c = new UsageStore({ liveFile }, { now: () => now });
  assert.equal((await c.get('account4')).source, null, 'a reading from the future is dropped');
  assert.equal((await c.get('account5')).source, null, 'a damaged entry is dropped');
  assert.equal((await c.get('main')).windows[0].percentUsed, 100, 'clamped again on load');
  fs.writeFileSync(liveFile, '{"version":1,');
  let warned = 0;
  const d = new UsageStore({ liveFile }, { now: () => now, warn: () => { warned++; } });
  assert.equal(d.live.size, 0);
  assert.equal(warned, 1);
});

test('store: a newer app-file sample wins over an older saved reading, which still gives the plan and a reset ahead', async (t) => {
  const root = tmpDir(t);
  const now = Date.parse('2026-12-20T12:00:00Z');
  const liveFile = saveLive(root, { account2: { plan: 'Max', readAt: new Date(now - 2 * 3600000).toISOString(), windows: [
    { label: '5-hour', percentUsed: 5, resetsAt: '2026-12-20T11:00:00.000Z' },
    { label: 'Weekly · all models', percentUsed: 30, resetsAt: '2026-12-24T00:00:00.000Z' },
  ] } });
  writeHistory(root, 2, { version: 2, samples: [{ t: now - 60000, u: { sd: 33, fh: 1 } }] });
  const r = await new UsageStore({ root, liveFile }, { now: () => now }).get('account2');
  assert.equal(r.source, 'app_file');
  assert.equal(r.plan, 'Max');
  assert.deepEqual(r.windows, [
    { label: 'Weekly · all models', percentUsed: 33, resetsAt: '2026-12-24T00:00:00.000Z' },
    { label: '5-hour', percentUsed: 1, resetsAt: null }, // its last known reset has passed: not made up
  ]);
});

// ------------------------------------------------------------------ limits the newest source leaves out

const HOUR = 3600000, DAY = 24 * HOUR;
const FABLE = 'Weekly · Fable';
/** Account 2: the app's record (no Fable limit in it) newer than a saved reading that has one. */
function twoSources(t, { savedAgo = HOUR, fable = { percentUsed: 44, resetsAt: null }, hist = null, windows = null, u = { sd: 33, fh: 1 } } = {}) {
  const root = tmpDir(t);
  const now = Date.parse('2026-12-20T12:00:00Z');
  const iso = (ms) => new Date(ms).toISOString();
  const liveFile = saveLive(root, { account2: { plan: 'Max', readAt: iso(now - savedAgo), windows: windows || [
    { label: 'Weekly · all models', percentUsed: 30, resetsAt: null }, { label: FABLE, ...fable }] } });
  const histFile = path.join(root, 'usage-history.json');
  if (hist) fs.writeFileSync(histFile, JSON.stringify({ version: 1, accounts: { account2: hist } }));
  writeHistory(root, 2, { version: 2, samples: [{ t: now - 60000, u }] });
  const store = new UsageStore({ root, liveFile, histFile }, { now: () => now });
  return { now, iso, store, get: () => store.get('account2') };
}
const byLabel = (r, label) => r.windows.find((w) => w.label === label);

test('a limit the newest source lacks keeps its last saved figure, marked older with its own time', async (t) => {
  const s = twoSources(t, { fable: { percentUsed: 44, resetsAt: '2026-12-24T00:00:00.000Z' } });
  const r = await s.get();
  assert.equal(r.source, 'app_file');
  assert.equal(r.readAt, s.iso(s.now - 60000), 'the tile keeps the newest time');
  assert.deepEqual(r.windows.map((w) => w.label), ['Weekly · all models', '5-hour', FABLE]);
  assert.deepEqual(byLabel(r, FABLE), { label: FABLE, percentUsed: 44, resetsAt: '2026-12-24T00:00:00.000Z', older: true, readAt: s.iso(s.now - HOUR) });
  assert.deepEqual(byLabel(r, 'Weekly · all models'), { label: 'Weekly · all models', percentUsed: 33, resetsAt: null }, 'the newest figure is not marked');
});

test('an older figure whose reset has passed, or that is older than its limit is long, is never given as a figure', async (t) => {
  const reset = twoSources(t, { fable: { percentUsed: 91, resetsAt: '2026-12-20T11:59:00.000Z' } });
  const a = await reset.get();
  assert.deepEqual(byLabel(a, FABLE), { label: FABLE, percentUsed: null, resetsAt: null, older: true, readAt: reset.iso(reset.now - HOUR) });
  assert.equal(FABLE in a.estimates, false, 'nothing is estimated from it');

  const old = await twoSources(t, { savedAgo: 7 * DAY, fable: { percentUsed: 91, resetsAt: null } }).get();
  assert.equal(byLabel(old, FABLE).percentUsed, null, 'a weekly figure a week old');
  const young = await twoSources(t, { savedAgo: 7 * DAY - 1000, fable: { percentUsed: 91, resetsAt: null } }).get();
  assert.equal(byLabel(young, FABLE).percentUsed, 91);

  // the 5-hour limit is outdated after 5 hours, while the weekly one from the same reading still counts
  const w = [{ label: '5-hour', percentUsed: 80, resetsAt: null }, { label: FABLE, percentUsed: 20, resetsAt: null }];
  const five = await twoSources(t, { savedAgo: 5 * HOUR, windows: w, u: { sd: 33 } }).get();
  assert.equal(byLabel(five, '5-hour').percentUsed, null);
  assert.equal(byLabel(five, FABLE).percentUsed, 20);
  const four = await twoSources(t, { savedAgo: 4 * HOUR, windows: w, u: { sd: 33 } }).get();
  assert.equal(byLabel(four, '5-hour').percentUsed, 80);
});

test('a limit only the kept history has comes from its newest point; one the account never had is not made up', async (t) => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  const only = [{ label: 'Weekly · all models', percentUsed: 30, resetsAt: null }];
  const hist = { 'weekly · fable': [{ t: now - 5 * HOUR, p: 10, r: null }, { t: now - 3 * HOUR, p: 12.5, r: now + DAY }], '5-hour': [{ t: now - 2 * HOUR, p: 70, r: null }] };
  const s = twoSources(t, { windows: only, hist });
  const r = await s.get();
  assert.deepEqual(byLabel(r, FABLE), { label: FABLE, percentUsed: 12.5, resetsAt: s.iso(now + DAY), older: true, readAt: s.iso(now - 3 * HOUR) });
  assert.deepEqual(byLabel(r, '5-hour'), { label: '5-hour', percentUsed: 1, resetsAt: null }, 'the newest source has this one');
  assert.equal(r.windows.length, 3);
  // the saved reading comes before the history
  const both = await twoSources(t, { hist }).get();
  assert.equal(byLabel(both, FABLE).percentUsed, 44);
  const none = await twoSources(t, { windows: only }).get();
  assert.equal(byLabel(none, FABLE), undefined);
  // outdated history, and a damaged reset time
  const past = await twoSources(t, { windows: only, hist: { 'weekly · fable': [{ t: now - 7.5 * DAY, p: 91, r: null }] } }).get();
  assert.equal(byLabel(past, FABLE).percentUsed, null);
  const bad = await twoSources(t, { windows: only, hist: { 'weekly · fable': [{ t: now - HOUR, p: 5, r: 1e300 }] } }).get();
  assert.equal(byLabel(bad, FABLE).resetsAt, null);
});

test('the estimate of an older figure counts from that figure\'s own time', async (t) => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  // 40 % ten hours before the figure, 60 % at the figure (2 h ago): 2 % an hour, so 100 % is 20 h after the figure
  const s = twoSources(t, { savedAgo: 2 * HOUR, fable: { percentUsed: 60, resetsAt: '2026-12-24T00:00:00.000Z' }, hist: { 'weekly · fable': [{ t: now - 12 * HOUR, p: 40, r: null }] } });
  const e = (await s.get()).estimates[FABLE];
  assert.equal(e.state, 'projected');
  assert.equal(e.readAt, s.iso(now - 2 * HOUR));
  assert.equal(e.hitAt, s.iso(now + 18 * HOUR));
  // too old to project from, though the tile's newest reading is a minute old
  const old = await twoSources(t, { savedAgo: 13 * HOUR }).get();
  assert.equal(old.estimates[FABLE].state, 'too_old');
  assert.notEqual(old.estimates['Weekly · all models'].state, 'too_old');
});

test('a saved reading that is the newest source also keeps limits only the history knows', async (t) => {
  const root = tmpDir(t);
  const now = Date.parse('2026-12-20T12:00:00Z');
  const liveFile = saveLive(root, { main: { plan: 'Max', readAt: new Date(now - HOUR).toISOString(), windows: [{ label: '5-hour', percentUsed: 5, resetsAt: null }] } });
  const histFile = path.join(root, 'usage-history.json');
  fs.writeFileSync(histFile, JSON.stringify({ version: 1, accounts: { main: { 'weekly · all models': [{ t: now - DAY, p: 40, r: null }] } } }));
  const r = await new UsageStore({ root, liveFile, histFile }, { now: () => now }).get('main');
  assert.equal(r.source, 'live');
  assert.deepEqual(r.windows.map((w) => [w.label, w.percentUsed, !!w.older]), [['5-hour', 5, false], ['Weekly · all models', 40, true]]);
});

test('a limit that has started over since its figure gives no share; its estimate says so', async (t) => {
  const root = tmpDir(t);
  const now = Date.parse('2026-12-20T12:00:00Z');
  const iso = (x) => new Date(x).toISOString();
  const liveFile = saveLive(root, { main: { plan: 'Max', readAt: iso(now - HOUR), windows: [
    { label: '5-hour', percentUsed: 81, resetsAt: iso(now - 60000) }, { label: 'Weekly · all models', percentUsed: 40, resetsAt: iso(now + DAY) }] } });
  const r = await new UsageStore({ root, liveFile }, { now: () => now }).get('main');
  assert.deepEqual(r.windows.map((w) => w.percentUsed), [null, 40]);
  assert.equal(r.windows[0].resetsAt, iso(now - 60000), 'the page can still say that it has reset');
  assert.equal(r.estimates['5-hour'].state, 'reset_since');
});

test('store: no source shows a figure from before a reset, or one older than its limit is long', async (t) => {
  const H = 3600000;
  const now = Date.parse('2026-12-20T12:00:00Z');
  const get = async (n, samples, live) => {
    const root = tmpDir(t);
    if (samples) writeHistory(root, n, { version: 2, samples });
    const liveFile = live ? saveLive(root, { [`account${n}`]: live }) : undefined;
    const r = await new UsageStore({ root, liveFile }, { now: () => now }).get(`account${n}`);
    return { r, w: Object.fromEntries(r.windows.map((x) => [x.label, x.percentUsed])), state: (l) => r.estimates[l]?.state };
  };
  // the app stopped recording 6 h ago: the 5-hour figure is over, the weekly one is not
  const a = await get(2, [{ t: now - 6 * H, u: { sd: 40, fh: 100 } }]);
  assert.equal(a.r.source, 'app_file');
  assert.deepEqual(a.w, { 'Weekly · all models': 40, '5-hour': null });
  assert.equal(a.state('5-hour'), 'too_old');
  // 8 days ago: neither
  const b = await get(2, [{ t: now - 8 * 24 * H, u: { sd: 100, fh: 42 } }]);
  assert.deepEqual(b.w, { 'Weekly · all models': null, '5-hour': null });
  assert.equal(b.state('Weekly · all models'), 'too_old');
  // the saved reading, with and without a known reset
  const c = await get(4, null, { plan: 'Max', readAt: new Date(now - 2 * H).toISOString(), windows: [
    { label: '5-hour', percentUsed: 100, resetsAt: new Date(now - H).toISOString() },
    { label: 'Weekly · all models', percentUsed: 100, resetsAt: new Date(now + H).toISOString() },
  ] });
  assert.equal(c.r.source, 'live');
  assert.deepEqual(c.w, { '5-hour': null, 'Weekly · all models': 100 });
  assert.equal(c.state('5-hour'), 'reset_since');
  assert.equal(c.state('Weekly · all models'), 'full');
  const d = await get(4, null, { plan: 'Max', readAt: new Date(now - 5 * H).toISOString(), windows: [{ label: '5-hour', percentUsed: 42, resetsAt: null }] });
  assert.deepEqual(d.w, { '5-hour': null });
  // a fresh one stays
  const e = await get(2, [{ t: now - H, u: { fh: 42 } }]);
  assert.deepEqual(e.w, { '5-hour': 42 });
});

test('store: an app-file figure taken before a known reset is no figure once that reset has passed', async (t) => {
  const root = tmpDir(t);
  const start = Date.parse('2026-12-20T12:00:00Z'), reset = start + 5 * HOUR;
  const iso = (x) => new Date(x).toISOString();
  const weekly = 'Weekly · all models';
  const liveFile = saveLive(root, { account4: { plan: 'Max', readAt: iso(start - DAY), windows: [{ label: weekly, percentUsed: 82, resetsAt: iso(reset) }] } });
  writeHistory(root, 4, { version: 2, samples: [{ t: start, u: { sd: 82 } }] });
  let now = reset - 1000;
  const store = new UsageStore({ root, liveFile }, { now: () => now });
  const before = await store.get('account4');
  assert.equal(before.source, 'app_file');
  assert.deepEqual(byLabel(before, weekly), { label: weekly, percentUsed: 82, resetsAt: iso(reset) }, 'still counts up to the reset');
  now = reset;
  const after = await store.get('account4');
  assert.deepEqual(byLabel(after, weekly), { label: weekly, percentUsed: null, resetsAt: iso(reset) }, 'the page can say that it has reset');
  assert.equal(after.estimates[weekly].state, 'reset_since');
  // the first sample after the reset counts again, and no next reset is made up
  writeHistory(root, 4, { version: 2, samples: [{ t: start, u: { sd: 82 } }, { t: reset + HOUR, u: { sd: 3 } }] });
  now = reset + 2 * HOUR;
  store.fresh('account4');
  assert.deepEqual(byLabel(await store.get('account4'), weekly), { label: weekly, percentUsed: 3, resetsAt: null });
});

test('a reading written by `cli.js usage <account>` while the hub runs shows without a restart; a damaged file changes nothing', async (t) => {
  const h = await startHub(t);
  const dev = h.makeDevice('view');
  const tile = async (id) => (await h.as(dev, 'GET', '/api/usage')).json.accounts.find((a) => a.id === id);
  assert.deepEqual((await tile('account3')).windows, []);
  const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'cli.js');
  const write = (account, percentUsed) => spawnSync(process.execPath, [cli, 'usage', account], {
    env: { ...process.env, HUB_DATA_DIR: h.config.dataDir }, encoding: 'utf8', windowsHide: true,
    input: JSON.stringify({ plan: 'Max', windows: [{ label: '5-hour', percentUsed, resetsAt: new Date(Date.now() + 3600000).toISOString() }] }) });
  for (const p of [12, 34]) {
    const r = write('account3', p);
    assert.equal(r.stdout.trim(), 'Usage recorded for account3.', r.stderr);
    const got = await tile('account3');
    assert.deepEqual([got.plan, got.windows[0].percentUsed, got.stale], ['Max', p, false]);
  }
  assert.equal(write('auto', 50).status, 1);
  fs.writeFileSync(path.join(h.config.dataDir, 'usage.json'), '{"version":1,');
  assert.equal((await tile('account3')).windows[0].percentUsed, 34);
});
