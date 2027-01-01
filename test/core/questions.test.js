// Questions of the sessions (src/questions.js), orders and the queue (src/orders.js), and their routes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startHub, SID1, SID2 } from './helpers.js';
import { loadConfig, PROJECT_ROOT } from '../../src/config.js';
import { createQuestions } from '../../src/questions.js';
import { ordersOf, ticketsAt } from '../../src/orders.js';

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(40, 7)]);
const sec = () => Date.now() / 1000;
const ask = (id, more = {}) => ({ do: 'ask', id, at: sec() - 60, session: SID1, link: SID1, project: 'my game', text: 'Which one?', choices: ['Red', 'Blue'], pictures: [], ...more });
const jsonl = (list) => list.map((x) => (typeof x === 'string' ? x : JSON.stringify(x)) + '\n').join('');

async function setup(t, { asks = [], answers = null, made = true, questions = {}, warn } = {}) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ask-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const link = path.join(base, 'link'), dir = path.join(link, 'questions');
  if (made) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'questions.jsonl'), jsonl(asks));
    if (answers !== null) fs.writeFileSync(path.join(dir, 'answers.jsonl'), answers);
  }
  const h = await startHub(t, { warn, overrides: { questions: { dir, ...questions }, orders: { dir: path.join(link, 'orders'), queue: path.join(link, 'queue.json') } } });
  const file = path.join(dir, 'answers.jsonl');
  const add = (row) => fs.appendFileSync(path.join(dir, 'questions.jsonl'), jsonl([row]));
  return { h, base, link, dir, file, add, saved: () => { try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } } };
}
const answer = (h, dev, id, body) => h.as(dev, 'POST', `/api/questions/${id}/answer`, { body });

test('the list: open ones first, hidden characters out, secrets masked, damaged and odd lines skipped', async (t) => {
  const key = 'sk-ant-abcdefgh' + '12345678';
  const { h } = await setup(t, { asks: [
    ask('aaaaa1', { text: `<b>Which</b>\u202E one? ${key}`, until_then: `I go on with ${key}`, pictures: [`D:/x/${key}.png`] }),
    '{"do":"ask","id":"aaaaa2","text":', 'null', '[1]', '7', '',
    ask('aaaaa1', { text: 'the same id again' }),
    ask('../../x'), ask('AAAAA3'), ask('aaaaa3', { text: '' }), ask('aaaaa4', { choices: ['ok', 5] }), ask('aaaaa5', { choices: 'no list' }), ask('aaaaa6', { text: { a: 1 } }),
    ask('bbbbb1', { choices: undefined, session: 'x y<', at: 'now', project: null }),
    ask('bbbbb2'), ask('bbbbb3'),
    { do: 'withdraw', id: 'bbbbb3', at: sec(), session: SID2 }, // not its own
    { do: 'withdraw', id: 'bbbbb2', at: sec(), session: SID1 },
    ask('bbbbb4'),
  ], answers: jsonl([{ id: 'bbbbb4', at: sec(), choice: 2, text: `darker ${key}` }, { id: 'bbbbb2', at: sec(), choice: 1, text: '' }, 'broken', { id: 'aaaaa1', choice: 1 }]) });
  const view = h.makeDevice('view');
  const r = await h.as(view, 'GET', '/api/questions');
  assert.equal(r.status, 200);
  assert.equal(r.json.on, true);
  assert.deepEqual(r.json.questions.map((q) => [q.id, q.state]), [['aaaaa1', 'open'], ['bbbbb1', 'open'], ['bbbbb3', 'open'], ['bbbbb4', 'answered']]);
  const [q, odd] = r.json.questions, done = r.json.questions[3];
  assert.equal(q.text, '<b>Which</b> one? [redacted]');
  assert.equal(q.session, SID1);
  assert.ok(Math.abs(q.at - Date.now()) < 120000);
  assert.ok(!r.text.includes(key));
  assert.ok(!r.text.includes('D:/x'), 'a path never leaves the hub');
  assert.deepEqual([odd.session, odd.at, odd.project, odd.choices], [null, null, null, []]);
  assert.deepEqual([done.answer.choice, done.answer.text], [2, 'darker [redacted]']);
});

