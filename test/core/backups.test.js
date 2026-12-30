// Code versions (src/backups.js) and their routes: what is saved, traversal and link refusals, the round trip,
// the pre-revert safety version, retention, roles, CSRF, the fresh sign-in code and the security log.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BackupStore, BackupError, validRel, needsOf, cleanVersionLabel, VERSION_ID_RE } from '../../src/backups.js';
import { loadConfig } from '../../src/config.js';
import { startHub, writeProject } from './helpers.js';

function tempProject(t, extra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ver-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'project');
  writeProject(root, extra);
  let clock = Date.UTC(2026, 11, 21, 12, 0, 0);
  const store = new BackupStore({ root, dir: path.join(root, 'backups', 'versions'), keep: 30 }, { now: () => (clock += 1000) });
  return { dir, root, store, read: (rel) => fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8') };
}
const write = (root, rel, body) => { const f = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
const exists = (root, rel) => fs.existsSync(path.join(root, ...rel.split('/')));

test('config: versions live in <project>/backups/versions and the real project is the default root', () => {
  const c = loadConfig({});
  assert.equal(c.backups.dir, path.join(c.projectRoot, 'backups', 'versions'));
  assert.equal(loadConfig({ HUB_DATA_DIR: 'x' }).backups.autoAtStart, false);
  assert.equal(loadConfig({ HUB_AUTO_BACKUP: '0' }).backups.autoAtStart, false);
  assert.equal(loadConfig({}).backups.autoAtStart, true);
  assert.throws(() => new BackupStore({ root: c.projectRoot, dir: os.tmpdir() }), /inside the project/);
});

test('paths: only fixed roots, no traversal, no caches', () => {
  for (const ok of ['src/cli.js', 'package.json', 'ControlHub.pyw', 'CLAUDE.md', 'public/js/util.js', 'logo/png/a b.png']) assert.ok(validRel(ok), ok);
  for (const no of ['../x', 'src/../data/secret.key', 'data/secret.key', 'backups/x/a.js', 'src\\cli.js', '/src/cli.js', 'src//a', 'C:/x',
    'desktop/__pycache__/a.pyc', 'desktop/a.pyc', 'desktop/.webview/x', 'desktop/.window/x', 'src/node_modules/a.js', 'HANDOFF.md', 'SRC/cli.js', 'src/a.', 'src/ a', 'src', '', 'src/a:b', 'src/a\u0000b']) {
    assert.equal(validRel(no), false, no);
  }
  assert.deepEqual(needsOf(['docs/a.md', 'public/x.js', 'src/a.js', 'desktop/a.py']), ['reload', 'hub_restart', 'app_restart']);
  assert.deepEqual(needsOf(['package.json']), ['hub_restart']);
  assert.deepEqual(needsOf(['docs/a.md', 'test/a.js']), []);
  assert.equal(cleanVersionLabel('  a\u202e b \n c '), 'a b c');
  assert.equal(cleanVersionLabel('x'.repeat(81)), null);
  assert.equal(cleanVersionLabel(5), null);
});

test('a backup holds the code and never data, backups, caches, other files or what a link points to', (t) => {
  const p = tempProject(t, {
    'data/secret.key': 'SECRET', 'data/audit.log': 'log', 'backups/2026-12-20-motion/CLAUDE.md': 'hand copy',
    'desktop/__pycache__/hub_app.cpython-310.pyc': 'x', 'desktop/stray.pyc': 'x', 'data/desktop/.webview/x': 'x', 'desktop/.window/Preferences': 'x',
    'src/node_modules/m/index.js': 'x', 'HANDOFF.md': 'notes', 'other.txt': 'x', 'CLAUDE.md': '# hub',
  });
  const outside = path.join(p.dir, 'outside');
  write(outside, 'evil.js', 'outside');
  fs.symlinkSync(outside, path.join(p.root, 'src', 'linked'), 'junction');
  const v = p.store.create({ label: 'first', by: 'test' });
  assert.match(v.id, VERSION_ID_RE);
  const m = p.store.load(v.id);
  assert.deepEqual(m.files.map((f) => f.path), ['CLAUDE.md', 'desktop/hub_app.py', 'docs/notes.md', 'package.json', 'public/index.html', 'public/js/board.js', 'src/cli.js', 'src/http/server.js']);
  const all = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else all.push(fs.readFileSync(f, 'utf8')); } };
  walk(path.join(p.root, 'backups', 'versions', v.id));
  assert.ok(!all.some((x) => x.includes('SECRET') || x === 'outside' || x === 'hand copy'));
  // the hand copy in backups/ is neither listed nor touched
  assert.deepEqual(p.store.versions().map((x) => x.id), [v.id]);
  assert.equal(p.read('backups/2026-12-20-motion/CLAUDE.md'), 'hand copy');
  assert.equal(v.label, 'first');
  assert.equal(v.kind, 'manual');
  assert.equal(v.files, 8);
});

