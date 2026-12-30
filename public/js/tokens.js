import { request, friendly } from './api.js';
import {
  isoDay, el, reconcile, say, setMeter, segCtl, setting, currentView, screenRest, setText, setHidden, setProp, setAttr,
} from './util.js';
import { modelName } from './row-bits.js';
import { hhmm } from './limits.js';

// "Tokens" on the Usage tab: what the hub counted in the session histories on this PC (docs/token-count.md). One of the places of the Usage tab (usage-views.js).
// "Last hour" is a count of its own (G27): the running sessions that use most right now, a press opens one.
// Four figures that mean different things and cost differently: never one sum of them.

const RANGES = [['hour', 'Last hour'], ['today', 'Today'], ['week', '7 days'], ['all', 'All time']];
const GROUPS = [['accounts', 'Account'], ['projects', 'Project'], ['models', 'Model']];
const KINDS = [
  ['input', 'Input', 'Sent to Claude, not cached'],
  ['output', 'Output', 'Written by Claude'],
  ['cacheWrite', 'Cache write', 'Sent and stored for reuse'],
  ['cacheRead', 'Cache read', 'Stored before and reused'],
];

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
/** 950 -> "950", 12,345,678 -> "12.3M"; the exact figure is in the tooltip. */
const short = (n) => compact.format(Number(n) || 0);
const exact = (n) => (Number(n) || 0).toLocaleString('en');
const many = (n, one, more) => exact(n) + ' ' + (n === 1 ? one : more);
const gb = (n) => (n >= 1e9 ? (n / 1e9).toFixed(n >= 1e10 ? 0 : 1) + ' GB' : Math.max(1, Math.round(n / 1e6)) + ' MB');

