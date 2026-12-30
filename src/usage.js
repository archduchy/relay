// Plan usage limits, one reading per account, from files on this PC only: the newest sample in the Claude app's
// plan-usage-history.json (read-only), or a reading already kept in data/usage.json when that one is newer.
// The hub never asks a Claude session for a figure, so nothing here writes a new reading.
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { redact } from './sessions/redact.js';
import { estimateFull, windowLength } from './estimate.js';
import { warnUnlessMissing } from './warn.js';

export const ACCOUNT_ORDER = ['main', 'account2', 'account3', 'account4', 'account5'];
export const ACCOUNT_ID_RE = /^(main|account\d{1,2})$/;
const PACKAGE_DIR = path.join('Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Local');
const HISTORY_FILE = 'plan-usage-history.json';
// The main account's Claude app keeps its data here (the packaged app moved it out of Roaming).
const MAIN_APP_DIR = path.join('Claude-Data', 'claude_pzs8sxrjxfjjc');
const UNSAFE_CHARS = /[\p{Cc}\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

export function accountLabel(id) {
  if (id === 'main') return 'Main account';
  const m = /^account(\d+)$/.exec(id);
  return m ? `Account ${m[1]}` : id;
}

export function clampPercent(n) {
  return Math.min(100, Math.max(0, Math.round(n * 10) / 10));
}

/** A valid ISO date string → normalised ISO string; anything else → undefined. null stays null. */
export function isoOrNull(v) {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' || v.length > 40 || !ISO_RE.test(v)) return undefined;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

export function cleanLabel(s) {
  return redact(s.replace(UNSAFE_CHARS, '').replace(/\s+/g, ' ').trim());
}

/** Candidate history files for an account under a LOCALAPPDATA-like root. */
export function historyFiles(root, account) {
  const m = /^account(\d+)$/.exec(account);
  if (!root || !m) return []; // the main account has no history file
  const dir = `Claude-Account${m[1]}`;
  return [path.join(root, dir, HISTORY_FILE), path.join(root, PACKAGE_DIR, dir, HISTORY_FILE)];
}

/** Where each account's Claude app may keep its data (the packaged app shows the same folder in a second place). */
export function appFolders(root) {
  if (!root) return [];
  return ACCOUNT_ORDER.map((id) => {
    const dir = id === 'main' ? MAIN_APP_DIR : `Claude-Account${id.slice(7)}`;
    return { id, dirs: [path.join(root, dir), path.join(root, PACKAGE_DIR, dir)] };
  });
}

// The app's window keys (its own map, app 19.39161.4.0) with the labels its usage pop-up shows.
// Each sample is a whole snapshot: a key left out has no figure at that moment.
const WINDOW_KEYS = [
  ['sd', 'Weekly · all models'],
  ['fh', '5-hour'],
  ['so', 'Weekly · Opus'],
  ['sn', 'Weekly · Sonnet'],
  ['oa', 'Weekly · OAuth apps'],
  ['cw', 'Weekly · Cowork'],
  ['om', 'Weekly · Claude Design'],
  ['op', 'Claude Design grant'],
  ['xu', 'Extra usage'],
];

const SERIES_MAX = 200; // newest samples kept per limit from one history file (for the estimate)

/** Does a figure say nothing about now: its limit has started over since, or it is older than the limit is long? */
function outdated(label, resetsAt, readMs, now) {
  return Boolean(resetsAt && Date.parse(resetsAt) <= now) || now - readMs >= (windowLength(label) ?? LENGTH_UNKNOWN_MS);
}

/** Newest usable sample of one history file, or null (missing, too big, damaged). `series` holds every sample's
 *  figure per limit label ({ label: [{ t, p }] }, oldest first) for the time-to-100 % estimate. */
export async function readHistoryFile(file, { maxBytes = 256 * 1024, seriesMax = SERIES_MAX } = {}) {
  let fh;
  try {
    fh = await fs.open(file, 'r');
    const st = await fh.stat();
    if (!st.isFile() || st.size > maxBytes) return null;
    const buf = Buffer.alloc(st.size);
    const { bytesRead } = await fh.read(buf, 0, st.size, 0);
    const json = JSON.parse(buf.subarray(0, bytesRead).toString('utf8'));
    const samples = Array.isArray(json?.samples) ? json.samples : [];
    let best = null;
    const series = {};
    for (const s of samples) {
      if (!s || typeof s !== 'object' || !Number.isFinite(s.t)) continue;
      // version 1 kept fh/sd on the sample itself; version 2 keeps every window under u
      const u = json.version === 1 ? { sd: s.sd, fh: s.fh } : s.u;
      if (!u || typeof u !== 'object') continue;
      const windows = [];
      for (const [key, label] of WINDOW_KEYS) {
        if (Number.isFinite(u[key])) windows.push({ label, percentUsed: clampPercent(u[key]), resetsAt: null });
      }
      if (!windows.length) continue;
      for (const w of windows) (series[w.label] ||= []).push({ t: s.t, p: w.percentUsed });
      if (!best || s.t > best.t) best = { t: s.t, windows };
    }
    if (!best || !Number.isFinite(new Date(best.t).getTime())) return null;
    for (const k of Object.keys(series)) series[k] = series[k].sort((a, b) => a.t - b.t).slice(-seriesMax);
    return { readAt: new Date(best.t).toISOString(), windows: best.windows, series }; // never the org id or the path
  } catch (err) {
    warnUnlessMissing('the usage record of a Claude app was not read', err);
    return null;
  } finally {
    await fh?.close();
  }
}

/** The Claude app's current log for an account (the main account logs under Claude\logs). */
export function logFiles(root, account) {
  if (!root) return [];
  let dir;
  if (account === 'main') dir = 'Claude';
  else {
    const m = /^account(\d+)$/.exec(account);
    if (!m) return [];
    dir = `Claude-Account${m[1]}`;
  }
  return [path.join(root, dir, 'logs', 'main.log'), path.join(root, PACKAGE_DIR, dir, 'logs', 'main.log')];
}

// The app logs one line when its background usage poll changes state, and the config line at every start
// (after a start it polls until its next check; a pause is logged again then if the tray stays unopened).
const POLL_LINE_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\S*\s.*\[plan-usage\] (background poll paused|background poll resumed|config: poll requires tray open)/;
const POLL_EVENTS = { 'background poll paused': 'paused', 'background poll resumed': 'resumed', 'config: poll requires tray open': 'started' };

/** Newest [plan-usage] poll event in a log, read backwards from the end in chunks, at most `maxBytes`.
 *  → { event: 'paused'|'resumed'|'started', at: ISO } or null. Only the event kind and time ever leave here. */
async function lastPollEvent(file, maxBytes, memo = null, chunk = 256 * 1024) {
  let fh;
  try {
    fh = await fs.open(file, 'r');
    const st = await fh.stat();
    if (!st.isFile()) return null;
    // The log only grows until the app rotates it: after the first scan only the new tail is read.
    const prev = memo?.get(file);
    const grown = prev && st.size >= prev.size && st.birthtimeMs === prev.birth;
    const found = await scanBack(fh, st.size, Math.max(0, st.size - maxBytes, grown ? prev.size - 4096 : 0), chunk);
    const event = found || (grown ? prev.event : null);
    memo?.set(file, { size: st.size, birth: st.birthtimeMs, event });
    return event;
  } catch (err) {
    warnUnlessMissing('the log of a Claude app was not read', err);
    return null;
  } finally {
    await fh?.close();
  }
}

async function scanBack(fh, size, stop, chunk) {
  let end = size;
  let carry = '';
  while (end > stop) {
    const start = Math.max(stop, end - chunk);
    const buf = Buffer.alloc(end - start);
    const { bytesRead } = await fh.read(buf, 0, end - start, start);
    // latin1 keeps every byte one character, so a chunk edge never breaks a line's ASCII parts
    const lines = (buf.subarray(0, bytesRead).toString('latin1') + carry).split('\n');
    carry = start > stop ? lines.shift() : ''; // the first piece may be the tail of an earlier line
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('[plan-usage]')) continue;
      const m = POLL_LINE_RE.exec(lines[i]);
      if (!m) continue;
      const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime(); // the app logs local time
      if (Number.isFinite(t)) return { event: POLL_EVENTS[m[7]], at: new Date(t).toISOString() };
    }
    end = start;
  }
  return null;
}

