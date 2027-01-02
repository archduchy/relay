// What a session row says beyond its flag (docs/features-build.md batch 1): why it needs you (G3), its steps (G1), a
// model it should not run on (G14), and an answer that came since you last had it open (G6). Every field these read may
// be missing (an older hub): the row then looks as it did without them.
import { noStore } from './fault.js';

// ---------- why it needs you ----------
// 'slow' is a guess of the hub's (a command open for over two minutes): its word asks, its look is quieter
export const NEED = {
  question: ['alert', 'Question', 'Needs you: its last reply ends in a question.'],
  box: ['alert', 'Pick an answer', 'Needs you: a question box is open.'],
  prompt: ['alert', 'Permission', 'Needs you: a permission prompt is waiting.'],
  slow: ['alert', 'Slow command?', 'A guess: a command has been running for over 2 minutes. It may be waiting for you, or just take long.'],
  // (batch 5, G4) the last thing in its history is an error of the service: its flag stays what it is, but nothing goes on there
  limit: ['■', 'Stopped: limit', 'A usage limit stopped it. It does not go on by itself.'],
  error: ['■', 'Stopped: error', 'An error stopped it. It does not go on by itself.'],
};
/** 'limit' or 'error' when that is where the session stopped, else null. */
export const stopOf = (s) => (s && s.stopped && (s.stopped.kind === 'limit' || s.stopped.kind === 'error') ? s.stopped.kind : null);
// (a prompt held for him comes first: there the session is alive again)
export const needOf = (s) => (s.flag === 'needs_you' && s.need === 'prompt' ? 'prompt' : stopOf(s) || (s.flag === 'needs_you' && Object.hasOwn(NEED, String(s.need)) ? s.need : null));
export const asksYou = (s) => !!s && (s.flag === 'needs_you' || stopOf(s) !== null);
export function countStopped(counts, all) {
  const c = counts && { ...counts }, key = { working: 'working', stuck: 'stuck', idle: 'idle', near_full: 'idle' };
  if (c) for (const s of all) if (stopOf(s) && s.flag !== 'needs_you') { c.needsYou = (c.needsYou || 0) + 1; const k = key[s.flag]; if (c[k] > 0) c[k]--; }
  return c;
}

// ---------- steps ----------
const count = (v) => Math.max(0, Math.floor(Number(v) || 0));
export const hasPlan = (s) => !!(s && s.plan && count(s.plan.total) > 0);
// "4 of 7 · running the tests": the steps done, then the one in progress
export const planCount = (plan) => Math.min(count(plan.done), count(plan.total)) + ' of ' + count(plan.total);
export const planLine = (plan) => planCount(plan) + (plan.current ? ' · ' + plan.current : '');

// ---------- sessions that get in each other's way (batch 5: G11 same file, G13 doubled, G12 one Studio or Blender) ----------
const list = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);
export const APP = { roblox: ['Roblox Studio', 'Studio'], blender: ['Blender', 'Blender'] };
export const toolsOf = (s) => list(s && s.tools).filter((t) => Object.hasOwn(APP, String(t.kind)));
/** [{ kind: 'clash' | 'shared' | 'double', id, files | tool }]: one per other live session (`live(id)`), the worst first. */
export function linksOf(s, live) {
  const out = [], files = new Map();
  for (const c of list(s && s.clash)) if (typeof c.file === 'string') for (const id of list(c.with)) files.set(id, [...(files.get(id) || []), c.file]);
  for (const [id, f] of files) out.push({ kind: 'clash', id, files: f });
  for (const t of toolsOf(s)) for (const id of list(t.shared)) out.push({ kind: 'shared', id, tool: t });
  for (const id of list(s && s.double)) out.push({ kind: 'double', id });
  return out.filter((x) => x.id !== s.id && live(x.id));
}
/** The one mark a row has room for: { kind, word, tip }, or null. */
export function linkNote(links, name) {
  if (!links.length) return null;
  const kinds = ['clash', 'shared', 'double'].filter((k) => links.some((l) => l.kind === k)), first = links[0];
  const word = first.kind === 'clash' ? 'Same file' : first.kind === 'shared' ? 'Shared ' + APP[first.tool.kind][1] : 'Same task?';
  const say = (l) => (l.kind === 'clash' ? 'Same file as "' + name(l.id) + '": ' + l.files.join(', ')
    : l.kind === 'shared' ? 'Same ' + APP[l.tool.kind][0] + ' as "' + name(l.id) + '"' : 'Perhaps the same task as "' + name(l.id) + '"');
  return { kind: first.kind, word: word + (kinds.length > 1 ? ' +' + (kinds.length - 1) : ''), tip: links.map(say).join('\n') };
}

