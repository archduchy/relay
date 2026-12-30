import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { scanSessions, readMessages, readDetail, followerIdle, stopReading } from '../../src/sessions/index.js';

const uid = (n) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const line = (text) => JSON.stringify({ type: 'user', isSidechain: false, timestamp: '2026-12-18T10:00:00.000Z', message: { content: text } }) + '\n';

function tree(t, sessions) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-idx-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (let i = 0; i < sessions; i++) {
    const dir = path.join(root, 'projects', `p${i}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${uid(i)}.jsonl`), line(`hello ${i}`));
  }
  return root;
}
const proc = (i) => ({ pid: 1000 + i, parentPid: 0, exePath: '', account: 'main', sessionId: uid(i), startedAt: 1 });

test('a cold scan reads each project folder once, however many sessions run', async (t) => {
  const root = tree(t, 12);
  const real = fsp.readdir;
  const seen = new Map();
  t.mock.method(fsp, 'readdir', (dir, ...rest) => {
    if (path.basename(String(dir)) !== 'subagents') seen.set(String(dir), (seen.get(String(dir)) || 0) + 1);
    return real(dir, ...rest);
  });
  const r = await scanSessions({ claudeDir: root, processes: Array.from({ length: 12 }, (_, i) => proc(i)) });
  assert.equal(r.sessions.length, 12);
  assert.equal(seen.size, 13); // projects + 12 folders
  assert.deepEqual([...new Set(seen.values())], [1]);
});

test('messages of an unchanged history are not read again; a new line shows at once; callers cannot spoil the cache', async (t) => {
  const root = tree(t, 1);
  const file = path.join(root, 'projects', 'p0', `${uid(0)}.jsonl`);
  const real = fsp.open;
  let opens = 0;
  t.mock.method(fsp, 'open', (...a) => { opens++; return real(...a); });
  const first = await readMessages(uid(0), { claudeDir: root });
  assert.equal(first.length, 1);
  const after = opens;
  assert.ok(after > 0);
  first[0].text = 'changed by a caller';
  const second = await readMessages(uid(0), { claudeDir: root });
  assert.equal(opens, after);
  assert.equal(second[0].text, 'hello 0');
  fs.appendFileSync(file, line('second'));
  assert.equal((await readMessages(uid(0), { claudeDir: root })).length, 2);
});

test('a history moved to another project folder is found again without a restart', async (t) => {
  const root = tree(t, 1);
  assert.equal((await readMessages(uid(0), { claudeDir: root })).length, 1);
  const to = path.join(root, 'projects', 'moved');
  fs.mkdirSync(to);
  fs.renameSync(path.join(root, 'projects', 'p0', `${uid(0)}.jsonl`), path.join(to, `${uid(0)}.jsonl`));
  await readMessages(uid(0), { claudeDir: root }); // notices it is gone
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 6000); // the index may be rebuilt after 5 s
  assert.equal((await readMessages(uid(0), { claudeDir: root })).length, 1);
});

test('an agent quiet for over an hour is looked at every 15 s, the others on every reading; a new, revived or deleted one is noticed', async (t) => {
  const root = tree(t, 1);
  const dir = path.join(root, 'projects', 'p0', uid(0), 'subagents');
  fs.mkdirSync(dir, { recursive: true });
  let now = Date.now();
  const put = (name, ageMs) => { const f = path.join(dir, `agent-${name}.jsonl`); fs.writeFileSync(f, line(name)); fs.utimesSync(f, (now - ageMs) / 1000, (now - ageMs) / 1000); return f; };
  const old = put('old', 2 * 3600e3);
  put('new', 1000);
  t.mock.method(Date, 'now', () => now);
  const real = fsp.stat;
  let looked = [];
  t.mock.method(fsp, 'stat', (f, ...rest) => { if (path.dirname(String(f)) === dir && String(f).endsWith('.jsonl')) looked.push(path.basename(String(f), '.jsonl').slice(6)); return real(f, ...rest); });
  const at = async (ms) => {
    now += ms;
    looked = [];
    const [s] = (await scanSessions({ claudeDir: root, processes: [proc(0)], now })).sessions;
    const seen = looked.sort().join();
    await followerIdle();
    return [seen, s.subagents];
  };
  assert.deepEqual(await at(0), ['new,old', 1]);
  assert.deepEqual(await at(6000), ['new', 1]);
  put('third', 0);
  assert.deepEqual(await at(6000), ['new,third', 2]);
  fs.utimesSync(old, (now + 1000) / 1000, (now + 1000) / 1000); // it was woken up
  assert.deepEqual(await at(6000), ['new,old,third', 3]);
  assert.deepEqual(await at(6000), ['new,old,third', 3]); // no longer an old one
  fs.rmSync(old);
  assert.deepEqual(await at(6000), ['new,third', 2]);
});

