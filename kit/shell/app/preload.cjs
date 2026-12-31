'use strict';
// The page's only way out: window.pywebview.api.<name>(...). The names come from the app's Python side; Electron's main
// process checks the sender, the name and the size again, and the Python side checks the arguments.
const { contextBridge, ipcRenderer, webFrame } = require('electron');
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
if (process.isMainFrame && own && arg('words') && names.includes('win_words')) {
  let seen = new Map(), pressed = null, went = false;
  window.addEventListener('pointerdown', (e) => { pressed = e.target; setTimeout(() => { pressed = null; }, 0); }, true);
  window.addEventListener('mousedown', (e) => { pressed = e.target; setTimeout(() => { pressed = null; }, 0); }, true);
  window.addEventListener('focusin', (e) => { went = !!pressed && e.target.contains(pressed); }, true);
  window.addEventListener('suite-words', (e) => {
    seen = new Map(); const at_ = document.activeElement;
    for (const f of document.querySelectorAll('[spellcheck=true]')) {
      if (f.contains(at_) && !went) { e.preventDefault(); continue; }
      f.spellcheck = false; void f.offsetWidth; f.spellcheck = true;
    }
  });
  webFrame.setSpellCheckProvider('en-US', { async spellCheck(words, done) {
    const mine = seen, new_ = [...new Set(words)].filter((w) => !mine.has(w) && w.length <= 60);
    try {
      for (let i = 0; i < new_.length; i += 400) {
        const some = new_.slice(i, i + 400), r = await ipcRenderer.invoke('call', 'win_words', [some]); if (!r || !Array.isArray(r.ok)) throw new Error('no answer');
        const bad = new Set(r.ok);
        for (const w of some) mine.set(w, bad.has(w));
      }
    } catch { ipcRenderer.send('unmarked'); } // the main process writes it down, unless the window is closing
    done(words.filter((w) => mine.get(w) === true));
  } });
}
