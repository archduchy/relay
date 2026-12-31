'use strict';
// The parts an app can ask for: text menu, text size, icon beside the clock, hotkey, dragging files out (kit/shell/README.md,
// "Parts"). main.cjs loads this file only for an app that asks. A check's window (cfg.hidden) never gets a real icon, hotkey,
// clipboard or drag: a stand-in does the same steps, and DO.stand lets the check press it.
const { app, Menu, Tray, globalShortcut, nativeImage } = require('electron');
module.exports = ({ win, cfg, say, ask, button, note }) => {
  const want = cfg.parts, wc = win.webContents, test = !!cfg.hidden, DO = {};
  say({ ev: 'lap', name: 'parts', ms: 0 });

  // ---- closed by hand (the page's own X, Alt+F4, Close on the taskbar) or asked to end (any other close message)
  let byHand = 0;
  const hand = () => { byHand = Date.now(); };
  if (want.tray) win.hookWindowMessage(0x0112, (wp) => { if ((Number(wp.readBigUInt64LE(0)) & 0xfff0) === 0xf060) hand(); }); // WM_SYSCOMMAND, SC_CLOSE: the close message follows at once
  const wasByHand = () => { const h = Date.now() - byHand < 1000; byHand = 0; return h; };

  // ---- the icon beside the clock; the window can be put away and stays loaded
  let tray = null, away = false, later = null; // later: the first showing, held back by a quiet start
  const picture = (file) => { const p = nativeImage.createFromPath(String(file || '')); if (p.isEmpty()) throw new Error('no picture for the icon'); return p; };
  class Stand { constructor(p) { this.p = p; } on() {} setImage(p) { this.p = p; } setToolTip(t) { this.tip = t; } popUpContextMenu(m) { this.menu = m; } destroy() { this.gone = true; } isDestroyed() { return !!this.gone; } }
  const plain = [{ id: 'k:open', text: `Open ${cfg.title}` }, '-', { id: 'k:quit', text: `Quit ${cfg.title}` }];
  const rows = (list) => list.map((i) => (i === '-' ? { type: 'separator' } : { label: String(i.text).replace(/&/g, '&&'), enabled: !i.off, ...(i.on !== undefined && { type: 'checkbox', checked: !!i.on }),
    ...(i.items ? { submenu: rows(i.items) } : { click: () => say({ ev: 'tray', id: i.id }) }) }));
  async function menu() { // the app is asked only now, so a window that is put away costs nothing
    const list = await ask({ ev: 'tray-menu' }, 2000); if (list === undefined) note('the menu beside the clock has only Open and Quit: the app gave no answer within 2 s');
    if (tray) tray.popUpContextMenu(Menu.buildFromTemplate(rows(Array.isArray(list) ? list : plain)));
  }
  if (want.tray) {
    try {
      const p = picture(want.tray.icon || cfg.icon); tray = test ? new Stand(p) : new Tray(p); tray.setToolTip(cfg.title);
      tray.on('click', () => say({ ev: 'tray', id: 'k:open' })); tray.on('right-click', menu);
    } catch (e) { tray = null; say({ ev: 'tray-failed', why: String((e && e.message) || e).slice(0, 200) }); }
    DO.tray = (m) => { if (!tray) return false; if (m.tip !== undefined) tray.setToolTip(String(m.tip)); if (m.icon) tray.setImage(picture(m.icon)); return true; };
    DO.away = () => { if (!tray) return false; if (away) return true; away = true; if (test) wc.setBackgroundThrottling(true); win.hide(); say({ ev: 'away' }); return true; };
  }
  const back = () => { // before the window comes forward
    if (want.quiet && later === null) { later = false; return; } // asked for before the first picture was there: it comes as usual
    if (later) return later();
    if (!away) return; away = false;
    if (test) { wc.setBackgroundThrottling(false); win.showInactive(); } else win.show();
    say({ ev: 'back' });
  };
  // A quiet start (with Windows) shows nothing but the icon. Without an icon the window has to come, or nobody could reach it.
  const holdBack = (f) => { if (!want.quiet || !tray || later === false) return false; later = () => { later = false; if (test) wc.setBackgroundThrottling(false); f(); };
    if (test) wc.setBackgroundThrottling(true); win.hide(); // a window never shown counts as seen until it is hidden once: the page would go on drawing
    say({ ev: 'quiet' }); return true;
  };

  // ---- one hotkey for the whole of Windows
  const keys = test ? { mine: new Map(), register(k, f) { if (want.taken && want.taken.includes(k)) return false; this.mine.set(k, f); return true; }, unregister(k) { this.mine.delete(k); }, unregisterAll() { this.mine.clear(); } } : globalShortcut;
  let key = '', again = null;
  const pressed = () => say({ ev: 'hotkey' });
  const take = (k) => { try { return keys.register(k, pressed); } catch (e) { note(`the keys ${k} can't be used: ${(e && e.message) || e}`); return false; } };
  if (want.hotkey !== undefined) {
    // After an update the new program opens while the old one still holds the key: it is asked for again for a minute.
    let tries = 0; const first = () => {
      if (key || !want.hotkey) return;
      if (take(want.hotkey)) { key = want.hotkey; return say({ ev: 'hotkey-state', ok: true }); }
      if (!tries++) say({ ev: 'hotkey-state', ok: false });
      again = tries < 60 ? setTimeout(first, 1000) : null;
    };
    first();
    DO.hotkey = (m) => { // '' gives it back; a taken one leaves the old one as it was
      clearTimeout(again); if (m.key === key) return true;
      if (m.key && !take(m.key)) return false;
      if (key) keys.unregister(key); key = m.key; return true;
    };
  }

  // ---- text size, and what the text menu does
  if (want.size) {
    const set = (p) => wc.setZoomFactor(p / 100); let now = want.size;
    wc.on('did-finish-load', () => set(now)); DO.size = (m) => { now = m.percent; set(now); };
  }
  if (want.text) {
    let board = 'from the stand-in'; const js = (c) => wc.executeJavaScript(c);
    const marked = `(()=>{const n=document.activeElement;return n&&n.selectionStart!=null?n.value.slice(n.selectionStart,n.selectionEnd):String(getSelection())})()`;
    const stand = { copy: async () => { board = await js(marked); }, cut: async () => { board = await js(marked); wc.delete(); }, paste: () => wc.insertText(board), selectAll: () => wc.selectAll() };
    DO.edit = async (m) => { if (!Object.hasOwn(stand, m.what)) throw new Error('unknown'); await (test ? stand : wc)[m.what](); return true; };
    if (test) DO.board = () => board;
  }

  // ---- red lines: the answers may be others now. The page's side (preload.cjs) takes the old marks away; Chromium asks again
  // only after a step of the caret that doesn't come from the page: one back, one forth. Only if it then stands elsewhere does the page put it back.
  if (want.words) {
    const js = (c) => wc.executeJavaScript(c), key_ = "Symbol.for('suite-again')";
    DO.again = async () => {
      const first = await js(`(()=>{if(!dispatchEvent(new Event('suite-words',{cancelable:true})))return 0;
        const f=document.activeElement;if(!f||f===document.body||!f.spellcheck)return 0;const s=getSelection(),text=()=>f.value===undefined?f.textContent:f.value,was=text();let put,moved,first=-1;
        if(f.value!==undefined){const a=f.selectionStart,b=f.selectionEnd,d=f.selectionDirection;if(a==null)return 0;if(!a)first=1;moved=()=>f.selectionStart!==a||f.selectionEnd!==b;put=()=>f.setSelectionRange(a,b,d)}
        else{if(!s.rangeCount)return 0;const now=()=>[s.anchorNode,s.anchorOffset,s.focusNode,s.focusOffset],o=now(),r=document.createRange();r.selectNodeContents(f);r.setEnd(s.getRangeAt(0).startContainer,s.getRangeAt(0).startOffset);if(!String(r))first=1;moved=()=>now().some((x,i)=>x!==o[i]);put=()=>s.setBaseAndExtent(...o)}
        window[${key_}]=()=>{delete window[${key_}];if(document.activeElement===f&&text()===was&&moved())put()};return first})()`);
      if (!first) return true;
      for (const n of [first, -first]) wc.adjustSelection({ start: n, end: n });
      await js(`window[${key_}]&&window[${key_}]();1`); return true;
    };
  }

  // ---- a file dragged out. The app has looked it up and checked it; the page never named a path.
  if (want.drag) DO.drag = async (m) => {
    let icon = null;
    if (!test) { icon = await Promise.race([app.getFileIcon(m.files[0]).catch((e) => { note(`a dragged file shows the app's icon: ${(e && e.message) || e}`); return null; }), new Promise((r) => setTimeout(r, 300))]); if (!icon || icon.isEmpty()) icon = picture(cfg.icon); }
    if (!button()) return false; // let go meanwhile: Windows would drop the file right where the mouse is
    setImmediate(() => { // it lasts until the file is dropped; the answer goes out first
      try { if (test) { const t = Date.now(); while (Date.now() - t < (want.drag.lasts || 0)); say({ ev: 'dragged', files: m.files }); } else wc.startDrag({ file: m.files[0], files: m.files, icon }); }
      catch (e) { say({ ev: 'drag-failed', why: String((e && e.message) || e).slice(0, 200) }); }
      say({ ev: 'drag-end' });
    });
    return true;
  };

  if (test) {
    wc.on('context-menu', (_e, p) => say({ ev: 'marked', word: p.misspelledWord }));
    for (const ev of ['initialized', 'download-begin', 'download-success', 'download-failure']) wc.session.on(`spellcheck-dictionary-${ev}`, () => say({ ev: 'dictionary', what: ev }));
  }
  if (test) DO.stand = async (m) => ({
    input: () => { wc.sendInputEvent(m.event); }, netlog: async () => { if (m.file) await wc.session.netLog.startLogging(m.file); else await wc.session.netLog.stopLogging(); },
    real: () => { if (wc.debugger.isAttached()) wc.debugger.detach(); }, // the page believes in no focus and no visibility any more that aren't there
    flash: () => { win.showInactive(); win.hide(); },
    click: () => say({ ev: 'tray', id: 'k:open' }), menu: async () => { await menu(); const read = (x) => x.items.map((i) => ({ text: i.label, type: i.type, on: i.checked, off: !i.enabled, ...(i.submenu && { items: read(i.submenu) }) })); return read(tray.menu); },
    pick: () => { const all = (x) => x.items.flatMap((i) => (i.submenu ? all(i.submenu) : [i])); const i = all(tray.menu).find((x) => x.label === m.text); if (!i || !i.enabled) return false; i.click(); return true; },
    press: () => { const f = keys.mine.get(m.key); if (f) f(); return !!f; }, free: () => { want.taken = []; },
    state: () => ({ tray: !!tray && !tray.isDestroyed(), tip: tray && tray.tip, away, visible: win.isVisible(), keys: [...(keys.mine || new Map()).keys()], zoom: wc.getZoomFactor() }),
  })[m.what]();

  const end = () => {
    clearTimeout(again); const last = (what, f) => { try { f(); } catch (e) { note(`${what} at the end: ${(e && e.message) || e}`); } };
    last('giving back the keys', () => { if (key) keys.unregister(key); key = ''; }); last('taking the icon away', () => { if (tray && !tray.isDestroyed()) tray.destroy(); tray = null; });
  };
  return { DO, hand, wasByHand, back, holdBack, end };
};
