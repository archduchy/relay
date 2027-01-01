import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { warnOnce, warnUnlessMissing } from '../warn.js';

// One PowerShell call, no window. The command line never leaves PowerShell:
// only the four named arguments are extracted there and printed as JSON. A query that fails prints nothing and exits 1:
// "[]" only ever means that no claude.exe runs.
export const PS_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
try { $p = @(Get-CimInstance Win32_Process -Filter "Name='claude.exe'" -ErrorAction Stop) } catch { exit 1 }
$r = @($p | ForEach-Object {
  $c = [string]$_.CommandLine
  $sid = $null; $res = $null; $mod = $null; $pm = $null
  if ($c -match '--session-id[= ]"?([0-9a-fA-F-]{36})') { $sid = $Matches[1] }
  if ($c -match '--resume[= ]"?([0-9a-fA-F-]{36})') { $res = $Matches[1] }
  if ($c -match '--model[= ]"?([A-Za-z0-9._\\[\\]-]+)') { $mod = $Matches[1] }
  if ($c -match '--permission-mode[= ]"?([A-Za-z0-9_-]+)') { $pm = $Matches[1] }
  $st = 0
  if ($_.CreationDate) { $st = [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() }
  [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; exe = $_.ExecutablePath; sid = $sid; res = $res; model = $mod; pm = $pm; started = $st }
})
ConvertTo-Json -InputObject $r -Compress
`;

/**
 * The same query for a PowerShell that stays open: one list for each line on its stdin, until that closes. A command line
 * never changes, so Windows is asked again only when a claude.exe came or went, or after a minute.
 */
export const LIST_LOOP = `
$was = ''; $age = [Diagnostics.Stopwatch]::StartNew()
while ($null -ne [Console]::In.ReadLine()) {
  $now = @(Get-Process claude -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id) $($_.StartTime.Ticks)" } | Sort-Object) -join ';'
  if (-not $now -or $now -ne $was -or $age.ElapsedMilliseconds -gt 60000) {
    $list = & {${PS_SCRIPT}}
    $was = $now; $age.Restart()
  }
  $list
}`;

/**
 * The first look after a start. The query above takes Windows 3 to 20 s; this asks only which claude.exe run, since when,
 * from where and started by whom (about a second). .NET has the question for the parent built in, but not public: where it
 * is missing, the parent is 0. Which session each one is comes from Claude's own small file about it (`joinSessionFiles`).
 * The model and the permission mode follow with the first whole list.
 */
export const QUICK_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$dll = [Diagnostics.Process].Assembly
$ask = $dll.GetType('Microsoft.Win32.NativeMethods').GetMethod('NtQueryInformationProcess')
$basic = $dll.GetType('Microsoft.Win32.NativeMethods+NtProcessBasicInfo')
$up = $basic.GetField('InheritedFromUniqueProcessId')
$r = @(Get-Process claude | Where-Object { $_.Path -and $_.StartTime } | ForEach-Object {
  $ppid = 0; $i = [Activator]::CreateInstance($basic, $true)
  if ($ask.Invoke($null, @($_.SafeHandle, 0, $i, [Runtime.InteropServices.Marshal]::SizeOf($i), $null)) -eq 0) { $ppid = [int]$up.GetValue($i) }
  [pscustomobject]@{ pid = [int]$_.Id; ppid = $ppid; exe = $_.Path; file = [string]$_.StartTime.ToFileTimeUtc(); started = [DateTimeOffset]::new($_.StartTime).ToUnixTimeMilliseconds() }
})
ConvertTo-Json -InputObject $r -Compress
`;

const SESSION_FILE_BYTES = 64 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The rows of QUICK_SCRIPT whose process has a file `<pid>.json` in `dir`, as normalizeProcs gives them. A file left by an
 *  earlier process with the same number has another start time and does not count. Only its id and its time are used.
 *  parentPid: the nearest session above it, 0 for none. */
export async function joinSessionFiles(rows, dir = path.join(os.homedir(), '.claude', 'sessions')) {
  const all = Array.isArray(rows) ? rows : [];
  const joined = (await Promise.all(all.map(async (r) => {
    if (!Number.isInteger(r?.pid)) return null;
    try {
      const file = path.join(dir, `${r.pid}.json`);
      if ((await fs.stat(file)).size > SESSION_FILE_BYTES) return null;
      const said = JSON.parse(await fs.readFile(file, 'utf8'));
      return String(said?.procStart) === r.file && UUID.test(said.sessionId) ? { ...r, sid: said.sessionId } : null;
    } catch (err) {
      warnUnlessMissing('the file of a running session was not read', err);
      return null;
    }
  }))).filter(Boolean);
  const up = new Map(all.map((r) => [r?.pid, r?.ppid])), sessions = new Set(joined.map((r) => r.pid));
  return normalizeProcs(joined.map((r) => {
    let ppid = r.ppid;
    for (let n = 0; n < 32 && ppid && !sessions.has(ppid); n++) ppid = up.get(ppid);
    return { ...r, ppid: sessions.has(ppid) ? ppid : 0 };
  }));
}

// G38/G39: every process with what it has used, for one look. CPU is the difference of the processes' own CPU time
// between two samples. The command line never leaves PowerShell here either: only the file name of the script it runs.
const SAMPLE_MS = 800;
const TABLE_TIMEOUT_MS = 20000;
const TABLE_FIELDS = 'ProcessId,ParentProcessId,Name,CreationDate,KernelModeTime,UserModeTime,WorkingSetSize';
const FIRST_SOURCE = `Get-CimInstance Win32_Process -Property ${TABLE_FIELDS},CommandLine -ErrorAction Stop`;
const SECOND_SOURCE = `Get-CimInstance Win32_Process -Property ${TABLE_FIELDS} -ErrorAction Stop`;

/** The script; `first` and `second` are what give the processes (tests put made-up ones there). */
export function tableScript(first = FIRST_SOURCE, second = SECOND_SOURCE, sampleMs = SAMPLE_MS) {
  return `
$ErrorActionPreference = 'SilentlyContinue'
function Get-What($c) {
  $m = [regex]::Matches([string]$c, '"([^"]*)"|([^\\s"]+)')
  $skip = $false
  for ($i = 1; $i -lt $m.Count; $i++) {
    if ($m[$i].Groups[1].Success) { $a = $m[$i].Groups[1].Value } else { $a = $m[$i].Groups[2].Value }
    if ($skip) { $skip = $false; continue }
    if ($a -match '^(-c|-e|-p|-m|-lc|--eval|--print|-command|-encodedcommand|-enc|-ec)$') { break }
    if ($a -match '^(-|/)' -and $a -match '(key|token|secret|passw|pwd|auth|cred)') { $skip = $true; continue }
    if ($a.StartsWith('-') -or $a.Contains('=') -or $a.Contains('://')) { continue }
    if ($a.Contains(' ') -and $a -notmatch '^([A-Za-z]:[\\\\/]|\\\\\\\\)') { continue }
    if ($a -match '(?:^|[\\\\/])([\\w .()\\[\\]-]{1,80}\\.(js|mjs|cjs|ts|py|pyw|ps1|sh|bat|cmd|jar|rb|lua|luau|exe))$') {
      $leaf = $Matches[1]
      if ($leaf -notmatch '\\.\\w{1,5}\\s') { return $leaf }
    }
  }
  return ''
}
try {
  $w = [Diagnostics.Stopwatch]::StartNew()
  $a = @(${first})
  $a1 = $w.Elapsed.TotalMilliseconds
  Start-Sleep -Milliseconds ${sampleMs}
  $b0 = $w.Elapsed.TotalMilliseconds
  $b = @(${second})
  $b1 = $w.Elapsed.TotalMilliseconds
} catch { exit 1 }
$was = @{}
foreach ($p in $a) { $was[[string]$p.ProcessId] = $p }
$r = @($b | ForEach-Object {
  $id = [int]$_.ProcessId
  if ($id -eq 0 -or $id -eq $PID -or [int]$_.ParentProcessId -eq $PID) { return }
  $st = 0
  if ($_.CreationDate) { $st = [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() }
  $o = $was[[string]$id]
  $d = 0
  $what = ''
  if ($o -and $o.CreationDate -eq $_.CreationDate) {
    $d = ([double]$_.KernelModeTime + [double]$_.UserModeTime) - ([double]$o.KernelModeTime + [double]$o.UserModeTime)
    $what = Get-What $o.CommandLine
  }
  [pscustomobject]@{ pid = $id; ppid = [int]$_.ParentProcessId; name = [string]$_.Name; what = $what; ticks = $d; bytes = [double]$_.WorkingSetSize; started = $st }
})
ConvertTo-Json -InputObject @{ ms = (($b0 + $b1) - $a1) / 2; procs = $r } -Depth 3 -Compress
`;
}

/** `{ ms, procs: [{ pid, ppid, name, what, ticks (100 ns of CPU in `ms`), bytes, started }] }`; rejects when it cannot be read. */
export function readTable(run = execFile, script = tableScript()) {
  return new Promise((resolve, reject) => {
    const failed = () => reject(new Error('process table failed'));
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    try {
      const child = run(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        { windowsHide: true, timeout: TABLE_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
        (err, stdout) => {
          if (err || !stdout) return failed(); // never log err: it can echo the command
          try {
            const got = JSON.parse(String(stdout).trim());
            if (!(got.ms > 0) || !Array.isArray(got.procs)) return failed();
            resolve(got);
          } catch {
            failed();
          }
        },
      );
      try { child.unref(); child.stdout?.unref?.(); child.stderr?.unref?.(); } catch { /* ignore */ }
    } catch {
      failed();
    }
  });
}

const TTL_MS = 5000;
const OLD_MS = 30000; // a list older than this is waited for, not shown first
const WAIT_MS = 6000; // but no page waits longer than this
const SHELL_IDLE_MS = 60000; // the open PowerShell ends after this long without a question

export function accountFromPath(exePath) {
  const p = String(exePath || '');
  const m = /Claude-Account(\d+)/i.exec(p);
  if (m) return `account${m[1]}`;
  return 'main';
}

export function normalizeProcs(rows) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : rows ? [rows] : []) {
    if (!r || typeof r.pid !== 'number') continue;
    out.push({
      pid: r.pid,
      parentPid: typeof r.ppid === 'number' ? r.ppid : 0,
      exePath: r.exe || '',
      account: accountFromPath(r.exe),
      sessionId: (r.sid || r.res || null) && String(r.sid || r.res).toLowerCase(),
      model: r.model || null,
      permissionMode: r.pm || null,
      startedAt: typeof r.started === 'number' ? r.started : 0,
    });
  }
  return out;
}

