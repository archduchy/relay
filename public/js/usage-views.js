// The places inside the Usage tab: "Limits | Resets | History | Tokens | Waste | PC" beside the title. Limits is the tiles (usage.js)
// and what the tab opens on; the others trade places with them, so nothing of theirs ever moves a tile. A part shows by
// its class in usage.html (.lim, .res, .his, .tok, .wst, .pcs) and `data-show` on the page's <main>. Here too: Resets (F21).
import {
  el, reconcile, segCtl, command, snapScreen, morphScreen, onClock, screenFade, onSettingsClosed, onView, currentView, afterScreen,
  setText, setHidden, setProp, setAttr,
} from './util.js';
import { resetRows, dayTime, inTime, pct } from './limits.js';

const VIEWS = [['limits', 'Limits', 'Show plan limits'], ['resets', 'Resets', 'Show reset calendar'], ['history', 'History', 'Show usage history'], ['tokens', 'Tokens', 'Show token count'],
  ['waste', 'Could be saved', 'Show which tokens could be saved'], ['pc', 'PC', 'Show what slows this PC']];
/** parts: { resets, history, tokens, waste, pc }, each { show(): it shows now, or again; hide(); sync(): its pills after a change of size }. */
export function mountViews(ROOT, parts) {
  let now = 'limits';
  const showing = () => { const v = currentView(); return !v || v === 'usage'; };
  const swap = segCtl('What to show', VIEWS.map(([v, t]) => [v, t]), () => now, show);
  ROOT.querySelector('#use-switch').append(swap);
  const lenses = () => { swap._sync(); if (parts[now]) parts[now].sync(); };
  function show(v) {
    if (v === now) return;
    const old = snapScreen(ROOT, [], [ROOT.querySelector('h1'), swap]), was = parts[now];
    now = v;
    setAttr(ROOT, 'data-show', v);
    if (was) was.hide();
    const p = parts[v];
    if (p) p.draw();
    lenses();
    onClock(morphScreen(old, ROOT), 'lens', 'kept0', 'kept1');
    screenFade(ROOT);
    if (p) p.show();
  }
  const again = () => { if (parts[now] && showing() && !document.hidden) parts[now].show(); };
  document.addEventListener('visibilitychange', again);
  onView('usage', () => { lenses(); afterScreen(again); });
  onSettingsClosed(lenses);
  addEventListener('resize', () => requestAnimationFrame(lenses));
  for (const [v, , title] of VIEWS) command({ title, run: () => show(v), when: () => now !== v, view: 'usage' });
  lenses();
}

// ---------- when each limit starts over, soonest first (F21) ----------
export function mountResets(ROOT, usage) {
  const $ = (id) => ROOT.querySelector('#' + id);
  let timer = 0;
  const body = el('tbody', { role: 'rowgroup' });
  $('rs-table').append(el('table', { class: 'resets', role: 'table', 'aria-label': 'Resets of every account, soonest first' },
    el('thead', { role: 'rowgroup' }, el('tr', { role: 'row' }, ...['Resets', 'In', 'Account', 'Limit and what is used of it'].map((t) => el('th', { scope: 'col', role: 'columnheader', text: t })))), body));
  function draw() {
    const U = usage(), { rows, unknown } = resetRows((U && U.accounts) || []);
    setHidden($('rs-table'), !rows.length);
    setHidden($('rs-empty'), rows.length > 0);
    if (!rows.length) setText($('rs-empty'), U ? 'No reset time is known right now. One comes with the next figure of an account.' : 'Loading resets…');
    reconcile(body, rows, (r) => r.key, () => el('tr', { role: 'row' }, el('th', { scope: 'row', role: 'rowheader' }), ...[0, 1, 2].map(() => el('td', { role: 'cell' }))), (n, r) => {
      const [when, left, account, limits] = n.children;
      setText(when, dayTime(r.at));
      setText(left, inTime(r.at));
      setText(account, r.account);
      setProp(account, 'title', r.account);
      setText(limits, r.limits.map((l) => l.label + (l.used === null ? '' : ' ' + pct(l.used))).join(', '));
    });
    setHidden($('rs-note'), !U);
    setText($('rs-note'), (unknown.length ? 'Not known: ' + unknown.join('; ') + '. ' : '') + 'A 5-hour limit starts with the first message after a reset, so its next time comes with the next figure.');
  }
  return {
    draw,
    sync: () => {},
    show: () => { draw(); clearInterval(timer); timer = setInterval(() => { if (!document.hidden) afterScreen(draw); }, 30000); },
    hide: () => clearInterval(timer),
  };
}