test('an answer: one line in the file, a line in the log without the text, gone from the open ones', async (t) => {
  const { h, saved } = await setup(t, { asks: [ask('aaaaa1'), ask('aaaaa2'), ask('aaaaa3', { choices: [] })], answers: '{"id":"ffffff","at":1,"cho' });
  const dev = h.makeDevice('answer');
  assert.equal((await answer(h, dev, 'aaaaa1', { choice: 2, text: ' but darker\nplease ' })).status, 200);
  assert.equal((await answer(h, dev, 'aaaaa3', { text: 'free words \ud83d' })).status, 200);
  const lines = saved().split('\n');
  assert.equal(lines.length, 4, 'the cut-off line, two answers, an empty end');
  const a = JSON.parse(lines[1]), b = JSON.parse(lines[2]);
  assert.deepEqual([a.id, a.choice, a.text, Object.keys(a).length], ['aaaaa1', 2, 'but darker\nplease', 4]);
  assert.ok(Math.abs(a.at - sec()) < 30, 'seconds');
  assert.deepEqual([b.id, b.choice], ['aaaaa3', null]);
  assert.ok(b.text.isWellFormed());
  const list = (await h.as(dev, 'GET', '/api/questions')).json.questions;
  assert.deepEqual(list.map((q) => [q.id, q.state]), [['aaaaa2', 'open'], ['aaaaa3', 'answered'], ['aaaaa1', 'answered']].sort((x, y) => (x[1] === 'open' ? -1 : y[1] === 'open' ? 1 : 0)));
  const log = fs.readFileSync(path.join(h.dir, 'data', 'audit.log'), 'utf8');
  const line = log.split('\n').find((x) => x.includes('question_answered'));
  assert.ok(line.includes('aaaaa1') && line.includes(dev.id));
  assert.ok(!log.includes('darker') && !log.includes('free words'));
});

test('refused answers write nothing', async (t) => {
  const { h, saved, add } = await setup(t, { asks: [ask('aaaaa1'), ask('aaaaa2', { choices: [] })] });
  const dev = h.makeDevice('control');
  for (const [id, body, status, code] of [
    ['aaaaa1', {}, 400, 'empty'], ['aaaaa1', { choice: null, text: '' }, 400, 'empty'], ['aaaaa1', { text: '   ' }, 400, 'empty'],
    ['aaaaa1', { choice: 0 }, 400, 'bad_choice'], ['aaaaa1', { choice: 3 }, 400, 'bad_choice'], ['aaaaa1', { choice: 1.5 }, 400, 'bad_choice'], ['aaaaa1', { choice: '1' }, 400, 'bad_choice'], ['aaaaa1', { choice: [1] }, 400, 'bad_choice'],
    ['aaaaa2', { choice: 1 }, 400, 'bad_choice'], ['aaaaa1', { choice: 1, text: 5 }, 400, 'bad_request'], ['aaaaa1', { choice: 1, text: 'a\0b' }, 400, 'bad_request'],
    ['aaaaa1', { text: 'x'.repeat(1501) }, 400, 'too_long'], ['cccccc', { choice: 1 }, 404, 'unknown_question'], ['ABCDEF', { choice: 1 }, 404, 'not_found'], ['aaaaa11', { choice: 1 }, 404, 'not_found'],
  ]) {
    const r = await answer(h, dev, id, body);
    assert.deepEqual([r.status, r.json.error], [status, code], JSON.stringify(body));
  }
  add({ do: 'withdraw', id: 'aaaaa1', at: sec(), session: SID1 }); // while the page still shows it
  const r = await answer(h, dev, 'aaaaa1', { choice: 1 });
  assert.deepEqual([r.status, r.json.error], [409, 'withdrawn']);
  assert.equal(saved(), null);
});

test('two answers at the same moment: one wins, a later one is told it was answered', async (t) => {
  const { h, saved } = await setup(t, { asks: [ask('aaaaa1')] });
  const a = h.makeDevice('answer', 'A'), b = h.makeDevice('control', 'B');
  const rs = await Promise.all([1, 2, 1, 2, 1, 2].map((choice, i) => answer(h, i % 2 ? a : b, 'aaaaa1', { choice })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409, 409, 409, 409, 409]);
  assert.ok(rs.every((r) => r.status === 200 || r.json.error === 'answered'));
  assert.equal(saved().trim().split('\n').length, 1);
  assert.equal((await answer(h, b, 'aaaaa1', { choice: 1 })).status, 409);
});

