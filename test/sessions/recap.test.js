// Recaps: from wrap-up calls (and the rare away summary), in the story and on ended sessions.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listEnded, readStory, storyIdle, stopReading } from '../../src/sessions/index.js';
import { lastRecap } from '../../src/sessions/recap.js';
import { folderKey } from '../../src/sessions/transcript.js';

const TOKEN = 'ghp_' + 'a1B2'.repeat(8);
const NOW = Date.now();
const iso = (ago = 0) => new Date(NOW - ago * 1000).toISOString();
const id = (n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const [A, B, C] = [id(1), id(2), id(3)];

const user = (content, ago = 0, more = {}) => ({ type: 'user', timestamp: iso(ago), message: { content }, ...more });
const said = (text, ago = 0, more = {}) => ({ type: 'assistant', timestamp: iso(ago), message: { model: 'claude-test', stop_reason: 'end_turn', content: [{ type: 'text', text }] }, ...more });
const call = (cid, name, input, ago = 0, more = {}) => ({ type: 'assistant', timestamp: iso(ago), ...more, message: { model: 'claude-test', content: [{ type: 'tool_use', id: cid, name, input }] } });
const result = (cid, ago = 0, { error = false, content = 'ok' } = {}) => ({ type: 'user', timestamp: iso(ago), message: { content: [{ type: 'tool_result', tool_use_id: cid, is_error: error, content }] } });
const peer = (from, name, body, ago = 0) => user(`<x>${body}</x>`, ago, { origin: { kind: 'peer', from, name, body } });
const lines = (entries) => entries.map((e) => JSON.stringify(e) + '\n').join('');

function tmp(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-later-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function history(claudeDir, sid, entries, { cwd = 'D:\\work\\game', ago = 0, title } = {}) {
  const dir = path.join(claudeDir, 'projects', folderKey(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sid}.jsonl`);
  const head = title ? lines([{ type: 'custom-title', customTitle: title }]) : '';
  fs.writeFileSync(file, head + lines(entries.map((e) => ({ cwd, ...e }))));
  const when = new Date(NOW - ago * 1000);
  fs.utimesSync(file, when, when);
  return file;
}

const wrap = (cid, recap, ago) => call(cid, 'mcp__ccd_turn__wrap_up', { recap }, ago);
const away = (content, ago) => ({ parentUuid: null, type: 'system', subtype: 'away_summary', timestamp: iso(ago), content });

test('recap: the newest wrap-up or away summary; failed calls, sidechains and empty words do not count', () => {
  const at = (ago) => Date.parse(iso(ago));
  assert.equal(lastRecap([said('x', 9)]), null);
  assert.deepEqual(lastRecap([away('older', 30), wrap('w1', 'Built the\nthing', 20), result('w1', 19)]), { at: at(20), text: 'Built the thing' });
  assert.deepEqual(lastRecap([wrap('w1', 'kept', 30), result('w1', 29), wrap('w2', 'failed', 20), result('w2', 19, { error: true })]), { at: at(30), text: 'kept' });
  assert.deepEqual(lastRecap([wrap('w1', 'first', 30), away('then away', 10)]), { at: at(10), text: 'then away' });
  assert.equal(lastRecap([{ ...wrap('w1', 'side', 5), isSidechain: true }, wrap('w2', '   ', 4), call('w3', 'Bash', { recap: 'no' }, 3)]), null);
  const cut = lastRecap([wrap('w', `${'x'.repeat(290)} ${TOKEN} end`, 1)]);
  assert.ok(cut.text.length <= 300);
  assert.ok(!cut.text.includes('ghp_'));
});

test('recap: on ended sessions and in the story', async (t) => {
  t.after(() => stopReading());
  const dir = tmp(t);
  history(dir, A, [user('go', 500), said('working', 400), wrap('w1', `Done with ${TOKEN}`, 300), result('w1', 299),
    wrap('w2', 'refused', 200), result('w2', 199, { error: true }), said('bye', 100)], { ago: 100 });
  history(dir, B, [user('go', 90), said('no recap here', 80)], { ago: 80 });
  const got = await listEnded({ claudeDir: dir, since: NOW - 86400_000 });
  const a = got.find((s) => s.id === A);
  assert.equal(a.recap.at, Date.parse(iso(300)));
  assert.match(a.recap.text, /^Done with /);
  assert.ok(!JSON.stringify(got).includes('ghp_'));
  assert.equal(got.find((s) => s.id === B).recap, null);

  await readStory(A, { claudeDir: dir });
  await storyIdle();
  const recaps = (await readStory(A, { claudeDir: dir })).events.filter((e) => e.kind === 'recap');
  assert.equal(recaps.length, 1);
  assert.match(recaps[0].text, /^Done with /);
  assert.ok(!recaps[0].text.includes('ghp_'));
});
