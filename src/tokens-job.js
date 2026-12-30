// One run of the token count in a worker thread, so no page waits for it (docs/token-count.md). It reads with the
// synchronous calls on purpose: the others would take turns with the board's reads in the few threads all of Node shares.
import fs from 'node:fs';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { TokenStore, isBroken, dayOf } from './tokens-store.js';
import { codeOf } from './warn.js';

const TAG = 'hub-tokens-job';
const DEPTH = 6;
const DAY = 86400000;
const KEEP_DAYS = 30; // Claude Code's own `cleanupPeriodDays` when the settings do not name one
const REST_MAX_MS = 5000;

/** opts: { op: 'full'|'live'|'read', file, claudeDir, appRoot, accounts, live, ... } (plain data). */
export function startTokensJob(opts) {
  const w = new Worker(new URL(import.meta.url), { workerData: { tag: TAG, opts } });
  w.unref();
  return w;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = (ms) => { const d = new Date(ms), p = (n) => String(n).padStart(2, '0'); return `${dayOf(ms).replace(/-/g, '')}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };

/** The database, or a new one when the file is damaged: that one is moved aside, never deleted. */
function openStore(opts) {
  try {
    return new TokenStore(opts.file, opts);
  } catch (err) {
    if (!isBroken(err)) throw err;
    return startAgain(opts);
  }
}
function startAgain(opts) {
  const now = Date.now();
  const to = `${opts.file}.broken-${stamp(now)}`;
  // its journal goes with it: left behind, it would be played into the new database
  for (const end of ['-journal', '']) {
    try { fs.renameSync(opts.file + end, to + end); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  }
  const store = new TokenStore(opts.file, opts);
  store.setMeta('restarted', now);
  store.commit();
  return store;
}

async function run(store, opts, post) {
  // said by the hub's main thread, which knows what was said before
  const notRead = (what, err) => { if (err.code !== 'ENOENT') post({ warn: { what, code: codeOf(err) } }); };
  const live = new Map(); // session id -> { account, since }
  let livePaths = opts.live || [];
  const learnLive = () => {
    for (const s of livePaths) if (s.account) live.set(s.sid, { account: s.account, since: s.since });
  };
  learnLive();
  let waiting = false; // the live sessions' minute came up during a longer run
  let wanted = false; // a page is waiting for figures
  parentPort.on('message', (m) => { if (m?.live) { livePaths = m.live; learnLive(); waiting = true; } if (m?.read) wanted = true; });
  parentPort.unref();
  const state = { phase: opts.op === 'full' ? (store.meta('firstDone') === null ? 'listing' : 'update') : 'update', filesDone: 0, files: 0, bytesDone: 0, bytes: 0, countedBackTo: null, unread: 0 };
  const first = state.phase === 'listing';

  let worked = performance.now(); // since when it has worked without a rest
  let toldAt = -Infinity;
  let summedAt = -Infinity;
  const tell = (force) => {
    const t = performance.now();
    if (!force && t - toldAt < 500) return;
    toldAt = t;
    post({ state: { ...state } });
  };
  const sum = () => { summedAt = performance.now(); wanted = false; post({ summary: store.summary() }); };
  let current = null; // the history being read
  let nested = false;
  async function pause(n = 0) {
    state.bytesDone += n;
    if (store.openSince !== null && Date.now() - store.openSince >= opts.commitMs) store.commit();
    const t = performance.now();
    if (t - worked < opts.sliceMs) return;
    tell();
    if (wanted || (first && t - summedAt >= opts.sumMs)) sum();
    if (waiting && !nested) {
      nested = true;
      waiting = false;
      const kept = { ...state };
      const c = await countLive(current);
      if (!first) covered(c);
      state.bytesDone = kept.bytesDone;
      nested = false;
    }
    await sleep(Math.min(REST_MAX_MS, (performance.now() - worked) * opts.rest));
    worked = performance.now();
  }

  const projects = path.join(opts.claudeDir, 'projects');
  const relOf = (file) => path.relative(projects, file).replace(/\\/g, '/');
  async function count(file, rel) {
    const was = current;
    current = rel;
    try {
      await store.countFile(file, rel, { live: live.get(sidOf(rel)) || null, pause });
      return true;
    } catch (err) {
      if (err.code === 'ENOENT') return true; // gone since it was listed
      if (err.code === 'ERR_SQLITE_ERROR' || !err.syscall) throw err;
      notRead('token count: a history was not read', err);
      return false; // tried again next time
    } finally {
      current = was;
    }
  }
  // `covered`: whose histories are read up to `at`, for the burn figures
  async function countLive(busy = null) {
    const at = Date.now();
    const list = livePaths;
    store.noteParents(list);
    for (const s of list) {
      for (const file of s.files) {
        const rel = relOf(file);
        if (rel === busy || rel.startsWith('..') || path.isAbsolute(rel)) continue;
        await count(file, rel);
        await pause();
      }
    }
    return { at, sids: list.map((s) => s.sid) };
  }
  const covered = (c) => { store.commit(); sum(); post({ covered: c }); };

  if (opts.op === 'read') { sum(); return; }
  sum(); // what is stored already, before the reading
  if (opts.op === 'live') {
    const c = await countLive();
    store.setMeta('countedAt', Date.now());
    covered(c);
    return;
  }

  // ---------- every history ----------
  tell(true);
  // the running sessions first: listing every history can take minutes, and their last hour is asked for meanwhile
  if (!first && livePaths.length) covered(await countLive());
  const listedAt = Date.now();
  const atListing = livePaths.map((s) => s.sid);
  const all = [];
  const listed = new Set(); // folders that could be read: only their missing histories are gone
  async function walk(dir, rel, depth) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (err) {
      if (err.code === 'ENOENT') return;
      if (!rel) throw err;
      state.unread++;
      notRead('token count: a folder of histories was not read', err);
      return;
    }
    listed.add(rel);
    for (const e of entries) { // links are not followed
      const at = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (depth < DEPTH) await walk(path.join(dir, e.name), at, depth + 1);
      } else if (e.isFile() && e.name.endsWith('.jsonl')) {
        try {
          const st = fs.statSync(path.join(dir, e.name));
          all.push({ rel: at, size: st.size, mtime: Math.floor(st.mtimeMs) });
          state.files = all.length;
          state.bytes += st.size;
        } catch (err) {
          if (err.code !== 'ENOENT') state.unread++;
          notRead('token count: a history was not read', err);
        }
      }
      await pause();
    }
  }
  await walk(projects, '', 0);

  const known = store.known();
  // a history that is gone: its place is forgotten, what was counted stays
  const here = new Set(all.map((f) => f.rel));
  for (const rel of known.keys()) {
    if (here.has(rel)) continue;
    let up = path.posix.dirname(rel);
    if (up === '.') up = '';
    while (up && !listed.has(up) && !fs.existsSync(path.join(projects, up))) { up = path.posix.dirname(up); if (up === '.') up = ''; }
    if (listed.has(up)) store.forget(rel);
  }
  const keep = keepDays(opts.claudeDir, notRead) * DAY;
  const since = store.meta('completeSince');
  // since the last full count longer ago than Claude Code keeps a history, some may have come and gone unseen
  if (since === null || (store.meta('lastFull') ?? store.meta('firstListed')) < listedAt - keep) store.setMeta('completeSince', listedAt - keep);
  if (since === null) store.setMeta('firstListed', listedAt);
  store.commit();

  await readRecords(store, opts, pause, notRead);
  store.commit();
  if (first) sum();

  const todo = [];
  for (const f of all.sort((a, b) => b.mtime - a.mtime)) {
    const k = known.get(f.rel);
    if (k && k.size === f.size && k.mtime === f.mtime) { state.filesDone++; state.bytesDone += f.size; } else {
      const from = k && k.off <= f.size ? k.off : 0;
      state.bytesDone += from;
      todo.push({ ...f, from });
    }
  }
  if (first) state.phase = 'first';
  tell(true);
  const today = dayOf(listedAt);
  for (let i = 0; i < todo.length; i++) {
    const f = todo[i];
    if (first) { // everything newer than the next history is counted: whole days only
      const day = dayOf(f.mtime, -1);
      state.countedBackTo = day <= today ? day : null;
    }
    const before = state.bytesDone;
    if (!(await count(path.join(projects, ...f.rel.split('/')), f.rel))) state.unread++;
    state.bytesDone = before + f.size - f.from;
    state.filesDone++;
    await pause();
  }
  state.countedBackTo = null;
  store.setMeta('firstDone', store.meta('firstDone') ?? Date.now());
  store.setMeta('lastFull', listedAt);
  store.setMeta('countedAt', Date.now());
  store.commit();
  tell(true);
  sum();
  post({ covered: { at: listedAt, sids: atListing } });
}

/** Session of a history below `projects`, an agent's being the one it ran under. */
function sidOf(rel) {
  const p = rel.split('/');
  return (p.length === 2 ? p[1].slice(0, -6) : p[1] || '').toLowerCase();
}

/** `cleanupPeriodDays` from Claude Code's settings; nothing else of the file is looked at. */
function keepDays(claudeDir, notRead) {
  try {
    const m = /"cleanupPeriodDays"\s*:\s*(\d{1,5})\b/.exec(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'latin1'));
    return m && Number(m[1]) > 0 ? Number(m[1]) : KEEP_DAYS;
  } catch (err) {
    notRead(`token count: the settings of Claude Code were not read, ${KEEP_DAYS} days are taken`, err);
    return KEEP_DAYS;
  }
}

/** Which account a session ran in: the apps' own records, `<app folder>/claude-code-sessions/<a>/<b>/local_<id>.json`. */
async function readRecords(store, opts, pause, notRead) {
  for (const { id, dirs } of opts.accounts) {
    for (const dir of dirs) {
      const root = path.join(dir, 'claude-code-sessions');
      let level = [''];
      try {
        for (let depth = 0; depth < 2; depth++) {
          level = level.flatMap((up) => fs.readdirSync(path.join(root, up), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(up, e.name)));
        }
      } catch (err) { // ENOENT: this account's app keeps its data in the other place, or is not here
        notRead(`token count: the records of ${id} were not read`, err);
        continue;
      }
      for (const up of level) {
        let names = [];
        try { names = fs.readdirSync(path.join(root, up)); } catch (err) { notRead(`token count: records of ${id} were not read`, err); }
        for (const name of names) {
          if (!/^local_[\w-]+\.json$/.test(name)) continue;
          const file = path.join(root, up, name);
          try { store.readRecord(file, `${id}/${up.replace(/\\/g, '/')}/${name}`, fs.statSync(file), id); } catch (err) { if (err.code === 'ERR_SQLITE_ERROR') throw err; notRead(`token count: a record of ${id} was not read`, err); }
          await pause();
        }
      }
      break; // the packaged app's folder shows the same records again
    }
  }
}

if (!isMainThread && workerData?.tag === TAG) {
  const { opts } = workerData;
  const post = (m) => parentPort.postMessage(m);
  let store = null;
  try {
    for (let again = false; ; again = true) {
      try {
        store = store || openStore(opts);
        await run(store, opts, post);
        break;
      } catch (err) {
        if (again || !isBroken(err)) throw err;
        store?.close();
        store = startAgain(opts); // damaged further in than the first page
      }
    }
    post({ done: true });
  } catch (err) {
    // never the message: it can name a path
    post({ failed: err.code === 'NEWER' ? 'newer' : err.errcode ? `sqlite_${err.errcode}` : err.code || 'failed' });
  } finally {
    store?.close();
    parentPort.close();
  }
}
