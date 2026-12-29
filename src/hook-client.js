#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const STDIN_MAX = 1024 * 1024;
const SMALL_MAX = 64 * 1024; // response cap for /hook/hello and /hook/ask
const WAIT_MAX = 1024 * 1024; // response cap for /hook/wait
const HARD_STOP_MS = 12 * 3600 * 1000;
const PROMPT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// the second is what a hub from before the rename to Relay says
const DENY_PREFIXES = ['Denied by the owner from Relay.', 'Denied by the owner from the Control Hub.'];
const DENY_MAX = 600;
const ANSWER_MAX = 2100;

const quiet = () => process.exit(0);
process.on('uncaughtException', quiet);
process.on('unhandledRejection', quiet);
try { process.stderr.write = () => true; } catch { /* nothing to silence */ }

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const hasKeys = (o, keys) => {
  if (!isObj(o)) return false;
  const k = Object.keys(o);
  return k.length === keys.length && keys.every((x) => Object.prototype.hasOwnProperty.call(o, x));
};

/** Deep equality of two JSON values. */
function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (isObj(a)) {
    if (!isObj(b)) return false;
    const ka = Object.keys(a);
    return hasKeys(b, ka) && ka.every((k) => same(a[k], b[k]));
  }
  return false;
}

/** argv: only `--data-dir <path>` and `--port <n>`; anything else is refused (null). */
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const v = argv[i + 1];
    if (typeof v !== 'string') return null;
    if (flag === '--data-dir' && out.dataDir === undefined && v) out.dataDir = path.resolve(v);
    else if (flag === '--port' && out.port === undefined && /^\d{1,5}$/.test(v) && Number(v) >= 1 && Number(v) <= 65535) out.port = Number(v);
    else return null;
  }
  return out;
}

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    process.stdin.on('data', (c) => {
      size += c.length;
      if (size > STDIN_MAX) quiet();
      chunks.push(c);
    });
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', quiet);
  });
}

/** The port in hub.pid when its process is alive; null = hub not running. */
function pidPort(file) {
  let info;
  try { info = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  if (!info || !Number.isInteger(info.pid) || info.pid <= 0 || !Number.isInteger(info.port) || info.port <= 0 || info.port > 65535) return null;
  try { process.kill(info.pid, 0); } catch (err) { if (!err || err.code !== 'EPERM') return null; }
  return info.port;
}

/**
 * One request with an absolute deadline (`timeoutMs`, from the start, not idle time) and a cap on
 * the response body (`maxBytes`). Past either, the request is destroyed and the promise rejects.
 */
function request(port, key, method, urlPath, body, timeoutMs, maxBytes) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    let done = false;
    const fail = (err) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      try { req.destroy(); } catch { /* already gone */ }
      reject(err);
    };
    const deadline = setTimeout(() => fail(new Error('deadline')), timeoutMs);
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: urlPath,
      method,
      agent: false,
      timeout: timeoutMs,
      headers: {
        Host: `127.0.0.1:${port}`,
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(method === 'POST' ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
      },
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) { fail(new Error('too large')); return; }
        chunks.push(c);
      });
      res.on('end', () => {
        if (done) return;
        done = true;
        clearTimeout(deadline);
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = undefined; }
        resolve({ status: res.statusCode, json });
      });
      res.on('error', fail);
      res.on('aborted', () => fail(new Error('aborted')));
    });
    req.on('timeout', () => fail(new Error('timeout')));
    req.on('error', fail);
    req.end(payload);
  });
}

