// GET /api/project, /api/day and /api/waste on invented histories in temp folders: figures worked out by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startHub } from './helpers.js';
import { TokenStore, dayOf } from '../../src/tokens-store.js';
import { queryTokens } from '../../src/tokens-query.js';
import { dayBounds } from '../../src/day-report.js';
import { listHistories, findHistory, lookAtSession, editedFiles } from '../../src/sessions/index.js';
import { folderKey } from '../../src/sessions/transcript.js';

process.env.TZ = 'Europe/London'; // clocks go back on 2026-10-25: a day of 25 hours

const HOUR = 3600000;
const DAY = 24 * HOUR;
const OPUS = 'claude-opus-5-6';
const SONNET = 'claude-sonnet-5-6';
const SECRET = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
const sid = (n) => `${String(n).repeat(8).slice(0, 8)}-0000-4000-8000-000000000000`;

let serial = 0;
/** One reply's line; `use` = [input, output, cacheWrite, cacheRead]. */
const reply = (at, use = [1, 1, 0, 0], { id = `msg_${++serial}`, session, cwd, model = OPUS, content = [{ type: 'text', text: 'done' }] } = {}) => ({
  type: 'assistant', sessionId: session, cwd, timestamp: new Date(at).toISOString(),
  message: { id, model, content, usage: { input_tokens: use[0], output_tokens: use[1], cache_creation_input_tokens: use[2], cache_read_input_tokens: use[3] } },
});
const title = (t) => ({ type: 'custom-title', customTitle: t });
const tool = (id, name, input) => ({ type: 'tool_use', id, name, input });
const failedResult = (at, id) => ({ type: 'user', timestamp: new Date(at).toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true }] } });

/** Temp `claudeDir`, work folders, and a way to write histories there. */
function world(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-reports-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const claudeDir = path.join(dir, 'claude');
  fs.mkdirSync(path.join(claudeDir, 'projects'), { recursive: true });
  const written = [];
  return {
    dir, claudeDir, written,
    folder(...parts) {
      const f = path.join(dir, 'work', ...parts);
      fs.mkdirSync(f, { recursive: true });
      return f;
    },
    /** `lines` without session and folder; the file's time is that of its last dated line. */
    history(session, cwd, lines, { agent } = {}) {
      const top = path.join(claudeDir, 'projects', folderKey(cwd));
      const file = agent ? path.join(top, session, 'subagents', `agent-${agent}.jsonl`) : path.join(top, `${session}.jsonl`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, lines.map((o) => `${JSON.stringify(o.timestamp ? { ...o, sessionId: o.sessionId || session, cwd: o.cwd || cwd } : o)}\n`).join(''));
      const last = Math.max(...lines.map((o) => Date.parse(o.timestamp || '') || 0));
      fs.utimesSync(file, new Date(last), new Date(last));
      written.push(file);
      return file;
    },
    async count(file, { since = null } = {}) {
      const s = new TokenStore(file);
      const rel = (f) => path.relative(path.join(claudeDir, 'projects'), f).replace(/\\/g, '/');
      for (const f of written) await s.countFile(f, rel(f));
      s.setMeta('firstDone', Date.now());
      s.setMeta('completeSince', since ?? Date.now() - 400 * DAY);
      s.commit();
      s.close();
    },
  };
}

/** A hub on that world, reading with the real code. */
async function hub(t, w, { live = [], count = true, now, since } = {}) {
  const sessions = {
    scanSessions: async () => ({ generatedAt: Date.now(), sessions: live }),
    readMessages: async () => [],
    listHistories: (o) => listHistories({ ...o, claudeDir: w.claudeDir }),
    findHistory: (id) => findHistory(id, { claudeDir: w.claudeDir }),
    lookAtSession, editedFiles,
  };
  const h = await startHub(t, { sessions, now, overrides: { tokens: count ? { enabled: true, claudeDir: w.claudeDir, firstMs: HOUR } : { enabled: false } } });
  if (count) await w.count(path.join(h.config.dataDir, 'tokens.db'), { since });
  const view = h.makeDevice('view');
  return { h, view, get: (p) => h.as(view, 'GET', p) };
}

