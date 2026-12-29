// Replies that wait (src/waiting.js) and one reply to several sessions. The clock is injected and checks are run by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startHub, SID1, SID2, SID3 } from './helpers.js';
import { dataPath } from '../../src/config.js';

const START = 1_800_000_000_000;
const DAY = 86_400_000;

async function setup(t, { overrides } = {}) {
  const world = {
    clock: START, trouble: null, fail: false, size: 100, found: [],
    list: [
      { id: SID1, title: 'One', account: 'main', flag: 'working', need: null },
      { id: SID2, title: 'Two', account: 'main', flag: 'idle', need: null },
    ],
  };
  const sessions = {
    scanSessions: async () => {
      world.onScan?.();
      if (world.fail) throw new Error('no scan');
      return { generatedAt: world.clock, sessions: world.list.map((s) => ({ ...s })), ...(world.trouble ? { listTrouble: world.trouble } : {}) };
    },
    readMessages: async () => [],
    historySize: async () => world.size,
    findDelivered: async (id, q) => { world.found.push({ id, since: q.since, offset: q.cursor.offset }); return false; },
  };
  const h = await startHub(t, { sessions, now: () => world.clock, overrides });
  h.hub.outbox.heartbeat(); // an operator is there, until the clock has moved on by its 10 minutes
  const dev = h.makeDevice();
  const reply = (body, id = SID1) => h.as(dev, 'POST', `/api/sessions/${id}/reply`, { body });
  const items = async () => (await h.as(dev, 'GET', '/api/outbox')).json.items;
  const check = async (times = 1) => { for (let i = 0; i < times; i++) await h.hub.waiting.check(); };
  const status = () => h.hub.outbox.items.map((i) => i.status);
  const set = (id, patch) => Object.assign(world.list.find((s) => s.id === id), patch);
  const log = () => fs.readFileSync(dataPath(h.config, 'audit'), 'utf8');
  return { h, dev, world, reply, items, check, status, set, log };
}

test('a time: is queued when due, with the history size of then', async (t) => {
  const s = await setup(t);
  const r = await s.reply({ text: 'later please', when: { at: START + 1000 } });
  assert.equal(r.status, 202);
  assert.ok(s.h.hub.waiting.running());
  const [item] = await s.items();
  assert.equal(item.status, 'waiting');
  assert.deepEqual(item.when, { at: START + 1000 });
  assert.equal(s.h.hub.outbox.takeQueued(), null);
  await s.check();
  assert.deepEqual(s.status(), ['waiting']);
  s.world.clock += 2000;
  s.world.size = 555;
  await s.check();
  assert.deepEqual(s.status(), ['queued']);
  assert.equal(s.h.hub.waiting.running(), false);
  assert.equal(s.h.hub.outbox.takeQueued().id, r.json.id);
  s.h.hub.outbox.result(r.json.id, 'sent', '');
  await s.items();
  assert.deepEqual(s.world.found, [{ id: SID1, since: START + 2000, offset: 555 }]);
  assert.match(s.log(), /"reply_waiting"/);
  assert.match(s.log(), /"reply_due"/);
});

test('when is checked strictly', async (t) => {
  const s = await setup(t);
  for (const when of [{}, { at: START }, { at: START + 7 * DAY + 1 }, { at: 'x' }, { idle: false }, { idle: true, at: START + 5 }, { after: SID1 }, [true], 5]) {
    const r = await s.reply({ text: 'x', when });
    assert.equal(r.status, 400, JSON.stringify(when));
    assert.equal(r.json.error, 'bad_when');
  }
  const gone = await s.reply({ text: 'x', when: { after: SID3 } });
  assert.equal(gone.status, 404);
  assert.equal(gone.json.error, 'unknown_after');
  assert.equal(s.h.hub.waiting.running(), false);
});

test('idle: two checks in a row; busy, needing the owner, a held prompt, a failed or old scan start over', async (t) => {
  const s = await setup(t);
  await s.reply({ text: 'x', when: { idle: true } });
  await s.check(3);
  assert.deepEqual(s.status(), ['waiting']);
  const spoil = [
    () => s.set(SID1, { flag: 'working' }),
    () => s.set(SID1, { flag: 'needs_you', need: 'question' }),
    () => s.set(SID1, { flag: 'stuck' }),
    () => { s.world.fail = true; },
    () => { s.world.trouble = { since: 1 }; },
    () => { s.h.hub.prompts.countsBySession = () => new Map([[SID1, 1]]); },
  ];
  const calm = s.h.hub.prompts.countsBySession.bind(s.h.hub.prompts);
  for (const trouble of spoil) {
    s.set(SID1, { flag: 'idle', need: null });
    await s.check();
    trouble();
    await s.check();
    s.world.fail = false;
    s.world.trouble = null;
    s.h.hub.prompts.countsBySession = calm;
    s.set(SID1, { flag: 'idle', need: null });
    await s.check();
    assert.deepEqual(s.status(), ['waiting']);
    s.set(SID1, { flag: 'working' });
    await s.check();
  }
  s.set(SID1, { flag: 'near_full' });
  await s.check(2);
  assert.deepEqual(s.status(), ['queued']);
});

