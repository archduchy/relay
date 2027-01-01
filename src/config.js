// All settings, limits and timings of the hub in one place.
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function parsePort(value, fallback) {
  if (value === undefined || value === '') return fallback;
  if (!/^\d{1,5}$/.test(String(value))) throw new Error('HUB_PORT must be a number between 0 and 65535');
  const n = Number(value);
  if (n > 65535) throw new Error('HUB_PORT must be a number between 0 and 65535');
  return n;
}

/**
 * Build a config object. `env` defaults to process.env; `overrides` is merged
 * on top (used by tests). The bind address is fixed to 127.0.0.1.
 */
export function loadConfig(env = process.env, overrides = {}) {
  const base = {
    projectRoot: PROJECT_ROOT,
    host: '127.0.0.1',
    port: parsePort(env.HUB_PORT, 4317),
    dataDir: path.resolve(PROJECT_ROOT, env.HUB_DATA_DIR || 'data'),
    publicDir: path.join(PROJECT_ROOT, 'public'),
    tls: false, // not in this build; turns on the cookie Secure flag and HSTS when true

    // Parts of the board's answer that no page shows yet (docs/features-build.md batches 5 and 6). Off, they cost nothing:
    // no reading, no hashing, no memory. Turn one on together with its page.
    ready: { work: true, health: true },

    totp: { digits: 7, stepSec: 30, secretBytes: 32, algorithm: 'sha256' },

    throttle: {
      perIp: { maxFailures: 5, windowMs: 5 * MIN, lockMs: 5 * MIN, maxLockMs: HOUR, strikeResetMs: DAY },
      global: { maxFailures: 20, windowMs: 10 * MIN, lockMs: 10 * MIN },
      maxTrackedIps: 10000,
    },
    loginMinMs: 600, // every sign-in answer takes at least this long

    devices: {
      idleMs: 30 * DAY,
      absoluteMs: 90 * DAY,
      shortIdleMs: 12 * HOUR, // "remember this device" off
      lastSeenWriteMs: MIN, // how often lastSeen changes are written to disk
      maxDevices: 100,
    },

    limits: {
      bodyBytes: 64 * 1024,
      urlLength: 2048,
      textChars: 4000, // reply, ask, new-session prompt
      deviceNameChars: 40,
      cwdChars: 400,
      modelChars: 60,
      resultDetailChars: 500,
      userAgentChars: 200,
      auditDetailChars: 200,
      messagesDefault: 30,
      messagesMax: 200,
      auditDefault: 200,
      auditMax: 1000,
      sessionNameChars: 80,
      noteChars: 500,
      markedSessions: 500,
    },

    server: {
      headersTimeoutMs: 10 * SEC,
      requestTimeoutMs: 30 * SEC,
      keepAliveTimeoutMs: 5 * SEC,
      socketTimeoutMs: 60 * SEC,
      maxConnections: 100,
      maxHeaderSize: 16 * 1024,
      maxHeadersCount: 60,
    },

    operator: {
      staleMs: 10 * MIN, // no heartbeat/long-poll for this long => outbox refuses new items
      longPollMs: 25 * SEC,
      maxWaiters: 4,
    },

    outbox: { maxItems: 200, maxChat: 200, pickedTimeoutMs: 30 * MIN, waitingCheckMs: 15 * SEC },

    usage: {
      // LOCALAPPDATA-like folder holding each Claude app's data (Claude-AccountN, Claude-Data\claude_pzs8sxrjxfjjc):
      // plan-usage-history.json is read from it, never written. The hub never asks Claude for a figure. Tests point it at a temp folder.
      root: env.HUB_USAGE_ROOT || env.LOCALAPPDATA || null,
      staleMs: 6 * HOUR,
      cacheMs: MIN,
      fileBytes: 256 * 1024,
      maxWindows: 8,
      labelChars: 60,
      planChars: 40,
      // Per-account refresh cooldown, only against spamming the button.
      cooldownMs: SEC,
    },

    prompts: {
      awayMaxMs: 12 * HOUR, // Away switches itself off after this
      holdMs: 12 * HOUR, // a held prompt older than this is released to the screen
      longPollMs: 25 * SEC, // GET /hook/wait
      orphanMs: 90 * SEC, // not polled for this long: the session stopped waiting
      keepMs: MIN, // a finished prompt stays this long for the client's next poll
      maxPending: 30,
      maxPerSession: 10,
      bodyBytes: 300 * 1024, // POST /hook/ask
      viewChars: 12000,
      noteChars: 500,
      otherChars: 500,
      maxWaiters: 60,
      // May a device with the role `answer` answer prompts and question boxes too, while Away mode is on?
      // Away mode itself is still switched by a `control` device only. false: `control` devices only.
      answerDevices: true,
    },

    // The health line of the board and the "ready to leave" check (src/health.js). Only read.
    health: {
      codeDir: path.join(PROJECT_ROOT, 'src'), // a change here needs a restart
      settingsFile: path.join(os.homedir(), '.claude', 'settings.json'), // only: is the hook block there
      powercfg: null, // tests put a function here
      historiesMs: 10 * MIN,
    },

    // Code versions (src/backups.js): backups/versions/<id>/ inside the project. dir null = <root>/backups/versions.
    backups: {
      root: PROJECT_ROOT,
      dir: null,
      keep: 30, // newest versions kept; the oldest automatic ones go first
      maxFiles: 5000,
      maxBytes: 100 * 1024 * 1024,
      maxFileBytes: 20 * 1024 * 1024,
      labelChars: 80,
      cooldownMs: 5 * SEC, // between two "Back up now" from the page
      changedCacheMs: 5 * SEC, // how long GET /api/backups reuses its "changed since the newest version" check
      stopWaitMs: 10 * SEC, // `npm stop` waits this long for a save under way, then cancels it
      stopRevertMs: 120 * SEC, // `npm stop` waits this long for a hub that is writing code files (a revert); it never ends it meanwhile
      // one automatic version at `npm start` when the code differs from the newest; only for the real data folder
      // (a hub on a temp HUB_DATA_DIR is a test run) and never with HUB_AUTO_BACKUP=0
      autoAtStart: !env.HUB_DATA_DIR && env.HUB_AUTO_BACKUP !== '0',
    },

    // so long after the start the ended sessions are read once, so that the first look at them is quick. null: on for the real
    // data folder only; 0: not
    endedFirstMs: null,

    // Token count (src/tokens.js, docs/token-count.md). `enabled` null: on for the real data folder only, off with HUB_TOKENS=0.
    // A hub on any other data folder is a test or a spare one: it counts only what a `claudeDir` of its own points at.
    tokens: {
      enabled: null,
      claudeDir: null, // null = ~/.claude, for the real hub only
      appRoot: env.LOCALAPPDATA || null, // where the Claude apps keep their session records
      firstMs: 10 * SEC, // after the start
      liveMs: MIN, // the running sessions' histories
      liveFreshMs: 2 * MIN, // a list of running sessions older than this is not used
      fullMs: 30 * MIN, // every history whose size changed
      retryMs: 5 * MIN, // after a run that failed
      readWaitMs: 4 * SEC, // a page waits this long for the figures of a new day
      commitMs: 2 * SEC, // work kept in one transaction
      sumMs: 10 * SEC, // new figures for the page during the first count
      sliceMs: 100, // work between two rests
      rest: 1, // a rest is this many times as long as the work before it
    },

    // Search inside messages (src/search.js), and the look at the processes (src/process-report.js).
    search: {
      claudeDir: null, // null = ~/.claude, for the real hub only
      keepMs: MIN, // a finished search answers the same question this long
      sliceMs: 100, // work between two rests
      rest: 1,
    },
    processes: { keepMs: 10 * SEC },

    questions: {
      off: false,
      dir: null,
      fileBytes: 6_000_000, // the link stops writing at 5 MB
      pictureBytes: 20 * 1024 * 1024,
      answerChars: 1500, // more than that the link does not show to the session
    },
    orders: { off: false, dir: null, queue: null, fileBytes: 6_000_000 },

    files: {
      secret: 'secret.key',
      operator: 'operator.key',
      devices: 'devices.json',
      audit: 'audit.log',
      pid: 'hub.pid',
      usage: 'usage.json', // the newest live usage reading per account, kept across restarts
      marks: 'marks.json',
      stuck: 'stuck.json', // minutes without a line until a session counts as stuck, per folder
      usageHistory: 'usage-history.json', // a bounded history of live usage figures, for the time-to-100 % estimate
      tokens: 'tokens.db', // the token count: numbers and names, no message text
    },
  };

  const cfg = deepMerge(base, overrides);
  cfg.dataDir = path.resolve(cfg.dataDir);
  cfg.backups.root = path.resolve(cfg.backups.root);
  cfg.backups.dir = path.resolve(cfg.backups.dir || path.join(cfg.backups.root, 'backups', 'versions'));
  const own = cfg.dataDir === path.join(PROJECT_ROOT, 'data');
  cfg.endedFirstMs ??= own ? 15 * SEC : 0;
  const T = cfg.tokens;
  T.enabled = own ? T.enabled ?? env.HUB_TOKENS !== '0' : Boolean(T.enabled && T.claudeDir);
  T.claudeDir = T.claudeDir ? path.resolve(T.claudeDir) : own ? path.join(os.homedir(), '.claude') : null;
  const S = cfg.search;
  S.claudeDir = S.claudeDir ? path.resolve(S.claudeDir) : own ? path.join(os.homedir(), '.claude') : null;
  const link = path.join(PROJECT_ROOT, '..', 'overarch', 'data', 'link');
  const Q = cfg.questions, O = cfg.orders;
  const place = (off, dir, real) => (off ? null : dir ? path.resolve(dir) : own ? real : null);
  Q.dir = place(Q.off, Q.dir, path.join(link, 'questions'));
  O.dir = place(O.off, O.dir, path.join(link, 'orders'));
  O.queue = place(O.off, O.queue, path.join(link, 'queue.json'));
  return cfg;
}

function deepMerge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object') out[k] = deepMerge(a[k], v);
    else out[k] = v;
  }
  return out;
}

export function dataPath(config, name) {
  return path.join(config.dataDir, config.files[name]);
}

export default loadConfig;
