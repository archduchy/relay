// The batch 5 reducers and what the scan makes of them, on made-up histories.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  stopReducer, contextReducer, contextDetail, filesReducer, mergeFiles, filesList, fileEdits, handoffIn, handoffOf,
  clashes, doubles, shownPath, secretFile, trimEdits, EDIT_CHARS, MAX_FILES,
} from '../../src/sessions/work.js';
import { scanSessions, readDetail, readEdits, followerIdle } from '../../src/sessions/index.js';

const TOKEN = 'ghp_' + 'a1B2'.repeat(8);
const T = Date.parse('2026-12-22T10:00:00Z');
const iso = (n = 0) => new Date(T + n * 1000).toISOString();
const run = (reducer, entries, state = reducer.init()) => {
  for (const e of entries) reducer.line(state, e);
  return state;
};
const user = (content, n = 0, more = {}) => ({ type: 'user', timestamp: iso(n), message: { content }, ...more });
const said = (text, n = 0, { stop = 'end_turn', tokens, id, model = 'claude-test', ...more } = {}) => ({
  type: 'assistant', timestamp: iso(n), ...more,
  message: { id, model, stop_reason: stop, content: [{ type: 'text', text }], ...(tokens ? { usage: { input_tokens: tokens } } : {}) },
});
const call = (id, name, input, n = 0) => ({ type: 'assistant', timestamp: iso(n), message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, n = 0, is_error = false, more = {}) => ({ type: 'user', timestamp: iso(n), message: { content: [{ type: 'tool_result', tool_use_id: id, is_error, content: 'ok' }] }, ...more });
const failed = (error, status, text, n = 0) => said(text, n, { model: '<synthetic>', stop: 'stop_sequence', isApiErrorMessage: true, error, apiErrorStatus: status });

test('stopped: a limit or an error as the last thing; anything after it takes it away', () => {
  const limit = failed('rate_limit', 429, `You've hit your weekly limit · resets Dec 29, 1pm ${TOKEN}`, 5);
  let s = run(stopReducer, [said('hi'), limit]);
  assert.equal(s.stop.kind, 'limit');
  assert.equal(s.stop.at, T + 5000);
  assert.match(s.stop.text, /weekly limit/);
  assert.ok(!s.stop.text.includes(TOKEN));
  assert.equal(run(stopReducer, [failed('authentication_failed', 401, 'Failed to authenticate')]).stop.kind, 'error');
  // bookkeeping and the app's own notes change nothing
  run(stopReducer, [user('<command-name>x</command-name>'), said('No response requested.', 6, { model: '<synthetic>' })], s);
  assert.ok(s.stop);
  for (const next of [user('try again', 7), said('back', 7), result('a', 7)]) {
    s = run(stopReducer, [limit, next]);
    assert.equal(s.stop, null);
  }
});

test('context: compactions, the median growth of the last 10 turns, turns left', () => {
  const entries = [];
  let tokens = 10_000;
  for (let i = 0; i < 14; i++) {
    tokens += i < 4 ? 50_000 : 1000 * (i - 3); // the first ones fall out of the last 10
    entries.push(said('part', i, { stop: 'tool_use', tokens: tokens - 10, id: `m${i}a` }));
    entries.push(said('done', i, { tokens, id: `m${i}` }), said('same reply, second line', i, { tokens, id: `m${i}` }));
  }
  const s = run(contextReducer, entries);
  assert.equal(s.growth.length, 10);
  const d = contextDetail(s, tokens + 55_000);
  assert.equal(d.perTurn, 5500);
  assert.equal(d.turnsLeft, 10);
  run(contextReducer, [{ type: 'system', subtype: 'compact_boundary', timestamp: iso(99) }], s);
  assert.deepEqual(contextDetail(s, 1e6), { compactions: [T + 99_000], perTurn: 5500, turnsLeft: null });
  assert.deepEqual(contextDetail(contextReducer.init(), 1e6), { compactions: [], perTurn: null, turnsLeft: null });
});

test('files: calls that worked, redacted before cut, relative to the folder', () => {
  const cwd = 'D:\\work\\app';
  const long = 'x '.repeat((EDIT_CHARS - 20) / 2) + TOKEN;
  const r = filesReducer();
  const s = run(r, [
    call('1', 'Edit', { file_path: 'D:\\work\\app\\src\\a.js', old_string: long, new_string: 'new' }), result('1', 1),
    call('2', 'Write', { file_path: 'D:\\work\\app\\b.js', content: 'made' }), result('2', 2, false, { toolUseResult: { originalFile: 'was' } }),
    call('3', 'MultiEdit', { file_path: 'd:/work/app/src/A.js', edits: [{ old_string: 'p', new_string: 'q' }, { old_string: 'r', new_string: 's' }] }), result('3', 3),
    call('4', 'NotebookEdit', { notebook_path: 'E:\\other\\n.ipynb', new_source: 'cell' }), result('4', 4),
    call('5', 'Edit', { file_path: 'D:\\work\\app\\no.js', old_string: 'a', new_string: 'b' }), result('5', 5, true),
    call('6', 'Read', { file_path: 'D:\\work\\app\\read.js' }), result('6', 6),
  ]);
  const merged = mergeFiles([s, null]);
  const list = filesList(merged, cwd);
  assert.deepEqual(list.map((f) => [f.file, f.edits]), [['E:/other/n.ipynb', 1], ['src/a.js', 3], ['b.js', 1]]);
  const got = fileEdits(merged, list[1].key, cwd);
  assert.equal(got.edits.length, 3);
  assert.ok(got.edits[0].before.length <= EDIT_CHARS);
  assert.ok(!got.edits[0].before.includes('ghp_'));
  assert.deepEqual(fileEdits(merged, list[2].key, cwd).edits, [{ at: T + 2000, before: 'was', after: 'made' }]);
  assert.equal(fileEdits(merged, 'nothing', cwd), null);
  assert.equal(shownPath(`D:\\work\\app\\${TOKEN}.txt`, cwd), '[redacted].txt');
});

test('files: memory stays bounded', () => {
  const r = filesReducer({ maxChars: 20_000 });
  const s = r.init();
  const text = 'word '.repeat(2000);
  for (let i = 0; i < MAX_FILES + 30; i++) {
    for (let k = 0; k < 2; k++) run(r, [call(`${i}.${k}`, 'Edit', { file_path: `D:\\f\\${i}`, old_string: text, new_string: text }), result(`${i}.${k}`, i)], s);
  }
  assert.equal(s.files.size, MAX_FILES);
  assert.equal(s.calls.size, 0);
  const kept = [...s.files.values()].flatMap((f) => f.list).reduce((n, e) => n + e.before.length + e.after.length, 0);
  assert.equal(kept, s.chars);
  assert.ok(kept <= 20_000);
  assert.ok([...s.files.values()].every((f) => f.edits === 2));
  for (let i = 0; i < 200; i++) run(r, [call(`open${i}`, 'Edit', { file_path: 'x' })], s);
  assert.ok(s.calls.size <= 50);
});

test('handoff: the file a session is told to continue', async (t) => {
  assert.equal(handoffIn('Continue from HANDOFF.md. Start now.'), 'HANDOFF.md');
  assert.equal(handoffIn('Please pick up D:\\claude\\my game\\HANDOFF-night.md now'), 'D:\\claude\\my game\\HANDOFF-night.md');
  assert.equal(handoffIn('resume from docs/handoff.md'), 'docs/handoff.md');
  assert.equal(handoffIn('Write HANDOFF.md when you are done'), null);
  assert.equal(handoffIn('continue with the map'), null);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-head-')), 'h.jsonl');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  fs.writeFileSync(file, JSON.stringify(user('<command-name>x</command-name>')) + '\n');
  assert.equal(await handoffOf(file), undefined); // no real message yet
  fs.appendFileSync(file, JSON.stringify(user('continue from HANDOFF.md')) + '\n' + JSON.stringify(user('continue HANDOFF-2.md')) + '\n');
  assert.equal(await handoffOf(file), 'HANDOFF.md');
});

test('clash and double', () => {
  const files = (p, at) => new Map([[p.toLowerCase(), { path: p, edits: 1, lastAt: at, lists: [] }]]);
  const c = clashes([
    { id: 'a', cwd: 'D:/p', files: files('D:/p/x.js', T - 1000) },
    { id: 'b', cwd: 'D:/q', files: files('D:/p/x.js', T - 2000) },
    { id: 'c', cwd: 'D:/p', files: files('D:/p/x.js', T - 2 * 3600_000) }, // too long ago
  ], T);
  assert.deepEqual(c.get('a'), [{ file: 'x.js', with: ['b'], at: T - 1000 }]);
  assert.deepEqual(c.get('b'), [{ file: 'D:/p/x.js', with: ['a'], at: T - 1000 }]);
  assert.deepEqual(c.get('c'), []);
  const d = doubles([
    { id: 'a', cwd: 'D:\\p', name: 'Build' },
    { id: 'b', cwd: 'd:/p/', name: 'Build' },
    { id: 'c', cwd: 'D:\\p', name: '', handoff: 'HANDOFF.md' },
    { id: 'd', cwd: 'D:\\other', name: 'Build', handoff: 'D:\\p\\HANDOFF.md' },
    { id: 'e', cwd: 'D:\\other', name: '', handoff: 'HANDOFF.md' },
  ]);
  assert.deepEqual(Object.fromEntries(d), { a: ['b'], b: ['a'], c: ['d'], d: ['c'], e: [] });
});

test('the scan: stopped, clash, double, detail and edits from histories and subagents', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-work-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const dir = path.join(root, 'projects', 'D--work-app');
  fs.mkdirSync(path.join(dir, A, 'subagents'), { recursive: true });
  const write = (file, entries) => fs.writeFileSync(file, entries.map((e) => JSON.stringify({ cwd: 'D:\\work\\app', ...e })).join('\n') + '\n');
  const title = { type: 'custom-title', customTitle: 'Same title' };
  const edit = (id) => [call(id, 'Edit', { file_path: 'D:\\work\\app\\shared.js', old_string: 'a', new_string: 'b' }), result(id, 2)];
  write(path.join(dir, `${A}.jsonl`), [title, user('go'), said('ok', 1, { tokens: 1000, id: 'm1' })]);
  write(path.join(dir, A, 'subagents', 'agent-one.jsonl'), [user('brief', 0, { isSidechain: true }), ...edit('s').map((e) => ({ ...e, isSidechain: true })),
    said('done', 3, { tokens: 4321, isSidechain: true })]);
  fs.writeFileSync(path.join(dir, A, 'subagents', 'agent-one.meta.json'),
    JSON.stringify({ agentType: 'tester', description: `check ${TOKEN}`, model: 'claude-x', finished: true }));
  write(path.join(dir, `${B}.jsonl`), [title, user('go'), ...edit('1'), failed('rate_limit', 429, 'limit reached', 4)]);
  const processes = [A, B].map((sessionId, i) => ({ pid: 10 + i, parentPid: 1, account: 'main', sessionId, startedAt: 1 }));
  const scan = () => scanSessions({ claudeDir: root, processes, now: T + 60_000 });
  await scan();
  await followerIdle();
  const by = Object.fromEntries((await scan()).sessions.map((s) => [s.id, s]));
  assert.equal(by[A].stopped, null);
  assert.equal(by[B].stopped.kind, 'limit');
  assert.deepEqual(by[A].clash, [{ file: 'shared.js', with: [B], at: T + 2000 }]);
  assert.deepEqual(by[B].double, [A]);
  const d = await readDetail(A);
  assert.equal(d.agents.length, 1);
  const { lastAt, description, ...rest } = d.agents[0];
  assert.deepEqual(rest, { type: 'tester', model: 'claude-test', startedAt: T, tokens: 4321, running: false });
  assert.ok(lastAt > 0 && !description.includes('ghp_'));
  assert.deepEqual(d.context, { compactions: [], perTurn: null, turnsLeft: null });
  assert.deepEqual(d.files.map((f) => [f.file, f.edits]), [['shared.js', 1]]);
  assert.deepEqual((await readEdits(A, d.files[0].key)).edits, [{ at: T + 2000, before: 'a', after: 'b' }]);
  await scanSessions({ claudeDir: root, processes: [] });
  assert.equal(await readEdits(A, d.files[0].key), null);
});