/** Newest poll event across an account's log files (the packaged copy may be the same file).
 *  `memo` (a Map, optional) lets a later call read only what the log gained since. */
export async function readPollState(files, { maxBytes = 16 * 1024 * 1024, memo = null } = {}) {
  let best = null;
  for (const f of files) {
    const e = await lastPollEvent(f, maxBytes, memo);
    if (e && (!best || e.at > best.at)) best = e;
  }
  return best;
}

const POLL_STARTUP_MS = 20 * 60000; // after a start the app checks within one 15-min tick
const TRAY_POLL_MS = 24 * 3600000; // the app's own "poll requires tray open within 86400000ms"
const POLL_FRESH_MS = 60 * 60000; // a running poll writes a sample at least every ~15 min

/** What the board may say about the app's own poll: paused (with when), running (log and file agree),
 *  or null when the evidence does not settle it. */
export function pollVerdict(event, fileReadAt, nowMs, label) {
  if (!event) return null;
  if (event.event === 'paused') {
    return {
      state: 'paused',
      since: event.at,
      // only a right-click on the tray icon counts as "tray opened" for the app's poll (app 19.39161.4.0)
      message: `The Claude app stopped updating this. Right-click ${label}'s Claude tray icon once a day to keep it fresh.`,
    };
  }
  if (event.event === 'started' && nowMs - Date.parse(event.at) < POLL_STARTUP_MS) return null;
  if (fileReadAt && nowMs - Date.parse(fileReadAt) <= POLL_FRESH_MS) return { state: 'running', since: null, message: null };
  return null;
}

