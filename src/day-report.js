// GET /api/day (G44): what happened on one local day.
import { dayOf } from './tokens-store.js';
import { namer, dirOf, noFigures, addFigures, shown, kept } from './report-bits.js';

export const DAYS_BACK = 30;
const KEEP_MS = 30000;
const FINISHED_MAX = 200;
const LATE_MAX = 200; // without the count: how many histories changed after the day are looked at
const EDIT_BYTES = 64 * 1024 * 1024; // read for the edited files of one day, at most
const turn = () => new Promise((r) => setImmediate(r));

/** The first moment of the local day and of the next one (23 or 25 hours apart when the clocks change), or null. */
export function dayBounds(date, now) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const from = new Date(y, mo - 1, d).getTime();
  if (dayOf(from) !== date || date > dayOf(now) || date < dayOf(now, DAYS_BACK)) return null;
  return { from, to: new Date(y, mo - 1, d + 1).getTime() };
}

export function createDayReport({ sessions, tokens, audit, now }) {
  /** What does not depend on who runs right now is kept a short while: the count, and the histories changed since. */
  const read = kept(KEEP_MS, now, async (date) => {
    const bounds = dayBounds(date, now());
    const count = await tokens.query('day', { date });
    const histories = typeof sessions.listHistories === 'function' ? await sessions.listHistories({ since: bounds.from }) : [];
    return { count, histories, ...bounds };
  });

  async function get(date, live) {
    const { count, histories, from, to } = await read(date);
    const complete = Boolean(count?.ready && count.completeSince && count.completeSince <= date);
    const rows = count?.rows || [];
    const later = new Set(count?.later || []);
    const active = new Set(rows.map((r) => r.sid));
    const running = new Map(live.map((s) => [String(s.id).toLowerCase(), s]));
    const byId = new Map(histories.map((h) => [h.id, h]));
    const accounts = tokens.accounts();

    // ended that day: its last words are in it. A reply counted on a later day rules a session out unread.
    const finished = [];
    const inDay = [];
    const after = [];
    for (const h of [...histories].reverse()) { // the oldest first: those changed during the day
      if (running.has(h.id) || later.has(h.id)) continue;
      if (h.mtimeMs < to) inDay.push(h);
      else if (!complete || active.has(h.id)) after.push(h);
    }
    for (const h of [...inDay, ...after.slice(0, LATE_MAX)]) {
      if (finished.length >= FINISHED_MAX) break;
      const s = await sessions.lookAtSession(h, { accounts });
      if (s && s.endedAt >= from && s.endedAt < to) finished.push({ h, s });
      await turn();
    }

    const today = date === dayOf(now());
    // of a past day only the count knows who else worked and went on; without it a list cut short leaves some out too
    const allSeen = complete || (today && finished.length < FINISHED_MAX && after.length <= LATE_MAX);
    const liveToday = [...running].filter(([id, s]) => active.has(id) || (s.lastActivityAt >= from && s.lastActivityAt < to));
    const found = [...finished.map((f) => ({ dir: f.h.dir, cwd: f.s.cwd })), ...liveToday.map(([, s]) => ({ dir: dirOf(s.cwd), cwd: s.cwd }))];
    const nameOf = namer(count?.folders || [], found);
    const projects = new Map();
    const projectOf = (dir) => {
      const p = nameOf(dir);
      let entry = projects.get(p.key);
      if (!entry) projects.set(p.key, entry = { project: p.label, finished: [], live: [], tokens: noFigures(), worked: new Set() });
      return entry;
    };
    for (const { h, s } of finished) {
      const p = projectOf(h.dir);
      p.finished.push({ id: s.id, title: s.title, endedAt: s.endedAt, recap: s.recap });
      p.worked.add(h.id);
    }
    for (const [id, s] of liveToday) {
      const p = projectOf(s.cwd ? dirOf(s.cwd) : byId.get(id)?.dir || '');
      p.live.push(s.id);
      p.worked.add(id);
    }
    for (const r of rows) { // also the ones that worked that day and ended later
      const p = projectOf(r.folder);
      addFigures(p.tokens, r);
      if (r.sid) p.worked.add(r.sid);
    }

    // the edited files: only where every session of the project that day can be read back that far
    const budget = { bytes: EDIT_BYTES };
    const out = [];
    for (const p of projects.values()) {
      let files = allSeen && typeof sessions.editedFiles === 'function' ? new Set() : null;
      for (const id of p.worked) {
        if (!files) break;
        const h = byId.get(id) || await sessions.findHistory(id);
        const edited = h ? await sessions.editedFiles(h, from, to, budget) : null;
        if (!edited) files = null;
        else for (const f of edited) files.add(f);
        await turn();
      }
      out.push({ project: p.project, finished: p.finished.sort((a, b) => b.endedAt - a.endedAt), live: p.live, files: files ? files.size : null,
        tokens: complete ? p.tokens : null });
    }
    out.sort((a, b) => (b.tokens?.output || 0) - (a.tokens?.output || 0) || b.finished.length - a.finished.length || shown(a.project).localeCompare(shown(b.project)));

    const n = audit.countBetween(['reply_queued', 'reply_due', 'prompt_decided'], from, to);
    return { date, projects: out, answers: n.reply_queued + n.reply_due + n.prompt_decided };
  }

  return { get };
}
