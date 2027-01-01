import fs from 'node:fs';
import path from 'node:path';
import { redact } from './sessions/redact.js';

export const QUESTION_ID_RE = /^[0-9a-f]{6}$/;
export const PICTURE_N_RE = /^[1-9][0-9]?$/;
const SESSION_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TEXT = 4000, CHOICE = 600, SHORT = 600, NAME = 120, CHOICES = 20, PICTURES = 24;
const SHOWN = 200, ANSWERED = 30, ANSWERED_MS = 7 * 86400000;
const HIDDEN = /[\p{Cc}\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu;

export class QuestionError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

/** Text from a session for the page: no hidden characters, secrets masked before it is cut. */
export function plain(s, max) {
  if (typeof s !== 'string') return '';
  const t = redact(s.replace(/\r\n?/g, '\n').replace(HIDDEN, (c) => (c === '\n' || c === '\t' ? c : ''))).trim();
  if (t.length <= max) return t;
  return t.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}
/** Seconds in the file, milliseconds on the page; null when it is no time. */
export const ms = (s) => (typeof s === 'number' && Number.isFinite(s) && s > 0 && s < 1e11 ? Math.round(s * 1000) : null);

/** A file or folder that is not there. */
export const missing = (err) => err.code === 'ENOENT' || err.code === 'ENOTDIR';

/** The objects of an add-only file, oldest first. Lines that are no JSON object are left out and counted: `bad(count)`. */
export function linesOf(text, bad) {
  const out = [];
  let odd = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let d = null;
    try { d = JSON.parse(line); } catch (err) { if (!(err instanceof SyntaxError)) throw err; }
    if (d && typeof d === 'object' && !Array.isArray(d)) out.push(d); else odd++;
  }
  if (odd) bad(odd);
  return out;
}

/** A plain file's text, or null when there is none. Throws `too_big`, or what the disk says. */
function readPlain(file, max) {
  let fd;
  try {
    if (!fs.lstatSync(file).isFile()) throw new Error('not a plain file');
    fd = fs.openSync(file, 'r');
  } catch (err) {
    if (missing(err)) return null;
    throw err;
  }
  try {
    const size = fs.fstatSync(fd).size;
    if (size > max) throw Object.assign(new Error('too big'), { code: 'too_big' });
    const buf = Buffer.alloc(size);
    let got = 0;
    while (got < size) {
      const n = fs.readSync(fd, buf, got, size - got, got);
      if (!n) break;
      got += n;
    }
    return buf.toString('utf8', 0, got);
  } finally { fs.closeSync(fd); }
}