test('project: worktrees count under the main folder, two folders of one name are told apart', async (t) => {
  const w = world(t);
  const one = w.folder('one', 'alpha');
  const two = w.folder('two', 'alpha');
  const tree = w.folder('one', 'alpha', '.claude', 'worktrees', 'side-job');
  const now = Date.now();
  w.history(sid(1), one, [title(`First ${SECRET}`), reply(now - 2 * DAY, [10, 20, 30, 40], {
    content: [tool('w1', 'mcp__x__wrap_up', { recap: 'older recap' }), { type: 'text', text: 'last words' }],
  })]);
  w.history(sid(2), tree, [title('Side'), reply(now - DAY, [1, 2, 3, 4], { content: [tool('w2', 'wrap_up', { recap: `newest recap ${SECRET}` })] })]);
  w.history(sid(3), two, [title('Other alpha'), reply(now - HOUR, [100, 200, 300, 400])]);
  w.history(sid(4), one, [title('Long ago'), reply(now - 9 * DAY, [5, 5, 5, 5])]);
  w.history(sid(5), one, [title('Running'), reply(now - HOUR, [0, 7, 0, 0])]);
  fs.writeFileSync(path.join(one, 'HANDOFF.md'), 'state');
  const { get, h } = await hub(t, w, { live: [{ id: sid(5), cwd: one, project: 'alpha', lastActivityAt: now - HOUR }] });

  assert.equal((await h.request('GET', '/api/project?name=alpha')).status, 401);
  const both = await get('/api/project?name=alpha');
  assert.equal(both.status, 409);
  assert.equal(both.json.error, 'ambiguous_project');
  assert.deepEqual(both.json.names, [`alpha (${path.dirname(one)})`, `alpha (${path.dirname(two)})`]);

  // the names are those of /api/tokens
  const tokens = (await get('/api/tokens')).json.ranges.week.projects.map((p) => p.label);
  assert.deepEqual(tokens.sort(), both.json.names);

  const r = (await get(`/api/project?name=${encodeURIComponent(both.json.names[0])}`)).json;
  assert.equal(r.project, both.json.names[0]);
  assert.equal(r.folder, one);
  assert.deepEqual(r.live, [sid(5)]);
  assert.deepEqual(r.ended.map((e) => e.id), [sid(2), sid(1)]); // the running and the 9 days old one are not in it
  assert.equal(r.ended[1].lastText, 'last words');
  assert.equal(r.recap.sessionId, sid(2));
  assert.match(r.recap.text, /^newest recap /);
  // this week: sessions 1, 2 and 5, not the 9 days old one and not the other alpha
  assert.deepEqual(r.tokens.week, { input: 11, output: 29, cacheWrite: 33, cacheRead: 44, replies: 3 });
  assert.equal(r.handoff.at, Math.round(fs.statSync(path.join(one, 'HANDOFF.md')).mtimeMs));
  assert.equal(JSON.stringify(r).includes(SECRET), false);

  // the board names a worktree's session after the worktree
  assert.equal((await get('/api/project?name=side-job')).json.project, both.json.names[0]);
  for (const [query, status, code] of [['?name=nothing', 404, 'unknown_project'], ['', 400, 'bad_name'], ['?name=', 400, 'bad_name'], [`?name=${'x'.repeat(301)}`, 400, 'bad_name']]) {
    const bad = await get(`/api/project${query}`);
    assert.deepEqual([bad.status, bad.json.error], [status, code], query);
  }
});

test('project without the token count: tokens null, the rest from the histories', async (t) => {
  const w = world(t);
  const beta = w.folder('beta');
  w.history(sid(1), beta, [title('Only'), reply(Date.now() - DAY)]);
  const { get } = await hub(t, w, { count: false });
  const r = (await get('/api/project?name=BETA')).json;
  assert.deepEqual([r.project, r.folder, r.tokens, r.handoff, r.recap, r.ended.length], ['beta', beta, null, null, null, 1]);
});

