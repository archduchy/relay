// "Could be saved", one of the places of the Usage tab (usage-views.js): sessions that used more tokens than their work needed
// (G29), from the hub's own count (tokens.js). Three lists, each with a line on what it means and what to do about it.
// Counts of tokens, never called a share of a limit.
import { request, friendly } from './api.js';
import { el, segCtl, currentView, screenRest, setText, setHidden, setProp } from './util.js';
import { modelName } from './row-bits.js';
import { hhmm } from './limits.js';
import { many, when, quietLine } from './read-bits.js';
import { noteEnded } from './ended.js';
import { openSession, short, exact, some, sayLine } from './report-bits.js';

const FRESH = 60000, SHOWN = 5;
const PARTS = [
  ['long', 'Very long sessions', 'Every reply reads the whole conversation again, so a long one makes each reply cost more.', 'When a task is done, hand over to a fresh session.', (r) => [short(r.tokens) + ' read for each reply', many(r.replies, 'reply', 'replies')]],
  ['wakes', 'Woken after an hour or more', 'After an hour of rest Claude has to read the whole conversation in again, which costs more than a reply in a running one.', 'For new work after a break, start a fresh session from HANDOFF.md.', (r) => ['woken ' + (r.replies === 1 ? 'once' : many(r.replies, 'time')), short(r.tokens) + ' read in again']],
  ['models', 'Workers on expensive models', 'Another session started these, and they ran on Opus or Fable.', 'Ask for Sonnet when the work is routine. For design and hard bugs the model may be right.', (r) => [short(r.tokens) + ' written', many(r.replies, 'reply', 'replies')]],
];

export function mountWaste(ROOT) {
  const X = { on: false, days: 7, by: new Map(), busy: 0, err: '' };
  const showing = () => { const v = currentView(); return X.on && (!v || v === 'usage') && !document.hidden; };
  const days = segCtl('Time', [['1', 'Today'], ['7', '7 days'], ['30', '30 days']], () => String(X.days), (v) => { if (X.days === Number(v)) return; X.days = Number(v); X.err = ''; days._sync(); draw(); read(); });
  const at = el('span', { class: 'muted' }), again = el('button', { class: 'btn small', type: 'button', text: 'Refresh', on: { click: () => read(true) } });
  const say = el('div', {}), list = el('div', { class: 'ws-list' }), note = el('p', { class: 'uhow', hidden: true });
  const body = ROOT.querySelector('#ws-body'), kids = [el('div', { class: 'tk-bar' }, days, el('span', { class: 'past-at' }, at, again)), say, list, note]; // (they come into the page with the first look at this place)

  async function read(force = false) {
    const k = X.days, was = X.by.get(k);
    if (!showing() || X.busy === k || (!force && was && Date.now() - was.at < FRESH)) return;
    X.busy = k;
    X.err = '';
    draw();
    let got = null, err = '';
    try { got = await request('GET', '/api/waste?days=' + k, null, { timeoutMs: 60000 }); } catch (e) { err = e.status === 404 ? 'This hub cannot tell this yet: it needs a restart.' : friendly(e); }
    if (showing()) await screenRest();
    if (got) X.by.set(k, { at: Date.now(), d: got });
    if (X.busy === k) X.busy = 0;
    if (X.days === k) X.err = err;
    draw();
  }
  const row = (say2) => (r) => el('li', {}, el('button', { class: 'past-row ws-row', type: 'button', title: exact(r.tokens) + ' tokens', on: { click: () => { noteEnded({ ...r, id: r.sessionId, model: r.model }); openSession(r.sessionId); } } },
    el('b', { text: r.title || 'A session with no history left' }), el('span', { class: 'ws-n', text: say2(r).join(' · ') }), el('span', { class: 'muted', text: [r.project, r.model && modelName(r.model), r.at && 'last ' + when(r.at)].filter(Boolean).join(' · ') })));
  function sinceText(d) {
    const n = new Date(), from = new Date(n.getFullYear(), n.getMonth(), n.getDate() - (X.days - 1)).getTime();
    const how = !d.since ? 'Not complete yet: the hub is still counting, so sessions may be missing here.' : d.since > from + 60000 ? 'Woken sessions and workers are only counted from ' + when(d.since) + '.' : 'Complete for this time.';
    return how + ' Counts of tokens, not a share of your plan limit.';
  }
  function draw() {
    if (!X.on) return;
    const g = X.by.get(X.days), d = g && g.d, busy = X.busy === X.days;
    setText(at, g ? 'Read ' + hhmm(g.at) : '');
    setProp(again, 'disabled', busy);
    setText(again, busy && g ? 'Reading…' : 'Refresh');
    const none = !!d && PARTS.every(([k]) => !(d[k] || []).length);
    sayLine(say, X.err ? X.err + (d ? ' These are the last figures.' : '') : !d ? 'Reading the token count…' : none ? (d.since ? 'Nothing found: no session used more than it needed in this time.' : 'Nothing counted for this time yet.') : '', (t) => quietLine(t, X.err ? () => read(true) : null, X.err ? 'Could not read the token count' : ''));
    setHidden(note, !d);
    if (d) setText(note, sinceText(d));
    if (list._d === d && list._n === none) return;
    Object.assign(list, { _d: d, _n: none });
    list.replaceChildren(...(d && !none ? PARTS.map(([k, name, what, todo, words]) => el('section', { class: 'card ws-p', 'data-k': k }, el('h2', { class: 'ws-t', text: name }), el('p', { class: 'ws-what' }, what + ' ', el('b', { text: todo })),
      (d[k] || []).length ? some(d[k], SHOWN, row(words)) : el('p', { class: 'muted', text: 'None in this time.' }))) : []));
  }
  return { draw: () => { X.on = true; if (!body.firstChild) body.append(...kids); draw(); }, show: () => read(), hide: () => { X.on = false; }, sync: () => days._sync() };
}
