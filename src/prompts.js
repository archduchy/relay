import crypto from 'node:crypto';
import { redact } from './sessions/redact.js';
import { PromptHistory } from './prompt-history.js';
import { warnOnce } from './warn.js';

export const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const TOOL_NAME_RE = /^[A-Za-z0-9_.:-]{1,200}$/;
export const PROMPT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PERMISSION_MODE_RE = /^[A-Za-z]{1,40}$/;
const NOT_PERMISSION = new Set(['AskUserQuestion', 'ExitPlanMode']); // a question is PreToolUse; plan approval is never held

const DENY_MESSAGE = 'Denied by the owner from Relay.';

// Shown as a visible ⟦U+XXXX⟧: controls other than \n and \t, format characters (bidi, zero-width),
// line/paragraph separators, every space other than U+0020, private use, unassigned, lone surrogates,
// variation selectors, the Hangul fillers and U+034F, every Default_Ignorable_Code_Point (Khmer
// U+17B4/5, Mongolian U+180B–U+180F, musical U+1D173–U+1D17A, ...), and the blanks that are not
// ignorable but still draw nothing: U+2800 (braille blank), U+1D159, U+16FE4. Also U+27E6 "⟦"
// itself, so text can never pass for one of the hub's own markers.
const INVISIBLE_SRC = '(?![\\n\\t ])[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\p{Zs}\\p{Co}\\p{Cn}\\p{Cs}\\p{Default_Ignorable_Code_Point}\\u{FE00}-\\u{FE0F}\\u{E0100}-\\u{E01EF}\\u034F\\u115F\\u1160\\u3164\\uFFA0\\u2800\\u{1D159}\\u{16FE4}\\u27E6]';
const INVISIBLE = new RegExp(INVISIBLE_SRC, 'gu');
const UNSAFE_TYPED = new RegExp(INVISIBLE_SRC, 'u');

export function makeVisible(s) {
  return s.replace(INVISIBLE, (c) => `⟦U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟧`);
}

/** 12 or more markers from makeVisible in a row become one `⟦N hidden characters⟧`. Runs after makeVisible. */
export function markHiddenRuns(s) {
  return s.replace(/(?:⟦U\+[0-9A-F]{4,6}⟧){12,}/g, (m) => `⟦${m.split('⟧').length - 1} hidden characters⟧`);
}

/**
 * Long blank stretches that could push text out of sight: 3 or more line breaks with only spaces
 * or tabs between them become one line `⟦N blank lines⟧`; 12 or more spaces/tabs in a row become
 * `⟦N spaces⟧`. Runs after makeVisible, so every character left on a "blank" line is a space or tab.
 */
export function markBlankRuns(s) {
  const lines = s.split('\n');
  if (lines.length >= 4) {
    const out = [];
    let i = 0;
    while (i < lines.length) {
      if (!/^[ \t]*$/.test(lines[i])) { out.push(lines[i]); i++; continue; }
      let j = i;
      while (j < lines.length && /^[ \t]*$/.test(lines[j])) j++;
      const k = j - i; // blank lines in this run
      const breaks = k + 1 - (i === 0 ? 1 : 0) - (j === lines.length ? 1 : 0);
      if (breaks >= 3) out.push(`⟦${k} blank lines⟧`);
      else for (let n = i; n < j; n++) out.push(lines[n]);
      i = j;
    }
    s = out.join('\n');
  }
  return s.replace(/[ \t]{12,}/g, (m) => `⟦${m.length} spaces⟧`);
}

/** Redact, make visible, mark blank runs; reports whether redaction changed anything. */
function cleanShown(s) {
  const r = redact(s);
  return { text: markBlankRuns(markHiddenRuns(makeVisible(r))), masked: r !== s };
}

function clipChars(s, n) {
  if (s.length <= n) return s;
  let out = s.slice(0, Math.max(0, n));
  if (/[\uD800-\uDBFF]$/.test(out)) out = out.slice(0, -1);
  return out;
}

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function ownerText(v, max) {
  if (typeof v !== 'string') return null;
  const t = v.replace(/[\u00A0\u202F]/g, ' ').trim();
  if (t.length > max) return null;
  if (UNSAFE_TYPED.test(t)) throw new PromptError(400, 'bad_text');
  return t;
}

