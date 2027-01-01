#!/usr/bin/env node
// Hub commands: start | stop | code [--once [--unused]] | lock | approve [deviceId] | wait
//               result <id> <delivered|held|failed> [detail...] | chat <text...>
//               backup [label...] | backups | revert <id>   (code versions, src/backups.js)
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { loadConfig, dataPath } from './config.js';
import { ensureDataDir, ensureDataDirBeside, loadOrCreateKey, readExistingKey, writeNewKey, atomicWrite } from './auth/secretstore.js';
import { totpAt, secondsLeft } from './auth/totp.js';
import { DeviceStore, DEVICE_ID_RE } from './auth/devices.js';
import { AuditLog } from './auth/audit.js';
import { BackupStore, BackupError, VERSION_ID_RE, cleanVersionLabel } from './backups.js';
import { ACCOUNT_ID_RE, cleanStored } from './usage.js';
import { notJson } from './warn.js';

const config = loadConfig();
const pidFile = dataPath(config, 'pid');

function readPidInfo() {
  try {
    const info = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
    if (!Number.isInteger(info.pid) || info.pid <= 0) return null;
    return info;
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn(`warning: the hub's pid file could not be read (${err.code || err.name})`);
    return null;
  }
}

function targetPort() {
  if (process.env.HUB_PORT) return config.port;
  return readPidInfo()?.port ?? config.port;
}

function operatorKey() {
  const k = readExistingKey(dataPath(config, 'operator'), 32);
  return k ? k.toString('base64url') : null;
}

/** Call an operator endpoint. Resolves { status, json }; rejects on connection errors. */
function opRequest(method, path, body, { port = targetPort(), timeoutMs = 10000 } = {}) {
  const key = operatorKey();
  if (!key) return Promise.reject(Object.assign(new Error('no operator key'), { code: 'NOKEY' }));
  const payload = body === undefined ? '' : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        agent: false,
        timeout: timeoutMs,
        headers: {
          Host: `127.0.0.1:${port}`,
          Authorization: `Bearer ${key}`,
          ...(method === 'POST' ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
          resolve({ status: res.statusCode, json });
        });
      },
    );
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    if (method === 'POST') req.end(payload);
    else req.end();
  });
}

