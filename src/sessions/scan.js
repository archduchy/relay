// One pass over a history, or over what was added to it, for readers that want only a few kinds of line: 1 MB pieces with
// a turn of the event loop between them, and lines picked out by their bytes, so most of a large history is never parsed.
import fs from 'node:fs/promises';
import { notJson } from '../warn.js';

export const PIECE_BYTES = 1024 * 1024;
export const LINE_CAP = 16 * 1024 * 1024; // a longer line is left out by every reader, so what is held stays bounded

const turn = () => new Promise((r) => setImmediate(r));

/** The lines of `data` (whole lines only) that hold one of `needles`, in file order. */
function picked(data, needles) {
  const starts = new Map(); // start of line -> its end
  for (const needle of needles) {
    for (let at = data.indexOf(needle); at !== -1; at = data.indexOf(needle, at)) {
      const start = data.lastIndexOf(10, at) + 1;
      let end = data.indexOf(10, at);
      if (end === -1) end = data.length;
      starts.set(start, end);
      at = end;
    }
  }
  return [...starts].sort((a, b) => a[0] - b[0]).map(([start, end]) => data.subarray(start, end));
}

/** Calls `onLine(buffer)` for every picked line from byte `from` to the end. Returns `{ next, size }` (`next`: where to
 *  carry on; a half-written last line is left for then), or null when stopped or there is no such file.
 *  `onPiece(bytesRead, size)` after each piece; `stopped()` is asked before each. A line over `lineCap` bytes is skipped. */
export async function scanLines(file, from, { needles, onLine, onPiece = () => {}, stopped = () => false, pieceBytes = PIECE_BYTES, lineCap = LINE_CAP }) {
  let fh;
  try {
    fh = await fs.open(file, 'r');
    const { size } = await fh.stat();
    let pos = from;
    let next = from;
    let carry = []; // the start of a line longer than what has been read of it
    let held = 0; // bytes in `carry`
    let tooLong = false; // inside a line over `lineCap`: nothing of it is kept, `next` stays at its start until it ends
    while (pos < size) {
      if (stopped()) return null;
      const buf = Buffer.allocUnsafe(Math.min(pieceBytes, size - pos));
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (!bytesRead) break; // got shorter while it was read
      pos += bytesRead;
      let piece = buf.subarray(0, bytesRead);
      if (tooLong) {
        const nl = piece.indexOf(10);
        piece = piece.subarray(nl === -1 ? bytesRead : nl + 1);
        if (nl !== -1) {
          tooLong = false;
          next = pos - piece.length;
        }
      }
      const last = piece.lastIndexOf(10);
      if (last === -1) {
        carry.push(piece);
        held += piece.length;
        if (held > lineCap) { tooLong = true; carry = []; held = 0; }
      } else {
        const head = piece.subarray(0, last + 1);
        const data = carry.length ? Buffer.concat([...carry, head]) : head;
        carry = last + 1 < piece.length ? [piece.subarray(last + 1)] : [];
        held = piece.length - last - 1;
        for (const line of picked(data, needles)) if (line.length <= lineCap) onLine(line);
        next = pos - (piece.length - last - 1);
      }
      onPiece(pos, size);
      await turn();
    }
    return { next, size };
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return null;
  } finally {
    await fh?.close();
  }
}

export function parseLine(line) {
  try {
    const o = JSON.parse(line.toString('utf8'));
    return o && typeof o === 'object' ? o : null;
  } catch (err) {
    notJson(err);
    return null;
  }
}
