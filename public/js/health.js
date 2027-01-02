// The hub's own state on the board (docs/features-build.md G30, G31, G32, G37): one quiet line under the title that is
// not there while all is well. The most important thing is the line; a press shows all of them, each with what to do.
// Its room is always kept (app.css .health), so nothing moves when it comes or goes.
import { el, ago, setText, setHidden, setProp, setAttr, setClass, goView, setWide, commandBox } from './util.js';
import { rights } from './role.js';
import { goesOut } from './out-words.js';
import { sheet } from './marks-menu.js';
import { at12 } from './later.js';
import { usageNotes, dismissNote } from './usage-alert.js';
import { noStore } from './fault.js';

const $ = (id) => document.getElementById(id);
const SEEN = 'hub-signin-seen'; // localStorage: the time of the newest sign-in event he has dismissed
const FULL = 80, RUNS_DRY = 80, SILENT_MS = 5 * 60000;
let last = null; // the last answer of GET /api/sessions
let entries = [];

const many = (n, one, more) => n + ' ' + (n === 1 ? one : more);
const and = (l) => (l.length < 2 ? l.join('') : l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1]);
const seenAt = () => { try { return Number(localStorage.getItem(SEEN)) || 0; } catch (e) { noStore(e); return mem; } };
let mem = 0;
const pctOf = (o) => (o && o.contextLimit > 0 && typeof o.contextTokens === 'number' ? Math.min(100, Math.round(o.contextTokens / o.contextLimit * 100)) : null);

function signinEntry(s) {
  if (!s) return [];
  const out = [];
  if (s.logBroken) out.push({ id: 'log', bad: true, line: 'The security log does not add up', what: 'A line of it was changed or is missing.', todo: 'Look at the Security log tab. If it was not you, press Sign out everything on the Devices tab and get a new code at the PC.', log: true });
  const wrong = s.wrongCodes || 0, desktop = s.desktop || 0, other = Math.max(0, (s.newDevices || 0) - desktop);
  if (!(s.lastAt > seenAt()) || !(wrong || other || desktop)) return out;
  if (wrong || other) {
    out.push({
      id: 'signin', line: and([wrong && many(wrong, 'wrong code', 'wrong codes'), other && many(other, 'new sign-in', 'new sign-ins')].filter(Boolean)) + ' in the last 24 hours',
      what: 'The newest was ' + at12(s.lastAt) + '.' + (desktop ? ' The hub\'s own window signed itself in ' + many(desktop, 'time', 'times') + ' as well.' : ''),
      todo: 'If all of that was you, dismiss it. If not, sign the device out on the Devices tab, or press Sign out everything there.', log: true, dismiss: s.lastAt,
    });
  // the hub's own window signs itself in each time it starts: no warning, and not a word in that window itself
  } else if (!(window.pywebview || rights().desktop)) {
    out.push({
      id: 'desktop', quiet: true, line: 'The desktop app signed in ' + (desktop === 1 ? 'once' : desktop + ' times') + ' in the last 24 hours',
      what: 'The hub\'s own window signs itself in each time it is opened. The newest was ' + at12(s.lastAt) + '.', todo: 'Nothing to do if you opened it.', log: true, dismiss: s.lastAt,
    });
  }
  return out;
}
function operatorEntry(o, op) {
  if (!o) return [];
  const full = pctOf(o), dry = typeof o.usage === 'number' && o.usage >= RUNS_DRY, silent = op && op.attached && op.lastSeenAt && Date.now() - op.lastSeenAt > SILENT_MS;
  if (!(full >= FULL) && !dry && !silent) return [];
  const words = [full >= FULL && 'its context is ' + full + '% full', dry && 'its account has used ' + Math.round(o.usage) + '%', silent && 'it last checked in ' + ago(op.lastSeenAt)].filter(Boolean);
  return [{
    id: 'operator', line: 'Operator: ' + and(words), less: and(words).slice(words[0].length), what: operatorWords(o, op),
    todo: full >= FULL || dry ? 'Start a new operator session on the PC' + (dry ? ', on an account with room,' : '') + ' before this one stops: until then replies depend on it.' : 'See on the PC whether the operator session still runs. Replies wait until it checks in.',
  }];
}
/** "Context 40% · its account 62% used · checked in 1m ago" */
function operatorWords(o, op) {
  const full = pctOf(o);
  return [full !== null && 'Context ' + full + '% full', typeof o.usage === 'number' ? 'its account ' + Math.round(o.usage) + '% used' : 'its account\'s usage is not known', op && op.lastSeenAt && 'checked in ' + ago(op.lastSeenAt)].filter(Boolean).join(' · ');
}
function restartEntry(r) {
  if (!r || !r.needed) return [];
  const f = r.files || [];
  return [{
    id: 'restart', line: 'The hub needs a restart', what: 'Its code changed after it started' + (f.length ? ': ' + f.slice(0, 4).join(', ') + (f.length > 4 ? ' and ' + (f.length - 4) + ' more' : '') : '') + '.',
    todo: 'Stop it on the PC and start it again. Messages that still wait are dropped by it. These two commands do it, typed in the hub\'s folder:', cmd: 'npm stop\nnpm start',
  }];
}
function readingsEntry(l) {
  if (!l || !l.length) return [];
  const s = l.slice().sort((a, b) => a.stopsAt - b.stopsAt), name = (r) => r.label || r.account;
  return [{
    id: 'readings', line: 'Usage of ' + (s.length > 2 ? s.length + ' accounts' : and(s.map(name))) + ' stops moving ' + (s.length > 1 ? 'from ' : 'at ') + at12(s[0].stopsAt),
    what: s.map((r) => name(r) + ': until ' + at12(r.stopsAt)).join(' · '),
    todo: 'On the PC, right-click the tray icon of ' + (s.length > 1 ? 'each of these accounts' : 'that account') + ' once. Its figures then move for another day.',
  }];
}