const notRunning = (err) => ['ECONNREFUSED', 'ECONNRESET', 'NOKEY', 'EHOSTUNREACH'].includes(err?.code);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function processAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** Is `pid` the node process that `npm start` launched from this project (pid file data)? */
function isOurHubProcess(info) {
  if (process.platform !== 'win32') return false;
  const pid = Number(info.pid);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  const ps = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { [pscustomobject]@{ Name = $p.Name; CommandLine = $p.CommandLine; Created = ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() } | ConvertTo-Json -Compress }`;
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 15000 }).trim();
    if (!out) return false;
    const p = JSON.parse(out);
    const nameOk = String(p.Name).toLowerCase() === 'node.exe';
    const cmd = String(p.CommandLine || '').toLowerCase().replace(/\\/g, '/');
    const cmdOk = cmd.includes('cli.js') && /\bstart\b/.test(cmd);
    const timeOk = Number.isFinite(info.processStartedAt) && Math.abs(Number(p.Created) - info.processStartedAt) < 5000;
    return nameOk && cmdOk && timeOk;
  } catch {
    return false;
  }
}

/** Is a hub process alive according to data/hub.pid? Offline edits are only safe when not. */
function serverAlive() {
  const info = readPidInfo();
  return Boolean(info && processAlive(info.pid));
}

function removePidFile(ownPid) {
  try {
    const info = readPidInfo();
    if (ownPid === undefined || !info || info.pid === ownPid) fs.unlinkSync(pidFile);
  } catch { /* already gone */ }
}

// ---------------------------------------------------------------- commands

async function cmdStart() {
  const existing = readPidInfo();
  if (existing && processAlive(existing.pid)) {
    try {
      const r = await opRequest('POST', '/op/heartbeat', {}, { port: existing.port, timeoutMs: 3000 });
      if (r.status === 204) {
        console.error(`The hub is already running on http://127.0.0.1:${existing.port}/`);
        process.exitCode = 1;
        return;
      }
      if (r.status === 503) {
        console.error('The hub is still stopping (it finishes saving a code version first). Try again in a few seconds.');
        process.exitCode = 1;
        return;
      }
    } catch { /* stale pid file */ }
  }
  const folderReady = ensureDataDirBeside(config.dataDir); // takes seconds on a full PC: the rest of the start goes on beside it
  folderReady.catch(() => {}); // a folder that cannot be made is reported by the await below
  let provider;
  try {
    const mod = await import('./sessions/index.js');
    mod.listClaudeProcesses?.(); // the first look at the running sessions begins now, not with the first page
    if (typeof mod.scanSessions !== 'function' || typeof mod.readMessages !== 'function') throw new Error('incomplete');
    provider = { scanSessions: mod.scanSessions, readMessages: mod.readMessages, findDelivered: mod.findDelivered, historySize: mod.historySize, readDetail: mod.readDetail, readEdits: mod.readEdits, readMessagePage: mod.readMessagePage, readMessage: mod.readMessage, operatorSession: mod.operatorSession, readHistories: mod.readHistories, liveFiles: mod.liveFiles, listEnded: mod.listEnded, liveIds: mod.liveIds, readStory: mod.readStory, readFamily: mod.readFamily, readSessionDoc: mod.readSessionDoc, stopReading: mod.stopReading, readProcessTable: mod.readProcessTable, knownTitle: mod.knownTitle, listHistories: mod.listHistories, findHistory: mod.findHistory, lookAtSession: mod.lookAtSession, editedFiles: mod.editedFiles };
  } catch (err) {
    console.warn(`warning: session reader not available (${err.code || err.message}); the board will be empty`);
    provider = { scanSessions: async () => ({ generatedAt: Date.now(), sessions: [] }), readMessages: async () => [] };
  }
  const { createServer } = await import('./http/server.js');
  await folderReady;
  const server = createServer({ sessions: provider, config });
  server.on('error', (err) => {
    console.error(`could not start the hub: ${err.code || err.message}`);
    process.exitCode = 1;
  });
  server.on('close', () => {
    removePidFile(process.pid);
    console.log('Hub stopped.');
  });
  const stop = () => server.hub.shutdown();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('SIGBREAK', stop);
  server.listen(config.port, '127.0.0.1', () => {
    const port = server.address().port;
    atomicWrite(pidFile, JSON.stringify({ pid: process.pid, port, startedAt: Date.now(), processStartedAt: Math.round(Date.now() - process.uptime() * 1000) }));
    console.log(`Relay listening on http://127.0.0.1:${port}/  (local only)`);
    console.log('Sign-in code: run "npm run code" in another terminal. Stop with "npm stop".');
    warnUnfinished(server.hub.backups);
    if (config.backups.autoAtStart) setImmediate(() => server.hub.autoBackup());
  });
}

