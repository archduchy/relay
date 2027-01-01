import { request, friendly } from './api.js';
import { changeAside } from './lock.js';
import { keepDrafts } from './drafts.js';
import { rights } from './role.js';
import { nameOf } from './marks.js';
import { when } from './read-bits.js';
import { el, icon, reconcile, morphList, toast, setting, setText, setHidden, setAttr, setProp, currentView, onView, afterScreen, screenRest,
  showDialog, closeDialog, wireDialog, onBeside, foldText, foldOpen, foldClose, clearClosing, tabsLens } from './util.js';
import { fault, works } from './fault.js';
import { tellSheet } from './pass-on.js';

const $ = (id) => document.getElementById(id);
const Q = { S: null, openPanel: null, list: [], trouble: null, more: 0, t: 0, busy: false, again: false, seq: 0, readAt: 0, started: false, sending: new Set(), folded: true, fresh: null };
const FRESH_MS = 5 * 60000; // so long the answer just given stays in sight under the folded list
const LONGEST = 1500; // config questions.answerChars
const onBoard = () => { const v = currentView(); return !v || v === 'board'; };
const waiting = () => Q.list.filter((q) => q.state === 'open');
const picUrl = (q, n) => '/api/questions/' + encodeURIComponent(q.id) + '/pictures/' + n;

// ---------- the number in the tab ----------
function drawTab(n) {
  const a = document.querySelector('#tabs a[href="/"]');
  if (!a) return;
  let b = a.querySelector('.tab-n');
  if (!n && !b) return;
  if (!b) { b = el('span', { class: 'tab-n' }, el('b'), el('span', { class: 'sr' })); a.append(b); }
  const was = b.hidden ? '' : b.firstElementChild.textContent, now = n ? (n > 99 ? '99+' : String(n)) : '';
  setHidden(b, !n);
  setText(b.firstElementChild, now);
  setText(b.lastElementChild, n === 1 ? ' open question' : ' open questions');
  if (was === now) return;
  const lens = document.querySelector('#tabs .lens');
  if (lens) lens._at = null; // the tabs changed width
  tabsLens();
}

// ---------- pictures ----------
/** All pictures of a question are shown equally large, in the shape of the tallest one (within reason: no empty bars). */
function shape(list, ratio) {
  if (!list || !(ratio > 0)) return;
  list._ar = Math.min(list._ar || 9, Math.max(0.8, Math.min(3, ratio)));
  list.style.setProperty('--ask-ar', list._ar.toFixed(3));
}
function picture(q, name, n) {
  const box = el('li', { class: 'ask-pic' });
  const under = q.pictures.length > 1 ? [el('span', { class: 'ask-pic-n', 'aria-hidden': 'true', text: String(n) })] : []; // (never on the picture)
  const draw = () => {
    const img = el('img', { alt: 'Picture ' + n + (name ? ', ' + name : ''), loading: 'lazy', decoding: 'async', draggable: 'false' });
    const b = el('button', { class: 'ask-pic-b', type: 'button', 'aria-label': 'Picture ' + n + ' of ' + q.pictures.length + ', show large' }, img);
    img.addEventListener('error', () => {
      const again = el('button', { class: 'ask-pic-b bad', type: 'button', title: 'Try again' }, icon('info'), el('span', { text: "This picture can't be shown" }), name ? el('span', { class: 'ask-pic-name', text: name }) : null);
      again.addEventListener('click', () => { draw(); box.firstElementChild.focus({ preventScroll: true }); });
      box.replaceChildren(again, ...under);
    });
    img.addEventListener('load', () => shape(box.parentNode, img.naturalWidth / img.naturalHeight));
    img.src = picUrl(q, n);
    b.addEventListener('click', () => showPicture(q, n, b));
    box.replaceChildren(b, ...under);
  };
  draw();
  return box;
}