test('files: what a secrets file holds is never kept, only that it was edited', () => {
  const names = ['.env', '.env.local', 'prod.env', 'cert.pem', 'id_rsa', 'credentials.json', '.npmrc'];
  const s = run(filesReducer(), names.flatMap((n, i) => [call(`${i}`, 'Write', { file_path: `D:\\w\\${n}`, content: 'plainvalue' }), result(`${i}`, i)]));
  const merged = mergeFiles([s]);
  const list = filesList(merged, 'D:\\w');
  assert.equal(list.length, names.length);
  for (const f of list) {
    const got = fileEdits(merged, f.key, 'D:\\w');
    assert.equal(got.hidden, true, f.file);
    assert.ok(!JSON.stringify(got).includes('plainvalue'));
  }
  assert.equal(secretFile('d:/w/environment.js'), false);
});

test('files: all histories together stay under one limit, the oldest texts go first', () => {
  const text = 'word '.repeat(200);
  const made = [0, 1, 2].map((k) => run(filesReducer(), Array.from({ length: 10 }, (_, i) => [
    call(`${i}`, 'Edit', { file_path: `D:\\f\\${k}`, old_string: text, new_string: text }), result(`${i}`, i * 3 + k),
  ]).flat()));
  trimEdits([...made, null], 1_000_000);
  assert.equal(made.reduce((n, s) => n + s.chars, 0), 60_000);
  trimEdits([...made, undefined], 20_000);
  const kept = made.flatMap((s) => [...s.files.values()].flatMap((f) => f.list));
  assert.equal(kept.reduce((n, e) => n + e.before.length + e.after.length, 0), made.reduce((n, s) => n + s.chars, 0));
  assert.equal(kept.length, 9);
  assert.equal(Math.min(...kept.map((e) => e.at)), T + 21_000);
  assert.ok(made.every((s) => [...s.files.values()][0].edits === 10));
});