async function cmdStop() {
  const info = readPidInfo();
  const port = process.env.HUB_PORT ? config.port : info?.port ?? config.port;
  const store = new BackupStore(config.backups);
  let asked = false;
  for (let tries = 0; ; tries++) {
    try {
      const r = await opRequest('POST', '/op/shutdown', {}, { port, timeoutMs: 5000 });
      if (r.status === 202 || r.status === 503) { // 503: already stopping
        // a save under way is finished first (backups.stopWaitMs)
        const until = Date.now() + config.backups.stopWaitMs + 5000;
        while (info && processAlive(info.pid) && Date.now() < until) await sleep(100);
        if (info && processAlive(info.pid)) {
          console.error(`The hub was told to stop, but its process ${info.pid} is still running. Wait a moment before starting it again.`);
          process.exitCode = 1;
          return;
        }
        console.log('Hub stopped.');
        return;
      }
      console.error(`The hub refused the stop request (${r.status}).`);
    } catch (err) {
      if (!notRunning(err)) { asked = true; console.error(`stop request failed: ${err.code || err.message}`); }
    }
    // asked before, and now its port is closed: it is ending by itself
    for (let i = 0; asked && i < 50 && info && processAlive(info.pid) && !store.busyIn(info.pid); i++) await sleep(100);
    if (!info || !processAlive(info.pid)) break;
    // A revert runs on the hub's only thread, so it answers nothing meanwhile. Ended then, half of the code would be
    // the old version: it is waited for, asked again, and never ended while it still writes.
    const wasBusy = store.busyIn(info.pid);
    const idle = await store.waitWhileBusy(info.pid, {
      limitMs: config.backups.stopRevertMs, alive: processAlive,
      onWait: (revert) => console.log(revert ? 'The hub is putting an older code version back. Waiting for it to finish…' : 'The hub is saving a code version. Waiting for it to finish…'),
    });
    if (!idle) {
      console.error(`The hub (process ${info.pid}) is still writing code files, so it was not ended. Try "npm stop" again in a few minutes.`);
      process.exitCode = 1;
      return;
    }
    if (wasBusy && tries < 3) continue;
    if (!processAlive(info.pid)) break;
    if (!isOurHubProcess(info)) {
      console.error(`Process ${info.pid} from the pid file is not this hub; leaving it alone.`);
      removePidFile();
      process.exitCode = 1;
      return;
    }
    if (store.busyIn(info.pid) && tries < 3) continue; // it began to write during that check
    if (store.busyIn(info.pid)) {
      console.error('The hub keeps writing code files, so it was not ended. Try "npm stop" again in a few minutes.');
      process.exitCode = 1;
      return;
    }
    try { process.kill(info.pid); } catch (err) { if (err.code !== 'ESRCH') console.error(`The hub process ${info.pid} could not be ended (${err.code || err.message}).`); }
    for (let i = 0; i < 30 && processAlive(info.pid); i++) await sleep(100);
    removePidFile();
    try { new AuditLog(dataPath(config, 'audit')).append('stop', { detail: { forced: true } }); } catch (err) { console.warn(`warning: the forced stop is not in the security log (${err.code || err.message})`); }
    console.log('Hub process ended.');
    return;
  }
  if (info) removePidFile();
  console.log(asked ? 'Hub stopped.' : 'The hub is not running.');
}

function loadSecretForDisplay() {
  ensureDataDir(config.dataDir);
  return loadOrCreateKey(dataPath(config, 'secret'), config.totp.secretBytes);
}

/** The step of the code used last, as the hub wrote it down. Only reads: a damaged file is the hub's to deal with. */
function lastUsedStep() {
  try {
    const step = JSON.parse(fs.readFileSync(dataPath(config, 'devices'), 'utf8')).totpLastStep;
    return Number.isInteger(step) ? step : -1;
  } catch {
    return -1;
  }
}

async function cmdCode(args) {
  const opts = { digits: config.totp.digits, stepSec: config.totp.stepSec, algorithm: config.totp.algorithm };
  if (args.includes('--once')) {
    // --unused (the hub's own window): a code works once, so when this one was used already it waits for the next.
    // Further ahead than that the clock was put back: no code can be right then, and the hub says so itself.
    const step = config.totp.stepSec * 1000, ahead = lastUsedStep() - Math.floor(Date.now() / step);
    if (args.includes('--unused') && (ahead === 0 || ahead === 1)) await sleep((lastUsedStep() + 1) * step - Date.now() + 50);
    console.log(totpAt(loadSecretForDisplay(), Date.now(), opts));
    return;
  }
  const tty = process.stdout.isTTY;
  let lastShown = '';
  const tick = () => {
    const now = Date.now();
    const code = totpAt(loadSecretForDisplay(), now, opts); // re-read: a lock replaces the secret
    const left = secondsLeft(now, config.totp.stepSec);
    if (tty) {
      process.stdout.write(`\rSign-in code: ${code}   changes in ${String(left).padStart(2)} s   (Ctrl+C to quit) `);
    } else if (code !== lastShown) {
      console.log(`${code} (changes in ${left} s)`);
    }
    lastShown = code;
  };
  tick();
  setInterval(tick, 1000);
  process.on('SIGINT', () => {
    if (tty) process.stdout.write('\n');
    process.exit(0);
  });
}

function offlineStores() {
  ensureDataDir(config.dataDir);
  return {
    devices: new DeviceStore(dataPath(config, 'devices'), config.devices),
    audit: new AuditLog(dataPath(config, 'audit'), { maxDetailChars: config.limits.auditDetailChars }),
  };
}

