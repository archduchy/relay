// Compares an app that uses the kit with Keystone's real page, element by element: boxes and computed styles, both themes.
//   node compare.mjs <dark.html> <light.html>        the app's page as files, with a stand-in for its Python side
// Hidden (headless Chrome, throwaway profile; Keystone's page comes from keystone_server.py on temporary copies).
// Prints every difference; the ones in WHY are explained and do not count. Exit code 1 when others are left.
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url';
import { browser, sleep } from './cdp.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));

// name: [in Keystone, in the kit, what to look at besides the usual]
const EL = {
  'top block': ['#chromebar', '.chrome', 'height'], 'title bar': ['.tbar', '.tbar', 'height'], 'logo': ['.wlogo .oaw', '.wlogo svg:last-child', 'height y'], 'line under it': ['.wtitle .wdoc,.wtitle .wsub,.wtitle small', '.wsub'],
  'full screen': ['.fsbtn', '.fsbtn', 'width height y right'], 'full screen icon': ['.fsbtn svg', '.fsbtn svg', 'width height'],
  'window buttons': ['.lights', '.lights', 'width height y right'], 'yellow': ['.lights .m', '.lights .m', 'width height y right'], 'green': ['.lights .z', '.lights .z', 'right'], 'red': ['.lights .c', '.lights .c', 'right'], 'glyph': ['.lights .c svg', '.lights .c svg', 'width height'],
  'bar': ['.top', '.top', 'height'], 'gear': ['#gear,.tright .iconbtn', '#gear', 'width height'], 'gear icon': ['#gear svg,.tright .iconbtn svg', '#gear svg', 'width height'],
  'page title': ['.shell h1', '.shell h1', 'height'], 'title row': ['.titlerow', '.titlerow'], 'refresh': ['.titlerow .iconbtn', '.titlerow .iconbtn', 'width height'], 'refresh icon': ['.titlerow .iconbtn svg', '.titlerow .iconbtn svg', 'width height'],
  'button': ['#kc .b1', '#kc .b1', 'width height'], 'primary': ['#kc .b2', '#kc .b2', 'width height'], 'danger': ['#kc .b3', '#kc .b3', 'width height'], 'button off': ['#kc .b4', '#kc .b4', 'height'],
  'field': ['#kc .f1', '#kc .f1', 'height'], 'number field': ['#kc .f2', '#kc .f2', 'height'], 'text area': ['#kc textarea', '#kc textarea'], 'select': ['#kc select', '#kc select', 'height'],
  'segments': ['#kc .g1', '#kc .g1', 'height'], 'segment on': ['#kc .g1 .on', '#kc .g1 .on', 'height'], 'segment off': ['#kc .g1 button:last-child', '#kc .g1 button:last-child', 'height'],
  'switch': ['#kc .w1', '#kc .w1', 'width height'], 'switch on': ['#kc .w2', '#kc .w2', 'width height'], 'checkbox': ['#kc .c1', '#kc .c1', 'width height'], 'checkbox on': ['#kc .c2', '#kc .c2', 'width height'],
  'card': ['#kc', '#kc'], 'card title': ['#kc h3', '#kc h3', 'height'], 'row': ['#kc .r1', '#kc .r1'], 'badge': ['#kc .s1', '#kc .s1', 'height'], 'key cap': ['#kc kbd', '#kc kbd', 'height'],
  'table head': ['#kc th', '#kc th'], 'table cell': ['#kc td', '#kc td'],
  'menu': ['#ddmenu', '.menu', 'width y mid'], 'menu item': ['#ddmenu .ddi:not(.sel)', '.menu .item:not(.sel)', 'height'], 'menu item chosen': ['#ddmenu .ddi.sel', '.menu .item.sel', 'height'],
  'dialog': ['.oampanel', '.dialog', 'width y mid'], 'dialog title': ['.oampanel h3', '.dialog h3', 'height'], 'dialog close': ['.oampanel .chead button', '.dialog .chead button', 'height'],
  'question': ['.oaq', '.ask'], 'question buttons': ['.oabtns', '.dialog .btns'], 'question yes': ['.oabtns .oaprimary', '.dialog .btns .danger', 'height'],
  'toast': ['.oatoast', '.toast', 'height right'], 'toast bad': ['.oatoast.error', '.toast[data-k=error]', 'height right'],
};
const LOOKS = ['fontSize', 'fontWeight', 'fontFamily', 'lineHeight', 'letterSpacing', 'color', 'backgroundColor', 'backgroundImage', 'boxShadow', 'borderRadius', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'gap', 'backdropFilter', 'borderLeftWidth', 'borderLeftColor', 'opacity', 'stroke', 'strokeWidth', 'zIndex'];
const WHY = JSON.parse(fs.readFileSync(path.join(HERE, 'explained.json'), 'utf8')); // {"element.property": "why"}

