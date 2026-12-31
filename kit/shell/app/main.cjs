'use strict';
// One window for one app of the family. The app's Python side starts this program, tells it over a private pipe what to
// show, and answers what the page asks. No pipe: no window. One page address is allowed, nothing else loads; an app with a
// web address of its own also has one local page (LOCAL), for the time when that address does not answer.
const { app, BrowserWindow, ipcMain, protocol, session, Menu, dialog, nativeImage, screen } = require('electron');
const net = require('node:net'), path = require('node:path'), fs = require('node:fs'), os = require('node:os');
const PIPE = process.env.OVERARCH_SHELL_PIPE || '', born = Number(process.env.OVERARCH_SHELL_T0) || Date.now();
for (const k of ['OVERARCH_SHELL_PIPE', 'OVERARCH_SHELL_T0']) delete process.env[k];
if (!/^\\\\\.\\pipe\\overarch-shell-[0-9a-f]{32}$/.test(PIPE)) app.exit(2);
const BAD = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'remote-allow-origins', 'inspect', 'inspect-brk', 'inspect-brk-node', 'inspect-wait',
  'inspect-port', 'inspect-publish-uid', 'debug', 'debug-brk', 'debug-port', 'js-flags', 'load-extension', 'no-sandbox', 'disable-web-security'];
if (BAD.some((s) => app.commandLine.hasSwitch(s))) app.exit(3);

app.enableSandbox();
// disable-renderer-backgrounding: the first page is drawn before its window is shown, and a page out of sight has the lowest priority.
// No shared workers and (below) no service workers: their web sockets don't come past the lock on addresses.
for (const [k, v] of [['disable-shared-workers'], ['disable-renderer-backgrounding'], ['disable-background-networking'], ['disable-component-update'], ['disable-domain-reliability'], ['no-pings'], ['no-proxy-server'],
  ['disable-features', 'ElasticOverscroll,CalculateNativeWinOcclusion,SpareRendererForSitePerProcess,MediaRouter,Translate,AutofillServerCommunication']]) app.commandLine.appendSwitch(k, v);
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }]);
Menu.setApplicationMenu(null);

