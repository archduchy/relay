// The Away dialog (docs/features-build.md G33, G34): first "Ready to leave?", what the hub can see of the PC, then until
// when, the sign-in code and "Turn on". The check's list keeps its room from the start, so its answer moves no field.
import { request, friendly, CLOCK_BEHIND } from './api.js';
import { el, say, showDialog, closeDialog, wireDialog, onBeside, segCtl, commandBoxes, setText, setHidden, setAttr, setClass, setMark } from './util.js';
import { at12 } from './later.js';

const $ = (id) => document.getElementById(id);
const MIN = 60000, HOUR = 60 * MIN, MAX = 12 * HOUR, STEP = 15 * MIN;
let pick = 'max', seg = null, done = null, busy = false, asked = 0, timer = 0;

// ---------- until when ----------
function times() {
  const now = Date.now(), list = [];
  for (let t = Math.ceil((now + 10 * MIN) / STEP) * STEP; t <= now + MAX - MIN; t += STEP) list.push(t);
  return list;
}
const untilNow = () => (pick === 'time' ? Number($('away-time').value) : Date.now() + (pick === 'max' ? 12 : Number(pick)) * HOUR);
function drawUntil() {
  setHidden($('away-time'), pick !== 'time');
  setText($('away-says'), 'Turns itself off at ' + at12(untilNow()).replace(/^tomorrow at (.*)$/, '$1 tomorrow') + ', or when you turn it off.');
}

// ---------- ready to leave? ----------
const ITEMS = [
  ['hook', 'Hook block', 'On the PC, paste the hook block into the Claude settings (see the hub\'s notes).'],
  ['operator', 'Operator', 'Start the operator session on the PC: until then messages wait.'],
  ['sleep', 'Sleep', 'Windows Settings › System › Power: set sleep while plugged in to Never.'],
  ['usage', 'Usage', 'Those sessions may stop while you are away. Move big work to an account with room.'],
  ['prompts', 'Open prompts', 'Answer it on the PC before you leave: a box already open there does not come here.'],
];
// what to do when the hub could not tell
const LOOK = { hook: 'Look in the Claude settings on the PC.', sleep: 'Look in Windows Settings › System › Power.', usage: 'Right-click an account\'s tray icon on the PC, then look at the Usage tab.', prompts: 'Look at the PC screen before you leave.', operator: 'Look at the operator session on the PC.' };
// the longest answer of each (src/health.js): the fields under the list stand from the start where they are when it has come
const LONGEST = { hook: 'The hook block is not in the Claude settings: prompts stay on the PC screen.', operator: 'The operator session isn\'t running: no message goes out until it does.', sleep: 'The PC sleeps on mains power after 30 min without use.', usage: 'Over 80% used: Account 1 (100%), Account 2 (100%), Account 3 (100%).', prompts: '10 sessions may be waiting on a prompt on the PC screen.' };
const MARK = { yes: ['check', 'Yes'], no: ['!', 'No'], unknown: ['?', 'Could not tell'], wait: ['·', 'Checking'] };
function drawItem(li, state, text, todo) {
  setAttr(li, 'data-ok', state);
  setMark(li._r.ico, MARK[state][0]);
  setText(li._r.word, MARK[state][1] + '. ');
  setText(li._r.text, text);
  setText(li._r.todo, todo);
  setHidden(li._r.todo, !todo);
}
function keepRoom(list) {
  list.style.minHeight = '';
  ITEMS.forEach(([id, , todo], i) => drawItem(list.children[i], 'wait', LONGEST[id], todo.length > LOOK[id].length ? todo : LOOK[id]));
  list.style.minHeight = list.offsetHeight + 'px';
}
async function check() {
  const mine = ++asked, rows = $('away-items').children, sum = $('away-sum');
  setHidden($('away-ready'), false);
  setText(sum, 'Checking…');
  keepRoom($('away-items'));
  ITEMS.forEach(([, name], i) => drawItem(rows[i], 'wait', name, ''));
  let d = null;
  try { d = await request('GET', '/api/away/check'); } catch (e) {
    if (mine !== asked) return;
    if (e.status === 404) return void setHidden($('away-ready'), true); // an older hub cannot check
    setText(sum, 'Could not check. ' + friendly(e));
    return void ITEMS.forEach(([id, name], i) => drawItem(rows[i], 'unknown', name, LOOK[id]));
  }
  if (mine !== asked) return;
  let bad = 0, unknown = 0;
  ITEMS.forEach(([id, name, todo], i) => {
    const x = (d.items || []).find((it) => it.id === id), ok = x ? x.ok : null;
    if (ok === false) bad++; else if (ok !== true) unknown++;
    drawItem(rows[i], ok === true ? 'yes' : ok === false ? 'no' : 'unknown', (x && x.text) || name, ok === true ? '' : ok === false ? todo : LOOK[id]);
  });
  setText(sum, bad ? bad + (bad === 1 ? ' thing' : ' things') + ' to do first' : unknown ? 'Nothing against it, ' + unknown + ' could not be told' : 'Yes, all five are fine');
  setClass(sum, 'bad', bad > 0);
}

