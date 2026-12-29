// Settings › Versions › Compare: which files differ between a version and the code now or another version, and the
// changed lines (GET /api/backups/:id/plan and /diff; control devices only, src/version-diff.js). Paths and lines go in
// as text. Always read from the older one to the newer one, whichever way round they were picked.
import { request, friendly } from './api.js';
import { rights } from './role.js';
import { el, clock, say, setText, showDialog, closeDialog, wireDialog, T } from './util.js';

const WAIT = { timeoutMs: 120000 }, NOW = 'now', LOOK_AT_MOST = 80;
const WORDS = {
  damaged: 'That version is damaged (a file is missing or changed), so this cannot be compared.',
  unsafe_path: 'A folder on the way is a link or junction, so the hub does not read it.',
  unknown_path: 'Neither side has that file any more.',
  not_found: 'That version is gone.',
  bad_path: 'The hub does not accept that file name.', bad_id: 'That version is gone.',
  busy: 'Another backup or revert is running. Try again in a moment.',
};
const why = (e) => WORDS[e.code] || (e.status === 404 ? 'This hub cannot compare versions yet. It needs a restart.' : friendly(e));
const plural = (n, one) => n.toLocaleString() + ' ' + one + (n === 1 ? '' : 's');
const url = (id, rest) => '/api/backups/' + encodeURIComponent(id) + rest;

/** What each file is in a version, seen from the code now; `sure`: the hub's lists are whole, so what is in none is equal. */
function sides(plan) {
  const m = new Map(), g = (k) => (plan[k] && Array.isArray(plan[k].paths) ? plan[k] : { paths: [], more: 0 });
  for (const p of g('changed').paths) m.set(p, 'other'); // both have it, not the same
  for (const p of g('added').paths) m.set(p, 'only'); // the version has it, the code now does not
  for (const p of g('removed').paths) m.set(p, 'not'); // the code now has it, the version does not
  const more = ['changed', 'added', 'removed'].reduce((n, k) => n + (g(k).more || 0), 0);
  return { at: (p) => m.get(p) || (more ? '?' : 'same'), paths: [...m.keys()], more };
}
/** The state of one file between two versions, both told by how they differ from the code now; '?' has to be looked at. */
function between(a, b) {
  if (a === '?' || b === '?') return '?';
  const has = (s) => s === 'other' || s === 'only' || s === 'same';
  if (a === 'not' || b === 'not') return a === b ? 'same' : has(a) ? 'removed' : 'added';
  if (a === 'only' && b === 'same') return 'removed'; // (neither the code now nor the newer version has it)
  if (a === 'same' && b === 'only') return 'added';
  if (a === 'same' && b === 'same') return 'same';
  return a === b ? '?' : 'changed';
}

function lines(d) {
  const signs = { ' ': ['', ''], '+': ['+', 'Added: '], '-': ['−', 'Removed: '] };
  return (d.hunks || []).map((h) => {
    let a = h.a, b = h.b;
    return el('div', { class: 'vd-hunk' }, ...(h.lines || []).map(([s, text]) => {
      const n = s === '-' ? a++ : b++;
      if (s === ' ') a++;
      const [sign, word] = signs[s] || signs[' '];
      return el('div', { class: 'vd-l', 'data-s': s === '+' ? 'add' : s === '-' ? 'del' : 'same' },
        el('span', { class: 'n', 'aria-hidden': 'true', text: String(n) }), el('span', { class: 's', 'aria-hidden': 'true', text: sign }),
        word ? el('span', { class: 'sr', text: word }) : null, el('span', { class: 't', text: String(text) }));
    }));
  });
}
function endsOnly(d) {
  const of = (s) => (d.hunks || []).flatMap((h) => h.lines.filter((l) => l[0] === s).map((l) => l[1])).join('\n');
  const gone = of('-');
  return d.state === 'changed' && !d.cut && (d.hunks || []).length > 0 && gone === of('+');
}
function body(d) {
  const p = (text) => el('p', { class: 'vd-note', text });
  if (d.state === 'same') return [p('The same on both sides.')];
  if (d.state === 'binary') return [p('Not a text file (a picture, say): there are no lines to show.')];
  if (d.state === 'too_big') return [p('Too big to show line by line (over 1 MB or 20,000 lines).')];
  if (endsOnly(d)) return [p('Only the line ends or the end of the file differ; the text is the same.')];
  if (!(d.hunks || []).length) return [p('The file is empty.')];
  return [...lines(d), d.cut ? p('The difference is longer: only its first 2,000 lines are shown.') : null].filter(Boolean);
}

