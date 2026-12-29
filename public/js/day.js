// The day report (G44), a part of the History page: what was finished on one day, what still runs, how many files were
// changed and how many tokens it took, per project. Read when it is opened; nothing while it is closed.
import { request, friendly } from './api.js';
import { el, setText, setProp, afterScreen, copyText, toast, icon } from './util.js';
import { hhmm } from './limits.js';
import { many, when, quietLine } from './read-bits.js';
import { nameOf } from './marks.js';
import { endedRow, some, fourFigures, fourWords, sayLine } from './report-bits.js';

const BACK = 30, FRESH = 60000;
const pad = (n) => String(n).padStart(2, '0');
const dayAt = (back) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back); };
const iso = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const longDay = (d) => d.toLocaleDateString([], { weekday: 'long' }) + ', ' + iso(d);

/** ctx: { S, showing(), openPanel, openProject } */
export function dayPart(ctx) {
  const D = { back: 0, by: new Map(), busy: '', err: '' }; // by: date -> { at, d }
  const step = (n) => { const b = Math.min(BACK, Math.max(0, D.back + n)); if (b === D.back) return; D.back = b; D.err = ''; draw(); read(); };
  const prev = el('button', { class: 'btn small', type: 'button', 'aria-label': 'The day before', title: 'The day before', on: { click: () => step(1) } }, icon('left'));
  const next = el('button', { class: 'btn small', type: 'button', 'aria-label': 'The day after', title: 'The day after', on: { click: () => step(-1) } }, icon('right'));
  const name = el('h2', { class: 'day-name', 'aria-live': 'polite' }), today = el('button', { class: 'btn small', type: 'button', text: 'Today', on: { click: () => step(-BACK) } });
  const at = el('span', { class: 'muted' }), again = el('button', { class: 'btn small', type: 'button', text: 'Refresh', on: { click: () => read(true) } });
  const copy = el('button', { class: 'btn small', type: 'button', text: 'Copy', title: 'Copy this report as text', on: { click: () => { const g = have(); if (g) copyText(asText(g.d), 'Report copied'); } } });
  // the hub's own window refuses every download: there it is copied
  const save = window.pywebview ? null : el('button', { class: 'btn small', type: 'button', text: 'Save as text', on: { click: saveText } });
  const say = el('div', {}), sum = el('p', { class: 'rp-sum' }), list = el('div', { class: 'rp-list' }), note = el('p', { class: 'uhow' });
  const node = el('section', { class: 'past-part card', 'data-v': 'day', 'aria-label': 'Day report' },
    el('div', { class: 'past-bar' }, el('span', { class: 'day-pick' }, prev, name, next, today), el('span', { class: 'past-at' }, at, copy, save, again)), say, sum, list, note);
  const key = () => iso(dayAt(D.back)), have = () => D.by.get(key());

  async function read(force = false) {
    const k = key(), was = D.by.get(k);
    if (!ctx.showing() || D.busy === k || (!force && was && Date.now() - was.at < FRESH)) return;
    D.busy = k;
    D.err = '';
    draw();
    let got = null, err = '';
    try { got = await request('GET', '/api/day?date=' + k, null, { timeoutMs: 60000 }); } catch (e) { err = e.code === 'bad_date' ? 'The hub keeps no report of that day.' : friendly(e); }
    if (got) D.by.set(k, { at: Date.now(), d: got });
    if (D.busy === k) D.busy = '';
    if (key() === k) D.err = err;
    afterScreen(draw);
  }
  const liveName = (id) => { const s = ctx.S.byId.get(id); return s ? nameOf(s) : 'A session that has just ended'; };
  function project(p) {
    const facts = [p.finished.length ? many(p.finished.length, 'session') + ' finished' : 'Nothing finished', p.live.length && p.live.length + ' still running', p.files === null ? 'changed files not known' : many(p.files, 'file') + ' changed'];
    return el('section', { class: 'rp-p' },
      el('h3', { class: 'rp-t' }, p.project ? el('button', { class: 'goto', type: 'button', text: p.project, title: 'Open the project page', on: { click: () => ctx.openProject(p.project) } }) : 'No folder'),
      el('p', { class: 'rp-facts muted', text: facts.filter(Boolean).join(' · ') }),
      p.tokens ? fourFigures(p.tokens) : null,
      p.finished.length ? some(p.finished, 4, (r) => endedRow({ project: p.project, ...r }, ctx.openPanel)) : null,
      p.live.length ? el('div', { class: 'rp-live' }, el('span', { class: 'muted', text: 'Still running now' }), some(p.live, 6, (id) => el('li', {}, ctx.S.byId.has(id) ? el('button', { class: 'goto', type: 'button', text: liveName(id), on: { click: () => ctx.openPanel(id) } }) : el('span', { class: 'muted', text: liveName(id) })), 'rp-chips')) : null);
  }
  const gaps = (d) => {
    const files = d.projects.some((p) => p.files === null), tokens = d.projects.some((p) => p.tokens === null);
    return [files && 'Changed files are not known where a history cannot be read back that far' + (D.back ? ', which is usual for a past day.' : '.'), tokens && 'Tokens are left out: the hub has not counted all of this day.'].filter(Boolean).join(' ');
  };
  const sumOf = (d) => { const done = d.projects.reduce((n, p) => n + p.finished.length, 0); return [many(done, 'session') + ' finished in ' + many(d.projects.length, 'project'), d.answers ? 'you answered ' + many(d.answers, 'time') + ' through this hub' : ''].filter(Boolean).join(' · '); };
  function draw() {
    const d0 = dayAt(D.back), g = have(), busy = D.busy === key();
    setText(name, D.back === 0 ? 'Today' : D.back === 1 ? 'Yesterday' : longDay(d0));
    setProp(name, 'title', longDay(d0));
    setProp(prev, 'disabled', D.back >= BACK);
    setProp(next, 'disabled', D.back === 0);
    setProp(today, 'disabled', D.back === 0);
    setText(at, g ? 'Read ' + hhmm(g.at) : '');
    setProp(again, 'disabled', busy);
    setText(again, busy && g ? 'Reading…' : 'Refresh');
    const some_ = !!g && g.d.projects.length > 0;
    for (const b of [copy, save]) if (b) setProp(b, 'disabled', !some_);
    sayLine(say, D.err || (!g ? 'Reading the day. This can take a few seconds.' : some_ ? '' : 'Nothing happened on this PC on that day.'), (t) => quietLine(t, D.err ? () => read(true) : null, D.err ? 'Could not read the day' : ''));
    if (list._d === (g && g.d) && !!g) return;
    list._d = g && g.d;
    setText(sum, some_ ? sumOf(g.d) : '');
    list.replaceChildren(...(some_ ? g.d.projects.map(project) : []));
    setText(note, some_ ? gaps(g.d) : '');
  }

  // ---------- as text ----------
  function asText(d) {
    const [y, m, dd] = d.date.split('-').map(Number), out = ['Day report, ' + longDay(new Date(y, m - 1, dd)), sumOf(d), ''];
    for (const p of d.projects) {
      out.push(p.project || 'No folder');
      for (const r of p.finished) out.push('- ' + (r.title || '(untitled)') + ', ended ' + when(r.endedAt) + (r.recap && r.recap.text ? '\n  ' + r.recap.text.replace(/\s*\n\s*/g, '\n  ') : ''));
      if (!p.finished.length) out.push('- Nothing finished');
      if (p.live.length) out.push('Still running: ' + p.live.map(liveName).join('; '));
      out.push('Files changed: ' + (p.files === null ? 'not known' : p.files), 'Tokens: ' + (p.tokens ? fourWords(p.tokens) : 'not counted'), '');
    }
    return out.join('\n').trimEnd() + '\n';
  }
  function saveText() {
    const g = have();
    if (!g) return;
    const url = URL.createObjectURL(new Blob([asText(g.d)], { type: 'text/plain;charset=utf-8' })), a = el('a', { href: url, download: 'Day report ' + g.d.date + '.txt', hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    toast('Saving the report as a text file', 'ok');
  }
  return { node, draw, show: () => read(), sync: () => {} };
}
