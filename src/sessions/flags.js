import { redact } from './redact.js';

// Flag rules: pure functions of a parsed transcript state and `now`.
export const CONTEXT_LIMIT = 240000;
export const WORKING_WINDOW_MS = 45 * 1000;
export const TOOL_OPEN_NEEDS_MS = 120 * 1000;
export const STUCK_MS = 10 * 60 * 1000;
export const NEAR_FULL_RATIO = 0.8;

const QUESTION_TOOLS = new Set(['AskUserQuestion']);
// Tools that legitimately run for minutes without output.
const LONG_TOOLS = new Set(['Task', 'Agent', 'Workflow', 'Monitor']);

const ENDS_WITH_QUESTION = /\?[\s"'\u201d\u2019)\]*_`]*$/;

export function endsWithQuestion(text) {
  return typeof text === 'string' && ENDS_WITH_QUESTION.test(text.trim());
}

export function lastQuestion(text) {
  const paras = String(text || '').trim().split(/\n\s*\n/);
  const q = redact((paras[paras.length - 1] || '').trim().slice(-20000)); // redact, then cut
  return q.length > 300 ? q.slice(-300) : q;
}

// A turn is "mid-turn" while the model or a tool still owes the next line.
export function isMidTurn(state) {
  const m = state.lastMain;
  if (!m) return false;
  if (m.role === 'user' || m.role === 'toolresult') return true;
  if (m.role === 'assistant') return !m.stop || m.stop === 'tool_use';
  return false; // interrupted
}

export function computeFlag(state, ctx) {
  const now = ctx.now;
  const limit = ctx.contextLimit || CONTEXT_LIMIT;
  const lastWrite = Math.max(ctx.mtimeMs || 0, state.lastTs || 0);
  const quietMs = Math.max(0, now - lastWrite);
  const open = state.openTools || [];
  const nearFull = (state.contextTokens || 0) > limit * NEAR_FULL_RATIO;
  const fullNote = nearFull ? `; context ${Math.round(((state.contextTokens || 0) / limit) * 100)}% full` : '';

  // needs_you
  const qTool = open.find((t) => QUESTION_TOOLS.has(t.name));
  if (qTool) {
    return { flag: 'needs_you', need: 'box', flagReason: `question tool open${fullNote}`, question: qTool.question || 'Waiting for your answer' };
  }
  const slow = open
    .filter((t) => !LONG_TOOLS.has(t.name) && now - t.at > TOOL_OPEN_NEEDS_MS)
    .sort((a, b) => a.at - b.at)[0];
  if (slow) {
    const ms = now - slow.at;
    const time = `${Math.floor(ms / 60000)} min`; // always over TOOL_OPEN_NEEDS_MS
    return { flag: 'needs_you', need: 'slow', flagReason: `${slow.name} open ${time} with no output${fullNote}`, question: `${slow.name} has run ${time} with no output: it may be waiting on a prompt.` };
  }
  const m = state.lastMain;
  if (m && m.role === 'assistant' && m.stop && m.stop !== 'tool_use' && endsWithQuestion(state.turnText)) {
    return { flag: 'needs_you', need: 'question', flagReason: `last reply ends in a question${fullNote}`, question: lastQuestion(state.turnText) };
  }

  const mid = isMidTurn(state);
  // waiting for its own subagents, which are still writing: quiet, not stuck
  const waiting = ctx.subagents > 0 && open.some((t) => LONG_TOOLS.has(t.name));
  if (mid && quietMs > (ctx.stuckMs || STUCK_MS) && !waiting) {
    return { flag: 'stuck', need: null, flagReason: `mid-turn, nothing for ${Math.round(quietMs / 60000)} min${fullNote}`, question: null };
  }
  if (nearFull) {
    if (quietMs <= WORKING_WINDOW_MS || open.length || mid) {
      return { flag: 'working', need: null, flagReason: `context ${Math.round(((state.contextTokens || 0) / limit) * 100)}% full`, question: null };
    }
    return { flag: 'near_full', need: null, flagReason: `context ${Math.round(((state.contextTokens || 0) / limit) * 100)}% full`, question: null };
  }
  if (quietMs <= WORKING_WINDOW_MS) return { flag: 'working', need: null, flagReason: 'history written in the last 45 s', question: null };
  if (open.length) return { flag: 'working', need: null, flagReason: `${open[0].name} running`, question: null };
  if (mid) return { flag: 'working', need: null, flagReason: 'mid-turn', question: null };
  return { flag: 'idle', need: null, flagReason: 'turn finished', question: null };
}
