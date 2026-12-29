import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from './auth/secretstore.js';

export const TAGS = new Set(['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink']);
export const MARK_FIELDS = ['pin', 'name', 'tag', 'note', 'remindAt', 'hide'];
const EMPTY = { pin: false, name: null, tag: null, note: null, remindAt: null, hide: null, hideAt: null };

export const isTime = (v) => Number.isSafeInteger(v) && v > 0 && v <= 8.64e15;
const isEmpty = (m) => MARK_FIELDS.every((f) => m[f] === EMPTY[f]);
const view = (e) => ({ pin: e.pin, name: e.name, tag: e.tag, note: e.note, remindAt: e.remindAt, hide: e.hide, hideAt: e.hideAt });

export class MarkStore {
  constructor(file, { max = 500, now = () => Date.now(), warn = (m) => console.warn(m) } = {}) {
    this.file = file;
    this.max = max;
    this.now = now;
    this.warn = warn;
    this.marks = new Map(); // session id -> marks + `used` (when last set or shown)
    this.broken = false; // a file that can be neither read nor set aside: left alone, nothing is stored over it
    this._load();
  }

  _load() {
    let raw;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return;
      this.broken = true;
      this.warn(`warning: marks file unreadable (${err.code || 'error'}); marks are off`);
      return;
    }
    try {
      const data = JSON.parse(raw);
      if (!data || !Array.isArray(data.sessions)) throw new Error('shape');
      for (const d of data.sessions) {
        if (!d || typeof d.id !== 'string') continue;
        const e = {
          pin: d.pin === true,
          name: typeof d.name === 'string' ? d.name : null,
          tag: TAGS.has(d.tag) ? d.tag : null,
          note: typeof d.note === 'string' ? d.note : null,
          remindAt: isTime(d.remindAt) ? d.remindAt : null,
          hide: d.hide === 'change' || isTime(d.hide) ? d.hide : null,
          hideAt: isTime(d.hideAt) ? d.hideAt : null,
          used: isTime(d.used) ? d.used : 0,
        };
        if (!isEmpty(e)) this.marks.set(d.id, e);
      }
    } catch {
      this.marks.clear();
      try {
        const aside = `${this.file}.damaged-${this.now()}`;
        fs.renameSync(this.file, aside);
        this.warn(`warning: marks file unreadable; starting with no marks; the damaged file is kept as ${path.basename(aside)}`);
      } catch {
        this.broken = true;
        this.warn('warning: marks file unreadable and it could not be set aside; marks are off');
      }
    }
  }

  _save() {
    atomicWrite(this.file, JSON.stringify({ version: 1, sessions: [...this.marks].map(([id, e]) => ({ id, ...e })) }));
  }

  /** The marks of one session, or null. */
  get(id) {
    const e = this.marks.get(id);
    if (!e) return null;
    e.used = this.now(); // written with the next change
    return view(e);
  }

  /** Change the fields given (checked and cleaned by the caller). `lastActivityAt` is kept for `hide: 'change'`.
   *  Returns `{ marks, changed }`; throws when it cannot be written, and then nothing changes. */
  set(id, fields, { lastActivityAt = null } = {}) {
    if (this.broken) throw new Error('marks are off');
    const old = this.marks.get(id);
    const was = old ? view(old) : EMPTY;
    const next = { ...was };
    for (const f of MARK_FIELDS) if (fields[f] !== undefined) next[f] = fields[f];
    // sending hide again takes the session's state of now
    if (fields.hide !== undefined) next.hideAt = fields.hide === 'change' && isTime(lastActivityAt) ? lastActivityAt : null;
    const changed = MARK_FIELDS.filter((f) => next[f] !== was[f]);
    if (!changed.length && next.hideAt === was.hideAt) return { marks: old ? view(old) : null, changed };

    const before = new Map(this.marks);
    if (isEmpty(next)) this.marks.delete(id);
    else {
      this.marks.set(id, { ...next, used: this.now() });
      while (this.marks.size > this.max) {
        let oldest = null;
        for (const [k, e] of this.marks) if (k !== id && (oldest === null || e.used < this.marks.get(oldest).used)) oldest = k;
        this.marks.delete(oldest);
      }
    }
    try {
      this._save();
    } catch (err) {
      this.marks = before;
      throw err;
    }
    return { marks: isEmpty(next) ? null : view(next), changed };
  }
}
