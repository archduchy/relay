// Messages of one history read backwards from any point, a bounded amount at a time, and one whole message again.
// A place in a history is a byte offset: it stays right while the history grows and says nothing about where the file is.
//   cursor `c<end>.<drop>`: the messages before byte `end`, without the newest `drop` of them
//   key    `k<start>.<n>.<check>`: message `n` of the line that starts at `start`; `check` is a short hash of that line
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { parseLines, messagesFromEntries } from './transcript.js';
import { LINE_CAP } from './scan.js';

export const PIECE_BYTES = 512 * 1024;
export const BUDGET_BYTES = 4 * 1024 * 1024; // read per request (more only to finish a line longer than this)
export const WHOLE_CHARS = 200_000;
export const CURSOR_RE = /^c([0-9a-z]{1,10})\.(\d{1,6})$/;
export const KEY_RE = /^k([0-9a-z]{1,10})\.(\d{1,6})\.([0-9a-f]{8})$/;

const cursorOf = (end, drop) => `c${end.toString(36)}.${drop}`;

/** The line's bytes without its line break, so the check is the same before and after the break is written. */
export function bare(buf) {
  let n = buf.length;
  while (n > 0 && (buf[n - 1] === 10 || buf[n - 1] === 13)) n--;
  return buf.subarray(0, n);
}
export const checkOf = (line) => crypto.createHash('sha256').update(line).digest('hex').slice(0, 8);
const messagesOf = (line, max) => messagesFromEntries(parseLines(line.toString('utf8')), { max });

async function readAt(fh, from, n) {
  const buf = Buffer.alloc(n);
  let got = 0;
  while (got < n) {
    const { bytesRead } = await fh.read(buf, got, n - got, from + got);
    if (!bytesRead) throw new Error('the history got shorter while it was read');
    got += bytesRead;
  }
  return buf;
}

/** The newest `limit` messages before the cursor `before` (null: the end of the file).
 *  Returns `{ messages, older }`, or `{ badCursor: true }` for a cursor past the end of the file. */
export async function pageOf(file, { limit, before = null, pieceBytes = PIECE_BYTES, budgetBytes = BUDGET_BYTES, lineCap = LINE_CAP } = {}) {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    let end = size;
    let drop = 0;
    if (before !== null) {
      const m = CURSOR_RE.exec(before);
      end = m ? parseInt(m[1], 36) : NaN;
      if (!(end <= size)) return { badCursor: true };
      drop = Number(m[2]);
    }
    const found = []; // newest first; one more than `limit` shows that there is something further back
    let boundary = end; // every line from here to `end` has been looked at
    let pos = end; // every byte from here to `end` has been read
    let rest = []; // the start of the line that reaches into the piece read before
    let held = 0; // bytes in `rest`
    let tooLong = false; // inside a line over `lineCap`: nothing of it is kept
    while (pos > 0 && found.length <= limit && !(end - pos >= budgetBytes && boundary < end)) {
      const n = Math.min(pieceBytes, pos);
      pos -= n;
      let piece = await readAt(fh, pos, n);
      if (tooLong) {
        const nl = piece.lastIndexOf(10);
        if (nl === -1) {
          if (pos === 0) boundary = 0; // the long line is the first one
          continue;
        }
        tooLong = false;
        piece = piece.subarray(0, nl + 1);
        boundary = pos + nl + 1;
      }
      if (pos > 0 && piece.indexOf(10) === -1) {
        rest.unshift(piece);
        held += piece.length;
        if (held > lineCap) { tooLong = true; rest = []; held = 0; }
        continue;
      }
      const data = rest.length ? Buffer.concat([piece, ...rest]) : piece;
      const first = pos > 0 ? data.indexOf(10) + 1 : 0; // before it: the end of a line that starts further back
      let stop = data.length;
      while (stop > first && found.length <= limit) {
        const start = stop >= 2 ? Math.max(first, data.lastIndexOf(10, stop - 2) + 1) : first;
        const line = bare(data.subarray(start, stop));
        const msgs = line.length && line.length <= lineCap ? messagesOf(line) : [];
        if (msgs.length) {
          const id = `k${(pos + start).toString(36)}`;
          const check = checkOf(line);
          for (let i = msgs.length - 1; i >= 0; i--) {
            if (drop > 0) { drop--; continue; }
            msgs[i].key = `${id}.${i}.${check}`;
            found.push({ msg: msgs[i], end: pos + stop, drop: msgs.length - i });
          }
        }
        boundary = pos + start;
        stop = start;
      }
      rest = first ? [data.subarray(0, first)] : [];
      held = first;
    }
    let older = boundary > 0 ? cursorOf(boundary, 0) : null;
    if (found.length > limit) {
      found.length = limit;
      const last = found[limit - 1];
      older = cursorOf(last.end, last.drop);
    }
    return { messages: found.reverse().map((f) => f.msg), older };
  } finally {
    await fh.close();
  }
}

/** The whole message a key names (redacted, at most WHOLE_CHARS), or null when it is not there any more. */
export async function messageAt(file, key, { pieceBytes = PIECE_BYTES, lineCap = LINE_CAP } = {}) {
  const m = KEY_RE.exec(key);
  if (!m) return null;
  const start = parseInt(m[1], 36);
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    if (start >= size) return null;
    if (start > 0 && (await readAt(fh, start - 1, 1))[0] !== 10) return null;
    const parts = [];
    for (let at = start; at < size; ) {
      const piece = await readAt(fh, at, Math.min(pieceBytes, size - at));
      const nl = piece.indexOf(10);
      parts.push(nl === -1 ? piece : piece.subarray(0, nl));
      if (at - start + (nl === -1 ? piece.length : nl) > lineCap) return null;
      if (nl !== -1) break;
      at += piece.length;
    }
    const line = bare(Buffer.concat(parts));
    if (checkOf(line) !== m[3]) return null;
    const msg = messagesOf(line, WHOLE_CHARS)[Number(m[2])];
    return msg ? { ...msg, key } : null;
  } finally {
    await fh.close();
  }
}
