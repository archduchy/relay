// The PowerShell that stays open for the list of running sessions: a made-up one, and the real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { execFile, spawn } from 'node:child_process';
import { createListShell, runPowerShell, LIST_LOOP, PS_SCRIPT } from '../../src/sessions/processes.js';

const ROWS = '[{"pid":7,"ppid":1,"exe":"C:\\\\x\\\\claude.exe"}]\r\n';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** `say(n)` gives what the shell does with its nth question over all shells: text it prints, or a function that gets it. */
function fake(say, idleMs) {
  const shells = [];
  let asked = 0;
  const ask = createListShell((file, args, opts) => {
    const c = Object.assign(new EventEmitter(), { file, args, opts, kills: 0, stdin: new EventEmitter(), stdout: new EventEmitter(), unref() {} });
    c.kill = () => { if (!c.kills) setImmediate(() => c.emit('close')); c.kills = 1; };
    c.stdout.setEncoding = c.stdout.unref = c.stdin.unref = () => {};
    c.print = (text) => c.stdout.emit('data', text);
    c.stdin.write = (text) => {
      assert.equal(text, '\n');
      const does = say(++asked);
      setImmediate(() => (typeof does === 'function' ? does(c) : c.print(does)));
    };
    shells.push(c);
    return c;
  }, idleMs);
  return { shells, ask, read: () => runPowerShell(ask, LIST_LOOP) };
}

test('list shell: one PowerShell answers every question, without a window, also when an answer comes in pieces', async () => {
  const f = fake((n) => (n === 2 ? (c) => { c.print(ROWS.slice(0, 9)); c.print(ROWS.slice(9)); } : n === 3 ? '[]\r\n' : ROWS));
  assert.deepEqual((await f.read()).map((p) => p.pid), [7]);
  assert.deepEqual((await f.read()).map((p) => p.pid), [7]);
  assert.deepEqual(await f.read(), []);
  assert.equal(f.shells.length, 1);
  assert.equal(f.shells[0].kills, 0);
  assert.equal(f.shells[0].file, 'powershell.exe');
  assert.deepEqual(f.shells[0].opts, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  assert.equal(Buffer.from(f.shells[0].args.at(-1), 'base64').toString('utf16le'), LIST_LOOP);
});

test('list shell: one that ends, fails, or prints something unreadable is a failure and is replaced', async () => {
  const bad = [
    (c) => c.emit('close'), (c) => c.emit('error', new Error('spawn')), (c) => c.stdin.emit('error', new Error('EPIPE')),
    '\r\n', '[{\r\n', 'x\r\n[]\r\n',
  ];
  const f = fake((n) => (n % 2 ? bad[(n - 1) / 2] : ROWS));
  for (let i = 0; i < bad.length; i++) {
    await assert.rejects(f.read(), /process list/, `case ${i}`);
    assert.ok(f.shells.at(-1).kills, `case ${i}`);
    assert.equal((await f.read())[0].pid, 7, `case ${i}`);
    f.shells.at(-1).emit('close'); // so the next case starts a shell of its own
  }
  assert.equal(f.shells.length, bad.length * 2);
});

test('list shell: one that hangs is ended after the time limit, and what it still says answers nobody', async () => {
  const f = fake((n) => (n === 1 ? () => {} : ROWS));
  const ask = () => new Promise((resolve, reject) => f.ask('powershell.exe', [], { timeout: 40, maxBuffer: 1000 }, (err, out) => (err ? reject(err) : resolve(out))));
  await assert.rejects(ask(), /process list failed/);
  assert.equal(f.shells[0].kills, 1);
  const next = ask();
  f.shells[0].print('[]\r\n');
  assert.equal(await next, ROWS);
  assert.equal(f.shells.length, 2);
  f.shells[1].print(ROWS); // nobody asked: its next answer could belong to an older question
  assert.equal(f.shells[1].kills, 1);
});

test('list shell: more than maxBuffer is a failure', async () => {
  const f = fake(() => ROWS);
  await assert.rejects(new Promise((resolve, reject) => f.ask('powershell.exe', [], { timeout: 1000, maxBuffer: 10 }, (err, out) => (err ? reject(err) : resolve(out)))), /process list failed/);
  assert.equal(f.shells[0].kills, 1);
});

test('list shell: it ends when nobody asks for a while, and a question before that keeps it', async () => {
  const f = fake(() => ROWS, 300);
  await f.read();
  await wait(150);
  await f.read();
  assert.deepEqual(f.shells.map((c) => c.kills), [0]);
  await wait(450);
  assert.deepEqual(f.shells.map((c) => c.kills), [1]);
  assert.equal((await f.read())[0].pid, 7);
  assert.equal(f.shells.length, 2);
});

const run = (script, input) => new Promise((resolve) => {
  const c = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 120000 }, (err, stdout) => resolve({ code: err ? err.code : 0, out: String(stdout) }));
  c.stdin.end(input);
});

