// public/js/fault.js: a page's own fault is one line in the console, again only after it worked in between.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fault, works, noStore } from '../../public/js/fault.js';

test('a page fault is said once until it works again, each on its own', (t) => {
  const said = [];
  t.mock.method(console, 'error', (...a) => { said.push(a); });
  const e = new Error('down');
  assert.deepEqual([fault('usage', e), fault('usage', e), fault('board', e)], [true, false, true]);
  works('usage');
  assert.equal(fault('usage', e), true);
  assert.deepEqual(said, [['usage:', e], ['board:', e], ['usage:', e]]);
  noStore(e); noStore(e);
  assert.deepEqual(said.slice(3), [['browser storage:', e]]);
});