/** The listener must prove it holds the operator key before anything secret is sent. */
async function helloOk(port, keyBytes) {
  const n = crypto.randomBytes(32).toString('base64url');
  const r = await request(port, null, 'GET', `/hook/hello?n=${n}`, undefined, 5000, SMALL_MAX);
  if (r.status !== 200 || !hasKeys(r.json, ['mac']) || typeof r.json.mac !== 'string') return false;
  // Bound to the port we connected to, so an answer relayed from a hub on another port fails.
  const want = Buffer.from(crypto.createHmac('sha256', keyBytes).update('hub-hook-v1:' + port + ':' + n).digest('base64url'));
  const got = Buffer.from(r.json.mac);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/**
 * The output to print, rebuilt from validated parts, or null. `event` is the hook's own event and
 * `sentQuestions` the questions it sent (AskUserQuestion only).
 */
function checkedOutput(output, event, sentQuestions) {
  if (!hasKeys(output, ['hookSpecificOutput'])) return null;
  const h = output.hookSpecificOutput;
  if (event === 'PermissionRequest') {
    if (!hasKeys(h, ['hookEventName', 'decision']) || h.hookEventName !== 'PermissionRequest') return null;
    const d = h.decision;
    if (hasKeys(d, ['behavior']) && d.behavior === 'allow') {
      return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };
    }
    if (hasKeys(d, ['behavior', 'message']) && d.behavior === 'deny' && typeof d.message === 'string'
      && d.message.length <= DENY_MAX && DENY_PREFIXES.some((p) => d.message.startsWith(p))) {
      return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: String(d.message) } } };
    }
    return null;
  }
  if (event === 'PreToolUse') {
    if (!Array.isArray(sentQuestions) || sentQuestions.length === 0) return null;
    if (!hasKeys(h, ['hookEventName', 'permissionDecision', 'updatedInput'])) return null;
    if (h.hookEventName !== 'PreToolUse' || h.permissionDecision !== 'allow') return null;
    const u = h.updatedInput;
    if (!hasKeys(u, ['questions', 'answers']) || !same(sentQuestions, u.questions)) return null;
    const texts = sentQuestions.map((q) => (isObj(q) && typeof q.question === 'string' ? q.question : null));
    if (texts.includes(null) || new Set(texts).size !== texts.length) return null;
    const a = u.answers;
    if (!hasKeys(a, texts)) return null;
    const answers = Object.create(null);
    for (const t of texts) {
      const v = a[t];
      if (typeof v !== 'string' || v.length > ANSWER_MAX) return null;
      answers[t] = String(v);
    }
    const questions = JSON.parse(JSON.stringify(sentQuestions)); // our own copy of what we sent
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { questions, answers } } };
  }
  return null;
}

async function main() {
  setTimeout(quiet, HARD_STOP_MS).unref();
  const args = parseArgs(process.argv.slice(2));
  if (!args) return quiet();
  const raw = await readStdin();
  let input;
  try { input = JSON.parse(raw); } catch { return quiet(); }
  if (!isObj(input)) return quiet();
  const event = input.hook_event_name;
  const toolName = input.tool_name;
  if (typeof toolName !== 'string') return quiet();
  const handled = (event === 'PermissionRequest' && toolName !== 'AskUserQuestion' && toolName !== 'ExitPlanMode')
    || (event === 'PreToolUse' && toolName === 'AskUserQuestion');
  if (!handled) return quiet();
  const sentQuestions = event === 'PreToolUse' && isObj(input.tool_input) ? input.tool_input.questions : undefined;
  if (event === 'PreToolUse' && !Array.isArray(sentQuestions)) return quiet();

  const { loadConfig, dataPath } = await import('./config.js');
  const { readExistingKey } = await import('./auth/secretstore.js');
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dataDir = args.dataDir ?? path.resolve(here, '..', 'data');
  const config = loadConfig({}, { dataDir }); // never the environment
  const keyBuf = readExistingKey(dataPath(config, 'operator'), 32);
  if (!keyBuf) return quiet();
  const port = args.port ?? pidPort(dataPath(config, 'pid'));
  if (!port) return quiet();
  if (!(await helloOk(port, keyBuf))) return quiet();
  const key = keyBuf.toString('base64url');

  const ask = await request(port, key, 'POST', '/hook/ask', {
    event,
    sessionId: input.session_id,
    cwd: input.cwd,
    permissionMode: input.permission_mode,
    toolName,
    toolInput: input.tool_input,
  }, 10000, SMALL_MAX);
  if (ask.status !== 200 || !isObj(ask.json) || typeof ask.json.id !== 'string' || !PROMPT_ID_RE.test(ask.json.id)) return quiet();
  const id = ask.json.id;
  const pollMs = (config.prompts?.longPollMs ?? 25000) + 10000;

  for (;;) {
    const asked = Date.now();
    const r = await request(port, key, 'GET', `/hook/wait?id=${id}`, undefined, pollMs, WAIT_MAX);
    if (r.status !== 200 || !isObj(r.json)) return quiet();
    if (r.json.state === 'pending') {
      if (Date.now() - asked < 1000) await new Promise((res) => setTimeout(res, 1000)); // never spin
      continue;
    }
    if (r.json.state !== 'decided') return quiet();
    const out = checkedOutput(r.json.output, event, sentQuestions);
    if (!out) return quiet();
    process.stdout.write(JSON.stringify(out) + '\n', () => process.exit(0));
    return;
  }
}

main().catch(quiet);