const LIVE_FILE_VERSION = 1;
const HIST_FILE_VERSION = 1;
const labelKey = (l) => String(l).toLowerCase();
const KNOWN_LABELS = new Map(WINDOW_KEYS.map(([, label]) => [labelKey(label), label]));
/** A limit's label from its stored lower-case key: "weekly · fable" → "Weekly · Fable". */
export const labelOf = (k) => KNOWN_LABELS.get(k) || k.replace(/(^|·\s*)(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
const LENGTH_UNKNOWN_MS = 7 * 86400000; // a limit whose label names no length: as long as the longest one

/** One account's stored figures, checked again on load: { labelKey: [{ t, p, r }] }, bounded like add() keeps it. */
export function cleanSeries(obj, { maxPoints, maxLabels, oldest, labelChars = 60 }) {
  const out = new Map();
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, list] of Object.entries(obj).slice(0, maxLabels)) {
    if (!k || [...k].length > labelChars || !Array.isArray(list)) continue;
    const pts = [];
    for (const x of list.slice(-maxPoints)) {
      if (!x || !Number.isFinite(x.t) || x.t < oldest || !Number.isFinite(x.p) || x.p < 0 || x.p > 100) continue;
      pts.push({ t: x.t, p: x.p, r: Number.isFinite(x.r) ? x.r : null });
    }
    if (pts.length) out.set(k, pts.sort((a, b) => a.t - b.t));
  }
  return out;
}

/** A reading as stored in data/usage.json, checked again on load (the file is ours, but never trusted blindly). */
export function cleanStored(r, { labelChars = 60, planChars = 40, maxWindows = 8 } = {}) {
  if (!r || typeof r !== 'object' || !Array.isArray(r.windows) || !r.windows.length || r.windows.length > maxWindows) return null;
  const readAt = isoOrNull(r.readAt);
  if (!readAt) return null;
  const windows = [];
  for (const w of r.windows) {
    if (!w || typeof w.label !== 'string' || !w.label || [...w.label].length > labelChars) return null;
    if (typeof w.percentUsed !== 'number' || !Number.isFinite(w.percentUsed)) return null;
    const resetsAt = isoOrNull(w.resetsAt);
    if (resetsAt === undefined) return null;
    windows.push({ label: cleanLabel(w.label), percentUsed: clampPercent(w.percentUsed), resetsAt });
  }
  const plan = typeof r.plan === 'string' && r.plan && [...r.plan].length <= planChars ? cleanLabel(r.plan) : null;
  const extraUsage = r.extraUsage && typeof r.extraUsage.enabled === 'boolean' ? { enabled: r.extraUsage.enabled } : null;
  return { plan, windows, extraUsage, readAt, source: 'live' };
}

export class UsageStore {
  /** `liveFile` (optional): where live readings are kept across restarts (data/usage.json). */
  /** `histFile` (optional): a small bounded history of live figures per account and limit (data/usage-history.json),
   *  only for the time-to-100 % estimate: `histPoints` per limit, `histLabels` limits per account, `histKeepMs` old. */
  constructor({ root = null, staleMs = 6 * 3600000, cacheMs = 60000, fileBytes = 256 * 1024, liveFile = null, limits = {},
    histFile = null, histPoints = 96, histLabels = 12, histKeepMs = 8 * 86400000 } = {}, { now = () => Date.now(), warn = () => {} } = {}) {
    this.root = root;
    this.staleMs = staleMs;
    this.cacheMs = cacheMs;
    this.fileBytes = fileBytes;
    this.liveFile = liveFile;
    this.now = now;
    this.warn = warn;
    this.live = new Map(); // account -> reading
    this.fileCache = new Map(); // account -> { at, reading|null }
    this.pollCache = new Map(); // account -> { at, event|null }
    this.logMemo = new Map(); // log file -> { size, birth, event }: later scans read only the new tail
    this.histFile = histFile;
    this.hist = new Map(); // account -> Map(labelKey -> [{ t, p, r }]), oldest first
    this.histOpts = { maxPoints: histPoints, maxLabels: histLabels, keepMs: histKeepMs, labelChars: limits.labelChars ?? 60 };
    this.liveLimits = limits;
    this.liveMark = ''; // mtime and size of data/usage.json as last read
    this._loadLive();
    this._loadHist();
  }

