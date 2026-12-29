// Code versions after the first review (2026-12-21): case-only renames, no new version for unchanged code, the
// standalone restore script, the per-file cap, skipped counts, link checks inside versions, needs for added pages,
// the order of code and version checks on the revert route, the unfinished-revert marker, the offline CLI and its
// security-log lines, the automatic backup at start, rollback, and the path lists of the plan route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BackupStore, BackupError, validRel, needsOf } from '../../src/backups.js';
import { AuditLog } from '../../src/auth/audit.js';
import { startHub, writeProject } from './helpers.js';

const REAL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function tempProject(t, extra, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ver2-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'project');
  writeProject(root, extra);
  let clock = Date.UTC(2026, 11, 21, 12, 0, 0);
  const vdir = path.join(root, 'backups', 'versions');
  const store = new BackupStore({ root, dir: vdir, keep: 30, ...opts }, { now: () => (clock += 1000) });
  return { dir, root, vdir, store, read: (rel) => fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8') };
}
const write = (root, rel, body) => { const f = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
const exists = (root, rel) => fs.existsSync(path.join(root, ...rel.split('/')));

test('case-only renames: a path that differs only in case is a write with the stored casing, never a remove', (t) => {
  const p = tempProject(t, { 'docs/Readme.md': 'read me' });
  const v = p.store.create({ label: 'cased' });
  fs.renameSync(path.join(p.root, 'docs', 'Readme.md'), path.join(p.root, 'docs', 'README.md'));
  fs.renameSync(path.join(p.root, 'public', 'js'), path.join(p.root, 'public', 'JS'));
  const plan = p.store.plan(v.id);
  assert.deepEqual(plan.remove, []);
  assert.deepEqual(plan.write, ['docs/Readme.md', 'public/js/board.js']);
  assert.ok(plan.needs.includes('hub_restart'), 'a renamed page file changes the static map');
  const r = p.store.revert(v.id);
  assert.equal(r.removed, 0);
  assert.ok(fs.readdirSync(path.join(p.root, 'docs')).includes('Readme.md'));
  assert.ok(fs.readdirSync(path.join(p.root, 'public')).includes('js'));
  assert.equal(p.read('docs/Readme.md'), 'read me');
  assert.equal(p.read('public/js/board.js'), '// board v1');
  assert.equal(p.store.current().fingerprint, p.store.load(v.id).fingerprint, 'the tree equals the version again, casing included');
});

test('backing up unchanged code returns the newest version and never prunes; pruned ids are reported', (t) => {
  const p = tempProject(t, {}, { keep: 2 });
  const v1 = p.store.create({ label: 'one' });
  assert.equal(v1.same, false);
  for (let i = 0; i < 5; i++) {
    const again = p.store.create({ label: 'press ' + i });
    assert.equal(again.same, true);
    assert.equal(again.id, v1.id);
  }
  assert.equal(p.store.versions().length, 1);
  write(p.root, 'src/cli.js', 'two');
  const v2 = p.store.create({ label: 'two' });
  write(p.root, 'src/cli.js', 'three');
  const v3 = p.store.create({ label: 'three' });
  assert.deepEqual(v3.pruned, [v1.id]);
  assert.deepEqual(p.store.versions().map((v) => v.id), [v3.id, v2.id]);
});

test('the per-file cap: skipped counts are kept, and a revert never overwrites a live file it could not save', (t) => {
  const p = tempProject(t, { 'public/big.bin': 'x'.repeat(300) }, { maxFileBytes: 200 });
  const v = p.store.create();
  assert.deepEqual(v.skipped, { links: 0, names: 0, big: 1 });
  assert.deepEqual(p.store.load(v.id).skipped, { links: 0, names: 0, big: 1 });
  write(p.root, 'src/cli.js', 'y'.repeat(300)); // now over the cap: not in a safety copy
  const plan = p.store.plan(v.id);
  assert.deepEqual(plan.tooLarge, ['src/cli.js']);
  assert.throws(() => p.store.revert(v.id), (e) => e instanceof BackupError && e.code === 'live_too_large' && e.status === 409);
  assert.equal(p.read('src/cli.js'), 'y'.repeat(300));
  assert.equal(p.store.versions().length, 1, 'no safety version for a refused revert');
});

test('the total caps block a new backup but not a revert, whose safety copy may be bigger', (t) => {
  const p = tempProject(t, {}, { maxBytes: 400 });
  const v = p.store.create();
  write(p.root, 'public/extra.js', 'z'.repeat(500)); // pushes the tree over 400 bytes (under 4x)
  assert.throws(() => p.store.create(), (e) => e.code === 'too_large');
  const r = p.store.revert(v.id);
  assert.equal(r.removed, 1);
  assert.equal(exists(p.root, 'public/extra.js'), false);
  assert.ok(p.store.versions().some((x) => x.id === r.safety.id), 'the big safety version is listed');
  p.store.revert(r.safety.id);
  assert.equal(p.read('public/extra.js'), 'z'.repeat(500));
});

test('links inside a version folder are never followed: not for a revert, not as a hard-link source', (t) => {
  const p = tempProject(t);
  const v = p.store.create();
  const vsrc = path.join(p.vdir, v.id, 'files', 'src');
  const outside = path.join(p.dir, 'outside-src');
  fs.cpSync(vsrc, outside, { recursive: true });
  fs.rmSync(vsrc, { recursive: true });
  fs.symlinkSync(outside, vsrc, 'junction');
  write(p.root, 'src/cli.js', '// changed');
  assert.throws(() => p.store.revert(v.id), (e) => e.code === 'damaged');
  assert.equal(p.read('src/cli.js'), '// changed');
  write(p.root, 'src/cli.js', '// cli v1');
  const v2 = p.store.create({ label: 'after junction' });
  assert.equal(v2.same, true, 'same fingerprint as v1');
  write(p.root, 'docs/notes.md', 'notes v2'); // a real change, so a new version links unchanged files
  const v3 = p.store.create();
  assert.equal(v3.same, false);
  assert.equal(fs.statSync(path.join(outside, 'cli.js')).nlink, 1, 'never linked to the outside copy');
  assert.equal(fs.readFileSync(path.join(p.vdir, v3.id, 'files', 'src', 'cli.js'), 'utf8'), '// cli v1');
});

test('a hard-link source whose bytes no longer match its manifest is not linked; the live file is copied', (t) => {
  const p = tempProject(t);
  const v1 = p.store.create();
  const f = path.join(p.vdir, v1.id, 'files', 'src', 'cli.js');
  fs.rmSync(f);
  fs.writeFileSync(f, '// cli XX'); // same size, other bytes
  write(p.root, 'docs/notes.md', 'notes v2');
  const v2 = p.store.create();
  const copy = path.join(p.vdir, v2.id, 'files', 'src', 'cli.js');
  assert.equal(fs.readFileSync(copy, 'utf8'), '// cli v1');
  assert.equal(fs.statSync(copy).nlink, 1);
  assert.ok(fs.statSync(path.join(p.vdir, v2.id, 'files', 'src', 'http', 'server.js')).nlink >= 2, 'good sources are still linked');
});

test('paths and manifests: device names, revertOf, by; the versions folder behind a junction', (t) => {
  for (const no of ['src/NUL', 'src/con.js', 'public/aux.txt', 'docs/COM1', 'docs/lpt9.md', 'src/prn.tar.gz']) assert.equal(validRel(no), false, no);
  for (const ok of ['src/console.js', 'docs/com10.md', 'src/null.js', 'docs/auxiliary.md']) assert.ok(validRel(ok), ok);
  assert.deepEqual(needsOf(['public/js/a.js'], ['public/js/a.js']), ['reload', 'hub_restart']);
  assert.deepEqual(needsOf(['public/js/a.js'], []), ['reload']);
  const p = tempProject(t);
  const v = p.store.create();
  const mf = path.join(p.vdir, v.id, 'manifest.json');
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  for (const bad of [{ revertOf: '../../x' }, { revertOf: 5 }, { by: 'x'.repeat(21) }, { by: 'a b' }, { skipped: { big: -1, links: 0, names: 0 } }]) {
    fs.writeFileSync(mf, JSON.stringify({ ...m, ...bad }));
    assert.deepEqual(p.store.versions(), [], JSON.stringify(bad));
  }
  // backups/ is a junction to somewhere else: refused before any folder is made there
  const q = tempProject(t);
  const elsewhere = path.join(q.dir, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.symlinkSync(elsewhere, path.join(q.root, 'backups'), 'junction');
  assert.throws(() => q.store.create(), (e) => e.code === 'unsafe_versions_folder');
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test('a revert that fails half-way puts the code from before back; if that fails too a marker says so', (t) => {
  const p = tempProject(t);
  const v = p.store.create({ label: 'good' });
  write(p.root, 'src/cli.js', '// broken');
  write(p.root, 'public/js/new.js', '// new');
  const real = BackupStore.prototype._apply;
  let calls = 0;
  p.store._apply = function (files, plan) { calls++; if (calls === 1) { real.call(this, files, plan); const e = new Error('disk'); e.code = 'EIO'; throw e; } return real.call(this, files, plan); };
  assert.throws(() => p.store.revert(v.id), (e) => e.code === 'revert_failed' && e.extra.rolledBack === true && e.extra.cause === 'EIO');
  assert.equal(p.read('src/cli.js'), '// broken', 'rolled back');
  assert.equal(p.read('public/js/new.js'), '// new');
  assert.equal(p.store.unfinished(), null);
  // now both fail: the marker stays and names the target and the safety version
  p.store._apply = () => { throw Object.assign(new Error('x'), { code: 'EIO' }); };
  let extra;
  assert.throws(() => p.store.revert(v.id), (e) => { extra = e.extra; return e.code === 'revert_failed' && e.extra.rolledBack === false; });
  const u = p.store.unfinished();
  assert.equal(u.to, v.id);
  assert.equal(u.safety, extra.safety);
  // a leftover temp file of a cut-off write is removed at the next backup and a good revert clears the marker
  write(p.root, 'src/cli.js.hub-restore-0123abcd', 'half');
  delete p.store._apply;
  p.store.create({ label: 'later' });
  assert.equal(exists(p.root, 'src/cli.js.hub-restore-0123abcd'), false);
  p.store.revert(v.id);
  assert.equal(p.store.unfinished(), null);
  assert.equal(p.read('src/cli.js'), '// cli v1');
});

test('prune tidies leftovers first, even below the count; a stale lock taken over leaves nothing behind', (t) => {
  const p = tempProject(t);
  p.store.create();
  const tmp = path.join(p.vdir, '.tmp-20261221-110000-abcd');
  fs.mkdirSync(path.join(tmp, 'files'), { recursive: true });
  const old = new Date(Date.UTC(2000, 0, 1));
  fs.utimesSync(tmp, old, old);
  fs.writeFileSync(path.join(p.vdir, '.lock'), JSON.stringify({ pid: 999999, at: 0 }));
  write(p.root, 'src/cli.js', 'changed');
  p.store.create();
  assert.equal(fs.existsSync(tmp), false);
  assert.deepEqual(fs.readdirSync(p.vdir).filter((n) => n.startsWith('.')), []);
});

// ------------------------------------------------------------------- the standalone restore script

function copyRealCode(root) {
  for (const rel of ['src/backups.js', 'src/restore.js', 'src/auth/audit.js']) {
    const to = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(REAL, ...rel.split('/')), to);
  }
  fs.copyFileSync(path.join(REAL, 'package.json'), path.join(root, 'package.json'));
}
const cleanEnv = (extra) => { const e = { ...process.env, ...extra }; for (const k of Object.keys(e)) if (k.startsWith('HUB_') && !(k in extra)) delete e[k]; return e; };
const run = (args, env = {}) => spawnSync(process.execPath, args, { encoding: 'utf8', env: cleanEnv(env), timeout: 60000 });

test('restore.js runs from a stored copy when the live backups.js and config are broken, and logs the revert', (t) => {
  const p = tempProject(t);
  copyRealCode(p.root);
  const v = p.store.create({ label: 'good' });
  write(p.root, 'src/backups.js', 'this is not javascript (');
  write(p.root, 'src/config.js', 'throw new Error("broken")');
  const data = path.join(p.dir, 'data');
  fs.mkdirSync(data);
  const script = path.join(p.vdir, v.id, 'files', 'src', 'restore.js');
  assert.equal(run([script]).status, 1, 'no --root: usage');
  const list = run([script, '--root', p.root, '--list'], { HUB_DATA_DIR: data });
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, new RegExp(v.id));
  const r = run([script, '--root', p.root, v.id], { HUB_DATA_DIR: data });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Logged in the security log/);
  assert.equal(p.read('src/backups.js'), fs.readFileSync(path.join(REAL, 'src', 'backups.js'), 'utf8'));
  assert.equal(exists(p.root, 'src/config.js'), false);
  const safety = p.store.versions().find((x) => x.kind === 'pre-revert');
  assert.equal(safety.by, 'restore');
  assert.ok(safety.files > 0);
  const log = new AuditLog(path.join(data, 'audit.log')).read(10);
  assert.ok(log.chainOk);
  const e = log.entries.find((x) => x.event === 'revert_done');
  assert.equal(e.detail.to, v.id);
  assert.equal(e.detail.by, 'restore');
  // with a hub running (a live pid in hub.pid) it reverts but never writes the log
  fs.writeFileSync(path.join(data, 'hub.pid'), JSON.stringify({ pid: process.pid, port: 1 }));
  const back = run([script, '--root', p.root, safety.id], { HUB_DATA_DIR: data });
  assert.equal(back.status, 0, back.stderr);
  assert.match(back.stdout, /not logged: the hub is running/);
  assert.equal(p.read('src/config.js'), 'throw new Error("broken")');
});

// ------------------------------------------------------------------- the offline CLI

async function freePort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  return port;
}

