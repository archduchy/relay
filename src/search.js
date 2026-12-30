// Search inside messages (F12), main-thread side: one search at a time, its progress and hits. The words and the hits
// are held in memory only and are never logged. The reading happens in src/search-job.js.
import crypto from 'node:crypto';
import { startSearchJob } from './search-job.js';
import { warnOnce } from './warn.js';

const DAY = 86400000;

/** `S`: config.search. */
export function createSearch(S, { now = () => Date.now(), startJob = startSearchJob } = {}) {
  let current = null; // { id, key, deviceId, state, done, total, hits, more, unread, failed, worker, ended, endedAt }
  let superseded = null;
  let stopped = false;

  const view = (s) => ({ id: s.id, state: s.state, done: s.done, total: s.total, hits: s.hits.map((h) => ({ ...h })).sort((a, b) => b.at - a.at), more: s.more, unread: s.unread, failed: s.failed });

  function halt(s) {
    if (s.state !== 'running') return;
    s.state = 'stopped';
    s.endedAt = now();
    s.worker.terminate();
  }

  function begin(key, q, days, deviceId) {
    const s = { id: crypto.randomUUID(), key, deviceId, state: 'running', done: 0, total: 0, hits: [], more: false, unread: 0, failed: false, endedAt: 0 };
    s.worker = startJob({ claudeDir: S.claudeDir, q, since: now() - days * DAY, sliceMs: S.sliceMs, rest: S.rest });
    const broke = (code) => {
      if (s.state !== 'running') return; // stopped on purpose
      s.failed = true;
      warnOnce('a search in the messages ended before it was done', { code });
    };
    s.worker.on('message', (m) => {
      if (s.state !== 'running') return;
      if (m.failed) { broke(m.failed); return; }
      s.done = m.done;
      s.total = m.total;
      s.more = m.more;
      s.unread = m.unread || 0;
      s.hits.push(...m.hits);
      if (m.finished) { s.state = 'done'; s.endedAt = now(); }
    });
    s.worker.on('error', (err) => broke(err?.code || err?.name));
    s.ended = new Promise((resolve) => s.worker.once('exit', () => {
      if (s.state === 'running') { s.failed = true; s.state = 'stopped'; s.endedAt = now(); } // it ended without finishing
      resolve();
    }));
    return s;
  }

  return {
    /** The search for these words: the one under way or just finished, else a new one, which stops any other.
     *  Null when there is nothing to search or the hub is stopping. */
    ask({ q, days }, deviceId) {
      if (stopped || !S.claudeDir) return null;
      const key = JSON.stringify([q, days]);
      if (current?.key === key && (current.state === 'running' || now() - current.endedAt < S.keepMs)) return view(current);
      // two devices asking by turns would stop each other for ever: the one that was stopped is told so instead
      if (current?.state === 'running' && superseded?.key === key && superseded.deviceId === deviceId && current.deviceId !== deviceId) return view(superseded);
      if (current?.state === 'running') { halt(current); superseded = current; }
      current = begin(key, q, days, deviceId);
      return view(current);
    },

    /** Ends the search under way; a promise while its worker is still there, else null. */
    stop() {
      stopped = true;
      const s = current;
      current = null;
      superseded = null;
      if (!s || s.state !== 'running') return null;
      halt(s);
      return s.ended;
    },
  };
}
