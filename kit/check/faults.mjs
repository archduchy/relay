// What goes wrong on the page is said in the console, once, without what was in it: node faults.mjs [suite.js]. Hidden (headless Chrome).
import path from 'node:path'; import fs from 'node:fs'; import os from 'node:os'; import { pathToFileURL } from 'node:url'; import { browser, sleep } from './cdp.mjs';
const kit = path.resolve(import.meta.dirname, '..'), suite = path.resolve(process.argv[2] || path.join(kit, 'suite.js')), url = (f) => pathToFileURL(f).href;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitfaults-')), file = path.join(dir, 'page.html');
// mode: how beforeClose behaves; keep: how win_keep answers. The same toast comes once in 700 ms, so there is a pause between the closings.
fs.writeFileSync(file, `<!DOCTYPE html><html data-theme="dark"><meta charset="utf-8"><link rel="stylesheet" href="${url(path.join(kit, 'suite.css'))}"><body>
<div class="chrome"><div class="tbar"></div><div class="top"><div></div><div class="tabs"></div><div class="tright"></div></div></div><main class="scroller"><div class="shell"><input id="q" value="abc"><input id="n" type="number" value="5"></div></main>
<script>window.said=[];console.warn=(...a)=>said.push(a.join(' '));window.shuts=[];window.mode='ok';window.keep='ok';const slow=()=>new Promise(()=>{});
window.pywebview={api:{win_state:async()=>({max:false,fullscreen:false,hidden:false}),win_close:async()=>{shuts.push(performance.now())},win_parts:async()=>({}),win_kept:async()=>({}),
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
  const shut = async (mode, keep) => { await sleep(800); await js(`(()=>{mode='${mode}';keep='${keep}';shuts.length=0;for(const t of document.querySelectorAll('.toast'))t.remove()})()`); if (keep !== 'none') await js(`Suite.keep('tab',Math.random()),1`);
    return js(`(async()=>{const t=performance.now();document.getElementById('wclose').click();while(!shuts.length&&performance.now()-t<9000)await new Promise(r=>setTimeout(r,10));return [shuts.length?shuts[0]-t:-1,[...document.querySelectorAll('.toast')].map(x=>x.textContent).join()]})()`); };
  for (const [n, mode, keep, least, most, word] of [['all saved', 'ok', 'ok', 0, 900, ''], ["the app's save breaks", 'error', 'ok', 0, 900, 'beforeClose: TypeError'], ["the app's save throws at once", 'throws', 'ok', 0, 900, 'beforeClose: Error'],
    ["the app's save never ends", 'slow', 'ok', 2900, 4000, 'beforeClose: not done within 3 s'], ['the kept values are not saved', 'ok', 'no', 0, 900, 'win_keep: not saved'], ['the kept values give no answer', 'ok', 'slow', 900, 2000, 'win_keep: not done within 1 s'], ['both hang', 'slow', 'slow', 2900, 5000, '']]) {
    r = await shut(mode, keep); s = await said(); const loss = mode !== 'ok' || keep !== 'ok';
    ok(`closing, ${n}: it closes in time${loss ? ', and says so' : ', in silence'}`, r[0] >= least && r[0] <= most && (r[1] === 'Couldn\u2019t save before closing') === loss && (word ? String(s) === 'Suite: ' + word : !loss ? !s.length : true) && !/secret/.test(String(s)), [r, s]);
  }
} finally { await b.close(); fs.rmSync(dir, { recursive: true, force: true }); }
console.log(bad ? bad + ' failed' : 'all ok'); if (bad) process.exitCode = 1;