test('offline CLI: backup and revert with their security-log lines in one intact chain; a log that fails is "not logged"', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'project');
  fs.cpSync(path.join(REAL, 'src'), path.join(root, 'src'), { recursive: true });
  fs.copyFileSync(path.join(REAL, 'package.json'), path.join(root, 'package.json'));
  write(root, 'docs/a.md', 'a v1');
  const data = path.join(dir, 'data');
  const env = { HUB_DATA_DIR: data, HUB_PORT: String(await freePort()) };
  const cli = path.join(root, 'src', 'cli.js');
  const b = run([cli, 'backup', 'first', 'one'], env);
  assert.equal(b.status, 0, b.stderr + b.stdout);
  const id = /Saved version (\S+)/.exec(b.stdout)[1];
  const same = run([cli, 'backup'], env);
  assert.equal(same.status, 0);
  assert.match(same.stdout, /Nothing new to save/);
  write(root, 'docs/a.md', 'a broken');
  const r = run([cli, 'revert', id], env);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /1 file written/);
  assert.equal(fs.readFileSync(path.join(root, 'docs', 'a.md'), 'utf8'), 'a v1');
  const list = run([cli, 'backups'], env);
  assert.match(list.stdout, /before a revert/);
  const log = new AuditLog(path.join(data, 'audit.log')).read(20);
  assert.ok(log.chainOk);
  const ev = log.entries.map((e) => [e.event, e.detail.by, e.detail.offline]);
  assert.deepEqual(ev, [['revert_done', 'cli', true], ['backup_made', 'cli', true]]); // newest first
  // the log cannot be written: the work is still done and reported as done
  fs.renameSync(path.join(data, 'audit.log'), path.join(data, 'audit.old'));
  fs.mkdirSync(path.join(data, 'audit.log'));
  write(root, 'docs/a.md', 'a v2');
  const nb = run([cli, 'backup', 'unlogged'], env);
  assert.equal(nb.status, 0, nb.stderr);
  assert.match(nb.stdout, /Saved version/);
  assert.match(nb.stderr, /Done, but not logged/);
  const nr = run([cli, 'revert', id], env);
  assert.equal(nr.status, 0, nr.stderr);
  assert.match(nr.stderr, /not logged/);
  assert.equal(fs.readFileSync(path.join(root, 'docs', 'a.md'), 'utf8'), 'a v1');
});

