// A device that is locked, signed out or given a smaller role while its request is being worked on.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startHub, stubSessions, SID1 } from './helpers.js';

/** A hub whose next scan first does `during.fn` (once). */
async function hub(t) {
  const during = { fn: null };
  const run = () => { const fn = during.fn; during.fn = null; fn?.(); };
  const sessions = stubSessions();
  const scan = sessions.scanSessions;
  sessions.scanSessions = async (o) => { run(); return scan(o); };
  const h = await startHub(t, { sessions });
  return { h, during, run };
}

const CHANGES = [
  ['signed out', 401, 'unauthenticated', (h, d) => h.hub.devices.revoke(d.id)],
  ['screen locked', 423, 'screen_locked', (h, d) => h.hub.devices.lockScreen(h.hub.devices.get(d.id))],
  ['view only now', 403, 'forbidden', (h, d) => h.hub.devices.setRole(d.id, 'view')],
];

for (const [name, status, error, change] of CHANGES) {
  test(`${name} while the marks wait for the scan: nothing is saved`, async (t) => {
    const { h, during } = await hub(t);
    const d = h.makeDevice();
    during.fn = () => change(h, d);
    const r = await h.as(d, 'POST', `/api/sessions/${SID1}/marks`, { body: { pin: true } });
    assert.deepEqual([r.status, r.json], [status, { error }]);
    const boss = h.makeDevice();
    const all = (await h.as(boss, 'GET', '/api/sessions')).json.accounts.flatMap((a) => a.sessions);
    assert.equal(all.find((s) => s.id === SID1).marks, null);
  });
}

for (const [name, status, error, change] of CHANGES.slice(0, 2)) {
  test(`${name} while a GET runs: no answer, an error answer neither`, async (t) => {
    const { h, during } = await hub(t);
    for (const url of ['/api/sessions', '/api/sessions/nope/detail']) {
      const d = h.makeDevice();
      during.fn = () => change(h, d);
      const r = await h.as(d, 'GET', url);
      assert.deepEqual([r.status, r.json], [status, { error }], url);
    }
  });
}

test('given a smaller role while a control GET runs: 403', async (t) => {
  const { h, during } = await hub(t);
  const d = h.makeDevice();
  during.fn = () => h.hub.devices.setRole(d.id, 'view');
  const r = await h.as(d, 'GET', '/api/away/check');
  assert.deepEqual([r.status, r.json], [403, { error: 'forbidden' }]);
});

test('signed out while a usage refresh waits for the scan: no reading', async (t) => {
  const { h, during } = await hub(t);
  const d = h.makeDevice();
  during.fn = () => h.hub.devices.revoke(d.id);
  const r = await h.as(d, 'POST', '/api/usage/refresh', { body: { account: 'main' } });
  assert.deepEqual([r.status, r.json], [401, { error: 'unauthenticated' }]);
});

test('signed out while Away waits its turn: it stays off and the code is not used', async (t) => {
  const { h } = await hub(t);
  const d = h.makeDevice();
  const check = h.hub.throttle.check.bind(h.hub.throttle);
  h.hub.throttle.check = (ip) => { h.hub.devices.revoke(d.id); return check(ip); };
  h.hub.verifier.lastUsedStep = -1;
  const r = await h.as(d, 'POST', '/api/away', { body: { on: true, code: h.currentCode() } });
  assert.deepEqual([r.status, r.json], [401, { error: 'unauthenticated' }]);
  assert.equal(h.hub.prompts.away().on, false);
  assert.equal(h.hub.verifier.lastUsedStep, -1);
});

test('signed out while a revert waits out its answer time: no file is written', async (t) => {
  const { h } = await hub(t);
  const d = h.makeDevice();
  const made = await h.as(d, 'POST', '/api/backups', { body: { label: 'one' } });
  assert.equal(made.status, 201);
  const file = path.join(h.project, 'src', 'cli.js');
  fs.writeFileSync(file, '// cli v2');
  const verify = h.hub.verifier.verify.bind(h.hub.verifier);
  h.hub.verifier.verify = (...a) => { const ok = verify(...a); h.hub.devices.revoke(d.id); return ok; };
  h.hub.verifier.lastUsedStep = -1;
  const r = await h.as(d, 'POST', `/api/backups/${made.json.version.id}/revert`, { body: { code: h.currentCode() } });
  assert.deepEqual([r.status, r.json], [401, { error: 'unauthenticated' }]);
  assert.equal(fs.readFileSync(file, 'utf8'), '// cli v2');
});