async function cmdLock() {
  try {
    const r = await opRequest('POST', '/op/lock', {});
    if (r.status === 204) {
      console.log('Hub locked: every device is signed out and the code secret was replaced.');
      return;
    }
    console.error(`The hub refused the lock request (${r.status}).`);
    process.exitCode = 1;
    return;
  } catch (err) {
    if (serverAlive()) { console.error(`The hub is running but the lock request failed (${err.code || err.message}). Nothing was changed.`); process.exitCode = 1; return; }
  }
  if (serverAlive()) { console.error('The hub is running but did not answer. Nothing was changed.'); process.exitCode = 1; return; }
  const { devices, audit } = offlineStores();
  const revoked = devices.revokeAll();
  writeNewKey(dataPath(config, 'secret'), config.totp.secretBytes);
  devices.setTotpLastStep(-1);
  audit.append('lock', { detail: { revoked, by: 'cli', offline: true } });
  console.log('Hub locked (server not running): every device is signed out and the code secret was replaced.');
}

async function cmdApprove(args) {
  const deviceId = args[0];
  if (deviceId !== undefined && !DEVICE_ID_RE.test(deviceId)) {
    console.error('That is not a device id.');
    process.exitCode = 1;
    return;
  }
  const printPending = (list) => {
    console.error('More than one device is waiting. Run "npm run approve -- <id>" with one of:');
    for (const d of list) console.error(`  ${d.id}  ${d.name}  from ${d.lastIp}  at ${fmtWhen(d.createdAt).trimEnd()}`);
  };
  try {
    const r = await opRequest('POST', '/op/approve', deviceId ? { deviceId } : {});
    if (r.status === 200) { console.log(`Approved device ${r.json.approved.id} (${r.json.approved.name}).`); return; }
    if (r.status === 400 && r.json?.error === 'ambiguous') { printPending(r.json.pending); process.exitCode = 1; return; }
    if (r.status === 404) { console.error('No such waiting device.'); process.exitCode = 1; return; }
    console.error(`The hub refused the approve request (${r.status}).`);
    process.exitCode = 1;
    return;
  } catch (err) {
    if (serverAlive()) { console.error(`The hub is running but the approve request failed (${err.code || err.message}). Nothing was changed.`); process.exitCode = 1; return; }
  }
  if (serverAlive()) { console.error('The hub is running but did not answer. Nothing was changed.'); process.exitCode = 1; return; }
  const { devices, audit } = offlineStores();
  const pending = devices.pending();
  let target;
  if (deviceId) target = pending.find((d) => d.id === deviceId);
  else if (pending.length === 1) target = pending[0];
  else if (pending.length > 1) { printPending(pending); process.exitCode = 1; return; }
  if (!target) { console.error('No such waiting device.'); process.exitCode = 1; return; }
  devices.approve(target.id);
  audit.append('device_approved', { detail: { target: target.id, name: target.name, by: 'cli', offline: true } });
  console.log(`Approved device ${target.id} (${target.name}).`);
}

async function cmdWait() {
  if (!operatorKey()) { console.error('The hub is not running.'); process.exit(3); }
  let errors = 0;
  for (;;) {
    try {
      await opRequest('POST', '/op/heartbeat', {}, { timeoutMs: 5000 });
      const r = await opRequest('GET', '/op/next', undefined, { timeoutMs: config.operator.longPollMs + 10000 });
      if (r.status === 200 && r.json) {
        process.stdout.write(JSON.stringify(r.json) + '\n');
        process.exitCode = 0;
        return;
      }
      if (r.status === 204) { errors = 0; continue; }
      if (r.status === 401 || r.status === 403) { console.error('The hub refused the operator secret.'); process.exit(2); }
      errors++;
    } catch (err) {
      if (notRunning(err)) { console.error('The hub is not running.'); process.exit(3); }
      errors++;
    }
    if (errors >= 10) { console.error('Too many errors talking to the hub.'); process.exit(1); }
    await sleep(2000);
  }
}

async function readStdin() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8').trim();
}

/** Send one operator request; exit 0 ok, 3 hub not running, 1 refused. */
async function opSend(path, body, okStatus, okMessage) {
  try {
    const r = await opRequest('POST', path, body);
    if (r.status === okStatus) { if (okMessage) console.log(okMessage); return; }
    console.error(`The hub refused the request (${r.status}${r.json?.error ? ' ' + r.json.error : ''}).`);
    process.exit(1);
  } catch (err) {
    if (notRunning(err) || !serverAlive()) { console.error('The hub is not running.'); process.exit(3); }
    console.error(`request failed: ${err.code || err.message}`);
    process.exit(1);
  }
}

