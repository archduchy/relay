import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { redact } from './redact.js';
import { listClaudeProcesses, readProcessTable } from './processes.js';
import { computeFlag, CONTEXT_LIMIT } from './flags.js';
import {
  TAIL_STEPS, UUID_RE, readTail, readForward, parseLines, deriveState, activityLine, safeLine,
  projectName, homeDir, hasRelayed,
} from './transcript.js';
import { pageOf, messageAt } from './pages.js';
import { createFollower } from './follow.js';
import { historiesReport } from './histories.js';
import { planReducer, planSummary, planDetail } from './plan.js';
import {
  stopReducer, waitReducer, contextReducer, filesReducer, trimEdits, agentReducer, startedAtOf, handoffOf, contextDetail,
  mergeFiles, filesList, fileEdits, clashes, doubles, AGENT_EDIT_CHARS,
} from './work.js';
import { toolsReducer, toolUses } from './tools.js';
import { endedSessions, mainHistories, lookAtHistory, stopListing } from './ended.js';
import { historyOf, editsOn } from './project.js';
import { createStories } from './story.js';
import { createFamilyReader, joinMessages } from './family.js';
import { readDoc } from './docs.js';
import { orNull, warnOnce, warnUnlessMissing } from '../warn.js';

export { redact, listClaudeProcesses, readProcessTable };

const defaultClaudeDir = () => path.join(os.homedir(), '.claude');
const ACCOUNT_LABELS = { main: 'Main account' };
const labelFor = (a) => ACCOUNT_LABELS[a] || (/^account(\d+)$/.exec(a) ? `Account ${/^account(\d+)$/.exec(a)[1]}` : a);

// ---------- file lookup ----------
const indexes = new Map(); // claudeDir -> { at, files: Map<id, path> }
const INDEX_MIN_REBUILD_MS = 5000;

const building = new Map(); // claudeDir -> the build in flight, shared by every session of a scan

function buildIndex(claudeDir) {
  let b = building.get(claudeDir);
  if (!b) {
    b = readIndex(claudeDir).finally(() => building.delete(claudeDir));
    building.set(claudeDir, b);
  }
  return b;
}

// A history that is gone from where it was: forget the place, so the next lookup searches again.
function forget(file) {
  for (const idx of indexes.values()) for (const [id, p] of idx.files) if (p === file) idx.files.delete(id);
}

async function readIndex(claudeDir) {
  const root = path.join(claudeDir, 'projects');
  const files = new Map();
  let dirs = [];
  let trouble = null; // why some of it could not be listed
  const failed = (err) => { if (err.code !== 'ENOENT') trouble = err; warnUnlessMissing('a folder of session histories was not read', err); };
  try { dirs = await fs.readdir(root, { withFileTypes: true }); } catch (err) { failed(err); }
  await Promise.all(dirs.filter((d) => d.isDirectory()).map(async (d) => {
    try {
      for (const f of await fs.readdir(path.join(root, d.name))) {
        if (f.endsWith('.jsonl') && UUID_RE.test(f.slice(0, -6))) files.set(f.slice(0, -6).toLowerCase(), path.join(root, d.name, f));
      }
    } catch (err) { failed(err); }
  }));
  const idx = { at: Date.now(), files, trouble };
  indexes.set(claudeDir, idx);
  return idx;
}

/** Where a history is, or null when there is none. Throws when it may lie in a folder that could not be listed. */
async function locate(claudeDir, id) {
  let idx = indexes.get(claudeDir);
  if (!idx) idx = await buildIndex(claudeDir);
  let p = idx.files.get(id);
  if (!p && Date.now() - idx.at > INDEX_MIN_REBUILD_MS) {
    idx = await buildIndex(claudeDir);
    p = idx.files.get(id);
  }
  if (!p && idx.trouble) throw idx.trouble;
  return p || null;
}

// ---------- per-file cache (size + mtime) ----------
const fileCache = new Map(); // path -> { size, mtimeMs, state }