// Starting a program blocks the thread that starts it , and on the main
// thread that would hold up every page. So a small worker starts it; one worker lives as long as the hub and never keeps it alive.
const WORKER_TAG = 'hub-process-lister';
let worker = null;
const waiting = new Map(); // 'list' | 'table' | 'quick' -> { resolve, reject, timer } of the one read of that kind in flight

function settle(kind, how, value) {
  const w = waiting.get(kind);
  waiting.delete(kind);
  if (w) { clearTimeout(w.timer); w[how](value); }
}

function dropWorker(w) {
  if (worker !== w) return;
  worker = null;
  for (const kind of [...waiting.keys()]) settle(kind, 'reject', new Error('process list failed'));
}

function askWorker(kind = 'list') {
  return new Promise((resolve, reject) => {
    if (!worker) {
      const w = new Worker(new URL(import.meta.url), { workerData: WORKER_TAG });
      w.on('message', (m) => (m?.ok ? settle(m.kind, 'resolve', m.value) : settle(m?.kind, 'reject', new Error('process list failed'))));
      w.on('error', () => dropWorker(w));
      w.on('exit', () => dropWorker(w));
      w.unref();
      worker = w;
    }
    const w = worker;
    const timer = setTimeout(() => { dropWorker(w); w.terminate(); }, 30000);
    timer.unref();
    waiting.set(kind, { resolve, reject, timer });
    w.postMessage(kind);
  });
}