test('after: when the other one is idle twice, or has ended', async (t) => {
  const s = await setup(t);
  await s.reply({ text: 'a', when: { after: SID2 } });
  s.set(SID2, { flag: 'working' });
  await s.check(2);
  assert.deepEqual(s.status(), ['waiting']);
  s.world.list = s.world.list.filter((x) => x.id !== SID2);
  s.world.trouble = { since: 1 };
  await s.check(2);
  assert.deepEqual(s.status(), ['waiting']);
  s.world.trouble = null;
  await s.check(2);
  assert.deepEqual(s.status(), ['queued']);
});

test('the target ended before it was due: failed, with the reason; a failed scan is not that', async (t) => {
  const s = await setup(t);
  await s.reply({ text: 'a', when: { at: START + DAY } });
  await s.reply({ text: 'b', when: { idle: true } });
  s.world.list = [];
  s.world.fail = true;
  await s.check(3);
  s.world.fail = false;
  await s.check();
  assert.deepEqual(s.status(), ['waiting', 'waiting']);
  await s.check();
  assert.deepEqual(s.status(), ['failed', 'failed']);
  assert.match((await s.items())[0].detail, /ended before/);
  assert.equal(s.h.hub.waiting.running(), false);
  assert.match(s.log(), /"reply_expired"/);
});

test('taken back while waiting; at most 50 wait; the timer goes with the last one and at shutdown', async (t) => {
  const s = await setup(t, { overrides: { outbox: { maxItems: 60 } } });
  const ids = [];
  for (let i = 0; i < 50; i++) ids.push((await s.reply({ text: `n${i}`, when: { idle: true } })).json.id);
  const over = await s.reply({ text: 'one more', when: { idle: true } });
  assert.equal(over.status, 503);
  assert.equal(over.json.error, 'too_many_waiting');
  for (const id of ids.slice(1)) assert.equal((await s.h.as(s.dev, 'POST', `/api/outbox/${id}/cancel`)).status, 200);
  assert.ok(s.h.hub.waiting.running());
  await s.h.as(s.dev, 'POST', `/api/outbox/${ids[0]}/cancel`);
  assert.equal(s.h.hub.waiting.running(), false);
  await s.reply({ text: 'again', when: { idle: true } });
  assert.ok(s.h.hub.waiting.running());
  s.h.hub.shutdown();
  assert.equal(s.h.hub.waiting.running(), false);
});

test('several sessions: each its own reply and audit line, no texts in the log', async (t) => {
  const s = await setup(t);
  const text = 'a very private batch text '.repeat(12);
  const post = (body, who = s.dev) => s.h.as(who, 'POST', '/api/replies', { body });
  assert.equal((await post({ ids: [SID1], text }, s.h.makeDevice('view'))).status, 403);
  s.world.clock += DAY;
  assert.equal((await post({ ids: [SID1], text })).json.error, 'no_operator');
  s.h.hub.outbox.heartbeat();
  for (const ids of [[], 'x', [SID1, SID1], Array.from({ length: 21 }, (_, i) => `s${i}`), ['../x']]) {
    const r = await post({ ids, text });
    assert.equal(r.json.error, 'bad_ids', JSON.stringify(ids));
  }
  assert.equal((await post({ ids: [SID1], text: 'x'.repeat(4001) })).json.error, 'too_long');
  const r = await post({ ids: [SID1, SID3, SID2], text });
  assert.equal(r.status, 202);
  assert.deepEqual(r.json.results.map((x) => [x.sessionId, x.error ?? 'ok']), [[SID1, 'ok'], [SID3, 'unknown_session'], [SID2, 'ok']]);
  assert.equal((await s.items()).length, 2);
  const lines = s.log().split('\n').filter((l) => l.includes('"reply_queued"'));
  assert.equal(lines.length, 2);
  assert.ok(!s.log().includes(text.trim()));
});

test('several sessions into a full outbox: the rest say so', async (t) => {
  const s = await setup(t, { overrides: { outbox: { maxItems: 1 } } });
  s.h.hub.outbox.heartbeat();
  const r = await s.h.as(s.dev, 'POST', '/api/replies', { body: { ids: [SID1, SID2], text: 'x' } });
  assert.deepEqual(r.json.results.map((x) => x.error ?? 'ok'), ['ok', 'outbox_full']);
});

