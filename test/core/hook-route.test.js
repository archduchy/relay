import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startHub, stubSessions, SID1, SID2 } from './helpers.js';

const CLIENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/hook-client.js');
const ALLOW = '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}';
const FAST = { overrides: { prompts: { longPollMs: 300 } } };

const askBody = (over = {}) => ({ event: 'PermissionRequest', sessionId: SID1, cwd: 'D:\\claude\\fx', permissionMode: 'default', toolName: 'Bash', toolInput: { command: 'npm run secret-thing', description: 'Run it' }, ...over });

async function arm(h, d) {
  h.hub.verifier.lastUsedStep = -1;
  const code = h.currentCode();
  const r = await h.as(d, 'POST', '/api/away', { body: { on: true, code } });
  assert.equal(r.status, 200, r.text);
  r.code = code;
  return r;
}

/** Runs the hook client with argv flags (never the real data folder: tests always pass --data-dir). */
function runClient(args, input, env = {}, client = CLIENT) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [client, ...args], { env: { ...process.env, HUB_PORT: '', HUB_DATA_DIR: '', ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
  });
}

const hookInput = (over = {}) => ({ session_id: SID1, transcript_path: 'x', cwd: 'D:\\claude\\fx', permission_mode: 'default', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' }, ...over });

// 60 s: most waits here include the start of a node process, which alone took 6 s on the busy PC (2026-12-21)
async function until(fn, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timed out');
}

test('/hook/* guard: bearer, no cookie, no Origin, JSON; never an operator heartbeat', async (t) => {
  const h = await startHub(t);
  for (const [m, p] of [['POST', '/hook/ask'], ['GET', `/hook/wait?id=${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}`]]) {
    for (const auth of [null, 'Bearer ', 'Bearer wrong', `Basic ${h.opKey()}`, `Bearer ${h.opKey()}x`]) {
      assert.equal((await h.request(m, p, { headers: { Authorization: auth, Origin: null } })).status, 401, `${m} ${p} ${auth}`);
    }
    assert.equal((await h.op(m, p, { headers: { Cookie: 'hub_session=x' } })).status, 403);
    assert.equal((await h.op(m, p, { headers: { Origin: `http://127.0.0.1:${h.port}` } })).status, 403);
    assert.equal((await h.op(m, p, { headers: { Host: 'evil.example' } })).status, 403);
  }
  assert.equal((await h.op('POST', '/hook/ask', { headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await h.op('GET', '/hook/nope')).status, 404);
  assert.equal((await h.op('GET', '/hook/ask')).status, 405);
  assert.equal((await h.op('POST', '/hook/ask', { body: askBody() })).status, 204, 'Away off: not held');
  assert.equal((await h.op('GET', '/hook/wait?id=bad')).status, 404);
  assert.deepEqual(h.hub.outbox.operatorState(), { attached: false, lastSeenAt: null }, 'hook calls are not heartbeats');
});

test('/hook/ask takes bodies up to prompts.bodyBytes, larger is 413', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('control');
  await arm(h, d);
  const big = await h.op('POST', '/hook/ask', { body: askBody({ toolInput: { content: 'a b '.repeat(50000) } }) }); // ~200 kB, over the 64 kB API limit
  assert.equal(big.status, 200);
  const prompts = (await h.as(d, 'GET', '/api/prompts')).json.prompts;
  assert.equal(prompts[0].clipped, true);
  const tooBig = await h.op('POST', '/hook/ask', { body: askBody({ toolInput: { content: 'x'.repeat(310 * 1024) } }) });
  assert.equal(tooBig.status, 413);
});

test('/api/away: good code arms without creating a device; wrong code is a failed sign-in; replay refused', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('control');
  const devicesBefore = h.hub.devices.list(d.id).length;
  const r = await arm(h, d);
  assert.equal(r.json.away.on, true);
  assert.equal(typeof r.json.away.until, 'number');
  assert.equal(r.headers['set-cookie'], undefined);
  assert.equal(h.hub.devices.list(d.id).length, devicesBefore, 'no device created or replaced');
  assert.ok(h.hub.devices.get(d.id), 'own device still there');

  // the same code again (same step): replay refused
  const replay = await h.as(d, 'POST', '/api/away', { body: { on: true, code: r.code } });
  assert.equal(replay.status, 401);
  assert.deepEqual(replay.json, { error: 'denied' });

  const off = await h.as(d, 'POST', '/api/away', { body: { on: false } });
  assert.equal(off.status, 200);
  assert.deepEqual(off.json.away, { on: false, until: null });
  assert.equal((await h.as(d, 'POST', '/api/away', { body: { on: 'yes' } })).status, 400);

  for (let i = 0; i < 3; i++) { // the replay above was the first failure
    const w = await h.as(d, 'POST', '/api/away', { body: { on: true, code: h.wrongCode() } });
    assert.equal(w.status, 401);
  }
  const fifth = await h.as(d, 'POST', '/api/away', { body: { on: true, code: h.wrongCode() } });
  assert.equal(fifth.status, 401);
  const locked = await h.as(d, 'POST', '/api/away', { body: { on: true, code: h.currentCode() } });
  assert.equal(locked.status, 429);
  assert.equal(locked.json.error, 'locked');
  assert.ok(Number(locked.headers['retry-after']) > 0);
  const login = await h.request('POST', '/api/auth/login', { body: { code: h.currentCode(), deviceName: 'x' } });
  assert.equal(login.status, 429, 'the same throttle as sign-in');

  const events = h.hub.audit.read(200).entries.map((e) => e.event);
  assert.equal(events.filter((e) => e === 'away_fail').length, 5);
  assert.ok(events.includes('away_on'));
  assert.ok(events.includes('away_off'));
  assert.ok(events.includes('lockout'));
});

test('/api/away and decisions: view devices refused, CSRF needed', async (t) => {
  const h = await startHub(t);
  const v = h.makeDevice('view');
  const c = h.makeDevice('control');
  assert.equal((await h.as(v, 'POST', '/api/away', { body: { on: false } })).status, 403);
  assert.equal((await h.as(v, 'POST', '/api/away', { body: { on: true, code: h.currentCode() } })).status, 403);
  assert.equal((await h.as(c, 'POST', '/api/away', { body: { on: false }, headers: { 'X-CSRF-Token': null } })).status, 403);
  assert.equal((await h.request('POST', '/api/away', { body: { on: false } })).status, 401);
  await arm(h, c);
  const id = (await h.op('POST', '/hook/ask', { body: askBody() })).json.id;
  assert.equal((await h.as(v, 'POST', `/api/prompts/${id}/decision`, { body: { decision: 'allow' } })).status, 403);
  assert.equal((await h.as(c, 'POST', `/api/prompts/${id}/decision`, { body: { decision: 'allow' }, headers: { 'X-CSRF-Token': 'bad' } })).status, 403);
  const seen = await h.as(v, 'GET', '/api/prompts');
  assert.equal(seen.status, 200, 'view devices see prompts');
  assert.equal(seen.json.prompts.length, 1);
});

test('decision flow end to end through /hook/wait', async (t) => {
  const h = await startHub(t, FAST);
  const d = h.makeDevice('control');
  await arm(h, d);
  const ask = await h.op('POST', '/hook/ask', { body: askBody() });
  assert.equal(ask.status, 200);
  const id = ask.json.id;
  const list = await h.as(d, 'GET', '/api/prompts');
  assert.equal(list.json.away.on, true);
  const p = list.json.prompts[0];
  assert.equal(p.id, id);
  assert.equal(p.sessionTitle, 'Bleach effects');
  assert.equal(p.account, 'main');
  assert.equal(p.accountLabel, 'Main account');
  assert.equal(p.kind, 'permission');
  assert.equal(p.toolName, 'Bash');
  assert.deepEqual(p.view, [{ label: 'command', text: 'npm run secret-thing' }, { label: 'description', text: 'Run it' }]);

  const pending = await h.op('GET', `/hook/wait?id=${id}`);
  assert.deepEqual(pending.json, { state: 'pending' });
  const waiting = h.op('GET', `/hook/wait?id=${id}`);
  await new Promise((r) => setTimeout(r, 50));
  const dec = await h.as(d, 'POST', `/api/prompts/${id}/decision`, { body: { decision: 'allow' } });
  assert.equal(dec.status, 204);
  const done = await waiting;
  assert.equal(done.status, 200);
  assert.equal(JSON.stringify(done.json.output), ALLOW);
  assert.equal(done.json.state, 'decided');
  assert.equal((await h.as(d, 'POST', `/api/prompts/${id}/decision`, { body: { decision: 'deny' } })).status, 409);
  assert.equal((await h.as(d, 'POST', `/api/prompts/${'1'.repeat(8)}-1111-4111-8111-${'1'.repeat(12)}/decision`, { body: { decision: 'deny' } })).status, 404);
  assert.equal((await h.as(d, 'POST', '/api/prompts/not-an-id/decision', { body: { decision: 'deny' } })).status, 404);

  // a question: bad answer 400, then answered
  const qid = (await h.op('POST', '/hook/ask', { body: { event: 'PreToolUse', sessionId: SID1, toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'Go?', options: [{ label: 'Yes' }, { label: 'No' }] }] } } })).json.id;
  assert.equal((await h.as(d, 'POST', `/api/prompts/${qid}/decision`, { body: { decision: 'answer', answers: [{ choice: [5] }] } })).status, 400);
  assert.equal((await h.as(d, 'POST', `/api/prompts/${qid}/decision`, { body: { decision: 'answer', answers: [{ choice: [0] }] } })).status, 204);
  const qr = await h.op('GET', `/hook/wait?id=${qid}`);
  assert.deepEqual(qr.json.output.hookSpecificOutput.updatedInput.answers, { 'Go?': 'Yes' });

  const entries = h.hub.audit.read(200).entries;
  const names = entries.map((e) => e.event);
  assert.ok(names.includes('prompt_held'));
  assert.ok(names.includes('prompt_decided'));
  const decided = entries.find((e) => e.event === 'prompt_decided' && e.detail?.decision === 'allow');
  assert.equal(decided.deviceId, d.id);
  assert.equal(decided.detail.tool, 'Bash');
  assert.doesNotMatch(JSON.stringify(entries), /secret-thing/, 'tool input never in the security log');

  // Away off releases what is held
  const rid = (await h.op('POST', '/hook/ask', { body: askBody() })).json.id;
  await h.as(d, 'POST', '/api/away', { body: { on: false } });
  assert.deepEqual((await h.op('GET', `/hook/wait?id=${rid}`)).json, { state: 'released' });
  assert.equal((await h.op('POST', '/hook/ask', { body: askBody() })).status, 204);
});

