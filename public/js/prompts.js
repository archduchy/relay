// Hook route, page side: the Away switch and the "Waiting for your answer" cards.
// Everything that came from a session (titles, tool names, view text, questions, options) is set with textContent only.
import { request, friendly } from './api.js';
import { initAway, openAway } from './away.js';
import { rights } from './role.js';
import { ownName } from './marks.js';
import { el, reconcile, morphList, ago, toast, setting, setText, setHidden, setProp, setAttr, currentView, onView, afterScreen, screenRest, setWide } from './util.js';
import { fault, works } from './fault.js';

const $ = (id) => document.getElementById(id);
const P = { openId: null, queueId: null, gone: false, away: { on: false, until: null }, prompts: [], t: 0, busy: false, again: false, seq: 0, started: false, awayBusy: false, deciding: new Set() };
// the cards are the board's: nothing is asked for while another tab shows
const onBoard = () => { const v = currentView(); return !v || v === 'board'; };

const hhmm = (t) => {
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });
};

// ---------- Away switch ----------
function renderAway() {
  const sw = $('away-sw');
  if (!sw) return;
  const on = !!P.away.on;
  // (a poll writes only what changed: a same-value write every 3 s is still a mutation the screen change sees)
  setAttr(sw, 'aria-checked', String(on));
  setProp(sw, 'disabled', !rights().canControl || P.awayBusy);
  const at = on && P.away.until ? hhmm(P.away.until) : '';
  setWide($('away-text'), on ? 'Away mode on' + (at ? ' · until ' + at : '') : 'Away mode off', on ? ' mode on' + (at ? ' ·' : '') : ' mode off');
  $('away').classList.toggle('on', on);
}

async function awayOff() {
  P.awayBusy = true;
  renderAway();
  try {
    const d = await request('POST', '/api/away', { on: false });
    P.seq++;
    if (d && d.away) P.away = d.away;
    toast('Away mode is off. Waiting prompts now appear on the PC screen.', 'ok');
  } catch (e) {
    toast(friendly(e), 'error');
  }
  P.awayBusy = false;
  await poll(true);
}

export const awayOn = () => !!P.away.on;
function awayIsOn(d) {
  P.seq++;
  if (d && d.away) P.away = d.away;
  toast('Away mode is on. Prompts now wait here for your answer.', 'ok');
  renderAway();
  poll(true);
}

// ---------- cards ----------
const DECISION_ERR = {
  gone: 'That prompt is no longer waiting.',
  not_found: 'That prompt is no longer waiting.',
  too_long: "That prompt is too long to allow from here. Deny it or answer at the PC.",
  masked: "Some text in that prompt is masked, so it can't be allowed from here. Deny it or answer at the PC.",
  bad_text: 'That text has a hidden character (some emoji do). Remove it and try again.',
  bad_answer: 'That answer was not accepted. Check it and try again.',
};

function waited(p) { return 'waiting ' + ago(p.createdAt).replace(' ago', ''); }

// the answered card goes; the keyboard moves on to the next waiting one, else to the panel or the page's title
function dropCard(card, p) {
  const had = card.contains(document.activeElement) || document.activeElement === document.body;
  const next = card.nextElementSibling || card.previousElementSibling;
  P.prompts = P.prompts.filter((x) => x.id !== p.id);
  const queue = !!card.closest('#queue-prompts');
  render();
  if (queue) return void gone(p.sessionId); // the answer queue says where the keyboard goes (queue.js)
  if (!had) return;
  const to = next && next.isConnected ? next : P.openId ? $('panel-close') : $('pageTitle');
  if (!to) return;
  if (to !== $('panel-close')) to.tabIndex = -1;
  to.focus({ preventScroll: true });
}