test('backup → change → revert puts the old code back, after saving the current code as its own version', (t) => {
  const p = tempProject(t);
  assert.equal(p.store.changed(), true); // nothing saved yet
  const v1 = p.store.create({ label: 'good' });
  assert.equal(p.store.changed(), false);
  // an unchanged file is a hard link to the version before, a changed one a copy
  write(p.root, 'src/cli.js', '// cli BROKEN');
  write(p.root, 'public/js/new.js', '// new file');
  fs.rmSync(path.join(p.root, 'docs', 'notes.md'));
  write(p.root, 'data/devices.json', '{}');
  assert.equal(p.store.changed(), true);
  const plan = p.store.plan(v1.id);
  assert.deepEqual(plan, { write: ['docs/notes.md', 'src/cli.js'], added: ['docs/notes.md'], remove: ['public/js/new.js'], tooLarge: [], needs: ['reload', 'hub_restart'] });
  const r = p.store.revert(v1.id, { by: 'test' });
  assert.equal(r.written, 2);
  assert.equal(r.removed, 1);
  assert.deepEqual(r.needs, ['reload', 'hub_restart']);
  assert.equal(p.read('src/cli.js'), '// cli v1');
  assert.equal(p.read('docs/notes.md'), 'notes v1');
  assert.equal(exists(p.root, 'public/js/new.js'), false);
  assert.equal(p.read('data/devices.json'), '{}'); // data is never touched
  // the safety version holds the broken state, and putting it back undoes the revert
  assert.equal(r.safety.kind, 'pre-revert');
  assert.equal(r.safety.revertOf, v1.id);
  assert.equal(r.safety.label, 'Before revert to ' + v1.id);
  assert.notEqual(r.safety.id, v1.id);
  const s = p.store.load(r.safety.id);
  assert.ok(s.files.some((f) => f.path === 'public/js/new.js'));
  const linked = fs.statSync(path.join(p.root, 'backups', 'versions', r.safety.id, 'files', 'src', 'http', 'server.js'));
  assert.ok(linked.nlink >= 2, 'unchanged files are hard links');
  const undo = p.store.revert(r.safety.id);
  assert.equal(p.read('src/cli.js'), '// cli BROKEN');
  assert.equal(p.read('public/js/new.js'), '// new file');
  assert.equal(exists(p.root, 'docs/notes.md'), false);
  assert.equal(undo.safety.kind, 'pre-revert');
  assert.equal(undo.safety.revertOf, r.safety.id);
  // the restored files are the project's own: editing one never changes a version
  write(p.root, 'src/http/server.js', '// edited');
  assert.equal(fs.readFileSync(path.join(p.root, 'backups', 'versions', v1.id, 'files', 'src', 'http', 'server.js'), 'utf8'), '// server v1');
});

test('a revert to the code as it is changes nothing and makes no extra version', (t) => {
  const p = tempProject(t);
  const v = p.store.create();
  const r = p.store.revert(v.id);
  assert.equal(r.written + r.removed, 0);
  assert.equal(r.safety.id, v.id);
  assert.equal(p.store.versions().length, 1);
});

test('bad ids, tampered versions and traversal in a manifest are refused before anything is written', (t) => {
  const p = tempProject(t);
  const v = p.store.create();
  for (const id of ['../x', '..', 'x', '20261221-120000-zzzz', '20261221-120000-abcd/../../x', '']) {
    assert.throws(() => p.store.revert(id), (e) => e instanceof BackupError && (e.code === 'bad_id' || e.code === 'not_found'), id);
  }
  assert.throws(() => p.store.revert('20261221-120000-abcd'), (e) => e.code === 'not_found');
  write(p.root, 'src/cli.js', '// now');
  // a changed file inside the version
  const vf = path.join(p.root, 'backups', 'versions', v.id, 'files', 'src', 'cli.js');
  fs.rmSync(vf); // break the hard link before changing it
  fs.writeFileSync(vf, '// tampered');
  assert.throws(() => p.store.revert(v.id), (e) => e.code === 'damaged');
  assert.equal(p.read('src/cli.js'), '// now');
  assert.equal(p.store.versions().length, 1, 'no safety version for a refused revert');
  // a manifest naming a path outside the roots makes the version unlistable and unloadable
  const mf = path.join(p.root, 'backups', 'versions', v.id, 'manifest.json');
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  for (const bad of ['../evil.js', 'data/secret.key', 'src/../../evil.js', 'C:/Windows/x', 'src\\..\\x']) {
    fs.writeFileSync(mf, JSON.stringify({ ...m, files: [...m.files, { path: bad, size: 1, sha256: 'a'.repeat(64) }] }));
    assert.deepEqual(p.store.versions(), [], bad);
    assert.throws(() => p.store.revert(v.id), (e) => e.code === 'damaged', bad);
  }
  fs.writeFileSync(mf, '{nope');
  assert.deepEqual(p.store.versions(), []);
  assert.equal(fs.existsSync(path.join(p.dir, 'evil.js')), false);
});