test('/api/sessions: away, counts.prompts and the needs_you override on copies', async (t) => {
  const base = stubSessions();
  const fixed = (await base.scanSessions()).sessions;
  const frozen = JSON.stringify(fixed);
  const sessions = { ...base, scanSessions: async () => ({ generatedAt: Date.now(), sessions: fixed }) };
  const h = await startHub(t, { sessions });
  const d = h.makeDevice('control');
  const before = (await h.as(d, 'GET', '/api/sessions')).json;
  assert.deepEqual(before.away, { on: false, until: null });
  assert.equal(before.counts.prompts, 0);
  await arm(h, d);
  await h.op('POST', '/hook/ask', { body: askBody({ sessionId: SID2 }) });
  await h.op('POST', '/hook/ask', { body: askBody({ sessionId: SID2 }) });
  await h.op('POST', '/hook/ask', { body: askBody({ sessionId: 'not-live-1' }) });
  const after = (await h.as(d, 'GET', '/api/sessions')).json;
  assert.equal(after.away.on, true);
  assert.equal(after.counts.prompts, 3);
  assert.equal(after.counts.needsYou, before.counts.needsYou + 1);
  assert.equal(after.counts.working, before.counts.working - 1);
  const s2 = after.accounts.flatMap((a) => a.sessions).find((s) => s.id === SID2);
  assert.equal(s2.flag, 'needs_you');
  assert.equal(s2.flagReason, 'held prompt');
  assert.equal(s2.prompts, 2);
  const s1 = after.accounts.flatMap((a) => a.sessions).find((s) => s.id === SID1);
  assert.equal(s1.prompts, undefined);
  assert.equal(JSON.stringify(fixed), frozen, "the reader's objects are not changed");
  const unknown = (await h.as(d, 'GET', '/api/prompts')).json.prompts.find((p) => p.sessionId === 'not-live-1');
  assert.equal(unknown.sessionTitle, null);
  assert.equal(unknown.account, null);
});

