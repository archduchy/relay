'use strict';
// The page's only way out: window.pywebview.api.<name>(...). The names come from the app's Python side; Electron's main
// process checks the sender, the name and the size again, and the Python side checks the arguments.
const { contextBridge, ipcRenderer } = require('electron');
const arg = (name) => { const s = `--shell-${name}=`, a = process.argv.find((x) => x.startsWith(s)); return a ? a.slice(s.length) : ''; };
const at = arg('origin'), own = at && location.origin === at;
// The app's local page (app://local beside a web address) gets only the calls the app names for it, usually none.
const names = (own ? arg('api') : location.origin === 'app://local' ? arg('local') : '').split(',').filter((n) => /^[a-z][a-z0-9_]{0,40}$/i.test(n));
if (process.isMainFrame && (own || names.length)) {
  const api = {};
  for (const n of names) api[n] = (...a) => ipcRenderer.invoke('call', n, a).then((r) => { if (r && r.err) throw new Error(r.err); return r ? r.ok : null; });
  contextBridge.exposeInMainWorld('pywebview', { api, platform: 'electron' });
  const tell = () => window.dispatchEvent(new Event('pywebviewready'));
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', tell, { once: true }); else tell();
}
