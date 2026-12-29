#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BackupStore, BackupError, VERSION_ID_RE } from './backups.js';

const USAGE = 'usage: node <version>/files/src/restore.js --root "<project folder>" (--list | <id>)';

function parse(argv) {
  let root = null;
  let list = false;
  const ids = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') root = argv[++i] ?? null;
    else if (a === '--list') list = true;
    else ids.push(a);
  }
  return { root, list, ids };
}

// the same as fmtWhen in cli.js (this file may import Node built-ins only)
const when = (t) => { const d = new Date(t), h = d.getHours(); const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${h % 12 || 12}:${p(d.getMinutes())} ${h < 12 ? 'AM' : 'PM'}`.padEnd(19); };

function hubPid(dataDir) {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(dataDir, 'hub.pid'), 'utf8'));
    if (!Number.isInteger(info.pid) || info.pid <= 0) return null;
    try { process.kill(info.pid, 0); return info.pid; } catch (e) { return e.code === 'EPERM' ? info.pid : null; }
  } catch { return null; }
}

/** Append one line to the project's security log, if that is safe and possible. Returns why not, or null. */
async function logLine(root, event, detail) {
  const dataDir = process.env.HUB_DATA_DIR ? path.resolve(root, process.env.HUB_DATA_DIR) : path.join(root, 'data');
  const st = (() => { try { return fs.lstatSync(dataDir); } catch { return null; } })();
  if (!st || !st.isDirectory() || st.isSymbolicLink()) return 'no data folder';
  const pid = hubPid(dataDir);
  if (pid) return `the hub is running (pid ${pid}); a second writer would break its log`;
  try {
    const { AuditLog } = await import(pathToFileURL(path.join(root, 'src', 'auth', 'audit.js')).href);
    new AuditLog(path.join(dataDir, 'audit.log')).append(event, { detail });
    return null;
  } catch (err) {
    return `the security log could not be written (${err.code || err.message})`;
  }
}

async function main() {
  const { root: rootArg, list, ids } = parse(process.argv.slice(2));
  if (!rootArg || (list ? ids.length : ids.length !== 1)) { console.error(USAGE); return 1; }
  const root = path.resolve(rootArg);
  const dir = path.join(root, 'backups', 'versions');
  const dst = (() => { try { return fs.lstatSync(dir); } catch { return null; } })();
  if (!dst || !dst.isDirectory() || dst.isSymbolicLink()) { console.error(`No versions folder at ${dir}. Is --root the project folder?`); return 1; }
  const store = new BackupStore({ root, dir });
  const u = store.unfinished();
  if (u) console.warn(`warning: a revert${u.to ? ' to ' + u.to : ''} did not finish (cut off?), so the code may be half reverted.${u.safety ? ' The code from before it is version ' + u.safety + '.' : ''}`);
  if (list) {
    const vs = store.versions();
    if (!vs.length) { console.log('No versions.'); return 0; }
    for (const v of vs) console.log(`${v.id}  ${when(v.createdAt)}  ${String(v.files).padStart(4)} files  ${v.kind}${v.label ? '  "' + v.label + '"' : ''}`);
    return 0;
  }
  const id = ids[0];
  if (!VERSION_ID_RE.test(id)) { console.error(USAGE); return 1; }
  let r;
  try {
    r = store.revert(id, { by: 'restore' });
  } catch (err) {
    const code = err instanceof BackupError ? err.code : err.code || 'error';
    const extra = err.extra || {};
    console.error(`Restore failed (${code})${extra.rolledBack === true ? '; the code from before was put back' : extra.rolledBack === false ? `; the code may be half reverted: restore version ${extra.safety}` : '; nothing was written'}.`);
    if (code !== 'not_found') {
      const why = await logLine(root, 'revert_fail', { to: id, reason: code, by: 'restore', offline: true, ...extra });
      if (why) console.warn(`Not logged: ${why}.`);
    }
    return 1;
  }
  console.log(`Put back version ${r.restored.id}: ${r.written} files written, ${r.removed} removed.`);
  console.log(`The code from before is saved as version ${r.safety.id} (restore it the same way to undo this).`);
  if (r.needs.length) console.log(`Afterwards: ${r.needs.map((n) => ({ reload: 'reload the hub page', hub_restart: 'restart the hub (npm stop, then npm start)', app_restart: 'reopen the desktop app' })[n]).join('; ')}.`);
  const why = await logLine(root, 'revert_done', { to: id, safety: r.safety.id, written: r.written, removed: r.removed, needs: r.needs, by: 'restore', offline: true, ...(r.pruned.length ? { pruned: r.pruned } : {}) });
  console.log(why ? `Done, but not logged: ${why}.` : 'Logged in the security log.');
  return 0;
}

main().then((code) => { process.exitCode = code; }, (err) => { console.error(`error: ${err.code || err.message}`); process.exitCode = 1; });
