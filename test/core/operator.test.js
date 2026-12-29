import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startHub, stubSessions, SID1 } from './helpers.js';

test('/op/* is refused without the right bearer secret, with cookies, or with an Origin', async (t) => {
  const h = await startHub(t);
  const routes = [['GET', '/op/next'], ['POST', '/op/result'], ['POST', '/op/chat'], ['POST', '/op/heartbeat'], ['POST', '/op/shutdown'], ['POST', '/op/lock'], ['POST', '/op/approve']];
  for (const [m, p] of routes) {
    for (const auth of [null, 'Bearer ', 'Bearer wrong', `Basic ${h.opKey()}`, `bearer ${h.opKey()}`, `Bearer ${h.opKey()}x`]) {
      const r = await h.request(m, p, { headers: { Authorization: auth, Origin: null } });
      assert.equal(r.status, 401, `${m} ${p} ${auth}`);
    }
    const withCookie = await h.op(m, p, { headers: { Cookie: 'hub_session=x' } });
    assert.equal(withCookie.status, 403, `${p} with cookie`);
    const withOrigin = await h.op(m, p, { headers: { Origin: `http://127.0.0.1:${h.port}` } });
    assert.equal(withOrigin.status, 403, `${p} with origin`);
    const badHost = await h.op(m, p, { headers: { Host: 'evil.example' } });
    assert.equal(badHost.status, 403, `${p} bad host`);
  }
  // a device cookie with the bearer is still refused (no cookies at all)
  assert.equal(h.hub.outbox.attached(), false, 'refused calls are not heartbeats');
});

test('reply flow: no operator → 503, then queue → /op/next → /op/result', async (t) => {
  const h = await startHub(t, { overrides: { operator: { longPollMs: 300 } } });
  const d = h.makeDevice('control');
  const none = await h.as(d, 'POST', `/api/sessions/${SID1}/reply`, { body: { text: 'go ahead' } });
  assert.equal(none.status, 503);
  assert.deepEqual(none.json, { error: 'no_operator' });

  const hb = await h.op('POST', '/op/heartbeat');
  assert.equal(hb.status, 204);
  const empty = await h.op('GET', '/op/next');
  assert.equal(empty.status, 204, 'long-poll times out empty');

  const unknown = await h.as(d, 'POST', '/api/sessions/33333333-3333-4333-8333-333333333333/reply', { body: { text: 'x' } });
  assert.equal(unknown.status, 404);

  const q = await h.as(d, 'POST', `/api/sessions/${SID1}/reply`, { body: { text: 'go ahead' } });
  assert.equal(q.status, 202);
  const item = await h.op('GET', '/op/next');
  assert.equal(item.status, 200);
  assert.equal(item.json.id, q.json.id);
  assert.deepEqual(Object.keys(item.json).sort(), ['createdAt', 'id', 'target', 'text', 'type']);
  assert.equal(item.json.type, 'reply');
  assert.equal(item.json.text, 'go ahead');
  assert.deepEqual(item.json.target, { sessionId: SID1, account: 'main', cwd: 'D:\\claude\\fx', untrustedTitle: 'Bleach effects' });
  const pages = await h.as(d, 'GET', '/api/outbox');
  assert.equal(pages.json.items[0].targetId, SID1);
  assert.equal(pages.json.items[0].targetTitle, 'Bleach effects');
  assert.equal(pages.json.items[0].status, 'picked');

  assert.equal((await h.op('POST', '/op/result', { body: { id: item.json.id, status: 'bogus' } })).status, 400);
  assert.equal((await h.op('POST', '/op/result', { body: { id: 'nope', status: 'delivered' } })).status, 404);
  const res = await h.op('POST', '/op/result', { body: { id: item.json.id, status: 'delivered', detail: 'sent' } });
  assert.equal(res.status, 204);
  const box = await h.as(d, 'GET', '/api/outbox');
  assert.equal(box.json.items[0].status, 'delivered');
  assert.equal(box.json.items[0].detail, 'sent');
});

