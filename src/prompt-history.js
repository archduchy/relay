// What the hub held since it started (F25): in memory only, never on disk, the newest 200. Everything here comes from
// the prompt's redacted view.
const MAX_ITEMS = 200;
const TEXT_CHARS = 500;

const cut = (s) => (s.length > TEXT_CHARS ? s.slice(0, TEXT_CHARS - 1).replace(/[\uD800-\uDBFF]$/, '') + '\u2026' : s);

/** What was asked, from the prompt's redacted view. */
const askedOf = (p) => cut(p.kind === 'question'
  ? p.questions.map((q) => q.question).join('\n')
  : p.view.map((v) => `${v.label}: ${v.text}`).join('\n'));

export class PromptHistory {
  constructor(max = MAX_ITEMS) {
    this.max = max;
    this.items = []; // oldest first
  }

  /** `answer`: plain words, redacted already. */
  add(p, answer, decidedAt) {
    this.items.push({ id: p.id, at: p.createdAt, decidedAt, sessionId: p.sessionId, kind: p.kind, tool: p.toolName, text: askedOf(p), answer: cut(answer) });
    if (this.items.length > this.max) this.items.shift();
  }

  /** Newest first. */
  list() {
    return this.items.map((i) => ({ ...i })).reverse();
  }
}