async function parsedState(file) {
  let st;
  try { st = await fs.stat(file); } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    fileCache.delete(file);
    forget(file);
    return null;
  }
  const c = fileCache.get(file);
  if (c && c.size === st.size && c.mtimeMs === st.mtimeMs) return c;
  let state = null;
  for (const step of TAIL_STEPS) {
    const tail = await readTail(file, step);
    if (!tail) break;
    state = deriveState(parseLines(tail.text));
    const haveName = state.title || state.agentName;
    if ((haveName && state.lastMain) || tail.whole) break;
  }
  if (!state) return null;
  const entry = { size: st.size, mtimeMs: st.mtimeMs, state };
  fileCache.set(file, entry);
  return entry;
}

// ---------- subagents (5 s cache) ----------
const AGENTS_FOLLOWED = 60; // the newest histories of one session: some sessions have hundreds
const AGENTS_SHOWN = 30;
const AGENT_RUNNING_MS = 10 * 60 * 1000;
const META_BYTES = 64 * 1024;
const AGENT_OLD_MS = 60 * 60 * 1000; // quiet this long: looked at every AGENT_OLD_EVERY_MS, the others on every reading
const AGENT_OLD_EVERY_MS = 15000;
const subCache = new Map();
async function listSubagents(projectDir, id, now) {
  const hit = subCache.get(id);
  const same = hit?.projectDir === projectDir;
  if (same && Date.now() - hit.at < 5000) return hit;
  const seen = new Map(); // file name -> { row, at }: when its size and time were read
  let list = [];
  const dir = path.join(projectDir, id, 'subagents');
  try {
    const names = (await fs.readdir(dir)).filter((f) => f.endsWith('.jsonl'));
    await Promise.all(names.map(async (name) => {
      const old = same && hit.seen.get(name);
      if (old && now - old.row.mtimeMs > AGENT_OLD_MS && Date.now() - old.at < AGENT_OLD_EVERY_MS) { seen.set(name, old); return; }
      const file = path.join(dir, name);
      const at = Date.now();
      const st = await fs.stat(file).catch(orNull('an agent history was left out'));
      if (st) seen.set(name, { row: { id: `${id}/${name}`, file, size: st.size, mtimeMs: st.mtimeMs }, at });
    }));
    list = names.flatMap((name) => seen.get(name)?.row ?? []);
  } catch (err) { warnUnlessMissing('the agents of a session were not listed', err); }
  list.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const n = list.filter((s) => now - s.mtimeMs <= AGENT_RUNNING_MS).length;
  const made = { at: Date.now(), projectDir, n, list: list.slice(0, AGENTS_FOLLOWED), seen };
  subCache.set(id, made);
  return made;
}

// ---------- longer history of the live sessions ----------
// `working`: what is edited, by whom, and the subagents. Off (config `ready.work`) none of it is read or kept.
let working = true;
const ownFiles = filesReducer();
const whenWorking = (r) => ({ init: r.init, line: (state, entry) => { if (working) r.line(state, entry); } });
const follower = createFollower({
  reducers: {
    plan: planReducer, stop: stopReducer, context: contextReducer, wait: waitReducer,
    files: whenWorking(ownFiles), tools: whenWorking(toolsReducer),
  },
  head: (file) => (working ? handoffOf(file) : null),
});
// a subagent's history: what it edited and how big it got
const agents = createFollower({ reducers: { agent: agentReducer, files: filesReducer({ maxChars: AGENT_EDIT_CHARS }), tools: toolsReducer }, head: startedAtOf, windowBytes: 1024 * 1024 });
const seenLive = new Map(); // session id -> { cwd, subs, name, file, account, startedAt }: from the last scan
let scannedAt = 0;
// what was last seen of every session that ran since the hub started: kept after it ends
const KNOWN_MAX = 2000;
const known = new Map(); // session id -> { account, parentId, title }
/** Resolves when the followers have nothing left to read (tests, measurements). */
let stops = 0; // how often the reading was ended (stopReading): a reading from before starts no agents after it
export const followerIdle = () => follower.idle().then(() => agents.idle());

/** The live session that last ran the operator's `cli.js wait`, or null (none, or not read yet). */
export function operatorSession() {
  let found = null;
  for (const id of seenLive.keys()) {
    const at = follower.get(id)?.wait.at;
    if (at && (!found || at > found.at)) found = { id, at };
  }
  return found?.id ?? null;
}