async function decide(card, p, body, doneText) {
  // switched off while it runs; the ones that were off before (Allow on a masked prompt) stay off afterwards
  const btns = [...card.querySelectorAll('button, input')].filter((b) => !b.disabled);
  btns.forEach((b) => { b.disabled = true; });
  P.deciding.add(p.id);
  try {
    await request('POST', '/api/prompts/' + encodeURIComponent(p.id) + '/decision', body);
    P.seq++;
    toast(doneText, 'ok');
    dropCard(card, p);
  } catch (e) {
    const code = e.code || (e.data && e.data.error) || '';
    toast(DECISION_ERR[code] || friendly(e), 'error');
    if (e.status === 404 || code === 'gone') { P.seq++; dropCard(card, p); }
    else btns.forEach((b) => { b.disabled = false; });
    if (card.isConnected) card._sync && card._sync();
  }
  P.deciding.delete(p.id);
  poll(true);
}

function viewBlocks(p) {
  return (p.view || []).map((v) => el('div', { class: 'pr-view' },
    el('p', { class: 'pr-label', text: String(v.label || '') }),
    el('pre', { class: 'pr-pre', tabindex: '0', text: String(v.text || '') })));
}

function notes(p) {
  return [
    p.masked ? el('p', { class: 'pr-note warn', text: p.kind === 'question'
      ? "Some text is masked, so it can't be answered from here: answer it at the PC."
      : "Some text is masked, so it can't be allowed from here: deny it or answer at the PC." }) : null,
    p.clipped ? el('p', { class: 'pr-note warn', text: "Too long to show in full. It can't be allowed from here: deny it or answer at the PC." }) : null,
  ];
}

function permissionActions(card, p) {
  const allow = el('button', { class: 'btn primary', type: 'button', text: 'Allow', disabled: (p.clipped || p.masked) || null });
  const deny = el('button', { class: 'btn danger', type: 'button', text: 'Deny', 'aria-expanded': 'false' });
  const pc = el('button', { class: 'btn', type: 'button', text: 'Answer at the PC' });
  const note = el('input', { type: 'text', maxlength: '500', placeholder: 'Optional note for Claude', autocomplete: 'off', 'aria-label': 'Optional note for Claude' });
  const send = el('button', { class: 'btn danger', type: 'button', text: 'Send deny' });
  const noteRow = el('div', { class: 'pr-note-row', hidden: true }, note, send);
  allow.addEventListener('click', () => decide(card, p, { decision: 'allow' }, 'Allowed.'));
  pc.addEventListener('click', () => decide(card, p, { decision: 'release' }, 'Sent back to the PC screen.'));
  deny.addEventListener('click', () => {
    noteRow.hidden = !noteRow.hidden;
    deny.setAttribute('aria-expanded', String(!noteRow.hidden));
    if (!noteRow.hidden) note.focus();
  });
  send.addEventListener('click', () => {
    const body = { decision: 'deny' };
    const t = note.value.trim();
    if (t) body.note = t.slice(0, 500);
    decide(card, p, body, 'Denied.');
  });
  note.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send.click(); } });
  return [el('div', { class: 'pr-actions' }, allow, deny, pc), noteRow];
}

