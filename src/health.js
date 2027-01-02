// The `health` part of GET /api/sessions and the "ready to leave" check. The poll only ever reads what is in memory:
// each slower part is refreshed behind it, at most every 30 s, and is null while it cannot be told.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { mainsSleepSeconds, queryPowercfg } from './powercfg.js';
import { warnOnce, warnUnlessMissing } from './warn.js';

export const HEALTH_MS = 30000;
const SIGNIN_WINDOW_MS = 24 * 3600000;
const SIGNIN_READ = 5000; // newest log entries looked at
export const STOPS_SOON_MS = 60 * 60000;
const SETTINGS_BYTES = 1024 * 1024;
const POWER_CACHE_MS = 60000;
const USAGE_HIGH = 80;
const MAX_CODE_FILES = 500;

/** A value made in the background: `get` answers at once with the last one (null before the first). */
export function background(make, { ttlMs = HEALTH_MS, now = () => Date.now(), initial = null } = {}) {
  let value = initial;
  let at = -Infinity;
  let running = null;
  return {
    get() {
      if (!running && now() - at >= ttlMs) {
        at = now();
        running = new Promise((r) => setImmediate(r)) // the answer under way goes first
          .then(make)
          .then((v) => { value = v; }, (err) => { value = null; warnOnce('a part of the hub state was not read', err); })
          .finally(() => { running = null; });
      }
      return value;
    },
    idle: () => running || Promise.resolve(),
  };
}

// ---------- restart needed (G31) ----------
const hashOf = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** Which files under the code folder differ from what was there when this was made. */
export function codeWatch(dir) {
  const list = () => fsSync.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.(js|mjs|cjs|json)$/.test(e.name))
    .slice(0, MAX_CODE_FILES)
    .map((e) => path.relative(dir, path.join(e.parentPath ?? e.path, e.name)).replace(/\\/g, '/'));
  const start = new Map(); // relative path -> { size, mtimeMs, hash }
  let known = true;
  try {
    for (const rel of list()) {
      const file = path.join(dir, rel);
      const st = fsSync.statSync(file);
      start.set(rel, { size: st.size, mtimeMs: st.mtimeMs, hash: hashOf(fsSync.readFileSync(file)) });
    }
  } catch (err) {
    warnOnce('the hub cannot tell whether its code changes: a file was not read', err);
    known = false;
  }
  const seen = new Map(); // relative path -> { size, mtimeMs, same }: a file that looks as before is not read again
  const prefix = path.basename(dir);
  async function changed() {
    if (!known) return null;
    const out = [];
    const present = new Set(list());
    for (const rel of present) {
      const was = start.get(rel);
      if (!was) { out.push(rel); continue; }
      const file = path.join(dir, rel);
      const st = await fs.stat(file);
      if (st.size === was.size && st.mtimeMs === was.mtimeMs) continue;
      let now = seen.get(rel);
      if (!now || now.size !== st.size || now.mtimeMs !== st.mtimeMs) {
        now = { size: st.size, mtimeMs: st.mtimeMs, same: hashOf(await fs.readFile(file)) === was.hash };
        seen.set(rel, now);
      }
      if (!now.same) out.push(rel);
    }
    for (const rel of start.keys()) if (!present.has(rel)) out.push(rel);
    const files = out.sort().map((rel) => `${prefix}/${rel}`);
    return { needed: files.length > 0, files };
  }
  return { changed, known };
}

// ---------- sign-in warning (G37) ----------
const CODE_FAILS = new Set(['login_fail', 'away_fail', 'revert_fail', 'screen_unlock_fail']);

export function signinOf(log, now) {
  let wrongCodes = 0;
  let newDevices = 0;
  let desktop = 0;
  let lastAt = 0;
  for (const e of log.entries) {
    if (!e.at || now - e.at > SIGNIN_WINDOW_MS) continue;
    const wrong = CODE_FAILS.has(e.event) && e.detail?.reason === 'bad_code';
    const added = e.event === 'device_pending' || e.event === 'login_ok';
    if (!wrong && !added) continue;
    if (wrong) wrongCodes++;
    else newDevices++;
    // the hub's own window signs itself in at every start; anyone can type its name, so it counts and is only told apart
    if (added && e.detail?.name === 'Desktop app') desktop++;
    lastAt = Math.max(lastAt, e.at);
  }
  return { wrongCodes, newDevices, desktop, logBroken: !log.chainOk, lastAt };
}

/** The fullest known figure of a usage reading, or null. */
export function fullest(reading) {
  const figures = (reading?.windows || []).map((w) => w.percentUsed).filter((p) => typeof p === 'number');
  return figures.length ? Math.max(...figures) : null;
}

