// GET /api/project (G15): one project as the board and /api/tokens name it.
import { dayOf, mainFolder } from './tokens-store.js';
import { readDoc } from './sessions/docs.js';
import { namer, dirOf, baseName, shown, noFigures, addFigures, kept } from './report-bits.js';

const DAY = 86400000;
const ENDED_DAYS = 7;
const ENDED_ROWS = 20;
const LOOK_DAYS = 30; // Claude Code keeps a history this long
const KEEP_MS = 60000;
const RECAP_LOOKS = 60;

export function createProjectReport({ sessions, tokens, now }) {
  const listing = kept(KEEP_MS, now, () => sessions.listHistories({ since: now() - LOOK_DAYS * DAY }));
  const counted = kept(10000, now, (from) => tokens.query('project', { from }));
  const dirs = new Map(); // folder under `projects` -> where its sessions run, once one of them has said so

  /** Every folder with a history, with its real path where that is not already known. */
  async function folders(histories, names) {
    const out = [];
    for (const h of histories) {
      const dir = h.dir.toLowerCase();
      if (names.has(dir)) continue;
      let cwd = dirs.get(dir);
      if (cwd === undefined) {
        cwd = (await sessions.lookAtSession(h))?.cwd || '';
        if (cwd) dirs.set(dir, cwd);
      }
      if (cwd) {
        names.add(dir);
        out.push({ dir: h.dir, cwd });
      }
    }
    return out;
  }

  return {
    /** `live`: the board's sessions. Returns `{ choices }` for a name two folders have, null for a name none has. */
    async get(name, live) {
      const t = now();
      const count = await counted(dayOf(t, 6));
      const histories = typeof sessions.listHistories === 'function' ? await listing('all') : [];
      const known = new Set((count?.folders || []).map((f) => f.name.toLowerCase()));
      const seen = live.filter((s) => s.cwd).map((s) => ({ dir: dirOf(s.cwd), cwd: s.cwd }));
      for (const s of seen) known.add(s.dir);
      const found = [...seen, ...await folders(histories, known)];
      const nameOf = namer(count?.folders || [], found);

      // every project by its key, with the plain names that lead to it
      const projects = new Map();
      for (const { name: dir, path: cwd } of [...(count?.folders || []), ...found.map((f) => ({ name: f.dir, path: f.cwd }))]) {
        const p = nameOf(dir);
        let entry = projects.get(p.key);
        if (!entry) projects.set(p.key, entry = { ...p, main: '', plain: new Set(), worktrees: new Set() });
        const main = mainFolder(cwd);
        if (!entry.main && dirOf(main) === p.key) entry.main = main;
        entry.plain.add(baseName(main).toLowerCase());
        if (main !== cwd) entry.worktrees.add(baseName(cwd).toLowerCase()); // the board names a worktree's session after it
      }
      const want = name.toLowerCase();
      let hits = [];
      for (const how of [(p) => p.label.toLowerCase() === want, (p) => p.plain.has(want), (p) => p.worktrees.has(want)]) {
        hits = [...projects.values()].filter(how);
        if (hits.length) break;
      }
      if (hits.length > 1) return { choices: hits.map((p) => p.label).sort() };
      const hit = hits[0];
      if (!hit) return null;

      const mine = (dir) => nameOf(dir).key === hit.key;
      const running = live.filter((s) => mine(dirOf(s.cwd)));
      const liveIds = new Set(running.map((s) => String(s.id).toLowerCase()));
      const own = histories.filter((h) => mine(h.dir));
      const accounts = tokens.accounts();

      const ended = [];
      let recap = null;
      let looks = 0;
      const newer = (s) => {
        if (s?.recap && (!recap || s.recap.at > recap.at)) recap = { at: s.recap.at, sessionId: s.id, text: s.recap.text };
      };
      for (const h of own) { // newest first
        const listed = ended.length < ENDED_ROWS && h.mtimeMs >= t - ENDED_DAYS * DAY && !liveIds.has(h.id);
        // no history changed before the newest recap was written can hold a newer one
        const recapOpen = looks < RECAP_LOOKS && (!recap || h.mtimeMs > recap.at);
        if (!listed && !recapOpen) continue;
        const s = await sessions.lookAtSession(h, { accounts });
        looks++;
        if (!s) continue;
        newer(s);
        if (listed && s.endedAt >= t - ENDED_DAYS * DAY) {
          ended.push(s);
        }
      }

      let week = null;
      if (count?.ready) {
        week = noFigures();
        for (const r of count.rows) if (mine(r.folder)) addFigures(week, r);
      }
      const doc = hit.main ? await readDoc(hit.main, 'HANDOFF.md') : null;
      return {
        project: hit.label,
        folder: hit.main ? shown(hit.main) : '',
        live: running.map((s) => s.id),
        ended: ended.sort((a, b) => b.endedAt - a.endedAt),
        recap,
        tokens: week ? { week } : null,
        handoff: doc ? { at: doc.at } : null,
      };
    },
  };
}
