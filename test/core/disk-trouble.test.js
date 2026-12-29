// What happens to the security log and the device list when the disk or a power cut gets in the way.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuditLog } from '../../src/auth/audit.js';
import { DeviceStore } from '../../src/auth/devices.js';

const DAY = 86400000;
const OPTS = { idleMs: 30 * DAY, shortIdleMs: DAY, absoluteMs: 90 * DAY, maxDevices: 20, lastSeenWriteMs: 60000 };
function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-disk-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('security log: an entry after a cut-off line keeps its own line, and the damage stays visible', (t) => {
  const file = path.join(tmp(t), 'audit.log');
  const a = new AuditLog(file);
  a.append('start');
  a.append('login_ok');
  fs.appendFileSync(file, '{"at":1,"event":"log'); // the write a power cut stopped
  const b = new AuditLog(file);
  b.append('login_fail');
  b.append('lockout');
  const { entries, chainOk } = b.read();
  assert.deepEqual(entries.map((e) => e.event), ['lockout', 'login_fail', 'unreadable_line', 'login_ok', 'start']);
  assert.equal(chainOk, false);
  assert.equal(fs.readFileSync(file, 'utf8').includes('\n\n'), false);
});

test('security log: a changed file is always checked again, an unchanged one is not', (t) => {
  const file = path.join(tmp(t), 'audit.log');
  const a = new AuditLog(file);
  for (let i = 0; i < 5; i++) a.append('login_ok', { detail: `n${i}` });
  let checks = 0;
  const real = a.verify.bind(a);
  let checkedLines = 0;
  a.verify = (l, p) => { checks++; checkedLines = l.length; return real(l, p); };
  assert.equal(a.read().chainOk, true);
  assert.equal(a.read().chainOk, true);
  assert.equal(checks, 1);
  a.append('logout');
  assert.equal(a.read().chainOk, true);
  assert.equal(checks, 2);
  assert.equal(checkedLines, 1, 'only the added entry');
  const st = fs.statSync(file);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"n2"', '"n9"')); // same length
  fs.utimesSync(file, st.atime, new Date(st.mtimeMs + 5));
  assert.equal(a.read().chainOk, false);
});

test('security log: an edit of the same length with the file time put back is found on the next read', (t) => {
  const file = path.join(tmp(t), 'audit.log');
  const a = new AuditLog(file);
  for (let i = 0; i < 5; i++) a.append('login_ok', { detail: `n${i}` });
  const whole = new Date(1_700_000_000_000); // a time every file system can hold exactly
  fs.utimesSync(file, whole, whole);
  assert.equal(a.read().chainOk, true);
  const before = fs.statSync(file);
  const text = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, text.replace('"n2"', '"n9"'));
  fs.utimesSync(file, whole, whole);
  const after = fs.statSync(file);
  assert.deepEqual([after.size, after.mtimeMs], [before.size, before.mtimeMs], 'nothing but the bytes tells them apart');
  assert.equal(a.read().chainOk, false);
  assert.equal(a.read().chainOk, false, 'and it stays found');
  fs.writeFileSync(file, text);
  assert.equal(a.read().chainOk, true);
});

test('security log: nothing is written any more once it is closed', (t) => {
  const file = path.join(tmp(t), 'audit.log');
  const old = new AuditLog(file);
  old.append('stop');
  old.close();
  const next = new AuditLog(file);
  next.append('start');
  assert.equal(old.append('backup_made'), null);
  assert.deepEqual(next.read().entries.map((e) => e.event), ['start', 'stop']);
  assert.equal(next.read().chainOk, true);
});

test('security log: an old entry changed together with a new one added is still found', (t) => {
  const file = path.join(tmp(t), 'audit.log');
  const a = new AuditLog(file);
  for (let i = 0; i < 5; i++) a.append('login_ok', { detail: `n${i}` });
  assert.equal(a.read().chainOk, true);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"n2"', '"n9"'));
  a.append('logout');
  assert.equal(a.read().chainOk, false);
});

const fill = (file, n = 5) => { const a = new AuditLog(file); for (let i = 0; i < n; i++) a.append('login_ok', { detail: `n${i}` }); return a; };
const endOf = (file) => JSON.parse(fs.readFileSync(file + '.end.json', 'utf8'));