const table = '<table class="sheet"><tr><th>One</th></tr><tr><td>Two</td></tr></table>', opts = '<option>Alpha</option><option selected>Beta</option><option>Gamma ray</option>';
const kbox = `<div class="chead"><h3>Card</h3></div><button class="pbtn b1">Button</button><button class="pbtn pri b2">Button</button><button class="pbtn danger b3">Button</button><button class="pbtn b4" disabled>Button</button><input class="oafield f1" type="text" value="a"><input class="oafield f2" type="number" value="1"><textarea>a</textarea><select>${opts}</select><span class="seg2 g1"><button class="on">One</button><button>Two</button></span><button class="gsw2 w1"></button><button class="gsw2 on w2"></button><input type="checkbox" class="c1"><input type="checkbox" class="c2" checked><div class="lrow r1">Row</div><span class="st s1">Badge</span><kbd>Ctrl K</kbd>${table}`;
const sbox = `<div class="chead"><h3>Card</h3></div><button class="btn b1">Button</button><button class="btn primary b2">Button</button><button class="btn danger b3">Button</button><button class="btn b4" disabled>Button</button><input class="f1" type="text" value="a"><input class="f2" type="number" value="1"><textarea>a</textarea><select>${opts}</select><span class="seg g1"><button class="on">One</button><button>Two</button></span><button class="switch w1" aria-checked="false"></button><button class="switch w2" aria-checked="true"></button><input type="checkbox" class="c1"><input type="checkbox" class="c2" checked><div class="row r1">Row</div><span class="badge s1">Badge</span><kbd>Ctrl K</kbd>${table}`;
const put = (html) => `(()=>{const c=document.createElement('div');c.className='card';c.id='kc';c.style.cssText='display:block';c.innerHTML=${JSON.stringify(html)};document.querySelector('.shell').append(c);return 1})()`;
const read = (names, k) => `(()=>{const want=${JSON.stringify(Object.fromEntries(names.map((n) => [n, [EL[n][k], EL[n][2] || '']])))},out={};
 for(const [n,[s,geo]] of Object.entries(want)){const e=[...document.querySelectorAll(s)].filter(x=>x.getClientRects().length).pop();if(!e){out[n]=null;continue}
 const c=getComputedStyle(e),r=e.getBoundingClientRect(),o={};for(const p of ${JSON.stringify(LOOKS)})o[p]=c[p];
 const g={width:r.width,height:r.height,y:r.top,right:innerWidth-r.right,mid:(r.left+r.right)/2-innerWidth/2};for(const p of geo.split(' '))if(p)o[p]=Math.round(g[p]*10)/10;
 if(!e.textContent.trim()&&!e.matches('input,textarea'))for(const p of ['fontSize','fontWeight','fontFamily','lineHeight','letterSpacing','color'])delete o[p];if(!parseFloat(c.borderLeftWidth))delete o.borderLeftColor;if(e.tagName!=='svg')delete o.stroke,delete o.strokeWidth;out[n]=o}return out})()`;