/** A limit that got close (js/usage-alert.js), until it is dismissed or starts over. */
const usageEntries = () => usageNotes().map((n) => ({
  id: 'usage', line: n.line, what: n.what, todo: 'Sessions on this account stop when it is full. Start new work on an account with more room.', gone: () => dismissNote(n.key),
}));
/** One line: the most important thing first, and how many more there are. */
function drawLine(box, l) {
  if (!box) return;
  const t = box.querySelector('.h-text');
  setHidden(box, !l.length);
  if (!l.length) return;
  setWide(t, l[0].line, l[0].less || 'the last ');
  setProp(t, 'title', l[0].line);
  setText(box.querySelector('.h-more'), l.length > 1 ? l.length - 1 + ' more' : '');
  setClass(box, 'bad', !!l[0].bad);
  setClass(box, 'soft', !!l[0].quiet);
  setClass(box, 'alert', l[0].id === 'signin');
}
/** With every poll, and when something was dismissed. */
export function drawHealth(d = last) {
  last = d;
  const h = (d && d.health) || {}, op = d && d.operator, sign = signinEntry(h.signin), loud = sign.filter((e) => !e.quiet);
  entries = [...loud, ...operatorEntry(h.operator, op), ...restartEntry(h.restart), ...usageEntries(), ...readingsEntry(h.readings), ...sign.filter((e) => e.quiet)];
  drawLine($('health'), entries);
  drawLine($('uhealth'), entries.filter((e) => e.id === 'usage')); // the Usage tab's own
  if (!$('health')) return;
  // how the operator itself does, also while all is well: on its pill, and as the first line of its chat
  const words = h.operator ? operatorWords(h.operator, op) : '';
  setProp($('operator-status'), 'title', [goesOut(op, op && op.lastSeenAt ? ago(op.lastSeenAt) : '').tip, words].filter(Boolean).join('\n'));
  setText($('op-health'), words);
}

function openList(items) {
  const list = el('ul', { class: 'health-l' });
  const shut = sheet({
    title: 'What the hub noticed',
    body: [list],
  });
  const nodes = items.map((e) => el('li', { 'data-id': e.id },
    el('b', { text: e.line }), el('p', { text: e.what }), el('p', { class: 'todo', text: e.todo }), e.cmd ? commandBox(e.cmd) : null,
    e.log && rights().canControl || e.dismiss || e.gone ? el('div', { class: 'health-b' },
      e.log && rights().canControl ? el('button', { class: 'btn small', type: 'button', text: 'Security log', on: { click: () => { shut(); goView('/audit.html'); } } }) : null,
      e.dismiss || e.gone ? el('button', { class: 'btn small', type: 'button', text: 'Dismiss', on: { click: (ev) => dismiss(e, ev.target, shut) } }) : null) : null));
  list.append(...nodes);
}
function dismiss(e, btn, shut) {
  if (e.gone) e.gone();
  else {
    mem = e.dismiss;
    try { localStorage.setItem(SEEN, String(e.dismiss)); } catch (x) { noStore(x); }
  }
  drawHealth();
  const li = btn.closest('li');
  if (li.parentNode.children.length === 1) return shut();
  li.remove();
  document.querySelector('dialog[open] .sheet-top .btn')?.focus();
}
let wired = false;
/** id: the page's own line; the board and the Usage tab share one document. */
export function initHealth(id = 'health') {
  $(id).addEventListener('click', () => openList(id === 'health' ? entries.slice() : entries.filter((e) => e.id === 'usage')));
  setAttr($(id), 'aria-haspopup', 'dialog');
  if (!wired) for (const ev of ['hub-role', 'hub-limit-notes']) document.addEventListener(ev, () => drawHealth());
  wired = true;
  drawHealth();
}
