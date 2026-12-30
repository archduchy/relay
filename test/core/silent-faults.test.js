// A disk that does not give a file or a folder: the hub says so, and never takes it for an empty one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startHub, writeProject, SID1, SID2 } from './helpers.js';
import { AuditLog } from '../../src/auth/audit.js';
import { BackupStore } from '../../src/backups.js';
import { buildStaticMap } from '../../src/http/static.js';
import { createWaiting } from '../../src/waiting.js';
import { PromptStore } from '../../src/prompts.js';
import { runSearch } from '../../src/search-job.js';
import { createSearch } from '../../src/search.js';
import { scanSessions, readMessagePage, readMessage } from '../../src/sessions/index.js';

const DAY = 86400000;
function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-silent-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
/** What console.warn is given from now on. */
function warnings(t) {
  const said = [];
  t.mock.method(console, 'warn', (m) => said.push(String(m)));
  return said;
}
const locked = (syscall) => Object.assign(new Error('EACCES: a private path'), { code: 'EACCES', syscall });
/** `fn` of `obj` fails for the paths `which` picks. */
function refuse(t, obj, fn, which, syscall) {
  const real = obj[fn];
  return t.mock.method(obj, fn, function (p, ...rest) {
    if (!which(String(p).replace(/\\/g, '/'))) return real.call(this, p, ...rest);
    if (obj === fs.promises) return Promise.reject(locked(syscall));
    throw locked(syscall);
  });
}

test('versions: a folder of the code that cannot be read stops the save, and none is made without its files', (t) => {
  const root = path.join(tmp(t), 'project');
  writeProject(root);
  const store = new BackupStore({ root, dir: path.join(root, 'backups', 'versions'), keep: 30 });
  const m = refuse(t, fs, 'readdirSync', (p) => p.endsWith('/src/http'), 'scandir');
  assert.throws(() => store.create({ label: 'x', by: 'test' }), (e) => e.code === 'unreadable');
  m.mock.restore();
  assert.deepEqual(store.versions(), []);
  assert.ok(store.create({ label: 'x', by: 'test' }).files >= 7);
});

test('versions: a versions folder that cannot be read is no empty list', (t) => {
  const root = path.join(tmp(t), 'project');
  writeProject(root);
  const dir = path.join(root, 'backups', 'versions');
  const store = new BackupStore({ root, dir, keep: 30 });
  assert.deepEqual(store.versions(), [], 'not made yet');
  store.create({ label: 'x', by: 'test' });
  refuse(t, fs, 'readdirSync', (p) => p.endsWith('/backups/versions'), 'scandir');
  assert.throws(() => store.versions(), (e) => e.code === 'unreadable');
});

test('security log: a write that fails is said, by its code only', (t) => {
  const said = warnings(t);
  const dir = tmp(t);
  const log = new AuditLog(path.join(dir, 'audit.log'));
  log.append('start');
  const real = fs.renameSync;
  t.mock.method(fs, 'renameSync', (a, b) => { if (/end\.json$/.test(b)) throw locked('rename'); return real(a, b); });
  log.append('login_ok');
  assert.equal(said.filter((l) => /end file was not written \(EACCES\)/.test(l)).length, 1);
  assert.ok(!said.some((l) => l.includes('private path')));
});

test('prompts: a security log that cannot be written is said, and the prompts go on', (t) => {
  const said = warnings(t);
  const store = new PromptStore({}, { onEvent: () => { throw locked('write'); } });
  store._emit('prompt_released', { id: 'x' });
  assert.deepEqual(said, ['warning: the security log was not written: prompt_released (EACCES)']);
});

test('replies for later: one that cannot be queued does not hold up the others, and is said', async (t) => {
  const said = warnings(t);
  const items = [SID1, SID2].map((id) => ({ id: 'i' + id[0], targetId: id, when: { at: 1 }, checks: { idle: 0, gone: 0 } }));
  const sent = [];
  const outbox = { closed: false, waiting: () => items.filter((i) => !sent.includes(i.id)), attached: () => true, release: (i) => { sent.push(i.id); return true; } };
  const w = createWaiting({
    outbox, now: () => 5, onQueued: () => {}, onFailed: () => {},
    look: async () => new Map([[SID1, {}], [SID2, {}]]),
    historySize: async (id) => { if (id === SID1) throw locked('stat'); return 1; },
  });
  t.after(() => w.stop());
  await w.check();
  assert.deepEqual(sent, ['i2']);
  assert.ok(said.some((l) => /could not be sent on.*\(EACCES\)/.test(l)));
});

test('pages: a script folder that cannot be read stops the start; one that is not there is an empty one', (t) => {
  const dir = tmp(t);
  assert.equal(buildStaticMap(dir).has('/js/board.js'), false);
  refuse(t, fs, 'readdirSync', (p) => p.endsWith('/js'), 'scandir');
  assert.throws(() => buildStaticMap(dir), { code: 'EACCES' });
});

