// The hub HTTP server: request guard, auth, JSON API, operator endpoints, static files.
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { dataPath } from '../config.js';
import { ensureDataDir, loadOrCreateKey, writeNewKey } from '../auth/secretstore.js';
import { TotpVerifier } from '../auth/totp.js';
import { DeviceStore, DEVICE_ID_RE, ROLES, roleOf, roleAllows, isLockMinutes, isLoopback, DESKTOP_NAME } from '../auth/devices.js';
import { LoginThrottle } from '../auth/ratelimit.js';
import { AuditLog } from '../auth/audit.js';
import { Outbox, RESULT_STATUSES } from '../outbox.js';
import { createWaiting, MAX_AHEAD_MS } from '../waiting.js';
import { FILE_ID_RE } from '../sessions/work.js';
import { applySecurityHeaders, rawErrorResponse } from './headers.js';
import { readSessionToken, sessionCookie, clearCookie, csrfToken, csrfOk, secretEqual } from './cookies.js';
import { buildStaticMap, readStatic } from './static.js';
import { Router } from './router.js';
import { redact } from '../sessions/redact.js';
import { CURSOR_RE, KEY_RE } from '../sessions/pages.js';
import { DOC_NAMES } from '../sessions/docs.js';
import { MarkStore, TAGS, MARK_FIELDS, isTime } from '../marks.js';
import { UsageStore, ACCOUNT_ORDER, ACCOUNT_ID_RE, accountLabel } from '../usage.js';
import { StuckStore, MIN_MINUTES, MAX_MINUTES, STANDARD_MINUTES } from '../stuck.js';
import { createHealth, createAwayCheck, fullest } from '../health.js';
import { PromptStore, PromptError, PROMPT_ID_RE, makeVisible } from '../prompts.js';
import { BackupStore, BackupError, VERSION_ID_RE, cleanVersionLabel } from '../backups.js';
import { backupJob } from '../backup-job.js';
import { versionDiff } from '../version-diff.js';
import { createUsageHistory } from '../usage-history.js';
import { createTokens } from '../tokens.js';
import { createSearch } from '../search.js';
import { createProcessReport } from '../process-report.js';
import { createProjectReport } from '../project-report.js';
import { createDayReport, dayBounds } from '../day-report.js';
import { createWasteReport } from '../waste-report.js';
import { dayOf } from '../tokens-store.js';
import { createQuestions, QuestionError, QUESTION_ID_RE, PICTURE_N_RE } from '../questions.js';
import { createOrders } from '../orders.js';
import { codeOf, warnOnce } from '../warn.js';

