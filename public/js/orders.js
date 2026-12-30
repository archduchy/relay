import { request } from './api.js';
import { nameOf } from './marks.js';
import { when } from './read-bits.js';
import { el, reconcile, setText, setHidden, setAttr, currentView, onView, afterScreen, screenRest, foldText, foldOpen, foldClose, clearClosing } from './util.js';
import { fault, works } from './fault.js';

const $ = (id) => document.getElementById(id);
const O = { S: null, openPanel: null, d: null, sig: '', open: false, busy: false, trouble: false, started: false };
const EVERY = 15000;
const onBoard = () => { const v = currentView(); return !v || v === 'board'; };
const STATE = { asked: 'Asked', doing: 'Being done', finished: 'Finished', dropped: 'Dropped' };
const counts = (p, all) => [['asked', 'asked'], ['doing', 'being done'], ...(all ? [['finished', 'finished'], ['dropped', 'dropped']] : [])].filter(([k]) => p[k]).map(([k, w]) => p[k] + ' ' + w).join(' · ');
const short = (t) => ({ blender: 'Blender', memory: 'Memory', 'test-line': 'Test line' })[t.thing] || t.label;
const inUse = (t) => short(t) + ' in use' + (t.until ? ' until ' + when(t.until) : '');

function from(id) {
  if (!id) return null;
  const s = O.S.byId.get(id), a = el('a', { class: 'ask-from', href: '/#s=' + id, text: s ? nameOf(s) : 'Open the session' });
  a.addEventListener('click', (e) => { if (e.ctrlKey || e.shiftKey || e.metaKey) return; e.preventDefault(); O.openPanel(id); });
  return a;
}
function order(o) {
  const words = el('button', { class: 'ord-words', type: 'button', 'aria-expanded': 'false', title: 'Show all of it, or less' }, el('span', { text: o.words }));
  words.addEventListener('click', () => setAttr(words, 'aria-expanded', String(words.getAttribute('aria-expanded') !== 'true')));
  return el('li', { class: 'ord', 'data-state': o.state }, el('span', { class: 'badge' + (o.state === 'doing' ? ' accent' : ''), text: STATE[o.state] || o.state }),
    el('div', { class: 'ord-main' }, words, o.note ? el('p', { class: 'ask-note', text: o.note }) : null, el('div', { class: 'ask-head' }, from(o.session), el('span', { class: 'ask-at', text: when(o.at) }))));
}
const SAYS = { has: (t) => 'In use until ' + when(t.until), waits: () => 'Waits', next: (t) => 'Is next, its place is kept until ' + when(t.until) };
function ticket(t) {
  return el('li', { class: 'ord' }, el('span', { class: 'badge' + (t.state === 'has' ? ' accent' : ''), text: short(t) }),
    el('div', { class: 'ord-main' }, el('p', { class: 'ord-t', text: (SAYS[t.state] || SAYS.waits)(t) + (t.for ? ': ' + t.for : '') }), t.session ? el('div', { class: 'ask-head' }, from(t.session)) : null));
}
function parts(d) {
  const out = d.projects.map((p) => ({ key: 'p-' + p.project, title: p.project, sum: counts(p, true), rows: () => p.orders.map(order), data: p }));
  if (d.queue.length) out.unshift({ key: 'queue', title: 'Queue', sum: '', rows: () => d.queue.map(ticket), data: d.queue });
  return out;
}
function render() {
  const host = $('orders'), d = O.d;
  if (!host) return;
  const some = O.trouble || (!!d && (d.projects.length > 0 || d.queue.length > 0));
  setHidden(host, !some);
  if (!some) return;
  const { projects, queue } = d || { projects: [], queue: [] };
  const all = projects.reduce((a, p) => ({ asked: a.asked + p.asked, doing: a.doing + p.doing }), { asked: 0, doing: 0 });
  foldText($('orders-b'), O.open, 'Orders and queue');
  setAttr($('orders-b'), 'aria-expanded', String(O.open));
  setText($('orders-sum'), [counts(all) || (projects.length ? 'no open orders' : ''), ...queue.filter((t) => t.state === 'has').map(inUse), O.trouble ? "some of it can't be read right now" : ''].filter(Boolean).join(' · '));
  if (!O.open) return;
  // a part is built again only when something in it changed (an order opened to its full words stays open)
  reconcile($('orders-list'), parts({ projects, queue }), (p) => p.key, () => el('section', { class: 'ord-part' }), (n, p) => {
    const sig = JSON.stringify([p.data, O.S.byId.size]);
    if (n._sig === sig) return;
    n._sig = sig;
    n.replaceChildren(el('h3', {}, el('span', { text: p.title }), p.sum ? el('span', { class: 'ord-sum', text: p.sum }) : null), el('ul', {}, p.rows()));
  });
}
function fold() {
  const l = $('orders-list');
  O.open = !O.open;
  if (!O.open) { render(); foldClose('orders', l, () => { if (!O.open) l.hidden = true; }); return; }
  clearClosing('orders', l);
  l.hidden = false;
  render();
  foldOpen('orders', l);
}
async function poll(now) {
  if (O.busy || !onBoard() || (!now && document.hidden)) return;
  O.busy = true;
  try {
    O.d = await request('GET', '/api/orders').finally(screenRest);
    O.trouble = !!O.d.trouble;
    works('orders');
    render();
  } catch (e) {
    fault('orders', e);
    if (e.status !== 0 && e.status !== 401) { O.trouble = true; render(); } // (no connection and signed out: the board says so)
  }
  O.busy = false;
}
export function initOrders({ S, openPanel }) {
  if (O.started || !$('orders')) return;
  Object.assign(O, { S, openPanel, started: true });
  $('orders-b').addEventListener('click', fold);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(true); });
  onView('board', () => afterScreen(() => poll(true)));
  poll(true);
  setInterval(() => poll(false), EVERY);
}