let UID = 0;
function questionActions(card, p) {
  const uid = ++UID;
  const groups = (p.questions || []).map((q, qi) => {
    const multi = !!q.multiSelect;
    const type = multi ? 'checkbox' : 'radio';
    const name = 'pq' + uid + '_' + qi;
    const opts = (q.options || []).map((o, oi) => {
      const input = el('input', { type, name, id: name + '_' + oi });
      return { input, row: el('label', { class: 'pr-opt', for: name + '_' + oi }, input,
        el('span', { class: 'pr-opt-t' }, el('span', { class: 'pr-opt-l', text: String(o.label || '') }),
          o.description ? el('span', { class: 'pr-opt-d', text: String(o.description) }) : null)) };
    });
    const oi = el('input', { type, name, id: name + '_other' });
    const text = el('input', { type: 'text', maxlength: '500', placeholder: 'Your own answer', autocomplete: 'off', 'aria-label': 'Other answer', disabled: true });
    const otherRow = el('label', { class: 'pr-opt', for: name + '_other' }, oi,
      el('span', { class: 'pr-opt-t' }, el('span', { class: 'pr-opt-l', text: 'Other' })));
    const fs = el('fieldset', { class: 'pr-q' },
      el('legend', {}, q.header ? el('span', { class: 'pr-qh', text: String(q.header) }) : null, el('span', { class: 'pr-qt', text: String(q.question || '') })),
      multi ? el('p', { class: 'pr-hint', text: 'Pick one or more.' }) : null,
      opts.map((o) => o.row), otherRow, text);
    const g = { opts, oi, text, multi };
    fs.addEventListener('change', (e) => {
      if (e.target === oi && oi.checked && multi) opts.forEach((o) => { o.input.checked = false; });
      else if (e.target !== oi && e.target.checked && multi) oi.checked = false;
      text.disabled = !oi.checked;
      if (e.target === oi && oi.checked) text.focus();
      card._sync();
    });
    text.addEventListener('input', () => card._sync());
    text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (!send.disabled) send.click(); } });
    return { g, fs };
  });
  const send = el('button', { class: 'btn primary', type: 'button', text: 'Send answer', disabled: true });
  const pc = el('button', { class: 'btn', type: 'button', text: 'Answer at the PC' });
  const answers = () => groups.map(({ g }) => {
    if (g.oi.checked) return g.text.value.trim() ? { other: g.text.value.trim().slice(0, 500) } : null;
    const idx = g.opts.map((o, i) => (o.input.checked ? i : -1)).filter((i) => i >= 0);
    return idx.length ? { choice: idx } : null;
  });
  card._sync = () => { send.disabled = !!p.masked || !answers().every(Boolean); };
  send.addEventListener('click', () => {
    const a = answers();
    if (!p.masked && a.every(Boolean)) decide(card, p, { decision: 'answer', answers: a }, 'Answer sent.');
  });
  pc.addEventListener('click', () => decide(card, p, { decision: 'release' }, 'Sent back to the PC screen.'));
  return [groups.map((x) => x.fs), el('div', { class: 'pr-actions' }, send, pc)];
}

const flat = (a) => a.flat(Infinity).filter(Boolean);

// a device that may not decide says where it can be done, instead of the buttons
const elsewhere = () => el('p', { class: 'pr-note pr-else', text: "This device can't answer it. Answer at the PC, or on a device with control." });
const titleOf = (p) => ownName(p.sessionId) || p.sessionTitle || 'Unknown session';
function makeCard(p) {
  const w = el('span', { class: 'pr-wait' });
  const card = el('article', { class: 'pr-card', 'aria-label': 'Prompt waiting for your answer' });
  card._w = w;
  card._t = el('h3', { class: 'pr-title', text: titleOf(p) });
  card.append(
    el('div', { class: 'pr-head' },
      card._t,
      el('span', { class: 'pr-meta' },
        p.accountLabel ? el('span', { class: 'badge', text: String(p.accountLabel) }) : null,
        el('span', { class: 'badge accent', text: String(p.toolName || '') }), w)),
    el('p', { class: 'pr-where' },
      el('span', { class: 'pr-cwd', text: String(p.cwd || '(no folder)') }),
      el('span', { class: 'pr-sid', text: 'session ' + String(p.sessionId || '').slice(0, 8) }),
      el('span', { class: 'pr-mode', text: 'mode ' + String(p.permissionMode || 'unknown') })));
  if (p.kind === 'question') {
    card.append(el('p', { class: 'pr-kind', text: 'This session is asking you:' }));
    if (p.clipped || p.masked) card.append(...flat(notes(p)));
    if (rights().canDecide) card.append(...flat(questionActions(card, p)));
    else card.append(...(p.questions || []).map((q) => el('p', { class: 'pr-qt', text: String(q.question || '') })), elsewhere());
  } else {
    card.append(...flat([viewBlocks(p), notes(p)]));
    card.append(...(rights().canDecide ? flat(permissionActions(card, p)) : [elsewhere()]));
  }
  return card;
}

// a poll moves nothing (morphList quiet): a new card opens out of a flat bar, an answered one squeezes shut toward
// its neighbour or merges into the card that takes its place (95-motion.js lists)
function drawList(host, list) {
  morphList(host, '.pr-card', (n) => n.dataset.key, () => {
    setHidden(host, list.length === 0);
    reconcile(host.querySelector('.pr-list'), list, (p) => p.id, makeCard, (c, p) => { setText(c._w, waited(p)); setText(c._t, titleOf(p)); });
  }, { quiet: true });
}

