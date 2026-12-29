// What the live sessions started, and what it takes (G38, G39). Read only: nothing is ever ended. One look at the
// processes is shared by everyone who asks within a few seconds; nothing is looked at unless a page asks.
import os from 'node:os';
import { redact } from './sessions/redact.js';

const WHAT_RE = /^[\w .()[\]-]{1,80}\.(js|mjs|cjs|ts|py|pyw|ps1|sh|bat|cmd|jar|rb|lua|luau|exe)$/i;
const PER_FAMILY = 100;

/** The script's file name as the query gave it, checked once more: anything else is left out. */
export const cleanWhat = (v) => (typeof v === 'string' && WHAT_RE.test(v) && redact(v) === v ? v : '');

const tenth = (n) => Math.round(Math.min(100, Math.max(0, n)) * 10) / 10;

/** `table`: readProcessTable's answer; `sessions`: the board's rows. */
export function buildReport(table, sessions, { hubPid, cores }) {
  const all = table.procs.filter((p) => p && Number.isInteger(p.pid));
  const byPid = new Map(all.map((p) => [p.pid, p]));
  const children = new Map();
  for (const p of all) {
    if (!children.has(p.ppid)) children.set(p.ppid, []);
    children.get(p.ppid).push(p);
  }
  const share = (ticks) => (ticks / 10000 / (table.ms * cores)) * 100; // ticks of 100 ns
  const isClaude = (p) => String(p.name).toLowerCase() === 'claude.exe';
  const rootOf = (s) => {
    const p = byPid.get(s.pid);
    return p && isClaude(p) ? p : null;
  };
  const roots = new Set(sessions.map((s) => rootOf(s)?.pid).filter(Boolean));
  const taken = new Set();
  const row = (p) => ({
    pid: p.pid,
    name: redact(String(p.name)).slice(0, 100),
    what: p.pid === hubPid ? 'Relay' : isClaude(p) ? 'Claude' : cleanWhat(p.what),
    cpu: tenth(share(p.ticks)),
    bytes: p.bytes,
    startedAt: p.started,
  });

  const families = [];
  for (const s of sessions) {
    const root = rootOf(s);
    if (!root || taken.has(root.pid)) continue;
    const members = [root];
    taken.add(root.pid);
    for (let i = 0; i < members.length; i++) {
      const parent = members[i];
      for (const c of children.get(parent.pid) || []) {
        // Windows gives an id out again: a "child" older than its parent belonged to whoever had the id before
        if (taken.has(c.pid) || roots.has(c.pid) || !parent.started || !(c.started >= parent.started)) continue;
        taken.add(c.pid);
        members.push(c);
      }
    }
    families.push({
      sessionId: s.id,
      title: redact(typeof s.title === 'string' ? s.title : ''),
      accountLabel: typeof s.accountLabel === 'string' ? s.accountLabel : null,
      cpu: tenth(share(members.reduce((n, p) => n + p.ticks, 0))),
      bytes: members.reduce((n, p) => n + p.bytes, 0),
      processes: members.map(row).sort((a, b) => b.cpu - a.cpu || b.bytes - a.bytes).slice(0, PER_FAMILY),
    });
  }
  families.sort((a, b) => b.cpu - a.cpu || b.bytes - a.bytes);
  const rest = all.filter((p) => !taken.has(p.pid));
  return {
    cpu: tenth(share(all.reduce((n, p) => n + p.ticks, 0))),
    families,
    other: { cpu: tenth(share(rest.reduce((n, p) => n + p.ticks, 0))), bytes: rest.reduce((n, p) => n + p.bytes, 0) },
  };
}

export function createProcessReport({
  fetchTable, keepMs = 10000, now = () => Date.now(), hubPid = process.pid, cores = os.availableParallelism(),
  memory = () => ({ used: os.totalmem() - os.freemem(), total: os.totalmem() }),
}) {
  let hit = null; // { promise, at: null while it is read }
  function look() {
    if (hit && (hit.at === null || now() - hit.at < keepMs)) return hit.promise;
    const made = { at: null };
    made.promise = Promise.resolve().then(fetchTable).then((table) => {
      made.at = now();
      return { table, at: made.at, memory: memory() };
    });
    made.promise.catch(() => { if (hit === made) hit = null; }); // the next one tries again
    hit = made;
    return made.promise;
  }
  return {
    /** `{ at, cpu, memory, families, other }`; rejects when the processes cannot be read. */
    async get(sessions) {
      const got = await look();
      const { cpu, families, other } = buildReport(got.table, sessions, { hubPid, cores });
      return { at: got.at, cpu, memory: got.memory, families, other };
    },
  };
}