const isText = (max) => (s) => typeof s === 'string' && s.trim() !== '' && s.length <= max;
/** Is this line a question the page can show? Its choices are answered by number, so one that is no text spoils the line. */
function usable(r) {
  return QUESTION_ID_RE.test(typeof r.id === 'string' ? r.id : '') && isText(100000)(r.text)
    && (r.choices === undefined || r.choices === null || (Array.isArray(r.choices) && r.choices.length <= CHOICES && r.choices.every((c) => typeof c === 'string' && c.length <= 10000)));
}
/** A choice with nothing to read in it is not shown and can't be picked; it keeps its number. */
const blank = (c) => plain(c, CHOICE) === '';
/** Nothing but blanks, as the link's Python counts them (`str.strip`). */
const noWords = (s) => /^[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*$/.test(s);
/** Is this line an answer to the question: a time, and one of its choices or a text? The same rule as `_answers` in the link's relay_store.py. */
function isAnswer(q, r) {
  const choice = r.choice ?? null, text = r.text ?? '';
  return ms(r.at) !== null && (choice === null || (Number.isInteger(choice) && choice >= 1 && choice <= q.choices.length))
    && typeof text === 'string' && (choice !== null || !noWords(text));
}
/** id -> { ...line, state: open | answered | withdrawn, answer }. As the link reads the same files (link/apps/relay_store.py):
 * the first line that is an answer to a question counts. `once` warns one time per sentence. */
function reduce(asked, answers, once) {
  const all = new Map(), bad = (file) => (n) => once(`warning: ${file}: ${n} damaged ${n === 1 ? 'line' : 'lines'} left out`);
  for (const r of linesOf(asked, bad('questions.jsonl'))) {
    if (r.do === 'ask') { if (!usable(r)) once('warning: questions.jsonl: a question without a proper id, text or choices is left out'); else if (!all.has(r.id)) all.set(r.id, { ...r, choices: r.choices || [], state: 'open', answer: null }); }
    else if (r.do === 'withdraw') { const q = all.get(r.id); if (q && q.session === r.session) q.state = 'withdrawn'; }
  }
  for (const r of linesOf(answers, bad('answers.jsonl'))) {
    const q = all.get(r.id);
    if (q && !isAnswer(q, r)) once(`warning: answers.jsonl: a line for question ${q.id} without a proper time, choice or text is ignored`);
    else if (!q) once('warning: answers.jsonl: an answer to a question that is not there is ignored');
    else if (q.state === 'open') Object.assign(q, { state: 'answered', answer: r });
    else if (q.state === 'answered') once(`warning: answers.jsonl: a later answer to question ${q.id} is ignored, the first one counts`);
  }
  return all;
}

const KINDS = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
/** What a file is by its first bytes. */
function kindOf(b) {
  const at = (i, s) => b.toString('latin1', i, i + s.length) === s;
  if (at(0, '\x89PNG\r\n\x1a\n')) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp';
  if (at(0, 'GIF87a') || at(0, 'GIF89a')) return 'image/gif';
  return null;
}
const WIN = process.platform === 'win32';
const same = (a, b) => (WIN ? a.toLowerCase() === b.toLowerCase() : a === b);
/** On a disk of this PC, written out in full: no network path (it would send this PC's sign-in away), no second stream. */
const localPath = (p) => typeof p === 'string' && p.length <= 1000 && !/\p{Cc}/u.test(p) && (WIN ? /^[A-Za-z]:[\\/](?![\\/])[^:]*$/.test(p) : /^\/(?!\/)/.test(p));
const picturesOf = (q) => (Array.isArray(q.pictures) ? q.pictures.slice(0, PICTURES) : []);

/** { fh, size, type } of a picture file, or null. A link or a junction anywhere on the way is refused, as in sessions/docs.js. */
async function openPicture(p, maxBytes, warn) {
  if (!localPath(p)) return null;
  const file = path.resolve(p), type = KINDS[path.extname(file).toLowerCase()];
  if (!type) return null;
  let fh = null, ok = false;
  try {
    const link = await fs.promises.lstat(file);
    if (!link.isFile() || !same(await fs.promises.realpath(file), file)) return null;
    fh = await fs.promises.open(file, 'r');
    const st = await fh.stat();
    if (!st.isFile() || st.ino !== link.ino || !st.size || st.size > maxBytes) return null;
    const head = Buffer.alloc(16);
    await fh.read(head, 0, 16, 0);
    if (kindOf(head) !== type) return null;
    ok = true;
    return { fh, size: st.size, type };
  } catch (err) {
    if (!missing(err)) warn(`warning: a picture of a question could not be opened (${err.code || err.message})`);
    return null;
  } finally { if (!ok) await fh?.close(); }
}

/** What the security log keeps of an answer, as one word to compare. */
const markOf = (id, choice, chars) => `${id}:${choice}:${chars}`;

/** `dir`: the link's questions folder; null turns the whole part off. `given()`: the details of the answers in the security log;
 * an answer it does not show gets `unproven`. Without `given` nothing is marked. */
export function createQuestions({ dir = null, fileBytes, pictureBytes, version = '' } = {}, { now = () => Date.now(), warn = () => {}, given = null } = {}) {
  const at = (name) => path.join(dir, name);
  let kept = null; // { sig, all }
  let told = false, stopped = false;
  const warned = new Set();
  const once = (text) => { if (!warned.has(text)) { warned.add(text); warn(text); } };

  /** Is the folder there, itself and not a link to another one? */
  function here() {
    if (!dir) return false;
    return !!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory();
  }
  const sigOf = (name) => { const s = fs.lstatSync(at(name), { throwIfNoEntry: false }); return s ? `${s.size}:${s.mtimeMs}:${s.ino}` : '-'; };
  /** Says it once per reason, not at every look. */
  let said = '';
  function unread(err) {
    const why = err.code || err.message;
    if (why !== said) warn(`warning: the questions of the sessions could not be read (${why})`);
    said = why;
  }
  function read(fresh = false) {
    const sig = sigOf('questions.jsonl') + '|' + sigOf('answers.jsonl');
    if (!fresh && kept && kept.sig === sig) return kept.all;
    const all = reduce(readPlain(at('questions.jsonl'), fileBytes) ?? '', readPlain(at('answers.jsonl'), fileBytes) ?? '', once);
    said = '';
    kept = checkGiven(all) ? { sig, all } : null;
    return all;
  }
  /** Marks the answers that the security log does not show. False when the log could not be read: then all are marked, until it can. */
  function checkGiven(all) {
    const done = [...all.values()].filter((q) => q.state === 'answered');
    if (!given || !done.length) return true;
    let log = null;
    try { log = new Set(given().map((d) => markOf(d?.questionId, d?.choice, d?.chars))); } catch (err) { once(`warning: the answers could not be compared with the security log (${err.code || err.message})`); }
    for (const { id, answer: a } of done) if (!log?.has(markOf(id, a.choice ?? null, typeof a.text === 'string' ? a.text.length : 0))) unproven.add(a);
    return !!log;
  }
  const unproven = new WeakSet();
  const text = JSON.stringify({ version }) + '\n';
  function announce() {
    if (told || stopped || !here()) return;
    told = true;
    try { if (readPlain(at('page.json'), 10000) !== text) fs.writeFileSync(at('page.json'), text); } catch (err) { warn(`warning: page.json for the questions was not written (${err.code || err.message})`); }
  }

  /** The hub stops: nobody sees a question here any more. Only the file this hub stands for, never a link in its place. */
  function leave() {
    stopped = true;
    if (!told) return;
    told = false;
    try { if (readPlain(at('page.json'), 10000) === text) fs.unlinkSync(at('page.json')); } catch (err) { warn(`warning: page.json for the questions was not taken away (${err.code || err.message})`); }
  }

  const made = new WeakMap(); // a question as the page gets it: masked once, not at every look (a changed file gives new objects)
  function shown(q) {
    if (!made.has(q)) made.set(q, forPage(q));
    return made.get(q);
  }
  function forPage(q) {
    const a = q.answer;
    return {
      id: q.id, at: ms(q.at), state: q.state,
      session: typeof q.session === 'string' && SESSION_RE.test(q.session) ? q.session : null,
      project: plain(q.project, NAME).replace(/\s+/g, ' ') || null,
      text: plain(q.text, TEXT), choices: q.choices.map((c) => plain(c, CHOICE)),
      pictures: picturesOf(q).map((p) => plain(typeof p === 'string' ? p.split(/[\\/]/).pop() : '', NAME)), // names only
      untilThen: plain(q.until_then, SHORT) || null,
      ...(a ? { answer: { at: ms(a.at), choice: Number.isInteger(a.choice) && a.choice >= 1 && a.choice <= q.choices.length ? a.choice : null, text: plain(a.text, TEXT), ...(unproven.has(a) ? { unproven: true } : {}) } } : {}),
    };
  }

  return {
    announce,
    leave,
    /** { on, questions, trouble? }: the open ones, oldest first, then the newest answered ones of the last 7 days. */
    view() {
      if (!here()) return { on: false, questions: [] };
      announce();
      let all;
      try { all = [...read().values()]; } catch (err) { unread(err); return { on: true, questions: [], trouble: err.code === 'too_big' ? 'too_big' : 'unreadable' }; }
      const open = all.filter((q) => q.state === 'open'), since = now() - ANSWERED_MS;
      const done = all.filter((q) => q.state === 'answered' && ms(q.answer.at) >= since).sort((x, y) => y.answer.at - x.answer.at).slice(0, ANSWERED);
      return { on: true, questions: [...open, ...done].slice(0, SHOWN).map(shown), ...(open.length > SHOWN ? { more: open.length - SHOWN } : {}) };
    },
    /** One answer to one open question. Read, checked and written in one go, so of two at the same moment one is told `answered`. */
    answer(id, { choice, text }) {
      if (!here()) throw new QuestionError(404, 'unknown_question');
      let all;
      try { all = read(true); } catch (err) { unread(err); throw new QuestionError(503, 'questions_unavailable'); }
      const q = all.get(id);
      if (!q) throw new QuestionError(404, 'unknown_question');
      if (q.state !== 'open') throw new QuestionError(409, q.state);
      if (choice !== null && !(Number.isInteger(choice) && choice >= 1 && choice <= q.choices.length && !blank(q.choices[choice - 1]))) throw new QuestionError(400, 'bad_choice');
      if (choice === null && noWords(text || '')) throw new QuestionError(400, 'empty');
      const file = at('answers.jsonl');
      let fd;
      try {
        const there = fs.lstatSync(file, { throwIfNoEntry: false });
        if (there && (!there.isFile() || there.nlink > 1)) throw new Error('not a plain file');
        fd = fs.openSync(file, 'a+', 0o600);
        const size = fs.fstatSync(fd).size, last = Buffer.alloc(1);
        const cut = size > 0 && (fs.readSync(fd, last, 0, 1, size - 1), last[0] !== 10); // a line that was cut off must not swallow this one
        const row = JSON.stringify({ id, at: now() / 1000, choice, text: (text || '').toWellFormed() })
          .replace(/[\u0085\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')); // some readers end a line at these
        const line = Buffer.from((cut ? '\n' : '') + row + '\n');
        if (size + line.length > fileBytes) throw Object.assign(new Error('full'), { code: 'too_big' });
        if (fs.writeSync(fd, line) !== line.length) throw new Error('cut off');
        fs.fsyncSync(fd);
      } catch (err) {
        warn(`warning: an answer could not be saved (${err.code || err.message})`);
        throw new QuestionError(503, 'questions_unavailable');
      } finally { if (fd !== undefined) fs.closeSync(fd); kept = null; }
      return { choice, chars: (text || '').length };
    },
    /** The n-th picture (from 1) of a question the page shows: { fh, size, type } for the caller to send and close, or null. */
    async picture(id, n) {
      if (!here()) return null;
      let q;
      try { q = read().get(id); } catch (err) { unread(err); throw new QuestionError(503, 'questions_unavailable'); }
      if (!q || q.state === 'withdrawn') return null;
      return openPicture(picturesOf(q)[n - 1], pictureBytes, warn);
    },
  };
}
