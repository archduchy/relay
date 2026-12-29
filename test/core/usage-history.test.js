// GET /api/usage/history (src/usage-history.js): the figures over time from made-up files, thinned without losing
// a peak or a reset.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUsageHistory, thin, MAX_POINTS } from '../../src/usage-history.js';
import { startHub } from './helpers.js';

const H = 3600000;
const DAY = 24 * H;
const NOW = Date.now();

function files(t, app = [], kept = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-hist-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'apps');
  const appFile = path.join(root, 'Claude-Account3', 'plan-usage-history.json');
  const histFile = path.join(dir, 'usage-history.json');
  const writeApp = (samples) => {
    fs.mkdirSync(path.dirname(appFile), { recursive: true });
    fs.writeFileSync(appFile, JSON.stringify({ version: 2, samples: samples.map(([at, u]) => ({ t: at, u })) }));
  };
  writeApp(app);
  if (kept) fs.writeFileSync(histFile, JSON.stringify({ version: 1, accounts: kept }));
  return { dir, root, histFile, writeApp };
}
const of = (list, id) => list.find((a) => a.account === id);

test('both files, the chosen days only, nothing filled in', async (t) => {
  const f = files(t, [[NOW - 2 * DAY, { fh: 10, sd: 20 }], [NOW - H, { fh: 30 }], [NOW - 20 * DAY, { fh: 99 }]], {
    account3: { '5-hour': [{ t: NOW - 3 * DAY, p: 5, r: null }, { t: NOW - H, p: 12, r: null }], 'weekly · fable': [{ t: NOW - DAY, p: 40 }] },
    main: { 'weekly · all models': [{ t: NOW - DAY, p: 7 }] },
    'bad id': { '5-hour': [{ t: NOW, p: 1 }] },
  });
  const h = createUsageHistory({ root: f.root, histFile: f.histFile, now: () => NOW });
  const got = await h.get([], 14);
  assert.deepEqual(got.map((a) => a.account), ['main', 'account2', 'account3', 'account4', 'account5']);
  assert.deepEqual(of(got, 'account2').windows, []);
  assert.deepEqual(of(got, 'main').windows, [{ label: 'Weekly · all models', points: [[NOW - DAY, 7]] }]);
  const w = Object.fromEntries(of(got, 'account3').windows.map((x) => [x.label, x.points]));
  assert.deepEqual(w['5-hour'], [[NOW - 3 * DAY, 5], [NOW - 2 * DAY, 10], [NOW - H, 30]]); // one time, the app's figure
  assert.deepEqual(w['Weekly · all models'], [[NOW - 2 * DAY, 20]]);
  assert.deepEqual(w['Weekly · Fable'], [[NOW - DAY, 40]]);
  assert.deepEqual(of(await h.get([], 1), 'account3').windows.find((x) => x.label === '5-hour').points, [[NOW - H, 30]]);
  assert.equal(of(await h.get([], 30), 'account3').windows.find((x) => x.label === '5-hour').points[0][1], 99);
});

test('a file is read again when it changed, and a damaged or missing one adds nothing', async (t) => {
  const f = files(t, [[NOW - H, { fh: 10 }]]);
  fs.writeFileSync(f.histFile, '{not json');
  const h = createUsageHistory({ root: f.root, histFile: f.histFile, now: () => NOW });
  const points = async () => of(await h.get([], 14), 'account3').windows[0].points;
  assert.deepEqual(await points(), [[NOW - H, 10]]);
  f.writeApp([[NOW - H, { fh: 10 }], [NOW - 60000, { fh: 11 }]]);
  assert.deepEqual(await points(), [[NOW - H, 10], [NOW - 60000, 11]]);
});

test('every sample counts, not only the newest the estimate keeps', async (t) => {
  const samples = Array.from({ length: 350 }, (_, i) => [NOW - (350 - i) * 60000, { fh: i / 10 }]);
  const f = files(t, samples);
  const h = createUsageHistory({ root: f.root, now: () => NOW });
  assert.equal(of(await h.get([], 14), 'account3').windows[0].points.length, 350);
});

test('thinning keeps every peak, every reset drop and the edges of a gap, within 400 points', () => {
  const points = [];
  let at = 0;
  const peaks = [];
  const drops = [];
  for (let w = 0; w < 60; w++) { // 60 windows of 40 samples, each with its own top
    for (let i = 0; i < 40; i++) points.push([(at += 60000), Math.round((i / 39) * (30 + (w % 50)) * 10) / 10]);
    peaks.push(points[points.length - 1]);
    if (w) drops.push(points[points.length - 40]);
  }
  at += 20 * H;
  points.push([at, 29], [at + 60000, 31]); // after a gap, no reset
  const gap = [points[points.length - 3], points[points.length - 2]];
  const out = thin(points);
  assert.ok(out.length <= MAX_POINTS && out.length > 300, String(out.length));
  const kept = new Set(out);
  for (const x of [...peaks, ...drops, ...gap, points[0], points[points.length - 1]]) assert.ok(kept.has(x), `lost ${x}`);
  assert.ok(out.every((x, i) => !i || x[0] > out[i - 1][0]));
  assert.ok(out.every((x) => points.includes(x))); // nothing made up
  assert.equal(thin(points.slice(0, 100)).length, 100);
});

test('when the resets alone are more than fit, the highest and the biggest drops stay', () => {
  const points = [];
  for (let w = 0; w < 500; w++) points.push([w * 2 * 60000, 1], [w * 2 * 60000 + 60000, w === 123 ? 97 : 2 + (w % 7)]);
  const out = thin(points);
  assert.ok(out.length <= MAX_POINTS);
  assert.ok(out.includes(points[247]) && out.includes(points[248])); // the top and the drop after it
});

test('GET /api/usage/history: signed in only, days checked', async (t) => {
  const f = files(t, [[NOW - 2 * DAY, { fh: 10 }], [NOW - 20 * DAY, { fh: 50 }]]);
  const h = await startHub(t, { overrides: { usage: { root: f.root } } });
  assert.equal((await h.request('GET', '/api/usage/history')).status, 401);
  const view = h.makeDevice('view');
  const r = await h.as(view, 'GET', '/api/usage/history');
  assert.equal(r.status, 200);
  assert.deepEqual(of(r.json.accounts, 'account3'), { account: 'account3', label: 'Account 3', windows: [{ label: '5-hour', points: [[NOW - 2 * DAY, 10]] }] });
  assert.equal(of((await h.as(view, 'GET', '/api/usage/history?days=60')).json.accounts, 'account3').windows[0].points.length, 2);
  for (const bad of ['0', '61', 'x', '1.5', '']) {
    const no = await h.as(view, 'GET', `/api/usage/history?days=${bad}`);
    assert.deepEqual([no.status, no.json.error], [400, 'bad_days'], bad);
  }
});
