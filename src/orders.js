import fs from 'node:fs/promises';
import path from 'node:path';
import { plain, ms, linesOf, missing } from './questions.js';

const STATES = new Set(['asked', 'doing', 'finished', 'dropped']);
const FILE_RE = /^p-[a-z0-9-]{1,60}\.jsonl$/;
const FILES = 60, OPEN = 50, DONE = 10, PROJECTS = 40, WORDS = 2000, SHORT = 300, NAME = 120;
const SESSION_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CLAIM = 600; // seconds a place is kept for the next in line, as in the link
export const THINGS = { blender: 'Blender', memory: 'a job that needs much memory', 'test-line': 'a long test round' };

const session = (s) => (typeof s === 'string' && SESSION_RE.test(s) ? s : null);
async function readPlain(file, max) {
  const st = await fs.lstat(file);
  if (!st.isFile()) throw new Error('not a plain file');
  if (st.size > max) throw new Error('too big');
  return { sig: st.size + ':' + st.mtimeMs, read: () => fs.readFile(file, 'utf8') };
}

/** The orders of one file as they stand: the newest `set` counts. Newest change first. */
export function ordersOf(text, bad = () => {}) {
  const all = new Map();
  for (const r of linesOf(text, bad)) {
    if (typeof r.id !== 'string') continue;
    if (r.do === 'add') { if (!all.has(r.id) && typeof r.words === 'string' && r.words.trim()) all.set(r.id, { ...r, state: STATES.has(r.state) ? r.state : 'asked', changed: ms(r.at) ?? 0, note: '' }); }
    else if (r.do === 'set' && STATES.has(r.state)) { const o = all.get(r.id); if (o) Object.assign(o, { state: r.state, changed: ms(r.at) ?? 0, note: r.note, by: r.by }); }
  }
  return [...all.values()].reverse().sort((a, b) => b.changed - a.changed);
}

/** The tickets as they stand at `at` (seconds): the same reckoning as `tickets()` in the link. */
export function ticketsAt(list, at) {
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  const every = (Array.isArray(list) ? list : []).filter((t) => t && typeof t === 'object' && Object.hasOwn(THINGS, t.thing) && num(t.asked) && num(t.minutes) && num(t.free) && (!t.start || num(t.start)));
  const out = [];
  for (const thing of Object.keys(THINGS)) {
    let free = 0, held = false;
    for (const t of every.filter((x) => x.thing === thing).sort((a, b) => Number(!a.start) - Number(!b.start) || a.asked - b.asked)) {
      if (t.start) {
        const end = t.start + t.minutes * 60;
        if (end <= at) { free = Math.max(free, end); continue; }
        held = true;
        out.push({ ...t, state: 'has', until: end });
      } else if (held) out.push({ ...t, state: 'waits', until: null });
      else {
        const since = Math.max(free, t.asked, t.free);
        if (since + CLAIM <= at) { free = since + CLAIM; continue; }
        held = true;
        out.push({ ...t, state: 'next', until: since + CLAIM });
      }
    }
  }
  return out;
}

/** `dir`: the folder of order files, `queue`: the ticket file; null: not looked at. */
export function createOrders({ dir = null, queue = null, fileBytes } = {}, { now = () => Date.now(), warn = () => {} } = {}) {
  const said = new Map(); // file -> what was said of it, so that each is said once
  const unread = (name, err) => { const why = err.code || err.message; if (said.get(name) !== why) warn(`warning: ${name} could not be read (${why})`); said.set(name, why); };
  let kept = new Map(); // file -> { sig, orders }
  async function projects() {
    if (!dir) return null;
    let names;
    try {
      if (!(await fs.lstat(dir)).isDirectory()) throw new Error('not a folder');
      names = (await fs.readdir(dir)).filter((n) => FILE_RE.test(n)).sort();
    } catch (err) {
      if (missing(err)) return null;
      unread('orders', err);
      return { projects: [], trouble: 1 };
    }
    if (names.length > FILES) { unread('orders', new Error(`more than ${FILES} projects`)); names.length = FILES; }
    const next = new Map(), out = [];
    let trouble = 0;
    for (const n of names) {
      try {
        const f = await readPlain(path.join(dir, n), fileBytes), had = kept.get(n);
        next.set(n, had && had.sig === f.sig ? had : { sig: f.sig, orders: ordersOf(await f.read(), (c) => warn(`warning: ${n}: ${c} damaged ${c === 1 ? 'line' : 'lines'} left out`)) });
        said.delete(n);
      } catch (err) { if (!missing(err)) { unread(n, err); trouble++; } continue; }
      const { orders } = next.get(n), open = orders.filter((o) => o.state === 'asked' || o.state === 'doing'), done = orders.filter((o) => o.state === 'finished' || o.state === 'dropped');
      if (!orders.length) continue;
      const view = (o) => ({ id: plain(o.id, 20), state: o.state, words: plain(o.words, WORDS), at: ms(o.said / 1000) ?? ms(o.at), changedAt: o.changed || null, note: plain(o.note, SHORT) || null, session: session(o.by) });
      out.push({
        project: plain(orders[0].project, NAME).replace(/\s+/g, ' ') || n.slice(2, -6), changedAt: orders[0].changed || null,
        asked: open.filter((o) => o.state === 'asked').length, doing: open.filter((o) => o.state === 'doing').length, finished: done.filter((o) => o.state === 'finished').length, dropped: done.filter((o) => o.state === 'dropped').length,
        orders: [...open.slice(0, OPEN), ...done.slice(0, DONE)].map(view),
      });
    }
    kept = next;
    out.sort((a, b) => Number(!!(b.asked + b.doing)) - Number(!!(a.asked + a.doing)) || (b.changedAt || 0) - (a.changedAt || 0));
    return { projects: out.slice(0, PROJECTS), trouble };
  }
  async function line() {
    if (!queue) return null;
    let d;
    try { d = JSON.parse(await (await readPlain(queue, fileBytes)).read()); } catch (err) { if (missing(err)) return null; unread('queue.json', err); return { trouble: 1, queue: [] }; }
    said.delete('queue.json');
    return { trouble: 0, queue: ticketsAt(d?.tickets, now() / 1000).slice(0, 60).map((t) => ({ thing: t.thing, label: THINGS[t.thing], state: t.state, until: ms(t.until), for: plain(t.for, SHORT) || null, session: session(t.session) })) };
  }
  return {
    async view() {
      const [p, q] = [await projects(), await line()];
      return { on: !!(p || q), projects: p?.projects ?? [], queue: q?.queue ?? [], ...((p?.trouble || q?.trouble) ? { trouble: true } : {}) };
    },
  };
}