test('a revert never writes through a junction in the project', (t) => {
  const p = tempProject(t, { 'public/css/app.css': 'v1' });
  const v = p.store.create();
  const outside = path.join(p.dir, 'outside');
  fs.mkdirSync(outside);
  fs.rmSync(path.join(p.root, 'public', 'css'), { recursive: true });
  fs.symlinkSync(outside, path.join(p.root, 'public', 'css'), 'junction');
  assert.throws(() => p.store.revert(v.id), (e) => e.code === 'unsafe_path');
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('retention keeps the newest; automatic versions go first; the lock refuses a second operation', (t) => {
  const p = tempProject(t);
  const store = new BackupStore({ root: p.root, dir: path.join(p.root, 'backups', 'versions'), keep: 3 }, { now: (() => { let c = 1e12; return () => (c += 1000); })() });
  const m1 = store.create({ label: 'm1' });
  write(p.root, 'src/cli.js', 'a');
  store.create({ label: 'a1', kind: 'auto' });
  write(p.root, 'src/cli.js', 'b');
  store.create({ label: 'm2' });
  write(p.root, 'src/cli.js', 'c');
  store.create({ label: 'm3' });
  assert.deepEqual(store.versions().map((v) => v.label), ['m3', 'm2', 'm1']);
  write(p.root, 'src/cli.js', 'd');
  store.create({ label: 'm4' });
  assert.deepEqual(store.versions().map((v) => v.label), ['m4', 'm3', 'm2']);
  assert.equal(fs.existsSync(path.join(p.root, 'backups', 'versions', m1.id)), false);
  // a revert to the oldest kept version keeps it even though the safety version pushes the count over
  const oldest = store.versions().at(-1);
  write(p.root, 'src/cli.js', 'e');
  store.revert(oldest.id);
  assert.ok(store.versions().some((v) => v.id === oldest.id));
  assert.equal(store.versions().length, 3);
  // lock
  fs.writeFileSync(path.join(p.root, 'backups', 'versions', '.lock'), JSON.stringify({ pid: process.pid, at: 1e15 }));
  assert.throws(() => store.create(), (e) => e.code === 'busy');
  fs.writeFileSync(path.join(p.root, 'backups', 'versions', '.lock'), JSON.stringify({ pid: 999999, at: 0 })); // stale
  assert.ok(store.create({ label: 'after stale lock' }).id);
});

// ------------------------------------------------------------------- routes

test('routes: control only, CSRF, labels, cooldown, security log', async (t) => {
  const h = await startHub(t);
  const c = h.makeDevice('control');
  const v = h.makeDevice('view');
  assert.equal((await h.request('GET', '/api/backups')).status, 401);
  for (const [m, p, body] of [['GET', '/api/backups'], ['POST', '/api/backups', { label: 'x' }], ['GET', '/api/backups/20261221-120000-abcd/plan'], ['POST', '/api/backups/20261221-120000-abcd/revert', { code: h.currentCode() }]]) {
    const r = await h.as(v, m, p, { body });
    assert.equal(r.status, 403, `${m} ${p}`);
  }
  assert.equal((await h.as(c, 'POST', '/api/backups', { body: { label: 'x' }, headers: { 'X-CSRF-Token': null } })).status, 403);
  assert.equal((await h.as(c, 'POST', '/api/backups', { body: { label: 'x' }, headers: { Origin: 'http://evil.test' } })).status, 403);
  const list0 = await h.as(c, 'GET', '/api/backups');
  assert.equal(list0.status, 200);
  assert.deepEqual(list0.json.versions, []);
  assert.equal(list0.json.changed, true);
  assert.equal((await h.as(c, 'POST', '/api/backups', { body: { label: 'x'.repeat(81) } })).json.error, 'label_too_long');
  assert.equal((await h.as(c, 'POST', '/api/backups', { body: { label: 7 } })).status, 400);
  const made = await h.as(c, 'POST', '/api/backups', { body: { label: 'before \u202esomething' } });
  assert.equal(made.status, 201, made.text);
  assert.equal(made.json.version.label, 'before something');
  assert.equal(made.json.version.by, 'page');
  const again = await h.as(c, 'POST', '/api/backups', { body: {} });
  assert.equal(again.status, 429);
  assert.equal(again.json.error, 'cooldown');
  const list = await h.as(c, 'GET', '/api/backups');
  assert.equal(list.json.versions.length, 1);
  assert.equal(list.json.changed, false);
  // nothing from the request becomes a path
  for (const bad of ['..%2F..%2Fdata', '..', '20261221-120000-ABCD', '20261221-120000-abcd%00', 'x']) {
    assert.ok([400, 404].includes((await h.as(c, 'GET', `/api/backups/${bad}/plan`)).status), bad);
    assert.ok([400, 404].includes((await h.as(c, 'POST', `/api/backups/${bad}/revert`, { body: { code: h.currentCode() } })).status), bad);
  }
  assert.equal((await h.as(c, 'GET', '/api/backups/20261221-120000-abcd/plan')).json.error, 'not_found');
  const ev = h.hub.audit.read(50).entries;
  const e = ev.find((x) => x.event === 'backup_made');
  assert.equal(e.deviceId, c.id);
  assert.equal(e.detail.id, made.json.version.id);
  assert.ok(h.hub.audit.read(50).chainOk);
  // the backups went to the temp project, not the real one
  assert.ok(fs.existsSync(path.join(h.project, 'backups', 'versions', made.json.version.id, 'manifest.json')));
});

test('revert route: needs a fresh code, saves a safety version, reports what is needed, is audited', async (t) => {
  const h = await startHub(t);
  const c = h.makeDevice('control');
  const made = await h.as(c, 'POST', '/api/backups', { body: { label: 'good' } });
  const id = made.json.version.id;
  write(h.project, 'src/cli.js', '// broken');
  write(h.project, 'desktop/hub_app.py', '# broken');
  const plan = await h.as(c, 'GET', `/api/backups/${id}/plan`);
  assert.deepEqual(plan.json, { id, write: 2, remove: 0, needs: ['hub_restart', 'app_restart'], tooLarge: [],
    changed: { paths: ['desktop/hub_app.py', 'src/cli.js'], more: 0 }, added: { paths: [], more: 0 }, removed: { paths: [], more: 0 } });
  const wrong = await h.as(c, 'POST', `/api/backups/${id}/revert`, { body: { code: h.wrongCode() } });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.json.error, 'denied');
  assert.equal(fs.readFileSync(path.join(h.project, 'src', 'cli.js'), 'utf8'), '// broken');
  assert.equal((await h.as(c, 'POST', `/api/backups/${id}/revert`, { body: {} })).status, 401);
  h.hub.verifier.lastUsedStep = -1;
  const code = h.currentCode();
  const r = await h.as(c, 'POST', `/api/backups/${id}/revert`, { body: { code } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.restored.id, id);
  assert.equal(r.json.safety.kind, 'pre-revert');
  assert.deepEqual(r.json.needs, ['hub_restart', 'app_restart']);
  assert.equal(fs.readFileSync(path.join(h.project, 'src', 'cli.js'), 'utf8'), '// cli v1');
  // the same code twice is a replay
  const replay = await h.as(c, 'POST', `/api/backups/${r.json.safety.id}/revert`, { body: { code } });
  assert.equal(replay.status, 401);
  const events = h.hub.audit.read(50).entries;
  const done = events.find((x) => x.event === 'revert_done');
  assert.equal(done.detail.to, id);
  assert.equal(done.detail.safety, r.json.safety.id);
  assert.equal(events.filter((x) => x.event === 'revert_fail' && x.detail.reason === 'bad_code').length, 3);
  // five wrong codes in a row (the good one reset the count; the replay was one) lock the address like sign-in does
  for (let i = 0; i < 4; i++) await h.as(c, 'POST', `/api/backups/${id}/revert`, { body: { code: h.wrongCode() } });
  const locked = await h.as(c, 'POST', `/api/backups/${id}/revert`, { body: { code: h.currentCode() } });
  assert.equal(locked.status, 429);
  assert.ok(events.every((x) => !JSON.stringify(x).includes(code)), 'the code is never logged');
});

test('operator-side routes for the CLI: backup and revert, audited by cli', async (t) => {
  const h = await startHub(t);
  const b = await h.op('POST', '/op/backup', { body: { label: 'from cli' } });
  assert.equal(b.status, 201, b.text);
  write(h.project, 'public/index.html', 'broken');
  assert.equal((await h.op('POST', '/op/revert', { body: { id: '../../x' } })).status, 400);
  assert.equal((await h.op('POST', '/op/revert', { body: { id: '20261221-120000-abcd' } })).status, 404);
  const r = await h.op('POST', '/op/revert', { body: { id: b.json.version.id } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.needs, ['reload']);
  assert.equal((await h.request('POST', '/op/backup', { body: {}, headers: { Origin: null } })).status, 401);
  const ev = h.hub.audit.read(20).entries.map((e) => [e.event, e.detail && e.detail.by]);
  assert.ok(ev.some(([e, by]) => e === 'backup_made' && by === 'cli'));
  assert.ok(ev.some(([e, by]) => e === 'revert_done' && by === 'cli'));
});
