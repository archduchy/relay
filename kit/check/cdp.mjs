// Headless Chrome over CDP, for the kit's checks. No window ever; a throwaway profile; only the browser started here is used.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn } from 'node:child_process';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
export async function browser(flags = []) { // flags: switches of Chrome only this check needs
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'look-chrome-'));
  const proc = spawn(CHROME, ['--headless=new', '--disable-gpu', '--mute-audio', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--disable-breakpad', '--disable-background-networking', '--allow-file-access-from-files', ...flags, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const url = await new Promise((res, rej) => { let b = ''; const t = setTimeout(() => rej(new Error('no devtools')), 30000); proc.stderr.on('data', (d) => { b += d; const m = /DevTools listening on (ws:\/\/\S+)/.exec(b); if (m) { clearTimeout(t); res(m[1]); } }); });
  const ws = new WebSocket(url); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const waits = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); const w = waits.get(m.id); if (w) { waits.delete(m.id); m.error ? w[1](new Error(m.error.message)) : w[0](m.result); } };
  const send = (method, params = {}, sessionId) => new Promise((r, j) => { waits.set(++id, [r, j]); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  async function page(url, { w = 1280, h = 860, dpr = 1, theme = 'dark', init = '', wait = 1200 } = {}) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const s = (m, p) => send(m, p, sessionId);
    await s('Page.enable'); await s('Runtime.enable'); await s('Emulation.setFocusEmulationEnabled', { enabled: true }); // the page counts as the window in front, whatever happens on the PC
    await s('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile: false });
    await s('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    if (init) await s('Page.addScriptToEvaluateOnNewDocument', { source: init });
    await s('Page.navigate', { url }); await sleep(wait);
    const p = {
      s, targetId, w, h,
      async eval(x) { const r = await s('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; },
      async size(W, H, D = 1) { p.w = W; p.h = H; await s('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: D, mobile: false }); await sleep(500); },
      async hover(expr) { const at = await p.eval(`(()=>{const n=${expr};if(!n)return null;n.scrollIntoView({block:'nearest'});const r=n.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`); if (!at) throw new Error('nothing to hover: ' + expr); await s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at[0], y: at[1] }); await sleep(500); },
      async click(expr) { await p.hover(expr); const at = await p.eval(`(()=>{const r=(${expr}).getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`); for (const type of ['mousePressed', 'mouseReleased']) await s('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', clickCount: 1 }); await sleep(600); },
      async unhover() { await s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: -5, y: -5 }); await sleep(150); },
      async key(key, code, vk) { for (const type of ['rawKeyDown', 'keyUp']) await s('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk }); await sleep(120); },
      // keyboard focus as the keyboard gives it (:focus-visible): a Tab first, then focus on the wanted element
      async focus(expr) { await p.key('Tab', 'Tab', 9); await p.eval(`(()=>{const n=${expr};n.focus({focusVisible:true})})()`); await sleep(400); },
      async shot(file, clip) { const o = { format: 'png' }; if (clip) o.clip = { x: clip[0], y: clip[1], width: clip[2], height: clip[3], scale: 1 }; fs.writeFileSync(file, Buffer.from((await s('Page.captureScreenshot', o)).data, 'base64')); },
      close: () => send('Target.closeTarget', { targetId }),
    };
    return p;
  }
  return { page, async close() { await Promise.race([send('Browser.close').catch((e) => console.log('browser: ' + e.message)), sleep(3000)]); await sleep(600); if (proc.exitCode === null) proc.kill(); await sleep(800); try { await fs.promises.rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 }); } catch (e) { console.log('FAIL  the browser\'s temporary folder is left: ' + e.code + ' ' + path.basename(e.path || '')); process.exitCode = 1; } } };
}
