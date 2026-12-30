// Templates for the "New session" form (docs/features-build.md F22): folder, model and first message under a name, kept
// in this browser only, like the quick replies. Picking one fills the form in and does nothing else: Start is his.
import { el, say } from './util.js';
import { menu, sheet } from './marks-menu.js';
import { noStore } from './fault.js';

const $ = (id) => document.getElementById(id);
const KEY = 'hub-templates', MOST = 20, LEN = { name: 40, cwd: 400, model: 40, prompt: 4000 };
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
const clean = (x) => ({ name: str(x.name, LEN.name), cwd: str(x.cwd, LEN.cwd), model: str(x.model, LEN.model), prompt: str(x.prompt, LEN.prompt) });
// read each time: another window of this browser may have changed them
function load() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && str(x.name, LEN.name).trim()).slice(0, MOST).map(clean) : [];
  } catch (e) { noStore(e); return []; }
}
function store(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); return true; } catch (e) { return false; }
}
const NOT_KEPT = 'This browser would not keep it. Its storage is off or full.';
const oneLine = (t) => t.replace(/\s+/g, ' ').trim();
const same = (a, b) => a.name.toLowerCase() === b.toLowerCase();
const note = (t, bad) => say($('new-status'), t, bad);

const form = () => ({ cwd: $('new-cwd').value, model: $('new-model').value, prompt: $('new-prompt').value });
function put(t) {
  $('new-cwd').value = t.cwd;
  if ([...$('new-model').options].some((o) => o.value === t.model)) $('new-model').value = t.model;
  $('new-prompt').value = t.prompt;
}
let before = null; // what was typed when a template took its place
function use(t) {
  const now = form(), own = (now.cwd.trim() || now.prompt.trim()) && !load().some((x) => x.cwd === now.cwd && x.prompt === now.prompt);
  if (own) before = now;
  put(t);
  note('Filled in from "' + t.name + '". Nothing is sent until you press Start.' + (own ? ' What you had typed is under Templates.' : ''));
}

function askName({ title, ok, was = '', about, done }) {
  const f = el('input', { type: 'text', maxlength: LEN.name, 'aria-label': 'Name of the template', placeholder: 'For example: fix a bug in the shop' });
  f.value = was;
  sheet({
    title, ok, focus: f, dirty: () => f.value !== was, body: [f, el('p', { class: 'note', text: about })],
    save: (bad) => {
      const name = oneLine(f.value);
      if (!name) return bad('Give it a name.'), false;
      const no = done(name);
      return no ? (bad(no), false) : undefined;
    },
  });
}
function saveNew() {
  const v = form();
  askName({
    title: 'Save as a template', ok: 'Save', about: 'Keeps the folder, the model and the message, in this browser only. A name you have already is replaced.',
    done: (name) => {
      const list = load(), t = clean({ ...v, name }), i = list.findIndex((x) => same(x, name));
      if (i < 0 && list.length >= MOST) return MOST + ' is the most. Delete one first.';
      if (i >= 0) list[i] = t; else list.push(t);
      if (!store(list)) return NOT_KEPT;
      note((i >= 0 ? 'Replaced the template "' : 'Saved the template "') + name + '".');
    },
  });
}
function rename(t) {
  askName({
    title: 'Rename the template', ok: 'Rename', was: t.name, about: 'Only its name changes.',
    done: (name) => {
      const list = load(), i = list.findIndex((x) => same(x, t.name));
      if (i < 0) return 'That template is no longer there.';
      if (list.some((x, k) => k !== i && same(x, name))) return 'Another template has that name.';
      list[i].name = name;
      if (!store(list)) return NOT_KEPT;
      note('Renamed to "' + name + '".');
    },
  });
}
function drop(t) {
  if (!store(load().filter((x) => !same(x, t.name)))) return note(NOT_KEPT, true);
  // (its text goes back in with one press as long as this page is open)
  gone = t;
  note('Deleted the template "' + t.name + '".');
}
let gone = null;

function open() {
  const btn = $('tpl-btn'), list = load(), v = form(), some = v.cwd.trim() || v.prompt.trim(), full = list.length >= MOST;
  const of = (title, run) => () => menu(btn, [{ head: true, text: title }, ...list.map((t) => ({ text: t.name, run: () => run(t) }))], { right: true });
  menu(btn, [
    ...(list.length ? [{ head: true, text: 'Fill in from' }, ...list.map((t) => ({ text: t.name, run: () => use(t) }))] : [{ head: true, text: 'No templates yet' }]),
    { head: true, text: 'This form' },
    { text: 'Save as a template…', disabled: !some, run: saveNew },
    ...(before ? [{ text: 'Put back what I had typed', run: () => { put(before); before = null; note('Your own text is back.'); } }] : []),
    ...(list.length || gone ? [{ head: true, text: 'Change' }] : []),
    ...(list.length ? [{ text: 'Rename…', run: of('Rename', rename) }, { text: 'Delete…', run: of('Delete', drop) }] : []),
    ...(gone ? [{ text: 'Bring back "' + gone.name + '"', disabled: full || list.some((x) => same(x, gone.name)), run: () => { const l = load(); l.push(gone); if (store(l)) { note('"' + gone.name + '" is back.'); gone = null; } else note(NOT_KEPT, true); } }] : []),
  ], { right: true });
}
export function initTemplates() { $('tpl-btn').addEventListener('click', open); }
/** The form was sent: what had been typed before a template is not offered any more. */
export function forgetTyped() { before = null; }