const V = { q: null, n: 1 };
function turnTo(n) {
  const all = V.q.pictures;
  V.n = Math.min(Math.max(n, 1), all.length);
  setText($('ask-view-title'), all.length > 1 ? 'Picture ' + V.n + ' of ' + all.length : 'Picture');
  setText($('ask-view-name'), all[V.n - 1] || '');
  for (const [id, off] of [['ask-view-prev', V.n <= 1], ['ask-view-next', V.n >= all.length]]) { setHidden($(id), all.length < 2); setProp($(id), 'disabled', off); }
  const img = el('img', { alt: 'Picture ' + V.n + (all[V.n - 1] ? ', ' + all[V.n - 1] : ''), draggable: 'false' });
  img.addEventListener('error', () => { if (img.isConnected) img.replaceWith(el('p', { class: 'muted', text: "This picture can't be shown." })); });
  img.src = picUrl(V.q, V.n);
  $('ask-view-stage').replaceChildren(img);
  setSize(false);
}
function setSize(full) {
  $('ask-view').classList.toggle('actual', full);
  setAttr($('ask-view-size'), 'aria-pressed', String(full));
  setText($('ask-view-size'), full ? 'Fit' : 'Full size');
}
function showPicture(q, n, from) {
  V.q = q;
  turnTo(n);
  showDialog($('ask-view'), from.getBoundingClientRect());
}
function initViewer() {
  const dlg = $('ask-view');
  wireDialog(dlg);
  $('ask-view-prev').append(icon('back'));
  $('ask-view-next').append(icon('next'));
  $('ask-view-close').addEventListener('click', () => closeDialog(dlg));
  $('ask-view-prev').addEventListener('click', () => turnTo(V.n - 1));
  $('ask-view-next').addEventListener('click', () => turnTo(V.n + 1));
  $('ask-view-size').addEventListener('click', () => setSize(!dlg.classList.contains('actual')));
  $('ask-view-stage').addEventListener('click', (e) => { if (e.target.tagName === 'IMG') setSize(!dlg.classList.contains('actual')); });
  onBeside(dlg, () => closeDialog(dlg));
  dlg.addEventListener('close', () => { $('ask-view-stage').replaceChildren(); V.q = null; });
  dlg.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey || !['ArrowLeft', 'ArrowRight'].includes(e.key) || dlg.classList.contains('actual')) return;
    e.preventDefault();
    turnTo(V.n + (e.key === 'ArrowLeft' ? -1 : 1));
  });
}

// ---------- cards ----------
const known = (q) => (q.session && Q.S && Q.S.byId ? Q.S.byId.get(q.session) : null);
function sessionLink(q) {
  if (!q.session) return null;
  const a = el('a', { class: 'ask-from', href: '/#s=' + q.session });
  a.addEventListener('click', (e) => { if (e.ctrlKey || e.shiftKey || e.metaKey) return; e.preventDefault(); Q.openPanel(q.session); });
  return a;
}
function nameLink(a, q) { if (a) { const s = known(q); setText(a, s ? nameOf(s) : 'Open the session'); } }

