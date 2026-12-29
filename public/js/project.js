import { request, friendly } from './api.js';
import { el, setText, setHidden, setProp, afterScreen, paletteSource } from './util.js';
import { hhmm } from './limits.js';
import { many, when, quietLine } from './read-bits.js';
import { modelName, needOf, NEED } from './row-bits.js';
import { nameOf } from './marks.js';
import { endedRow, some, fourFigures, sayLine } from './report-bits.js';

const FRESH = 60000;
const STATE = { working: 'Working', needs_you: 'Needs you', stuck: 'Stuck', idle: 'Idle', near_full: 'Near full' };
const stateLine = (s) => (NEED[needOf(s)] || [])[1] || STATE[s.flag] || '';
/** ctx: { S, showing(), openPanel, openProject, title(name) } */
export function projectPart(ctx) {
  const P = { name: '', by: new Map(), busy: '', err: '', names: null };
  const at = el('span', { class: 'muted' }), again = el('button', { class: 'btn small', type: 'button', text: 'Refresh', on: { click: () => read(true) } });
  const where = el('p', { class: 'past-since rd-path' }), say = el('div', {}), body = el('div', { class: 'pj' });
  const node = el('section', { class: 'past-part card', 'data-v': 'project', 'aria-label': 'Project' }, el('div', { class: 'past-bar' }, where, el('span', { class: 'past-at' }, at, again)), say, body);

  function pick(name) { if (P.name !== name) Object.assign(P, { name, err: '', names: null }); }
  async function read(force = false) {
    const k = P.name, was = P.by.get(k);
    if (!k || !ctx.showing() || P.busy === k || (!force && was && Date.now() - was.at < FRESH)) return;
    P.busy = k;
    P.err = '';
    P.names = null;
    draw();
    let got = null, err = '', names = null;
    try { got = await request('GET', '/api/project?name=' + encodeURIComponent(k), null, { timeoutMs: 60000 }); } catch (e) {
      if (e.code === 'ambiguous_project' && e.data && Array.isArray(e.data.names) && e.data.names.length) names = e.data.names.map(String);
      else err = e.code === 'unknown_project' ? 'The hub finds no session of this project from the last 30 days.' : friendly(e);
    }
    if (got) P.by.set(k, { at: Date.now(), d: got });
    if (P.busy === k) P.busy = '';
    if (P.name === k) Object.assign(P, { err, names });
    afterScreen(draw);
  }
  const part = (title, ...kids) => el('section', { class: 'pj-s' }, el('h2', { class: 'sect', text: title }), ...kids);
  const quiet = (text) => el('p', { class: 'muted', text });
  function liveRow(id) {
    const s = ctx.S.byId.get(id);
    if (!s) return el('li', {}, el('span', { class: 'past-row' }, el('b', { text: 'A session that has just ended' })));
    return el('li', {}, el('button', { class: 'past-row', type: 'button', on: { click: () => ctx.openPanel(id) } }, el('b', { text: nameOf(s) }),
      el('span', { class: 'muted', text: [stateLine(s), s.accountLabel, s.model && modelName(s.model)].filter(Boolean).join(' · ') }), s.activity ? el('span', { class: 'past-x', text: s.activity }) : null));
  }
  function draw() {
    const g = P.by.get(P.name), d = g && g.d, busy = P.busy === P.name && !!P.name;
    ctx.title((d && d.project) || P.name);
    setText(where, d ? d.folder || 'Its folder is not known.' : '');
    setText(at, g ? 'Read ' + hhmm(g.at) : '');
    setProp(again, 'disabled', busy);
    setText(again, busy && g ? 'Reading…' : 'Refresh');
    setHidden(again, !!P.names);
    if (P.names) {
      const t = 'Several folders have this name. Which one?';
      sayLine(say, t + P.names.join('\n'), () => el('div', { class: 'pj-which' }, el('p', { text: t }), el('div', { class: 'pj-names' }, ...P.names.map((n) => el('button', { class: 'btn', type: 'button', text: n, on: { click: () => ctx.openProject(n) } })))));
    } else sayLine(say, P.err || (!d ? 'Reading the project. This takes a few seconds.' : ''), (t) => quietLine(t, P.err ? () => read(true) : null, P.err ? 'Could not read the project' : ''));
    if (body._d === d && body._p === P.name) return;
    body._d = d;
    body._p = P.name;
    if (!d) return void body.replaceChildren();
    const w = d.tokens && d.tokens.week, r = d.recap, run = r && ctx.S.byId.get(r.sessionId), was = r && d.ended.find((x) => x.id === r.sessionId), from = run ? nameOf(run) : (was && was.title) || 'a session that has ended';
    body.replaceChildren(
      el('p', { class: 'rp-sum', text: [d.live.length + ' running', many(d.ended.length, 'session') + (d.ended.length >= 20 ? ' (the newest)' : '') + ' ended in the last 7 days', d.handoff ? 'HANDOFF.md written ' + when(d.handoff.at) : 'no HANDOFF.md'].join(' · ') }),
      part('Last recap', r ? el('p', { class: 'pj-recap', text: r.text }) : quiet('No session here has written a recap yet.'), r ? el('p', { class: 'muted pj-from' }, 'Written ' + when(r.at) + ' by ', el('button', { class: 'goto', type: 'button', text: from, on: { click: () => ctx.openPanel(r.sessionId) } })) : null),
      part('Tokens in the last 7 days', w ? fourFigures(w) : quiet('Not known: the hub has not counted these days yet.'), w ? el('p', { class: 'uhow', text: many(w.replies, 'reply', 'replies') + '. A count, not a share of your plan limit.' }) : null),
      part('Running now', d.live.length ? some(d.live, 8, liveRow) : quiet('No session runs here right now.')),
      part('Ended in the last 7 days', d.ended.length ? some(d.ended, 6, (x) => endedRow(x, ctx.openPanel)) : quiet('None.'), d.ended.length ? el('p', { class: 'uhow', text: 'Ended sessions can be read, not answered.' }) : null));
  }
  return { node, draw, pick, show: () => read(), sync: () => {} };
}

/** A project's name on the board opens its page. h: its heading; no name: a heading that is no project. */
export function projectHead(h, label, name, open) {
  if (!name) { if (h._go) { h._go = null; h.replaceChildren(); } return void setText(h, label); }
  if (!h._go) { h._go = el('button', { class: 'proj-go', type: 'button', on: { click: () => open(h._name) } }); h.replaceChildren(h._go); }
  h._name = name;
  setText(h._go, label);
  setProp(h._go, 'title', 'Open the page of ' + name);
}
/** "Project: X" in the command palette, after the sessions. */
export function projectCommands(S, open) {
  setTimeout(() => paletteSource(() => [...new Set(S.all.map((s) => s.project).filter(Boolean))].sort((a, b) => a.localeCompare(b)).map((n) => ({ title: 'Project: ' + n, run: () => open(n) })), 'board'), 0);
}