test('day: the 25 hour day the clocks go back, with finished, live, files, tokens and answers', async (t) => {
  const from = new Date(2026, 9, 25).getTime();
  const to = new Date(2026, 9, 26).getTime();
  assert.equal(to - from, 25 * HOUR);
  const w = world(t);
  const alpha = w.folder('alpha');
  const beta = w.folder('beta');
  const edit = (n, file) => tool(`e${n}`, 'Edit', { file_path: path.join(alpha, file) });
  // ended half an hour after the day began; one edit the day before does not count, one failed, one file twice
  w.history(sid(1), alpha, [title(`Early ${SECRET}`),
    reply(from - HOUR, [9, 9, 9, 9], { content: [edit(0, 'yesterday.js')] }),
    reply(from + HOUR / 2, [1, 2, 3, 4], { content: [edit(1, 'a.js'), edit(2, 'A.js'), edit(3, 'broken.js'), tool('r', 'wrap_up', { recap: 'did a' })] }),
    failedResult(from + HOUR / 2, 'e3')]);
  w.history(sid(1), alpha, [reply(from + HOUR / 2, [0, 10, 0, 0], { content: [edit(4, 'agent.js')] })], { agent: 'x' });
  // ended 24 hours and a half after it began: still the same day
  w.history(sid(2), alpha, [title('Late'), reply(from + 24.5 * HOUR, [10, 20, 30, 40], { content: [edit(5, 'a.js'), edit(6, 'b.js')] })]);
  // ended just after it
  w.history(sid(3), alpha, [title('Next day'), reply(to + 60000)]);
  // worked that day, went on the next one
  w.history(sid(4), beta, [title('Went on'), reply(from + 2 * HOUR, [5, 6, 7, 8], { model: SONNET }), reply(to + HOUR, [100, 100, 100, 100])]);
  // running now, worked that day
  w.history(sid(5), beta, [title('Running'), reply(from + 3 * HOUR, [1, 1, 1, 1])]);
  const clock = new Date(2026, 9, 27, 12).getTime();
  const { get, h } = await hub(t, w, { now: () => clock, live: [{ id: sid(5), cwd: beta, lastActivityAt: clock }] });

  const real = h.hub.audit.now;
  for (const [at, event] of [[from - 1, 'reply_queued'], [from, 'reply_queued'], [from + HOUR, 'prompt_decided'], [to - 1, 'reply_due'], [to, 'reply_queued'], [from + 5, 'login_ok']]) {
    h.hub.audit.now = () => at;
    h.hub.audit.append(event);
  }
  h.hub.audit.now = real;

  const r = (await get('/api/day?date=2026-10-25')).json;
  assert.equal(r.date, '2026-10-25');
  assert.equal(r.answers, 3);
  assert.deepEqual(r.projects.map((p) => p.project), ['alpha', 'beta']);
  const [a, b] = r.projects;
  assert.deepEqual(a.finished.map((f) => [f.id, f.endedAt]), [[sid(2), from + 24.5 * HOUR], [sid(1), from + HOUR / 2]]);
  assert.equal(a.finished[1].recap.text, 'did a');
  assert.deepEqual(a.live, []);
  assert.equal(a.files, 3); // a.js (also as A.js and by session 2), agent.js, b.js
  assert.deepEqual(a.tokens, { input: 11, output: 32, cacheWrite: 33, cacheRead: 44, replies: 3 });
  assert.deepEqual(b.finished, []);
  assert.deepEqual(b.live, [sid(5)]);
  assert.equal(b.files, 0);
  assert.deepEqual(b.tokens, { input: 6, output: 7, cacheWrite: 8, cacheRead: 9, replies: 2 });
  assert.equal(JSON.stringify(r).includes(SECRET), false);

  assert.deepEqual((await get('/api/day?date=2026-10-20')).json, { date: '2026-10-20', projects: [], answers: 0 });
  for (const date of ['2026-10-28', '2026-09-26', '2026-10-32', '2026-02-29', 'yesterday', '', '2026-10-25x']) {
    const bad = await get(`/api/day?date=${date}`);
    assert.deepEqual([bad.status, bad.json.error], [400, 'bad_date'], date);
  }
  assert.equal((await get('/api/day?date=2026-09-27')).status, 200); // 30 days back
  assert.equal((await get('/api/day')).json.date, '2026-10-27');
  // the spring day has 23 hours
  const spring = dayBounds('2026-03-29', new Date(2026, 3, 1).getTime());
  assert.equal(spring.to - spring.from, 23 * HOUR);
});