test('the last activity is a whole number of ms, whatever the file time: marks compare with it', async (t) => {
  const root = tree(t, 1);
  const file = path.join(root, 'projects', 'p0', `${uid(0)}.jsonl`);
  fs.utimesSync(file, 1797959034.4081, 1797959034.4081);
  assert.ok(!Number.isInteger(fs.statSync(file).mtimeMs));
  const [s] = (await scanSessions({ claudeDir: root, processes: [proc(0)] })).sessions;
  assert.equal(s.lastActivityAt, 1797959034408);
});

test('with `work` off no subagent history is opened and nothing edited is kept; the plan still is', async (t) => {
  const root = tree(t, 1);
  const dir = path.join(root, 'projects', 'p0');
  const at = '2026-12-18T10:00:00.000Z';
  const use = (id, name, input) => JSON.stringify({ type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', id, name, input }] } }) + '\n';
  const ok = (id) => JSON.stringify({ type: 'user', timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } }) + '\n';
  fs.appendFileSync(path.join(dir, `${uid(0)}.jsonl`), use('e', 'Edit', { file_path: 'D:\\a.js', old_string: 'x', new_string: 'y' }) + ok('e'));
  fs.mkdirSync(path.join(dir, uid(0), 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(dir, uid(0), 'subagents', 'agent-a.jsonl'), line('brief'));
  const real = fsp.open;
  const opened = [];
  t.mock.method(fsp, 'open', (...a) => { opened.push(String(a[0])); return real(...a); });
  const scan = async (work) => { const r = await scanSessions({ claudeDir: root, processes: [proc(0)], work }); await followerIdle(); return r.sessions[0]; };
  await scan(false);
  const s = await scan(false);
  assert.deepEqual([s.clash, s.double], [[], []]);
  assert.equal(opened.some((f) => f.includes('subagents')), false);
  const d = await readDetail(uid(0));
  assert.deepEqual([d.agents, d.files], [null, null]);
  assert.ok(d.context);
  await scanSessions({ claudeDir: root, processes: [] });
  await scan(true);
  await scan(true);
  assert.equal((await readDetail(uid(0))).files.length, 1);
  assert.ok(opened.some((f) => f.includes('subagents')));
});

test('a stop ends the reading in the background at the next piece: no other history and no agent is read after it', async (t) => {
  const root = tree(t, 6);
  const big = line('x'.repeat(1000)).repeat(4000); // four pieces each
  for (let i = 0; i < 6; i++) {
    const dir = path.join(root, 'projects', `p${i}`);
    fs.writeFileSync(path.join(dir, `${uid(i)}.jsonl`), big);
    fs.mkdirSync(path.join(dir, uid(i), 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(dir, uid(i), 'subagents', 'agent-a1.jsonl'), line('work'));
  }
  const processes = Array.from({ length: 6 }, (_, i) => proc(i));
  const opened = [];
  const real = fsp.open;
  t.mock.method(fsp, 'open', (file, ...rest) => { opened.push(path.basename(String(file))); return real(file, ...rest); });
  const reading = async (stop) => {
    await scanSessions({ claudeDir: root, processes });
    opened.length = 0;
    if (stop) stopReading();
    await followerIdle();
    await new Promise((r) => setTimeout(r, 50));
    return [opened.length, opened.filter((f) => f.startsWith('agent-')).length];
  };
  const [stopped, agentsStopped] = await reading(true);
  const [all, agentsRead] = await reading(false);
  assert.equal(agentsStopped, 0);
  assert.ok(agentsRead > 0, `agents read without a stop: ${agentsRead}`);
  assert.ok(stopped <= 2 && all >= 24, `opened after a stop: ${stopped}, without one: ${all}`);
});