if (!isMainThread && workerData === WORKER_TAG) {
  const listShell = createListShell();
  parentPort.on('message', (kind) => {
    (kind === 'table' ? readTable() : kind === 'quick' ? runPowerShell(execFile, QUICK_SCRIPT, (rows) => rows) : runPowerShell(listShell, LIST_LOOP)).then(
      (value) => parentPort.postMessage({ kind, ok: true, value }),
      () => parentPort.postMessage({ kind, ok: false }),
    );
  });
}

/**
 * Keeps one PowerShell open for LIST_LOOP. What it returns is called like execFile, one question at a time. A shell
 * that ends, takes longer than `timeout`, prints anything but one line of JSON or gets no question for `idleMs` is ended;
 * the next question starts another.
 */
export function createListShell(start = spawn, idleMs = SHELL_IDLE_MS) {
  let shell = null; // { child, out, done, timer }
  const later = (s, ms) => { clearTimeout(s.timer); s.timer = setTimeout(() => drop(s), ms); s.timer.unref(); };
  const answer = (s, err, line) => { const { done } = s; s.done = null; done?.(err, line); };
  function drop(s) {
    if (shell === s) shell = null;
    clearTimeout(s.timer);
    s.child.kill();
    answer(s, new Error('process list failed'), '');
  }
  function open(file, args, maxBuffer, opts) {
    const s = { child: start(file, args, { ...opts, stdio: ['pipe', 'pipe', 'ignore'] }), out: '', done: null, timer: null };
    s.child.on('error', () => drop(s));
    s.child.on('close', () => drop(s));
    s.child.stdin.on('error', () => drop(s));
    s.child.stdin.unref();
    s.child.stdout.setEncoding('utf8');
    s.child.stdout.on('data', (text) => {
      s.out += text;
      if (!s.done || s.out.length > maxBuffer) return drop(s);
      if (!s.out.endsWith('\n')) return;
      const line = s.out;
      s.out = '';
      try { JSON.parse(line); } catch { return drop(s); }
      later(s, idleMs);
      answer(s, null, line);
    });
    return s;
  }
  return (file, args, { timeout, maxBuffer, ...opts }, done) => {
    const s = shell ??= open(file, args, maxBuffer, opts);
    s.done = done;
    later(s, timeout);
    s.child.stdin.write('\n');
    return s.child;
  };
}

