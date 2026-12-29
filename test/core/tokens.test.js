// The token count (src/tokens*.js, docs/token-count.md) on invented histories in temp folders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { loadConfig, PROJECT_ROOT } from '../../src/config.js';
import { TokenStore, dayOf, replyOf, mainFolder } from '../../src/tokens-store.js';
import { startTokensJob } from '../../src/tokens-job.js';
import { createTokens } from '../../src/tokens.js';
import { appFolders } from '../../src/usage.js';
import { startHub } from './helpers.js';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const C = 'cccccccc-0000-4000-8000-000000000003';
const CWD = 'D:\\work\\alpha';
const KEY = 'D--work-alpha';
const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();

let serial = 0;
/** One reply's line; `use` = [input, output, cacheWrite, cacheRead]. */
function reply(use, { id = `msg_${++serial}`, sid = A, at = NOW, model = 'claude-opus-5-6', cwd = CWD, text = 'SECRET-TEXT', ...more } = {}) {
  return {
    type: 'assistant', sessionId: sid, cwd, timestamp: iso(at),
    message: {
      id, model, role: 'assistant', content: [{ type: 'text', text }],
      usage: { input_tokens: use[0], output_tokens: use[1], cache_creation_input_tokens: use[2] ?? 0, cache_read_input_tokens: use[3] ?? 0 },
    },
    ...more,
  };
}
const lines = (...list) => list.map((o) => `${JSON.stringify(o)}\n`).join('');

function place(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-tokens-'));
  const open = [];
  t.after(() => {
    for (const s of open) s.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const claudeDir = path.join(dir, 'claude');
  const appRoot = path.join(dir, 'apps');
  const file = path.join(dir, 'tokens.db');
  fs.mkdirSync(path.join(claudeDir, 'projects'), { recursive: true });
  fs.mkdirSync(appRoot);
  const at = (rel) => path.join(claudeDir, 'projects', ...rel.split('/'));
  return {
    dir, claudeDir, appRoot, file, at,
    store(more) { const s = new TokenStore(file, more); open.push(s); return s; },
    write(rel, text, mtime) {
      fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
      fs.writeFileSync(at(rel), text);
      if (mtime) fs.utimesSync(at(rel), new Date(mtime), new Date(mtime));
    },
    add: (rel, text) => fs.appendFileSync(at(rel), text),
    /** An app's record of a session, with the kind of thing the counter must leave alone around it. */
    record(account, sid, name = sid) {
      const d = path.join(appFolders(appRoot).find((a) => a.id === account).dirs[0], 'claude-code-sessions', 'org', 'user');
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, `local_${name}.json`), JSON.stringify({ sessionId: `local_${name}`, cliSessionId: sid, mcp: { headers: 'TOP-SECRET-HEADER' } }));
    },
    opts: (more = {}) => ({ op: 'full', file, claudeDir, accounts: appFolders(appRoot), live: [], commitMs: 1000, sumMs: 0, sliceMs: 1000, rest: 0, ...more }),
  };
}

/** One run in the real worker; resolves with everything it said. */
function run(opts) {
  return new Promise((resolve, reject) => {
    const w = startTokensJob(opts);
    w.ref();
    const out = { summary: null, states: [], done: false, failed: null };
    w.on('message', (m) => {
      if (m.summary) out.summary = m.summary;
      if (m.state) out.states.push(m.state);
      if (m.done) out.done = true;
      if (m.failed) out.failed = m.failed;
    });
    w.on('error', reject);
    w.on('exit', () => resolve(out));
  });
}
async function counted(p, more) {
  const r = await run(p.opts(more));
  assert.equal(r.failed, null);
  assert.ok(r.done);
  return r.summary;
}
const nums = (r) => [r.input, r.output, r.cacheWrite, r.cacheRead, r.replies];
const by = (rows) => Object.fromEntries(rows.map((r) => [r.label, nums(r)]));
/** All totals as stored, to compare two databases. */
function stored(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare('SELECT day,sid,folder,model,account,input,output,cache_write,cache_read,replies FROM totals ORDER BY 1,2,3,4,5').all().map((r) => ({ ...r }));
  } finally { db.close(); }
}