test('the open query itself: a list per line, a failed query exits 1 and prints nothing, a closed stdin ends it', { skip: process.platform !== 'win32' }, async () => {
  assert.ok(LIST_LOOP.includes(PS_SCRIPT));
  const broken = LIST_LOOP.replace('Win32_Process', 'Win32_NoSuchClassHere');
  const nobody = LIST_LOOP.replace('claude.exe', 'no-such-program-here.exe');
  assert.deepEqual(await run(broken, '\n\n'), { code: 1, out: '' });
  assert.deepEqual(await run(nobody, '\n\n'), { code: 0, out: '[]\r\n[]\r\n' });
});

test('the open query asks Windows again only when a claude.exe came or went, when none is seen, or after a minute', { skip: process.platform !== 'win32' }, async () => {
  const made = `function Get-CimInstance { $global:asked++; [pscustomobject]@{ ProcessId = $global:asked; CommandLine = '--model m' } }
function Get-Process { $global:n++; $at = [datetime]::new(2026, 1, 1); if ($global:n -gt 1) { $at = $at.AddTicks(1) }
  if ($global:n -lt 5) { [pscustomobject]@{ Id = 9; StartTime = $at }; if ($global:n -eq 4) { [pscustomobject]@{ Id = 8; StartTime = $at } } } }
`;
  const pids = async (script) => (await run(made + script, '\n'.repeat(6))).out.trim().split('\r\n').map((line) => JSON.parse(line)[0].pid);
  assert.deepEqual(await pids(LIST_LOOP), [1, 2, 2, 3, 4, 5]); // same id with another start, the same again, one more, none, none
  const old = LIST_LOOP.replace('60000', '-1');
  assert.notEqual(old, LIST_LOOP);
  assert.deepEqual(await pids(old), [1, 2, 3, 4, 5, 6]);
});

test('the hub keeps one PowerShell after a list, is not kept alive by it, and leaves none behind', { skip: process.platform !== 'win32', timeout: 180000 }, async () => {
  const url = new URL('../../src/sessions/processes.js', import.meta.url).href;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-shell-'));
  const script = path.join(dir, 'hub.mjs');
  fs.writeFileSync(script, `import { listClaudeProcesses } from ${JSON.stringify(url)}; process.stdin.once('data', () => process.stdin.destroy()); await listClaudeProcesses(); console.log(listClaudeProcesses.trouble() ? 'failed' : 'listed');`);
  const hub = spawn(process.execPath, [script], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const ended = new Promise((r) => { hub.on('close', r); });
  try {
    assert.equal(String(await Promise.race([ended, new Promise((r) => { hub.stdout.once('data', r); })])).trim(), 'listed');
    const shells = await new Promise((resolve, reject) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `@(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' AND ParentProcessId=${hub.pid}" -ErrorAction Stop).ProcessId`],
        { windowsHide: true, timeout: 120000 }, (err, stdout) => (err ? reject(err) : resolve(stdout.split(/\s+/).filter(Boolean).map(Number))));
    });
    assert.equal(shells.length, 1);
    hub.stdin.write('end\n');
    assert.equal(await ended, 0);
    const there = () => { try { process.kill(shells[0], 0); return true; } catch { return false; } };
    for (let i = 0; i < 100 && there(); i++) await wait(100);
    assert.equal(there(), false);
  } finally { hub.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
});