  _loadHist() {
    if (!this.histFile) return;
    let json;
    try {
      const st = fsSync.statSync(this.histFile);
      if (!st.isFile() || st.size > 4 * this.fileBytes) return;
      json = JSON.parse(fsSync.readFileSync(this.histFile, 'utf8'));
    } catch (err) {
      if (err && err.code !== 'ENOENT') this.warn('warning: usage-history.json unreadable; estimates start from new readings');
      return;
    }
    if (!json || json.version !== HIST_FILE_VERSION || !json.accounts || typeof json.accounts !== 'object') return;
    const o = this.histOpts, oldest = this.now() - o.keepMs, newest = this.now() + 60000;
    for (const [id, obj] of Object.entries(json.accounts)) {
      if (!ACCOUNT_ID_RE.test(id)) continue;
      const m = cleanSeries(obj, { ...o, oldest });
      for (const [k, pts] of m) m.set(k, pts.filter((x) => x.t <= newest)); // none from the future
      if (m.size) this.hist.set(id, m);
    }
  }

  /** Time-to-100 % estimate for each limit of a reading ({ label: estimate }), from the kept live figures and the
   *  Claude app's own samples. Pure arithmetic (src/estimate.js); no Claude session is ever asked for it. */
  _estimates(account, r, series) {
    const out = {};
    const mine = this.hist.get(account) || new Map();
    const fileSeries = new Map(Object.entries(series || {}).map(([l, pts]) => [labelKey(l), pts]));
    for (const w of r.windows) {
      if (w.percentUsed === null) continue; // an outdated figure is not one to work from
      const k = labelKey(w.label);
      const points = [...(mine.get(k) || []), ...(fileSeries.get(k) || [])];
      out[w.label] = estimateFull({ points, current: { t: w.readAt || r.readAt, p: w.percentUsed, r: w.resetsAt }, now: this.now(), label: w.label });
    }
    return out;
  }

  /** Read data/usage.json, at the start and again whenever the file changed (`cli.js usage <account>` writes it while
   *  the hub runs). An unreadable or missing file leaves the readings already known as they are. */
  _loadLive() {
    if (!this.liveFile) return;
    let json;
    try {
      const st = fsSync.statSync(this.liveFile);
      const mark = `${st.mtimeMs}:${st.size}`;
      if (mark === this.liveMark) return;
      if (!st.isFile() || st.size > this.fileBytes) return;
      const text = fsSync.readFileSync(this.liveFile, 'utf8');
      this.liveMark = mark; // only once it was read: a file that was busy for a moment is tried again
      json = JSON.parse(text);
    } catch (err) {
      if (err && err.code !== 'ENOENT') this.warn('warning: usage.json unreadable; its readings are left out');
      return;
    }
    if (!json || json.version !== LIVE_FILE_VERSION || !json.accounts || typeof json.accounts !== 'object') return;
    const nowIso = new Date(this.now() + 60000).toISOString();
    for (const [id, r] of Object.entries(json.accounts)) {
      if (!ACCOUNT_ID_RE.test(id)) continue;
      const clean = cleanStored(r, this.liveLimits);
      if (clean && clean.readAt <= nowIso) this.live.set(id, clean); // a reading from the future is dropped
    }
  }

  /** Forget the cached app record and log state of an account, so the next get() reads the files again (a Refresh). */
  fresh(account) {
    this.fileCache.delete(account);
    this.pollCache.delete(account);
  }

  async _fromFile(account) {
    const hit = this.fileCache.get(account);
    if (hit && this.now() - hit.at < this.cacheMs) return hit.reading;
    let reading = null;
    for (const f of historyFiles(this.root, account)) {
      const r = await readHistoryFile(f, { maxBytes: this.fileBytes });
      if (r && (!reading || r.readAt > reading.readAt)) reading = r;
    }
    if (reading) reading = { plan: null, windows: reading.windows, extraUsage: null, readAt: reading.readAt, source: 'app_file', series: reading.series || {} };
    this.fileCache.set(account, { at: this.now(), reading });
    return reading;
  }