// ---------- what counts ----------
test('a reply on several lines counts once, and one whose figures grow ends at the last value', async (t) => {
  const p = place(t);
  p.write(`${KEY}/${A}.jsonl`, lines(
    reply([10, 5, 100, 1000], { id: 'm1' }), reply([10, 5, 100, 1000], { id: 'm1' }), reply([10, 5, 100, 1000], { id: 'm1' }),
    reply([2, 1, 0, 50], { id: 'm2' }), reply([2, 40, 0, 50], { id: 'm2' }), reply([2, 90, 7, 50], { id: 'm2' })));
  const s = await counted(p);
  assert.deepEqual(nums(s.ranges.all.total), [12, 95, 107, 1050, 2]); // the four kinds each on their own
  assert.deepEqual(by(s.ranges.all.models), { 'claude-opus-5-6': [12, 95, 107, 1050, 2] });
});

test('user lines, attachments, quoted lines, synthetic and unreadable replies do not count', async (t) => {
  const p = place(t);
  const quoted = JSON.stringify(reply([999, 999, 999, 999]));
  p.write(`${KEY}/${A}.jsonl`, lines(
    { type: 'user', sessionId: A, message: { role: 'user', content: quoted } },
    { type: 'attachment', attachment: { type: 'x', inner: reply([500, 500]) } },
    { type: 'progress', data: reply([500, 500]) },
    reply([7, 7], { model: '<synthetic>' }),
    { ...reply([7, 7]), message: { id: 'nousage', model: 'm' } },
    { ...reply([7, 7]), message: { model: 'm', usage: { input_tokens: 5 } } },
    reply([1, 2, 3, 4])) + '{"type":"assistant","message":{"id":"broken\n' + lines(reply([10, 20, 30, 40])));
  assert.deepEqual(nums((await counted(p)).ranges.all.total), [11, 22, 33, 44, 2]);
});

test('figures that are no plain numbers count as nothing', () => {
  const r = replyOf(JSON.stringify({ type: 'assistant', message: { id: 'x', model: {}, usage: { input_tokens: -5, output_tokens: '9', cache_creation_input_tokens: 1e300, cache_read_input_tokens: 2.9 } } }));
  assert.deepEqual([r.use, r.model, r.sid], [[0, 0, 0, 2], '', null]);
});

test('a reply belongs to the local day it was written', async (t) => {
  const p = place(t);
  const d = new Date(NOW);
  const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const sixBack = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 6).getTime();
  p.write(`${KEY}/${A}.jsonl`, lines(
    reply([1, 0], { at: midnight }), reply([10, 0], { at: midnight - 1 }), reply([100, 0], { at: sixBack }), reply([1000, 0], { at: sixBack - 1 })));
  const s = await counted(p);
  assert.equal(s.today, dayOf(NOW));
  assert.deepEqual(['today', 'week', 'all'].map((k) => s.ranges[k].total.input), [1, 111, 1111]);
  assert.deepEqual(stored(p.file).map((r) => r.day), [dayOf(sixBack - 1), dayOf(sixBack), dayOf(midnight - 1), dayOf(midnight)]);
});

// ---------- copies ----------
test('a fork that keeps the first session on its copied lines counts once, whichever is read first', async (t) => {
  for (const forkNewer of [true, false]) {
    const p = place(t);
    const old = [reply([1, 10], { id: 'f1' }), reply([2, 20], { id: 'f2' })];
    p.write(`${KEY}/${A}.jsonl`, lines(...old, reply([4, 40], { id: 'f3' })), NOW - (forkNewer ? 60000 : 0));
    p.write(`${KEY}/${B}.jsonl`, lines(...old, reply([8, 80], { id: 'f4', sid: B })), NOW - (forkNewer ? 0 : 60000));
    const s = await counted(p);
    assert.deepEqual(nums(s.ranges.all.total), [15, 150, 0, 0, 4]);
    assert.deepEqual(stored(p.file).map((r) => [r.sid, r.output, r.replies]), [[A, 70, 3], [B, 80, 1]]);
  }
});