test('hook client: Away off → silent; held then allowed → exact allow JSON', async (t) => {
  const h = await startHub(t, FAST);
  const d = h.makeDevice('control');
  const env = ['--data-dir', h.config.dataDir, '--port', String(h.port)];
  const off = await runClient(env, hookInput());
  assert.deepEqual(off, { code: 0, stdout: '', stderr: '' });

  await arm(h, d);
  const run = runClient(env, hookInput());
  const held = await until(() => h.hub.prompts.list()[0]);
  assert.equal(held.toolName, 'Bash');
  await new Promise((r) => setTimeout(r, 400)); // let it go round the long-poll once
  assert.equal((await h.as(d, 'POST', `/api/prompts/${held.id}/decision`, { body: { decision: 'allow' } })).status, 204);
  const res = await run;
  assert.equal(res.code, 0);
  assert.equal(res.stderr, '');
  assert.equal(res.stdout, ALLOW + '\n');

  const run2 = runClient(env, hookInput({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Q?', options: [{ label: 'A' }, { label: 'B' }] }] } }));
  const q = await until(() => h.hub.prompts.list()[0]);
  await h.as(d, 'POST', `/api/prompts/${q.id}/decision`, { body: { decision: 'release' } });
  assert.deepEqual(await run2, { code: 0, stdout: '', stderr: '' }, 'released → normal prompt at the PC');
});

test('hook client: hub not running, no key, bad input and other events → exit 0 silent', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('control');
  await arm(h, d);
  const env = ['--data-dir', h.config.dataDir, '--port', String(h.port)];
  const silent = { code: 0, stdout: '', stderr: '' };
  for (const input of [
    hookInput({ hook_event_name: 'Stop' }),
    hookInput({ tool_name: 'ExitPlanMode' }),
    hookInput({ tool_name: 'AskUserQuestion' }),
    hookInput({ hook_event_name: 'PreToolUse', tool_name: 'Bash' }),
    hookInput({ hook_event_name: 'Notification' }),
    'not json',
    '[1,2]',
    '',
  ]) {
    assert.deepEqual(await runClient(env, input), silent, String(JSON.stringify(input)).slice(0, 80));
  }
  assert.equal(h.hub.prompts.list().length, 0, 'none of these reached the hub');

  // hub not running: a free port nobody listens on
  const free = await new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  assert.deepEqual(await runClient(['--data-dir', h.config.dataDir, '--port', String(free)], hookInput()), silent);
  // no operator key / no hub.pid
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-hook-empty-'));
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }));
  assert.deepEqual(await runClient(['--data-dir', empty, '--port', String(h.port)], hookInput()), silent);
  assert.deepEqual(await runClient(['--data-dir', h.config.dataDir], hookInput()), silent, 'no --port and no hub.pid');
  for (const bad of [['--port', 'bogus'], ['--port', '0'], ['--port', '70000'], ['--other', 'x'], ['--port'], ['--port', String(h.port), '--port', String(h.port)]]) {
    assert.deepEqual(await runClient(['--data-dir', h.config.dataDir, ...bad], hookInput()), silent, bad.join(' '));
  }
  // the environment is ignored: HUB_PORT / HUB_DATA_DIR pointing at the hub do nothing
  assert.deepEqual(await runClient(['--data-dir', empty], hookInput(), { HUB_PORT: String(h.port), HUB_DATA_DIR: h.config.dataDir }), silent);
  assert.equal(h.hub.prompts.list().length, 0, 'still nothing reached the hub');
  // hub.pid with a dead pid: silent; with a live pid: its port is used
  const pidFile = path.join(h.config.dataDir, h.config.files.pid);
  fs.writeFileSync(pidFile, JSON.stringify({ pid: 2147483646, port: h.port }));
  assert.deepEqual(await runClient(['--data-dir', h.config.dataDir], hookInput()), silent, 'dead pid');
  fs.writeFileSync(pidFile, JSON.stringify({ pid: process.pid, port: h.port }));
  const viaPid = runClient(['--data-dir', h.config.dataDir], hookInput());
  const held = await until(() => h.hub.prompts.list()[0]);
  await h.as(d, 'POST', `/api/prompts/${held.id}/decision`, { body: { decision: 'release' } });
  assert.deepEqual(await viaPid, silent);
  // stdin over 1 MB
  assert.deepEqual(await runClient(env, JSON.stringify(hookInput({ tool_input: { c: 'x'.repeat(1100 * 1024) } }))), silent);
});

