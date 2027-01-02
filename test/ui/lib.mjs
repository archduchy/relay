// Headless Chrome over raw CDP (node 24 WebSocket). Only ever attaches to the browser it started.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { CODE, freePort, startHub } from './hub.mjs';
export { startHub, CODE };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROME = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe')].find((p) => fs.existsSync(p));

export async function startBrowser() {
  const port = await freePort(9410 + (Number(process.env.HUB_UI_OFFSET) || 0) + 3 * (Number(process.env.HUB_UI_LANE) || 0), 9429);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ui-chrome-'));
  const proc = spawn(CHROME, ['--headless=new', '--mute-audio', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--disable-background-networking', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  // read the websocket address from our own process's stderr, so we can never attach to someone else's browser
  const wsUrl = await new Promise((res, rej) => {
    let buf = ''; const t = setTimeout(() => rej(new Error('no devtools line')), 20000);
    proc.stderr.on('data', (d) => { buf += d; const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf); if (m) { clearTimeout(t); res(m[1]); } });
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const waits = new Map(); const subs = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waits.has(m.id)) { const [r, j] = waits.get(m.id); waits.delete(m.id); m.error ? j(new Error(m.error.message)) : r(m.result); }
    else if (m.method) for (const f of subs) f(m);
  };
  const send = (method, params = {}, sessionId) => new Promise((r, j) => { waits.set(++id, [r, j]); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  return {
    send, subs,
    async close() {
      try { await Promise.race([send('Browser.close'), sleep(3000)]); } catch (e) { console.error('browser close: ' + e.message); }
      await sleep(500); if (proc.exitCode === null) { console.error('headless Chrome did not end by itself: killing it'); proc.kill(); }
      await sleep(800); try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); } catch (e) { console.error('temp profile left: ' + profile + ' (' + e.code + ')'); }
    },
  };
}

export async function openPage(br, hub, { width = 1280, height = 900, theme = 'dark', settings = { reduceMotion: true }, device = 'control', cookie = true, init = '' } = {}) {
  const { browserContextId } = await br.send('Target.createBrowserContext');
  const { targetId } = await br.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await br.send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => br.send(m, p, sessionId);
  const logs = [], meant = [], requests = [];
  br.subs.push((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.exceptionThrown') logs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) logs.push(m.params.args.map((a) => a.value || a.description).join(' '));
    if (m.method === 'Network.requestWillBeSent') requests.push({ url: m.params.request.url, t: Date.now() });
  });
  await s('Page.enable'); await s('Runtime.enable'); await s('Network.enable');
  if (cookie) await s('Network.setCookie', { name: 'hub_session', value: hub[device].token, url: hub.url, httpOnly: true, sameSite: 'Strict' });
  const page = {
    s, sessionId, targetId, logs, meant, requests, hub,
    async eval(expr) {
      const r = await s('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text) + ' in ' + expr.slice(0, 120));
      return r.result.value;
    },
    async viewport(w, h) { page.w = w; page.h = h; await s('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await sleep(150); },
    // false when the time is up; an expression that still throws then is an error of the check
    async waitFor(expr, ms = 6000) { const end = Date.now() + ms; let bad = null; while (Date.now() < end) { try { if (await page.eval(expr)) return true; bad = null; } catch (e) { bad = e; } await sleep(60); } if (bad) throw bad; return false; },
    // ready: what the page shows once it is there, for a check that breaks its first reading on purpose
    async goto(p, { wait = true, ready: own = null } = {}) {
      await s('Page.navigate', { url: hub.url + p }); await sleep(100);
      if (!wait) return;
      await page.waitFor('document.readyState==="complete"');
      const ready = own || (p.startsWith('/login') ? '!!document.querySelector("#login-form")'
        : p === '/' ? 'document.body.classList.contains("board-ready")' : p.startsWith('/usage') ? 'document.querySelectorAll(".utile").length>0'
        : p.startsWith('/devices') ? 'document.querySelectorAll(".dev").length>0' : 'document.querySelectorAll("#rows tr").length>0');
      if (!await page.waitFor(ready, 20000)) throw new Error('page not ready: ' + p); await sleep(500);
    },
    async key(key, { modifiers = 0 } = {}) {
      const K = { Tab: [9, 'Tab'], Enter: [13, 'Enter'], Escape: [27, 'Escape'], ' ': [32, 'Space'], ArrowDown: [40, 'ArrowDown'], ArrowUp: [38, 'ArrowUp'], ArrowLeft: [37, 'ArrowLeft'], ArrowRight: [39, 'ArrowRight'], k: [75, 'KeyK'], K: [75, 'KeyK'], ',': [188, 'Comma'] };
      const [vk, code] = K[key] || [key.toUpperCase().charCodeAt(0), 'Key' + key.toUpperCase()];
      const text = key === 'Enter' ? '\r' : key === ' ' ? ' ' : undefined;
      await s('Input.dispatchKeyEvent', { type: text && !modifiers ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers, ...(text && !modifiers ? { text } : {}) });
      await s('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
      await sleep(30);
    },
    async type(text) { await s('Input.insertText', { text }); },
    async shot(file) { fs.writeFileSync(file, Buffer.from((await s('Page.captureScreenshot', { format: 'png' })).data, 'base64')); },
  };
  await page.viewport(width, height);
  // --mute-audio does not reach the voice of Windows: a check that reads aloud brings its own stand-in (VOICES), any other throws here
  const mute = `if(window.SpeechSynthesis)SpeechSynthesis.prototype.speak=()=>{throw new Error('a check must not speak')};`;
  const boot = mute + `try{if(!sessionStorage.getItem('h-init')){sessionStorage.setItem('h-init','1');localStorage.setItem('hub-theme',${JSON.stringify(theme)});localStorage.setItem('hub-settings',${JSON.stringify(JSON.stringify(settings))});}}catch(e){console.error('boot settings: '+e)}` + init;
  await s('Page.addScriptToEvaluateOnNewDocument', { source: boot });
  return page;
}
export const closePage = (br, p) => br.send('Target.closeTarget', { targetId: p.targetId });