test('a resumed copy that calls old replies its own gives them back to the first history', async (t) => {
  const p = place(t);
  // both files are made now; the replies' times decide which history was there when they were written
  const file = (rel, sid, list, born) => {
    p.write(rel, lines(...list.map((r) => ({ ...r, sessionId: sid }))));
    return { file: p.at(rel), born };
  };
  const early = NOW - 10 * 60000;
  const old = [reply([1, 10], { id: 'r1', at: early }), reply([2, 20], { id: 'r2', at: early + 1000 })];
  const store = p.store();
  const a = file(`${KEY}/${A}.jsonl`, A, old, early - 1000);
  const b = file(`${KEY}/${B}.jsonl`, B, [...old, reply([8, 80], { id: 'r3' })], NOW);
  const real = fs.fstatSync;
  t.mock.method(fs, 'fstatSync', (fd) => Object.assign(real(fd), { birthtimeMs: fstatBorn }));
  let fstatBorn = b.born;
  await store.countFile(b.file, `${KEY}/${B}.jsonl`); // the copy is newer, so it is read first
  assert.deepEqual(nums(store.summary().ranges.all.total), [11, 110, 0, 0, 3]);
  fstatBorn = a.born;
  await store.countFile(a.file, `${KEY}/${A}.jsonl`);
  store.commit();
  assert.deepEqual(nums(store.summary().ranges.all.total), [11, 110, 0, 0, 3]);
  assert.deepEqual(stored(p.file).map((r) => [r.sid, r.output, r.replies]), [[A, 30, 2], [B, 80, 1]]);
});

test('agents count under the session they ran in', async (t) => {
  const p = place(t);
  p.write(`${KEY}/${A}.jsonl`, lines(reply([1, 1])));
  p.write(`${KEY}/${A}/subagents/agent-a1.jsonl`, lines(reply([10, 10], { model: 'claude-sonnet-5-6' }), reply([20, 20], { sid: undefined })));
  p.write(`${KEY}/${A}/subagents/workflows/wf/agent-a2.jsonl`, lines(reply([100, 100])));
  p.record('account2', A);
  const s = await counted(p);
  assert.deepEqual(by(s.ranges.all.accounts), { 'Account 2': [131, 131, 0, 0, 4] });
  assert.ok(stored(p.file).every((r) => r.sid === A));
});

// ---------- histories that change ----------
test('the second run reads only what was added, and an unfinished last line once it is complete', async (t) => {
  const p = place(t);
  const rel = `${KEY}/${A}.jsonl`;
  p.write(rel, lines(reply([1, 1])));
  const read = async () => {
    const s = new TokenStore(p.file);
    try { await s.countFile(p.at(rel), rel); s.commit(); return [s.bytesRead, nums(s.summary().ranges.all.total)]; } finally { s.close(); }
  };
  const size = fs.statSync(p.at(rel)).size;
  assert.deepEqual(await read(), [size, [1, 1, 0, 0, 1]]);
  assert.deepEqual(await read(), [0, [1, 1, 0, 0, 1]]);
  const next = lines(reply([10, 10], { text: 'x'.repeat(500) }));
  p.add(rel, next.slice(0, 700));
  assert.deepEqual(await read(), [Math.min(700, next.length), [1, 1, 0, 0, 1]]);
  p.add(rel, next.slice(700));
  assert.deepEqual(await read(), [next.length, [11, 11, 0, 0, 2]]);
  assert.deepEqual(await read(), [0, [11, 11, 0, 0, 2]]);
});

test('a deleted, a moved and a shortened history keep their totals and double nothing', async (t) => {
  const p = place(t);
  const rows = Array.from({ length: 6 }, (_, i) => reply([1, 10 ** i]));
  p.write(`${KEY}/${A}.jsonl`, lines(rows[0], rows[1]));
  p.write(`${KEY}/${B}.jsonl`, lines(rows[2], rows[3]).replaceAll(A, B));
  p.write(`${KEY}/${C}.jsonl`, lines(rows[4], rows[5]).replaceAll(A, C));
  const before = nums((await counted(p)).ranges.all.total);
  assert.deepEqual(before, [6, 111111, 0, 0, 6]);
  fs.rmSync(p.at(`${KEY}/${A}.jsonl`));
  fs.mkdirSync(p.at('D--work-beta'));
  fs.renameSync(p.at(`${KEY}/${B}.jsonl`), p.at(`D--work-beta/${B}.jsonl`));
  p.write(`${KEY}/${C}.jsonl`, lines(rows[5]).replaceAll(A, C));
  assert.deepEqual(nums((await counted(p)).ranges.all.total), before);
  p.add(`${KEY}/${C}.jsonl`, lines(reply([1, 5], { sid: C })));
  assert.deepEqual(nums((await counted(p)).ranges.all.total), [7, 111116, 0, 0, 7]);
  const db = new DatabaseSync(p.file, { readOnly: true });
  assert.deepEqual(db.prepare('SELECT path FROM files ORDER BY path').all().map((r) => r.path), [`${KEY}/${C}.jsonl`, `D--work-beta/${B}.jsonl`]);
  db.close();
});

