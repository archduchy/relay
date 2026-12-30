// Throwaway hub with stub sessions/usage on a free port 4410-4419. Never touches the real data folder or port 4317.
// Code under test: env HUB_CODE (default: this project; a saved version's files folder works too).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CODE = path.resolve(process.env.HUB_CODE || path.join(HERE, '..', '..'));
const imp = (p) => import(pathToFileURL(path.join(CODE, p)).href);

export async function freePort(from, to) {
  for (let p = from; p <= to; p++) {
    const ok = await new Promise((r) => { const s = net.createServer(); s.once('error', () => r(false)); s.listen(p, '127.0.0.1', () => s.close(() => r(true))); });
    if (ok) return p;
  }
  throw new Error('no free port ' + from + '-' + to);
}

const FROM = 4410 + (Number(process.env.HUB_UI_OFFSET) || 0) + 3 * (Number(process.env.HUB_UI_LANE) || 0); // HUB_UI_OFFSET=10: ports from 4420 (and 9420), beside another run
const HISTORIES = () => ({ at: Date.now(), projects: [
  { project: 'Sample Game', files: 412, bytes: 3.1e9, oldestAt: Date.now() - 80 * 86400000, newestAt: Date.now() },
  { project: '<b>shop</b> ' + WORD, files: 3, bytes: 5.2e6, oldestAt: Date.now() - 9 * 86400000, newestAt: Date.now() - 86400000 },
], largest: [{ project: 'Sample Game', title: '<img src=x onerror=window.__pwn=1> ' + LONG, bytes: 2.4e8, lastAt: Date.now() - 3600000 }, { project: 'Sample Game', title: 'Session 4', bytes: 9000, lastAt: Date.now() - 7200000 }] });
const uid = (i) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
const ACC = ['main', 'account2', 'account3', 'account4', 'account5'];
const LABEL = (a) => (a === 'main' ? 'Main account' : 'Account ' + a.slice(7));
const FLAGS = ['working', 'needs_you', 'stuck', 'idle', 'near_full'];
const LONG = 'Rework the whole inventory replication layer so that every remote validates its arguments and the client prediction never desyncs after a respawn';
const WORD = 'Supercalifragilisticexpialidocious_unbroken_identifier_InventoryReplicationControllerServiceImplementationV2_final_final';

export function makeSessions(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = ACC[i % 5];
    const worker = i >= 5 && i % 6 === 5;
    out.push({
      id: uid(i + 1), account: a, accountLabel: LABEL(a),
      title: i % 11 === 3 ? LONG : i % 13 === 4 ? WORD : 'Session ' + (i + 1) + ' build the shop screen',
      cwd: i % 9 === 7 ? 'D:\\claude\\' + WORD : 'D:\\claude\\project ' + (i % 4),
      project: i % 9 === 7 ? WORD : 'project ' + (i % 4),
      flag: FLAGS[i % 5], model: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-fable-5-2'][i % 3],
      contextTokens: (i * 17000) % 250000, contextLimit: 240000,
      activity: i % 7 === 2 ? LONG + '. ' + LONG + '. ' + WORD : 'Editing src/server.js',
      lastActivityAt: Date.now() - i * 61000,
      ...(worker ? { parentId: uid(i - 4) } : {}),
      // why it needs you, its steps, its newest answer; every fourth of each is left out, as an older hub does
      ...(i % 5 === 1 ? { need: ['question', 'slow', 'box', undefined][((i - 1) / 5) % 4] } : {}),
      ...(i % 4 === 0 ? { plan: { done: (4 + i / 4) % 8, total: 7, current: i === 12 ? null : i % 12 === 8 ? LONG.slice(0, 120) : 'running the tests' } } : {}),
      ...(i % 4 === 3 ? {} : { answeredAt: Date.now() - i * 61000 }),
      ...(i % 5 === 1 ? { question: 'Which layout should the shop use? ' + LONG + ' ' + WORD } : {}),
    });
  }
  return out;
}
const steps = () => ['Read the shop code', LONG.slice(0, 200), WORD, 'Write the remote', 'Running the tests', 'Fix what they find', 'Write the handoff'].map((text, i) => ({ text, status: i < 4 ? 'completed' : i === 4 ? 'in_progress' : 'pending' }));
const messages = (now) => [
  { role: 'user', text: 'Please fix the shop screen.\n' + LONG.repeat(3), at: now - 600000 },
  { role: 'assistant', text: 'Done. Here is the code:\n\nconst veryLongVariableName_that_does_not_wrap = await remoteFunction.InvokeServer({ item: "sword", quantity: 1, currency: "coins" });\n' + WORD, at: now - 500000 },
  { role: 'tool', text: WORD + WORD, at: now - 400000 },
  { role: 'peer', from: WORD, text: 'peer message with a https://example.invalid/' + WORD, at: now - 300000 },
  { role: 'assistant', text: Array.from({ length: 40 }, (_, i) => 'line ' + i).join('\n'), at: now - 100000 },
];

