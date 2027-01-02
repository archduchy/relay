// What all apps share, point by point: node across.mjs [kit folder] [folder of the kit before] [menus] [panels] [look]. Hidden (headless Chrome).
// new: fails on a kit without the repair. same: an app that changes nothing sees no difference, so it holds on both. With a kit of before, the same pictures too.
import path from 'node:path'; import fs from 'node:fs'; import os from 'node:os'; import { pathToFileURL } from 'node:url'; import { browser, sleep } from './cdp.mjs';
const PARTS = ['menus', 'panels', 'look'], args = process.argv.slice(2), dirs = args.filter((a) => !PARTS.includes(a)), want = args.filter((a) => PARTS.includes(a));
const kit = path.resolve(dirs[0] || path.join(import.meta.dirname, '..')), before = dirs[1] ? path.resolve(dirs[1]) : null, url = (f) => pathToFileURL(f).href;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitacross-')), count = { new: [0, 0], same: [0, 0] };
const ok = (kind, n, v, m = '') => { count[kind][v ? 0 : 1]++; console.log(`${v ? 'ok   ' : 'FAIL '} ${kind.padEnd(4)}  ${n}`, v ? '' : JSON.stringify(m)); };
const HELP = `window.$=(s,r)=>(r||document).querySelector(s);window.$$=(s,r)=>[...(r||document).querySelectorAll(s)];window.errs=[];addEventListener('error',e=>errs.push(e.message));addEventListener('unhandledrejection',e=>errs.push(String(e.reason)));
window.box=(n)=>{const r=n.getBoundingClientRect();return [r.left,r.top,r.right,r.bottom].map(x=>Math.round(x*10)/10)};window.at=()=>{const a=document.activeElement;return a===document.body?'body':a.textContent.trim()||a.tagName};
window.hit=(n)=>{const r=n.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,is=(a,b)=>{const e=document.elementFromPoint(a,b);return e===n||n.contains(e)};if(!is(x,y))return [0,0];
const go=(dx,dy)=>{let k=0;while(k<300&&is(x+dx*(k+.5),y+dy*(k+.5)))k+=.5;return k};return [go(-1,0)+go(1,0),go(0,-1)+go(0,1)]};window.tick=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));`;
const API = `window.pywebview={api:{win_state:async()=>({max:false,fullscreen:false,hidden:false}),win_theme:async()=>({ok:true}),win_motion:async()=>({ok:true})}};`;
let files = 0;
function make(from, body, { css = '', init = '{cards:[]}', html = 'class="dark"' } = {}) {
  const f = path.join(dir, `p${++files}.html`);
  fs.writeFileSync(f, `<!DOCTYPE html><html ${html}><meta charset="utf-8"><link rel="stylesheet" href="${url(path.join(from, 'suite.css'))}"><style>${css}</style><body>
<div class="chrome"><div class="tbar"></div><div class="top"><div></div><div class="tabs" id="tabs"><button class="on">One</button><button>Two</button></div><div class="tright"></div></div></div>
<main class="scroller"><div class="shell">${body}</div></main><script>${HELP}${API}</script><script src="${url(path.join(from, 'icons.js'))}"></script><script src="${url(path.join(from, 'suite.js'))}"></script><script>Suite.init(${init})</script></body></html>`);
  return url(f);
}
const b = await browser(['--disable-partial-raster']); // else a picture depends on what was drawn there before, and the same page twice is not the same
const KEYS = { ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Enter: 13, Escape: 27, Home: 36, End: 35, Tab: 9 };
async function open(from, body, o = {}) {
  const p = await b.page(make(from, body, o), { w: 1100, h: 800, wait: 300, theme: 'dark', ...o.page }); let over = false; const until = performance.now() + 15000;
  while (!over) { over = await p.eval(`document.readyState==='complete'&&!!window.Suite&&!!document.querySelector('#gear')`); if (!over) { if (performance.now() > until) throw new Error('the page does not start'); await sleep(50); } }
  const js = async (x) => { try { return await p.eval(x); } catch (e) { return { error: e.message.split('\n')[0] }; } }; // a call an older kit does not have: shown with the point that fails
  const key = async (...ks) => { for (const k of ks) { const ch = k.length === 1; for (const type of ['keyDown', 'keyUp']) await p.s('Input.dispatchKeyEvent', { type, key: k, code: ch ? 'Key' + k.toUpperCase() : k, windowsVirtualKeyCode: ch ? k.toUpperCase().charCodeAt(0) : KEYS[k], ...(type === 'keyDown' && (ch || k === 'Enter') ? { text: ch ? k : '\r' } : {}) }); } await sleep(40); };
  const move = async (x, y) => { await p.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); };
  const press = async (x, y) => { await move(x, y); for (const type of ['mousePressed', 'mouseReleased']) await p.s('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); await sleep(60); };
  const mid = (expr) => p.eval(`(()=>{const n=${expr};if(!n)return [-20,-20];const r=n.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`); // not there on an older kit: a press beside the page, and the next point says so
  const settled = async (expr, ms = 4000) => { const end = performance.now() + ms; for (;;) { const v = await js(expr); if (v && !v.error) return v; if (performance.now() > end) return v; await sleep(40); } };
  const still = () => settled(`document.getAnimations().every(a=>a.playState!=='running'||a.effect.getTiming().iterations===Infinity)&&!document.querySelector('.rim,.leaving')`);
  const tree = async (role, name) => { const { nodes } = await p.s('Accessibility.getFullAXTree'); const n = nodes.find((x) => x.role?.value === role && x.name?.value === name); return n ? { name: n.name.value, description: n.description?.value || '', disabled: !!n.properties?.find((q) => q.name === 'disabled')?.value.value } : null; };
  const clean = async (what) => { const e = await js('errs.splice(0)'); ok('same', `${what}: no error on the page`, Array.isArray(e) && !e.length, e); await p.close(); };
  return { ...p, js, key, move, press, mid, settled, still, tree, clean };
}
const same = (a, c) => JSON.stringify(a) === JSON.stringify(c);

// ---------------------------------------------------------------- menus: the arrows' name, off with a reason, keys at the right, a list beside
async function menus() {
  const long = `Array.from({length:60},(_,i)=>({text:'Row '+i,value:i}))`;
  for (const [what, css] of [['margin', '.more{margin-top:18px}'], ['a row of buttons', '.more{display:flex;gap:8px;justify-content:center;margin:12px 0 0}']]) {
    const sizes = [];
    for (const c of ['', css]) { const p = await open(kit, '<button class="btn" id="low" style="position:fixed;left:300px;bottom:20px">Low</button>', { css: c }); await p.js(`Suite.menu($('#low'),[{text:'One'},{text:'Two'},{text:'Three'}]),1`); await p.still(); sizes.push(await p.js(`box($('.menu'))`)); await p.close(); }
    ok('new', `M: an app's own .more (${what}) leaves the menu alone`, same(sizes[0], sizes[1]), sizes);
  }
  let p = await open(kit, '<button class="btn" id="a">File</button><input id="word" value="abc"><select id="sel"><option>A</option><option disabled>B</option><option>C</option></select>');
  await p.js(`Suite.menu($('#a'),${long}),1`); await p.still();
  let r = await p.js(`(()=>{const m=$('.menu'),e=$$(':scope>i:not(.hl)',m);return [e.length,e.map(x=>getComputedStyle(x).opacity).join(),e.map(x=>x.offsetHeight).join()]})()`); ok('same', 'M: a long menu has its two arrows, the lower one to be seen', same(r, [2, '0,1', '0,0']), r);
  await p.key('End'); await sleep(250); r = await p.js(`$$(':scope>i:not(.hl)',$('.menu')).map(x=>getComputedStyle(x).opacity).join()`); ok('same', 'M: at the end the upper one', r === '1,0', r); await p.key('Escape'); await p.still();

  // A6, rows
  const three = `[{text:'Join',value:'j',disabled:'Choose two clips first',run:()=>{ran++}},{text:'Split',value:'s'},{text:'Gone',disabled:true},{text:'Last',value:'l',disabled:'Nothing after it'}]`, act = `($('.menu .item.act')||{}).textContent`;
  await p.js(`window.ran=0;window.got='none';Suite.menu($('#a'),${three}).then(v=>{got=v===undefined?'closed':v}),1`); await p.still();
  r = await p.js(act); ok('same', 'A6: a menu starts on the first row that can be run', r === 'Split', r);
  await p.key('ArrowUp'); r = await p.js(act); ok('new', 'A6: the keyboard gets to the row that is off', r === 'Join', r);
  await p.key('Enter'); r = await p.js(`[ran,got,!!$('.menu:not(.leaving)')]`); ok('new', 'A6: Enter on it does nothing and the menu stays', same(r, [0, 'none', true]) && await p.js(act) === 'Join', r);
  let t = await p.tree('menuitem', 'Join'); ok('new', 'A6: the reason is read out, the name stays', t && t.description === 'Choose two clips first' && t.disabled, t);
  r = await p.js(`$('.menu .item').title`); ok('new', 'A6: the reason is the tooltip', r === 'Choose two clips first', r);
  await p.key('End'); r = await p.js(act); ok('new', 'A6: End gets to the last one too', r === 'Last', r);
  await p.key('ArrowUp'); r = await p.js(act); ok('same', 'A6: disabled: true is passed over as before', r === 'Split', r);
  if (!await p.js(`!!$('.menu:not(.leaving)')`)) { await p.js(`window.ran=0;window.got='none';Suite.menu($('#a'),${three}).then(v=>{got=v===undefined?'closed':v}),1`); await p.still(); }
  await p.press(...await p.mid(`$('.menu .item')`)); r = await p.js(`[ran,got,!!$('.menu:not(.leaving)')]`); ok('same', 'A6: a press on a row that is off runs nothing, the menu stays', same(r, [0, 'none', true]), r);
  await p.key('s'); await p.key('Enter'); await p.still(); r = await p.js('got'); ok('same', 'A6: the others are taken as ever', r === 's', r);
  await p.js(`$('#sel').focus(),1`); await p.key('Enter'); await p.still(); await p.key('ArrowDown', 'Enter'); await p.still(); r = await p.js(`$('#sel').selectedIndex`); ok('same', 'A6: a select passes over an option that is off', r === 2, r);
  await p.js(`Suite.menu($('#a'),[{text:'x',disabled:'<img src=x onerror=errs.push(1)>',key:'<b>K</b>'}]),1`); await p.still(); r = await p.js(`[$$('.menu img,.menu b').length,$('.menu .item').title]`); ok('same', 'A6: texts are never HTML', r[0] === 0 && !(await p.js('errs.length')), r); await p.key('Escape'); await p.still();

  // A6, buttons
  await p.js(`window.hits=0;document.addEventListener('click',()=>{hits++});window.b1=Suite.btn('Render','primary',()=>{ran++},{disabled:'Choose two clips first'});window.b2=document.createElement('button');b2.className='iconbtn';b2.title='Play';b2.append(Suite.icon('search'));$('.shell').append(b1,b2);b2.onclick=()=>{ran++};1`);
  await p.js(`Suite.disable(b2,'Nothing to play'),1`); r = await p.js(`[b1.title,b2.title,b1.disabled,getComputedStyle(b1).opacity,getComputedStyle(b2).opacity]`); ok('new', 'A6: a button that is off says why, and looks off', same(r, ['Choose two clips first', 'Nothing to play', false, '0.45', '0.45']), r);
  await p.js('b1.focus(),1'); r = await p.js(`document.activeElement===b1&&b1.title!==''`); ok('new', 'A6: Tab still gets to it', r === true, r);
  await p.key('Enter'); await p.press(...await p.mid('b1')); await p.press(...await p.mid('b2')); r = await p.js('[ran,hits]'); ok('new', 'A6: key and press do nothing', same(r, [0, 0]), r);
  t = [await p.tree('button', 'Render'), await p.tree('button', 'Play')]; ok('new', 'A6: read out as off, with the reason; a sign keeps its name', t[0]?.disabled && t[0].description === 'Choose two clips first' && t[1]?.disabled && t[1].description === 'Nothing to play', t);
  r = await p.js(`(Suite.disable(b1,'Another reason'),Suite.disable(b2,false),[b1.title,b2.title,b2.hasAttribute('aria-disabled'),b2.hasAttribute('aria-label')])`); ok('new', 'A6: another reason, and on again with its own tooltip', same(r, ['Another reason', 'Play', false, false]), r);
  await p.press(...await p.mid('b2')); r = await p.js('ran'); ok('new', 'A6: on again it works', r === 1, r);
  r = await p.js(`(()=>{const a=Suite.btn('A','x',()=>{}),c=Suite.btn('A');return [a.outerHTML,c.outerHTML]})()`); ok('same', 'A6: btn() without it is the same button', same(r, ['<button class="btn x" type="button">A</button>', '<button class="btn" type="button">A</button>']), r);

  // A5
  const nest = `[{text:'Open',value:'o',key:'Ctrl O'},{text:'Export',items:[{text:'Picture',value:'p',run:()=>{ran++}},{text:'Film',items:[{text:'Small',value:'small'},{text:'Large',value:'large'}]},{text:'Sound',value:'snd'}]},{text:'Empty',items:[]},{text:'Close',value:'c'}]`;
  const start = async (at = `$('#a')`, o = '{}', items = nest) => { await p.js(`window.ran=0;window.got='none';Suite.menu(${at},${items},${o}).then(v=>{got=v===undefined?'closed':v}),1`); await p.still(); }, n = () => p.js(`$$('.menu:not(.leaving)').length`), last = `$$('.menu:not(.leaving)').pop()`, acts = () => p.js(`$$('.menu:not(.leaving)').map(m=>($('.item.act>span',m)||{}).textContent||'-').join('>')`);
  await p.move(5, 700); await p.key('Shift'); await p.js(`document.documentElement.classList.remove('bym'),1`); await start();
  r = await p.js(`(()=>{const k=$('.menu .mkey'),i=k.closest('.item'),c=getComputedStyle(i);return [k.textContent,Math.round(i.getBoundingClientRect().right-parseFloat(c.paddingRight)-k.getBoundingClientRect().right),getComputedStyle(k).color!==c.color]})()`); ok('new', 'A5: the keys stand grey at the right edge', same(r, ['Ctrl O', 0, true]), r);
  await p.key('ArrowDown', 'ArrowRight'); await p.still(); r = [await n(), await acts(), await p.js(`(()=>{const [a,c]=$$('.menu').map(box),r=box($$('.menu .item')[1]);return [c[0]>=a[2],c[1]<r[3]&&c[3]>r[1]]})()`)]; ok('new', 'A5: right arrow opens the list beside its row', same(r, [2, 'Export>Picture', [true, true]]), r);
  await p.key('ArrowDown', 'ArrowRight'); await p.still(); r = [await n(), await acts()]; ok('new', 'A5: and one more', same(r, [3, 'Export>Film>Small']), r);
  await p.key('ArrowLeft'); await p.still(); r = [await n(), await acts()]; ok('new', 'A5: left arrow goes back one', same(r, [2, 'Export>Film']), r);
  await p.key('Escape'); await p.still(); r = [await n(), await p.js('got'), await p.js(`$('.menu .item[aria-haspopup]').getAttribute('aria-expanded')`)]; ok('new', 'A5: Esc closes only the list beside', same(r, [1, 'none', 'false']), r);
  await p.key('Enter'); await p.still(); await p.key('Enter'); await p.still(); r = [await n(), await p.js('[got,ran]'), await p.js(`document.querySelectorAll('.rim').length`)]; ok('new', 'A5: Enter opens, Enter takes; the promise has the value, run ran once', same(r, [0, ['p', 1], 0]), r);
  await start(); await p.key('End', 'ArrowUp'); r = await acts(); ok('new', 'A5: an empty list is a row that is off', r === 'Export', r); await p.key('Tab'); await p.still(); r = [await n(), await p.js('got')]; ok('same', 'A5: Tab closes everything', same(r, [0, 'closed']), r);
  // with the mouse
  await start(); const ex = await p.mid(`$$('.menu .item')[1]`), op = await p.mid(`$$('.menu .item')[0]`), cl = await p.mid(`$$('.menu .item')[3]`);
  await p.move(...ex); await sleep(60); r = await n(); ok('same', 'A5: crossing a row opens nothing', r === 1, r); await p.settled(`$$('.menu:not(.leaving)').length===2`, 1500); await p.still(); r = [await n(), await acts()]; ok('new', 'A5: resting the mouse opens the list', same(r, [2, 'Export>-']), r);
  const pic = await p.js(`(()=>{const i=$$('.item',${last});if(!i.length)return null;const r=i[2].getBoundingClientRect();return [r.left+20,r.top+r.height/2]})()`);
  if (pic && !pic.error) { await p.move((ex[0] + pic[0]) / 2, cl[1]); await p.move(...pic); await sleep(300); r = [await n(), await acts()]; ok('new', 'A5: on the way into it another row may be crossed', same(r, [2, 'Export>Sound']), r);
    const open2 = await n(); await p.move(...op); await p.settled(`$$('.menu:not(.leaving)').length===1`, 1500); await p.still(); r = [open2, await n(), await acts()]; ok('new', 'A5: resting on another row closes it', same(r, [2, 1, 'Open']), r);
    await p.press(...ex); await p.still(); r = await n(); ok('new', 'A5: a press opens it', r === 2, r); await p.press(...await p.mid(`$$('.item',${last})[2]`)); await p.still(); r = await p.js('got'); ok('new', 'A5: a press takes a row of it', r === 'snd', r);
  } else ok('new', 'A5: the mouse in the list beside', false, pic);
  await p.js(`document.activeElement.blur(),1`); if (await n()) { await p.key('Tab'); await p.still(); }
  await start(); await p.move(...ex); await p.settled(`$$('.menu:not(.leaving)').length===2`, 1500); await p.press(900, 700); await p.still(); r = [await n(), await p.js('got')]; ok('same', 'A5: a press outside closes everything', same(r, [0, 'closed']), r);
  // inside the window at every edge, also a list longer than it
  const many = `[{text:'More',items:[...${long},{text:'A much longer name than the others have, to make it wide'}]},{text:'Two'}]`, off = [];
  for (const [x, y] of [[2, 2], [1098, 2], [2, 798], [1098, 798], [550, 400]]) for (const items of [nest, many]) {
    await p.move(550, 790); await p.js(`document.documentElement.classList.remove('bym'),1`); await start(`{x:${x},y:${y}}`, '{}', items); if (items === nest) await p.key('ArrowDown'); await p.key('ArrowRight'); await p.still();
    const q = await p.js(`(()=>{const a=$$('.menu:not(.leaving)').map(box),c=a[1];return c?[c[0]>=8&&c[1]>=7&&c[2]<=innerWidth-7&&c[3]<=innerHeight-7,c[0]>=a[0][2]||c[2]<=a[0][0]]:'none'})()`); if (!same(q, [true, true])) off.push([x, y, items === many, q]); await p.key('Tab'); await p.still();
  }
  ok('new', 'A5: inside the window at every edge, beside its menu', !off.length, off);
  await p.js(`document.documentElement.classList.remove('bym'),1`); await start(`$('#a')`, '{}', many); await p.key('ArrowRight'); await p.still(); await p.key('End'); await sleep(300);
  r = await p.js(`(()=>{const m=${last},i=$('.item.act',m),e=$$(':scope>i:not(.hl)',m);return [!!m.scrollTop,box(i)[3]<=box(m)[3]+1,e.map(x=>getComputedStyle(x).opacity).join(),box(i),box(m),i.textContent]})()`); ok('new', 'A5: a long list beside scrolls, with its arrows', same(r.slice?.(0, 3), [true, true, '1,0']), r); await p.key('Tab'); await p.still();
  // filter
  await start(`$('#a')`, `{filter:'Find'}`); for (const c of 'film') await p.key(c); await sleep(80); r = await p.js(`[$('.menu .find').value,$$('.menu .item').filter(x=>!x.hidden).map(x=>x.firstElementChild.textContent).join()]`); ok('new', 'A5: the filter finds a row by what is in its list', same(r, ['film', 'Export']), r);
  await p.key('ArrowLeft', 'ArrowRight'); r = await n(); ok('same', 'A5: with the filter the arrows move in the text', r === 1, r); await p.key('ArrowRight'); await p.still(); r = await n(); ok('new', 'A5: at its end the right arrow opens the list', r === 2, r); await p.key('ArrowLeft'); await p.still(); r = [await n(), await p.js(`document.activeElement===$('.menu .find')`)]; ok('same', 'A5: and back in the field', same(r, [1, true]), r); await p.key('Tab'); await p.still();
  await start(`$('#a')`, '{}', `[{text:'Move to',filter:'Find a folder',items:${long}}]`); await p.key('ArrowRight'); await p.still(); await p.key('5', '9'); await sleep(80); await p.key('Enter'); await p.still(); r = await p.js('got'); ok('new', 'A5: a list beside with a field of its own', r === 59, r); if (await n()) { await p.key('Tab'); await p.still(); }
  // the window, and less motion
  await start(); await p.key('ArrowDown', 'ArrowRight'); await p.still(); await p.js(`dispatchEvent(new Event('resize')),1`); await p.still(); r = await n(); ok('same', 'A5: another window size closes everything', r === 0, r);
  await p.js(`document.documentElement.classList.add('oa-reduced'),1`); await p.js(`window.got=0;Suite.menu($('#a'),${nest}),1`); await p.key('ArrowDown', 'ArrowRight'); r = await p.js(`[$$('.menu:not(.leaving)').length,$$('.rim').length,$$('.menu').flatMap(m=>m.getAnimations()).filter(a=>a.effect.getKeyframes().some(k=>k.transform||k.clipPath)).length]`); ok('new', 'A5: with less motion nothing moves', same(r, [2, 0, 0]), r);
  await p.key('Tab'); await sleep(400); await p.clean('menus');
}

// ---------------------------------------------------------------- panels: questions, messages, buttons under a dialog, people's times, empty places
async function panels() {
  let p = await open(kit, '<button class="btn" id="from">Delete</button><input id="word" value="abc">'), r;
  const shut = async () => { await p.key('Escape'); await p.still(); };
  await p.js(`$('#from').focus(),window.got='none',Suite.confirm({title:'Delete it?',text:'This cannot be undone.',ok:'Delete',danger:true}).then(v=>{got=v}),1`); await p.still(); r = await p.js('at()'); ok('new', 'A1: a red question starts on Cancel', r === 'Cancel', r);
  await p.key('Enter'); await p.still(); r = await p.js('got'); ok('new', 'A1: one Enter too much deletes nothing', r === false, r);
  await p.js(`got='none',Suite.confirm({text:'Delete?',ok:'Delete',danger:true}).then(v=>{got=v}),1`); await p.still(); await shut(); r = await p.js('got'); ok('same', 'A1: Esc cancels', r === false, r);
  await p.js(`got='none',Suite.confirm({text:'Save?',ok:'Save'}).then(v=>{got=v}),1`); await p.still(); r = await p.js('at()'); await p.key('Enter'); await p.still(); ok('same', 'A1: a blue question starts on its yes', r === 'Save' && await p.js('got') === true, r);
  r = await p.js(`(()=>{Suite.confirm({text:'T',ok:'Y',danger:true});const b=$('.dialog .body');return [[...b.children].map(x=>x.className).join(),[...b.lastElementChild.children].map(x=>x.textContent).join(),$('.dialog').children.length]})()`); ok('same', 'A1: the question is built as before', same(r, ['ask,btns', 'Cancel,Y', 1]), r); await p.still(); await shut();
  const red = `(()=>{const r=Suite.el('div','btns');r.append(Suite.btn('Keep',''),Suite.btn('Remove','danger'));return r})()`;
  await p.js(`window.d=Suite.dialog({title:'Remove',body:[Suite.el('p','','x'),${red}]}),1`); await p.still(); r = await p.js('at()'); ok('new', 'A1: a dialog with a red button starts on the one beside it', r === 'Keep', r); await shut();
  await p.js(`window.d=Suite.dialog({title:'Remove',body:[Suite.el('p','','x'),Suite.btn('Remove','danger')]}),1`); await p.still(); r = await p.js('at()'); ok('new', 'A1: alone: on Close', r === 'Close', r); await shut();
  await p.js(`window.d=Suite.dialog({body:[Suite.el('p','','x'),Suite.btn('Remove','danger')]}),1`); await p.still(); r = await p.js(`document.activeElement===d.el`); ok('new', 'A1: with no other button: on the dialog itself', r === true, r); await shut();
  await p.js(`window.d=Suite.dialog({title:'Name',body:[Suite.el('input'),${red}]}),1`); await p.still(); r = await p.js('at()'); ok('same', 'A1: a field still comes first', r === 'INPUT', r); await shut();
  await p.js(`window.d=Suite.dialog({title:'Go',body:[Suite.el('p','','x'),Suite.btn('No',''),Suite.btn('Go','primary')]}),1`); await p.still(); r = await p.js('at()'); ok('same', 'A1: and a blue button', r === 'Go', r); await shut();
  // an app with a stricter question of its own: the row is added outside the body, yes is held back, and it sets the focus itself
  await p.js(`window.d=Suite.dialog({body:[Suite.el('p','ask','Post it?')]});window.yes=Suite.btn('Post','primary');yes.disabled=true;window.no=Suite.btn('Not yet','');window.w=Suite.el('div','btns');w.append(no,yes);d.el.append(w);no.focus();1`); await p.still(); r = await p.js('[at(),yes.disabled,d.el.children.length]'); ok('same', 'A1: a stricter question of an app stays as it is', same(r, ['Not yet', true, 2]), r); await shut();

  // A3
  const foot = `[Suite.btn('Save','primary',()=>d.close('saved')),Suite.btn('Cancel','',()=>d.close())]`, lines = (n) => `Array.from({length:${n}},(_,i)=>Suite.el('p','','Line '+i))`;
  const look = `(()=>{const f=$('.dialog>.dlgfoot');if(!f)return 'none';const v=box(f),e=box(d.el),c=getComputedStyle(f,'::before');return {in:v[1]>=box(d.body)[3]-1&&v[3]<=e[3],order:$$('button',f).map(x=>x.textContent).join(),line:c.content!=='none'&&parseFloat(c.borderTopWidth)>0,scrolls:d.body.scrollHeight>d.body.clientHeight+1,last:Math.round(e[2]-box(f.lastElementChild)[2])}})()`;
  await p.js(`window.d=Suite.dialog({title:'Long',body:${lines(80)},foot:${foot}}),d.done.then(v=>{got=v}),1`); await p.still(); await sleep(60); r = await p.js(look); ok('new', 'A3: buttons under a long body, in sight, the main one at the right, a line above', r.in && r.order === 'Cancel,Save' && r.line && r.scrolls && r.last < 30, r);
  const y = await p.js(`box($('.dlgfoot'))[1]`); await p.js(`d.body.scrollTop=400,1`); await sleep(60); r = await p.js(`box($('.dlgfoot'))[1]`); ok('new', 'A3: they do not scroll away', typeof y === 'number' && r === y, [y, r]);
  r = await p.js('at()'); ok('new', 'A3: the keyboard starts on the main one', r === 'Save', r); await p.js(`d.body.replaceChildren(...${lines(2)}),1`); await sleep(80); r = await p.js(look); ok('new', 'A3: no line once nothing scrolls', r.line === false && r.scrolls === false, r);
  await p.js(`d.body.append(...${lines(80)}),1`); await sleep(80); r = await p.js(look); ok('new', 'A3: and again when it does', r.line === true && r.scrolls === true, r); await p.key('Enter'); await p.still(); r = await p.js('got'); ok('new', 'A3: Enter presses it', r === 'saved', r); if (await p.js(`!!$('.dialog')`)) await shut();
  await p.js(`window.d=Suite.dialog({title:'Name',body:Suite.el('input'),foot:${foot}}),1`); await p.still(); r = await p.js('at()'); ok('same', 'A3: a field comes before them', r === 'INPUT', r); await shut();
  await p.js(`window.d=Suite.dialog({title:'Delete',body:Suite.el('p','','x'),foot:[Suite.btn('Delete','danger'),Suite.btn('Cancel','')]}),1`); await p.still(); r = await p.js(`[at(),$$('.dlgfoot button').map(x=>x.textContent).join()]`); ok('new', 'A3: a red main one at the right, the keyboard on Cancel', same(r, ['Cancel', 'Cancel,Delete']), r); await shut();
  await p.js(`window.d=Suite.dialog({title:'Plain',body:Suite.el('p','','x')}),1`); await p.still(); r = await p.js(`[d.el.children.length,[...d.el.children].map(x=>x.className).join()]`); ok('same', 'A3: without it a dialog is built as before', same(r, [2, 'chead,body']), r); await shut();

  // A2
  r = await p.js(`(()=>{const t=Suite.toast('Plain');return [t.el.parentElement.style.top,box($('.chrome'))[3]+12+'px',Suite.toast('Plain')]})()`); ok('same', 'A2: without toastUnder messages begin under the bar, and the same at once is dropped', Math.abs(parseFloat(r[0]) - parseFloat(r[1])) < .1 && r[2] === null, r);
  await sleep(900); await p.js(`window.t2=Suite.toast('Plain'),1`); r = await p.js(`$$('.toast:not(.leaving)').length`); ok('new', 'A2: the same text within 4 s takes the place of the old one', r === 1, r);
  const alone = r === 1; await sleep(2900); r = await p.js(`[t2.el.isConnected&&!t2.el.classList.contains('leaving'),$$('.toast').length]`); ok('new', 'A2: and stays its own full time', alone && same(r, [true, 1]), [alone, r]); await p.settled(`!$('.toast')`, 3000); r = await p.js(`$$('.toast').length`); ok('same', 'A2: then it goes', r === 0, r);
  await p.js(`Suite.toast('Gone',{button:{text:'Undo',run:()=>{}}}),1`); await sleep(800); await p.js(`Suite.toast('Gone',{button:{text:'Undo',run:()=>{}}}),Suite.toast('Other'),1`); r = await p.js(`$$('.toast').length`); ok('same', 'A2: two with an Undo each stay, and so do different texts', r === 3, r);
  await p.clean('panels');
  const bars = `<div id="far" class="under" style="position:fixed;left:0;right:0;top:0;height:20px"></div><div id="bar" class="under" style="position:fixed;left:0;right:0;top:130px;height:50px"></div><div id="hid" class="under" style="position:fixed;top:300px;height:50px;width:9px" hidden></div><div id="deep" class="under" style="position:fixed;top:780px;height:50px;width:9px"></div>`, top = async (t) => p.js(`(Suite.toast('${t}'),[box($('.toast:last-child'))[1],box($('#bar'))[3],box($('.chrome'))[3]])`);
  p = await open(kit, bars, { init: `{cards:[],toastUnder:'.under'}` }); r = await top('one'); ok('new', 'A2: messages begin under the lowest edge in sight that leaves room', r[0] >= r[1] && r[0] < r[1] + 30, r); await p.settled(`!$('.toast')`, 6000);
  await p.js(`$('#bar').hidden=true,1`); r = await p.js(`(Suite.toast('two'),[box($('.toast'))[1],box($('.chrome'))[3]])`); ok('same', 'A2: nothing of it in sight: under the bar', r[0] >= r[1] && r[0] < r[1] + 30, r); await p.clean('messages');

  // A7
  const fixed = (iso) => `(()=>{const R=window.RealDate||(window.RealDate=Date),n=new R(${JSON.stringify(iso)}).getTime();window.Date=class extends R{constructor(...a){a.length?super(...a):super(n)}static now(){return n}}})(),`, is = async (now, list) => { const out = []; for (const [t, w] of list) { const g = await p.js(`${fixed(now)}Suite.ago(${t})`); if (g !== w) out.push([now, t, w, g]); } return out; };
  p = await open(kit, ''); await p.s('Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' }); const s = (x) => `new Date('${x}')`;
  for (const [n, now, list] of [
    ['minutes', '2026-12-24T17:31:00', [[s('2026-12-24T17:30:01'), 'just now'], [s('2026-12-24T17:31:30'), 'just now'], [s('2026-12-24T17:30:00'), '1 min ago'], [s('2026-12-24T17:19:00'), '12 min ago'], [s('2026-12-24T16:31:01'), '59 min ago'], [s('2026-12-24T16:31:00'), 'today 4:31 PM']]],
    ['midnight and noon', '2026-12-24T13:00:00', [[s('2026-12-24T00:00:00'), 'today 12:00 AM'], [s('2026-12-23T23:59:59'), 'yesterday 11:59 PM'], [s('2026-12-24T12:00:00'), 'today 12:00 PM'], [s('2026-12-23T00:00:00'), 'yesterday 12:00 AM'], [s('2026-12-22T23:59:00'), 'Dec 22, 11:59 PM']]],
    ['just after midnight', '2026-12-24T00:10:00', [[s('2026-12-23T23:55:00'), '15 min ago'], [s('2026-12-23T21:30:00'), 'yesterday 9:30 PM']]],
    ['another year', '2027-01-01T09:00:00', [[s('2026-12-31T21:30:00'), 'yesterday 9:30 PM'], [s('2026-12-24T17:31:00'), 'Dec 24, 2026, 5:31 PM'], [s('2027-06-02T05:08:00'), 'Jun 2, 5:08 AM']]],
    ['still to come', '2026-12-24T09:00:00', [[s('2026-12-24T17:08:00'), 'today 5:08 PM'], [s('2026-12-25T05:08:00'), 'tomorrow 5:08 AM'], [s('2026-12-31T05:08:00'), 'Dec 31, 5:08 AM']]],
    ['the hour the clock skips or repeats', '2026-11-02T00:30:00', [[s('2026-11-01T00:10:00'), 'yesterday 12:10 AM'], [s('2026-10-31T23:50:00'), 'Oct 31, 11:50 PM']]], ['and in spring', '2026-03-09T00:30:00', [[s('2026-03-08T00:10:00'), 'yesterday 12:10 AM'], [s('2026-03-07T23:50:00'), 'Mar 7, 11:50 PM']]],
    ['what is no time', '2026-12-24T09:00:00', ['null', 'undefined', 'NaN', 'Infinity', `''`, `'yesterday'`, '{}', `new Date('x')`].map((x) => [x, ''])],
    ['seconds as when() takes them', '2026-12-24T17:31:00', [[`new Date('2026-12-24T05:08:00').getTime()/1000`, 'today 5:08 AM']]],
  ]) { const off = await is(now, list); ok('new', 'A7: ' + n, !off.length, off); }
  r = await p.js(`(()=>{const d=new Date('2026-12-20T17:31:05'),n=Suite.agoNode(d);return [n.tagName,n.textContent,n.title===Suite.when(d,true),n.title,Suite.agoNode(null).outerHTML]})()`); ok('new', 'A7: the full date is the tooltip', r[0] === 'TIME' && r[1] === 'Dec 20, 5:31 PM' && r[2] && r[3].includes('5:31') && r[4] === '<time></time>', r);
  r = await p.js(`[Suite.when(new Date('2026-12-22T17:31:00')),Suite.when(new Date('2026-12-22T17:31:00').getTime()/1000)]`); ok('same', 'A7: when() writes as before', same(r, ['2026-12-22 5:31 PM', '2026-12-22 5:31 PM']), r);

  // A8
  r = await p.js(`(()=>{window.ran=0;const n=Suite.empty({title:'No boards <b>yet</b>',text:'Draw the first one.',button:{text:'New board',primary:true,run:()=>{ran++}}});$('.shell').append(n);n.querySelector('button').click();const c=getComputedStyle(n);return [n.children.length,n.querySelector('b').textContent,n.querySelector('p').textContent,n.querySelectorAll('b').length,ran,c.textAlign,n.querySelector('button').className]})()`);
  ok('new', 'A8: title, text and a button, as text', same(r, [3, 'No boards <b>yet</b>', 'Draw the first one.', 1, 1, 'center', 'btn primary']), r); r = await p.js(`Suite.empty({title:'Nothing found'}).children.length`); ok('new', 'A8: only what is given', r === 1, r);
  await p.clean('times');

  // A11, A12
  const sheet = async (init) => { const q = await open(kit, '<input type="search" id="q">', { init }); await q.js('Suite.keys(),1'); await q.still(); const v = await q.js(`$$('.keyrow').filter(x=>/Search/.test(x.firstElementChild.textContent)).map(x=>[...x.lastElementChild.children].map(y=>(y.tagName==='KBD'?'':'~')+y.textContent).join(' '))`), row = await q.js(`(()=>{const k=$$('.keyrow').find(x=>/Search/.test(x.textContent));if(!k)return 'none';const c=[...k.lastElementChild.children].map(box);return c.every((b,i)=>!i||b[0]>=c[i-1][2])&&c[c.length-1][2]<=box(k)[2]+1})()`); await q.close(); return [v, row]; };
  r = await sheet(`{cards:[],search:'#q',searchKeys:'Ctrl K',keys:[['Games',[['Enter','Open it']]]]}`); ok('new', 'A11: the keys list names the search once, with all its keys', same(r, [['Ctrl K ~or / ~or Ctrl F'], true]), r);
  r = await sheet(`{cards:[],search:'#q',slash:false,searchKeys:['Ctrl K','Ctrl F'],keys:[['Games',[['Enter','Open it']]]]}`); ok('new', 'A11: each key once', same(r[0], ['Ctrl K ~or Ctrl F']), r);
  r = [await sheet(`{cards:[],search:'#q',keys:[['Games',[['Ctrl K','Search; typing does the same']]]]}`), await sheet(`{cards:[],search:'#q',slash:false,keys:[]}`)]; ok('same', 'A11: without it the list is as before', same(r.map((x) => x[0]), [['Ctrl K', '/'], ['Ctrl F']]), r);
  p = await open(kit, ''); r = await p.js(`(()=>{const a=Suite.icon('repeat');$('.shell').append(a);const q=a.getBBox();return [a.childNodes.length,q.width>15&&q.height>15&&q.x>=0&&q.y>=0&&q.x+q.width<=24&&q.y+q.height<=24]})()`); ok('new', 'A12: the icon "repeat"', r[0] > 1 && r[1] === true, r); await p.clean('keys and icon');
}