test('a history rewritten to the same length or longer is read from the start', async (t) => {
  const p = place(t);
  const rel = `${KEY}/${A}.jsonl`;
  p.write(rel, lines(reply([1, 1], { id: 'one' }), reply([1, 1], { id: 'two' })));
  await counted(p);
  p.write(rel, lines(reply([5, 5], { id: 'thr' }), reply([7, 7], { id: 'fou' }), reply([1, 1], { id: 'two' })));
  assert.deepEqual(nums((await counted(p)).ranges.all.total), [14, 14, 0, 0, 4]);
});

test('lines longer than a piece are read whole; one longer than any reply is passed over', async (t) => {
  const p = place(t);
  const rel = `${KEY}/${A}.jsonl`;
  p.write(rel, lines(reply([1, 1]), reply([10, 10], { text: 'y'.repeat(300000) }), reply([100, 100], { text: 'z'.repeat(900000) }), reply([1000, 1000])));
  const s = p.store({ chunkBytes: 70000, maxLineBytes: 600000 });
  await s.countFile(p.at(rel), rel);
  assert.deepEqual(nums(s.summary().ranges.all.total), [1011, 1011, 0, 0, 3]);
});

// ---------- stopping ----------
test('a first count that is cut off in the middle goes on and ends with the same totals', async (t) => {
  const p = place(t);
  const model = (i) => `claude-${['opus', 'sonnet', 'haiku'][i % 3]}-5-6`;
  for (let f = 0; f < 24; f++) {
    const sid = `${String(f).padStart(8, '0')}-0000-4000-8000-000000000000`;
    const rows = [];
    for (let i = 0; i < 60; i++) rows.push(reply([i, f, 1, 2], { sid, id: `c${f % 20}-${i}`, at: NOW - f * 3600000, model: model(i), text: 'w'.repeat(2000) }));
    p.write(`${f % 2 ? KEY : 'D--work-beta'}/${sid}.jsonl`, lines(...rows), NOW - f * 3600000);
  }
  await counted(p, { file: path.join(p.dir, 'whole.db') });
  const whole = stored(path.join(p.dir, 'whole.db'));

  let cuts = 0;
  for (let i = 0; i < 4; i++) {
    const w = startTokensJob(p.opts({ commitMs: 0, sliceMs: 0, rest: 1, chunkBytes: 64 * 1024 }));
    await new Promise((resolve) => {
      let seen = 0;
      w.on('message', (m) => { if (m.state?.phase === 'first' && ++seen === 2 + i) { cuts++; w.terminate(); } });
      w.on('exit', resolve);
      w.ref();
    });
  }
  assert.ok(cuts >= 2, `cut off ${cuts} times`);
  const s = await counted(p);
  assert.deepEqual(stored(p.file), whole);
  assert.equal(s.first, false);
});

test('the first count says how far it is, newest histories first, and since when the count is complete', async (t) => {
  const p = place(t);
  const DAY = 86400000;
  for (const [i, sid] of [A, B, C].entries()) p.write(`${KEY}/${sid}.jsonl`, lines(reply([1, 1], { sid, at: NOW - i * 3 * DAY })), NOW - i * 3 * DAY);
  const r = await run(p.opts({ sliceMs: -1 }));
  assert.equal(r.states[0].phase, 'listing');
  const first = r.states.filter((s) => s.phase === 'first');
  const last = first.at(-1);
  assert.deepEqual([last.filesDone, last.files, last.bytesDone, last.countedBackTo], [3, 3, last.bytes, null]);
  assert.equal(r.summary.first, false);
  assert.equal(r.summary.completeSince, dayOf(NOW - 6 * DAY)); // nothing older was there
  fs.writeFileSync(path.join(p.claudeDir, 'settings.json'), '{"cleanupPeriodDays": 4}');
  const again = await counted(p, { file: path.join(p.dir, 'short.db') });
  assert.equal(again.completeSince, dayOf(Date.now() - 4 * DAY)); // Claude Code keeps four days: older ones may be gone
});