const groups = { still: Object.keys(EL).filter((n) => !/^(menu|dialog|question|toast)/.test(n)), menu: ['menu', 'menu item', 'menu item chosen'], dialog: ['dialog', 'dialog title', 'dialog close'], ask: ['question', 'question buttons', 'question yes'], toast: ['toast'], bad: ['toast bad'] };
async function look(b, url, theme, k) {
  const p = await b.page(url, { theme, w: 1280, h: 860, wait: k ? 1200 : 5000 }), got = {};
  await p.eval(put(k ? sbox : kbox)); await sleep(300);
  Object.assign(got, await p.eval(read(groups.still, k)));
  await p.eval(`document.querySelector('#kc select').scrollIntoView({block:'center'}),1`); await sleep(500); // a scroll shuts an open menu
  const down = `document.querySelector('#kc select').dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true})),1`;
  await p.eval(down); await sleep(900); const sel = await p.eval(`(()=>{const r=document.querySelector('#kc select').getBoundingClientRect();return [r.bottom,(r.left+r.right)/2-innerWidth/2]})()`);
  const menu = await p.eval(read(groups.menu, k)); if (menu.menu) { menu.menu.y = Math.round((menu.menu.y - sel[0]) * 10) / 10; menu.menu.mid = Math.round(menu.menu.mid - sel[1]); } Object.assign(got, menu);
  await p.key('Escape', 'Escape', 27); await sleep(500);
  await p.eval(k ? `Suite.dialog({title:'Title',body:Suite.el('p','','Text')}),1` : `OA.modal('<p>Text</p>',{title:'Title'}),1`); await sleep(900); Object.assign(got, await p.eval(read(groups.dialog, k)));
  await p.key('Escape', 'Escape', 27); await sleep(600);
  await p.eval(k ? `Suite.confirm({text:'Sure?',ok:'Yes',danger:true}),1` : `OA.confirm('Sure?',{ok:'Yes',danger:true}),1`); await sleep(900); Object.assign(got, await p.eval(read(groups.ask, k)));
  await p.key('Escape', 'Escape', 27); await sleep(600);
  await p.eval(k ? `Suite.toast('Said'),1` : `OA.toast('Said','info'),1`); await sleep(900); Object.assign(got, await p.eval(read(groups.toast, k)));
  await p.eval(k ? `Suite.toast('Failed',{kind:'error'}),1` : `OA.toast('Failed','error'),1`); await sleep(900); Object.assign(got, await p.eval(read(groups.bad, k)));
  await p.close(); return got;
}
const files = process.argv.slice(2).map((f) => path.resolve(f)); if (files.length !== 2) { console.error('node compare.mjs <dark.html> <light.html>'); process.exit(2); }
const srv = spawn('python', ['-B', path.join(HERE, 'keystone_server.py')], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
const [port, tmp] = await new Promise((res, rej) => { let s = ''; srv.stdout.on('data', (d) => { s += d; const m = /PORT (\d+) TMP (.+)/.exec(s); if (m) res([m[1], m[2].trim()]); }); srv.on('exit', () => rej(new Error('no Keystone page'))); });
const b = await browser(); let left = 0, seen = 0; const used = new Map();
const norm = (v) => String(v).replace(/\s+/g, ' ').replace(/rgba\(0, 0, 0, 0\)/g, 'none');
try {
  for (const [i, theme] of ['dark', 'light'].entries()) {
    const A = await look(b, `http://127.0.0.1:${port}/${theme}`, theme, 0), B = await look(b, pathToFileURL(files[i]).href, theme, 1);
    for (const n of Object.keys(EL)) {
      if (!A[n] || !B[n]) { const why = WHY[n]; if (why) used.set(n, why); else { left++; console.log(`${theme}  ${n}: not found in ${!A[n] ? 'Keystone' : 'the app'}`); } continue; }
      for (const p of Object.keys(A[n])) { if (!(p in B[n])) continue; seen++; // words on one side only (the gear's typed sign)
        const x = norm(A[n][p]), y = norm(B[n][p]); if (x === y || (typeof A[n][p] === 'number' && Math.abs(A[n][p] - B[n][p]) <= 0.6)) continue;
        const why = WHY[`${n}.${p}`]; if (why) { used.set(`${n}.${p}`, why); continue; }
        left++; console.log(`${theme}  ${n}.${p}: Keystone ${x.slice(0, 150)} | app ${y.slice(0, 150)}`); } }
  }
} finally { await b.close(); srv.kill(); await sleep(500); if (/kit-keystone-/.test(tmp)) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); }
for (const [k, why] of used) console.log(`explained  ${k}: ${why}`);
console.log(`${seen} values compared, ${left} unexplained`); process.exit(left ? 1 : 0);
