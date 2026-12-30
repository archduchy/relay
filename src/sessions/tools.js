// Which Roblox Studio or Blender a session has worked in: a follower reducer. A call counts once its result says it did
// not fail; listing the Studios or reading documentation is not use. Sidechain lines count: an agent's calls are its
// session's.
import { safeLine } from './transcript.js';
import { notJson } from '../warn.js';

export const USE_WINDOW_MS = 60 * 60 * 1000;
const MAX_PENDING = 50;
const MAX_NAMES = 50;
const MAX_TOOLS = 10;
const ID_RE = /^[\w.:-]{1,80}$/;
const ROBLOX = /^mcp__(?:Roblox_Studio|roblox[-_]studio)__(.+)$/i;
const ROBLOX_NOT_USE = new Set(['list_roblox_studios', 'list_roblox_skills', 'get_roblox_skill', 'get_best_practices', 'http_get']);
// `_for_cli` starts a Blender of its own on a file: not the one that is open
const BLENDER = /^mcp__blender__(?!.*(?:_for_cli$|_docs$))(?!get_python_api_docs$).+$/i;

function useOf(name, input) {
  const r = ROBLOX.exec(name);
  if (r) {
    const id = input?.studio_id;
    return !ROBLOX_NOT_USE.has(r[1]) && typeof id === 'string' && ID_RE.test(id) ? { kind: 'roblox', id } : null;
  }
  return BLENDER.test(name) ? { kind: 'blender', id: 'blender' } : null;
}

function learnNames(state, content) {
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((b) => (b?.type === 'text' ? b.text : '')).join('') : '';
  if (!text || text.length > 100_000) return;
  let list;
  try { list = JSON.parse(text)?.studios; } catch (err) { notJson(err); return; }
  for (const s of Array.isArray(list) ? list.slice(0, MAX_NAMES) : []) {
    if (typeof s?.id !== 'string' || !ID_RE.test(s.id)) continue;
    const name = typeof s.name === 'string' && s.name ? safeLine(s.name, 80) : Number.isSafeInteger(s.placeId) && s.placeId > 0 ? `Place ${s.placeId}` : null;
    if (name) state.names.set(s.id, name);
    if (state.names.size > MAX_NAMES) state.names.delete(state.names.keys().next().value);
  }
}

export const toolsReducer = {
  init: () => ({ uses: new Map(), names: new Map(), calls: new Map() }),
  line(state, entry) {
    const content = entry.message?.content;
    if (!Array.isArray(content)) return;
    for (const b of content) {
      if (entry.type === 'assistant' && b?.type === 'tool_use' && b.id) {
        const name = String(b.name);
        const use = /__list_roblox_studios$/.test(name) ? { list: true } : useOf(name, b.input);
        if (!use) continue;
        state.calls.set(b.id, { ...use, at: Date.parse(entry.timestamp || '') || 0 });
        if (state.calls.size > MAX_PENDING) state.calls.delete(state.calls.keys().next().value);
      } else if (entry.type === 'user' && b?.type === 'tool_result') {
        const call = state.calls.get(b.tool_use_id);
        if (!call) continue;
        state.calls.delete(b.tool_use_id);
        if (b.is_error) continue;
        if (call.list) learnNames(state, b.content);
        else {
          const key = `${call.kind}\n${call.id}`;
          const at = Math.max(Date.parse(entry.timestamp || '') || call.at, state.uses.get(key)?.lastAt || 0);
          state.uses.set(key, { kind: call.kind, id: call.id, lastAt: at });
        }
      }
    }
  },
};

/** `list`: [{ id, states: [the session's own tools state, its agents'] }] -> Map id -> [{ kind, id, name, lastAt, shared }]. */
export function toolUses(list, now) {
  const names = new Map(); // one Studio has one name, whoever listed it
  for (const s of list) for (const st of s.states) for (const [id, name] of st?.names || []) names.set(id, name);
  const users = new Map(); // kind and id -> session ids
  const mine = list.map((s) => {
    const uses = new Map();
    for (const st of s.states) {
      for (const [key, u] of st?.uses || []) {
        if (now - u.lastAt <= USE_WINDOW_MS && !(uses.get(key)?.lastAt >= u.lastAt)) uses.set(key, u);
      }
    }
    for (const key of uses.keys()) users.set(key, [...(users.get(key) || []), s.id]);
    return { id: s.id, uses };
  });
  return new Map(mine.map(({ id, uses }) => [id, [...uses].sort((a, b) => b[1].lastAt - a[1].lastAt).slice(0, MAX_TOOLS).map(([key, u]) => ({
    kind: u.kind, id: u.id, name: u.kind === 'blender' ? 'Blender' : names.get(u.id) || 'Studio', lastAt: u.lastAt,
    shared: users.get(key).filter((other) => other !== id),
  }))]));
}