// ---------- accounts and projects ----------
test('two accounts for a session, or none, show as unknown; an account found later moves the totals', async (t) => {
  const p = place(t);
  for (const sid of [A, B, C]) p.write(`${KEY}/${sid}.jsonl`, lines(reply([1, 1], { sid })));
  p.record('main', A);
  p.record('account2', B);
  p.record('account3', B);
  let s = await counted(p);
  assert.deepEqual(by(s.ranges.all.accounts), { 'Main account': [1, 1, 0, 0, 1], 'Unknown account': [2, 2, 0, 0, 2] });
  assert.equal(s.ranges.all.accounts.at(-1).id, 'unknown');
  p.record('account5', C);
  s = await counted(p);
  assert.deepEqual(by(s.ranges.all.accounts), { 'Main account': [1, 1, 0, 0, 1], 'Account 5': [1, 1, 0, 0, 1], 'Unknown account': [1, 1, 0, 0, 1] });
  fs.rmSync(path.join(p.appRoot), { recursive: true });
  assert.deepEqual(by((await counted(p)).ranges.all.accounts)['Account 5'], [1, 1, 0, 0, 1]); // what was found stays
});

test('a running session gives its account to what it writes from its start on, not to older replies', async (t) => {
  const p = place(t);
  const rel = `${KEY}/${A}.jsonl`;
  p.write(rel, lines(reply([1, 1], { at: NOW - 60000 }), reply([10, 10], { at: NOW }), reply([100, 100], { at: NOW, sid: B })));
  p.record('account2', A);
  const s = await counted(p, { op: 'live', live: [{ sid: A, account: 'account4', since: NOW - 1000, files: [p.at(rel)] }] });
  assert.equal(s.first, true); // a live run is no full count
  const all = by((await counted(p)).ranges.all.accounts);
  assert.deepEqual(all, { 'Account 2': [1, 1, 0, 0, 1], 'Account 4': [10, 10, 0, 0, 1], 'Unknown account': [100, 100, 0, 0, 1] });
});

test('a worktree counts under its main folder, and two folders of one name are told apart', async (t) => {
  const p = place(t);
  const wt = 'D:\\work\\alpha\\.claude\\worktrees\\brave-fox';
  assert.equal(mainFolder(wt), 'D:\\work\\alpha');
  p.write(`${KEY}/${A}.jsonl`, lines(reply([1, 1])));
  p.write(`${KEY}--claude-worktrees-brave-fox/${B}.jsonl`, lines(reply([10, 10], { sid: B, cwd: wt })));
  p.write(`E--old-alpha/${C}.jsonl`, lines(reply([100, 100], { sid: C, cwd: 'E:\\old\\alpha\\src' })));
  const s = await counted(p);
  assert.deepEqual(by(s.ranges.all.projects), { 'alpha (E:\\old)': [100, 100, 0, 0, 1], 'alpha (D:\\work)': [11, 11, 0, 0, 2] });
  assert.equal(new Set(s.ranges.all.projects.map((r) => r.id)).size, 2);
});

// ---------- the stored file ----------
test('no message text and nothing of an app record but the session id is stored; names are redacted', async (t) => {
  const p = place(t);
  const key = `sk-ant-api03-${'k'.repeat(40)}`;
  p.write(`${KEY}/${A}.jsonl`, lines({ type: 'user', message: { content: 'USER-SECRET' } }, reply([1, 1], { model: key, id: 'msg_visible_id' })));
  p.record('main', A);
  const s = await counted(p);
  const bytes = fs.readFileSync(p.file).toString('latin1');
  for (const x of ['SECRET', 'HEADER', 'msg_visible_id']) assert.ok(!bytes.includes(x), x);
  assert.ok(!JSON.stringify(s).includes(key));
  assert.deepEqual(fs.readdirSync(p.dir).filter((n) => n.startsWith('tokens.db-') && fs.statSync(path.join(p.dir, n)).size), []);
});

