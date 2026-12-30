// The hub never prompts Claude for usage. These fail if any path queues a usage request to a session or the operator.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startHub, stubSessions } from './helpers.js';
import { ITEM_TYPES } from '../../src/outbox.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ACCOUNTS = ['main', 'account2', 'account3', 'account4', 'account5'];
const session = (id, account, flag) => ({ id, title: account, account, accountLabel: account, cwd: 'D:\\a', flag, contextTokens: 1000, contextLimit: 240000, permissionMode: 'auto', parentId: null });

test('Refresh of every account, with the operator attached and idle sessions open: nothing is queued, sent or handed out', async (t) => {
  const base = stubSessions();
  const sessions = { ...base, scanSessions: async () => {
    const snap = await base.scanSessions();
    ACCOUNTS.forEach((a, i) => snap.sessions.push(session(`aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa${10 + i}`, a, i % 2 ? 'working' : 'idle')));
    return snap;
  } };
  let ms = Date.parse('2026-12-20T12:00:00Z');
  const h = await startHub(t, { sessions, now: () => ms, overrides: { operator: { longPollMs: 100 } } });
  const ctl = h.makeDevice('control');
  await h.op('POST', '/op/heartbeat');
  const added = [];
  const add = h.server.hub.outbox.add.bind(h.server.hub.outbox);
  h.server.hub.outbox.add = (f) => { added.push(f); return add(f); };
  for (let round = 0; round < 3; round++) {
    const rs = await Promise.all(ACCOUNTS.map((account) => h.as(ctl, 'POST', '/api/usage/refresh', { body: { account } })));
    assert.deepEqual(rs.map((r) => r.status), [200, 200, 200, 200, 200]);
    await h.as(ctl, 'GET', '/api/usage');
    ms += 120000; // the old Refresh asked a busy session after 90 s
    await h.op('POST', '/op/heartbeat');
  }
  assert.deepEqual(added, [], 'no outbox item of any type');
  assert.deepEqual((await h.as(ctl, 'GET', '/api/outbox')).json.items, []);
  assert.equal((await h.op('GET', '/op/next')).status, 204, 'nothing for the operator to pick up');
  assert.deepEqual((await h.as(ctl, 'GET', '/api/operator/chat')).json.messages, []);
});

test('the outbox has no usage item and the operator has no usage route', async (t) => {
  assert.equal(ITEM_TYPES.has('usage'), false);
  const h = await startHub(t);
  assert.equal((await h.op('POST', '/op/usage', { body: { account: 'account3', windows: [{ label: '5-hour', percentUsed: 1, resetsAt: null }] } })).status, 404);
});

test('no file the hub or the operator runs on names the usage tool or an ask', () => {
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (/\.(js|html|py|md)$/.test(e.name)) files.push(f); } };
  for (const d of ['src', 'public', 'desktop']) walk(path.join(ROOT, d));
  files.push(path.join(ROOT, 'docs', 'operator-brief.md'));
  assert.ok(files.length > 20);
  for (const f of files) {
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /get_usage|op\/usage|type: 'usage'|hub-usage-|usageWaits|usage_ask/, path.relative(ROOT, f));
  }
});
