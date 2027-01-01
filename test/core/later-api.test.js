// The routes for ended sessions, stories, families and documents.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startHub, stubSessions, SID1, SID2, SID3 } from './helpers.js';
import { loadConfig } from '../../src/config.js';
import { createTokens } from '../../src/tokens.js';
import { TokenStore } from '../../src/tokens-store.js';

function provider() {
  const seen = { ended: [], stopped: 0, family: null, live: new Set() };
  const stub = stubSessions();
  const list = [
    { id: SID1, title: 'Lead', account: 'main', accountLabel: 'Main account', parentId: null },
    { id: SID2, title: 'Worker', account: 'account3', accountLabel: 'Account 3', parentId: SID1 },
    { id: SID3, title: 'Alone', account: 'main', accountLabel: 'Main account', parentId: null },
  ];
  return {
    seen,
    ...stub,
    scanSessions: async () => ({ generatedAt: Date.now(), sessions: list }),
    listEnded: async ({ since }) => { seen.ended.push(since); return [{ id: 'gone', title: 'Gone' }, { id: 'back', title: 'Back' }]; },
    liveIds: () => seen.live,
    readStory: async (id) => (id === SID1 ? { state: 'reading', percent: 3 } : null),
    readFamily: async (members) => { seen.family = members.map((m) => m.id); return []; },
    readSessionDoc: async (id, name) => (id !== SID1 ? undefined : name === 'CLAUDE.md' ? { name, text: 't' } : null),
    stopReading: () => { seen.stopped++; },
  };
}

test('the four routes need a sign-in; a view device may read them', async (t) => {
  const h = await startHub(t, { sessions: provider() });
  const view = h.makeDevice('view');
  for (const p of ['/api/ended', `/api/sessions/${SID1}/story`, `/api/family/${SID1}/messages`, `/api/sessions/${SID1}/doc?name=CLAUDE.md`]) {
    assert.equal((await h.request('GET', p)).status, 401, p);
    assert.equal((await h.as(view, 'GET', p)).status, 200, p);
    assert.equal((await h.as(view, 'POST', p)).status === 200, false, p);
  }
});

test('ended: hours checked, one listing shared and kept 60 s, one that runs again is left out; a stop reaches the reader', async (t) => {
  let clock = Date.now();
  const sessions = provider();
  await t.test('hub', async (tt) => {
    const h = await startHub(tt, { sessions, now: () => clock });
    const view = h.makeDevice('view');
    const get = (q) => h.as(view, 'GET', `/api/ended${q}`);
    for (const bad of ['?hours=0', '?hours=169', '?hours=x', '?hours=', '?hours=-1', '?hours=1.5']) {
      const r = await get(bad);
      assert.equal(r.status, 400, bad);
      assert.equal(r.json.error, 'bad_hours');
    }
    const both = await Promise.all([get(''), get('?hours=24')]);
    assert.deepEqual(both[0].json, both[1].json);
    assert.deepEqual(sessions.seen.ended, [clock - 24 * 3600000]);
    sessions.seen.live = new Set(['back']);
    clock += 59_000;
    assert.deepEqual((await get('')).json.sessions.map((s) => s.id), ['gone']);
    assert.equal(sessions.seen.ended.length, 1);
    clock += 1000;
    await get('');
    await get('?hours=168');
    assert.equal(sessions.seen.ended.length, 3);
  });
  assert.ok(sessions.seen.stopped >= 1);
});

// Kept apart from every other timer of the hub by its odd length.
const AHEAD = 15013;
/** The timer of the read-ahead, as the hub made it: { ms, run, timer }, or undefined. */
function aheadOf(t) {
  const made = t.mock.method(globalThis, 'setTimeout');
  return () => made.mock.calls.filter((c) => c.arguments[1] === AHEAD).map((c) => ({ run: c.arguments[0], timer: c.result }));
}

test('ended, read ahead: 15 s after the start of the real hub, never for a hub with a data folder of its own', () => {
  assert.equal(loadConfig({}, {}).endedFirstMs, 15000);
  assert.equal(loadConfig({}, { dataDir: path.join(os.tmpdir(), 'hub-ahead') }).endedFirstMs, 0);
});

