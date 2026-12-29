// GET /api/tokens/burn (src/tokens*.js): the last hour's replies of the running sessions, in 5-minute steps,
// on invented histories in temp folders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { EventEmitter } from 'node:events';
import { loadConfig } from '../../src/config.js';
import { createTokens } from '../../src/tokens.js';
import { TokenStore, BURN_STEP_MS } from '../../src/tokens-store.js';
import { startTokensJob } from '../../src/tokens-job.js';
import { startHub, SID1, SID2, SID3, stubSessions } from './helpers.js';

const KEY = 'D--work-alpha';
const NOW = Date.now();
const MIN = 60000;
const AGO = NOW - 10 * MIN;
const OPUS = 'claude-opus-5-6';
const SONNET = 'claude-sonnet-5-6';
const OFF = '99999999-9999-4999-8999-999999999999';

let serial = 0;
/** One reply's line; `use` = [input, output, cacheWrite, cacheRead]. */
function reply(use, { id = `msg_${++serial}`, sid = SID1, at = AGO, model = OPUS } = {}) {
  return {
    type: 'assistant', sessionId: sid, cwd: 'D:\\work\\alpha', timestamp: new Date(at).toISOString(),
    message: { id, model, usage: { input_tokens: use[0], output_tokens: use[1], cache_creation_input_tokens: use[2] ?? 0, cache_read_input_tokens: use[3] ?? 0 } },
  };
}
const lines = (...list) => list.map((o) => `${JSON.stringify(o)}\n`).join('');