test('`cli.js usage`: a stored file that cannot be used is kept aside or left alone, never written over', (t) => {
  const dir = tmp(t);
  const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'cli.js');
  const input = JSON.stringify({ plan: 'Max', windows: [{ label: '5-hour', percentUsed: 5, resetsAt: new Date(Date.now() + 3600000).toISOString() }] });
  const run = () => spawnSync(process.execPath, [cli, 'usage', 'account3'], { env: { ...process.env, HUB_DATA_DIR: dir }, encoding: 'utf8', windowsHide: true, input });
  const file = path.join(dir, 'usage.json');
  fs.writeFileSync(file, '{"version":1,');
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  const kept = fs.readdirSync(dir).filter((n) => n.startsWith('usage.json.damaged-'));
  assert.equal(kept.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, kept[0]), 'utf8'), '{"version":1,');
  assert.match(r.stderr, /damaged/);
  fs.rmSync(file);
  fs.mkdirSync(file); // reading it fails with another code than "not there"
  const two = run();
  assert.equal(two.status, 1);
  assert.match(two.stderr, /not/);
  assert.ok(fs.statSync(file).isDirectory());
});

/** A `.claude` folder with one history per id. */
function claudeDir(t, ids) {
  const dir = path.join(tmp(t), '.claude');
  const project = path.join(dir, 'projects', 'C--x');
  fs.mkdirSync(project, { recursive: true });
  for (const id of ids) {
    const at = new Date().toISOString();
    fs.writeFileSync(path.join(project, id + '.jsonl'), [
      { type: 'user', uuid: id, sessionId: id, timestamp: at, cwd: 'C:\\x', message: { role: 'user', content: 'find the needle' } },
      { type: 'custom-title', sessionId: id, customTitle: 'Title of ' + id[0] },
    ].map((o) => JSON.stringify(o)).join('\n') + '\n');
  }
  return dir;
}

test('board: a running session whose history cannot be read stays on it and says so', async (t) => {
  warnings(t);
  const dir = claudeDir(t, [SID1, SID2]);
  const processes = [SID1, SID2].map((sessionId, i) => ({ sessionId, pid: 10 + i, startedAt: Date.now() - 1000, account: 'main' }));
  refuse(t, fs.promises, 'open', (p) => p.includes(SID1), 'open');
  const { sessions } = await scanSessions({ claudeDir: dir, processes });
  const one = sessions.find((s) => s.id === SID1), two = sessions.find((s) => s.id === SID2);
  assert.ok(one, 'it is on the board');
  assert.equal(one.flag, 'stuck');
  assert.equal(one.flagReason, 'Its history could not be read');
  assert.deepEqual(Object.keys(two).filter((k) => !(k in one)), [], 'the page finds every field');
  assert.equal(two.title, 'Title of 2');
});

test('messages: a history that cannot be read is an error, not an empty conversation', async (t) => {
  warnings(t);
  const dir = claudeDir(t, [SID1]);
  assert.deepEqual((await readMessagePage(SID2, { claudeDir: dir })).messages, [], 'no history');
  refuse(t, fs.promises, 'open', (p) => p.includes(SID1), 'open');
  await assert.rejects(readMessagePage(SID1, { claudeDir: dir }), { code: 'EACCES' });
  await assert.rejects(readMessage(SID1, 'k0.0.00000000', { claudeDir: dir }), { code: 'EACCES' });
});

test('messages route: 503 unreadable, without the path', async (t) => {
  const h = await startHub(t, { sessions: { scanSessions: async () => ({ generatedAt: Date.now(), sessions: [] }), readMessages: async () => [], readMessagePage: async () => { throw locked('open'); }, readMessage: async () => { throw locked('open'); } } });
  const dev = h.makeDevice('view');
  const r = await h.as(dev, 'GET', `/api/sessions/${SID1}/messages`);
  assert.deepEqual([r.status, r.json], [503, { error: 'unreadable' }]);
});

test('search: histories that cannot be read are counted, and a search that breaks off says so', async (t) => {
  const said = warnings(t);
  const dir = claudeDir(t, [SID1, SID2]);
  const posts = [];
  const ask = { claudeDir: dir, q: 'needle', since: Date.now() - DAY, sliceMs: 1000, rest: 0 };
  refuse(t, fs, 'openSync', (p) => p.includes(SID1), 'open');
  await runSearch(ask, (m) => posts.push(m));
  const last = posts.at(-1);
  assert.deepEqual([last.finished, last.unread, last.done, last.total], [true, 1, 2, 2]);
  assert.deepEqual(posts.flatMap((m) => m.hits).map((x) => x.sessionId), [SID2]);
  assert.ok(said.some((l) => l.includes('EACCES')) && !said.some((l) => /needle|private/.test(l)));

  const handlers = {};
  const worker = { on: (k, f) => { handlers[k] = f; }, once: (k, f) => { handlers[k] = f; }, terminate: () => {} };
  const search = createSearch({ claudeDir: dir, sliceMs: 1, rest: 0, keepMs: 1000 }, { startJob: () => worker });
  assert.equal(search.ask({ q: 'needle', days: 1 }, 'd').failed, false);
  handlers.error(Object.assign(new Error('x'), { code: 'ERR_WORKER_OUT_OF_MEMORY' }));
  handlers.exit();
  const v = search.ask({ q: 'needle', days: 1 }, 'd');
  assert.deepEqual([v.state, v.failed], ['stopped', true]);
});