// Limits on question boxes (not in the spec; a box over them is not held and shows at the PC).
export const QUESTION_LIMITS = { questionChars: 2000, headerChars: 200, labelChars: 500, descriptionChars: 2000 };
const Q = QUESTION_LIMITS;

/** Checks `toolInput.questions`; returns the raw questions or null. */
export function validQuestions(toolInput) {
  if (!isObj(toolInput) || !Array.isArray(toolInput.questions)) return null;
  const qs = toolInput.questions;
  if (qs.length < 1 || qs.length > 4) return null;
  const texts = new Set();
  for (const q of qs) {
    if (!isObj(q)) return null;
    if (typeof q.question !== 'string' || !q.question.trim() || q.question.length > Q.questionChars) return null;
    if (texts.has(q.question)) return null;
    texts.add(q.question);
    if (q.header !== undefined && (typeof q.header !== 'string' || q.header.length > Q.headerChars)) return null;
    if (q.multiSelect !== undefined && typeof q.multiSelect !== 'boolean') return null;
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 6) return null;
    const labels = new Set();
    for (const o of q.options) {
      if (!isObj(o)) return null;
      if (typeof o.label !== 'string' || !o.label.trim() || o.label.length > Q.labelChars || labels.has(o.label)) return null;
      labels.add(o.label);
      if (o.description !== undefined && (typeof o.description !== 'string' || o.description.length > Q.descriptionChars)) return null;
    }
  }
  return qs;
}

/**
 * One {label, text} per top-level key, redacted, made visible, the whole clipped to `viewChars`.
 * The raw text is cut to `viewChars + 2000` characters in all before redaction, so a hostile input
 * cannot make the redaction patterns slow; anything cut sets `clipped`.
 */
export function buildView(toolInput, { viewChars = 12000, maxEntries = 200 } = {}) {
  const view = [];
  let masked = false;
  let clipped = false;
  let used = 0;
  if (!isObj(toolInput)) return { view, masked, clipped };
  const keys = Object.keys(toolInput);
  const rawCap = viewChars + 2000;
  const raws = [];
  let total = 0;
  for (const key of keys) {
    if (raws.length >= maxEntries || total >= rawCap) { clipped = true; break; }
    const v = toolInput[key];
    let raw;
    if (typeof v === 'string') raw = v;
    else {
      try { raw = JSON.stringify(v, null, 2); } catch { raw = ''; }
      if (typeof raw !== 'string') raw = String(v);
    }
    const k = clipChars(key, Math.min(400, rawCap - total));
    total += k.length;
    const r = clipChars(raw, Math.max(0, rawCap - total));
    total += r.length;
    if (k.length !== key.length || r.length !== raw.length) clipped = true;
    raws.push([k, r]);
  }
  for (const [key, raw] of raws) {
    const l = cleanShown(key);
    const t = cleanShown(raw);
    masked ||= l.masked || t.masked;
    let label = clipChars(l.text, 200);
    if (label.length !== l.text.length) clipped = true;
    let text = t.text;
    if (used + label.length + text.length > viewChars) {
      label = clipChars(label, viewChars - used);
      text = clipChars(text, viewChars - used - label.length);
      clipped = true;
      view.push({ label, text });
      break;
    }
    used += label.length + text.length;
    view.push({ label, text });
  }
  if (view.length < keys.length) clipped = true;
  return { view, masked, clipped };
}

function questionsView(qs) {
  let masked = false;
  const c = (s) => {
    const r = cleanShown(typeof s === 'string' ? s : '');
    masked ||= r.masked;
    return r.text;
  };
  const out = qs.map((q) => ({
    question: c(q.question),
    header: c(q.header),
    multiSelect: q.multiSelect === true,
    options: q.options.map((o) => ({ label: c(o.label), description: c(o.description) })),
  }));
  return { questions: out, masked };
}

export function allowOutput() {
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };
}

export function denyOutput(note) {
  const message = note ? `${DENY_MESSAGE} Owner's note: ${note}` : DENY_MESSAGE;
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message } } };
}

export function answerOutput(questions, answers) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { questions, answers } } };
}

