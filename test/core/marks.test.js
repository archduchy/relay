// Marks on sessions: the store (data/marks.json) and POST /api/sessions/:id/marks.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startHub, stubSessions, SID1, SID2 } from './helpers.js';
import { dataPath } from '../../src/config.js';
import { MarkStore } from '../../src/marks.js';

const NONE = { pin: false, name: null, tag: null, note: null, remindAt: null, hide: null, hideAt: null };

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-marks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'marks.json');
}

const liveSessions = () => ({
  ...stubSessions(),
  scanSessions: async () => ({ generatedAt: 1, sessions: [{ id: SID1, account: 'main', flag: 'idle', lastActivityAt: 12345 }, { id: SID2, account: 'main', flag: 'idle', lastActivityAt: 6 }] }),
});

async function hub(t) {
  const h = await startHub(t, { sessions: liveSessions() });
  const dev = h.makeDevice();
  const set = (body, id = SID1, who = dev) => h.as(who, 'POST', `/api/sessions/${id}/marks`, { body });
  const shown = async (id = SID1) => (await h.as(dev, 'GET', '/api/sessions')).json.accounts.flatMap((a) => a.sessions).find((s) => s.id === id).marks;
  return { h, set, shown };
}

test('each field; only the fields sent change; all empty takes the entry away', async (t) => {
  const { h, set, shown } = await hub(t);
  assert.equal(await shown(), null);
  let marks = { ...NONE };
  const steps = [
    [{ pin: true }, { pin: true }],
    [{ name: '  My\u202E  own\nname ' }, { name: 'My own name' }],
    [{ tag: 'teal' }, { tag: 'teal' }],
    [{ note: ' line one\r\nline\u0007 two ' }, { note: 'line one\nline two' }],
    [{ remindAt: 1_900_000_000_000 }, { remindAt: 1_900_000_000_000 }],
    [{ hide: 'change' }, { hide: 'change', hideAt: 12345 }],
    [{ hide: 1_800_000_000_000 }, { hide: 1_800_000_000_000, hideAt: null }],
  ];
  for (const [body, want] of steps) {
    marks = { ...marks, ...want };
    const r = await set(body);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { marks });
    assert.deepEqual(await shown(), marks);
  }
  assert.equal(await shown(SID2), null);
  const gone = await set({ pin: false, name: '', tag: null, note: null, remindAt: null, hide: null });
  assert.deepEqual(gone.json, { marks: null });
  assert.equal(await shown(), null);
  assert.deepEqual(JSON.parse(fs.readFileSync(dataPath(h.config, 'marks'), 'utf8')).sessions, []);
});

test('limits and bad values are refused, nothing is cut or stored', async (t) => {
  const { set, shown } = await hub(t);
  assert.equal((await set({ name: 'n'.repeat(80), note: 'x'.repeat(500) })).status, 200);
  const before = await shown();
  for (const [body, code] of [
    [{ name: 'n'.repeat(81) }, 'name_too_long'], [{ note: 'x'.repeat(501) }, 'too_long'], [{ tag: 'black' }, 'bad_tag'],
    [{ pin: 'yes' }, 'bad_request'], [{ name: 7 }, 'bad_request'], [{ remindAt: -1 }, 'bad_time'], [{ remindAt: 'change' }, 'bad_time'],
    [{ hide: 'always' }, 'bad_time'], [{ hide: 1.5 }, 'bad_time'], [{}, 'bad_request'], [{ pin: true, tag: 'black' }, 'bad_tag'],
  ]) {
    const r = await set(body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.json.error, code, JSON.stringify(body));
  }
  assert.deepEqual(await shown(), before);
});

test('a view device gets 403, a session that is not live 404; the audit line names fields, never texts', async (t) => {
  const { h, set } = await hub(t);
  assert.equal((await set({ pin: true }, SID1, h.makeDevice('view'))).status, 403);
  const gone = await set({ pin: true }, 'nope');
  assert.equal(gone.status, 404);
  assert.equal(gone.json.error, 'unknown_session');
  await set({ name: 'SECRETNAME', note: 'SECRETNOTE' });
  await set({ name: 'SECRETNAME' }); // no change, no line
  const log = fs.readFileSync(dataPath(h.config, 'audit'), 'utf8').split('\n').filter((l) => l.includes('marks_changed'));
  assert.equal(log.length, 1);
  assert.deepEqual(JSON.parse(log[0]).detail, { sessionId: SID1, fields: ['name', 'note'] });
  assert.doesNotMatch(log[0], /SECRET/);
});

test('at most 500 sessions, the longest unused goes; survives a reload', (t) => {
  const file = tmp(t);
  let clock = 1000;
  const store = new MarkStore(file, { now: () => clock++ });
  for (let i = 0; i < 500; i++) store.marks.set(`s${i}`, { ...NONE, pin: true, used: clock++ }); // one write, not 500
  store.get('s0'); // used again: now s1 is the oldest
  store.set('new', { tag: 'red' });
  assert.equal(store.marks.size, 500);
  assert.equal(store.get('s1'), null);
  assert.ok(store.get('s0'));
  const again = new MarkStore(file);
  assert.equal(again.marks.size, 500);
  assert.deepEqual(again.get('new'), { ...NONE, tag: 'red' });
});

test('a damaged file is kept aside and the store starts empty', (t) => {
  const file = tmp(t);
  fs.writeFileSync(file, '{not json');
  const warnings = [];
  const store = new MarkStore(file, { warn: (m) => warnings.push(m) });
  assert.equal(store.get('a'), null);
  assert.equal(warnings.length, 1);
  assert.ok(fs.readdirSync(path.dirname(file)).some((f) => f.startsWith('marks.json.damaged-')));
  store.set('a', { pin: true });
  assert.equal(new MarkStore(file).get('a').pin, true);
});

test('a file that cannot be written or read: the board works, marks are null, the route says so', async (t) => {
  const { h, set, shown } = await hub(t);
  fs.mkdirSync(dataPath(h.config, 'marks')); // nothing can be renamed over a folder
  const r = await set({ pin: true });
  assert.equal(r.status, 503);
  assert.equal(r.json.error, 'marks_unavailable');
  assert.equal(await shown(), null);
  const unreadable = new MarkStore(dataPath(h.config, 'marks'), { warn: () => {} });
  assert.equal(unreadable.broken, true);
  assert.throws(() => unreadable.set('a', { pin: true }));
});