async function cmdResult(args) {
  const [id, status, ...detailParts] = args;
  if (!id || !['delivered', 'held', 'failed'].includes(status)) {
    console.error('usage: node src/cli.js result <id> <delivered|held|failed> [detail...]');
    process.exit(1);
  }
  const detail = detailParts.length ? detailParts.join(' ') : await readStdin();
  await opSend('/op/result', { id, status, detail }, 204, `Result recorded: ${status}.`);
}

async function cmdChat(args) {
  const text = args.length ? args.join(' ') : await readStdin();
  if (!text.trim()) { console.error('usage: node src/cli.js chat <text...>  (or the text on stdin)'); process.exit(1); }
  await opSend('/op/chat', { text }, 204, 'Sent to the operator chat.');
}

/** usage <account> with one reading as JSON on stdin: { plan, windows:[{label,percentUsed,resetsAt}], readAt? }.
 *  Writes the newest reading for that account to data/usage.json (the file the Usage tab reads). Never asks Claude. */
async function cmdUsage(args) {
  const id = args[0];
  if (!id || !ACCOUNT_ID_RE.test(id)) {
    console.error('usage: node src/cli.js usage <main|account2|account3|account4|account5>  (the reading as JSON on stdin)');
    process.exitCode = 1;
    return;
  }
  let body;
  try { body = JSON.parse(await readStdin()); } catch { console.error('error: the JSON was wrong'); process.exitCode = 1; return; }
  const reading = cleanStored({ ...body, readAt: body && body.readAt ? body.readAt : new Date().toISOString() });
  if (!reading) { console.error('error: the JSON was wrong'); process.exitCode = 1; return; }
  const file = dataPath(config, 'usage');
  ensureDataDir(config.dataDir);
  let raw = null;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (err) {
    if (err.code !== 'ENOENT') { console.error(`error: ${path.basename(file)} could not be read (${err.code || err.name}); nothing was written`); process.exitCode = 1; return; }
  }
  let saved = { version: 1, accounts: {} };
  if (raw !== null) {
    let old = null;
    try { old = JSON.parse(raw); } catch (err) { notJson(err); }
    if (old && old.version === 1 && old.accounts && typeof old.accounts === 'object' && !Array.isArray(old.accounts)) saved = old;
    else {
      const aside = `${file}.damaged-${Date.now()}`;
      fs.renameSync(file, aside);
      console.warn(`warning: ${path.basename(file)} was damaged; it is kept as ${path.basename(aside)}, and the readings of the other accounts start anew`);
    }
  }
  saved.accounts[id] = reading;
  atomicWrite(file, JSON.stringify(saved));
  console.log(`Usage recorded for ${id}.`);
}

// ---------------------------------------------------------------- code versions

