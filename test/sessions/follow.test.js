import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createFollower } from '../../src/sessions/follow.js';
import { planReducer, planSummary, planDetail } from '../../src/sessions/plan.js';
import { scanSessions, readDetail, followerIdle } from '../../src/sessions/index.js';

const TOKEN = 'ghp_' + 'a1B2'.repeat(8);
const say = (n) => JSON.stringify({ type: 'user', message: { content: `line ${n}` } }) + '\n';
// the reducer used to see what the follower hands over
const seen = { init: () => [], line: (s, e) => s.push(e.message?.content) };

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-follow-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function read(f, file) {
  f.follow([{ id: 'a', file }]);
  await f.idle();
  return f.get('a');
}

test('first visit reads the history, later visits only the new bytes; a shorter file starts again', async (t) => {
  const file = path.join(temp(t), 'h.jsonl');
  fs.writeFileSync(file, say(1) + say(2) + say(3));
  const f = createFollower({ reducers: { seen }, pieceBytes: 16 });
  f.follow([{ id: 'a', file }]);
  assert.equal(f.get('a'), null); // not read yet, and follow did not wait
  await f.idle();
  assert.deepEqual(f.get('a').seen, ['line 1', 'line 2', 'line 3']);

  const real = fsp.open;
  const reads = [];
  t.mock.method(fsp, 'open', async (...a) => {
    const fh = await real(...a);
    const inner = fh.read.bind(fh);
    fh.read = (buf, off, len, pos) => { reads.push(pos); return inner(buf, off, len, pos); };
    return fh;
  });
  const size = fs.statSync(file).size;
  await read(f, file);
  assert.equal(reads.length, 0); // unchanged: not opened for reading
  fs.appendFileSync(file, say(4));
  assert.equal((await read(f, file)).seen.length, 4);
  assert.ok(reads.length > 0 && reads.every((pos) => pos >= size));

  fs.writeFileSync(file, say(9));
  assert.deepEqual((await read(f, file)).seen, ['line 9']);
});

test('the first visit starts a window before the end, after a line break; a half-written last line waits', async (t) => {
  const file = path.join(temp(t), 'h.jsonl');
  const all = say(1) + say(2) + say(3);
  fs.writeFileSync(file, all);
  // exactly two lines fit: neither is lost
  const two = createFollower({ reducers: { seen }, windowBytes: say(2).length * 2 });
  assert.deepEqual((await read(two, file)).seen, ['line 2', 'line 3']);
  // the window begins inside line 2
  const cut = createFollower({ reducers: { seen }, windowBytes: say(3).length + 5 });
  assert.deepEqual((await read(cut, file)).seen, ['line 3']);

  const half = say(4);
  fs.appendFileSync(file, half.slice(0, 20));
  assert.equal((await read(two, file)).seen.length, 2);
  fs.appendFileSync(file, half.slice(20));
  assert.equal((await read(two, file)).seen.at(-1), 'line 4');
});

test('a session no longer live is dropped', async (t) => {
  const file = path.join(temp(t), 'h.jsonl');
  fs.writeFileSync(file, say(1));
  const f = createFollower({ reducers: { seen } });
  await read(f, file);
  f.follow([]);
  assert.equal(f.get('a'), null);
  await f.idle();
});

// ---------- the plan reducer ----------
let seq = 0;
function call(state, name, input, { error = false, result = 'ok', sidechain = false, toolUseResult } = {}) {
  const id = `toolu_${++seq}`;
  planReducer.line(state, { type: 'assistant', isSidechain: sidechain, message: { content: [{ type: 'tool_use', id, name, input }] } });
  planReducer.line(state, { type: 'user', isSidechain: sidechain, toolUseResult, message: { content: [{ type: 'tool_result', tool_use_id: id, content: result, is_error: error }] } });
}
const PLAN = 'mcp__ccd_turn__update_plan';
const marks = (s) => planDetail(s)?.items.map((i) => i.status[0]).join('') ?? null;

test('update_plan: items replace, advance, done and start count from 1; wrap_up completes all', () => {
  const s = planReducer.init();
  assert.equal(planSummary(s), null);
  call(s, PLAN, { items: [{ content: 'one', status: 'in_progress' }, { content: 'two' }, { content: 'three' }, { content: 'four' }] });
  assert.deepEqual(planSummary(s), { done: 0, total: 4, current: 'one' });
  call(s, PLAN, { advance: true });
  assert.equal(marks(s), 'cipp');
  call(s, PLAN, { done: [2], start: 4 });
  assert.equal(marks(s), 'ccpi');
  call(s, PLAN, { advance: true }, { error: true }); // a refused call changes nothing
  assert.equal(marks(s), 'ccpi');
  call(s, 'mcp__ccd_turn__wrap_up', { recap: 'r' });
  assert.deepEqual(planSummary(s), { done: 4, total: 4, current: null });
  call(s, PLAN, { items: JSON.stringify([{ content: 'from text', status: 'completed' }, { content: 'next', status: 'pending' }]) });
  assert.equal(marks(s), 'cp');
});