test('day: files and tokens are null where they are not known, never a part', async (t) => {
  const w = world(t);
  const alpha = w.folder('alpha');
  const at = new Date(Date.now() - 2 * DAY);
  at.setHours(12, 0, 0, 0);
  const noon = at.getTime();
  // more than 4 MB, all of it later than the day's start: its beginning is not reached
  const big = [title('Big'), reply(noon - 1000, [1, 1, 1, 1], { content: [tool('e', 'Edit', { file_path: 'x' })] })];
  for (let i = 0; i < 45; i++) big.push({ type: 'user', timestamp: new Date(noon).toISOString(), message: { content: 'x'.repeat(100_000) } });
  big.push(reply(noon));
  w.history(sid(1), alpha, big);
  const date = dayOf(noon);
  await t.test('too large', async (tt) => {
    const { get } = await hub(tt, w);
    const [p] = (await get(`/api/day?date=${date}`)).json.projects;
    assert.deepEqual([p.files, p.finished.length, p.tokens.replies], [null, 1, 2]);
  });
  await t.test('no count, or not complete back to that day', async (tt) => {
    for (const options of [{ count: false }, { since: Date.now() }]) {
      const { get } = await hub(tt, w, options);
      const [p] = (await get(`/api/day?date=${date}`)).json.projects;
      assert.deepEqual([p.files, p.tokens, p.finished.length], [null, null, 1]);
    }
  });
});

test('waste: long contexts, replies after a rest, workers; nothing counted twice', async (t) => {
  const w = world(t);
  const alpha = w.folder('alpha');
  const t0 = Date.now() - 2 * DAY;
  const big = (at, id, cw = 150_000) => reply(at, [10, 1, cw, 20], { id });
  const first = big(t0, 'm1');
  const woke = big(t0 + 2 * HOUR, 'm2');
  w.history(sid(1), alpha, [title(`Worker ${SECRET}`), first, woke, woke, // one reply on two lines
    big(t0 + 2.5 * HOUR, 'm3'), // no rest
    big(t0 + 4 * HOUR, 'm4', 100_000), // not over 100,000
    big(t0 + 5 * HOUR + 1, 'm5', 120_000)]);
  // a resumed copy repeats the first two and then wakes once itself
  w.history(sid(2), alpha, [title('Resumed'), { ...first, sessionId: sid(1) }, { ...woke, sessionId: sid(1) }, big(t0 + 8 * HOUR, 'm6', 200_000)]);
  w.history(sid(3), alpha, [title('Small'), reply(t0, [1, 50, 2, 3], { model: SONNET })]);
  const { get, h } = await hub(t, w);
  const db = path.join(h.config.dataDir, 'tokens.db');
  const s = new TokenStore(db);
  s.noteParents([{ sid: sid(1), parent: sid(3) }, { sid: sid(3), parent: sid(2) }, { sid: sid(2), parent: null }]);
  s.commit();
  s.close();

  const r = (await get('/api/waste?days=7')).json;
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0); midnight.setDate(midnight.getDate() - 6);
  assert.equal(r.since, midnight.getTime());
  // session 2 has only m6: (10+200000+20)/1; session 1: m1..m5, (5*30 + 150000*3 + 100000 + 120000) / 5; session 3: 6
  assert.deepEqual(r.long.map((x) => [x.sessionId, x.tokens, x.replies]), [[sid(2), 200_030, 1], [sid(1), 134_030, 5], [sid(3), 6, 1]]);
  assert.deepEqual(r.wakes.map((x) => [x.sessionId, x.tokens, x.replies, x.at]), [[sid(1), 270_000, 2, t0 + 5 * HOUR + 1], [sid(2), 200_000, 1, t0 + 8 * HOUR]]);
  // session 2 has no known parent, session 3 is no Opus
  assert.deepEqual(r.models.map((x) => [x.sessionId, x.model, x.tokens, x.replies]), [[sid(1), OPUS, 5, 5]]);
  assert.equal(r.long[1].project, 'alpha');
  assert.match(r.long[1].title, /^Worker /);
  assert.equal(JSON.stringify(r).includes(SECRET), false);
  for (const days of ['0', '31', 'x', '']) {
    const bad = await get(`/api/waste?days=${days}`);
    assert.deepEqual([bad.status, bad.json.error], [400, 'bad_days'], days);
  }
});

