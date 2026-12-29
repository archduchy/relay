// Reading and hashing the whole code tree (src/backups.js, synchronous) in a worker thread, so the hub keeps answering
// meanwhile. Only 'changed', 'create' and 'diff' (which only reads): a revert stays on the main thread, nothing else may run while files change.
// The store's own lock file keeps two saves apart. A save in progress keeps the process alive until it is complete.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { BackupStore, BackupError } from './backups.js';
import { versionDiff } from './version-diff.js';

const TAG = 'hub-backup-job';
const OPS = new Set(['changed', 'create', 'diff']);

/**
 * opts: BackupStore's (plain data). Resolves with the call's result; rejects with its BackupError or an Error with `code`
 * (none when the worker itself could not run). `signal` ends the worker, as a power cut would: the next save tidies up.
 */
export function backupJob(opts, op, args, { signal } = {}) {
  if (!OPS.has(op)) return Promise.reject(new Error('unknown backup job'));
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { tag: TAG, opts, op, args } });
    signal?.addEventListener('abort', () => w.terminate(), { once: true });
    w.once('message', (m) => {
      if (m.ok) resolve(m.value);
      else reject(m.backup ? new BackupError(m.status, m.code, m.extra) : Object.assign(new Error('backup job failed'), { code: m.code }));
    });
    w.once('error', () => reject(new Error('backup job failed')));
    w.once('exit', () => reject(new Error('backup job ended'))); // after a message this changes nothing
  });
}

if (!isMainThread && workerData?.tag === TAG) {
  let out;
  try {
    const store = new BackupStore(workerData.opts);
    const { op, args } = workerData;
    out = { ok: true, value: op === 'create' ? store.create(args) : op === 'diff' ? versionDiff(store, args) : store.changed() };
  } catch (err) {
    out = err instanceof BackupError ? { ok: false, backup: true, status: err.status, code: err.code, extra: err.extra } : { ok: false, code: err.code };
  }
  parentPort.postMessage(out);
}