// what is typed or picked and not sent yet, by question: { text, picked }. Kept with the other half-written texts (drafts.js)
const typed = () => Q.S.answers;
function forgetAnswer(id) { if (typed().delete(id)) keepDrafts(true); }
function answerParts(card, q) {
  const was = typed().get(q.id) || { text: '', picked: 0 };
  let picked = q.choices[was.picked - 1] ? was.picked : 0;
  const some = q.choices.some(Boolean); // a blank choice is not shown; the others keep their numbers
  const text = el('textarea', { rows: '1', maxlength: String(LONGEST), placeholder: some ? 'Add something, or answer in your own words' : 'Your answer', 'aria-label': 'Your answer in your own words' });
  const send = el('button', { class: 'btn primary', type: 'button', text: 'Send answer', disabled: true });
  const btns = q.choices.flatMap((c, i) => {
    if (!c) return [];
    const b = el('button', { class: 'ask-choice', type: 'button', 'aria-pressed': 'false' }, el('span', { class: 'ask-tick', 'aria-hidden': 'true' }), el('span', { text: c }));
    b.addEventListener('click', () => { picked = picked === i + 1 ? 0 : i + 1; changed(); });
    b._n = i + 1;
    return [b];
  });
  const sync = () => {
    for (const b of btns) setAttr(b, 'aria-pressed', String(picked === b._n));
    send.disabled = Q.sending.has(q.id) || !(picked || text.value.trim());
    for (const b of [...btns, text]) b.disabled = Q.sending.has(q.id);
  };
  const changed = () => {
    if (picked || text.value.trim()) typed().set(q.id, { text: text.value, picked }); else typed().delete(q.id);
    keepDrafts();
    sync();
  };
  card._sync = sync;
  text.value = was.text;
  text.addEventListener('input', changed);
  sync();
  const go = () => { if (!send.disabled) sendAnswer(card, q, { choice: picked || null, text: text.value.trim() }); };
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); go(); } });
  send.addEventListener('click', go);
  return [btns.length ? el('div', { class: 'ask-choices', role: 'group', 'aria-label': 'Answers to pick from' }, btns) : null, el('div', { class: 'ask-own' }, text, send)];
}
function lookOnly(q) {
  return [q.choices.some(Boolean) ? el('ul', { class: 'ask-listed' }, q.choices.filter(Boolean).map((c) => el('li', { text: c }))) : null, el('p', { class: 'ask-note', text: 'This device may only look. Answer on a device that may answer.' })];
}
function makeCard(q) {
  const from = sessionLink(q);
  const card = el('article', { class: 'ask-card', tabindex: '-1', 'aria-label': 'Question' + (q.project ? ' from ' + q.project : '') });
  card.append(el('div', { class: 'ask-head' }, el('span', { class: 'ask-project', text: q.project || 'A session' }), from, el('span', { class: 'ask-at', text: when(q.at) })),
    el('p', { class: 'ask-text', text: q.text }));
  if (q.pictures.length) card.append(el('ul', { class: 'ask-pics', 'data-n': String(Math.min(q.pictures.length, 3)), 'aria-label': 'Pictures' }, q.pictures.map((name, i) => picture(q, name, i + 1))));
  for (const n of rights().canSend ? answerParts(card, q) : lookOnly(q)) if (n) card.append(n);
  if (q.untilThen) card.append(el('p', { class: 'ask-note' }, el('b', { text: 'Until then: ' }), q.untilThen));
  card._from = from;
  nameLink(from, q);
  return card;
}
function makeDone(q) {
  const from = sessionLink(q), a = q.answer, said = [a.choice ? q.choices[a.choice - 1] : '', a.text].filter(Boolean).join(' · ');
  const li = el('li', { class: 'ask-done' }, el('p', { class: 'ask-done-q', text: q.text }), el('p', { class: 'ask-done-a' }, icon('check'), el('span', { text: said })),
    a.unproven ? el('p', { class: 'ask-note' }, 'Not in the security log, so this answer may not be from you.') : null,
    el('div', { class: 'ask-head' }, q.project ? el('span', { class: 'ask-project', text: q.project }) : null, from, el('span', { class: 'ask-at', text: when(a.at) })),
    rights().canSend && !a.unproven ? el('button', { class: 'btn small', type: 'button', text: 'Tell other sessions…', on: { click: () => tellSheet(q, said) } }) : null);
  li._from = from;
  nameLink(from, q);
  return li;
}

// the answered card goes; the keyboard moves on to the next question, else to the page's title
function dropCard(card, q, answer) {
  forgetAnswer(q.id);
  const had = card.contains(document.activeElement) || document.activeElement === document.body;
  const next = card.nextElementSibling || card.previousElementSibling;
  Q.list = Q.list.filter((x) => x.id !== q.id);
  if (answer) { Q.list.push({ ...q, state: 'answered', answer }); Q.fresh = q.id; }
  render();
  const to = had && (next && next.isConnected ? next : $('pageTitle'));
  if (to) { to.tabIndex = -1; to.focus({ preventScroll: true }); }
}
const OVER = ['answered', 'withdrawn', 'unknown_question'];
async function sendAnswer(card, q, body) {
  Q.sending.add(q.id);
  card._sync();
  try {
    const { logged } = await request('POST', '/api/questions/' + encodeURIComponent(q.id) + '/answer', body, { landed: () => changeAside((d) => { delete d.answers[q.id]; }) });
    Q.seq++;
    Q.sending.delete(q.id);
    if (logged) toast('Answer saved. The session reads it when it looks.', 'ok');
    else toast('Answer saved, but not in the security log. The session reads it when it looks.', 'warn');
    dropCard(card, q, { at: Date.now(), ...body, ...(logged ? {} : { unproven: true }) });
  } catch (e) {
    Q.sending.delete(q.id);
    toast(friendly(e), 'error');
    if (OVER.includes(e.code || (e.data && e.data.error))) { Q.seq++; dropCard(card, q); } else card._sync();
  }
  poll(true);
}

