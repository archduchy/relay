// A message's markdown as nodes (G18): headings, bold, italics, code, lists, quotes, tables and rules. It only makes
// elements of the kinds written here and text nodes: no HTML out of the text, no pictures, no link that can be clicked
// (its address stands next to its words). What it does not know stays as it was written.
// The texts come from histories and are not trusted, so every step is linear in their length, and both the depth and
// the number of elements have a limit; past it the rest is plain text.
import { el, copyText } from './util.js';

const MAX = 4000, DEEP = 4, NEST = 8, COLS = 60; // elements per message; quotes and lists inside each other; bold and italics inside each other; columns
const blank = (l) => l === undefined || l.trim() === '';

export function formatted(text) {
  const box = el('div', { class: 'msg-t md' });
  blocks(String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n'), box, { left: MAX }, 0);
  return box;
}

// ---------- lines ----------
/** How far a line is indented, a tab going to the next fourth column. */
function cols(l) {
  let n = 0;
  for (let i = 0; i < l.length; i++) { if (l[i] === ' ') n++; else if (l[i] === '\t') n += 4 - (n % 4); else break; }
  return n;
}
function strip(l, by) {
  let n = 0, i = 0;
  while (i < l.length && n < by && (l[i] === ' ' || l[i] === '\t')) { n += l[i] === '\t' ? 4 - (n % 4) : 1; i++; }
  return l.slice(i);
}
function fenceOf(l) {
  const m = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(l);
  if (!m) return null;
  const info = l.slice(m[0].length).trim();
  return m[1][0] === '`' && info.includes('`') ? null : { ch: m[1][0], n: m[1].length, by: cols(l), info };
}
function closes(l, f) {
  const t = l.trim();
  if (t.length < f.n || cols(l) > 3 + f.by) return false;
  for (let i = 0; i < t.length; i++) if (t[i] !== f.ch) return false;
  return true;
}
const HEAD = /^ {0,3}(#{1,6})[ \t]+(?=\S)/, QUOTE = /^ {0,3}>/, ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(?=\S)/;
function isRule(l) {
  const t = l.trim(), ch = t[0];
  if (ch !== '-' && ch !== '*' && ch !== '_') return false;
  let n = 0;
  for (let i = 0; i < t.length; i++) { if (t[i] === ch) n++; else if (t[i] !== ' ' && t[i] !== '\t') return false; }
  return n > 2;
}
function cells(l) {
  const t = l.trim(), out = [];
  let s = '', i = t[0] === '|' ? 1 : 0;
  for (; i < t.length; i++) {
    if (t[i] === '\\' && t[i + 1] === '|') { s += '|'; i++; } else if (t[i] === '|') { out.push(s.trim()); s = ''; } else s += t[i];
  }
  if (s.trim() || !out.length) out.push(s.trim());
  return out;
}
/** The columns of the table that starts here (its line of dashes comes next), or null. */
function tableAt(lines, i) {
  const l = lines[i], d = lines[i + 1];
  if (!l.includes('|') || d === undefined || !d.includes('|') || !d.includes('-') || !/^[ \t|:-]+$/.test(d)) return null;
  const al = cells(d);
  if (!al.every((x) => /^:?-+:?$/.test(x))) return null;
  const head = cells(l);
  return head.length === al.length && al.length <= COLS ? { head, al: al.map((x) => (x.endsWith(':') ? (x[0] === ':' ? 'center' : 'right') : null)) } : null;
}
/** Does something other than running text start on this line? (a numbered list only with 1: "2026. Then…" is text) */
function starts(lines, i, deep) {
  const l = lines[i];
  if (fenceOf(l) || HEAD.test(l) || isRule(l) || tableAt(lines, i)) return true;
  if (deep >= DEEP) return false;
  const m = ITEM.exec(l);
  return QUOTE.test(l) || (!!m && (!/\d/.test(m[2]) || parseInt(m[2], 10) === 1));
}

// ---------- blocks ----------
function blocks(lines, box, c, deep) {
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (blank(l)) { i++; continue; }
    if (c.left <= 0) { box.append(el('p', { text: lines.slice(i).join('\n').trimEnd() })); return; }
    const f = fenceOf(l);
    if (f) {
      let j = i + 1;
      while (j < lines.length && !closes(lines[j], f)) j++; // one never closed goes on to the end
      box.append(codeBox(lines.slice(i + 1, j).map((x) => strip(x, f.by)).join('\n'), f.info, c));
      i = j + 1;
      continue;
    }
    const h = HEAD.exec(l);
    if (h) {
      let t = l.slice(h[0].length).trimEnd(), e = t.length;
      while (e > 0 && t[e - 1] === '#') e--;
      if (e > 0 && t[e - 1] === ' ') t = t.slice(0, e).trimEnd();
      c.left--;
      const n = el(['h4', 'h5', 'h6'][Math.min(h[1].length, 3) - 1]); // (the panel's own headings are h2 and h3)
      inline(t, n, c);
      box.append(n);
      i++;
      continue;
    }
    if (isRule(l)) { c.left--; box.append(el('hr')); i++; continue; }
    const t = tableAt(lines, i);
    if (t) { i = table(lines, i, t, box, c); continue; }
    if (deep < DEEP && QUOTE.test(l)) {
      const own = [];
      while (i < lines.length && QUOTE.test(lines[i])) own.push(lines[i++].replace(/^ {0,3}> ?/, ''));
      c.left--;
      const n = el('blockquote');
      blocks(own, n, c, deep + 1);
      box.append(n);
      continue;
    }
    if (deep < DEEP && ITEM.test(l)) { i = list(lines, i, box, c, deep); continue; }
    const from = i++;
    while (i < lines.length && !blank(lines[i]) && !starts(lines, i, deep)) i++;
    c.left--;
    const p = el('p');
    inline(lines.slice(from, i).join('\n'), p, c);
    box.append(p);
  }
}
function list(lines, i, box, c, deep) {
  const m0 = ITEM.exec(lines[i]), base = cols(m0[1]), num = /\d/.test(m0[2]), first = parseInt(m0[2], 10);
  const sibling = (l) => { const m = ITEM.exec(l); return !!m && /\d/.test(m[2]) === num && cols(m[1]) >= base && cols(m[1]) < base + 2 && !isRule(l); };
  const n = el(num ? 'ol' : 'ul', num && first !== 1 ? { start: first } : {});
  c.left--;
  while (i < lines.length && c.left > 0 && sibling(lines[i])) {
    const m = ITEM.exec(lines[i]), gap = cols(m[3]), in0 = cols(m[1]) + m[2].length + (gap > 4 ? 1 : gap);
    const own = [lines[i].slice(m[0].length)];
    i++;
    while (i < lines.length) {
      const l = lines[i];
      if (blank(l)) {
        let k = i;
        while (k < lines.length && blank(lines[k])) k++;
        if (k < lines.length && cols(lines[k]) >= base + 2) { while (i < k) { own.push(''); i++; } continue; }
        if (k < lines.length && sibling(lines[k])) i = k;
        break;
      }
      const by = cols(l);
      if (by >= base + 2) own.push(strip(l, Math.min(by, in0)));
      else if (ITEM.test(l) || starts(lines, i, deep)) break;
      else own.push(l);
      i++;
    }
    c.left--;
    const li = el('li');
    blocks(own, li, c, deep + 1);
    n.append(li);
  }
  box.append(n);
  return i;
}
function table(lines, i, t, box, c) {
  const row = (tag, list) => {
    const own = list.slice(0, t.head.length);
    c.left -= own.length + 1;
    return el('tr', {}, own.map((x, k) => { const n = el(tag, { 'data-al': t.al[k] }); inline(x, n, c); return n; }));
  };
  const body = el('tbody'), tab = el('table', {}, el('thead', {}, row('th', t.head)), body);
  i += 2;
  while (i < lines.length && c.left > 0 && !blank(lines[i]) && lines[i].includes('|')) body.append(row('td', cells(lines[i++])));
  box.append(el('div', { class: 'tbl', tabindex: '0', role: 'group', 'aria-label': 'Table' }, tab));
  return i;
}
function codeBox(text, info, c) {
  c.left -= 5;
  return el('div', { class: 'code' },
    el('div', { class: 'code-h' }, el('span', { text: (info.split(/\s/)[0] || 'code').slice(0, 30) }),
      el('button', { class: 'copy', type: 'button', text: 'Copy', title: 'Copy this code', on: { click: () => copyText(text, 'Code copied') } })),
    el('pre', { tabindex: '0', 'aria-label': 'Code' }, el('code', { text })));
}

// ---------- inside a line: code, bold, italics, links ----------
const TOKEN = /`+|\*+|_+|\[|\\[\\`*_[\]]|https?:\/\/[^\s<>`*"'|)\]]+/g;
const LINK = /\[([^[\]\n]{1,500})\]\(([^()\s]{1,2000})\)/y;
const WORD = /[\p{L}\p{N}]/u, SPACE = /\s/;
/** Where the code that opens at a run of backticks ends: the next run of the same length. */
function codeEnds(src) {
  const runs = [...src.matchAll(/`+/g)], next = new Map(), out = new Map();
  for (let i = runs.length - 1; i >= 0; i--) {
    const n = runs[i][0].length;
    if (next.has(n)) out.set(runs[i].index, next.get(n));
    next.set(n, runs[i].index);
  }
  return out;
}
function inline(src, parent, c) {
  const re = new RegExp(TOKEN), ends = src.includes('`') ? codeEnds(src) : null;
  const out = []; // texts, and { code } | { link, url } | { tag, lit, on } | { end: true }
  const open = [], tops = { '*1': [], '*2': [], _1: [], _2: [] }; // what may still be closed; per kind, where in `open`
  const shut = (to) => { while (open.length > to) tops[open.pop().kind].pop(); };
  let at = 0, m;
  const upTo = (i) => { if (i > at) out.push(src.slice(at, i)); };
  while ((m = re.exec(src))) {
    const i = m.index, t = m[0], ch = t[0], n = t.length;
    if (ch === '`') {
      const e = ends.get(i);
      if (e === undefined) continue;
      upTo(i);
      let code = src.slice(i + n, e);
      if (code.length > 2 && code[0] === ' ' && code[code.length - 1] === ' ' && code.trim()) code = code.slice(1, -1);
      out.push({ code, lit: t });
      at = re.lastIndex = e + n;
    } else if (ch === '[') {
      LINK.lastIndex = i;
      const l = src[i - 1] === '!' ? null : LINK.exec(src); // a picture stays as it is written
      if (!l) continue;
      upTo(i);
      out.push({ link: l[1], url: l[2] });
      at = re.lastIndex = i + l[0].length;
    } else if ((ch === '*' || ch === '_') && n < 4) {
      const a = src[i - 1] || ' ', b = src[i + n] || ' ', wa = WORD.test(a), wb = WORD.test(b), sa = SPACE.test(a), sb = SPACE.test(b);
      let opens = !sb, ending = !sa;
      // a single one, or an underscore, never inside a word: 2*3*4, *.js, snake_case
      if (ch === '_' || n === 1) { opens = opens && !wa; ending = ending && !wb; }
      if (!opens && !ending) continue;
      upTo(i);
      at = i + n;
      let rest = n;
      while (ending && rest > 0) {
        const one = tops[ch + 1], two = tops[ch + 2], p1 = one.length ? one[one.length - 1] : -1, p2 = rest > 1 && two.length ? two[two.length - 1] : -1;
        const p = Math.max(p1, p2);
        if (p < 0) break;
        const o = open[p], size = p === p2 ? 2 : 1;
        // __init__ and its like are names, not bold
        if (o.kind === '_2' && i - o.to < 80 && /^\w+$/.test(src.slice(o.to, i))) { shut(p); opens = false; break; }
        shut(p);
        out[o.out].on = true;
        out.push({ end: true });
        rest -= size;
      }
      if (rest > 0 && opens) {
        for (const size of rest === 3 ? [2, 1] : [rest]) {
          tops[ch + size].push(open.length);
          open.push({ kind: ch + size, out: out.length, to: i + n });
          out.push({ tag: size === 2 ? 'strong' : 'em', lit: ch.repeat(size), on: false });
        }
      } else if (rest > 0) out.push(ch.repeat(rest));
    }
  }
  upTo(src.length);
  draw(out, parent, c);
}
function draw(out, parent, c) {
  const path = []; // what is open: a node, or the characters of one that is past the limits
  let cur = parent, buf = '', deep = 0;
  const flush = () => { if (buf) { cur.append(buf); buf = ''; } };
  for (const x of out) {
    if (typeof x === 'string') buf += x;
    else if (x.end) {
      const was = path.pop();
      if (typeof was === 'string') { buf += was; continue; }
      flush();
      cur = was.parentNode;
      deep--;
    } else if (x.tag) {
      if (!x.on) buf += x.lit;
      else if (deep >= NEST || c.left <= 0) { buf += x.lit; path.push(x.lit); } else {
        flush();
        c.left--;
        deep++;
        const n = el(x.tag);
        cur.append(n);
        path.push(n);
        cur = n;
      }
    } else if (x.link !== undefined) {
      if (c.left <= 0) { buf += '[' + x.link + '](' + x.url + ')'; continue; }
      flush();
      c.left -= 2;
      inline(x.link, cur, c);
      if (x.link.replace(/`/g, '') !== x.url) cur.append(el('span', { class: 'url', text: ' (' + x.url + ')' }));
    } else if (c.left <= 0) buf += x.lit + x.code + x.lit;
    else { flush(); c.left--; cur.append(el('code', { text: x.code })); }
  }
  flush();
}
