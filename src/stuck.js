// How long a session may be quiet mid-turn before it counts as stuck: one default and one value per folder, kept in
// data/stuck.json. Folders compare like the pages' folder key: without case, with either slash.
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from './auth/secretstore.js';

export const STANDARD_MINUTES = 10;
export const MIN_MINUTES = 3;
export const MAX_MINUTES = 240;
const MAX_FOLDERS = 200;

export const folderKey = (p) => String(p || '').replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase();
const isMinutes = (v) => Number.isInteger(v) && v >= MIN_MINUTES && v <= MAX_MINUTES;

export class StuckStore {
  constructor(file, { warn = (m) => console.warn(m), now = () => Date.now() } = {}) {
    this.file = file;
    this.warn = warn;
    this.now = now;
    this.all = null; // the default for every folder; null: the standard 10
    this.folders = new Map(); // key -> { folder, minutes }
    this.broken = false; // a file that can be neither read nor set aside: left alone
    this._load();
  }

  _load() {
    let raw;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return;
      this.broken = true;
      this.warn(`warning: stuck times unreadable (${err.code || 'error'}); the standard 10 minutes are used`);
      return;
    }
    try {
      const data = JSON.parse(raw);
      if (!data || !Array.isArray(data.folders)) throw new Error('shape');
      if (isMinutes(data.all)) this.all = data.all;
      for (const d of data.folders.slice(0, MAX_FOLDERS)) {
        if (d && typeof d.folder === 'string' && folderKey(d.folder) && isMinutes(d.minutes)) {
          this.folders.set(folderKey(d.folder), { folder: d.folder, minutes: d.minutes });
        }
      }
    } catch {
      try {
        const aside = `${this.file}.damaged-${this.now()}`;
        fs.renameSync(this.file, aside);
        this.warn(`warning: stuck times unreadable; the standard 10 minutes are used; the damaged file is kept as ${path.basename(aside)}`);
      } catch {
        this.broken = true;
        this.warn('warning: stuck times unreadable and the file could not be set aside; the standard 10 minutes are used');
      }
    }
  }

  msFor(cwd) {
    const found = cwd ? this.folders.get(folderKey(cwd)) : null;
    return (found?.minutes ?? this.all ?? STANDARD_MINUTES) * 60000;
  }

  view() {
    return {
      minutes: this.all ?? STANDARD_MINUTES,
      standard: STANDARD_MINUTES,
      folders: [...this.folders.values()].map((f) => ({ ...f })).sort((a, b) => a.folder.localeCompare(b.folder)),
    };
  }

  /** `folder` null: the default for all; `minutes` null: back to 10 (a folder then follows the default again).
   *  Returns true when something changed, 'full' when there is no room; throws when it cannot be written. */
  set(folder, minutes) {
    if (this.broken) throw new Error('stuck times are off');
    const before = { all: this.all, folders: new Map(this.folders) };
    if (folder === null) {
      const next = minutes === STANDARD_MINUTES ? null : minutes;
      if (next === this.all) return false;
      this.all = next;
    } else {
      const key = folderKey(folder);
      const old = this.folders.get(key);
      if ((old?.minutes ?? null) === minutes) return false;
      if (minutes === null) this.folders.delete(key);
      else {
        if (!old && this.folders.size >= MAX_FOLDERS) return 'full';
        this.folders.set(key, { folder, minutes });
      }
    }
    try {
      atomicWrite(this.file, JSON.stringify({ version: 1, all: this.all, folders: [...this.folders.values()] }));
    } catch (err) {
      this.all = before.all;
      this.folders = before.folders;
      throw err;
    }
    return true;
  }
}
