// Ended sessions, the story of one, who told whom what, Studio and Blender use, and the two documents: made-up histories.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  scanSessions, listEnded, readStory, readFamily, readSessionDoc, storyIdle, stopReading, followerIdle,
} from '../../src/sessions/index.js';
import { createStories, EVENTS_MAX } from '../../src/sessions/story.js';
import { createFamilyReader, joinMessages, TEXT_CHARS } from '../../src/sessions/family.js';
import { toolsReducer, toolUses, USE_WINDOW_MS } from '../../src/sessions/tools.js';
import { readDoc, DOC_CHARS } from '../../src/sessions/docs.js';
import { folderKey, RELAY_PREFIX } from '../../src/sessions/transcript.js';

const TOKEN = 'ghp_' + 'a1B2'.repeat(8);
const NOW = Date.now();
const iso = (ago = 0) => new Date(NOW - ago * 1000).toISOString();
const id = (n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const [A, B, C] = [id(1), id(2), id(3)];

const user = (content, ago = 0, more = {}) => ({ type: 'user', timestamp: iso(ago), message: { content }, ...more });
const said = (text, ago = 0, more = {}) => ({ type: 'assistant', timestamp: iso(ago), message: { model: 'claude-test', stop_reason: 'end_turn', content: [{ type: 'text', text }] }, ...more });
const call = (cid, name, input, ago = 0, more = {}) => ({ type: 'assistant', timestamp: iso(ago), ...more, message: { model: 'claude-test', content: [{ type: 'tool_use', id: cid, name, input }] } });
const result = (cid, ago = 0, { error = false, content = 'ok' } = {}) => ({ type: 'user', timestamp: iso(ago), message: { content: [{ type: 'tool_result', tool_use_id: cid, is_error: error, content }] } });
const peer = (from, name, body, ago = 0) => user(`<x>${body}</x>`, ago, { origin: { kind: 'peer', from, name, body } });
const lines = (entries) => entries.map((e) => JSON.stringify(e) + '\n').join('');

function tmp(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-later-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function history(claudeDir, sid, entries, { cwd = 'D:\\work\\game', ago = 0, title } = {}) {
  const dir = path.join(claudeDir, 'projects', folderKey(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sid}.jsonl`);
  const head = title ? lines([{ type: 'custom-title', customTitle: title }]) : '';
  fs.writeFileSync(file, head + lines(entries.map((e) => ({ cwd, ...e }))));
  const when = new Date(NOW - ago * 1000);
  fs.utimesSync(file, when, when);
  return file;
}

test('ended: a second look reads only the histories that changed since; one that could not be read is tried again', async (t) => {
  const dir = tmp(t), all = { claudeDir: dir, since: NOW - 86400_000 };
  const ids = Array.from({ length: 20 }, (_, i) => `${String(i).padStart(8, '0')}-2222-4222-8222-222222222222`), files = ids.map((s, i) => history(dir, s, [user('go', 500), said('words ' + i, 400 - i)], { ago: 400 - i, title: 'T' + i }));
  const real = fsp.open, opened = [];
  let broken = files[3];
  t.mock.method(fsp, 'open', (f, ...a) => { opened.push(f); return f === broken ? Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' })) : real(f, ...a); });
  assert.equal((await listEnded(all)).length, 19);
  assert.ok(files.every((f) => opened.includes(f)));
  broken = null; opened.length = 0;
  fs.appendFileSync(files[5], lines([said('new words', 10)]));
  const got = await listEnded(all);
  assert.deepEqual([got.length, got[0].lastText], [20, 'new words']);
  assert.deepEqual([...new Set(opened)].sort(), [files[3], files[5]].sort());
});

test('ended: a history in which nothing was said is not read again either, until it changes', async (t) => {
  const dir = tmp(t), all = { claudeDir: dir, since: NOW - 86400_000 };
  const silent = history(dir, A, [{ type: 'last-prompt', lastPrompt: 'nothing was said' }], { ago: 50 });
  history(dir, B, [user('go', 100), said('words', 90)], { ago: 90 });
  const real = fsp.open, opened = [];
  t.mock.method(fsp, 'open', (f, ...a) => { opened.push(f); return real(f, ...a); });
  assert.deepEqual((await listEnded(all)).map((s) => s.id), [B]);
  assert.ok(opened.includes(silent));
  opened.length = 0;
  assert.deepEqual((await listEnded(all)).map((s) => s.id), [B]);
  assert.deepEqual(opened, []);
  fs.appendFileSync(silent, lines([user('go', 5), said('now it speaks', 4)]));
  assert.deepEqual((await listEnded(all)).map((s) => s.id), [A, B]);
});

test('ended: a hub that stops reads no more than the histories it has begun', async (t) => {
  const dir = tmp(t);
  for (let i = 0; i < 40; i++) history(dir, `${String(i).padStart(8, '0')}-3333-4333-8333-333333333333`, [user('go', 500), said('words', 400 - i)], { ago: 400 - i, title: 'T' });
  const real = fsp.open, opened = new Set();
  let stop = true;
  t.mock.method(fsp, 'open', (f, ...a) => { opened.add(f); if (stop && opened.size === 3) stopReading(); return real(f, ...a); });
  await listEnded({ claudeDir: dir, since: NOW - 86400_000 });
  assert.equal(opened.size, 8);
  stop = false;
  assert.equal((await listEnded({ claudeDir: dir, since: NOW - 86400_000 })).length, 40); // a later look is whole
});

test('ended: the period, no live ones, no agents, no sidechain or synthetic words, secrets hidden, newest first', async (t) => {
  const dir = tmp(t);
  const long = `${'x'.repeat(290)} ${TOKEN} end`;
  history(dir, A, [user('go', 500), said('the real last words', 400), said('side', 300, { isSidechain: true }),
    said('No response requested.', 200, { message: { model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }] } })], { ago: 200, title: `Fix ${TOKEN}` });
  const file = history(dir, B, [user('go', 100), said(long, 90)], { ago: 90 });
  history(dir, C, [user('old', 3 * 86400), said('old', 3 * 86400)], { ago: 3 * 86400 });
  const agents = path.join(path.dirname(file), B, 'subagents');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, `${id(4)}.jsonl`), lines([user('go'), said('agent words')]));
  fs.writeFileSync(path.join(path.dirname(file), 'notes.jsonl'), lines([said('no id')]));
  history(dir, id(5), [{ type: 'last-prompt', lastPrompt: 'nothing was said' }]);

  const got = await listEnded({ claudeDir: dir, since: NOW - 86400_000 });
  assert.deepEqual(got.map((s) => s.id), [B, A]);
  assert.equal(got[1].lastText, 'the real last words');
  assert.ok(got[0].lastText.length <= 300);
  assert.ok(!JSON.stringify(got).includes('ghp_'));
  assert.equal(got[0].project, 'game');
  assert.equal(got[0].account, null);
  assert.equal(got[0].model, 'claude-test');
  assert.equal(got[0].endedAt, Date.parse(iso(90)));
  const with3 = await listEnded({ claudeDir: dir, since: NOW - 7 * 86400_000, accounts: new Map([[C, 'account3']]) });
  assert.equal(with3.find((s) => s.id === C).accountLabel, 'Account 3');

  // while it runs it is not ended; the account and the parent seen then are kept afterwards
  const processes = [{ pid: 10, parentPid: 1, sessionId: A, account: 'account2', startedAt: 1 }];
  await scanSessions({ claudeDir: dir, processes });
  assert.deepEqual((await listEnded({ claudeDir: dir, since: NOW - 86400_000 })).map((s) => s.id), [B]);
  await scanSessions({ claudeDir: dir, processes: [] });
  assert.equal((await listEnded({ claudeDir: dir, since: NOW - 86400_000 })).find((s) => s.id === A).accountLabel, 'Account 2');
});

test('story: the owner’s messages, compactions, agents, children and recaps; failed calls and proposals left out', async (t) => {
  const dir = tmp(t);
  history(dir, A, [
    user('Build the thing please ' + 'y'.repeat(300), 100),
    call('a1', 'Agent', { description: `look around ${TOKEN}`, prompt: 'p' }, 90), result('a1', 89),
    call('a2', 'Agent', { description: 'failed one' }, 88), result('a2', 87, { error: true }),
    call('s1', 'mcp__ccd_session__start_session', { title: 'Worker one', initiation: 'user_asked' }, 80), result('s1', 79),
    call('s2', 'mcp__ccd_session__start_session', { title: 'only offered', initiation: 'offer' }, 78), result('s2', 77),
    call('e1', 'Edit', { file_path: 'D:\\work\\game\\a.js' }, 70), result('e1', 70),
    call('e2', 'Write', { file_path: 'D:\\work\\game\\b.js' }, 69), result('e2', 69, { error: true }),
    { type: 'system', subtype: 'compact_boundary', timestamp: iso(60) },
    { type: 'system', subtype: 'away_summary', timestamp: iso(50), content: 'Recap: all good' },
    peer('local_x', 'Other', 'a session talking', 45),
    peer('local_y', 'Operator', `${RELAY_PREFIX}\nrelayed words`, 44),
    user('[Request interrupted by user]', 43),
    user('<task-notification>x</task-notification>', 42, { origin: { kind: 'task-notification' } }),
    said('the model’s words', 41),
    { type: 'attachment', timestamp: iso(40), attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'typed while busy' } },
    user('a sidechain brief', 39, { isSidechain: true }),
  ]);
  const first = await readStory(A, { claudeDir: dir });
  assert.equal(first.state, 'reading');
  assert.deepEqual(first.events, []);
  await storyIdle();
  const s = await readStory(A, { claudeDir: dir });
  assert.equal(s.state, 'done');
  assert.equal(s.percent, 100);
  assert.equal(s.startedAt, Date.parse(iso(100)));
  assert.equal(s.startedBy, null);
  assert.deepEqual(s.events.map((e) => e.kind), ['task', 'agent', 'child', 'compact', 'recap', 'task', 'task']);
  assert.equal(s.events[0].text.length, 200);
  assert.equal(s.events[2].text, 'Worker one');
  assert.equal(s.events[5].text, 'relayed words');
  assert.equal(s.events[6].text, 'typed while busy');
  assert.equal(s.files, 1);
  assert.equal(s.agents, 1);
  assert.equal(s.more, 0);
  assert.ok(!JSON.stringify(s).includes('ghp_'));
  assert.equal(await readStory(id(9), { claudeDir: dir }), null);
  assert.equal(await readStory('..\\x', { claudeDir: dir }), null);
  stopReading();
});

test('story: pieces smaller than a line, more than 300 events, a grown file read on, a shorter one read again', async (t) => {
  const dir = tmp(t);
  const many = Array.from({ length: EVENTS_MAX + 7 }, (_, i) => user(`message ${i} ${'z'.repeat(i % 90)}`, 1000 - i));
  const file = history(dir, A, many);
  const stories = createStories({ pieceBytes: 100 });
  assert.equal((await stories.get(file)).state, 'reading');
  await stories.idle();
  let s = await stories.get(file);
  assert.equal(s.events.length, EVENTS_MAX);
  assert.equal(s.more, 7);
  assert.equal(s.events.at(-1).text.split(' ')[1], String(EVENTS_MAX + 6));
  // a half line is left until it is whole
  const next = JSON.stringify(user('added later', 0));
  fs.appendFileSync(file, next.slice(0, 20));
  s = await stories.get(file);
  assert.equal(s.state, 'done');
  assert.equal(s.more, 7);
  fs.appendFileSync(file, next.slice(20) + '\n');
  s = await stories.get(file);
  assert.equal(s.more, 8);
  assert.equal(s.events.at(-1).text, 'added later');
  fs.writeFileSync(file, lines([user('rewritten', 0)]));
  assert.equal((await stories.get(file)).state, 'reading');
  await stories.idle();
  s = await stories.get(file);
  assert.deepEqual(s.events.map((e) => e.text), ['rewritten']);
  assert.equal(await stories.get(path.join(dir, 'gone.jsonl')), null);
});

test('story: one at a time, only a few kept, and a stop ends the reading', async (t) => {
  const dir = tmp(t);
  const files = [A, B, C].map((sid) => history(dir, sid, Array.from({ length: 200 }, (_, i) => user(`m${i}`, i))));
  const stories = createStories({ pieceBytes: 64, keep: 2 });
  for (const f of files) assert.equal((await stories.get(f)).state, 'reading');
  await stories.idle();
  assert.equal((await stories.get(files[2])).state, 'done');
  stories.stop();
  await stories.idle();
  const after = await stories.get(files[1]);
  assert.equal(after.state, 'reading');
  assert.deepEqual(after.events, []);
});

test('family: a message in both histories shows once, briefs and names resolve, agents and strangers left out', async (t) => {
  const dir = tmp(t);
  const lead = [
    call('m1', 'SendMessage', { to: 'local_bbb', message: 'do the tests' }, 100), result('m1', 100, { content: '{"success":true}' }),
    call('m2', 'SendMessage', { to: 'Worker two', message: `only sent ${'q'.repeat(TEXT_CHARS)}` }, 90), result('m2', 90),
    call('m3', 'SendMessage', { to: 'abc123', recipient_kind: 'agent', message: 'to an agent' }, 85), result('m3', 85),
    call('m4', 'SendMessage', { to: 'Worker two', message: 'did not arrive' }, 80), result('m4', 80, { content: '{"success":false}' }),
    call('m5', 'mcp__ccd_session_mgmt__send_message', { session_id: 'local_zzz', message: 'to a stranger' }, 70), result('m5', 70),
    peer('local_bbb', 'Renamed since', `tests pass ${TOKEN}`, 50),
    peer('abc', 'agent', 'agent report', 45),
  ];
  lead[lead.length - 1].origin.senderTaskId = 'abc';
  const w1 = [
    user(`Background (from the session that started you): you build parts.`, 120),
    peer('local_aaa', 'Lead', 'do the tests', 99),
    call('r1', 'SendMessage', { to: 'local_aaa', message: `tests pass ${TOKEN}` }, 51), result('r1', 51),
  ];
  history(dir, A, lead);
  history(dir, B, w1);
  history(dir, C, [said('quiet')]);
  const members = [{ id: A, title: 'Lead', parentId: null }, { id: B, title: 'Worker one', parentId: A }, { id: C, title: 'Worker two', parentId: A }];
  const got = await readFamily(members, { claudeDir: dir });
  assert.deepEqual(got.map((m) => [m.from, m.to, m.text.slice(0, 20), m.sessionId]), [
    [A, B, 'Background (from the', B],
    [A, B, 'do the tests', B],
    [A, C, 'only sent qqqqqqqqqq', A],
    [B, A, 'tests pass [redacted', A],
  ]);
  assert.equal(got[2].text.length, TEXT_CHARS);
  assert.ok(!JSON.stringify(got).includes('ghp_'));
  // a grown history is read on, a shorter one again
  const file = history(dir, C, [said('quiet'), peer('local_aaa', 'Lead', 'and you?', 10)]);
  assert.equal((await readFamily(members, { claudeDir: dir })).at(-1).text, 'and you?');
  fs.writeFileSync(file, lines([said('short')]));
  assert.ok(!(await readFamily(members, { claudeDir: dir })).some((m) => m.text === 'and you?'));
  stopReading();
});

test('family: a token on the cut stays hidden; only the newest 200; the first read starts 8 MB back', async (t) => {
  const dir = tmp(t);
  const file = history(dir, A, [call('m', 'SendMessage', { to: 'x', message: `${'a '.repeat(TEXT_CHARS / 2 - 5)}${TOKEN}` }, 1)]);
  const reader = createFamilyReader({ pieceBytes: 128, windowBytes: 64 * 1024 });
  const [only] = await reader.items(file);
  assert.ok(!only.text.includes('ghp_'));
  const many = Array.from({ length: 250 }, (_, i) => ({ dir: 'out', other: B, name: '', match: `m${i}`, text: `m${i}`, at: i * 10_000 }));
  const out = joinMessages([{ id: A, title: 'a', items: many }, { id: B, title: 'b', items: [] }]);
  assert.equal(out.length, 200);
  assert.equal(out[0].text, 'm50');
  fs.writeFileSync(file, lines([call('old', 'SendMessage', { to: 'x', message: 'too far back' }, 9), said('p'.repeat(100_000)), call('new', 'SendMessage', { to: 'x', message: 'near' }, 1)]));
  assert.deepEqual((await createFamilyReader({ windowBytes: 64 * 1024 }).items(file)).map((i) => i.text), ['near']);
});

test('tools: only calls that worked, not listings; names from the list; an hour; shared', () => {
  const run = (entries) => { const s = toolsReducer.init(); for (const e of entries) toolsReducer.line(s, e); return s; };
  const list = JSON.stringify({ studios: [{ id: 'st-1', name: `Game ${TOKEN}` }, { id: 'st-2', name: null, placeId: 55 }, { id: '<bad>', name: 'x' }] });
  const a = run([
    call('l', 'mcp__Roblox_Studio__list_roblox_studios', {}, 100), result('l', 99, { content: [{ type: 'text', text: list }] }),
    call('1', 'mcp__Roblox_Studio__execute_luau', { studio_id: 'st-1' }, 60), result('1', 59),
    call('2', 'mcp__Roblox_Studio__script_read', { studio_id: 'st-9' }, 50), result('2', 49, { error: true }),
    call('3', 'mcp__Roblox_Studio__get_best_practices', { studio_id: 'st-8' }, 50), result('3', 49),
    call('4', 'mcp__blender__search_api_docs', {}, 40), result('4', 39),
    call('5', 'mcp__blender__execute_blender_code_for_cli', {}, 40), result('5', 39),
  ]);
  const b = run([
    call('1', 'mcp__Roblox_Studio__inspect_instance', { studio_id: 'st-1' }, 30), result('1', 29),
    call('2', 'mcp__Roblox_Studio__execute_luau', { studio_id: 'st-2' }, USE_WINDOW_MS / 1000 + 60), result('2', USE_WINDOW_MS / 1000 + 50),
    call('3', 'mcp__blender__get_objects_summary', {}, 10, { isSidechain: true }), result('3', 9),
  ]);
  const out = toolUses([{ id: A, states: [a] }, { id: B, states: [null, b] }], NOW);
  assert.deepEqual(out.get(A).map((u) => [u.kind, u.id, u.shared]), [['roblox', 'st-1', [B]]]);
  assert.ok(out.get(A)[0].name.startsWith('Game '));
  assert.ok(!out.get(A)[0].name.includes('ghp_'));
  assert.deepEqual(out.get(B).map((u) => [u.kind, u.name, u.shared.length]), [['blender', 'Blender', 0], ['roblox', out.get(A)[0].name, 1]]);
});

test('tools: each session of a scan carries them, its agents’ calls too, and none with the work switch off', async (t) => {
  const dir = tmp(t);
  const file = history(dir, A, [call('1', 'mcp__Roblox_Studio__execute_luau', { studio_id: 'st-1' }, 60), result('1', 59)]);
  history(dir, B, [said('hi')]);
  const agents = path.join(path.dirname(file), B, 'subagents');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, 'agent-x.jsonl'), lines([
    call('1', 'mcp__Roblox_Studio__execute_luau', { studio_id: 'st-1' }, 30, { isSidechain: true }), { ...result('1', 29), isSidechain: true },
  ]));
  const processes = [{ pid: 10, sessionId: A, account: 'main', startedAt: 1 }, { pid: 11, sessionId: B, account: 'main', startedAt: 1 }];
  const scan = (work) => scanSessions({ claudeDir: dir, processes, work });
  for (let i = 0; i < 2; i++) { await scan(); await followerIdle(); }
  const by = new Map((await scan()).sessions.map((s) => [s.id, s.tools]));
  assert.deepEqual(by.get(A).map((u) => [u.id, u.name, u.shared]), [['st-1', 'Studio', [B]]]);
  assert.deepEqual(by.get(B)[0].shared, [A]);
  assert.deepEqual((await scan(false)).sessions.map((s) => s.tools), [[], []]);
});

test('doc: the two names in the session’s folder, redacted before the cut, size bounded', async (t) => {
  const dir = tmp(t);
  const cwd = path.join(dir, 'game');
  fs.mkdirSync(cwd);
  history(dir, A, [said('hi')], { cwd });
  assert.equal(await readSessionDoc(A, 'HANDOFF.md', { claudeDir: dir }), null);
  assert.equal(await readSessionDoc(id(9), 'HANDOFF.md', { claudeDir: dir }), undefined);
  fs.writeFileSync(path.join(cwd, 'HANDOFF.md'), `\uFEFF# Next\nkey ${TOKEN}\n`);
  fs.writeFileSync(path.join(cwd, 'other.md'), 'no');
  const doc = await readSessionDoc(A, 'HANDOFF.md', { claudeDir: dir });
  assert.equal(doc.text, '# Next\nkey [redacted]\n');
  assert.equal(doc.cut, false);
  assert.equal(doc.path, path.join(cwd, 'HANDOFF.md'));
  for (const name of ['other.md', '..\\HANDOFF.md', 'handoff.md', 'HANDOFF.md ', 'HANDOFF.md::$DATA', '']) assert.equal(await readDoc(cwd, name), null, name);
  for (const folder of ['game', '\\\\server\\share', '//server/share', '', null]) assert.equal(await readDoc(folder, 'HANDOFF.md'), null);

  // across the cut, and a file far larger than what is read
  fs.writeFileSync(path.join(cwd, 'CLAUDE.md'), `${'b '.repeat(DOC_CHARS / 2 - 8)}${TOKEN} tail ${'c'.repeat(100)}`);
  let big = await readDoc(cwd, 'CLAUDE.md');
  assert.equal(big.cut, true);
  assert.ok(big.text.length <= DOC_CHARS);
  assert.ok(!big.text.includes('ghp_'));
  fs.writeFileSync(path.join(cwd, 'CLAUDE.md'), 'line of words\n'.repeat(200_000));
  big = await readDoc(cwd, 'CLAUDE.md');
  assert.equal(big.cut, true);
  assert.equal(big.text.length, DOC_CHARS);
  fs.writeFileSync(path.join(cwd, 'CLAUDE.md'), 'short now');
  assert.equal((await readDoc(cwd, 'CLAUDE.md')).text, 'short now');
});

test('doc: a link, a junction on the way, a hard link and a folder of that name are refused', async (t) => {
  const dir = tmp(t);
  const real = path.join(dir, 'real');
  fs.mkdirSync(real);
  fs.writeFileSync(path.join(real, 'HANDOFF.md'), 'fine');
  const via = path.join(dir, 'via');
  fs.symlinkSync(real, via, 'junction');
  assert.equal((await readDoc(real, 'HANDOFF.md')).text, 'fine');
  assert.equal(await readDoc(via, 'HANDOFF.md'), null);
  const other = path.join(dir, 'other');
  fs.mkdirSync(path.join(other, 'CLAUDE.md'), { recursive: true });
  assert.equal(await readDoc(other, 'CLAUDE.md'), null);
  fs.linkSync(path.join(real, 'HANDOFF.md'), path.join(other, 'HANDOFF.md'));
  assert.equal(await readDoc(other, 'HANDOFF.md'), null);
  fs.rmSync(path.join(other, 'HANDOFF.md'));
  try {
    fs.symlinkSync(path.join(real, 'HANDOFF.md'), path.join(other, 'HANDOFF.md'), 'file');
    assert.equal(await readDoc(other, 'HANDOFF.md'), null);
  } catch (err) {
    if (err.code !== 'EPERM') throw err;
    t.diagnostic('no right to make file links: the file-link case is not checked');
  }
});
