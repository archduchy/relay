import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { estimateFull, windowLength } from '../../src/estimate.js';
import { UsageStore } from '../../src/usage.js';

const H = 3600000;
const NOW = Date.parse('2026-12-21T12:00:00Z');
const iso = (ms) => new Date(ms).toISOString();

test('window length from the label', () => {
  assert.equal(windowLength('5-hour'), 5 * H);
  assert.equal(windowLength('Weekly · all models'), 7 * 24 * H);
  assert.equal(windowLength('Weekly · Opus'), 7 * 24 * H);
  assert.equal(windowLength('Extra usage'), null);
});

test('rising: projects the time at 100 % from the recent pace', () => {
  // 40 % two hours ago, 60 % now: 10 % an hour, 40 % to go → 4 hours from the newest reading
  const e = estimateFull({ label: 'Weekly · all models', now: NOW, points: [{ t: NOW - 2 * H, p: 40 }, { t: NOW - H, p: 50 }], current: { t: NOW, p: 60 } });
  assert.equal(e.state, 'projected');
  assert.equal(e.hitAt, iso(NOW + 4 * H));
  assert.equal(e.perHour, 10);
  assert.equal(e.basis, 'recent');
  assert.equal(e.points, 3);
});

test('flat: not rising, no time', () => {
  const e = estimateFull({ label: 'Weekly · all models', now: NOW, points: [{ t: NOW - 3 * H, p: 30 }], current: { t: NOW, p: 30 } });
  assert.equal(e.state, 'not_rising');
  assert.equal(e.hitAt, null);
});

test('a reset between two readings: only the points after it count', () => {
  // 90 % before the reset, then 5 % and 15 %: the pace is 10 %/h from the 5 %, not a fall from 90
  const pts = [{ t: NOW - 5 * H, p: 80 }, { t: NOW - 4 * H, p: 90 }, { t: NOW - H, p: 5 }];
  const e = estimateFull({ label: 'Weekly · all models', now: NOW, points: pts, current: { t: NOW, p: 15 } });
  assert.equal(e.state, 'projected');
  assert.equal(e.perHour, 10);
  assert.equal(e.points, 2);
  assert.equal(e.hitAt, iso(NOW + 8.5 * H));
  // the same told by the reset time moving on
  const r1 = NOW + 2 * H, r2 = NOW + 6 * 24 * H; // the new window began a day ago
  const e2 = estimateFull({ label: 'Weekly · all models', now: NOW, points: [{ t: NOW - 3 * H, p: 2, r: r1 }, { t: NOW - 2 * H, p: 3, r: r2 }], current: { t: NOW, p: 7, r: r2 } });
  assert.equal(e2.points, 2, 'the point under the old reset time is left out');
  assert.equal(e2.perHour, 2);
});

test('stale: too old to project from', () => {
  const e = estimateFull({ label: 'Weekly · all models', now: NOW, points: [{ t: NOW - 20 * H, p: 10 }], current: { t: NOW - 13 * H, p: 20 } });
  assert.equal(e.state, 'too_old');
  const f = estimateFull({ label: '5-hour', now: NOW, points: [{ t: NOW - 4 * H, p: 10 }], current: { t: NOW - 3 * H, p: 20 } });
  assert.equal(f.state, 'too_old', 'the 5-hour limit goes old after half its window');
});

test('at 100 %: full, and a past projection says it may already be full', () => {
  assert.equal(estimateFull({ now: NOW, current: { t: NOW, p: 100 } }).state, 'full');
  const e = estimateFull({ label: 'Weekly · all models', now: NOW, points: [{ t: NOW - 4 * H, p: 50 }], current: { t: NOW - 2 * H, p: 90 } });
  assert.equal(e.state, 'likely_full');
  assert.equal(e.hitAt, iso(NOW - 1.5 * H));
});