test('security log: a log cut short, deleted or swapped for another valid one is found, also after a restart and new entries', (t) => {
  const dir = tmp(t);
  const other = path.join(dir, 'other.log');
  fill(other, 9);
  const cases = {
    cut: (f) => fs.writeFileSync(f, fs.readFileSync(f, 'utf8').split('\n').slice(0, 3).join('\n') + '\n'),
    deleted: (f) => fs.unlinkSync(f),
    emptied: (f) => fs.writeFileSync(f, ''),
    swapped: (f) => fs.copyFileSync(other, f),
  };
  for (const [name, harm] of Object.entries(cases)) {
    const file = path.join(dir, name + '.log');
    const running = fill(file);
    assert.equal(running.read().chainOk, true, name);
    harm(file);
    assert.equal(running.read().chainOk, false, name + ': seen by the running hub before any new entry');
    const next = new AuditLog(file);
    assert.equal(next.verify(), true, name + ': the chain alone says nothing');
    assert.equal(next.read().chainOk, false, name + ': after a restart');
    for (let i = 0; i < 8; i++) next.append('start');
    assert.equal(next.read().chainOk, false, name + ': new entries do not hide it');
    assert.equal(new AuditLog(file).read().chainOk, false, name + ': nor does the next restart');
  }
});

test('security log: a stop between the entry and its end record is no alarm; the end is caught up by the next entry', (t) => {
  const file = path.join(tmp(t), 'audit.log');
  const a = fill(file, 3);
  assert.equal(endOf(file).count, 3);
  const behind = fs.readFileSync(file + '.end.json');
  a.append('logout');
  a.append('stop');
  fs.writeFileSync(file + '.end.json', behind); // two entries further than recorded
  const b = new AuditLog(file);
  assert.equal(b.read().chainOk, true);
  b.append('start');
  assert.deepEqual([endOf(file).count, endOf(file).last], [6, b.lastHash]);
  assert.equal(new AuditLog(file).read().chainOk, true);
  // the end record cannot be written: the entry is still logged and nothing is alarmed
  fs.unlinkSync(file + '.end.json');
  fs.mkdirSync(file + '.end.json');
  assert.ok(b.append('login_ok'));
  assert.equal(b.read().chainOk, true);
});

test('security log: a log from before the end record is taken over once, and says so; a deleted end record is found', (t) => {
  const file = path.join(tmp(t), 'audit.log');
  fill(file, 4);
  fs.unlinkSync(file + '.end.json'); // as an older version leaves it
  const a = new AuditLog(file);
  assert.equal(a.read().chainOk, true, 'no false alarm');
  assert.equal(fs.existsSync(file + '.end.json'), false, 'reading writes nothing');
  a.append('start');
  a.append('login_ok');
  assert.deepEqual(a.read(3).entries.map((e) => [e.event, e.detail]), [['login_ok', null], ['start', null], ['log_end_kept', { entries: 4 }]]);
  assert.equal(endOf(file).count, 7);
  const b = new AuditLog(file);
  b.append('stop');
  assert.equal(b.read(50).entries.filter((e) => e.event === 'log_end_kept').length, 1);
  assert.equal(b.read().chainOk, true);
  fs.unlinkSync(file + '.end.json');
  const c = new AuditLog(file);
  c.append('start');
  assert.equal(c.read().chainOk, false);
  assert.equal(new AuditLog(file).read().chainOk, false);
  fs.writeFileSync(file + '.end.json', 'damaged');
  assert.equal(new AuditLog(file).read().chainOk, false);
});

test('devices: a disk error on the last-seen write does not fail the request; one that matters still does', (t) => {
  let now = 1_000_000;
  const s = new DeviceStore(path.join(tmp(t), 'devices.json'), OPTS, { now: () => now, warn: () => {} });
  const { device, token } = s.create({ name: 'PC', ip: '127.0.0.1', userAgent: 'x', remember: true, loopback: true });
  s.save = () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); };
  now += 2 * OPTS.lastSeenWriteMs;
  assert.equal(s.authenticate(token, { ip: '127.0.0.1' })?.id, device.id);
  assert.throws(() => s.setTotpLastStep(5), /EPERM/); // the replay guard must reach the disk
  now += 200 * DAY;
  assert.equal(s.authenticate(token), null); // expired: refused all the same
});

