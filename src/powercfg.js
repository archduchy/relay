// After how long this PC sleeps on mains: one read-only `powercfg /query` with a fixed argument list. Run in a worker
// thread, because starting a program blocks the thread that starts it (see sessions/processes.js).
import { execFile } from 'node:child_process';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { warnOnce } from './warn.js';

export const POWERCFG_ARGS = ['/query', 'SCHEME_CURRENT', 'SUB_SLEEP', 'STANDBYIDLE'];
const TAG = 'hub-powercfg';
const TIMEOUT_MS = 10000;

const failed = (err) => { warnOnce('powercfg was not read', err); return null; };

/** Seconds until standby on mains (0: never), or null. The words are in the language of Windows, so only the numbers
 *  are read: lowest, highest and step, then the value on mains and the value on battery. */
export function mainsSleepSeconds(output) {
  const values = String(output || '').match(/0x[0-9a-fA-F]{1,8}\b/g) || [];
  return values.length >= 5 ? parseInt(values[values.length - 2], 16) : null;
}

export function runPowercfg(run = execFile) {
  return new Promise((resolve) => {
    try {
      const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'powercfg.exe');
      run(exe, POWERCFG_ARGS, { windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 }, (err, stdout) => resolve(err ? failed(err) : String(stdout)));
    } catch (err) {
      resolve(failed(err));
    }
  });
}

/** The output of powercfg, or null when it cannot be had. */
export function queryPowercfg() {
  return new Promise((resolve) => {
    let worker;
    try { worker = new Worker(new URL(import.meta.url), { workerData: TAG }); } catch (err) { return resolve(failed(err)); }
    const done = (v) => { clearTimeout(timer); resolve(v); worker.terminate(); };
    const timer = setTimeout(() => done(failed({ code: 'timeout' })), TIMEOUT_MS + 5000);
    worker.once('message', done);
    worker.once('error', (err) => done(failed(err)));
    worker.once('exit', () => done(null));
  });
}

if (!isMainThread && workerData === TAG) runPowercfg().then((out) => parentPort.postMessage(out));