// ---------------------------------------------------------------- look: rows of Settings, room to aim, tabs wider than their room, the same pictures
async function look() {
  const LINK = '.setrow.linkrow{flex-direction:column;align-items:stretch;gap:12px} .setrow.linkrow .hint{max-width:none} .linkctl{display:flex;flex-wrap:wrap;align-items:center;gap:10px;min-width:0} .linkrow .ctl{flex:0 1 auto}', hint = 'One line that says what this setting does and when it counts, a little longer than most of them are';
  const rows = `(()=>{const S=Suite,g=S.el('div','card'),many=()=>{const d=S.el('div','four');for(const t of ['Allow this project','Only for this session','Show what it does','Remove it again'])d.append(S.btn(t,''));return [...d.children]},R=(id,...a)=>{const r=S.row(...a);r.id=id;g.append(r);return r};
    R('sw','Keep a copy',S.toggle(true,()=>{},'Keep a copy'),${JSON.stringify(hint)});R('one','Where it is kept',S.btn('Open the folder',''),${JSON.stringify(hint)});R('theme','Theme',S.seg([[1,'Dark'],[2,'Light']],1,()=>{},'Theme'),'');
    const m=R('many','Your helper',S.btn('x',''),${JSON.stringify(hint)});m.querySelector('.ctl').replaceChildren(...many());const l=R('link','Your helper',S.el('div','linkctl'),'');l.classList.add('linkrow');l.querySelector('.linkctl').append(...many());
    const r=S.el('input');r.type='range';R('rng','Size',r,'');$('.shell').prepend(g)})(),1`;
  const show = async (from, w) => { const p = await open(from, '', { css: LINK, page: { w, h: 1200 } }); await p.js(rows); await p.js('tick()'); return p; };
  for (const w of [420, 900, 1400]) {
    const p = await show(kit, w), q = before && await show(before, w);
    let r = await p.js(`(()=>{const r=$('#many'),a=box(r),t=box(r.firstElementChild),c=$$('.ctl>*',r).map(box),k=box(r.querySelector('.ctl'));return {out:c.some(x=>x[2]>a[2]+.5||x[0]<a[0]-.5),text:t[2]-t[0],beside:k[1]<t[3]-1,left:Math.round(k[0]-t[0]),page:document.documentElement.scrollWidth<=innerWidth&&$('.scroller').scrollWidth<=$('.scroller').clientWidth}})()`);
    ok(w === 1400 ? 'same' : 'new', `A4: ${w} px: four buttons stay in the row, the text keeps its room`, !r.out && r.text >= 219 && r.page && (r.beside || r.left === 0), r);
    r = await p.js(`(()=>{const a=$('#theme'),t=box(a.firstElementChild),c=box(a.querySelector('.ctl'));return c[1]<t[3]&&c[3]>t[1]&&Math.abs(box(a)[2]-c[2])<12})()`); ok('same', `A4: ${w} px: a short name stays beside its choices`, r === true, r);
    if (q) { const at = (id) => `[box($('#${id}')),...$$('#${id} *').map(box)].map(b=>b.map((v,i)=>Math.round((v-box($('#${id}'))[i%2])*100)/100))`; for (const id of ['sw', 'one', 'theme', 'rng', 'link']) { const a = await p.js(at(id)), c = await q.js(at(id)); ok('same', `A4: ${w} px: ${{ sw: 'one switch', one: 'one button', theme: 'a short name', rng: 'a slider', link: "an app's own row in a column" }[id]} as before`, same(a, c), [a, c]); } await q.close(); }
    await p.close();
  }

  // A9
  const SHEET = `<button class="btn" id="b1">Button</button> <button class="btn primary">Blue</button> <label class="pill">Sort <select id="ps"><option>Name</option><option>Date</option></select></label> <label class="search" style="width:220px"><svg data-ic="search" class="ic"></svg><input type="search" id="q" value="words"></label>
    <p><input type="search" id="q2" value="alone"> <input id="tx" value="text"></p><div id="grow"></div><p><button class="aim24" id="small" style="border:0;padding:0;height:12px;font-size:10px;line-height:12px">small</button></p>`;
  const fill = `(()=>{const S=Suite,g=$('#grow');window.tg=0;const t=S.toggle(false,()=>{tg++},'Keep'),u=S.toggle(true,()=>{},'Other');t.id='t1';u.id='t2';const r=S.el('input');r.type='range';r.id='rg';r.min=0;r.max=100;r.value=50;const s=S.seg([[1,'Dark'],[2,'Light']],1,()=>{},'Theme');s.id='sg';g.append(S.row('A',t,''),S.row('B',u,''),S.row('C',r,''),S.row('D',s,''));S.pick($('#tabs'),$('#tabs button.on'))})(),1`;
  let p = await open(kit, SHEET, { page: { h: 900 } }), r; await p.js(fill); await p.js('tick()');
  r = await p.js(`Object.fromEntries([['switch','#t1'],['slider','#rg'],['choice','#sg button'],['list in a pill','#ps'],['button','#b1'],['gear','#gear'],['tab','#tabs button'],['search','#q2'],['text','#tx']].map(([n,s])=>[n,hit($(s))]))`);
  const low = Object.entries(r).filter(([, h]) => !(h[1] >= 23.5)); ok('new', 'A9: every control of the kit is 24 px high to aim at', !r.error && !low.length, r.error ? r : low);
  r = await p.js(`$$('.lights button').map(hit)`); ok('new', 'A9: the three dots: 24 high, the outer ones 24 wide', r.length === 3 && r.every((h) => h[1] >= 23.5 && h[0] >= 19.5) && r[0][0] >= 23.5 && r[2][0] >= 23.5, r);
  r = await p.js(`$$('.lights button').map(n=>{const r=n.getBoundingClientRect();return [[1,6],[11,6],[6,1],[6,11]].every(([x,y])=>{const e=document.elementFromPoint(r.left+x,r.top+y);return e===n||n.contains(e)})})`); ok('same', 'A9: no dot takes a part of the next one', same(r, [true, true, true]), r);
  r = await p.js(`hit($('#small'))`); ok('new', 'A9: .aim24 gives it to a small button of an app', r[1] >= 23.5, r);
  const edge = async (sel, dy, dx = 0) => { const [x, y, h, w] = await p.eval(`(()=>{const r=$('${sel}').getBoundingClientRect();return [r.left,r.top+r.height/2,r.height,r.width]})()`); await p.press(x + (dx || w / 2), y + dy); };
  await edge('#t1', 11); r = await p.js('tg'); ok('new', 'A9: a press just under the switch switches it', r === 1, r);
  await edge('#rg', 11, 20); r = await p.js(`+$('#rg').value`); ok('new', 'A9: a press just under the slider moves it', r < 40 && r >= 0, r);
  const cross = async (sel) => p.js(`(()=>{const n=$('${sel}'),r=n.getBoundingClientRect(),p=parseFloat(getComputedStyle(n).paddingRight);return [r.right-p-7,r.top+r.height/2]})()`);
  for (const sel of ['#q', '#q2']) { const [x, y] = await cross(sel); await p.move(x, y); await p.press(x - 2, y + 10); r = await p.js(`$('${sel}').value`); ok('new', `A9: the cross of a search field ${sel === '#q' ? 'in a bar' : 'alone'}: its edge empties it`, r === '', r); }
  await p.clean('room to aim');

  // the same pictures with the kit before: rows, controls, bar, a menu, a question, a message
  if (before) for (const theme of ['dark', 'light']) {
    const shots = {}; for (const [n, from] of [['now', kit], ['was', before]]) {
      const out = shots[n] = {}, snap = async (what, act) => { // a page of its own each: what was drawn before leaves no trace in it
        const q = await open(from, SHEET, { html: `class="${theme}"`, page: { theme, h: 900 } }); await q.js(fill); await q.js('tick()'); await q.move(700, 850); await act(q); await q.still(); await q.js('tick()');
        out[what] = (await q.s('Page.captureScreenshot', { format: 'png' })).data; await q.close(); };
      await snap('controls and rows', async () => {}); await snap('the three dots, lit', async (q) => q.move(...await q.mid(`$('.lights button')`)));
      await snap('a search field under the mouse', async (q) => q.move(...await q.mid(`$('#q2')`)));
      await snap('a menu', (q) => q.js(`Suite.menu($('#b1'),[{head:'Folders'},{text:'One',on:true,count:3},{text:'Two',title:'t'},'-',{text:'Off',disabled:true},{text:'Delete',danger:true,icon:'x'}]),1`));
      await snap('a question', (q) => q.js(`Suite.confirm({title:'Save it?',text:'It takes a moment.',ok:'Save'}),1`)); await snap('a message', (q) => q.js(`Suite.toast('Saved',{kind:'ok',ms:20000}),1`));
    }
    const q = await open(kit, ''), far = (a, c) => q.eval(`(async()=>{const px=async(d)=>{const i=await createImageBitmap(new Blob([Uint8Array.from(atob(d),c=>c.charCodeAt(0))],{type:'image/png'})),c=new OffscreenCanvas(i.width,i.height).getContext('2d');c.drawImage(i,0,0);return [i.width,i.height,c.getImageData(0,0,i.width,i.height).data]};
      const [w,h,a]=await px('${a}'),[w2,h2,b]=await px('${c}');if(w!==w2||h!==h2)return {size:[w,h,w2,h2]};let n=0,most=0,l=w,t=h,r=-1,u=-1;for(let k=0;k<a.length;k+=4){const d=Math.max(...[0,1,2].map(j=>Math.abs(a[k+j]-b[k+j])));if(!d)continue;const x=k/4%w,y=k/4/w|0;n++;most=Math.max(most,d);l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);u=Math.max(u,y)}return {n,most,area:[l,t,r,u]}})()`);
    for (const n of Object.keys(shots.now)) { const d = await far(shots.now[n], shots.was[n]), field = n.startsWith('a search field'); if (d.n !== 0 && process.env.KEEP_SHOTS) for (const k of ['now', 'was']) fs.writeFileSync(path.join(process.env.KEEP_SHOTS, `${theme}-${n.replace(/\W+/g, '-')}-${k}.png`), Buffer.from(shots[k][n], 'base64'));
      ok('same', `${theme}: ${n}: the same picture${field ? " (the cross's 14 px: its edge at most 3 of 255 off)" : ''}`, d.n === 0 || (field && d.most <= 3 && d.area[2] - d.area[0] < 14 && d.area[3] - d.area[1] < 14), d); }
    await q.close();
  }

  // A10
  const names = `['Overview','Calendar','Drafts','Library','Results','People','Messages','Archive','Everything else']`, tabs = `(()=>{const t=$('#tabs');t.replaceChildren(...${names}.map((n,i)=>{const b=Suite.el('button',i===8?'on':'',n);return b}));t.style.maxWidth='300px';Suite.pick(t,$('button.on',t))})(),1`;
  p = await open(kit, ''); await p.js(tabs); await p.still(); await sleep(150);
  const arrows = `(()=>{const t=$('#tabs'),v=box(t);return $$(':scope>.tabgo',t).map(n=>{const i=box(n.firstElementChild);return getComputedStyle(n).opacity+(i[0]>=v[0]&&i[2]<=v[2]?'':'out')}).join()})()`, chosen = `(()=>{const t=$('#tabs'),b=$('button.on',t),v=box(t),r=box(b);return [r[0]>=v[0]+40||t.scrollLeft===0,r[2]<=v[2]-40||t.scrollLeft>=t.scrollWidth-t.clientWidth-1]})()`;
  await p.js(`$('#tabs').scrollLeft=0,1`); await sleep(300); r = await p.js(arrows); ok('new', 'A10: at the left end an arrow at the right', r === '0,1', r);
  await p.js(`$('#tabs').scrollLeft=120,1`); await sleep(300); r = await p.js(arrows); ok('new', 'A10: in between one at each side', r === '1,1', r); await p.js(`$('#tabs').scrollLeft=9999,1`); await sleep(300); r = await p.js(arrows); ok('new', 'A10: at the right end one at the left', r === '1,0', r);
  r = await p.js(`(()=>{const t=$('#tabs'),v=t.getBoundingClientRect();const e=document.elementFromPoint(v.left+12,v.top+v.height/2);return !!e.closest('#tabs button')||e===t})()`); ok('same', 'A10: a press on it reaches the tab below', r === true, r);
  for (const k of [0, 4, 8]) { await p.js(`(()=>{const t=$('#tabs');t.style.maxWidth='900px';const b=$$('button',t)[${k}];Suite.pick(t,b);t.scrollLeft=${k === 0 ? 9999 : 0}})(),1`); await sleep(200); await p.js(`$('#tabs').scrollLeft=${k === 0 ? 9999 : 0},$('#tabs').style.maxWidth='260px',1`); await sleep(200); await p.js(`$('#tabs').scrollLeft=${k === 0 ? 9999 : 0},1`); await p.js(`$('#tabs').style.maxWidth='230px',1`); await sleep(200); r = await p.js(chosen); ok('new', `A10: after another size tab ${k + 1} is in sight`, same(r, [true, true]), r); }
  r = await p.js(`(()=>{const t=$('#tabs');t.style.maxWidth='';t.replaceChildren(...['One','Two'].map((n,i)=>Suite.el('button',i?'':'on',n)));Suite.fit(t);return [t.classList.contains('ovf'),$$('.tabgo',t).length,t.scrollWidth<=t.clientWidth]})()`); ok('same', 'A10: a row that fits has neither', same(r, [false, 0, true]), r);
  await p.clean('tabs');
  // nothing of a text stands under or beside an arrow: the picture of the edge is the same with the words in it and without
  for (const theme of ['dark', 'light']) {
    const q = await open(kit, '', { html: theme === 'light' ? 'class="light"' : 'class="dark"', page: { theme } });
    const shot = async (clip) => (await q.s('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } })).data;
    const differ = async (clip, sel) => { const a = await shot(clip); await q.js(`(()=>{const s=document.createElement('style');s.id='nowords';s.textContent='${sel}{color:transparent!important;-webkit-text-stroke-color:transparent!important}';document.head.append(s)})(),1`); await sleep(300); const c = await shot(clip); await q.js(`$('#nowords').remove(),1`); await sleep(300);
      return q.eval(`(async()=>{const px=async(d)=>{const i=await createImageBitmap(new Blob([Uint8Array.from(atob(d),c=>c.charCodeAt(0))],{type:'image/png'})),c=new OffscreenCanvas(i.width,i.height).getContext('2d');c.drawImage(i,0,0);return c.getImageData(0,0,i.width,i.height).data};const a=await px('${a}'),b=await px('${c}');let most=0;for(let k=0;k<a.length;k++)most=Math.max(most,Math.abs(a[k]-b[k]));return most})()`); };
    await q.js(tabs); await q.js(`$('#tabs .lens').style.visibility='hidden',$('#tabs').scrollLeft=120,1`); await q.move(5, 700); await q.still(); await sleep(400);
    const [l, t, rr, bo] = await q.js(`box($('#tabs'))`), tall = { y: t, height: bo - t }, wide = { x: l, width: rr - l };
    ok('same', `A10: ${theme}: the check sees words where they are`, await differ({ ...wide, ...tall }, '.tabs button') > 60);
    for (const [side, x] of [['left', l], ['right', rr - 22]]) { r = await differ({ x, width: 22, ...tall }, '.tabs button'); ok('new', `A10: ${theme}: no letters at the arrow on the ${side}`, r <= 2 && await q.js(`$('#tabs').querySelectorAll('.tabgo').length`) === 2, r); }
    r = await q.js(`(()=>{const t=box($('#tabs'));return $$('.tabgo .ic').map((n,i)=>{const c=box(n);return [c[2]-c[0],c[3]-c[1],i?t[2]-c[2]:c[0]-t[0]].map(Math.round)})})()`); ok('new', `A10: ${theme}: each arrow fills its circle in the fade`, same(r, [[20, 20, 2], [20, 20, 2]]), r);
    for (const find of ['', `,{filter:'Find'}`]) {
      await q.js(`Suite.menu($('#gear'),Array.from({length:60},(_,i)=>({text:'A long name of a row that reaches over the middle '+i,value:i}))${find}),1`); await q.still(); await q.js(`$('.menu').scrollTop=200,1`); await sleep(400);
      const [ml, mt, mr, mb] = await q.js(`box($('.menu'))`), fh = find ? await q.js(`$('.menu .find').offsetHeight`) : 0;
      for (const [side, y, height] of [['top', mt, find ? 5 : 23], ...(find ? [['field', mt + 5 + fh, 21]] : []), ['bottom', mb - 23, 23]]) { r = await differ({ x: ml, y, width: mr - ml, height }, '.menu .item'); ok('new', `menus: ${theme}: ${find ? 'with a search field, ' : ''}no row shows through at the ${side}`, r <= 2, r); }
      for (let i = 0; i < 50; i++) await q.key('ArrowDown'); for (let i = 0; i < 35; i++) await q.key('ArrowUp'); await sleep(300);
      r = await q.eval(`(async()=>{const i=await createImageBitmap(new Blob([Uint8Array.from(atob('${await shot({ x: ml + 2, y: mt, width: 2, height: mb - mt })}'),c=>c.charCodeAt(0))],{type:'image/png'})),c=new OffscreenCanvas(i.width,i.height).getContext('2d');c.drawImage(i,0,0);const at=(y)=>[...c.getImageData(0,Math.round(y),1,1).data],m=at(i.height/2);return [${find ? 5 + fh : 3}+10,i.height-13].map(y=>Math.max(...at(y).map((v,k)=>Math.abs(v-m[k]))))})()`); ok('new', `menus: ${theme}: ${find ? 'with a search field, ' : ''}the strips at the edges have the menu's own colour`, Math.max(...r) <= 1, r);
      if (find) { r = await q.js(`box($('.menu').querySelector('.menu-edge.up .ic,.more.up .ic'))[1]-box($('.menu .find'))[3]`); ok('new', `menus: ${theme}: the upper arrow stands clear of the search field`, r >= 2.5, r); }
      r = await q.js(`(()=>{const m=box($('.menu')),a=box($('.menu .item.act')),up=box($('.menu').querySelector('.menu-edge.up .ic,.more.up .ic'));return [a[1]>=up[3],m[3]-a[3]>=-1,$('.menu').scrollTop>6]})()`); ok('new', `menus: ${theme}: ${find ? 'with a search field, ' : ''}the keyboard's row stands clear of the upper arrow`, same(r, [true, true, true]), r);
      await q.key('Escape'); await q.still();
    }
    await q.clean(`${theme}: edges`);
  }
  p = await open(kit, ''); await p.js(tabs); await p.js(`$('#tabs').style.maxWidth='70px',1`); await sleep(250);
  r = await p.js(`[$$('#tabs>.tabgo').length,$('#tabs').classList.contains('ovf'),getComputedStyle($('#tabs')).maskImage.split('gradient').length-1]`); ok('same', 'A10: too narrow for arrows: the fade alone', same(r, [0, true, 1]), r);
  // the mouse resting on the last row in sight does not make the list run
  await p.js(`Suite.menu($('#gear'),Array.from({length:60},(_,i)=>({text:'Row '+i,value:i}))),1`); await p.still();
  const rest = await p.js(`(()=>{const m=box($('.menu'));return [m[0]+20,m[3]-12]})()`); await p.move(...rest); await sleep(100); await p.move(rest[0] + 1, rest[1]); await sleep(600); r = await p.js(`$('.menu').scrollTop`); ok('same', 'menus: the list does not run under a resting mouse', r < 40, r);
  await p.key('Escape'); await p.still(); await p.clean('narrow tabs');
  p = await open(kit, '', { page: { w: 400 } }); await p.js(`Suite.toast('A long message that needs more than one line because this window is a narrow one and it says a lot',{ms:9000}),1`); await p.still();
  r = await p.js(`(()=>{const b=box($('.toast'));return [b[0]>=16,b[2]<=innerWidth-16]})()`); ok('new', 'messages: a margin at both sides in a narrow window', same(r, [true, true]), r); await p.clean('a narrow message');

  // forced colours: the new parts are there to be seen
  p = await open(kit, ''); await p.s('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] }); await p.js(tabs); await p.js(`window.d=Suite.dialog({title:'Long',body:Array.from({length:80},(_,i)=>Suite.el('p','','Line '+i)),foot:[Suite.btn('Save','primary')]}),1`); await p.still(); await sleep(60);
  r = await p.js(`(()=>{const c=getComputedStyle($('.dlgfoot'),'::before'),a=$('.tabgo .ic');return [parseFloat(c.borderTopWidth)>0,c.borderTopColor!=='rgba(0, 0, 0, 0)',getComputedStyle(a).stroke!==getComputedStyle(a).backgroundColor]})()`); ok('new', 'forced colours: the line and the arrows can be seen', same(r, [true, true, true]), r); await p.clean('forced colours');
}

const t0 = performance.now();
try { for (const [n, f] of Object.entries({ menus, panels, look })) if (!want.length || want.includes(n)) { const t = performance.now(); try { await f(); } catch (e) { ok('same', `${n}: runs to its end`, false, e.message); } console.log(`-- ${n}: ${Math.round((performance.now() - t) / 1000)} s`); } } finally { await b.close(); fs.rmSync(dir, { recursive: true, force: true }); }
const bad = count.new[1] + count.same[1];
console.log(`${path.basename(kit)}: new ${count.new[0]} ok, ${count.new[1]} failed; same ${count.same[0]} ok, ${count.same[1]} failed; ${Math.round((performance.now() - t0) / 1000)} s`); if (bad) process.exitCode = 1;