// A history as the hub pages it: `state.history` (oldest first), a cursor and a key per message. A message with `whole` is
// a shortened one; `state.holes`: so many empty pages come before the next one with something in it.
const CUR = /^c([0-9a-z]+)\.0$/, KEY = /^k([0-9a-z]+)\.0\.0{8}$/;
const keyed = (m, i) => { const { whole, ...x } = m; return { ...x, key: 'k' + i.toString(36) + '.0.00000000', ...(whole ? { cut: true } : {}) }; };
function pageOf(state, { limit = 30, before = null } = {}) {
  const end = before ? parseInt(CUR.exec(before)[1], 36) : state.history.length;
  if (before && state.holes > 0) { state.holes--; return { messages: [], older: before }; }
  const from = Math.max(0, end - limit);
  return { messages: state.history.slice(from, end).map((m, i) => keyed(m, from + i)), older: from > 0 ? 'c' + from.toString(36) + '.0' : null };
}
function wholeOf(state, key) { const m = state.history[parseInt(KEY.exec(key)[1], 36)]; return m ? { ...m, text: m.whole || m.text, whole: undefined } : null; }

/** variant: full | empty | many. prompts=false leaves Away mode off. */
export async function startHub({ variant = 'full', sessions: n, prompts = true, operator = true } = {}) {
  const { loadConfig, dataPath } = await imp('src/config.js');
  const { createServer } = await imp('src/http/server.js');
  const { totpAt } = await imp('src/auth/totp.js'), { readExistingKey } = await imp('src/auth/secretstore.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ui-'));
  const data = path.join(dir, 'data'), usageRoot = path.join(dir, 'local'), project = path.join(dir, 'project');
  fs.mkdirSync(data, { recursive: true });
  for (const [rel, body] of [['package.json', '{}'], ['src/cli.js', '// v1'], ['src/http/server.js', '// v1'], ['public/index.html', 'v1'], ['docs/a.md', 'a']]) {
    fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true }); fs.writeFileSync(path.join(project, rel), body);
  }
  const empty = variant === 'empty';
  const list = empty ? [] : makeSessions(n ?? (variant === 'many' ? 200 : 40));
  const now = Date.now(), iso = (d) => new Date(now + d).toISOString();
  if (!empty) {
    for (const [k, a] of ACC.slice(1).entries()) {
      const f = path.join(usageRoot, 'Claude-Account' + a.slice(7), 'plan-usage-history.json');
      fs.mkdirSync(path.dirname(f), { recursive: true });
      const samples = Array.from({ length: 30 }, (_, i) => ({ t: now - (30 - i) * 900000 - (k === 3 ? 9 * 86400000 : 0), u: { fh: Math.min(100, k * 20 + i * 2), sd: Math.min(100, 30 + k * 22 + i / 3), sn: 12, so: 40, xu: 3 } }));
      fs.writeFileSync(f, JSON.stringify({ version: 2, samples: k === 3 ? samples.slice(0, 2) : samples }));
    }
    const win = (l, p, r) => ({ label: l, percentUsed: p, resetsAt: r });
    fs.writeFileSync(path.join(data, 'usage.json'), JSON.stringify({ version: 1, accounts: {
      main: { plan: 'Max (20x)', readAt: iso(-7200000), windows: [win('Weekly · all models', 96, iso(2 * 86400000)), win('5-hour', 83, iso(3600000)), win('Weekly · Fable', 41, iso(2 * 86400000))], extraUsage: { enabled: true } },
      account2: { plan: 'Max (20x)', readAt: iso(-80000000), windows: [win('Weekly · Fable', 71, iso(86400000))], extraUsage: null },
      account3: { plan: 'Enterprise Premium Plan', readAt: iso(-86400000 * 9), windows: [win('Weekly · Fable', 99, iso(-3600000))], extraUsage: null },
    } }));
  }
  let port = await freePort(FROM, 4429);
  const link = path.join(dir, 'link');
  const mkcfg = () => loadConfig({}, { port, dataDir: data, loginMinMs: 0, usage: { root: usageRoot, cooldownMs: 1000 },
    prompts: { orphanMs: 3600000 }, outbox: { waitingCheckMs: Number(process.env.HUB_UI_WAIT_MS) || 300 }, backups: { root: project, autoAtStart: false, cooldownMs: 100 },
    questions: { dir: path.join(link, 'questions') }, orders: { dir: path.join(link, 'orders'), queue: path.join(link, 'queue.json') }, // (not there until a check makes them)
    // batch 6: what the hub says of itself comes from this throwaway project, never from the real settings or powercfg
    health: { codeDir: path.join(project, 'src'), settingsFile: path.join(dir, 'settings.json'), powercfg: () => null } });
  let config = mkcfg();
  const state = { fail: false, list, steps: steps(), history: messages(Date.now()), holes: 0, detail: {}, edits: {} };
  const stub = {
    scanSessions: async () => { if (state.fail) throw new Error('stub failure'); return { generatedAt: Date.now(), sessions: state.list, ...(state.trouble ? { listTrouble: state.trouble } : {}) }; },
    readMessages: async (id, o) => pageOf(state, o).messages,
    readMessagePage: async (id, o) => pageOf(state, o),
    readMessage: async (id, key) => wholeOf(state, key),
    // batch 5: `state.detail[id]` what a session does (agents, context, files), `state.edits[id][key]` the edits of one file; both missing: an older hub
    readDetail: async (id) => ({ plan: { items: state.steps }, ...state.detail[id] }),
    // batch 6: `state.histories` what GET /api/histories says, after `state.historiesMs`
    readHistories: async () => { await new Promise((r) => setTimeout(r, state.historiesMs || 0)); return state.histories || HISTORIES(); },
    readEdits: async (id, key) => (state.edits[id] || {})[key] || null,
    // batch 9: `state.ended` rows, `state.story` one body or a list of bodies (one per asking), `state.talk` messages, `state.docs[name]`
    listEnded: async ({ since }) => { await new Promise((r) => setTimeout(r, state.endedMs || 0)); return (state.ended || []).filter((x) => x.endedAt >= since); },
    readStory: async () => (Array.isArray(state.story) ? (state.story.length > 1 ? state.story.shift() : state.story[0]) : state.story) || null,
    readFamily: async () => state.talk || [],
    readSessionDoc: async (id, name) => (state.docs || {})[name] || null,
  };
  let server;
  for (let tries = 0; ; tries++) {
    server = createServer({ sessions: stub, config, warn: () => {} });
    const ok = await new Promise((r, j) => { server.once('error', (e) => (e.code === 'EADDRINUSE' ? r(false) : j(e))); server.listen(port, '127.0.0.1', () => r(true)); });
    if (ok) break; if (tries > 9) throw new Error('no port'); port = FROM + ((port - FROM + 1) % 4); config = mkcfg();
  }
  const hub = server.hub;
  const device = (role, name) => {
    const { device: d, token } = hub.devices.create({ name, ip: '127.0.0.1', userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/140 Edg/140', remember: true, loopback: true, desktop: name === 'Desktop app' });
    hub.devices.setRole(d.id, role);
    return { id: d.id, token };
  };
  const control = device('control', 'This PC');
  const view = device('view', 'Phone (view only)');
  let answer, second;
  if (!empty) {
    device('control', 'Desktop app'); device('view', WORD.slice(0, 40)); device('control', 'A rather long device name for the laptop'); device('view', 'Tablet');
    hub.devices.create({ name: 'New browser', ip: '192.168.1.20', userAgent: 'x', remember: false, loopback: false });
    for (let i = 0; i < 200; i++) hub.audit.append(['login_ok', 'reply_queued', 'device_revoked', 'prompt_decided', 'usage_refresh_cooldown'][i % 5], { deviceId: control.id, ip: '127.0.0.1', detail: i % 4 ? { itemId: crypto.randomUUID(), preview: LONG } : { name: WORD } });
    hub.backups.create({ label: 'Before the motion work', kind: 'manual', by: 'page' });
    fs.writeFileSync(path.join(project, 'src/cli.js'), '// v2'); hub.backups.create({ label: 'A long label '.repeat(5).slice(0, 80), kind: 'manual', by: 'page' });
    fs.writeFileSync(path.join(project, 'src/cli.js'), '// v3'); hub.backups.create({ label: WORD.slice(0, 80), kind: 'auto', by: 'start' });
    fs.writeFileSync(path.join(project, 'src/cli.js'), '// v4');
  }
  let beat;
  if (operator && !empty) {
    hub.outbox.heartbeat(); beat = setInterval(() => hub.outbox.heartbeat(), 20000);
    for (const [type, t, status] of [['reply', uid(1), 'sent'], ['reply', uid(1), 'held'], ['new_session', null, 'held'], ['ask', null, 'queued']]) {
      const item = hub.outbox.add({ type, targetId: t, targetTitle: 'x', text: LONG + ' ' + WORD, cwd: 'D:\\x', model: null });
      if (status !== 'queued') hub.outbox.result(item.id, status, (status === 'held' ? 'The app is holding it: ' : 'Passed on. ') + WORD);
    }
    hub.outbox.addChat('owner', 'What is Account 3 doing?'); hub.outbox.addChat('operator', 'It is editing. ' + LONG + ' ' + WORD);
  }
  const ask = () => {
    if (empty) return;
    hub.prompts.setAwayOn();
    if (hub.prompts.list().length) return;
    hub.prompts.ask({ event: 'PermissionRequest', sessionId: uid(1), cwd: 'D:\\claude\\' + WORD, permissionMode: 'default', toolName: 'Bash', toolInput: { command: 'rm -rf build && node scripts/build.js --flag ' + WORD, description: LONG } });
    hub.prompts.ask({ event: 'PreToolUse', sessionId: uid(2), cwd: 'D:\\claude\\fx', permissionMode: 'plan', toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'Which layout should the shop use? ' + LONG, header: 'Layout', options: [{ label: 'Grid', description: LONG }, { label: WORD.slice(0, 90), description: 'x' }] }, { question: 'Which extras?', multiSelect: true, options: [{ label: 'Sound' }, { label: 'Sparkles' }] }] } });
  };
  if (prompts) ask();
  return {
    link, port, url: 'http://127.0.0.1:' + port, data, dir, project, hub, state, control, view, ask, uid,
    // a sign-in code of this throwaway hub, never printed: each works once, so a check has two of them in half a minute
    code: (prev = false) => totpAt(readExistingKey(dataPath(config, 'secret')), Date.now() - (prev ? 30000 : 0)),
    // made when a check first asks for it, so the others see the same devices as before
    get answer() { return answer ||= device('answer', 'Phone that may answer'); },
    get second() { return second ||= device('control', 'Second PC'); },
    async stop() { clearInterval(beat); const closed = new Promise((r) => { const t = setTimeout(() => { console.error('throwaway hub did not close in 3 s'); r(); }, 3000); server.once('close', () => { clearTimeout(t); r(); }); }); hub.shutdown(); await closed; fs.rmSync(dir, { recursive: true, force: true }); },
  };
}