/** `v`: the version whose Compare was pressed; `versions`: all of them, newest first; `nameOf` as the list shows them. */
export function compareVersions(v, versions, nameOf) {
  let run = 0;
  const label = (x) => nameOf(x) + ' · ' + clock(x.createdAt);
  const pick = el('select', { class: 'set-sel', 'aria-label': 'Compare with' }, el('option', { value: NOW, text: 'The code now' }),
    ...versions.filter((x) => x.id !== v.id).map((x) => el('option', { value: x.id, text: label(x) })));
  const st = el('p', { class: 'status', role: 'status', 'aria-live': 'polite' });
  const list = el('div', { class: 'vd-list' }), dir = el('p', { class: 'for vd-dir' });
  const shut = el('button', { class: 'btn', type: 'button', text: 'Close' });
  const dlg = el('dialog', { class: 'sheet vdiff', 'aria-labelledby': 'vd-title' },
    el('div', { class: 'sheet-top' }, el('h2', { id: 'vd-title', text: 'What changed' }), shut),
    el('div', { class: 'vd-pick' }, el('span', { class: 'vd-of', text: label(v) }), el('label', { class: 'vd-with' }, el('span', { text: 'compared with' }), pick)), dir, st, list);
  wireDialog(dlg);
  shut.addEventListener('click', () => closeDialog(dlg));
  dlg.addEventListener('mousedown', (e) => { if (e.target === dlg) closeDialog(dlg); });
  const role = () => { if (!rights().canControl && dlg.open) closeDialog(dlg); };
  document.addEventListener('hub-role', role);
  dlg.addEventListener('close', () => { run++; document.removeEventListener('hub-role', role); setTimeout(() => dlg.remove(), T.exit + 200); });

  // one file: its lines are read when it is opened first
  function fileRow(p, from, to, known) {
    const inner = el('div', { class: 'vd-body' }), my = run;
    const d = el('details', { class: 'vd-file' }, el('summary', {}, el('span', { class: 'vd-path', text: p })), inner);
    let asked = false;
    const read = async () => {
      if (asked) return;
      asked = true;
      inner.replaceChildren(el('p', { class: 'vd-note', text: 'Reading…' }));
      try {
        const got = known || await request('GET', diffUrl(p, from, to), null, WAIT);
        if (my === run) inner.replaceChildren(...body(got));
      } catch (e) {
        if (my !== run) return;
        asked = false;
        inner.replaceChildren(el('p', { class: 'vd-note error', text: why(e) }), el('button', { class: 'btn small', type: 'button', text: 'Try again', on: { click: read } }));
      }
    };
    d.addEventListener('toggle', () => { if (d.open) read(); });
    return d;
  }
  const diffUrl = (p, from, to) => url(from, '/diff?path=' + encodeURIComponent(p) + (to === NOW ? '' : '&to=' + encodeURIComponent(to)));

  async function load() {
    const my = ++run, other = versions.find((x) => x.id === pick.value) || null;
    // from the older one to the newer one
    const [from, to] = other && other.createdAt < v.createdAt ? [other, v] : [v, other];
    const toId = to ? to.id : NOW;
    setText(dir, 'Changes from "' + nameOf(from) + '" to ' + (to ? '"' + nameOf(to) + '"' : 'the code now') + ', older to newer.');
    list.replaceChildren();
    say(st, 'Comparing…');
    try {
      const plans = await Promise.all([from, to].filter(Boolean).map((x) => request('GET', url(x.id, '/plan'), null, WAIT)));
      if (my !== run) return;
      const a = sides(plans[0]), b = plans[1] ? sides(plans[1]) : { at: () => 'same', paths: [], more: 0 };
      const groups = { changed: [], added: [], removed: [], '?': [] }, known = new Map();
      for (const p of [...new Set([...a.paths, ...b.paths])].sort()) {
        const s = to ? between(a.at(p), b.at(p)) : { other: 'changed', only: 'removed', not: 'added' }[a.at(p)];
        if (s !== 'same') groups[s].push(p);
      }
      // both differ from the code now: only the files themselves can say whether they are the same as each other
      const ask = groups['?'].splice(0, LOOK_AT_MOST);
      for (const [i, p] of ask.entries()) {
        if (i % 5 === 0) say(st, 'Comparing… ' + (i + 1) + ' of ' + ask.length);
        try {
          const d = await request('GET', diffUrl(p, from.id, toId), null, WAIT);
          known.set(p, d);
          if (d.state !== 'same') (groups[d.state] || groups.changed).push(p);
        } catch (e) { if (!e.status || e.status >= 500) throw e; groups['?'].push(p); }
        if (my !== run) return;
      }
      const more = a.more + b.more, n = Object.values(groups).reduce((s, g) => s + g.length, 0);
      say(st, n ? plural(n, 'file') + ' differ' + (n === 1 ? 's' : '') + '.' + (more ? ' The hub names only the first 40 of a kind, so ' + (to ? 'there may be more.' : more.toLocaleString() + ' more are not listed.') : '') : more ? 'No difference among the files the hub names; there may be more.' : 'No file differs.');
      list.replaceChildren(...[['changed', 'Changed'], ['added', 'Added'], ['removed', 'Removed'], ['?', 'Perhaps changed']].filter(([k]) => groups[k].length)
        .map(([k, t]) => el('section', {}, el('h3', { text: t + ' (' + groups[k].length + ')' }), ...groups[k].sort().map((p) => fileRow(p, from.id, toId, known.get(p))))));
    } catch (e) {
      if (my === run) say(st, why(e), true);
    }
  }
  pick.addEventListener('change', load);
  document.body.appendChild(dlg);
  showDialog(dlg);
  pick.focus();
  load();
}
