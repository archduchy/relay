// The questions GET /api/project, /api/day and /api/waste put to the token count's database. In a worker thread of its
// own, on a read-only connection, so no page waits on the database and nothing is written. A database an older hub made
// (without the newer tables) answers the same questions with less.
import { DatabaseSync } from 'node:sqlite';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { dayOf } from './tokens-store.js';
import { codeOf } from './warn.js';

const TAG = 'hub-tokens-query';
const ROWS = 20;
const FOUR = 'sum(input) AS input, sum(output) AS output, sum(cache_write) AS cacheWrite, sum(cache_read) AS cacheRead, sum(replies) AS replies';

/** opts: { file, kind, args } (plain data). */
export function startTokensQuery(opts) {
  const w = new Worker(new URL(import.meta.url), { workerData: { tag: TAG, opts } });
  w.unref();
  return w;
}

const QUERIES = {
  /** Tokens of the days from `from` on, per project folder. */
  project(db, { from }) {
    return { rows: db.prepare(`SELECT folder, ${FOUR} FROM totals WHERE day>=? GROUP BY folder`).all(from) };
  },

  /** One day per session and folder, and the sessions that had a reply after it. */
  day(db, { date }) {
    return {
      rows: db.prepare(`SELECT sid, folder, ${FOUR} FROM totals WHERE day=? GROUP BY sid, folder`).all(date),
      later: db.prepare('SELECT DISTINCT sid FROM totals WHERE day>?').all(date).map((r) => r.sid),
    };
  },

  /** `from`: the first day; `fromMs`: its first moment. */
  waste(db, { from, fromMs }, { has, meta }) {
    // one row a session, folder and model: a few thousand, added up here
    const sessions = new Map();
    for (const r of db.prepare(`SELECT sid, folder, model, sum(input+cache_write+cache_read) AS context, sum(replies) AS replies, max(day) AS day
        FROM totals WHERE day>=? AND sid<>'' GROUP BY sid, folder, model`).all(from)) {
      let s = sessions.get(r.sid);
      if (!s) sessions.set(r.sid, s = { sid: r.sid, folder: r.folder, model: r.model, most: 0, context: 0, replies: 0, day: r.day });
      s.context += r.context;
      s.replies += r.replies;
      if (r.replies > s.most) { s.most = r.replies; s.model = r.model; s.folder = r.folder; }
      if (r.day > s.day) s.day = r.day;
    }
    const long = [...sessions.values()].filter((s) => s.replies > 0)
      .map((s) => ({ sid: s.sid, folder: s.folder, model: s.model, tokens: Math.round(s.context / s.replies), replies: s.replies, day: s.day }))
      .sort((a, b) => b.tokens - a.tokens).slice(0, ROWS);
    const wakes = !has('wakes') ? [] : db.prepare(`SELECT sid, folder, model, sum(cache_write) AS tokens, count(*) AS replies, max(t) AS at
      FROM wakes WHERE t>=? AND sid<>'' GROUP BY sid, model ORDER BY tokens DESC LIMIT ${ROWS}`).all(fromMs);
    const models = !has('parents') ? [] : db.prepare(`SELECT sid, folder, model, sum(output) AS tokens, sum(replies) AS replies, max(day) AS day
      FROM totals WHERE day>=? AND (model LIKE '%fable%' OR model LIKE '%opus%') AND sid IN (SELECT sid FROM parents)
      GROUP BY sid, model ORDER BY tokens DESC LIMIT ${ROWS}`).all(from);
    return { long, wakes, models, wakeFrom: has('wakes') ? meta('wakeFrom') : null };
  },
};

/** `{ folders: [{ name, path }], ready, completeSince, ... }`; `ready`: the first count is done. */
export function queryTokens(file, kind, args) {
  const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
  try {
    db.exec('BEGIN'); // one picture of the database for all of it
    const has = (name) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
    const meta = (k) => db.prepare('SELECT v FROM meta WHERE k=?').get(k)?.v ?? null;
    const since = meta('completeSince');
    return {
      folders: db.prepare('SELECT name, path FROM folders').all(),
      ready: meta('firstDone') !== null,
      completeSince: since === null ? null : dayOf(since),
      completeSinceMs: since,
      ...QUERIES[kind](db, args, { has, meta }),
    };
  } finally {
    db.close();
  }
}

if (!isMainThread && workerData?.tag === TAG) {
  const { file, kind, args } = workerData.opts;
  try {
    parentPort.postMessage({ result: queryTokens(file, kind, args) });
  } catch (err) {
    parentPort.postMessage({ result: null, failed: codeOf(err) }); // the figures are not known
  }
  parentPort.close();
}
