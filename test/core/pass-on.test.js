// What "Send to another session…" and "Tell other sessions…" (public/js/pass-on.js) ask of the hub: a reply is taken back
// before its text goes elsewhere, one that is out stays out, and nothing goes to a session that was not named.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startHub, SID1, SID2, SID3 } from './helpers.js';

const later = () => ({ at: Date.now() + 3_600_000 });
async function setup(t) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-pass-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, 'questions');
  fs.mkdirSync(dir);
  const sessions = {
    scanSessions: async () => ({ generatedAt: Date.now(), sessions: [SID1, SID2].map((id) => ({ id, title: id, account: 'main', flag: 'working', need: null })) }),
    readMessages: async () => [],
    historySize: async () => 0,
    findDelivered: async () => false,
  };
  const h = await startHub(t, { sessions, overrides: { questions: { dir } } });
  h.hub.outbox.heartbeat();
  const reply = (dev, id, body) => h.as(dev, 'POST', `/api/sessions/${id}/reply`, { body });
  const cancel = (dev, id) => h.as(dev, 'POST', `/api/outbox/${id}/cancel`);
  const now = () => h.hub.outbox.items.map((i) => [i.targetId, i.text, i.status]);
  return { h, dir, reply, cancel, now };
}

test('a queued and a waiting reply are taken back with their whole text, and go to the other session once', async (t) => {
  const s = await setup(t), dev = s.h.makeDevice('answer'), text = 'line one\n<b>line two</b> ' + 'x'.repeat(3000), when = later();
  const queued = (await s.reply(dev, SID1, { text })).json.id, waits = (await s.reply(dev, SID1, { text: 'for later', when })).json.id;
  for (const [id, words] of [[queued, text], [waits, 'for later']]) {
    const r = await s.cancel(dev, id);
    assert.equal(r.status, 200);
    assert.equal(r.json.text, words);
    assert.equal(r.json.targetId, SID1);
  }
  assert.deepEqual(s.now(), []);
  assert.equal((await s.reply(dev, SID2, { text })).status, 202);
  assert.equal((await s.reply(dev, SID2, { text: 'for later', when })).status, 202);
  assert.deepEqual(s.now(), [[SID2, text, 'queued'], [SID2, 'for later', 'waiting']]);
  assert.equal(s.h.hub.outbox.items[1].when.at, when.at);
});

test('one that is already out is not taken back and says why; one that is gone says that', async (t) => {
  const s = await setup(t), dev = s.h.makeDevice('answer');
  const { id } = (await s.reply(dev, SID1, { text: 'too late' })).json;
  assert.equal(s.h.hub.outbox.takeQueued().id, id);
  for (const status of ['picked', 'sent', 'delivered', 'held', 'failed']) {
    s.h.hub.outbox.items[0].status = status;
    const r = await s.cancel(dev, id);
    assert.equal(r.status, 409, status);
    assert.equal(r.json.error, 'already_picked', status);
    assert.deepEqual(s.now(), [[SID1, 'too late', status]]);
  }
  const waits = (await s.reply(dev, SID1, { text: 'twice', when: later() })).json.id;
  assert.equal((await s.cancel(dev, waits)).status, 200);
  const again = await s.cancel(dev, waits);
  assert.deepEqual([again.status, again.json.error], [404, 'unknown_item']);
});

test('a device that may only look, and a locked one, take nothing back and send nothing on', async (t) => {
  const s = await setup(t), dev = s.h.makeDevice('answer'), view = s.h.makeDevice('view');
  const { id } = (await s.reply(dev, SID1, { text: 'stays' })).json, before = s.now();
  const tries = (who) => [s.cancel(who, id), s.reply(who, SID2, { text: 'no' }), s.h.as(who, 'POST', '/api/replies', { body: { ids: [SID2], text: 'no' } })];
  for (const r of await Promise.all(tries(view))) assert.equal(r.status, 403);
  assert.equal((await s.h.as(dev, 'POST', '/api/screen/lock')).status, 204);
  for (const r of await Promise.all(tries(dev))) {
    assert.equal(r.status, 423);
    assert.ok(!r.text.includes('stays'));
  }
  assert.deepEqual(s.now(), before);
});

test('an answered question goes to no session by itself; told to several, each says what became of it', async (t) => {
  const s = await setup(t), dev = s.h.makeDevice('answer');
  fs.writeFileSync(path.join(s.dir, 'questions.jsonl'), JSON.stringify({ do: 'ask', id: 'aaaaa1', at: Date.now() / 1000 - 60, session: SID1, link: SID1, project: 'my game', text: 'Which one?', choices: ['Red', 'Blue'], pictures: [] }) + '\n');
  assert.equal((await s.h.as(dev, 'POST', '/api/questions/aaaaa1/answer', { body: { choice: 2, text: '' } })).status, 200);
  const [q] = (await s.h.as(dev, 'GET', '/api/questions')).json.questions;
  assert.deepEqual([q.state, q.session, q.choices[q.answer.choice - 1]], ['answered', SID1, 'Blue']);
  assert.deepEqual(s.now(), []);
  const text = 'I answered a question from another session (my game): "Which one?"\nMy answer: Blue';
  const r = await s.h.as(dev, 'POST', '/api/replies', { body: { ids: [SID2, SID3], text } });
  assert.equal(r.status, 202);
  assert.deepEqual(r.json.results.map((x) => [x.sessionId, x.error ?? 'ok']), [[SID2, 'ok'], [SID3, 'unknown_session']]);
  assert.deepEqual(s.now(), [[SID2, text, 'queued']]);
});
