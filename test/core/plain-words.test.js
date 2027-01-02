// The plain words of the pages: a message on its way (public/js/out-words.js), an entry of the security log
// (public/js/audit-words.js), and the usual model of an account (public/js/row-bits.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { stepWord, sentWords, goesOut } from '../../public/js/out-words.js';
import { detailWords } from '../../public/js/audit-words.js';
import { usualModel } from '../../public/js/row-bits.js';

test('a message says what is known of it, and "Arrived" only for a reply the hub calls delivered', () => {
  assert.deepEqual(['waiting', 'queued', 'picked', 'sent', 'delivered', 'held', 'failed'].map((s) => stepWord(s)),
    ['For later', 'Waiting', 'On its way', 'Sent', 'Arrived', 'Held by Claude', 'Failed']);
  for (const type of ['ask', 'new_session']) assert.equal(stepWord('delivered', type), 'Done');
  for (const s of ['waiting', 'queued', 'picked', 'sent', 'held', 'failed']) assert.notEqual(stepWord(s), 'Arrived');
});

test('a notice promises an arrival only while messages go out', () => {
  assert.equal(sentWords({ attached: true }), 'Sent. Arrives in a moment.');
  assert.equal(sentWords({ attached: true }, '3 sessions'), 'Sent to 3 sessions. Arrives in a moment.');
  for (const op of [null, undefined, { attached: false }]) {
    assert.equal(sentWords(op), 'Waiting to be sent.');
    assert.equal(sentWords(op, '3 sessions'), 'Waiting to be sent to 3 sessions.');
  }
});

test('the pill says whether messages go out, and its tooltip why', () => {
  const on = goesOut({ attached: true }, '19 s ago'), off = goesOut({ attached: false }, '9 min ago');
  assert.deepEqual([on.on, on.first, on.rest, on.tip], [true, 'Messages go out', '', 'The operator session is running, seen 19 s ago.']);
  assert.deepEqual([off.on, off.first + off.rest], [false, "Messages wait: the operator session isn't running."]);
});

test('a log entry says names and words instead of ids and JSON', () => {
  const names = { device: (id) => ({ d1: 'Old laptop' })[id] || '', session: (id) => ({ s1: 'Build the shop' })[id] || '', time: (t) => 'time ' + t };
  const say = (d) => detailWords(d, names);
  assert.equal(say({ sessionId: 's1', fields: ['pin', 'remindAt'] }), 'session: Build the shop · changed: pin, reminder');
  assert.equal(say({ targetId: 'gone', itemId: 'i-1' }), 'a session that is not open now');
  assert.equal(say({ target: 'd1', role: 'answer' }), 'device: Old laptop · role: May answer');
  assert.equal(say({ target: 'd1', name: 'New name' }), 'name: New name');
  assert.equal(say({ when: { at: 5 } }), 'waits until: time 5');
  assert.equal(say({ when: { after: 's1' } }), 'waits for session: Build the shop');
  assert.equal(say({ reason: 'bad_code' }), 'reason: wrong code');
  assert.equal(say({ needs: ['reload', 'hub_restart'] }), 'afterwards: reload the page, restart the hub');
  // one that is not named here keeps what it says
  assert.equal(say({ newThing: { a: 1 }, reason: 'some_reason' }), 'new thing: {"a":1} · reason: some reason');
  assert.equal(say('plain'), 'plain');
  assert.equal(say(null), '');
  // names of built-in properties are data too
  assert.equal(say({ reason: 'constructor', status: 'toString' }), 'reason: constructor · toString');
});

test('the usual model of an account is the one most of its sessions run on', () => {
  const s = (model) => ({ model });
  assert.equal(usualModel([s('claude-opus-5-6'), s('claude-sonnet-5-6'), s('claude-opus-5-6')]), 'Opus');
  assert.equal(usualModel([s('claude-sonnet-5-6'), s('claude-opus-5-6')]), 'Opus');
  assert.equal(usualModel([s(null), {}]), '');
});