test('npm stop does not end a hub that is in the middle of a revert: it waits, then asks again', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-stop-'));
  const root = path.join(dir, 'project'), data = path.join(dir, 'data'), vdir = path.join(root, 'backups', 'versions');
  fs.cpSync(path.join(REAL, 'src'), path.join(root, 'src'), { recursive: true });
  fs.copyFileSync(path.join(REAL, 'package.json'), path.join(root, 'package.json'));
  fs.mkdirSync(vdir, { recursive: true });
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'operator.key'), crypto.randomBytes(32).toString('base64url') + '\n');
  // a stand-in hub: asked to stop, it is busy "reverting" for longer than the request waits (5 s), then answers and ends
  const fake = path.join(dir, 'fake', 'cli.js');
  fs.mkdirSync(path.dirname(fake));
  fs.writeFileSync(fake, `const fs=require('fs'),http=require('http'),path=require('path');const [,,,data,vdir]=process.argv;
const lock=path.join(vdir,'.lock'),mark=path.join(vdir,'.revert-unfinished.json');
fs.writeFileSync(lock,JSON.stringify({pid:process.pid,at:Date.now(),n:'x'}));fs.writeFileSync(mark,'{}');
const s=http.createServer((q,r)=>{if(fs.existsSync(lock)){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,16000);
fs.writeFileSync(path.join(data,'whole'),'1');fs.unlinkSync(mark);fs.unlinkSync(lock)}r.writeHead(202);r.end('{}',()=>setTimeout(()=>process.exit(0),1500))});
s.listen(0,'127.0.0.1',()=>fs.writeFileSync(path.join(data,'port'),String(s.address().port)));`);
  const hub = spawn(process.execPath, [fake, 'start', data, vdir], { stdio: 'ignore', windowsHide: true });
  const gone = new Promise((r) => hub.once('exit', (code, signal) => r({ code, signal })));
  t.after(async () => { hub.kill(); await gone; fs.rmSync(dir, { recursive: true, force: true }); });
  await until(() => fs.existsSync(path.join(data, 'port')) && fs.readFileSync(path.join(data, 'port'), 'utf8'));
  // when Windows says it began: on a busy PC node's own clock starts seconds later, and `npm stop` would not know it
  const ps = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `([DateTimeOffset](Get-CimInstance Win32_Process -Filter "ProcessId=${hub.pid}").CreationDate).ToUnixTimeMilliseconds()`], { encoding: 'utf8', windowsHide: true });
  fs.writeFileSync(path.join(data, 'hub.pid'), JSON.stringify({ pid: hub.pid, port: Number(fs.readFileSync(path.join(data, 'port'), 'utf8')), startedAt: Date.now(), processStartedAt: Number(ps.stdout.trim()) }));
  const r = await new Promise((res) => {
    const c = spawn(process.execPath, [path.join(root, 'src', 'cli.js'), 'stop'], { env: { ...process.env, HUB_DATA_DIR: data, HUB_PORT: '' }, windowsHide: true });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { out += d; });
    c.on('close', (status) => res({ status, out }));
  });
  assert.ok(fs.existsSync(path.join(data, 'whole')), 'the revert was finished: ' + r.out);
  assert.deepEqual(await gone, { code: 0, signal: null });
  assert.match(r.out, /putting an older code version back/);
  assert.match(r.out, /Hub stopped\./);
  assert.equal(r.status, 0);
});

