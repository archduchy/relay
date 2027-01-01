// The first look after a start: a quick list stands in until Windows has given the whole one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { createProcessLister, joinSessionFiles, runPowerShell, QUICK_SCRIPT } from '../../src/sessions/processes.js';

const tick = () => new Promise((r) => setImmediate(r));
const later = () => { let give, fail; const p = new Promise((a, b) => { give = a; fail = b; }); return { p, give, fail }; };
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';

test('first look: shown before the whole list is there, which then takes its place for good', async () => {
  const whole = later(), quick = later();
  let asked = 0;
  const list = createProcessLister(() => whole.p, 5000, () => 1000, () => { asked++; return quick.p; });
  const first = list(), second = list();
  quick.give([{ pid: 1 }]);
  assert.deepEqual(await first, [{ pid: 1 }]);
  assert.deepEqual(await second, [{ pid: 1 }]);
  assert.deepEqual(await list(), [{ pid: 1 }]);
  whole.give([{ pid: 1, parentPid: 4 }, { pid: 2 }]);
  await tick();
  assert.deepEqual(await list(), [{ pid: 1, parentPid: 4 }, { pid: 2 }]);
  assert.equal(asked, 1);
  assert.equal(list.trouble(), null);
});

test('first look: one that fails, finds nothing or comes late changes nothing', async () => {
  for (const how of ['fail', 'nothing', 'late']) {
    const whole = later(), quick = later();
    const list = createProcessLister(() => whole.p, 5000, () => 1000, () => quick.p);
    let got = null;
    const first = list().then((v) => { got = v; });
    if (how === 'fail') quick.fail(new Error('boom'));
    if (how === 'nothing') quick.give([]);
    await tick(); await tick();
    assert.equal(got, null, `${how}: still waiting for the whole list`);
    whole.give([{ pid: 9 }]);
    await first;
    if (how === 'late') { quick.give([{ pid: 1 }]); await tick(); }
    assert.deepEqual(got, [{ pid: 9 }], how);
    assert.deepEqual(await list(), [{ pid: 9 }], how);
  }
});

test('first look: an empty whole list is not replaced by what the quick one said', async () => {
  const whole = later();
  const list = createProcessLister(() => whole.p, 5000, () => 1000, async () => [{ pid: 1 }]);
  assert.deepEqual(await list(), [{ pid: 1 }]);
  whole.give([]);
  await tick();
  assert.deepEqual(await list(), []);
});

test('session files: only the file of this very process counts, and only its id is used', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-quick-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (pid, o) => fs.writeFileSync(path.join(dir, `${pid}.json`), typeof o === 'string' ? o : JSON.stringify(o));
  const row = (pid, more = {}) => ({ pid, exe: 'C:\\x\\Claude-Account3\\claude.exe', file: '134432010887092540', started: 1798727488709, ...more });
  put(1, { pid: 1, sessionId: A.toUpperCase(), procStart: '134432010887092540', cwd: 'D:\\secret place' });
  put(2, { pid: 2, sessionId: B, procStart: '134432010887092541' }); // an earlier process with this number
  put(3, { pid: 3, sessionId: '../../x', procStart: '134432010887092540' });
  put(4, '{"half');
  put(5, { sessionId: B, procStart: '134432010887092540', more: 'x'.repeat(70000) });
  const said = [], warn = console.warn;
  console.warn = (m) => said.push(String(m));
  try {
    assert.deepEqual(await joinSessionFiles([row(1), row(2), row(3), row(4), row(5), row(6), row('1'), null], dir), [{
      pid: 1, parentPid: 0, exePath: 'C:\\x\\Claude-Account3\\claude.exe', account: 'account3', sessionId: A, model: null, permissionMode: null, startedAt: 1798727488709,
    }]);
    assert.deepEqual(await joinSessionFiles('no list', dir), []);
  } finally { console.warn = warn; }
  assert.equal(said.length, 1, said.join('\n')); // the half-written one; a missing file is nothing unusual
  assert.doesNotMatch(said[0], /half|secret/);
});

test('session files: a session under another one knows it, also past processes that are no session', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-quick-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [pid, sessionId] of [[1, A], [4, B]]) fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({ pid, sessionId, procStart: '7' }));
  const row = (pid, ppid) => ({ pid, ppid, exe: 'C:\\x\\claude.exe', file: '7', started: 5 });
  const got = await joinSessionFiles([row(1, 2), row(2, 9), row(3, 1), row(4, 3)], dir);
  assert.deepEqual(got.map((p) => [p.pid, p.parentPid]), [[1, 0], [4, 1]]);
  const ring = await joinSessionFiles([row(4, 5), row(5, 6), row(6, 5)], dir);
  assert.deepEqual(ring.map((p) => [p.pid, p.parentPid]), [[4, 0]]);
});

test('quick list: the real script gives the parent of each process', { skip: process.platform !== 'win32' }, async (t) => {
  const kid = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { windowsHide: true });
  t.after(() => kid.kill());
  const rows = await runPowerShell(execFile, QUICK_SCRIPT.replace('Get-Process claude', 'Get-Process node'), (r) => r);
  assert.equal(rows.find((r) => r.pid === kid.pid)?.ppid, process.pid);
});
