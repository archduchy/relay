// Every unit test, in independent parts side by side (the same tests as `npm test`, sooner): node test/parts.mjs
// The two slow files run in halves of their own; a half is a name pattern and its exact opposite, so none is left out.
// Prints each part's counts and compares the sum with the tests written in the files.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const list = (d) => fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith('.test.js')).map((f) => d + '/' + f);
const HOOK = 'test/core/hook-route.test.js', REVIEW = 'test/core/backups-review.test.js';
const core = list('test/core'), sessions = list('test/sessions');
const parts = [
  ['hook client', ['--test-name-pattern=/^hook client/', HOOK]],
  ['hook route', ['--test-skip-pattern=/^hook client/', HOOK]],
  ['backups review', [REVIEW]],
  ['core', ['--test-concurrency=4', ...core.filter((f) => f !== HOOK && f !== REVIEW)]],
  ['sessions', ['--test-concurrency=2', ...sessions]],
];
const written = [...core, ...sessions].reduce((n, f) => n + (fs.readFileSync(path.join(root, f), 'utf8').match(/^test\(/gm) || []).length, 0);
const run = ([name, args]) => new Promise((done) => {
  const t = Date.now();
  let out = '';
  const p = spawn(process.execPath, ['--test', '--test-reporter=spec', ...args], { cwd: root, windowsHide: true });
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { out += d; });
  p.on('close', (code) => {
    const n = (k) => Number((new RegExp('^\\S+ ' + k + ' (\\d+)', 'm').exec(out) || [])[1] || 0);
    const r = { name, code, tests: n('tests'), pass: n('pass'), fail: n('fail') + n('cancelled'), skipped: n('skipped') + n('todo') };
    console.log(`${r.code === 0 ? 'ok   ' : 'FAIL '} ${name.padEnd(15)} ${r.pass} of ${r.tests} passed, ${Math.round((Date.now() - t) / 1000)} s`);
    if (code !== 0) console.log(out.slice(Math.max(0, out.indexOf('failing tests:'))).slice(0, 6000));
    done(r);
  });
});
const all = await Promise.all(parts.map(run));
const sum = (k) => all.reduce((n, r) => n + r[k], 0);
console.log(`${sum('pass')} passed, ${sum('fail')} failed, ${sum('skipped')} skipped; ${written} tests written in the files`);
process.exit(all.every((r) => r.code === 0) && sum('tests') >= written && !sum('skipped') ? 0 : 1);