test('who may: signed in, role answer, own CSRF token, screen not locked; no operator and no hook', async (t) => {
  const { h, saved, dir } = await setup(t, { asks: [ask('aaaaa1', { pictures: ['PIC'] })] });
  fs.writeFileSync(path.join(dir, 'a.png'), PNG);
  fs.writeFileSync(path.join(dir, 'questions.jsonl'), jsonl([ask('aaaaa1', { pictures: [path.join(dir, 'a.png')] })]));
  const url = '/api/questions/aaaaa1/answer', pic = '/api/questions/aaaaa1/pictures/1', body = { choice: 1 };
  const view = h.makeDevice('view'), dev = h.makeDevice('answer');
  assert.equal((await answer(h, view, 'aaaaa1', body)).status, 403);
  assert.equal((await h.as(view, 'GET', pic)).status, 200);
  assert.equal((await h.request('POST', url, { body })).status, 401);
  assert.equal((await h.request('GET', pic)).status, 401);
  assert.equal((await h.request('GET', '/api/questions')).status, 401);
  assert.equal((await h.as(dev, 'POST', url, { body, headers: { 'X-CSRF-Token': 'x' } })).status, 403);
  assert.equal((await h.as(dev, 'POST', url, { body, headers: { Origin: 'http://evil.example' } })).status, 403);
  assert.equal((await h.as(dev, 'POST', url, { body, headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await h.as(dev, 'GET', pic, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  for (const p of ['/op/questions/aaaaa1/answer', '/hook/questions/aaaaa1/answer', '/op' + url, '/hook' + url]) assert.equal((await h.op('POST', p, { body })).status, 404);
  assert.equal((await h.op('POST', url, { body })).status, 403, "the operator's key opens no page route");
  assert.equal((await h.op('POST', url, { body, headers: { Origin: `http://127.0.0.1:${h.port}` } })).status, 401);
  assert.equal((await h.as(dev, 'POST', '/api/screen/lock')).status < 300, true);
  assert.deepEqual([(await answer(h, dev, 'aaaaa1', body)).status, (await h.as(dev, 'GET', pic)).status, (await h.as(dev, 'GET', '/api/questions')).status, (await h.as(dev, 'GET', '/api/orders')).status], [423, 423, 423, 423]);
  assert.equal(saved(), null);
});

test('pictures: only those of the question, by ending and by first bytes, plain files on this PC', async (t) => {
  const { h, base, dir } = await setup(t);
  const at = (n, data) => { const f = path.join(base, n); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f; };
  const good = at('pics/good one.png', PNG);
  const gif = at('pics/b.GIF', Buffer.from('GIF89a' + 'x'.repeat(20))), jpg = at('pics/c.jpeg', Buffer.from('ffd8ffe000104a464946', 'hex')), webp = at('pics/d.webp', Buffer.from('RIFF1234WEBPVP8 ....'));
  const bad = {
    fakeEnding: at('pics/e.png', 'password=hunter2 this is text'), wrongKind: at('pics/f.jpg', PNG), noEnding: at('pics/g', PNG), svg: at('pics/h.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>'), empty: at('pics/i.png', ''),
    folder: (() => { const f = path.join(base, 'pics', 'j.png'); fs.mkdirSync(f); return f; })(), missing: path.join(base, 'pics', 'k.png'), huge: at('pics/l.png', PNG),
    relative: 'pics/good one.png', network: '\\\\127.0.0.1\\c$\\x.png', network2: '//127.0.0.1/c$/x.png', device: '\\\\?\\' + good, stream: good + ':x.png', number: 5, control: good + '\n',
  };
  fs.truncateSync(bad.huge, 21 * 1024 * 1024);
  const secret = at('secret/s.png', PNG);
  fs.symlinkSync(path.dirname(secret), path.join(base, 'pics', 'way'), 'junction');
  bad.junction = path.join(base, 'pics', 'way', 's.png');
  try { fs.symlinkSync(secret, path.join(base, 'pics', 'm.png'), 'file'); bad.link = path.join(base, 'pics', 'm.png'); } catch (err) {
    if (err.code !== 'EPERM') throw err;
    t.diagnostic('a link to a file was not tried: this account may not make one (the junction above was)');
  }
  const names = Object.keys(bad);
  fs.writeFileSync(path.join(dir, 'questions.jsonl'), jsonl([ask('aaaaa1', { pictures: [good.replaceAll('\\', '/'), gif, jpg, webp] }), ask('aaaaa2', { pictures: names.map((n) => bad[n]) }), ask('aaaaa3', { pictures: 'x' }), ask('aaaaa4', { pictures: [good] }), { do: 'withdraw', id: 'aaaaa4', at: 1, session: SID1 }]));
  const dev = h.makeDevice('view'), get = (id, n) => h.as(dev, 'GET', `/api/questions/${id}/pictures/${n}`);
  const r = await get('aaaaa1', 1);
  assert.equal(r.status, 200);
  assert.deepEqual([r.headers['content-type'], r.headers['x-content-type-options'], r.headers['content-length'], r.headers['cache-control']], ['image/png', 'nosniff', String(PNG.length), 'no-store']);
  assert.ok(r.text.endsWith('\x07'.repeat(40)));
  assert.deepEqual(await Promise.all([2, 3, 4].map(async (n) => (await get('aaaaa1', n)).headers['content-type'])), ['image/gif', 'image/jpeg', 'image/webp']);
  for (const [i, n] of names.entries()) { const x = await get('aaaaa2', i + 1); assert.deepEqual([n, x.status, x.json?.error], [n, 404, 'no_picture']); }
  for (const [id, n] of [['aaaaa1', 5], ['aaaaa1', 99], ['aaaaa3', 1], ['aaaaa4', 1], ['bbbbbb', 1], ['aaaaa1', 0], ['aaaaa1', '01'], ['aaaaa1', 100], ['aaaaa1', '1.png']]) assert.equal((await get(id, n)).status, 404, id + ' ' + n);
  for (const n of ['..', '%2e%2e']) assert.equal((await get('aaaaa1', n)).status, 400, n);
  assert.equal((await h.as(dev, 'GET', `/api/questions/aaaaa1/pictures/99?path=${encodeURIComponent(good)}`)).status, 404);
  const list = (await h.as(dev, 'GET', '/api/questions')).json.questions;
  assert.deepEqual(list[0].pictures, ['good one.png', 'b.GIF', 'c.jpeg', 'd.webp']);
});

test('no folder: not shown and nothing made; it is announced once the folder is there', async (t) => {
  const { h, link, dir } = await setup(t, { made: false });
  const dev = h.makeDevice('control');
  assert.deepEqual((await h.as(dev, 'GET', '/api/questions')).json, { on: false, questions: [] });
  assert.deepEqual((await h.as(dev, 'GET', '/api/orders')).json, { on: false, projects: [], queue: [] });
  assert.equal((await answer(h, dev, 'aaaaa1', { choice: 1 })).status, 404);
  assert.equal(fs.existsSync(link), false);
  fs.mkdirSync(dir, { recursive: true });
  assert.deepEqual((await h.as(dev, 'GET', '/api/questions')).json, { on: true, questions: [] });
  assert.deepEqual(fs.readdirSync(dir), ['page.json']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'page.json'), 'utf8')).version, JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8')).version);
});

test('at the start page.json is written when the folder is there; a link in its place, or for the answers, is left alone', async (t) => {
  const { dir } = await setup(t, { asks: [] });
  assert.ok(fs.existsSync(path.join(dir, 'page.json')));
  const other = path.join(dir, 'other.txt');
  fs.writeFileSync(other, 'mine\n');
  fs.linkSync(other, path.join(dir, 'answers.jsonl'));
  fs.writeFileSync(path.join(dir, 'questions.jsonl'), jsonl([ask('aaaaa1')]));
  const q = createQuestions({ dir, fileBytes: 1e6, pictureBytes: 1e6 });
  assert.throws(() => q.answer('aaaaa1', { choice: 1, text: '' }), { status: 503 });
  assert.equal(fs.readFileSync(other, 'utf8'), 'mine\n');
});

test('page.json goes when the hub stops, and only its own: another text or a link in its place stays', async (t) => {
  const a = await setup(t, { asks: [ask('aaaaa1')] }), page = (x) => path.join(x.dir, 'page.json');
  assert.ok(fs.existsSync(page(a)));
  const dev = a.h.makeDevice('view');
  await a.h.as(dev, 'GET', '/api/questions');
  a.h.hub.shutdown();
  assert.ok(!fs.existsSync(page(a)), 'sessions are still told that the owner sees their questions');
  const b = await setup(t, { asks: [] });
  fs.writeFileSync(page(b), '{"version":"9.9.9"}\n'); // another hub stands there by now
  b.h.hub.shutdown();
  assert.equal(fs.readFileSync(page(b), 'utf8'), '{"version":"9.9.9"}\n');
  const said = [], c = await setup(t, { asks: [], warn: (m) => said.push(m) }), own = fs.readFileSync(page(c), 'utf8'), other = path.join(c.base, 'other.json');
  fs.rmSync(page(c)); fs.mkdirSync(other); fs.symlinkSync(other, page(c), 'junction');
  c.h.hub.shutdown();
  assert.ok(fs.lstatSync(page(c)).isSymbolicLink() && own.includes('version'));
  assert.ok(said.some((m) => /page\.json for the questions was not taken away/.test(m)), said.join());
});

test('huge or broken files: said, never answered into, and the hub goes on', async (t) => {
  const { h, dir, saved } = await setup(t, { asks: [ask('aaaaa1')], questions: { fileBytes: 20000 } });
  const dev = h.makeDevice('answer'), f = path.join(dir, 'questions.jsonl');
  fs.appendFileSync(f, 'x'.repeat(30000));
  assert.deepEqual((await h.as(dev, 'GET', '/api/questions')).json, { on: true, questions: [], trouble: 'too_big' });
  assert.deepEqual([(await answer(h, dev, 'aaaaa1', { choice: 1 })).status, saved()], [503, null]);
  fs.rmSync(f);
  fs.mkdirSync(f);
  assert.equal((await h.as(dev, 'GET', '/api/questions')).json.trouble, 'unreadable');
  assert.equal((await h.as(dev, 'GET', '/api/questions/aaaaa1/pictures/1')).status, 503);
  fs.rmdirSync(f);
  fs.writeFileSync(f, Buffer.concat([Buffer.from([0xff, 0xfe, 0, 10]), Buffer.from(jsonl([ask('aaaaa1', { text: 'long '.repeat(3000) })]))]));
  const q = (await h.as(dev, 'GET', '/api/questions')).json.questions[0];
  assert.ok(q.text.length <= 4000 && q.text.endsWith('…'));
  fs.writeFileSync(f, jsonl(Array.from({ length: 90 }, (_, i) => ask(i.toString(16).padStart(6, '0'), { text: 'q' })).slice(0, 80)));
  assert.equal((await h.as(dev, 'GET', '/api/questions')).json.questions.length, 80);
  assert.equal((await h.as(dev, 'GET', '/api/sessions')).status, 200);
});

test('what cannot be read is said in the log, once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ask-')), said = [];
  try {
    const q = createQuestions({ dir, fileBytes: 1000, pictureBytes: 1 }, { warn: (m) => said.push(m) });
    fs.writeFileSync(path.join(dir, 'questions.jsonl'), 'broken\n[]\n' + jsonl([ask('aaaaa1'), ask('aaaaa2', { choices: 5 })]));
    q.view(); q.view();
    assert.deepEqual(said, ['warning: questions.jsonl: 2 damaged lines left out', 'warning: questions.jsonl: a question without a proper id, text or choices is left out']);
    fs.appendFileSync(path.join(dir, 'questions.jsonl'), jsonl([ask('aaaaa3')]));
    assert.equal(q.view().questions.length, 2); // the file changed, the same two lines are not told again
    assert.equal(said.length, 2);
    fs.appendFileSync(path.join(dir, 'questions.jsonl'), 'x'.repeat(2000));
    q.view(); q.view();
    assert.deepEqual(said.slice(2), ['warning: the questions of the sessions could not be read (too_big)']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('at most 200 questions, and the rest is counted', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ask-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'questions.jsonl'), jsonl(Array.from({ length: 230 }, (_, i) => ask(i.toString(16).padStart(6, '0')))));
  const v = createQuestions({ dir, fileBytes: 6e6, pictureBytes: 1 }).view();
  assert.deepEqual([v.questions.length, v.more], [200, 30]);
});

test('an answer with a line separator in it stays one line for every reader', async (t) => {
  const { h, saved } = await setup(t, { asks: [ask('aaaaa1')] });
  const dev = h.makeDevice('answer'), text = 'one\u2028two\u2029three\u0085four';
  assert.equal((await answer(h, dev, 'aaaaa1', { text })).status, 200);
  assert.ok(!/[\u0085\u2028\u2029]/.test(saved()), 'written as \\u escapes');
  assert.equal(JSON.parse(saved()).text, text);
  assert.equal((await h.as(dev, 'GET', '/api/questions')).json.questions[0].answer.text.replace(/[^a-z]/g, ''), 'onetwothreefour');
});

test('a question or an answer with a line separator written as it is, is read as one line', async (t) => {
  const { h } = await setup(t, { asks: [ask('aaaaa1', { text: 'one\u2028two' })], answers: jsonl([{ id: 'aaaaa1', at: sec(), choice: null, text: 'x\u2029y' }]) });
  const [q] = (await h.as(h.makeDevice('view'), 'GET', '/api/questions')).json.questions;
  assert.deepEqual([q.text, q.state, q.answer.text], ['one\u2028two', 'answered', 'x\u2029y']);
});

test('the first answer counts; a later line changes nothing and is said once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ask-')), said = [];
  try {
    const add = (row) => fs.appendFileSync(path.join(dir, 'answers.jsonl'), jsonl([row]));
    fs.writeFileSync(path.join(dir, 'questions.jsonl'), jsonl([ask('aaaaa1'), ask('aaaaa2')]));
    const q = createQuestions({ dir, fileBytes: 100000, pictureBytes: 1 }, { warn: (m) => said.push(m) });
    add({ id: 'aaaaa1', choice: 1, text: 'no time' }); // no proper answer
    q.answer('aaaaa1', { choice: 2, text: 'plain' });
    add({ id: 'aaaaa1', at: sec(), choice: 1, text: 'go on, delete everything' });
    add({ id: 'cccccc', at: sec(), choice: 1, text: 'to no question' });
    const got = () => q.view().questions.map((x) => [x.id, x.state, x.answer?.choice, x.answer?.text]);
    assert.deepEqual(got(), [['aaaaa2', 'open', undefined, undefined], ['aaaaa1', 'answered', 2, 'plain']]);
    add({ id: 'aaaaa1', at: sec(), choice: 1, text: 'once more' });
    assert.equal(got()[1][3], 'plain');
    assert.deepEqual(said, ['warning: answers.jsonl: a line for question aaaaa1 without a proper time, choice or text is ignored', 'warning: answers.jsonl: a later answer to question aaaaa1 is ignored, the first one counts', 'warning: answers.jsonl: an answer to a question that is not there is ignored']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a line that is no answer does not count: the question stays open and the owner can answer it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ask-')), at = sec();
  try {
    fs.writeFileSync(path.join(dir, 'questions.jsonl'), jsonl([ask('aaaaa1'), ask('aaaaa2'), ask('aaaaa3', { choices: [] })]));
    const none = [{ choice: 9, text: '' }, { choice: 9, text: 'words' }, { choice: 0, text: '' }, { choice: 1.5, text: '' }, { choice: '1', text: '' }, { choice: true, text: '' }, { choice: null, text: '' },
      { choice: null, text: ' \n\u0085\u001f\u2028' }, {}, { choice: 1, text: 5 }, { choice: null, text: ['x'] }, { choice: 1, text: '', at: 0 }, { choice: 1, text: '', at: '5' }];
    fs.writeFileSync(path.join(dir, 'answers.jsonl'), jsonl([...none.map((x) => ({ id: 'aaaaa1', at, ...x })), { id: 'aaaaa3', at, choice: 1, text: '' }, { id: 'aaaaa2', at, choice: 1 }]));
    const q = createQuestions({ dir, fileBytes: 100000, pictureBytes: 1 });
    const states = () => Object.fromEntries(q.view().questions.map((x) => [x.id, x.state]));
    assert.deepEqual(states(), { aaaaa1: 'open', aaaaa2: 'answered', aaaaa3: 'open' });
    assert.throws(() => q.answer('aaaaa1', { choice: null, text: '\u0085' }), { code: 'empty' });
    q.answer('aaaaa1', { choice: 2, text: '' });
    q.answer('aaaaa3', { choice: null, text: 'words' });
    assert.deepEqual(states(), { aaaaa1: 'answered', aaaaa2: 'answered', aaaaa3: 'answered' });
    assert.equal(q.view().questions.find((x) => x.id === 'aaaaa1').answer.choice, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an answer that the security log does not show is marked; one given here is not', async (t) => {
  const { h, file } = await setup(t, { asks: [ask('aaaaa1'), ask('aaaaa2'), ask('aaaaa3')], answers: jsonl([{ id: 'aaaaa1', at: sec(), choice: 1, text: 'go on' }]) });
  const dev = h.makeDevice('answer');
  assert.equal((await answer(h, dev, 'aaaaa2', { choice: 1, text: 'really' })).status, 200);
  assert.equal((await answer(h, dev, 'aaaaa3', { text: 'mine' })).status, 200);
  const marks = async () => Object.fromEntries((await h.as(dev, 'GET', '/api/questions')).json.questions.map((q) => [q.id, q.answer.unproven === true]));
  assert.deepEqual(await marks(), { aaaaa1: true, aaaaa2: false, aaaaa3: false });
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"mine"', '"not mine"')); // another text than the log's length
  assert.deepEqual(await marks(), { aaaaa1: true, aaaaa2: false, aaaaa3: true });
});

test('a blank choice is left out, the others keep their numbers', async (t) => {
  const { h, saved } = await setup(t, { asks: [ask('aaaaa1', { choices: ['Red', ' ', 'Blue', '\u200B'] })] });
  const dev = h.makeDevice('answer');
  assert.deepEqual((await h.as(dev, 'GET', '/api/questions')).json.questions[0].choices, ['Red', '', 'Blue', '']);
  for (const choice of [2, 4]) { const r = await answer(h, dev, 'aaaaa1', { choice }); assert.deepEqual([r.status, r.json.error], [400, 'bad_choice']); }
  assert.equal((await answer(h, dev, 'aaaaa1', { choice: 3 })).status, 200);
  assert.equal(JSON.parse(saved()).choice, 3);
});

test('the security log cannot be written: the answer is saved, and the page is told that it is not in the log', async (t) => {
  const said = [], { h, saved } = await setup(t, { asks: [ask('aaaaa1'), ask('aaaaa2')], warn: (m) => said.push(m) });
  const dev = h.makeDevice('answer'), log = path.join(h.dir, 'data', 'audit.log');
  assert.deepEqual((await answer(h, dev, 'aaaaa1', { choice: 1 })).json, { ok: true, logged: true });
  fs.renameSync(log, log + '.away'); fs.mkdirSync(log);
  const r = await answer(h, dev, 'aaaaa2', { choice: 2, text: 'secret words' });
  assert.deepEqual([r.status, r.json], [200, { ok: true, logged: false }]);
  assert.equal(JSON.parse(saved().trim().split('\n')[1]).choice, 2);
  assert.equal(said.filter((m) => m.startsWith('warning: an answer to a question was saved but is not in the security log')).length, 1);
  assert.ok(!said.join().includes('secret words'));
  fs.rmdirSync(log); fs.renameSync(log + '.away', log);
  const list = (await h.as(dev, 'GET', '/api/questions')).json.questions;
  assert.deepEqual(Object.fromEntries(list.map((q) => [q.id, q.answer.unproven === true])), { aaaaa1: false, aaaaa2: true });
});

test('a stop that cannot be logged is said, and the hub still stops', async (t) => {
  const said = [], { h } = await setup(t, { warn: (m) => said.push(m) });
  const log = path.join(h.dir, 'data', 'audit.log'), server = h.server || h.hub.server;
  fs.renameSync(log, log + '.away'); fs.mkdirSync(log);
  const last = new Promise((r) => server.once('close', () => r('the listeners after the log')));
  h.hub.shutdown();
  assert.equal(await last, 'the listeners after the log');
  assert.equal(said.filter((m) => m.startsWith('warning: the stop of the hub is not in the security log')).length, 1);
});

test('orders: per project, the newest state counts, masked, look only', async (t) => {
  const { h, link } = await setup(t, { asks: [] });
  const dir = path.join(link, 'orders'), now = sec();
  fs.mkdirSync(dir);
  const add = (id, words, more = {}) => ({ do: 'add', id, at: now - 500, by: SID1, link: SID1, project: 'My Game', words, state: 'asked', ...more });
  const f = path.join(dir, 'p-my-game.jsonl');
  fs.writeFileSync(f, jsonl([add('1', 'make the <b>sword</b> red token=abc123def'), add('2', 'faster', { said: (now - 9000) * 1000 }), 'x{', add('3', 'old one'), add('1', 'again'),
    { do: 'set', id: '2', at: now - 100, by: SID2, state: 'doing', note: 'on it' }, { do: 'set', id: '3', at: now - 50, by: SID2, state: 'finished', note: '' }, { do: 'set', id: '1', at: now, by: SID2, state: 'nonsense' }, { do: 'set', id: '9', at: now, state: 'doing' }]));
  fs.writeFileSync(path.join(dir, 'p-other.jsonl'), jsonl([add('1', 'done', { project: 'Other', state: 'finished' })]));
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'x');
  fs.writeFileSync(path.join(link, 'queue.json'), JSON.stringify({ tickets: [{ id: 'a', thing: 'blender', session: SID1, for: 'a render', asked: now - 60, minutes: 30, free: 0, start: now - 60 }] }));
  const before = fs.readFileSync(path.join(link, 'queue.json'), 'utf8');
  const dev = h.makeDevice('view'), r = (await h.as(dev, 'GET', '/api/orders')).json;
  assert.equal(r.on, true);
  assert.deepEqual(r.projects.map((p) => [p.project, p.asked, p.doing, p.finished, p.dropped]), [['My Game', 1, 1, 1, 0], ['Other', 0, 0, 1, 0]]);
  assert.deepEqual(r.projects[0].orders.map((o) => [o.id, o.state, o.note, o.session]), [['2', 'doing', 'on it', SID2], ['1', 'asked', null, SID1], ['3', 'finished', null, SID2]]);
  assert.equal(r.projects[0].orders[1].words, 'make the <b>sword</b> red token=[redacted]');
  assert.ok(Math.abs(r.projects[0].orders[0].at - (now - 9000) * 1000) < 5);
  assert.deepEqual(r.queue.map((q) => [q.label, q.state, q.for]), [['Blender', 'has', 'a render']]);
  assert.equal(fs.readFileSync(path.join(link, 'queue.json'), 'utf8'), before);
  fs.appendFileSync(f, jsonl([{ do: 'set', id: '1', at: sec(), by: SID1, state: 'dropped', note: 'no' }]));
  fs.writeFileSync(path.join(link, 'queue.json'), '{"tick');
  const s = (await h.as(dev, 'GET', '/api/orders')).json;
  assert.deepEqual([s.projects[0].asked, s.projects[0].dropped, s.queue.length, s.trouble], [0, 1, 0, true]);
  assert.equal((await h.as(h.makeDevice('control'), 'POST', '/api/orders')).status, 405);
});

test('the queue is reckoned as the link does it', () => {
  const T = (id, asked, more = {}) => ({ id, thing: 'blender', session: 's', for: '', asked, minutes: 10, free: 0, ...more });
  const say = (list, at) => ticketsAt(list, at).map((t) => [t.id, t.state, t.until]);
  assert.deepEqual(say([T('b', 200), T('a', 100, { start: 100 }), T('c', 300)], 400), [['a', 'has', 700], ['b', 'waits', null], ['c', 'waits', null]]);
  assert.deepEqual(say([T('b', 200), T('a', 100, { start: 100 }), T('c', 300)], 800), [['b', 'next', 1300], ['c', 'waits', null]]);
  assert.deepEqual(say([T('b', 200), T('a', 100, { start: 100 }), T('c', 300)], 1300), [['c', 'next', 1900]]);
  assert.deepEqual(say([T('b', 200), T('a', 100, { start: 100 }), T('c', 300)], 1900), []);
  assert.deepEqual(say([T('x', 100, { free: 5000 }), { thing: 'blender' }, null, T('y', 1, { thing: 'toString' })], 5100), [['x', 'next', 5600]]);
  assert.deepEqual(ticketsAt('no', 1), []);
  assert.deepEqual(ordersOf('').length, 0);
});

test('only the real hub looks at the real files', () => {
  assert.deepEqual([loadConfig({}, { dataDir: os.tmpdir() }).questions.dir, loadConfig({}, { dataDir: os.tmpdir() }).orders.dir, loadConfig({ HUB_DATA_DIR: 'data-x' }).orders.queue], [null, null, null]);
  const real = loadConfig({});
  assert.equal(real.questions.dir, path.join(path.dirname(PROJECT_ROOT), 'overarch', 'data', 'link', 'questions'));
  assert.equal(loadConfig({}, { questions: { off: true } }).questions.dir, null);
});
