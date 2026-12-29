// Search inside messages: made-up histories.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSearch } from '../../src/search.js';
import { runSearch, anchorOf, fold, MAX_HITS, PER_SESSION } from '../../src/search-job.js';
import { readMessage } from '../../src/sessions/index.js';
import { folderKey, RELAY_PREFIX } from '../../src/sessions/transcript.js';

const TOKEN = 'ghp_' + 'a1B2'.repeat(8);
const NOW = Date.now();
const DAY = 86400000;
const iso = (ago = 0) => new Date(NOW - ago * 1000).toISOString();
const sid = (n) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const user = (content, ago = 0, more = {}) => ({ type: 'user', timestamp: iso(ago), message: { content }, ...more });
const said = (text, ago = 0, more = {}) => ({ type: 'assistant', timestamp: iso(ago), message: { model: 'claude-test', content: [{ type: 'text', text }] }, ...more });

function tmp(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-search-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function history(claudeDir, id, entries, { cwd = 'D:\\work\\game', ago = 0, title, end = '\n' } = {}) {
  const dir = path.join(claudeDir, 'projects', folderKey(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  const all = [...(title ? [{ type: 'custom-title', customTitle: title }] : []), ...entries.map((e) => ({ cwd, ...e }))];
  fs.writeFileSync(file, all.map((e) => JSON.stringify(e)).join(end) + end);
  const when = new Date(NOW - ago * 1000);
  fs.utimesSync(file, when, when);
  return file;
}
async function search(claudeDir, q, { days = 1, ...more } = {}) {
  const hits = [];
  let last;
  await runSearch({ claudeDir, q, since: NOW - days * DAY, sliceMs: 1e9, rest: 0, ...more }, (m) => { hits.push(...m.hits); last = m; });
  return { ...last, hits };
}

test('words with umlauts, quotes, backslashes and line breaks are found; case does not matter; no patterns', async (t) => {
  const dir = tmp(t);
  history(dir, sid(1), [user('Die Ärger-Übung beginnt', 50), said('He said "stop now" twice', 40), said('path C:\\new\\table here', 30),
    said('first line\r\nsecond line', 20), said('a.b and (x+y)* [z]', 10)], { end: '\r\n' });
  for (const [q, n] of [['ÄRGER-übung', 1], ['äRg', 1], ['"stop now"', 1], ['said "st', 1], ['c:\\new\\table', 1], ['line\nsecond', 1], ['(x+y)*', 1], ['a.b', 1],
    ['a?b', 0], ['.*.', 0], ['\\n\\t', 0]]) {
    assert.equal((await search(dir, q)).hits.length, n, q);
  }
  assert.deepEqual(anchorOf(fold('say "hello there"')), { text: 'hello there', ascii: true });
  assert.equal(anchorOf('äöü').ascii, false);
});

test('only the owner’s and Claude’s words: no field names, tool lines, results, reminders or sidechains', async (t) => {
  const dir = tmp(t);
  history(dir, sid(1), [
    { type: 'assistant', timestamp: iso(60), message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo zebra' } }] } },
    user([{ type: 'tool_result', tool_use_id: 't1', content: 'zebra' }], 59),
    said('sidechain zebra', 50, { isSidechain: true }),
    user('<system-reminder>zebra</system-reminder>', 40),
    user('meta zebra', 39, { isMeta: true }),
    { parentUuid: null, type: 'system', subtype: 'away_summary', timestamp: iso(38), content: 'zebra' },
    user('<x>relay</x>', 30, { origin: { kind: 'peer', name: 'Operator', body: `${RELAY_PREFIX}\nfeed the zebra` } }),
    { type: 'attachment', timestamp: iso(20), attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'another zebra' } },
    said('a zebra it is', 10),
  ]);
  const got = await search(dir, 'zebra');
  assert.deepEqual(got.hits.map((h) => [h.role, h.text]), [['assistant', 'a zebra it is'], ['user', 'another zebra'], ['user', 'feed the zebra']]);
  for (const q of ['timestamp', 'content', 'assistant', 'claude-test', 'Control Hub']) assert.equal((await search(dir, q)).hits.length, 0, q);
});

test('secrets: neither shown nor confirmed, also where the piece is cut', async (t) => {
  const dir = tmp(t);
  history(dir, sid(1), [said(`needle ${'y'.repeat(150)} ${TOKEN} tail`, 10), said(`${TOKEN} ${'z'.repeat(70)} needle`, 9)], { title: `Fix ${TOKEN}` });
  assert.equal((await search(dir, TOKEN)).hits.length, 0);
  assert.equal((await search(dir, TOKEN.slice(0, 12))).hits.length, 0);
  assert.equal((await search(dir, 'a1B2a1B2')).hits.length, 0);
  const got = await search(dir, 'needle');
  assert.equal(got.hits.length, 2);
  const all = JSON.stringify(got);
  assert.ok(!all.includes('ghp_') && !all.includes('a1B2'), all);
});

test('keys open the whole message; title, project, newest first; days; five a session and a hundred in all', async (t) => {
  const dir = tmp(t);
  const long = `${'w'.repeat(20)} ${'word '.repeat(1000)}findme ${'more '.repeat(1000)}end`;
  history(dir, sid(1), [said('findme from long ago', 3 * 86400), user('x', 100),
    { type: 'assistant', timestamp: iso(90), message: { content: [{ type: 'tool_use', id: 't', name: 'Read', input: {} }, { type: 'text', text: long }] } }], { title: 'Long one', ago: 90 });
  history(dir, sid(2), [said('findme too old file', 3 * 86400)], { ago: 3 * 86400 });
  const got = await search(dir, 'FindMe');
  assert.equal(got.total, 1);
  assert.equal(got.done, 1);
  assert.equal(got.more, false);
  assert.equal(got.hits.length, 1);
  const [hit] = got.hits;
  assert.equal(hit.sessionId, sid(1));
  assert.equal(hit.title, 'Long one');
  assert.equal(hit.project, 'game');
  assert.equal(hit.at, Date.parse(iso(90)));
  assert.ok(hit.text.includes('findme') && hit.text.length < 270 && hit.text.startsWith('\u2026') && hit.text.endsWith('\u2026'));
  assert.equal((await readMessage(sid(1), hit.key, { claudeDir: dir })).text, long);
  assert.equal((await search(dir, 'findme', { days: 5 })).hits.length, 3);

  for (let n = 10; n < 35; n++) history(dir, sid(n), Array.from({ length: 7 }, (_, i) => said(`many ${n} ${i}`, 1000 - n * 10 - i)), { ago: 500 - n });
  const many = await search(dir, 'many');
  assert.equal(many.hits.length, MAX_HITS);
  assert.equal(many.more, true);
  assert.equal(many.hits.filter((h) => h.sessionId === sid(34)).length, PER_SESSION);
  assert.equal(many.hits[0].text, 'many 34 6'); // the newest of the newest session
});

test('lines across pieces, a last line without a break, and a line over the cap', async (t) => {
  const dir = tmp(t);
  const file = history(dir, sid(1), [said(`${'a '.repeat(150)}apple`, 30), said(`${'b '.repeat(2500)}apple huge`, 20), said('ä apple after', 10)]);
  fs.appendFileSync(file, JSON.stringify(said('apple unfinished', 5)));
  const got = await search(dir, 'apple', { pieceBytes: 64, lineCap: 2000 });
  assert.equal(got.hits.length, 3);
  for (const h of got.hits) assert.ok((await readMessage(sid(1), h.key, { claudeDir: dir })).text.includes('apple'), h.text);
  assert.equal((await search(dir, 'ä ap', { pieceBytes: 64 })).hits.length, 1);
});

const untilDone = async (s, body, device) => {
  for (let i = 0; i < 2000; i++) {
    const got = s.ask(body, device);
    if (got.state !== 'running') return got;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('never finished');
};

test('one search at a time: the same words share it, others stop it, two devices do not stop each other for ever', async (t) => {
  const dir = tmp(t);
  for (let n = 1; n < 6; n++) history(dir, sid(n), [said(`common words ${n}`, n)]);
  const s = createSearch({ claudeDir: dir, keepMs: 60000, sliceMs: 0.001, rest: 1 });
  const one = s.ask({ q: 'common', days: 1 }, 'a');
  assert.equal(one.state, 'running');
  assert.equal(s.ask({ q: 'common', days: 1 }, 'b').id, one.id);
  const two = s.ask({ q: 'words', days: 1 }, 'b');
  assert.notEqual(two.id, one.id);
  const told = s.ask({ q: 'common', days: 1 }, 'a');
  assert.equal(told.id, one.id);
  assert.equal(told.state, 'stopped');
  const done = await untilDone(s, { q: 'words', days: 1 }, 'b');
  assert.equal(done.state, 'done');
  assert.equal(done.hits.length, 5);
  assert.equal(s.ask({ q: 'words', days: 1 }, 'a').id, two.id);
  assert.notEqual(s.ask({ q: 'common', days: 1 }, 'a').id, one.id); // nothing under way now: read afresh
});

test('stop during a search ends its worker; nothing is searched afterwards or without a folder', async (t) => {
  const dir = tmp(t);
  for (let n = 1; n < 40; n++) history(dir, sid(n), [said('slow words '.repeat(2000), n)]);
  const s = createSearch({ claudeDir: dir, keepMs: 60000, sliceMs: 0.001, rest: 50 });
  assert.equal(s.ask({ q: 'slow', days: 1 }, 'a').state, 'running');
  const ended = s.stop();
  assert.ok(ended);
  await ended;
  assert.equal(s.ask({ q: 'slow', days: 1 }, 'a'), null);
  assert.equal(s.stop(), null);
  assert.equal(createSearch({ claudeDir: null }).ask({ q: 'slow', days: 1 }, 'a'), null);
});