/** The title a session had when a scan last saw it (kept after it ends), or null. */
export const knownTitle = (id) => known.get(String(id).toLowerCase())?.title ?? null;

/** The histories of the sessions the last scan found running, for the token count: `{ at, sessions: [{ sid, account, since, files }] }`.
 *  `account` is null where the program's path does not say it for sure (the main app and the command line look alike). */
export function liveFiles() {
  return {
    at: scannedAt,
    sessions: [...seenLive].map(([sid, s]) => ({
      sid, account: s.account === 'main' ? null : s.account, since: s.startedAt, parent: known.get(sid)?.parentId ?? null, files: [s.file, ...(s.subs || []).map((a) => a.file)],
    })),
  };
}

/** Sizes of all histories (src/sessions/histories.js). */
export const readHistories = (opts = {}) => historiesReport(opts.claudeDir || defaultClaudeDir());

/** The files a session and its subagents edited, or null until its own history has been read. */
function filesOf(id) {
  const own = follower.get(id);
  if (!own) return null;
  return mergeFiles([own.files, ...(seenLive.get(id)?.subs || []).map((s) => agents.get(s.id)?.files)]);
}

async function agentList(subs, now) {
  const out = await Promise.all(subs.slice(0, AGENTS_SHOWN).map(async (s) => {
    let meta = {};
    try {
      const file = s.file.slice(0, -6) + '.meta.json';
      if ((await fs.stat(file)).size <= META_BYTES) meta = JSON.parse(await fs.readFile(file, 'utf8')) || {};
    } catch (err) { warnUnlessMissing('the description of an agent was not read', err); }
    const read = agents.get(s.id);
    const str = (v, max) => (typeof v === 'string' ? safeLine(v, max) : '');
    return {
      type: str(meta.agentType, 60),
      description: str(meta.description, 200),
      model: str(read?.agent.model || meta.model, 80) || null,
      startedAt: read?.head || 0,
      lastAt: Math.round(s.mtimeMs),
      tokens: read?.agent.tokens || 0,
      running: meta.finished !== true && now - s.mtimeMs <= AGENT_RUNNING_MS,
    };
  }));
  return out.sort((a, b) => b.lastAt - a.lastAt);
}

/** What a live session's detail panel shows beyond the board; fields are null until the follower has read it. */
export async function readDetail(sessionId, { now = Date.now() } = {}) {
  const own = follower.get(sessionId);
  if (!own) return { plan: null, agents: null, context: null, files: null };
  const info = seenLive.get(sessionId);
  return {
    plan: planDetail(own.plan),
    agents: working ? await agentList(info?.subs || [], now) : null,
    context: contextDetail(own.context, CONTEXT_LIMIT),
    files: working ? filesList(filesOf(sessionId), info?.cwd) : null,
  };
}

/** The last edits of one file of a live session, by the key `readDetail` gave, or null. */
export async function readEdits(sessionId, key) {
  const files = filesOf(sessionId);
  return files ? fileEdits(files, key, seenLive.get(sessionId)?.cwd) : null;
}

// ---------- scan ----------
/** The row of a running session whose history could not be read: what its process says, and the title it had. */
function unreadRow(p, parentId) {
  return {
    id: p.sessionId, title: knownTitle(p.sessionId) || '', account: p.account, accountLabel: labelFor(p.account), cwd: '', project: '',
    model: p.model || null, permissionMode: p.permissionMode || null, pid: p.pid, parentId,
    flag: 'stuck', flagReason: 'Its history could not be read', contextTokens: 0, contextLimit: CONTEXT_LIMIT,
    lastActivityAt: p.startedAt || 0, startedAt: p.startedAt || 0, activity: '', question: null, subagents: 0, need: null, plan: null,
    answeredAt: 0, tools: [], stopped: null, clash: [], double: [],
  };
}

