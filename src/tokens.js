// The token count, main-thread side: when a run starts, and the last figures for the page. Reading and storing happen in
// a worker thread (src/tokens-job.js), one at a time, which ends after each run. Design: docs/token-count.md.
// Counted from the session histories on this PC only: no Claude session is ever asked.
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { appFolders } from './usage.js';
import { noRanges, dayOf, BURN_STEP_MS } from './tokens-store.js';
import { startTokensJob } from './tokens-job.js';
import { startTokensQuery } from './tokens-query.js';
import { warnOnce } from './warn.js';

const OFF = { phase: 'off', filesDone: 0, files: 0, bytesDone: 0, bytes: 0, countedBackTo: null, unread: 0 };

const QUERY_WAIT_MS = 15000;
const BURN_STEPS = 12; // the last hour: the step under way and the eleven before it

/** `T`: config.tokens and `file`. `live()`: sessions/index.js liveFiles(), or null. */
export function createTokens(T, { live = () => null, now = () => Date.now(), warn = () => {}, startJob = startTokensJob } = {}) {
  let state = { ...OFF, phase: T.enabled ? 'idle' : 'off' };
  let summary = null;
  let job = null; // { worker, op, ended }
  let timer = null;
  let fullAt = -Infinity; // when the last full run ended
  let retryAt = -Infinity;
  let liveAt = -Infinity;
  let stopped = false;
  let warned = null;
  const waiters = new Set(); // pages waiting for new figures
  let covered = null; // { at, sids }: whose histories this hub has read, and up to when

  const queries = new Set(); // workers answering a question

  function liveNow() {
    const l = live();
    return l && now() - l.at <= T.liveFreshMs ? l.sessions : [];
  }

  function begin(op) {
    if (job || stopped) return;
    if (op !== 'read') liveAt = now();
    const worker = startJob({
      op, file: T.file, claudeDir: T.claudeDir, accounts: op === 'full' ? appFolders(T.appRoot) : [], live: op === 'read' ? [] : liveNow(),
      commitMs: T.commitMs, sumMs: T.sumMs, sliceMs: T.sliceMs, rest: T.rest,
    });
    const mine = { worker, op, ended: null };
    job = mine;
    let failed = 'ended'; // unless it says otherwise before it ends
    worker.on('message', (m) => {
      if (m.state && op === 'full') state = m.state;
      if (m.summary) { summary = m.summary; for (const done of [...waiters]) done(); }
      if (m.covered) {
        if (!covered || m.covered.at >= covered.at) covered = { at: m.covered.at, sids: new Set(m.covered.sids.map((s) => s.toLowerCase())) };
        for (const done of [...waiters]) done();
      }
      if (m.warn) warnOnce(m.warn.what, m.warn, { say: warn });
      if (m.done) failed = null;
      if (m.failed) failed = m.failed;
    });
    worker.on('error', (err) => { failed = err?.code || 'failed'; });
    mine.ended = new Promise((resolve) => worker.once('exit', () => {
      if (job === mine) job = null;
      if (!stopped) finish(op, failed);
      for (const done of [...waiters]) done();
      resolve();
    }));
  }

  function finish(op, failed) {
    if (failed) {
      state = { ...state, phase: 'error', error: failed };
      retryAt = now() + T.retryMs;
      if (warned !== failed) { warned = failed; warn(`warning: the token count stopped (${failed}); it tries again in ${Math.round(T.retryMs / 60000)} min`); }
      return;
    }
    if (op === 'read') return; // says nothing about the counting
    warned = null;
    if (op === 'full') fullAt = now();
    // a live run in between does not put right what stopped the full one
    if (op === 'full' || state.phase !== 'error') state = { ...state, phase: 'idle' };
  }

  function tick() {
    if (stopped || now() < retryAt) return;
    const due = now() - liveAt >= T.liveMs;
    if (job) {
      if (job.op !== 'full' || !due) return;
      liveAt = now();
      job.worker.postMessage({ live: liveNow() });
    } else if (now() - fullAt >= T.fullMs) begin('full');
    else if (due && liveNow().length) begin('live');
  }

  /** Waits for the next figures from the worker, at most `readWaitMs` from `t0`. */
  async function figures(t0) {
    const left = T.readWaitMs - (performance.now() - t0);
    if (left <= 0) return false;
    await new Promise((resolve) => {
      const t = setTimeout(done, left);
      function done() { clearTimeout(t); waiters.delete(done); resolve(); }
      waiters.add(done);
    });
    return true;
  }

  return {
    /** One of src/tokens-query.js, or null where there is no count to ask. */
    async query(kind, args) {
      if (!T.enabled || stopped || !fs.existsSync(T.file)) return null;
      const worker = startTokensQuery({ file: T.file, kind, args });
      queries.add(worker);
      return new Promise((resolve) => {
        let result = null;
        const t = setTimeout(() => { worker.terminate(); }, QUERY_WAIT_MS);
        worker.on('message', (m) => { result = m.result; if (m.failed) warnOnce('the token figures were not read', { code: m.failed }, { say: warn }); });
        worker.on('error', (err) => warnOnce('the token figures were not read', err, { say: warn }));
        worker.once('exit', () => { clearTimeout(t); queries.delete(worker); resolve(result); });
      });
    },

    /**
     * The 5-minute steps of the last hour for the running sessions `sids`: `{ at, since, rows }`. `since` is from when on
     * they are complete, or null while that cannot be said (counting off or failed, the first count, not read yet).
     */
    async burn(sids) {
      const behind = () => !covered || now() - covered.at >= T.liveMs || sids.some((id) => !covered.sids.has(id));
      if (T.enabled && !stopped && behind() && now() >= retryAt) {
        const t0 = performance.now();
        if (!job) begin('live');
        else if (job.op === 'full') { liveAt = now(); job.worker.postMessage({ live: liveNow() }); }
        // the first count cannot say "complete" whatever is waited for
        while (job && behind() && !summary?.first && await figures(t0)) { /* until read, or waited long enough */ }
        if (!job && behind() && !stopped && now() >= retryAt) { // the run under way ended without reading them
          begin('live');
          while (job && behind() && await figures(t0)) { /* the same limit */ }
        }
      }
      const at = now();
      const from = Math.floor(at / BURN_STEP_MS) * BURN_STEP_MS - (BURN_STEPS - 1) * BURN_STEP_MS;
      const b = summary?.burn;
      const whole = T.enabled && b && !summary.first && covered && at - covered.at <= T.liveFreshMs && sids.every((id) => covered.sids.has(id));
      return { at, since: whole ? Math.max(from, b.from) : null, rows: T.enabled && b ? b.rows.filter((r) => r.t >= from && r.t <= at) : [] };
    },

    /** From when the hub listens. Counts nothing where the config leaves it off. */
    start() {
      if (!T.enabled || timer || stopped) return;
      const every = Math.max(50, Math.min(T.liveMs, 5000));
      timer = setTimeout(() => { tick(); timer = setInterval(tick, every); timer.unref(); }, T.firstMs);
      timer.unref();
    },

    /** Ends the run under way; a promise while there is one, else null. What was not saved yet is read again next time. */
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearInterval(timer);
      const ending = [...queries].map((w) => w.terminate());
      if (job) {
        const { worker, ended } = job; // a worker may end before terminate() returns
        worker.terminate();
        ending.push(ended);
      }
      return ending.length ? Promise.all(ending) : null;
    },

    /** Session id -> the one account the count knows it by; empty where there is no count (yet). Read only. */
    accounts() {
      const out = new Map();
      if (!fs.existsSync(T.file)) return out;
      let db = null;
      try {
        db = new DatabaseSync(T.file, { readOnly: true });
        const rows = db.prepare(`SELECT sid, min(account) AS account FROM
          (SELECT sid, account FROM accounts UNION SELECT sid, account FROM totals WHERE account<>'') GROUP BY sid HAVING count(*)=1`).all();
        for (const r of rows) out.set(String(r.sid).toLowerCase(), r.account);
      } catch (err) { warnOnce('the accounts of the sessions were not read', err, { say: warn }); } finally {
        db?.close();
      }
      return out;
    },

    /** The answer of GET /api/tokens. */
    async get() {
      if (T.enabled && !stopped && (!summary || summary.today !== dayOf(now()))) {
        if (!job && now() >= retryAt && fs.existsSync(T.file)) begin('read');
        else job?.worker.postMessage({ read: true });
        if (job) {
          await new Promise((resolve) => {
            const t = setTimeout(done, T.readWaitMs);
            function done() { clearTimeout(t); waiters.delete(done); resolve(); }
            waiters.add(done);
          });
        }
      }
      const s = summary;
      return {
        state: { ...state, first: s ? s.first : true, countedAt: s?.countedAt ?? null, restarted: s?.restarted ?? null },
        completeSince: s?.completeSince ?? null,
        today: s?.today ?? dayOf(now()),
        ranges: s?.ranges ?? noRanges(),
      };
    },
  };
}