export class PromptError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export class PromptStore {
  constructor({
    awayMaxMs = 12 * 3600000,
    holdMs = 12 * 3600000,
    orphanMs = 90000,
    keepMs = 60000,
    maxPending = 30,
    maxPerSession = 10,
    viewChars = 12000,
    noteChars = 500,
    otherChars = 500,
    maxWaiters = 60,
    cwdChars = 400,
    aliveMs = 10000, // a decision needs the hook client: waiting now, or its last poll ended less than this ago
    answerChars = 2100, // one answer string; the hook client refuses longer ones
  } = {}, { now = () => Date.now(), onEvent = () => {} } = {}) {
    Object.assign(this, { awayMaxMs, holdMs, orphanMs, keepMs, maxPending, maxPerSession, viewChars, noteChars, otherChars, maxWaiters, cwdChars, aliveMs, answerChars });
    this.now = now;
    this.onEvent = onEvent; // (event, detail) for the security log; never given tool input
    this.awayUntil = null; // null = off
    this.prompts = new Map(); // id -> prompt (insertion order = oldest first)
    this.waiterCount = 0;
    this.closed = false;
    this.history = new PromptHistory(); // what was held and how it ended
  }

  _emit(event, detail) {
    try { this.onEvent(event, detail); } catch (err) { warnOnce(`the security log was not written: ${event}`, err); }
  }

  // ------------------------------------------------------------------- Away
  away() {
    this._sweep();
    return { on: this.awayUntil !== null, until: this.awayUntil };
  }

  /** Arm Away mode (the caller has checked the device and the sign-in code). `until` can only end it sooner. */
  setAwayOn(until = null) {
    this._sweep();
    if (this.closed) return this.away();
    this.awayUntil = Math.min(this.now() + this.awayMaxMs, until ?? Infinity);
    return this.away();
  }

  /**
   * Turn Away off; every held prompt is released to the screen. Returns true when it was on.
   * `by`: device | auto | lock | no_control_device. Only `auto` is logged here (the server logs the rest).
   */
  setAwayOff(by = 'device') {
    if (this.awayUntil === null) return false;
    this.awayUntil = null;
    if (by === 'auto') this._emit('away_off', { by: 'auto' });
    for (const p of this.prompts.values()) if (p.state === 'pending') this._finish(p, 'released', { reason: 'away_off', by });
    return true;
  }

  // --------------------------------------------------------- lazy expiry
  // Everything found here happened on its own: logged with by "auto", never under a device.
  _sweep() {
    const t = this.now();
    if (this.awayUntil !== null && t >= this.awayUntil) this.setAwayOff('auto');
    for (const p of [...this.prompts.values()]) {
      if (p.state === 'pending') {
        if (t - p.createdAt >= this.holdMs) this._finish(p, 'released', { reason: 'expired', by: 'auto' });
        else if (p.waiters.size === 0 && t - p.lastPolledAt > this.orphanMs) this._drop(p);
      } else if (t - p.finishedAt >= this.keepMs) {
        this.prompts.delete(p.id);
      }
    }
  }

  /** The session stopped waiting: forget the prompt. */
  _drop(p) {
    this.prompts.delete(p.id);
    this.history.add(p, 'Answered at the PC, or the session stopped waiting', this.now());
    this._emit('prompt_released', { id: p.id, reason: 'not_polled', tool: p.toolName, session: p.sessionId, by: 'auto' });
  }

  _finish(p, state, { reason, output, decision, by, answer } = {}) {
    p.state = state;
    p.finishedAt = this.now();
    const released = { owner: 'Released to the PC screen', away_off: 'Released to the PC screen (Away was turned off)', expired: 'Timed out, released to the PC screen' };
    this.history.add(p, state === 'released' ? released[reason] : answer, p.finishedAt);
    if (output) p.output = output;
    if (state === 'released') this._emit('prompt_released', { id: p.id, reason, tool: p.toolName, session: p.sessionId, ...(by && by !== 'device' ? { by } : {}) });
    else this._emit('prompt_decided', { id: p.id, decision, tool: p.toolName, session: p.sessionId });
    const result = this._result(p);
    for (const w of p.waiters) {
      clearTimeout(w.timer);
      this.waiterCount--;
      w.resolve(result);
    }
    p.waiters.clear();
  }

  _result(p) {
    if (p.state === 'decided') return { state: 'decided', output: p.output };
    return { state: p.state };
  }