export async function scanSessions(opts = {}) {
  const claudeDir = opts.claudeDir || defaultClaudeDir();
  const now = opts.now ?? Date.now();
  working = opts.work !== false;
  const procs = opts.processes ?? (await listClaudeProcesses());
  const trouble = opts.processes ? null : listClaudeProcesses.trouble(); // the list could not be read again: what is shown may be old

  // One process per session id (newest wins).
  const byId = new Map();
  for (const p of procs) {
    if (!p.sessionId || !UUID_RE.test(p.sessionId)) continue;
    const prev = byId.get(p.sessionId);
    if (!prev || p.startedAt >= prev.startedAt) byId.set(p.sessionId, p);
  }
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const sessionPid = new Map([...byId.values()].map((p) => [p.pid, p.sessionId]));
  const parentOf = (p) => {
    let cur = byPid.get(p.parentPid);
    for (let i = 0; cur && i < 32; i++) {
      if (sessionPid.has(cur.pid)) return sessionPid.get(cur.pid);
      cur = byPid.get(cur.parentPid);
    }
    return null;
  };

  const files = []; // what the follower reads, after the scan
  const built = await Promise.all([...byId.values()].map(async (p) => {
    try {
      const file = await locate(claudeDir, p.sessionId);
      if (!file) return null;
      const c = await parsedState(file);
      if (!c) return null;
      const st = c.state;
      const subs = await listSubagents(path.dirname(file), p.sessionId, now);
      const subagents = subs.n;
      files.push({ id: p.sessionId, file });
      const name = redact(st.title || st.agentName || ''); // a real title only, for finding doubles
      const { flag, flagReason, need, question } = computeFlag(st, { now, mtimeMs: c.mtimeMs, contextLimit: CONTEXT_LIMIT, subagents, stuckMs: opts.stuckMs?.(homeDir(st.cwd || '', path.basename(path.dirname(file)))) });
      const dirName = path.basename(path.dirname(file));
      const cwd = homeDir(st.cwd || '', dirName);
      seenLive.set(p.sessionId, { cwd, subs: subs.list, name, file, account: p.account, startedAt: p.startedAt || Infinity });
      const title = redact(st.title || st.agentName || (st.lastPrompt ? redact(st.lastPrompt.replace(/\s+/g, ' ')).slice(0, 80) : '') || '').slice(0, 120);
      return {
        id: p.sessionId,
        title,
        account: p.account,
        accountLabel: labelFor(p.account),
        cwd,
        project: projectName(cwd, dirName),
        model: st.model || p.model || null,
        permissionMode: p.permissionMode || st.permissionMode || null,
        pid: p.pid,
        parentId: parentOf(p),
        flag,
        flagReason: redact(flagReason),
        contextTokens: st.contextTokens,
        contextLimit: CONTEXT_LIMIT,
        lastActivityAt: Math.round(Math.max(c.mtimeMs, st.lastTs || 0)), // a file time has a fraction; marks take whole ms
        startedAt: p.startedAt || 0,
        activity: activityLine(st),
        question: question ? redact(question).slice(0, 300) : null,
        subagents,
        need,
        plan: null,
        answeredAt: st.answeredAt,
        tools: [],
        stopped: null,
        clash: [],
        double: [],
      };
    } catch (err) {
      warnOnce('the history of a running session was not read', err);
      return unreadRow(p, parentOf(p));
    }
  }));
  // A process id used again can make two sessions each other's parent: cut such a ring, or neither would ever be drawn.
  const parents = new Map(built.filter(Boolean).map((s) => [s.id, s]));
  for (const s of parents.values()) {
    const seen = new Set([s.id]);
    for (let q = parents.get(s.parentId); q; q = parents.get(q.parentId)) {
      if (q.id === s.id) { s.parentId = null; break; }
      if (seen.has(q.id)) break;
      seen.add(q.id);
    }
  }
  for (const id of seenLive.keys()) if (!byId.has(id)) seenLive.delete(id);
  for (const s of parents.values()) {
    known.delete(s.id);
    known.set(s.id, { account: s.account, parentId: s.parentId, title: s.title });
  }
  for (const id of known.keys()) {
    if (known.size <= KNOWN_MAX) break;
    known.delete(id);
  }
  scannedAt = Date.now();
  follower.follow(files); // starts the reading, never waited for
  // the sessions' own histories first: the hundreds of subagent files must not hold them up
  const subList = [...parents.keys()].flatMap((id) => seenLive.get(id)?.subs || []);
  const before = stops;
  follower.idle().then(() => { if (before === stops) agents.follow(working ? subList : []); });
  // all from what is in memory already
  if (working) trimEdits([...seenLive].flatMap(([id, seen]) => [follower.get(id)?.files, ...(seen.subs || []).map((s) => agents.get(s.id)?.files)]));
  const live = [...parents.values()];
  const clash = clashes(!working ? [] : live.map((s) => ({ id: s.id, cwd: s.cwd, files: filesOf(s.id) || new Map() })), now);
  const double = doubles(!working ? [] : live.map((s) => ({ id: s.id, cwd: s.cwd, name: seenLive.get(s.id)?.name, handoff: follower.get(s.id)?.head })));
  const tools = toolUses(!working ? [] : live.map((s) => ({
    id: s.id, states: [follower.get(s.id)?.tools, ...(seenLive.get(s.id)?.subs || []).map((a) => agents.get(a.id)?.tools)],
  })), now);
  for (const s of live) {
    s.tools = tools.get(s.id) || [];
    const read = follower.get(s.id);
    s.plan = planSummary(read?.plan);
    s.stopped = read?.stop.stop ? { ...read.stop.stop } : null;
    s.clash = clash.get(s.id) || [];
    s.double = double.get(s.id) || [];
  }
  const sessions = built.filter(Boolean).sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  return { generatedAt: now, sessions, ...(trouble ? { listTrouble: trouble } : {}) };
}