// ---------- for the answer queue (queue.js): who has a prompt here, and the cards of the one it shows ----------
let gone = () => {}, news = () => {};
/** onGone(session id): one of its cards in the queue was answered; onNews(): the prompts were read again. */
export function queueHooks(h) { gone = h.onGone; news = h.onNews; }
export const promptsOf = (id) => P.prompts.filter((p) => p.sessionId === id);
export function setQueueSession(id) { P.queueId = id || null; render(); }

function render() {
  if (P.gone) return;
  setHidden($('away'), false);
  renderAway();
  const b = $('prompts-board');
  if (b) drawList(b, P.prompts);
  const pp = $('panel-prompts');
  if (pp) drawList(pp, P.openId ? promptsOf(P.openId) : []);
  const qp = $('queue-prompts');
  if (qp) drawList(qp, P.queueId ? promptsOf(P.queueId) : []);
}

// a card with something typed or ticked in it that goes although nothing was sent from here: that is said
function lostTyped() {
  const ids = new Set(P.prompts.map((p) => p.id));
  return [...document.querySelectorAll('#prompts-board .pr-card, #panel-prompts .pr-card, #queue-prompts .pr-card')].some((c) => !ids.has(c.dataset.key) && !P.deciding.has(c.dataset.key)
    && [...c.querySelectorAll('input')].some((i) => (i.type === 'text' ? i.value.trim() : i.checked)));
}
/** What the device may do changed: the cards build their buttons once, so they are built again. */
export function setRole() {
  for (const l of document.querySelectorAll('#prompts-board .pr-list, #panel-prompts .pr-list, #queue-prompts .pr-list')) l.replaceChildren();
  render();
}

// ---------- polling ----------
const STALE = {};
async function poll(now) {
  if (P.gone || (!now && (document.hidden || !onBoard()))) return;
  if (P.busy) { if (now) P.again = true; return; }
  P.busy = true;
  const seq = P.seq;
  try {
    const d = await request('GET', '/api/prompts').finally(() => (onBoard() ? screenRest() : null));
    if (seq !== P.seq) throw STALE;
    const wasOn = P.away.on;
    P.away = d.away || { on: false, until: null };
    P.prompts = Array.isArray(d.prompts) ? d.prompts : [];
    works('prompts');
    if (lostTyped()) toast('That prompt is no longer waiting.', 'warn');
    render();
    news();
    if (wasOn && !P.away.on && !P.awayBusy) toast('Away mode is off. Prompts show at the PC again.', 'warn');
  } catch (e) {
    if (e === STALE) P.again = true;
    else if (e.status === 404) hideAll(); // an older hub: nothing to show
    // (no connection and signed out: the board says so)
    else if (fault('prompts', e) && e.status !== 0 && e.status !== 401) toast('The waiting prompts could not be read, so new ones may be missing. ' + friendly(e), 'error');
  }
  P.busy = false;
  if (P.again) { P.again = false; await poll(true); }
}

function hideAll() {
  P.gone = true;
  clearTimeout(P.t);
  for (const id of ['away', 'prompts-board', 'panel-prompts', 'queue-prompts']) { const n = $(id); if (n) n.hidden = true; }
}

function loop() {
  clearTimeout(P.t);
  if (P.gone) return;
  P.t = setTimeout(async () => { await poll(false); loop(); }, Math.max(2, Number(setting('refresh')) || 3) * 1000);
}

export function setOpenSession(id) {
  P.openId = id || null;
  render();
}

export function initPrompts() {
  if (P.started) return;
  P.started = true;
  initAway(awayIsOn);
  $('away-sw').addEventListener('click', () => {
    if (!rights().canControl || P.awayBusy) return;
    if (P.away.on) awayOff(); else openAway();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && onBoard()) poll(true); });
  onView('board', () => afterScreen(() => poll(true)));
  poll(true);
  loop();
}
