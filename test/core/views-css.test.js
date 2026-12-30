import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAGES } from '../../src/http/static.js';

// The tabs as views of one document (public/js/util.js "the tabs as views"): app.css shows only the current view's
// parts. A view with no hide rule shows every view's parts at once, the board's first.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function viewTable(src, name) {
  const m = src.match(new RegExp('const ' + name + ' = \\{([^}]*)\\}'));
  assert.ok(m, name + ' not found in util.js');
  return Object.fromEntries([...m[1].matchAll(/(\w+):\s*'([^']*)'/g)].map((x) => [x[1], x[2]]));
}

test('every view in util.js has its hide rule in app.css', () => {
  const util = read('public/js/util.js');
  const css = read('public/css/app.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const views = Object.keys(viewTable(util, 'VPATH'));
  assert.deepEqual(views.sort(), ['audit', 'board', 'devices', 'usage']);
  // the one rule that hides the views that are not current
  const rule = css.match(/((?::root\[data-view=\w+\] \[data-view\]:not\(\[data-view=\w+\]\),?\s*)+)\{display:none!important\}/);
  assert.ok(rule, 'hide rule for the views not found in app.css');
  const sels = rule[1].split(',').map((s) => s.trim()).filter(Boolean);
  const hidden = sels.map((s) => {
    const m = s.match(/^:root\[data-view=(\w+)\] \[data-view\]:not\(\[data-view=(\w+)\]\)$/);
    assert.ok(m && m[1] === m[2], 'odd selector: ' + s);
    return m[1];
  });
  for (const v of views) assert.ok(hidden.includes(v), 'no hide rule for view "' + v + '": opening it shows every view');
});

test('each view has its page, its script and its body class', () => {
  const util = read('public/js/util.js');
  const vpath = viewTable(util, 'VPATH'), vscript = viewTable(util, 'VSCRIPT'), vcls = viewTable(util, 'VCLS');
  for (const [v, p] of Object.entries(vpath)) {
    const page = p === '/' ? 'index.html' : p.slice(1);
    assert.ok(PAGES.includes(page), v + ': ' + page + ' not served');
    const html = read('public/' + page);
    assert.match(html, new RegExp('<body class="[^"]*\\b' + vcls[v] + '\\b'), v + ': body class ' + vcls[v]);
    assert.ok(html.includes('src="' + vscript[v] + '"'), v + ': page does not load ' + vscript[v]);
    assert.equal((html.match(/<main class="shell[ "]/g) || []).length, 1, v + ': one <main class="shell">');
  }
});