test('a broken database is moved aside and the count starts again; a newer one is left alone', async (t) => {
  const p = place(t);
  p.write(`${KEY}/${A}.jsonl`, lines(reply([1, 1])));
  fs.writeFileSync(p.file, 'this is no database at all. '.repeat(100));
  const s = await counted(p);
  assert.deepEqual(nums(s.ranges.all.total), [1, 1, 0, 0, 1]);
  assert.ok(s.restarted >= NOW);
  assert.equal(fs.readdirSync(p.dir).filter((n) => /^tokens\.db\.broken-\d{8}-\d{6}$/.test(n)).length, 1);
  // damaged further in: found while it is used
  await counted(p, { file: path.join(p.dir, 'two.db') });
  const fd = fs.openSync(path.join(p.dir, 'two.db'), 'r+');
  fs.writeSync(fd, Buffer.alloc(fs.fstatSync(fd).size - 4096, 0x5a), 0, undefined, 4096);
  fs.closeSync(fd);
  assert.deepEqual(nums((await counted(p, { file: path.join(p.dir, 'two.db') })).ranges.all.total), [1, 1, 0, 0, 1]);
  const db = new DatabaseSync(p.file);
  db.exec('PRAGMA user_version=99');
  db.close();
  const r = await run(p.opts());
  assert.deepEqual([r.failed, r.done, fs.existsSync(p.file)], ['newer', false, true]);
});

// ---------- the main-thread side and the route ----------
test('only the real data folder counts by itself; every other one needs a folder of its own to count', () => {
  const on = (env, over) => { const c = loadConfig(env, over).tokens; return [c.enabled, c.claudeDir]; };
  const home = path.join(os.homedir(), '.claude');
  assert.deepEqual(on({}, {}), [true, home]);
  assert.deepEqual(on({ HUB_TOKENS: '0' }, {}), [false, home]);
  assert.deepEqual(on({ HUB_DATA_DIR: os.tmpdir() }, {}), [false, null]);
  assert.deepEqual(on({}, { dataDir: os.tmpdir() }), [false, null]);
  assert.deepEqual(on({}, { dataDir: os.tmpdir(), tokens: { enabled: true } }), [false, null]);
  assert.deepEqual(on({}, { dataDir: os.tmpdir(), tokens: { enabled: true, claudeDir: PROJECT_ROOT } }), [true, PROJECT_ROOT]);
  assert.equal(loadConfig({}, {}).files.tokens, 'tokens.db');
});

test('a test hub counts nothing, and only signed-in devices may ask', async (t) => {
  const h = await startHub(t);
  assert.equal((await h.request('GET', '/api/tokens')).status, 401);
  const r = await h.as(h.makeDevice('view'), 'GET', '/api/tokens');
  assert.equal(r.status, 200);
  assert.equal(r.json.state.phase, 'off');
  assert.deepEqual(Object.keys(r.json.ranges), ['today', 'week', 'all']);
  assert.deepEqual(r.json.ranges.all, { total: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, replies: 0 }, accounts: [], projects: [], models: [] });
  assert.equal(fs.existsSync(path.join(h.config.dataDir, 'tokens.db')), false);
});

const wait = async (what, ok, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { const v = await ok(); if (v) return v; await new Promise((r) => setTimeout(r, 25)); }
  throw new Error(`waited in vain: ${what}`);
};

test('the board answers while a count runs, and the page gets the figures', async (t) => {
  const p = place(t);
  for (let f = 0; f < 40; f++) {
    const sid = `${String(f).padStart(8, '0')}-0000-4000-8000-000000000000`;
    p.write(`${KEY}/${sid}.jsonl`, lines(...Array.from({ length: 50 }, () => reply([1, 1], { sid, text: 'v'.repeat(20000) }))));
  }
  const h = await startHub(t, { overrides: { tokens: { enabled: true, claudeDir: p.claudeDir, appRoot: p.appRoot, firstMs: 0, sliceMs: 5, rest: 2 } } });
  const dev = h.makeDevice('view');
  await wait('the first count', async () => (await h.as(dev, 'GET', '/api/tokens')).json.state.phase === 'first');
  let slowest = 0;
  let asked = 0;
  for (; asked < 15; asked++) {
    const t0 = performance.now();
    assert.equal((await h.as(dev, 'GET', '/api/sessions')).status, 200);
    slowest = Math.max(slowest, performance.now() - t0);
  }
  const during = (await h.as(dev, 'GET', '/api/tokens')).json;
  assert.equal(during.state.phase, 'first', 'the count was still running');
  assert.ok(slowest < 500, `slowest answer ${Math.round(slowest)} ms`);
  const end = await wait('the end', async () => { const j = (await h.as(dev, 'GET', '/api/tokens')).json; return j.state.phase === 'idle' && j; }, 60000);
  assert.deepEqual(nums(end.ranges.today.total), [2000, 2000, 0, 0, 2000]);
  assert.equal(end.state.first, false);
  assert.ok(end.state.countedAt >= NOW);
});