export function mountTokens(ROOT) {
  const $ = (id) => ROOT.querySelector('#' + id);
  const S = { on: false, data: null, burn: null, failed: '', range: 'today', group: 'accounts', sort: 'output', down: true };
  const showing = () => { const v = currentView(); return S.on && (!v || v === 'usage'); };

  // ---------- controls ----------
  const pick = (k) => (v) => {
    if (S[k] === v) return;
    const hour = S.range === 'hour';
    S[k] = v;
    if (hour !== (S.range === 'hour')) { S.failed = ''; render(); tick(); } else render(); // (the hour is read from another place)
  };
  const range = segCtl('Time', RANGES, () => S.range, pick('range'));
  const group = segCtl('Grouped by', GROUPS, () => S.group, pick('group'));
  $('tk-bar').append(range, group);
  const segs = [range, group];
  const lenses = () => { for (const g of segs) g._sync(); };

  // ---------- the four figures ----------
  const sums = Object.fromEntries(KINDS.map(([k, name, what]) => {
    const n = el('b');
    $('tk-sums').append(el('div', { class: 'card kpi tk-sum' }, el('span', { class: 'tk-k', text: name }), n, el('span', { class: 'tk-what', text: what })));
    return [k, n];
  }));

  // ---------- the table ----------
  const heads = [['label', ''], ...KINDS].map(([k, name]) => {
    const b = el('button', { type: 'button', text: name, on: { click: () => sortBy(k) } });
    return { k, b, th: el('th', { scope: 'col', role: 'columnheader', 'data-k': k }, b) };
  });
  const body = el('tbody', { role: 'rowgroup' });
  $('tk-table').append(el('table', { class: 'toks', role: 'table', 'aria-labelledby': 'tk-cap' },
    el('thead', { role: 'rowgroup' }, el('tr', { role: 'row' }, ...heads.map((h) => h.th))), body));
  function sortBy(k) {
    if (S.sort === k) S.down = !S.down; else { S.sort = k; S.down = k !== 'label'; }
    render();
  }
  function makeRow() {
    const r = { name: el('th', { scope: 'row', role: 'rowheader', class: 'tk-name' }) };
    const cells = KINDS.map(([k, name]) => (r[k] = el('td', { role: 'cell', 'data-label': name })));
    const n = el('tr', { role: 'row' }, r.name, ...cells);
    n._r = r;
    return n;
  }
  function updateRow(n, x) {
    const r = n._r;
    if (x.sid) {
      // a running session: its name opens it, under it whose it is
      if (!r.go) {
        r.name.append(r.go = el('button', { class: 'tk-go', type: 'button', on: { click: () => openSession(n._sid) } }), r.sub = el('span', { class: 'tk-sub' }));
      }
      n._sid = x.sid;
      setText(r.go, x.label);
      setText(r.sub, x.sub);
      setProp(r.sub, 'title', x.sub);
      setProp(r.go, 'title', 'Open: ' + x.label + '\n' + many(x.replies, 'reply', 'replies') + ' in the last hour');
    } else setText(r.name, x.label);
    if (!x.sid) setProp(r.name, 'title', (x.folder ? x.folder + '\n' : x.id === 'unknown' ? "The Claude apps' records on this PC name no account for these sessions, or two.\n" : '') + many(x.replies, 'reply', 'replies'));
    for (const [k] of KINDS) { setText(r[k], short(x[k])); setProp(r[k], 'title', exact(x[k])); }
  }

  // ---------- the last hour, per running session (its models together) ----------
  function hourOf(d) {
    const by = new Map(), total = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, replies: 0 };
    for (const x of (d && d.sessions) || []) {
      let r = by.get(x.id);
      if (!r) by.set(x.id, r = { id: 's:' + x.id, sid: x.id, label: x.title || '(untitled)', account: x.accountLabel || x.account || 'Unknown account', project: x.project, models: [], input: 0, output: 0, cacheWrite: 0, cacheRead: 0, replies: 0 });
      for (const k of Object.keys(total)) { const v = Number(x[k]) || 0; r[k] += v; total[k] += v; }
      if (x.model) r.models.push(modelName(x.model) || x.model);
    }
    const sessions = [...by.values()].map((r) => ({ ...r, sub: [r.account, r.project, [...new Set(r.models)].join(', ')].filter(Boolean).join(' · ') }));
    return { total, sessions };
  }
  /** On the board, in its panel: the board does it when it is in this document (hub-open-session), else by the address. */
  function openSession(id) {
    if (window.dispatchEvent(new CustomEvent('hub-open-session', { detail: { id }, cancelable: true }))) location.assign('/#s=' + encodeURIComponent(id));
  }
  const PART = 6 * 60000; // the hour is kept in steps of 5 minutes
  function hourNote(d) {
    const from = d.since ? (d.since > d.at - 60 * 60000 + PART ? 'Complete only since ' + hhmm(d.since) + '.' : 'The last 55 to 60 minutes, complete.') : 'Not complete yet: the hub is still reading.';
    return from + ' Running sessions with their agents. Counts of tokens, not a share of your plan limit.';
  }

  // ---------- words ----------
  function progress(st) {
    const first = st.phase === 'first', on = first || (st.phase === 'listing' && st.first);
    setHidden($('tk-prog'), !on);
    if (!on) return;
    const share = st.bytes ? Math.min(100, (100 * st.bytesDone) / st.bytes) : 0;
    setText($('tk-ptext'), !first ? 'First count: looking for histories on this PC' + (st.files ? ', ' + exact(st.files) + ' so far' : '') + '.'
      : 'First count: ' + exact(st.filesDone) + ' of ' + many(st.files, 'history', 'histories') + ', ' + gb(st.bytesDone) + ' of ' + gb(st.bytes) + '. '
        + (st.countedBackTo ? 'Complete from ' + st.countedBackTo + ' on; older days are still coming in.' : 'The newest come first, so the figures still grow.'));
    setHidden($('tk-meter'), !first);
    setAttr($('tk-meter'), 'aria-valuenow', Math.round(share));
    setMeter($('tk-meter').firstElementChild, share);
  }
  function noteText(d) {
    const st = d.state;
    return ['Counted from the histories on this PC' + (d.completeSince ? ', complete since ' + d.completeSince : '') + '. A count, not a share of your plan limit.',
      st.restarted ? 'Its file was damaged on ' + isoDay(st.restarted) + ', so the count started again; the old file was kept.' : '',
      st.unread ? many(st.unread, 'history or folder', 'histories or folders') + ' could not be read and ' + (st.unread === 1 ? 'is' : 'are') + ' tried again.' : ''].filter(Boolean).join(' ');
  }
  const ERR = { newer: 'its file was written by a newer version of the hub' };
  // why the count cannot be shown, or is not the newest (the bold line above it: render)
  function troubleOf(d) {
    if (S.failed) return S.failed + (d ? ' Showing the last figures.' : ' Trying again…');
    if (!d || d.state.phase !== 'error') return '';
    return 'The count stopped: ' + (ERR[d.state.error] || 'something went wrong (' + String(d.state.error || 'unknown') + ')') + '. It tries again in a few minutes.' + (d.ranges.all.total.replies ? ' Showing the last figures.' : '');
  }
  function emptyText(d) {
    if (!d) return S.failed ? 'No figures yet.' : 'Loading tokens…';
    const st = d.state;
    if (st.phase === 'off') return 'This hub does not count tokens: the count is turned off.';
    if (d.ranges.all.total.replies && !st.first) return S.range === 'today' ? 'No replies from Claude yet today.' : 'No replies from Claude in the last 7 days.';
    if (st.phase === 'error') return 'Nothing counted yet.';
    return st.first ? (d.ranges.all.total.replies ? 'Nothing counted for this time yet.' : 'Nothing counted yet. The first figures come in shortly.') : 'No replies from Claude in the histories on this PC.';
  }

  // ---------- drawing ----------
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  function render() {
    if (!S.on) return;
    const hour = S.range === 'hour', d = hour ? S.burn : S.data, R = d && (hour ? hourOf(d) : d.ranges[S.range]), has = !!R && R.total.replies > 0;
    setHidden(group, hour);
    say($('tk-status'), hour ? S.failed && S.failed + (d ? ' Showing the last figures.' : ' Trying again…') : troubleOf(d), true, hour ? 'Could not read the last hour' : S.failed ? 'Could not read the token count' : 'Could not finish the token count');
    if (hour) setHidden($('tk-prog'), true); else if (d) progress(d.state);
    setHidden($('tk-sums'), !has);
    setHidden($('tk-table'), !has);
    setHidden($('tk-empty'), has);
    if (!has) setText($('tk-empty'), !hour ? emptyText(d) : d ? (d.since ? 'No running session has used tokens in the last hour.' : 'Nothing counted for the last hour yet.') : S.failed ? 'No figures yet.' : 'Reading the last hour…');
    setHidden($('tk-note'), !d || (!hour && d.state.phase === 'off'));
    if (d) setText($('tk-note'), hour ? hourNote(d) : noteText(d));
    if (has) {
      for (const [k] of KINDS) { setText(sums[k], short(R.total[k])); setProp(sums[k], 'title', exact(R.total[k])); }
      const name = hour ? 'Session' : GROUPS.find(([v]) => v === S.group)[1];
      setText(heads[0].b, name);
      setText($('tk-cap'), 'Tokens by ' + name.toLowerCase() + ', ' + RANGES.find(([v]) => v === S.range)[1].toLowerCase());
      for (const h of heads) {
        if (h.k === S.sort) setAttr(h.th, 'aria-sort', S.down ? 'descending' : 'ascending'); else h.th.removeAttribute('aria-sort');
      }
      const by = (a, b) => (S.sort === 'label' ? collator.compare(a.label, b.label) : a[S.sort] - b[S.sort]);
      const rows = [...(hour ? R.sessions : R[S.group])].sort((a, b) => (S.down ? -1 : 1) * by(a, b) || collator.compare(a.label, b.label));
      reconcile(body, rows, (x) => x.id, makeRow, updateRow);
    }
    lenses();
  }

  // ---------- reading ----------
  let timer = 0, turn = 0;
  async function load() {
    const mine = ++turn, hour = S.range === 'hour';
    let got = null, bad = null;
    try { got = await request('GET', hour ? '/api/tokens/burn' : '/api/tokens'); } catch (e) { bad = e; }
    if (showing()) await screenRest();
    if (mine !== turn) return;
    if (got) S[hour ? 'burn' : 'data'] = got;
    S.failed = !bad ? '' : hour && bad.status === 404 ? 'This hub cannot tell this yet: it needs a restart.' : friendly(bad);
    render();
  }
  async function tick() {
    clearTimeout(timer);
    if (!showing()) return; // asked again when it shows
    if (!document.hidden) await load();
    clearTimeout(timer);
    const busy = S.range !== 'hour' && S.data && ['listing', 'first'].includes(S.data.state.phase);
    timer = setTimeout(tick, busy ? 3000 : S.range === 'hour' ? 30000 : Math.max(10, setting('refresh')) * 1000);
  }
  return {
    draw: () => { S.on = true; render(); },
    show: tick,
    hide: () => { S.on = false; clearTimeout(timer); },
    sync: lenses,
  };
}
