// The line diff (src/line-diff.js) and GET /api/backups/:id/diff (src/version-diff.js), on small made-up projects.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { diffHunks, changedLines, splitLines } from '../../src/line-diff.js';
import { startHub } from './helpers.js';

const text = (n, f = (i) => `line ${i}`) => Array.from({ length: n }, (_, i) => `${f(i + 1)}\n`).join('');

test('added, removed and changed lines, with three lines around', () => {
  const a = text(20);
  const b = a.replace('line 2\n', 'line two\n').replace('line 10\n', '').replace('line 18\n', 'line 18\nnew\n');
  assert.deepEqual(diffHunks(a, b), { cut: false, hunks: [
    { a: 1, b: 1, lines: [[' ', 'line 1'], ['-', 'line 2'], ['+', 'line two'], [' ', 'line 3'], [' ', 'line 4'], [' ', 'line 5']] },
    { a: 7, b: 7, lines: [[' ', 'line 7'], [' ', 'line 8'], [' ', 'line 9'], ['-', 'line 10'], [' ', 'line 11'], [' ', 'line 12'], [' ', 'line 13']] },
    { a: 16, b: 15, lines: [[' ', 'line 16'], [' ', 'line 17'], [' ', 'line 18'], ['+', 'new'], [' ', 'line 19'], [' ', 'line 20']] },
  ] });
  // changes six lines apart share one hunk
  assert.equal(diffHunks(a, a.replace('line 5\n', 'x\n').replace('line 12\n', 'y\n')).hunks.length, 1);
  assert.equal(diffHunks(a, a.replace('line 5\n', 'x\n').replace('line 13\n', 'y\n')).hunks.length, 2);
});

test('an empty side, no newline at the end, and CRLF', () => {
  assert.deepEqual(diffHunks('', 'a\nb\n').hunks, [{ a: 0, b: 1, lines: [['+', 'a'], ['+', 'b']] }]);
  assert.deepEqual(diffHunks('a\n', '').hunks, [{ a: 1, b: 0, lines: [['-', 'a']] }]);
  assert.deepEqual(diffHunks('a\nb', 'a\nb\n').hunks, [{ a: 1, b: 1, lines: [[' ', 'a'], ['-', 'b'], ['+', 'b']] }]);
  assert.deepEqual(diffHunks('a\r\nb\r\nc\r\n', 'a\r\nB\r\nc\r\n').hunks, [{ a: 1, b: 1, lines: [[' ', 'a'], ['-', 'b'], ['+', 'B'], [' ', 'c']] }]);
  assert.deepEqual(diffHunks('a\nb\n', 'a\r\nb\r\n').hunks[0].lines, [['-', 'a'], ['-', 'b'], ['+', 'a'], ['+', 'b']]);
  assert.deepEqual(diffHunks('same\n', 'same\n'), { hunks: [], cut: false });
});

test('the diff is a true one and the smallest, on random edits', () => {
  let seed = 7;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const lcs = (a, b) => {
    let row = new Array(b.length + 1).fill(0);
    for (const x of a) {
      const next = [0];
      b.forEach((y, j) => next.push(x === y ? row[j] + 1 : Math.max(next[j], row[j + 1])));
      row = next;
    }
    return row[b.length];
  };
  for (let n = 0; n < 400; n++) {
    const a = Array.from({ length: rnd(30) }, () => `${rnd(6)}`);
    const b = Array.from({ length: rnd(30) }, () => `${rnd(6)}`);
    const { gone, come } = changedLines(a, b);
    const left = a.filter((_, i) => !gone[i]);
    assert.deepEqual(left, b.filter((_, i) => !come[i]), `${a} / ${b}`);
    assert.equal(left.length, lcs(a, b), `${a} / ${b}`);
  }
  assert.deepEqual(splitLines('a\n\nb'), ['a\n', '\n', 'b']);
});

test('3,000 lines are compared well under a second, and at most 2,000 lines come out', () => {
  const t0 = performance.now();
  const rewritten = diffHunks(text(3000), text(3000, (i) => `other ${i}`));
  const moved = diffHunks(text(3000), text(3000, (i) => `line ${3001 - i}`));
  const edited = diffHunks(text(3000), text(3000, (i) => (i % 7 ? `line ${i}` : `edit ${i}`)));
  const ms = performance.now() - t0;
  assert.ok(ms < 1000, `${ms} ms for three`);
  for (const d of [rewritten, moved, edited]) assert.deepEqual([d.cut, d.hunks.reduce((n, h) => n + h.lines.length, 0)], [true, 2000]);
});