test('a reply is "sent" until it shows up in the session history, then "delivered"', async (t) => {
  let seen = false;
  const asked = [];
  const sessions = { ...stubSessions(), findDelivered: async (id, q) => { asked.push([id, q.text, typeof q.since]); return seen; } };
  const h = await startHub(t, { sessions });
  const d = h.makeDevice('control');
  await h.op('POST', '/op/heartbeat');
  const q = await h.as(d, 'POST', `/api/sessions/${SID1}/reply`, { body: { text: 'go ahead' } });
  await h.op('GET', '/op/next');
  await h.op('POST', '/op/result', { body: { id: q.json.id, status: 'delivered' } });
  const first = (await h.as(d, 'GET', '/api/outbox')).json.items[0];
  assert.equal(first.status, 'sent', 'the operator saying so is not proof');
  assert.match(first.detail, /not seen/i);
  assert.deepEqual(asked.at(-1), [SID1, 'go ahead', 'number']);

  seen = true;
  const second = (await h.as(d, 'GET', '/api/outbox')).json.items[0];
  assert.equal(second.status, 'delivered');
  assert.equal(second.detail, '');
  await h.op('POST', '/op/result', { body: { id: q.json.id, status: 'held', detail: 'late notice' } });
  assert.equal((await h.as(d, 'GET', '/api/outbox')).json.items[0].status, 'delivered', 'what the history shows wins');
});

test('a sent reply can still turn held, and a broken history reader changes nothing', async (t) => {
  const sessions = { ...stubSessions(), findDelivered: async () => { throw new Error('unreadable'); } };
  const h = await startHub(t, { sessions });
  const d = h.makeDevice('control');
  await h.op('POST', '/op/heartbeat');
  const q = await h.as(d, 'POST', `/api/sessions/${SID1}/reply`, { body: { text: 'go ahead' } });
  await h.op('GET', '/op/next');
  await h.op('POST', '/op/result', { body: { id: q.json.id, status: 'delivered' } });
  const sent = await h.as(d, 'GET', '/api/outbox');
  assert.equal(sent.status, 200);
  assert.equal(sent.json.items[0].status, 'sent');
  await h.op('POST', '/op/result', { body: { id: q.json.id, status: 'held', detail: 'holding it' } });
  assert.equal((await h.as(d, 'GET', '/api/outbox')).json.items[0].status, 'held');
  // a question has no session history to check: the operator's word is the result
  const ask = await h.as(d, 'POST', '/api/operator/ask', { body: { text: 'hi' } });
  await h.op('POST', '/op/result', { body: { id: ask.json.id, status: 'delivered' } });
  assert.equal((await h.as(d, 'GET', '/api/outbox')).json.items[0].status, 'delivered');
});

test('a held reply released at the PC turns "delivered"', async (t) => {
  let seen = false;
  const sessions = { ...stubSessions(), findDelivered: async () => seen };
  const h = await startHub(t, { sessions });
  const d = h.makeDevice('control');
  await h.op('POST', '/op/heartbeat');
  const q = await h.as(d, 'POST', `/api/sessions/${SID1}/reply`, { body: { text: 'go ahead' } });
  await h.op('GET', '/op/next');
  await h.op('POST', '/op/result', { body: { id: q.json.id, status: 'held', detail: 'holding it' } });
  assert.equal((await h.as(d, 'GET', '/api/outbox')).json.items[0].status, 'held');
  seen = true;
  const after = (await h.as(d, 'GET', '/api/outbox')).json.items[0];
  assert.equal(after.status, 'delivered');
  assert.equal(after.detail, '');
});

test('delivery checks start at the queue-time size, and polls that arrive together share one', async (t) => {
  const queries = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const sessions = {
    ...stubSessions(),
    historySize: async () => 1234,
    findDelivered: async (id, q) => { queries.push({ offset: q.cursor.offset, used: q.used }); await gate; return false; },
  };
  const h = await startHub(t, { sessions });
  const d = h.makeDevice('control');
  await h.op('POST', '/op/heartbeat');
  const q = await h.as(d, 'POST', `/api/sessions/${SID1}/reply`, { body: { text: 'go ahead' } });
  await h.op('GET', '/op/next');
  await h.op('POST', '/op/result', { body: { id: q.json.id, status: 'delivered' } });
  const polls = [h.as(d, 'GET', '/api/outbox'), h.as(d, 'GET', '/api/outbox')];
  await new Promise((r) => setTimeout(r, 200));
  release();
  const [a] = await Promise.all(polls);
  assert.equal(queries.length, 1);
  assert.equal(queries[0].offset, 1234);
  assert.ok(queries[0].used instanceof Set);
  assert.ok(!('cursor' in a.json.items[0]), 'the offset stays on the server');
});

