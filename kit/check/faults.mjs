// What goes wrong on the page is said in the console, once, without what was in it: node faults.mjs [suite.js]. Hidden (headless Chrome).
import path from 'node:path'; import fs from 'node:fs'; import os from 'node:os'; import { pathToFileURL } from 'node:url'; import { browser, sleep } from './cdp.mjs';
const kit = path.resolve(import.meta.dirname, '..'), suite = path.resolve(process.argv[2] || path.join(kit, 'suite.js')), url = (f) => pathToFileURL(f).href;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitfaults-')), file = path.join(dir, 'page.html');
// mode: how beforeClose behaves; keep: how win_keep answers. The same toast comes once in 700 ms, so there is a pause between the closings.
fs.writeFileSync(file, `<!DOCTYPE html><html data-theme="dark"><meta charset="utf-8"><link rel="stylesheet" href="${url(path.join(kit, 'suite.css'))}"><body>
<div class="chrome"><div class="tbar"></div><div class="top"><div></div><div class="tabs"></div><div class="tright"></div></div></div><main class="scroller"><div class="shell"><input id="q" value="abc"><input id="n" type="number" value="5"></div></main>
<script>window.said=[];console.warn=(...a)=>said.push(a.join(' '));window.shuts=[];window.mode='ok';window.keep='ok';window.give={};const slow=()=>new Promise(()=>{});
window.pywebview={api:{win_state:async()=>({max:false,fullscreen:false,hidden:false}),win_close:async()=>{shuts.push(performance.now())},win_parts:async()=>({stay:true,startup:{on:false,blocked:false},size:100}),win_fullscreen:async()=>give.win_fullscreen,win_zoom:async()=>give.win_zoom,win_theme:async()=>give.win_theme,win_motion:async()=>give.win_motion,win_stay:async()=>give.win_stay,win_startup:async()=>give.win_startup,win_size:async()=>give.win_size,win_kept:async()=>({}),
win_keep:()=>keep==='slow'?slow():Promise.resolve(keep==='null'?null:{ok:keep==='ok'}),good:async(x)=>x,no:async()=>{throw new Error('refused')},odd:async()=>{throw new Error('C:/Users/somebody/secret.txt is gone')},never:slow}}</script>
<script src="${url(path.join(kit, 'icons.js'))}"></script><script src="${url(suite)}"></script>
<script>Suite.init({cards:[],beforeClose:()=>mode==='slow'?slow():mode==='error'?Promise.reject(new TypeError('secret words')):mode==='throws'?(()=>{throw new Error('secret words')})():Promise.resolve()})</script></body></html>`);
const b = await browser(); let bad = 0; const ok = (n, v, m = '') => { console.log((v ? 'ok    ' : 'FAIL  ') + n, v ? '' : JSON.stringify(m)); if (!v) bad++; };
try {
  const p = await b.page(url(file), { theme: 'dark', w: 1100, h: 800, wait: 1000 }), js = (t) => p.eval(t), said = () => js('said.splice(0)'); let r;
  r = await said(); ok('a page that works: nothing to say', !r.length, r);
  r = await js(`Promise.all([Suite.call('good',7),Suite.callLong('good',8)])`); ok('an answer comes through, in silence', String(r) === '7,8' && !(await js('said.length')), r);
  r = await js(`(async()=>[await Suite.call('no','secret'),await Suite.call('no','secret'),await Suite.callLong('no')])()`); let s = await said();
  ok('a refused call: null, said once', r.every((x) => x === null) && String(s) === 'Suite: no: refused', [r, s]);
  r = await js(`Suite.call('odd','secret')`); s = await said(); ok("another error: null, its text isn't told", r === null && s.length === 1 && s[0].startsWith('Suite: odd: ') && !/secret|Users/.test(s[0]), [r, s]);
  r = await js(`Suite.callLong('nope')`); s = await said(); ok('a function the app lacks: null, said', r === null && String(s) === 'Suite: nope: the app has no such function', [r, s]);
  r = await js(`(async()=>{const t=performance.now(),v=await Suite.call('never');return [v,performance.now()-t]})()`); s = await said(); ok('no answer: null after 15 s, said', r[0] === null && r[1] > 14900 && r[1] < 17000 && String(s) === 'Suite: never: no answer within 15 s', [r, s]);
  r = await js(`(async()=>{Suite.dialog({title:'A',body:Suite.el('p','','x')});await new Promise(r=>setTimeout(r,60));for(const n of document.querySelectorAll('.veil'))for(const a of n.getAnimations({subtree:true}))a.cancel();await new Promise(r=>setTimeout(r,900));return !!document.querySelector('.dialog')})()`);
  s = await said(); ok('an opening dialog whose animation is cut short: stays, nothing to say', r && !s.length, [r, s]); await p.key('Escape', 'Escape', 27); await sleep(700); ok('and it closes, veil and all', await js(`!document.querySelector('.veil')`));
  // a switch or a setting that failed is said on the page; one that worked, or had nothing to switch, is not
  const toasts = `[...document.querySelectorAll('.toast:not(.leaving)')].map(x=>x.textContent).join('|')`;
  const after = async (name, answer, act) => { await js(`(()=>{for(const t of document.querySelectorAll('.toast'))t.remove();give[${JSON.stringify(name)}]=${JSON.stringify(answer)};${act}})()`); await sleep(800); return js(toasts); };
  for (const [n, name, act, text] of [['full screen', 'win_fullscreen', `document.getElementById('wfull').click()`, 'Couldn\u2019t switch to full screen'], ['maximize', 'win_zoom', `document.getElementById('wzoom').click()`, 'Couldn\u2019t change the window\u2019s size']]) {
    r = await after(name, { ok: false }, act); ok(`${n} that failed: said`, r === text, r);
    r = await after(name, null, act); ok(`${n} without an answer: said`, r === text, r);
    r = await after(name, { ok: true }, act); ok(`${n} that worked: in silence`, r === '', r);
    r = await after(name, { ok: false, off: true }, act); ok(`${n} of a window that is minimized or closing: in silence`, r === '', r);
  }
  r = await js(`(document.body.classList.add('fs'),1)`); r = await after('win_fullscreen', null, `document.getElementById('wfull').click()`); ok('leaving full screen that failed: said', r === 'Couldn\u2019t leave full screen', r);
  const press = (label, i = 0) => `[...document.querySelectorAll('.setrow')].find(x=>x.querySelector('.lab').textContent===${JSON.stringify(label)}).querySelectorAll('button,[role=switch]')[${i}].click()`, NOT = 'This setting couldn\u2019t be saved. It counts until you close the window.', NO = 'This setting couldn\u2019t be changed.';
  await js(`Suite.settings(true),1`); await sleep(1100);
  r = await after('win_theme', null, press('Theme', 1)); ok('the theme without an answer: said', r === NOT, r);
  r = await after('win_theme', { ok: true }, press('Theme', 0)); ok('the theme saved: in silence', r === '', r);
  r = await after('win_motion', null, press('Reduce motion')); ok('Reduce motion without an answer: said, and nothing else', r === NOT, r);
  r = await after('win_motion', { ok: true }, press('Reduce motion')); ok('Reduce motion saved: only its own word', r === 'Full motion', r);
  const on = (label) => js(`(()=>{const s=[...document.querySelectorAll('.setrow')].find(x=>x.querySelector('.lab').textContent===${JSON.stringify(label)}).querySelector('.ctl').firstElementChild;return s.getAttribute('aria-checked')||s.getAttribute('aria-pressed')||String(s.className)})()`);
  const stood = await on('Stay beside the clock when closed'); r = await after('win_stay', null, press('Stay beside the clock when closed')); ok('a setting of the app without an answer: said, and the switch goes back', r === NO && await on('Stay beside the clock when closed') === stood, [r, stood]);
  r = await after('win_startup', { on: false, blocked: false }, press('Start with Windows')); ok('Start with Windows not taken: said', r === 'Windows didn\u2019t take this change.', r);
  r = await after('win_startup', { on: true, blocked: false }, press('Start with Windows')); ok('Start with Windows taken: in silence', r === '', r);
  r = await after('win_size', null, press('Text size', 1)); ok('the text size without an answer: said, and the old number is back', r.includes(NO) && /100 %/.test(await js(`[...document.querySelectorAll('.setrow')].find(x=>x.querySelector('.lab').textContent==='Text size').querySelector('.ctl').textContent`)), r);
  await js(`Suite.settings(false),1`); await sleep(1100); await said();
  // white text on the blue: what is painted behind it, in both themes, at rest and under the mouse
  await js(`(()=>{const b=Suite.btn('Save','primary');b.id='blue';b.style.cssText='position:fixed;left:300px;top:400px;z-index:9';document.body.append(b)})()`);
  const contrast = `(()=>{const c=getComputedStyle(document.getElementById('blue')),k=document.createElement('canvas').getContext('2d',{willReadFrequently:true}),px=(v)=>{k.clearRect(0,0,1,1);k.fillStyle=v;k.fillRect(0,0,1,1);return [...k.getImageData(0,0,1,1).data]},l=(v)=>{const [r,g,b]=px(v).map(x=>(x/=255)<=.03928?x/12.92:((x+.055)/1.055)**2.4);return .2126*r+.7152*g+.0722*b},a=l(c.color),b=l(c.backgroundColor);return [(Math.max(a,b)+.05)/(Math.min(a,b)+.05),c.backgroundImage,px(c.backgroundColor)[3]]})()`;
  for (const t of ['dark', 'light']) { await js(`(document.documentElement.classList.remove('dark','light'),document.documentElement.classList.add('${t}'),1)`); await p.unhover(); await sleep(400); const rest = await js(contrast); await p.hover(`document.getElementById('blue')`); const over = await js(contrast);
    ok(`white text on the blue, ${t}: at least 4.5 to 1 (${rest[0].toFixed(2)}, under the mouse ${over[0].toFixed(2)})`, [rest, over].every((x) => x[0] >= 4.5 && x[1] === 'none' && x[2] === 255), [rest, over]); }
  await js(`(document.getElementById('blue').remove(),document.documentElement.classList.remove('light','dark'),1)`); await said();
  const shut = async (mode, keep) => { await sleep(800); await js(`(()=>{mode='${mode}';keep='${keep}';shuts.length=0;for(const t of document.querySelectorAll('.toast'))t.remove()})()`); if (keep !== 'none') await js(`Suite.keep('tab',Math.random()),1`);
    return js(`(async()=>{const t=performance.now();document.getElementById('wclose').click();while(!shuts.length&&performance.now()-t<9000)await new Promise(r=>setTimeout(r,10));return [shuts.length?shuts[0]-t:-1,[...document.querySelectorAll('.toast')].map(x=>x.textContent).join()]})()`); };
  for (const [n, mode, keep, least, most, word] of [['all saved', 'ok', 'ok', 0, 900, ''], ["the app's save breaks", 'error', 'ok', 0, 900, 'beforeClose: TypeError'], ["the app's save throws at once", 'throws', 'ok', 0, 900, 'beforeClose: Error'],
    ["the app's save never ends", 'slow', 'ok', 2900, 4000, 'beforeClose: not done within 3 s'], ['the kept values are not saved', 'ok', 'no', 0, 900, 'win_keep: not saved'], ['the kept values give no answer', 'ok', 'slow', 900, 2000, 'win_keep: not done within 1 s'], ['both hang', 'slow', 'slow', 2900, 5000, '']]) {
    r = await shut(mode, keep); s = await said(); const loss = mode !== 'ok' || keep !== 'ok';
    ok(`closing, ${n}: it closes in time${loss ? ', and says so' : ', in silence'}`, r[0] >= least && r[0] <= most && (r[1] === 'Couldn\u2019t save before closing') === loss && (word ? String(s) === 'Suite: ' + word : !loss ? !s.length : true) && !/secret/.test(String(s)), [r, s]);
  }
} finally { await b.close(); fs.rmSync(dir, { recursive: true, force: true }); }
console.log(bad ? bad + ' failed' : 'all ok'); if (bad) process.exitCode = 1;
