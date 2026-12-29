// "History" on the Usage tab (F19): the figures the hub already has over the last days, one plot per account under each
// other on one time axis, one limit at a time (GET /api/usage/history). Drawn by hand as SVG: a filled shape, red while the
// limit was used up. Readings with a while between them are dots, joined by the shape; where that would guess too much it is
// broken. A limit that started over falls straight down. It ends at the last
// reading: the limit may have started over since, so no figure is carried on to now.
import { request, friendly } from './api.js';
import { isoDay, el, reconcile, say, segCtl, currentView, screenRest, afterScreen, setText, setHidden, setAttr, setClass } from './util.js';
import { pct, dayTime, hhmm, keyOf, byLimit, shortLabel, WEEK } from './limits.js';

const HOUR = 3600000, DAY = 24 * HOUR, FULL = 99.5, SVG = 'http://www.w3.org/2000/svg', W = 1000, H = 100, EDGE = 7; // EDGE: room over 100% and under 0%
const DAYS = [1, 7, 14, 30, 60];
/** On a phone the choice of days is "1d 7d …": five words have no room there. */
function shortDays(g) {
  for (const b of g.querySelectorAll('.seg-b')) {
    setAttr(b, 'aria-label', b.textContent);
    b.replaceChildren(b.dataset.v, el('span', { class: 'wd', text: b.dataset.v === '1' ? ' day' : ' days' }), el('span', { class: 'ab', text: 'd' }));
  }
  return g;
}
/** Two readings further apart than this are not joined. The server thins long times, so the longer the time the wider. */
const gapOf = (days) => Math.min(8 * HOUR, Math.max(1.25 * HOUR, (2.1 * days * DAY) / 400));
/** [[t, percent], ...] in time order -> pieces without a gap in them. */
export function pieces(points, gap) {
  const out = [];
  for (const p of points) { const last = out[out.length - 1]; if (last && p[0] - last[last.length - 1][0] <= gap) last.push(p); else out.push([p]); }
  return out;
}
/** The longest time without a reading that is still joined: longer, and the limit could have started over unseen. */
const joinOf = (label) => (/hour/i.test(label) ? 0 : 4 * DAY);
/**
 * Neighbouring readings no further apart than `join` -> runs [{ full, pts }] of one look each.
 * full: used up from one reading to the next (or until it started over).
 */
export function runs(points, join) {
  const out = [];
  let cur = null;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (b[0] - a[0] > join) { cur = null; continue; }
    const full = a[1] >= FULL && (b[1] >= FULL || b[1] < a[1]);
    if (!cur || cur.full !== full) out.push(cur = { full, pts: [a] });
    // a share only falls when the limit starts over: that is one straight drop, not a slope
    if (b[1] < a[1]) cur.pts.push([b[0], a[1]]);
    cur.pts.push(b);
  }
  return out;
}
const svg = (tag, attrs) => { const n = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };
const dayStart = (t) => new Date(t).setHours(0, 0, 0, 0);
const dayName = (t) => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
const shortAt = (t) => (t < dayStart(Date.now()) ? isoDay(t) + ' ' + hhmm(t) : dayTime(t));
const atText = (t) => (t < dayStart(Date.now()) ? weekDay(t) + ' ' + hhmm(t) : dayTime(t));
const weekDay = (t) => new Date(t).toLocaleDateString([], { weekday: 'short' }) + ', ' + isoDay(t); // "Wed, 2026-12-24"

