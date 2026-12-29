import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scanSessions, readMessages, listClaudeProcesses } from '../../src/sessions/index.js';
import { normalizeProcs, runPowerShell, PS_SCRIPT } from '../../src/sessions/processes.js';

const fx = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const T0 = Date.parse('2026-12-18T10:00:00.000Z');
const ids = {
  working: '11111111-1111-4111-8111-111111111111',
  question: '22222222-2222-4222-8222-222222222222',
  idle: '33333333-3333-4333-8333-333333333333',
  messages: '44444444-4444-4444-8444-444444444444',
  long: '66666666-6666-4666-8666-666666666666',
  nofile: '55555555-5555-4555-8555-555555555555',
};
const manyId = (i) => `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`;
let root;
before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-sessions-'));
  const proj = path.join(root, 'projects', 'D--work-demo');
  fs.mkdirSync(proj, { recursive: true });
  for (const k of ['working', 'question', 'idle', 'messages']) {
    const f = path.join(proj, `${ids[k]}.jsonl`);
    fs.copyFileSync(path.join(fx, `${k}.jsonl`), f);
    fs.utimesSync(f, new Date(T0 + 10_000), new Date(T0 + 10_000));
  }
  const many = path.join(root, 'projects', 'D--work-many');
  fs.mkdirSync(many, { recursive: true });
  for (let i = 0; i < 40; i++) fs.copyFileSync(path.join(fx, 'idle.jsonl'), path.join(many, `${manyId(i)}.jsonl`));
  const long = JSON.stringify({ type: 'assistant', isSidechain: false, timestamp: '2026-12-18T10:00:00.000Z', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'word '.repeat(2000) }] } });
  fs.writeFileSync(path.join(proj, `${ids.long}.jsonl`), long + '\n');
  const sub = path.join(proj, ids.working, 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'agent-new.jsonl'), '{}\n');
  fs.writeFileSync(path.join(sub, 'agent-old.jsonl'), '{}\n');
  fs.utimesSync(path.join(sub, 'agent-new.jsonl'), new Date(T0 + 1_000_000), new Date(T0 + 1_000_000));
  fs.utimesSync(path.join(sub, 'agent-old.jsonl'), new Date(T0), new Date(T0));
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

const proc = (pid, parentPid, sessionId, account = 'main') => ({
  pid, parentPid, exePath: '', account, sessionId, model: 'claude-sonnet-5-5', permissionMode: 'auto', startedAt: T0 - 5000,
});

test('scanSessions builds sessions from processes and histories', async () => {
  const now = T0 + 1_100_000; // working fixture: tool open > 120 s
  const { generatedAt, sessions } = await scanSessions({
    claudeDir: root, now,
    processes: [
      proc(1, 0, null),
      proc(10, 1, ids.working, 'account3'),
      proc(20, 10, ids.question),
      proc(30, 99, ids.idle, 'account2'),
      proc(40, 1, ids.nofile),
    ],
  });
  assert.equal(generatedAt, now);
  assert.equal(sessions.length, 3); // nofile skipped, bare proc skipped
  const by = Object.fromEntries(sessions.map((s) => [s.id, s]));
  assert.equal(by[ids.working].title, 'Fixture working');
  assert.equal(by[ids.working].account, 'account3');
  assert.equal(by[ids.working].accountLabel, 'Account 3');
  assert.equal(by[ids.working].flag, 'needs_you');
  assert.equal(by[ids.working].subagents, 1);
  assert.equal(by[ids.working].project, 'demo');
  assert.equal(by[ids.working].permissionMode, 'auto');
  assert.equal(by[ids.question].parentId, ids.working);
  assert.equal(by[ids.working].parentId, null);
  assert.equal(by[ids.idle].parentId, null);
  assert.equal(by[ids.idle].accountLabel, 'Account 2');
  assert.equal(by[ids.question].question, 'Should I also update the docs?');
  assert.equal(by[ids.idle].flag, 'idle');
  assert.equal(by[ids.idle].contextTokens, 5000);
  assert.equal(by[ids.idle].contextLimit, 240000);
  assert.ok(by[ids.working].activity.length <= 140);
  assert.match(by[ids.working].activity, /Bash npm test/);
});

test('two sessions that are each other\'s parent (a process id used again) are both shown', async () => {
  const { sessions } = await scanSessions({ claudeDir: root, now: T0 + 60_000, processes: [
    proc(10, 20, ids.working), proc(20, 10, ids.question), proc(30, 20, ids.idle),
  ] });
  const parent = Object.fromEntries(sessions.map((s) => [s.id, s.parentId]));
  assert.equal([parent[ids.working], parent[ids.question]].filter((x) => x === null).length, 1, 'the ring is cut once');
  assert.equal(parent[ids.idle], ids.question);
});

test('scanSessions never throws on missing dir or no processes', async () => {
  const r = await scanSessions({ claudeDir: path.join(root, 'nope'), processes: [proc(1, 0, ids.working)] });
  assert.deepEqual(r.sessions, []);
  assert.deepEqual((await scanSessions({ claudeDir: root, processes: [] })).sessions, []);
});

