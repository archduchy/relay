// Older messages (`before` / `older`) and one whole message by its key.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readMessagePage, readMessage } from '../../src/sessions/index.js';

const id = 'bbbbbbbb-1111-4111-8111-111111111111';
const TOKEN = 'ghp_' + 'A1b2'.repeat(8);
const AT = '2026-12-18T10:00:00.000Z';
const user = (text) => JSON.stringify({ parentUuid: null, type: 'user', isSidechain: false, timestamp: AT, message: { content: text } });
const many = (...texts) => JSON.stringify({ parentUuid: null, type: 'assistant', isSidechain: false, timestamp: AT, message: { content: texts.map((text) => ({ type: 'text', text })) } });
const noise = (n) => JSON.stringify({ type: 'queue-operation', junk: 'z'.repeat(n) });

function history(t, lines, { tail = '\n' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-pages-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'projects', 'D--work-pages');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, lines.join('\n') + tail);
  return { root, file };
}

async function all(root, limit, extra = {}) {
  const texts = [];
  let before = null;
  for (let pages = 1; pages < 500; pages++) {
    const page = await readMessagePage(id, { claudeDir: root, limit, before, ...extra });
    assert.ok(page.messages.length <= limit);
    texts.unshift(...page.messages.map((m) => m.text));
    if (page.older === null) return { texts, pages };
    assert.notEqual(page.older, before);
    before = page.older;
  }
  throw new Error('paging does not end');
}

const LINES = [];
const WANT = [];
for (let i = 0; i < 20; i++) {
  if (i % 3 === 0) {
    LINES.push(many(`m${i}a`, `m${i}b`, `m${i}c`));
    WANT.push(`m${i}a`, `m${i}b`, `m${i}c`);
  } else {
    LINES.push(user(`m${i} \u00fc\u20ac`));
    WANT.push(`m${i} \u00fc\u20ac`);
  }
  if (i % 4 === 0) LINES.push(noise(300));
}

test('page borders: nothing lost or doubled, whatever the page, piece and budget', async (t) => {
  const { root } = history(t, [noise(50), ...LINES]);
  for (const limit of [1, 2, 3, 7, 200]) {
    for (const extra of [{}, { pieceBytes: 64 }, { pieceBytes: 100, budgetBytes: 500 }]) {
      assert.deepEqual((await all(root, limit, extra)).texts, WANT, `${limit} ${JSON.stringify(extra)}`);
    }
  }
  assert.equal((await readMessagePage(id, { claudeDir: root, limit: 200 })).older, null);
  // the oldest message is on the page: nothing further back, though a line without messages precedes it
  assert.equal((await all(root, WANT.length)).pages, 1);
});

test('older messages past the 4 MB a request reads; a line longer than a piece', async (t) => {
  const huge = 'h'.repeat(5 * 1024 * 1024);
  const { root } = history(t, [user('first'), noise(5 * 1024 * 1024), user(huge), noise(1024 * 1024), user('last')]);
  assert.notEqual((await readMessagePage(id, { claudeDir: root, limit: 30 })).older, null);
  const { texts } = await all(root, 30);
  assert.deepEqual(texts.map((x) => x.slice(0, 5)), ['first', 'hhhhh', 'last']);
});

test('a growing history: cursors and keys stay right, the newest page follows', async (t) => {
  const { root, file } = history(t, LINES, { tail: '' }); // the last line has no line break yet
  const newest = await readMessagePage(id, { claudeDir: root, limit: 5 });
  const oldPage = await readMessagePage(id, { claudeDir: root, limit: 5, before: newest.older });
  fs.appendFileSync(file, '\n' + user('new one') + '\n' + user('half').slice(0, 30));
  assert.deepEqual(await readMessagePage(id, { claudeDir: root, limit: 5, before: newest.older }), oldPage);
  assert.equal((await readMessagePage(id, { claudeDir: root, limit: 5 })).messages.at(-1).text, 'new one');
  for (const m of newest.messages) assert.deepEqual(await readMessage(id, m.key, { claudeDir: root }), m);
});

test('cursor past the end; keys that name nothing', async (t) => {
  const { root, file } = history(t, [user('one'), user('two')]);
  assert.deepEqual(await readMessagePage(id, { claudeDir: root, before: 'czzzzzz.0' }), { badCursor: true });
  const [one, two] = (await readMessagePage(id, { claudeDir: root })).messages;
  assert.doesNotMatch(JSON.stringify([one.key, two.key]), /pages|jsonl|[\\/]/);
  const [at, n, check] = two.key.slice(1).split('.');
  for (const key of [`k${at}.5.${check}`, `k${(parseInt(at, 36) + 1).toString(36)}.${n}.${check}`, `k${at}.${n}.00000000`, `kzzzz.0.${check}`, 'nonsense']) {
    assert.equal(await readMessage(id, key, { claudeDir: root }), null, key);
  }
  fs.writeFileSync(file, user('other') + '\n' + user('three') + '\n'); // rewritten
  assert.equal(await readMessage(id, two.key, { claudeDir: root }), null);
});

test('a long message: cut on the page, whole by its key, redacted before either cut', async (t) => {
  const text = 'a '.repeat(995) + TOKEN + ' b'.repeat(3000) + ' token=hunter2secret end';
  const { root } = history(t, [user(text), many('short', 'w '.repeat(150_000))]);
  const [long, short, endless] = (await readMessagePage(id, { claudeDir: root })).messages;
  assert.equal(long.cut, true);
  assert.equal(long.text.length, 2000);
  assert.equal('cut' in short, false);
  assert.doesNotMatch(long.text, /ghp_/);
  const whole = await readMessage(id, long.key, { claudeDir: root });
  assert.equal('cut' in whole, false);
  assert.match(whole.text, /\[redacted\].* token=\[redacted\] end$/);
  assert.doesNotMatch(whole.text, /ghp_|hunter2/);
  const capped = await readMessage(id, endless.key, { claudeDir: root });
  assert.equal(capped.cut, true);
  assert.equal(capped.text.length, 200_000);
});