test('devices: a minimised page\'s own reads do not put off the idle sign-out', (t) => {
  let now = 1_000_000;
  const s = new DeviceStore(path.join(tmp(t), 'devices.json'), OPTS, { now: () => now, warn: () => {} });
  const { device, token } = s.create({ name: 'PC', ip: '127.0.0.1', userAgent: 'x', remember: false, loopback: true });
  const readUntilOut = () => {
    const from = now;
    while (s.authenticate(token, { ip: '10.0.0.9', userAgent: 'y', background: true })) { now += 30000; assert.ok(now - from < 3 * DAY); }
    return now - from;
  };
  now += DAY / 2;
  assert.ok(s.authenticate(token, { ip: '127.0.0.1' }), 'an ordinary request moves the limit');
  const seen = now;
  assert.equal(readUntilOut(), DAY);
  assert.equal(device.lastSeenAt, seen);
  assert.equal(device.lastIp, '10.0.0.9', 'but where it came from is shown');
});

test('devices: a background read keeps its address and browser, and writes only when they changed', (t) => {
  let now = 1_000_000;
  const file = path.join(tmp(t), 'devices.json');
  const s = new DeviceStore(file, OPTS, { now: () => now, warn: () => {} });
  const { device, token } = s.create({ name: 'PC', ip: '127.0.0.1', userAgent: 'mine', remember: false, loopback: true });
  const seen = device.lastSeenAt;
  let writes = 0;
  const save = s.save.bind(s);
  s.save = () => { writes++; save(); };
  const reads = (n, from) => { for (let i = 0; i < n; i++) { now += 30000; assert.ok(s.authenticate(token, { ...from, background: true })); } };
  reads(20, { ip: '127.0.0.1', userAgent: 'mine' });
  assert.equal(writes, 0, 'nothing changed: nothing written');
  reads(20, { ip: '10.0.0.9', userAgent: 'theirs' });
  assert.equal(writes, 1);
  const kept = JSON.parse(fs.readFileSync(file, 'utf8')).devices[0];
  assert.deepEqual([kept.lastIp, kept.userAgent, kept.lastSeenAt], ['10.0.0.9', 'theirs', seen]);
  assert.equal(s.list(null)[0].lastIp, '10.0.0.9');
});

test('devices: the list still answers when an expired device cannot be dropped from the file', (t) => {
  let now = 1_000_000;
  const s = new DeviceStore(path.join(tmp(t), 'devices.json'), OPTS, { now: () => now, warn: () => {} });
  s.create({ name: 'PC', ip: '127.0.0.1', userAgent: 'x', remember: true, loopback: true });
  s.save = () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); };
  now += 200 * DAY;
  assert.deepEqual(s.list(), []);
  assert.throws(() => s.create({ name: 'B', ip: '127.0.0.1', userAgent: 'x', remember: true, loopback: true }), /EPERM/);
});

test('devices: "ran out by itself" is forgotten when everything, or every other device, is signed out', (t) => {
  let now = 1_000_000;
  const s = new DeviceStore(path.join(tmp(t), 'devices.json'), OPTS, { now: () => now, warn: () => {} });
  const make = () => s.create({ name: 'PC', ip: '127.0.0.1', userAgent: 'x', remember: true, loopback: true });
  for (const signOut of [() => s.revokeAll(), () => s.revokeOthers(make().device.id)]) {
    const { token } = make();
    now += 200 * DAY;
    assert.equal(s.authenticate(token), null);
    assert.equal(s.ranOut(token), true);
    signOut();
    assert.equal(s.ranOut(token), false);
  }
});

test('devices: a damaged file is kept beside the new one', (t) => {
  const dir = tmp(t);
  const file = path.join(dir, 'devices.json');
  fs.writeFileSync(file, '{"devices":[{"id"');
  const warned = [];
  const s = new DeviceStore(file, OPTS, { now: () => 42, warn: (m) => warned.push(m) });
  s.save();
  assert.equal(fs.readFileSync(path.join(dir, 'devices.json.damaged-42'), 'utf8'), '{"devices":[{"id"');
  assert.match(warned.join(), /damaged-42/);
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')));
});