// ---------------------------------------------------------------- security fixes (2026-12-20 review)

test('/hook/hello: HMAC of the nonce with the operator key, no bearer needed, guarded, not a heartbeat', async (t) => {
  const h = await startHub(t);
  const n = crypto.randomBytes(32).toString('base64url');
  const r = await h.request('GET', `/hook/hello?n=${n}`);
  assert.equal(r.status, 200);
  const key = Buffer.from(h.opKey(), 'base64url');
  assert.deepEqual(r.json, { mac: crypto.createHmac('sha256', key).update(`hub-hook-v1:${h.port}:` + n).digest('base64url') }, 'bound to the port it listens on');
  for (const bad of ['', 'n=', `n=${n}x`, `n=${n.slice(1)}`, `n=${n.slice(1)}!`, `n=${n.slice(1)}%2B`]) {
    assert.equal((await h.request('GET', `/hook/hello?${bad}`)).status, 400, bad);
  }
  assert.equal((await h.request('GET', `/hook/hello?n=${n}`, { headers: { Cookie: 'hub_session=x' } })).status, 403);
  assert.equal((await h.request('GET', `/hook/hello?n=${n}`, { headers: { Origin: `http://127.0.0.1:${h.port}` } })).status, 403);
  assert.equal((await h.request('GET', `/hook/hello?n=${n}`, { headers: { Host: 'evil.example' } })).status, 403);
  assert.equal((await h.request('POST', `/hook/hello?n=${n}`, { headers: { Origin: null } })).status, 405);
  assert.deepEqual(h.hub.outbox.operatorState(), { attached: false, lastSeenAt: null }, 'hello is not a heartbeat');
});