/** One look at every process, started off the main thread. Callers share it in src/process-report.js. */
export const readProcessTable = () => askWorker('table');

// Rejects when the list could not be read, so the lister keeps the last good one (an empty list means "nothing runs").
export function runPowerShell(run = execFile, script = PS_SCRIPT, shape = normalizeProcs) {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    try {
      const child = run(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        { windowsHide: true, timeout: 20000, maxBuffer: 8 * 1024 * 1024 },
        (err, stdout) => {
          // Never log err: it can echo the command line.
          if (err || !stdout) return reject(new Error('process list failed'));
          try {
            resolve(shape(JSON.parse(String(stdout).trim())));
          } catch {
            reject(new Error('process list unreadable'));
          }
        },
      );
      try { child.unref(); child.stdout?.unref?.(); child.stderr?.unref?.(); } catch { /* ignore */ }
    } catch {
      reject(new Error('process list failed'));
    }
  });
}

/**
 * Stale-while-revalidate lister. The first call waits; later calls return the
 * cached list at once and, when it is older than ttlMs, start one background
 * refresh (never two at a time; nothing keeps Node alive). A failed read keeps
 * the last good list; before the first good one it answers [] and tries again
 * in the background, so no page waits for every retry. After a quiet spell
 * (nobody asked for OLD_MS) the next call waits for a new list, at most WAIT_MS.
 * `quick`, when given, is asked beside the very first read: what it finds is shown until that read has come.
 * list.trouble(): null, or { since } while reads fail (since: the last good one, 0 for never).
 */
export function createProcessLister(fetchProcs, ttlMs = TTL_MS, clock = Date.now, quick = null) {
  let value = null;
  let at = 0;
  let goodAt = 0;
  let failing = false;
  let tried = false;
  let inflight = null;
  let early = null; // the quick look, asked once
  const firstLook = () => {
    early ??= (async () => quick())().then(
      (v) => { if (!tried && Array.isArray(v) && v.length) value = v; },
      (err) => warnOnce('the quick first list of sessions was not read', err),
    );
    return early;
  };
  const refresh = () => {
    if (inflight) return inflight;
    inflight = Promise.resolve()
      .then(fetchProcs)
      .then((v) => { value = Array.isArray(v) ? v : []; at = goodAt = clock(); failing = false; })
      .catch((err) => { at = clock(); failing = true; warnOnce('the list of running sessions was not read', err); })
      .finally(() => { inflight = null; tried = true; });
    return inflight;
  };
  async function list() {
    if (!tried) {
      const look = quick && firstLook();
      const read = refresh();
      if (look) await Promise.race([read, look.then(() => (value ? null : read))]);
      else await read;
      return value || [];
    }
    const age = clock() - at;
    if (age >= ttlMs) {
      const read = refresh();
      if (age >= OLD_MS) {
        let t;
        await Promise.race([read, new Promise((r) => { t = setTimeout(r, WAIT_MS); t.unref?.(); })]);
        clearTimeout(t);
      }
    }
    return value || [];
  }
  list.trouble = () => (failing ? { since: goodAt } : null);
  return list;
}

export const listClaudeProcesses = createProcessLister(() => askWorker(), TTL_MS, Date.now, () => askWorker('quick').then((rows) => joinSessionFiles(rows)));