  // ------------------------------------------------------------------ hold
  /**
   * A hook call. Returns the held prompt (public view), or null when it is not held (Away off,
   * bad fields, not a handled event, over the limits): it then shows on the PC screen as before.
   */
  ask(body) {
    this._sweep();
    if (this.closed || this.awayUntil === null || !isObj(body)) return null;
    const { event, sessionId, cwd, permissionMode, toolName, toolInput } = body;
    if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) return null;
    if (typeof toolName !== 'string' || !TOOL_NAME_RE.test(toolName)) return null;
    if (cwd !== undefined && cwd !== null && typeof cwd !== 'string') return null;
    if (toolInput !== undefined && toolInput !== null && !isObj(toolInput)) return null;
    let kind;
    let questions;
    if (event === 'PermissionRequest' && !NOT_PERMISSION.has(toolName)) kind = 'permission';
    else if (event === 'PreToolUse' && toolName === 'AskUserQuestion') {
      questions = validQuestions(toolInput);
      if (!questions) return null;
      kind = 'question';
    } else return null;
    const pending = [...this.prompts.values()].filter((p) => p.state === 'pending');
    if (pending.length >= this.maxPending) return null;
    if (pending.filter((p) => p.sessionId === sessionId).length >= this.maxPerSession) return null;
    // Finished prompts waiting out keepMs are bounded too (oldest dropped first).
    while (this.prompts.size >= this.maxPending * 4) {
      const old = [...this.prompts.values()].find((p) => p.state !== 'pending');
      if (!old) return null;
      this.prompts.delete(old.id);
    }