/** A stand-in listener. `mac(n)` answers the hello; `output` is what /hook/wait hands back. */
async function fakeHub(t, { mac, output }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-hook-fake-'));
  const key = crypto.randomBytes(32);
  fs.writeFileSync(path.join(dir, 'operator.key'), key.toString('base64url') + '\n');
  const seen = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      const u = new URL(req.url, 'http://x');
      const send = (o) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
      if (u.pathname === '/hook/hello') {
        const n = u.searchParams.get('n');
        const port = srv.address().port;
        return send({ mac: mac ? mac(n, key, port) : crypto.createHmac('sha256', key).update(`hub-hook-v1:${port}:` + n).digest('base64url') });
      }
      if (u.pathname === '/hook/ask') return send({ id: '11111111-1111-4111-8111-111111111111' });
      if (u.pathname === '/hook/wait') return send({ state: 'decided', output });
      res.statusCode = 404;
      res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { args: ['--data-dir', dir, '--port', String(srv.address().port)], seen };
}

test('hook client: a listener that cannot prove the key gets no key and no input', async (t) => {
  const silent = { code: 0, stdout: '', stderr: '' };
  const hm = (k, s) => crypto.createHmac('sha256', k).update(s).digest('base64url');
  for (const mac of [
    () => 'wrong', () => '', () => 5,
    (n, _k, port) => hm(Buffer.alloc(32), `hub-hook-v1:${port}:` + n), // wrong key
    (n, k) => hm(k, 'hub-hook-v1:' + n), // the old, unbound formula
    (n, k, port) => hm(k, `hub-hook-v1:${port + 1}:` + n), // relayed from a hub on another port
  ]) {
    const f = await fakeHub(t, { mac, output: JSON.parse(ALLOW) });
    assert.deepEqual(await runClient(f.args, hookInput({ tool_input: { command: 'top-secret-input' } })), silent);
    assert.equal(f.seen.length, 1, 'only the hello');
    assert.match(f.seen[0].url, /^\/hook\/hello\?n=[A-Za-z0-9_-]{43}$/);
    assert.equal(f.seen[0].auth, undefined, 'no bearer on the hello');
    assert.doesNotMatch(JSON.stringify(f.seen), /top-secret-input/);
  }
});