test('TodoWrite, TaskCreate and TaskUpdate', () => {
  const s = planReducer.init();
  call(s, 'TodoWrite', { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }] });
  assert.deepEqual(planSummary(s), { done: 1, total: 2, current: 'b' });
  call(s, 'TaskCreate', { subject: 'first' }, { result: 'Task #1 created successfully: first' });
  call(s, 'TaskCreate', { subject: 'second' }, { toolUseResult: { task: { id: '2' } } });
  assert.deepEqual(planDetail(s).items.map((i) => i.text), ['first', 'second']);
  call(s, 'TaskUpdate', { taskId: '1', status: 'completed' });
  call(s, 'TaskUpdate', { taskId: '2', status: 'in_progress', subject: 'second, renamed' });
  assert.deepEqual(planSummary(s), { done: 1, total: 2, current: 'second, renamed' });
  call(s, 'TaskUpdate', { taskId: '1', status: 'deleted' });
  assert.equal(planSummary(s).total, 1);
});

test('sidechain calls never count; texts are redacted before they are cut; lists are capped', () => {
  const s = planReducer.init();
  call(s, PLAN, { items: [{ content: 'side' }] }, { sidechain: true });
  assert.equal(planSummary(s), null);
  // the token straddles both cuts (120 and 200)
  const items = [{ content: 'x'.repeat(110) + ' ' + TOKEN, status: 'in_progress' }, { content: 'y'.repeat(185) + ' ' + TOKEN }];
  for (let i = 0; i < 40; i++) items.push({ content: `step ${i}` });
  call(s, PLAN, { items });
  const sum = planSummary(s);
  const detail = planDetail(s);
  assert.equal(sum.total, 42);
  assert.equal(detail.items.length, 30);
  assert.ok(sum.current.length <= 120);
  assert.ok(detail.items.every((i) => i.text.length <= 200));
  assert.doesNotMatch(JSON.stringify([sum, detail]), /ghp_/);
});

test('a scan does not wait for the follower; plan and answeredAt show once it has read', async (t) => {
  const root = temp(t);
  const id = '77777777-1111-4111-8111-111111111111';
  const dir = path.join(root, 'projects', 'p');
  fs.mkdirSync(dir, { recursive: true });
  const ts = '2026-12-18T10:00:00.000Z';
  const lines = [
    { type: 'user', timestamp: ts, message: { content: 'go' } },
    { type: 'assistant', timestamp: ts, message: { stop_reason: 'tool_use', content: [{ type: 'text', text: 'Starting.' }, { type: 'tool_use', id: 't1', name: PLAN, input: { items: [{ content: 'only step', status: 'in_progress' }] } }] } },
    { type: 'user', timestamp: ts, message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Plan shown (1 steps).' }] } },
  ];
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l) + '\n').join(''));
  const opts = { claudeDir: root, processes: [{ pid: 5, parentPid: 0, account: 'main', sessionId: id, startedAt: 1 }] };
  const first = (await scanSessions(opts)).sessions[0];
  assert.equal(first.plan, null);
  assert.equal(first.answeredAt, Date.parse(ts));
  assert.ok('need' in first);
  await followerIdle();
  assert.deepEqual((await scanSessions(opts)).sessions[0].plan, { done: 0, total: 1, current: 'only step' });
  assert.deepEqual((await readDetail(id)).plan, { items: [{ text: 'only step', status: 'in_progress' }] });
  await scanSessions({ claudeDir: root, processes: [] });
  assert.deepEqual(await readDetail(id), { plan: null, agents: null, context: null, files: null });
});

test('a wrap_up that says blocked leaves the steps as they are', () => {
  const s = planReducer.init();
  call(s, PLAN, { items: [{ content: 'one', status: 'completed' }, { content: 'two', status: 'in_progress' }, { content: 'three' }] });
  call(s, 'mcp__ccd_turn__wrap_up', { recap: 'stopped', blocked: true });
  assert.equal(marks(s), 'cip');
});