    const { view, masked, clipped } = buildView(toolInput ?? {}, { viewChars: this.viewChars });
    const cw = cleanShown(clipChars(typeof cwd === 'string' ? cwd : '', this.cwdChars));
    const t = this.now();
    const p = {
      id: crypto.randomUUID(),
      kind,
      sessionId,
      cwd: cw.text,
      toolName,
      permissionMode: typeof permissionMode === 'string' && PERMISSION_MODE_RE.test(permissionMode) ? permissionMode : null,
      createdAt: t,
      view,
      clipped,
      masked: masked || cw.masked,
      state: 'pending',
      lastPolledAt: t,
      waiters: new Set(),
    };
    if (kind === 'question') {
      p.rawQuestions = questions; // sent back exactly as received
      const qv = questionsView(questions);
      p.questions = qv.questions;
      p.masked ||= qv.masked;
    }
    this.prompts.set(p.id, p);
    this._emit('prompt_held', { id: p.id, kind, tool: toolName, session: sessionId });
    return this.publicView(p);
  }

  // ------------------------------------------------------------------ wait
  /**
   * Long-poll for a prompt's outcome. Returns null for an unknown id, `{ tooMany: true }` when
   * there are too many waiters, else { promise, cancel } resolving to { state, output? }.
   */
  wait(id, timeoutMs) {
    this._sweep();
    const p = typeof id === 'string' ? this.prompts.get(id) : undefined;
    if (!p) return null;
    p.lastPolledAt = this.now();
    if (p.state !== 'pending' || this.closed) return { promise: Promise.resolve(this._result(p)), cancel() {} };
    if (this.waiterCount >= this.maxWaiters) return { tooMany: true };
    let waiter;
    const promise = new Promise((resolve) => {
      waiter = { resolve };
      waiter.timer = setTimeout(() => {
        if (!p.waiters.delete(waiter)) return;
        this.waiterCount--;
        p.lastPolledAt = this.now();
        this._sweep();
        resolve(this._result(p));
      }, timeoutMs);
      waiter.timer.unref();
      p.waiters.add(waiter);
      this.waiterCount++;
    });
    return {
      promise,
      cancel: () => {
        if (p.waiters.delete(waiter)) {
          clearTimeout(waiter.timer);
          this.waiterCount--;
          p.lastPolledAt = this.now();
          waiter.resolve(this._result(p));
        }
      },
    };
  }

  decide(id, body) {
    this._sweep();
    const p = typeof id === 'string' ? this.prompts.get(id) : undefined;
    if (!p) throw new PromptError(404, 'not_found');
    if (!isObj(body) || typeof body.decision !== 'string') throw new PromptError(400, 'bad_request');
    if (p.state !== 'pending') throw new PromptError(409, 'gone');
    // The hook client must still be there to carry the decision: waiting now, or polled just now.
    if (p.waiters.size === 0 && this.now() - p.lastPolledAt >= this.aliveMs) {
      this._drop(p);
      throw new PromptError(409, 'gone');
    }
    const d = body.decision;
    if (d === 'release') {
      this._finish(p, 'released', { reason: 'owner' });
      return p;
    }
    if (p.kind === 'permission') {
      if (d === 'allow') {
        if (p.clipped) throw new PromptError(409, 'too_long');
        if (p.masked) throw new PromptError(409, 'masked');
        this._finish(p, 'decided', { decision: 'allow', output: allowOutput(), answer: 'Allowed' });
        return p;
      }
      if (d === 'deny') {
        let note = '';
        if (body.note !== undefined && body.note !== null) {
          note = ownerText(body.note, this.noteChars);
          if (note === null) throw new PromptError(400, 'bad_request');
        }
        this._finish(p, 'decided', { decision: 'deny', output: denyOutput(note), answer: note ? `Denied: ${cleanShown(note).text}` : 'Denied' });
        return p;
      }
      throw new PromptError(400, 'bad_request');
    }
    // kind question
    if (d !== 'answer') throw new PromptError(400, 'bad_request');
    if (p.masked) throw new PromptError(409, 'masked');
    const qs = p.rawQuestions;
    if (!Array.isArray(body.answers) || body.answers.length !== qs.length) throw new PromptError(400, 'bad_answer');
    const answers = Object.create(null);
    const said = []; // the same answers in the redacted words the page showed
    qs.forEach((q, i) => {
      const a = body.answers[i];
      if (!isObj(a)) throw new PromptError(400, 'bad_answer');
      const hasChoice = a.choice !== undefined;
      const hasOther = a.other !== undefined;
      if (hasChoice === hasOther) throw new PromptError(400, 'bad_answer');
      if (hasOther) {
        const text = ownerText(a.other, this.otherChars);
        if (!text) throw new PromptError(400, 'bad_answer');
        answers[q.question] = text;
        said.push(cleanShown(text).text);
        return;
      }
      const c = a.choice;
      if (!Array.isArray(c) || c.length < 1 || c.length > q.options.length) throw new PromptError(400, 'bad_answer');
      if (q.multiSelect !== true && c.length !== 1) throw new PromptError(400, 'bad_answer');
      if (!c.every((n) => Number.isInteger(n) && n >= 0 && n < q.options.length)) throw new PromptError(400, 'bad_answer');
      if (new Set(c).size !== c.length) throw new PromptError(400, 'bad_answer');
      answers[q.question] = [...c].sort((x, y) => x - y).map((n) => q.options[n].label).join(', ');
      if (answers[q.question].length > this.answerChars) throw new PromptError(400, 'bad_answer');
      said.push([...c].sort((x, y) => x - y).map((n) => p.questions[i].options[n].label).join(', '));
    });
    this._finish(p, 'decided', { decision: 'answer', output: answerOutput(qs, answers), answer: said.join('; ') });
    return p;
  }

  // ----------------------------------------------------------------- views
  publicView(p) {
    const out = {
      id: p.id,
      kind: p.kind,
      sessionId: p.sessionId,
      cwd: p.cwd,
      toolName: p.toolName,
      permissionMode: p.permissionMode,
      createdAt: p.createdAt,
      view: p.view.map((v) => ({ ...v })),
      clipped: p.clipped,
      masked: p.masked,
    };
    if (p.kind === 'question') out.questions = p.questions.map((q) => ({ ...q, options: q.options.map((o) => ({ ...o })) }));
    return out;
  }

  /** Held prompts, oldest first. */
  list() {
    this._sweep();
    return [...this.prompts.values()].filter((p) => p.state === 'pending').map((p) => this.publicView(p));
  }

  /** sessionId -> number of held prompts. */
  countsBySession() {
    this._sweep();
    const m = new Map();
    for (const p of this.prompts.values()) if (p.state === 'pending') m.set(p.sessionId, (m.get(p.sessionId) || 0) + 1);
    return m;
  }

  /** Server stop: wake every waiter with "released" (the prompt shows at the PC). No log lines. */
  close() {
    this.closed = true;
    this.awayUntil = null;
    for (const p of this.prompts.values()) {
      if (p.state === 'pending') {
        p.state = 'released';
        p.finishedAt = this.now();
      }
      for (const w of p.waiters) {
        clearTimeout(w.timer);
        w.resolve(this._result(p));
      }
      p.waiters.clear();
    }
    this.waiterCount = 0;
  }
}