test('waiting for a hub that writes code files has a limit, and a dead one is not waited for', async (t) => {
  const p = tempProject(t);
  const s = p.store;
  fs.mkdirSync(p.vdir, { recursive: true });
  fs.writeFileSync(path.join(p.vdir, '.lock'), JSON.stringify({ pid: 4242, at: Date.now(), n: 'x' }));
  let said = 0;
  const wait = (alive) => s.waitWhileBusy(4242, { limitMs: 60, stepMs: 10, alive: () => alive, onWait: () => { said++; } });
  assert.equal(await wait(true), false);
  assert.equal(said, 1);
  assert.equal(await wait(false), true);
  fs.unlinkSync(path.join(p.vdir, '.lock'));
  assert.equal(await wait(true), true);
  assert.equal(said, 1);
});

// ------------------------------------------------------------------- routes

test('the automatic backup at start: once when the code changed, logged as start; nothing when unchanged', async (t) => {
  const h = await startHub(t);
  const quiet = { log() {}, warn() {} };
  const v = await h.hub.autoBackup(quiet);
  assert.equal(v.kind, 'auto');
  assert.equal(await h.hub.autoBackup(quiet), null);
  assert.equal(h.hub.backups.versions().length, 1);
  const e = h.hub.audit.read(10).entries.filter((x) => x.event === 'backup_made');
  assert.equal(e.length, 1);
  assert.equal(e[0].detail.by, 'start');
  assert.equal(h.config.backups.autoAtStart, false, 'the test hub never backs up by itself');
});