test('repeat scan of 40 sessions is fast (cached)', async () => {
  const procs = Array.from({ length: 40 }, (_, i) => proc(100 + i, 0, manyId(i)));
  const first = await scanSessions({ claudeDir: root, now: T0 + 3_600_000, processes: procs });
  assert.equal(first.sessions.length, 40);
  const t = performance.now();
  await scanSessions({ claudeDir: root, now: T0 + 3_600_000, processes: procs });
  assert.ok(performance.now() - t < 300, `took ${performance.now() - t} ms`);
});

test('readMessages: roles, tool summaries, redaction, order', async () => {
  const m = await readMessages(ids.messages, { claudeDir: root });
  assert.deepEqual(m.map((x) => x.role), ['user', 'assistant', 'tool', 'assistant']);
  assert.equal(m[2].text, 'Bash npm test');
  assert.doesNotMatch(JSON.stringify(m), /AAAAAAAAAAAAAAAA|abcdefghijklmnop1234/);
  assert.match(m[0].text, /\[redacted\]/);
  assert.equal(m[0].at, T0);
  assert.equal((await readMessages(ids.messages, { claudeDir: root, limit: 2 })).length, 2);
});

test('readMessages caps text at 2000 characters', async () => {
  const m = await readMessages(ids.long, { claudeDir: root });
  assert.equal(m.length, 1);
  assert.ok(m[0].text.length <= 2000);
});

test('readMessages rejects bad ids without touching the disk', async () => {
  for (const bad of ['../../etc/passwd', 'abc', '', null, undefined, ids.working + '/../x', 42]) {
    assert.deepEqual(await readMessages(bad, { claudeDir: root }), []);
  }
  assert.deepEqual(await readMessages(ids.nofile, { claudeDir: root }), []);
});

test('normalizeProcs maps accounts and session ids', () => {
  const rows = [
    { pid: 5, ppid: 1, exe: 'C:\\Users\\x\\AppData\\Local\\Claude-Account3\\claude-code\\1\\claude.exe', sid: null, res: 'ABCDEF01-1111-4111-8111-111111111111', model: 'm', pm: 'auto', started: 7 },
    { pid: 6, ppid: 5, exe: 'C:\\Users\\x\\AppData\\Local\\Claude-Data\\claude.exe', sid: '22222222-2222-4222-8222-222222222222', started: 8 },
  ];
  const p = normalizeProcs(rows);
  assert.equal(p[0].account, 'account3');
  assert.equal(p[0].sessionId, 'abcdef01-1111-4111-8111-111111111111');
  assert.equal(p[1].account, 'main');
  assert.equal(p[1].parentPid, 5);
  assert.equal(normalizeProcs(rows[0]).length, 1);
  assert.deepEqual(normalizeProcs(null), []);
});

test('listClaudeProcesses resolves to an array and is cached', { timeout: 30000 }, async () => {
  const a = await listClaudeProcesses();
  assert.ok(Array.isArray(a));
  const t = performance.now();
  const b = await listClaudeProcesses();
  assert.equal(a, b);
  assert.ok(performance.now() - t < 50);
});

import { createProcessLister } from '../../src/sessions/processes.js';

test('process lister returns the stale list while one refresh is pending', async () => {
  let clock = 0;
  let calls = 0;
  let release;
  const fetchProcs = () => {
    calls++;
    if (calls === 1) return Promise.resolve([{ pid: 1 }]);
    return new Promise((res) => { release = () => res([{ pid: 2 }]); });
  };
  const list = createProcessLister(fetchProcs, 5000, () => clock);
  assert.deepEqual(await list(), [{ pid: 1 }]); // first call waits
  clock = 6000; // cache expired
  const t = performance.now();
  assert.deepEqual(await list(), [{ pid: 1 }]); // stale, immediately
  assert.deepEqual(await list(), [{ pid: 1 }]);
  assert.ok(performance.now() - t < 50);
  assert.equal(calls, 2); // exactly one refresh, not two
  release();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(await list(), [{ pid: 2 }]); // refreshed list replaced the cache
  assert.equal(calls, 2);
});

test('process lister swallows refresh errors and keeps the old list', async () => {
  let clock = 0, n = 0;
  const list = createProcessLister(() => (++n === 1 ? Promise.resolve([{ pid: 1 }]) : Promise.reject(new Error('boom'))), 100, () => clock);
  await list();
  clock = 1000;
  assert.deepEqual(await list(), [{ pid: 1 }]);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(await list(), [{ pid: 1 }]);
});

test('process lister: a failed first read answers [], is retried in the background, and nobody waits for the retry', async () => {
  let clock = 0, n = 0;
  const list = createProcessLister(() => (++n === 1 ? Promise.reject(new Error('timeout')) : Promise.resolve([{ pid: 9 }])), 100, () => clock);
  assert.deepEqual(await list(), []);
  assert.deepEqual(await list(), []);
  assert.equal(n, 1); // not asked again at once
  clock = 200;
  assert.deepEqual(await list(), []);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(await list(), [{ pid: 9 }]);
});