export function createHealth({ codeDir, audit, usage, now = () => Date.now() }) {
  const code = codeWatch(codeDir);
  let accounts = []; // [{ id, label }] as of the last poll
  const restart = background(code.changed, { now, initial: code.known ? { needed: false, files: [] } : null });
  const signin = background(() => signinOf(audit.read(SIGNIN_READ), now()), { now });
  const readings = background(async () => {
    const out = new Map(); // account -> { label, usage, stopsAt }
    for (const a of accounts) {
      try {
        const reading = await usage.get(a.id, a.label);
        out.set(a.id, { label: a.label, usage: fullest(reading), stopsAt: await usage.stopsAt(a.id) });
      } catch (err) { warnOnce(`the state of ${a.id} is left out`, err); }
    }
    return out;
  }, { now });

  return {
    /** `operator`: what the caller found in memory, without `usage`. Never waits. */
    get({ known, operator, signinAllowed }) {
      accounts = known;
      const read = readings.get();
      const log = signin.get();
      const t = now();
      return {
        restart: restart.get(),
        operator: operator ? { ...operator, usage: read?.get(operator.account)?.usage ?? null } : null,
        signin: signinAllowed ? log : null,
        readings: read
          ? [...read].filter(([, r]) => r.stopsAt !== null && r.stopsAt > t && r.stopsAt - t <= STOPS_SOON_MS)
            .map(([account, r]) => ({ account, label: r.label, stopsAt: r.stopsAt }))
          : null,
      };
    },
    idle: () => Promise.all([restart.idle(), signin.idle(), readings.idle()]),
  };
}

// ---------- ready to leave? (G33) ----------
/** Do the two hooks in the settings name the hub's hook script? Nothing else of the file is kept. null: cannot tell. */
export async function hookInstalled(file) {
  let settings;
  try {
    const st = await fs.stat(file);
    if (!st.isFile() || st.size > SETTINGS_BYTES) return null;
    settings = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  } catch (err) {
    warnUnlessMissing('the settings of Claude Code were not read', err); // never its message: that can quote the file
    return err.code === 'ENOENT' ? false : null;
  }
  if (!settings || typeof settings !== 'object') return null;
  const named = (event) => Array.isArray(settings.hooks?.[event]) && settings.hooks[event].some((group) =>
    Array.isArray(group?.hooks) && group.hooks.some((h) => typeof h?.command === 'string' && h.command.includes('hook-client.js')));
  return named('PermissionRequest') && named('PreToolUse');
}

const many = (n, one, more) => `${n} ${n === 1 ? one : more}`;
const duration = (seconds) => (seconds >= 3600 && seconds % 3600 === 0 ? `${seconds / 3600} h` : `${Math.max(1, Math.round(seconds / 60))} min`);

export function createAwayCheck({ settingsFile, powercfg = queryPowercfg, now = () => Date.now() }) {
  let power = null; // { at, promise }
  const sleepSeconds = () => {
    if (!power || now() - power.at >= POWER_CACHE_MS) {
      power = { at: now(), promise: Promise.resolve().then(powercfg).then(mainsSleepSeconds, (err) => { warnOnce('the sleep time of this PC was not read', err); return null; }) };
    }
    return power.promise;
  };

  /** `readings`: [{ label, usage }]; `sessions`: the live ones, or null when they cannot be told. */
  return async function check({ operatorAttached, readings, sessions }) {
    const items = [];
    const add = (id, ok, text) => items.push({ id, ok, text });

    const hook = await hookInstalled(settingsFile);
    add('hook', hook, hook === null ? 'Could not tell whether the hook block is in the Claude settings.'
      : hook ? 'The hook block is in the Claude settings.' : 'The hook block is not in the Claude settings: prompts stay on the PC screen.');

    add('operator', operatorAttached, operatorAttached ? 'The operator session is running, so messages go out.' : 'The operator session isn\'t running: no message goes out until it does.');

    const seconds = await sleepSeconds();
    add('sleep', seconds === null ? null : seconds === 0, seconds === null ? 'Could not tell when the PC sleeps.'
      : seconds === 0 ? 'The PC does not sleep on mains power.' : `The PC sleeps on mains power after ${duration(seconds)} without use.`);

    const known = readings.filter((r) => r.usage !== null);
    const high = known.filter((r) => r.usage > USAGE_HIGH);
    add('usage', known.length ? high.length === 0 : null, !known.length ? 'No usage figures are known.'
      : high.length ? `Over ${USAGE_HIGH}% used: ${high.map((r) => `${r.label} (${Math.round(r.usage)}%)`).join(', ')}.`
        : `No account is over ${USAGE_HIGH}% used.`);

    // a box already on the screen is not held by arming Away afterwards
    const boxes = sessions?.filter((s) => s.need === 'box').length ?? 0;
    const slow = sessions?.filter((s) => s.need === 'slow').length ?? 0;
    add('prompts', !sessions ? null : boxes ? false : slow ? null : true, !sessions ? 'Could not tell whether a prompt is open.'
      : boxes ? `${many(boxes, 'session has', 'sessions have')} a question open on the PC screen.`
        : slow ? `${many(slow, 'session', 'sessions')} may be waiting on a prompt on the PC screen.` : 'No prompt is waiting on the PC screen.');

    return { items };
  };
}
