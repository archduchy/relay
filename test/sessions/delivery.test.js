import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanSessions, findDelivered, historySize } from '../../src/sessions/index.js';
import { messagesFromEntries, homeDir, projectName, RELAY_PREFIX } from '../../src/sessions/transcript.js';

const ID = '77777777-7777-4777-8777-777777777777';
const T0 = Date.parse('2026-12-19T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

const peer = (body, at, name = 'Control Hub operator') => ({
  parentUuid: null, type: 'user', isMeta: true, timestamp: iso(at),
  origin: { kind: 'peer', name, body },
  message: { role: 'user', content: `Another Claude session sent a message:\n<cross-session-message>${body}</cross-session-message>` },
});
const queued = (origin, prompt, at) => ({
  parentUuid: null, type: 'attachment', timestamp: iso(at),
  attachment: { type: 'queued_command', origin, prompt, timestamp: iso(at) },
});

function history(t, entries) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-delivery-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'projects', 'D--work-demo-app');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${ID}.jsonl`), entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return root;
}
const file = (root) => path.join(root, 'projects', 'D--work-demo-app', `${ID}.jsonl`);
const append = (root, entry) => fs.appendFileSync(file(root), JSON.stringify(entry) + '\n');

test('findDelivered: true only for the relayed message, from another session, after it was queued', async (t) => {
  const body = `${RELAY_PREFIX}\nplease carry on`;
  const root = history(t, [
    peer(`${RELAY_PREFIX}\nold one`, T0 - 60_000),
    peer('Somebody quoting: please carry on', T0 + 1000),
    { parentUuid: null, type: 'user', timestamp: iso(T0 + 2000), origin: { kind: 'human' }, message: { role: 'user', content: `${RELAY_PREFIX} typed by hand` } },
    peer(body, T0 + 3000),
  ]);
  const look = (text, since = T0) => findDelivered(ID, { text, since, claudeDir: root });
  assert.equal(await look('please carry on'), true);
  assert.equal(await look('please   carry\r\non'), true, 'white space does not matter');
  assert.equal(await look('old one'), false, 'sent before this item was queued');
  assert.equal(await look('typed by hand'), false, 'not from another session');
  assert.equal(await look('never sent'), false);
  assert.equal(await look(''), false);
  assert.equal(await findDelivered('not-an-id', { text: 'x', since: T0, claudeDir: root }), false);
});

test('findDelivered: also sees a message that arrived while the session was busy', async (t) => {
  const root = history(t, [queued({ kind: 'peer', name: 'Control Hub operator', body: `${RELAY_PREFIX}\nmid turn` }, 'x', T0 + 1000)]);
  assert.equal(await findDelivered(ID, { text: 'mid turn', since: T0, claudeDir: root }), true);
});

test('findDelivered: the whole reply, not the start of a longer one', async (t) => {
  const root = history(t, [peer(`${RELAY_PREFIX}\nok, publish it`, T0 + 1000)]);
  const look = (text) => findDelivered(ID, { text, since: T0, claudeDir: root });
  assert.equal(await look('ok'), false);
  assert.equal(await look('publish it'), false);
  assert.equal(await look('ok, publish it'), true);
});

test('findDelivered: one history line confirms only one of two identical replies', async (t) => {
  const line = (uuid, at) => ({ ...peer(`${RELAY_PREFIX}\nok`, at), uuid });
  const root = history(t, [line('a1', T0 + 1000)]);
  const used = new Set();
  const first = { offset: 0 };
  const second = { offset: 0 };
  const look = (cursor) => findDelivered(ID, { text: 'ok', since: T0, claudeDir: root, cursor, used });
  assert.equal(await look(first), true);
  assert.equal(await look(second), false);
  append(root, line('a2', T0 + 2000));
  assert.equal(await look(second), true);
});

test('findDelivered: scans forward from the queue-time size, however much follows', async (t) => {
  const root = history(t, [peer(`${RELAY_PREFIX}\nfar back`, T0 + 1000)]);
  const before = await historySize(ID, { claudeDir: root });
  assert.ok(before > 0);
  const look = (text, cursor) => findDelivered(ID, { text, since: T0, claudeDir: root, cursor });
  assert.equal(await look('far back', { offset: before }), false, 'lines from before queueing are not searched');

  // more than the 4 MB that one read takes, including one line longer than that
  const filler = (size) => ({ type: 'user', timestamp: iso(T0 + 2000), message: { role: 'user', content: 'x'.repeat(size) } });
  append(root, filler(5 * 1024 * 1024));
  for (let i = 0; i < 5; i++) append(root, filler(1024 * 1024));
  assert.equal(await look('far back', { offset: 0 }), true);

  const cursor = { offset: before };
  assert.equal(await look('later', cursor), false);
  const end = await historySize(ID, { claudeDir: root });
  assert.equal(cursor.offset, end);

  // a half-written line is left for the next check
  const whole = JSON.stringify(peer(`${RELAY_PREFIX}\nlater`, T0 + 3000)) + '\n';
  fs.appendFileSync(file(root), whole.slice(0, 40));
  assert.equal(await look('later', cursor), false);
  assert.equal(cursor.offset, end);
  fs.appendFileSync(file(root), whole.slice(40));
  assert.equal(await look('later', cursor), true);
});

test('messages: system notices are not shown as the owner; other sessions are named', () => {
  const u = (content, extra = {}) => ({ type: 'user', timestamp: iso(T0), message: { role: 'user', content }, ...extra });
  const msgs = messagesFromEntries([
    u('<task-notification><task-id>a1</task-id></task-notification>', { origin: { kind: 'task-notification' } }),
    u('This session is being continued from a previous conversation', { isCompactSummary: true }),
    u([{ type: 'text', text: 'Base directory for this skill: x' }], { isMeta: true }),
    u('<command-name>/model</command-name>'),
    u('<local-command-stdout>Set model</local-command-stdout>'),
    u([{ type: 'text', text: '<system-reminder>\nhidden\n</system-reminder>' }, { type: 'text', text: 'what I typed' }], { origin: { kind: 'human' } }),
    peer('hello from next door', T0, 'Hotbar box layout'),
    queued({ kind: 'human' }, 'typed while busy', T0),
    queued({ kind: 'task-notification' }, '<task-notification/>', T0),
    u('<side-sessions-event>None of the sessions you started is working now</side-sessions-event>'),
    queued(undefined, '[Cross-session delivery notice] Your message to another session was held', T0),
    u('[Cross-session delivery notice] Your message to another session was not approved', { isMeta: true }),
    u('Background (from the session that started this one):\nthe hub is a web app'),
  ].map((o) => (o.attachment?.type === 'queued_command' && !o.attachment.origin ? { ...o, attachment: { ...o.attachment, commandMode: 'prompt' } } : o)));
  assert.deepEqual(msgs.map((m) => [m.role, m.from ?? null, m.text]), [
    ['user', null, 'what I typed'],
    ['peer', 'Hotbar box layout', 'hello from next door'],
    ['user', null, 'typed while busy'],
    ['peer', 'the session that started this one', 'Background (from the session that started this one):\nthe hub is a web app'],
  ]);
});

test('homeDir: a session that moved into a sub-folder still belongs to its own folder', () => {
  assert.equal(homeDir('D:\\work\\demo app\\art\\towers', 'D--work-demo-app'), 'D:\\work\\demo app');
  assert.equal(homeDir('d:\\work\\demo app', 'D--work-demo-app'), 'd:\\work\\demo app');
  assert.equal(homeDir('C:\\somewhere\\else', 'D--work-demo-app'), 'C:\\somewhere\\else');
  assert.equal(homeDir('', 'D--work-demo-app'), '');
});

test('scanSessions groups by the home folder', async (t) => {
  const root = history(t, [
    { parentUuid: null, type: 'user', timestamp: iso(T0), cwd: 'D:\\work\\demo app\\art\\towers', message: { role: 'user', content: 'hi' } },
  ]);
  const { sessions } = await scanSessions({ claudeDir: root, now: T0, processes: [{ pid: 1, parentPid: 0, account: 'main', sessionId: ID, startedAt: T0 }] });
  assert.equal(sessions[0].cwd, 'D:\\work\\demo app');
  assert.equal(sessions[0].project, 'demo app');
});

test('the operator brief uses the same first line the hub looks for', () => {
  const brief = fs.readFileSync(fileURLToPath(new URL('../../docs/operator-brief.md', import.meta.url)), 'utf8');
  assert.ok(brief.includes(RELAY_PREFIX));
});

test('projectName: the last folder; a session in the root of a drive is named by the drive', () => {
  assert.equal(projectName('D:\\work\\demo app\\', 'D--work-demo-app'), 'demo app');
  assert.equal(projectName('D:\\', 'D--'), 'D:\\');
  assert.equal(projectName('', 'D--x'), 'D--x');
});

test('findDelivered: the first line with the name Relay is understood too', async (t) => {
  const root = history(t, [peer('Message from the owner, sent through Relay:\nunder the new name', T0 + 1000)]);
  assert.equal(await findDelivered(ID, { text: 'under the new name', since: T0, claudeDir: root }), true);
});