export function mountHistory(ROOT) {
  const $ = (id) => ROOT.querySelector('#' + id);
  const S = { on: false, data: null, failed: '', days: 14, limit: WEEK, as: 'chart', at: null }; // at: the time pointed at
  const showing = () => { const v = currentView(); return S.on && (!v || v === 'usage'); };
  let timer = 0, turn = 0;

  // ---------- controls ----------
  const limit = el('select', { class: 'set-sel', 'aria-label': 'Limit' });
  limit.addEventListener('change', () => { S.limit = limit.value; S.at = null; render(); });
  const days = shortDays(segCtl('Days', DAYS.map((d) => [d, d === 1 ? '1 day' : d + ' days']), () => S.days, (v) => { if (S.days !== v) { S.days = v; S.at = null; lenses(); tick(); } }));
  const as = segCtl('Show as', [['chart', 'Chart'], ['table', 'Table']], () => S.as, (v) => { S.as = v; render(); });
  $('hs-bar').append(limit, days, as);
  const lenses = () => { days._sync(); as._sync(); };

  // ---------- one account ----------
  const rows = el('div', { class: 'hs-rows' }), axis = el('div', { class: 'hs-axis', 'aria-hidden': 'true' });
  const key = (cls, text) => el('span', {}, el('i', { class: cls, 'aria-hidden': 'true' }), text);
  const legend = el('div', { class: 'hs-key' }, key('k-used', 'Used'), key('k-full', 'Ran out (100%)'), key('k-mark', 'The moment it ran out'));
  $('hs-chart').append(legend, rows, axis);
  function makeRow() {
    const r = { name: el('b', { class: 'hs-name' }), val: el('b', { class: 'hs-val' }), when: el('span', { class: 'hs-when' }), sum: el('span', { class: 'hs-sum' }), none: el('span', { class: 'hs-none', hidden: true }) };
    // one path per look: used, or used up
    r.looks = [['', false], [' full', true]].map(([c, full]) => ({ full, fill: svg('path', { class: 'f' + c }), line: svg('path', { class: 'l' + c }) }));
    r.dots = svg('path', { class: 'd' }); r.fullDots = svg('path', { class: 'd full' });
    const pic = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    r.grid = svg('path', { class: 'g' });
    pic.append(r.grid, ...r.looks.map((k) => k.fill), ...r.looks.map((k) => k.line), r.dots, r.fullDots);
    r.marks = el('span', { class: 'hs-marks', 'aria-hidden': 'true' });
    r.cur = el('i', { class: 'hs-cur', hidden: true }); r.dot = el('i', { class: 'hs-dot', hidden: true }); r.tip = el('span', { class: 'hs-tip', hidden: true });
    const scale = [100, 0].map((v) => { const n = el('span', { class: 'hs-y', 'aria-hidden': 'true', text: v + '%' }); n.style.top = y(v) + '%'; return n; });
    r.plot = el('div', { class: 'hs-plot' }, ...scale, pic, r.marks, r.cur, r.dot, r.tip, r.none);
    const n = el('div', { class: 'hs-row' }, el('div', { class: 'hs-who' }, r.name, el('span', { class: 'hs-now' }, r.val, r.when), r.sum), r.plot);
    n._r = r;
    const point = (e) => {
      const b = r.plot.getBoundingClientRect();
      S.at = S.from + Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)) * (S.to - S.from);
      S.row = n;
      mark();
    };
    r.plot.addEventListener('pointermove', point);
    r.plot.addEventListener('pointerdown', point);
    r.plot.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { S.at = null; mark(); } });
    r.plot.addEventListener('focus', () => { if (S.at === null && r.points.length) { S.at = r.points[r.points.length - 1][0]; S.row = n; mark(); } });
    r.plot.addEventListener('blur', () => { S.at = null; mark(); });
    r.plot.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageUp: -10, PageDown: 10, Home: -1e9, End: 1e9 }[e.key];
      if (!step || !r.points.length || e.ctrlKey || e.altKey || e.metaKey) return;
      e.preventDefault();
      const i = S.at === null ? r.points.length - 1 : nearest(r.points, S.at);
      S.at = r.points[Math.max(0, Math.min(r.points.length - 1, i + step))][0];
      S.row = n;
      mark();
    });
    return n;
  }
  function nearest(ps, t) { let b = 0; for (let i = 1; i < ps.length; i++) if (Math.abs(ps[i][0] - t) < Math.abs(ps[b][0] - t)) b = i; return b; }
  const x = (t) => ((t - S.from) / (S.to - S.from)) * W, y = (v) => EDGE + (H - 2 * EDGE) * (1 - Math.max(0, Math.min(100, v)) / 100);
  const f = (v) => v.toFixed(1);
  function drawRow(n, a) {
    const r = n._r, w = (a.windows || []).find((z) => keyOf(z.label) === S.limit);
    r.points = ((w && w.points) || []).filter((p) => p[0] >= S.from && p[0] <= S.to);
    const name = a.label || a.account, gap = gapOf(S.data.days), parts = pieces(r.points, gap), join = r.join = Math.max(gap, joinOf(S.label));
    const path = (ps) => 'M' + ps.map((p) => f(x(p[0])) + ' ' + f(y(p[1]))).join('L'), dot = (p) => path([p]) + 'h0';
    const all = runs(r.points, join);
    for (const k of r.looks) {
      const own = all.filter((q) => q.full === k.full);
      setAttr(k.line, 'd', own.map((q) => path(q.pts)).join(''));
      setAttr(k.fill, 'd', own.map((q) => path(q.pts) + 'L' + f(x(q.pts[q.pts.length - 1][0])) + ' ' + f(y(0)) + 'L' + f(x(q.pts[0][0])) + ' ' + f(y(0)) + 'Z').join(''));
    }
    // a dot where a time without readings begins or ends, one for a few minutes' worth; readings close together are the line itself
    const ends = parts.flatMap((p, i) => { const z = p[p.length - 1]; return x(z[0]) - x(p[0][0]) < 6 && z[1] >= p[0][1] ? [z] : [...(i ? [p[0]] : []), ...(i < parts.length - 1 ? [z] : [])]; });
    setAttr(r.dots, 'd', ends.filter((p) => p[1] < FULL).map(dot).join('')); setAttr(r.fullDots, 'd', ends.filter((p) => p[1] >= FULL).map(dot).join(''));
    // not for the first reading: when that one ran out is not known
    const full = r.points.filter((p, i, ps) => i && p[1] >= FULL && !(ps[i - 1][1] >= FULL && p[0] - ps[i - 1][0] <= join)).map((p) => p[0]);
    setAttr(r.grid, 'd', [100, 50, 0].map((v) => 'M0 ' + y(v) + 'H' + W).join('') + ticks().map((t) => 'M' + f(x(t.at)) + ' 0V' + H).join(''));
    // the moment it ran out is a mark with a shape of its own, not only a colour
    reconcile(r.marks, full.map((t) => ({ t })), (m) => m.t, () => el('i'), (m, q) => { m.style.left = x(q.t) / 10 + '%'; });
    setText(r.name, name);
    setAttr(r.name, 'title', name);
    const has = r.points.length > 0;
    setHidden(r.none, has);
    setText(r.none, (a.windows || []).length ? 'No readings of this limit in this time.' : 'No readings kept for this account.');
    const top = r.points.reduce((m, p) => Math.max(m, p[1]), 0);
    // whole days back from now, only those with a reading
    const daysIn = (ps) => new Set(ps.map((p) => Math.min(S.data.days - 1, Math.floor((S.to - p[0]) / DAY)))).size;
    const fullDays = daysIn(r.points.filter((p) => p[1] >= FULL)), known = daysIn(r.points);
    // as many times as there are red stretches, one it was already in at the start among them
    const times = full.length + (has && r.points[0][1] >= FULL ? 1 : 0);
    r.words = !has ? '' : times ? 'Ran out ' + (times === 1 ? 'once' : times + ' times') : 'Highest ' + pct(top);
    setAttr(r.sum, 'title', fullDays ? 'Of ' + known + (known === 1 ? ' day' : ' days') + ' with readings, it reached 100% on ' + fullDays + '.' : r.words);
    setText(r.sum, r.words);
    const slide = { role: 'slider', tabindex: '0', 'aria-label': name + ', ' + shortLabel(S.label) + ' used', 'aria-valuemin': '0', 'aria-valuemax': '100' };
    for (const [k, v] of Object.entries(slide)) { if (has) setAttr(r.plot, k, v); else r.plot.removeAttribute(k); }
  }
  /** The time pointed at, on every account at once: a line, the reading nearest to it, its exact figure and time. */
  function mark() {
    for (const n of rows.children) {
      const r = n._r, ps = r.points || [];
      const near = S.at === null || !ps.length ? null : ps[nearest(ps, S.at)];
      const by = near && Math.abs(near[0] - S.at) <= Math.max(gapOf(S.data.days), (S.to - S.from) / 60) ? near : null;
      // no reading at that time: the last one before it, as long as the shape goes on from there
      const hit = by || (S.at === null ? null : (ps.length && S.at < ps[ps.length - 1][0] && ps.findLast((q) => q[0] <= S.at && S.at - q[0] <= r.join)) || null);
      const last = ps[ps.length - 1], p = S.at === null ? last : hit;
      setText(r.val, p ? pct(p[1]) : '');
      setAttr(r.val, 'data-full', String(!!p && p[1] >= FULL));
      setText(r.when, p ? shortAt(p[0]) : S.at !== null && ps.length ? 'No reading' : '');
      setHidden(r.cur, S.at === null);
      setHidden(r.dot, !by); // held figures have no dot: there is no reading at that time
      const own = S.at !== null && S.row === n;
      setHidden(r.tip, !own);
      if (S.at !== null) r.cur.style.left = Math.max(0, Math.min(100, x(own && by ? by[0] : S.at) / 10)) + '%';
      if (by) { r.dot.style.left = x(hit[0]) / 10 + '%'; r.dot.style.top = y(hit[1]) + '%'; setClass(r.dot, 'full', hit[1] >= FULL); }
      if (own) {
        setText(r.tip, hit ? pct(hit[1]) + ' used · ' + atText(hit[0]) : 'No reading · ' + atText(S.at));
        const at = x(by ? by[0] : S.at) / W;
        // beside the point, on the side with more room, and never past the plot's own edges
        const w = r.plot.clientWidth, tw = r.tip.offsetWidth, px = at * w;
        r.tip.style.left = (tw > w ? (w - tw) / 2 : Math.max(0, Math.min(w - tw, at > 0.5 ? px - 10 - tw : px + 10))) + 'px';
      }
      if (ps.length) { const v = hit || last; setAttr(r.plot, 'aria-valuenow', Math.round(v[1])); setAttr(r.plot, 'aria-valuetext', pct(v[1]) + ' used, ' + atText(v[0]) + (r.words ? '. ' + r.words : '')); }
    }
  }
  function ticks() {
    const out = [], d = S.data.days;
    if (d === 1) { const t = new Date(S.to); t.setMinutes(0, 0, 0); while (t.getHours() % 6) t.setHours(t.getHours() - 1); for (; +t > S.from; t.setHours(t.getHours() - 6)) out.push({ at: +t, text: t.toLocaleTimeString([], { hour: 'numeric', hour12: true }) }); return out; }
    const step = { 7: 1, 14: 2, 30: 5, 60: 10 }[d] || Math.ceil(d / 7), t = new Date(dayStart(S.to));
    for (; +t > S.from; t.setDate(t.getDate() - step)) out.push({ at: +t, text: d === 7 ? t.toLocaleDateString([], { weekday: 'short' }) : dayName(t) });
    return out;
  }

  // ---------- the same as a table: the highest share of each day, or of each hour for one day ----------
  const head = el('tr', { role: 'row' }), body = el('tbody', { role: 'rowgroup' });
  $('hs-table').append(el('table', { class: 'hist', role: 'table', 'aria-labelledby': 'hs-cap' }, el('thead', { role: 'rowgroup' }, head), body));
  function drawTable(list) {
    const slot = S.data.days === 1 ? (t) => new Date(t).setMinutes(0, 0, 0) : dayStart, by = new Map();
    const cols = list.map((a) => ((a.windows || []).find((z) => keyOf(z.label) === S.limit) || { points: [] }).points);
    cols.forEach((ps, i) => { for (const [t, v] of ps) { if (t < S.from || t > S.to) continue; const k = slot(t); if (!by.has(k)) by.set(k, []); const r = by.get(k); r[i] = Math.max(r[i] || 0, v); } });
    reconcile(head, [{ k: 'when', t: S.data.days === 1 ? 'Hour' : 'Day' }, ...list.map((a) => ({ k: a.account, t: a.label || a.account }))], (c) => c.k, () => el('th', { scope: 'col', role: 'columnheader' }), (n, c) => { setText(n, c.t); setAttr(n, 'title', c.t); });
    reconcile(body, [...by.entries()].sort((a, b) => b[0] - a[0]), (r) => r[0], () => el('tr', { role: 'row' }, el('th', { scope: 'row', role: 'rowheader' })), (n, [t, vs]) => {
      setText(n.firstElementChild, S.data.days === 1 ? atText(t) : weekDay(t));
      while (n.children.length > list.length + 1) n.lastElementChild.remove();
      while (n.children.length < list.length + 1) n.append(el('td', { role: 'cell' }));
      list.forEach((a, i) => { const c = n.children[i + 1], v = vs[i]; setText(c, v === undefined ? '–' : pct(v)); setAttr(c, 'data-full', String(v >= FULL)); setAttr(c, 'aria-label', v === undefined ? 'no reading' : pct(v)); });
    });
  }

  // ---------- drawing ----------
  function render() {
    if (!S.on) return;
    const d = S.data, list = (d && d.accounts) || [], all = new Map();
    for (const a of list) for (const w of a.windows || []) if ((w.points || []).length && !all.has(keyOf(w.label))) all.set(keyOf(w.label), w.label);
    const has = all.size > 0;
    say($('hs-status'), S.failed && S.failed + (d ? ' Showing the last figures.' : ' Trying again…'), true, 'Could not read the history');
    setHidden($('hs-empty'), has);
    if (!has) setText($('hs-empty'), d ? 'No readings in this time. They come from the Claude apps as they are used.' : S.failed ? 'No figures yet.' : 'Loading history…');
    setHidden(limit, !has);
    setHidden(as, !has);
    setHidden($('hs-chart'), !has || S.as !== 'chart');
    setHidden($('hs-table'), !has || S.as !== 'table');
    setHidden($('hs-note'), !has);
    if (has) {
      const keys = [...all.keys()].sort(byLimit);
      if (!all.has(S.limit)) S.limit = keys[0];
      S.label = all.get(S.limit);
      reconcile(limit, keys, (k) => k, (k) => el('option', { value: k }), (n, k) => setText(n, shortLabel(all.get(k))));
      if (limit.value !== S.limit) limit.value = S.limit;
      S.to = d.at; S.from = d.at - d.days * DAY;
      setText($('hs-cap'), shortLabel(S.label) + ', last ' + (d.days === 1 ? 'day' : d.days + ' days') + (S.as === 'table' ? ': highest share used per ' + (d.days === 1 ? 'hour' : 'day') : ': share used'));
      if (S.as === 'chart') {
        reconcile(rows, list, (a) => a.account, makeRow, drawRow);
        reconcile(axis, ticks(), (t) => t.at, () => el('span'), (n, t) => { setText(n, t.text); n.style.left = x(t.at) / 10 + '%'; setClass(n, 'end', x(t.at) > 0.97 * W); setClass(n, 'start', x(t.at) < 0.03 * W); });
        mark();
      } else drawTable(list);
      setText($('hs-note'), S.as === 'chart' ? 'The dots are real readings; the line joins them. A straight drop: the limit started over. Blank at the end: no newer reading.' : 'The highest reading of each ' + (d.days === 1 ? 'hour' : 'day') + '. A dash: no reading came then.');
    }
    lenses();
  }
  async function load() {
    const mine = ++turn, n = S.days;
    let got = null, bad = null;
    try { got = await request('GET', '/api/usage/history?days=' + n); } catch (e) { bad = e; }
    if (showing()) await screenRest();
    if (mine !== turn) return;
    if (got) S.data = { accounts: got.accounts || [], days: n, at: Date.now() };
    S.failed = !bad ? '' : bad.status === 404 ? 'This hub cannot tell this yet: it needs a restart.' : friendly(bad);
    render();
  }
  async function tick() {
    clearTimeout(timer);
    if (!showing()) return;
    if (!document.hidden) await load();
    clearTimeout(timer);
    timer = setTimeout(() => afterScreen(tick), S.failed ? 10000 : 60000);
  }
  // a press anywhere else puts the pointed-at time away (on a phone nothing "leaves")
  document.addEventListener('pointerdown', (e) => { if (S.on && S.at !== null && !e.target.closest('.hs-plot')) { S.at = null; mark(); } });
  return { draw: () => { S.on = true; render(); }, show: tick, hide: () => { S.on = false; S.at = null; clearTimeout(timer); }, sync: lenses };
}