test('ended, read ahead: one timer that keeps nothing awake; it asks for the longest period once the running sessions are known', async (t) => {
  const clock = Date.now(), sessions = provider(), order = [], ahead = aheadOf(t);
  const { scanSessions, listEnded } = sessions;
  let scans = 0;
  sessions.scanSessions = async (...a) => { scans++; order.push('scan'); return scanSessions(...a); };
  sessions.listEnded = async (o) => { order.push('list'); sessions.seen.accounts = o.accounts; return listEnded(o); };
  const h = await startHub(t, { sessions, now: () => clock, overrides: { endedFirstMs: AHEAD } });
  const made = ahead();
  assert.equal(made.length, 1);
  assert.equal(made[0].timer.hasRef(), false);
  assert.deepEqual(sessions.seen.ended, [], 'nothing is read at the start itself');
  await made[0].run();
  assert.deepEqual(sessions.seen.ended, [clock - 168 * 3600000]);
  assert.ok(sessions.seen.accounts instanceof Map);
  assert.ok(scans >= 1 && order.indexOf('scan') < order.indexOf('list'), order.join());
  // the page asks for no longer period than that
  assert.equal((await h.as(h.makeDevice('view'), 'GET', '/api/ended?hours=169')).status, 400);
});

test('ended, read ahead: a failure is one warning and the list still answers; a hub that stops first reads nothing', async (t) => {
  const ahead = aheadOf(t), warned = [], sessions = provider();
  const list = sessions.listEnded;
  sessions.listEnded = async () => { throw Object.assign(new Error('no'), { code: 'EBUSY' }); };
  const h = await startHub(t, { sessions, warn: (x) => warned.push(x), overrides: { endedFirstMs: AHEAD } });
  const [one] = ahead();
  await one.run();
  assert.deepEqual(warned.filter((x) => /read ahead/.test(x)), ['warning: the ended sessions were not read ahead (EBUSY)']);
  sessions.listEnded = list;
  assert.equal((await h.as(h.makeDevice('view'), 'GET', '/api/ended')).status, 200);

  const second = provider();
  await t.test('stopped', async (tt) => { await startHub(tt, { sessions: second, overrides: { endedFirstMs: AHEAD } }); });
  const stopped = ahead()[1];
  assert.equal(stopped.timer._destroyed, true, 'the stop takes the timer away');
  await stopped.run();
  assert.deepEqual(second.seen.ended, []);
});

test('story, family, doc: unknown sessions and wrong names', async (t) => {
  const sessions = provider();
  const h = await startHub(t, { sessions });
  const view = h.makeDevice('view');
  const get = (p) => h.as(view, 'GET', p);
  const error = async (p, status, code) => {
    const r = await get(p);
    assert.equal(r.status, status, p);
    assert.equal(r.json.error, code, p);
  };
  await error(`/api/sessions/${SID2}/story`, 404, 'unknown_session');
  await error('/api/family/nope/messages', 404, 'unknown_session');
  const family = await get(`/api/family/${SID2}/messages`);
  assert.deepEqual(family.json.members, [{ id: SID1, title: 'Lead', accountLabel: 'Main account' }, { id: SID2, title: 'Worker', accountLabel: 'Account 3' }]);
  assert.deepEqual(sessions.seen.family, [SID1, SID2]);
  assert.deepEqual((await get(`/api/family/${SID3}/messages`)).json.members.map((m) => m.id), [SID3]);
  await error(`/api/sessions/${SID1}/doc`, 400, 'bad_name');
  await error(`/api/sessions/${SID1}/doc?name=..%2FCLAUDE.md`, 400, 'bad_name');
  await error(`/api/sessions/${SID1}/doc?name=HANDOFF.md`, 404, 'no_doc');
  await error(`/api/sessions/${SID2}/doc?name=HANDOFF.md`, 404, 'unknown_session');
});

test('ended: the account of a session the hub never saw comes from the token count, only when it is the one', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-acc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'tokens.db');
  const tokens = createTokens({ enabled: false, file });
  assert.equal(tokens.accounts().size, 0);
  new TokenStore(file).close();
  const db = new DatabaseSync(file);
  db.exec("INSERT INTO accounts VALUES ('one','account2'), ('two','account2'), ('two','account3')");
  db.close();
  assert.deepEqual([...tokens.accounts()], [['one', 'account2']]);
});
