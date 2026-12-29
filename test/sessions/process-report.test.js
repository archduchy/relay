// What the live sessions started: made-up process tables, and the real query script on made-up processes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tableScript, readTable } from '../../src/sessions/processes.js';
import { createProcessReport, buildReport, cleanWhat } from '../../src/process-report.js';

const KEY = 'sk-ant-' + 'Zz9'.repeat(8);
const proc = (pid, ppid, name, started, more = {}) => ({ pid, ppid, name, what: '', ticks: 0, bytes: 100, started, ...more });
const sessions = [
  { id: 'one', pid: 10, title: 'First', accountLabel: 'Account 3' },
  { id: 'two', pid: 20, title: `Second ${KEY}`, accountLabel: 'Main account' },
  { id: 'gone', pid: 99, title: 'No process', accountLabel: 'Main account' },
];
const table = () => ({
  ms: 1000,
  procs: [
    proc(10, 1, 'claude.exe', 1000, { ticks: 1_000_000 }),
    proc(11, 10, 'node.exe', 1100, { what: 'server.js', ticks: 4_000_000, bytes: 500 }),
    proc(12, 11, 'python.exe', 1200, { what: KEY }),
    proc(13, 10, 'old.exe', 900), // older than its "parent": the id was used again
    proc(14, 13, 'child-of-old.exe', 950),
    proc(15, 10, 'hub.exe', 1300, { what: 'cli.js' }),
    proc(20, 10, 'claude.exe', 1400),
    proc(21, 20, 'bash.exe', 1500, { ticks: 8_000_000 }),
    proc(30, 1, 'chrome.exe', 100, { ticks: 5_000_000, bytes: 1000 }),
  ],
});

test('families: by parent and start time, sessions apart, Claude and the hub named plainly, the rest summed', () => {
  const r = buildReport(table(), sessions, { hubPid: 15, cores: 10 });
  assert.deepEqual(r.families.map((f) => f.sessionId), ['two', 'one']); // by CPU
  const one = r.families[1];
  assert.deepEqual(one.processes.map((p) => [p.pid, p.what]), [[11, 'server.js'], [10, 'Claude'], [15, 'Relay'], [12, '']]);
  assert.equal(one.cpu, 5); // 5e6 ticks of 100 ns in 1000 ms on 10 cores
  assert.equal(one.bytes, 800);
  assert.equal(one.accountLabel, 'Account 3');
  assert.deepEqual(r.families[0].processes.map((p) => p.pid), [21, 20]);
  assert.deepEqual(r.other, { cpu: 5, bytes: 1200 });
  assert.equal(r.cpu, 18);
  assert.ok(!JSON.stringify(r).includes('sk-ant-'));
  for (const bad of [KEY + '.js', 'a b c', 'x.js --key=1', '..\\x.js', 'name=value.js', '', null]) assert.equal(cleanWhat(bad), '', String(bad));
});

test('a session whose id now belongs to another program has no family', () => {
  const t = { ms: 1000, procs: [proc(10, 1, 'notepad.exe', 1000), proc(11, 10, 'x.exe', 1100)] };
  assert.deepEqual(buildReport(t, sessions, { hubPid: 1, cores: 1 }).families, []);
});

test('one look shared by callers at once, kept 10 s, a failure is tried again', async () => {
  let looks = 0;
  let fail = false;
  let t = 0;
  const report = createProcessReport({
    fetchTable: async () => { looks++; if (fail) throw new Error('no'); return table(); },
    now: () => t, hubPid: 1, cores: 1, memory: () => ({ used: 1, total: 2 }),
  });
  const [a, b] = await Promise.all([report.get(sessions), report.get([])]);
  assert.equal(looks, 1);
  assert.equal(a.families.length, 2);
  assert.deepEqual(b.families, []);
  assert.deepEqual(a.memory, { used: 1, total: 2 });
  t = 9999;
  await report.get(sessions);
  assert.equal(looks, 1);
  t = 10000;
  fail = true;
  await assert.rejects(report.get(sessions));
  fail = false;
  assert.equal((await report.get(sessions)).at, 10000);
  assert.equal(looks, 3);
});

// The real script, with made-up processes where Windows would list them.
test('query: only a script’s file name comes out of a command line, never an argument or a value', { timeout: 60000 }, async () => {
  const commands = [
    [`"C:\\Program Files\\nodejs\\node.exe" D:\\app\\server.js --key=${KEY}`, 'server.js'],
    [`node.exe --api-token ${KEY}.js D:\\app\\run.mjs`, 'run.mjs'],
    [`python.exe -c "open('x').write('${KEY}') # y.py"`, ''],
    [`powershell.exe -NoProfile -File "D:\\my tools\\do it.ps1" -Password hunter2`, 'do it.ps1'],
    [`cmd.exe /c "set KEY=${KEY} && run.bat"`, ''],
    [`cmd.exe /c "C:\\a\\tool.bat hunter2.sh"`, ''],
    [`node.exe -e "require('secret.js')"`, ''],
    [`node.exe KEY=${KEY}.js https://h/x.js`, ''],
    [`git.exe push`, ''],
  ];
  const made = (first) => commands.map(([c], i) => `[pscustomobject]@{ ProcessId = ${i + 100}; ParentProcessId = 1; Name = 'x.exe'; CreationDate = [datetime]'2026-01-02T03:04:05'; `
    + `KernelModeTime = ${first ? 10 : 30}; UserModeTime = ${first ? 5 : 25}; WorkingSetSize = 4096${first ? `; CommandLine = '${c.replaceAll("'", "''")}'` : ''} }`).join('\n');
  const got = await readTable(undefined, tableScript(made(true), made(false), 20));
  assert.deepEqual(got.procs.map((p) => p.what), commands.map(([, what]) => what));
  assert.ok(got.ms >= 15);
  assert.equal(got.procs[0].ticks, 40);
  assert.equal(got.procs[0].bytes, 4096);
  assert.ok(got.procs[0].started > 0);
  const text = JSON.stringify(got);
  assert.ok(!text.includes('sk-ant-') && !text.includes('hunter2'));
  await assert.rejects(readTable(undefined, tableScript('Get-CimInstance Win32_NoSuchClass -ErrorAction Stop', '@()', 1)), /process table/);
});