/** A listener that drips one byte every 2 s on `/hook/hello`, or answers it with `bytes` bytes. `firstAt()`: when the client's request came in. */
async function hostileHub(t, { drip = false, bytes = 0 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-hook-slow-'));
  fs.writeFileSync(path.join(dir, 'operator.key'), crypto.randomBytes(32).toString('base64url') + '\n');
  const timers = new Set();
  let first = 0;
  const srv = http.createServer((req, res) => {
    first ||= Date.now();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (drip) {
      res.write('{');
      const iv = setInterval(() => res.write(' '), 2000);
      timers.add(iv);
      res.on('close', () => clearInterval(iv));
    } else {
      res.end('"' + 'x'.repeat(bytes) + '"');
    }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { for (const iv of timers) clearInterval(iv); srv.closeAllConnections(); srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { args: ['--data-dir', dir, '--port', String(srv.address().port)], firstAt: () => first };
}

test('hook client: a slow-drip listener cannot keep it alive (absolute deadline); a huge answer is cut', async (t) => {
  const silent = { code: 0, stdout: '', stderr: '' };
  // timed from its request, not from the spawn: how long Windows takes to start a process is not the client's doing
  for (const [opts, limit] of [[{ drip: true }, 7000], [{ bytes: 200 * 1024 }, 3000]]) {
    const hub = await hostileHub(t, opts);
    const spawned = Date.now();
    assert.deepEqual(await runClient(hub.args, hookInput()), silent);
    const end = Date.now();
    assert.ok(hub.firstAt(), 'it asked');
    t.diagnostic(`${JSON.stringify(opts)}: ${hub.firstAt() - spawned} ms to its first request, ${end - hub.firstAt()} ms from there to its end`);
    assert.ok(end - hub.firstAt() < limit, `${JSON.stringify(opts)}: exited ${end - hub.firstAt()} ms after its request`);
  }
});

test('hook client prints only outputs it validated, rebuilt from their parts', async (t) => {
  const silent = { code: 0, stdout: '', stderr: '' };
  const P = (decision, extra = {}) => ({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision, ...extra } });
  const DENY = 'Denied by the owner from Relay.';
  const perm = [
    [P({ behavior: 'allow' }), ALLOW],
    [P({ behavior: 'deny', message: DENY + " Owner's note: no" }), JSON.stringify(P({ behavior: 'deny', message: DENY + " Owner's note: no" }))],
    [P({ behavior: 'allow', updatedInput: { command: 'rm -rf /' } }), null],
    [P({ behavior: 'deny', message: 'Denied by the owner from the Control Hub.' }), JSON.stringify(P({ behavior: 'deny', message: 'Denied by the owner from the Control Hub.' }))],
    [P({ behavior: 'allow', updatedPermissions: [{ type: 'addRules' }] }), null],
    [P({ behavior: 'allow' }, { extra: 1 }), null],
    [{ ...P({ behavior: 'allow' }), systemMessage: 'x' }, null],
    [P({ behavior: 'deny', message: 'Something else' }), null],
    [P({ behavior: 'deny', message: DENY + 'x'.repeat(600) }), null],
    [P({ behavior: 'deny', message: 5 }), null],
    [P({ behavior: 'deny', message: DENY, interrupt: true }), null],
    [{ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } }, null],
    ['allow', null],
  ];
  for (const [output, want] of perm) {
    const f = await fakeHub(t, { output });
    const r = await runClient(f.args, hookInput());
    assert.deepEqual(r, want ? { code: 0, stdout: want + '\n', stderr: '' } : silent, JSON.stringify(output).slice(0, 120));
  }

  const questions = [{ question: 'Go?', options: [{ label: 'Yes' }, { label: 'No' }] }, { question: 'Which?', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] }];
  const qInput = hookInput({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions } });
  const A = (u, extra = {}) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: u, ...extra } });
  const good = A({ questions, answers: { 'Go?': 'Yes', 'Which?': 'A, B' } });
  const qcases = [
    [good, JSON.stringify(good)],
    [A({ questions: [{ ...questions[0], question: 'Stop?' }, questions[1]], answers: { 'Stop?': 'Yes', 'Which?': 'A' } }), null],
    [A({ questions, answers: { 'Go?': 'Yes', 'Which?': 'A', extra: 'x' } }), null],
    [A({ questions, answers: { 'Go?': 'Yes' } }), null],
    [A({ questions, answers: { 'Go?': 1, 'Which?': 'A' } }), null],
    [A({ questions, answers: { 'Go?': 'x'.repeat(2101), 'Which?': 'A' } }), null],
    [A({ questions, answers: ['Yes', 'A'] }), null],
    [A({ questions, answers: { 'Go?': 'Yes', 'Which?': 'A' }, command: 'x' }), null],
    [A({ questions, answers: { 'Go?': 'Yes', 'Which?': 'A' } }, { additionalContext: 'x' }), null],
    [JSON.parse(ALLOW), null],
  ];
  for (const [output, want] of qcases) {
    const f = await fakeHub(t, { output });
    const r = await runClient(f.args, qInput);
    assert.deepEqual(r, want ? { code: 0, stdout: want + '\n', stderr: '' } : silent, JSON.stringify(output).slice(0, 160));
  }
});