test('edits: signed in, a strict key, a live session, a known file', async (t) => {
  const key = '0123456789abcdef';
  const sessions = {
    scanSessions: async () => ({ generatedAt: 1, sessions: [{ id: SID1, account: 'main', flag: 'idle' }] }),
    readMessages: async () => [],
    readEdits: async (id, k) => (k === key ? { file: 'a.js', edits: [{ at: 1, before: 'a', after: 'b' }] } : null),
  };
  const h = await startHub(t, { sessions });
  const view = h.makeDevice('view');
  const get = (id, k) => h.as(view, 'GET', `/api/sessions/${id}/edits?key=${k}`);
  assert.equal((await h.request('GET', `/api/sessions/${SID1}/edits?key=${key}`)).status, 401);
  assert.equal((await get(SID1, key)).json.file, 'a.js');
  assert.equal((await get(SID1, 'x')).json.error, 'bad_key');
  assert.equal((await get(SID2, key)).json.error, 'unknown_session');
  assert.equal((await get(SID1, 'f'.repeat(16))).json.error, 'unknown_file');
});

test('no operator there: nothing is queued; a time is given up after half an hour, idle goes on waiting', async (t) => {
  const s = await setup(t);
  await s.reply({ text: 'a', when: { at: START + 1000 } });
  await s.reply({ text: 'b', when: { idle: true } }, SID2);
  s.world.clock += 20 * 60_000;
  assert.equal(s.h.hub.outbox.attached(), false);
  await s.check(3);
  assert.deepEqual(s.status(), ['waiting', 'waiting']);
  s.world.clock += 15 * 60_000;
  await s.check();
  assert.deepEqual(s.status(), ['failed', 'waiting']);
  assert.match((await s.items())[1].detail, /No operator/);
  s.set(SID2, { flag: 'working' });
  await s.check();
  s.h.hub.outbox.heartbeat();
  await s.check();
  assert.deepEqual(s.status(), ['failed', 'waiting']); // it has gone on to something else: the condition counts anew
  s.set(SID2, { flag: 'idle' });
  await s.check(2);
  assert.deepEqual(s.status(), ['failed', 'queued']);
});

test('a lock, a revoked device and one made view only take what they wrote with them', async (t) => {
  const s = await setup(t);
  const other = s.h.makeDevice();
  const third = s.h.makeDevice();
  const write = (dev) => s.h.as(dev, 'POST', `/api/sessions/${SID1}/reply`, { body: { text: 'x', when: { idle: true } } });
  for (const dev of [s.dev, other, third]) assert.equal((await write(dev)).status, 202);
  assert.equal((await s.h.as(s.dev, 'POST', `/api/sessions/${SID1}/reply`, { body: { text: 'now' } })).status, 202);
  assert.equal((await s.h.as(s.dev, 'POST', `/api/devices/${other.id}/revoke`)).status, 204);
  assert.deepEqual(s.status(), ['waiting', 'failed', 'waiting', 'queued']);
  assert.equal((await s.h.as(s.dev, 'POST', `/api/devices/${third.id}`, { body: { role: 'view' } })).status, 200);
  assert.deepEqual(s.status(), ['waiting', 'failed', 'failed', 'queued']);
  const last = s.h.makeDevice();
  await write(last);
  assert.equal((await s.h.as(s.dev, 'POST', '/api/devices/revoke-others')).status, 200);
  assert.deepEqual(s.status(), ['waiting', 'failed', 'failed', 'queued', 'failed']);
  assert.ok(!JSON.stringify(await s.items()).includes(s.dev.id)); // whose it is stays in the hub
  assert.ok((await s.h.op('POST', '/op/lock', { body: {} })).status < 300);
  assert.deepEqual(new Set(s.status()), new Set(['failed']));
  assert.equal(s.h.hub.waiting.running(), false);
  assert.equal(s.h.hub.outbox.takeQueued(), null);
  assert.equal(s.log().split('\n').filter((l) => l.includes('"outbox_cancelled"')).length, 5);
});

test('signed out while the request was under way: nothing is queued', async (t) => {
  const s = await setup(t);
  s.world.onScan = () => s.h.hub.devices.revoke(s.dev.id);
  assert.equal((await s.reply({ text: 'x', when: { idle: true } })).status, 401);
  assert.deepEqual(s.status(), []);
});

test('the log preview is masked before it is cut', async (t) => {
  const s = await setup(t);
  const token = 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dF3gH5';
  await s.reply({ text: `${'word '.repeat(20)}${token}`, when: { idle: true } });
  assert.ok(!s.log().includes(token.slice(0, 12)));
});
