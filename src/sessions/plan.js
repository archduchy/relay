// The step list a session keeps (a follower reducer), from the calls of the plan tools. A call counts once its result
// is in and was not an error. Item texts are redacted as they are taken in.
import { safeLine } from './transcript.js';
import { notJson } from '../warn.js';

const ITEM_CHARS = 200;
const CURRENT_CHARS = 120;
const DETAIL_ITEMS = 30;
const MAX_ITEMS = 200;
const MAX_PENDING = 50;
const STATUSES = new Set(['pending', 'in_progress', 'completed']);
const PLAN_TOOL = /(update_plan|wrap_up)$|^(TodoWrite|TaskCreate|TaskUpdate)$/;

// some calls carry their lists as JSON text
function list(v) {
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch (err) { notJson(err); return null; }
  }
  return Array.isArray(v) ? v : null;
}

function item(raw, id = null) {
  const text = typeof raw === 'string' ? raw : raw?.content ?? raw?.subject ?? raw?.text;
  if (typeof text !== 'string' || !text.trim()) return null;
  return { id, text: safeLine(text, ITEM_CHARS), status: STATUSES.has(raw?.status) ? raw.status : 'pending' };
}

function updatePlan(state, input) {
  const items = list(input.items);
  if (items) state.items = items.slice(0, MAX_ITEMS).map((i) => item(i)).filter(Boolean);
  if (input.advance === true || input.advance === 'true') {
    const current = state.items.find((i) => i.status === 'in_progress');
    if (current) current.status = 'completed';
    const next = state.items.find((i) => i.status === 'pending');
    if (next) next.status = 'in_progress';
  }
  for (const n of list(input.done) || []) {
    const i = state.items[Number(n) - 1];
    if (i) i.status = 'completed';
  }
  const start = state.items[Number(input.start) - 1];
  if (start) start.status = 'in_progress';
}

function apply(state, name, input, result) {
  if (name.endsWith('update_plan')) return updatePlan(state, input);
  if (name.endsWith('wrap_up')) {
    if (input.blocked === true || input.blocked === 'true') return undefined; // stopped, not done
    for (const i of state.items) i.status = 'completed';
  } else if (name === 'TodoWrite') {
    const todos = list(input.todos);
    if (todos) state.items = todos.slice(0, MAX_ITEMS).map((i) => item(i)).filter(Boolean);
  } else if (name === 'TaskCreate') {
    const made = result.id ?? /#(\d+)/.exec(result.text)?.[1];
    const added = item({ subject: input.subject }, made === undefined ? null : String(made));
    if (!added) return undefined;
    // a list another tool wrote is over once tasks are made
    if (state.items.some((i) => i.id === null)) state.items = state.items.filter((i) => i.id !== null);
    if (state.items.length < MAX_ITEMS) state.items.push(added);
  } else if (name === 'TaskUpdate') {
    const at = state.items.findIndex((i) => i.id !== null && i.id === String(input.taskId));
    if (at === -1) return undefined;
    if (input.status === 'deleted') state.items.splice(at, 1);
    else {
      if (STATUSES.has(input.status)) state.items[at].status = input.status;
      if (typeof input.subject === 'string' && input.subject.trim()) state.items[at].text = safeLine(input.subject, ITEM_CHARS);
    }
  }
  return undefined;
}

function resultText(content) {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map((b) => (typeof b?.text === 'string' ? b.text : '')).join(' ') : '';
}

export const planReducer = {
  init: () => ({ items: [], calls: new Map() }),
  line(state, entry) {
    if (entry.isSidechain) return;
    const content = entry.message?.content;
    if (!Array.isArray(content)) return;
    for (const b of content) {
      if (entry.type === 'assistant' && b?.type === 'tool_use' && b.id && PLAN_TOOL.test(String(b.name))) {
        state.calls.set(b.id, { name: String(b.name), input: b.input || {} });
        if (state.calls.size > MAX_PENDING) state.calls.delete(state.calls.keys().next().value);
      } else if (entry.type === 'user' && b?.type === 'tool_result') {
        const call = state.calls.get(b.tool_use_id);
        if (!call) continue;
        state.calls.delete(b.tool_use_id);
        if (!b.is_error) apply(state, call.name, call.input, { id: entry.toolUseResult?.task?.id, text: resultText(b.content) });
      }
    }
  },
};

/** `{ done, total, current }` for the board, or null when there is no list. */
export function planSummary(state) {
  if (!state?.items.length) return null;
  const now = state.items.find((i) => i.status === 'in_progress')?.text ?? null;
  return {
    done: state.items.filter((i) => i.status === 'completed').length,
    total: state.items.length,
    current: now && now.length > CURRENT_CHARS ? now.slice(0, CURRENT_CHARS - 1) + '\u2026' : now,
  };
}

/** `{ items }` for the detail panel, or null when there is no list. */
export function planDetail(state) {
  if (!state?.items.length) return null;
  return { items: state.items.slice(0, DETAIL_ITEMS).map((i) => ({ text: i.text, status: i.status })) };
}