// ---------- delivery check ----------
const DELIVERY_SLACK_MS = 2000;
const SCAN_BYTES = 4 * 1024 * 1024;

/** Size of a session's history now: taken when a reply is queued, so only later lines are searched. 0: from its start. */
export async function historySize(sessionId, { claudeDir } = {}) {
  try {
    if (typeof sessionId !== 'string' || !UUID_RE.test(sessionId)) return 0;
    const file = await locate(claudeDir || defaultClaudeDir(), sessionId.toLowerCase());
    return file ? (await fs.stat(file)).size : 0;
  } catch (err) {
    warnUnlessMissing('the size of a history was not read', err);
    return 0;
  }
}

export async function findDelivered(sessionId, { text, since, claudeDir, cursor = { offset: 0 }, used } = {}) {
  if (typeof sessionId !== 'string' || !UUID_RE.test(sessionId) || !Number.isFinite(since)) return false;
  const file = await locate(claudeDir || defaultClaudeDir(), sessionId.toLowerCase());
  if (!file) return false;
  for (;;) {
    const part = await readForward(file, cursor.offset, SCAN_BYTES);
    if (!part) return false;
    if (hasRelayed(parseLines(part.text), text, since - DELIVERY_SLACK_MS, used)) return true;
    cursor.offset = part.next;
    if (part.done) return false;
  }
}

// ---------- messages ----------
// The open panel asks again every few seconds: an unchanged history is not read again.
const msgCache = new Map(); // path -> { size, mtimeMs, limit, page }
const MSG_CACHE_MAX = 4;
const copy = (page) => ({ ...page, messages: page.messages.map((m) => ({ ...m })) });
const noPage = () => ({ messages: [], older: null });

async function historyFile(sessionId, claudeDir) {
  if (typeof sessionId !== 'string' || !UUID_RE.test(sessionId)) return null;
  return locate(claudeDir || defaultClaudeDir(), sessionId.toLowerCase());
}

/** `{ messages, older }`: the newest `limit` messages, or those before the cursor `before`; `older` is the cursor for
 *  the ones further back, null at the start of the history. `{ badCursor: true }` for a cursor that cannot be.
 *  Throws when the history is there and cannot be read. */
export async function readMessagePage(sessionId, opts = {}) {
  try {
    const limit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 30)));
    const before = opts.before ?? null;
    const file = await historyFile(sessionId, opts.claudeDir);
    if (!file) return noPage();
    let st;
    try { st = await fs.stat(file); } catch (err) {
      if (err.code === 'ENOENT') { msgCache.delete(file); forget(file); }
      throw err;
    }
    const hit = before === null ? msgCache.get(file) : null;
    if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs && hit.limit === limit) return copy(hit.page);
    const page = await pageOf(file, { limit, before, pieceBytes: opts.pieceBytes, budgetBytes: opts.budgetBytes });
    if (before !== null) return page;
    msgCache.delete(file);
    msgCache.set(file, { size: st.size, mtimeMs: st.mtimeMs, limit, page });
    if (msgCache.size > MSG_CACHE_MAX) msgCache.delete(msgCache.keys().next().value);
    return copy(page);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return noPage();
  }
}

