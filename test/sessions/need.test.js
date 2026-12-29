import test from 'node:test';
import assert from 'node:assert/strict';
import { computeFlag, TOOL_OPEN_NEEDS_MS } from '../../src/sessions/flags.js';

test('need says why a session waits for the owner', () => {
  const now = 1e9;
  const base = { openTools: [], lastMain: { role: 'assistant', stop: 'end_turn' }, turnText: 'Done.', lastTs: now - 1000, contextTokens: 0 };
  const need = (over) => computeFlag({ ...base, ...over }, { now, mtimeMs: now - 1000 }).need;
  assert.equal(need({ openTools: [{ name: 'AskUserQuestion', at: now }] }), 'box');
  assert.equal(need({ turnText: 'Shall I go on?' }), 'question');
  assert.equal(need({ openTools: [{ name: 'Bash', at: now - TOOL_OPEN_NEEDS_MS - 1 }] }), 'slow');
  assert.equal(need({ openTools: [{ name: 'Bash', at: now }] }), null);
  assert.equal(need({}), null);
  assert.equal(computeFlag({ ...base, turnText: null, lastMain: { role: 'user' }, lastTs: 0 }, { now, mtimeMs: 1 }).need, null);
});
