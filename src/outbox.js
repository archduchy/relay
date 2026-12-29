// In-memory outbox for the operator, the operator chat, long-poll and heartbeat.
import crypto from 'node:crypto';

export const ITEM_TYPES = new Set(['reply', 'ask', 'new_session']);
export const RESULT_STATUSES = new Set(['picked', 'delivered', 'held', 'failed']);

export class Outbox {
  constructor({ maxItems = 200, maxChat = 200, staleMs = 600000, maxWaiters = 4, pickedTimeoutMs = 30 * 60000 } = {}, { now = () => Date.now() } = {}) {
    this.pickedTimeoutMs = pickedTimeoutMs;
    this.maxItems = maxItems;
    this.maxChat = maxChat;
    this.staleMs = staleMs;
    this.maxWaiters = maxWaiters;
    this.now = now;
    this.items = []; // oldest first
    this.usedLines = new Set(); // history lines that already confirmed a reply
    this.chat = []; // oldest first
    this.waiters = new Set();
    this.lastSeenAt = null;
    this.closed = false;
  }

  heartbeat() {
    this.lastSeenAt = this.now();
  }

  attached() {
    if (this.waiters.size > 0) return true;
    return this.lastSeenAt !== null && this.now() - this.lastSeenAt < this.staleMs;
  }

  operatorState() {
    return { attached: this.attached(), lastSeenAt: this.lastSeenAt };
  }

  /** Lazy timeouts, no timer: items picked long ago with no result are marked failed. */
  _expirePicked() {
    const now = this.now();
    for (const i of this.items) {
      if (i.status === 'picked' && now - (i.pickedAt ?? i.createdAt) > this.pickedTimeoutMs) {
        i.status = 'failed';
        i.detail = 'The operator took this but never reported back. Check the session before sending it again.';
        i.updatedAt = now;
      }
    }
  }

  /** Add an item. Returns the item, or null when the outbox is full of unfinished items. */
  add({ type, targetId = null, targetTitle = null, text, cwd, model, target, account, when, deviceId }) {
    if (!ITEM_TYPES.has(type)) throw new Error('bad item type');
    this._expirePicked();
    // At the limit: drop the oldest finished items first; refuse only when every item is unfinished.
    while (this.items.length >= this.maxItems) {
      const idx = this.items.findIndex((i) => i.status !== 'queued' && i.status !== 'picked' && i.status !== 'waiting');
      if (idx === -1) return null;
      this.items.splice(idx, 1);
    }
    const item = {
      id: crypto.randomUUID(),
      type,
      targetId,
      targetTitle,
      text,
      status: 'queued',
      createdAt: this.now(),
      detail: '',
    };
    if (cwd !== undefined) item.cwd = cwd;
    if (model !== undefined) item.model = model;
    if (target !== undefined) item.target = target;
    if (account !== undefined) item.account = account;
    if (deviceId !== undefined) item.deviceId = deviceId; // server-side only: not in any view of the item
    if (when !== undefined) { // held back until it is due (src/waiting.js)
      item.status = 'waiting';
      item.when = when;
      item.checks = { idle: 0, gone: 0 };
    }
    this.items.push(item);
    this._wake();
    return item;
  }

  waiting() {
    return this.items.filter((i) => i.status === 'waiting');
  }

  /** A waiting item is due: queued, with the target's history size now. False when it is not waiting any more. */
  release(item, offset) {
    if (item.status !== 'waiting' || !this.items.includes(item)) return false;
    item.status = 'queued';
    item.queuedAt = this.now();
    item.cursor = { offset };
    this._wake();
    return true;
  }

  /** A waiting item that can never be sent. */
  drop(item, detail) {
    if (item.status !== 'waiting' || !this.items.includes(item)) return false;
    item.status = 'failed';
    item.detail = detail;
    item.updatedAt = this.now();
    return true;
  }

  /** What no operator has had yet is not sent any more: all of it, or one device's (`keep`: but not this type). Returns those items. */
  dropUnsent(detail, deviceId, keep) {
    const gone = this.items.filter((i) => (i.status === 'waiting' || i.status === 'queued') && i.type !== keep
      && (deviceId === undefined || i.deviceId === deviceId));
    for (const i of gone) {
      i.status = 'failed';
      i.detail = detail;
      i.updatedAt = this.now();
    }
    return gone;
  }