export const BIND_HOST = '127.0.0.1';
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
// Control characters, bidi overrides and zero-width characters are not allowed in names.
const UNSAFE_NAME_CHARS = /[\p{Cc}\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu;

export class HttpError extends Error {
  constructor(status, code, extra) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const bad = (code = 'bad_request') => new HttpError(400, code);

function sendJson(res, status, obj, headers = {}) {
  if (res.headersSent || res.destroyed) return;
  const body = obj === undefined ? '' : JSON.stringify(obj);
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  if (status === 204) {
    res.writeHead(204);
    res.end();
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function sendErr(res, status, code, extra = {}, headers = {}) {
  sendJson(res, status, { error: code, ...extra }, headers);
}

/** The version number of this code, for the sessions' side of the questions. */
function codeVersion() {
  return String(JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version);
}

function clip(s, n) {
  return typeof s === 'string' ? s.slice(0, n) : '';
}

function cleanName(value, max) {
  if (value === undefined || value === null) return 'Unnamed device';
  if (typeof value !== 'string') throw bad();
  const name = value.replace(UNSAFE_NAME_CHARS, '').replace(/\s+/g, ' ').trim();
  if ([...name].length > max) throw bad('name_too_long');
  return name || 'Unnamed device';
}

function cleanText(value, max) {
  if (typeof value !== 'string') throw bad();
  if (value.includes('\0')) throw bad();
  const text = value.trim();
  if (!text) throw bad('empty');
  if (text.length > max) throw bad('too_long');
  return text;
}

function markText(value, max, code, { lines = false } = {}) {
  if (value === null) return null;
  if (typeof value !== 'string' || value.includes('\0')) throw bad();
  const text = lines
    ? value.replace(/\r\n?/g, '\n').replace(UNSAFE_NAME_CHARS, (c) => (c === '\n' || c === '\t' ? c : '')).trim()
    : value.replace(/\s+/g, ' ').replace(UNSAFE_NAME_CHARS, '').trim();
  if ([...text].length > max) throw bad(code);
  return text || null;
}

/** The fields of a marks change: only those sent are returned. */
function markFields(body, L) {
  const out = {};
  for (const f of MARK_FIELDS) {
    const v = body[f];
    if (v === undefined) continue;
    if (f === 'pin') {
      if (typeof v !== 'boolean') throw bad();
      out.pin = v;
    } else if (f === 'name') out.name = markText(v, L.sessionNameChars, 'name_too_long');
    else if (f === 'note') out.note = markText(v, L.noteChars, 'too_long', { lines: true });
    else if (f === 'tag') {
      if (v !== null && !TAGS.has(v)) throw bad('bad_tag');
      out.tag = v;
    } else {
      if (v !== null && !isTime(v) && !(f === 'hide' && v === 'change')) throw bad('bad_time');
      out[f] = v;
    }
  }
  if (!Object.keys(out).length) throw bad();
  return out;
}

const ENDED_HOURS = 24;
const ENDED_MAX_HOURS = 168;
const ENDED_KEEP_MS = 60000;
const FAMILY_MAX = 30;
const PROJECT_NAME_CHARS = 300;
const WASTE_DAYS = 7;
const WASTE_MAX_DAYS = 30;

/** The coordinator above `id` (by the board's parentId) and everyone under it, or null when `id` is not live. */
function familyOf(list, id) {
  const byId = new Map(list.map((s) => [s.id, s]));
  let root = byId.get(id);
  if (!root) return null;
  const seen = new Set([root.id]);
  while (byId.has(root.parentId) && !seen.has(root.parentId)) {
    root = byId.get(root.parentId);
    seen.add(root.id);
  }
  const members = [root];
  const taken = new Set([root.id]);
  for (let i = 0; i < members.length && members.length < FAMILY_MAX; i++) {
    for (const s of list) {
      if (s.parentId !== members[i].id || taken.has(s.id) || members.length >= FAMILY_MAX) continue;
      taken.add(s.id);
      members.push(s);
    }
  }
  return members;
}

const AWAY_MIN_AHEAD_MS = 5 * 60000; // the shortest "away until"
const BATCH_MAX = 20; // sessions one reply can go to
const SEARCH_MIN_CHARS = 3;
const SEARCH_MAX_CHARS = 100;
const SEARCH_MAX_DAYS = 30;

/** `when` of a reply: exactly one of a time up to 7 days ahead, the session being idle, or another one being done. */
function cleanWhen(value, now) {
  if (value === undefined || value === null) return null;
  const keys = typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : [];
  if (keys.length === 1) {
    const v = value[keys[0]];
    if (keys[0] === 'at' && Number.isInteger(v) && v > now && v <= now + MAX_AHEAD_MS) return { at: v };
    if (keys[0] === 'idle' && v === true) return { idle: true };
    if (keys[0] === 'after' && typeof v === 'string' && SESSION_ID_RE.test(v)) return { after: v };
  }
  throw bad('bad_when');
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    const len = req.headers['content-length'];
    if (len !== undefined && (!/^\d+$/.test(len) || Number(len) > limit)) {
      reject(new HttpError(413, 'too_large'));
      return;
    }
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        done = true;
        reject(new HttpError(413, 'too_large'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.trim() === '') return resolve({});
      try {
        const v = JSON.parse(raw);
        if (!v || typeof v !== 'object' || Array.isArray(v)) return reject(bad('bad_json'));
        resolve(v);
      } catch {
        reject(bad('bad_json'));
      }
    });
    req.on('error', () => {
      if (!done) { done = true; reject(bad()); }
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

function deriveCsrfKey(secret) {
  return crypto.createHmac('sha256', secret).update('hub-csrf-v1').digest();
}

/**
 * createServer({ sessions: { scanSessions, readMessages }, config }) → http.Server (not listening).
 * `server.hub` exposes internals for the CLI and tests.
 */
/** `now` is the clock for the outbox, usage readings and the Refresh cooldown (tests pass a fake one). */
export function createServer({ sessions, config, warn = (m) => console.warn(m), now = () => Date.now() }) {
  if (!config || config.host !== BIND_HOST) throw new Error(`refusing to start: bind address must be ${BIND_HOST}`);
  if (!sessions || typeof sessions.scanSessions !== 'function' || typeof sessions.readMessages !== 'function') {
    throw new Error('createServer needs a sessions provider with scanSessions and readMessages');
  }
  const L = config.limits;
  const tls = Boolean(config.tls);

  ensureDataDir(config.dataDir, { warn });
  const secretFile = dataPath(config, 'secret');
  let totpSecret = loadOrCreateKey(secretFile, config.totp.secretBytes);
  const operatorKeyBytes = loadOrCreateKey(dataPath(config, 'operator'), 32);
  const operatorKeyText = operatorKeyBytes.toString('base64url');
  let csrfKey = deriveCsrfKey(totpSecret);

  const audit = new AuditLog(dataPath(config, 'audit'), { maxDetailChars: L.auditDetailChars });
  const devices = new DeviceStore(dataPath(config, 'devices'), config.devices, { warn });
  const verifier = new TotpVerifier({
    secret: totpSecret,
    digits: config.totp.digits,
    stepSec: config.totp.stepSec,
    algorithm: config.totp.algorithm,
    lastUsedStep: devices.totpLastStep,
    onUse: (step) => devices.setTotpLastStep(step),
  });
  const throttle = new LoginThrottle(config.throttle);
  const marks = new MarkStore(dataPath(config, 'marks'), { max: L.markedSessions, now, warn });
  const stuck = new StuckStore(dataPath(config, 'stuck'), { now, warn });
  const outbox = new Outbox({
    maxItems: config.outbox.maxItems,
    maxChat: config.outbox.maxChat,
    staleMs: config.operator.staleMs,
    maxWaiters: config.operator.maxWaiters,
    pickedTimeoutMs: config.outbox.pickedTimeoutMs,
  }, { now });
  const staticMap = buildStaticMap(config.publicDir);
  const U = config.usage || {};
  const usage = new UsageStore({
    root: U.root ?? null, staleMs: U.staleMs, cacheMs: U.cacheMs, fileBytes: U.fileBytes,
    liveFile: config.files.usage ? dataPath(config, 'usage') : null,
    histFile: config.files.usageHistory ? dataPath(config, 'usageHistory') : null,
    limits: { labelChars: U.labelChars, planChars: U.planChars, maxWindows: U.maxWindows },
  }, { now, warn });
  const usageHistory = createUsageHistory({
    root: U.root ?? null, fileBytes: U.fileBytes, histFile: config.files.usageHistory ? dataPath(config, 'usageHistory') : null, now,
  });
  const startedAt = now(); // the outbox lives in memory: a page that sees another value knows the hub restarted
  // Hook route: held prompts and Away mode. Audit lines never carry the tool input.
  const P = config.prompts || {};
  const prompts = new PromptStore({
    awayMaxMs: P.awayMaxMs,
    holdMs: P.holdMs,
    orphanMs: P.orphanMs,
    keepMs: P.keepMs,
    maxPending: P.maxPending,
    maxPerSession: P.maxPerSession,
    viewChars: P.viewChars,
    noteChars: P.noteChars,
    otherChars: P.otherChars,
    maxWaiters: P.maxWaiters,
    cwdChars: L.cwdChars,
  }, { now, onEvent: (event, detail) => audit.append(event, { ...(detail && detail.by === 'auto' ? {} : promptActor), detail }) });
  const H = config.health;
  const health = config.ready.health && createHealth({ codeDir: H.codeDir, audit, usage, now });
  const awayCheck = createAwayCheck({ settingsFile: H.settingsFile, ...(H.powercfg ? { powercfg: H.powercfg } : {}), now });
  // Code versions (src/backups.js): the hub's own code, saved and put back from Settings or the CLI.
  const B = config.backups;
  const backups = new BackupStore(B, { now });
  let lastBackupAt = -Infinity;
  let changedCache = null; // { at, changed }
  let changedAsk = null; // the same check under way: { gen, promise }
  let codeGen = 0; // raised by every save and revert: an answer asked for before one says nothing about after it
  const codeMoved = () => { codeGen++; changedCache = null; };
  let shuttingDown = false;
  // Hashing the code tree takes 0.1-2 s: in a worker thread, so no page waits for it.
  const backupJobs = new Map(); // promise -> { op, cancel }
  const savingNow = () => [...backupJobs.values()].some((j) => j.op === 'create');
  function backupWork(op, args) {
    if (shuttingDown) return Promise.reject(new BackupError(503, 'stopping'));
    const cancel = new AbortController();
    const p = backupJob(B, op, args, { signal: cancel.signal }).catch((err) => {
      if (err instanceof BackupError || typeof err.code === 'string') throw err; // the save itself failed
      if (cancel.signal.aborted) throw new BackupError(503, op === 'create' ? 'stopped' : 'stopping');
      // the worker did not run: after a revert to older code its file may be gone. This thread has the code loaded.
      return op === 'create' ? backups.create(args) : op === 'diff' ? versionDiff(backups, args) : backups.changed();
    }).finally(() => backupJobs.delete(p));
    backupJobs.set(p, { op, cancel });
    return p;
  }
  // refused before anything was tried: not a failure worth a line in the security log
  const backupRefused = (err) => err instanceof BackupError && (err.code === 'busy' || err.code === 'stopping');
  // The token count (src/tokens.js): only a hub that listens counts, and only where the config turns it on.
  const tokens = createTokens({ ...config.tokens, file: dataPath(config, 'tokens') }, {
    live: () => (typeof sessions.liveFiles === 'function' ? sessions.liveFiles() : null), now, warn,
  });
  const search = createSearch(config.search, { now });
  const projectReport = createProjectReport({ sessions, tokens, now });
  const dayReport = createDayReport({ sessions, tokens, audit, now });
  const wasteReport = createWasteReport({ sessions, tokens, now });
  const processReport = typeof sessions.readProcessTable === 'function'
    ? createProcessReport({ fetchTable: () => sessions.readProcessTable(), keepMs: config.processes.keepMs, now }) : null;
  const questions = createQuestions({ ...config.questions, version: codeVersion() }, { now, warn, given: () => audit.detailsOf('question_answered') });
  const orders = createOrders(config.orders, { now, warn });
  let promptActor = {}; // { deviceId, ip } of the page request being handled (set around synchronous store calls)
  function asActor(ctx, fn) {
    promptActor = { deviceId: ctx.device?.id, ip: ctx.ip };
    try { return fn(); } finally { promptActor = {}; }
  }

  function lockHub() {
    const revoked = devices.revokeAll();
    totpSecret = writeNewKey(secretFile, config.totp.secretBytes);
    verifier.setSecret(totpSecret);
    devices.setTotpLastStep(-1);
    csrfKey = deriveCsrfKey(totpSecret);
    // A lock also ends Away mode: every held prompt goes back to the PC screen.
    if (prompts.setAwayOff('lock')) audit.append('away_off', { detail: { by: 'lock' } });
    dropUnsent('The hub was locked before this was sent.', 'lock');
    return revoked;
  }

  /** What was written but not handed to an operator yet dies with the sign-in it came from (all of it on a lock). */
  function dropUnsent(why, by, deviceId, keep) {
    for (const item of outbox.dropUnsent(why, deviceId, keep)) audit.append('outbox_cancelled', { detail: { itemId: item.id, type: item.type, by } });
    waiting.arm();
  }
  const signedOutDevice = (id) => dropUnsent('The device this was written on was signed out before it was sent.', 'device_revoked', id);
  /** A device with a smaller role now: what it could not write any more is not sent either. */
  function roleLowered(id, role) {
    if (role === 'view') signedOutDevice(id);
    else if (role === 'answer') dropUnsent('The device this was written on may only answer now.', 'device_role', id, 'reply');
  }

  /** Away mode needs someone who can answer: off once no active control device is left. */
  function awayNeedsControl() {
    if (devices.activeControlCount() > 0) return;
    if (prompts.setAwayOff('no_control_device')) audit.append('away_off', { detail: { by: 'no_control_device' } });
  }

  function requireOperator() {
    if (!outbox.attached()) throw new HttpError(503, 'no_operator');
  }

  function addItem(ctx, fields) {
    // signed out, given a smaller role or locked while this request was still being worked on
    const d = devices.get(ctx.device.id);
    if (!d || !roleAllows(d.role, fields.type === 'reply' ? 'answer' : 'control')) throw new HttpError(401, 'unauthenticated');
    if (lockedNow(d, ctx.ip)) throw new HttpError(423, 'screen_locked');
    const item = outbox.add({ ...fields, deviceId: ctx.device.id });
    if (!item) throw new HttpError(503, 'outbox_full');
    return item;
  }

  let loginChain = Promise.resolve();
  function serialLogin(fn) {
    const run = loginChain.then(fn);
    loginChain = run.catch(() => {});
    return run;
  }

  const DECIDES = config.prompts?.answerDevices === true ? 'answer' : 'control'; // the role a prompt answer needs
  const brief = (d) => ({ id: d.id, name: d.name, role: d.role, desktop: d.desktop, lockMinutes: d.lockMinutes, canDecide: roleAllows(d.role, DECIDES) });

  /** Is this device's screen locked? The first look after its minutes ran out writes that down. */
  function lockedNow(d, ip) {
    if (!devices.screenLocked(d)) return false;
    if (d.lockedAt === null && devices.get(d.id)) {
      devices.lockScreen(d);
      audit.append('screen_locked', { deviceId: d.id, ip, detail: { by: 'idle', minutes: d.lockMinutes } });
    }
    return true;
  }

  /** Step 5 of the guard, asked again once a request's body is there: it may have taken a while. */
  function refusal(route, params, device, ip) {
    const { auth, role, whileLocked } = route.opts;
    if (auth !== 'none' && (!device || !devices.get(device.id))) return [401, 'unauthenticated'];
    if (auth === 'device' && device.pending) return [401, 'unauthenticated'];
    if (device && !device.pending && !whileLocked && lockedNow(device, ip)) return [423, 'screen_locked'];
    if (auth !== 'device') return null;
    if (role === 'control_or_self' ? params.id === device.id || roleAllows(device.role, 'control') : roleAllows(device.role, role)) return null;
    return [403, 'forbidden'];
  }

  // ---------------------------------------------------------------- API routes
  // Every device route names the smallest role that may use it: view < answer < control (checked where the table ends).
  // `whileLocked`: also for a device whose screen is locked. `reads`: a POST that only reads.
  const api = new Router();
  const ID = { id: DEVICE_ID_RE };
  const SID = { id: SESSION_ID_RE };

  // X-Hub-Window: this hub knows the login field `window` (its cookie stays in memory). The desktop app types no code without it.
  const WINDOW_SAFE = { 'X-Hub-Window': '1' };
  api.add('GET', '/api/auth/state', { auth: 'none', whileLocked: true }, async (ctx) => {
    const d = ctx.device;
    if (!d) {
      const lock = throttle.check(ctx.ip);
      // expired: this window's own sign-in ran out by itself, so the desktop app may sign itself in again (never after a log-out)
      const ran = devices.ranOut(readSessionToken(ctx.req.headers.cookie)) ? { expired: true } : {};
      return [200, lock.locked ? { authenticated: false, lockedForSec: lock.retryAfterSec, ...ran } : { authenticated: false, ...ran }, WINDOW_SAFE];
    }
    if (d.pending) return [200, { authenticated: false, pending: true, csrfToken: csrfToken(csrfKey, d.id) }, WINDOW_SAFE];
    return [200, { authenticated: true, ...(lockedNow(d, ctx.ip) ? { locked: true } : {}), device: brief(d), csrfToken: csrfToken(csrfKey, d.id) }, WINDOW_SAFE];
  });

  api.add('POST', '/api/auth/login', { auth: 'none' }, async (ctx) => {
    const started = Date.now();
    const pad = () => sleep(started + config.loginMinMs - Date.now());
    try {
      const lock = throttle.check(ctx.ip);
      if (lock.locked) {
        await pad();
        return [429, { error: 'locked', retryAfterSec: lock.retryAfterSec }, { 'Retry-After': String(lock.retryAfterSec) }];
      }
      const body = await ctx.body();
      const name = cleanName(body.deviceName, L.deviceNameChars);
      for (const k of ['remember', 'window']) if (body[k] !== undefined && typeof body[k] !== 'boolean') throw bad();
      const remember = body.remember === true;
      // the hub's own window: its cookie stays in memory, so it signs in at every start and takes its device up again, also
      // after a sign-in by hand in it (whatever name the form sent: under another one it would be a second, lockable device)
      const inWindow = body.window === true;
      const own = inWindow && isLoopback(ctx.ip);
      // One attempt at a time: check → verify → record, with the lock checked again right before the code.
      const outcome = await serialLogin(() => {
        const lockNow = throttle.check(ctx.ip);
        if (lockNow.locked) return { locked: lockNow };
        if (verifier.clockBehind()) return { clockBehind: true }; // no code can be right now, so this is no failed try
        const ok = verifier.verify(typeof body.code === 'string' ? body.code : '', Date.now());
        if (!ok) {
          const lockouts = throttle.fail(ctx.ip);
          audit.append('login_fail', { ip: ctx.ip, detail: { reason: 'bad_code' } });
          for (const l of lockouts) audit.append('lockout', { ip: ctx.ip, detail: l });
          return { denied: true };
        }
        throttle.success(ctx.ip);
        const again = own ? devices.desktopDevice() : null;
        if (ctx.device && devices.get(ctx.device.id) && ctx.device.id !== (again && again.id)) {
          devices.revoke(ctx.device.id);
          audit.append('device_revoked', { deviceId: ctx.device.id, ip: ctx.ip, detail: { reason: 'replaced_by_new_sign_in' } });
        }
        if (again) return devices.renew(again.id, { ip: ctx.ip, userAgent: ctx.userAgent, remember });
        return devices.create({ name: own ? DESKTOP_NAME : name, ip: ctx.ip, userAgent: ctx.userAgent, remember, loopback: isLoopback(ctx.ip), desktop: own });
      });
      if (outcome.locked) {
        await pad();
        return [429, { error: 'locked', retryAfterSec: outcome.locked.retryAfterSec }, { 'Retry-After': String(outcome.locked.retryAfterSec) }];
      }
      if (outcome.clockBehind) {
        await pad();
        return [409, { error: 'clock_behind' }];
      }
      if (outcome.denied) {
        await pad();
        return [401, { error: 'denied' }];
      }
      const { device, token, dropped, replaced } = outcome;
      if (dropped) audit.append('device_revoked', { deviceId: device.id, ip: ctx.ip, detail: { target: dropped.id, name: dropped.name, reason: 'too_many_devices' } });
      // logged before the answer is held back (pad): a stop in between saved the device but lost its line
      if (device.pending) audit.append('device_pending', { deviceId: device.id, ip: ctx.ip, detail: { name: device.name } });
      else audit.append('login_ok', { deviceId: device.id, ip: ctx.ip, detail: { name: device.name, role: device.role, remember, ...(replaced ? { renewed: true, replaced } : {}) } });
      awayNeedsControl(); // a sign-in may have replaced the last control device
      // the cookie outlives the device by a day: a browser that dropped it at the same moment could not be told
      // `expired: true`. How long a device is accepted is decided by devices.js alone, never by the cookie
      const cookie = sessionCookie(token, { remember: remember && !inWindow, maxAgeSec: config.devices.absoluteMs / 1000 + 86400, tls });
      await pad();
      if (device.pending) return [202, { pending: true }, { 'Set-Cookie': cookie }];
      return [200, { device: brief(device), csrfToken: csrfToken(csrfKey, device.id) }, { 'Set-Cookie': cookie }];
    } catch (err) {
      await pad();
      throw err;
    }
  });

  api.add('POST', '/api/auth/logout', { auth: 'any', whileLocked: true }, async (ctx) => {
    devices.revoke(ctx.device.id);
    audit.append('device_revoked', { deviceId: ctx.device.id, ip: ctx.ip, detail: { reason: 'logout' } });
    awayNeedsControl();
    return [204, undefined, { 'Set-Cookie': clearCookie({ tls }) }];
  });

  api.add('GET', '/api/devices', { auth: 'device', role: 'view' }, async (ctx) => [200, { devices: devices.list(ctx.device.id) }]);

  api.add('POST', '/api/devices/revoke-others', { auth: 'device', role: 'control' }, async (ctx) => {
    const others = devices.list(ctx.device.id).map((d) => d.id).filter((id) => id !== ctx.device.id);
    const revoked = devices.revokeOthers(ctx.device.id);
    others.forEach(signedOutDevice);
    audit.append('revoke_others', { deviceId: ctx.device.id, ip: ctx.ip, detail: { revoked } });
    awayNeedsControl();
    return [200, { revoked }];
  });

  api.add('POST', '/api/devices/:id', { auth: 'device', role: 'control', params: ID }, async (ctx) => {
    const body = await ctx.body();
    const target = devices.get(ctx.params.id);
    if (!target) throw new HttpError(404, 'not_found');
    if (body.name === undefined && body.role === undefined && body.lockMinutes === undefined) throw bad();
    // all of it is checked before any of it is changed
    const name = body.name !== undefined ? cleanName(body.name, L.deviceNameChars) : undefined;
    const role = body.role !== undefined ? roleOf(body.role) : undefined; // an unknown one is view only
    const minutes = body.lockMinutes;
    if (minutes !== undefined) {
      if (target.desktop) throw bad('not_for_desktop');
      if (minutes !== null && !isLockMinutes(minutes)) throw bad('bad_minutes');
      // off or longer would open a screen that locked itself
      const looser = target.lockMinutes !== null && (minutes === null || minutes > target.lockMinutes);
      if (looser && lockedNow(target, ctx.ip)) throw new HttpError(409, 'device_locked');
    }
    if (role !== undefined && role !== 'control' && target.role === 'control' && !target.pending && devices.activeControlCount() <= 1) {
      throw bad('last_control');
    }
    if (name !== undefined && name !== target.name) {
      devices.rename(target.id, name);
      audit.append('device_renamed', { deviceId: ctx.device.id, ip: ctx.ip, detail: { target: target.id, name } });
    }
    if (role !== undefined && role !== target.role) {
      devices.setRole(target.id, role);
      roleLowered(target.id, role);
      audit.append('device_role', { deviceId: ctx.device.id, ip: ctx.ip, detail: { target: target.id, role } });
      awayNeedsControl();
    }
    if (minutes !== undefined && minutes !== target.lockMinutes) {
      devices.setLockMinutes(target, minutes, target.id === ctx.device.id);
      audit.append('screen_lock_set', { deviceId: ctx.device.id, ip: ctx.ip, detail: { target: target.id, minutes } });
    }
    return [200, devices.publicView(target, ctx.device.id)];
  });

  api.add('POST', '/api/devices/:id/revoke', { auth: 'device', role: 'control_or_self', params: ID }, async (ctx) => {
    const target = devices.get(ctx.params.id);
    if (!target) throw new HttpError(404, 'not_found');
    devices.revoke(target.id);
    signedOutDevice(target.id);
    const self = target.id === ctx.device.id;
    audit.append('device_revoked', { deviceId: ctx.device.id, ip: ctx.ip, detail: { target: target.id, name: target.name } });
    awayNeedsControl();
    return [204, undefined, self ? { 'Set-Cookie': clearCookie({ tls }) } : {}];
  });

  api.add('POST', '/api/devices/:id/approve', { auth: 'device', role: 'control', params: ID }, async (ctx) => {
    const d = devices.approve(ctx.params.id);
    if (!d) throw new HttpError(404, 'not_found');
    audit.append('device_approved', { deviceId: ctx.device.id, ip: ctx.ip, detail: { target: d.id, name: d.name } });
    return [204];
  });

  api.add('POST', '/api/lock', { auth: 'device', role: 'control' }, async (ctx) => {
    const revoked = lockHub();
    audit.append('lock', { deviceId: ctx.device.id, ip: ctx.ip, detail: { revoked, by: 'page' } });
    return [204, undefined, { 'Set-Cookie': clearCookie({ tls }) }];
  });

  api.add('POST', '/api/screen/active', { auth: 'device', role: 'view' }, async (ctx) => {
    devices.active(ctx.device);
    return [204];
  });

  api.add('POST', '/api/screen/lock', { auth: 'device', role: 'view' }, async (ctx) => {
    if (ctx.device.desktop) throw bad('not_for_desktop');
    devices.lockScreen(ctx.device);
    audit.append('screen_locked', { deviceId: ctx.device.id, ip: ctx.ip, detail: { by: 'device' } });
    return [204];
  });

  /** Opened by a sign-in code: same throttle, verifier, replay rule and answer time as sign-in. */
  api.add('POST', '/api/screen/unlock', { auth: 'device', role: 'view', whileLocked: true }, async (ctx) => {
    const started = Date.now();
    const d = ctx.device;
    const body = await ctx.body();
    const outcome = await serialLogin(() => {
      if (!devices.get(d.id)) return [401, { error: 'unauthenticated' }]; // signed out meanwhile
      if (!lockedNow(d, ctx.ip)) return [200, { locked: false }]; // opened in another tab: no code is used up
      const lock = throttle.check(ctx.ip);
      if (lock.locked) return [429, { error: 'locked', retryAfterSec: lock.retryAfterSec }, { 'Retry-After': String(lock.retryAfterSec) }];
      if (verifier.clockBehind()) return [409, { error: 'clock_behind' }]; // no code can be right now, so this is no failed try
      if (!verifier.verify(typeof body.code === 'string' ? body.code : '', Date.now())) {
        const lockouts = throttle.fail(ctx.ip);
        audit.append('screen_unlock_fail', { deviceId: d.id, ip: ctx.ip, detail: { reason: 'bad_code' } });
        for (const l of lockouts) audit.append('lockout', { ip: ctx.ip, detail: l });
        return [401, { error: 'denied' }];
      }
      throttle.success(ctx.ip);
      devices.unlockScreen(d);
      audit.append('screen_unlocked', { deviceId: d.id, ip: ctx.ip });
      return [200, { locked: false }];
    });
    await sleep(started + config.loginMinMs - Date.now());
    return outcome;
  });

  async function scan() {
    const snap = await sessions.scanSessions({ stuckMs: (cwd) => stuck.msFor(cwd), work: config.ready.work });
    const list = Array.isArray(snap?.sessions) ? snap.sessions.filter((s) => s && typeof s === 'object') : [];
    const since = snap?.listTrouble ? Number(snap.listTrouble.since) || 0 : null; // reading the running sessions fails; 0: never worked
    return { generatedAt: Number(snap?.generatedAt) || Date.now(), sessions: list, listOldSince: since };
  }

  /** The operator's own session as the scan shows it, or null. All from memory. */
  function operatorHealth(snap) {
    if (!outbox.attached() || typeof sessions.operatorSession !== 'function') return null;
    const id = sessions.operatorSession();
    const s = id ? snap.sessions.find((x) => x.id === id) : null;
    if (!s) return null;
    const num = (v) => (Number.isFinite(v) ? v : null);
    return { sessionId: s.id, contextTokens: num(s.contextTokens), contextLimit: num(s.contextLimit), account: typeof s.account === 'string' ? s.account : null };
  }

  api.add('GET', '/api/sessions', { auth: 'device', role: 'view' }, async (ctx) => {
    const snap = await scan();
    const held = prompts.countsBySession();
    const counts = { live: snap.sessions.length, needsYou: 0, working: 0, idle: 0, stuck: 0, nearFull: 0, prompts: 0 };
    for (const n of held.values()) counts.prompts += n;
    const key = { needs_you: 'needsYou', working: 'working', idle: 'idle', stuck: 'stuck', near_full: 'idle' };
    const groups = new Map();
    for (const orig of snap.sessions) {
      const n = typeof orig.id === 'string' ? held.get(orig.id) || 0 : 0;
      const s = { ...orig, marks: marks.get(orig.id), ...(n ? { flag: 'needs_you', flagReason: 'held prompt', need: 'prompt', prompts: n } : {}) };
      if (key[s.flag]) counts[key[s.flag]]++;
      if (s.flag === 'near_full') counts.nearFull++;
      const id = typeof s.account === 'string' ? s.account : 'unknown';
      if (!groups.has(id)) groups.set(id, { id, label: typeof s.accountLabel === 'string' ? s.accountLabel : id, sessions: [] });
      groups.get(id).sessions.push(s);
    }
    const rank = (id) => (ACCOUNT_ORDER.includes(id) ? ACCOUNT_ORDER.indexOf(id) : 100);
    const accounts = [...groups.values()].sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
    return [200, { generatedAt: snap.generatedAt, counts, accounts, operator: outbox.operatorState(), away: prompts.away(),
      health: health ? health.get({ known: knownAccounts(snap), operator: operatorHealth(snap), signinAllowed: ctx.device.role === 'control' }) : null,
      ...(snap.listOldSince === null ? {} : { listOldSince: snap.listOldSince }) }];
  });

  // ------------------------------------------------------- hook route (pages)
  api.add('GET', '/api/prompts', { auth: 'device', role: 'view' }, async () => {
    const list = prompts.list();
    const away = prompts.away();
    if (!list.length) return [200, { away, prompts: [] }];
    let byId = new Map();
    try { byId = new Map((await scan()).sessions.filter((s) => typeof s.id === 'string').map((s) => [s.id, s])); } catch (err) { warnOnce('prompts are shown without their session titles', err, { say: warn }); }
    const str = (v) => (typeof v === 'string' ? v : null);
    const out = list.map((p) => {
      const s = byId.get(p.sessionId);
      const title = str(s?.title);
      return { ...p, sessionTitle: title === null ? null : makeVisible(title), account: str(s?.account), accountLabel: str(s?.accountLabel) };
    });
    return [200, { away, prompts: out }];
  });

  /** What was held since the hub started, and how each ended. In memory only. */
  api.add('GET', '/api/prompts/history', { auth: 'device', role: 'view' }, async () => {
    prompts.list(); // what ran out on its own is noted first
    const items = prompts.history.list();
    let byId = new Map();
    if (items.length) {
      try { byId = new Map((await scan()).sessions.map((s) => [s.id, s.title])); } catch (err) { warnOnce('past prompts are shown without their session titles', err, { say: warn }); }
    }
    const title = (id) => {
      const t = byId.get(id) ?? sessions.knownTitle?.(id);
      return typeof t === 'string' ? makeVisible(redact(t)) : null;
    };
    return [200, { since: startedAt, items: items.map((i) => ({ ...i, title: title(i.sessionId) })) }];
  });

  api.add('POST', '/api/away', { auth: 'device', role: 'control' }, async (ctx) => {
    const body = await ctx.body();
    if (typeof body.on !== 'boolean') throw bad();
    if (!body.on) {
      if (asActor(ctx, () => prompts.setAwayOff('device'))) {
        audit.append('away_off', { deviceId: ctx.device.id, ip: ctx.ip, detail: { by: 'device' } });
      }
      return [200, { away: prompts.away() }];
    }
    // checked before the code, so a bad time does not use one up
    let until = null;
    if (body.until !== undefined && body.until !== null) {
      const t = now();
      if (!Number.isSafeInteger(body.until) || body.until < t + AWAY_MIN_AHEAD_MS || body.until > t + P.awayMaxMs) throw bad('bad_until');
      until = body.until;
    }
    // Arming needs a fresh sign-in code: same throttle, verifier, replay rule and answer time as sign-in.
    const started = Date.now();
    const pad = () => sleep(started + config.loginMinMs - Date.now());
    const lockedReply = async (l) => {
      await pad();
      return [429, { error: 'locked', retryAfterSec: l.retryAfterSec }, { 'Retry-After': String(l.retryAfterSec) }];
    };
    const lock = throttle.check(ctx.ip);
    if (lock.locked) return lockedReply(lock);
    const outcome = await serialLogin(() => {
      const lockNow = throttle.check(ctx.ip);
      if (lockNow.locked) return { locked: lockNow };
      ctx.recheck(); // signed out while waiting for its turn: the code is not used
      if (verifier.clockBehind()) return { clockBehind: true }; // no code can be right now, so this is no failed try
      const ok = verifier.verify(typeof body.code === 'string' ? body.code : '', Date.now());
      if (!ok) {
        const lockouts = throttle.fail(ctx.ip);
        audit.append('away_fail', { deviceId: ctx.device.id, ip: ctx.ip, detail: { reason: 'bad_code' } });
        for (const l of lockouts) audit.append('lockout', { ip: ctx.ip, detail: l });
        return { denied: true };
      }
      throttle.success(ctx.ip);
      return { away: prompts.setAwayOn(until) }; // no device is created or replaced
    });
    if (outcome.locked) return lockedReply(outcome.locked);
    if (outcome.away) audit.append('away_on', { deviceId: ctx.device.id, ip: ctx.ip, detail: { until: outcome.away.until } }); // before pad, as at sign-in
    await pad();
    if (outcome.clockBehind) return [409, { error: 'clock_behind' }];
    if (outcome.denied) return [401, { error: 'denied' }];
    return [200, { away: outcome.away }];
  });

  api.add('GET', '/api/away/check', { auth: 'device', role: 'control' }, async () => {
    let snap = null;
    try { snap = await scan(); } catch (err) { warnOnce('away check: the running sessions were not read', err, { say: warn }); }
    const readings = [];
    for (const a of knownAccounts(snap || { sessions: [] })) {
      try { readings.push({ label: a.label, usage: fullest(await usage.get(a.id, a.label)) }); } catch (err) { warnOnce(`away check: the usage of ${a.id} was not read`, err, { say: warn }); }
    }
    const open = snap && snap.listOldSince === null ? snap.sessions : null;
    return [200, await awayCheck({ operatorAttached: outbox.attached(), readings, sessions: open })];
  });

  api.add('GET', '/api/stuck', { auth: 'device', role: 'view' }, async () => [200, stuck.view()]);

  api.add('POST', '/api/stuck', { auth: 'device', role: 'control' }, async (ctx) => {
    const { folder, minutes } = await ctx.body();
    if (folder !== null && (typeof folder !== 'string' || folder.length > L.cwdChars || /[\p{Cc}]/u.test(folder) || !path.win32.isAbsolute(folder))) {
      throw bad('bad_folder');
    }
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < MIN_MINUTES || minutes > MAX_MINUTES)) throw bad('bad_minutes');
    let changed;
    try {
      changed = stuck.set(folder, folder === null && minutes === null ? STANDARD_MINUTES : minutes);
    } catch (err) {
      warn(`warning: stuck times could not be saved (${err.code || err.message})`);
      throw new HttpError(503, 'stuck_unavailable');
    }
    if (changed === 'full') throw new HttpError(503, 'too_many_folders');
    if (changed) audit.append('stuck_changed', { deviceId: ctx.device.id, ip: ctx.ip, detail: { folder: folder === null ? null : redact(folder), minutes } });
    return [200, stuck.view()];
  });

  // Sizes of all histories: kept for 10 min; polls never touch it.
  let histories = null; // { at, promise }
  api.add('GET', '/api/histories', { auth: 'device', role: 'view' }, async () => {
    if (typeof sessions.readHistories !== 'function') return [200, { at: now(), projects: [], largest: [] }];
    if (!histories || now() - histories.at >= H.historiesMs) {
      const mine = { at: now(), promise: Promise.resolve().then(() => sessions.readHistories()) };
      mine.promise.catch(() => { if (histories === mine) histories = null; });
      histories = mine;
    }
    return [200, await histories.promise];
  });

  api.add('POST', '/api/prompts/:id/decision', { auth: 'device', role: DECIDES, params: { id: PROMPT_ID_RE } }, async (ctx) => {
    const body = await ctx.body();
    try {
      asActor(ctx, () => prompts.decide(ctx.params.id, body));
    } catch (err) {
      if (err instanceof PromptError) throw new HttpError(err.status, err.code);
      throw err;
    }
    return [204];
  });

  // ------------------------------------------------------- code versions (control devices only)
  const VID = { id: VERSION_ID_RE };
  const backupErr = (err) => {
    if (err instanceof BackupError) return new HttpError(err.status, err.code, err.extra);
    return err;
  };
  /** Does the code differ from the newest version? null: unknown. One check at a time, asked again if the code moved meanwhile. */
  async function codeChanged() {
    for (;;) {
      if (changedCache && Date.now() - changedCache.at <= (B.changedCacheMs ?? 5000)) return changedCache.changed;
      if (!changedAsk || changedAsk.gen !== codeGen) {
        const ask = { gen: codeGen, at: Date.now() };
        ask.promise = backupWork('changed').catch((err) => { warnOnce('whether the code changed since the newest version could not be told', err, { say: warn }); return null; }).then((changed) => {
          if (changedAsk === ask) changedAsk = null;
          if (ask.gen === codeGen) changedCache = { at: ask.at, changed };
          return changed;
        });
        changedAsk = ask;
      }
      const { gen, promise } = changedAsk;
      const changed = await promise;
      if (gen === codeGen) return changed;
    }
  }
  async function backupsView() {
    const changed = await codeChanged();
    return { versions: backups.versions(), changed, keep: B.keep, unfinished: backups.unfinished() };
  }
  // what a create() returns: the version, plus `same` (nothing new saved) and `pruned` (ids removed to keep the newest)
  const splitMade = (r) => { const { same, pruned, ...version } = r; return { version, same: Boolean(same), pruned: pruned || [] }; };
  const madeDetail = (v, pruned, by) => ({ id: v.id, label: v.label, kind: v.kind, files: v.files, by, ...(v.skipped ? { skipped: v.skipped } : {}), ...(pruned.length ? { pruned } : {}) });
  const doneDetail = (to, r, by) => ({ to, safety: r.safety.id, written: r.written, removed: r.removed, needs: r.needs, by, ...(r.pruned && r.pruned.length ? { pruned: r.pruned } : {}) });
  const PLAN_LIST = 40;
  const capList = (a) => ({ paths: a.slice(0, PLAN_LIST), more: Math.max(0, a.length - PLAN_LIST) });
  // shared by "Back up now" on the page and the CLI's /op/backup
  function backupCooldown() {
    const t = Date.now();
    const left = lastBackupAt + B.cooldownMs - t;
    if (left > 0) {
      const sec = Math.ceil(left / 1000);
      return [429, { error: 'cooldown', retryAfterSec: sec }, { 'Retry-After': String(sec) }];
    }
    lastBackupAt = t;
    return null;
  }

  api.add('GET', '/api/backups', { auth: 'device', role: 'control' }, async () => [200, await backupsView()]);

  api.add('GET', '/api/backups/:id/plan', { auth: 'device', role: 'control', params: VID }, async (ctx) => {
    try {
      const p = backups.plan(ctx.params.id);
      const added = new Set(p.added);
      return [200, {
        id: ctx.params.id, write: p.write.length, remove: p.remove.length, needs: p.needs,
        changed: capList(p.write.filter((x) => !added.has(x))), added: capList(p.added), removed: capList(p.remove),
        tooLarge: p.tooLarge.slice(0, 5),
      }];
    } catch (err) { throw backupErr(err); }
  });

  api.add('GET', '/api/backups/:id/diff', { auth: 'device', role: 'control', params: VID }, async (ctx) => {
    const file = ctx.url.searchParams.get('path');
    const to = ctx.url.searchParams.get('to');
    if (!file) throw new HttpError(400, 'bad_path');
    if (to !== null && !VERSION_ID_RE.test(to)) throw new HttpError(400, 'bad_id');
    try {
      return [200, await backupWork('diff', { id: ctx.params.id, path: file, to })];
    } catch (err) { throw backupErr(err); }
  });

  api.add('POST', '/api/backups', { auth: 'device', role: 'control' }, async (ctx) => {
    const body = await ctx.body();
    const label = cleanVersionLabel(body.label, B.labelChars);
    if (label === null) throw bad(typeof body.label === 'string' ? 'label_too_long' : 'bad_request');
    const wait = backupCooldown();
    if (wait) return wait;
    let v;
    try {
      v = splitMade(await backupWork('create', { label, kind: 'manual', by: 'page' }));
    } catch (err) {
      if (!backupRefused(err)) {
        audit.append('backup_fail', { deviceId: ctx.device.id, ip: ctx.ip, detail: { reason: err instanceof BackupError ? err.code : 'error' } });
      }
      throw backupErr(err);
    } finally {
      codeMoved();
    }
    if (v.same) return [200, { version: v.version, same: true }]; // nothing new saved, nothing to log
    audit.append('backup_made', { deviceId: ctx.device.id, ip: ctx.ip, detail: madeDetail(v.version, v.pruned, 'page') });
    return [201, { version: v.version, ...(v.pruned.length ? { pruned: v.pruned } : {}) }];
  });

  // A revert overwrites the hub's own code: it needs a fresh sign-in code, as arming Away mode does. The version is
  // looked up first, so a missing or damaged one never uses up a code.
  api.add('POST', '/api/backups/:id/revert', { auth: 'device', role: 'control', params: VID }, async (ctx) => {
    const body = await ctx.body();
    const id = ctx.params.id;
    try { backups.load(id); } catch (err) {
      if (err instanceof BackupError && err.code === 'damaged') audit.append('revert_fail', { deviceId: ctx.device.id, ip: ctx.ip, detail: { to: id, reason: 'damaged' } });
      throw backupErr(err);
    }
    const started = Date.now();
    const pad = () => sleep(started + config.loginMinMs - Date.now());
    const lockedReply = async (l) => {
      await pad();
      return [429, { error: 'locked', retryAfterSec: l.retryAfterSec }, { 'Retry-After': String(l.retryAfterSec) }];
    };
    const lock = throttle.check(ctx.ip);
    if (lock.locked) return lockedReply(lock);
    const outcome = await serialLogin(() => {
      const lockNow = throttle.check(ctx.ip);
      if (lockNow.locked) return { locked: lockNow };
      if (savingNow()) return { busy: true }; // before the code is looked at: it works once, and the revert would be refused
      if (verifier.clockBehind()) return { clockBehind: true }; // no code can be right now, so this is no failed try
      const ok = verifier.verify(typeof body.code === 'string' ? body.code : '', Date.now());
      if (!ok) {
        const lockouts = throttle.fail(ctx.ip);
        audit.append('revert_fail', { deviceId: ctx.device.id, ip: ctx.ip, detail: { to: id, reason: 'bad_code' } });
        for (const l of lockouts) audit.append('lockout', { ip: ctx.ip, detail: l });
        return { denied: true };
      }
      throttle.success(ctx.ip);
      return { ok: true };
    });
    if (outcome.locked) return lockedReply(outcome.locked);
    await pad();
    if (outcome.busy) throw new HttpError(409, 'busy');
    if (outcome.clockBehind) return [409, { error: 'clock_behind' }];
    if (outcome.denied) return [401, { error: 'denied' }];
    if (shuttingDown) throw new HttpError(503, 'stopping'); // the log is closing: nothing may change unlogged
    ctx.recheck(); // the answer time above is long enough to be signed out in
    let r;
    try {
      r = backups.revert(id, { by: 'page' });
    } catch (err) {
      const code = err instanceof BackupError ? err.code : 'error';
      // after a valid code every failure is logged, a busy store included
      if (code !== 'not_found') audit.append('revert_fail', { deviceId: ctx.device.id, ip: ctx.ip, detail: { to: id, reason: code, ...(err.extra || {}) } });
      throw backupErr(err);
    } finally {
      codeMoved();
    }
    audit.append('revert_done', { deviceId: ctx.device.id, ip: ctx.ip, detail: doneDetail(id, r, 'page') });
    return [200, r];
  });

  /** What a history says; 503 `unreadable` when the disk does not give it. */
  async function readable(read) {
    try { return await read(); } catch (err) {
      if (!err?.syscall) throw err;
      warnOnce('the messages of a session were not read', err, { say: warn });
      throw new HttpError(503, 'unreadable');
    }
  }

  api.add('GET', '/api/sessions/:id/messages', { auth: 'device', role: 'view', params: SID }, async (ctx) => {
    const raw = ctx.url.searchParams.get('limit');
    let limit = L.messagesDefault;
    if (raw !== null) {
      if (!/^\d{1,4}$/.test(raw)) throw bad();
      limit = Math.min(Math.max(Number(raw), 1), L.messagesMax);
    }
    const before = ctx.url.searchParams.get('before');
    if (before !== null && !CURSOR_RE.test(before)) throw bad('bad_cursor');
    const page = await readable(async () => (typeof sessions.readMessagePage === 'function'
      ? sessions.readMessagePage(ctx.params.id, { limit, before })
      : { messages: await sessions.readMessages(ctx.params.id, { limit }) }));
    if (page?.badCursor) throw bad('bad_cursor');
    return [200, { messages: Array.isArray(page?.messages) ? page.messages : [], older: page?.older ?? null }];
  });

  api.add('GET', '/api/sessions/:id/message', { auth: 'device', role: 'view', params: SID }, async (ctx) => {
    const key = ctx.url.searchParams.get('key');
    if (key === null || !KEY_RE.test(key)) throw bad('bad_key');
    const message = typeof sessions.readMessage === 'function' ? await readable(() => sessions.readMessage(ctx.params.id, key)) : null;
    if (!message) throw new HttpError(404, 'unknown_message');
    return [200, { message }];
  });

  // The list of ended sessions is made once soon after the start, for the longest period: a first look then reads only the
  // histories that changed since (src/sessions/ended.js keeps the others).
  let endedTimer = null;
  function endedSoon() {
    if (!config.endedFirstMs || typeof sessions.listEnded !== 'function') return;
    endedTimer = setTimeout(async () => {
      try {
        await scan();
        if (!shuttingDown) await sessions.listEnded({ since: now() - ENDED_MAX_HOURS * 3600000, accounts: tokens.accounts() });
      } catch (err) { warn(`warning: the ended sessions were not read ahead (${err.code || err.message})`); }
    }, config.endedFirstMs);
    endedTimer.unref();
  }

  // Ended sessions: one listing at a time, kept 60 s, shared by everyone who asks for the same period.
  const ended = new Map(); // hours -> { at, promise }
  let listing = Promise.resolve();
  api.add('GET', '/api/ended', { auth: 'device', role: 'view' }, async (ctx) => {
    const raw = ctx.url.searchParams.get('hours');
    const hours = raw === null ? ENDED_HOURS : /^\d{1,3}$/.test(raw) ? Number(raw) : 0;
    if (hours < 1 || hours > ENDED_MAX_HOURS) throw bad('bad_hours');
    if (typeof sessions.listEnded !== 'function') return [200, { at: now(), sessions: [] }];
    await scan(); // so that the running ones are known and left out
    let hit = ended.get(hours);
    if (!hit || now() - hit.at >= ENDED_KEEP_MS) {
      const at = now();
      const promise = listing.then(async () => ({ at, sessions: await sessions.listEnded({ since: at - hours * 3600000, accounts: tokens.accounts() }) }));
      listing = promise.catch(() => {});
      hit = { at, promise };
      ended.set(hours, hit);
      promise.catch(() => { if (ended.get(hours) === hit) ended.delete(hours); });
      for (const [k, v] of ended) if (at - v.at >= ENDED_KEEP_MS) ended.delete(k);
    }
    const found = await hit.promise;
    // one that came back to life since the listing was made is not ended
    const live = typeof sessions.liveIds === 'function' ? sessions.liveIds() : new Set();
    return [200, { at: found.at, sessions: found.sessions.filter((s) => !live.has(s.id)) }];
  });

  // A POST only so that the words stay out of addresses: it changes nothing, so view devices may, and nothing is logged.
  api.add('POST', '/api/search', { auth: 'device', role: 'view', reads: true }, async (ctx) => {
    const body = await ctx.body();
    const q = typeof body.q === 'string' ? body.q.trim() : '';
    const chars = [...q].length;
    if (chars < SEARCH_MIN_CHARS || chars > SEARCH_MAX_CHARS || q.includes('\0')) throw bad('bad_q');
    if (!Number.isInteger(body.days) || body.days < 1 || body.days > SEARCH_MAX_DAYS) throw bad('bad_days');
    const live = new Set((await scan()).sessions.map((s) => String(s.id).toLowerCase()));
    const found = search.ask({ q, days: body.days }, ctx.device.id);
    if (!found) throw new HttpError(503, 'search_unavailable');
    return [200, { ...found, hits: found.hits.map((h) => ({ ...h, live: live.has(h.sessionId) })) }];
  });

  /** What the live sessions started. Looked at only when asked: the board never does. */
  api.add('GET', '/api/processes', { auth: 'device', role: 'view' }, async () => {
    const snap = await scan();
    if (!processReport) throw new HttpError(503, 'processes_unavailable');
    try { return [200, await processReport.get(snap.sessions)]; } catch { throw new HttpError(503, 'processes_unavailable'); }
  });

  api.add('GET', '/api/sessions/:id/story', { auth: 'device', role: 'view', params: SID }, async (ctx) => {
    await scan(); // who started whom is what the board says
    const story = typeof sessions.readStory === 'function' ? await sessions.readStory(ctx.params.id) : null;
    if (!story) throw new HttpError(404, 'unknown_session');
    return [200, story];
  });

  api.add('GET', '/api/family/:id/messages', { auth: 'device', role: 'view', params: SID }, async (ctx) => {
    const members = familyOf((await scan()).sessions, ctx.params.id);
    if (!members) throw new HttpError(404, 'unknown_session');
    const messages = typeof sessions.readFamily === 'function'
      ? await sessions.readFamily(members.map((s) => ({ id: s.id, title: s.title, parentId: s.parentId }))) : [];
    return [200, { members: members.map((s) => ({ id: s.id, title: s.title, accountLabel: s.accountLabel })), messages }];
  });

  api.add('GET', '/api/sessions/:id/doc', { auth: 'device', role: 'view', params: SID }, async (ctx) => {
    const name = ctx.url.searchParams.get('name');
    if (!DOC_NAMES.includes(name)) throw bad('bad_name');
    const doc = typeof sessions.readSessionDoc === 'function' ? await sessions.readSessionDoc(ctx.params.id, name) : undefined;
    if (doc === undefined) throw new HttpError(404, 'unknown_session');
    if (!doc) throw new HttpError(404, 'no_doc');
    return [200, doc];
  });

  api.add('POST', '/api/sessions/:id/marks', { auth: 'device', role: 'answer', params: SID }, async (ctx) => {
    const fields = markFields(await ctx.body(), L);
    const target = (await scan()).sessions.find((s) => s.id === ctx.params.id);
    if (!target) throw new HttpError(404, 'unknown_session');
    ctx.recheck();
    let r;
    try {
      r = marks.set(target.id, fields, { lastActivityAt: target.lastActivityAt });
    } catch (err) {
      warn(`warning: marks could not be saved (${err.code || err.message})`);
      throw new HttpError(503, 'marks_unavailable');
    }
    if (r.changed.length) audit.append('marks_changed', { deviceId: ctx.device.id, ip: ctx.ip, detail: { sessionId: target.id, fields: r.changed } });
    return [200, { marks: r.marks }];
  });

  api.add('GET', '/api/sessions/:id/detail', { auth: 'device', role: 'view', params: SID }, async (ctx) => {
    const snap = await scan();
    if (!snap.sessions.some((s) => s.id === ctx.params.id)) throw new HttpError(404, 'unknown_session');
    const detail = typeof sessions.readDetail === 'function' ? await sessions.readDetail(ctx.params.id) : null;
    return [200, { plan: detail?.plan ?? null, agents: detail?.agents ?? null, context: detail?.context ?? null, files: detail?.files ?? null }];
  });

  api.add('GET', '/api/sessions/:id/edits', { auth: 'device', role: 'view', params: SID }, async (ctx) => {
    const key = ctx.url.searchParams.get('key');
    if (key === null || !FILE_ID_RE.test(key)) throw bad('bad_key');
    if (!(await scan()).sessions.some((s) => s.id === ctx.params.id)) throw new HttpError(404, 'unknown_session');
    const found = typeof sessions.readEdits === 'function' ? await sessions.readEdits(ctx.params.id, key) : null;
    if (!found) throw new HttpError(404, 'unknown_file');
    return [200, found];
  });

  api.add('POST', '/api/sessions/new', { auth: 'device', role: 'control' }, async (ctx) => {
    const body = await ctx.body();
    if (typeof body.cwd !== 'string' || body.cwd.length > L.cwdChars || /[\p{Cc}]/u.test(body.cwd) || !path.win32.isAbsolute(body.cwd)) {
      throw bad('bad_cwd');
    }
    let model = null;
    if (body.model !== undefined && body.model !== null && body.model !== '') {
      if (typeof body.model !== 'string' || !new RegExp(`^[A-Za-z0-9._\\[\\]-]{1,${L.modelChars}}$`).test(body.model)) throw bad('bad_model');
      model = body.model;
    }
    const prompt = cleanText(body.prompt, L.textChars);
    requireOperator();
    const item = addItem(ctx, { type: 'new_session', targetId: null, targetTitle: 'New session', text: prompt, cwd: body.cwd, model });
    audit.append('new_session_queued', { deviceId: ctx.device.id, ip: ctx.ip, detail: { itemId: item.id, cwd: body.cwd, model, chars: prompt.length, preview: redact(prompt).slice(0, 120) } });
    return [202, { id: item.id }];
  });

  /** A reply as an outbox item, the same whether it goes now or waits. */
  function addReply(ctx, target, text, extra) {
    const title = typeof target.title === 'string' ? target.title : null;
    return addItem(ctx, {
      type: 'reply',
      targetId: target.id,
      targetTitle: title,
      text,
      target: {
        sessionId: target.id,
        account: typeof target.account === 'string' ? target.account : null,
        cwd: typeof target.cwd === 'string' ? target.cwd : null,
        untrustedTitle: title,
      },
      ...extra,
    });
  }
  const sizeOfHistory = async (id) => (typeof sessions.historySize === 'function' ? sessions.historySize(id) : 0);
  const replyDetail = (item, extra) => ({ itemId: item.id, targetId: item.targetId, chars: item.text.length, preview: redact(item.text).slice(0, 120), ...extra });

  async function sendReply(ctx, target, text) {
    // Taken before the item is queued, so the relayed message can only land after it.
    const offset = await sizeOfHistory(target.id);
    requireOperator();
    const item = addReply(ctx, target, text);
    item.cursor = { offset }; // server-side only: not in any view of the item
    audit.append('reply_queued', { deviceId: ctx.device.id, ip: ctx.ip, detail: replyDetail(item) });
    return item;
  }

  api.add('POST', '/api/sessions/:id/reply', { auth: 'device', role: 'answer', params: SID }, async (ctx) => {
    const body = await ctx.body();
    const text = cleanText(body.text, L.textChars);
    const when = cleanWhen(body.when, now());
    const snap = await scan();
    const target = snap.sessions.find((s) => s.id === ctx.params.id);
    if (!target) throw new HttpError(404, 'unknown_session');
    if (!when) return [202, { id: (await sendReply(ctx, target, text)).id }];
    if (when.after !== undefined) {
      if (when.after === target.id) throw bad('bad_when');
      if (!snap.sessions.some((s) => s.id === when.after)) throw new HttpError(404, 'unknown_after');
    }
    if (waiting.full()) throw new HttpError(503, 'too_many_waiting');
    const item = addReply(ctx, target, text, { when });
    waiting.arm();
    audit.append('reply_waiting', { deviceId: ctx.device.id, ip: ctx.ip, detail: replyDetail(item, { when }) });
    return [202, { id: item.id }];
  });

  /** One text to several sessions, each a reply of its own. */
  api.add('POST', '/api/replies', { auth: 'device', role: 'answer' }, async (ctx) => {
    const body = await ctx.body();
    const text = cleanText(body.text, L.textChars);
    const ids = body.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > BATCH_MAX || new Set(ids).size !== ids.length
      || !ids.every((id) => typeof id === 'string' && SESSION_ID_RE.test(id))) throw bad('bad_ids');
    const live = new Map((await scan()).sessions.map((s) => [s.id, s]));
    requireOperator();
    const results = [];
    for (const id of ids) {
      const target = live.get(id);
      if (!target) {
        results.push({ sessionId: id, error: 'unknown_session' });
        continue;
      }
      try {
        results.push({ sessionId: id, id: (await sendReply(ctx, target, text)).id });
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        results.push({ sessionId: id, error: err.code });
      }
    }
    return [202, { results }];
  });

  // Replies that wait (src/waiting.js). A scan that failed, or one answered from an old process list, says nothing.
  const waiting = createWaiting({
    outbox,
    now,
    intervalMs: config.outbox.waitingCheckMs,
    historySize: sizeOfHistory,
    async look() {
      const snap = await scan();
      if (snap.listOldSince !== null) return null;
      const held = prompts.countsBySession();
      return new Map(snap.sessions.map((s) => [s.id, held.get(s.id) ? { ...s, flag: 'needs_you' } : s]));
    },
    onQueued: (item) => audit.append('reply_due', { detail: replyDetail(item) }),
    onFailed: (item) => audit.append('reply_expired', { detail: { itemId: item.id, targetId: item.targetId } }),
  });

  // A reply is only "delivered" once the target session's own history shows it: the app can
  // hold a message after the operator has sent it. Checked when a page asks, so no timer.
  async function checkSent() {
    for (const item of outbox.unconfirmed()) {
      try {
        const query = { text: item.text, since: item.queuedAt ?? item.createdAt, cursor: item.cursor, used: outbox.usedLines };
        if (await sessions.findDelivered(item.targetId, query)) outbox.confirm(item);
      } catch (err) { warnOnce('whether a reply arrived could not be told: a history was not read', err, { say: warn }); } // it stays as it is
    }
  }
  let checking = null; // polls that arrive together share one check
  function confirmSent() {
    checking ||= checkSent().finally(() => { checking = null; });
    return checking;
  }

  api.add('GET', '/api/outbox', { auth: 'device', role: 'view' }, async () => {
    await confirmSent();
    return [200, { items: outbox.listItems(), startedAt }];
  });
  api.add('POST', '/api/outbox/:id/cancel', { auth: 'device', role: 'answer', params: SID }, async (ctx) => {
    // an answering device takes back replies only, not a new session or a question to the operator
    const known = outbox.items.find((i) => i.id === ctx.params.id);
    if (known && known.type !== 'reply' && !roleAllows(ctx.device.role, 'control')) throw new HttpError(403, 'forbidden');
    const item = outbox.cancel(ctx.params.id);
    if (!item) throw new HttpError(404, 'unknown_item');
    if (item === 'picked') throw new HttpError(409, 'already_picked');
    waiting.arm(); // the last waiting one taken back ends the timer
    audit.append('outbox_cancelled', { deviceId: ctx.device.id, ip: ctx.ip, detail: { itemId: item.id, type: item.type } });
    return [200, { id: item.id, type: item.type, targetId: item.targetId, text: item.text }];
  });
  api.add('GET', '/api/operator/chat', { auth: 'device', role: 'view' }, async () => [200, { messages: outbox.listChat() }]);

  api.add('POST', '/api/operator/ask', { auth: 'device', role: 'control' }, async (ctx) => {
    const body = await ctx.body();
    const text = cleanText(body.text, L.textChars);
    requireOperator();
    const item = addItem(ctx, { type: 'ask', targetId: null, targetTitle: 'Operator', text });
    item.chatLine = outbox.addChat('owner', text); // server-side only, for a cancel
    audit.append('ask_queued', { deviceId: ctx.device.id, ip: ctx.ip, detail: { itemId: item.id, chars: text.length, preview: redact(text).slice(0, 120) } });
    return [202, { id: item.id }];
  });

  // ------------------------------------------------------------- usage limits
  /** Every account the board knows, in board order: the five app accounts plus any other seen live. */
  function knownAccounts(snap) {
    const labels = new Map(ACCOUNT_ORDER.map((id) => [id, accountLabel(id)]));
    for (const s of snap.sessions) {
      if (typeof s.account !== 'string' || !ACCOUNT_ID_RE.test(s.account)) continue;
      if (!labels.has(s.account) || (typeof s.accountLabel === 'string' && s.accountLabel)) {
        labels.set(s.account, typeof s.accountLabel === 'string' && s.accountLabel ? s.accountLabel : accountLabel(s.account));
      }
    }
    const rank = (id) => (ACCOUNT_ORDER.includes(id) ? ACCOUNT_ORDER.indexOf(id) : 100);
    return [...labels.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0])).map(([id, label]) => ({ id, label }));
  }

  // Usage is only ever read from files on this PC: each account's Claude app record (plan-usage-history.json) and the readings already kept in data/usage.json.
  // Nothing here queues an outbox item, messages a session or wakes the operator (test/core/usage-noask.test.js).
  const usageMarks = new Map(); // account -> { at, coolAuditAt }: one Refresh a second per account, against spamming

  api.add('GET', '/api/usage', { auth: 'device', role: 'view' }, async () => {
    const snap = await scan();
    const accounts = [];
    for (const a of knownAccounts(snap)) accounts.push(await usage.get(a.id, a.label));
    return [200, { generatedAt: Date.now(), accounts }];
  });

  /** The figures over time, from the same files; nothing is asked of anyone. */
  api.add('GET', '/api/usage/history', { auth: 'device', role: 'view' }, async (ctx) => {
    const raw = ctx.url.searchParams.get('days');
    const days = raw === null ? 14 : /^\d{1,2}$/.test(raw) ? Number(raw) : 0;
    if (days < 1 || days > 60) throw new HttpError(400, 'bad_days');
    return [200, { accounts: await usageHistory.get(knownAccounts(await scan()), days) }];
  });

  /** Who used how much in the last hour: the running sessions only, from the token count. A count, never a share of a limit. */
  api.add('GET', '/api/tokens/burn', { auth: 'device', role: 'view' }, async () => {
    const snap = await scan(); // also tells the count which histories are running now
    const live = new Map(snap.sessions.filter((s) => typeof s.id === 'string').map((s) => [s.id.toLowerCase(), s]));
    const { at, since, rows } = await tokens.burn([...live.keys()]);
    const out = new Map();
    for (const r of rows) {
      const s = live.get(r.sid);
      if (!s) continue;
      const key = `${r.sid} ${r.model}`;
      let row = out.get(key);
      if (!row) {
        const str = (v) => (typeof v === 'string' ? v : '');
        out.set(key, row = {
          id: s.id, title: redact(str(s.title)), account: str(s.account) || null, accountLabel: str(s.accountLabel) || null, project: redact(str(s.project)),
          model: r.model, input: 0, output: 0, cacheWrite: 0, cacheRead: 0, replies: 0,
        });
      }
      for (const k of ['input', 'output', 'cacheWrite', 'cacheRead', 'replies']) row[k] += r[k];
    }
    return [200, { at, since, sessions: [...out.values()].sort((a, b) => b.output - a.output) }];
  });

  /** Tokens in the session histories on this PC, counted by the hub itself (docs/token-count.md). */
  api.add('GET', '/api/tokens', { auth: 'device', role: 'view' }, async () => [200, await tokens.get()]);

  /** One project, named as the board or /api/tokens names it. */
  api.add('GET', '/api/project', { auth: 'device', role: 'view' }, async (ctx) => {
    const name = ctx.url.searchParams.get('name');
    if (!name || name.length > PROJECT_NAME_CHARS || name.includes('\0')) throw bad('bad_name');
    const found = await projectReport.get(name, (await scan()).sessions);
    if (!found) throw new HttpError(404, 'unknown_project');
    if (found.choices) throw new HttpError(409, 'ambiguous_project', { names: found.choices });
    return [200, found];
  });

  api.add('GET', '/api/day', { auth: 'device', role: 'view' }, async (ctx) => {
    const date = ctx.url.searchParams.get('date') ?? dayOf(now());
    if (!dayBounds(date, now())) throw bad('bad_date');
    return [200, await dayReport.get(date, (await scan()).sessions)];
  });

  api.add('GET', '/api/waste', { auth: 'device', role: 'view' }, async (ctx) => {
    const raw = ctx.url.searchParams.get('days');
    const days = raw === null ? WASTE_DAYS : /^\d{1,2}$/.test(raw) ? Number(raw) : 0;
    if (days < 1 || days > WASTE_MAX_DAYS) throw bad('bad_days');
    return [200, await wasteReport.get(days)];
  });

  /** Refresh: read that account's files again now, past the cache. It asks nobody. */
  api.add('POST', '/api/usage/refresh', { auth: 'device', role: 'control' }, async (ctx) => {
    const body = await ctx.body();
    const snap = await scan();
    ctx.recheck();
    const acc = typeof body.account === 'string' ? knownAccounts(snap).find((a) => a.id === body.account) : null;
    if (!acc) throw bad('unknown_account');
    const m = usageMarks.get(acc.id) || {};
    usageMarks.set(acc.id, m);
    const t = now();
    const cool = (m.at ?? -Infinity) + (U.cooldownMs ?? 1000) - t;
    if (cool > 0) {
      const retryAfterSec = Math.ceil(cool / 1000);
      if (!(t - (m.coolAuditAt ?? -Infinity) < 60000)) { // at most one audit line a minute per account
        m.coolAuditAt = t;
        audit.append('usage_refresh_cooldown', { deviceId: ctx.device.id, ip: ctx.ip, detail: { account: acc.id, retryAfterSec } });
      }
      return [429, { error: 'cooldown', retryAfterSec }, { 'Retry-After': String(retryAfterSec) }];
    }
    m.at = t;
    usage.fresh(acc.id);
    const reading = await usage.get(acc.id, acc.label);
    ctx.recheck();
    return [200, { reading }];
  });

  api.add('GET', '/api/audit', { auth: 'device', role: 'control' }, async (ctx) => {
    const raw = ctx.url.searchParams.get('limit');
    let limit = L.auditDefault;
    if (raw !== null) {
      if (!/^\d{1,5}$/.test(raw)) throw bad();
      limit = Math.min(Math.max(Number(raw), 1), L.auditMax);
    }
    return [200, audit.read(limit)];
  });

  for (const { method, parts, opts } of api.routes) {
    const decided = opts.auth === 'device' ? ROLES.has(opts.role) || opts.role === 'control_or_self' : opts.auth === 'any' || opts.auth === 'none';
    if (!decided) throw new Error(`no role decided for ${method} /${parts.join('/')}`);
  }

  // ----------------------------------------------------------- operator routes
  const op = new Router();
  // ------------------------------------------------------- questions, orders and the queue (files of Overarch's link)
  // An answer is written here and nowhere else: a signed-in device that may answer, the page's own CSRF token, a screen that
  // is not locked. The operator (/op/) and the hooks (/hook/) have no way to it. It is no permission prompt and passes nothing on.
  const refused = (err) => { throw err instanceof QuestionError ? new HttpError(err.status, err.code) : err; };
  api.add('GET', '/api/questions', { auth: 'device', role: 'view' }, async () => [200, questions.view()]);

  api.add('POST', '/api/questions/:id/answer', { auth: 'device', role: 'answer', params: { id: QUESTION_ID_RE } }, async (ctx) => {
    const body = await ctx.body();
    const choice = body.choice ?? null;
    const text = body.text === undefined || body.text === null || body.text === '' ? '' : cleanText(body.text, config.questions.answerChars);
    let r;
    try { r = questions.answer(ctx.params.id, { choice, text }); } catch (err) { refused(err); }
    // the answer is on the disk and counts from here on, also when its log entry can't be written: then the page says so
    let logged = false;
    try {
      logged = audit.append('question_answered', { deviceId: ctx.device.id, ip: ctx.ip, detail: { questionId: ctx.params.id, choice: r.choice, chars: r.chars } }) !== null;
      if (!logged) warn('warning: an answer to a question was saved but is not in the security log (the log is closed)');
    } catch (err) { warn(`warning: an answer to a question was saved but is not in the security log (${err.code || err.message})`); }
    return [200, { ok: true, logged }];
  });

  api.add('GET', '/api/questions/:id/pictures/:n', { auth: 'device', role: 'view', params: { id: QUESTION_ID_RE, n: PICTURE_N_RE } }, async (ctx) => {
    const pic = await questions.picture(ctx.params.id, Number(ctx.params.n)).catch(refused);
    if (!pic) throw new HttpError(404, 'no_picture');
    try {
      ctx.recheck();
      const { res } = ctx;
      if (res.destroyed) return null;
      res.writeHead(200, { 'Content-Type': pic.type, 'Content-Length': pic.size, 'Content-Disposition': 'inline' });
      // in pieces: a picture never stands in the memory whole
      await pipeline(pic.fh.createReadStream({ start: 0, end: pic.size - 1, autoClose: false }), res).catch((err) => {
        res.destroy();
        if (err.code !== 'ERR_STREAM_PREMATURE_CLOSE') warn(`warning: a picture was not sent whole (${err.code || err.message})`); // that code: the page went away
      });
      return null;
    } finally { await pic.fh.close(); }
  });

  api.add('GET', '/api/orders', { auth: 'device', role: 'view' }, async () => [200, await orders.view()]);

  op.add('GET', '/op/next', {}, async (ctx) => {
    const wait = outbox.next(config.operator.longPollMs);
    if (!wait) throw new HttpError(429, 'too_many_waiters');
    const onClose = () => wait.cancel();
    ctx.res.on('close', onClose);
    const item = await wait.promise;
    ctx.res.off('close', onClose);
    if (ctx.res.destroyed || ctx.res.writableEnded) {
      if (item && item.status === 'picked') item.status = 'queued'; // the operator never got it
      return null;
    }
    return item ? [200, outbox.opView(item)] : [204];
  });

  op.add('POST', '/op/heartbeat', {}, async () => [204]);

  op.add('POST', '/op/result', {}, async (ctx) => {
    const body = await ctx.body();
    if (typeof body.id !== 'string' || body.id.length > 64) throw bad();
    if (!RESULT_STATUSES.has(body.status)) throw bad('bad_status');
    if (body.detail !== undefined && typeof body.detail !== 'string') throw bad();
    let detail = redact(clip(body.detail ?? '', L.resultDetailChars));
    let status = body.status;
    const known = outbox.items.find((i) => i.id === body.id);
    if (status === 'delivered' && known?.type === 'reply' && typeof sessions.findDelivered === 'function') {
      status = 'sent';
      detail = detail || 'Handed to the session, but not seen in its history yet: it may be busy, or holding it.';
    }
    const item = outbox.result(body.id, status, detail);
    if (!item) throw new HttpError(404, 'not_found');
    audit.append('op_result', { ip: ctx.ip, detail: { itemId: item.id, type: item.type, status: item.status } });
    return [204];
  });

  op.add('POST', '/op/chat', {}, async (ctx) => {
    const body = await ctx.body();
    outbox.addChat('operator', redact(cleanText(body.text, L.textChars)));
    return [204];
  });

  op.add('POST', '/op/lock', {}, async (ctx) => {
    const revoked = lockHub();
    audit.append('lock', { ip: ctx.ip, detail: { revoked, by: 'cli' } });
    return [204];
  });

  // CLI (npm run backup / revert) while the hub runs, so the security log stays one chain. Not for the operator.
  op.add('POST', '/op/backup', {}, async (ctx) => {
    const body = await ctx.body();
    const label = cleanVersionLabel(body.label, B.labelChars);
    if (label === null) throw bad(typeof body.label === 'string' ? 'label_too_long' : 'bad_request');
    const wait = backupCooldown();
    if (wait) return wait;
    let v;
    try { v = splitMade(await backupWork('create', { label, kind: 'manual', by: 'cli' })); } catch (err) {
      if (!backupRefused(err)) audit.append('backup_fail', { ip: ctx.ip, detail: { reason: err instanceof BackupError ? err.code : 'error', by: 'cli' } });
      throw backupErr(err);
    } finally { codeMoved(); }
    if (v.same) return [200, { version: v.version, same: true }];
    audit.append('backup_made', { ip: ctx.ip, detail: madeDetail(v.version, v.pruned, 'cli') });
    return [201, { version: v.version, ...(v.pruned.length ? { pruned: v.pruned } : {}) }];
  });

  op.add('POST', '/op/revert', {}, async (ctx) => {
    const body = await ctx.body();
    if (typeof body.id !== 'string' || !VERSION_ID_RE.test(body.id)) throw bad('bad_id');
    if (shuttingDown) throw new HttpError(503, 'stopping');
    let r;
    try { r = backups.revert(body.id, { by: 'cli' }); } catch (err) {
      const code = err instanceof BackupError ? err.code : 'error';
      if (code !== 'not_found') audit.append('revert_fail', { ip: ctx.ip, detail: { to: body.id, reason: code, by: 'cli', ...(err.extra || {}) } });
      throw backupErr(err);
    } finally { codeMoved(); }
    audit.append('revert_done', { ip: ctx.ip, detail: doneDetail(body.id, r, 'cli') });
    return [200, r];
  });

  op.add('POST', '/op/approve', {}, async (ctx) => {
    const body = await ctx.body();
    let target;
    if (body.deviceId !== undefined) {
      if (typeof body.deviceId !== 'string' || !DEVICE_ID_RE.test(body.deviceId)) throw bad();
      target = devices.get(body.deviceId);
      if (!target || !target.pending) throw new HttpError(404, 'not_found');
    } else {
      const pending = devices.pending();
      if (pending.length === 0) throw new HttpError(404, 'none_pending');
      if (pending.length > 1) {
        throw new HttpError(400, 'ambiguous', { pending: pending.map((d) => ({ id: d.id, name: d.name, createdAt: d.createdAt, lastIp: d.lastIp })) });
      }
      target = pending[0];
    }
    devices.approve(target.id);
    audit.append('device_approved', { ip: ctx.ip, detail: { target: target.id, name: target.name, by: 'cli' } });
    return [200, { approved: { id: target.id, name: target.name } }];
  });

  op.add('POST', '/op/shutdown', {}, async (ctx) => {
    ctx.res.once('finish', () => setImmediate(() => shutdown()));
    return [202, { stopping: true }];
  });

  // ------------------------------------------------------- hook route (hook side)
  // Called by src/hook-client.js from a Claude session's hook. Never an operator heartbeat.
  const hook = new Router();
  hook.add('POST', '/hook/ask', {}, async (ctx) => {
    const body = await ctx.body();
    const held = prompts.ask(body);
    return held ? [200, { id: held.id }] : [204];
  });

  hook.add('GET', '/hook/wait', {}, async (ctx) => {
    const id = ctx.url.searchParams.get('id');
    if (typeof id !== 'string' || !PROMPT_ID_RE.test(id)) throw new HttpError(404, 'not_found');
    const wait = prompts.wait(id, P.longPollMs ?? 25000);
    if (!wait) throw new HttpError(404, 'not_found');
    if (wait.tooMany) throw new HttpError(429, 'too_many_waiters');
    const onClose = () => wait.cancel();
    ctx.res.on('close', onClose);
    const result = await wait.promise;
    ctx.res.off('close', onClose);
    if (ctx.res.destroyed || ctx.res.writableEnded) return null;
    return [200, result];
  });

  // ------------------------------------------------------------------ handler
  const server = http.createServer(
    {
      maxHeaderSize: config.server.maxHeaderSize,
      requestTimeout: config.server.requestTimeoutMs,
      headersTimeout: config.server.headersTimeoutMs,
      keepAliveTimeout: config.server.keepAliveTimeoutMs,
    },
    (req, res) => {
      handle(req, res).catch((err) => {
        if (!(err instanceof HttpError)) warn(`hub: internal error: ${err && err.name}: ${err && err.message}`);
        if (err instanceof HttpError) {
          const extra = { ...(err.extra || {}) };
          if (err.status === 413) res.setHeader('Connection', 'close');
          sendErr(res, err.status, err.code, extra);
        } else {
          sendErr(res, 500, 'internal');
        }
      });
    },
  );
  server.headersTimeout = config.server.headersTimeoutMs;
  server.requestTimeout = config.server.requestTimeoutMs;
  server.keepAliveTimeout = config.server.keepAliveTimeoutMs;
  server.maxConnections = config.server.maxConnections;
  server.maxHeadersCount = config.server.maxHeadersCount;
  server.setTimeout(config.server.socketTimeoutMs);

  server.on('clientError', (err, socket) => {
    if (!socket.writable || socket.destroyed) return socket.destroy();
    const timeout = err && (err.code === 'ERR_HTTP_REQUEST_TIMEOUT' || err.code === 'ERR_HTTP_HEADERS_TIMEOUT');
    const tooBig = err && err.code === 'HPE_HEADER_OVERFLOW';
    const [status, reason] = timeout ? [408, 'Request Timeout'] : tooBig ? [431, 'Request Header Fields Too Large'] : [400, 'Bad Request'];
    socket.end(rawErrorResponse(status, reason, { tls }));
  });

  // The server may only ever listen on 127.0.0.1.
  const realListen = server.listen.bind(server);
  server.listen = function listen(...args) {
    let host;
    if (args[0] && typeof args[0] === 'object') {
      const o = args[0];
      if (o.path || o.fd !== undefined || o.handle) throw new Error('refusing to start: only TCP on 127.0.0.1 is allowed');
      host = o.host;
    } else {
      host = args[1];
    }
    if (host !== BIND_HOST) throw new Error(`refusing to start: bind address must be ${BIND_HOST}`);
    return realListen(...args);
  };

  server.on('listening', () => {
    audit.append('start', { detail: { port: server.address().port } });
    tokens.start();
    endedSoon();
    questions.announce();
  });
  server.on('close', () => {
    tokens.stop();
    search.stop();
    sessions.stopReading?.();

    clearTimeout(endedTimer);
    questions.leave();
    waiting.stop();
    outbox.close();
    prompts.close();
    try { audit.append('stop', { detail: null }); } catch (err) { warn(`warning: the stop of the hub is not in the security log (${err.code || err.message})`); }
    audit.close();
  });

  function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    sessions.stopReading?.();

    clearTimeout(endedTimer);
    questions.leave();
    waiting.stop();
    outbox.close();
    prompts.close();
    const end = () => {
      server.close();
      server.closeIdleConnections();
      setImmediate(() => server.closeAllConnections());
    };
    // A save under way is finished and logged first, and the port stays taken until then: a new hub that started
    // meanwhile would write the same security log. Not longer than stopWaitMs: then the save is cancelled.
    for (const j of backupJobs.values()) if (j.op !== 'create') j.cancel.abort();
    // null when nothing is being read; what the count has not saved yet is read again next time
    const running = [tokens.stop(), search.stop()].filter(Boolean);
    const counting = running.length ? Promise.all(running) : null;
    if (!backupJobs.size) return counting ? counting.then(end) : end();
    const settled = (ms) => {
      let t;
      return Promise.race([Promise.allSettled([...backupJobs.keys()]), new Promise((r) => { t = setTimeout(r, ms); })]).finally(() => clearTimeout(t));
    };
    settled(B.stopWaitMs ?? 10000).then(() => {
      if (!backupJobs.size) return undefined;
      for (const j of backupJobs.values()) j.cancel.abort();
      return settled(2000);
    }).then(() => counting).then(() => setImmediate(end)); // the requests that waited for the save write their line and answer first
  }

  function hostOk(req) {
    const addr = server.address();
    if (!addr || typeof addr !== 'object') return null;
    const host = String(req.headers.host || '').toLowerCase();
    if (host === `127.0.0.1:${addr.port}` || host === `localhost:${addr.port}`) return host;
    return null;
  }

  async function handle(req, res) {
    applySecurityHeaders(res, { tls });
    const ip = req.socket.remoteAddress || '';

    // 1. method allow-list
    if (req.method !== 'GET' && req.method !== 'POST') {
      return sendErr(res, 405, 'method_not_allowed', {}, { Allow: 'GET, POST' });
    }
    // 2. Host check (DNS rebinding)
    const host = hostOk(req);
    if (!host) return sendErr(res, 403, 'bad_host');
    if (typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//') || req.url.length > L.urlLength) {
      return sendErr(res, 400, 'bad_request');
    }
    // The raw path may only hold plain characters: no escapes, backslashes, dot segments or empty segments.
    const rawPath = req.url.split('?')[0];
    if (!/^[A-Za-z0-9/_.-]*$/.test(rawPath) || rawPath.includes('//') || /\/\.\.?(\/|$)/.test(rawPath)) {
      return sendErr(res, 400, 'bad_request');
    }
    let url;
    try { url = new URL(req.url, `http://${host}`); } catch { return sendErr(res, 400, 'bad_request'); }
    const pathname = url.pathname;
    if (pathname !== rawPath) return sendErr(res, 400, 'bad_request');
    const isPost = req.method === 'POST';
    // Finishing a save before the stop (shutdown): nothing new is taken on.
    if (shuttingDown && pathname !== '/op/shutdown') return sendErr(res, 503, 'stopping', {}, { Connection: 'close' });
    const jsonType = () => /^application\/json\s*(;\s*charset=utf-8\s*)?$/i.test(String(req.headers['content-type'] || ''));

    // Operator endpoints: loopback + bearer secret, no cookies, no browser origin.
    if (pathname.startsWith('/op/')) {
      if (!isLoopback(ip)) return sendErr(res, 403, 'forbidden');
      if (req.headers.cookie !== undefined || req.headers.origin !== undefined) return sendErr(res, 403, 'forbidden');
      const auth = String(req.headers.authorization || '');
      const m = /^Bearer ([A-Za-z0-9_-]{1,100})$/.exec(auth);
      if (!m || !secretEqual(m[1], operatorKeyText)) return sendErr(res, 401, 'unauthenticated');
      if (isPost && !jsonType()) return sendErr(res, 415, 'unsupported_media_type');
      const hit = op.match(req.method, pathname);
      if (!hit) return sendErr(res, 404, 'not_found');
      if (hit.methodNotAllowed) return sendErr(res, 405, 'method_not_allowed', {}, { Allow: 'GET, POST' });
      outbox.heartbeat();
      const ctx = { req, res, ip, url, params: hit.params, body: () => readJson(req, L.bodyBytes) };
      const out = await hit.route.handler(ctx);
      if (out) sendJson(res, out[0], out[1], out[2]);
      return;
    }

    // Hook endpoints: the same guard as /op/, but never a heartbeat (a hook call must not make
    // the operator look attached).
    if (pathname.startsWith('/hook/')) {
      if (!isLoopback(ip)) return sendErr(res, 403, 'forbidden');
      if (req.headers.cookie !== undefined || req.headers.origin !== undefined) return sendErr(res, 403, 'forbidden');
      // Handshake: the hook client checks it talks to the hub before it sends the key or any input.
      // No bearer needed; the answer proves the hub holds the operator key.
      if (pathname === '/hook/hello') {
        if (req.method !== 'GET') return sendErr(res, 405, 'method_not_allowed', {}, { Allow: 'GET' });
        const n = url.searchParams.get('n');
        if (typeof n !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(n)) return sendErr(res, 400, 'bad_request');
        const mac = crypto.createHmac('sha256', operatorKeyBytes).update('hub-hook-v1:' + server.address().port + ':' + n).digest('base64url');
        return sendJson(res, 200, { mac });
      }
      const auth = String(req.headers.authorization || '');
      const m = /^Bearer ([A-Za-z0-9_-]{1,100})$/.exec(auth);
      if (!m || !secretEqual(m[1], operatorKeyText)) return sendErr(res, 401, 'unauthenticated');
      if (isPost && !jsonType()) return sendErr(res, 415, 'unsupported_media_type');
      const hit = hook.match(req.method, pathname);
      if (!hit) return sendErr(res, 404, 'not_found');
      if (hit.methodNotAllowed) return sendErr(res, 405, 'method_not_allowed', {}, { Allow: 'GET, POST' });
      const ctx = { req, res, ip, url, params: hit.params, body: () => readJson(req, P.bodyBytes ?? 300 * 1024) };
      const out = await hit.route.handler(ctx);
      if (out) sendJson(res, out[0], out[1], out[2]);
      return;
    }

    // 3. non-GET: Origin and content type
    if (isPost) {
      if (req.headers.origin !== `http://${host}`) return sendErr(res, 403, 'bad_origin');
      if (!jsonType()) return sendErr(res, 415, 'unsupported_media_type');
    }

    if (pathname.startsWith('/api/')) {
      const site = req.headers['sec-fetch-site'];
      if (site !== undefined && site !== 'same-origin' && site !== 'none') return sendErr(res, 403, 'cross_site');
      const hit = api.match(req.method, pathname);
      if (!hit) return sendErr(res, 404, 'not_found');
      if (hit.methodNotAllowed) return sendErr(res, 405, 'method_not_allowed', {}, { Allow: 'GET, POST' });
      const { route, params } = hit;
      const userAgent = clip(req.headers['user-agent'], L.userAgentChars);
      // 4. auth
      const token = readSessionToken(req.headers.cookie);
      // a minimised page marks its own reads: they must not put off the idle sign-out. The mark does nothing else, and only on a GET.
      const background = req.method === 'GET' && req.headers['x-hub-background'] === '1';
      const device = token ? devices.authenticate(token, { ip, userAgent, background }) : null;
      const a = route.opts.auth;
      // 5. signed in, screen not locked, role
      const no = refusal(route, params, device, ip);
      if (no) return sendErr(res, no[0], no[1]);
      // 6. CSRF on every non-GET that acts as a device
      if (isPost && a !== 'none' && !csrfOk(csrfKey, device.id, req.headers['x-csrf-token'])) return sendErr(res, 403, 'csrf');
      const ctx = { req, res, ip, url, params, device, userAgent };
      // Signed out, locked or given a smaller role since the front check? Every wait before a write ends with this.
      ctx.recheck = () => {
        const late = refusal(route, params, device, ip);
        if (late) throw new HttpError(late[0], late[1]);
      };
      ctx.body = async () => {
        const body = await readJson(req, L.bodyBytes);
        ctx.recheck();
        return body;
      };
      const reads = !isPost || route.opts.reads;
      let out;
      try {
        out = await route.handler(ctx);
      } catch (err) {
        if (reads && err instanceof HttpError) ctx.recheck(); // an error answer can name things too
        throw err;
      }
      // the same while the answer was being made: what it would show stays here
      if (out && reads) ctx.recheck();
      if (out) sendJson(res, out[0], out[1], out[2]);
      return;
    }

    // Static files (GET only).
    if (isPost) return sendErr(res, 405, 'method_not_allowed', {}, { Allow: 'GET' });
    const entry = staticMap.get(pathname);
    if (!entry) return sendErr(res, 404, 'not_found');
    if (entry.page && !entry.public) {
      const token = readSessionToken(req.headers.cookie);
      const device = token ? devices.authenticate(token, { ip, userAgent: clip(req.headers['user-agent'], L.userAgentChars) }) : null;
      if (!device || device.pending) {
        res.writeHead(302, { Location: '/login.html', 'Content-Length': 0 });
        return res.end();
      }
    }
    const data = await readStatic(entry);
    if (!data) return sendErr(res, 404, 'not_found');
    res.writeHead(200, { 'Content-Type': entry.type, 'Content-Length': data.length });
    res.end(data);
  }

  server.hub = {
    health,
    config,
    devices,
    outbox,
    prompts,
    usage,
    audit,
    backups,
    /** One automatic version at start when the code differs from the newest (cli.js start, if backups.autoAtStart). */
    async autoBackup(log = console) {
      try {
        if (!(await backupWork('changed'))) return null;
        const r = splitMade(await backupWork('create', { label: 'Hub start', kind: 'auto', by: 'start' }));
        if (r.same) return null;
        audit.append('backup_made', { detail: madeDetail(r.version, r.pruned, 'start') });
        log.log(`Saved the code as version ${r.version.id} (it differed from the newest version).`);
        return r.version;
      } catch (err) {
        const code = err instanceof BackupError ? err.code : err.code || 'error';
        if (!backupRefused(err)) { try { audit.append('backup_fail', { detail: { reason: code, by: 'start' } }); } catch (e) { log.warn(`warning: the security log was not written (${codeOf(e)})`); } }
        log.warn(`warning: automatic backup skipped (${code})`);
        return null;
      } finally { codeMoved(); }
    },
    throttle,
    verifier,
    routes: api.routes, // the route table, for the tests
    lock: lockHub,
    shutdown,
    savingNow,
    waiting,
    get csrfKey() { return csrfKey; },
    staticMap,
  };
  return server;
}