const until = async (what) => { while (!what()) await new Promise((r) => setImmediate(r)); };
const logged = (h) => { const r = new AuditLog(path.join(h.config.dataDir, 'audit.log')).read(50); return { ok: r.chainOk, events: r.entries.map((e) => e.event).reverse(), entries: r.entries }; };

test('stopping during a save: the save is finished, answered and logged before "stop"; nothing new is taken on meanwhile', async (t) => {
  const h = await startHub(t);
  const c = h.makeDevice('control');
  for (let i = 0; i < 300; i++) write(h.project, `docs/n${i}.md`, 'n' + i);
  const closed = new Promise((r) => h.server.once('close', r));
  const save = h.as(c, 'POST', '/api/backups', { body: { label: 'late' } });
  await until(() => h.hub.savingNow());
  h.hub.shutdown();
  const [other, beat, again] = await Promise.all([h.as(c, 'GET', '/api/backups'), h.op('POST', '/op/heartbeat'), h.op('POST', '/op/shutdown')]);
  assert.equal(other.status, 503);
  assert.equal(other.json.error, 'stopping');
  assert.equal(beat.status, 503);
  assert.equal(again.status, 202, 'a second npm stop is no error');
  assert.equal((await save).status, 201);
  await closed;
  const log = logged(h);
  assert.deepEqual(log.events, ['start', 'backup_made', 'stop']);
  assert.equal(log.ok, true);
});