  _takeQueued() {
    this._expirePicked();
    const item = this.items.find((i) => i.status === 'queued');
    if (!item) return null;
    item.status = 'picked';
    item.pickedAt = this.now();
    return item;
  }

  /** The next queued item right now (marked picked), or null. Never waits. */
  takeQueued() {
    return this._takeQueued();
  }

  _wake() {
    for (const w of this.waiters) {
      const item = this._takeQueued();
      if (!item) return;
      this.waiters.delete(w);
      clearTimeout(w.timer);
      w.resolve(item);
    }
  }

  /**
   * Long-poll for the next queued item. Resolves with the item or null on timeout.
   * `onCancel` registration lets the caller drop the wait when the client goes away.
   * Returns { promise, cancel } or null when too many waiters.
   */
  next(timeoutMs) {
    this.heartbeat();
    const ready = this._takeQueued();
    if (ready) return { promise: Promise.resolve(ready), cancel() {} };
    if (this.closed || this.waiters.size >= this.maxWaiters) return null;
    let waiter;
    const promise = new Promise((resolve) => {
      waiter = { resolve };
      waiter.timer = setTimeout(() => {
        this.waiters.delete(waiter);
        this.heartbeat();
        resolve(null);
      }, timeoutMs);
      waiter.timer.unref();
      this.waiters.add(waiter);
    });
    return {
      promise,
      cancel: () => {
        if (this.waiters.delete(waiter)) {
          clearTimeout(waiter.timer);
          waiter.resolve(null);
        }
      },
    };
  }

  /** Replies the operator handed over that the target's history has not shown yet.
   *  A held one counts too: it can still be released at the PC. */
  unconfirmed() {
    return this.items.filter((i) => i.type === 'reply' && (i.status === 'sent' || i.status === 'held'));
  }

  confirm(item) {
    item.confirmed = true;
    item.status = 'delivered';
    item.detail = '';
    item.updatedAt = this.now();
  }

  result(id, status, detail) {
    const item = this.items.find((i) => i.id === id);
    if (!item) return null;
    if (item.confirmed) return item; // seen in the session itself: a later report cannot undo that
    item.status = status;
    item.detail = detail;
    item.updatedAt = this.now();
    return item;
  }

  /** Take back an item no operator has had yet. Returns the item, 'picked' when it is past that, or null. */
  cancel(id) {
    this._expirePicked();
    const at = this.items.findIndex((i) => i.id === id);
    if (at === -1) return null;
    if (this.items[at].status !== 'queued' && this.items[at].status !== 'waiting') return 'picked';
    const [item] = this.items.splice(at, 1);
    // a question taken back must not stay in the chat as if it had been asked
    const line = this.chat.indexOf(item.chatLine);
    if (line !== -1) this.chat.splice(line, 1);
    return item;
  }

  addChat(from, text) {
    const line = { from, text, at: this.now() };
    this.chat.push(line);
    while (this.chat.length > this.maxChat) this.chat.shift();
    return line;
  }

  opView(i) {
    const out = { id: i.id, type: i.type, text: i.text, createdAt: i.createdAt };
    if (i.type === 'reply' && i.target) out.target = { ...i.target };
    if (i.type === 'new_session') {
      out.cwd = i.cwd ?? null;
      out.model = i.model ?? null;
    }
    return out;
  }

  /** Newest first, public shape for the pages. */
  listItems() {
    this._expirePicked();
    return [...this.items].reverse().map((i) => {
      const out = { id: i.id, type: i.type, targetId: i.targetId, targetTitle: i.targetTitle, text: i.text, status: i.status, createdAt: i.createdAt, detail: i.detail };
      if (i.cwd !== undefined) out.cwd = i.cwd;
      if (i.model !== undefined) out.model = i.model;
      if (i.account !== undefined) out.account = i.account;
      if (i.when !== undefined) out.when = { ...i.when };
      return out;
    });
  }

  /** Oldest first (reading order). */
  listChat() {
    return this.chat.map((c) => ({ ...c }));
  }

  close() {
    this.closed = true;
    for (const w of this.waiters) {
      clearTimeout(w.timer);
      w.resolve(null);
    }
    this.waiters.clear();
  }
}