function place(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-burn-'));
  const open = [];
  t.after(() => {
    for (const s of open) s.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const claudeDir = path.join(dir, 'claude');
  const file = path.join(dir, 'tokens.db');
  const at = (rel) => path.join(claudeDir, 'projects', ...rel.split('/'));
  fs.mkdirSync(path.join(claudeDir, 'projects'), { recursive: true });
  return {
    dir, claudeDir, file, at,
    write(rel, text) { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.writeFileSync(at(rel), text); },
    add: (rel, text) => fs.appendFileSync(at(rel), text),
    store() { const s = new TokenStore(file); open.push(s); return s; },
  };
}
const own = (sid) => `${KEY}/${sid}.jsonl`;
const count = async (s, p, ...rels) => { for (const rel of rels) await s.countFile(p.at(rel), rel); s.commit(); };
/** session, model -> [input, output, cacheWrite, cacheRead, replies], over all steps. */
function sums(rows) {
  const out = {};
  for (const r of rows) {
    const v = (out[`${r.sid.slice(0, 4)} ${r.model}`] ||= [0, 0, 0, 0, 0]);
    [r.input, r.output, r.cacheWrite, r.cacheRead, r.replies].forEach((n, i) => { v[i] += n; });
  }
  return out;
}
const total = (s) => { const t = s.summary().ranges.all.total; return [t.input, t.output, t.cacheWrite, t.cacheRead, t.replies]; };
const added = (all) => Object.values(all).reduce((a, v) => a.map((n, i) => n + v[i]), [0, 0, 0, 0, 0]);

test('burn steps hold each reply once, at its own time, and add up to the totals', async (t) => {
  const p = place(t);
  p.write(own(SID1), lines(
    reply([10, 5, 100, 1000], { id: 'm1' }), reply([10, 5, 100, 1000], { id: 'm1' }), // one reply on two lines
    reply([2, 1, 0, 50], { id: 'm2', at: NOW - 30 * MIN }), reply([2, 90, 7, 50], { id: 'm2', at: NOW - 30 * MIN }), // grown
    reply([1, 1], { model: SONNET }),
    reply([500, 500], { id: 'old', at: NOW - 3 * 3600000 }))); // counted in the totals, in no step
  p.write(`${KEY}/${SID1}/subagents/agent-a.jsonl`, lines(reply([3, 4, 5, 6])));
  const s = p.store();
  await count(s, p, own(SID1), `${KEY}/${SID1}/subagents/agent-a.jsonl`);
  const b = s.summary().burn;
  assert.deepEqual(sums(b.rows), { [`1111 ${OPUS}`]: [15, 99, 112, 1056, 3], [`1111 ${SONNET}`]: [1, 1, 0, 0, 1] });
  assert.ok(b.rows.every((r) => r.t % BURN_STEP_MS === 0));
  assert.deepEqual(b.rows.filter((r) => r.output === 90).map((r) => r.t), [Math.floor((NOW - 30 * MIN) / BURN_STEP_MS) * BURN_STEP_MS]);
  assert.deepEqual(total(s), [516, 600, 112, 1056, 5]); // the same plus the old one
  assert.equal(b.from, 0); // nothing was counted before the steps: complete from the start
});

test('a fork or a resumed copy adds nothing twice, and a copy counted first gives the step back too', async (t) => {
  const p = place(t);
  const old = { id: 'shared', at: NOW - 20 * MIN };
  // the copy is read first; its line names itself and its history is younger than the reply
  p.write(own(SID2), lines(reply([10, 20, 30, 40], { ...old, sid: SID2 })));
  const s = p.store();
  await count(s, p, own(SID2));
  assert.deepEqual(sums(s.summary().burn.rows), { [`2222 ${OPUS}`]: [10, 20, 30, 40, 1] });
  p.write(own(SID1), lines(reply([10, 25, 30, 40], old))); // the original, named by a line of its own
  p.write(own(SID3), lines(reply([10, 20, 30, 40], old))); // a fork that keeps the first session on the line
  await count(s, p, own(SID3), own(SID1));
  const rows = s.summary().burn.rows;
  assert.deepEqual(sums(rows), { [`1111 ${OPUS}`]: [10, 25, 30, 40, 1] });
  assert.equal(rows.length, 1); // no emptied row left
  assert.deepEqual(total(s), [10, 25, 30, 40, 1]);
});

test('old steps are pruned', async (t) => {
  const p = place(t);
  p.write(own(SID1), lines(reply([1, 2])));
  const s = p.store();
  await count(s, p, own(SID1));
  s.begin();
  s.db.prepare('INSERT INTO burn(t,sid,model,replies) VALUES(?,?,?,1)').run(NOW - 3 * 3600000, SID1, OPUS);
  s.db.prepare('INSERT INTO burnids(h,t,sid,model) VALUES(1,?,?,?)').run(NOW - 3 * 3600000, SID1, OPUS);
  s.commit();
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM burn').get().n, 1);
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM burnids').get().n, 1);
});

/** The database as a version without the burn tables left it. */
function asBefore(file, more = () => {}) {
  const db = new DatabaseSync(file);
  db.exec("DROP TABLE burn; DROP TABLE burnids; DELETE FROM meta WHERE k IN ('burnFrom','burnMark')");
  more(db);
  db.close();
}
const stored = (s) => s.db.prepare('SELECT day,sid,folder,model,account,input,output,cache_write,cache_read,replies FROM totals ORDER BY 1,2,3,4,5').all().map((r) => ({ ...r }));

test('an older database without the steps opens, keeps every total and is complete only from now on', async (t) => {
  const p = place(t);
  p.write(own(SID1), lines(reply([10, 5, 100, 1000], { id: 'm1' })));
  const a = p.store();
  await count(a, p, own(SID1));
  const before = stored(a);
  a.close();
  asBefore(p.file);
  const s = p.store();
  assert.deepEqual(stored(s), before);
  const b = s.summary().burn;
  assert.deepEqual(b.rows, []);
  assert.ok(b.from >= NOW && b.from <= Date.now());
  p.add(own(SID1), lines(reply([10, 9, 100, 1000], { id: 'm1' }), reply([1, 2], { id: 'm2' }))); // a repeat of an old one, and a new one
  await count(s, p, own(SID1));
  assert.deepEqual(sums(s.summary().burn.rows), { [`1111 ${OPUS}`]: [1, 2, 0, 0, 1] });
  assert.deepEqual(total(s), [11, 11, 100, 1000, 2]);
});

test('a count by an older version in between makes the steps start again', async (t) => {
  const p = place(t);
  p.write(own(SID1), lines(reply([1, 1])));
  const a = p.store();
  await count(a, p, own(SID1));
  a.close();
  const db = new DatabaseSync(p.file);
  db.exec('UPDATE files SET off = off + 1'); // an older version read on
  db.close();
  const s = p.store();
  assert.deepEqual(s.summary().burn.rows, []);
  const { from } = s.summary().burn;
  assert.ok(from >= NOW);
  s.close();
  assert.equal(p.store().summary().burn.from, from); // and stays as it is when nothing else happened
});

// ---------- the route ----------
async function hub(t, p, { sids = [SID1, SID2], dataDir } = {}) {
  const sessions = {
    ...stubSessions(),
    scanSessions: async () => ({
      generatedAt: Date.now(),
      sessions: sids.map((id, i) => ({ id, title: i ? 'Second' : 'First ghp_abcdefghijklmnopqrstuvwxyz0123456789', account: i ? 'account3' : 'main', accountLabel: i ? 'Account 3' : 'Main account', project: 'alpha', flag: 'working' })),
    }),
    liveFiles: () => ({ at: Date.now(), sessions: sids.map((sid) => ({ sid, account: null, since: Infinity, files: [p.at(own(sid))] })) }),
  };
  return startHub(t, { sessions, overrides: { ...(dataDir ? { dataDir } : {}), tokens: { enabled: true, claudeDir: p.claudeDir, appRoot: path.join(p.dir, 'apps'), firstMs: 0, liveMs: 50, rest: 0 } } });
}
/** Asks until the first count is done. */
async function burn(h, dev) {
  for (let i = 0; ; i++) {
    const r = await h.as(dev, 'GET', '/api/tokens/burn');
    assert.equal(r.status, 200);
    if (r.json.since !== null || i > 100) return r;
    await new Promise((done) => setTimeout(done, 100));
  }
}

test('GET /api/tokens/burn: running sessions only, with title and account from the board, and what is written is seen', async (t) => {
  const p = place(t);
  p.write(own(SID1), lines(reply([10, 500, 100, 1000]), reply([1, 1], { model: SONNET }), reply([7, 7], { at: NOW - 100 * MIN })));
  p.write(own(SID2), lines(reply([2, 3, 4, 5], { sid: SID2 })));
  p.write(own(OFF), lines(reply([999, 999], { sid: OFF }))); // not running
  const h = await hub(t, p);
  assert.equal((await h.request('GET', '/api/tokens/burn')).status, 401);
  const viewer = h.makeDevice('view'); // any signed-in device
  const r = await burn(h, viewer);
  const { at, since, sessions } = r.json;
  assert.ok(since >= at - 65 * MIN && since <= at - 55 * MIN && since % BURN_STEP_MS === 0, `since ${at - since}`);
  assert.deepEqual(sessions.map((s) => [s.id, s.model, s.input, s.output, s.cacheWrite, s.cacheRead, s.replies]), [
    [SID1, OPUS, 10, 500, 100, 1000, 1], [SID2, OPUS, 2, 3, 4, 5, 1], [SID1, SONNET, 1, 1, 0, 0, 1],
  ]);
  assert.deepEqual([sessions[1].title, sessions[1].account, sessions[1].accountLabel, sessions[1].project], ['Second', 'account3', 'Account 3', 'alpha']);
  assert.ok(!r.text.includes('ghp_abcdefghij'));
  p.add(own(SID2), lines(reply([100, 100], { sid: SID2, at: Date.now() })));
  await new Promise((done) => setTimeout(done, 100));
  const next = await h.as(viewer, 'GET', '/api/tokens/burn');
  assert.equal(next.json.sessions.find((s) => s.id === SID2).output, 103);
});

test('GET /api/tokens/burn: since is null while nothing can be said, and says from when an older count is complete', async (t) => {
  const off = await startHub(t);
  const r = await off.as(off.makeDevice('view'), 'GET', '/api/tokens/burn');
  assert.deepEqual([r.status, r.json.since, r.json.sessions], [200, null, []]);

  const p = place(t);
  p.write(own(SID1), lines(reply([1, 1], { id: 'm1' })));
  await new Promise((resolve) => { // a full count, then the database as an older version has it
    const w = startTokensJob({ op: 'full', file: p.file, claudeDir: p.claudeDir, accounts: [], live: [], commitMs: 1000, sumMs: 0, sliceMs: 1000, rest: 0 });
    w.ref();
    w.on('exit', resolve);
  });
  asBefore(p.file);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-burn-data-'));
  fs.copyFileSync(p.file, path.join(data, 'tokens.db'));
  const started = Date.now();
  const h = await hub(t, p, { sids: [SID1], dataDir: data });
  t.after(() => fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })); // after the hub's own
  const old = await burn(h, h.makeDevice('view'));
  assert.ok(old.json.since >= started && old.json.since <= old.json.at); // not the whole hour: that was never kept
  assert.deepEqual(old.json.sessions, []);
});