test('process lister: after a quiet spell the next call waits for a new list; failing reads are reported', async () => {
  let clock = 1, n = 0, fail = false;
  const list = createProcessLister(() => (fail ? Promise.reject(new Error('x')) : Promise.resolve([{ pid: ++n }])), 100, () => clock);
  assert.deepEqual(await list(), [{ pid: 1 }]);
  assert.equal(list.trouble(), null);
  clock += 3_600_000;
  assert.deepEqual(await list(), [{ pid: 2 }]); // not the hour-old one
  const good = clock;
  fail = true;
  clock += 40_000;
  assert.deepEqual(await list(), [{ pid: 2 }]);
  assert.deepEqual(list.trouble(), { since: good });
  fail = false;
  clock += 200;
  await list();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(list.trouble(), null);
});

test('the real process reader rejects on a failure instead of reporting "nothing runs"', async () => {
  const answer = (err, stdout) => (file, args, opts, cb) => { setImmediate(cb, err, stdout); return { unref() {} }; };
  assert.deepEqual(await runPowerShell(answer(null, '[]\r\n')), []);
  assert.equal((await runPowerShell(answer(null, '[{"pid":7,"ppid":1,"exe":"C:\\\\x\\\\claude.exe"}]')))[0].pid, 7);
  for (const [err, out] of [[new Error('exit 1'), ''], [new Error('exit 1'), '[]'], [null, ''], [null, '\r\n'], [null, '[{']]) {
    await assert.rejects(runPowerShell(answer(err, out)), /process list/);
  }
  await assert.rejects(runPowerShell(() => { throw new Error('spawn'); }), /process list failed/);
});

test('the PowerShell query itself: a failed query exits 1 and prints nothing, "no such program" prints []', { skip: process.platform !== 'win32' }, async () => {
  const run = (script) => new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 120000 }, (err, stdout) => resolve({ code: err ? err.code : 0, out: String(stdout).trim() }));
  });
  const broken = PS_SCRIPT.replace('Win32_Process', 'Win32_NoSuchClassHere');
  const nobody = PS_SCRIPT.replace('claude.exe', 'no-such-program-here.exe');
  assert.ok(broken !== PS_SCRIPT && nobody !== PS_SCRIPT);
  assert.deepEqual(await Promise.all([run(broken), run(nobody)]), [{ code: 1, out: '' }, { code: 0, out: '[]' }]);
});

test('no part of a token near a cut point reaches activity, question or messages', async () => {
  const tok = 'ghp_' + 'Zq7'.repeat(12);
  const pad = 'a '.repeat(66); // 132 chars, so the token straddles the 140-char cut
  const id = '77777777-7777-4777-8777-777777777777';
  const lines = [
    { type: 'user', isSidechain: false, timestamp: '2026-12-18T10:00:00.000Z', message: { content: 'go' } },
    { type: 'assistant', isSidechain: false, timestamp: '2026-12-18T10:00:05.000Z', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: pad + tok + ' ' + 'b '.repeat(3000) + 'x '.repeat(10) + '\n\n' + 'q '.repeat(140) + tok + ' ok?' }] } },
  ];
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-tok-'));
  const proj = path.join(root2, 'projects', 'p');
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  // token straddling the 140 cut
  const lines2 = [{ type: 'assistant', isSidechain: false, timestamp: '2026-12-18T10:00:05.000Z', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'w'.repeat(1) + ' ' + 'a '.repeat(62) + 'ghp_' + 'Zq7'.repeat(12) + ' tail' }] } }];
  const id2 = '88888888-8888-4888-8888-888888888888';
  fs.mkdirSync(path.join(root2, 'projects', 'q'));
  fs.writeFileSync(path.join(root2, 'projects', 'q', `${id2}.jsonl`), lines2.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const pr = { pid: 777, parentPid: 0, exePath: '', account: 'main', sessionId: id, startedAt: 1 };
  const r = await scanSessions({ claudeDir: root2, now: T0 + 60_000, processes: [pr] });
  const s = r.sessions.find((x) => x.id === id);
  assert.ok(s);
  const frag = /ghp_|Zq7Zq7/;
  assert.doesNotMatch(s.activity, frag);
  assert.doesNotMatch(s.question || '', frag);
  assert.match(s.question, /\[redacted\]/);
  for (const m of await readMessages(id, { claudeDir: root2 })) assert.doesNotMatch(m.text, frag);
  const r2 = await scanSessions({ claudeDir: root2, now: T0 + 60_000, processes: [{ ...pr, pid: 778, sessionId: id2 }] });
  assert.doesNotMatch(r2.sessions[0].activity, frag);
  fs.rmSync(root2, { recursive: true, force: true });
});
