// The data folder is locked down beside the rest of a start, and nothing in it is touched before that is done.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureDataDir, ensureDataDirBeside } from '../../src/auth/secretstore.js';

const win = { skip: process.platform !== 'win32' };
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const folder = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-beside-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return path.join(d, 'data'); };

test('start: the caller goes on while icacls works, and the folder counts as done only after it', win, async (t) => {
  const dir = folder(t), calls = [];
  let over = null;
  const ready = ensureDataDirBeside(dir, { run: (file, args, opts, done) => { calls.push([file, ...args, opts.timeout, opts.windowsHide]); over = done; } });
  let done = false;
  ready.then(() => { done = true; });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(done, false);
  assert.deepEqual(calls, [['icacls', dir, '/inheritance:r', '/grant:r', `${process.env.USERNAME}:(OI)(CI)F`, 15000, true]]);
  over(null);
  await ready;
  const said = [];
  ensureDataDir(dir, { warn: (m) => said.push(m) }); // does not run icacls a second time
  await ensureDataDirBeside(dir, { run: () => assert.fail('asked twice') });
  assert.deepEqual(said, []);
});

test('start: icacls that fails is a warning, as before, and the start goes on', win, async (t) => {
  const said = [];
  await ensureDataDirBeside(folder(t), { warn: (m) => said.push(m), run: (f, a, o, done) => done(new Error('C:\\secret')) });
  assert.deepEqual(said, ['warning: icacls failed; data folder permissions not restricted']);
});

test('start: the real icacls leaves only this user on the folder, the same as the waiting way', win, async (t) => {
  const { execFileSync } = await import('node:child_process');
  const rights = (d) => execFileSync('icacls', [d], { encoding: 'utf8', windowsHide: true }).replaceAll(d, '').replace(/\s+/g, ' ').trim();
  const a = folder(t), b = folder(t);
  await ensureDataDirBeside(a);
  ensureDataDir(b);
  assert.equal(rights(a), rights(b));
  assert.equal(rights(a).match(/:\(/g)?.length, 1, rights(a));
});

test('start: icacls that cannot even be started is the same warning', win, async (t) => {
  const said = [], dir = folder(t);
  await ensureDataDirBeside(dir, { warn: (m) => said.push(m), run: () => { throw Object.assign(new Error('spawn ENOMEM'), { code: 'ENOMEM' }); } });
  assert.deepEqual(said, ['warning: icacls failed; data folder permissions not restricted']);
  await ensureDataDirBeside(dir, { run: () => assert.fail('asked twice') });
});

// The real start in a process of its own. `icacls` is this text: what stands in for the program. It writes what happens, in order.
async function startHub(t, icacls, { data = folder(t), until = /listening/ } = {}) {
  const pre = path.join(path.dirname(data), 'pre.mjs');
  fs.mkdirSync(path.dirname(data), { recursive: true });
  fs.writeFileSync(pre, `import fs from 'node:fs';
import cp from 'node:child_process';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
const real = cp.execFile, make = http.createServer, data = process.env.HUB_DATA_DIR;
cp.execFile = (file, args, opts, done) => { if (file !== 'icacls') return real(file, args, opts, done); ${icacls} };
http.createServer = (...a) => { console.log('server made'); return make(...a); };
syncBuiltinESMExports();
`);
  const cli = fileURLToPath(new URL('../../src/cli.js', import.meta.url));
  const p = spawn(process.execPath, ['--import', pathToFileURL(pre).href, cli, 'start'], { env: { ...process.env, HUB_DATA_DIR: data, HUB_PORT: String(await freePort()) }, windowsHide: true });
  const over = new Promise((r) => p.on('close', r));
  t.after(async () => { p.kill(); await over; });
  let out = '';
  const seen = new Promise((r) => { for (const s of [p.stdout, p.stderr]) s.setEncoding('utf8').on('data', (x) => { out += x; if (until.test(out)) r(); }); });
  const code = await Promise.race([seen.then(() => null), over]);
  return { out, code };
}

test('start: the hub makes no server and writes nothing before the folder is done', win, async (t) => {
  const r = await startHub(t, `setTimeout(() => { console.log('icacls over, in the folder: ' + fs.readdirSync(data).length); done(null); }, 2500);`);
  assert.equal(r.code, null, r.out);
  assert.deepEqual(r.out.split(/\r?\n/).slice(0, 2), ['icacls over, in the folder: 0', 'server made'], r.out);
});

test('start: a hub whose icacls cannot be started says so and runs', win, async (t) => {
  const r = await startHub(t, `throw Object.assign(new Error('spawn UNKNOWN'), { code: 'UNKNOWN' });`);
  assert.equal(r.code, null, r.out);
  assert.match(r.out, /^warning: icacls failed; data folder permissions not restricted$/m);
});

test('start: a data folder that cannot be made ends the start with one line', win, async (t) => {
  const file = folder(t);
  fs.writeFileSync(file, 'a file in its place');
  const r = await startHub(t, 'done(null);', { data: file, until: /listening/ });
  assert.equal(r.code, 1, r.out);
  assert.deepEqual(r.out.trim().split(/\r?\n/), ['error: EEXIST']);
});
