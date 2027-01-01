// Data directory, file protection and atomic writes for secrets and state.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';

const protectedDirs = new Set();
const ICACLS = { windowsHide: true, timeout: 15000 };
const icaclsArgs = (dir, user) => [dir, '/inheritance:r', '/grant:r', `${user}:(OI)(CI)F`];
const ICACLS_FAILED = 'warning: icacls failed; data folder permissions not restricted';

/** ensureDataDir for a start: icacls runs beside the caller's other work. Wait for this before any file in `dir` is read
 *  or written; ensureDataDir then finds the folder done. Never rejects for icacls: that is a warning, as there. */
export async function ensureDataDirBeside(dir, { warn = (m) => console.warn(m), run = execFile } = {}) {
  const user = process.env.USERNAME;
  if (process.platform !== 'win32' || !user || protectedDirs.has(dir)) return ensureDataDir(dir, { warn });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  await new Promise((done) => {
    const over = (err) => { if (err) warn(ICACLS_FAILED); done(); };
    try { run('icacls', icaclsArgs(dir, user), ICACLS, over); } catch (err) { over(err); } // Windows can refuse to start a program at once
  });
  protectedDirs.add(dir);
}

/** Create the data dir and restrict it to the current Windows user (best effort). */
export function ensureDataDir(dir, { warn = (m) => console.warn(m) } = {}) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (protectedDirs.has(dir)) return;
  protectedDirs.add(dir);
  if (process.platform !== 'win32') {
    try { fs.chmodSync(dir, 0o700); } catch { warn('warning: could not restrict the data folder'); }
    return;
  }
  const user = process.env.USERNAME;
  if (!user) { warn('warning: USERNAME not set; data folder permissions not restricted'); return; }
  try {
    execFileSync('icacls', icaclsArgs(dir, user), { ...ICACLS, stdio: 'ignore' });
  } catch {
    warn(ICACLS_FAILED);
  }
}

/** Write a file atomically: temp file in the same folder, then rename over the target. */
export function atomicWrite(file, data) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file)}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

function readKey(file, bytes) {
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    if (!/^[A-Za-z0-9_-]+$/.test(raw)) return null;
    const buf = Buffer.from(raw, 'base64url');
    return buf.length === bytes ? buf : null;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** Load a random key from `file`, creating it if missing or malformed. */
export function loadOrCreateKey(file, bytes = 32) {
  const existing = readKey(file, bytes);
  if (existing) return existing;
  return writeNewKey(file, bytes);
}

/** Replace the key in `file` with a new random key and return it. */
export function writeNewKey(file, bytes = 32) {
  const key = crypto.randomBytes(bytes);
  atomicWrite(file, key.toString('base64url') + '\n');
  return key;
}

/** Read an existing key without creating one (CLI helpers). */
export function readExistingKey(file, bytes = 32) {
  return readKey(file, bytes);
}