const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' kB');
/** This PC's own time, 12-hour, padded to one width so that lists stay in columns. */
const fmtWhen = (t) => { const d = new Date(t), h = d.getHours(); const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${h % 12 || 12}:${p(d.getMinutes())} ${h < 12 ? 'AM' : 'PM'}`.padEnd(19); };
const KIND_TEXT = { manual: 'saved', auto: 'automatic', 'pre-revert': 'before a revert' };
const NEEDS_TEXT = {
  reload: 'Reload the hub page (the pages changed).',
  hub_restart: 'Restart the hub: npm stop, then npm start (the server changed).',
  app_restart: 'Close and open the desktop app again (the desktop app changed).',
};

const nFiles = (n) => `${n} ${n === 1 ? 'file' : 'files'}`;

function backupStore() { return new BackupStore(config.backups); }

/** A revert that was cut off (power loss) leaves a marker in backups/versions/: say so. */
function warnUnfinished(store) {
  let u = null;
  try { u = store.unfinished(); } catch (err) { console.warn(`warning: whether a revert was cut off could not be read (${err.code || err.message})`); }
  if (!u) return;
  console.warn(`warning: a revert${u.to ? ' to ' + u.to : ''} did not finish (cut off?), so the code may be half reverted.${u.safety ? ` The code from before it is version ${u.safety}: npm run revert -- ${u.safety}` : ''}`);
}

const skippedText = (s) => (s ? [s.big ? `${s.big} over 20 MB` : '', s.links ? `${s.links} links` : '', s.names ? `${s.names} odd names` : ''].filter(Boolean).join(', ') : '');

function printNeeds(needs) {
  if (!needs.length) { console.log('Nothing else is needed.'); return; }
  console.log('Afterwards:');
  for (const n of needs) console.log('  ' + NEEDS_TEXT[n]);
}

function cmdBackups() {
  const store = backupStore();
  warnUnfinished(store);
  let list;
  try { list = store.versions(); } catch (err) { console.error(`The versions could not be read (${err.code || err.message}).`); process.exitCode = 1; return; }
  if (!list.length) { console.log('No versions yet. Save one with: npm run backup -- "label"'); return; }
  for (const v of list) console.log(`${v.id}  ${fmtWhen(v.createdAt)}  ${fmtSize(v.bytes).padStart(7)}  ${nFiles(v.files).padStart(10)}  ${KIND_TEXT[v.kind] || v.kind}${v.label ? '  "' + v.label + '"' : ''}${v.skipped ? '  (not saved: ' + skippedText(v.skipped) + ')' : ''}`);
  console.log(`Kept: the newest ${config.backups.keep}. Put one back with: npm run revert -- <id>`);
}

async function cmdBackup(args) {
  const label = cleanVersionLabel(args.join(' '), config.backups.labelChars);
  if (label === null) { console.error(`The label is longer than ${config.backups.labelChars} characters.`); process.exitCode = 1; return; }
  const done = (v, same, pruned) => {
    if (same) { console.log(`Nothing new to save: the code is the same as the newest version, ${v.id}${v.label ? ' "' + v.label + '"' : ''}.`); return; }
    console.log(`Saved version ${v.id} (${nFiles(v.files)}, ${fmtSize(v.bytes)})${v.label ? ' "' + v.label + '"' : ''}.`);
    if (v.skipped) console.log(`Not saved: ${skippedText(v.skipped)}.`);
    if (pruned && pruned.length) console.log(`Removed to keep the newest ${config.backups.keep}: ${pruned.join(', ')}.`);
  };
  try {
    const r = await opRequest('POST', '/op/backup', { label }, { timeoutMs: 120000 });
    if (r.status === 201 || r.status === 200) { done(r.json.version, r.json.same, r.json.pruned); return; }
    if (r.status === 404 && r.json?.error === 'not_found') {
      // the running hub was started before code versions existed: save the copy (it only writes into backups/), but
      // leave its security log alone, because a second writer would break the log's hash chain
      const v = backupStore().create({ label, kind: 'manual', by: 'cli' });
      done(v, v.same, v.pruned);
      if (!v.same) console.log('Not in the security log: the running hub is older than code versions. Restart it (npm stop, npm start) so later ones are logged.');
      return;
    }
    if (r.status === 429) { console.error(`A version was just saved. Try again in ${r.json?.retryAfterSec || 5} s.`); process.exitCode = 1; return; }
    console.error(`The hub refused the backup (${r.status}${r.json?.error ? ' ' + r.json.error : ''}).`);
    process.exitCode = 1;
    return;
  } catch (err) {
    if (serverAlive()) { console.error(`The hub is running but the backup request failed (${err.code || err.message}). Nothing was saved. Stop the hub (npm stop) and run this again.`); process.exitCode = 1; return; }
  }
  let v;
  try {
    v = backupStore().create({ label, kind: 'manual', by: 'cli' });
  } catch (err) {
    console.error(`Backup failed: ${err.code || err.message}`);
    process.exitCode = 1;
    return;
  }
  done(v, v.same, v.pruned);
  if (v.same) return;
  // the work is done; a failing security log only makes it unlogged, never "failed"
  try {
    const { same, pruned, ...version } = v;
    offlineStores().audit.append('backup_made', { detail: { id: version.id, label: version.label, kind: version.kind, files: version.files, by: 'cli', offline: true, ...(version.skipped ? { skipped: version.skipped } : {}), ...(pruned.length ? { pruned } : {}) } });
  } catch (err) {
    console.warn(`Done, but not logged: the security log could not be written (${err.code || err.message}).`);
  }
}

async function cmdRevert(args) {
  const id = args[0];
  if (!id || !VERSION_ID_RE.test(id) || args.length > 1) { console.error('usage: npm run revert -- <id>   (ids: npm run backups)'); process.exitCode = 1; return; }
  const done = (r) => {
    console.log(`Put back version ${r.restored.id}: ${nFiles(r.written)} written, ${r.removed} removed.`);
    console.log(`The code from before is saved as version ${r.safety.id} (npm run revert -- ${r.safety.id} undoes this).`);
    if (r.pruned && r.pruned.length) console.log(`Removed to keep the newest ${config.backups.keep}: ${r.pruned.join(', ')}.`);
    printNeeds(r.needs);
  };
  const failed = (code, extra = {}) => {
    const why = {
      not_found: 'No such version.',
      damaged: 'That version is damaged (a file is missing or changed); nothing was written.',
      unreadable: 'A folder of the code or of the versions could not be read; nothing was written.',
      busy: 'Another backup or revert is running.',
      unsafe_path: 'A folder on the way is a link or junction; nothing was written.',
      live_too_large: `A file the revert would overwrite is over 20 MB, so it could not be saved first; nothing was written.${Array.isArray(extra.paths) ? ' ' + extra.paths.join(', ') : ''}`,
    }[code];
    console.error(why || `Revert failed (${code})${extra.rolledBack === true ? '; the code from before was put back' : extra.rolledBack === false ? `; the code may be half reverted: run npm run revert -- ${extra.safety}` : ''}.`);
    process.exitCode = 1;
  };
  try {
    const r = await opRequest('POST', '/op/revert', { id }, { timeoutMs: 120000 });
    if (r.status === 200) { done(r.json); return; }
    if (r.status === 404 && r.json?.error === 'not_found' && !r.json?.restored) {
      const known = backupStore().versions().some((v) => v.id === id);
      if (known) { console.error('The running hub is older than code versions and cannot revert. Stop it (npm stop), run this again, then npm start.'); process.exitCode = 1; return; }
    }
    failed(r.json?.error || String(r.status), r.json || {});
    return;
  } catch (err) {
    if (serverAlive()) { console.error(`The hub is running but the revert request failed (${err.code || err.message}). Nothing was changed. Stop the hub (npm stop) and run this again.`); process.exitCode = 1; return; }
  }
  // offline: the work and the security log line are separate, so a log that cannot be written never turns a done
  // revert into "failed"
  const log = (event, detail) => {
    try { offlineStores().audit.append(event, { detail }); return true; } catch (err) {
      console.warn(`Not logged: the security log could not be written (${err.code || err.message}).`);
      return false;
    }
  };
  let r;
  try {
    r = backupStore().revert(id, { by: 'cli' });
  } catch (err) {
    const code = err instanceof BackupError ? err.code : err.code || 'error';
    if (code !== 'not_found') log('revert_fail', { to: id, reason: code, by: 'cli', offline: true, ...(err.extra || {}) });
    failed(code, err.extra || {});
    return;
  }
  done(r);
  if (!log('revert_done', { to: id, safety: r.safety.id, written: r.written, removed: r.removed, needs: r.needs, by: 'cli', offline: true, ...(r.pruned.length ? { pruned: r.pruned } : {}) })) console.warn('Done, but not logged.');
}

const [cmd, ...rest] = process.argv.slice(2);
const commands = {
  start: cmdStart,
  stop: cmdStop,
  code: cmdCode,
  lock: cmdLock,
  approve: cmdApprove,
  wait: cmdWait,
  result: cmdResult,
  chat: cmdChat,
  usage: cmdUsage,
  backup: cmdBackup,
  backups: cmdBackups,
  revert: cmdRevert,
};
if (!commands[cmd]) {
  console.error('usage: node src/cli.js start | stop | code [--once [--unused]] | lock | approve [deviceId] | wait | result <id> <delivered|held|failed> [detail...] | chat <text...> | usage <account> (JSON on stdin) | backup [label...] | backups | revert <id>');
  process.exitCode = 1;
} else {
  Promise.resolve(commands[cmd](rest)).catch((err) => {
    console.error(`error: ${err.code || err.message}`);
    process.exitCode = 1;
  });
}