test('long-poll wakes when an item arrives; ask and chat; new session', async (t) => {
  const h = await startHub(t, { overrides: { operator: { longPollMs: 5000 } } });
  const d = h.makeDevice('control');
  await h.op('POST', '/op/heartbeat');
  const waiting = h.op('GET', '/op/next');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(h.hub.outbox.attached(), true);
  const ask = await h.as(d, 'POST', '/api/operator/ask', { body: { text: 'what is stuck?' } });
  assert.equal(ask.status, 202);
  const got = await waiting;
  assert.equal(got.status, 200);
  assert.equal(got.json.type, 'ask');

  assert.equal((await h.op('POST', '/op/chat', { body: { text: 'nothing is stuck' } })).status, 204);
  const chat = await h.as(d, 'GET', '/api/operator/chat');
  assert.deepEqual(chat.json.messages.map((m) => [m.from, m.text]), [['owner', 'what is stuck?'], ['operator', 'nothing is stuck']]);
  assert.deepEqual(Object.keys(got.json).sort(), ['createdAt', 'id', 'text', 'type']);

  const secret = 'sk-ant-api03-' + 'Ab1'.repeat(20);
  assert.equal((await h.op('POST', '/op/chat', { body: { text: `key ${secret}` } })).status, 204);
  const chat2 = await h.as(d, 'GET', '/api/operator/chat');
  assert.ok(!JSON.stringify(chat2.json).includes(secret), 'operator chat text is redacted');

  const bad = await h.as(d, 'POST', '/api/sessions/new', { body: { cwd: 'relative\\dir', prompt: 'x' } });
  assert.equal(bad.status, 400);
  const ns = await h.as(d, 'POST', '/api/sessions/new', { body: { cwd: 'D:\\claude\\x', model: 'sonnet', prompt: 'start it' } });
  assert.equal(ns.status, 202);
  const item = await h.op('GET', '/op/next');
  assert.deepEqual(Object.keys(item.json).sort(), ['createdAt', 'cwd', 'id', 'model', 'text', 'type']);
  assert.equal(item.json.type, 'new_session');
  assert.equal(item.json.cwd, 'D:\\claude\\x');
  assert.equal(item.json.model, 'sonnet');
  assert.equal(item.json.text, 'start it');
});

test('/op/shutdown closes the server', async (t) => {
  const h = await startHub(t);
  const closed = new Promise((r) => h.server.once('close', r));
  const r = await h.op('POST', '/op/shutdown');
  assert.equal(r.status, 202);
  await closed;
  assert.equal(h.server.listening, false);
});

test('outbox keeps at most 200 items and 200 chat lines', async (t) => {
  const h = await startHub(t);
  const ob = h.hub.outbox;
  for (let i = 0; i < 250; i++) ob.addChat('owner', `m${i}`);
  assert.equal(ob.listChat().length, 200);
  for (let i = 0; i < 200; i++) ob.add({ type: 'ask', text: `t${i}` });
  assert.equal(ob.add({ type: 'ask', text: 'over' }), null, 'full of unfinished items');
  ob.result(ob.items[0].id, 'delivered', '');
  assert.ok(ob.add({ type: 'ask', text: 'fits now' }));
  assert.equal(ob.listItems().length, 200);
});

test('items picked over 30 minutes ago turn failed, freeing room', async (t) => {
  const h = await startHub(t);
  let now = 1_000_000;
  const { Outbox } = await import('../../src/outbox.js');
  const ob = new Outbox({ maxItems: 3 }, { now: () => now });
  for (let i = 0; i < 3; i++) ob.add({ type: 'ask', text: `t${i}` });
  ob.next(1000).promise; // picks t0
  assert.equal(ob.add({ type: 'ask', text: 'full' }), null);
  now += 31 * 60000;
  const added = ob.add({ type: 'ask', text: 'after expiry' });
  assert.ok(added, 'the expired picked item was dropped');
  assert.ok(!ob.listItems().some((i) => i.text === 't0'));
  const ob2 = new Outbox({}, { now: () => now });
  const it = ob2.add({ type: 'ask', text: 'x' });
  ob2.next(1000);
  now += 31 * 60000;
  const listed = ob2.listItems().find((i) => i.id === it.id);
  assert.equal(listed.status, 'failed');
  assert.match(listed.detail, /^The operator took this but never reported back\./);
  ob.close(); ob2.close();
  assert.ok(h);
});

test('/op/result detail is redacted', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('control');
  await h.op('POST', '/op/heartbeat');
  const q = await h.as(d, 'POST', '/api/operator/ask', { body: { text: 'hi' } });
  const secret = 'ghp_' + 'Ab1'.repeat(14);
  assert.equal((await h.op('POST', '/op/result', { body: { id: q.json.id, status: 'failed', detail: `token ${secret}` } })).status, 204);
  const box = await h.as(d, 'GET', '/api/outbox');
  assert.ok(!box.json.items[0].detail.includes(secret));
});