test('stopping does not wait for ever: the save is cancelled, and nothing it does later reaches the log', async (t) => {
  const h = await startHub(t, { overrides: { backups: { stopWaitMs: 0 } } });
  const c = h.makeDevice('control');
  for (let i = 0; i < 300; i++) write(h.project, `docs/n${i}.md`, 'n' + i);
  const closed = new Promise((r) => h.server.once('close', r));
  const save = h.as(c, 'POST', '/api/backups', { body: {} }).catch(() => null);
  await until(() => h.hub.savingNow());
  h.hub.shutdown();
  await closed;
  await save;
  const next = new AuditLog(path.join(h.config.dataDir, 'audit.log'));
  next.append('start'); // the next hub
  h.hub.audit.append('backup_made'); // a late line of the old one
  const log = logged(h);
  assert.deepEqual(log.events, ['start', 'backup_fail', 'stop', 'start']);
  assert.equal(log.entries[2].detail.reason, 'stopped');
  assert.equal(log.ok, true);
  assert.equal(h.hub.savingNow(), false);
});

test('stopping during the check at start: no save is begun and nothing is logged about it', async (t) => {
  const h = await startHub(t);
  const closed = new Promise((r) => h.server.once('close', r));
  const auto = h.hub.autoBackup({ log() {}, warn() {} });
  h.hub.shutdown();
  assert.equal(await auto, null);
  await closed;
  assert.deepEqual(logged(h).events, ['start', 'stop']);
  assert.equal(h.hub.backups.versions().length, 0);
});

test('a revert asked for during a save answers busy and leaves the sign-in code usable', async (t) => {
  const h = await startHub(t, { overrides: { backups: { cooldownMs: 0 } } });
  const c = h.makeDevice('control');
  const id = (await h.as(c, 'POST', '/api/backups', { body: {} })).json.version.id;
  for (let i = 0; i < 300; i++) write(h.project, `docs/n${i}.md`, 'n' + i);
  h.hub.verifier.lastUsedStep = -1;
  const save = h.as(c, 'POST', '/api/backups', { body: {} });
  await until(() => h.hub.savingNow());
  const busy = await h.as(c, 'POST', `/api/backups/${id}/revert`, { body: { code: h.currentCode() } });
  assert.equal(busy.status, 409);
  assert.equal(busy.json.error, 'busy');
  assert.equal(h.hub.verifier.lastUsedStep, -1, 'the code was not used');
  assert.equal((await save).status, 201);
  assert.equal((await h.as(c, 'POST', `/api/backups/${id}/revert`, { body: { code: h.currentCode() } })).status, 200);
});

test('"changed since the newest version": a check that began before a save is not believed after it', async (t) => {
  const h = await startHub(t, { overrides: { backups: { changedCacheMs: 60000 } } });
  const c = h.makeDevice('control');
  const [early, together, save] = await Promise.all([
    h.as(c, 'GET', '/api/backups'), h.as(c, 'GET', '/api/backups'),
    h.as(c, 'POST', '/api/backups', { body: {} }),
  ]);
  assert.equal(save.status, 201);
  assert.equal(early.status, 200);
  assert.equal(together.status, 200);
  assert.equal((await h.as(c, 'GET', '/api/backups')).json.changed, false, 'the code is what was just saved');
  write(h.project, 'src/cli.js', '// other');
  assert.equal((await h.as(c, 'GET', '/api/backups')).json.changed, false, 'remembered for a while');
});