/** The messages alone. */
export async function readMessages(sessionId, opts = {}) {
  return (await readMessagePage(sessionId, opts)).messages || [];
}

/** One whole message by its key, or null when it is not there. Throws when the history cannot be read. */
export async function readMessage(sessionId, key, opts = {}) {
  try {
    const file = await historyFile(sessionId, opts.claudeDir);
    return file ? await messageAt(file, key) : null;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return null;
  }
}

// ---------- ended sessions, stories, families, documents ----------
/** Sessions that ended since `since`. `accounts`: id -> account, for those this hub never saw running. */
export async function listEnded({ claudeDir, since, accounts = new Map() } = {}) {
  const found = await endedSessions(claudeDir || defaultClaudeDir(), { since, skip: new Set(seenLive.keys()) });
  return found.map((s) => {
    const account = known.get(s.id)?.account ?? accounts.get(s.id) ?? null;
    return { ...s, account, accountLabel: account ? labelFor(account) : null };
  });
}

/** Every main history changed at or after `since`, newest first: [{ id, file, dir, mtimeMs }]. */
export const listHistories = ({ claudeDir, since }) => mainHistories(claudeDir || defaultClaudeDir(), since);

/** The history of one session, as listHistories gives it, or null. */
export async function findHistory(sessionId, { claudeDir } = {}) {
  const file = await historyFile(sessionId, claudeDir);
  return file ? historyOf(sessionId.toLowerCase(), file) : null;
}

/** What one history shows (as a row of listEnded), or null when nothing was said in it. */
export async function lookAtSession(h, { accounts = new Map() } = {}) {
  const s = await lookAtHistory(h);
  if (!s) return null;
  const account = known.get(s.id)?.account ?? accounts.get(s.id) ?? null;
  return { ...s, account, accountLabel: account ? labelFor(account) : null };
}

export const editedFiles = (h, from, to, budget) => editsOn(h, from, to, budget);

/** The ids the last scan found running. */
export const liveIds = () => new Set(seenLive.keys());

let stories = null;
let families = null;

/** The story of one session, live or ended (src/sessions/story.js), or null when there is no such history. */
export async function readStory(sessionId, { claudeDir } = {}) {
  const file = await historyFile(sessionId, claudeDir);
  if (!file) return null;
  stories ||= createStories();
  const story = await stories.get(file);
  if (!story) return null;
  // as the board's parentId said while this session ran
  const parent = known.get(sessionId.toLowerCase())?.parentId ?? null;
  return { ...story, startedBy: parent ? { id: parent, title: known.get(parent)?.title ?? '' } : null };
}

/** Resolves when no story is being read (tests, measurements). */
export const storyIdle = () => stories?.idle() ?? Promise.resolve();

/** The messages between the given live sessions: `members`: [{ id, title, parentId }]. */
export async function readFamily(members, { claudeDir } = {}) {
  families ||= createFamilyReader();
  const reader = families;
  const read = [];
  for (const m of members) { // one history at a time
    const file = await historyFile(m.id, claudeDir);
    read.push({ ...m, items: file ? await reader.items(file) : [] });
  }
  return joinMessages(read);
}

export async function readSessionDoc(sessionId, name, { claudeDir } = {}) {
  const file = await historyFile(sessionId, claudeDir);
  const c = file && await parsedState(file);
  if (!c) return undefined;
  return readDoc(homeDir(c.state.cwd || '', path.basename(path.dirname(file))), name);
}

/** The hub is stopping: what is being read is dropped. */
export function stopReading() {
  stops++;
  stopListing();
  follower.follow([]);
  agents.follow([]);
  stories?.stop();
  families?.stop();
  stories = null;
  families = null;
}