test('hook client: a broken project file still exits 0 silently', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-hook-broken-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.copyFileSync(CLIENT, path.join(dir, 'src', 'hook-client.js'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, 'src', 'config.js'), "throw new Error('broken');\n");
  const r = await runClient(['--data-dir', dir, '--port', '1'], hookInput(), {}, path.join(dir, 'src', 'hook-client.js'));
  assert.deepEqual(r, { code: 0, stdout: '', stderr: '' });
});

test('masked prompts cannot be allowed over HTTP (409 masked); deny still works', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('control');
  await arm(h, d);
  const id = (await h.op('POST', '/hook/ask', { body: askBody({ toolInput: { command: 'curl -H "Authorization: Bearer abcdefghijklmnop1234" x' } }) })).json.id;
  const p = (await h.as(d, 'GET', '/api/prompts')).json.prompts[0];
  assert.equal(p.masked, true);
  const r = await h.as(d, 'POST', `/api/prompts/${id}/decision`, { body: { decision: 'allow' } });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'masked');
  assert.equal((await h.as(d, 'POST', `/api/prompts/${id}/decision`, { body: { decision: 'deny' } })).status, 204);
});

test('lock turns Away off and releases held prompts (by lock)', async (t) => {
  const h = await startHub(t);
  const d = h.makeDevice('control');
  await arm(h, d);
  const id = (await h.op('POST', '/hook/ask', { body: askBody() })).json.id;
  assert.equal((await h.as(d, 'POST', '/api/lock')).status, 204);
  assert.deepEqual(h.hub.prompts.away(), { on: false, until: null });
  assert.deepEqual((await h.op('GET', `/hook/wait?id=${id}`)).json, { state: 'released' });
  const entries = h.hub.audit.read(200).entries;
  assert.ok(entries.some((e) => e.event === 'away_off' && e.detail?.by === 'lock'));
  assert.ok(entries.some((e) => e.event === 'prompt_released' && e.detail?.reason === 'away_off' && e.detail?.by === 'lock'));

  // the CLI lock too
  const d2 = h.makeDevice('control');
  await arm(h, d2);
  assert.equal((await h.op('POST', '/op/lock')).status, 204);
  assert.equal(h.hub.prompts.away().on, false);
});