test('a worker that cannot run (its file went away with a revert): the save is made on the main thread', async (t) => {
  const h = await startHub(t);
  const c = h.makeDevice('control');
  h.config.backups.uncloneable = () => {}; // starting the worker fails: its data cannot be handed over
  const r = await h.as(c, 'POST', '/api/backups', { body: { label: 'still works' } });
  assert.equal(r.status, 201);
  assert.equal((await h.as(c, 'GET', '/api/backups')).json.changed, false);
  const log = logged(h);
  assert.equal(log.events.includes('backup_fail'), false);
});

test('revert route: CSRF and Origin, versions checked before the code, busy logged, rollback logged, path lists', async (t) => {
  const h = await startHub(t);
  const c = h.makeDevice('control');
  const made = await h.as(c, 'POST', '/api/backups', { body: { label: 'good' } });
  assert.equal(made.status, 201);
  const id = made.json.version.id;
  const again = await h.op('POST', '/op/backup', { body: {} });
  assert.equal(again.status, 429, 'the CLI route shares the cooldown');
  h.hub.verifier.lastUsedStep = -1;
  const code = h.currentCode();
  assert.equal((await h.as(c, 'POST', `/api/backups/${id}/revert`, { body: { code }, headers: { 'X-CSRF-Token': null } })).status, 403);
  assert.equal((await h.as(c, 'POST', `/api/backups/${id}/revert`, { body: { code }, headers: { Origin: 'http://evil.test' } })).status, 403);
  // an unknown or damaged version answers before the code is checked, so the code is not used up
  assert.equal((await h.as(c, 'POST', '/api/backups/20261221-120000-abcd/revert', { body: { code } })).json.error, 'not_found');
  write(h.project, 'src/cli.js', '// broken');
  for (let i = 0; i < 45; i++) write(h.project, `public/js/added${String(i).padStart(2, '0')}.js`, '// ' + i);
  const plan = await h.as(c, 'GET', `/api/backups/${id}/plan`);
  assert.deepEqual(plan.json.changed, { paths: ['src/cli.js'], more: 0 });
  assert.equal(plan.json.removed.paths.length, 40);
  assert.equal(plan.json.removed.more, 5);
  assert.deepEqual(plan.json.needs, ['reload', 'hub_restart'], 'removed page files need a hub restart');
  // busy after a valid code is logged
  const lock = path.join(h.project, 'backups', 'versions', '.lock');
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }));
  const busy = await h.as(c, 'POST', `/api/backups/${id}/revert`, { body: { code } });
  assert.equal(busy.status, 409);
  assert.equal(busy.json.error, 'busy');
  fs.rmSync(lock);
  // a failed write that is rolled back
  const real = BackupStore.prototype._apply;
  let calls = 0;
  h.hub.backups._apply = function (files, p) { calls++; if (calls === 1) throw Object.assign(new Error('x'), { code: 'EIO' }); return real.call(this, files, p); };
  h.hub.verifier.lastUsedStep = -1;
  const failed = await h.as(c, 'POST', `/api/backups/${id}/revert`, { body: { code: h.currentCode() } });
  assert.equal(failed.status, 500, failed.text);
  assert.equal(failed.json.error, 'revert_failed');
  assert.equal(failed.json.rolledBack, true);
  delete h.hub.backups._apply;
  assert.equal(fs.readFileSync(path.join(h.project, 'src', 'cli.js'), 'utf8'), '// broken');
  const ev = h.hub.audit.read(50).entries;
  assert.ok(ev.some((x) => x.event === 'revert_fail' && x.detail.reason === 'busy'));
  const rf = ev.find((x) => x.event === 'revert_fail' && x.detail.reason === 'revert_failed');
  assert.equal(rf.detail.rolledBack, true);
  assert.ok(!ev.some((x) => x.event === 'revert_fail' && x.detail.to === '20261221-120000-abcd'));
  assert.ok(h.hub.audit.read(50).chainOk);
  const list = await h.as(c, 'GET', '/api/backups');
  assert.equal(list.json.unfinished, null);
});
