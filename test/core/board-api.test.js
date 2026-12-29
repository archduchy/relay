// The session detail route and taking a queued message back.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startHub, stubSessions, SID1, SID2 } from './helpers.js';
import { dataPath } from '../../src/config.js';

const PLAN = { items: [{ text: 'step', status: 'pending' }] };

test('detail: needs a sign-in, 404 for a session that is not live', async (t) => {
  const sessions = { ...stubSessions(), readDetail: async (id) => ({ plan: id === SID1 ? PLAN : null }) };
  const h = await startHub(t, { sessions });
  assert.equal((await h.request('GET', `/api/sessions/${SID1}/detail`)).status, 401);
  const view = h.makeDevice('view');
  const none = { agents: null, context: null, files: null };
  assert.deepEqual((await h.as(view, 'GET', `/api/sessions/${SID1}/detail`)).json, { plan: PLAN, ...none });
  assert.deepEqual((await h.as(view, 'GET', `/api/sessions/${SID2}/detail`)).json, { plan: null, ...none });
  const gone = await h.as(view, 'GET', '/api/sessions/nope/detail');
  assert.equal(gone.status, 404);
  assert.equal(gone.json.error, 'unknown_session');
});

test('a held prompt sets need to prompt', async (t) => {
  const h = await startHub(t);
  h.hub.prompts.countsBySession = () => new Map([[SID2, 1]]);
  const r = await h.as(h.makeDevice(), 'GET', '/api/sessions');
  const all = r.json.accounts.flatMap((a) => a.sessions);
  assert.equal(all.find((s) => s.id === SID2).need, 'prompt');
});

test('cancel: only a control device, only while queued; gone from the list, never handed to the operator', async (t) => {
  const h = await startHub(t);
  h.hub.outbox.heartbeat();
  const dev = h.makeDevice();
  const view = h.makeDevice('view');
  const secret = 'the secret words of this question';
  const { id } = (await h.as(dev, 'POST', '/api/operator/ask', { body: { text: secret } })).json;
  const cancel = (who, item) => h.as(who, 'POST', `/api/outbox/${item}/cancel`);

  assert.equal((await cancel(view, id)).status, 403);
  const ok = await cancel(dev, id);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { id, type: 'ask', targetId: null, text: secret });
  assert.deepEqual((await h.as(dev, 'GET', '/api/outbox')).json.items, []);
  assert.deepEqual((await h.as(dev, 'GET', '/api/operator/chat')).json.messages, []);
  assert.equal(h.hub.outbox.takeQueued(), null);
  const again = await cancel(dev, id);
  assert.equal(again.status, 404);
  assert.equal(again.json.error, 'unknown_item');

  const reply = (await h.as(dev, 'POST', `/api/sessions/${SID1}/reply`, { body: { text: 'yes' } })).json;
  assert.equal(h.hub.outbox.takeQueued().id, reply.id);
  const late = await cancel(dev, reply.id);
  assert.equal(late.status, 409);
  assert.equal(late.json.error, 'already_picked');
  assert.equal((await h.as(dev, 'GET', '/api/outbox')).json.items.length, 1);

  const log = fs.readFileSync(dataPath(h.config, 'audit'), 'utf8').split('\n').filter((l) => l.includes('outbox_cancelled'));
  assert.equal(log.length, 1);
  assert.match(log[0], new RegExp(id));
  assert.doesNotMatch(log[0], /secret words/);
});

test('messages: before and key are checked strictly; older and the whole message are passed on', async (t) => {
  const seen = [];
  const key = 'k0.0.0123abcd';
  const sessions = {
    ...stubSessions(),
    readMessagePage: async (id, o) => { seen.push(o.before); return o.before === 'czz.0' ? { badCursor: true } : { messages: [{ role: 'user', text: 'x', at: 1, key }], older: 'c5.1' }; },
    readMessage: async (id, k) => (k === key ? { role: 'user', text: 'whole', at: 1, key } : null),
  };
  const h = await startHub(t, { sessions });
  const view = h.makeDevice('view');
  const get = (p) => h.as(view, 'GET', `/api/sessions/${SID1}/${p}`);
  assert.equal((await h.request('GET', `/api/sessions/${SID1}/message?key=${key}`)).status, 401);
  assert.equal((await get('messages')).json.older, 'c5.1');
  assert.equal((await get('messages?before=c5.1&limit=10')).status, 200);
  assert.deepEqual(seen, [null, 'c5.1']);
  for (const bad of ['', 'c', '5.1', 'c5', 'c5.1x', 'c-5.1', '..%2Fx', 'czz.0']) {
    const r = await get(`messages?before=${bad}`);
    assert.equal(r.status, 400, bad);
    assert.equal(r.json.error, 'bad_cursor');
  }
  assert.equal((await get(`message?key=${key}`)).json.message.text, 'whole');
  assert.equal((await get('message?key=k1.0.0123abcd')).json.error, 'unknown_message');
  for (const bad of ['message', 'message?key=', 'message?key=abc', `message?key=${key}x`]) {
    const r = await get(bad);
    assert.equal(r.status, 400, bad);
    assert.equal(r.json.error, 'bad_key');
  }
});
