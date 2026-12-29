// The operator's wait reducer, stuck times in the flag rules, and the sizes of all histories, on made-up files.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitReducer } from '../../src/sessions/work.js';
import { computeFlag } from '../../src/sessions/flags.js';
import { historiesReport } from '../../src/sessions/histories.js';
import { scanSessions, operatorSession, followerIdle } from '../../src/sessions/index.js';

const ID1 = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const at = (n) => new Date(Date.parse('2026-12-22T10:00:00Z') + n * 1000).toISOString();
const bash = (command, n, extra = {}) => ({ type: 'assistant', timestamp: at(n), message: { content: [{ type: 'tool_use', id: `t${n}`, name: 'Bash', input: { command } }] }, ...extra });

test('only a real run of cli.js wait counts', () => {
  const run = (entry) => { const s = waitReducer.init(); waitReducer.line(s, entry); return s.at > 0; };
  for (const c of ['node src/cli.js wait', 'node "D:\\claude\\claude app\\src\\cli.js" wait', 'cd "D:/x" && node src/cli.js wait', "node 'D:/a b/src/cli.js' wait"]) {
    assert.ok(run(bash(c, 1)), c);
  }
  for (const c of ['grep -n "cli.js wait" docs', 'echo node src/cli.js wait', 'node src/cli.js waiting', 'node src/cli.js chat wait']) assert.ok(!run(bash(c, 1)), c);
  assert.ok(!run(bash('node src/cli.js wait', 1, { isSidechain: true })));
});

test('a folder time moves the stuck line both ways', () => {
  const state = { lastMain: { role: 'user' }, openTools: [], contextTokens: 0, lastTs: 0 };
  const flag = (quietMin, stuckMs) => computeFlag(state, { now: 1e9, mtimeMs: 1e9 - quietMin * 60000, stuckMs }).flag;
  assert.equal(flag(5), 'working');
  assert.equal(flag(5, 3 * 60000), 'stuck');
  assert.equal(flag(30, 60 * 60000), 'working');
  assert.equal(flag(11), 'stuck');
});

function claudeDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-hist-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function history(dir, rel, lines) {
  const f = path.join(dir, 'projects', ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return fs.statSync(f).size;
}

test('the scan names the session that waited last and gives each folder its time', async (t) => {
  const dir = claudeDir(t);
  const cwd = 'D:\\made\\op';
  history(dir, `D--made-op/${ID1}.jsonl`, [bash('node src/cli.js wait', 1, { cwd })]);
  history(dir, `D--made-op/${ID2}.jsonl`, [bash('node src/cli.js wait', 2, { cwd })]);
  const processes = [ID1, ID2].map((sessionId, i) => ({ sessionId, pid: i + 1, parentPid: 0, account: 'main', startedAt: 1 }));
  const asked = [];
  await scanSessions({ claudeDir: dir, processes, stuckMs: (c) => { asked.push(c); return 60000; } });
  await followerIdle();
  assert.equal(operatorSession(), ID2);
  assert.deepEqual(asked, [cwd, cwd]);
  await scanSessions({ claudeDir: dir, processes: [] });
  assert.equal(operatorSession(), null);
});

test('histories: files, bytes and ages per folder, subagents counted, the largest named and redacted', async (t) => {
  const dir = claudeDir(t);
  const token = 'ghp_' + 'a1B2'.repeat(8);
  const big = history(dir, `D--made-one/${ID1}.jsonl`, [{ type: 'custom-title', customTitle: `Big ${token}` }, { type: 'user', cwd: 'D:\\made\\one', message: { content: 'x'.repeat(5000) } }]);
  const sub = history(dir, `D--made-one/${ID1}/subagents/agent-a.jsonl`, [{ type: 'user', message: { content: 'y' } }]);
  const small = history(dir, `D--made-two/${ID2}.jsonl`, [{ type: 'custom-title', customTitle: 'Small' }]);
  fs.utimesSync(path.join(dir, 'projects', 'D--made-two', `${ID2}.jsonl`), 1000, 1000);
  const r = await historiesReport(dir, { now: () => 7 });
  assert.equal(r.at, 7);
  assert.deepEqual(r.projects.map((p) => [p.project, p.files, p.bytes]), [['one', 2, big + sub], ['D--made-two', 1, small]]);
  assert.equal(r.projects[1].oldestAt, 1_000_000);
  assert.equal(r.projects[1].newestAt, 1_000_000);
  assert.deepEqual(r.largest.map((l) => [l.project, l.bytes]), [['one', big], ['D--made-two', small]]);
  assert.ok(!r.largest[0].title.includes(token));
  assert.equal(r.largest[1].title, 'Small');
  assert.deepEqual((await historiesReport(path.join(dir, 'none'))).projects, []);
});