  /** Newest poll event in the account's Claude app log (cached like the history file). */
  async _pollEvent(account) {
    const hit = this.pollCache.get(account);
    if (hit && this.now() - hit.at < this.cacheMs) return hit.event;
    const event = await readPollState(logFiles(this.root, account), { memo: this.logMemo });
    this.pollCache.set(account, { at: this.now(), event });
    return event;
  }

  /** When the account's app will stop recording usage (ms), or null when the log does not say. Only the line written
   *  when a paused poll resumed dates a tray click; a later click leaves no line, so this can be too early. */
  async stopsAt(account) {
    const event = await this._pollEvent(account);
    if (event?.event !== 'resumed') return null;
    const file = await this._fromFile(account);
    if (pollVerdict(event, file?.readAt || null, this.now(), '')?.state !== 'running') return null;
    return Date.parse(event.at) + TRAY_POLL_MS;
  }

  /** Limits this account is known to have that the newest reading `r` leaves out (the Claude app's record names no
   *  Fable limit, for one), from the last saved reading, else the newest kept history point. Each carries `older: true`
   *  and its own `readAt`. Once its reset has passed, or it is older than the limit's own length, the figure says
   *  nothing about now: `percentUsed` is null then, so no reader can show it as current. */
  _olderWindows(account, r) {
    const have = new Set(r.windows.map((w) => labelKey(w.label)));
    const now = this.now(), found = new Map();
    const live = this.live.get(account);
    for (const w of (live && live !== r && live.windows) || []) {
      found.set(labelKey(w.label), { label: w.label, percentUsed: w.percentUsed, resetsAt: w.resetsAt, t: Date.parse(live.readAt) });
    }
    for (const [k, pts] of this.hist.get(account) || []) {
      const x = pts[pts.length - 1];
      if (x && !found.has(k)) found.set(k, { label: labelOf(k), percentUsed: clampPercent(x.p), resetsAt: Math.abs(x.r || 0) < 8.64e15 && x.r ? new Date(x.r).toISOString() : null, t: x.t });
    }
    const out = [];
    for (const [k, { t, ...w }] of found) {
      if (have.has(k)) continue;
      const over = outdated(w.label, w.resetsAt, t, now);
      out.push({ ...w, ...(over ? { percentUsed: null, resetsAt: null } : {}), older: true, readAt: new Date(t).toISOString() });
    }
    return out;
  }

  /** Public entry for one account. Extra fields, present only when there is something to say:
   *  `ageSec` (how old the reading is), `estimates` ({ label: estimate } for every window, src/estimate.js) and
   *  `appPoll` ({ state: 'paused'|'running', since, message }) about the Claude app's own background poll that
   *  keeps plan-usage-history.json fresh. A window the newest source lacks comes from _olderWindows(). */
  async get(account, label = accountLabel(account)) {
    this._loadLive();
    // the newest of the two; the app's record names no plan, so the last known one stays with it
    const live = this.live.get(account) || null;
    const file = await this._fromFile(account);
    const poll = pollVerdict(await this._pollEvent(account), file?.readAt || null, this.now(), label);
    let r = live && (!file || live.readAt >= file.readAt) ? live : file;
    // The app's record has no reset times either: one the hub knows from an earlier reading holds for every sample taken
    // before it, also once it has passed, so that outdated() below drops a figure from before its reset.
    if (r && r !== live && live) {
      const known = new Map(live.windows.filter((w) => w.resetsAt && w.resetsAt > r.readAt).map((w) => [labelKey(w.label), w.resetsAt]));
      r = { ...r, windows: r.windows.map((w) => (w.resetsAt ? w : { ...w, resetsAt: known.get(labelKey(w.label)) || null })) };
    }
    if (r) r = { ...r, windows: [...r.windows, ...this._olderWindows(account, r)] };
    const extra = poll ? { appPoll: poll } : {};
    if (!r) return { id: account, label, plan: null, windows: [], extraUsage: null, readAt: null, source: null, stale: false, ...extra };
    const ageMs = this.now() - Date.parse(r.readAt);
    return {
      id: account,
      label,
      plan: r.plan || live?.plan || null,
      // whatever the source: no reader can show an outdated figure as current
      windows: r.windows.map((w) => ({ ...w, ...(outdated(w.label, w.resetsAt, Date.parse(w.readAt || r.readAt), this.now()) ? { percentUsed: null } : {}) })),
      extraUsage: r.extraUsage ? { ...r.extraUsage } : null,
      readAt: r.readAt,
      source: r.source,
      stale: ageMs > this.staleMs,
      ageSec: Math.max(0, Math.round(ageMs / 1000)),
      estimates: this._estimates(account, r, file && file.series),
      ...extra,
    };
  }
}