const WHY = { too_big: "The list of questions got too long to read. Sessions still ask in the chat.", unreadable: "The questions can't be read right now." };
function render() {
  const host = $('asks');
  if (!host) return;
  const open = waiting(), done = Q.list.filter((q) => q.state === 'answered').sort((a, b) => (b.answer.at || 0) - (a.answer.at || 0));
  morphList(host, '.ask-card', (n) => n.dataset.key, () => {
    setHidden(host, !open.length && !done.length && !Q.trouble);
    host.classList.toggle('quiet', !open.length && !Q.trouble);
    setHidden($('asks-head'), !open.length && !Q.trouble);
    setHidden($('asks-count'), !open.length);
    setText($('asks-count'), open.length + Q.more);
    setText($('asks-note'), Q.trouble ? WHY[Q.trouble] || WHY.unreadable : (Q.more ? 'The oldest ' + open.length + ' are shown. ' : '') + 'A session reads your answer the next time it looks. Publishing, paying and deleting are still asked in the chat.');
    reconcile($('asks-list'), open, (q) => q.id, makeCard, (c, q) => nameLink(c._from, q));
  }, { quiet: true });
  const b = $('asks-done-b');
  setHidden(b, !done.length);
  foldText(b, !Q.folded, 'Answered questions · ' + done.length);
  setAttr(b, 'aria-expanded', String(!Q.folded));
  const seen = Q.folded ? done.filter((q) => q.id === Q.fresh && Date.now() - q.answer.at < FRESH_MS) : done, l = $('asks-done');
  reconcile(l, seen, (q) => q.id + (q.answer.unproven ? ' unproven' : ''), makeDone, (c, q) => nameLink(c._from, q));
  if (!l.classList.contains('m-closing')) setHidden(l, !seen.length);
  drawTab(open.length + Q.more);
}
function foldDone() {
  const l = $('asks-done');
  Q.folded = !Q.folded;
  Q.fresh = null;
  if (Q.folded) { foldText($('asks-done-b'), false, $('asks-done-b').lastElementChild.textContent); foldClose('asks-done', l, () => { if (Q.folded) { l.hidden = true; render(); } }); return; }
  clearClosing('asks-done', l);
  l.hidden = false;
  render();
  foldOpen('asks-done', l);
}
/** What the device may do changed: the cards build their buttons once, so they are built again. */
function setRole() { $('asks-list').replaceChildren(); $('asks-done').replaceChildren(); render(); }

// something typed or picked in a question that goes although nothing was sent from here: that is said
function sayLost(list, more) {
  const now = new Map(list.map((q) => [q.id, q.state]));
  for (const id of [...typed().keys()]) {
    if (now.get(id) === 'open' || Q.sending.has(id) || (more && !now.has(id))) continue; // (more: some open ones are not in the list)
    forgetAnswer(id);
    toast(now.get(id) === 'answered' ? 'That question was already answered.' : 'The session took that question back.', 'warn');
  }
}

// ---------- polling: at the page's own pace on the board, now and then on the other tabs (for the number) ----------
const STALE = {}, AWAY_MS = 20000;
async function poll(now) {
  if (!now && (document.hidden || (!onBoard() && Date.now() - Q.readAt < AWAY_MS))) return;
  if (Q.busy) { if (now) Q.again = true; return; }
  Q.busy = true;
  Q.readAt = Date.now();
  const seq = Q.seq;
  try {
    const d = await request('GET', '/api/questions').finally(() => (onBoard() ? screenRest() : null));
    if (seq !== Q.seq) throw STALE;
    const list = Array.isArray(d.questions) ? d.questions : [];
    if (!d.trouble) { if (d.on !== false) sayLost(list, d.more); Q.list = list; Q.more = d.more || 0; }
    Q.trouble = d.trouble || null;
    works('questions');
    render();
  } catch (e) {
    if (e === STALE) Q.again = true;
    else {
      fault('questions', e);
      if (e.status !== 0 && e.status !== 401) { Q.trouble = 'unreadable'; render(); } // (no connection and signed out: the board says so)
    }
  }
  Q.busy = false;
  if (Q.again) { Q.again = false; await poll(true); }
}
function loop() {
  clearTimeout(Q.t);
  Q.t = setTimeout(async () => { await poll(false); loop(); }, Math.max(2, Number(setting('refresh')) || 3) * 1000);
}

export function initQuestions({ S, openPanel }) {
  if (Q.started || !$('asks')) return;
  Object.assign(Q, { S, openPanel, started: true });
  initViewer();
  $('asks-done-b').addEventListener('click', foldDone);
  document.addEventListener('hub-role', setRole);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(true); });
  onView('board', () => afterScreen(() => poll(true)));
  poll(true);
  loop();
}