test('wakes: read in two goes, the same as in one; a database without the new tables still opens', async (t) => {
  const w = world(t);
  const alpha = w.folder('alpha');
  const t0 = Date.now() - DAY;
  const file = w.history(sid(1), alpha, [reply(t0, [1, 1, 200_000, 1], { id: 'a' })]);
  const db = path.join(w.dir, 'tokens.db');
  const rel = `${folderKey(alpha)}/${sid(1)}.jsonl`;
  const open = async (run) => {
    const s = new TokenStore(db);
    try { await run(s); s.commit(); } finally { s.close(); }
  };
  const append = (at, id) => {
    fs.appendFileSync(file, `${JSON.stringify({ ...reply(at, [1, 1, 200_000, 1], { id }), sessionId: sid(1), cwd: alpha })}\n`);
  };
  const wakes = () => queryTokens(db, 'waste', { from: dayOf(t0, 1), fromMs: t0 - DAY }).wakes.map((x) => [x.tokens, x.replies]);

  await open((s) => s.countFile(file, rel));
  append(t0 + 2 * HOUR, 'b');
  await open((s) => s.countFile(file, rel));
  assert.deepEqual(wakes(), [[200_000, 1]]);
  const totals = () => queryTokens(db, 'project', { from: dayOf(t0, 1) }).rows.map((r) => [r.input, r.replies]);
  assert.deepEqual(totals(), [[2, 2]]);

  // as an older hub leaves it: none of the new tables
  const old = new DatabaseSync(db);
  old.exec("DROP TABLE wakes; DROP TABLE wakefiles; DROP TABLE parents; DELETE FROM meta WHERE k IN ('wakeFrom','wakeMark')");
  old.close();
  const bare = queryTokens(db, 'waste', { from: dayOf(t0, 1), fromMs: t0 - DAY });
  assert.deepEqual([bare.wakes, bare.models, bare.wakeFrom, bare.long.length], [[], [], null, 1]);

  // the newer hub again: complete from now, and the reply before the next one is read back from the history
  const before = Date.now();
  append(t0 + 5 * HOUR, 'c');
  await open((s) => s.countFile(file, rel));
  assert.ok(queryTokens(db, 'waste', { from: dayOf(t0), fromMs: t0 }).wakeFrom >= before);
  assert.deepEqual(wakes(), [[200_000, 1]]);
  assert.deepEqual(totals(), [[3, 3]]);
});

test('wakes: a copy counted first gives the wake back to the original, once', async (t) => {
  const w = world(t);
  const alpha = w.folder('alpha');
  const t0 = Date.now() - DAY;
  const lines = [reply(t0, [1, 1, 200_000, 1], { id: 'a' }), reply(t0 + 2 * HOUR, [1, 1, 200_000, 1], { id: 'b' })];
  const original = w.history(sid(1), alpha, lines);
  await new Promise((r) => setTimeout(r, 30)); // the copy's history is made later
  const copy = w.history(sid(2), alpha, lines);
  const db = path.join(w.dir, 'tokens.db');
  const s = new TokenStore(db);
  for (const [f, id] of [[copy, sid(2)], [original, sid(1)]]) await s.countFile(f, `${folderKey(alpha)}/${id}.jsonl`);
  s.commit();
  s.close();
  const got = queryTokens(db, 'waste', { from: dayOf(t0, 1), fromMs: t0 - DAY });
  assert.deepEqual(got.wakes.map((x) => [x.sid, x.tokens, x.replies]), [[sid(1), 200_000, 1]]);
});