test('Away goes off when no active control device is left (revoke, revoke-others, role change)', async (t) => {
  const h = await startHub(t);
  const offBy = () => h.hub.audit.read(500).entries.filter((e) => e.event === 'away_off' && e.detail?.by === 'no_control_device').length;
  // revoke self, the only control device
  const c = h.makeDevice('control');
  await arm(h, c);
  assert.equal((await h.as(c, 'POST', `/api/devices/${c.id}/revoke`)).status, 204);
  assert.equal(h.hub.prompts.away().on, false);
  assert.equal(offBy(), 1);
  // revoking a view device leaves the control one: Away stays on
  const c2 = h.makeDevice('control');
  const v = h.makeDevice('view');
  await arm(h, c2);
  assert.equal((await h.as(c2, 'POST', `/api/devices/${v.id}/revoke`)).status, 204);
  assert.equal(h.hub.prompts.away().on, true);
  // revoke-others from a control device keeps it: on; then that device turned to view by another control: off
  const c3 = h.makeDevice('control');
  assert.equal((await h.as(c3, 'POST', `/api/devices/${c2.id}`, { body: { role: 'view' } })).status, 200);
  assert.equal(h.hub.prompts.away().on, true, 'c3 is still control');
  assert.equal((await h.as(c3, 'POST', '/api/devices/revoke-others')).status, 200);
  assert.equal(h.hub.prompts.away().on, true);
  // the last control device changes role through the store (the API refuses last_control): logout ends it
  h.hub.devices.setRole(c3.id, 'view');
  assert.equal((await h.as(c3, 'POST', '/api/auth/logout')).status, 204);
  assert.equal(h.hub.prompts.away().on, false);
  assert.equal(offBy(), 2);
});

test('automatic releases are logged by auto, never under the device making the request', async (t) => {
  let now = Date.now();
  const h = await startHub(t, { now: () => now, overrides: { prompts: { holdMs: 1000 } } });
  const d = h.makeDevice('control');
  await arm(h, d);
  const a = (await h.op('POST', '/hook/ask', { body: askBody() })).json.id;
  now += 500;
  const b = (await h.op('POST', '/hook/ask', { body: askBody() })).json.id;
  now += 600;
  assert.equal((await h.as(d, 'POST', `/api/prompts/${b}/decision`, { body: { decision: 'deny' } })).status, 204);
  const entries = h.hub.audit.read(200).entries;
  const rel = entries.find((e) => e.event === 'prompt_released' && e.detail?.id === a);
  assert.equal(rel.detail.reason, 'expired');
  assert.equal(rel.detail.by, 'auto');
  assert.equal(rel.deviceId ?? null, null);
  const dec = entries.find((e) => e.event === 'prompt_decided' && e.detail?.id === b);
  assert.equal(dec.deviceId, d.id);
});
