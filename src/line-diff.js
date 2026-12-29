// A line diff (Myers, the middle-snake form: memory grows with the files' length only), bounded in time: a part that
// would cost too much to line up is shown as taken out and put in whole, which is still a true difference.

const WORK = 40e6; // steps for one whole diff, well under a second

/** Lines with their ends kept: "a\r\n" and "a" are different lines. */
export const splitLines = (text) => text.match(/[^\n]*\n|[^\n]+$/g) || [];

/** For two line lists: { gone: Uint8Array over a, come: Uint8Array over b }, 1 where a line is not in the other side's order. */
export function changedLines(a, b, { work = WORK } = {}) {
  const ids = new Map();
  const code = (s) => { let n = ids.get(s); if (n === undefined) ids.set(s, n = ids.size); return n; };
  const x = a.map(code), y = b.map(code);
  const gone = new Uint8Array(a.length), come = new Uint8Array(b.length);
  // a line the other side does not have at all is changed for certain, and leaving it out makes the search far cheaper
  const inX = new Set(x), inY = new Set(y);
  const A = [], B = [], placeA = [], placeB = [];
  x.forEach((v, i) => { if (inY.has(v)) { A.push(v); placeA.push(i); } else gone[i] = 1; });
  y.forEach((v, i) => { if (inX.has(v)) { B.push(v); placeB.push(i); } else come[i] = 1; });
  const size = A.length + B.length + 3;
  const fwd = new Int32Array(2 * size), back = new Int32Array(2 * size);
  let left = work;

  /** Where the two searches meet in A[a0..a1) x B[b0..b1), or null when the steps run out. */
  function middle(a0, a1, b0, b1) {
    const n = a1 - a0, m = b1 - b0, delta = n - m, odd = delta & 1, max = Math.ceil((n + m) / 2);
    fwd[size + 1] = 0;
    back[size + 1] = 0;
    for (let d = 0; d <= max; d++) {
      left -= 2 * d + 2;
      if (left < 0) return null;
      for (let k = -d; k <= d; k += 2) {
        let i = k === -d || (k !== d && fwd[size + k - 1] < fwd[size + k + 1]) ? fwd[size + k + 1] : fwd[size + k - 1] + 1;
        let j = i - k;
        while (i < n && j < m && A[a0 + i] === B[b0 + j]) { i++; j++; left--; }
        fwd[size + k] = i;
        const r = delta - k; // the same diagonal counted from the end
        if (odd && r >= -(d - 1) && r <= d - 1 && i + back[size + r] >= n) return [a0 + i, b0 + j];
      }
      for (let k = -d; k <= d; k += 2) {
        let i = k === -d || (k !== d && back[size + k - 1] < back[size + k + 1]) ? back[size + k + 1] : back[size + k - 1] + 1;
        let j = i - k;
        while (i < n && j < m && A[a1 - 1 - i] === B[b1 - 1 - j]) { i++; j++; left--; }
        back[size + k] = i;
        const f = delta - k;
        if (!odd && f >= -d && f <= d && i + fwd[size + f] >= n) return [a1 - i, b1 - j];
      }
    }
    return null;
  }

  const todo = [[0, A.length, 0, B.length]];
  while (todo.length) {
    let [a0, a1, b0, b1] = todo.pop();
    while (a0 < a1 && b0 < b1 && A[a0] === B[b0]) { a0++; b0++; }
    while (a0 < a1 && b0 < b1 && A[a1 - 1] === B[b1 - 1]) { a1--; b1--; }
    const at = a0 < a1 && b0 < b1 ? middle(a0, a1, b0, b1) : null;
    if (at && !(at[0] === a0 && at[1] === b0) && !(at[0] === a1 && at[1] === b1)) {
      todo.push([a0, at[0], b0, at[1]], [at[0], a1, at[1], b1]);
      continue;
    }
    for (let i = a0; i < a1; i++) gone[placeA[i]] = 1;
    for (let i = b0; i < b1; i++) come[placeB[i]] = 1;
  }
  return { gone, come };
}

/**
 * The hunks of a diff with `around` unchanged lines about each change, at most `maxLines` lines of at most `maxChars`
 * characters: `{ hunks: [{ a, b, lines: [[' '|'+'|'-', text]] }], cut }`. `a`, `b`: the first line's number on each side
 * (0 when that side has none in the hunk and nothing before it).
 */
export function diffHunks(textA, textB, { around = 3, maxLines = 2000, maxChars = 2000, work } = {}) {
  const a = splitLines(textA), b = splitLines(textB);
  const { gone, come } = changedLines(a, b, { work });
  const rows = []; // [mark, line, lines of a before it, lines of b before it]
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && gone[i]) rows.push(['-', a[i], i++, j]);
    else if (j < b.length && come[j]) rows.push(['+', b[j], i, j++]);
    else rows.push([' ', a[i], i++, j++]);
  }
  const hunks = [];
  let cut = false, total = 0, end = 0;
  for (let c = 0; c < rows.length && !cut; c++) {
    if (rows[c][0] === ' ') continue;
    const from = Math.max(end, c - around);
    let to = c + 1, still = 0;
    while (to < rows.length && still <= 2 * around) { still = rows[to][0] === ' ' ? still + 1 : 0; to++; }
    to -= Math.max(0, still - around);
    const part = rows.slice(from, to);
    const has = (not) => part.some((r) => r[0] !== not);
    const lines = [];
    for (const [mark, line] of part) {
      if (total >= maxLines) { cut = true; break; }
      let text = line.replace(/\r?\n$/, '');
      if (text.length > maxChars) { text = text.slice(0, maxChars); cut = true; }
      lines.push([mark, text]);
      total++;
    }
    if (lines.length) hunks.push({ a: part[0][2] + (has('+') ? 1 : 0), b: part[0][3] + (has('-') ? 1 : 0), lines });
    if (total >= maxLines && to < rows.length && rows.slice(to).some((r) => r[0] !== ' ')) cut = true;
    end = to;
    c = to - 1;
  }
  return { hunks, cut };
}