test('projected after the reset: resets first, with the share it would reach', () => {
  const reset = NOW + 2 * H;
  const e = estimateFull({ label: 'Weekly · all models', now: NOW, points: [{ t: NOW - 2 * H, p: 40 }], current: { t: NOW, p: 60, r: iso(reset) } });
  assert.equal(e.state, 'resets_first');
  assert.equal(e.hitAt, null);
  assert.equal(e.atReset, 80);
  assert.equal(e.resetsAt, iso(reset));
});

test('too few readings: not enough; with a reset time the average since the window began is used', () => {
  assert.equal(estimateFull({ label: 'Weekly · all models', now: NOW, current: { t: NOW, p: 40 } }).state, 'not_enough');
  assert.equal(estimateFull({ label: 'Weekly · all models', now: NOW, points: [{ t: NOW - 10 * 60000, p: 39 }], current: { t: NOW, p: 40 } }).state, 'not_enough', 'under 30 minutes apart');
  // weekly window began 4 days ago (resets in 3): 40 % over 4 days = 10 %/day → 6 more days, after the reset
  const reset = NOW + 3 * 24 * H;
  const e = estimateFull({ label: 'Weekly · all models', now: NOW, current: { t: NOW, p: 40, r: iso(reset) } });
  assert.equal(e.basis, 'since_start');
  assert.equal(e.state, 'resets_first');
  assert.equal(e.atReset, 70);
  // 5-hour window began 2 h ago at 0: 50 % → 25 %/h → 2 h more, before the reset in 3 h
  const f = estimateFull({ label: '5-hour', now: NOW, current: { t: NOW, p: 50, r: iso(NOW + 3 * H) } });
  assert.equal(f.state, 'projected');
  assert.equal(f.hitAt, iso(NOW + 2 * H));
});

test('the window has reset since the newest reading', () => {
  const e = estimateFull({ label: '5-hour', now: NOW, current: { t: NOW - H, p: 70, r: iso(NOW - 60000) } });
  assert.equal(e.state, 'reset_since');
});

test('UsageStore estimates from the kept history of figures (read only, bounded on load)', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-est-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = NOW + 4 * H;
  const clock = () => now;
  const histFile = path.join(dir, 'usage-history.json');
  const liveFile = path.join(dir, 'usage.json');
  const pts = [0, 1, 2, 3, 4].map((i) => ({ t: NOW + i * H, p: 10 + i * 5, r: null }));
  fs.writeFileSync(histFile, JSON.stringify({ version: 1, accounts: { account2: { 'weekly · all models': pts } } }));
  fs.writeFileSync(liveFile, JSON.stringify({ version: 1, accounts: { account2: { readAt: new Date(now).toISOString(), windows: [{ label: 'Weekly · all models', percentUsed: 30, resetsAt: null }] } } }));
  assert.equal(new UsageStore({ histFile, liveFile, histPoints: 3 }, { now: clock }).hist.get('account2').get('weekly · all models').length, 3, 'bounded to histPoints');
  return (async () => {
    const a = await new UsageStore({ histFile, liveFile }, { now: clock }).get('account2');
    const e = a.estimates['Weekly · all models'];
    assert.equal(e.state, 'projected', 'loaded again after a restart');
    assert.equal(e.perHour, 5);
  })();
});

test('at 100 % but from before a reset, or older than the limit is long: never "full"', () => {
  const at = (label, ageH, r) => estimateFull({ label, now: NOW, current: { t: NOW - ageH * H, p: 100, ...(r === undefined ? {} : { r }) } }).state;
  assert.equal(at('5-hour', 1, NOW - 60000), 'reset_since');
  assert.equal(at('5-hour', 5), 'too_old');
  assert.equal(at('Weekly · all models', 7 * 24), 'too_old');
  assert.equal(at('Weekly · all models', 24, NOW + 24 * H), 'full', 'still the same window: usage in it only rises');
  assert.equal(at('5-hour', 4), 'full', 'as long as its figure is shown');
});