// ---------- a model it should not run on ----------
export const modelName = (m) => {
  const x = String(m || '').toLowerCase();
  for (const n of ['opus', 'sonnet', 'haiku', 'fable']) if (x.includes(n)) return n[0].toUpperCase() + n.slice(1);
  return m || '';
};
/** The model most of these sessions run on: a row names its own only when it is another one. */
export function usualModel(list) {
  const n = new Map();
  for (const s of list) { const m = modelName(s.model); if (m) n.set(m, (n.get(m) || 0) + 1); }
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([m]) => m)[0] || '';
}
export function modelNote(s) {
  const m = String(s.model || '').toLowerCase(), out = [];
  if (s.parentId && m.includes('fable')) out.push('A worker on Fable: workers should run on Opus or Sonnet.');
  if (m.includes('5-5')) out.push('Runs on a 5.5 model: 5.6 is the one to use.');
  return out.join(' ');
}

// ---------- answers you have not looked at yet ----------
// localStorage "hub-seen": { at, ids: { <session id>: <time of the newest answer seen> } }, ids and times only. `at` is
// the first use ever: everything up to it counts as seen. Read again on every poll, so two windows agree.
const KEY = 'hub-seen', MAX = 300;
let mem = null; // { at, ids: Map }
let live = new Set();
function read() {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (o && Number.isFinite(o.at) && o.ids && typeof o.ids === 'object') mem = { at: o.at, ids: new Map(Object.entries(o.ids).filter(([, t]) => Number.isFinite(t))) };
  } catch (e) { noStore(e); } // what this page knows stays
}
function write() {
  if (mem.ids.size > MAX) {
    // the ones no longer running go first, then the oldest; a running one that goes stays seen through `at`
    const old = [...mem.ids].sort((a, b) => live.has(a[0]) - live.has(b[0]) || a[1] - b[1]).slice(0, mem.ids.size - MAX);
    for (const [id, t] of old) { mem.ids.delete(id); if (live.has(id)) mem.at = Math.max(mem.at, t); }
  }
  try { localStorage.setItem(KEY, JSON.stringify({ at: mem.at, ids: Object.fromEntries(mem.ids) })); } catch (e) { noStore(e); }
}
const at = (s) => (s && Number(s.answeredAt)) || 0;
/** Up to which time this session's answers have been seen. */
export const seenAt = (id) => (mem ? Math.max(mem.ids.get(id) || 0, mem.at) : Infinity);
export const isUnread = (s) => at(s) > seenAt(s.id);
export function markSeen(id, ms) {
  if (!mem || !id || !(ms > seenAt(id))) return;
  read();
  if (!(ms > seenAt(id))) return;
  mem.ids.set(id, ms);
  write();
}
/** With every list of sessions read: the open one is always seen. `now`: when the hub made the list. */
export function syncSeen(sessions, openId, now) {
  read();
  live = new Set(sessions.map((s) => s.id));
  if (!mem) {
    if (!sessions.some((s) => at(s) > 0)) return; // an older hub: the first use is still to come
    mem = { at: Number(now) || Date.now(), ids: new Map() };
    write();
  }
  if (openId) markSeen(openId, at(sessions.find((s) => s.id === openId)));
}