test('burn figures are not called complete during the first count, after a failed one, or before a new session is read', async () => {
  const workers = [];
  const startJob = ({ op }) => {
    const w = new EventEmitter();
    w.op = op;
    w.postMessage = () => {};
    workers.push(w);
    return w;
  };
  let clock = NOW;
  const T = { ...loadConfig({}, { dataDir: os.tmpdir(), tokens: { enabled: true, claudeDir: os.tmpdir(), readWaitMs: 30 } }).tokens, file: path.join(os.tmpdir(), 'none.db') };
  const tokens = createTokens(T, { startJob, now: () => clock });
  const row = { t: Math.floor(NOW / BURN_STEP_MS) * BURN_STEP_MS, sid: SID1, model: OPUS, output: 1 };
  const summary = (first) => ({ summary: { first, today: 'x', burn: { from: 0, rows: [row, { ...row, t: row.t - 2 * 3600000 }] } } });
  const end = (w, ...last) => { for (const m of last) w.emit('message', m); w.emit('exit'); };
  let asked = tokens.burn([SID1]);
  workers[0].emit('message', { covered: { at: clock, sids: [SID1] } });
  end(workers[0], summary(true), { done: true });
  let r = await asked;
  assert.deepEqual([r.since, r.rows.length], [null, 1]); // the figures there are, none older than the hour
  workers[0].emit('message', summary(false));
  r = await tokens.burn([SID1]);
  assert.ok(r.since !== null);
  clock += 1000;
  asked = tokens.burn([SID1, SID2]); // a session that started since: read first
  assert.equal(workers.length, 2);
  end(workers[1], { failed: 'EACCES' });
  r = await asked;
  assert.equal(r.since, null);
  tokens.stop();
});