// ---------- the dialog ----------
export function openAway() {
  $('away-code').value = '';
  say($('away-status'), '');
  $('away-go').disabled = true;
  pick = 'max';
  const sel = $('away-time'), list = times();
  sel.replaceChildren(...list.map((t) => el('option', { value: String(t), text: at12(t).replace(/^tomorrow at (.*)$/, '$1 tomorrow') })));
  sel.value = String(list.find((t) => t >= Date.now() + 2 * HOUR) || list[0]);
  drawUntil();
  clearInterval(timer);
  timer = setInterval(drawUntil, 20000);
  showDialog($('away-dialog'));
  seg._sync();
  $('away-code').focus({ preventScroll: true });
  $('away-dialog').scrollTop = 0;
  check();
}
async function turnOn(e) {
  e.preventDefault();
  const code = $('away-code').value;
  if (!/^\d{7}$/.test(code) || busy) return;
  busy = true;
  $('away-go').disabled = true;
  say($('away-status'), 'Checking…');
  // (12 hours is the hub's own limit: nothing is sent for it)
  const body = { on: true, code };
  if (pick !== 'max') body.until = untilNow();
  try {
    const d = await request('POST', '/api/away', body, { noRedirect: true });
    closeDialog($('away-dialog'));
    done(d);
  } catch (err) {
    // (a time that does not work does not use the code up)
    if (err.code !== 'bad_until') $('away-code').value = '';
    if (err.status === 401 && err.code === 'denied') say($('away-status'), 'That code was not accepted. Each code works once: wait for the next one.', true);
    else if (err.code === 'clock_behind') say($('away-status'), CLOCK_BEHIND, true);
    else if (err.status === 429) {
      const s = Number(err.data && err.data.retryAfterSec) || 0;
      say($('away-status'), s ? 'Too many wrong codes. Try again in ' + s + ' s.' : 'Too many wrong codes. Wait a moment and try again.', true);
    } else say($('away-status'), friendly(err), true);
    $('away-go').disabled = !/^\d{7}$/.test($('away-code').value);
    $('away-code').focus();
  }
  busy = false;
}
/** onDone(answer): Away is on. */
export function initAway(onDone) {
  done = onDone;
  const dlg = $('away-dialog');
  wireDialog(dlg);
  commandBoxes(dlg);
  onBeside(dlg, () => closeDialog(dlg));
  dlg.addEventListener('close', () => { clearInterval(timer); asked++; });
  $('away-cancel').addEventListener('click', () => closeDialog(dlg));
  seg = segCtl('Until', [['1', '1 hour'], ['3', '3 hours'], ['max', '12 hours'], ['time', 'A time']], () => pick, (v) => { pick = v; seg._sync(); drawUntil(); });
  $('away-until').prepend(seg);
  $('away-time').addEventListener('change', drawUntil);
  $('away-code').addEventListener('input', () => {
    const c = $('away-code');
    c.value = c.value.replace(/\D/g, '').slice(0, 7);
    $('away-go').disabled = busy || !/^\d{7}$/.test(c.value);
  });
  $('away-form').addEventListener('submit', turnOn);
  $('away-items').replaceChildren(...ITEMS.map(([id]) => {
    const r = { ico: el('span', { class: 'ico', 'aria-hidden': 'true' }), word: el('span', { class: 'sr' }), text: el('span'), todo: el('p', { class: 'todo', hidden: true }) };
    const li = el('li', { 'data-id': id }, r.ico, el('div', {}, el('p', {}, r.word, r.text), r.todo));
    li._r = r;
    return li;
  }));
}