let parts = null, handAsked = false, askAgain = false; // parts.cjs, for an app that asks for something in it
let pipe = null, win = null, cfg = null, html = '', nextId = 1, over = false, letClose = false, asking = false, going = false;
const waiting = new Map();
const say = (o) => { if (pipe && !pipe.destroyed) pipe.write(JSON.stringify(o) + '\n'); };
const told = new Set(), note = (text) => { text = String(text).slice(0, 400); if (told.size < 200 && !told.has(text)) { told.add(text); say({ ev: 'note', text }); } }; // for the app's log, each text once
const why = (e) => String((e && e.message) || e).slice(0, 200), bare = (u) => String(u).replace(/[?#].*$/s, ''); // bare: an address without what may be private in it
const lap = (name) => say({ ev: 'lap', name, ms: Date.now() - born });
const end = () => { // the last lines still go out
  if (over) return; over = true; if (parts) parts.end();
  // The last thread to go clears the whole program away, and that is one of Chromium's background threads: below class high it gets no turn while the PC is full.
  try { os.setPriority(os.constants.priority.PRIORITY_HIGH); } catch (e) { say({ ev: 'end-class', text: String((e && e.message) || e) }); }
  if (pipe.destroyed) return app.exit(0);
  setTimeout(() => app.exit(0), 1000); pipe.end(() => app.exit(0));
};
const ask = (o, limit) => new Promise((done) => { // limit in ms: then the answer is undefined
  const id = nextId++; waiting.set(id, done); say({ ...o, id });
  if (limit) setTimeout(() => { if (waiting.delete(id)) done(undefined); }, limit);
});

pipe = net.connect(PIPE);
pipe.setEncoding('utf8');
let rest = '', ready = false, first = null;
pipe.on('data', (d) => {
  rest += d; let i;
  while ((i = rest.indexOf('\n')) >= 0) {
    const line = rest.slice(0, i); rest = rest.slice(i + 1);
    let m; try { m = JSON.parse(line); } catch { say({ ev: 'bad-line', start: line.slice(0, 80) }); continue; }
    if (m.do === 'open') { first = m; if (ready) open(); } else take(m);
  }
});
pipe.on('error', end); pipe.on('close', end); // the app has gone: its window goes too
app.on('window-all-closed', end);
app.on('web-contents-created', (_e, wc) => { // whatever turns up besides the page: nothing opens, nothing travels
  wc.on('will-attach-webview', (e) => e.preventDefault());
  wc.setWindowOpenHandler(({ url }) => { link(url); return { action: 'deny' }; });
  const only = (e) => { if (!allowedPage(e.url) && !(e.isMainFrame && isLocal(e.url) && isLocal(wc.getURL()))) { // the local page may load itself again
    e.preventDefault(); say({ ev: 'blocked', url: String(e.url).slice(0, 200) }); if (e.isMainFrame) link(e.url); } };
  wc.on('will-redirect', only); wc.on('will-frame-navigate', only);
  wc.on('will-prevent-unload', (e) => { if (letClose || going) e.preventDefault(); }); // the app has said yes: a page's beforeunload can't stop it
});
let pressed = 0, held = false; // held: the left button went down in the page and is still down
function link(url) { // web addresses only, and one press opens one link
  url = String(url);
  if (!/^https?:\/\//i.test(url) || url.length > 2048) return say({ ev: 'blocked', url: url.slice(0, 200) });
  say({ ev: 'link', url, gesture: Date.now() - pressed < 2000 }); pressed = 0;
}
const originOf = (u) => { try { const x = new URL(u); return x.protocol === 'app:' ? `app://${x.host}` : x.origin; } catch { return ''; } };
const allowedPage = (u) => !!cfg && originOf(u) === cfg.origin;
const LOCAL = 'app://local', home = () => (cfg.origin.startsWith('app://') ? cfg.origin : LOCAL); // where the text from Python is shown
const isLocal = (u) => !!cfg && home() !== cfg.origin && originOf(u) === LOCAL;

app.whenReady().then(() => { ready = true; lap('ready'); if (first) open(); });

function headers(type) { return { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }; }
function open() {
  cfg = first; first = null; html = cfg.html || '';
  if (cfg.app_id) app.setAppUserModelId(cfg.app_id);
  const ses = session.defaultSession, folders = cfg.media || {};
  ses.setSpellCheckerEnabled(false);
  const mayAsk = new Set(cfg.permissions || ['clipboard-sanitized-write']);
  const fine = (wc, what, from) => !!win && wc === win.webContents && mayAsk.has(what) && originOf(from || '') === cfg.origin;
  ses.setPermissionRequestHandler((wc, what, done, d) => { const yes = fine(wc, what, d.requestingUrl); if (!yes) note(`the page may not have: ${what}`); done(yes); });
  ses.setPermissionCheckHandler((wc, what, from) => fine(wc, what, from));
  ses.setDevicePermissionHandler(() => false);
  ses.webRequest.onBeforeRequest((d, done) => { // the last lock: only this app's own address
    const o = originOf(d.url), s = d.url.slice(0, d.url.indexOf(':') + 1);
    const ok = o === cfg.origin || (isLocal(d.url) && d.resourceType === 'mainFrame') || s === 'data:' || s === 'blob:' || (s === 'media:' && Object.hasOwn(folders, new URL(d.url).host)) || (s === 'ws:' && `http://${new URL(d.url).host}` === cfg.origin);
    const answer = (yes) => { if (!yes) say({ ev: 'blocked', url: d.url.slice(0, 200) }); done({ cancel: !yes }); };
    if (!ok || !cfg.guard || !/^(https?|ws):$/.test(s)) return answer(ok);
    ask({ ev: 'guard', url: d.url, page: /Frame$/.test(d.resourceType) }, cfg.guard).then((yes) => answer(yes === true)); // no answer in time: no
  });
  // No service workers: Chromium marks each request for the script of one.
  ses.webRequest.onBeforeSendHeaders((d, done) => {
    const no = Object.keys(d.requestHeaders).some((k) => k.toLowerCase() === 'service-worker');
    if (no) say({ ev: 'blocked', url: d.url.slice(0, 200) }); done({ cancel: no });
  });
  ses.on('will-download', (e, item) => {
    if (!cfg.downloads) { e.preventDefault(); note(`a download the app does not allow: ${path.basename(item.getFilename())}`); return; }
    item.setSaveDialogOptions({ defaultPath: path.basename(item.getFilename()) });
    item.once('done', (_x, state) => say({ ev: 'download', state, name: item.getFilename() }));
  });
  ses.protocol.handle('app', (req) => { // the page the Python side handed over; no file is ever read here
    const u = new URL(req.url);
    return `app://${u.host}` === home() && u.pathname === '/' && req.method === 'GET' ? new Response(html, { headers: headers('text/html; charset=utf-8') }) : new Response('', { status: 404 });
  });
  if (cfg.media) ses.protocol.handle('media', (req) => media(req, folders));

  const p = cfg.place || {}, face = cfg.icon ? nativeImage.createFromPath(cfg.icon) : null;
  if (face && face.isEmpty()) note(`the window's icon can't be read: ${cfg.icon}`);
  win = new BrowserWindow({
    title: cfg.title, icon: face && !face.isEmpty() ? face : undefined, show: false,
    width: cfg.width - EDGE[0], height: cfg.height - EDGE[1], minWidth: cfg.min[0] - EDGE[0], minHeight: cfg.min[1] - EDGE[1], useContentSize: false,
    titleBarStyle: 'hidden', backgroundColor: cfg.back, opacity: cfg.hidden ? 0 : 1, skipTaskbar: !!cfg.hidden, focusable: !cfg.hidden, alwaysOnTop: !!cfg.top,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false,
      navigateOnDragDrop: false, spellcheck: false, devTools: !!cfg.hidden, backgroundThrottling: !cfg.hidden, autoplayPolicy: 'no-user-gesture-required', ...(cfg.parts && cfg.parts.size && { zoomFactor: cfg.parts.size / 100 }),
      additionalArguments: [`--shell-api=${cfg.api.join(',')}`, `--shell-origin=${cfg.origin}`, `--shell-local=${(cfg.local || []).join(',')}`, ...(cfg.parts && cfg.parts.words ? ['--shell-words=1'] : [])] },
  });
  if (p.rect) win.setBounds(screen.screenToDipRect(win, { x: p.rect[0], y: p.rect[1], width: p.rect[2] - p.rect[0], height: p.rect[3] - p.rect[1] }));
  if (cfg.app_id && !cfg.hidden) win.setAppDetails({ appId: cfg.app_id, appIconPath: cfg.icon, appIconIndex: 0, relaunchCommand: cfg.relaunch || '', relaunchDisplayName: cfg.title });
  if (cfg.hidden) { win.setIgnoreMouseEvents(true); win.setEnabled(false); } // a check's window: clicks go to the window below it, and Windows never makes a switched-off window the active one
  const hwnd = Number(win.getNativeWindowHandle().readBigUInt64LE(0));
  say({ ev: 'window', hwnd, pid: process.pid });
  for (const msg of cfg.messages || []) win.hookWindowMessage(msg, (wp) => say({ ev: 'message', msg, wp: Number(wp.readBigUInt64LE(0)) }));
  const wc = win.webContents;
  if (cfg.parts) { parts = require('./parts.cjs')({ win, cfg, say, ask, note, button: () => { const h = held; held = false; return h; } }); for (const k of Object.keys(parts.DO)) { if (Object.hasOwn(DO, k)) throw new Error(k); DO[k] = parts.DO[k]; } }
  for (const [ev, name] of [['maximize', 'maximize'], ['unmaximize', 'restore'], ['minimize', 'minimize'], ['restore', 'restore'], ['enter-full-screen', 'full'], ['leave-full-screen', 'unfull'],
    ['focus', 'focus'], ['blur', 'blur'], ['session-end', 'session-end']]) win.on(ev, () => say({ ev: name }));
  win.on('close', async (e) => {
    if (letClose || over) return;
    const hand = !!parts && parts.wasByHand();
    e.preventDefault(); if (asking) { if (handAsked && !hand) askAgain = true; return; } // one question at a time; a real end is not lost behind a press on the X
    asking = true; handAsked = hand; const yes = await ask({ ev: 'closing', ...(hand && { hand }) }); asking = handAsked = false;
    const more = askAgain; askAgain = false;
    if (yes !== true || !win) { if (more && win) win.close(); return; }
    letClose = true; ses.flushStorageData(); win.close();
    setTimeout(() => { if (win) { note('the page did not end within 5 s after closing and was stopped: what it had not saved is lost'); win.destroy(); } }, 5000);
  });
  win.on('closed', () => { if (parts) parts.end(); say({ ev: 'closed' }); win = null; });
  win.on('page-title-updated', (e) => e.preventDefault());
  wc.on('input-event', (_e, i) => { if (i.type === 'mouseDown' || i.type === 'gestureTap' || (/^(raw)?keydown$/i.test(i.type) && /^(Enter| |Space)$/.test(i.key))) pressed = Date.now();
    if (i.type === 'mouseDown') held = i.button === 'left'; else if (i.type === 'mouseUp') held = false; });
  wc.on('dom-ready', () => { wc.setVisualZoomLevelLimits(1, 1).catch((e) => { if (win && !over && !letClose && !going) note(`the page can be zoomed with two fingers: ${why(e)}`); }); }); // each new page starts without the limit
  wc.on('did-finish-load', () => { lap('loaded'); going = false; say({ ev: 'loaded', local: isLocal(wc.getURL()) }); });
  wc.on('did-fail-load', (_e, code, text, url, main) => { // -3: called off, by the next page the app asked for or by a lock that has said so itself
    going = false; if (code === -3) return;
    if (main) { say({ ev: 'load-failed', code, text }); show(p.max); } else note(`a frame could not be loaded: ${bare(url)}: ${text || code}`);
  });
  wc.on('render-process-gone', (_e, d) => say({ ev: 'page-gone', reason: d.reason }));
  wc.on('unresponsive', () => say({ ev: 'stuck' }));
  wc.on('console-message', (e) => { if (cfg.hidden) say({ ev: 'console', level: e.level, text: String(e.message).slice(0, 2000) }); else if (e.level === 'error') note(`page: ${String(e.message).replace(/\?\S*/g, '?')}`); });
  win.once('ready-to-show', () => { lap('drawn'); show(p.max); });
  load(cfg.url || `${home()}/`);
}
// Sizes from the app count the unseen strips Windows adds left, right and below for resizing; Electron's do not.
const EDGE = [16, 8];
const load = (url) => { win.loadURL(url).catch(() => {}); }; // did-fail-load tells it
let up = false;
function show(max) { // once: with the first picture, or when the first page can't be loaded
  if (up || !win || (parts && parts.holdBack(() => show(max)))) return; up = true;
  if (cfg.hidden) { // a check: maximize() on a window not yet shown would make it the active one. Afterwards Windows does it only while the window is switched on
    win.showInactive(); // 'app': the Python side does it, on the switched-off window; an older copy of the kit says true
    if (max && max !== 'app') { win.setEnabled(true); win.maximize(); win.setEnabled(false); }
  } else if (cfg.low) { win.minimize(); if (max) win.once('restore', () => { if (win) win.maximize(); });
  } else if (max) { win.maximize(); win.focus(); } else win.show();
  lap('shown'); say({ ev: 'shown' });
}
const TYPES = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg' };
async function media(req, folders) { // files of the one folder an app has named, pictures, sound and video only, with ranges
  const no = (s) => new Response('', { status: s });
  try {
    const u = new URL(req.url), root = Object.hasOwn(folders, u.host) && (await fs.promises.realpath(folders[u.host]));
    if (!root || req.method !== 'GET') return no(404);
    const file = await fs.promises.realpath(path.join(root, decodeURIComponent(u.pathname))), type = TYPES[path.extname(file).toLowerCase()];
    if (!type || !file.toLowerCase().startsWith(root.toLowerCase() + path.sep)) return no(404);
    const size = (await fs.promises.stat(file)).size, r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
    let a = 0, b = size - 1;
    if (r && (r[1] || r[2])) { if (r[1]) { a = +r[1]; if (r[2]) b = Math.min(b, +r[2]); } else a = Math.max(0, size - +r[2]); if (a > b) return no(416); }
    const h = { ...headers(type), 'accept-ranges': 'bytes', 'content-length': String(size ? b - a + 1 : 0), 'access-control-allow-origin': cfg.origin };
    if (r) h['content-range'] = `bytes ${a}-${b}/${size}`;
    if (!size) return new Response('', { status: r ? 206 : 200, headers: h });
    const from = (await fs.promises.open(file)).createReadStream({ start: a, end: b }); from.on('error', (e) => { if (e.syscall) note(`${file} can't be read: ${why(e)}`); }); // without a syscall: the page has stopped reading
    return new Response(require('node:stream').Readable.toWeb(from), { status: r ? 206 : 200, headers: h });
  } catch (e) {
    if (e instanceof URIError || ['ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'EINVAL', 'ERR_INVALID_ARG_VALUE'].includes(e.code)) return no(404); // not there, or no possible name
    note(`a picture or sound can't be read: ${why(e)}`); return no(500);
  }
}
ipcMain.handle('call', async (e, name, args) => {
  const f = e.senderFrame;
  if (!win || e.sender !== win.webContents || !f || f !== win.webContents.mainFrame) return { err: 'no' };
  const names = originOf(f.url) === cfg.origin ? cfg.api : isLocal(f.url) ? cfg.local || [] : [];
  if (typeof name !== 'string' || !names.includes(name) || !Array.isArray(args)) return { err: 'no' };
  const text = JSON.stringify(args);
  if (text.length > (cfg.longest || 40000)) return { err: 'too long' };
  return ask({ ev: 'call', name, args });
});
ipcMain.on('unmarked', (e) => { if (win && e.sender === win.webContents && !over && !letClose) note('wrong words could not be marked: the word list gave no answer'); });
const DO = { // what the Python side may ask of its window
  js: async (m) => { try { return await win.webContents.executeJavaScript(m.code, !!m.gesture); } catch (e) { if (/could not be cloned/.test(String(e))) return null; throw e; } }, // it ran, its value is a page thing
  html: (m) => { html = m.html; going = true; load(`${home()}/`); }, load: (m) => { if (!allowedPage(m.url)) throw new Error('address'); going = true; load(m.url); },
  see: (m) => win.setOpacity(m.on && !cfg.hidden ? 1 : 0),
  max: () => win.maximize(), restore: () => (win.isMinimized() ? win.restore() : win.unmaximize()), min: () => win.minimize(), full: (m) => win.setFullScreen(!!m.on),
  state: () => ({ max: win.isMaximized(), min: win.isMinimized(), full: win.isFullScreen(), focus: win.isFocused() }),
  forward: () => { if (parts) parts.back(); if (cfg.hidden) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); },
  held: () => { const h = held; held = false; return h; }, // one press starts one drag: Windows takes the button from there
  // For checks only: a hidden window never has the keyboard, and a page without it can't copy. This makes the page believe it has.
  focused: async () => { if (!cfg.hidden) throw new Error('checks only'); const d = win.webContents.debugger; if (!d.isAttached()) d.attach(); await d.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }); },
  // Gives the keyboard to the next visible window below this one: the app that Overarch opens has been put there. Too late: nothing.
  blur: (m) => { if (!cfg.hidden && Date.now() < m.until) win.blur(); },
  close: (m) => { if (parts && m.hand) parts.hand(); win.close(); }, back: (m) => win.setBackgroundColor(m.color), title: (m) => win.setTitle(m.title), top: (m) => win.setAlwaysOnTop(!!m.on),
  minsize: (m) => win.setMinimumSize(m.w - EDGE[0], m.h - EDGE[1]), icon: (m) => win.setOverlayIcon(m.png ? nativeImage.createFromDataURL(m.png) : null, m.text || ''),
  ask: async (m) => (cfg.hidden ? m.options.cancelId : (await dialog.showMessageBox(win, m.options)).response),
  dialog: async (m) => { const f = m.kind === 'save' ? dialog.showSaveDialog : dialog.showOpenDialog; const r = await f(win, m.options || {}); return r.canceled ? null : m.kind === 'save' ? r.filePath : r.filePaths; },
};
async function take(m) {
  if (m.do === 'answer') { const w = waiting.get(m.id); waiting.delete(m.id); if (w) w(m.value); return; }
  let value = null, err;
  try { if (!win) throw new Error('no window'); if (!Object.hasOwn(DO, m.do)) throw new Error('unknown'); value = await DO[m.do](m); } catch (e) { err = String((e && e.message) || e).slice(0, 2000); }
  if (m.id) say({ ev: 'done', id: m.id, value: value === undefined ? null : value, err });
}