test('a hub that closes in the middle of a count lets go of the database', async (t) => {
  const p = place(t);
  for (let f = 0; f < 20; f++) p.write(`${KEY}/${String(f).padStart(8, '0')}-0000-4000-8000-000000000000.jsonl`, lines(...Array.from({ length: 50 }, () => reply([1, 1], { text: 'v'.repeat(20000) }))));
  const h = await startHub(t, { overrides: { tokens: { enabled: true, claudeDir: p.claudeDir, appRoot: p.appRoot, firstMs: 0, sliceMs: 5, rest: 3 } } });
  const dev = h.makeDevice('view');
  await wait('the first count', async () => (await h.as(dev, 'GET', '/api/tokens')).json.state.phase === 'first');
  // the helper's own clean-up then closes the hub and deletes the folder, which fails while the file is open
});

test('running sessions are counted on their own beat, a failed run is tried again later, and a new day asks again', async () => {
  let clock = new Date(2026, 11, 22, 12).getTime();
  const jobs = [];
  const startJob = (opts) => {
    const on = {};
    const job = { opts, sent: [], on: (k, f) => { on[k] = f; }, once: (k, f) => { on[k] = f; }, postMessage: (m) => job.sent.push(m), terminate() { on.exit(); }, say: (m) => on.message(m), end: () => on.exit() };
    jobs.push(job);
    return job;
  };
  const warned = [];
  const session = { sid: A, account: null, since: 0, files: ['x'] };
  const T = { ...loadConfig({}, { dataDir: os.tmpdir(), tokens: { enabled: true, claudeDir: os.tmpdir(), firstMs: 0, liveMs: 60 } }).tokens, fullMs: 1000, retryMs: 500, liveFreshMs: 100000, readWaitMs: 50, file: import.meta.filename };
  const k = createTokens(T, { live: () => ({ at: clock, sessions: [session] }), now: () => clock, warn: (m) => warned.push(m), startJob });
  const summary = { today: dayOf(clock), completeSince: '2026-11-22', countedAt: 5, restarted: null, first: false, ranges: {} };
  k.start();
  await wait('a full run', () => jobs.length === 1);
  assert.equal(jobs[0].opts.op, 'full');
  jobs[0].say({ summary });
  clock += 100;
  await wait('the live list', () => jobs[0].sent.length === 1);
  jobs[0].say({ done: true });
  jobs[0].end();
  assert.equal((await k.get()).state.phase, 'idle');
  clock += 100;
  await wait('a live run', () => jobs.length === 2);
  assert.equal(jobs[1].opts.op, 'live');
  jobs[1].say({ failed: 'EACCES' });
  jobs[1].end();
  const bad = await k.get();
  assert.deepEqual([bad.state.phase, bad.state.error, bad.completeSince], ['error', 'EACCES', '2026-11-22']); // the last figures stay
  assert.equal(warned.length, 1);
  clock += 100;
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(jobs.length, 2, 'not before its time');
  clock += 1000;
  await wait('the next try', () => jobs.length === 3);
  jobs[2].say({ done: true });
  jobs[2].end();
  assert.equal((await k.get()).state.phase, 'idle');
  clock += 86400000;
  const asked = k.get();
  await wait('a run for the new day', () => jobs.length === 4);
  jobs[3].say({ summary: { ...summary, today: dayOf(clock) } });
  assert.equal((await asked).today, dayOf(clock));
  assert.ok(k.stop() instanceof Promise);
  assert.equal(k.stop(), null);
});
