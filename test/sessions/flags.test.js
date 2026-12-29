import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseLines, deriveState } from '../../src/sessions/transcript.js';
import { computeFlag, endsWithQuestion } from '../../src/sessions/flags.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const T0 = Date.parse('2026-12-18T10:00:00.000Z');
const load = (n) => deriveState(parseLines(fs.readFileSync(path.join(dir, n), 'utf8')));
const flag = (n, nowOff, mtimeOff) => computeFlag(load(n), { now: T0 + nowOff, mtimeMs: T0 + mtimeOff });

test('working: tool open under 120 s', () => {
  const r = flag('working.jsonl', 20_000, 6_000);
  assert.equal(r.flag, 'working');
});
test('working: history written in the last 45 s', () => {
  assert.equal(flag('idle.jsonl', 30_000, 10_000).flag, 'working');
});
test('needs_you: tool open over 120 s with no output', () => {
  const r = flag('working.jsonl', 200_000, 6_000);
  assert.equal(r.flag, 'needs_you');
  assert.match(r.flagReason, /Bash open 3 min with/);
});
test('needs_you: last assistant turn ends in a question', () => {
  const r = flag('question.jsonl', 60_000, 5_000);
  assert.equal(r.flag, 'needs_you');
  assert.equal(r.question, 'Should I also update the docs?');
});
test('needs_you: question tool open', () => {
  const r = flag('askuser.jsonl', 10_000, 5_000);
  assert.equal(r.flag, 'needs_you');
  assert.equal(r.question, 'Which database should we use?');
});
test('idle: turn finished and quiet', () => {
  const r = flag('idle.jsonl', 10 * 60_000, 10_000);
  assert.equal(r.flag, 'idle');
  assert.equal(r.question, null);
});
test('stuck: mid-turn and nothing for 10 min', () => {
  assert.equal(flag('stuck.jsonl', 11 * 60_000, 6_000).flag, 'stuck');
});
test('quiet for over 10 min while its own subagents write: working, not stuck', () => {
  const s = { lastMain: { role: 'assistant', stop: 'tool_use' }, lastTs: T0, openTools: [{ name: 'Agent', at: T0 }], turnText: '' };
  const at = (subagents, openTools = s.openTools) => computeFlag({ ...s, openTools }, { now: T0 + 30 * 60_000, mtimeMs: T0, subagents }).flag;
  assert.equal(at(1), 'working');
  assert.equal(at(0), 'stuck');
  assert.equal(at(1, []), 'stuck', 'subagents of an earlier turn do not count');
});
test('mid-turn but quiet under 10 min stays working', () => {
  const r = flag('stuck.jsonl', 5 * 60_000, 6_000);
  assert.equal(r.flag, 'working');
  assert.equal(r.flagReason, 'mid-turn');
});
test('near_full: over 80% of 240000 and otherwise idle', () => {
  const r = flag('full.jsonl', 10 * 60_000, 10_000);
  assert.equal(r.flag, 'near_full');
  assert.equal(load('full.jsonl').contextTokens, 200000);
});
test('near_full is added to flagReason when another flag applies', () => {
  const s = load('question.jsonl');
  s.contextTokens = 230000;
  const r = computeFlag(s, { now: T0 + 60_000, mtimeMs: T0 + 5_000 });
  assert.equal(r.flag, 'needs_you');
  assert.match(r.flagReason, /context 96% full/);
});
test('half-written last line and sidechain lines are skipped', () => {
  const s = load('partial.jsonl');
  assert.equal(s.title, 'Fixture partial');
  assert.equal(s.contextTokens, 1200);
  assert.deepEqual(s.openTools, []);
  assert.equal(computeFlag(s, { now: T0 + 3_600_000, mtimeMs: T0 + 10_000 }).flag, 'idle');
});
test('derived state: cwd, model, activity', () => {
  const s = load('working.jsonl');
  assert.equal(s.cwd, 'D:\\work\\demo');
  assert.equal(s.model, 'claude-opus-5-5');
  assert.match(s.activity.text, /^Bash npm test/);
});
test('endsWithQuestion', () => {
  assert.ok(endsWithQuestion('Ready?'));
  assert.ok(endsWithQuestion('Ready? **'));
  assert.ok(!endsWithQuestion('Is it? No.'));
});
