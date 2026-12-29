// The routes of search, prompt history and processes: sign-in, roles, wrong input, what reaches the log.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startHub, stubSessions, SID1, SID2 } from './helpers.js';
import { dataPath } from '../../src/config.js';

const TOKEN = 'ghp_' + 'a1B2'.repeat(8);

function madeUp(t) {
  const claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-search-api-'));
  t.after(() => fs.rmSync(claudeDir, { recursive: true, force: true }));
  const dir = path.join(claudeDir, 'projects', 'D--work');
  fs.mkdirSync(dir, { recursive: true });
  const line = (text) => JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text }] } }) + '\n';
  fs.writeFileSync(path.join(dir, `${SID1}.jsonl`), line('the secretword is here'));
  fs.writeFileSync(path.join(dir, '99999999-9999-4999-8999-999999999999.jsonl'), line('secretword elsewhere'));
  return claudeDir;
}

test('search: sign-in and CSRF, view devices may, wrong input refused, the words are never logged', async (t) => {
  const h = await startHub(t, { overrides: { search: { claudeDir: madeUp(t) } } });
  const view = h.makeDevice('view');
  const post = (body, dev = view, more) => h.as(dev, 'POST', '/api/search', { body, ...more });
  assert.equal((await h.request('POST', '/api/search', { body: { q: 'secretword', days: 1 } })).status, 401);
  assert.equal((await post({ q: 'secretword', days: 1 }, view, { headers: { 'X-CSRF-Token': 'no' } })).json.error, 'csrf');
  assert.equal((await h.as(view, 'GET', '/api/search?q=abc')).status, 405);
  for (const q of [undefined, 5, '', 'ab', '  ab  ', 'x'.repeat(101), 'ab\0c']) assert.equal((await post({ q, days: 1 })).json.error, 'bad_q', String(q));
  for (const days of [undefined, 0, 31, 1.5, '1']) assert.equal((await post({ q: 'abc', days })).json.error, 'bad_days', String(days));

  const body = { q: 'secretword', days: 1 };
  const both = await Promise.all([post(body), post(body, h.makeDevice())]);
  assert.equal(both[0].json.id, both[1].json.id);
  let r = both[0];
  for (let i = 0; i < 1000 && r.json.state === 'running'; i++) r = await post(body);
  assert.equal(r.status, 200);
  assert.equal(r.json.state, 'done');
  assert.equal(r.json.done, 2);
  assert.equal(r.json.total, 2);
  assert.deepEqual(r.json.hits.map((x) => [x.sessionId === SID1, x.live]).sort(), [[false, false], [true, true]]);
  const log = fs.existsSync(dataPath(h.config, 'audit')) ? fs.readFileSync(dataPath(h.config, 'audit'), 'utf8') : '';
  assert.ok(!log.includes('secretword'));
});

test('search: a hub on test data without a folder of its own has nothing to search', async (t) => {
  const h = await startHub(t);
  const r = await h.as(h.makeDevice(), 'POST', '/api/search', { body: { q: 'abc', days: 1 } });
  assert.equal(r.status, 503);
  assert.equal(r.json.error, 'search_unavailable');
});

test('stopping the hub during a search ends it', async (t) => {
  const h = await startHub(t, { overrides: { search: { claudeDir: madeUp(t), sliceMs: 0.001, rest: 1000 } } });
  const r = await h.as(h.makeDevice(), 'POST', '/api/search', { body: { q: 'secretword', days: 1 } });
  assert.equal(r.json.state, 'running');
  const closed = new Promise((resolve) => h.server.once('close', resolve));
  h.hub.shutdown();
  await closed;
});

test('prompt history: each way of ending in plain words, redacted, newest first, sign-in needed', async (t) => {
  const sessions = { ...stubSessions(), knownTitle: (id) => (id === 'ended-one' ? 'An ended one' : null) };
  const h = await startHub(t, { sessions });
  const view = h.makeDevice('view');
  assert.equal((await h.request('GET', '/api/prompts/history')).status, 401);
  const empty = (await h.as(view, 'GET', '/api/prompts/history')).json;
  assert.deepEqual(empty.items, []);
  assert.ok(empty.since > 0);

  const P = h.hub.prompts;
  P.setAwayOn();
  const wait = (p) => { P.wait(p.id, 60000); return p.id; };
  const perm = (sessionId, command = 'ls') => P.ask({ event: 'PermissionRequest', sessionId, toolName: 'Bash', toolInput: { command } });
  P.decide(wait(perm(SID1)), { decision: 'allow' });
  P.decide(wait(perm(SID2, `echo ${TOKEN}`)), { decision: 'deny', note: `not with ${TOKEN}` });
  const q = P.ask({ event: 'PreToolUse', sessionId: 'ended-one', toolName: 'AskUserQuestion', toolInput: { questions: [
    { question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] },
    { question: 'Why?', options: [{ label: 'a' }, { label: 'b' }] },
  ] } });
  P.decide(wait(q), { decision: 'answer', answers: [{ choice: [1] }, { other: 'because' }] });
  P.decide(wait(perm(SID1)), { decision: 'release' });
  perm(SID1);
  P.setAwayOff('device');

  const got = (await h.as(view, 'GET', '/api/prompts/history')).json.items;
  assert.deepEqual(got.map((i) => i.answer.replace(/with .*/, 'with X')), ['Released to the PC screen (Away was turned off)', 'Released to the PC screen', 'Blue; because', 'Denied: not with X', 'Allowed']);
  assert.ok(!JSON.stringify(got).includes('ghp_'));
  assert.deepEqual(Object.keys(got[0]).sort(), ['answer', 'at', 'decidedAt', 'id', 'kind', 'sessionId', 'text', 'title', 'tool']);
  assert.equal(got[2].title, 'An ended one');
  assert.equal(got[2].text, 'Which colour?\nWhy?');
  assert.equal(got[3].title, 'Feedback fixes');
  assert.equal(got[4].text, 'command: ls');
  h.hub.devices.revoke(view.id);
  assert.equal((await h.as(view, 'GET', '/api/prompts/history')).status, 401);
});

test('processes: sign-in needed, view devices may, one look for two callers, a failed look is told', async (t) => {
  let looks = 0;
  let fail = true;
  const sessions = {
    ...stubSessions(),
    readProcessTable: async () => {
      looks++;
      if (fail) throw new Error('no');
      return { ms: 1000, procs: [{ pid: 7, ppid: 1, name: 'x.exe', what: '', ticks: 0, bytes: 5, started: 1 }] };
    },
  };
  const h = await startHub(t, { sessions });
  const view = h.makeDevice('view');
  assert.equal((await h.request('GET', '/api/processes')).status, 401);
  assert.equal(looks, 0);
  const bad = await h.as(view, 'GET', '/api/processes');
  assert.equal(bad.status, 503);
  assert.equal(bad.json.error, 'processes_unavailable');
  fail = false;
  const [a, b] = await Promise.all([h.as(view, 'GET', '/api/processes'), h.as(view, 'GET', '/api/processes')]);
  assert.equal(looks, 2);
  assert.equal(a.status, 200);
  assert.deepEqual(Object.keys(a.json).sort(), ['at', 'cpu', 'families', 'memory', 'other']);
  assert.deepEqual(b.json.other, { cpu: 0, bytes: 5 });
  assert.ok(a.json.memory.total > 0);
});
