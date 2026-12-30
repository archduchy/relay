import fs from 'node:fs/promises';
import path from 'node:path';
import { redact } from './redact.js';

export const DOC_NAMES = ['HANDOFF.md', 'CLAUDE.md'];
export const DOC_CHARS = 200_000;
const DOC_BYTES = DOC_CHARS * 4 + 4096; // enough for that many characters of any kind

const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** `{ name, path, at, text, cut }`, or null when there is no such plain file. */
export async function readDoc(folder, name) {
  if (!DOC_NAMES.includes(name)) return null;
  // a folder on this PC only: never a network path, which would send the sign-in of this PC to another one
  if (typeof folder !== 'string' || !path.isAbsolute(folder) || /^[\\/]{2}/.test(folder)) return null;
  const file = path.join(path.resolve(folder), name);
  let fh;
  try {
    const link = await fs.lstat(file);
    if (!link.isFile() || link.nlink > 1) return null;
    if (!same(await fs.realpath(file), file)) return null;
    fh = await fs.open(file, 'r');
    const st = await fh.stat();
    if (!st.isFile() || st.ino !== link.ino) return null;
    const n = Math.min(st.size, DOC_BYTES);
    const buf = Buffer.alloc(n);
    let got = 0;
    while (got < n) {
      const { bytesRead } = await fh.read(buf, got, n - got, got);
      if (!bytesRead) break;
      got += bytesRead;
    }
    let raw = buf.toString('utf8', 0, got).replace(/^\uFEFF/, '');
    const long = st.size > n;
    if (long) raw = raw.slice(0, raw.lastIndexOf('\n') + 1); // a half line could hold half a token
    let text = redact(raw);
    const cut = long || text.length > DOC_CHARS;
    if (text.length > DOC_CHARS) {
      text = text.slice(0, DOC_CHARS);
      if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
    }
    return { name, path: file, at: Math.round(st.mtimeMs), text, cut };
  } catch (err) {
    if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
    return null;
  } finally {
    await fh?.close();
  }
}