test('GET /api/backups/:id/diff: control only, listed paths only, every state', async (t) => {
  const h = await startHub(t);
  const dev = h.makeDevice('control');
  const put = (rel, body) => { const f = path.join(h.project, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
  put('docs/gone.md', 'one\n');
  put('docs/bin.png', Buffer.from([1, 0, 2]));
  put('docs/big.md', 'x'.repeat(1024 * 1024 + 1));
  const store = h.hub.backups;
  const v1 = store.create({ label: 'one' }).id;
  put('docs/notes.md', 'notes v2\n');
  put('docs/new.md', 'fresh\n');
  put('docs/bin.png', Buffer.from([1, 0, 3]));
  put('docs/big.md', 'y'.repeat(1024 * 1024 + 1));
  put('data/secret.key', 'SECRET');
  put('other.txt', 'not code');
  fs.rmSync(path.join(h.project, 'docs', 'gone.md'));
  const ask = (id, file, to) => h.as(dev, 'GET', `/api/backups/${id}/diff?path=${encodeURIComponent(file)}${to ? `&to=${to}` : ''}`);
  const got = async (...args) => { const r = await ask(...args); assert.equal(r.status, 200, r.text); return r.json; };

  assert.deepEqual(await got(v1, 'docs/notes.md'), { path: 'docs/notes.md', state: 'changed', cut: false,
    hunks: [{ a: 1, b: 1, lines: [['-', 'notes v1'], ['+', 'notes v2']] }] });
  assert.deepEqual(await got(v1, 'docs/new.md'), { path: 'docs/new.md', state: 'added', cut: false, hunks: [{ a: 0, b: 1, lines: [['+', 'fresh']] }] });
  assert.deepEqual(await got(v1, 'docs/gone.md'), { path: 'docs/gone.md', state: 'removed', cut: false, hunks: [{ a: 1, b: 0, lines: [['-', 'one']] }] });
  assert.equal((await got(v1, 'src/cli.js')).state, 'same');
  assert.equal((await got(v1, 'docs/bin.png')).state, 'binary');
  assert.equal((await got(v1, 'docs/big.md')).state, 'too_big');

  // between two versions, and after the code moved on again
  const v2 = store.create({ label: 'two' }).id;
  put('docs/notes.md', 'notes v3\n');
  assert.deepEqual((await got(v1, 'docs/notes.md', v2)).hunks[0].lines, [['-', 'notes v1'], ['+', 'notes v2']]);
  assert.deepEqual((await got(v2, 'docs/notes.md', v1)).hunks[0].lines, [['-', 'notes v2'], ['+', 'notes v1']]);
  assert.equal((await got(v1, 'docs/gone.md', v2)).state, 'removed');
  assert.equal((await got(v1, 'src/cli.js', v2)).state, 'same');

  const refused = async (status, code, ...args) => { const r = await ask(...args); assert.deepEqual([r.status, r.json.error], [status, code], `${args}`); };
  for (const bad of ['../x', 'src/../data/secret.key', 'data/secret.key', 'other.txt', '/src/cli.js', 'src\\cli.js', 'C:/Windows/win.ini']) await refused(400, 'bad_path', v1, bad);
  for (const unknown of ['src/nothing.js', 'src/CLI.js', 'docs/Notes.md', 'src/http']) await refused(404, 'unknown_path', v1, unknown);
  await refused(400, 'bad_path', v1, '');
  await refused(400, 'bad_id', v1, 'src/cli.js', 'x');
  await refused(404, 'not_found', v1, 'src/cli.js', '20200101-000000-abcd');
  await refused(404, 'not_found', '20200101-000000-abcd', 'src/cli.js');
  // a link in the code is never followed
  const outside = path.join(h.dir, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'evil.js'), 'outside');
  fs.symlinkSync(outside, path.join(h.project, 'src', 'linked'), 'junction');
  await refused(404, 'unknown_path', v1, 'src/linked/evil.js');
  fs.rmSync(path.join(h.project, 'docs'), { recursive: true });
  fs.symlinkSync(outside, path.join(h.project, 'docs'), 'junction');
  await refused(409, 'unsafe_path', v1, 'docs/notes.md');

  assert.equal((await h.request('GET', `/api/backups/${v1}/diff?path=src/cli.js`)).status, 401);
  assert.equal((await h.as(h.makeDevice('view'), 'GET', `/api/backups/${v1}/diff?path=src/cli.js`)).status, 403);
});
