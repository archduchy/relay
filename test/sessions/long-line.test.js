// A line above the limit is left out by every reader, without being held whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanLines } from '../../src/sessions/scan.js';
import { readForward } from '../../src/sessions/transcript.js';
import { createFollower } from '../../src/sessions/follow.js';
import { pageOf, messageAt } from '../../src/sessions/pages.js';

const CAP = 1000;
const line = (text) => JSON.stringify({ type: 'user', message: { role: 'user', content: text }, timestamp: '2026-01-01T00:00:00Z' });
const LONG = line(`LONG ${'x'.repeat(20_000)}`);

function write(t, text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-long-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'h.jsonl');
  fs.writeFileSync(file, text);
  return file;
}
const texts = (lines) => lines.map((l) => JSON.parse(l).message.content.slice(0, 6));

test('scanLines: a long line is skipped, those around it are read, `next` is right', async (t) => {
  const exact = line('e'.repeat(CAP - line('').length));
  const file = write(t, `${line('one')}\n${LONG}\n${exact}\n${LONG}\n${line('two')}\n`);
  for (const pieceBytes of [64, 333, LONG.length + 1, 1 << 20]) {
    const got = [];
    const concat = Buffer.concat;
    let held = 0;
    Buffer.concat = (list, ...rest) => { const b = concat(list, ...rest); held = Math.max(held, b.length); return b; };
    let r;
    try {
      r = await scanLines(file, 0, { needles: ['"user"'], onLine: (l) => got.push(l.toString()), pieceBytes, lineCap: CAP });
    } finally { Buffer.concat = concat; }
    assert.deepEqual(texts(got), ['one', 'eeeeee', 'two'], String(pieceBytes));
    assert.equal(r.next, r.size);
    assert.ok(held <= CAP + 2 * pieceBytes, `held ${held} at ${pieceBytes}`);
  }
});

test('scanLines: a long line still being written is read on from its start', async (t) => {
  const file = write(t, `${line('one')}\n${LONG.slice(0, 5000)}`);
  const got = [];
  const opts = { needles: ['"user"'], onLine: (l) => got.push(l.toString()), pieceBytes: 128, lineCap: CAP };
  const first = await scanLines(file, 0, opts);
  assert.equal(first.next, line('one').length + 1);
  fs.appendFileSync(file, `${LONG.slice(5000)}\n${line('two')}\n`);
  const second = await scanLines(file, first.next, opts);
  assert.deepEqual(texts(got), ['one', 'two']);
  assert.equal(second.next, second.size);
});

test('readForward: a long line is stepped over, an unfinished one is waited for', async (t) => {
  const file = write(t, `${LONG}\n${line('two')}\n${LONG.slice(0, 5000)}`);
  const all = async (from) => {
    const got = [];
    for (let at = from; ;) {
      const part = await readForward(file, at, 128, CAP);
      assert.ok(part.text.length <= 2 * CAP);
      got.push(...part.text.split('\n').filter(Boolean));
      at = part.next;
      if (part.done) return { got, next: at };
    }
  };
  const first = await all(0);
  assert.deepEqual(texts(first.got), ['two']);
  assert.equal(first.next, LONG.length + line('two').length + 2);
  fs.appendFileSync(file, `${LONG.slice(5000)}\n${line('three')}\n`);
  assert.deepEqual(texts((await all(first.next)).got), ['three']);
});

test('follower: a long line cut by the start of the window does not take the next one with it', async (t) => {
  const file = write(t, `${LONG}\n${line('two')}\n`);
  const follower = createFollower({
    reducers: { seen: { init: () => [], line: (s, e) => s.push(e.message.content) } },
    windowBytes: 3000, pieceBytes: 128, lineCap: CAP,
  });
  follower.follow([{ id: 'a', file }]);
  await follower.idle();
  assert.deepEqual(follower.get('a').seen, ['two']);
});

test('pages: a long line is left out, older messages are still reached', async (t) => {
  for (const text of [`${line('one')}\n${LONG}\n${line('two')}\n`, `${LONG}\n${line('one')}\n${line('two')}\n${LONG}\n`, `${line('one')}\n${line('two')}\n${LONG}`]) {
    const file = write(t, text);
    for (const [pieceBytes, budgetBytes] of [[64, 500], [4096, 1 << 20], [1 << 20, 1 << 20]]) {
      const got = [];
      let before = null;
      for (let i = 0; i < 100; i++) {
        const page = await pageOf(file, { limit: 5, before, pieceBytes, budgetBytes, lineCap: CAP });
        got.unshift(...page.messages.map((m) => m.text));
        before = page.older;
        if (!before) break;
      }
      assert.deepEqual(got, ['one', 'two'], `${pieceBytes}`);
      assert.equal(before, null);
    }
  }
});

test('messageAt: a key that points at a long line gives nothing', async (t) => {
  const file = write(t, `${LONG}\n`);
  const [m] = (await pageOf(file, { limit: 1 })).messages;
  assert.ok(await messageAt(file, m.key));
  assert.equal(await messageAt(file, m.key, { pieceBytes: 128, lineCap: CAP }), null);
});
