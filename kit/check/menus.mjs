// A panel's outline never outlives its panel, and menus make room for each other: node menus.mjs [suite.js]. Hidden (headless Chrome).
import path from 'node:path'; import fs from 'node:fs'; import os from 'node:os'; import { pathToFileURL } from 'node:url'; import { browser, sleep } from './cdp.mjs';
const kit = path.resolve(import.meta.dirname, '..'), suite = path.resolve(process.argv[2] || path.join(kit, 'suite.js')), url = (f) => pathToFileURL(f).href;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitmenus-')), file = path.join(dir, 'page.html');
fs.writeFileSync(file, `<!DOCTYPE html><html data-theme="dark"><meta charset="utf-8"><link rel="stylesheet" href="${url(path.join(kit, 'suite.css'))}"><body><div id="bar"><button class="btn" id="a">File</button><button class="btn" id="b">Edit</button></div>
<div class="card" id="card" style="position:absolute;left:300px;top:300px;width:200px;height:150px">x</div><div id="wrap"><div class="card" id="in" style="position:absolute;left:600px;top:300px;width:200px;height:150px">y</div></div>
<script src="${url(path.join(kit, 'icons.js'))}"></script><script src="${url(suite)}"></script></body></html>`);
const b = await browser(); let bad = 0; const ok = (n, v, m = '') => { console.log((v ? 'ok    ' : 'FAIL  ') + n, v ? '' : JSON.stringify(m)); if (!v) bad++; };
try {
  const p = await b.page(url(file), { theme: 'dark', w: 1100, h: 800, wait: 800 }), js = (t) => p.eval(t);
  // Counts, once per painted frame, outlines that stand without a visible panel right after them, and menus on the page
  await js(`window.$=(i)=>document.getElementById(i);window.items=[{text:'One',value:1},{text:'Two',value:2},{text:'Three',value:3}];window.errs=0;addEventListener('error',()=>errs++);
    window.watch=(ms,act)=>new Promise(done=>{let lone=0,most=0,frames=0,rims=0;const t0=performance.now(),ch=new MessageChannel();ch.port1.onmessage=()=>{frames++;const all=[...document.querySelectorAll('.rim')];rims=Math.max(rims,all.length);
      if(all.some(r=>!r.nextElementSibling||!r.nextElementSibling.getClientRects().length))lone++;most=Math.max(most,document.querySelectorAll('.menu').length)};
      const f=()=>{ch.port2.postMessage(0);performance.now()-t0<ms?requestAnimationFrame(f):setTimeout(()=>done({lone,most,frames,rims}),30)};act();requestAnimationFrame(f)}),1`);
  const from = `{left:300,right:500,top:300,bottom:304}`; let r;
  r = await js(`watch(700,()=>Suite.outline($('card'),${from}))`); ok('undisturbed: the outline is drawn and goes', r.rims === 1 && !r.lone && r.frames > 20 && await js(`!document.querySelector('.rim')`), r);
  for (const [n, id, off, on] of [['hidden', 'card', `$('card').hidden=true`, `$('card').hidden=false`], ['display none', 'card', `$('card').style.display='none'`, `$('card').style.display=''`],
    ['what is around it hidden', 'in', `$('wrap').style.display='none'`, `$('wrap').style.display=''`], ['taken away', 'card', `window.k=$('card');k.remove()`, `document.body.append(k)`]]) for (const back of [false, true]) {
    r = await js(`watch(600,()=>{window.over=false;const n=$('${id}');Suite.outline(n,${from},${back}).then(()=>{over=true});setTimeout(()=>requestAnimationFrame(()=>{${off}}),60)})`); // hidden at the start of a frame: a count taken after it sees what was painted
    ok(`${back ? 'closing' : 'opening'}, ${n}: no outline left alone, and it ends`, r.rims === 1 && !r.lone && await js('over'), r); await js(`${on};for(const i of ['card','in'])$(i).style.clipPath='',1`); await sleep(60);
  }
  r = await js(`watch(700,()=>{Suite.menu($('a'),items);setTimeout(()=>Suite.menu($('b'),items),40)})`); ok('a second menu while the first opens: one at a time', r.most === 1 && !r.lone, r);
  r = await js(`watch(900,()=>{let i=0;const t=setInterval(()=>{Suite.menu($(i%2?'a':'b'),items);if(++i>11)clearInterval(t)},45)})`); ok('along the bar, twelve times: one menu, one outline', r.most === 1 && r.rims <= 1 && !r.lone, r);
  r = await js(`document.querySelectorAll('.menu').length`); ok('the last one stays open', r === 1, r);
  r = await js(`watch(500,()=>dispatchEvent(new Event('blur')))`); ok('the window loses the keyboard: the menu closes', await js(`!document.querySelector('.menu,.rim')`) && await js('errs') === 0, [r, await js('errs')]);
  await js(`Suite.menu($('a'),items),1`); await sleep(400); await js(`dispatchEvent(new Event('resize')),1`); await sleep(400); ok('the window changes its size: the menu closes', await js(`!document.querySelector('.menu,.rim')`));
  await js(`window.got=0;Suite.menu($('a'),items).then(v=>{got=v}),1`); await sleep(300); await p.key('ArrowDown', 'ArrowDown', 40); await p.key('Enter', 'Enter', 13); await sleep(400); ok('a row is still taken', [1, 2].includes(await js('got')), await js('got'));
  await js(`Suite.menu({x:200,y:200},items,{stay:true}),1`); await sleep(300); await p.key('Escape', 'Escape', 27); await sleep(400); ok('Esc closes, nothing left', await js(`!document.querySelector('.menu,.rim')`) && await js('errs') === 0);
} finally { await b.close(); fs.rmSync(dir, { recursive: true, force: true }); }
console.log(bad ? bad + ' failed' : 'all ok'); if (bad) process.exitCode = 1;
