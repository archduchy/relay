// The pages in a real (headless) Chrome against a throwaway hub: what the unit tests cannot see.
//   node test/ui/checks.mjs            all checks on this project
//   node test/ui/checks.mjs R3,P1      only these
//   HUB_CODE="<...>/backups/versions/<id>/files" node test/ui/checks.mjs     the same checks on an older version
// Not part of `npm test` (it needs Chrome and takes minutes). Ids are the ones in docs/audit-2026-12-21.md; RP and X/S ones: docs/audit-swarm/ review-pages.md, hunt-2.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { startHub, startBrowser, openPage, closePage, sleep, CODE } from './lib.mjs';

// page side: slow down, fail or watch requests; pretend the window is hidden
const NET = `;(()=>{const N=window.__net={rules:[],log:[],held:[],free(){for(const f of N.held.splice(0))f()}};const real=window.fetch.bind(window);
window.fetch=async(u,o={})=>{const url=String(u),m=o.method||'GET';const e={m,url,h:o.headers||{},a:performance.now(),b:0};N.log.push(e);
const r=N.rules.find(x=>x.m===m&&url.includes(x.has)&&(x.times===undefined||x.times-->0));
if(r&&r.before)await new Promise(f=>setTimeout(f,r.before));if(r&&r.hold)await new Promise(f=>N.held.push(f));if(r&&r.hang)return new Promise((_,j)=>o.signal.addEventListener('abort',()=>j(o.signal.reason)));if(r&&r.down){e.b=performance.now();throw new TypeError('down')}
if(r&&r.status){e.b=performance.now();return new Response(JSON.stringify(r.body||{}),{status:r.status,headers:{'Content-Type':'application/json'}})}
const q=await real(u,o);if(r&&r.late){e.got=1;await new Promise(f=>N.held.push(f))}if(r&&r.after){e.got=1;await new Promise(f=>setTimeout(f,r.after))}e.b=performance.now();return q};
window.__hid=false;Object.defineProperty(Document.prototype,'hidden',{configurable:true,get(){return window.__hid}});
window.__hide=(v)=>{window.__hid=v;document.dispatchEvent(new Event('visibilitychange'))};
window.__toasts='';new MutationObserver((l)=>{for(const m of l)for(const n of m.addedNodes)if(n.nodeType===1&&n.classList.contains('toast'))window.__toasts+=n.textContent+'\\n'}).observe(document,{childList:true,subtree:true});
window.__sets=[];const set=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){window.__sets.push(k);return set.call(this,k,v)};
window.__shift=0;try{new PerformanceObserver(l=>{for(const x of l.getEntries())if(!x.hadRecentInput)window.__shift+=x.value}).observe({type:'layout-shift',buffered:true})}catch(e){console.error('layout-shift observer: '+e)}
})();`;
const rule = (p, r) => p.eval(`void window.__net.rules.push(${JSON.stringify(r)})`);
const noRules = (p) => p.eval('void (window.__net.rules.length=0)');
const row = (i) => `[...document.querySelectorAll('.session')].find(n=>n.dataset.key===${JSON.stringify('00000000-0000-4000-8000-' + String(i).padStart(12, '0'))}).querySelector('.row-main')`;
const click = (p, expr) => p.eval(`void (${expr}).click()`);
const V = (v) => `(document.querySelector('main[data-view="${v}"]')||document.querySelector('main.shell'))`;
const byText = (scope, re) => `[...${scope}.querySelectorAll('button')].find(b=>${re}.test(b.textContent)&&b.getClientRects().length)`;
const msgsIn = 'document.querySelectorAll("#msgs .msg").length>0';
const visible = (sel) => `(()=>{const n=document.querySelector('${sel}');return !!n&&n.getClientRects().length>0&&getComputedStyle(n).visibility==='visible'})()`;

const SHOTS = process.env.HUB_SHOTS || ''; // a folder: the checks that can, leave a picture there
const C = {};
const def = (id, what, fn, opt = {}) => { C[id] = { what, fn, opt }; };

def('R1', 'palette and confirm box work again after being closed from outside', async ({ open }) => {
  const p = await open('/devices.html');
  await p.key('K', { modifiers: 10 }); await p.waitFor('!!document.querySelector("dialog.palette[open]")');
  await p.eval('document.querySelector("dialog.palette").close()'); await sleep(500);
  await p.key('K', { modifiers: 10 }); await sleep(500);
  const pal = await p.eval('!!document.querySelector("dialog.palette[open]")');
  // and at once: the closed one is still in the page then
  const soon = await p.eval(`(async()=>{const q=(s)=>document.querySelectorAll('dialog.palette'+s).length,k={key:'K',ctrlKey:true,shiftKey:true,bubbles:true,cancelable:true},out=[];for(let i=0;i<3;i++){document.querySelector('dialog.palette[open]')?.close();await new Promise((r)=>setTimeout(r,0));document.body.dispatchEvent(new KeyboardEvent('keydown',k));out.push(q('[open]')+'/'+q(''))}return out.join()})()`);
  await p.key('Escape'); await sleep(500);
  await click(p, 'document.querySelector("#revoke-others")'); await p.waitFor('!!document.querySelector("dialog.confirm[open]")');
  await p.eval('document.querySelector("dialog.confirm[open]").close()'); await sleep(500);
  const left = await p.eval('document.querySelectorAll("dialog.confirm").length');
  return [pal && soon === '1/1,1/1,1/1' && left === 0, { palette: pal, soon, confirmLeft: left }];
});
def('R2', 'with Settings open, Ctrl+K goes to the search the owner sees', async ({ open }) => {
  const p = await open('/');
  await click(p, 'document.querySelector("#gear")'); await p.waitFor('document.body.classList.contains("set-view")');
  await p.key('k', { modifiers: 2 }); await sleep(900);
  const r = await p.eval('({set:document.body.classList.contains("set-view"),at:document.activeElement.id})');
  return [!r.set && r.at === 'search', r];
});
def('R3', 'a reply that lands late leaves the next session\'s half-written text alone', async ({ open }) => {
  const p = await open('/');
  await click(p, row(1)); await p.waitFor(msgsIn);
  await rule(p, { m: 'POST', has: '/', after: 1500 });
  await p.eval('document.querySelector("#reply-text").focus()'); await p.type('first reply');
  await p.eval('document.querySelector("#reply-form").requestSubmit()'); await sleep(200);
  await click(p, row(3)); await sleep(300);
  await p.eval('document.querySelector("#reply-text").focus()'); await p.type('half of an answer'); await sleep(2500);
  const v = await p.eval('document.querySelector("#reply-text").value');
  return [v === 'half of an answer', v];
});
def('R4', 'an answered prompt card does not come back from a list asked for before', async ({ open, hub }) => {
  hub.ask();
  const p = await open('/');
  await p.waitFor('document.querySelectorAll("#prompts-board .pr-card").length>1');
  await p.eval('void (window.__net.log.length=0)');
  await rule(p, { m: 'GET', has: '/api/prompts', after: 2500, times: 1 });
  await p.waitFor('window.__net.log.some(x=>x.url.includes("/api/prompts")&&x.got)', 40000);
  const n = await p.eval('document.querySelectorAll("#prompts-board .pr-card").length');
  await click(p, byText('document.querySelector("#prompts-board .pr-card")', '/Answer at the PC/'));
  await p.waitFor(`document.querySelectorAll("#prompts-board .pr-card").length===${n - 1}`);
  let back = false;
  for (let i = 0; i < 40; i++) { if (await p.eval('document.querySelectorAll("#prompts-board .pr-card").length') >= n) back = true; await sleep(80); }
  return [!back, { cards: n, back }];
});
def('R5', 'a refused role change shows the true role and says why in words', async ({ open, hub }) => {
  for (const d of hub.hub.devices.list()) if (d.id !== hub.control.id && d.role === 'control') hub.hub.devices.setRole(d.id, 'view');
  const p = await open('/devices.html');
  const sel = 'document.querySelector(".dev[data-current=true] select")';
  await p.eval(`(()=>{const s=${sel};s.value='view';s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await p.waitFor('!!(document.querySelector("#toasts")||{}).textContent', 15000); await sleep(300);
  const r = await p.eval(`({role:${sel}.value,toast:(document.querySelector('#toasts')||{}).textContent||''})`);
  return [r.role === 'control' && !!r.toast && !/last_control/.test(r.toast), r];
});
def('R6', 'changing this device\'s own role changes its controls at once', async ({ open }) => {
  const p = await open('/devices.html');
  await p.eval('(()=>{const s=document.querySelector(".dev[data-current=true] select");s.value="view";s.dispatchEvent(new Event("change",{bubbles:true}))})()'); await sleep(1500);
  const r = await p.eval('({viewOnly:document.body.classList.contains("view-only"),lockOff:document.querySelector("#lock").disabled})');
  return [r.viewOnly && r.lockOff, r];
});
def('R7', 'a name being typed survives a re-read of the list', async ({ open }) => {
  const p = await open('/devices.html');
  await click(p, byText('document.querySelector(".dev")', '/^Rename/')); await sleep(300);
  await p.eval('(()=>{const i=document.querySelector(".rename input");i.focus();i.select()})()'); await p.type('My new na');
  await click(p, `${V('devices')}.querySelector('.iconbtn')`); await sleep(1500);
  const v = await p.eval('(document.querySelector(".rename input")||{}).value');
  return [v === 'My new na', v];
});
def('R8', 'the title count follows while the window is minimised', async ({ open, hub }) => {
  const p = await open('/', { settings: { reduceMotion: true, titleCount: true, refresh: 3 } });
  const was = await p.eval('document.title');
  await p.eval('window.__hide(true)');
  hub.state.list = hub.state.list.map((s) => ({ ...s, flag: 'idle' }));
  const ok = await p.waitFor(`document.title!==${JSON.stringify(was)}`, 40000);
  return [ok && /^\(\d/.test(was), { was, now: await p.eval('document.title') }];
});
def('R9', 'the board is up to date at once when the window comes back', async ({ open, hub }) => {
  const p = await open('/', { settings: { reduceMotion: true, refresh: 30 } });
  await sleep(500); await p.eval('window.__hide(true)'); await sleep(1500);
  hub.state.list = hub.state.list.map((s, i) => (i ? s : { ...s, title: 'Fresh title' }));
  await p.eval('window.__hide(false)');
  const ok = await p.waitFor('document.querySelector("#accounts").textContent.includes("Fresh title")', 3000);
  return [ok, ok];
});
def('R10', 'sessions and usage are asked together, usage only every 30 s', async ({ open }) => {
  const p = await open('/', { init: ';window.__net.rules.push({m:"GET",has:"/api/sessions",after:800,times:1})' });
  await sleep(9000);
  const r = await p.eval('(()=>{const L=window.__net.log,s=L.find(x=>x.url.endsWith("/api/sessions")),u=L.filter(x=>x.url.endsWith("/api/usage"));return {together:u[0].a<s.b,usage:u.filter(x=>x.a-u[0].a<29000).length,sessions:L.filter(x=>x.url.endsWith("/api/sessions")).length}})()');
  return [r.together && r.usage <= 2, r]; // two: the board's and the Usage tab's own, loaded ahead; counted in the page's first 29 s
});
def('R11', 'the board copy is not written on every poll', async ({ open }) => {
  const p = await open('/', { settings: { reduceMotion: true, refresh: 3 } });
  await p.eval('void (window.__sets.length=0)'); await sleep(8000);
  const n = await p.eval('window.__sets.filter(k=>k==="hub-board").length');
  return [n === 0, n];
});
def('R12', '"Can\'t reach the hub" under the reply box goes away when the hub is back', async ({ open }) => {
  const p = await open('/');
  await click(p, row(1)); await p.waitFor(msgsIn);
  await rule(p, { m: 'GET', has: '/messages', down: true });
  await p.eval('document.querySelector("#panel-close").click()'); await sleep(700); await click(p, row(3));
  const shown = await p.waitFor('/reach the hub/.test(document.querySelector("#panel").textContent)', 9000);
  await noRules(p);
  const gone = await p.waitFor('document.querySelector("#reply-status").textContent===""&&!/reach the hub/.test(document.querySelector("#panel").textContent)', 12000);
  return [shown && gone, { shown, gone }];
});
def('R13', 'the panel says it is reading while the messages load', async ({ open }) => {
  const p = await open('/');
  await rule(p, { m: 'GET', has: '/messages', after: 1500 });
  await click(p, row(1)); await sleep(400);
  const t = await p.eval('document.querySelector("#msgs").textContent');
  return [t.length > 0, t];
});
def('R14', 'a short loss of the hub keeps the log and is not shown as a broken chain', async ({ open }) => {
  const p = await open('/audit.html');
  await rule(p, { m: 'GET', has: '/api/audit', down: true });
  await click(p, `${V('audit')}.querySelector('.iconbtn')`); await sleep(800);
  const r = await p.eval('({state:document.querySelector("#chain").dataset.state,rows:document.querySelectorAll("#rows tr").length})');
  return [r.rows > 0 && r.state !== 'broken', r];
});
def('R15', 'refusals are said in words', async ({ open }) => {
  const p = await open('/');
  const r = await p.eval('import("/js/api.js").then(m=>["last_control","outbox_full","bad_cwd","too_long","name_too_long","unknown_session"].map(c=>m.friendly(new m.ApiError(400,c,{}))).filter(t=>/[a-z]_[a-z]|\\(too_long\\)/.test(t)))');
  return [r.length === 0, r];
});
def('R16', 'the palette lists sessions and filters from the other tabs too', async ({ open }) => {
  const p = await open('/usage.html'); await sleep(5000);
  await p.key('K', { modifiers: 10 }); await sleep(600);
  const n = await p.eval('[...document.querySelectorAll(".pal-i")].filter(x=>/^Open: /.test(x.textContent)).length');
  return [n > 0, n];
});
def('R18', 'the send button stays off while its request runs', async ({ open }) => {
  const p = await open('/', { settings: { reduceMotion: true, refresh: 3 } });
  await click(p, row(1)); await p.waitFor(msgsIn);
  await rule(p, { m: 'POST', has: '/', after: 6000 });
  await p.eval('document.querySelector("#reply-text").focus()'); await p.type('hello');
  await p.eval('document.querySelector("#reply-form").requestSubmit()'); await sleep(200);
  let on = 0; for (const end = Date.now() + 3800; Date.now() < end;) { if (!(await p.eval('document.querySelector("#reply-form button").disabled'))) on++; await sleep(100); }
  return [on === 0, { timesOn: on }];
});
def('R19', 'the lock countdown is announced once, not every second', async ({ open }) => {
  const p = await open('/login.html', { cookie: false, init: ';window.__net.rules.push({m:"GET",has:"/api/auth/state",status:200,body:{authenticated:false,lockedForSec:50}})' });
  await sleep(2500);
  const r = await p.eval('(()=>{const m=document.querySelector("#msg");return {text:m.textContent,live:m.getAttribute("aria-live")}})()');
  return [/Try again in \d+ s/.test(r.text) && r.live === 'off', r];
});
def('R20', 'a menu\'s row is announced on the focused control; the toast stack is there from the start', async ({ open }) => {
  const p = await open('/');
  const stack = await p.eval('!!document.querySelector("#toasts")');
  await click(p, 'document.querySelector("#new-btn")'); await sleep(500);
  await p.eval('document.querySelector("#new-model").focus()'); await p.key('ArrowDown'); await sleep(300);
  const at = await p.eval('document.activeElement.getAttribute("aria-activedescendant")');
  return [stack && !!at, { stack, at }];
});
def('R21', 'fields with a menu are comboboxes', async ({ open }) => {
  const p = await open('/');
  const r = await p.eval('["search","new-cwd"].map(i=>document.getElementById(i).getAttribute("role"))');
  return [r.every((x) => x === 'combobox'), r];
});
def('R22', '"Answer 1"; Alt+U is in the list of keys', async ({ open, hub }) => {
  hub.state.list = hub.state.list.map((s, i) => ({ ...s, flag: i === 1 ? 'needs_you' : 'idle' })); // (session 1 has a reply on its way: the queue leaves it out)
  const p = await open('/');
  const c = await p.eval('document.querySelector("#queue-btn").innerText.replace(/\\s+/g," ").trim()');
  await click(p, 'document.querySelector("#gear")'); await sleep(600);
  const k = await p.eval('/Alt\\s*\\+?\\s*U/.test(document.querySelector(".set-keys").textContent)');
  return [c === 'Answer 1' && k, { c, k }];
});
def('R23', 'a poll that brings nothing new changes nothing in the panel head, the filter row or the page', async ({ open }) => {
  const p = await open('/', { settings: { reduceMotion: true, refresh: 3 } });
  await click(p, row(1)); await p.waitFor(msgsIn); await sleep(500);
  await p.eval('window.__m={};for(const [k,n] of [["sub",document.querySelector("#panel-sub")],["subrow",document.querySelector("#subrow")],["body",document.body]]){window.__m[k]=0;new MutationObserver(l=>{window.__m[k]+=l.length}).observe(n,{childList:k==="sub",characterData:k==="sub",attributes:true})}');
  await sleep(8000);
  const m = await p.eval('window.__m');
  return [m.sub === 0 && m.subrow === 0 && m.body === 0, m];
});

// ---------- layout, colour and keyboard defects
def('S2', 'the board says when the list of running sessions is old', async ({ open, hub }) => {
  const p = await open('/', { settings: { reduceMotion: true, refresh: 3 } });
  hub.state.trouble = { since: Date.now() - 180000 };
  const said = await p.waitFor('/[34] min old/.test(document.querySelector("#conn").textContent)', 40000);
  hub.state.trouble = null;
  const gone = await p.waitFor('document.querySelector("#conn").textContent===""', 40000);
  return [said && gone, { said, gone }];
});
for (const [ts, w] of [[140, 1280], [140, 900], [100, 1280]]) def('P1@' + w + '/' + ts, 'the board fills the room beside the open panel, nothing under it', async ({ open }) => {
  const p = await open('/', { width: w, settings: { reduceMotion: true, textSize: ts } });
  await click(p, row(1)); await sleep(900);
  const r = await p.eval('(()=>{const a=document.querySelector("section.panel").getBoundingClientRect().left;const m=document.querySelector("main.shell").getBoundingClientRect().right;const c=Math.max(...[...document.querySelectorAll("#accounts .card, #accounts .card *")].filter(n=>n.getClientRects().length&&!n.closest(".sr")).map(n=>n.getBoundingClientRect().right));return {gap:Math.round(a-m),over:Math.round(c-a)}})()');
  return [r.gap >= -1 && r.gap < 40 && r.over <= 0, r];
});
def('P2', 'a blue button wears the same focus ring as everything else, but outside it with a gap, where it can be seen; no ring after the mouse', async ({ open }) => {
  const p = await open('/');
  const at = (sel) => p.eval(`(()=>{const n=document.querySelector(${JSON.stringify(sel)});n.focus();const c=getComputedStyle(n);return {ring:c.outlineColor,style:c.outlineStyle,w:parseFloat(c.outlineWidth),off:parseFloat(c.outlineOffset)}})()`);
  await p.key('Tab'); const blue = await at('#queue-btn'), other = await at('#gear');
  // nothing cuts the ring off: 5 px round every blue button that shows lies inside each box round it that clips
  const cut = await p.eval(`[...document.querySelectorAll('.btn.primary')].filter(n=>n.getClientRects().length).flatMap(n=>{const r=n.getBoundingClientRect(),out=[];for(let x=n.parentElement;x&&x!==document.body;x=x.parentElement){if(getComputedStyle(x).overflow==='visible')continue;const q=x.getBoundingClientRect();if(r.left-4<q.left||r.top-4<q.top||r.right+4>q.right||r.bottom+4>q.bottom)out.push((n.id||n.textContent)+' in '+(x.id||x.className))}return out})`);
  await mouse9(p, '#search'); const mouse = await at('#queue-btn');
  return [blue.style === 'solid' && blue.ring === 'color(srgb 0.294118 0.462745 1 / 0.8)' && blue.w === 2 && blue.off >= 2 && other.style === 'solid' && other.off === -2 && !cut.length && (mouse.style === 'none' || !mouse.w), { blue, other, cut, mouse }];
});
def('P4', 'the Devices page does not jump while it loads', async ({ open }) => {
  const p = await open('/devices.html', { init: ';window.__net.rules.push({m:"GET",has:"/api/devices",after:500})' });
  const s = await p.eval('window.__shift');
  return [s < 0.05, +s.toFixed(3)];
});
def('P5', 'no id is used twice once all four tabs are loaded', async ({ open }) => {
  const p = await open('/'); await sleep(4000);
  const r = await p.eval('(()=>{const m={};for(const e of document.querySelectorAll("[id]"))m[e.id]=(m[e.id]||0)+1;return {views:document.querySelectorAll("main").length,dup:Object.keys(m).filter(k=>m[k]>1)}})()');
  return [r.views === 4 && r.dup.length === 0, r];
});
def('P6', 'small controls can be hit 24 px high', async ({ open }) => {
  const p = await open('/');
  await click(p, row(1)); await p.waitFor(msgsIn); await askOpen(p); await sleep(500);
  const high = (l) => p.eval(`(()=>{const out={};for(const s of ${JSON.stringify(l)}){const n=[...document.querySelectorAll(s)].find(x=>{const r=x.getBoundingClientRect();return r.width&&r.top>90&&r.bottom<innerHeight-10&&x.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))});if(!n){out[s]=0;continue}const r=n.getBoundingClientRect(),x=r.left+r.width/2;let a=r.top+r.height/2,b=a;while(n.contains(document.elementFromPoint(x,a-1)))a--;while(n.contains(document.elementFromPoint(x,b+1)))b++;out[s]=Math.round(b-a+1)}return out})()`), r = await high(['#away-sw', '.msg .copy', '.xmin']);
  await p.eval('[...document.querySelectorAll(".upoint")].find(n=>n.getClientRects().length).scrollIntoView({block:"center"})'); await sleep(300); Object.assign(r, await high(['.upoint']));
  return [Object.values(r).every((v) => v >= 24), r];
});
def('P9', 'on a narrow window Settings is not hidden behind the open panel', async ({ open }) => {
  const p = await open('/', { width: 800 });
  await click(p, row(1)); await sleep(700);
  await click(p, 'document.querySelector("#gear")'); await sleep(700);
  const over = await p.eval('(()=>{const r=document.querySelector("#set-title").getBoundingClientRect();return !document.querySelector("#setpanel").contains(document.elementFromPoint(r.left+5,r.top+5))})()');
  await click(p, 'document.querySelector("#gear")'); await sleep(700);
  const back = await p.eval(visible('#panel'));
  return [!over && back, { over, back }];
});
for (const [w, ts] of [[360, 100], [360, 140], [860, 140], [1280, 100]]) def('L5@' + w + '/' + ts, 'the security log fits its box', async ({ open }) => {
  const p = await open('/audit.html', { width: w, settings: { reduceMotion: true, textSize: ts } });
  const r = await p.eval('(()=>{const b=document.querySelector(".table-wrap"),d=document.scrollingElement;return {box:b.clientWidth,need:b.scrollWidth,page:d.scrollWidth-d.clientWidth}})()');
  return [r.need <= r.box + 1 && r.page <= 1, r];
});
for (const [u, n] of [['/', 'Board'], ['/usage.html', 'Usage']]) def('L6 ' + n, 'no sideways scroll at 360 px and 140 % text', async ({ open }) => {
  const p = await open(u, { width: 360, settings: { reduceMotion: true, textSize: 140 } });
  const by = await p.eval('document.scrollingElement.scrollWidth-document.scrollingElement.clientWidth');
  const det = await p.eval('[...document.querySelectorAll(".dtoggle")].filter(n=>n.getClientRects().length&&n.scrollWidth>n.clientWidth+1).length');
  return [by <= 1 && det === 0, { by, detailsCut: det }];
});
for (const w of [375, 768, 899, 1280]) def('L9@' + w, 'the panel\'s title and buttons are not under the top bar; the tabs leave the icon alone; a message\'s time lines up', async ({ open }) => {
  const p = await open('/', { width: w, settings: { reduceMotion: true } });
  const tabs = await p.eval('(()=>{const b=document.querySelector(".brand").getBoundingClientRect(),t=document.querySelector("#tabs").getBoundingClientRect();return +(t.left-b.right).toFixed(1)})()');
  await click(p, row(1)); await p.waitFor(msgsIn); await sleep(500);
  const r = await p.eval('(()=>{const under=["#panel-close","#panel-title","#panel-more"].filter(q=>{const e=document.querySelector(q),b=e.getBoundingClientRect(),h=document.elementFromPoint(b.left+Math.min(20,b.width/2),b.top+b.height/2);return !(h&&(h===e||e.contains(h)))});const mid=e=>{const b=e.getBoundingClientRect();return b.top+b.height/2};const off=[...document.querySelectorAll(".panel .msg-h")].map(h=>{const w=h.querySelector(".who"),t=h.querySelector("time"),e=h.querySelector(".msg-end"),W=(n)=>n.getBoundingClientRect().width;return {cut:W(w)+8+W(e.getClientRects().length?e:t)>W(h)+.5,off:+Math.abs(mid(w)-mid(t)).toFixed(1),gap:+(t.getBoundingClientRect().top-w.getBoundingClientRect().bottom).toFixed(1),left:Math.abs(t.getBoundingClientRect().left-w.getBoundingClientRect().left)}});return {under,off:off.filter(x=>!x.cut).slice(0,5).map(x=>x.off),below:off.filter(x=>x.cut)}})()'); // a name that leaves no room for the time (it wrapped before, and was left out here) has it on the next line
  return [tabs >= 0 && r.under.length === 0 && r.off.length > 0 && Math.max(...r.off) <= 1.5 && r.below.length > 0 && r.below.every((x) => x.gap >= 0 && x.gap <= 8 && x.left <= 1), { tabs, ...r }];
});
def('L7', 'in a low window the messages get more room than the reply form', async ({ open }) => {
  const p = await open('/', { height: 500 });
  await click(p, row(1)); await p.waitFor(msgsIn);
  const r = await p.eval('({body:document.querySelector(".panel-body").clientHeight,form:document.querySelector("#reply-form").offsetHeight})');
  return [r.body > r.form, r];
});
def('L8', 'with the chat open the last card can be scrolled clear of it', async ({ open }) => {
  const p = await open('/', { height: 800 });
  await chatBtn(p); await p.waitFor('document.querySelectorAll("#chat-log .msg").length>0'); await sleep(400);
  await p.eval('document.scrollingElement.scrollTop=1e6'); await sleep(300);
  const r = await p.eval('({last:Math.round([...document.querySelectorAll("#accounts > .account")].pop().getBoundingClientRect().bottom),bar:Math.round(document.querySelector("#explore").getBoundingClientRect().top)})');
  return [r.last <= r.bar, r];
});
def('L12', 'the log says that only the newest 200 entries are shown', async ({ open }) => {
  const p = await open('/audit.html');
  const r = await p.eval('({rows:document.querySelectorAll("#rows tr").length,note:[...document.querySelectorAll("main p")].some(n=>/newest 200/.test(n.textContent)&&n.getClientRects().length>0)})');
  return [r.rows === 200 && r.note, r];
});
def('U4', 'an open menu stays when another list scrolls by itself', async ({ open }) => {
  const p = await open('/');
  await chatBtn(p); await p.waitFor('document.querySelectorAll("#chat-log .msg").length>0');
  await p.eval('document.querySelector("#search").focus()'); await p.type('session'); await sleep(500);
  const was = await p.eval('!!document.querySelector("#ddmenu.on")');
  await p.eval('document.querySelector("#chat-log").dispatchEvent(new Event("scroll"))'); await sleep(200);
  const still = await p.eval('!!document.querySelector("#ddmenu.on")');
  return [was && still, { was, still }];
});
def('N1', 'text typed on while a reply is being sent stays', async ({ open }) => {
  const p = await open('/');
  await click(p, row(1)); await p.waitFor(msgsIn);
  await rule(p, { m: 'POST', has: '/', after: 1500 });
  await p.eval('document.querySelector("#reply-text").focus()'); await p.type('first');
  await p.eval('document.querySelector("#reply-form").requestSubmit()'); await sleep(200);
  await p.type(' and more'); await sleep(2500);
  const v = await p.eval('document.querySelector("#reply-text").value');
  return [v === 'first and more', v];
});
def('N7', 'on a narrow window a focused tab is fully in view', async ({ open }) => {
  const p = await open('/', { width: 360 });
  await p.eval('document.querySelector(".tabs a:last-of-type").focus()'); await sleep(900);
  const r = await p.eval('(()=>{let n=document.querySelector(".tabs a:last-of-type"),b=n.getBoundingClientRect(),q=n.parentElement;while(q&&getComputedStyle(q).overflowX==="visible")q=q.parentElement;const c=q.getBoundingClientRect();return {tab:Math.round(b.right),strip:Math.round(c.right)}})()');
  return [r.tab <= r.strip + 1, r];
});

// ---------- Usage is the first tab and where the app opens; docs/audit-swarm/review-pages.md, hunt-2.md
const typeReply = async (p, t) => { await p.eval('document.querySelector("#reply-text").focus()'); await p.type(t); };
const posts = (has) => `window.__net.log.filter(x=>x.m==='POST'&&x.url.includes('${has}')).length`;
def('TABS', 'the tabs are Usage, Board, Devices, Security log on every page, in the palette and after sign-in', async ({ open }) => {
  const want = 'Usage|Board|Devices|Security log', got = {};
  for (const u of ['/usage.html', '/', '/devices.html', '/audit.html']) {
    const p = await open(u);
    got[u] = await p.eval('[...document.querySelectorAll("#tabs a")].map(a=>a.textContent.trim()).join("|")+" @"+document.querySelector("#tabs a[aria-current=page]").textContent');
  }
  const p = await open('/audit.html');
  await p.key('K', { modifiers: 10 }); await sleep(500);
  const pal = await p.eval('[...document.querySelectorAll(".pal-i")].map(x=>x.textContent).filter(t=>/^Go to /.test(t)).map(t=>t.replace(/Alt.*/,"")).join("|")');
  const q = await open('/login.html', { ready: 'location.pathname==="/usage.html"' });
  const home = await q.waitFor('location.pathname==="/usage.html"', 8000);
  const lit = { '/usage.html': 'Usage', '/': 'Board', '/devices.html': 'Devices', '/audit.html': 'Security log' };
  return [Object.entries(lit).every(([u, t]) => got[u] === want + ' @' + t) && pal === 'Go to Usage|Go to Board|Go to Devices' && home, { got, pal, home }];
});
def('RP1', 'a minimised board marks its read as nobody\'s activity', async ({ open }) => {
  const p = await open('/', { settings: { reduceMotion: true, titleCount: true, refresh: 3 } });
  await p.eval('window.__hide(true)'); await p.eval('void (window.__net.log.length=0)');
  await p.waitFor('window.__net.log.some(x=>x.url.endsWith("/api/sessions")&&x.h["X-Hub-Background"])', 45000);
  const hid = await p.eval('window.__net.log.filter(x=>x.url.endsWith("/api/sessions")).map(x=>x.h["X-Hub-Background"]||"")');
  await p.eval('void (window.__net.log.length=0)'); await p.eval('window.__hide(false)'); await sleep(2500);
  const vis = await p.eval('window.__net.log.filter(x=>x.url.endsWith("/api/sessions")).map(x=>x.h["X-Hub-Background"]||"")');
  return [hid.length > 0 && hid.every((x) => x === '1') && vis.length > 0 && vis.every((x) => x === ''), { hid, vis }];
});
def('RP2', 'a second Ctrl+Enter while a reply is being sent sends nothing', async ({ open }) => {
  const p = await open('/');
  await click(p, row(1)); await p.waitFor(msgsIn);
  await rule(p, { m: 'POST', has: '/', after: 1500 });
  await typeReply(p, 'once');
  await p.eval('{const f=document.querySelector("#reply-form");f.requestSubmit();f.requestSubmit()}'); await sleep(2500);
  const n = await p.eval(posts('/reply'));
  return [n === 1, n];
});
def('RP3', 'text typed on during a send is there when the session is opened again', async ({ open }) => {
  const p = await open('/');
  await click(p, row(1)); await p.waitFor(msgsIn);
  await rule(p, { m: 'POST', has: '/', after: 1500 });
  await typeReply(p, 'first'); await p.eval('document.querySelector("#reply-form").requestSubmit()'); await sleep(200);
  await p.type(' and more'); await click(p, row(3)); await sleep(2800); await click(p, row(1)); await sleep(400);
  const v = await p.eval('document.querySelector("#reply-text").value');
  return [v === 'first and more', v];
});
def('RP4', 'a role change reaches the board, the prompt cards and Usage, both ways', async ({ open, hub }) => {
  hub.ask();
  const p = await open('/devices.html');
  await p.waitFor('document.querySelectorAll("main.shell").length===4&&!!document.querySelector("#prompts-board .pr-card .btn")&&document.querySelectorAll(".utile").length>0', 20000); await sleep(1500);
  const look = '({reply:document.querySelector("#ask-text").disabled,away:document.querySelector("#away-sw").disabled,btns:document.querySelectorAll("#prompts-board .pr-actions").length,usage:document.querySelector("#usage-all").hidden,log:document.querySelector("#audit-link").hidden})';
  const a = await p.eval(look);
  hub.hub.devices.setRole(hub.control.id, 'view');
  await click(p, 'document.querySelector("#dev-reload")'); await sleep(1500);
  const b = await p.eval(look);
  hub.hub.devices.setRole(hub.control.id, 'control');
  await click(p, 'document.querySelector("#dev-reload")'); await sleep(1500);
  const c = await p.eval(look);
  const on = (x) => !x.reply && !x.away && x.btns > 0 && !x.usage && !x.log;
  return [on(a) && b.reply && b.away && b.btns === 0 && b.usage && b.log && on(c), { a, b, c }];
});
def('RP5', 'session rows can be read in a light high-contrast theme', async ({ open }) => {
  const p = await open('/');
  await p.s('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }, { name: 'prefers-color-scheme', value: 'light' }] }); await sleep(400);
  const r = await p.eval(`(()=>{const lum=(c)=>{const v=c.match(/[\\d.]+/g).slice(0,3).map(x=>{x/=255;return x<=.03928?x/12.92:((x+.055)/1.055)**2.4});return .2126*v[0]+.7152*v[1]+.0722*v[2]};
    const card=lum(getComputedStyle(document.querySelector('#accounts .card')).backgroundColor);const out={on:matchMedia('(forced-colors:active)').matches};
    for(const s of ['.title','.l2','.act']){const l=lum(getComputedStyle(document.querySelector('.session .row-main '+s)).color);out[s]=+((Math.max(l,card)+.05)/(Math.min(l,card)+.05)).toFixed(1)}return out})()`);
  return [r.on && r['.title'] >= 4.5 && r['.l2'] >= 4.5 && r['.act'] >= 4.5, r];
});
const fakeUsage = (over) => { const w = (label, percentUsed, resetsAt = null) => ({ label, percentUsed, resetsAt }), now = Date.now(), iso = (d) => new Date(now + d).toISOString();
  return { generatedAt: now, accounts: ['main', 'account2', 'account3', 'account4', 'account5'].map((id, i) => ({ id, label: 'Acc ' + i, plan: null, source: 'app_file', stale: false, readAt: iso(-60000), ageSec: 60, windows: [w('5-hour', 10), w('Weekly · all models', 20)], extraUsage: null, estimates: {}, ...(i === 1 ? over(w, iso) : {}) })) }; };
const usageInit = (body) => ';window.__net.rules.push(' + JSON.stringify({ m: 'GET', has: '/api/usage', status: 200, body }) + ')';
def('X1', 'a limit that has reset is not "Full now"', async ({ open }) => {
  const p = await open('/usage.html', { init: usageInit(fakeUsage((w, iso) => ({ windows: [w('5-hour', 100, iso(-600000)), w('Weekly · all models', 20)], estimates: { '5-hour': { state: 'full', readAt: iso(-3600000) } } }))) });
  const r = await p.eval('({pill:document.querySelector("#soonest").hidden,tile:document.querySelectorAll(".utile")[1].textContent})');
  return [r.pill && /has reset/.test(r.tile), r];
});
def('X2', 'a 5-hour figure from days ago is shown as no figure, all tiles the same size', async ({ open }) => {
  const p = await open('/usage.html', { init: usageInit(fakeUsage((w, iso) => ({ readAt: iso(-3 * 86400000), ageSec: 259200, stale: true, windows: [w('5-hour', 42), w('Weekly · all models', 20)] }))) });
  const r = await p.eval('(()=>{const t=[...document.querySelectorAll(".utile")];return {tile:t[1].querySelector(".meters").textContent,sizes:[...new Set(t.map(n=>Math.round(n.offsetWidth)+"x"+Math.round(n.offsetHeight)))]}})()');
  return [!/42%/.test(r.tile) && /20%/.test(r.tile) && r.sizes.length === 1, r];
});
def('X3', '"Revert to this" works again after a wrong code and Cancel', async ({ open }) => {
  const p = await open('/usage.html');
  await click(p, 'document.querySelector("#gear")'); const btn = '[...document.querySelectorAll(".ver-list .btn")].pop()';
  await p.waitFor(`!!${btn}`, 20000);
  const ask = async () => { await click(p, btn); return p.waitFor('!!document.querySelector("dialog.confirm[open]")', 15000); };
  const one = await ask();
  await click(p, byText('document.querySelector("dialog.confirm[open]")', '/Continue/')); await p.waitFor('!!document.querySelector("dialog[open] .code-input")');
  await rule(p, { m: 'POST', has: '/revert', status: 401, body: { error: 'denied' } });
  await p.eval('document.querySelector("dialog[open] .code-input").focus()'); await p.type('0000000');
  await p.eval('document.querySelector("dialog[open] form").requestSubmit()');
  const said = await p.waitFor('/not accepted/.test((document.querySelector("dialog[open]")||{}).textContent||"")');
  await click(p, byText('document.querySelector("dialog[open]")', '/Cancel/')); await sleep(500);
  const off = await p.eval(btn + '.disabled'), two = await ask();
  return [one && said && !off && two, { one, said, off, two }];
});
def('X4', 'a page with an old token sends again with the new one', async ({ open }) => {
  const p = await open('/');
  await p.eval('import("/js/api.js").then(m=>m.setCsrf("stale"))');
  await p.eval('document.querySelector("#ask-text").value="hello"'); await p.eval('document.querySelector("#ask-form").requestSubmit()');
  const ok = await p.waitFor('/Sent to the operator/.test(document.querySelector("#toasts").textContent)', 8000);
  return [ok && (await p.eval(posts('/ask'))) === 2, ok];
});
def('X5', 'a hub that is away while a page starts does not mean signed out', async ({ open }) => {
  const p = await open('/', { init: ';window.__net.rules.push({m:"GET",has:"/api/auth/state",down:true,times:1},{m:"GET",has:"/api/auth/state",status:500,times:1})' });
  const ok = await p.waitFor('document.querySelectorAll(".session").length>0', 15000);
  return [ok && (await p.eval('location.pathname')) === '/', ok];
});

// ---------- messages, prompts, sign-in
const SET = (o = {}) => ({ settings: { reduceMotion: true, titleCount: true, refresh: 3, ...o } });
// every message shown so far (one stays for 3.4 s)
const toastSays = (p, re, ms = 6000) => p.waitFor(`${re}.test(window.__toasts)`, ms);
const loaded4 = (p) => p.waitFor('document.querySelectorAll("main.shell").length===4&&document.querySelectorAll(".session").length>0', 20000);
const goTab = (p, t) => click(p, `[...document.querySelectorAll("#tabs a")].find(a=>a.textContent.trim()===${JSON.stringify(t)})`);
// "Ask the operator" is a round button; a press opens the bar with the text box (and puts the focus there) and the chat
const askOpen = async (p) => { if (await p.eval('!document.querySelector("#explore").classList.contains("open")')) { await click(p, 'document.querySelector("#ask-btn")'); await sleep(500); } await p.eval('document.querySelector("#ask-text").focus()'); };
const chatBtn = async (p) => { await askOpen(p); await click(p, 'document.querySelector("#chat-toggle")'); };
const askSend = async (p, t) => { await p.eval(`document.querySelector("#ask-text").value=${JSON.stringify(t)}`); await p.eval('document.querySelector("#ask-form").requestSubmit()'); };
const swapPrompts = (p, change) => p.eval(`(async()=>{const d=await(await fetch('/api/prompts')).json();(${change})(d);window.__net.rules.push({m:'GET',has:'/api/prompts',status:200,body:d})})()`);
const QCARD = '[...document.querySelectorAll("#prompts-board .pr-card")].find(c=>c.querySelector("fieldset"))';
const typeOther = async (p, t) => { await p.eval(`void (${QCARD}).querySelector("input[id$=_other]").click()`); await p.eval(`(${QCARD}).querySelector("fieldset input[type=text]").focus()`); await p.type(t); };
const cardsIn = 'document.querySelectorAll("#prompts-board .pr-card").length>1';

def('RP6', 'a 401 leaves no kept copy of the board behind', async ({ open }) => {
  const p = await open('/', { ...SET(), init: ';window.__had=sessionStorage.getItem("hub-board")', meant: ['board: ApiError: unauthorized'] });
  await p.eval('window.__hide(true)'); await p.eval('window.__hide(false)');
  const kept = await p.eval('!!sessionStorage.getItem("hub-board")');
  await rule(p, { m: 'GET', has: '/api/sessions', status: 401, body: { error: 'unauthorized' } });
  // (signed in still, so the sign-in page goes on to Usage: what it found on arrival is what counts)
  await p.waitFor('location.pathname!=="/"', 10000);
  return [kept && (await p.eval('window.__had')) === null, { kept, had: await p.eval('window.__had') }];
});
def('RP7', 'the kept copy carries the time it was read, not the time it was written', async ({ open }) => {
  const p = await open('/', SET()); await loaded4(p);
  await goTab(p, 'Usage'); await sleep(4500);
  await p.eval('void window.dispatchEvent(new Event("pagehide"))');
  const age = await p.eval('Date.now()-JSON.parse(sessionStorage.getItem("hub-board")).t');
  return [age > 3500, age];
});
def('RP8', 'coming back while an away read runs shows the new board at once', async ({ open, hub }) => {
  const p = await open('/', SET({ refresh: 10 }));
  await p.eval('window.__hide(true)'); await p.eval('void (window.__net.log.length=0)');
  await rule(p, { m: 'GET', has: '/api/sessions', after: 2500, times: 1 });
  const ran = await p.waitFor('window.__net.log.some(x=>x.url.endsWith("/api/sessions")&&x.got)', 60000);
  hub.state.list[0].title = 'Renamed meanwhile'; await p.eval('window.__hide(false)');
  const ok = await p.waitFor('/Renamed meanwhile/.test(document.querySelector("#accounts").textContent)', 9000);
  return [ran && ok, { ran, ok }];
});
def('RP9', 'a view-only device is offered nothing of the security log in the palette', async ({ open }) => {
  const p = await open('/usage.html', { ...SET(), device: 'view' }); await loaded4(p); await sleep(1500);
  await p.key('K', { modifiers: 10 }); await sleep(500); await p.type('log'); await sleep(400);
  const r = await p.eval('({open:!!document.querySelector("dialog.palette[open]"),l:[...document.querySelectorAll(".pal-i")].map(x=>x.textContent)})');
  return [r.open && !r.l.some((t) => /the log|Security log/.test(t)), r];
});
def('RP10', 'the "newest 200" line goes with an emptied log', async ({ open }) => {
  const p = await open('/audit.html', SET());
  const was = await p.eval('!document.querySelector("#audit-more").hidden');
  await rule(p, { m: 'GET', has: '/api/audit', status: 403, body: { error: 'forbidden' } });
  await click(p, 'document.querySelector("#audit-reload")'); await p.waitFor('document.querySelectorAll("#rows tr").length===0');
  const now = await p.eval('document.querySelector("#audit-more").hidden');
  return [was && now, { was, now }];
});
def('RP11', 'on a narrow window the ask bar does not lie over Settings', async ({ open }) => {
  const p = await open('/', { ...SET(), width: 800 });
  const was = await p.eval(visible('footer.explore'));
  await click(p, 'document.querySelector("#gear")'); await sleep(900);
  const now = await p.eval(visible('footer.explore'));
  return [was && !now, { was, now }];
});
def('RP12', '"Details" on a Usage tile can be hit just above its text', async ({ open }) => {
  const p = await open('/usage.html', SET());
  const r = await p.eval('(()=>{const b=document.querySelector(".utile .dtoggle"),c=b.getBoundingClientRect();const at=(y)=>document.elementFromPoint(c.left+c.width/2,y)===b;return [at(c.top-1),at(c.bottom+1)]})()');
  return [r[0] && r[1], r];
});
def('X6', 'typing in a prompt card goes on when the card before it goes', async ({ open, hub }) => {
  hub.ask(); const p = await open('/', SET()); await p.waitFor(cardsIn);
  const at = await p.eval(`[...document.querySelectorAll("#prompts-board .pr-card")].indexOf(${QCARD})`);
  await typeOther(p, 'half ');
  await swapPrompts(p, 'd=>{d.prompts=d.prompts.filter(x=>x.kind==="question")}');
  await p.waitFor('document.querySelectorAll("#prompts-board .pr-card").length===1'); await p.type('more');
  const v = await p.eval(`(${QCARD}).querySelector("fieldset input[type=text]").value`);
  return [at === 1 && v === 'half more', { at, v }];
});
def('X7', 'a sent question shows at once in a chat that is already open', async ({ open }) => {
  const p = await open('/', SET({ refresh: 30 }));
  await chatBtn(p); await p.waitFor('document.querySelectorAll("#chat-log .msg").length>0');
  await askSend(p, 'is it there yet');
  const ok = await p.waitFor('/is it there yet/.test(document.querySelector("#chat-log").textContent)', 4000);
  return [ok, ok];
});
def('X8', 'a note with a hidden character is refused in words, and the buttons work again', async ({ open, hub }) => {
  hub.ask(); const p = await open('/', SET()); await p.waitFor(cardsIn);
  const C = '[...document.querySelectorAll("#prompts-board .pr-card")].find(c=>!c.querySelector("fieldset"))';
  // (no hook script listens here, so the hub itself would answer "gone")
  await rule(p, { m: 'POST', has: '/decision', status: 400, body: { error: 'bad_text' } });
  await click(p, byText(C, '/^Deny$/')); await p.eval(`(${C}).querySelector(".pr-note-row input").focus()`); await p.type('no \u200d thanks');
  await click(p, byText(C, '/Send deny/'));
  const said = await toastSays(p, '/hidden character/'), on = await p.eval(`!${byText(C, '/Send deny/')}.disabled`);
  return [said && on, { said, on }];
});
def('X9', 'the main account is not told to do what cannot work; a kept reading is "Saved" (X10); sentences join up (X27)', async ({ open }) => {
  const b = fakeUsage((w, iso) => ({ source: 'saved', windows: [w('5-hour', 100, iso(3600000)), w('Weekly · all models', 20)], estimates: { '5-hour': { state: 'full' }, 'Weekly · all models': { state: 'not_rising' } } }));
  Object.assign(b.accounts[0], { source: null, stale: true, readAt: null, ageSec: null, windows: [] });
  const p = await open('/usage.html', { ...SET(), init: usageInit(b) });
  const r = await p.eval('(()=>{const t=[...document.querySelectorAll(".utile")],words=(n)=>[n.textContent,...[...n.querySelectorAll("[title]")].map(x=>x.title)];return {main:words(t[0]).some(x=>/Right-click/.test(x)),rec:/keeps no record/.test(t[0].textContent),saved:/Saved/.test(t[1].textContent)&&!/Live/.test(t[1].textContent),bad:words(t[1]).filter(x=>/\\.\\.|, It /.test(x))}})()');
  return [!r.main && r.rec && r.saved && !r.bad.length, r];
});
def('X12', 'a filter that only a worker matches shows that worker, and the fold counts what it shows', async ({ open, hub }) => {
  const l = hub.state.list; l[5].flag = 'stuck'; l[10].parentId = l[0].id;
  const p = await open('/', SET({ rowsAll: true }));
  await click(p, 'document.querySelector(".chip[data-filter=stuck]")'); await sleep(600);
  const r = await p.eval(`(()=>{const w=${row(6)};return {seen:w.getClientRects().length>0,fold:w.closest('.children').previousElementSibling.textContent}})()`);
  await click(p, 'document.querySelector(".chip[data-filter=all]")'); await sleep(600);
  const shut = await p.eval(`(${row(1)}).closest('.session').querySelector('.fold-toggle').getAttribute('aria-expanded')`);
  return [r.seen && /1 of 2 workers \(1 stuck\)/.test(r.fold) && shut === 'false', { ...r, shut }];
});
def('X13', 'a new message leaves the ones before it, and a selection in them, alone', async ({ open, hub }) => {
  const m = (i) => ({ role: 'assistant', text: 'message ' + i, at: 1700000000000 + i * 1000 }), three = [m(1), m(2), m(3)];
  const p = await open('/', { ...SET(), init: ';window.__net.rules.push(' + JSON.stringify({ m: 'GET', has: '/messages', status: 200, body: { messages: three } }) + ')' });
  await click(p, row(1)); await p.waitFor('document.querySelectorAll("#msgs .msg").length===3');
  await p.eval('void getSelection().selectAllChildren(document.querySelectorAll("#msgs .msg-t")[1])');
  await noRules(p); await rule(p, { m: 'GET', has: '/messages', status: 200, body: { messages: [m(2), m(3), m(4)] } });
  const came = await p.waitFor('/message 4/.test(document.querySelector("#msgs").textContent)', 8000);
  const sel = await p.eval('getSelection().toString().trim()'), order = await p.eval('[...document.querySelectorAll("#msgs .msg-t")].map(x=>x.textContent).join()');
  await click(p, 'document.querySelector("#panel-close")'); await sleep(400);
  await chatBtn(p); await p.waitFor('document.querySelectorAll("#chat-log .msg").length>1');
  await p.eval('void getSelection().selectAllChildren(document.querySelector("#chat-log .msg-t"))'); const was = await p.eval('getSelection().toString().trim()');
  hub.hub.outbox.addChat('operator', 'one more line');
  const chat = await p.waitFor('/one more line/.test(document.querySelector("#chat-log").textContent)', 8000);
  const sel2 = await p.eval('getSelection().toString().trim()');
  return [came && sel === 'message 2' && order === 'message 2,message 3,message 4' && chat && !!was && sel2 === was, { came, sel, order, chat, sel2 }];
});
def('X14', 'a half-written reply can still be read and copied when its session ends', async ({ open, hub }) => {
  const p = await open('/', SET());
  await click(p, row(1)); await p.waitFor(msgsIn); await typeReply(p, 'half a reply');
  const t = await p.eval('document.querySelector("#panel-title").textContent');
  hub.state.list.shift();
  await p.waitFor('/Session ended/.test(document.querySelector("#panel-sub").textContent)', 20000);
  const r = await p.eval('(()=>{const n=document.querySelector("#reply-text");return {ro:n.readOnly,off:n.disabled,v:n.value,send:document.querySelector("#reply-form button[type=submit]").disabled,t:document.querySelector("#panel-title").textContent}})()');
  return [r.ro && !r.off && r.v === 'half a reply' && r.send && r.t === t, r];
});
def('X15', 'a clock that is behind, a used code and a stopping hub are said in words (X11, X32)', async ({ open }) => {
  const p = await open('/', SET());
  await click(p, 'document.querySelector("#away-sw")'); await p.waitFor('!!document.querySelector("#away-dialog[open]")');
  const said = {};
  for (const [k, status] of [['clock_behind', 409], ['denied', 401], ['stopping', 503]]) {
    await noRules(p); await rule(p, { m: 'POST', has: '/api/away', status, body: { error: k } });
    await p.eval('document.querySelector("#away-code").focus()'); await p.type('123 4567'); await p.eval('document.querySelector("#away-form").requestSubmit()'); await sleep(500);
    said[k] = await p.eval('document.querySelector("#away-status").textContent');
  }
  await p.key('Escape'); await sleep(500); await noRules(p);
  await rule(p, { m: 'POST', has: '/ask', status: 503, body: { error: 'stopped' } }); await askSend(p, 'x');
  said.stopped = await toastSays(p, '/was stopped before that was finished/');
  const q = await open('/login.html', { ...SET(), cookie: false });
  await rule(q, { m: 'POST', has: '/login', status: 409, body: { error: 'clock_behind' } });
  await q.eval('document.querySelector("#code").focus()'); await q.type('1234567'); await q.eval('document.querySelector("#login-form").requestSubmit()'); await sleep(700);
  said.login = await q.eval('document.querySelector("#msg").textContent');
  return [/clock is behind/.test(said.clock_behind) && /works once/.test(said.denied) && /shutting down/.test(said.stopping) && said.stopped && /clock is behind/.test(said.login), said];
});
def('X17', 'two folders with the same last name have their own headings', async ({ open, hub }) => {
  const l = hub.state.list; Object.assign(l[0], { cwd: 'D:\\a\\app', project: 'app' }); Object.assign(l[10], { cwd: 'D:\\b\\app', project: 'app' });
  const p = await open('/', SET());
  const h = await p.eval('[...document.querySelectorAll(".project .grp-h")].map(x=>x.textContent).filter(t=>/^app/.test(t)).sort()');
  return [h.join() === 'app · in a,app · in b', h];
});
def('X18', 'a prompt that goes while it is being answered is said, and so is Away going off', async ({ open, hub }) => {
  hub.ask(); const p = await open('/', SET()); await p.waitFor(cardsIn);
  await typeOther(p, 'half');
  await swapPrompts(p, 'd=>{d.prompts=[];d.away={on:false,until:null}}');
  const a = await toastSays(p, '/no longer waiting/'), b = await toastSays(p, '/Away mode is off/');
  return [a && b, { a, b }];
});
def('X19', 'a held request is not pushed out of the list by newer ones; a long text says it is cut (X24)', async ({ open, hub }) => {
  for (let i = 0; i < 5; i++) hub.hub.outbox.result(hub.hub.outbox.add({ type: 'new_session', text: 'later ' + i, cwd: 'D:\\x', model: null }).id, 'failed', 'no');
  const p = await open('/', SET());
  await chatBtn(p); await p.waitFor('document.querySelectorAll("#chat-outbox .out").length>0');
  const r = await p.eval('(()=>{const n=[...document.querySelectorAll("#chat-outbox .out")].find(x=>x.querySelector("[data-status=held].cur")),t=n&&n.querySelector(".out-text");return {held:!!n,cut:!!t&&/…$/.test(t.textContent)&&t.title.length>121}})()');
  return [r.held && r.cut, r];
});
def('X20', 'Versions: tab change during the code box, pasted code, double click, a save running, a pruned version (X21, X28-X31)', async ({ open }) => {
  const p = await open('/usage.html', SET()); await loaded4(p);
  const gear = () => click(p, 'document.querySelector("#gear")'), btn = '[...document.querySelectorAll(".ver-list .btn")].pop()';
  const box = '!!document.querySelector("dialog.confirm[open]")', cont = byText('document.querySelector("dialog.confirm[open]")', '/Continue/');
  await gear(); await p.waitFor(`!!${btn}&&${btn}.getClientRects().length>0`, 20000);
  await p.eval(`{const b=${btn};b.click();b.click()}`); await p.waitFor(box, 15000); await sleep(800);
  const boxes = await p.eval('document.querySelectorAll("dialog.confirm[open]").length'), words = await p.eval('document.querySelector("dialog.confirm[open]").textContent');
  await click(p, cont); await p.waitFor('!!document.querySelector("dialog[open] .code-input")');
  await p.eval('document.querySelector("dialog[open] .code-input").focus()'); await p.type('123 4567');
  const code = await p.eval('document.querySelector("dialog[open] .code-input").value');
  await goTab(p, 'Board'); await sleep(1500); await gear(); await sleep(1200);
  await click(p, btn); const again = await p.waitFor(box, 15000);
  await p.key('Escape'); await sleep(500);
  await rule(p, { m: 'POST', has: '/api/backups', before: 2500, status: 429, body: { error: 'cooldown' } });
  await click(p, byText('document', '/Back up now/')); await sleep(100); await click(p, btn);
  const busy = await toastSays(p, '/Another backup or revert is running/', 2000); await sleep(3000);
  await rule(p, { m: 'GET', has: '/plan', status: 404, body: { error: 'not_found' } }); await click(p, btn);
  const gone = await toastSays(p, '/That version is gone/');
  const r = { boxes, one: /\b1 file written/.test(words), many: /\b1 files/.test(words), code, again, busy, gone };
  return [boxes === 1 && r.one && !r.many && code === '1234567' && again && busy && gone, r];
});
def('X22', 'sign-in sends nothing without seven digits, and takes a pasted "123 4567" (X21)', async ({ open }) => {
  const p = await open('/login.html', { ...SET(), cookie: false });
  const off = await p.eval('document.querySelector("#submit").disabled');
  await p.eval('document.querySelector("#login-form").requestSubmit()'); await sleep(300);
  const n = await p.eval(posts('/login'));
  await p.eval('document.querySelector("#code").focus()'); await p.type('123 4567');
  const v = await p.eval('document.querySelector("#code").value');
  return [off && n === 0 && v === '1234567', { off, n, v }];
});
def('X23', '"Can\'t reach the hub" under the ask bar goes when the chat is closed; an empty question says so (X40)', async ({ open }) => {
  const p = await open('/', SET());
  await rule(p, { m: 'GET', has: '/api/operator/chat', down: true });
  await chatBtn(p); const shown = await p.waitFor('/reach the hub/.test(document.querySelector("#ask-status").textContent)');
  await chatBtn(p); await sleep(700);
  const left = await p.eval('document.querySelector("#ask-status").textContent');
  await askSend(p, ''); const q = await toastSays(p, '/Write a question first/');
  return [shown && !left && q, { shown, left, q }];
});
def('X26', 'a first usage read that fails does not promise "last figures"', async ({ open }) => {
  const p = await open('/usage.html', { ...SET(), init: ';window.__net.rules.push({m:"GET",has:"/api/usage",down:true})', meant: ['usage: ApiError: network'], ready: 'document.querySelector("#use-status").textContent!==""' });
  const t = await p.eval('document.querySelector("#use-status").textContent');
  return [/Trying again/.test(t) && !/last figures/.test(t), t];
});
def('X33', 'a refused rename keeps the field open with its text', async ({ open }) => {
  const p = await open('/devices.html', SET());
  await click(p, byText('document.querySelector(".dev")', '/^Rename$/')); await p.waitFor('!!document.querySelector("form.rename input")');
  await rule(p, { m: 'POST', has: '/api/devices/', status: 400, body: { error: 'name_too_long' } });
  await p.eval('document.querySelector("form.rename input").select()'); await p.type('Kitchen PC'); await p.eval('document.querySelector("form.rename").requestSubmit()'); await sleep(900);
  const v = await p.eval('(document.querySelector("form.rename input")||{}).value||null');
  return [v === 'Kitchen PC', v];
});
def('X34', 'a kept board of another shape does not stop the board; two sessions that are each other\'s parent neither (S-a)', async ({ open, hub }) => {
  const l = hub.state.list; l[0].parentId = l[10].id; l[10].parentId = l[0].id;
  const p = await open('/', { ...SET(), init: ';sessionStorage.setItem("hub-board",JSON.stringify({t:Date.now(),d:{accounts:5},u:null}))' });
  const r = await p.eval(`({n:document.querySelectorAll('.session').length,a:!!document.querySelector('.session[data-key$="000001"]')||!!document.querySelector('.session[data-key$="000011"]')})`);
  return [r.n > 0 && r.a, r];
});
def('X35', 'a card takes on its session\'s title; Enter sends an own answer (X39)', async ({ open, hub }) => {
  hub.ask(); const p = await open('/', SET()); await p.waitFor(cardsIn);
  await swapPrompts(p, 'd=>{for(const x of d.prompts)x.sessionTitle="Now it is known"}');
  const title = await p.waitFor(`(${QCARD}).querySelector(".pr-title").textContent==="Now it is known"`, 8000);
  await typeOther(p, 'mine'); await p.eval(`void (${QCARD}).querySelectorAll("fieldset")[1].querySelector("input").click()`);
  await rule(p, { m: 'POST', has: '/decision', status: 200, body: { ok: true } });
  await p.eval(`(${QCARD}).querySelector("fieldset input[type=text]").focus()`); await p.key('Enter');
  const sent = await toastSays(p, '/Answer sent/');
  return [title && sent, { title, sent }];
});
def('X36', 'prompts are asked for on the board only', async ({ open }) => {
  const p = await open('/usage.html', SET()); await loaded4(p); await sleep(1500);
  const asked = 'window.__net.log.filter(x=>x.url.includes("/api/prompts")).length';
  await p.eval('void (window.__net.log.length=0)'); await sleep(7000); const off = await p.eval(asked);
  await goTab(p, 'Board'); const on = await p.waitFor(asked + '>0', 4000);
  return [off === 0 && on, { off, on }];
});
def('X37', 'Usage and Devices are read again at once when the window comes back', async ({ open }) => {
  const r = {};
  for (const [u, a] of [['/usage.html', '/api/usage'], ['/devices.html', '/api/devices']]) {
    const p = await open(u, SET({ refresh: 30 })); await sleep(1500);
    await p.eval('window.__hide(true)'); await sleep(300); await p.eval('void (window.__net.log.length=0)'); await p.eval('window.__hide(false)');
    r[u] = await p.waitFor(`window.__net.log.some(x=>x.url.includes('${a}'))`, 2500);
  }
  return [r['/usage.html'] && r['/devices.html'], r];
});
const AUDIO = (state) => `;window.__osc=0;window.AudioContext=class{constructor(){this.state='${state}';this.currentTime=0}resume(){return new Promise(r=>{window.__wake=()=>{this.state='running';r()}})}createOscillator(){window.__osc++;return {frequency:{},connect(x){return x},start(){},stop(){}}}createGain(){return {gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}},connect(x){return x}}}};`;
def('X38', 'one need answered and another new in the same read still chimes; no chime is kept for the first click (S-c)', async ({ open, hub }) => {
  const swap = (a, b) => { hub.state.list[a].flag = 'idle'; hub.state.list[b].flag = 'needs_you'; };
  const p = await open('/', { ...SET({ chime: true }), init: AUDIO('running') }), q = await open('/', { ...SET({ chime: true }), init: AUDIO('suspended') });
  await sleep(3500); const before = await p.eval('window.__osc');
  swap(1, 3); const rang = await p.waitFor('window.__osc===3', 20000);
  await q.waitFor('!!window.__wake', 20000); await sleep(1500); await q.eval('void (window.__wake&&window.__wake())'); await sleep(300);
  const late = await q.eval('({asked:!!window.__wake,n:window.__osc})');
  return [before === 0 && rang && late.asked && late.n === 0, { before, rang, late }];
});
def('X41', 'the Escape that closes the panel is used up', async ({ open }) => {
  const p = await open('/', SET()); await click(p, row(1)); await p.waitFor(msgsIn);
  const used = await p.eval('!document.body.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))'); await sleep(600);
  const shut = await p.eval('document.querySelector("#panel").hidden');
  return [used && shut, { used, shut }];
});
def('X44', 'the palette on another tab lists the sessions of now', async ({ open, hub }) => {
  const p = await open('/usage.html', SET()); await loaded4(p); await sleep(5500);
  hub.state.list[0].title = 'Zebra crossing';
  await p.key('K', { modifiers: 10 }); await sleep(300); await p.type('zebra');
  const ok = await p.waitFor('[...document.querySelectorAll(".pal-i")].some(x=>/Zebra crossing/.test(x.textContent))', 5000);
  return [ok, ok];
});
def('X45', 'the log names devices that are gone and speaks in words; codes are found too (X46)', async ({ open, hub }) => {
  // xyz: letters a random item id (hex) never holds, or the search finds that entry too
  const id = 'dddddddd-1111-4000-8000-000000000001';
  hub.hub.audit.append('login_ok', { deviceId: id, ip: '127.0.0.1', detail: { name: 'Old laptop' } });
  hub.hub.audit.append('reply_queued', { deviceId: id, ip: '127.0.0.1', detail: { itemId: 'xyz', chars: 5 } });
  const p = await open('/audit.html', SET());
  await p.eval('document.querySelector("#audit-search").focus()'); await p.type('reply_queued xyz'); await sleep(500);
  const r = await p.eval('[...document.querySelectorAll("#rows tr")].map(x=>[...x.children].slice(1).map(c=>c.textContent+(c.title?" ["+c.title+"]":"")).join(" | "))');
  return [r.length === 1 && /^Reply queued \[reply_queued\] \| Old laptop \| .*length: 5 \[\{.*xyz/.test(r[0]), r.slice(0, 2)];
});
def('X48', 'after a Refresh on Usage the board\'s pointer shows the same figure', async ({ open }) => {
  const p = await open('/usage.html', { ...SET(), init: usageInit(fakeUsage(() => ({}))) }); await loaded4(p);
  await noRules(p); await rule(p, { m: 'GET', has: '/api/usage', status: 200, body: fakeUsage((w) => ({ windows: [w('5-hour', 77), w('Weekly · all models', 20)] })) });
  await click(p, 'document.querySelector("#usage-all")'); await sleep(2000);
  await rule(p, { m: 'GET', has: '/api/usage', down: true });
  await goTab(p, 'Board'); const ok = await p.waitFor('[...document.querySelectorAll(".upoint")].some(x=>x.textContent==="Usage 77%")', 4000);
  return [ok, ok];
});
def('X49', 'a hub restart that drops waiting messages is said, also with panel and chat closed', async ({ open, hub }) => {
  const p = await open('/', SET());
  await chatBtn(p); await p.waitFor('document.querySelectorAll("#chat-outbox .out").length>0');
  await chatBtn(p); await sleep(500);
  // a new start of the hub: an empty list, and another time it started at
  await rule(p, { m: 'GET', has: '/api/outbox', status: 200, body: { items: [], startedAt: Date.now() + 5000 } });
  const said = await toastSays(p, '/hub restarted\\. Messages still waiting were dropped/', 9000);
  return [said, said];
});
def('Sb', 'a hub that takes a request and never answers is said, and the board goes on', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), init: ';{const f=AbortSignal.timeout.bind(AbortSignal);window.__ms=[];AbortSignal.timeout=(ms)=>{window.__ms.push(ms);return f(1500)}}', meant: ['board: ApiError: network'] });
  await rule(p, { m: 'GET', has: '/api/sessions', hang: true, times: 1 });
  const said = await p.waitFor('/reach the hub/.test(document.querySelector("#conn").textContent)', 9000);
  hub.state.list[0].title = 'After the hang';
  const on = await p.waitFor('/After the hang/.test(document.querySelector("#accounts").textContent)', 9000);
  return [said && on && (await p.eval('window.__ms.includes(30000)')), { said, on }];
});

// Usage opened first, its figures not in yet; back on it from the board, they land in the middle of the change
const HELD = ";(()=>{const real=window.fetch;let n=0;window.fetch=async(u,o={})=>{const q=await real(u,o);if(String(u).endsWith('/api/usage')&&!n++)await new Promise(r=>window.__free=r);return q}})();";
def('W1', 'figures that land while the Usage tab comes in are drawn after the change, not into it', async ({ br, hub }) => {
  const p = await openPage(br, hub, { settings: {}, init: NET + HELD });
  try {
    await p.goto('/usage.html', { wait: false });
    const up = await p.waitFor('!!window.__free&&window.__hubMotion&&Object.values(window.__hubMotion.views().ready).every(x=>x==="ready")', 30000);
    await goTab(p, 'Board'); await sleep(1500);
    // when the placeholder goes: is the change still running (its layer up), and how far into it
    const r = await p.eval(`new Promise((done)=>{const e=document.querySelector('#use-empty'),lay=()=>!!document.getElementById('m-screen');let t0=0,freed=0;
      new MutationObserver(()=>{if(e.hidden)done({mid:lay(),freedMid:freed,ms:Math.round(performance.now()-t0)})}).observe(e,{attributes:true,attributeFilter:['hidden']});
      const f=window.__free;t0=performance.now();[...document.querySelectorAll('#tabs a')].find(a=>a.textContent.trim()==='Usage').click();
      setTimeout(()=>{freed=lay();f()},120);setTimeout(()=>done({never:true}),8000)})`);
    const tiles = await p.waitFor('document.querySelectorAll(".utile").length===5', 5000);
    return [up && r.freedMid === true && r.mid === false && tiles, { up, ...r, tiles }];
  } finally { await closePage(br, p).catch((e) => console.error('page not closed: ' + e.message)); }
});
def('W2', 'coming back to Devices does not build the same cards anew', async ({ open }) => {
  const p = await open('/usage.html', { settings: {} }); await loaded4(p);
  await p.waitFor('document.querySelectorAll("main[data-view=devices] .dev").length>0', 20000);
  await p.eval('void (window.__built=0,new MutationObserver((l)=>{for(const m of l)window.__built+=m.addedNodes.length}).observe(document.querySelector("main[data-view=devices] #list"),{childList:true}))');
  let reads = 0;
  for (let i = 0; i < 5; i++) {
    await p.eval('void (window.__net.log.length=0)');
    await goTab(p, 'Devices'); reads += await p.waitFor('window.__net.log.some(x=>x.url.includes("/api/devices")&&x.b)', 5000); await sleep(300);
    await goTab(p, 'Usage'); await sleep(900);
  }
  const built = await p.eval('window.__built');
  return [reads === 5 && built === 0, { reads, built }];
});
def('W4', 'Settings opened again keeps the same version rows; another version gets its own row', async ({ open }) => {
  const p = await open('/usage.html', { settings: {} }); await loaded4(p);
  const V = (n) => ({ id: '20261221-10000' + n + '-abcd', createdAt: Date.now() - 600000, kind: 'auto', label: '', bytes: 5e6, files: 90, skipped: null });
  const give = async (vs) => { await noRules(p); await rule(p, { m: 'GET', has: '/api/backups', status: 200, body: { versions: vs, changed: false, unfinished: null } }); };
  const gear = async () => { await click(p, 'document.querySelector("#gear")'); await sleep(1500); };
  const ids = () => p.eval('[...document.querySelectorAll(".ver-list [data-id]")].map(x=>x.dataset.id).join()');
  await give([V(2), V(1)]); await gear(); await p.waitFor('document.querySelectorAll(".ver-list .set-row").length===2', 10000);
  await p.eval('void (window.__built=0,new MutationObserver((l)=>{for(const m of l)window.__built+=m.addedNodes.length}).observe(document.querySelector(".ver-list"),{childList:true}))');
  await gear(); await gear(); const same = await p.eval('window.__built'), was = await ids();
  await gear(); await give([V(3), V(2)]); await gear();
  await p.waitFor('window.__built>0', 5000); const built = await p.eval('window.__built'), now = await ids();
  return [same === 0 && built === 2 && was !== now && now.includes('100003'), { same, built, was, now }];
});

// ---------- features of docs/features-build.md: the ids are the feature ids
const item = (hub, o) => hub.hub.outbox.add({ type: 'reply', targetId: hub.uid(1), targetTitle: 'x', cwd: undefined, model: undefined, ...o });
const li = (i) => row(i) + '.parentNode';
const flagOf = (i) => `((n)=>[n.querySelector('.word').textContent,n.dataset.need||''].join('|'))(${row(i)}.querySelector('.flag'))`;
const openRow = async (p, i) => { await click(p, row(i)); await p.waitFor(msgsIn); };
const shut = async (p) => { await click(p, 'document.querySelector("#panel-close")'); await p.waitFor('document.querySelector("#panel").hidden'); };
def('G1', 'a row says how far its steps are without growing; the panel lists them and follows a change', async ({ open, hub }) => {
  const p = await open('/', SET({ rowsAll: true }));
  const text = await p.eval(row(1) + '.querySelector(".pline").textContent'), none = await p.eval(row(2) + '.querySelector(".pline").hidden');
  const grown = async () => p.eval('[...document.querySelectorAll(".pline:not([hidden])")].filter(n=>n.getClientRects().length).map(n=>{const r=n.closest(".row-main"),a=r.offsetHeight;n.hidden=true;const b=r.offsetHeight;n.hidden=false;return a-b})');
  const wide = await grown(); await p.viewport(375, 800); const phone = await grown(); await p.viewport(1280, 900);
  hub.state.list[2].plan = { done: 4, total: 7, current: null }; hub.state.list[3].plan = { done: 12, total: 45, current: 'late' };
  await p.waitFor(row(3) + '.querySelector(".pline").textContent==="4 of 7"', 9000);
  await openRow(p, 1);
  const head = await p.eval('document.querySelector("#steps-toggle").textContent');
  await click(p, 'document.querySelector("#steps-toggle")'); await p.waitFor('document.querySelectorAll("#steps-list [data-status]").length===7');
  const list = () => p.eval('[...document.querySelectorAll("#steps-list li")].map(n=>n.dataset.status[0]).join("")');
  const a = await list();
  hub.state.steps = hub.state.steps.map((x, i) => ({ ...x, status: i < 5 ? 'completed' : i === 5 ? 'in_progress' : 'pending' }));
  hub.state.list[0].plan = { done: 5, total: 7, current: 'fixing' };
  await p.waitFor('/fixing/.test(' + row(1) + '.textContent)&&document.querySelectorAll("#steps-list [data-status=completed]").length===5', 9000);
  const b = await list(), reads = await p.eval('window.__net.log.filter(x=>x.url.endsWith("/detail")).length');
  await click(p, row(2)); await sleep(300); const gone = await p.eval('document.querySelector("#panel-steps").hidden');
  await click(p, row(4)); const more = await p.waitFor('/38 more not listed$/.test(document.querySelector("#steps-list").textContent)&&/Steps 12\\/45/.test(document.querySelector("#steps-toggle").textContent)');
  // with motion on it folds out and away again
  const q = await open('/', { settings: {} }); await openRow(q, 1); await click(q, 'document.querySelector("#steps-toggle")');
  const out = await q.waitFor('document.querySelectorAll("#steps-list [data-status]").length===7&&' + visible('#steps-list')); await click(q, 'document.querySelector("#steps-toggle")');
  const fold = out && await q.waitFor('document.querySelector("#steps-list").hidden');
  const flat = (l) => l.length > 3 && l.every((x) => x <= 0);
  return [text === '4 of 7 · running the tests' && none && flat(wide) && flat(phone) && /Steps 4\/7 · running/.test(head) && a === 'ccccipp' && b === 'cccccip' && reads === 2 && gone && fold && more, { fold, more, text, none, wide, phone, head, a, b, reads, gone }];
});
def('G3', 'a session that needs you says why; a guess comes after the real ones', async ({ open, hub }) => {
  const l = hub.state.list;
  l[1].title = 'AAA'; l[1].need = 'slow'; l[21].title = 'ZZZ'; l[21].need = 'question'; // same account and folder
  const p = await open('/', SET());
  const kinds = {}; for (const i of [2, 22, 32, 17]) kinds[i] = await p.eval(flagOf(i));
  const real = await p.eval(`!!(${li(22)}.compareDocumentPosition(${li(2)})&4)`);
  const quiet = await p.eval(`getComputedStyle(${row(2)}.querySelector('.flag')).backgroundColor!==getComputedStyle(${row(22)}.querySelector('.flag')).backgroundColor`);
  await openRow(p, 2); const said = await p.eval('document.querySelector("#panel-question h3").textContent+"|"+document.querySelector("#panel-flag .word").textContent');
  hub.ask(); const perm = await p.waitFor(flagOf(1) + '==="Permission|prompt"', 9000);
  return [kinds[2] === 'Slow command?|slow' && kinds[22] === 'Question|question' && kinds[32] === 'Pick an answer|box' && kinds[17] === 'Needs you|' && real && quiet && said === 'Perhaps waiting for you|Slow command?' && perm, { kinds, real, quiet, said, perm }];
});
def('G6', 'a new answer puts a dot on its row until the session is opened, where a line marks it', async ({ open, hub }) => {
  const p = await open('/', SET());
  const dots = () => p.eval('[...document.querySelectorAll(".newdot")].filter(n=>!n.hidden).length');
  const first = await dots(), base = JSON.parse(await p.eval('localStorage.getItem("hub-seen")')).at;
  hub.state.list[0].answeredAt = base + 5000;
  await p.waitFor(row(1) + '.querySelector(".newdot").hidden===false', 9000);
  const one = await dots(), sr = await p.eval(row(1) + '.textContent.includes("New answer")');
  const m = (i, d) => ({ role: 'assistant', text: 'message ' + i, at: base + d });
  const say = async (l) => { await noRules(p); await rule(p, { m: 'GET', has: '/messages', status: 200, body: { messages: l } }); };
  await say([m(1, -9000), m(2, 4000), m(3, 5000)]); await openRow(p, 1);
  const order = await p.eval('[...document.querySelector("#msgs").children].map(n=>n.className==="new-line"?"line":n.querySelector(".msg-t").textContent.slice(-1)).join()');
  const open0 = await dots();
  hub.state.list[0].answeredAt = base + 9000; hub.state.list[1].answeredAt = base + 9000; // the open one, and another
  await p.waitFor(row(2) + '.querySelector(".newdot").hidden===false', 9000); const open1 = await dots();
  await shut(p); const after = await p.eval(row(1) + '.querySelector(".newdot").hidden');
  await openRow(p, 1); const again = await p.eval('document.querySelectorAll(".new-line").length'); await shut(p);
  await p.goto('/'); const kept = await dots();
  const store = JSON.parse(await p.eval('localStorage.getItem("hub-seen")'));
  // never more than 300 ids, the ones that are gone first
  await p.eval(`localStorage.setItem('hub-seen',JSON.stringify({at:${base},ids:Object.fromEntries(Array.from({length:320},(_,i)=>['gone-'+i,${base}+i+1]).concat(Object.entries(${JSON.stringify(store.ids)})))}))`);
  await openRow(p, 2); const n = await p.eval('(()=>{const o=JSON.parse(localStorage.getItem("hub-seen")).ids;return [Object.keys(o).length,!!o[' + JSON.stringify(hub.uid(1)) + '],!!o[' + JSON.stringify(hub.uid(2)) + ']].join()})()');
  return [first === 0 && one === 1 && sr && order === '1,line,2,3' && open0 === 0 && open1 === 1 && after && again === 0 && kept === 1 && Object.keys(store).join() === 'at,ids' && Object.values(store.ids).every(Number.isFinite) && n === '300,true,true', { first, one, sr, order, open0, open1, after, again, kept, n }];
});
def('G14', 'a worker on Fable and any session on a 5.5 model carry a mark that says why', async ({ open, hub }) => {
  hub.state.list[1].model = 'claude-opus-5-5';
  const p = await open('/', SET());
  await click(p, li(1) + '.querySelector(".fold-toggle")'); await p.waitFor('!!' + row(6));
  const mark = (i) => p.eval(`((n)=>n.hidden?'':n.title)(${row(i)}.querySelector('.mmark'))`);
  const r = { worker: await mark(6), old: await mark(2), fableTop: await mark(3), fine: await mark(1) };
  return [/worker on Fable/i.test(r.worker) && /5\.5/.test(r.old) && !r.fableTop && !r.fine, r];
});
def('F16', 'a nearly full session can be asked to hand off with one tap, not from a view-only device', async ({ open, hub }) => {
  const p = await open('/', SET());
  await openRow(p, 1); const low = await p.eval(visible('#panel-full'));
  await openRow(p, 15); await typeReply(p, 'my own words');
  const line = await p.eval('document.querySelector("#panel-full-text").textContent');
  await click(p, 'document.querySelector("#panel-full-btn")');
  await p.waitFor('/^Asked/.test(document.querySelector("#panel-full-btn").textContent)&&document.querySelector("#panel-full-btn").disabled', 5000);
  const sent = hub.hub.outbox.items.filter((i) => i.targetId === hub.uid(15)).map((i) => i.text), typed = await p.eval('document.querySelector("#reply-text").value');
  const off = await p.eval('document.querySelector("#panel-full-btn").disabled');
  const q = await open('/', { ...SET(), device: 'view' }); await openRow(q, 15);
  const view = await q.eval(`[${visible('#panel-full')},${visible('#quick')},${visible('.take')}].join()`);
  return [!low && line === 'Context 99% full: 238k of 240k' && sent.length === 1 && /^Your context is nearly full/.test(sent[0]) && typed === 'my own words' && off && view === 'false,false,false', { low, line, sent, typed, off, view }];
});
def('F3', 'half-written texts outlive a reload, go when sent and with the sign-in', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), init: ';window.__had=sessionStorage.getItem("hub-drafts")', meant: ['board: ApiError: unauthorized'] });
  await openRow(p, 1); await typeReply(p, 'half a reply'); await openRow(p, 3); await typeReply(p, 'another');
  await askOpen(p); await p.type('half a question');
  await p.goto('/'); await openRow(p, 1);
  const back = await p.eval('[document.querySelector("#reply-text").value,document.querySelector("#reply-count").textContent,document.querySelector("#ask-text").value].join("|")');
  await p.eval('document.querySelector("#reply-form").requestSubmit()'); await p.waitFor('document.querySelector("#reply-text").value===""');
  await p.eval('document.querySelector("#ask-form").requestSubmit()'); await p.waitFor('document.querySelector("#ask-text").value===""');
  await p.waitFor('!/half/.test(sessionStorage.getItem("hub-drafts"))'); const left = await p.eval('sessionStorage.getItem("hub-drafts")'), local = await p.eval('Object.values(localStorage).join().includes("another")');
  await rule(p, { m: 'GET', has: '/api/sessions', status: 401, body: { error: 'unauthorized' } });
  await p.waitFor('location.pathname!=="/"', 10000); const had = await p.eval('window.__had');
  return [back === 'half a reply|12/4000|half a question' && left === JSON.stringify({ replies: { [hub.uid(3)]: 'another' }, ask: '', answers: {} }) && !local && had === null, { back, left, local, had }];
});
def('F4', 'one tap sends a quick reply and leaves what is typed; the list is the owner\'s own', async ({ open, hub }) => {
  const p = await open('/', SET());
  await openRow(p, 1); await typeReply(p, 'typed');
  const names = () => p.eval('[...document.querySelectorAll("#quick button")].map(b=>b.textContent).join("|")');
  const def0 = await names();
  await p.eval('{const b=document.querySelector("#quick button");b.click();b.click()}'); await p.waitFor('/Sent\\. Arrives in a moment\\./.test(window.__toasts)');
  await click(p, 'document.querySelector("#quick button")'); await sleep(300); // the second half of a slow double click
  const sent = hub.hub.outbox.items.filter((i) => i.text === 'Continue.').length, typed = await p.eval('document.querySelector("#reply-text").value');
  await click(p, 'document.querySelector("#gear")'); await p.waitFor(visible('.quick-card'));
  const set = (sel, v) => p.eval(`{const f=document.querySelector(${JSON.stringify(sel)});f.focus();f.value=${JSON.stringify(v)};f.dispatchEvent(new Event('change'))}`);
  const add = async (v) => { await set('.quick-card .q-list + .q-row input', v); await click(p, 'document.querySelector(".quick-card .q-list + .q-row button")'); };
  await set('.quick-card .q-list .q-row:nth-child(2) input', '  Go   on  '); await click(p, 'document.querySelector(".quick-card .q-list .q-row:nth-child(1) button")');
  await add('Mine ' + 'x'.repeat(300)); await set('.quick-card .q-hand input', 'Hand it off');
  const own = await names(), kept = JSON.parse(await p.eval('localStorage.getItem("hub-settings")'));
  for (let i = 0; i < 6; i++) await add('n' + i);
  const full = await p.eval('[document.querySelectorAll("#quick button").length,document.querySelector(".quick-card .q-list + .q-row button").disabled].join()');
  await p.goto('/'); const again = await names();
  return [def0 === 'Continue.|Yes, go ahead.|Stop here and write the handoff.|Give me a short status.' && sent === 1 && typed === 'typed' && /^Go on\|Stop here[^|]*\|Give me[^|]*\|Mine x+$/.test(own) && kept.quick[3].length === 200 && kept.handoff === 'Hand it off' && full === '8,true' && again.split('|').length === 8, { def0, sent, typed, own: own.slice(0, 80), full, hand: kept.handoff }];
});
def('G23', 'a queued message can be taken back into the reply box; one the operator has cannot, said in words', async ({ open, hub }) => {
  item(hub, { text: 'take me back' });
  const p = await open('/', SET());
  const T = 'document.querySelector("#panel-outbox .take")', val = () => p.eval('document.querySelector("#reply-text").value');
  await openRow(p, 1); await p.waitFor('!!' + T);
  await click(p, T); await p.waitFor('document.querySelector("#reply-text").value!==""'); const back = await val();
  await p.waitFor('!' + T); const left = hub.hub.outbox.items.some((i) => i.text === 'take me back');
  item(hub, { text: 'second' }); await p.waitFor('!!' + T, 9000); await click(p, T);
  const told = await toastSays(p, '/Taken back, not sent: "second"/'), same = await val();
  const third = item(hub, { text: 'third' }); await p.waitFor('!!' + T, 9000); third.status = 'picked'; await click(p, T);
  const late = await toastSays(p, '/operator already has that message/');
  // the question waiting for the operator goes back into the operator box
  await chatBtn(p); await p.waitFor('!!document.querySelector("#chat-outbox .take")'); await click(p, 'document.querySelector("#chat-outbox .take")');
  const asked = await p.waitFor('/^Rework the whole/.test(document.querySelector("#ask-text").value)');
  await sleep(3500); // a poll later nothing claims that the hub restarted
  const wrong = await p.eval('/restarted/.test(window.__toasts)');
  return [back === 'take me back' && !left && told && same === 'take me back' && late && asked && !wrong, { back, left, told, same, late, asked, wrong }];
});
// "Send to another session…" (pass-on.js)
const DLG = "document.querySelector('dialog[open]')", dlgSend = byText(DLG, '/^Send/'), outOf = (t) => `[...document.querySelectorAll('#panel-outbox .out')].find(n=>n.textContent.startsWith(${JSON.stringify(t)}))`;
const pickNamed = async (p, words) => { await p.eval(`${DLG}.querySelector('input').focus()`); await p.type(words); await sleep(100); };
def('MOVE', 'a message typed into the wrong session goes to another one: only by the tap, taken back first where that is possible, else said; nothing typed is lost', async ({ open, hub }) => {
  const evil = 'wrong one ' + HTML, all = () => hub.hub.outbox.items.filter((i) => i.type === 'reply').map((i) => num(i.targetId) + ':' + i.status + ':' + i.text);
  const wait = Date.now() + 3600000;
  hub.state.list[4].title = 'Target ' + HTML; hub.state.list[0].title = 'First one';
  item(hub, { text: evil });
  const p = await open('/', SET()), press = (t) => click(p, outOf(t) + '.querySelector(".pass-on")'), sent = () => p.eval(`${posts('/cancel')}+${posts('/reply')}`);
  const look = () => p.eval(`(()=>{const d=${DLG};return{t:d.querySelector('.pass-text').textContent,says:d.querySelector('.pass-text + .note').textContent,to:d.querySelector('.for').textContent,off:${dlgSend}.disabled,status:d.querySelector('.status').textContent,on:d.querySelectorAll('[aria-pressed=true]').length,self:[...d.querySelectorAll('.later-pick b')].some(n=>n.textContent==='First one')}})()`);
  await openRow(p, 1); await p.waitFor('!!' + outOf('wrong one'));
  await press('wrong one'); const a = await look();
  await pickNamed(p, 'target'); const b = await look(), before = await sent();
  await click(p, dlgSend); await p.waitFor('!' + DLG);
  const order = await p.eval(`window.__net.log.filter(x=>x.m==='POST'&&/cancel|reply/.test(x.url)).map(x=>/cancel/.test(x.url)?'cancel':'reply:'+Number(x.url.split('/')[3].slice(-12))).join()`);
  const one = all().filter((x) => x.includes('wrong one')), box = await p.eval('document.querySelector("#reply-text").value');
  // the operator took it between the dialog and the tap
  const late = item(hub, { text: 'late' }); await p.waitFor('!!' + outOf('late'), 9000); await press('late'); await pickNamed(p, 'target');
  late.status = 'picked'; const n0 = await sent(); await click(p, dlgSend); await p.waitFor(`/already has it/.test(${DLG}.querySelector('.status').textContent)`);
  const c = await look(), n1 = await sent(), stays = all().filter((x) => x.endsWith(':late'));
  await click(p, dlgSend); await p.waitFor('!' + DLG); const both = all().filter((x) => x.endsWith(':late'));
  // taken back, but the second half fails: the text is in its old reply box, and a second press still sends it
  item(hub, { text: 'third' }); await p.waitFor('!!' + outOf('third'), 9000); await press('third'); await pickNamed(p, 'target');
  await rule(p, { m: 'POST', has: '/reply', status: 503, body: { error: 'outbox_full' }, times: 1 });
  await click(p, dlgSend); await p.waitFor(`/taken back from "First one" and not sent/.test(${DLG}.querySelector('.status').textContent)`);
  const kept = await p.eval('document.querySelector("#reply-text").value');
  await click(p, dlgSend); await p.waitFor('!' + DLG); const third = all().filter((x) => x.endsWith(':third')), empty = await p.eval('document.querySelector("#reply-text").value');
  // one that waits for a time goes on waiting for it
  item(hub, { text: 'at a time', when: { at: wait } }); await p.waitFor('!!' + outOf('at a time'), 9000); await press('at a time'); const d = await look();
  await pickNamed(p, 'target'); await click(p, dlgSend); await p.waitFor('!' + DLG); const timed = waitsOf(hub).map((w) => [w.to, w.text, w.status, w.when.at === wait].join());
  // a message that stands in the history: the whole text, and it stays
  await click(p, 'document.querySelector("#msgs .msg.user .pass-on")'); await p.waitFor('!!' + DLG); const h = await look();
  await pickNamed(p, 'target'); await click(p, dlgSend); await p.waitFor('!' + DLG); const hist = all().filter((x) => x.includes('Please fix the shop screen'));
  const pwn = await p.eval('!!window.__pwn||document.querySelectorAll("dialog img,#panel img,.toast img").length>0');
  const v = await open('/', { device: 'view' }); await openRow(v, 1); await sleep(300); const seen = await v.eval('[...document.querySelectorAll(".pass-on")].filter(n=>n.getClientRects().length).length');
  return [a.t === evil && /First one" does not have it yet: it is taken back there first/.test(a.says) && a.off && !a.on && !a.self && b.to === 'To: Target ' + HTML && !b.off && before === 0 && order === 'cancel,reply:5' && one.join() === '5:queued:' + evil && box === ''
    && n1 === n0 + 1 && /Too late to take it back/.test(c.status) && /already has it, and it stays there/.test(c.says) && stays.join() === '1:picked:late' && both.join() === '1:picked:late,5:queued:late'
    && kept === 'third' && third.join() === '5:queued:third' && empty === '' && /Then it waits until .*\d+:\d\d [AP]M/.test(d.says) && timed.join('|') === '5,at a time,waiting,true'
    && /^It stays in the history of "First one"\.$/.test(h.says) && hist.length === 1 && hist[0] === '5:queued:' + hub.state.history[0].text.trim() && !pwn && seen === 0,
  { a, b, before, order, one, box, c, n0, n1, stays, both, kept, third, empty, d: d.says, timed, h: h.says, hist: hist.map((x) => x.length), pwn, seen }];
});
// both dialogs of pass-on.js at two sizes: the title, "Close" and "Send" in sight whatever the text, the names and the error
const FITSZ = { 1440: [1440, 900], 390: [390, 844] }, LONGNAME = 'Rework the whole inventory replication layer so that every remote validates its arguments and never desyncs ';
const phone = async (p, w, h) => { await p.s('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }); await p.s('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: true }); await sleep(300); };
const FITS = (low = false) => `(()=>{const d=${DLG},b=d.getBoundingClientRect(),bad=[],q=(s)=>d.querySelector(s),r=(n)=>n.getBoundingClientRect(),H=innerHeight,go=${dlgSend};
const inside=(n,name,ring=0)=>{const x=r(n);if(x.top-ring<Math.max(b.top,0)-.5||x.bottom+ring>Math.min(b.bottom,H)+.5||x.left-ring<b.left-.5||x.right+ring>b.right+.5)bad.push(name+' '+Math.round(x.top)+'-'+Math.round(x.bottom)+' of '+Math.round(b.top)+'-'+Math.round(b.bottom))};
if(!${low}){inside(q('h2'),'title');inside(q('.sheet-top .btn'),'close');if(d.scrollHeight>d.clientHeight+1)bad.push('the dialog scrolls '+d.scrollHeight+'>'+d.clientHeight)}
inside(go,'send',4);if(Math.abs(b.bottom-r(go).bottom-22)>1.5)bad.push('under send '+(b.bottom-r(go).bottom));
for(let n=go.parentNode;n!==d;n=n.parentNode)if(getComputedStyle(n).overflowY!=='visible')bad.push('its ring is cut by '+n.tagName);
const f=q('input'),l=q('.later-pick'),t=q('.pass-text'),to=q('.for'),st=q('.status'),up=[...d.querySelectorAll('form > *')].filter(n=>r(n).height>0),at=up.indexOf(f),gap=r(f).top-r(up[at-1]).bottom;if(Math.abs(gap-10)>.6)bad.push('over the field '+gap);
for(let i=1;i<up.length;i++)if(r(up[i]).top<r(up[i-1]).bottom-.5)bad.push('overlap at '+up[i].className);
const lh=(n)=>parseFloat(getComputedStyle(n).lineHeight),lines=to.clientHeight/lh(to);if(Math.abs(lines-Math.round(lines))*lh(to)>1||lines>4.1)bad.push('To: '+lines.toFixed(2)+' lines');
if(t.scrollHeight>t.clientHeight+1&&t.clientHeight<3*lh(t)+17)bad.push('text '+t.clientHeight);if(l.scrollHeight>l.clientHeight+1&&l.clientHeight<123)bad.push('list '+l.clientHeight);
if(st.textContent){inside(st,'status');if(st.scrollHeight>st.clientHeight+1&&st.clientHeight<3*lh(st)-1)bad.push('status '+st.clientHeight)}
return{bad,text:Math.round(r(t).height),list:Math.round(r(l).height),listTop:Math.round(r(l).top),to:to.clientHeight,status:[st.clientHeight,st.scrollHeight],dlg:[Math.round(b.top),Math.round(b.bottom)]}})()`;
const fitSum = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.bad.length ? v.bad : [v.text, v.list, v.to, v.status.join('/')].join(' ')]));
for (const [name, [w, h]] of Object.entries(FITSZ)) def('MOVE@fit' + name, 'the title, Close and Send stay in sight in "Send to another session" at ' + w + 'x' + h + ', with a short, a long and the longest text, also under an error, and the error can be read whole', async ({ open, hub }) => {
  hub.state.list.forEach((x, i) => { x.title = LONGNAME + (i + 1); });
  const text = { one: 'one line', eight: 'eight ' + 'lines of a message that went wrong. '.repeat(w > 600 ? 17 : 9), most: ('most ' + 'and a word '.repeat(400)).slice(0, 4000).trim() }, out = {};
  const p = await open('/', { ...SET(), width: w, height: h }); if (w < 600) await phone(p, w, h);
  await openRow(p, 1);
  for (const k of Object.keys(text)) {
    item(hub, { text: text[k] }); await p.waitFor('!!' + outOf(text[k].slice(0, 6)), 9000);
    await click(p, outOf(text[k].slice(0, 6)) + '.querySelector(".pass-on")'); await p.waitFor('!!' + DLG); await sleep(500);
    out[k] = await p.eval(FITS());
    await click(p, DLG + '.querySelectorAll(".later-pick button")[2]'); await sleep(100); out[k + ' picked'] = await p.eval(FITS());
    await rule(p, { m: 'POST', has: '/reply', status: 503, body: { error: 'outbox_full' }, times: 1 });
    await click(p, dlgSend); await p.waitFor(`/taken back from .* and not sent/.test(${DLG}.querySelector('.status').textContent)`); await sleep(100);
    const e = out[k + ' error'] = await p.eval(FITS()); if (e.status[1] > e.status[0] + 1) e.bad.push('the error is cut ' + e.status.join('<'));
    if (out[k].listTop !== out[k + ' picked'].listTop) e.bad.push('the list moved under the press');
    // the stand-in drawn while a dialog moves has every part where the dialog has it
    e.bad.push(...await p.eval(`import('/js/util.js').then(m=>{const d=${DLG},b=m.standIn(d);if(!b.isConnected)document.body.append(b);const at=(x)=>[...x.querySelectorAll('form > *')].map(n=>{const r=n.getBoundingClientRect();return[r.top,r.bottom,r.left,r.right].map(Math.round).join()}),A=at(d),B=at(b);b.remove();return A.length>5&&B.length===A.length?A.flatMap((a,i)=>a===B[i]?[]:['stand-in '+i+': '+B[i]+' for '+a]):['stand-in has '+B.length+' of '+A.length]})`));
    await click(p, dlgSend); await p.waitFor('!' + DLG);
  }
  // a window too low for all of it: the dialog scrolls, and its end is whole
  item(hub, { text: text.most }); await p.waitFor('!!' + outOf('most a'), 9000); await click(p, outOf('most a') + '.querySelector(".pass-on")'); await p.waitFor('!!' + DLG);
  if (w < 600) await phone(p, h, w); else await p.viewport(w, 420);
  await sleep(300); await p.eval(`void (${DLG}.scrollTop=9999)`); out.low = await p.eval(FITS(true)); if (await p.eval(`${DLG}.scrollTop===0`)) out.low.bad.push('the low window did not have to scroll');
  return [Object.keys(out).length === 10 && Object.values(out).every((x) => !x.bad.length), fitSum(out)];
});
def('MOVE@lock', 'locked while a message is on its way to another session: no text of it stays on screen, nothing goes out, and after the code it is in its old reply box', async ({ open, hub }) => {
  const all = () => hub.hub.outbox.items.filter((i) => i.type === 'reply').map((i) => i.targetId.slice(-2) + ':' + i.status + ':' + i.text.slice(0, 12)), before = all();
  item(hub, { text: 'on its way' });
  const p = await open('/', SET()); await openRow(p, 1); await p.waitFor('!!' + outOf('on its way'));
  await click(p, outOf('on its way') + '.querySelector(".pass-on")'); await p.waitFor('!!' + DLG); await click(p, DLG + '.querySelector(".later-pick button")'); const picked = await p.eval(`!${dlgSend}.disabled`);
  await rule(p, { m: 'POST', has: '/reply', hold: true, times: 1 });
  await click(p, dlgSend); const taken = await p.waitFor('window.__net.held.length===1');
  await p.eval(`import('/js/lock.js').then(m=>m.lockNow())`); const locked = await p.waitFor(LOCKED);
  await p.eval('window.__net.free()'); await p.waitFor(`window.__net.log.some(x=>x.m==='POST'&&/\\/reply$/.test(x.url)&&x.b)`); await sleep(500);
  const left = await p.eval(LEAKS(hub)), text = await p.eval('document.documentElement.textContent.includes("on its way")||!!document.querySelector("dialog,.toast")'), out = all();
  await unlock(p, hub.code()); await p.waitFor('document.body.classList.contains("board-ready")&&!!document.querySelector("#panel")&&document.querySelector("#panel").getClientRects().length>0', 9000); await sleep(500);
  const back = await p.eval('document.querySelector("#reply-text").value');
  return [picked && taken && locked && !left.length && !text && out.join() === before.join() && back === 'on its way', { before, picked, taken, locked, left: left.slice(0, 3), text, out, back }];
});
const pickItem = async (p, re) => { const it = `[...document.querySelectorAll('#ddmenu.on .ddi')].find(n=>${re}.test(n.lastChild.textContent))`; await p.waitFor('!!' + it); await click(p, it); };
// one line of the Board's "View" menu: how it is sorted, its cards, selecting, lists, saved views
const viewPick = async (p, re) => { await click(p, 'document.querySelector("#sort-btn")'); await pickItem(p, re); await sleep(150); };
const canSelect = async (p) => { await click(p, 'document.querySelector("#sort-btn")'); await p.waitFor('!!document.querySelector("#ddmenu.on .ddi")'); const has = await p.eval('[...document.querySelectorAll("#ddmenu.on .ddi")].some(n=>/^Select several/.test(n.lastChild.textContent))'); await p.key('Escape'); await p.waitFor('!document.querySelector("#ddmenu.on")'); return has; };
const selecting = (p) => viewPick(p, '/^(Select several|Stop selecting)/');
const mark = async (p, i, ...res) => { await click(p, `${li(i)}.querySelector('.more')`); for (const re of res) await pickItem(p, re); };
const saved = (p, i) => p.eval(`fetch('/api/sessions').then(r=>r.json()).then(d=>d.accounts.flatMap(a=>a.sessions).find(s=>s.id.endsWith('-'+String(${i}).padStart(12,'0'))).marks)`);
const until = async (p, i, js) => { for (let n = 0; n < 60; n++) { const m = await saved(p, i); if (js(m)) return m; await sleep(100); } return saved(p, i); };
const inCard = (label) => `[...document.querySelectorAll('#accounts .account')].find(n=>n.querySelector('.acct-head .grp-h').textContent===${JSON.stringify(label)})`;
const rowsIn = (p, label) => p.eval(`((c)=>c?[...c.querySelectorAll('.row-main')].filter(n=>n.getClientRects().length).map(n=>+n.parentNode.dataset.key.slice(-12)):[])(${inCard(label)})`);
const search = (p, q) => p.eval(`{const n=document.querySelector('#search');n.value=${JSON.stringify(q)};n.dispatchEvent(new Event('input'))}`);
const chipIs = (p, f) => p.eval(`document.querySelector('.chip[data-filter=${f}]').textContent`);
// what an older hub sends: no marks, no count of the nearly full ones
const OLD = ";(()=>{const real=window.fetch;window.fetch=async(u,o={})=>{const q=await real(u,o);if(!String(u).endsWith('/api/sessions'))return q;const d=await q.json();delete d.counts.nearFull;for(const a of d.accounts)for(const s of a.sessions)delete s.marks;return new Response(JSON.stringify(d),{status:q.status})}})();";
def('F7', 'a pinned session comes first in its project, its project first in the card; a refused pin is put back', async ({ open }) => {
  const p = await open('/', SET());
  const h = () => p.eval(`(()=>{const m=${li(11)}.querySelector('.more'),r=${row(11)},a=r.parentNode.offsetHeight;m.style.display='none';const b=r.parentNode.offsetHeight;m.style.display='';return a-b})()`), grown = await h();
  await mark(p, 11, '/^Pin$/'); const order = await rowsIn(p, 'Main account'), shows = await p.eval(`!${row(11)}.querySelector('.mk').hidden`), m = await until(p, 11, (x) => x && x.pin);
  await rule(p, { m: 'POST', has: '/marks', status: 503, body: { error: 'marks_unavailable' } });
  await mark(p, 11, '/^Unpin$/'); const said = await toastSays(p, '/could not save that/'), kept = await p.eval(`!${row(11)}.querySelector('.mk').hidden`) && (await rowsIn(p, 'Main account'))[0] === 11;
  await noRules(p); await openRow(p, 11); await click(p, 'document.querySelector("#panel-more")'); await pickItem(p, '/^Unpin$/'); const off = await until(p, 11, (x) => !x);
  await shut(p); await p.s('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }); await p.s('Emulation.setDeviceMetricsOverride', { width: 375, height: 800, deviceScaleFactor: 1, mobile: true }); await sleep(400);
  const touch = await p.eval(`((n)=>[matchMedia('(pointer:coarse)').matches,getComputedStyle(n).opacity,n.offsetWidth>=44,document.scrollingElement.scrollWidth<=innerWidth+1].join())(${li(21)}.querySelector('.more'))`), tall = await h();
  const v = await open('/', { ...SET(), device: 'view' }), view = await v.eval('[...document.querySelectorAll(".more,#panel-more")].some(n=>n.getClientRects().length)');
  const o = await open('/', { ...SET(), init: OLD }), old = await o.eval('[document.querySelectorAll(".row-main").length>20,[...document.querySelectorAll(".more")].every(n=>n.hidden),document.querySelector(".chip[data-filter=near]").hidden].join()');
  return [grown === 0 && order[0] === 11 && shows && m.pin && said && kept && off === null && touch === 'true,1,true,true' && tall === 0 && !view && old === 'true,true,true', { grown, order, shows, said, kept, off, touch, tall, view, old }];
});
def('F9', 'an own name shows everywhere and the search finds both; a colour tag says its colour and can be seen in both themes', async ({ open }) => {
  const p = await open('/', SET());
  const was = await p.eval(row(1) + '.querySelector(".title").textContent');
  await mark(p, 1, '/^Rename/'); await p.waitFor('!!document.querySelector("dialog.sheet[open] input")'); await p.type('  My  <b>shop</b> job '); await p.key('Enter');
  const m = await until(p, 1, (x) => x && x.name); await p.waitFor('!document.querySelector("dialog[open]")');
  await mark(p, 1, '/^Colour tag/', '/^Red$/'); await until(p, 1, (x) => x && x.tag);
  const t = await p.eval(`((r)=>({t:r.querySelector('.title').textContent,title:r.querySelector('.title').title,tag:r.querySelector('.tagdot .sr').textContent,w:r.querySelector('.tagdot').getBoundingClientRect().width}))(${row(1)})`);
  await search(p, 'shop</b> job'); const own = await p.waitFor('document.querySelectorAll(".row-main").length===1', 4000); await search(p, was); const orig = await p.waitFor(`!!${row(1)}`, 4000); await search(p, '');
  await openRow(p, 1); const head = await p.eval('document.querySelector("#panel-title").textContent+"|"+document.querySelector("#pm-text").textContent');
  await p.key('Escape'); await p.key('K', { modifiers: 10 }); await p.waitFor('!!document.querySelector("dialog.palette[open]")'); await p.type('my <b>shop'); const pal = await p.waitFor('/^Open: My <b>shop<.b> job/.test((document.querySelector("dialog.palette .pal-i")||{}).textContent)', 3000); await p.key('Escape'); await p.waitFor('!document.querySelector("dialog[open]")');
  const dots = `(()=>{const lum=(c)=>{const v=c.match(/[\\d.]+/g).slice(0,3).map(x=>{x/=255;return x<=.03928?x/12.92:((x+.055)/1.055)**2.4});return .2126*v[0]+.7152*v[1]+.0722*v[2]};const n=${row(1)}.querySelector('.tagdot'),bg=lum(getComputedStyle(n.closest('.card')).backgroundColor);
    const out=['red','orange','yellow','green','teal','blue','purple','pink'].map(t=>{n.dataset.tag=t;const l=lum(getComputedStyle(n).backgroundColor);return (Math.max(l,bg)+.05)/(Math.min(l,bg)+.05)});n.dataset.tag='red';return +Math.min(...out).toFixed(1)})()`;
  const dark = await p.eval(dots); await p.eval('document.documentElement.classList.add("light")'); const light = await p.eval(dots);
  await mark(p, 1, '/^Rename/'); await p.waitFor('!!document.querySelector("dialog.sheet[open] input")'); await p.eval('document.querySelector("dialog.sheet[open] input").value=""'); await p.key('Enter'); const back = await until(p, 1, (x) => x && !x.name);
  return [m.name === 'My <b>shop</b> job' && t.t === m.name && t.title === 'Original title: ' + was && t.tag === 'Red tag. ' && t.w > 5 && own && orig && head.startsWith(m.name + '|Original title: ' + was) && pal && dark >= 3 && light >= 3 && back.name === null && back.tag === 'red', { m, t, own, orig, head, pal, dark, light, back }];
});
def('F8', 'a hidden session leaves the board until it changes or the time is over, never while it needs you', async ({ open, hub }) => {
  const p = await open('/', SET()), s = hub.state.list, all0 = await chipIs(p, 'all');
  const there = (i) => p.eval(`!!([...document.querySelectorAll('.session')].find(n=>n.dataset.key===${JSON.stringify(hub.uid(i))}))`), line = () => p.eval(`((n)=>n.hidden?'':n.textContent)(${inCard('Main account')}.querySelector('.hid-line'))`);
  const gone = (i) => p.waitFor(`![...document.querySelectorAll('.session')].some(n=>n.dataset.key===${JSON.stringify(hub.uid(i))})`, 9000), back = (i) => p.waitFor(`!!${row(i)}`, 9000);
  await mark(p, 11, '/^Hide until it changes/'); const a = await gone(11), l1 = await line(); await until(p, 11, (x) => x && x.hide);
  await click(p, `${inCard('Main account')}.querySelector('.hid-line')`); const dim = await p.eval(`${li(11)}.classList.contains('dim')`), l2 = await line();
  await mark(p, 11, '/^Show again/'); const shown = await p.eval(`!${li(11)}.classList.contains('dim')`), l3 = await line(); await until(p, 11, (x) => !x);
  await mark(p, 11, '/^Hide until it changes/'); await gone(11); await until(p, 11, (x) => x && x.hide); s[10].lastActivityAt = Date.now(); const changed = await back(11);
  await mark(p, 16, '/^Hide for an hour/'); const hour = await gone(16), m = await until(p, 16, (x) => x && x.hide); const all1 = await chipIs(p, 'all');
  s[15].flag = 'needs_you'; const asks = await back(16);
  await click(p, `${li(2)}.querySelector('.more')`); const off = await p.eval(`[...document.querySelectorAll('#ddmenu.on .ddi')].filter(n=>/^Hide/.test(n.lastChild.textContent)).map(n=>n.getAttribute('aria-disabled')).join()`);
  return [a && l1 === '1 hidden · Show' && dim && l2 === '1 hidden · Hide' && shown && l3 === '' && changed && hour && Math.abs(m.hide - Date.now() - 3600000) < 60000 && all1 === all0 && asks && off === 'true,true' && await there(2), { a, l1, dim, l2, shown, l3, changed, hour, all0, all1, asks, off }];
});
def('G17', 'a note keeps its lines; a reminder that comes due says so until dismissed; the palette lists them all', async ({ open }) => {
  const p = await open('/', SET());
  await mark(p, 3, '/^Note and reminder/'); await p.waitFor('!!document.querySelector("dialog.sheet[open] textarea")');
  await p.type('first <i>line</i>\nsecond line'); const pad = (n) => String(n).padStart(2, '0'), d = new Date(Date.now() + 86400000), at = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T09:30`;
  await p.eval('document.querySelector("dialog.sheet[open] input.dt").value="2020-01-01T10:00"'); await click(p, 'document.querySelector("dialog.sheet[open] [type=submit]")');
  const past = await p.eval('document.querySelector("dialog.sheet[open] .status").textContent');
  await p.eval(`document.querySelector("dialog.sheet[open] input.dt").value=${JSON.stringify(at)}`); await click(p, 'document.querySelector("dialog.sheet[open] [type=submit]")');
  const m = await until(p, 3, (x) => x && x.note), tip = await p.eval(`((n)=>n.hidden?'':n.title)(${row(3)}.querySelectorAll('.mk')[1])`);
  await openRow(p, 3); const note = await p.eval('((n)=>n.textContent+"|"+getComputedStyle(n).whiteSpace+"|"+n.children.length)(document.querySelector("#pm-note"))'); await shut(p);
  // due in 5 s: seen by the next poll, told by the page's own clock
  await p.eval(`fetch('/api/auth/state').then(r=>r.json()).then(s=>fetch('/api/sessions/00000000-0000-4000-8000-000000000008/marks',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':s.csrfToken},body:JSON.stringify({remindAt:Date.now()+5000})})).then(r=>r.status)`);
  const early = await p.eval('/Reminder:/.test(window.__toasts)'), told = await toastSays(p, '/^Reminder: Session 8/m', 12000), badge = await p.eval(`!${row(8)}.querySelector('.due').hidden`);
  await sleep(3500); const once = await p.eval('window.__toasts.split("Reminder:").length-1');
  await p.key('K', { modifiers: 10 }); await p.waitFor('!!document.querySelector("dialog.palette[open]")'); await p.type('notes and'); await sleep(200); await p.key('Enter'); await p.waitFor('!!document.querySelector(".note-l")');
  const list = await p.eval('[...document.querySelectorAll(".note-i")].map(n=>n.textContent).join(" || ")');
  await click(p, 'document.querySelector(".note-i")'); await p.waitFor(visible('#pm-done')); await click(p, 'document.querySelector("#pm-done")'); const gone = await until(p, 8, (x) => !x), off = await p.eval(`${row(8)}.querySelector('.due').hidden`);
  return [/has passed/.test(past) && m.note === 'first <i>line</i>\nsecond line' && m.remindAt === new Date(at).getTime() && tip.startsWith(m.note + '\nReminder: ') && note === m.note + '|pre-wrap|0' && !early && told && badge && once === 1 && /^Session 8.*Reminder: .* \|\| .*first/s.test(list) && gone === null && off, { past, m, tip, note, early, told, badge, once, list, gone, off }];
});
def('F11', 'the board by project: folders with the sessions of every account, each row says whose; remembered', async ({ open, hub }) => {
  const p = await open('/', SET());
  await viewPick(p, '/^Projects/');
  const look = () => p.eval('[...document.querySelectorAll("#accounts .account:not(.needs)")].map(c=>c.querySelector(".acct-head .grp-h").textContent+":"+new Set([...c.querySelectorAll(".session")].map(n=>n.querySelector(".acctn").textContent)).size).join("|")');
  const cards = await look(), want = hub.state.list.filter((s) => s.project === 'project 0' && !s.parentId && s.flag !== 'needs_you').length, n = (await rowsIn(p, 'project 0')).length;
  const extra = await p.eval('[...document.querySelectorAll(".upoint,.project > .grp-h")].some(n=>n.getClientRects().length)');
  await p.goto('/'); const again = await look();
  await viewPick(p, '/^Accounts/'); const back = await p.eval('[...document.querySelectorAll("#accounts .account:not(.needs)")].length+"|"+[...document.querySelectorAll(".account:not(.needs) .acctn")].some(n=>n.getClientRects().length)');
  return [/^project 0:[45]\|project 1:/.test(cards) && n === want && !extra && again === cards && back === '5|false', { cards, n, want, extra, back }];
});
def('G41', 'each sort puts its own first, pins stay on top, and the choice is remembered', async ({ open, hub }) => {
  const now = Date.now(), l = hub.state.list; l.forEach((s, i) => { s.startedAt = now - ((i * 7) % 40 + 1) * 3600000; });
  const p = await open('/', { ...SET(), init: ';if(!localStorage.getItem("hub-view"))localStorage.setItem("hub-view",\'"projects"\')' });
  const mine = l.map((s, i) => ({ ...s, n: i + 1 })).filter((s) => s.project === 'project 0' && !s.parentId && s.flag !== 'needs_you'), name = (a, b) => a.title.localeCompare(b.title);
  const R = { needs_you: 0, stuck: 1, near_full: 2, working: 3, idle: 4 }, W = (s) => (s.flag === 'needs_you' ? 0 : s.flag === 'working' ? 2 : 1);
  const by = { 'Needs you first': (a, b) => R[a.flag] - R[b.flag], 'Last activity': (a, b) => b.lastActivityAt - a.lastActivityAt, 'Fullest context': (a, b) => b.contextTokens - a.contextTokens,
    'Longest wait': (a, b) => W(a) - W(b) || (W(a) === 2 ? 0 : a.lastActivityAt - b.lastActivityAt), Oldest: (a, b) => a.startedAt - b.startedAt };
  const wrong = []; let first = '';
  for (const pin of [0, 9]) {
    if (pin) { await mark(p, pin, '/^Pin$/'); await until(p, pin, (x) => x && x.pin); }
    for (const [k, f] of Object.entries(by)) {
      await click(p, 'document.querySelector("#sort-btn")'); await pickItem(p, `/${k}/`);
      const got = (await rowsIn(p, 'project 0')).join(), want = mine.slice().sort((a, b) => (b.n === pin) - (a.n === pin) || f(a, b) || name(a, b)).map((s) => s.n).join();
      if (got !== want) wrong.push([k, pin, got, want]); if (!first) first = got;
    }
  }
  const label = await p.eval('document.querySelector("#sort-btn").getAttribute("aria-label").split(/[:.] /)[2]'), was = (await rowsIn(p, 'project 0')).join(); await p.goto('/'); const again = (await rowsIn(p, 'project 0')).join();
  return [wrong.length === 0 && mine.length > 5 && label === 'Oldest' && was === again, { wrong, first, label, same: was === again }];
});
def('G42', 'the pill "Near full" has its count; a view can be saved, opened and deleted, eight at most', async ({ open, hub }) => {
  const p = await open('/', SET()), n = hub.state.list.filter((s) => s.flag === 'near_full').length, pill = await chipIs(p, 'near');
  await click(p, 'document.querySelector(".chip[data-filter=near]")'); const only = await p.eval('[...document.querySelectorAll(".session")].every(n=>n.dataset.flag==="near_full"||n.querySelector(".session[data-flag=near_full]"))');
  await search(p, 'session'); await viewPick(p, '/^Projects/'); await click(p, 'document.querySelector("#sort-btn")'); await pickItem(p, '/^Oldest/');
  await click(p, 'document.querySelector("#sort-btn")'); await pickItem(p, '/^Save this view/'); await p.waitFor('!!document.querySelector("dialog.sheet[open] input")'); await p.type('full ones'); await p.key('Enter'); await p.waitFor('!document.querySelector("dialog[open]")');
  const look = () => p.eval('[document.querySelector(".chip[aria-pressed=true]").dataset.filter,document.querySelector("#search").value,document.querySelector("#sort-btn").getAttribute("aria-label"),document.querySelectorAll(".row-main").length].join("|")');
  const saved0 = await look(); await search(p, ''); await click(p, 'document.querySelector(".chip[data-filter=all]")'); await viewPick(p, '/^Accounts/'); await click(p, 'document.querySelector("#sort-btn")'); await pickItem(p, '/^Needs you first/'); await sleep(200); const other = await look();
  await click(p, 'document.querySelector("#sort-btn")'); await pickItem(p, '/full ones/'); await sleep(300); const back = await look();
  await click(p, 'document.querySelector("#sort-btn")'); await pickItem(p, '/^Delete a saved/'); await pickItem(p, '/full ones/'); const none = await p.eval('localStorage.getItem("hub-views")');
  await p.eval('localStorage.setItem("hub-views",JSON.stringify(Array.from({length:9},(_,i)=>({name:"v"+i,filter:"all",q:"",view:"accounts",sort:"needs"}))))'); await p.goto('/'); await click(p, 'document.querySelector("#sort-btn")');
  const full = await p.eval('((l)=>l.filter(n=>/v\\d$/.test(n.textContent)).length+"|"+l.find(n=>/Save this view/.test(n.textContent)).getAttribute("aria-disabled"))([...document.querySelectorAll("#ddmenu.on .ddi")])');
  return [pill === 'Near full ' + n && only && /^near\|session\|View. Sorted by: Oldest. Cards: Projects\|/.test(saved0) && other.startsWith('all||View. Sorted by: Needs you first. Cards: Accounts|') && back === saved0 && none === '[]' && full === '8|true', { pill, n, only, saved0, other, back, none, full }];
});
def('G43', 'an account folds to one line with its counts, stays folded, and opens for a search that matches inside', async ({ open }) => {
  const p = await open('/', SET({ reduceMotion: false })), A = inCard('Account 3'), rows = () => rowsIn(p, 'Account 3').then((r) => r.length);
  const n = await rows(); await p.eval(`${A}.scrollIntoView({block:'center'})`); await sleep(300); const moves = await p.eval(`(()=>{${A}.querySelector('.cfold').click();return document.getAnimations().length})()`), shown = await rows(); await sleep(700);
  const line = await p.eval(`((c)=>({t:c.querySelector('.csum').textContent,h:Math.round(c.querySelector('.acct-head').offsetHeight),card:c.offsetHeight,e:c.querySelector('.cfold').getAttribute('aria-expanded')}))(${A})`);
  await p.goto('/'); const kept = await rows();
  await search(p, 'session 28'); await p.waitFor(`!!${row(28)}`); const found = await rows(); await search(p, ''); await p.waitFor(`!${row(28)}.getClientRects().length`); const closed = await rows();
  await click(p, `${A}.querySelector('.cfold')`); const open2 = await rows();
  // one whose sessions all stand under "Needs you" still says how many it has
  await p.eval(`${inCard('Account 2')}.querySelector('.cfold').click()`); await sleep(700); line.up = await p.eval(`${inCard('Account 2')}.querySelector('.csum').textContent`);
  return [n > 3 && moves > 2 && shown === 0 && line.t === '8 live' && line.up === '8 live · 8 above' && line.h < 40 && line.card < 100 && line.e === 'false' && kept === 0 && found === 1 && closed === 0 && open2 === n, { n, moves, shown, line, kept, found, closed, open2 }];
});
def('F34', 'arrows, Enter, R, N and P work on the rows, and never while a field, a dialog or a menu has the keyboard', async ({ open }) => {
  const p = await open('/', SET()), at = () => p.eval('((a)=>a.classList.contains("row-main")?+a.parentNode.dataset.key.slice(-12):a.id||a.tagName)(document.activeElement)');
  const l = await p.eval("[...document.querySelectorAll('.row-main')].filter(n=>n.getClientRects().length).map(n=>+n.parentNode.dataset.key.slice(-12))"), go = async (k) => { await p.key(k); return at(); };
  const a = [await go('ArrowDown'), await go('ArrowDown'), await go('ArrowUp')]; while (await at() !== 1) await p.key('ArrowDown');
  const b = [await go('ArrowRight'), await go('ArrowDown'), await go('ArrowLeft')], closed = !(await rowsIn(p, 'Main account')).includes(6);
  await p.key('p'); const pinned = await until(p, 1, (x) => x && x.pin), stays = await at(); await p.key('p'); await until(p, 1, (x) => !x);
  await p.key('Enter'); await p.waitFor(visible('#panel')); const enter = await p.eval('document.querySelector("#panel-title").textContent');
  const r = await go('r'); await p.type('n'); await p.key('n'); await p.key('ArrowDown'); const typing = await at(); await p.key('Escape'); await p.waitFor('document.querySelector("#panel").hidden');
  const n1 = await go('n'), n2 = await go('n'); await click(p, `${li(3)}.querySelector('.more')`); const menu = [await go('n'), await p.eval('!!document.querySelector("#ddmenu.on")')]; await p.key('Escape');
  await click(p, 'document.querySelector("#gear")'); await sleep(500); await p.key('n'); const set = await p.eval('document.body.classList.contains("set-view")+"|"+/Next session that needs you/.test(document.querySelector(".set-keys").textContent)');
  return [a.join() === [l[0], l[1], l[0]].join() && b.join() === '1,6,1' && closed && pinned.pin && stays === 1 && /^Session 1 /.test(enter) && r === 'reply-text' && typing === 'reply-text' && n1 !== n2 && [2, 7, 12, 17, 22, 27, 32, 37].includes(n1) && [2, 7, 12, 17, 22, 27, 32, 37].includes(n2) && menu[1] && set === 'true|true', { a, l, b, closed, stays, enter, r, typing, n1, n2, menu, set }];
});
// text over whatever lies behind it, colours of the page only (no picture is taken)
const CONTRAST = `(sels)=>{const col=(c)=>{const f=/^color\\(srgb/.test(c),v=(c.match(/[\\d.]+(?:e-?\\d+)?/g)||[0,0,0,0]).map(Number);return [...v.slice(0,3).map(x=>f?x*255:x),v.length>3?v[3]:1]};
  const over=(a,b)=>[0,1,2].map(i=>a[i]*a[3]+b[i]*(1-a[3])).concat(1),lum=(c)=>{const v=c.slice(0,3).map(x=>{x/=255;return x<=.03928?x/12.92:((x+.055)/1.055)**2.4});return .2126*v[0]+.7152*v[1]+.0722*v[2]};
  const out={};for(const q of sels){const n=[...document.querySelectorAll(q)].find(x=>x.getClientRects().length);if(!n){out[q]=null;continue}
    const up=[];for(let e=n;e;e=e.parentElement)up.push(col(getComputedStyle(e).backgroundColor));let bg=[0,0,0,1];for(const c of up.reverse())bg=over(c,bg);
    const a=lum(over(col(getComputedStyle(n).color),bg)),b=lum(bg);out[q]=+((Math.max(a,b)+.05)/(Math.min(a,b)+.05)).toFixed(2)}return out}`;
for (const [w, ts, theme] of [[375, 100], [375, 140], [768, 100], [1280, 100], [1280, 140], [1920, 100], [375, 100, 'light'], [1280, 100, 'light']]) def('FIT@' + w + '/' + ts + (theme ? '/light' : ''), 'rows, the filter row, the marks, the panel and the quick replies fit with long texts and can be read', async ({ open, hub }) => {
  const long = 'Reworking' + 'TheWholeInventoryReplicationController'.repeat(3) + ' ', s = hub.state.list[0];
  Object.assign(s, { contextTokens: 239000, flag: 'needs_you', need: 'slow', question: long, model: 'claude-opus-5-5', plan: { done: 4, total: 7, current: long }, answeredAt: Date.now() + 60000 });
  item(hub, { text: long });
  const WAIT = ";window.__net.rules.push({m:'GET',has:'/api/sessions',before:900,times:1});window.__row=[];const T=setInterval(()=>{const n=document.querySelector('#subrow');if(n&&n.offsetHeight)window.__row.push([n.offsetHeight,Math.round(document.querySelector('main.shell').getBoundingClientRect().top)].join())},60);setTimeout(()=>clearInterval(T),6000);localStorage.setItem('hub-folded','[\"account2\"]');localStorage.setItem('hub-sort','\"wait\"')";
  const p = await open('/', { width: w, height: 800, theme: theme || 'dark', init: WAIT, settings: { reduceMotion: true, refresh: 3, textSize: ts, quick: Array.from({ length: 8 }, () => long.slice(0, 120)) } });
  // the filter row: one line, the same height before and after its counts, inside the window; marks on a row; a menu
  await p.waitFor('document.querySelector("#subrow").classList.contains("ready")');
  const bar = await p.eval('((n)=>({jump:new Set(window.__row).size,lines:new Set([...n.children].filter(x=>x.offsetWidth).map(x=>Math.round(x.getBoundingClientRect().top+x.offsetHeight/2))).size,over:n.scrollWidth-n.clientWidth,out:[...n.children].some(x=>x.offsetWidth&&(x.getBoundingClientRect().left<0||x.getBoundingClientRect().right>innerWidth)),chips:n.querySelector(".chips").clientWidth>120}))(document.querySelector("#subrow"))');
  const post = (i, m) => p.eval(`fetch('/api/auth/state').then(r=>r.json()).then(s=>fetch('/api/sessions/${hub.uid(i)}/marks',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':s.csrfToken},body:${JSON.stringify(JSON.stringify(m))}})).then(r=>r.status)`);
  await post(1, { pin: true, name: long.slice(0, 80), tag: 'pink', note: long.repeat(3), remindAt: Date.now() + 200 }); await post(11, { hide: 'change' });
  await p.waitFor('!!document.querySelector(".hid-line:not([hidden])")&&[...document.querySelectorAll(".due")].some(n=>!n.hidden)', 12000); await click(p, 'document.querySelector(".hid-line:not([hidden])")');
  const seen1 = await p.eval(`(${CONTRAST})(['.csum','.hid-line','.badge.due','.session.dim .title','.session.dim .act','.session.dim .flag','#sort-btn','.mk'])`);
  await click(p, 'document.querySelector("#sort-btn")'); const seen2 = await p.eval(`(${CONTRAST})(['#ddmenu .ddh','#ddmenu .ddi'])`), menuFits = await p.eval('((r)=>r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight)(document.querySelector("#ddmenu").getBoundingClientRect())'); await p.key('Escape');
  const over = 'document.scrollingElement.scrollWidth-document.scrollingElement.clientWidth';
  const page = await p.eval(over), rows = await p.eval('[...document.querySelectorAll(".row-main")].filter(n=>n.getClientRects().length&&n.scrollWidth>n.clientWidth+1).length');
  // (these texts leave no room for the messages: what stands over them is one line first, which opens; with the steps open they alone show)
  const cutIn = (list) => p.eval(`${JSON.stringify(list)}.filter(q=>{const n=document.querySelector(q);return !n.getClientRects().length||n.scrollWidth>n.clientWidth+1&&!(q==="#quick"&&getComputedStyle(n).flexWrap==="nowrap"&&n.classList.contains("ovf"))})`); // (the quick replies are one line that scrolls sideways, its end faded: look-4, 4 and 5, look-5, 1)
  await openRow(p, 1); await p.waitFor('!!document.querySelector(".take")'); await sleep(300); const panel = await cutIn(['#panel', '.panel-head', '.panel-body', '#reply-form']), folded = await about(p); panel.push(...await cutIn(['#panel-marks', '#panel-full', '.pfacts', '#panel-outbox'])); // (look-7: the replies that wait are in what the line opens, the quick replies are there while the box is written in)
  await p.eval('document.querySelector("#reply-text").focus()'); await sleep(150); panel.push(...await cutIn(['#quick', '#reply-form'])); await p.eval('document.activeElement.blur()'); await sleep(150);
  const seen3 = await p.eval(`(${CONTRAST})(['#pm-line','#pm-note','#pm-due','#panel-more'])`), low = Object.entries({ ...seen1, ...seen2, ...seen3 }).filter(([k, v]) => v === null || v < (k === '.mk' ? 3 : 4.5));
  await click(p, 'document.querySelector("#steps-toggle")'); await p.waitFor('document.querySelectorAll("#steps-list [data-status]").length===7'); panel.push(...await cutIn(['.pfacts', '#steps-list']));
  const seen = await p.eval('document.querySelector(".panel-body").clientHeight'), msgs = await p.eval('document.querySelector("#msgs").offsetHeight');
  await click(p, 'document.querySelector("#gear")'); await p.waitFor(visible('.quick-card'));
  const set = await p.eval(over + '+[...document.querySelectorAll(".quick-card,.quick-card *")].filter(n=>n.tagName!=="INPUT"&&n.getClientRects().length&&n.scrollWidth>n.clientWidth+1).length');
  const good = bar.jump === 1 && bar.lines === 1 && bar.over <= 0 && !bar.out && bar.chips && menuFits && low.length === 0;
  return [good && page <= 1 && rows === 0 && panel.length === 0 && seen > 200 && msgs >= 150 && set <= 1, { low, bar, menuFits, page, rows, panel, folded, seen, msgs, set }];
});

// ---------- reading a session
const talk = (n, f = (i) => 'Answer number ' + i) => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: f(i), at: 1700000000000 + i * 60000 }));
const keysIn = (p) => p.eval('[...document.querySelectorAll("#msgs .msg")].filter(n=>n.getClientRects().length).map(n=>n.querySelector(".msg-t").textContent)');
const F3K = String.fromCharCode(96).repeat(3), TICK = String.fromCharCode(96);
const MD = ['# Big title', 'Some **bold words**, *slanted* and ' + TICK + 'inline_code()' + TICK + ', snake_case_name, 2*3*4, __init__ and D:\\claude\\_x\\*.js.', '', '- one', '- two', '  - inside two', '- three', '', '3. third', '4. fourth', '', '> a quote', '> goes on', '', '| Name | Two | Three | Count |', '|:---|---|---|---:|', '| ' + ('wide '.repeat(30) + ' | ').repeat(3) + '12 |', '', '---', '', F3K + 'js', 'const a = "' + 'x'.repeat(200) + '"; // **not bold**', F3K, 'See [the docs](https://example.invalid/a_b_c) and [x](javascript:alert(1)) [y](javascript:void)'].join('\n');
const ALLOWED = 'DIV,P,H4,H5,H6,STRONG,EM,CODE,PRE,UL,OL,LI,BLOCKQUOTE,TABLE,THEAD,TBODY,TR,TH,TD,HR,SPAN,BUTTON';
// page side: which elements and attributes a text became
const ODD = `(root)=>{const ok=new Set('${ALLOWED}'.split(',')),at=new Set(['hidden','class','type','title','start','data-al','tabindex','role','aria-label','aria-expanded']);return [...root.querySelectorAll('*')].flatMap(n=>[...(ok.has(n.tagName)?[]:[n.tagName]),...[...n.attributes].filter(a=>!at.has(a.name)).map(a=>n.tagName+' '+a.name)])}`;
def('G18', 'messages show their formatting, never HTML out of the text or a link, and hostile text stays quick', async ({ open, hub }) => {
  const evil = '<script>window.__pwn=1</script><img src=x onerror="window.__pwn=2"> <a href="javascript:window.__pwn=3">a</a> [go](javascript:alert(1)) ![pic](https://example.invalid/p.png)\n<b>html</b>\n' + F3K + '\n<iframe src=x></iframe> never closed';
  hub.state.history = [{ role: 'user', text: evil, at: 1700000000000 }, { role: 'assistant', text: MD, at: 1700000060000 }, { role: 'tool', text: '**as it is** ' + TICK + 'x' + TICK, at: 1700000120000 }, { role: 'peer', from: 'Worker', text: '**from** a peer', at: 1700000180000 }];
  const p = await open('/', SET());
  await openRow(p, 1);
  const r = await p.eval(`(()=>{const m=[...document.querySelectorAll('#msgs .msg-t')],q=(s)=>[...m[1].querySelectorAll(s)].map(n=>n.textContent),odd=${ODD};
    const pre=m[1].querySelector('pre'),tbl=m[1].querySelector('.tbl');
    return {h:q('h4').join(),strong:q('strong').join(),em:q('em').join(),code:q('p code').join(),top:m[1].querySelectorAll(':scope>ul>li').length,inner:q('ul ul li').join(),start:m[1].querySelector('ol').getAttribute('start'),ol:q('ol li').join(),quote:q('blockquote').join().replace(/\\s+/g,' '),th:q('th').join(),td:q('td').length,al:m[1].querySelector('td:last-child').dataset.al,hr:q('hr').length,lang:q('.code-h span').join(),kept:/\\/\\/ \\*\\*not bold\\*\\*/.test(pre.textContent)&&!pre.querySelector('strong'),
      preScroll:pre.scrollWidth>pre.clientWidth,tblScroll:tbl.scrollWidth>tbl.clientWidth,wide:[...document.querySelectorAll('#msgs,#msgs .msg,#msgs .msg-t')].filter(n=>n.scrollWidth>n.clientWidth+1).length,
      text:['snake_case_name','2*3*4','__init__','D:\\\\claude\\\\_x\\\\*.js','the docs (https://example.invalid/a_b_c)','y (javascript:void)'].filter(t=>!m[1].textContent.includes(t)),
      tool:m[2].textContent+m[2].children.length,peer:m[3].querySelector('strong').textContent,evil:m[0].textContent.includes('<script>window.__pwn=1</script><img src=x onerror="window.__pwn=2">')&&m[0].textContent.includes('![pic](https://example.invalid/p.png)')&&m[0].querySelector('pre').textContent==='<iframe src=x></iframe> never closed',
      odd:[...odd(((c)=>{c.querySelectorAll('.msg-pass').forEach(n=>n.remove());return c})(document.querySelector('#msgs').cloneNode(true)))].filter(x=>x!=='TIME'&&!/^(P|DIV) (data|id)/.test(x))}})()`);
  await p.eval('void (navigator.clipboard.writeText=async(t)=>{window.__clip=t})');
  await click(p, 'document.querySelectorAll("#msgs .msg")[1].querySelector(".code .copy")'); await sleep(100);
  const clip = await p.eval('window.__clip');
  // 200,000 characters each, made to be slow for a parser that looks back or ahead too often
  const slow = await p.eval(`(async()=>{const {formatted}=await import('/js/format.js'),odd=${ODD},T=String.fromCharCode(96),N=200000,out={};
    const bad={stars:'*a ',pairs:'*a* ',bold:'**a **b *c ',deep:'**a *b ',ticks:T+'a '+T+T+'b ',grow:null,open:'[a](',brack:'[',links:'[a](b) ',quotes:null,items:'- a\\n',steps:null,cells:'|',table:null,wide:null,fences:T+T+T+'\\n',spaces:' ',hash:null,under:'_a__b_ ',slash:'\\\\*',lines:'\\n',html:'<img src=x onerror=1>',tabs:'\\t- x\\n',rule:'- ',blanks:null};
    const own={grow:Array.from({length:630},(_,i)=>T.repeat(i+1)).join(' '),quotes:'>'.repeat(N),steps:Array.from({length:600},(_,i)=>' '.repeat(i)+'- x').join('\\n'),table:'|a|b|\\n|-|-|\\n'+'|x|y|\\n'.repeat(N/6),wide:'|a'.repeat(25000)+'|\\n'+'|-'.repeat(25000)+'|\\n'+'|\\n'.repeat(50000),hash:'# '+'# '.repeat(N/2),blanks:'- a\\n'+'\\n   \\n'.repeat(N/6)+'  b'};
    for(const k in bad){const t=(own[k]||bad[k].repeat(Math.ceil(N/bad[k].length))).slice(0,N),a=performance.now(),n=formatted(t),ms=performance.now()-a;let d=0;for(let x=n;x;x=x.lastElementChild)d++;out[k]={ms:Math.round(ms),els:n.querySelectorAll('*').length,d,odd:odd(n).length}}return out})()`);
  const worst = Object.entries(slow).sort((a, b) => b[1].ms - a[1].ms)[0], most = Math.max(...Object.values(slow).map((x) => x.els)), deep = Math.max(...Object.values(slow).map((x) => x.d));
  const pwn = await p.eval('window.__pwn||0'), parts = ['.md .url', '.code-h span', '.md blockquote p', '.md h4', '.tbl td', '.only', '#find-btn', '#find-note', '.msgs-top .muted'];
  await click(p, 'document.querySelector("#find-btn")'); await p.waitFor(visible('#find-note'));
  const look = async () => Object.entries(await p.eval(`(${CONTRAST})(${JSON.stringify(parts)})`)).filter(([, v]) => v === null || v < 4.5), low = await look();
  await p.eval('document.documentElement.classList.add("light")'); await sleep(300); low.push(...await look());
  const good = r.h === 'Big title' && r.strong === 'bold words' && r.em === 'slanted' && r.code === 'inline_code()' && r.top === 3 && r.inner === 'inside two' && r.start === '3' && r.ol === 'third,fourth' && r.quote === 'a quote goes on' && r.th === 'Name,Two,Three,Count' && r.td === 4 && r.al === 'right' && r.hr === 1 && r.lang === 'js' && r.kept && r.preScroll && r.tblScroll && r.wide === 0 && !r.text.length && r.tool === '**as it is** ' + TICK + 'x' + TICK + '0' && r.peer === 'from' && r.evil && !r.odd.length;
  return [good && /^const a = "x{200}"; \/\/ \*\*not bold\*\*$/.test(clip) && !pwn && !low.length && worst[1].ms < 1000 && most < 9000 && deep < 30 && Object.values(slow).every((x) => !x.odd), { low, worst, most, deep, pwn, clip: String(clip).slice(0, 12), ...r }];
});
def('G19', 'a shortened message opens whole in place, stays open through polls and closes again', async ({ open, hub }) => {
  const whole = 'Start of it. ' + 'word '.repeat(1500) + '**the end**';
  hub.state.history = [...talk(4), { role: 'assistant', text: whole.slice(0, 200) + '…', whole, at: 1700001000000 }];
  const p = await open('/', SET());
  await openRow(p, 1);
  const btns = await p.eval('document.querySelectorAll("#msgs .msg-more").length'), last = '[...document.querySelectorAll("#msgs .msg")].find(n=>/Start of it/.test(n.textContent))';
  const asked = () => p.eval('window.__net.log.filter(x=>x.url.includes("/message?key=")).length');
  await click(p, last + '.querySelector(".msg-more")');
  const opened = await p.waitFor(last + '.querySelector("strong")&&' + last + '.querySelector("strong").textContent==="the end"');
  hub.state.history = [...hub.state.history, { role: 'assistant', text: 'one more', at: 1700001100000 }];
  await p.waitFor('/one more/.test(document.querySelector("#msgs").textContent)', 9000);
  const st = () => p.eval(`((n)=>({open:n.classList.contains('whole'),btn:n.querySelector('.msg-more').textContent,exp:n.querySelector('.msg-more').getAttribute('aria-expanded'),len:n.querySelector('.msg-t').textContent.length,inner:n.querySelector('.msg-t').scrollHeight-n.querySelector('.msg-t').clientHeight}))(${last})`);
  const kept = await st();
  await click(p, last + '.querySelector(".msg-more")'); const shutS = await st();
  await click(p, last + '.querySelector(".msg-more")'); const re = await st(), n = await asked();
  // one that is gone from the history says so and stays short
  await click(p, last + '.querySelector(".msg-more")'); await shut(p); await openRow(p, 1);
  await rule(p, { m: 'GET', has: '/message?key=', status: 404, body: { error: 'unknown_message' } });
  await click(p, last + '.querySelector(".msg-more")'); const said = await toastSays(p, '/no longer in the history/'), after = await st();
  return [btns === 1 && opened && kept.open && kept.btn === 'Show less' && kept.exp === 'true' && kept.len === whole.length - 4 && kept.inner <= 1 && !shutS.open && shutS.btn === 'Show all' && shutS.len === 201 && re.open && n === 1 && said && !after.open && after.btn === 'Show all', { btns, opened, kept, shutS, re: re.open, n, said, after }];
});
def('G20', '"Only the answers" leaves out tool lines and messages between sessions, and is remembered', async ({ open, hub }) => {
  const other = [{ role: 'tool', text: 'ran a thing', at: 1700000500000 }, { role: 'peer', from: 'Worker', text: 'hello there', at: 1700000510000 }];
  hub.state.history = [...talk(2), ...other];
  const p = await open('/', SET());
  await openRow(p, 1);
  const sw = 'document.querySelector("#only-answers")', all = (await keysIn(p)).length;
  await click(p, sw); const only = await keysIn(p), on = await p.eval(sw + '.getAttribute("aria-checked")');
  await p.goto('/'); await openRow(p, 1); const kept = (await keysIn(p)).length;
  hub.state.history = [...other]; await shut(p); await openRow(p, 1);
  const none = await p.eval('document.querySelector("#msgs").innerText');
  await click(p, sw); const back = (await keysIn(p)).length;
  return [all === 4 && only.join() === 'Answer number 0,Answer number 1' && on === 'true' && kept === 2 && /Only tool lines and messages between sessions here/.test(none) && back === 2, { all, only, on, kept, none, back }];
});
def('F13', 'earlier messages load above without moving what is being read, and stay through polls', async ({ open, hub }) => {
  hub.state.history = talk(100, (i) => 'Answer number ' + i + '. ' + 'More words to fill the line. '.repeat(i % 5));
  const p = await open('/', SET());
  await openRow(p, 1);
  const n0 = (await keysIn(p)).length, end = await p.eval('((n)=>n.scrollHeight-n.scrollTop-n.clientHeight)(document.querySelector("#msgs"))');
  const btn = byText('document.querySelector("#msgs")', '/^Load earlier$/');
  // read from the third message on, its start a little above the edge
  const third = '[...document.querySelectorAll("#msgs .msg")].find(n=>/number 72\\./.test(n.textContent))', y = () => p.eval(`(${third}).getBoundingClientRect().top`);
  await p.eval(`{const l=document.querySelector('#msgs');l.scrollTop+=(${third}).getBoundingClientRect().top-l.getBoundingClientRect().top+9}`);
  const y0 = await y(); await click(p, btn); await p.waitFor('document.querySelectorAll("#msgs .msg").length===80'); const y1 = await y();
  hub.state.history = [...hub.state.history, { role: 'assistant', text: 'brand new', at: 1700009000000 }];
  await p.waitFor('/brand new/.test(document.querySelector("#msgs").textContent)', 9000);
  const y2 = await y(), n2 = (await keysIn(p)).length;
  // more came between two reads than one page holds: what lies between is there too
  hub.state.history = [...hub.state.history, ...Array.from({ length: 70 }, (_, i) => ({ role: 'tool', text: 'late ' + i, at: 1700009100000 + i }))];
  await p.waitFor('/late 69/.test(document.querySelector("#msgs").textContent)', 9000); const n3 = (await keysIn(p)).length, y3 = await y();
  // three empty pages are passed over by themselves
  hub.state.holes = 3; await click(p, btn); await p.waitFor('/Start of this session/.test(document.querySelector("#msgs").innerText)'); const l4 = await keysIn(p), y4 = await y(), left = await p.eval('!!' + btn);
  // more than five: the button comes back
  await shut(p); await openRow(p, 1); hub.state.holes = 9; await click(p, btn); const said = await p.waitFor('/Nothing in the last stretch/.test(document.querySelector("#msgs").innerText)'), holes = hub.state.holes, again = await p.eval('!!' + btn);
  await click(p, btn); await p.waitFor('document.querySelectorAll("#msgs .msg").length>30'); const n5 = (await keysIn(p)).length;
  // a hub from before this: no keys and no `older`, and the list is as it was
  await shut(p); await rule(p, { m: 'GET', has: '/messages', status: 200, body: { messages: [{ role: 'user', text: 'old one', at: 1700000000000, cut: true }, { role: 'tool', text: 'old two', at: 1700000060000 }] } }); await openRow(p, 1);
  const old = await p.eval('[...document.querySelector("#msgs").children].map(n=>n.className+":"+n.querySelectorAll(".msg-more").length).join()');
  const still = [y1, y2, y3, y4].every((v) => Math.abs(v - y0) <= 1), order = l4.slice(0, 100).every((t, i) => t.startsWith('Answer number ' + i + '.')) && new Set(l4).size === 171;
  return [n0 === 30 && end < 2 && still && n2 === 81 && n3 === 151 && l4.length === 171 && order && !left && said && holes === 3 && again && n5 === 80 && old === 'msg user:0,msg tool:0', { n0, end, y: [y0, y1, y2, y3, y4], n2, n3, n4: l4.length, order, left, said, holes, again, n5, old }];
});
def('G25', 'Ctrl+F finds in the loaded messages: marked, counted, walked through; Esc closes only the search', async ({ open, hub }) => {
  hub.state.history = talk(60, (i) => (i % 10 === 5 ? 'Here the shop **scr**een is ' + i : i === 58 ? F3K + '\n' + 'z'.repeat(300) + ' shop screen\n' + F3K : 'Nothing ' + i + '\nline'.repeat(12)));
  const p = await open('/', SET());
  await openRow(p, 1);
  const nodes = () => p.eval('document.querySelectorAll("#msgs .msg-t *").length'), before = await nodes();
  await p.key('f', { modifiers: 2 }); await p.waitFor(visible('#find-text')); const focus = await p.eval('document.activeElement.id');
  await p.type('SHOP Screen');
  const say = () => p.eval('document.querySelector("#find-count").textContent'), first = await say(), note = await p.eval('document.querySelector("#find-note").textContent');
  const look = () => p.eval(`(()=>{const h=[...CSS.highlights.get('hub-find-now')][0],r=document.createRange();r.setStart(h.startContainer,h.startOffset);r.setEnd(h.endContainer,h.endOffset);const b=r.getBoundingClientRect(),l=document.querySelector('#msgs').getBoundingClientRect();let n=h.startContainer.parentElement.closest('pre');const q=n?n.getBoundingClientRect():l;return {t:r.toString(),all:CSS.highlights.get('hub-find').size,seen:b.top>=l.top-1&&b.bottom<=l.bottom+1&&b.left>=q.left-1&&b.right<=q.right+1}})()`);
  const l1 = await look(); await p.key('Enter'); const s2 = await say(), l2 = await look(); await p.key('Enter', { modifiers: 8 }); await p.key('Enter', { modifiers: 8 }); const s3 = await say(), l3 = await look();
  // earlier ones: more to find, the one looked at stays
  await click(p, 'document.querySelector("#find-older")'); await p.waitFor('/^\\d+ of 7$/.test(document.querySelector("#find-count").textContent)'); const s4 = await say(), l4 = await look();
  hub.state.history = [...hub.state.history, { role: 'assistant', text: 'the shop screen again', at: 1700009000000 }]; await p.waitFor('/ of 8$/.test(document.querySelector("#find-count").textContent)', 9000); const s5 = await say();
  await p.eval('{const n=document.querySelector("#find-text");n.value="no such words";n.dispatchEvent(new Event("input"))}'); const none = await say();
  const same = (await nodes()) - before; // (only the nodes of the 31 messages that came)
  await p.eval('document.querySelector("#msgs").focus()'); await p.key('Escape'); const shut1 = await p.eval(`[${visible('#find')},${visible('#panel')},CSS.highlights.has('hub-find')].join()`);
  await p.key('Escape'); await p.waitFor('document.querySelector("#panel").hidden'); const shut2 = await p.eval(visible('#panel'));
  const marks = await p.eval('document.querySelectorAll("#msgs mark").length');
  // a narrow window, large text: nothing sticks out, and one tap away from all of it
  const narrow = async (w, h, textSize) => { const q = await open('/', { ...SET({ textSize }), width: w, height: h }); await openRow(q, 1); await click(q, 'document.querySelector("#find-btn")'); await q.waitFor(visible('#find-older')); await q.type('shop'); return q.eval('[...document.querySelectorAll("#panel,#find,#find *,.panel-body,.msgs-bar,.msgs-bar *,#msgs,.msgs-top")].filter(n=>n.getClientRects().length&&(n.scrollWidth>n.clientWidth+1&&!/^(INPUT|SPAN)$/.test(n.tagName)&&!n.matches(".only,.sw")||n.getBoundingClientRect().right>innerWidth+1)).map(n=>n.id||n.className).join()'); };
  const out = [await narrow(360, 700, 140), await narrow(375, 500, 100), await narrow(1280, 500, 140)].join('|');
  return [focus === 'find-text' && /^\d of 4$/.test(first) && /30 loaded messages/.test(note) && [l1, l2, l3, l4].every((l) => /^shop screen$/i.test(l.t) && l.seen) && l1.all === 4 && l4.all === 7 && new Set([first, s2, s3]).size === 3 && +s4.split(' ')[0] === +s3.split(' ')[0] + 3 && s5 === s4.replace('7', '8') && none === 'Not found' && same > 0 && marks === 0 && out === '||' && shut1 === 'false,true,false' && !shut2, { focus, first, note, l1, s2, l2, s3, l3, s4, l4, s5, none, out, shut1, shut2 }];
});
def('G26', 'the open session is in the address: a link opens it, Back stays as it was, an ended one says so', async ({ open, hub }) => {
  const p = await open('/#s=' + hub.uid(3), SET());
  const title = () => p.eval('document.querySelector("#panel").hidden?"":document.querySelector("#panel-title").textContent+"|"+document.querySelector("#panel-sub").textContent'), hash = () => p.eval('location.hash');
  await p.waitFor(msgsIn); const t1 = await title(), len = await p.eval('history.length');
  await click(p, row(2)); await sleep(200); const h2 = await hash();
  await shut(p); const h3 = await hash(), len2 = await p.eval('history.length');
  await p.eval('void (location.hash="#s=' + hub.uid(5) + '")'); await p.waitFor(visible('#panel')); const t4 = await title();
  await p.eval('void (location.hash="#s=gone-for-good")'); await p.waitFor('/Session ended/.test(document.querySelector("#panel-title").textContent)'); const t5 = await title();
  await p.eval('void (navigator.clipboard.writeText=async(t)=>{window.__clip=t})');
  await mark(p, 2, '/^Copy link$/'); await sleep(100); const c1 = await p.eval('window.__clip');
  await openRow(p, 2); await click(p, 'document.querySelector("#panel-more")'); await p.eval('window.__clip=""'); await pickItem(p, '/^Copy link$/'); await sleep(100); const c2 = await p.eval('window.__clip');
  // another tab and back: the address says it again
  await loaded4(p); await goTab(p, 'Usage'); await p.waitFor('location.pathname==="/usage.html"'); const hu = await hash(); await goTab(p, 'Board'); await p.waitFor('location.pathname==="/"'); await sleep(300); const h6 = await hash();
  // signed out: the link leads to the sign-in page and is kept there; signed in, it opens
  const q = await open('/login.html', { ...SET(), cookie: false }); await q.eval(`void location.assign('/#s=${hub.uid(4)}')`); const kept = await q.waitFor(`location.pathname==='/login.html'&&location.hash==='#s=${hub.uid(4)}'`, 9000);
  await q.s('Network.setCookie', { name: 'hub_session', value: hub.control.token, url: hub.url, httpOnly: true, sameSite: 'Strict' }); await q.eval('void location.reload()'); const led = await q.waitFor(`location.pathname==='/'&&!document.querySelector('#panel').hidden`, 15000);
  const link = hub.url + '/#s=' + hub.uid(2);
  return [/^Session 3 /.test(t1) && h2 === '#s=' + hub.uid(2) && h3 === '' && len2 === len && /^[^|]+\|project 0 · Account 5/.test(t4) && /^Session ended\|Session ended: it is no longer running/.test(t5) && c1 === link && c2 === link && hu === '' && h6 === '#s=' + hub.uid(2) && kept && led, { t1, h2, h3, len, len2, t4, t5, c1, c2, hu, h6, kept, led }];
});
def('F24', 'the loaded conversation can be copied or saved as a text file', async ({ open, hub }) => {
  hub.state.history = [...talk(40), { role: 'tool', text: 'ran a thing', at: 1700009000000 }, { role: 'peer', from: 'Worker 7', text: 'hello **there**', at: 1700009060000 }, { role: 'assistant', text: 'a short sta…', whole: 'a short start and its rest', at: 1700009120000 }];
  const p = await open('/', SET()), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ui-dl-'));
  try {
    await p.s('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dir });
    await p.eval('void (navigator.clipboard.writeText=async(t)=>{window.__clip=t})');
    await openRow(p, 1);
    const pick = async (re) => { await click(p, 'document.querySelector("#panel-more")'); await pickItem(p, re); };
    await pick('/^Copy conversation$/'); await p.waitFor('!!window.__clip'); const t = await p.eval('window.__clip');
    await pick('/^Save as text/'); let f = [];
    for (let i = 0; i < 60 && !(f = fs.readdirSync(dir).filter((x) => x.endsWith('.txt'))).length; i++) await sleep(100);
    const file = f.length ? fs.readFileSync(path.join(dir, f[0]), 'utf8') : '', body = (x) => x.slice(x.indexOf('\n\n'));
    await click(p, 'document.querySelector("#only-answers")'); await p.eval('window.__clip=""'); await pick('/^Copy conversation$/'); await p.waitFor('!!window.__clip'); const only = await p.eval('window.__clip');
    // the hub's own window refuses downloads: saving is off there, copying is not
    await p.eval('void (window.pywebview={})'); await click(p, 'document.querySelector("#panel-more")'); await p.waitFor('!!document.querySelector("#ddmenu.on")');
    const own = await p.eval('[...document.querySelectorAll("#ddmenu .ddi")].filter(n=>/conversation|Save/.test(n.textContent)).map(n=>n.lastChild.textContent+(n.hasAttribute("aria-disabled")?" off":"")).join("|")');
    const good = /^Session 1 build the shop screen\nMain account · project 0\n\d{4}-\d\d-\d\d \d{1,2}:\d\d [AP]M · 30 messages · earlier ones were not loaded\n\n/.test(t) && /\d{4}-\d\d-\d\d \d{1,2}:\d\d [AP]M {2}User\nAnswer number 14\n\n/.test(t) && !/number 11\b/.test(t) && /  Tool\nran a thing\n\n/.test(t) && /  From Worker 7\nhello \*\*there\*\*\n\n/.test(t) && /a short sta…\n\(shortened\)\n$/.test(t);
    return [good && f.length === 1 && /^Session 1 build the shop screen \d{4}-\d\d-\d\d \d{1,2}\.\d\d [AP]M\.txt$/.test(f[0]) && body(file) === body(t) && !/ran a thing|Worker 7/.test(only) && /only the answers/.test(only) && own === 'Copy conversation|Save as text: only in a browser off', { good, f, same: body(file) === body(t), own, t: good ? '' : t.slice(0, 300) }];
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// "Tokens" on the Usage tab (public/js/tokens.js) with invented figures: K1 to K8
const tkRow = (id, label, o, more = {}) => ({ id, label, input: o * 2, output: o, cacheWrite: o * 30, cacheRead: 9e9 / (o || 1), replies: 3, ...more });
const tkRange = (k) => { const accounts = [tkRow('main', 'Main account', 5e6 * k), tkRow('account3', 'Account 3', 7e6 * k), tkRow('unknown', 'Unknown account', 950)];
  return { total: { input: 1234 * k, output: 23456789 * k, cacheWrite: 5e8 * k, cacheRead: 9876543210 * k, replies: 40 * k }, accounts,
    projects: Array.from({ length: 60 }, (_, i) => tkRow('p' + i, i ? 'project ' + i : '<img src=x onerror="window.__xss=1">', (60 - i) * 1000 * k, { folder: 'D:\\work\\p' + i })), models: [tkRow('m1', 'claude-opus-5-6', 1e6 * k), tkRow('m2', 'claude-sonnet-5-6', 2e6 * k)] }; };
const TK0 = { total: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, replies: 0 }, accounts: [], projects: [], models: [] };
const tkBody = (state = {}, more = {}) => ({ state: { phase: 'idle', filesDone: 9, files: 9, bytesDone: 9e9, bytes: 9e9, countedBackTo: null, unread: 0, first: false, countedAt: 1, restarted: null, ...state }, completeSince: '2026-11-22', today: '2026-12-22', ranges: { today: tkRange(1), week: tkRange(4), all: tkRange(9) }, ...more });
const tkRule = async (p, body, status = 200) => { await noRules(p); await rule(p, { m: 'GET', has: '/api/tokens', status, body }); };
const tkOpen = async (open, body, o = {}, status = 200) => { const p = await open('/usage.html', o); await tkRule(p, body, status); await click(p, SEG('tokens')); await p.waitFor(status === 200 ? '!/Loading/.test(document.querySelector("#tk-empty").textContent)||!document.querySelector("#tk-table").hidden' : '!!document.querySelector("#tk-status").textContent'); await sleep(300); return p; };
const SEG = (v) => `document.querySelector('main[data-view="usage"] .seg-b[data-v="${v}"],main.ushell .seg-b[data-v="${v}"]')`;
const TK = `({rows:[...document.querySelectorAll('.toks tbody tr')].map(r=>[...r.children].map(c=>c.textContent)),sums:[...document.querySelectorAll('.tk-sum b')].map(b=>b.textContent),sort:[...document.querySelectorAll('.toks thead [aria-sort]')].map(t=>t.dataset.k+' '+t.getAttribute('aria-sort')).join(),head:document.querySelector('.toks thead th').textContent,note:document.querySelector('#tk-note').textContent,empty:document.querySelector('#tk-empty').hidden?'':document.querySelector('#tk-empty').textContent,status:document.querySelector('#tk-status').textContent,over:(()=>{const s=document.getElementById('scroller')||document.scrollingElement;return [s.scrollHeight-s.clientHeight,s.scrollWidth-s.clientWidth].map(n=>Math.max(0,n))})()})`;

def('K1', 'the switch leaves Limits as it was and comes back to it, also after another tab; it works by keyboard and says which is on', async ({ open }) => {
  const p = await open('/usage.html', { height: 800 }); await tkRule(p, tkBody());
  const tiles = '[...document.querySelectorAll(".utile")].map(n=>{const r=n.getBoundingClientRect();return [n.dataset.key,r.left,r.top,r.width,r.height].join()}).join("|")';
  const asked0 = await p.eval('window.__net.log.filter(x=>x.url.includes("/api/tokens")).length');
  await click(p, '[...document.querySelectorAll(".dtoggle")][1]'); await sleep(300);
  const before = await p.eval(tiles);
  await p.eval(`${SEG('limits')}.focus()`); for (let i = 0; i < 3; i++) await p.key('Tab'); // past Resets and History
  const at = await p.eval('document.activeElement.dataset.v+" "+document.activeElement.parentNode.getAttribute("role")+" "+document.activeElement.parentNode.getAttribute("aria-label")');
  await p.key(' '); await p.waitFor(visible('#tk-table')); await sleep(300);
  const on = await p.eval(`({t:${SEG('tokens')}.getAttribute('aria-pressed'),l:${SEG('limits')}.getAttribute('aria-pressed'),tiles:${visible('#ucards')},all:${visible('#usage-all')},focus:document.activeElement.dataset.v})`);
  await goTab(p, 'Devices'); await sleep(400); await goTab(p, 'Usage'); await sleep(600);
  const kept = await p.eval(visible('#tk-table'));
  await p.eval(`${SEG('tokens')}.focus()`); for (let i = 0; i < 3; i++) await p.s('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 }); await p.key('Enter'); await sleep(500);
  const after = await p.eval(tiles), back = await p.eval(`({l:${SEG('limits')}.getAttribute('aria-pressed'),tok:${visible('#tk-bar')}})`);
  return [asked0 === 0 && at === 'tokens group What to show' && on.t === 'true' && on.l === 'false' && !on.tiles && !on.all && on.focus === 'tokens' && kept && after === before && back.l === 'true' && !back.tok, { asked0, at, on, kept, same: after === before, back }];
});
def('K2', 'time, grouping and sorting change the figures and the table; the four kinds stay apart', async ({ open }) => {
  const p = await tkOpen(open, tkBody());
  const a = await p.eval(TK); await click(p, SEG('week')); await click(p, SEG('models')); await sleep(200); const b = await p.eval(TK);
  await click(p, SEG('accounts')); await click(p, 'document.querySelector(".toks thead [data-k=cacheRead] button")'); await sleep(150); const c = await p.eval(TK);
  await click(p, 'document.querySelector(".toks thead [data-k=cacheRead] button")'); await sleep(150); const d = await p.eval(TK);
  await click(p, 'document.querySelector(".toks thead [data-k=label] button")'); await sleep(150); const e = await p.eval(TK);
  const names = (x) => x.rows.map((r) => r[0]).join(), exact = await p.eval('document.querySelectorAll(".tk-sum b")[1].title');
  return [a.sums.join() === '1.2K,23.5M,500M,9.9B' && a.sort === 'output descending' && names(a) === 'Account 3,Main account,Unknown account' && a.rows[0].join() === 'Account 3,14M,7M,210M,1.3K'
    && b.head === 'Model' && names(b) === 'claude-sonnet-5-6,claude-opus-5-6' && b.sums[1] === '93.8M' && c.sort === 'cacheRead descending' && names(c) === 'Unknown account,Main account,Account 3' && d.sort === 'cacheRead ascending' && names(d) === 'Account 3,Main account,Unknown account'
    && e.sort === 'label ascending' && names(e) === 'Account 3,Main account,Unknown account' && exact === '93,827,156' && /complete since .*22.*not a share of your plan limit/.test(a.note), { a, b: names(b), c: names(c), d: names(d), e: names(e), exact }];
});
def('K3', 'the first count shows how far it is and from which day on it is complete, and goes when it is done', async ({ open }) => {
  const p = await tkOpen(open, tkBody({ phase: 'first', first: true, filesDone: 3412, files: 18031, bytesDone: 27e9, bytes: 108e9, countedBackTo: '2026-12-20' }, { completeSince: null }));
  const a = await p.eval('({t:document.querySelector("#tk-ptext").textContent,now:document.querySelector("#tk-meter").getAttribute("aria-valuenow"),w:document.querySelector("#tk-meter i").style.width,rows:document.querySelectorAll(".toks tbody tr").length})');
  const over = (await p.eval(TK)).over;
  await tkRule(p, tkBody()); const gone = await p.waitFor(`!${visible('#tk-prog')}`, 9000);
  await tkRule(p, tkBody({ phase: 'listing', first: true, files: 120 }, { completeSince: null, ranges: { today: TK0, week: TK0, all: TK0 } })); await click(p, SEG('limits')); await click(p, SEG('tokens')); await p.waitFor(visible('#tk-prog'));
  const l = await p.eval(`({t:document.querySelector("#tk-ptext").textContent,m:${visible('#tk-meter')}})`), e = await p.eval(TK);
  return [/3,412 of 18,031 histories, 27 GB of 108 GB\. Complete from .*20/.test(a.t) && a.now === '25' && a.w === '25%' && a.rows === 3 && gone && /looking for histories.*120 so far/.test(l.t) && !l.m && /Nothing counted yet/.test(e.empty) && !/since/.test(e.note) && over[1] === 0, { a, gone, l, empty: e.empty, over }];
});
def('K4', 'the unknown account is named and explained; names are shown as text', async ({ open }) => {
  const p = await tkOpen(open, tkBody());
  const tip = await p.eval('[...document.querySelectorAll(".toks tbody th")].find(n=>/Unknown/.test(n.textContent)).title');
  await click(p, SEG('projects')); await sleep(200);
  const r = await p.eval('({first:document.querySelector(".toks tbody th").textContent,title:document.querySelector(".toks tbody th").title,img:document.querySelectorAll(".toks img").length,xss:window.__xss||0})');
  return [/no account for these sessions, or two/.test(tip) && r.first.startsWith('<img src=x') && /^D:\\work\\p0\n3 replies$/.test(r.title) && r.img === 0 && r.xss === 0, { tip, r }];
});
def('K5', 'nothing counted, a count turned off, a stopped count and a hub that does not answer are said in words', async ({ open }) => {
  const none = { ranges: { today: TK0, week: TK0, all: TK0 } };
  const p = await tkOpen(open, tkBody({}, none)); const a = await p.eval(TK);
  const again = async (body, status) => { await tkRule(p, body, status); await click(p, SEG('limits')); await click(p, SEG('tokens')); await sleep(700); return p.eval(TK); };
  const today = await again(tkBody({}, { ranges: { today: TK0, week: tkRange(1), all: tkRange(2) } }));
  const off = await again(tkBody({ phase: 'off', first: true }, { ...none, completeSince: null }));
  const err = await again(tkBody({ phase: 'error', error: 'EACCES', restarted: Date.now(), unread: 2 }));
  const down = await again({ error: 'internal' }, 500);
  return [/No replies from Claude in the histories/.test(a.empty) && today.empty === 'No replies from Claude yet today.' && /turned off/.test(off.empty) && !off.note.includes('since') && /count stopped.*EACCES.*tries again.*last figures/.test(err.status) && err.rows.length === 3 && /damaged.*started again.*2 histories or folders could not be read/.test(err.note) && /last figures/.test(down.status) && down.rows.length === 3,
    { a: a.empty, today: today.empty, off: off.empty, err: err.status, note: err.note, down: down.status }];
});
def('K6', 'the page never scrolls at 1280x800: sixty projects scroll inside their own box, also with a progress line or an error', async ({ open }) => {
  const out = {};
  for (const [name, st] of [['plain', {}], ['first', { phase: 'first', first: true, files: 5, bytesDone: 1e9, bytes: 9e9, countedBackTo: '2026-12-20' }], ['error', { phase: 'error', error: 'EIO' }]]) {
    const p = await tkOpen(open, tkBody(st), { height: 800 }); await click(p, SEG('projects')); await sleep(200);
    out[name] = await p.eval(`(()=>{const x=${TK},b=document.querySelector('#tk-table');b.scrollTop=300;const h=document.querySelector('.toks thead th').getBoundingClientRect().top-b.getBoundingClientRect().top;return {over:x.over,inside:b.scrollHeight-b.clientHeight>300,head:Math.abs(h)<2,h:Math.round(b.clientHeight)}})()`);
  }
  return [Object.values(out).every((x) => !x.over[0] && !x.over[1] && x.inside && x.head && x.h > 250), out];
});
def('K7', 'at 375 px everything fits: no sideways scroll, nothing cut off, controls big enough to touch', async ({ open }) => {
  const p = await tkOpen(open, tkBody({ phase: 'first', first: true, files: 5, bytesDone: 1e9, bytes: 9e9 }), { width: 375, height: 812 }); await click(p, SEG('projects')); await sleep(200);
  const r = await p.eval(`({over:${TK}.over[1],cut:[...document.querySelectorAll('.toks td,.toks thead button,.tk-sum *')].filter(n=>n.scrollWidth>n.clientWidth+1&&n.clientWidth).map(n=>n.textContent),out:[...document.querySelectorAll('.tok *')].filter(n=>n.getClientRects().length&&n.getBoundingClientRect().right>innerWidth+1).length,low:[...document.querySelectorAll('.tk-bar button,.use-switch button,.toks thead button')].filter(n=>n.getBoundingClientRect().height<39.5).length})`);
  return [!r.over && !r.cut.length && !r.out && !r.low, r];
});
def('K8', 'the tokens are asked for only while they show', async ({ open }) => {
  const p = await tkOpen(open, tkBody(), { settings: { reduceMotion: true, refresh: 3 } }), n = () => p.eval('window.__net.log.filter(x=>x.url.includes("/api/tokens")).length');
  await click(p, SEG('limits')); await sleep(300); const a = await n(); await sleep(11000); const b = await n();
  await click(p, SEG('tokens')); await sleep(400); const c = await n(); await p.eval('window.__hide(true)'); await sleep(11000); const d = await n(); await p.eval('window.__hide(false)'); await sleep(400); const e = await n();
  return [a === b && c === b + 1 && d === c && e === d + 1, { a, b, c, d, e }];
});

// ---------- which account next, the alert, resets, history, the last hour
// five accounts: [5-hour used, resets in h, weekly used, resets in h, more windows, over]
const plans = (list) => { const b = fakeUsage(() => ({})), now = Date.now(), at = (h) => (h === null ? null : new Date(now + h * 3600000).toISOString());
  b.accounts = b.accounts.map((a, i) => { const x = list[i] || []; return { ...a, label: 'Account ' + (i + 1), source: x.length ? 'app_file' : null, windows: !x.length ? [] : [['5-hour', x[0], x[1]], ['Weekly · all models', x[2], x[3]], ...(x[4] || [])].map(([label, percentUsed, h]) => ({ label, percentUsed, resetsAt: at(h) })), ...(x[5] || {}) }; });
  return b; };
const PLANS = () => plans([[92, 2, 40, 30], [15, 4.2, 38, 90], [10, 1, 100, 60], [], [30, 3, 55, 20, [['Weekly · Opus', 97, 20]]]]);
const useRule = async (p, body) => { await noRules(p); await rule(p, { m: 'GET', has: '/api/usage', status: 200, body }); await sleep(1200); await click(p, 'document.querySelector("#usage-all")'); await sleep(700); }; // (a Refresh a second)
const NEXT = '(document.querySelector("#use-next").innerText)';
const over = 'document.querySelector("#content,body")&&[document.documentElement.scrollHeight-innerHeight,document.documentElement.scrollWidth-innerWidth].map(n=>Math.max(0,n))';
def('F18', 'one line names the account with most room and why; an old, unknown or full figure is never named', async ({ open }) => {
  const p = await open('/usage.html', { height: 800, init: usageInit(PLANS()) }); const out = {};
  out.best = await p.eval(NEXT); out.tip = await p.eval('document.querySelector("#use-next").title');
  const top = await p.eval('document.querySelector("#ucards").getBoundingClientRect().top');
  const day = 24, say = async (l) => { await useRule(p, plans(l)); return p.eval(NEXT); };
  // the emptiest account's figure is from before its 5 hours started over; the other emptiest is older than its window
  out.old = await say([[1, -1, 1, 90], [60, 2, 50, 90], [2, null, 2, null, [], { readAt: new Date(Date.now() - 9 * day * 3600000).toISOString() }], [], []]);
  out.none = await say([[5, -1, 1, 90], [], [], [], []]);
  out.full = await say([[100, 2, 50, 90], [20, 1, 100, 5], [], [], []]);
  out.soon = await say([[50, 2, 10, 90, [], { estimates: { '5-hour': { state: 'likely_full' } } }], [70, 2, 50, 90], [], [], []]);
  out.model = await say([[30, 3, 55, 20, [['Weekly · Opus', 97, 20]]], [], [], [], []]);
  const top2 = await p.eval('document.querySelector("#ucards").getBoundingClientRect().top');
  return [/^Most room now: Account 2: 62% of the week left \(resets \w{3} \d+:\d\d.[AP]M\), 85% of the 5 hours left \(resets (\w{3} )?\d+:\d\d.[AP]M\)\.$/.test(out.best) && /Account 3: full/.test(out.tip) && /Account 4: no current weekly and 5-hour figure/.test(out.tip)
    && /^Most room now: Account 2/.test(out.old) && /cannot be said/.test(out.none) && /^No account with current figures has room now\. Account 1 is the first/.test(out.full) && /^Most room now: Account 2/.test(out.soon) && /little left for Opus/.test(out.model) && top === top2, { ...out, top, top2 }];
});
for (const [w, h] of [[1280, 720], [1280, 800], [1920, 1000]]) def('F18@fit' + w + 'x' + h, 'five equal tiles in one row, the hint under them, no page scroll in any of the four views', async ({ open }) => {
  const p = await open('/usage.html', { width: w, height: h, init: histInit() + burnInit() + usageInit(PLANS()) }); const out = {}; await p.waitFor('document.querySelectorAll(".utile").length>0');
  out.tiles = await p.eval('(()=>{const r=[...document.querySelectorAll(".utile")].map(n=>n.getBoundingClientRect());return {n:r.length,tops:new Set(r.map(x=>x.top)).size,sizes:new Set(r.map(x=>x.width.toFixed(1)+"x"+x.height)).size,under:document.querySelector("#use-next").getBoundingClientRect().top>=r[0].bottom}})()');
  for (const v of ['limits', 'resets', 'history', 'tokens']) { await click(p, SEG(v)); await sleep(500); if (v === 'tokens') { await click(p, SEG('hour')); await sleep(400); } out[v] = await p.eval(over); }
  return [out.tiles.n === 5 && out.tiles.tops === 1 && out.tiles.sizes === 1 && out.tiles.under && ['limits', 'resets', 'history', 'tokens'].every((v) => !out[v][0] && !out[v][1]), out];
});
const alertSet = (at, more = {}) => ({ settings: { reduceMotion: true, usageAlert: at, ...more } });
const TOLD = (p, box = 'uhealth') => p.eval(`(()=>{const n=document.querySelector('#${box}');return n&&n.getClientRects().length?n.textContent.replace(/\\s+/g,' ').trim():''})()`);
def('F20', 'a limit over the line is told once per account, limit and period, in the line under the title, on the board too and in no toast; dismissed it stays away until the next period; off, below the line and outdated figures say nothing', async ({ open }) => {
  const body = plans([[92, 2, 40, 30], [15, 4, 38, 90], [99, -1, 10, 60], [], []]);
  const p = await open('/', { ...alertSet(undefined), init: usageInit(body) }); await p.waitFor('/used/.test(document.querySelector("#health").textContent)', 5000);
  const first = await TOLD(p, 'health'); await p.goto('/usage.html'); await sleep(500); const again = await TOLD(p), dlg = await p.eval('document.querySelectorAll("dialog[open]").length');
  await click(p, 'document.querySelector("#uhealth")'); await sleep(300); const what = await p.eval('document.querySelector("dialog[open] .health-l").innerText'); await click(p, '[...document.querySelectorAll("dialog[open] .health-b .btn")].find(b=>b.textContent==="Dismiss")'); await sleep(300); const gone = await TOLD(p);
  // the same period with a higher figure stays quiet; the next period tells it again; another limit has its own
  await useRule(p, plans([[96, 2, 40, 30], [15, 4, 38, 90], [], [], []])); const higher = await TOLD(p);
  await useRule(p, plans([[91, 6.5, 95, 30], [15, 4, 38, 90], [], [], []])); const later = await TOLD(p); await click(p, 'document.querySelector("#uhealth")'); await sleep(300); const both = await p.eval('[...document.querySelectorAll("dialog[open] .health-l b")].map(n=>n.textContent)'), toasts = await p.eval('window.__toasts');
  const q = await open('/usage.html', { ...alertSet(0), init: usageInit(body) }); await sleep(500); const off = await TOLD(q);
  return [/^Account 1: 5-hour limit 92% used$/.test(first) && again === first && /It starts over .*\d.[AP]M\./.test(what) && gone === '' && higher === '' && !dlg && /5-hour limit 91% used.*1 more$/.test(later) && both.length === 2 && /weekly limit 95% used/.test(both[1]) && !/used/.test(toasts) && off === '', { first, again, what, gone, higher, later, both, toasts, off, dlg }];
});
def('F20@quiet', 'in the quiet hours and in a hidden window it waits, and comes afterwards', async ({ open }) => {
  const m = new Date().getHours() * 60 + (new Date().getMinutes() < 30 ? 0 : 30), body = plans([[92, 2, 40, 30], [], [], [], []]);
  const p = await open('/usage.html', { ...alertSet(90, { quietOn: true, quietFrom: (m + 1380) % 1440, quietTo: (m + 60) % 1440 }), init: usageInit(body) }); await sleep(600);
  const quiet = await TOLD(p); await p.eval('window.__hide(true)');
  await p.eval('import("/js/util.js").then(m=>void m.saveSetting("quietOn",false))'); await sleep(400); const hid = await TOLD(p);
  await p.eval('window.__hide(false)'); await sleep(500); const then = await TOLD(p);
  return [quiet === '' && hid === '' && /92% used/.test(then), { quiet, hid, then }];
});
def('F20@set', 'Settings has the line, 90% at first, and keeps the choice', async ({ open }) => {
  const p = await open('/'); await click(p, 'document.querySelector("#gear")'); await sleep(500); const S = 'document.querySelector("#setpanel select[aria-label=\'Usage alert\']")';
  const a = await p.eval(`({v:${S}.value,o:[...${S}.options].map(o=>o.text).join()})`); await p.eval(`{const s=${S};s.value='70';s.dispatchEvent(new Event('change'))}`);
  const b = await p.eval('JSON.parse(localStorage.getItem("hub-settings")).usageAlert'); return [a.v === '90' && a.o === 'Off,At 70%,At 80%,At 90%,At 95%' && b === 70, { a, b }];
});
def('F21', 'every reset still to come, soonest first, with weekday and AM/PM; limits that start over together are one row; what is not known is said', async ({ open }) => {
  const p = await open('/usage.html', { init: usageInit(PLANS()) }); await click(p, SEG('resets')); await sleep(400);
  const R = '({rows:[...document.querySelectorAll(".resets tbody tr")].map(r=>[...r.children].map(c=>c.textContent)),note:document.querySelector("#rs-note").textContent,empty:document.querySelector("#rs-empty").hidden?"":document.querySelector("#rs-empty").textContent})';
  const a = await p.eval(R); await p.eval(`document.querySelector('.resets tbody tr').__same=1`);
  await rule(p, { m: 'GET', has: 'nothing' }); await click(p, SEG('limits')); await useRule(p, plans([[5, -1, 10, null], [], [], [], []])); await click(p, SEG('resets')); await sleep(300); const b = await p.eval(R);
  return [a.rows.length === 8 && a.rows[0][2] === 'Account 3' && a.rows[0][3] === '5-hour 10%' && /^in (59m|1h)/.test(a.rows[0][1]) && a.rows.every((r) => /^((Today|Tomorrow), \w{3}|\w{3}, \d{4}-\d\d-\d\d) \d+:\d\d.[AP]M$/.test(r[0])) && a.rows.some((r) => r[2] === 'Account 5' && r[3] === 'Weekly · All models 55%, Weekly · Opus 97%')
    && /Not known: Account 4\./.test(a.note) && b.rows.length === 0 && /No reset time is known/.test(b.empty) && /Account 1 \(Weekly · All models, 5-hour\)/.test(b.note), { a, b }];
});
// readings every 20 minutes for `days` days: a climb that starts over each week, with a day without readings
const histBody = (days = 14) => { const now = Date.now(), H = 3600000, slot = Math.max(H / 3, (days * 24 * H) / 400);
  const line = (k, hole) => { const pts = []; for (let t = now - days * 24 * H; t <= now; t += slot) { const h = (now - t) / H; if (hole && h > 60 && h < 90) continue; pts.push([Math.round(t), Math.min(100, Math.round((168 - ((h + 40) % 168)) * k * 10) / 10)]); } return pts; };
  return { accounts: [1, 2, 3, 4, 5].map((i) => ({ account: 'account' + i, label: 'Account ' + i, windows: i === 4 ? [] : [{ label: 'Weekly · all models', points: line(0.3 + i * 0.15, i === 2) }, { label: '5-hour', points: line(0.2, false).filter((_, j) => i !== 3 || j === 40) }] })) }; };
const histInit = (d) => ';window.__net.rules.push(' + JSON.stringify({ m: 'GET', has: '/api/usage/history', status: 200, body: histBody(d) }) + ')';
const HS = `({rows:[...document.querySelectorAll('.hs-row')].map(r=>({who:r.querySelector('.hs-name').textContent,val:r.querySelector('.hs-val').textContent,when:r.querySelector('.hs-when').textContent,sum:r.querySelector('.hs-sum').textContent,none:r.querySelector('.hs-none').hidden?'':r.querySelector('.hs-none').textContent,moves:(r.querySelector('.l').getAttribute('d').match(/M/g)||[]).length,dots:[...r.querySelectorAll('.d')].reduce((n,q)=>n+(q.getAttribute('d').match(/M/g)||[]).length,0),marks:r.querySelectorAll('.hs-marks i').length,h:r.querySelector('.hs-plot').offsetHeight,tip:r.querySelector('.hs-tip').hidden?'':r.querySelector('.hs-tip').textContent})),axis:[...document.querySelectorAll('.hs-axis span')].map(n=>n.textContent)})`;
def('F19', 'the history draws one plot per account: a gap is joined between two dots, a reset is a straight drop, reaching 100% has its own mark; days, limit and table work', async ({ open }) => {
  const p = await open('/usage.html', { height: 800, init: histInit() + usageInit(PLANS()) }); await click(p, SEG('history')); await p.waitFor(visible('#hs-chart')); await sleep(300);
  const a = await p.eval(HS);
  const drop = await p.eval(`(()=>{const d=document.querySelector('.hs-row .l').getAttribute('d'),q=[...d.matchAll(/[ML]([\\d.]+) ([\\d.]+)/g)].map(m=>[+m[1],+m[2]]);let up=0;for(let i=1;i<q.length;i++)if(q[i][1]>q[i-1][1]+.05&&q[i][0]!==q[i-1][0])up++;return {sloped:up,n:q.length}})()`);
  await click(p, SEG('30')); await sleep(500); const url = await p.eval('window.__net.log.map(x=>x.url).filter(u=>u.includes("history")).pop()'); const b = await p.eval(HS);
  await p.eval('{const s=document.querySelector("#hs-bar select");s.value="5-hour";s.dispatchEvent(new Event("change"))}'); await sleep(200); const five = await p.eval(HS), lone = await p.eval('document.querySelectorAll(".hs-row")[2].querySelector(".d").getAttribute("d")');
  await click(p, SEG('table')); await sleep(200);
  const t = await p.eval('({head:[...document.querySelectorAll(".hist thead th")].map(n=>n.textContent).join(),rows:document.querySelectorAll(".hist tbody tr").length,one:[...document.querySelector(".hist tbody tr").children].map(n=>n.textContent),chart:document.querySelector("#hs-chart").hidden})');
  return [a.rows.length === 5 && new Set(a.rows.map((r) => r.h)).size === 1 && a.rows[0].moves === 1 && a.rows[0].dots === 0 && a.rows[1].dots === 2 && /No readings kept/.test(a.rows[3].none) && a.rows[4].marks > 0 && a.rows[0].marks === 0 && /^Ran out \d+ times$/.test(a.rows[4].sum) && /^Highest /.test(a.rows[0].sum) && drop.sloped === 0 && drop.n > 300 && a.axis.length === 7
    && /days=30$/.test(url) && b.rows.length === 5 && /^M.*h0$/.test(lone) && five.rows[0].val && t.head === 'Day,Account 1,Account 2,Account 3,Account 4,Account 5' && t.rows >= 14 && /^\w{3}, \d{4}-\d\d-\d\d$/.test(t.one[0]) && t.one[4] === '–' && t.chart, { a: a.rows.map((r) => [r.who, r.val, r.sum, r.none, r.moves, r.marks, r.h].join(' | ')), axis: a.axis, drop, url, lone, t }];
});
// what the files on this PC really hold: one or two readings a day, days without any, bursts of a few minutes
const sparseBody = () => { const now = Date.now(), D = 86400000, row = (i, label, list) => ({ account: 'account' + i, label, windows: [{ label: 'Weekly · all models', points: list.map(([d, v]) => [Math.round(now - d * D), v]) }] });
  return { accounts: [row(0, 'Main account', [[1.9, 0], [1.88, 0]]), row(2, 'Account 2', [[13.9, 97], [13.7, 98], [13, 99], [12, 100], [10.2, 100], [9.7, 100], [9.1, 0], [7.9, 30], [6.3, 46], [5.8, 50], [4.7, 50], [1.9, 53], [1.88, 58], [1.65, 96], [1.63, 3], [0.97, 87], [0.7, 100]]),
    row(3, 'Account 3', [[13.9, 100], [13.7, 100], [12.9, 0], [12.6, 0], [10.7, 100], [9.8, 100], [7.8, 100], [6.3, 0], [5.5, 0], [4.7, 8], [1.9, 99], [0.97, 99], [0.88, 99]]), row(4, 'Account 4', [[13.9, 27], [13.7, 57], [12.9, 88], [12.6, 99], [10.2, 100], [7.8, 100], [6.3, 38], [5.8, 63], [4.7, 66], [1.9, 82], [0.88, 82]]),
    row(5, 'Account 5', [[13.9, 21], [13.7, 44], [12.9, 70], [12.5, 100], [10.2, 100], [8.7, 100], [7.9, 36], [6.3, 49], [5.8, 61], [4.7, 95], [1.9, 99], [0.97, 0], [0.7, 16]])] }; };
const sparseInit = () => ';window.__net.rules.push(' + JSON.stringify({ m: 'GET', has: '/api/usage/history', status: 200, body: sparseBody() }) + ')';
def('F19@sparse', 'few readings still make one shape: joined with a dot at each, red while used up, one mark each time it ran out, nothing drawn after the last reading; the page does not scroll and nothing is cut', async ({ open }) => {
  const out = {};
  for (const [w, h, theme] of [[1280, 800, 'dark'], [1600, 1000, 'dark'], [1280, 800, 'light']]) {
    const p = await open('/usage.html', { ...SET({ theme }), width: w, height: h, init: sparseInit() + usageInit(PLANS()) }); await click(p, SEG('history')); await p.waitFor(visible('#hs-chart')); if (theme === 'light') await p.eval('document.documentElement.classList.add("light")'); await sleep(400);
    out[w + theme] = await p.eval(`({rows:[...document.querySelectorAll('.hs-row')].map(r=>{const d=(q)=>r.querySelector(q).getAttribute('d');const M=(q)=>(d(q).match(/M/g)||[]).length;return {marks:r.querySelectorAll('.hs-marks i').length,blue:M('.l:not(.full)'),red:M('.l.full'),end:Math.max(0,...[...r.querySelectorAll('.l,.d')].flatMap(q=>[...q.getAttribute('d').matchAll(/[ML]([\\d.]+)/g)].map(m=>+m[1]))),dots:M('.d:not(.full)')+M('.d.full'),val:r.querySelector('.hs-val').textContent,full:r.querySelector('.hs-val').dataset.full,when:r.querySelector('.hs-when').textContent,sum:r.querySelector('.hs-sum').textContent}}),key:[...document.querySelectorAll('.hs-key span')].map(n=>n.textContent),scale:[...document.querySelectorAll('.hs-row:first-child .hs-y')].map(n=>n.textContent).join(),scroll:document.documentElement.scrollHeight-innerHeight,note:Math.round(innerHeight-document.querySelector('#hs-note').getBoundingClientRect().bottom),cut:[...document.querySelectorAll('.hs-who *,.hs-key *,.hs-axis span')].filter(n=>n.getClientRects().length&&n.clientWidth&&n.scrollWidth>n.clientWidth+1).map(n=>n.textContent),h:document.querySelector('.hs-plot').offsetHeight})`);
    // the longest a row can say, whatever the clock says now: "100% Today, Wed 12:00 AM"
    out[w + theme].cut.push(...await p.eval(`(()=>{const n=document.querySelector('.hs-now'),v=n.querySelector('.hs-val'),t=n.querySelector('.hs-when'),was=[v.textContent,t.textContent];v.textContent='100%';t.textContent='Today, Wed 12:00 AM';const c=n.scrollWidth>n.clientWidth?['longest '+n.scrollWidth+' of '+n.clientWidth]:[];v.textContent=was[0];t.textContent=was[1];return c})()`));
    if (SHOTS) await p.shot(`${SHOTS}/chart-${w}-${theme}.png`);
    if (SHOTS && w === 1600) { const at = await p.eval('(()=>{const r=document.querySelectorAll(".hs-plot")[2].getBoundingClientRect();return [r.left+r.width*.3,r.top+30]})()'); await p.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at[0], y: at[1] }); await sleep(200); await p.shot(SHOTS + '/chart-1600-hover.png'); }
  }
  const a = out['1280dark'].rows;
  return [a[0].marks === 0 && a[0].sum === 'Highest 0%' && a[1].marks === 2 && a[2].marks === 1 && a[3].marks === 1 && a[4].marks === 1 && a.slice(1).every((r) => r.blue > 0 && r.red > 0 && r.dots > 9) && a.every((r) => r.end > 800 && r.end < 955) && a[0].dots === 1 && a.slice(1).map((r) => r.sum).join() === 'Ran out 2 times,Ran out 2 times,Ran out once,Ran out once' && a[1].full === 'true' && a[3].val === '82%' && a[3].full === 'false'
    && Object.values(out).every((x) => x.key.length === 3 && x.scale === '100%,0%' && x.scroll <= 0 && x.note >= 0 && !x.cut.length), out];
});
def('F19@point', 'pointer, keyboard and tap show the exact figure and time on every account at once; nothing moves', async ({ open }) => {
  const p = await open('/usage.html', { height: 800, init: histInit() + usageInit(PLANS()) }); await click(p, SEG('history')); await p.waitFor(visible('#hs-chart')); await sleep(300);
  const box = 'JSON.stringify([...document.querySelectorAll(".hs-plot,.hs-who")].map(n=>{const r=n.getBoundingClientRect();return [r.x,r.y,r.width,r.height]}))', was = await p.eval(box);
  const at = await p.eval('(()=>{const r=document.querySelectorAll(".hs-plot")[4].getBoundingClientRect();return [r.left+r.width*.9,r.top+20]})()');
  await p.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at[0], y: at[1] }); await sleep(200); const hover = await p.eval(HS), same = (await p.eval(box)) === was;
  await p.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 }); await sleep(200); const away = await p.eval(HS);
  await p.eval('document.querySelectorAll(".hs-plot")[0].focus()'); await p.key('ArrowLeft'); const k1 = await p.eval('document.activeElement.getAttribute("aria-valuetext")'); await p.key('Home'); const k2 = await p.eval('document.activeElement.getAttribute("aria-valuetext")'); const role = await p.eval('document.activeElement.getAttribute("role")+document.activeElement.getAttribute("aria-label")');
  await p.eval('document.activeElement.blur()'); await p.s('Emulation.setTouchEmulationEnabled', { enabled: true }); await p.s('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at[0], y: at[1] }] }); await p.s('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(300); const tap = await p.eval(HS);
  const T = /^\d+(\.\d)?% used · .*\d+:\d\d.[AP]M$/;
  return [T.test(hover.rows[4].tip) && hover.rows.slice(0, 4).every((r) => !r.tip) && /^\d+(\.\d)?%$/.test(hover.rows[0].val) && same && away.rows.every((r) => !r.tip) && /^\d+(\.\d)?%$/.test(away.rows[0].val) && /\d+:\d\d.[AP]M$/.test(away.rows[0].when) && k1 !== k2 && /% used, .*[AP]M/.test(k2) && role === 'sliderAccount 1, Weekly · All models used' && T.test(tap.rows[4].tip), { hover: hover.rows.map((r) => r.val + '/' + r.tip), away: away.rows[0].val, same, k1, k2, role, tap: tap.rows[4].tip }];
});
def('F19@states', 'loading, empty, an older hub and a hub that does not answer are said in words, and the last figures stay', async ({ open }) => {
  const p = await open('/usage.html', { height: 800, init: usageInit(PLANS()) }); await noRules(p); const E = '({e:document.querySelector("#hs-empty").hidden?"":document.querySelector("#hs-empty").textContent,s:document.querySelector("#hs-status").textContent,chart:!document.querySelector("#hs-chart").hidden})';
  await rule(p, { m: 'GET', has: '/api/usage/history', before: 900, status: 404, body: { error: 'not_found' }, times: 1 }); await click(p, SEG('history')); await sleep(300); const load = await p.eval(E); await sleep(1200); const old = await p.eval(E);
  const to = async (r) => { await noRules(p); await rule(p, { m: 'GET', has: '/api/usage/history', ...r }); await click(p, SEG('limits')); await click(p, SEG('history')); await sleep(600); return p.eval(E); };
  const none = await to({ status: 200, body: { accounts: [{ account: 'main', label: 'Main', windows: [] }] } }), good = await to({ status: 200, body: histBody() }), down = await to({ down: true });
  return [/^Loading/.test(load.e) && /needs a restart/.test(old.s) && !old.chart && /^No readings in this time/.test(none.e) && good.chart && !good.e && down.chart && /Showing the last figures/.test(down.s), { load, old, none, good, down }];
});
const burnRow = (i, model, out, more = {}) => ({ id: '00000000-0000-4000-8000-' + String(i).padStart(12, '0'), title: 'Session ' + i + ' build', account: 'main', accountLabel: 'Main account', project: 'project ' + i, model, input: out * 2, output: out, cacheWrite: out * 9, cacheRead: out * 90, replies: 4, ...more });
const burnBody = (since = -3600000) => ({ at: Date.now(), since: since === null ? null : Date.now() + since, sessions: [burnRow(1, 'claude-opus-5-6', 50000), burnRow(2, 'claude-sonnet-5-6', 90000), burnRow(1, 'claude-haiku-5-5', 70000), burnRow(3, 'claude-opus-5-6', 1000, { account: null, accountLabel: null, title: '<img src=x onerror="window.__xss=1">' })] });
const burnInit = (since) => ';window.__net.rules.push(' + JSON.stringify({ m: 'GET', has: '/api/tokens/burn', status: 200, body: burnBody(since) }) + ')';
const burnOpen = async (open, since, o = {}) => { const p = await open('/usage.html', { ...o, init: burnInit(since) + usageInit(PLANS()) }); await click(p, SEG('tokens')); await sleep(200); await click(p, SEG('hour')); await p.waitFor('!!document.querySelector(".tk-go")'); await sleep(200); return p; };
def('G27', 'the last hour names the sessions that use most, as counts and never as a share; incomplete is said; a press opens the session', async ({ open }) => {
  const p = await burnOpen(open, -3600000);
  const a = await p.eval(`({...${TK},group:${SEG('accounts')}.getClientRects().length,names:[...document.querySelectorAll('.tk-go')].map(n=>n.textContent),subs:[...document.querySelectorAll('.tk-sub')].map(n=>n.textContent),img:document.querySelectorAll('.toks img').length,pc:/%/.test(document.querySelector('.tok').innerText)})`);
  const q = await burnOpen(open, null), none = await q.eval('document.querySelector("#tk-note").textContent'); const z = await burnOpen(open, -1500000), part = await z.eval('document.querySelector("#tk-note").textContent');
  await sleep(1200); await click(p, 'document.querySelector(".tk-go")'); const opened = await p.waitFor('location.pathname==="/"&&!document.querySelector("#panel").hidden&&/Session 1/.test(document.querySelector("#panel-title").textContent)', 9000), hash = await p.eval('location.hash');
  return [a.names.join() === 'Session 1 build,Session 2 build,<img src=x onerror="window.__xss=1">' && a.subs[0] === 'Main account · project 1 · Opus, Haiku' && /^Unknown account/.test(a.subs[2]) && a.rows[0][2] === '120K' && a.sums[1] === '211K' && !a.group && !a.img && !a.pc && /complete\. .*not a share of your plan limit/.test(a.note) && /^Not complete yet/.test(none) && /^Complete only since \d+:\d\d.[AP]M\./.test(part) && opened && hash.endsWith('1'), { a, none, part, opened, hash }];
});
def('F18@phone', 'the four views at 375 px, at 100 and 140 % text: nothing sideways, nothing cut, controls big enough', async ({ open }) => {
  const out = {};
  for (const ts of [100, 140]) { const p = await open('/usage.html', { width: 375, height: 800, settings: { reduceMotion: true, textSize: ts }, init: histInit() + burnInit() + usageInit(PLANS()) });
    for (const v of ['limits', 'resets', 'history', 'tokens']) { await click(p, SEG(v)); await sleep(400); if (v === 'tokens') { await click(p, SEG('hour')); await sleep(400); }
      out[v + ts] = await p.eval(`({side:document.documentElement.scrollWidth-innerWidth,out:[...document.querySelectorAll('main.ushell *')].filter(n=>n.getClientRects().length&&n.getBoundingClientRect().right>innerWidth+1&&!n.closest('.hs-table')).map(n=>n.className||n.tagName).slice(0,4),cut:[...document.querySelectorAll('.hs-val,.hs-now,.hs-sum,.resets :is(th,td),.hs-axis span,.seg-b')].filter(n=>n.getClientRects().length&&n.scrollWidth>n.clientWidth+1&&n.clientWidth).map(n=>n.textContent).slice(0,4)})`); }
  }
  return [Object.values(out).every((x) => x.side <= 0 && !x.out.length && !x.cut.length), out];
});

// ---------- answering many
const num = (id) => Number(String(id).slice(-12));
const Q = (id) => `document.querySelector('#queue-${id}')`;
const qShows = async (p, i) => { // (a helper's session has no row of its own on the board: its title comes from the hub)
  const title = p.hub.state.list.find((s) => s.id === p.hub.uid(i)).title;
  if (!await p.waitFor(`document.querySelector('#queue-dialog').open&&!document.querySelector('#queue-dialog').classList.contains('rest')&&${Q('title')}.textContent===${JSON.stringify(title)}`, 8000)) throw new Error('the queue does not show session ' + i + (await p.eval('document.querySelector("#queue-dialog").open') ? '' : ': it is closed'));
};
const qOpen = async (p) => { await p.waitFor(`!${Q('btn')}.disabled`); await click(p, Q('btn')); await p.waitFor('document.querySelector("#queue-dialog").open&&!document.querySelector("#queue-dialog").classList.contains("rest")'); };
const qSet = (p, t) => p.eval(`{const n=${Q('text')};n.value=${JSON.stringify(t)};n.dispatchEvent(new Event('input'))}`);
const rested = (p) => p.waitFor('!document.querySelector("#queue-dialog").classList.contains("rest")');
const replies = (hub) => hub.hub.outbox.items.filter((i) => i.type === 'reply' && !/^Rework the whole/.test(i.text)).sort((a, b) => a.createdAt - b.createdAt).map((i) => num(i.targetId) + ':' + i.text);
const HTML = '<img src=x onerror="window.__pwn=1"><b>bold</b>';
def('G21', 'the answer queue goes through every session that needs the owner, real ones first, by keys and buttons', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), settings: { ...SET().settings, quick: ['Go on'] } });
  await p.waitFor(`${Q('n')}.textContent==='8'`);
  const before = await p.eval(`${Q('btn')}.getAttribute('aria-label')`);
  await p.eval('document.activeElement.blur()'); await p.key('a'); await qShows(p, 32);
  const first = await p.eval(`[${Q('at')}.textContent,${Q('sub')}.textContent,${Q('flag')}.querySelector('.word').textContent,${Q('question')}.hidden,document.activeElement.id].join('|')`);
  await p.waitFor(`${Q('lines')}.querySelectorAll('.msg').length===2`);
  // Ctrl+Enter sends and goes on, Alt+down leaves it, Alt+up goes back, a quick reply sends and goes on
  await p.type('answer one'); await p.key('Enter', { modifiers: 2 }); await qShows(p, 12);
  await p.key('ArrowDown', { modifiers: 1 }); await qShows(p, 22);
  await qSet(p, 'half a rep'); await p.key('ArrowUp', { modifiers: 1 }); await qShows(p, 12);
  await p.key('ArrowDown', { modifiers: 1 }); await qShows(p, 22);
  const kept = await p.eval(`${Q('text')}.value`), at = await p.eval(`${Q('at')}.textContent`);
  await click(p, 'document.querySelector("#queue-quick button")'); await qShows(p, 2);
  await click(p, Q('send')); const empty = await p.eval(`${Q('status')}.textContent`);
  const order = [22, 2];
  for (const i of [27, 7, 37, 17]) { await click(p, Q('skip')); await qShows(p, i); await rested(p); order.push(i); }
  await click(p, Q('skip')); await p.waitFor('document.querySelector("#queue-dialog").classList.contains("ended")'); await rested(p);
  const end = await p.eval(`[${Q('title')}.textContent,${Q('end-text')}.textContent,${Q('again')}.textContent].join('|')`);
  await click(p, Q('again')); await qShows(p, 12);
  await p.key('Escape'); await p.waitFor('!document.querySelector("#queue-dialog").open');
  // the half-written one is the panel's too, and answered ones are not counted while their reply is on its way
  await openRow(p, 22); const draft = await p.eval('document.querySelector("#reply-text").value'), n = await p.eval(`${Q('n')}.textContent`);
  const sent = replies(hub);
  const good = /^1 of 8\|Account 2 · .* · waiting 31 min.*\|Asks you|^1 of 8\|/.test(first) && /queue-text$/.test(first) && kept === 'half a rep' && at === '3 of 8' && /Write a reply first/.test(empty) && /You answered 2 sessions\. 6 skipped ones still need you\./.test(end) && sent.join() === '32:answer one,22:Go on' && draft === 'half a rep' && n === '6' && /8 sessions/.test(before);
  return [good, { before, first, kept, at, empty, end, sent, draft, n }];
});
def('G21@poll', 'a poll in the middle moves nothing: gone ones are stepped over, new ones come last, the text stays', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), settings: { ...SET().settings, quick: ['Go on'] } });
  await qOpen(p); await qShows(p, 32); await p.waitFor(`${Q('lines')}.querySelectorAll('.msg').length===2`);
  await qSet(p, 'my words');
  const BOX = `JSON.stringify([...document.querySelectorAll('#queue-dialog :is(#queue-title,#queue-body,#queue-text,#queue-quick,.queue-foot,.btn)')].filter(n=>n.getClientRects().length&&n.id!=='queue-away').map(n=>{const r=n.getBoundingClientRect();return [r.left,r.top,r.width,r.height].map(Math.round)}))`;
  const a = await p.eval(BOX), L = hub.state.list;
  L[11].flag = 'working'; delete L[11].need; // the next one no longer needs him
  L[3].flag = 'needs_you'; L[3].need = 'box'; L[3].title = 'A new one ' + HTML; // a new one, more urgent than all
  await p.waitFor(`${Q('at')}.textContent==='1 of 8'&&/A new one/.test(document.querySelector('#accounts').textContent)`);
  const b = await p.eval(BOX);
  L[31].flag = 'working'; delete L[31].need; // and now the shown one
  await p.waitFor(`/no longer/.test(${Q('over')}.textContent)`);
  const c = await p.eval(`[${Q('over')}.textContent,${Q('text')}.value,${Q('at')}.textContent].join('|')`), d = await p.eval(BOX);
  await click(p, Q('skip')); await qShows(p, 22);
  const at = await p.eval(`${Q('at')}.textContent`);
  for (const i of [2, 27, 7, 37, 17]) { await click(p, Q('skip')); await qShows(p, i); }
  await click(p, Q('skip')); await qShows(p, 4);
  const html = await p.eval(`!${Q('title')}.children.length&&/<img src=x/.test(${Q('title')}.textContent)&&!window.__pwn`);
  // answered: it is stepped over; once it has answered and asks again it comes back at the end
  await qSet(p, 'to the new one'); await click(p, Q('send')); await p.waitFor('document.querySelector("#queue-dialog").classList.contains("ended")'); await rested(p);
  const end = await p.eval(`${Q('end-text')}.textContent`);
  L[3].answeredAt = Date.now() + 5000; L[3].title = 'Asks again';
  const back = await p.waitFor(`/1 more since you started/.test(${Q('end-text')}.textContent)`, 8000);
  return [a === b && a === d && c === 'It no longer needs you.|my words|1 of 8' && at === '1 of 7' && html && /You answered 1 session\. 6 skipped/.test(end) && back && replies(hub).join() === '4:to the new one', { same: [a === b, a === d], c, at, html, end, back, sent: replies(hub) }];
});
def('G21@prompts', 'held prompts come first and are decided on their card; a double click never reaches the next session', async ({ open, hub }) => {
  hub.hub.prompts.setAwayOn(); hub.hub.prompts.ask({ event: 'PermissionRequest', sessionId: hub.uid(1), cwd: 'D:\\x', permissionMode: 'default', toolName: 'Bash', toolInput: { command: 'npm test', description: 'x' } }); hub.ask();
  if (hub.hub.prompts.list().length < 2) hub.hub.prompts.ask({ event: 'PreToolUse', sessionId: hub.uid(2), cwd: 'D:\\x', permissionMode: 'plan', toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'Which?', header: 'L', options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }] } });
  const p = await open('/', SET());
  await p.waitFor(`${Q('n')}.textContent==='9'`); await qOpen(p); await qShows(p, 32); await click(p, Q('skip')); await qShows(p, 12); await click(p, Q('skip')); await qShows(p, 2); // question boxes, the longest wait first; only the last one is held
  const seen = await p.eval(`(()=>{const c=document.querySelectorAll('#queue-prompts .pr-card');return {n:c.length,q:document.querySelector('#queue-question').hidden}})()`);
  await click(p, Q('skip')); await qShows(p, 1); // then the prompt
  const cards = await p.eval('document.querySelectorAll("#queue-prompts .pr-card").length');
  const xy = await p.eval(`(()=>{const b=window.__b=${byText("document.querySelector('#queue-prompts')", '/^Allow/')};b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);
  const hit = async (n) => { for (const type of ['mousePressed', 'mouseReleased']) await p.s('Input.dispatchMouseEvent', { type, x: xy[0], y: xy[1], button: 'left', clickCount: n }); };
  await hit(1); await hit(2);
  await qShows(p, 22); await sleep(700);
  const now = await p.eval(`${Q('title')}.textContent===${row(22)}.querySelector('.title').textContent`), left = hub.hub.prompts.list().map((x) => num(x.sessionId));
  const open2 = () => p.eval('document.querySelector("#queue-dialog").open'), box = await p.eval('((r)=>[r.left,r.top])(document.querySelector("#queue-dialog").getBoundingClientRect())');
  const press = async (x, y) => { for (const type of ['mousePressed', 'mouseReleased']) await p.s('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); await sleep(400); return open2(); };
  const under = await p.eval(`(()=>{const n=document.elementFromPoint(${xy.join()});return [n&&n.outerHTML.slice(0,90),window.__b.disabled,window.__b.isConnected,innerHeight].join()})()`);
  const edge = await press(box[0] + 4, box[1] + 60), beside = await press(box[0] - 20, box[1] + 60); // its own empty edge keeps it, the veil beside it closes it
  return [seen.n === 1 && seen.q && cards === 1 && now && left.join() === '2' && replies(hub).length === 0 && edge && !beside, { edge, beside, seen, cards, now, left, xy, hit: under }];
}, {});
for (const [w, ts, theme] of [[375, 100, 'dark'], [375, 140, 'light'], [768, 100, 'light'], [1280, 140, 'dark'], [1920, 100, 'light']]) def('G21@' + w + '/' + ts + '/' + theme, 'the answer queue fits, can be read, and takes HTML in a text as text', async ({ open, hub }) => {
  const long = 'Reworking' + 'TheWholeInventoryReplicationController'.repeat(3) + ' ';
  for (const s of hub.state.list) if (s.flag === 'needs_you') Object.assign(s, { title: long + HTML, question: HTML + long.repeat(6) });
  hub.state.history = [{ role: 'user', text: HTML + long, at: 1700000000000 }, { role: 'assistant', text: HTML + '\n' + long.repeat(9) + '\n```\n' + 'x'.repeat(400) + '\n```\nEnd?', at: 1700000060000 }];
  const p = await open('/', { width: w, height: 800, theme, settings: { reduceMotion: true, refresh: 3, textSize: ts, quick: Array.from({ length: 8 }, () => long.slice(0, 120)) } });
  await qOpen(p); await p.waitFor(`${Q('lines')}.querySelectorAll('.msg').length===2`);
  const r = await p.eval(`(()=>{const d=document.querySelector('#queue-dialog'),b=d.getBoundingClientRect(),all=[...d.querySelectorAll('*')].filter(n=>n.getClientRects().length);return {in:b.left>=0&&b.right<=innerWidth&&b.top>=0&&b.bottom<=innerHeight,over:all.filter(n=>n.scrollWidth>n.clientWidth+1&&getComputedStyle(n).overflowX==='visible'&&getComputedStyle(n).display!=='inline').map(n=>n.id||n.className).slice(0,5),out:[...d.querySelectorAll('.queue-foot .btn,.queue-top .btn,#queue-text')].filter(n=>{const r=n.getBoundingClientRect();return r.left<b.left||r.right>b.right||r.bottom>b.bottom}).map(n=>n.id),dlg:d.scrollWidth-d.clientWidth+d.scrollHeight-d.clientHeight,body:document.querySelector('#queue-body').clientHeight,img:d.querySelectorAll('img').length,pwn:!!window.__pwn,page:document.scrollingElement.scrollWidth-document.scrollingElement.clientWidth}})()`);
  const low = Object.entries(await p.eval(`(${CONTRAST})(['#queue-at','#queue-sub','#queue-question-text','#queue-lines .msg-t','#queue-count','#queue-lines time'])`)).filter(([, v]) => v === null || v < 4.5);
  if (SHOTS) await p.shot(SHOTS + '/G21-' + w + '-' + ts + '-' + theme + '.png');
  return [r.in && !r.over.length && !r.out.length && r.dlg <= 1 && r.body > 120 && !r.img && !r.pwn && r.page <= 1 && !low.length, { ...r, low }];
});
def('G21@view', 'a view-only device gets no queue, no selecting and no later; at 0 the control is quiet and in place', async ({ open, hub }) => {
  const v = await open('/', { ...SET(), device: 'view' }), p = await open('/', SET());
  await p.waitFor(`${Q('n')}.textContent==='8'`); await v.waitFor('document.querySelectorAll(".session").length>5');
  await v.key('a'); await v.key('x'); await openRow(v, 1);
  const none = await v.eval(`({q:${visible('#queue-btn')},l:${visible('#later-btn')},several:${visible('#several')},open:document.querySelector('#queue-dialog').open,sel:document.body.classList.contains('selecting')})`); none.s = await canSelect(v);
  const W = `[...document.querySelector('#subrow').children].map(n=>Math.round(n.getBoundingClientRect().left)+'/'+Math.round(n.getBoundingClientRect().width)).join()`;
  const a = await p.eval(`[${Q('btn')}.offsetWidth,${Q('btn')}.getBoundingClientRect().left].join()`);
  for (const s of hub.state.list) if (s.flag === 'needs_you') { s.flag = 'idle'; delete s.need; }
  await p.waitFor(`${Q('btn')}.disabled`);
  const b = await p.eval(`[${Q('btn')}.offsetWidth,${Q('btn')}.getBoundingClientRect().left].join()`), t = await p.eval(`${Q('btn')}.textContent`);
  return [Object.values(none).every((x) => !x) && a === b && t === 'Answer', { none, a, b, t, W: await p.eval(W) }];
});
def('G21@motion', 'from one session to the next moves in full motion only, and ends clean', async ({ open }) => {
  const run = async (reduceMotion) => {
    const p = await open('/', { settings: { reduceMotion, refresh: 3 } });
    await qOpen(p); await p.waitFor(`${Q('lines')}.querySelectorAll('.msg').length===2`); await sleep(500);
    await p.eval(`void (window.__an=0,(function f(){window.__an=Math.max(window.__an,document.querySelector('#queue-dialog').getAnimations({subtree:true}).filter(a=>a.playState==='running'&&!(a instanceof CSSTransition)).length);if(!window.__stop)requestAnimationFrame(f)})())`);
    await click(p, Q('skip')); await rested(p); await sleep(700);
    return p.eval(`({n:window.__an,left:document.querySelector('#queue-dialog').getAnimations({subtree:true}).filter(a=>!(a instanceof CSSTransition)&&a.playState==='running').length,style:document.querySelector('#queue-body').getAttribute('style')||'',stand:document.querySelectorAll('.m-stand').length})`);
  };
  const full = await run(false), calm = await run(true);
  return [full.n > 0 && !full.left && !full.style && !full.stand && calm.n === 0 && !calm.style, { full, calm }];
});

const SV = (id) => `document.querySelector('#several-${id}')`;
const svSet = (p, t) => p.eval(`{const n=${SV('text')};n.value=${JSON.stringify(t)};n.dispatchEvent(new Event('input'))}`);
const tickedRows = '[...document.querySelectorAll("#accounts .session.ticked")].map(n=>Number(n.dataset.key.slice(-12))).sort((a,b)=>a-b).join()';
def('F5', 'several rows are ticked by click and key, one press sends, and each says what became of it', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), settings: { ...SET().settings, quick: ['Go on'] } });
  await p.waitFor('document.querySelectorAll(".session").length>5');
  await selecting(p);
  const start = await p.eval(`({bar:${visible('#several')},ask:${visible('#ask-form')},btn:${SV('send')}.disabled,said:${SV('send')}.textContent,pressed:${row(1)}.getAttribute('aria-pressed')})`);
  await click(p, row(1)); await click(p, row(2)); await p.eval(`${row(3)}.focus()`); await p.key('x');
  await p.eval(`${row(4)}.focus()`); await p.key('Enter'); await click(p, row(2));
  const ids = await p.eval(tickedRows), panel = await p.eval('document.querySelector("#panel").hidden');
  await click(p, `${SV('quick')}.querySelector('button')`);
  const filled = await p.eval(`${SV('text')}.value`), early = await p.eval(posts('/api/replies')), name = await p.eval(`${SV('send')}.textContent`);
  await svSet(p, 'The same for all ' + HTML);
  hub.state.list = hub.state.list.filter((s) => num(s.id) !== 4); // one ends in between: the hub says so for that one
  await rule(p, { m: 'GET', has: '/api/sessions', hang: true });
  await click(p, SV('send')); await p.waitFor(`!${SV('result')}.hidden`);
  const out = await p.eval(`[...${SV('result')}.querySelectorAll('.note,li')].map(n=>[...n.children].map(c=>c.textContent).join(': ')||n.textContent)`);
  const after = await p.eval(`({ticks:${tickedRows},text:${SV('text')}.value,posts:${posts('/api/replies')},single:${posts('/reply')}})`);
  await noRules(p);
  await p.eval('document.activeElement.blur()'); await p.key('Escape'); await p.waitFor('!document.body.classList.contains("selecting")');
  const end = await p.eval(`({ask:${visible('#ask-btn')},pressed:${row(1)}.getAttribute('aria-pressed')})`);
  const sent = replies(hub).sort();
  return [start.bar && !start.ask && start.btn && start.pressed === 'false' && ids === '1,3,4' && panel && filled === 'Go on' && early === 0 && name === 'Send to 3 sessions' && /^Sent to 2 of 3\. Arrives in a moment\./.test(out[0]) && /Not sent\. .*no longer running/i.test(out[1]) && out.length === 4 && after.ticks === '4' && /^The same/.test(after.text) && after.posts === 1 && sent.length === 2 && sent.every((x) => x.endsWith(HTML)) && end.ask && end.pressed === null, { start, ids, panel, filled, early, name, out, after, end, sent }];
});
def('F5@poll', 'the ticks outlive polls, filters, folds and a search, and 20 is the most', async ({ open, hub }) => {
  const p = await open('/', SET());
  await p.waitFor('document.querySelectorAll(".session").length>5');
  await selecting(p); await click(p, row(1)); await click(p, row(2)); await svSet(p, 'half');
  hub.state.list[0].title = 'Renamed by the poll'; hub.state.list.splice(5, 1);
  await p.eval('window.__shift=0');
  await p.waitFor(`/Renamed by the poll/.test(${SV('names')}.textContent)`);
  const a = await p.eval(tickedRows);
  await search(p, 'nothing like this'); await p.waitFor(`/2 not in view/.test(${SV('count')}.textContent)`); await search(p, '');
  await click(p, 'document.querySelector(".chip[data-filter=needs]")'); await sleep(400);
  const away = await p.eval(`${SV('count')}.textContent`);
  const inView = await p.eval('[...document.querySelectorAll("#accounts .row-main")].filter(n=>n.getClientRects().length).length');
  await click(p, SV('all')); const need = await p.eval(`${SV('count')}.textContent`);
  await click(p, 'document.querySelector(".chip[data-filter=all]")'); await sleep(400);
  await click(p, SV('all')); const most = await p.eval(`${SV('count')}.textContent`), told = await toastSays(p, '/20 sessions at a time is the most/', 3000);
  const other = await p.eval(`(()=>{const n=[...document.querySelectorAll('#accounts .session:not(.ticked) .row-main')].find(x=>x.getClientRects().length);n.click();return document.querySelectorAll('#accounts .session.ticked').length})()`);
  // the text is still there in the next page load, the ticks are not
  await sleep(700); await p.goto('/'); await p.waitFor('document.querySelectorAll(".session").length>5'); await selecting(p);
  const again = await p.eval(`[${SV('text')}.value,${tickedRows}].join('|')`);
  return [a === '1,2' && away === '2 chosen · 1 not in view' && inView >= 7 && need === inView + 1 + ' chosen · 1 not in view' && /^20 chosen/.test(most) && told && other === 20 && again === 'half|', { a, away, need, most, told, other, again }];
});
for (const [w, ts, theme] of [[375, 100, 'light'], [375, 140, 'dark'], [768, 100, 'dark'], [1280, 100, 'light'], [1920, 140, 'dark']]) def('F5@' + w + '/' + ts + '/' + theme, 'the bar for several fits with long texts, moves no row, and can be read', async ({ open, hub }) => {
  const long = 'Reworking' + 'TheWholeInventoryReplicationController'.repeat(3) + ' ' + HTML;
  hub.state.list[0].title = long;
  const p = await open('/', { width: w, height: 800, theme, settings: { reduceMotion: true, refresh: 3, textSize: ts, quick: Array.from({ length: 8 }, () => long.slice(0, 120)) } });
  await p.waitFor('document.querySelectorAll(".session").length>5');
  const TOPS = `[...document.querySelectorAll('#accounts .session')].slice(0,8).map(n=>Math.round(n.getBoundingClientRect().top)+'/'+n.offsetHeight).join()`;
  const a = await p.eval(TOPS); await selecting(p); const b = await p.eval(TOPS);
  await click(p, row(1)); await click(p, row(2)); await svSet(p, 'x\n'.repeat(30)); const c = await p.eval(TOPS);
  const bar = async () => p.eval(`(()=>{const e=document.querySelector('footer.explore'),r=e.getBoundingClientRect(),all=[...document.querySelector('#several').querySelectorAll('*')].filter(n=>n.getClientRects().length);return {in:r.left>=0&&r.right<=innerWidth&&r.top>=100&&r.bottom<=innerHeight,h:Math.round(r.height),over:all.filter(n=>n.scrollWidth>n.clientWidth+1&&getComputedStyle(n).overflowX==='visible'&&getComputedStyle(n).display!=='inline').map(n=>n.id||n.className).slice(0,5),out:all.filter(n=>n.closest('.several-quick')===null&&(n.getBoundingClientRect().right>r.right+1||n.getBoundingClientRect().bottom>r.bottom+1)&&!n.closest('.several-result')).length,page:document.scrollingElement.scrollWidth-document.scrollingElement.clientWidth,img:document.querySelectorAll('#several img').length}})()`);
  const one = await bar(); await click(p, SV('send')); await p.waitFor(`!${SV('result')}.hidden`); const two = await bar();
  // the last row can still be reached over the bar
  const last = await p.eval(`(()=>{scrollTo(0,1e6);const n=[...document.querySelectorAll('#accounts .account')].filter(x=>x.offsetHeight);return Math.max(...n.map(x=>x.getBoundingClientRect().bottom))<=document.querySelector('footer.explore').getBoundingClientRect().top+2})()`);
  const low = Object.entries(await p.eval(`(${CONTRAST})(['#several-count','#several-names','#several-size','#several-result .note','#several-result li span'])`)).filter(([, v]) => v === null || v < 4.5);
  if (SHOTS) await p.shot(SHOTS + '/F5-' + w + '-' + ts + '-' + theme + '.png');
  const ok = (x) => x.in && !x.over.length && !x.out && x.page <= 1 && !x.img;
  return [a === b && b === c && ok(one) && ok(two) && last && !low.length, { same: [a === b, b === c], one, two, last, low, ...(a === b ? {} : { a, b }) }];
});
for (const [w, h] of [[375, 560], [1280, 480]]) def('G21@' + w + 'x' + h, 'in a low window the reply and its buttons stay in reach, and becoming view-only closes the queue', async ({ open }) => {
  const p = await open('/', { ...SET(), width: w, height: h, settings: { ...SET().settings, quick: ['Go on'] } });
  await qOpen(p); await p.waitFor(`${Q('lines')}.querySelectorAll('.msg').length===2`); await qSet(p, 'x\n'.repeat(30));
  const r = await p.eval(`({body:document.querySelector('#queue-body').clientHeight,out:['queue-text','queue-send','queue-skip','queue-back','queue-close'].filter(i=>{const b=document.getElementById(i).getBoundingClientRect();return b.top<0||b.bottom>innerHeight||b.height<20}),pc:${Q('over')}.textContent})`);
  await p.eval('document.dispatchEvent(new CustomEvent("hub-role",{detail:{canControl:false}}))'); const shut = await p.waitFor('!document.querySelector("#queue-dialog").open', 3000);
  return [r.body >= 60 && !r.out.length && /in its own box, on the PC/.test(r.pc) && shut, { ...r, shut }];
});
def('F5@role', 'becoming view-only ends selecting at once; a refused send says why and keeps everything', async ({ open, hub }) => {
  const p = await open('/', SET());
  await p.waitFor('document.querySelectorAll(".session").length>5');
  await selecting(p); await click(p, row(1)); await click(p, row(2)); await svSet(p, 'text');
  await rule(p, { m: 'POST', has: '/api/replies', status: 503, body: { error: 'no_operator' }, times: 1 });
  await click(p, SV('send')); await p.waitFor(`/operator/i.test(${SV('status')}.textContent)`);
  const kept = await p.eval(`[${tickedRows},${SV('text')}.value,${SV('send')}.textContent,${SV('send')}.disabled].join('|')`);
  await p.eval(`import('/js/role.js').then((m)=>m.setRights({role:'view'}))`); await sleep(200);
  const off = await p.eval(`({sel:document.body.classList.contains('selecting')})`); off.can = await canSelect(p);
  return [kept === '1,2|text|Send to 2 sessions|false' && !off.sel && !off.can && replies(hub).length === 0, { kept, off }];
});

const typed = async (p, i, t) => { await openRow(p, i); await typeReply(p, t); };
const later = async (p, re) => { await click(p, 'document.querySelector("#later-btn")'); await pickItem(p, re); };
const waitsOf = (hub) => hub.hub.outbox.items.filter((i) => i.when).map((i) => ({ to: num(i.targetId), text: i.text, status: i.status, when: i.when, detail: i.detail }));
const outText = 'document.querySelector("#panel-outbox").textContent';
def('F6', 'a reply waits until a time: quick picks and an own time, shown in AM/PM, on the row and taken back', async ({ open, hub }) => {
  const p = await open('/', SET());
  await openRow(p, 3); await click(p, 'document.querySelector("#later-btn")');
  const off = await p.eval('[...document.querySelectorAll("#ddmenu.on .ddi")].every(n=>n.getAttribute("aria-disabled")==="true")'); await p.key('Escape');
  await typeReply(p, 'in an hour ' + HTML); await click(p, 'document.querySelector("#later-btn")');
  const menu = await p.eval('[...document.querySelectorAll("#ddmenu.on .ddi,#ddmenu.on .ddh")].map(n=>n.textContent.replace("✓",""))');
  const t0 = Date.now();
  // late in the evening the time is tomorrow's, and the words have to say so
  const day = (ms) => (new Date(ms).getDate() === new Date(t0).getDate() ? '' : 'tomorrow at '), D1 = day(t0 + 3600000), D0 = day(t0 + 900000);
  await pickItem(p, '/^In 1 hour/');
  await p.waitFor(`/Waits until ${D1}\\d+:\\d\\d [AP]M/.test(${outText})`);
  const one = waitsOf(hub)[0], box = await p.eval('document.querySelector("#reply-text").value');
  const H = `${row(3)}.offsetHeight`, mark = await p.eval(`({on:!${row(3)}.querySelector('.waitmark').hidden,title:${row(3)}.querySelector('.waitmark').title,h:${H},other:${row(8)}.offsetHeight})`);
  // taken back: the text is in the box again and nothing waits
  await click(p, `document.querySelector('#panel-outbox .take')`); await p.waitFor('document.querySelector("#reply-text").value.startsWith("in an hour")');
  const back = await p.eval(`document.querySelector('#reply-text').value`); await p.waitFor(`${row(3)}.querySelector('.waitmark').hidden`);
  const left = waitsOf(hub).filter((x) => x.status === 'waiting').length;
  // an own time: one that has passed and one too far off are refused in the form
  await later(p, '/^Another time/'); await p.waitFor('!!document.querySelector("dialog[open] input.dt")');
  const loc = (ms) => { const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };
  const put = async (ms) => { await p.eval(`{const n=document.querySelector('dialog[open] input.dt');n.value='${loc(ms)}';n.dispatchEvent(new Event('input'))}`); await p.eval(`void ${byText("document.querySelector('dialog[open]')", '/Wait until then/')}.click()`); await sleep(150); return p.eval('((document.querySelector("dialog[open]")||{}).textContent||"")'); };
  const past = await put(Date.now() - 7200000), far = await put(Date.now() + 9 * 86400000); await put(Date.now() + 2 * 86400000 + 3600000);
  await p.waitFor(`/Waits until \\w+, \\w+ \\d+ at \\d+:\\d\\d [AP]M/.test(${outText})`);
  const own = waitsOf(hub).find((x) => x.status === 'waiting');
  const good = off && new RegExp('^In 15 minutes · ' + D0 + '\\d+:\\d\\d [AP]M$').test(menu[4]) && menu.some((x) => /^Tomorrow morning · 9:00 AM$/.test(x)) && Math.abs(one.when.at - t0 - 3600000) <= 61000 && one.to === 3 && one.status === 'waiting' && box === '' && mark.on && new RegExp('^A reply waits until ' + D1 + '\\d+:\\d\\d [AP]M\\.$').test(mark.title) && back === 'in an hour ' + HTML && left === 0 && /has passed/.test(past) && /7 days/.test(far) && own && Math.abs(own.when.at - Date.now() - 2 * 86400000 - 3600000) < 120000;
  return [good, { off, menu, one, box, mark, back, left, past: /has passed/.test(past), far: /At most 7 days/.test(far), own }];
});
def('F6@due', 'one whose time comes is handed on, and one that could not go says why, also with the panel closed', async ({ open, hub }) => {
  const p = await open('/', SET());
  await typed(p, 3, 'soon'); await later(p, '/^In 15 minutes/'); await p.waitFor(`/Waits until/.test(${outText})`);
  hub.hub.outbox.items.find((i) => i.when).when.at = Date.now() + 200; // the clock is not turned, the time is brought nearer
  await p.waitFor(`!/Waits until/.test(${outText})&&/Waiting/.test(${outText})&&${row(3)}.querySelector('.waitmark').hidden`, 9000);
  const queued = waitsOf(hub)[0].status;
  await shut(p); await typed(p, 8, 'never'); await later(p, '/^In 15 minutes/'); await p.waitFor(`/Waits until/.test(${outText})`); await shut(p);
  hub.state.list = hub.state.list.filter((s) => num(s.id) !== 8);
  hub.hub.outbox.items.find((i) => i.text === 'never').when.at = Date.now() + 200;
  const said = await toastSays(p, '/Not sent to .*ended before this was due/', 25000);
  await p.eval(`void (async()=>{(await import('/js/later.js')).laterList()})()`); await p.waitFor('/Not sent/.test((document.querySelector("dialog[open]")||{}).textContent||"")');
  const list = await p.eval('document.querySelector("dialog[open]").textContent');
  return [queued === 'queued' && said && /never/.test(list) && /ended before this was due/.test(list), { queued, said, list: list.slice(0, 300) }];
});
def('F6@idle', 'a reply for when the session is idle waits while it works, then goes; polls move nothing', async ({ open, hub }) => {
  hub.state.list[2].flag = 'working';
  const p = await open('/', SET());
  const TOPS = `[...document.querySelectorAll('#accounts .session')].map(n=>Math.round(n.getBoundingClientRect().top)+'/'+n.offsetHeight).join()`;
  await typed(p, 3, 'when idle'); const a = await p.eval(TOPS);
  await later(p, '/^When it is idle/'); await p.waitFor(`/Waits until this session is idle/.test(${outText})&&!${row(3)}.querySelector('.waitmark').hidden`);
  await sleep(1500); const still = waitsOf(hub)[0].status, b = await p.eval(TOPS);
  hub.state.list[2].flag = 'idle';
  const went = await p.waitFor(`/Waiting/.test(${outText})&&!/Waits until/.test(${outText})`, 9000);
  return [a === b && still === 'waiting' && went && waitsOf(hub)[0].status === 'queued', { same: a === b, still, went }];
});
def('G16', 'a reply waits for another session, picked from a list that can be searched, and goes when it is done', async ({ open, hub }) => {
  hub.state.list[5].flag = 'working'; hub.state.list[5].title = 'The other one ' + HTML;
  const p = await open('/', SET());
  await typed(p, 3, 'after that'); await later(p, '/^When another session is done/');
  await p.waitFor('!!document.querySelector("dialog[open] .later-pick")');
  const self = await p.eval(`[...document.querySelectorAll('dialog[open] .later-pick b')].some(n=>n.textContent===${row(3)}.querySelector('.title').textContent)`);
  const none = await p.eval(`${byText("document.querySelector('dialog[open]')", '/^Wait for it/')}.disabled`); // nothing picked yet
  await p.type('other one'); await sleep(100);
  const hits = await p.eval('[...document.querySelectorAll("dialog[open] .later-pick li")].filter(n=>n.getClientRects().length).map(n=>n.textContent)');
  await p.eval('void document.querySelector("dialog[open] .later-pick li:not([hidden]) button").click()');
  await p.eval(`void ${byText("document.querySelector('dialog[open]')", '/^Wait for it/')}.click()`);
  await p.waitFor(`/Waits until "The other one <img src=x/.test(${outText})`);
  const w = waitsOf(hub)[0]; await sleep(1500); const still = waitsOf(hub)[0].status, imgs = await p.eval('document.querySelectorAll("#panel img,#accounts img,dialog img").length');
  hub.state.list[5].flag = 'idle';
  const went = await p.waitFor(`/Waiting/.test(${outText})&&!/Waits until/.test(${outText})`, 9000);
  return [!self && none === true && hits.length === 1 && num(w.when.after) === 6 && w.to === 3 && still === 'waiting' && !imgs && went, { self, hits, w, still, imgs, went }];
});
for (const [w, ts, theme] of [[375, 100, 'dark'], [375, 140, 'light'], [1280, 100, 'light']]) def('G16@' + w + '/' + ts + '/' + theme, 'Later, its menu, its two sheets and the list of them fit with long texts and can be read', async ({ open, hub }) => {
  const long = 'Reworking' + 'TheWholeInventoryReplicationController'.repeat(3) + ' ' + HTML;
  hub.state.list[0].title = long; hub.state.list[1].title = long;
  const p = await open('/', { width: w, height: 800, theme, settings: { reduceMotion: true, refresh: 3, textSize: ts } });
  await typed(p, 1, long.repeat(3)); const res = {};
  const fit = (sel) => p.eval(`(()=>{const d=document.querySelector('${sel}'),b=d.getBoundingClientRect(),all=[...d.querySelectorAll('*')].filter(n=>n.getClientRects().length);return [b.left>=0&&b.right<=innerWidth&&b.bottom<=innerHeight,d.scrollWidth-d.clientWidth<=1,all.filter(n=>n.scrollWidth>n.clientWidth+1&&getComputedStyle(n).overflowX==='visible'&&getComputedStyle(n).display!=='inline').length===0].join()})()`);
  const shot = async (n) => { if (SHOTS) await p.shot(SHOTS + '/G16-' + n + '-' + w + '-' + ts + '-' + theme + '.png'); };
  res.row = await p.eval(`(()=>{const r=[...document.querySelectorAll('.reply-go .btn')].map(n=>n.getBoundingClientRect());return [r.length===2,Math.abs(r[0].top-r[1].top)<2,r[1].right<=innerWidth,document.querySelector('.reply-row').scrollWidth<=document.querySelector('.reply-row').clientWidth+1].join()})()`);
  await click(p, 'document.querySelector("#later-btn")'); res.menu = (await fit('#ddmenu')).split(',').slice(0, 1).join(); await shot('menu'); await pickItem(p, '/^Another time/');
  await p.waitFor('!!document.querySelector("dialog[open] input.dt")'); res.time = await fit('dialog[open]'); await shot('time'); await p.key('Escape'); await p.waitFor('!document.querySelector("dialog[open]")');
  await later(p, '/^When another session/'); await p.waitFor('!!document.querySelector("dialog[open] .later-pick")'); res.after = await fit('dialog[open]'); await shot('after');
  await p.type('TheWhole'); await sleep(100); await p.eval(`void ${byText("document.querySelector('dialog[open]')", '/^Wait for it/')}.click()`); await p.waitFor(`/Waits until "/.test(${outText})`);
  res.panel = await p.eval('["#panel",".panel-body","#panel-outbox"].filter(q=>{const n=document.querySelector(q);return n.scrollWidth>n.clientWidth+1}).join()');
  await about(p); // (with large text what waits is in what the panel's one line opens)
  const low = Object.entries(await p.eval(`(${CONTRAST})(['#panel-outbox .out-wait'])`)).filter(([, v]) => v === null || v < 4.5); await shot('panel');
  await later(p, '/^Replies for later/'); await p.waitFor('/Replies for later/.test((document.querySelector("dialog[open] h2")||{}).textContent||"")');
  res.list = await fit('dialog[open]'); await shot('list');
  const all = [res.time, res.after, res.list, res.menu].join().split(',').every((x) => x === 'true') && res.row === 'true,true,true,true' && res.panel === '';
  return [all && !low.length, { ...res, low }];
});

def('F22', 'a new-session form is kept as a template, filled in, renamed, deleted, and never sent by picking', async ({ open, hub }) => {
  const p = await open('/', SET()), V = '[document.querySelector("#new-cwd").value,document.querySelector("#new-model").value,document.querySelector("#new-prompt").value].join("|")';
  const T = '#tpl-btn', st = 'document.querySelector("#new-status").textContent', press = (re) => p.eval(`void ${byText("[...document.querySelectorAll('dialog[open]')].at(-1)", re)}.click()`);
  const fillForm = (c, m, t) => p.eval(`{document.querySelector('#new-cwd').value=${JSON.stringify(c)};document.querySelector('#new-model').value=${JSON.stringify(m)};document.querySelector('#new-prompt').value=${JSON.stringify(t)}}`);
  const menu = async () => { await click(p, `document.querySelector('${T}')`); await p.waitFor('!!document.querySelector("#ddmenu.on")'); return p.eval('[...document.querySelectorAll("#ddmenu.on .ddi,#ddmenu.on .ddh")].map(n=>n.textContent.replace("✓",""))'); };
  const pick = async (re) => { await click(p, `document.querySelector('${T}')`); await pickItem(p, re); };
  const nameIt = async (n, ok) => { await p.waitFor('!!document.querySelector("dialog[open] input[maxlength=\\"40\\"]")'); await p.eval('{const n=document.querySelector("dialog[open] input[maxlength=\\"40\\"]");n.value="";n.focus()}'); await p.type(n); await press(ok); await sleep(200); };
  await click(p, 'document.querySelector("#new-btn")'); await p.waitFor('document.querySelector("#new-dialog").open');
  const [none, model] = await p.eval('[0,-1].map(i=>[...document.querySelector("#new-model").options].at(i).value)'), first = await menu(); await p.key('Escape');
  await fillForm('D:\\claude\\one', model, 'Fix it ' + HTML); await pick('/^Save as a template/'); await nameIt('Fix ' + HTML.slice(0, 20), '/^Save$/');
  const saved = await p.eval(st);
  await fillForm('D:\\claude\\two', none, 'My own words'); await pick('/^Fix /');
  const filled = await p.eval(V), told = await p.eval(st);
  await pick('/^Put back/'); const back = await p.eval(V);
  await pick('/^Rename/'); await pickItem(p, '/^Fix /'); await nameIt('Second', '/^Rename$/');
  const names = await p.eval('JSON.parse(localStorage.getItem("hub-templates")).map(x=>x.name).join()');
  // another load of the page still has it; it is not on the hub and nothing was sent
  await p.goto('/'); await click(p, 'document.querySelector("#new-btn")'); await p.waitFor('document.querySelector("#new-dialog").open');
  const again = await menu(); await p.key('Escape'); await pick('/^Second/'); const f2 = await p.eval(V);
  const sent = await p.eval('window.__net.log.filter(x=>x.m==="POST").length'), img = await p.eval('document.querySelectorAll("#ddmenu img,dialog img").length+(window.__pwn||0)');
  await pick('/^Delete/'); await pickItem(p, '/^Second/'); const gone = await p.eval('localStorage.getItem("hub-templates")');
  await pick('/^Bring back/'); const ret = await p.eval('JSON.parse(localStorage.getItem("hub-templates")).length');
  const open1 = await p.eval('document.querySelector("#new-dialog").open'), one = 'D:\\claude\\one|' + model + '|Fix it ' + HTML;
  await press('/^Start/'); await p.waitFor('!document.querySelector("#new-dialog").open'); const item1 = hub.hub.outbox.items.filter((i) => i.type === 'new_session' && i.cwd === 'D:\\claude\\one').length;
  return [first[0] === 'No templates yet' && /Saved the template/.test(saved) && filled === one && /Nothing is sent until you press Start/.test(told) && back === 'D:\\claude\\two|' + none + '|My own words' && names === 'Second' && again.includes('Second') && f2 === one && sent === 0 && !img && gone === '[]' && ret === 1 && open1 && item1 === 1, { first, saved, filled, told, back, names, again, f2, sent, img, gone, ret, open1, item1 }];
});
def('F22@375', 'the templates button and its menu fit a phone; storage that is off says so', async ({ open }) => {
  const p = await open('/', { ...SET(), width: 375, height: 740 });
  await click(p, 'document.querySelector("#new-btn")'); await p.waitFor('document.querySelector("#new-dialog").open');
  await p.eval('document.querySelector("#new-prompt").value="x".repeat(3000)');
  await p.eval('void (Storage.prototype.setItem=()=>{throw new Error("off")})');
  await click(p, 'document.querySelector("#tpl-btn")'); const fits = await p.eval('((r)=>r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight)(document.querySelector("#ddmenu").getBoundingClientRect())');
  if (SHOTS) await p.shot(SHOTS + '/F22-375.png');
  await pickItem(p, '/^Save as a template/'); await p.waitFor('!!document.querySelector("dialog[open] input[maxlength=\\"40\\"]")'); await p.type('One'); await p.key('Enter'); await sleep(200);
  const said = await p.eval('[...document.querySelectorAll("dialog[open]")].at(-1).textContent'), over = await p.eval('document.querySelector("#new-dialog").scrollWidth-document.querySelector("#new-dialog").clientWidth');
  return [fits && /would not keep it/.test(said) && over <= 1, { fits, said: said.slice(0, 160), over }];
});
def('RESTART', 'one taken back on another device is no restart; a hub that says nothing about its start is not said to have', async ({ open, hub }) => {
  const one = item(hub, { text: 'one' }), two = hub.hub.outbox.add({ type: 'reply', targetId: hub.uid(3), targetTitle: 'x', text: 'two', when: { at: Date.now() + 3600000 } });
  const p = await open('/', SET()), RE = '/hub restarted/i.test(window.__toasts)';
  await openRow(p, 1); await p.waitFor('document.querySelectorAll("#panel-outbox .out").length>0');
  // everything the page knew is taken back elsewhere
  for (const i of hub.hub.outbox.items) if (['queued', 'waiting'].includes(i.status)) hub.hub.outbox.cancel(i.id);
  hub.hub.outbox.items.length = 0;
  await sleep(4500); const calm = !(await p.eval(RE));
  // an older hub without the field: the list is empty from one poll to the next
  await rule(p, { m: 'GET', has: '/api/outbox', status: 200, body: { items: [{ id: 'old1', type: 'reply', targetId: hub.uid(1), text: 'x', status: 'queued', createdAt: Date.now() }] }, times: 1 });
  await p.waitFor('window.__net.rules.length===0||window.__net.rules[0].times<1', 6000); await rule(p, { m: 'GET', has: '/api/outbox', status: 200, body: { items: [] } });
  await sleep(4500); const old = !(await p.eval(RE)); await noRules(p);
  return [!!one && !!two && calm && old, { calm, old }];
});

// ---------- what the sessions do
const LONG5 = 'Reworking' + 'TheWholeInventoryReplicationController'.repeat(3) + ' ' + HTML, mins = (n) => Date.now() - n * 60000;
const KEY5 = (n) => String(n).padStart(16, '0');
/** Session i with everything the hub can know: two running and three finished agents, a context with a past, files with texts. */
function work5(hub, i = 1, word = '') {
  const id = hub.uid(i), agent = (n, running) => ({ type: 'tester', description: 'Job ' + n + ' ' + word, model: 'claude-sonnet-5-6', startedAt: mins(20 - n), lastAt: mins(running ? 2 : 6), tokens: 41000 + n, running });
  hub.state.detail[id] = { agents: [agent(1, false), agent(2, true), agent(3, false), agent(4, true), agent(5, false)], context: { compactions: [mins(300), mins(90)], perTurn: 38000, turnsLeft: 3 },
    files: [{ key: KEY5(1), file: 'src/http/server.js ' + word, edits: 25, lastAt: mins(3) }, { key: KEY5(2), file: '.env.local', edits: 1, lastAt: mins(9) }, ...Array.from({ length: 30 }, (_, n) => ({ key: KEY5(n + 3), file: 'public/js/part-' + n + '.js', edits: 1 + n % 3, lastAt: mins(12 + n) }))] };
  hub.state.edits[id] = { [KEY5(1)]: { file: 'src/http/server.js', edits: Array.from({ length: 20 }, (_, n) => ({ at: mins(40 - n), before: n ? 'old ' + n + '\n  ' + word : '', after: n === 19 ? '' : 'new ' + n + '\n  ' + word + 'x'.repeat(n === 18 ? 300 : 0) })) }, [KEY5(2)]: { file: '.env.local', edits: [], hidden: true } };
}
const nameAt = (i) => `${row(i)}.querySelector('.title').textContent`;
const linkOf = (i) => p2(`${row(i)}.querySelector('.xmark')`);
const p2 = (n) => `((n)=>n.hidden?'':n.firstChild.textContent+'|'+n.dataset.k)(${n})`;
const G = (id) => `document.querySelector('#${id}')`;
const family = async (p) => { await viewPick(p, '/^Main and side/'); };

def('F10', 'by family: each coordinator with its workers as an open tree, and the ones without a family together at the end', async ({ open, hub }) => {
  const l = hub.state.list; l[18].flag = 'idle'; l[23].flag = 'working'; l[35].title = 'Two <b>names</b>';
  hub.hub.outbox.add({ type: 'reply', targetId: hub.uid(31), targetTitle: 'x', text: 'later', when: { after: hub.uid(36) } });
  const p = await open('/', SET()); await family(p);
  const look = () => p.eval('[...document.querySelectorAll("#accounts .account")].map(c=>c.querySelector(".acct-head .grp-h").textContent+":"+[...c.querySelectorAll(".row-main")].filter(n=>n.getClientRects().length).map(n=>+n.parentNode.dataset.key.slice(-12)).join())');
  const cards = await look(), fam = cards.slice(0, -1), last = cards.at(-1);
  const all = cards.flatMap((c) => c.split(':')[1].split(',')).length;
  const waits = {}; for (const i of [7, 19, 31, 1]) waits[i] = await p.eval(`${row(i)}.querySelector('.waits').textContent`);
  const who = await p.eval(`[...document.querySelectorAll('#accounts .account:first-child .acctn')].map(n=>n.textContent).join()`), b = await p.eval('document.querySelectorAll("#accounts b").length');
  // a tree that is closed stays closed over polls and is open again in the way the others are; the sort orders the families too
  await click(p, `${li(1)}.querySelector('.fold-toggle')`); await sleep(3600); const shut1 = await p.eval(`${row(6)}.getClientRects().length`);
  await click(p, `${li(1)}.querySelector('.fold-toggle')`); const open1 = await p.eval(`${row(6)}.getClientRects().length`);
  await click(p, 'document.querySelector("#sort-btn")'); await pickItem(p, '/^Last activity/'); await sleep(200); const byLast = (await look())[0];
  await p.goto('/'); const again = await look();
  await viewPick(p, '/^Accounts/'); const gone = await p.eval('[...document.querySelectorAll(".waits")].every(n=>n.hidden)');
  return [fam.length === 6 && /: ?7,12$/.test(fam[0]) && fam.every((c) => / · 2 sessions:\d+,\d+$/.test(c)) && /^On their own:/.test(last) && last.split(',').length === 28 && all === 40 && /waits for you/.test(waits[7]) && /^Quiet while ".*" works$/.test(waits[19]) && /^(A reply w|W)aits until "Two <b>names<\/b>"/.test(waits[31]) && waits[1] === '' && who === 'Account 2,Account 2' && !b && !shut1 && open1 === 1 && /:1,6$/.test(byLast) && again[0] === byLast && gone, { cards, waits, who, b, shut1, open1, byLast, again: again[0], gone }];
});
def('F10@use', 'the filters, the arrow keys, ticking and the answer queue work by family as elsewhere', async ({ open, hub }) => {
  const p = await open('/', SET()); await family(p);
  await click(p, 'document.querySelector(".chip[data-filter=needs]")'); await sleep(200);
  const need = await p.eval('[...document.querySelectorAll("#accounts .session[data-flag=needs_you]")].filter(n=>n.getClientRects().length).length');
  await click(p, 'document.querySelector(".chip[data-filter=all]")'); await sleep(200);
  await p.eval(`${row(7)}.focus()`); await p.key('ArrowDown'); const at = await p.eval('document.activeElement.parentNode.dataset.key.slice(-2)');
  await p.key('x'); await p.waitFor('document.body.classList.contains("selecting")'); const ticks = await p.eval(tickedRows); await p.eval('document.activeElement.blur()'); await p.key('Escape');
  await p.waitFor('!document.body.classList.contains("selecting")'); await p.key('a'); await qShows(p, 32); await p.key('Escape'); await p.waitFor('!document.querySelector("#queue-dialog").open');
  await click(p, `${inCard('On their own')}.querySelector('.cfold')`); await p.waitFor(`!${row(2)}.getClientRects().length`); const sum = await p.eval(`${inCard('On their own')}.textContent`);
  await click(p, `document.querySelector('#accounts .account .cfold')`); await sleep(200); const first = await p.eval('document.querySelector("#accounts .account .csum,#accounts .account .sum").textContent');
  await click(p, `${inCard('On their own')}.querySelector('.cfold')`); hub.state.list = hub.state.list.filter((s) => num(s.id) !== 12); const single = await p.waitFor(`!!${row(7)}.closest('.account').textContent.match(/On their own/)`, 9000);
  return [need === 8 && at === '12' && ticks === '12' && /28 live/.test(sum) && first.length > 0 && single, { need, at, ticks, sum: sum.slice(0, 80), first, single }];
});
def('G2', 'the agents of a session: the running ones with job, model, tokens and quiet time, the finished ones folded away', async ({ open, hub }) => {
  work5(hub, 1, '<b>x</b>'); const p = await open('/', SET()); await openRow(p, 1);
  await p.waitFor(visible('#agents-toggle')); const head = await p.eval(`((n)=>n.querySelector('svg.ic').dataset.ic+' '+n.textContent)(${G('agents-toggle')})`);
  const calm = await p.eval(`${G('work-agents')}.hidden`); await click(p, G('agents-toggle'));
  const LI = `[...${G('work-agents')}.children].map(n=>[...n.children].map(c=>((c.firstElementChild&&c.firstElementChild.dataset.ic)||'')+c.textContent).join('|'))`, a = await p.eval(LI);
  await click(p, `${G('work-agents')}.querySelector('.work-fold button')`); const b = await p.eval(LI);
  // the last running one ends: said by a later poll, the list stays open
  for (const x of hub.state.detail[hub.uid(1)].agents) x.running = false; hub.state.list[0].lastActivityAt = Date.now();
  const done = await p.waitFor(`/Agents · 5 finished/.test(${G('agents-toggle')}.textContent)`, 20000), c = await p.eval(LI), html = await p.eval('document.querySelectorAll("#panel-work b").length');
  await openRow(p, 2); const none = await p.eval(`${G('panel-work')}.hidden`);
  return [head === 'next Agents · 2 running' && calm && a.length === 3 && /^●\|Running: \|Job 2 <b>x<\/b>tester · Sonnet · 41k tokens · quiet for 2 min$/.test(a[0]) && a[2] === '3 finished' && b.length === 6 && /^check\|Finished: /.test(b[3]) && done && c.length === 5 && !html && none, { head, calm, a, b: b.length, done, c, html, none }];
});
def('G4', 'a session stopped by a limit or an error has its own mark, says when the limit resets, and is among those that need you', async ({ open, hub }) => {
  const l = hub.state.list, text = 'You have hit your limit ' + HTML;
  Object.assign(l[0], { stopped: { kind: 'limit', at: mins(12), text } }); Object.assign(l[3], { stopped: { kind: 'error', at: mins(5), text: 'API Error: 529 overloaded' } });
  l[20].stopped = { kind: 'limit', at: mins(3), text: '' }; l[20].account = 'account2'; l[20].accountLabel = 'Account 2';
  const p = await open('/', SET());
  const marks = [await p.eval(flagOf(1)), await p.eval(flagOf(4))], act = await p.eval(`${row(1)}.querySelector('.act').textContent`), other = await p.eval(`${row(21)}.querySelector('.act').textContent`);
  const chips = [await chipIs(p, 'needs'), await chipIs(p, 'working')], n = await p.eval(`${Q('n')}.textContent`), title = await p.eval('document.title'); // (session 1 has a reply on its way already: the queue leaves it out)
  await click(p, 'document.querySelector(".chip[data-filter=needs]")'); await sleep(200); const inF = await p.eval(`[1,4,21].map(i=>[...document.querySelectorAll('.session')].some(n=>+n.dataset.key.slice(-12)===i))`);
  await openRow(p, 1); const box = await p.eval(`${G('panel-stopped')}.innerText`), send = await p.eval('document.querySelector("#reply-text").disabled');
  await openRow(p, 21); const nobody = await p.eval(`${G('panel-stopped')}.innerText`);
  await openRow(p, 4); const err = await p.eval(`${G('panel-stopped')}.innerText`), html = await p.eval('document.querySelectorAll("#panel-stopped b,#panel-stopped img").length+(window.__pwn||0)');
  // the queue has them after the ones that ask, with the same words
  await shut(p); await click(p, 'document.querySelector(".chip[data-filter=all]")'); await qOpen(p); for (let i = 0; i < 4; i++) { await click(p, Q('skip')); await rested(p); await sleep(60); }
  const q = await p.eval(`[${Q('flag')}.querySelector('.word').textContent,${Q('over')}.textContent].join('|')`); await p.key('Escape'); await p.waitFor('!document.querySelector("#queue-dialog").open');
  l[0].stopped = null; const gone = await p.waitFor(`/^Working/.test(${flagOf(1)})&&${Q('n')}.textContent==='10'`, 9000), sent = replies(hub).length;
  return [marks.join() === 'Stopped: limit|limit,Stopped: error|error' && /^Limit resets at \d{4}-\d\d-\d\d \d+:\d\d [AP]M · Editing/.test(act) && /^Editing/.test(other) && /11/.test(chips[0]) && /6/.test(chips[1]) && n === '10' && /^\(11\)/.test(title) && inF.every(Boolean) && /^Stopped by a limit\s+A usage limit stopped it 12 min ago\. The weekly limit resets at \d{4}-\d\d-\d\d \d+:\d\d [AP]M\. It does not go on by itself: write to it after that\.\s+You have hit your limit <img/i.test(box) && !send && /once the limit has reset\.$/.test(nobody.trim()) && /^Stopped by an error[\s\S]*write to it to try again\.\s+API Error: 529/i.test(err) && !html && /^Stopped: error\|An error stopped it/.test(q) && gone && sent === 0, { marks, act, other, chips, n, title, inF, box, nobody, err, html, q, gone, sent }];
});
def('G4@reset', 'the reset time is the last full limit that counts for its model, and nothing is made up', async ({ open }) => {
  const p = await open('/', SET());
  const r = await p.eval(`import('/js/panel-work.js').then(m=>{const h=(n)=>new Date(Date.now()+n*3600000).toISOString(),w=(label,percentUsed,n)=>({label,percentUsed,resetsAt:n===null?null:h(n)});
    const s={account:'a',model:'claude-opus-5-6',stopped:{kind:'limit',at:1}},f=(windows,x={})=>(m.resetOf({...s,...x},{accounts:[{id:'a',windows}]})||{}).label||null;
    return [f([w('5-hour',100,2),w('Weekly · all models',40,30)]),f([w('5-hour',100,2),w('Weekly · all models',99,30)]),f([w('5-hour',100,2),w('Weekly · Fable',100,30)]),f([w('Weekly · Fable',100,30)],{model:'claude-fable-5-2'}),f([w('5-hour',80,2)]),f([w('5-hour',100,-1)]),f([w('5-hour',100,null)]),f([w('5-hour',null,2)]),f([w('5-hour',100,2)],{stopped:{kind:'error'}}),m.resetOf(s,null),m.resetOf(s,{accounts:null}),m.resetOf(s,{accounts:[null,{id:'b'}]})]})`);
  const want = ['5-hour', 'weekly', '5-hour', 'weekly Fable', null, null, null, null, null, null, null, null];
  return [JSON.stringify(r) === JSON.stringify(want), r];
});
def('G5', 'the context line says what is known and nothing else', async ({ open, hub }) => {
  work5(hub, 1); const p = await open('/', SET()); await openRow(p, 1); await p.waitFor(visible('#work-context'));
  const t = await p.eval(`${G('work-context')}.textContent`), tip = await p.eval(`${G('work-context')}.title`);
  const r = await p.eval(`import('/js/panel-work.js').then(m=>[{compactions:[1],perTurn:null,turnsLeft:null},{compactions:[],perTurn:900,turnsLeft:1},{compactions:[],perTurn:38000,turnsLeft:0},{compactions:[],perTurn:null,turnsLeft:null},{compactions:null,perTurn:NaN},null,'x',{compactions:[1,2],perTurn:null,turnsLeft:4}].map(m.contextLine))`);
  hub.state.detail[hub.uid(1)] = { context: { compactions: [], perTurn: null, turnsLeft: null } }; hub.state.list[0].lastActivityAt = Date.now();
  const quiet = await p.waitFor(`${G('panel-work')}.hidden`, 20000);
  return [t === 'Compacted 2 times, 38k a turn, about 3 turns to the line' && /^Compacted: .*[AP]M, .*[AP]M$/.test(tip) && r.join('|') === 'Compacted once|1k a turn, about 1 turn to the line|38k a turn, at the line|||||Compacted 2 times' && quiet, { t, tip, r, quiet }];
});
def('G8', 'the files it changed, newest first; one opens to what stood there before and after, as text', async ({ open, hub }) => {
  work5(hub, 1, HTML); const p = await open('/', SET()); await openRow(p, 1); await p.waitFor(visible('#files-toggle'));
  const head = await p.eval(`((n)=>n.querySelector('svg.ic').dataset.ic+' '+n.textContent)(${G('files-toggle')})`); await click(p, G('files-toggle'));
  const F = (n) => `${G('work-files-list')}.children[${n}]`, note = await p.eval(`${G('work-files')}.innerText.match(/shell commands/g).length`), first = await p.eval(`${F(0)}.innerText`);
  await click(p, F(0) + '.querySelector("button")'); await p.waitFor(`${F(0)}.querySelectorAll('.edit').length===20`);
  const e = await p.eval(`[...${F(0)}.querySelectorAll('.edit')].map(n=>n.innerText.replace(/\\n+/g,' '))`), fewer = await p.eval(`${F(0)}.querySelector('.edits .note').textContent`), html = await p.eval('document.querySelectorAll("#panel-work img,#panel-work b").length+(window.__pwn||0)');
  await click(p, F(1) + '.querySelector("button")'); await p.waitFor(`/holds secrets/.test(${F(1)}.textContent)`); const one = await p.eval(`${F(0)}.querySelector('.edits').hidden`);
  await click(p, F(2) + '.querySelector("button")'); const lost = await p.waitFor(`/does not have these changes any more/.test(${F(2)}.textContent)`);
  await click(p, F(2) + '.querySelector("button")'); await sleep(100); const closed = await p.eval(`${F(2)}.querySelector('.edits').hidden`);
  // the agents take the place of the files, and the other way round
  await click(p, G('agents-toggle')); const swap = await p.eval(`${G('work-files')}.hidden+'|'+${G('work-agents')}.hidden+'|'+${G('files-toggle')}.getAttribute('aria-expanded')`);
  return [head === 'next Files · 32' && note === 1 && /^src\/http\/server\.js <img[\s\S]*25 edits · 3 min ago$/.test(first) && /^\w+.*Before old 19 .*Taken out\.$/.test(e[0]) && /Before old 18 .*After new 18/.test(e[1]) && /Written new 0/.test(e[19]) && !/Before/.test(e[19]) && /The 20 newest of 25 edits/.test(fewer) && !html && one && lost && closed && swap === 'true|false|false', { head, note, first, e0: e[0], e19: e[19], fewer, html, one, lost, closed, swap }];
});
def('G11', 'two sessions that changed the same file are marked on both rows; the panel names file and session and goes there', async ({ open, hub }) => {
  const l = hub.state.list; l[1].title = 'Other ' + HTML;
  l[0].clash = [{ file: 'src/shared.js', with: [hub.uid(2)], at: mins(4) }, { file: 'src/two.js', with: [hub.uid(2), hub.uid(3)], at: mins(9) }]; l[1].clash = [{ file: 'src/shared.js', with: [hub.uid(1)], at: mins(4) }];
  const p = await open('/', SET({ rowsAll: true })), a = [await p.eval(linkOf(1)), await p.eval(linkOf(2)), await p.eval(linkOf(4))], tip = await p.eval(`${row(1)}.querySelector('.xmark').title`);
  await openRow(p, 1); const list = await p.eval(`[...${G('panel-links')}.children].map(n=>[...n.children].map(c=>c.textContent).join('|'))`);
  await click(p, `${G('panel-links')}.querySelector('.goto')`); const there = await p.waitFor(`document.querySelector('#panel-title').textContent===${nameAt(2)}`), html = await p.eval('document.querySelectorAll("#panel-links img,#accounts img").length+(window.__pwn||0)');
  l[0].clash = l[1].clash = null; const gone = await p.waitFor(`!${linkOf(1)}&&!${linkOf(2)}&&${G('panel-links')}.hidden`, 9000);
  return [a.join() === 'Same file|clash,Same file|clash,' && /src\/shared\.js, src\/two\.js/.test(tip) && list.length === 2 && /^Same file as\|Other <img.*\|src\/shared\.js\nsrc\/two\.js\n/.test(list[0]) && there && !html && gone, { a, tip, list, there, html, gone }];
});
def('G13', 'doubled successors are a question on both rows and a hint in the panel, not an error', async ({ open, hub }) => {
  const l = hub.state.list; l[0].double = [hub.uid(4)]; l[3].double = [hub.uid(1), '00000000-0000-4000-8000-000000000999'];
  const p = await open('/', SET({ rowsAll: true })), a = [await p.eval(linkOf(1)), await p.eval(linkOf(4))], flag = await p.eval(flagOf(1));
  await openRow(p, 1); const t = await p.eval(`${G('panel-links')}.innerText`); await click(p, `${G('panel-links')}.querySelector('.goto')`); const there = await p.waitFor(`document.querySelector('#panel-title').textContent===${nameAt(4)}`), n = await p.eval(`${G('panel-links')}.children.length`);
  const colour = await p.eval(`((n)=>{const v=document.createElement('i');v.style.color='var(--warnfg)';document.body.append(v);const w=getComputedStyle(v).color;v.remove();return getComputedStyle(n).color!==w})(${row(1)}.querySelector('.xmark'))`);
  return [a.join() === 'Same task?|double,Same task?|double' && /^Working/.test(flag) && /^Perhaps the same task as/.test(t) && /can be closed/.test(t) && there && n === 1 && colour, { a, flag, t, there, n, colour }];
});
def('G12', 'the Studio or Blender it used last is a quiet line; two in one are marked on both rows', async ({ open, hub }) => {
  const l = hub.state.list, tool = (kind, name, shared, ago = 4) => ({ kind, id: kind + name, name, lastAt: mins(ago), shared });
  l[0].tools = [tool('roblox', 'Arena <b>1</b>', [hub.uid(3)]), tool('roblox', 'Old place', [], 40), tool('blender', '', [])]; l[2].tools = [tool('roblox', 'Arena <b>1</b>', [hub.uid(1)])]; l[4].tools = [tool('blender', '', [])];
  const p = await open('/', SET({ rowsAll: true })), a = [1, 3, 5].map(linkOf), m = []; for (const x of a) m.push(await p.eval(x));
  await openRow(p, 1); await p.waitFor(visible('#work-tools')); const t = await p.eval(`${G('work-tools')}.textContent`), k = await p.eval(`${G('panel-links')}.innerText`);
  await openRow(p, 5); const q = await p.eval(`${G('work-tools')}.textContent+'|'+${G('panel-links')}.hidden`), html = await p.eval('document.querySelectorAll("#panel b:not(.reply-to)").length'); // (the reply box's own "To: …" apart)
  // three kinds at once: the worst one, and how many more
  l[0].clash = [{ file: 'a.js', with: [hub.uid(3)], at: mins(1) }]; l[0].double = [hub.uid(3)]; const all = await p.waitFor(`${linkOf(1)}==='Same file +2|clash'`, 9000);
  return [m.join() === 'Shared Studio|shared,Shared Studio|shared,' && t === 'Last used: Roblox Studio "Arena <b>1</b>", 4 min ago · Blender, 4 min ago' && /^Same Roblox Studio as/.test(k) && q === 'Last used: Blender, 4 min ago|true' && !html && all, { m, t, k, q, html, all }];
});
const ODD5 = [undefined, null, 'x', 7, {}, [], [null], [{}], { kind: 'other' }];
def('B5@old', 'an older hub, empty fields and odd ones: the board and the panel look as before', async ({ open, hub }) => {
  const l = hub.state.list, F = ['stopped', 'clash', 'double', 'tools', 'parentId'];
  l.forEach((s, i) => { for (const [k, f] of F.entries()) if (i % 9 && f !== 'parentId') s[f] = ODD5[(i + k) % ODD5.length]; });
  const p = await open('/', SET()), rows = await p.eval('document.querySelectorAll(".row-main").length'), marked = await p.eval('[...document.querySelectorAll(".xmark,.waits")].filter(n=>!n.hidden).length');
  const parts = [];
  for (const [i, d] of [{ agents: null, context: null, files: null }, { agents: [], context: { compactions: [] }, files: [] }, { agents: 'x', context: 5, files: {} }, { agents: [null, {}], context: null, files: [null, {}] }].entries()) {
    hub.state.detail[hub.uid(i + 2)] = d; await openRow(p, i + 2); await sleep(350); parts.push(await p.eval('["panel-stopped","panel-links","work-context","work-tools","files-toggle","agents-toggle"].filter(i=>{const n=document.getElementById(i);return !n.hidden&&n.getClientRects().length}).join()'));
  }
  await family(p); const fam = await p.eval('document.querySelectorAll(".row-main").length');
  // no such route at all: asked once for each opening, the messages are there
  await rule(p, { m: 'GET', has: '/detail', status: 404, body: { error: 'not_found' } }); await p.eval('void (window.__net.log.length=0)'); await openRow(p, 1); l[0].lastActivityAt = Date.now(); await sleep(9500);
  const asked = await p.eval('window.__net.log.filter(x=>x.url.endsWith("/detail")).length'), msgs = await p.eval(msgsIn);
  return [rows === 35 && !marked && parts.slice(0, 3).every((x) => x === '') && fam === 40 && asked === 1 && msgs, { rows, marked, parts, fam, asked, msgs }];
});
def('B5@poll', 'a poll in the middle moves nothing: the open list, its place and the read texts stay', async ({ open, hub }) => {
  work5(hub, 1); const l = hub.state.list; l[0].tools = [{ kind: 'roblox', id: 'r1', name: 'Arena', lastAt: mins(4), shared: [] }];
  const p = await open('/', SET()); await openRow(p, 1); await p.waitFor(visible('#files-toggle')); await click(p, G('files-toggle'));
  const F = (n) => `[...${G('work-files-list')}.children].find(n=>n.dataset.key==='${KEY5(n)}')`;
  await click(p, F(1) + '.querySelector("button")'); await p.waitFor(`${F(1)}.querySelectorAll('.edit').length===20`); await p.eval(`{${G('work-files')}.scrollTop=200;window.__keep=${F(1)}.querySelector('.edit')}`);
  const LOOK = `JSON.stringify([${G('work-files')}.scrollTop,window.__keep.isConnected,document.querySelector('#msgs').getBoundingClientRect().top,document.querySelector('#msgs').offsetHeight,document.querySelector('.panel-body').scrollTop])`;
  await sleep(500); await p.eval('window.__shift=0'); const a = await p.eval(LOOK);
  l[0].lastActivityAt = Date.now(); hub.state.detail[hub.uid(1)].files.push({ key: KEY5(90), file: 'z.js', edits: 1, lastAt: mins(90) });
  await p.waitFor(`/· 33$/.test(${G('files-toggle')}.textContent)`, 20000); const b = await p.eval(LOOK), shift = await p.eval('window.__shift');
  // the other session of the row takes nothing of it over, not even from an answer that comes late
  await rule(p, { m: 'GET', has: hub.uid(1) + '/detail', after: 1500, times: 1 }); if (!await p.waitFor('window.__net.log.filter(x=>x.url.includes("/detail")&&x.got).length>0', 20000)) throw new Error('the late /detail answer never arrived');
  await openRow(p, 3); await sleep(1800); const other = await p.eval(`[${G('panel-work')}.hidden,${G('work-files')}.hidden,${G('work-files-list')}.children.length].join()`);
  // a new edit of the open file is read
  await openRow(p, 1); await p.waitFor(visible('#files-toggle')); await click(p, G('files-toggle')); await click(p, F(1) + '.querySelector("button")'); await p.waitFor(`${F(1)}.querySelectorAll('.edit').length===20`);
  hub.state.edits[hub.uid(1)][KEY5(1)].edits.push({ at: Date.now(), before: 'q', after: 'fresh one' }); Object.assign(hub.state.detail[hub.uid(1)].files[0], { edits: 26, lastAt: Date.now() }); l[0].lastActivityAt = Date.now() + 1;
  const fresh = await p.waitFor(`/fresh one/.test(${F(1)}.querySelector('.edit').textContent)`, 20000), reads = await p.eval('window.__net.log.filter(x=>x.url.includes("/edits?")).length');
  return [a === b && JSON.parse(a)[1] && shift < 0.01 && /^true,true/.test(other) && fresh && reads === 3, { a, b, shift, other, fresh, reads }];
});
def('B5@view', 'a view-only device sees all of it and can still send nothing', async ({ open, hub }) => {
  work5(hub, 1); const l = hub.state.list; l[0].clash = [{ file: 'a.js', with: [hub.uid(2)], at: mins(1) }]; l[0].stopped = { kind: 'limit', at: mins(3), text: 'x' };
  const p = await open('/', { ...SET(), device: 'view' }); await family(p); await openRow(p, 1); await p.waitFor(visible('#files-toggle')); await click(p, G('files-toggle')); await click(p, `${G('work-files-list')}.querySelector('button')`);
  const read = await p.waitFor(`${G('work-files-list')}.querySelectorAll('.edit').length===20`), seen = await p.eval('["panel-stopped","panel-links","panel-work"].every(i=>!document.getElementById(i).hidden)');
  await click(p, `${G('panel-links')}.querySelector('.goto')`); const there = await p.waitFor(`document.querySelector('#panel-title').textContent===${nameAt(2)}`);
  const r = await p.eval(`({post:window.__net.log.filter(x=>x.m!=='GET').length,send:${visible('#reply-form .btn-primary')}&&!document.querySelector('#reply-form .btn-primary').disabled})`);
  return [read && seen && there && r.post === 0 && !r.send, { read, seen, there, ...r }];
});
def('B5@motion', 'the lists fold with motion on, stand at once without it, and leave nothing behind', async ({ open, hub }) => {
  work5(hub, 1);
  const run = async (reduceMotion) => {
    const p = await open('/', { settings: { reduceMotion, refresh: 3 } }); await openRow(p, 1); await p.waitFor(visible('#files-toggle')); await sleep(600);
    await p.eval(`void (window.__an=0,(function f(){window.__an=Math.max(window.__an,${G('panel-work')}.getAnimations({subtree:true}).filter(a=>a.playState==='running'&&!(a instanceof CSSTransition)).length);if(!window.__stop)requestAnimationFrame(f)})())`);
    await click(p, G('files-toggle')); await sleep(600); await click(p, `${G('work-files-list')}.querySelector('button')`); await p.waitFor(`${G('work-files-list')}.querySelectorAll('.edit').length===20`); await sleep(500);
    await click(p, G('agents-toggle')); await sleep(100); await click(p, G('agents-toggle')); await click(p, G('agents-toggle')); await sleep(900);
    const on = await p.eval(`${visible('#work-agents')}&&!${G('work-agents')}.classList.contains('m-closing')`); await click(p, G('agents-toggle')); const off = await p.waitFor(`${G('work-agents')}.hidden`); await sleep(400);
    return p.eval(`({n:window.__an,on:${on},off:${off},left:${G('panel-work')}.getAnimations({subtree:true}).filter(a=>!(a instanceof CSSTransition)&&a.playState==='running').length,style:[...document.querySelectorAll('#panel-work,#panel-work *')].filter(n=>n.getAttribute('style')).length})`);
  };
  const full = await run(false), calm = await run(true);
  return [full.n > 0 && full.on && full.off && !full.left && !full.style && calm.n === 0 && calm.on && calm.off && !calm.style, { full, calm }];
});
for (const [w, ts, theme] of [[375, 100, 'dark'], [375, 140, 'light'], [768, 100, 'light'], [1280, 100, 'dark'], [1280, 140, 'light'], [1920, 100, 'light'], [1920, 100, 'dark'], [768, 100, 'dark'], [375, 100, 'light']]) def('B5@' + w + '/' + ts + '/' + theme, 'the new marks and parts fit with long texts, no row is taller, the messages stay the main thing, all can be read', async ({ open, hub }) => {
  const l = hub.state.list, tool = (i) => ({ kind: 'roblox', id: 'r', name: LONG5, lastAt: mins(4), shared: [hub.uid(i)] });
  work5(hub, 1, LONG5); l[23].flag = 'working'; l[0].stopped = { kind: 'limit', at: mins(12), text: LONG5 };
  const p = await open('/', { width: w, height: 800, theme, settings: { reduceMotion: true, refresh: 3, textSize: ts, rowsAll: theme === 'light' } }); // both kinds of rows
  const H = `[1,2,3,4].map(i=>[...document.querySelectorAll('.session')].find(n=>+n.dataset.key.slice(-12)===i).querySelector('.row-main').offsetHeight).join()`, h0 = await p.eval(H);
  Object.assign(l[0], { clash: [{ file: 'src/' + LONG5, with: [hub.uid(2)], at: mins(4) }], tools: [tool(3)], double: [hub.uid(4)] });
  l[1].clash = [{ file: 'src/x.js', with: [hub.uid(1)], at: mins(4) }]; l[2].tools = [tool(1)]; l[3].double = [hub.uid(1)];
  await p.waitFor(theme === 'light' ? `${linkOf(1)}==='Same file +2|clash'` : `/clash$/.test(${linkOf(1)})`, 9000); const h1 = await p.eval(H);
  const cutRow = await p.eval(`[1,2,3,4].flatMap(i=>[...document.querySelectorAll('.session')].filter(n=>+n.dataset.key.slice(-12)===i).flatMap(n=>{const r=n.querySelector('.row-main').getBoundingClientRect();return [...n.querySelector('.row-main').querySelectorAll('.flag,.xmark,.ago,.ctxnum')].filter(x=>x.getClientRects().length&&(x.getBoundingClientRect().right>r.right+1||x.scrollWidth>x.clientWidth+1&&getComputedStyle(x).display!=='inline')).map(x=>i+x.className)}))`);
  const shot = async (n) => { if (SHOTS) await p.shot(SHOTS + '/B5-' + n + '-' + w + '-' + ts + '-' + theme + '.png'); }; await shot('board');
  const over = 'document.scrollingElement.scrollWidth-document.scrollingElement.clientWidth', wide = [await p.eval(over)];
  await openRow(p, 1); await p.waitFor(visible('#files-toggle')); await sleep(200);
  const PANEL = `(()=>{const d=document.querySelector('#panel'),b=d.getBoundingClientRect(),all=[...d.querySelectorAll('#panel-stopped,#panel-stopped *,#panel-links *,#panel-work,#panel-work *')].filter(n=>n.getClientRects().length);return {over:all.filter(n=>n.scrollWidth>n.clientWidth+1&&getComputedStyle(n).overflowX==='visible'&&getComputedStyle(n).display!=='inline').map(n=>n.id||n.className).slice(0,5),out:all.filter(n=>n.getBoundingClientRect().right>b.right+1).length,body:document.querySelector('.panel-body').scrollWidth-document.querySelector('.panel-body').clientWidth,msgs:document.querySelector('#msgs').offsetHeight}})()`;
  const shutH = await p.eval(PANEL); await shot('panel');
  await about(p); { const o = await p.eval(PANEL); shutH.over.push(...o.over); shutH.out += o.out; } // the one line that holds them, opened
  const low = Object.entries(await p.eval(`(${CONTRAST})(['.xmark[data-k=clash]','.xmark[data-k=shared]','.xmark[data-k=double]','.flag[data-need=limit]','#panel-stopped h3','#panel-stopped-line','#panel-stopped-text','#panel-links .lk','#panel-links p','.goto','#agents-toggle','#work-context','#work-tools'])`)).filter(([, v]) => v === null || v < 4.5);
  await click(p, G('files-toggle')); await click(p, `${G('work-files-list')}.querySelector('button')`); await p.waitFor(`${G('work-files-list')}.querySelectorAll('.edit').length===20`); await p.eval(`${G('panel-work')}.scrollIntoView()`); const files = await p.eval(PANEL); await shot('files');
  low.push(...Object.entries(await p.eval(`(${CONTRAST})(['#work-files-note','.work-file .meta','.side-h','.side pre','.edit time'])`)).filter(([, v]) => v === null || v < 4.5));
  await click(p, G('agents-toggle')); await p.eval(`${G('panel-work')}.scrollIntoView()`); const agents = await p.eval(PANEL); await shot('agents'); low.push(...Object.entries(await p.eval(`(${CONTRAST})(['#work-agents .job','#work-agents .meta','.work-fold button'])`)).filter(([, v]) => v === null || v < 4.5));
  await shut(p);
  if (w > 640) await family(p); else { await click(p, 'document.querySelector("#sort-btn")'); await pickItem(p, '/^Main and side/'); await sleep(200); }
  await p.eval('scrollTo(0,0)'); await shot('families'); wide.push(await p.eval(over)); low.push(...Object.entries(await p.eval(`(${CONTRAST})(['.waits:not([hidden])'])`)).filter(([, v]) => v === null || v < 4.5));
  const seg = w > 640 ? await p.eval('((n)=>n.scrollWidth-n.clientWidth)(document.querySelector("#subrow"))') : 0;
  const ok = (x) => !x.over.length && !x.out && x.body <= 1 && x.msgs >= 150;
  return [h0 === h1 && !cutRow.length && wide.every((x) => x <= 1) && ok(shutH) && ok(files) && ok(agents) && !low.length && seg <= 1, { h: [h0, h1], cutRow, wide, shutH, files, agents, low, seg }];
});

// ---------- the looks of answering many
const R = (q) => `(${q}).getBoundingClientRect()`;
for (const [w, ts, theme] of [[1280, 100, 'dark'], [375, 100, 'light'], [1280, 140, 'light']]) def('L4@queue/' + w + '/' + ts, 'the queue: one height for its top buttons, air over the first line, the texts end where the reply box ends', async ({ open }) => {
  const p = await open('/', { width: w, height: 800, theme, settings: { reduceMotion: true, refresh: 3, textSize: ts, quick: ['Go on'] } });
  await qOpen(p); await p.waitFor(`${Q('lines')}.querySelectorAll('.msg').length===2`);
  const r = await p.eval(`(()=>{const h=(n)=>Math.round(n.getBoundingClientRect().height),b=${Q('body')},z=parseFloat(getComputedStyle(b).zoom)||1,first=[...b.children].find(n=>n.getClientRects().length);b.scrollTop=0;const right=(n)=>n.getBoundingClientRect().right;return {h:[h(${Q('open')}),h(${Q('close')})],air:first.getBoundingClientRect().top-b.getBoundingClientRect().top,ends:[...${Q('lines')}.querySelectorAll('.msg'),first].map(n=>Math.round((right(n)-right(${Q('text')}))*10)/10),scrolls:b.scrollHeight>b.clientHeight,dlg:document.querySelector('#queue-dialog').scrollWidth-document.querySelector('#queue-dialog').clientWidth,z}})()`);
  if (SHOTS) await p.shot(SHOTS + '/L4-queue-' + w + '-' + ts + '-' + theme + '.png');
  return [r.h[0] === r.h[1] && r.air >= 2 && r.air <= 6 && r.ends.every((x) => Math.abs(x) <= 1) && r.dlg <= 0, r];
});
for (const [w, theme] of [[1280, 'dark'], [375, 'light'], [375, 'dark'], [768, 'light']]) def('L4@several/' + w + '/' + theme, 'the bar for several: one height for its buttons, no empty band, the x in its corner, the outcomes under each other', async ({ open, hub }) => {
  hub.state.list[1].title = 'Short';
  const p = await open('/', { width: w, height: 800, theme, settings: { reduceMotion: true, refresh: 3, quick: ['Go on', 'Stop there and write the handoff'] } });
  await p.waitFor('document.querySelectorAll(".session").length>5'); await selecting(p); await p.waitFor(visible('#several'));
  const r = await p.eval(`(()=>{const q=(s)=>document.querySelector(s).getBoundingClientRect(),a=q('#several-all'),x=q('#several-close'),b=q('#several .several-head b'),bar=q('#several'),n=document.querySelector('#several-names');return {h:[a.height,q('#several-none').height,x.height],words:n.textContent.length,row:Math.abs((b.top+b.bottom)/2-(x.top+x.bottom)/2),corner:Math.round(bar.right-x.right),size:document.querySelector('#several').offsetHeight}})()`);
  const low0 = await p.eval(`(${CONTRAST})(['#several-send'])`), solid = await p.eval(`getComputedStyle(${SV('send')}).opacity`); if (SHOTS) await p.shot(SHOTS + '/L4-several-none-' + w + '-' + theme + '.png');
  for (const i of [2, 3, 4]) await click(p, row(i)); await svSet(p, 'x'); const same = await p.eval('document.querySelector("#several").offsetHeight'); await p.eval(`${row(4)}.scrollIntoView({block:'center'})`); await sleep(250); if (SHOTS) await p.shot(SHOTS + '/L4-several-ticked-' + w + '-' + theme + '.png');
  await click(p, SV('send')); await p.waitFor(`!${SV('result')}.hidden`); const lefts = await p.eval(`[...new Set([...${SV('result')}.querySelectorAll('li span')].map(n=>Math.round(n.getBoundingClientRect().left)))]`); if (SHOTS) await p.shot(SHOTS + '/L4-several-sent-' + w + '-' + theme + '.png');
  return [r.h.every((x) => x === r.h[0]) && r.words > 10 && r.row <= 2 && r.corner <= 10 && low0['#several-send'] >= 4.5 && solid === '1' && same === r.size && lefts.length === 1, { r, low0, solid, same, lefts }];
});
for (const [w, h, theme] of [[375, 740, 'dark'], [375, 740, 'light'], [1280, 800, 'light'], [768, 800, 'dark'], [1920, 900, 'dark']]) def('L4@panel/' + w + '/' + theme, 'the panel: whole rows of quick replies, the messages keep the room, a press goes through a toast', async ({ open }) => {
  const p = await open('/', { width: w, height: h, theme, settings: { reduceMotion: true, refresh: 3, quick: ['Go on', 'Yes, do it', 'Stop there and write the handoff', 'Run the tests again', 'Explain that in one line', 'Commit it', 'Show me the diff'] } });
  await openRow(p, 1); await sleep(300);
  const r = await p.eval(`(()=>{const q=document.querySelector('#panel .quick'),b=q.getBoundingClientRect(),cut=[...q.children].filter(n=>{const x=n.getBoundingClientRect();return x.top<b.bottom-1&&x.bottom>b.bottom+1}).length,d=document.querySelector('#panel').getBoundingClientRect(),foot=d.bottom-b.top;return {cut,foot:Math.round(foot/d.height*100),body:document.querySelector('.panel-body').offsetHeight}})()`);
  const hits = `(()=>{const t=[...document.querySelectorAll('#toasts .toast')].at(-1);if(!t)return null;const a=t.getBoundingClientRect(),w=innerWidth;return {top:Math.round(a.top),in:a.left>=0&&a.right<=w&&a.bottom<=innerHeight,over:[[.1,.2],[.5,.5],[.9,.8]].map(([x,y])=>document.elementFromPoint(a.left+a.width*x,a.top+a.height*y)).filter(n=>n&&n.closest('#toasts')).map(n=>n.className)}})()`;
  const say = (t) => p.eval(`import('/js/util.js').then(m=>{m.toast(${JSON.stringify(t)});return ${hits}})`);
  const one = await say('Queued for the operator'); if (SHOTS) await p.shot(SHOTS + '/L4-panel-toast-' + w + '-' + theme + '.png'); await p.waitFor('!document.querySelector("#toasts .toast")', 9000);
  await p.eval('document.querySelector(".panel-body").scrollTop=1e6'); await sleep(150); const two = await say('Not sent: the session is no longer running. The text is under "Replies for later", where it can be copied.'); if (SHOTS) await p.shot(SHOTS + '/L4-panel-toast2-' + w + '-' + theme + '.png');
  return [r.cut === 0 && r.foot < (w < 700 ? 34 : 50) && one.in && two.in && !one.over.length && !two.over.length, { r, one, two }];
});
def('L4@row', 'the clock stands beside the pill and touches nothing', async ({ open, hub }) => {
  hub.hub.outbox.add({ type: 'reply', targetId: hub.uid(1), targetTitle: 'x', text: 'later', when: { at: Date.now() + 3600000 } });
  const bad = [];
  for (const w of [375, 1280]) for (const theme of ['dark', 'light']) {
    const p = await open('/', { ...SET(), width: w, height: 800, theme }); await p.waitFor(`!${row(1)}.querySelector('.waitmark').hidden`);
    const r = await p.eval(`(()=>{const n=${row(1)},f=n.querySelector('.flag').getBoundingClientRect(),c=n.querySelector('.waitmark').getBoundingClientRect(),t=n.querySelector('.title').getBoundingClientRect();return [c.left-f.right,innerWidth>640?t.left-c.right:t.top-Math.max(c.bottom,f.bottom)+3,Math.abs((c.top+c.bottom)/2-(f.top+f.bottom)/2)].map(Math.round)})()`); // (on a phone the title stands under the pill's line: look-6, 4)
    if (!(r[0] >= 3 && r[1] >= 3 && r[2] <= 1)) bad.push([w, theme, r]); if (SHOTS) await p.shot(SHOTS + '/L4-row-' + w + '-' + theme + '.png');
  }
  return [!bad.length, bad];
});
for (const [w, theme] of [[375, 'dark'], [375, 'light'], [1280, 'dark']]) def('L4@later/' + w + '/' + theme, 'Later: its menu ends under its button, no time is said twice, the sheet waits for a choice, the lists stand on one edge', async ({ open, hub }) => {
  hub.hub.outbox.add({ type: 'reply', targetId: hub.uid(4), targetTitle: 'x', text: 'later', when: { after: hub.uid(12) } });
  const p = await open('/', { width: w, height: 800, theme, settings: { reduceMotion: true, refresh: 3 } }), shot = async (n) => { if (SHOTS) await p.shot(SHOTS + '/L4-later-' + n + '-' + w + '-' + theme + '.png'); };
  await typed(p, 1, 'a reply'); await click(p, 'document.querySelector("#later-btn")'); await p.waitFor('!!document.querySelector("#ddmenu.on")');
  const right = await p.eval(`Math.abs(${R('document.querySelector("#ddmenu")')}.right-${R('document.querySelector("#later-btn")')}.right)`), words = await p.eval('[...document.querySelectorAll("#ddmenu .ddi")].map(n=>n.lastChild.textContent).find(t=>/^Tomorrow/.test(t))'); await shot('menu');
  await pickItem(p, '/^When another session/'); await p.waitFor('!!document.querySelector("dialog[open] .later-pick")');
  const go = `[...document.querySelectorAll('dialog[open] .btn.primary')].at(-1).disabled`, a = await p.eval(go);
  const EDGE = `[...new Set([...document.querySelectorAll('dialog[open] .note-h')].slice(0,8).filter(n=>n.lastElementChild.getBoundingClientRect().top>n.firstElementChild.getBoundingClientRect().bottom-2).map(n=>{const g=document.createRange();g.selectNodeContents(n.lastElementChild);return Math.round(g.getBoundingClientRect().left-n.firstElementChild.getBoundingClientRect().left)}))].join()`, edge = await p.eval(EDGE); await shot('pick');
  await p.type('Session 12 '); await sleep(80); const one = await p.eval(go), mark1 = await p.eval('document.querySelectorAll("dialog[open] .later-pick [aria-pressed=true]").length');
  await p.eval('{const n=document.querySelector("dialog[open] input");n.value="";n.dispatchEvent(new Event("input",{bubbles:true}))}'); const back = await p.eval(go);
  await click(p, 'document.querySelector("dialog[open] .later-pick li:nth-child(3) button")'); const chosen = await p.eval(go); await shot('picked'); await p.key('Escape'); await p.waitFor('!document.querySelector("dialog[open]")', 4000); await p.eval('[...document.querySelectorAll("dialog[open] .btn")].find(b=>/^Close$/.test(b.textContent))?.click()');
  await later(p, '/^Replies for later/'); await p.waitFor('/Replies for later/.test((document.querySelector("dialog[open] h2")||{}).textContent||"")'); const edge2 = await p.eval(EDGE); await shot('list');
  return [right <= 1 && /^Tomorrow morning · 9:00 AM$/.test(words) && a && !one && mark1 === 1 && back && !chosen && ['', '0'].includes(edge) && ['', '0'].includes(edge2), { right, words, a, one, mark1, back, chosen, edge, edge2 }];
});
for (const [w, theme] of [[375, 'dark'], [1280, 'light']]) def('L4@templates/' + w, 'the templates menu ends where its button ends, inside the dialog', async ({ open }) => {
  const p = await open('/', { ...SET(), width: w, height: 740, theme }); await click(p, 'document.querySelector("#new-btn")'); await p.waitFor('document.querySelector("#new-dialog").open'); await sleep(300);
  await click(p, 'document.querySelector("#tpl-btn")'); await p.waitFor('!!document.querySelector("#ddmenu.on")'); if (SHOTS) await p.shot(SHOTS + '/L4-templates-' + w + '-' + theme + '.png');
  const r = await p.eval(`({off:Math.abs(${R('document.querySelector("#ddmenu")')}.right-${R('document.querySelector("#tpl-btn")')}.right),in:${R('document.querySelector("#ddmenu")')}.right<=${R('document.querySelector("#new-dialog")')}.right,left:${R('document.querySelector("#ddmenu")')}.left>=0})`);
  return [r.off <= 1 && r.in && r.left, r];
});

// ---------- the hub's own state, leaving, quiet hours, sizes, roles, the screen lock
// The board's list as the hub gave it, with another `health` (or none: an older hub) and operator, for every poll from now on
const H24 = 24 * 3600000;
const asHealth = async (p, health, operator) => { await noRules(p); await p.eval(`(async()=>{const d=await (await fetch('/api/sessions')).json();delete d.health;Object.assign(d,${JSON.stringify({ ...(health === undefined ? {} : { health }), ...(operator ? { operator } : {}) })});window.__net.rules.push({m:'GET',has:'/api/sessions',status:200,body:d});window.__net.log.length=0})()`); await p.waitFor('window.__net.log.filter(x=>/\\/api\\/sessions$/.test(x.url)&&x.b).length>0', 9000); await sleep(250); };
const HBAD = () => ({ restart: { needed: true, files: ['http/server.js', '<b>x</b>.js'] },
  operator: { sessionId: '00000000-0000-4000-8000-000000000001', contextTokens: 214000, contextLimit: 240000, account: 'account2', usage: 91 },
  signin: { wrongCodes: 3, newDevices: 4, desktop: 2, logBroken: false, lastAt: Date.now() - 600000 },
  readings: [{ account: 'account2', label: 'Account <i>2</i>', stopsAt: Date.now() + 5400000 }, { account: 'account3', label: 'Account 3', stopsAt: Date.now() + 9000000 }] });
const NOW_ON = () => ({ attached: true, lastSeenAt: Date.now() - 20000 });
const HL = 'document.querySelector("#health")', HT = `(${HL}.getClientRects().length&&getComputedStyle(${HL}).visibility==='visible'?${HL}.innerText.replace(/\\s+/g,' ').trim():'')`;
const openHealth = async (p) => { await click(p, HL); await p.waitFor('!!document.querySelector("dialog[open] .health-l")'); await sleep(200); };
const HITEMS = '[...document.querySelectorAll("dialog[open] .health-l li")].map(n=>n.dataset.id)';

def('G31', 'one line says the most important thing, a press shows all of it with what to do; names stay text; nothing while all is well', async ({ open }) => {
  const p = await open('/', SET({ usageAlert: 0 })); await asHealth(p, HBAD(), NOW_ON());
  const line = await p.eval(HT), n = await p.eval('[...document.querySelectorAll(".health")].filter(n=>n.getClientRects().length).length'); await openHealth(p);
  const ids = await p.eval(HITEMS), text = await p.eval('document.querySelector("dialog[open] .health-l").innerText'), html = await p.eval('document.querySelectorAll(".health-l b b,.health-l i").length');
  const todo = await p.eval('[...document.querySelectorAll("dialog[open] .health-l li")].every(l=>l.querySelector(".todo").textContent.length>10)');
  const low = Object.entries(await p.eval(`(${CONTRAST})(['.health-l b','.health-l p','.health-l .todo'])`)).filter(([, v]) => v === null || v < 4.5); await p.key('Escape'); await p.waitFor('!document.querySelector("dialog[open]")');
  await asHealth(p, { restart: { needed: false, files: [] }, operator: { ...HBAD().operator, contextTokens: 9000, usage: 12 }, signin: { wrongCodes: 0, newDevices: 0, desktop: 0, logBroken: false, lastAt: null }, readings: [] }, NOW_ON());
  const well = await p.eval(HT);
  return [line === '3 wrong codes and 2 new sign-ins in the last 24 hours 3 more' && n === 1 && ids.join() === 'signin,operator,restart,readings' && todo && !html && /<b>x<\/b>\.js/.test(text) && /<i>2<\/i>/.test(text) && /npm stop\s+npm start/.test(text) && /tray icon/.test(text) && !/\b(1[3-9]|2[0-3]):\d\d/.test(text) && !low.length && well === '', { line, ids, html, low, well }];
});
def('G31@real', 'the hub itself: a changed file of its code and a wrong code each bring the line, by a poll', async ({ open, hub }) => {
  const p = await open('/', SET()); const was = await p.eval(HT);
  fs.writeFileSync(path.join(hub.project, 'src/cli.js'), '// changed after the start'); hub.hub.audit.append('login_fail', { ip: '127.0.0.1', detail: { reason: 'bad_code' } });
  await p.waitFor(`/wrong code/.test(${HT})`, 45000); await openHealth(p); const at = await p.eval(HITEMS), text = await p.eval('document.querySelector("dialog[open] .health-l").innerText');
  await p.key('Escape'); const all = await p.waitFor('true') && at.includes('signin');
  return [all && (at.includes('restart') ? /cli\.js/.test(text) : false), { was, at }];
});
def('G32', 'the operator: warned of before its context or its account is full, or when it is silent; else its state is on its pill', async ({ open }) => {
  const p = await open('/', SET({ usageAlert: 0 })), op = HBAD().operator, only = (o) => ({ restart: null, signin: null, readings: null, operator: o }), out = [];
  for (const [o, at] of [[{ ...op, contextTokens: 100000, usage: 50 }, NOW_ON()], [{ ...op, contextTokens: 195000, usage: 50 }, NOW_ON()], [{ ...op, contextTokens: 100000, usage: 85 }, NOW_ON()], [{ ...op, contextTokens: 1, usage: null }, { attached: true, lastSeenAt: Date.now() - 9 * 60000 }], [{ ...op, contextTokens: null, contextLimit: null, usage: null }, NOW_ON()]]) { await asHealth(p, only(o), at); out.push(await p.eval(HT)); }
  const tip = await p.eval('document.querySelector("#operator-status").title'); await chatBtn(p); const chat = await p.eval('document.querySelector("#op-health").textContent');
  return [out[0] === '' && out[1] === 'Operator: its context is 81% full' && out[2] === 'Operator: its account has used 85%' && /^Operator: it last checked in 9 ?m/.test(out[3]) && out[4] === '' && /usage is not known/.test(tip) && /^The operator session is running, seen .*\.\n/.test(tip) && tip.endsWith('\n' + chat), { out, tip, chat }];
});
def('G37', 'a sign-in warning stays dismissed over a reload until something newer; the hub\'s own window is told quietly, and not in that window', async ({ open }) => {
  const sign = (o) => ({ restart: null, operator: null, readings: null, signin: { wrongCodes: 0, newDevices: 0, desktop: 0, logBroken: false, lastAt: 1000, ...o } }), t = Date.now() - 60000;
  const p = await open('/', SET({ usageAlert: 0 })); await asHealth(p, sign({ wrongCodes: 1, newDevices: 1, lastAt: t })); const one = await p.eval(HT);
  await openHealth(p); const btns = await p.eval('[...document.querySelectorAll("dialog[open] .health-b button")].map(b=>b.textContent).join()'); await click(p, byText('document.querySelector("dialog[open]")', '/^Dismiss/')); const shut = await p.waitFor('!document.querySelector("dialog[open]")'), gone = await p.eval(HT);
  await p.goto('/'); await asHealth(p, sign({ wrongCodes: 1, newDevices: 1, lastAt: t })); const still = await p.eval(HT);
  await asHealth(p, sign({ wrongCodes: 2, newDevices: 1, lastAt: t + 5000 })); const again = await p.eval(HT);
  await asHealth(p, sign({ newDevices: 2, desktop: 2, lastAt: t + 9000 })); const desk = await p.eval(HT), soft = await p.eval(`${HL}.classList.contains('soft')`);
  await asHealth(p, sign({ logBroken: true, lastAt: null })); const log = await p.eval(HT), bad = await p.eval(`${HL}.classList.contains('bad')`);
  const w = await open('/', { ...SET({ usageAlert: 0 }), init: 'window.pywebview={};' }); await asHealth(w, sign({ newDevices: 2, desktop: 2, lastAt: t + 9000 })); const own = await w.eval(HT);
  return [one === '1 wrong code and 1 new sign-in in the last 24 hours' && btns === 'Security log,Dismiss' && shut && gone === '' && still === '' && /^2 wrong codes/.test(again) && /desktop app signed in 2 times/.test(desk) && soft && /does not add up/.test(log) && bad && own === '', { one, btns, shut, gone, still, again, desk, soft, log, own }];
});
def('G30', 'readings that stop soon: which accounts, by when, what to do; nothing with an empty list', async ({ open }) => {
  const p = await open('/', SET({ usageAlert: 0 })), only = (readings) => ({ restart: null, operator: null, signin: null, readings });
  await asHealth(p, only(HBAD().readings)); const two = await p.eval(HT); await openHealth(p); const text = await p.eval('document.querySelector("dialog[open] .health-l").innerText'); await p.key('Escape'); await p.waitFor('!document.querySelector("dialog[open]")');
  await asHealth(p, only([])); const none = await p.eval(HT);
  return [/^Usage of Account <i>2<\/i> and Account 3 stops moving from .*\d (AM|PM)/.test(two) && /right-click the tray icon of each/.test(text) && none === '', { two, none }];
});
for (const [w, ts] of [[375, 100], [375, 140], [1280, 100], [1280, 140]]) def('G31@' + w + '/' + ts, 'the line comes, changes and goes with a poll and moves nothing; it is one line (whole in two on a phone with large text) and can be pressed; an older hub has none', async ({ open }) => {
  const p = await open('/', { ...SET({ textSize: ts, usageAlert: 0 }), width: w, height: 800 }), where = '[...document.querySelectorAll(".titlerow,.account,.session,#conn")].map(n=>{const r=n.getBoundingClientRect();return Math.round(r.top)+":"+Math.round(r.height)}).join()';
  await asHealth(p, undefined); const old = await p.eval(HT), a = await p.eval(where);
  await p.eval('void(window.__shift=0)'); await asHealth(p, HBAD(), NOW_ON()); const b = await p.eval(where), r = await p.eval(`({t:${HT}.length>0,whole:(n=>n.scrollHeight<=n.clientHeight+1&&n.scrollWidth<=n.clientWidth+1)(document.querySelector('#health-text')),h:${HL}.offsetHeight,right:Math.round(${HL}.getBoundingClientRect().right-innerWidth),page:document.documentElement.scrollWidth-innerWidth,top:${HL}.getBoundingClientRect().top>=document.querySelector('.ctrls').getBoundingClientRect().bottom,under:${HL}.getBoundingClientRect().bottom<=document.querySelector('.account').getBoundingClientRect().top,hit:document.elementFromPoint(${HL}.getBoundingClientRect().left+30,${HL}.getBoundingClientRect().top+9).closest('#health')!==null})`);
  if (SHOTS) await p.shot(SHOTS + '/G31-' + w + '-' + ts + '-dark.png');
  const low = Object.entries(await p.eval(`(${CONTRAST})(['#health-text','#health-more'])`)).filter(([, v]) => v === null || v < 4.5);
  await asHealth(p, undefined); const c = await p.eval(where), shift = await p.eval('window.__shift');
  return [old === '' && a === b && b === c && r.t && (w === 375 && ts === 140 ? r.h <= 38 && r.whole : r.h <= 22) && r.right <= 0 && r.page <= 0 && r.top && r.under && r.hit && shift < 0.001 && !low.length, { old, same: [a === b, b === c], ...r, shift, low, moved: a.split(',').map((x, i) => [i, x, b.split(',')[i]]).filter((x) => x[1] !== x[2]).slice(0, 3) }];
});
def('G31@view', 'a view-only device gets no way to the security log out of the line', async ({ open }) => {
  const p = await open('/', { ...SET({ usageAlert: 0 }), device: 'view' }); await asHealth(p, { ...HBAD(), signin: null }, NOW_ON()); await openHealth(p);
  const r = await p.eval('({ids:[...document.querySelectorAll("dialog[open] .health-l li")].map(n=>n.dataset.id).join(),log:/Security log/.test(document.querySelector("dialog[open]").innerText)})');
  return [r.ids === 'operator,restart,readings' && !r.log, r];
});

// ---------- leaving: until when, and "Ready to leave?" ----------
const openAwayBox = async (p) => { await p.waitFor(visible('#away')); await click(p, 'document.querySelector("#away-sw")'); await p.waitFor('document.querySelector("#away-dialog").open'); };
const awayBody = `JSON.parse(window.__sent||'null')`;
const SPY = `;(()=>{const f=window.fetch;window.fetch=(u,o={})=>{if(String(u)==='/api/away'&&o.method==='POST')window.__sent=o.body;return f(u,o)}})();`;
const typeCode = async (p, code) => { await p.eval('document.querySelector("#away-code").focus()'); await p.type(code); };
def('G34', 'Away until: 1, 3 or 12 hours or an own time, in AM/PM; the pill says until when; 12 hours sends no time', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), init: SPY }); await openAwayBox(p);
  const says = [], pick = async (re) => { await click(p, byText('document.querySelector("#away-until")', re)); await sleep(60); says.push(await p.eval('document.querySelector("#away-says").textContent')); };
  const first = await p.eval('document.querySelector("#away-until [aria-pressed=true]").textContent'); await pick('/^1 hour/'); await pick('/^3 hours/'); await pick('/^12 hours/'); await pick('/^A time/');
  const opts = await p.eval('[...document.querySelector("#away-time").options].map(o=>o.textContent)'), at = await p.eval('Number(document.querySelector("#away-time").value)');
  await typeCode(p, hub.code(true)); await p.eval('document.querySelector("#away-form").requestSubmit()'); const on = await p.waitFor('!document.querySelector("#away-dialog").open'), sent = await p.eval(awayBody), pill = await p.eval('document.querySelector("#away-text").textContent');
  await click(p, 'document.querySelector("#away-sw")'); await p.waitFor('/off$/.test(document.querySelector("#away-text").textContent)'); await openAwayBox(p); await typeCode(p, hub.code()); await p.eval('document.querySelector("#away-form").requestSubmit()'); await p.waitFor('!document.querySelector("#away-dialog").open'); const full = await p.eval(awayBody);
  const t = new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return [first === '12 hours' && says.every((s) => /^Turns itself off at .*\d:\d\d (AM|PM)/.test(s)) && new Set(says).size === 4 && opts.length >= 44 && opts.every((o) => /^\d{1,2}:(00|15|30|45) (AM|PM)( tomorrow)?$/.test(o)) && on && sent.until === at && pill.replace(/\s/g, ' ').includes(t) && full && !('until' in full), { first, says, n: opts.length, sent: sent && sent.until - at, pill, t, full: full && Object.keys(full) }];
});
def('G34@bad', 'a time the hub refuses, a wrong code and a clock that is behind are each said in words; the first keeps the code', async ({ open }) => {
  const p = await open('/', SET()); await openAwayBox(p); const st = 'document.querySelector("#away-status").textContent', out = [];
  for (const [status, body] of [[400, { error: 'bad_until' }], [401, { error: 'denied' }], [409, { error: 'clock_behind' }], [429, { error: 'locked', retryAfterSec: 40 }]]) {
    await p.eval('void(document.querySelector("#away-code").value="")'); await typeCode(p, '1234567'); await rule(p, { m: 'POST', has: '/api/away', status, body, times: 1 }); await p.eval('document.querySelector("#away-form").requestSubmit()'); await p.waitFor(`${st}&&!/Checking/.test(${st})`); out.push([await p.eval(st), await p.eval('document.querySelector("#away-code").value.length'), await p.eval('document.querySelector("#away-dialog").open')]);
  }
  return [/time/i.test(out[0][0]) && !/bad_until/.test(out[0][0]) && out[0][1] === 7 && /not accepted/.test(out[1][0]) && out[1][1] === 0 && /clock/i.test(out[2][0]) && /40 s/.test(out[3][0]) && out.every((o) => o[2]), out];
});
const ITEMS5 = (a) => ['hook', 'operator', 'sleep', 'usage', 'prompts'].map((id, i) => ({ id, ok: a[i], text: 'About ' + id + ' <b>x</b>.' }));
for (const [w, theme] of [[375, 'dark'], [768, 'light'], [1280, 'dark'], [1920, 'light']]) def('G33@' + w, 'Ready to leave: five answers as yes, no or could not tell, what to do for each, and no field moves when they land', async ({ open }) => {
  const p = await open('/', { ...SET(), width: w, height: 900, theme }), at = '["away-title","away-until","away-says","away-code","away-go","away-ready-h"].map(i=>{const r=document.getElementById(i).getBoundingClientRect();return Math.round(r.left)+","+Math.round(r.top)}).join(";")';
  await rule(p, { m: 'GET', has: '/api/away/check', before: 900, status: 200, body: { items: ITEMS5([false, true, null, false, true]) } }); await openAwayBox(p); await sleep(500);
  const wait = await p.eval('[...document.querySelectorAll("#away-items li")].map(n=>n.dataset.ok).join()'), a = await p.eval(at); await p.waitFor('!document.querySelector("#away-items [data-ok=wait]")'); await sleep(100); const b = await p.eval(at);
  const r = await p.eval('({ok:[...document.querySelectorAll("#away-items li")].map(n=>n.dataset.ok).join(),sr:[...document.querySelectorAll("#away-items .sr")].map(n=>n.textContent.trim()).join(" "),todo:[...document.querySelectorAll("#away-items .todo")].map(n=>n.getClientRects().length?1:0).join(),sum:document.querySelector("#away-sum").textContent,html:document.querySelectorAll("#away-items b").length,over:document.querySelector("#away-dialog").scrollWidth-document.querySelector("#away-dialog").clientWidth,page:document.documentElement.scrollWidth-innerWidth})');
  await click(p, byText('document.querySelector("#away-until")', '/^A time/')); await sleep(60); const c = await p.eval(at);
  // on a phone the time takes a line of its own, only once it is asked for: what stands under it moves down by that line, at once
  const Y = (t) => t.split(';').map((x) => Number(x.split(',')[1])), dy = Y(c).map((y, i) => y - Y(b)[i]), grew = dy[0] === 0 && dy[1] === 0 && dy[5] === 0 && new Set(dy.slice(2, 5)).size === 1 && dy[2] > 30 && dy[2] <= 56;
  if (SHOTS) await p.shot(SHOTS + '/G33-' + w + '-' + theme + '.png');
  const low = Object.entries(await p.eval(`(${CONTRAST})(['#away-items p','#away-items .todo','#away-sum','#away-items [data-ok=yes] .ico','#away-items [data-ok=no] .ico','#away-items [data-ok=unknown] .ico'])`)).filter(([, v]) => v === null || v < 4.5);
  return [wait === 'wait,wait,wait,wait,wait' && a === b && (w > 640 ? b === c : grew) && r.ok === 'no,yes,unknown,no,yes' && r.sr === 'No. Yes. Could not tell. No. Yes.' && r.todo === '1,0,1,1,0' && r.sum === '2 things to do first' && !r.html && r.over <= 0 && r.page <= 0 && !low.length, { wait, same: [a === b, b === c], grew, ...r, low, ...(a === b && b === c ? {} : { a, b, c }) }];
});
def('G33', 'the check of the hub itself, one that fails, and an older hub without it: Away can be turned on all the same', async ({ open, hub }) => {
  const p = await open('/', SET()); await openAwayBox(p); await p.waitFor('!document.querySelector("#away-items [data-ok=wait]")'); const real = await p.eval('[...document.querySelectorAll("#away-items li")].map(n=>n.dataset.id+":"+n.dataset.ok).join()'), shut = async () => { await click(p, 'document.querySelector("#away-cancel")'); await p.waitFor('!document.querySelector("#away-dialog").open'); };
  await shut(); await rule(p, { m: 'GET', has: '/api/away/check', status: 500, body: { error: 'internal' }, times: 1 }); await openAwayBox(p); await p.waitFor('/Could not check/.test(document.querySelector("#away-sum").textContent)'); const fail = await p.eval('[...document.querySelectorAll("#away-items li")].every(n=>n.dataset.ok==="unknown")');
  await shut(); await rule(p, { m: 'GET', has: '/api/away/check', status: 404, body: { error: 'not_found' } }); await openAwayBox(p); await p.waitFor('!document.querySelector("#away-ready").getClientRects().length'); const old = await p.eval('document.querySelector("#away-ready").hidden');
  await typeCode(p, hub.code()); await p.eval('document.querySelector("#away-form").requestSubmit()'); const on = await p.waitFor('/until/i.test(document.querySelector("#away-text").textContent)');
  return [/^hook:(no|unknown),operator:yes,sleep:unknown,usage:(yes|no|unknown),prompts:(yes|no|unknown)$/.test(real) && fail && old && on, { real, fail, old, on }];
});

// ---------- stuck minutes, quiet hours, history sizes ----------
const openSet = async (p) => { await click(p, 'document.querySelector("#gear")'); await p.waitFor('document.body.classList.contains("set-view")'); await sleep(200); };
const setSel = (p, q, v) => p.eval(`(()=>{const s=document.querySelector(${JSON.stringify(q)});s.value=${JSON.stringify(v)};s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
def('F17', 'stuck minutes for all in Settings, for one folder from a session\'s menu; a folder\'s name stays text; only control changes them', async ({ open, hub }) => {
  hub.state.list = hub.state.list.map((s, i) => (i ? s : { ...s, cwd: 'D:\\claude\\<b>render</b>' }));
  const p = await open('/', SET()); await click(p, `${row(1)}.nextElementSibling`); await pickItem(p, '/^Stuck time of its folder/'); await p.waitFor('!!document.querySelector("dialog[open] select")'); const first = await p.eval('document.querySelector("dialog[open] select").selectedOptions[0].textContent');
  await setSel(p, 'dialog[open] select', '45'); await click(p, 'document.querySelector("dialog[open] [type=submit]")'); await p.waitFor('/45 min in that folder/.test(window.__toasts)');
  await openSet(p); await p.waitFor('document.querySelectorAll(".stuck-l li").length===1'); const li = await p.eval('({t:document.querySelector(".stuck-l li").innerText.replace(/\\s+/g," "),b:document.querySelectorAll(".stuck-l b").length})');
  await setSel(p, '.stuck-row select', '20'); await p.waitFor('/Stuck after 20 min/.test(window.__toasts)'); const kept = await p.eval('fetch("/api/stuck").then(r=>r.json())');
  await click(p, 'document.querySelector(".stuck-l li button")'); const gone = await p.waitFor('document.querySelector(".stuck-l").hidden');
  const v = await open('/', { ...SET(), device: 'answer' }); await openSet(v); await v.waitFor('document.querySelector(".stuck-row select").value==="20"'); const off = await v.eval('document.querySelector(".stuck-row select").disabled'); await v.key('Escape'); await v.waitFor('!document.body.classList.contains("set-view")'); await click(v, `${row(1)}.nextElementSibling`); await v.waitFor('!!document.querySelector("#ddmenu.on")'); const menu = await v.eval('document.querySelector("#ddmenu").innerText');
  return [/usual|10 min/i.test(first) && /<b>render<\/b>/.test(li.t) && !li.b && kept.minutes === 20 && kept.folders.length === 1 && kept.folders[0].minutes === 45 && gone && off && !/Stuck time/.test(menu), { first, li, kept, gone, off }];
});
def('F17@old', 'a hub without stuck times shows neither the row nor the menu item', async ({ open }) => {
  const p = await open('/', { ...SET(), init: `window.__net.rules.push({m:'GET',has:'/api/stuck',status:404,body:{error:'not_found'}});` }); await openSet(p); await sleep(300); const rowOff = await p.eval('!document.querySelector(".stuck-row").getClientRects().length'); await p.key('Escape'); await p.waitFor('!document.body.classList.contains("set-view")');
  await click(p, `${row(1)}.nextElementSibling`); await p.waitFor('!!document.querySelector("#ddmenu.on")'); const m = await p.eval('document.querySelector("#ddmenu").innerText');
  return [rowOff && !/Stuck time/.test(m), { rowOff }];
});
const QUIETNOW = () => { const d = new Date(), h = d.getHours() * 60, from = (h + 1440 - 60) % 1440; return { quietOn: true, quietFrom: from, quietTo: (h + 180) % 1440 }; };
def('F26', 'quiet hours: no chime and no notice for a session that is not pinned, both for a pinned one; kept in this browser', async ({ open, hub }) => {
  const BEEP = `window.__beeps=0;(()=>{const A=window.AudioContext;if(!A)return;const c=A.prototype.createOscillator;A.prototype.createOscillator=function(){window.__beeps++;return c.call(this)}})();`;
  hub.state.list = hub.state.list.map((s) => ({ ...s, flag: 'idle', need: undefined, question: undefined }));
  const run = async (quiet, pinned) => {
    hub.state.list = hub.state.list.map((s) => ({ ...s, flag: 'idle' })); const p = await open('/', { ...SET({ chime: true, ...quiet }), init: BEEP }); await click(p, 'document.querySelector("#gear")'); await p.s('Input.dispatchMouseEvent', { type: 'mousePressed', x: 5, y: 500, button: 'left', clickCount: 1 }); await p.s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 5, y: 500, button: 'left', clickCount: 1 }); await p.key('Escape'); await sleep(3500);
    if (pinned) { await p.eval(`(async()=>{const c=(await (await fetch('/api/auth/state')).json()).csrfToken;await fetch('/api/sessions/00000000-0000-4000-8000-000000000003/marks',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':c},body:JSON.stringify({pin:true})})})()`); await sleep(3500); }
    await p.eval('void(window.__beeps=0)'); hub.state.list = hub.state.list.map((s, i) => (i === 2 ? { ...s, flag: 'needs_you' } : s)); await p.waitFor('/^Answer 1$/.test(document.querySelector("#queue-btn").textContent)', 9000); await sleep(400);
    return p.eval('window.__beeps');
  };
  const loud = await run({}, false), hush = await run(QUIETNOW(), false), pin = await run(QUIETNOW(), true);
  return [loud > 0 && hush === 0 && pin > 0, { loud, hush, pin }];
});
def('F26@set', 'quiet hours in Settings: from and to in AM/PM, greyed while off, still there after a reload; 375 px wide too', async ({ open }) => {
  const p = await open('/', { ...SET(), width: 375, height: 800 }); await openSet(p); const off = await p.eval('[...document.querySelectorAll(".quiet-row select")].map(s=>s.disabled).join()'), opts = await p.eval('[...document.querySelector(".quiet-row select").options].every(o=>/^\\d{1,2}:[03]0 (AM|PM)$/.test(o.textContent))');
  await click(p, 'document.querySelector(".quiet-row .sw")'); await setSel(p, '.quiet-row select', '1320'); await sleep(200); const over = await p.eval('({page:document.documentElement.scrollWidth-innerWidth,out:[...document.querySelectorAll(".quiet-row *,.stuck-row *,.sizes-card *")].filter(n=>n.getClientRects().length&&n.getBoundingClientRect().right>innerWidth-10).length})');
  await p.goto('/'); await openSet(p); const kept = await p.eval('({on:document.querySelector(".quiet-row .sw").getAttribute("aria-checked"),from:document.querySelector(".quiet-row select").selectedOptions[0].textContent,sets:JSON.parse(localStorage.getItem("hub-settings")).quietFrom})');
  return [off === 'true,true' && opts && over.page <= 0 && !over.out && kept.on === 'true' && kept.from === '10:00 PM' && kept.sets === 1320, { off, opts, over, kept }];
});
for (const [w, theme] of [[375, 'light'], [1280, 'dark']]) def('G40@' + w, 'history sizes: only after a press, says it is counting, by project and the largest, titles stay text, and that the hub cannot delete them', async ({ open, hub }) => {
  hub.state.historiesMs = 900; const p = await open('/', { ...SET(), width: w, height: 900, theme }); await openSet(p); const asked = await p.eval('window.__net.log.filter(x=>x.url.includes("/api/histories")).length');
  await click(p, 'document.querySelector(".sizes-card .btn")'); await sleep(300); const busy = await p.eval('document.querySelector(".sizes-card").innerText'); await p.waitFor('!document.querySelector(".sizes").hidden'); await sleep(150);
  await p.eval('document.querySelector(".sizes-card").scrollIntoView({block:"center"})'); if (SHOTS) await p.shot(SHOTS + '/G40-' + w + '-' + theme + '.png');
  const r = await p.eval('({t:document.querySelector(".sizes-card").innerText,html:document.querySelectorAll(".sizes b b,.sizes img").length+(window.__pwn||0),over:[...document.querySelectorAll(".sizes-card *")].filter(n=>n.scrollWidth>n.clientWidth+1&&getComputedStyle(n).display!=="inline").length,page:document.documentElement.scrollWidth-innerWidth})');
  return [asked === 0 && /Counting/.test(busy) && /3\.1 GB in 415 files/.test(r.t) && /Sample Game/.test(r.t) && /240 MB/.test(r.t) && /<img src=x/.test(r.t) && /cannot delete/.test(r.t) && !r.html && !r.over && r.page <= 0, { asked, r: { ...r, t: r.t.slice(0, 140) } }];
});
def('G40@old', 'a hub that cannot count says so and the button works again', async ({ open }) => {
  const p = await open('/', SET()); await openSet(p); await rule(p, { m: 'GET', has: '/api/histories', status: 404, body: { error: 'not_found' } }); await click(p, 'document.querySelector(".sizes-card .btn")');
  return [await p.waitFor('/needs a restart/.test(document.querySelector(".sizes-card").innerText)&&!document.querySelector(".sizes-card .btn").disabled'), ''];
});

// ---------- the third role ----------
for (const role of ['control', 'answer', 'view']) def('G36@' + role, 'what a device with this role sees and may press on each page', async ({ open, hub }) => {
  hub.ask(); const p = await open('/', { ...SET(), device: role }), c = role === 'control', send = role !== 'view'; await openRow(p, 1); await p.waitFor('document.querySelectorAll("#panel-prompts .pr-card").length>0', 9000);
  const seen = (q) => `[...document.querySelectorAll('${q}')].some(n=>n.getClientRects().length&&getComputedStyle(n).visibility==='visible')`, on = (q) => `(${seen(q)}&&!document.querySelector('${q}').disabled)`;
  if (role === 'answer') { await click(p, 'document.querySelector("#ask-btn")'); await sleep(500); } // what it may not do is said in the opened bar
  await p.eval('document.querySelector("#reply-text").focus()'); // with little room Later comes with the cursor in the box
  const b = await p.eval(`({badge:${seen('.viewonly-badge')}?document.querySelector('.viewonly-badge').textContent:'',fresh:${on('#new-btn')},queue:${on('#queue-btn')},away:${seen('#away')}&&${on('#away-sw')},reply:!document.querySelector('#reply-text').disabled,later:${on('#later-btn')},more:${on('#panel-more')},ask:!document.querySelector('#ask-text').disabled,card:[...document.querySelectorAll('.pr-card button')].some(n=>!n.disabled&&/allow|answer|deny|send/i.test(n.textContent)),els:${seen('.pr-else')},note:${seen('.mayanswer-note')},vo:${seen('#reply-form .viewonly-note')},log:${seen('#audit-link')}})`);
  b.select = await canSelect(p); await p.eval('document.querySelector("#reply-text").focus()'); let sent = null; if (send) { await p.type('from this role'); await click(p, 'document.querySelector("#reply-form [type=submit]")'); sent = await p.waitFor('/Sent\\. Arrives in a moment\\./.test(window.__toasts)'); }
  const mark = await p.eval(`(async()=>{const c=(await (await fetch('/api/auth/state')).json()).csrfToken;return (await fetch('/api/sessions/00000000-0000-4000-8000-000000000003/marks',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':c},body:JSON.stringify({pin:true})})).status})()`);
  await p.goto('/devices.html'); const d = await p.eval(`({name:document.querySelector('.dev[data-current=true] .badge').textContent,roleOff:[...document.querySelectorAll('.dev [data-k=role]')].every(n=>n.disabled),minOff:[...document.querySelectorAll('.dev [data-k=lockmin]')].every(n=>n.disabled),rename:[...document.querySelectorAll('.dev [data-k=rename]')].every(n=>n.disabled),out:!document.querySelector('.dev[data-current=true] [data-k=logout]').disabled,lock:!document.querySelector('#lock').disabled,screen:!document.querySelector('.dev[data-current=true] [data-k=locknow]').disabled,note:${seen('.control-note')}})`);
  await p.goto('/usage.html'); const u = await p.eval(`({tiles:document.querySelectorAll('.utile').length,badge:document.body.className})`);
  const logs = await p.eval(`fetch('/api/audit').then(r=>r.status)`);
  const okB = b.fresh === c && b.select === send && b.queue === send && b.away === c && b.reply === send && b.later === send && b.more === send && b.ask === c && b.card === send && b.els === !send && b.note === (role === 'answer') && b.vo === !send && b.log === c && b.badge === { control: '', answer: 'May answer', view: 'View only' }[role];
  const okD = d.name === { control: 'Control', answer: 'May answer', view: 'View only' }[role] && d.roleOff === !c && d.minOff === !c && d.rename === !c && d.out && d.lock === c && d.screen && d.note === !c;
  p.logs.length = 0; // (the refused calls above are asked for on purpose)
  return [okB && okD && (!send || sent) && mark === (send ? 200 : 403) && u.tiles === 5 && logs === (c ? 200 : 403), { b, d, sent, mark, logs }];
});
def('G36@set', 'only a control device sets the role; a changed role shows on that device\'s open page at once, and a card says where to answer', async ({ open, hub }) => {
  hub.ask(); const q = await open('/', { ...SET(), device: 'view' }), p = await open('/devices.html'), id = hub.view.id;
  await q.waitFor('document.querySelector(".pr-else")'); const words = await q.eval('(document.querySelector(".pr-else")||{}).textContent||""'); // View only: where to answer
  const sel = `.dev[data-key="${id}"] [data-k=role]`, opts = await p.eval(`[...document.querySelector('${sel}').options].map(o=>o.textContent).join()`), was = await p.eval(`document.querySelector('.dev[data-key="${id}"] .dev-may').textContent`);
  await setSel(p, sel, 'answer'); await p.waitFor(`document.querySelector('.dev[data-key="${id}"] .badge').textContent==='May answer'`); const now = await p.eval(`document.querySelector('.dev[data-key="${id}"] .dev-may').textContent`);
  const none = await p.eval('fetch("/api/devices").then(r=>r.json()).then(d=>d.devices.filter(x=>x.role==="answer").length)');
  await q.goto('/'); const there = await q.eval('document.body.className'), may = await q.waitFor('!document.querySelector(".pr-else")&&[...document.querySelectorAll(".pr-card button")].some(n=>!n.disabled&&/allow|deny/i.test(n.textContent))');
  return [opts === 'Control,May answer,View only' && was !== now && /repl/i.test(now) && none === 1 && /may-answer/.test(there) && !/view-only/.test(there) && /prompts/.test(now) && /at the PC/.test(words) && !!may, { opts, was, now, none, words, may }];
});
def('G36@decide', 'a card has its buttons for this role as the hub says, and none when the hub is set to say no', async ({ open, hub }) => {
  // (the hub reads that setting once at its start, so its answer is changed on the way in)
  hub.ask(); const p = await open('/', { ...SET(), device: 'answer', init: `(()=>{const f=window.fetch;window.fetch=async(u,x)=>{const r=await f(u,x);if(!/\\/api\\/auth\\/state$/.test(String(u)))return r;const d=await r.json();d.device.canDecide=false;return new Response(JSON.stringify(d),{status:r.status,headers:{'Content-Type':'application/json'}})}})();` }); await p.waitFor('document.querySelectorAll(".pr-card").length>0');
  const r = await p.eval('({can:[...document.querySelectorAll(".pr-card button")].some(n=>!n.disabled&&/allow|deny/i.test(n.textContent)),els:!!document.querySelector(".pr-else"),away:!!document.querySelector("#away").getClientRects().length&&!document.querySelector("#away-sw").disabled})');
  const y = await open('/', { ...SET(), device: 'answer' }); await y.waitFor('document.querySelectorAll(".pr-card button").length>0');
  const own = await y.eval('({can:[...document.querySelectorAll(".pr-card button")].some(n=>!n.disabled&&/allow|deny/i.test(n.textContent)),els:!!document.querySelector(".pr-else"),away:!!document.querySelector("#away").getClientRects().length&&!document.querySelector("#away-sw").disabled})');
  return [!r.can && r.els && !r.away && own.can && !own.els && !own.away, { no: r, own }];
});
def('G36@fall', 'a device that loses control while a page is open: the open dialog closes, typing stays, the page follows without a reload', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), device: 'second' }); await openRow(p, 1); await p.eval('document.querySelector("#reply-text").focus()'); await p.type('half a reply'); await click(p, 'document.querySelector("#new-btn")'); await p.waitFor('document.querySelector("#new-dialog").open');
  hub.hub.devices.setRole(hub.second.id, 'answer'); await rule(p, { m: 'POST', has: '/api/new-session', status: 403, body: { error: 'forbidden' }, times: 1 });
  await p.eval(`import('/js/api.js').then(m=>m.authState())`); const shut = await p.waitFor('!document.querySelector("#new-dialog").open'); const r = await p.eval('({t:document.querySelector("#reply-text").value,off:document.querySelector("#reply-text").disabled,c:document.body.className})');
  return [shut && r.t === 'half a reply' && !r.off && /may-answer/.test(r.c), { shut, ...r }];
});

// ---------- the screen lock ----------
const SECRETS = (hub) => [...hub.state.list.slice(0, 40).flatMap((s) => [s.title, s.activity, s.question]), ...hub.state.history.map((m) => m.text.slice(0, 40)), 'half a reply', 'half a question', 'Dismissed <note>'].filter((t) => t && t.length > 7);
const LEAKS = (hub) => `(()=>{const L=${JSON.stringify(SECRETS(hub))},box=[document.documentElement.outerHTML,document.documentElement.textContent,document.title,...[...document.querySelectorAll('input,textarea')].map(n=>n.value),...Object.keys(sessionStorage).map(k=>sessionStorage[k]),...Object.keys(localStorage).map(k=>localStorage[k]),JSON.stringify(history.state)].join('\\n'),esc=(t)=>t.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');return [...new Set(L)].filter(t=>box.includes(t)||box.includes(esc(t))||box.includes(JSON.stringify(t).slice(1,-1)))})()`;
const LOCKED = 'document.body.classList.contains("page-locked")&&!!document.querySelector("#unlock-code")';
const unlock = async (p, code) => { await p.eval('document.querySelector("#unlock-code").focus()'); await p.type(code); await p.eval('document.querySelector("#unlock-code").form.requestSubmit()'); };
const LOCKSHOT = [[375, 'dark'], [768, 'light'], [1280, 'dark'], [1920, 'light']];
for (const [w, theme] of LOCKSHOT) def('G35@' + w, 'locked: no text of a session is left in the document, the title or the storage; after the code he is where he was, with what he had typed', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), width: w, height: 800, theme }); await p.eval('document.querySelector("#search").value="session";document.querySelector("#search").dispatchEvent(new Event("input",{bubbles:true}))'); await sleep(200); await openRow(p, 7);
  await p.eval('document.querySelector("#reply-text").focus()'); await p.type('half a reply'); await p.eval('(()=>{const n=document.querySelector("#ask-text");n.value="half a question";n.dispatchEvent(new Event("input",{bubbles:true}))})()'); await p.waitFor('document.querySelectorAll("main[data-view]").length===4', 9000); await sleep(600);
  const before = await p.eval(LEAKS(hub)); await p.eval(`import('/js/lock.js').then(m=>m.lockNow())`); const locked = await p.waitFor(LOCKED); await sleep(1200); const left = await p.eval(LEAKS(hub));
  const look = await p.eval(`({title:document.title,kids:document.body.children.length,views:document.querySelectorAll('[data-view]').length,ss:Object.keys(sessionStorage).filter(k=>/^hub-/.test(k)).join(),focus:document.activeElement.id,page:document.documentElement.scrollWidth-innerWidth,bg:getComputedStyle(document.querySelector('.login-card')).borderRadius})`);
  if (SHOTS) await p.shot(SHOTS + '/G35-' + w + '-' + theme + '.png');
  const n = (await p.eval('window.__net.log.length=0,0'), await sleep(3500), await p.eval('window.__net.log.filter(x=>/sessions|outbox|prompts|usage|audit/.test(x.url)).length'));
  await unlock(p, hub.code()); const open2 = await p.waitFor('document.body.classList.contains("board-ready")&&!!document.querySelector("#panel")&&document.querySelector("#panel").getClientRects().length>0', 9000); await sleep(500);
  const back = await p.eval('({r:document.querySelector("#reply-text").value,a:document.querySelector("#ask-text").value,q:document.querySelector("#search").value,id:document.querySelector(".session.selected")?.dataset.key.slice(-2)})');
  return [before.length > 5 && locked && !left.length && look.title === 'Relay' && look.kids === 1 && !look.views && /^(hub-reminded)?$/.test(look.ss) && look.focus === 'unlock-code' && look.page <= 0 && n === 0 && open2 && back.r === 'half a reply' && back.a === 'half a question' && back.q === 'session' && back.id === '07', { before: before.length, left: left.slice(0, 3), look, polled: n, open2, back }];
});
def('G35', 'the hub locks after its minutes: an answer still under way brings nothing back, and a wrong code, the wait and Sign out are said and work', async ({ open, hub }) => {
  const p = await open('/', SET()); await openRow(p, 1); const d = hub.hub.devices.list().find((x) => x.id === hub.control.id), dev = hub.hub.devices.devices.get(hub.control.id);
  await rule(p, { m: 'GET', has: '/api/sessions', after: 1800 }); await p.waitFor('window.__net.log.some(x=>/\\/api\\/sessions$/.test(x.url)&&x.got&&!x.b)', 9000); hub.hub.devices.setLockMinutes(dev, 1, true); dev.activeAt = Date.now() - 61000;
  await noRules(p); const locked = await p.waitFor(LOCKED, 12000); await sleep(2300); const left = await p.eval(LEAKS(hub)), st = 'document.querySelector("#unlock-msg").textContent';
  await unlock(p, '0000000'); await p.waitFor(`/didn't work/.test(${st})`); const empty = await p.eval('document.querySelector("#unlock-code").value'); if (SHOTS) await p.shot(SHOTS + '/G35-wrong-1280-dark.png');
  await rule(p, { m: 'POST', has: '/api/screen/unlock', status: 429, body: { error: 'locked', retryAfterSec: 3 }, times: 1 }); await unlock(p, '1111111'); await p.waitFor(`/Try again in \\d s/.test(${st})`); const off = await p.eval('document.querySelector(".login-card [type=submit]").disabled'), again = await p.waitFor(`/try again now/.test(${st})`, 6000);
  await click(p, byText('document.querySelector(".login-card")', '/^Sign out/')); const out = await p.waitFor('location.pathname==="/login.html"&&!!document.querySelector("#login-form")');
  return [!!d && locked && !left.length && empty === '' && off && again && out && !hub.hub.devices.list().some((x) => x.id === hub.control.id), { locked, left, empty, off, again, out }];
});
def('G35@tabs', 'a second tab of this browser locks and opens with the first; every one of the four pages locks; one opened while locked shows only the lock', async ({ open, hub, br }) => {
  const p = await open('/', SET()); const seen = [];
  const { targetInfo } = await p.s('Target.getTargetInfo'), { targetId } = await br.send('Target.createTarget', { url: 'about:blank', browserContextId: targetInfo.browserContextId }), { sessionId } = await br.send('Target.attachToTarget', { targetId, flatten: true });
  const ev = async (x) => (await br.send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true, userGesture: true }, sessionId)).result.value, until = async (x, ms = 9000) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await ev(x)) return true; } catch {} await sleep(80); } return false; };
  await br.send('Page.enable', {}, sessionId); await br.send('Page.navigate', { url: hub.url + '/devices.html' }, sessionId); await until('document.querySelectorAll(".dev").length>0');
  await until('!!document.querySelector(".dev[data-current=true] [data-k=locknow]")'); await ev('document.querySelector(".dev[data-current=true] [data-k=locknow]").click()'); seen.push(await until(LOCKED), await p.waitFor(LOCKED, 9000));
  for (const u of ['/', '/usage.html', '/audit.html', '/devices.html']) { await br.send('Page.navigate', { url: hub.url + u }, sessionId); await sleep(200); seen.push(await until(LOCKED)); if ((await ev(LEAKS(hub))).length) seen.push(false); }
  await unlock(p, hub.code()); seen.push(await p.waitFor('document.body.classList.contains("board-ready")', 9000), await until('document.querySelectorAll(".dev").length>0', 12000));
  await br.send('Target.closeTarget', { targetId });
  return [seen.every(Boolean) && seen.length === 8, seen];
});
def('G35@use', 'only real input counts as use, about every 20 s at 1 minute; a poll and a script\'s click do not; no minutes, no message', async ({ open, hub }) => {
  const p = await open('/', SET()), n = 'window.__net.log.filter(x=>x.url.includes("/api/screen/active")).length', move = (x) => p.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: 300 }); await move(300); await sleep(300); const never = await p.eval(n);
  await p.eval(`import('/js/api.js').then(async m=>{await m.request('POST','/api/devices/${hub.control.id}',{lockMinutes:1});await m.authState()})`); await click(p, row(2)); await sleep(3300); const script = await p.eval(n);
  await move(320); await sleep(300); const one = await p.eval(n); for (let i = 0; i < 12; i++) { await move(330 + i * 4); await sleep(100); } const still = await p.eval(n);
  return [never === 0 && script === 0 && one === 1 && still === 1, { never, script, one, still }];
});
def('G35@set', 'Lock after … on the Devices page: absent for the desktop window and on an older hub, kept by the hub, in the palette too; 375 px', async ({ open, hub }) => {
  const dev = hub.hub.devices.list().find((x) => x.name === 'Desktop app'); hub.hub.devices.devices.get(dev.id).desktop = true;
  const p = await open('/devices.html', { ...SET(), width: 375, height: 800 }), q = (id) => `.dev[data-key="${id}"] [data-k=lockmin]`; const desk = await p.eval(`!!document.querySelector('${q(dev.id)}')`), first = await p.eval(`document.querySelector('${q(hub.view.id)}').selectedOptions[0].textContent`);
  await setSel(p, q(hub.view.id), '10'); await p.waitFor('/Screen lock changed/.test(window.__toasts)'); const kept = hub.hub.devices.list().find((x) => x.id === hub.view.id).lockMinutes, wide = await p.eval('document.documentElement.scrollWidth-innerWidth');
  await p.key('K', { modifiers: 10 }); await p.waitFor('!!document.querySelector("dialog.palette[open]")'); await p.type('lock this'); await sleep(250); const pal = await p.eval('document.querySelector(".pal-list").innerText'); await p.key('Enter'); const locked = await p.waitFor(LOCKED);
  await unlock(p, hub.code()); await p.waitFor('document.querySelectorAll(".dev").length>0', 9000);
  const o = await open('/devices.html', { ...SET(), init: `(()=>{const f=window.fetch;window.fetch=async(u,x)=>{const r=await f(u,x);if(!/\\/api\\/(devices|auth\\/state)$/.test(String(u)))return r;const d=await r.json();for(const v of d.devices||[d.device]){delete v.lockMinutes;delete v.locked;delete v.canDecide}return new Response(JSON.stringify(d),{status:r.status,headers:{'Content-Type':'application/json'}})}})();` });
  const old = await o.eval('document.querySelectorAll("[data-k=lockmin],[data-k=locknow]").length'); await o.key('K', { modifiers: 10 }); await o.waitFor('!!document.querySelector("dialog.palette[open]")'); await o.type('lock this'); await sleep(250); const oldPal = await o.eval('document.querySelector(".pal-list").innerText');
  return [!desk && first === 'Never' && kept === 10 && wide <= 0 && /Lock this screen now/.test(pal) && locked && old === 0 && !/Lock this screen now/.test(oldPal), { desk, first, kept, wide, locked, old }];
});
def('G35@log', 'the log names the new events in words', async ({ open, hub }) => {
  for (const e of ['screen_locked', 'screen_unlocked', 'screen_unlock_fail', 'screen_lock_set']) hub.hub.audit.append(e, { deviceId: hub.control.id, ip: '127.0.0.1', detail: { minutes: 5 } });
  const p = await open('/audit.html'), t = await p.eval('[...document.querySelectorAll("#rows tr")].slice(0,6).map(r=>r.innerText).join("\\n")');
  return [!/screen_(un)?lock/.test(t) && /screen/i.test(t), t.slice(0, 300)];
});
def('G35@motion', 'with motion on the lock covers at once and nothing of the page is left under it', async ({ open, hub }) => {
  const p = await open('/', { settings: { refresh: 3 } }); await openRow(p, 1); await p.eval(`import('/js/lock.js').then(m=>{window.__p=m.lockNow()})`); await p.waitFor(LOCKED); const now = await p.eval(LEAKS(hub)); await sleep(900); const later2 = await p.eval(LEAKS(hub));
  return [!now.length && !later2.length, { now, later2 }];
});

// ---------- the looks of what a session does
const STOPPED = (hub) => { hub.state.list = hub.state.list.map((s, i) => (i !== 2 ? s : { ...s, flag: 'needs_you', need: 'limit', title: 'Rework the whole inventory replication layer so that every remote validates', stopped: { kind: 'limit', at: Date.now() - 720000, text: 'You have reached your limit. '.repeat(14) }, plan: { done: 3, total: 7, current: 'running the tests' }, tools: [{ kind: 'roblox', id: 'x', name: 'A very long place name '.repeat(9), lastAt: Date.now() - 240000 }], clash: [] })); hub.state.detail[hub.uid(3)] = { agents: [{ type: 'Explore', description: 'Look', running: true, startedAt: 1, lastAt: Date.now() }], context: { compactions: [Date.now() - 9e6], perTurn: 3000, turnsLeft: 20 }, files: Array.from({ length: 12 }, (_, i) => ({ key: 'k' + i, file: 'file' + i + '.js', edits: 2, lastAt: Date.now() })) }; };
// opens the one line that holds what stands over the messages where there is no room for it (js/panel-room.js); says if it was shut
const about = async (p) => { const shut = await p.eval('(()=>{const n=document.querySelector("#about-toggle");return n.getClientRects().length>0&&getComputedStyle(n).visibility!=="hidden"&&n.getAttribute("aria-expanded")!=="true"})()'); if (shut) { await click(p, 'document.querySelector("#about-toggle")'); await sleep(120); } return shut; };
const MSGROOM = `(()=>{const m=document.querySelector('#msgs').getBoundingClientRect(),b=document.querySelector('.panel-body').getBoundingClientRect(),p=document.querySelector('#panel').getBoundingClientRect();return Math.round((Math.min(m.bottom,b.bottom)-Math.max(m.top,b.top))/p.height*100)})()`;
for (const [w, h, ts, least] of [[375, 800, 100, 38], [375, 800, 140, 50], [768, 900, 100, 38], [1280, 800, 100, 33], [1280, 800, 140, 50], [1920, 1000, 100, 38]]) def('LK5@' + w + '/' + ts, 'the panel of a stopped session: messages in sight at once, also with a list open; its parts end at one edge; the pill under the title; one line of steps, agents and files; the facts under the messages', async ({ open, hub }) => {
  STOPPED(hub); const p = await open('/', { ...SET({ textSize: ts }), width: w, height: h, theme: w === 768 ? 'light' : 'dark' }); await openRow(p, 3); await p.waitFor(visible('#files-toggle')); await sleep(400); const room = await p.eval(MSGROOM); if (SHOTS) await p.shot(SHOTS + '/LK5-panel-' + w + '-' + ts + '.png');
  await about(p); // with large text its parts stand in one line that opens
  const r = await p.eval(`(()=>{const R=q=>document.querySelector(q).getBoundingClientRect(),right=['#panel-stopped','#msgs .msg'].map(q=>Math.round(R(q).right)).concat(Math.round(Math.max(R('#reply-text').right,R('#reply-form [type=submit]').right)));return {right,said:R('#panel-stopped-text').height,tools:R('#work-tools').height/parseFloat(getComputedStyle(document.querySelector('#work-tools')).lineHeight||18)/${ts / 100},row:new Set(['#steps-toggle','#agents-toggle','#files-toggle'].map(q=>Math.round(R(q).top))).size,pill:R('#panel-flag').top>=R('#panel-title').bottom-1,over:[...document.querySelectorAll('.panel-body > *')].filter(n=>n.getClientRects().length&&n.getBoundingClientRect().right>R('.panel-body').right).length}})()`);
  await click(p, 'document.querySelector("#panel-stopped-text")'); const whole = await p.eval('document.querySelector("#panel-stopped-text").getBoundingClientRect().height'); await click(p, 'document.querySelector("#panel-stopped-text")');
  await about(p); await click(p, 'document.querySelector("#files-toggle")'); await sleep(400); const files = await p.eval(MSGROOM); if (SHOTS) await p.shot(SHOTS + '/LK5-files-' + w + '-' + ts + '.png');
  return [room >= least && files >= 50 && Math.max(...r.right) - Math.min(...r.right) <= 1 && r.tools <= 2.3 && r.row <= (ts > 100 ? w === 375 ? 3 : 2 : 1) && r.pill && !r.over && whole > r.said * 1.8, { room, files, ...r, whole }];
});
for (const [w, ts] of [[375, 100], [375, 140], [1280, 100], [1280, 140]]) def('LK5@row' + w + '/' + ts, 'rows: the pill on the title\'s first line, its edge as high as the title, the "…" button and the tick beside the title, no size change while selecting', async ({ open }) => {
  const p = await open('/', { ...SET({ textSize: ts }), width: w, height: 900 }), hs = 'JSON.stringify([...document.querySelectorAll(".row-main")].map(n=>n.offsetHeight))', a = await p.eval(hs);
  const r = await p.eval(`(()=>{const z=${ts / 100},bad=[];for(const n of document.querySelectorAll('.session')){const l=n.querySelector('.l1'),f=l.querySelector('.flag').getBoundingClientRect(),t=l.querySelector('.title'),g=document.createRange();if(!l.getClientRects().length)continue;g.selectNodeContents(t);const q=[...g.getClientRects()],one=q[0],m=n.querySelector('.more').getBoundingClientRect(),beside=one.left>f.right-1;const off=beside?Math.abs((f.top+f.bottom)/2-(one.top+one.bottom)/2):0;const e=getComputedStyle(l,'::before');if(off>2.5*z)bad.push('pill '+off);if(!beside&&one.top<f.bottom-2)bad.push('over');if(Math.max(...q.map(x=>x.right))>m.left+1&&q[0].top<m.bottom)bad.push('more');if(parseFloat(e.height)*z<l.getBoundingClientRect().height-1&&parseFloat(e.height)<l.offsetHeight-1)bad.push('edge '+e.height);if(t.getBoundingClientRect().width<120)bad.push('narrow '+Math.round(t.getBoundingClientRect().width))}return [...new Set(bad)].slice(0,6)})()`);
  await selecting(p); await click(p, row(4)); await sleep(150); const b = await p.eval(hs); if (SHOTS) await p.shot(SHOTS + '/LK5-rows-' + w + '-' + ts + '.png');
  return [!r.length && a === b, { r, same: a === b }];
});
for (const w of [375, 1280]) def('LK5@tree' + w, 'families: one line, on the parent\'s text edge, and no two cards with the same heading', async ({ open }) => {
  const p = await open('/', { ...SET({ rowsAll: true }), width: w, height: 900 }); await family(p); await p.waitFor('document.querySelectorAll(".children .session").length>0');
  const r = await p.eval(`(()=>{const s=[...document.querySelectorAll('.session')].find(n=>n.querySelector('.children .session')&&n.querySelector('.children').getClientRects().length),k=s.querySelector('.children .session'),ul=s.querySelector('.children').getBoundingClientRect(),edge=(n)=>n.querySelector('.l1').getBoundingClientRect().left,bar=(n)=>edge(n)+parseFloat(getComputedStyle(n.querySelector('.l1'),'::before').left),g=document.createRange();g.selectNodeContents(s.querySelector('.fold-toggle'));return {line:Math.round((ul.left-edge(s))*10)/10,toggle:Math.round((g.getBoundingClientRect().left-edge(s))*10)/10,bar:Math.round((bar(k)-ul.left)*10)/10,heads:[...document.querySelectorAll('.account .acct-head .grp-h')].map(n=>n.textContent)}})()`);
  if (SHOTS) await p.shot(SHOTS + '/LK5-families-' + w + '.png');
  return [Math.abs(r.line) <= 1 && Math.abs(r.toggle) <= 1.5 && Math.abs(r.bar) <= 1.5 && new Set(r.heads).size === r.heads.length, r];
});
for (const [w, h] of [[375, 760], [768, 900], [1280, 800], [1920, 1000]]) def('LK5@toast' + w, 'a notice of any length stands at the top right inside the window and takes no press; the reply box stays free', async ({ open }) => {
  const p = await open('/', { ...SET(), width: w, height: h }); await openRow(p, 1); const out = [];
  for (const t of ['Short.', 'Waits until tomorrow at 9:00 AM. '.repeat(3), 'Not sent: the operator is away and the message waits. '.repeat(5)]) {
    await p.eval(`import('/js/util.js').then(m=>void m.toast(${JSON.stringify(t)},'warn'))`); await sleep(250);
    out.push(await p.eval(`(()=>{const t=document.querySelector('.toast').getBoundingClientRect(),q=document.querySelector('#panel .reply').getBoundingClientRect(),h=document.elementFromPoint(t.left+t.width/2,t.top+t.height/2);return [t.left<0||t.right>innerWidth||t.top<0||t.bottom>innerHeight?'outside':'',innerWidth-t.right<15||innerWidth-t.right>27?'not right '+Math.round(document.documentElement.clientWidth-t.right):'',t.bottom>q.top&&t.right>q.left?'reply':'',h&&h.closest('#toasts')?'press':''].filter(Boolean)})()`)); if (SHOTS && out.length === 3) await p.shot(SHOTS + '/LK5-toast-' + w + '.png');
    await p.eval('document.querySelectorAll(".toast").forEach(n=>n.remove())');
  }
  return [out.every((o) => !o.length), out];
});
for (const [w, ts, panel] of [[375, 100, 0], [1280, 100, 1], [1280, 140, 0], [1100, 100, 0]]) def('LK5@bar' + w + '/' + ts, 'the tabs and the filter row fit or fade; the title row leaves no button alone on a line', async ({ open }) => {
  const p = await open('/', { ...SET({ textSize: ts }), width: w, height: 900 }); if (panel) await openRow(p, 1); await sleep(300);
  const r = await p.eval(`(()=>{const F=q=>{const n=document.querySelector(q);return n.scrollWidth<=n.clientWidth+1||getComputedStyle(n).maskImage!=='none'},tops={};for(const n of document.querySelectorAll('.ctrls > *'))if(n.getClientRects().length){const r=n.getBoundingClientRect(),k=Math.round((r.top+r.bottom)/20);(tops[k]=tops[k]||[]).push(n.id||n.className)}const t=document.querySelector('.tabs');return {tabs:F('.tabs'),fit:t.scrollWidth-t.clientWidth,chips:F('.chips'),rows:Object.values(tops)}})()`); if (SHOTS) await p.shot(SHOTS + '/LK5-bar-' + w + '-' + ts + '.png');
  return [r.tabs && r.chips && !r.rows.some((x) => x.length === 1 && /^(new|select)-btn$/.test(x[0])) , r];
});
def('LK5@menu', 'the "Later" menu on a phone shows its lines whole', async ({ open }) => {
  const p = await open('/', { ...SET(), width: 375, height: 760 }); await openRow(p, 1); await typeReply(p, 'x'); await click(p, 'document.querySelector("#later-btn")'); await p.waitFor('!!document.querySelector("#ddmenu.on")'); await sleep(200);
  const r = await p.eval('({cut:[...document.querySelectorAll("#ddmenu .ddi span")].filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.textContent),out:document.querySelector("#ddmenu").getBoundingClientRect().left<0||document.querySelector("#ddmenu").getBoundingClientRect().right>innerWidth})'); if (SHOTS) await p.shot(SHOTS + '/LK5-later-375.png');
  return [!r.cut.length && !r.out, r];
});
def('LK5@note', 'what a reply is takes one line, and a press says the rest', async ({ open }) => {
  const p = await open('/', { ...SET(), width: 375, height: 760 }); await openRow(p, 1); const h = await p.eval('document.querySelector(".reply-note").offsetHeight'), box = await p.eval('document.querySelector(".reply").offsetHeight'); await click(p, 'document.querySelector(".reply-note summary")'); await sleep(150);
  const all = await p.eval('document.querySelector(".reply-note").innerText'); return [h <= 24 && box <= 150 && /given at the PC/.test(all), { h, box }];
});

// ---------- the messages keep half of the panel
const RUNNING = (hub) => { STOPPED(hub); hub.state.list = hub.state.list.map((s, i) => (i !== 2 ? s : { ...s, flag: 'working', need: null, stopped: null, contextTokens: 210000, contextLimit: 240000 })); hub.state.detail[hub.uid(3)].agents = Array.from({ length: 6 }, (_, i) => ({ type: 'Explore', description: 'Look at part ' + i, running: true, startedAt: i + 1, lastAt: Date.now() })); };
const PANELAT = `[...document.querySelectorAll('#panel-body,.panel-body,#panel-first > *,#panel-facts,#work-files,#work-agents,#quick,#reply-form,#msgs')].map(n=>{const r=n.getBoundingClientRect();return Math.round(r.top)+':'+Math.round(r.height)}).join()`;
for (const [w, h, ts, free] of [[375, 800, 140, 1], [768, 900, 140, 1], [1280, 800, 140, 1], [1280, 600, 100, 1], [375, 600, 100, 1], [375, 800, 100, 0], [1280, 800, 100, 0], [1920, 1000, 100, 0]]) for (const kind of ['stopped', 'running']) def('ROOM@' + w + 'x' + h + '/' + ts + kind[0], 'a ' + kind + ' session with everything showing: the messages keep half of the panel, also with Files or Agents open; what is folded says what it holds; the reply box and the header stay; a poll moves nothing', async ({ open, hub }) => {
  (kind === 'stopped' ? STOPPED : RUNNING)(hub); const p = await open('/', { ...SET({ textSize: ts }), width: w, height: h, theme: w === 768 ? 'light' : 'dark' }); await openRow(p, 3); await p.waitFor('!document.querySelector("#panel-work").hidden&&!document.querySelector("#files-toggle").hidden'); await sleep(400);
  const tag = w + 'x' + h + '-' + ts + '-' + kind, plain = await p.eval(MSGROOM), line = await p.eval('(()=>{const n=document.querySelector("#about-toggle");return n.getClientRects().length?n.querySelector("svg.ic").dataset.ic+" "+n.textContent:""})()'); if (SHOTS) await p.shot(SHOTS + '/ROOM-' + tag + '-plain.png');
  const shut = await about(p), opened = await p.eval(MSGROOM), says = await p.eval(kind === 'stopped' ? visible('#panel-stopped') : visible('#panel-full')); if (SHOTS && shut) await p.shot(SHOTS + '/ROOM-' + tag + '-opened.png');
  const out = {}; let still = true, list = 0;
  for (const k of ['files', 'agents']) {
    await about(p); await click(p, `document.querySelector("#${k}-toggle")`); await sleep(350); out[k] = await p.eval(MSGROOM); if (k === 'files') list = await p.eval('document.querySelector("#work-files").getBoundingClientRect().height'); if (SHOTS) await p.shot(SHOTS + '/ROOM-' + tag + '-' + k + '.png');
    const a = await p.eval(PANELAT); hub.state.list = hub.state.list.map((s, i) => (i !== 2 ? s : { ...s, contextTokens: (s.contextTokens || 0) + 900 })); await sleep(1300); still = still && a === await p.eval(PANELAT); await click(p, `document.querySelector("#${k}-toggle")`); await sleep(200);
  }
  const back = await p.eval(MSGROOM); await p.eval('document.querySelector("#reply-text").focus()'); await sleep(200); const send = await p.eval('(()=>{const n=document.querySelector("#reply-form [type=submit]").getBoundingClientRect();return n.height>20&&n.bottom<=innerHeight})()'), title = await p.eval('document.querySelector("#panel-title").getBoundingClientRect().height>10');
  return [(free ? plain >= 50 && shut && opened >= 50 && (kind === 'stopped' ? /^next Stopped/ : /^next \d+% full/).test(line) && /3\/7 steps · Agents.* · Files 12$/.test(line) : !shut && !line) && says && out.files >= 50 && out.agents >= 50 && list >= 60 && still && back === plain && send && title, { plain, opened, ...out, list, line, says, still, back, send, title }];
});
// was: the share of the panel the messages take, in %
for (const [w, h, was] of [[375, 800, 41], [1280, 800, 37], [1920, 1000, 42]]) def('ROOM@normal' + w, 'with room and nothing open the panel is as it was: every part in its place, no line, the reply box in full, as much of the messages', async ({ open }) => {
  const p = await open('/', { ...SET(), width: w, height: h }); await openRow(p, 1); await sleep(500);
  const r = await p.eval(`({cls:document.querySelector('#panel').className,line:(document.querySelector('#about-toggle')||document.createElement('i')).getClientRects().length,quick:document.querySelector('#quick').getClientRects().length,note:document.querySelector('.reply-note').getClientRects().length,room:${MSGROOM}})`);
  return [r.cls === 'panel' && !r.line && r.quick === 1 && r.note === 1 && Math.abs(r.room - was) <= 1, r];
});
def('ROOM@keys', 'the folded line opens and closes by the keyboard, keeps the focus, and writing does not close what is being read', async ({ open, hub }) => {
  STOPPED(hub); const p = await open('/', { ...SET({ textSize: 140 }), width: 1280, height: 800 }); await openRow(p, 3); await p.waitFor('!document.querySelector("#files-toggle").hidden'); await sleep(400); const st = () => p.eval('({on:document.activeElement.id,exp:document.querySelector("#about-toggle").getAttribute("aria-expanded"),seen:document.querySelector("#panel-about").getClientRects().length,lean:document.querySelector("#panel").classList.contains("lean")})');
  await p.eval('document.querySelector("#about-toggle").focus()'); await p.key('Enter'); await sleep(200); const a = await st(); await p.key('Enter'); await sleep(200); const b = await st(); await p.key('Enter'); await sleep(200); await p.eval('document.querySelector("#reply-text").focus()'); await sleep(200); const c = await st();
  return [a.on === 'about-toggle' && a.exp === 'true' && a.seen === 1 && b.on === 'about-toggle' && b.exp === 'false' && !b.seen && c.on === 'reply-text' && c.lean && c.seen === 1, { a, b, c }];
});
def('ROOM@asks', 'a prompt or a question that waits stays whole in sight, over the messages, also where the rest is folded', async ({ open, hub }) => {
  STOPPED(hub); hub.state.list = hub.state.list.map((s, i) => (i !== 2 ? s : { ...s, stopped: null, need: 'question', question: 'Which of the two should it be? '.repeat(3) }));
  const p = await open('/', { ...SET({ textSize: 140 }), width: 1280, height: 800 }); await openRow(p, 3); await sleep(500);
  const r = await p.eval(`(()=>{const q=document.querySelector('#panel-question').getBoundingClientRect(),b=document.querySelector('.panel-body').getBoundingClientRect();return {seen:q.height>40&&q.top>=b.top-1&&q.bottom<=b.bottom+1,tight:document.querySelector('#panel').classList.contains('tight')}})()`); if (SHOTS) await p.shot(SHOTS + '/ROOM-question-1280-140.png');
  return [r.seen && r.tight, r];
});
for (const [w, ts, most] of [[375, 100, 400], [375, 140, 660]]) def('LK6@head' + w + '/' + ts, 'the board on a phone: the first session starts high on the screen, nothing is cut; at 100 % History stands beside the title and New beside the search, with large text both share a row under it', async ({ open }) => {
  const p = await open('/', { ...SET({ textSize: ts }), width: w, height: 800 }); await asHealth(p, HBAD(), NOW_ON()); await sleep(200);
  const r = await p.eval(`(()=>{const T=q=>document.querySelector(q).getBoundingClientRect(),h=document.querySelector('#health-text');return {first:Math.round(T('.session').top),row:(${ts}>100?T('.search-box').bottom<=T('#new-btn').top&&T('.search-box').width>=T('.titlerow').width-2:Math.abs((T('.search-box').top+T('.search-box').bottom)-(T('#new-btn').top+T('#new-btn').bottom))<4)&&((m)=>Math.abs((T('#past-btn').top+T('#past-btn').bottom)-(T(m).top+T(m).bottom))<4)(${ts}>100?'#new-btn':'#pageTitle'),cut:h.scrollWidth-h.clientWidth,says:h.textContent,search:Math.round(T('.search-box').width)}})()`); if (SHOTS) await p.shot(SHOTS + '/look6-5-' + w + '-' + ts + '-dark.png');
  return [r.first <= most && r.row && (ts > 100 || r.cut <= 0) && r.search >= 100, r];
});
def('LK6@row', 'a row on a phone: the pill has a line of its own, the title the whole width', async ({ open }) => {
  const out = []; for (const ts of [100, 140]) { const p = await open('/', { ...SET({ textSize: ts }), width: 375, height: 800 }); out.push(...await p.eval(`[...document.querySelectorAll('.row-main .l1')].filter(n=>n.getClientRects().length).map(n=>{const f=n.querySelector('.flag').getBoundingClientRect(),t=n.querySelector('.title').getBoundingClientRect(),l=n.getBoundingClientRect();return t.top>=f.bottom-1&&t.width/l.width>.7})`)); }
  return [out.length > 6 && out.every(Boolean), out.length];
});
def('LK6@tabs', 'the four page tabs fit whole on a phone, on every page, with Settings open and with a scrollbar', async ({ open }) => {
  const out = {}; for (const w of [360, 375]) for (const u of ['/', '/usage.html', '/devices.html', '/audit.html']) { const p = await open(u, { ...SET(), width: w, height: 760 }); out[w + u] = await p.eval('(()=>{const t=document.querySelector(".tabs");return t.scrollWidth-t.clientWidth})()'); if (u === '/') { await openSet(p); out[w + 'set'] = await p.eval('(()=>{const t=document.querySelector(".tabs");return t.scrollWidth-t.clientWidth})()'); } }
  return [Object.values(out).every((x) => x <= 0), out];
});
def('LK6@bar', 'the board\'s title row: one row where it fits, else a second row that starts at the left edge and is as wide as the page', async ({ open }) => {
  const out = {}; let ok = true;
  for (const [w, ts, panel, rows] of [[768, 100, 0, 2], [1280, 100, 0, 1], [1280, 100, 1, 2], [1280, 140, 0, 2], [1920, 100, 0, 1], [1920, 140, 0, 1]]) { const p = await open('/', { ...SET({ textSize: ts }), width: w, height: 900 }); if (panel) { await openRow(p, 1); await sleep(200); }
    const r = await p.eval(`(()=>{const T=q=>document.querySelector(q).getBoundingClientRect(),mid=q=>{const r=T(q);return Math.round((r.top+r.bottom)/2)},t=T('.titlerow');return {rows:new Set(['h1','#operator-status','.search-box','#past-btn','#new-btn'].map(q=>Math.round(mid(q)/8))).size,left:Math.round(T('.search-box').left-t.left),right:Math.round(t.right-T('#new-btn').right),same:Math.abs(mid('.search-box')-mid('#new-btn'))<=2}})()`);
    out[w + '/' + ts + (panel ? 'p' : '')] = r; ok = ok && r.rows === rows && r.same && r.right <= 1 && (rows === 1 || r.left <= 1); if (SHOTS) await p.shot(SHOTS + '/look6-10-' + w + (panel ? 'panel' : '') + '-' + ts + '-dark.png'); }
  return [ok, out];
});
def('LK6@text', 'large text: the quick replies, the reply box and "Reply to several" grow with the rest', async ({ open }) => {
  const sizes = {}; for (const ts of [100, 140]) { const p = await open('/', { ...SET({ textSize: ts }), width: 1280, height: 900 }), H = (q) => p.eval(`document.querySelector(${JSON.stringify(q)}).getBoundingClientRect().height`); await selecting(p); await click(p, row(1)); await click(p, row(2)); await sleep(200); sizes['s' + ts] = await H('.several textarea'); if (SHOTS) await p.shot(SHOTS + '/look6-13-1280several-' + ts + '-dark.png');
    const q = await open('/', { ...SET({ textSize: ts }), width: 1920, height: 1080 }); await openRow(q, 1); await sleep(300); sizes['q' + ts] = await q.eval('document.querySelector("#quick .btn").getBoundingClientRect().height'); sizes['c' + ts] = await q.eval('document.querySelector("#reply-count").getBoundingClientRect().height'); }
  return [['s', 'q', 'c'].every((k) => sizes[k + 140] / sizes[k + 100] > 1.25), sizes];
});
def('LK5@more', 'families with large text: the selected row\'s "…" stands on no title, at 1280 and 375', async ({ open }) => {
  const out = {}; for (const w of [1280, 375]) { const p = await open('/', { ...SET({ textSize: 140 }), width: w, height: 900 }); if (w === 1280) await family(p);
    await click(p, 'document.querySelector(".session .row-main")'); await sleep(500); if (w === 375) await p.eval('document.querySelector("#panel-close").click()'); await sleep(200);
    out[w] = await p.eval(`(()=>{const bad=[],g=document.createRange();let n=0;for(const s of document.querySelectorAll('.session')){const t=s.querySelector(':scope > .row-main .title'),m=s.querySelector(':scope > .more');if(!t||!m||!t.getClientRects().length)continue;n++;g.selectNodeContents(t);const b=m.getBoundingClientRect();for(const r of g.getClientRects())if(r.right>b.left+1&&r.left<b.right&&r.bottom>b.top+1&&r.top<b.bottom-1)bad.push(t.textContent.slice(0,20))}return {n,sel:document.querySelectorAll('.session.selected').length,bad}})()`); if (SHOTS && w === 1280) await p.shot(SHOTS + '/look5-7-1280-140-dark.png'); }
  return [out[1280].n > 3 && out[1280].sel > 0 && !out[1280].bad.length && !out[375].bad.length, out];
});
def('LK6@msg', 'a long message is no scroller of its own: the list scrolls it', async ({ open }) => {
  const p = await open('/', { ...SET(), width: 1280, height: 800 }); await openRow(p, 1); await sleep(300);
  const r = await p.eval('[...document.querySelectorAll("#msgs .msg-t")].map(n=>[n.scrollHeight-n.clientHeight,getComputedStyle(n).overflowY])'); return [r.length > 0 && r.every(([d, o]) => d <= 1 && o === 'visible'), r.slice(0, 5)];
});
def('LK6@set', 'Settings: cards side by side end level (Keystone\'s stretch); sizes in KB; a label the hub cut says so', async ({ open }) => {
  const p = await open('/', { ...SET(), width: 1280, height: 900 }); await openSet(p); await p.waitFor('document.querySelectorAll(".ver-list .set-row").length>1'); await sleep(300);
  const r = await p.eval(`(()=>({gap:((c)=>{const bands=[];let b=null;for(const r of c.sort((x,y)=>x.top-y.top)){if(!b||r.top>=b.end-1){b={end:0,cols:{}};bands.push(b)}b.end=Math.max(b.end,r.bottom);const k=Math.round(r.left);b.cols[k]=Math.max(b.cols[k]||0,r.bottom)}return bands.filter(x=>Object.keys(x.cols).length>1).map(x=>Math.round(Math.max(...Object.values(x.cols))-Math.min(...Object.values(x.cols))))})([...document.querySelectorAll('.setview .set-card')].filter(n=>n.getClientRects().length).map(n=>n.getBoundingClientRect())),kb:/\\d kB/.test(document.querySelector('.setview').innerText),KB:/\\d KB/.test(document.querySelector('.ver-list').innerText),dots:[...document.querySelectorAll('.ver-list .set-lab')].filter(n=>n.textContent.length>=80).every(n=>/…$/.test(n.textContent))}))()`); if (SHOTS) await p.shot(SHOTS + '/look6-11-1280-100-dark.png');
  return [r.gap.length > 0 && Math.max(...r.gap) <= 1 && !r.kb && r.KB && r.dots, r];
});
def('LK6@small', 'phones: a card\'s fold button beside its heading, a device\'s two badges together, no hole in the Away box', async ({ open }) => {
  const p = await open('/', { ...SET(), width: 375, height: 800 }); await p.eval('import("/js/util.js").then(()=>0)'); const chev = await p.eval(`[...document.querySelectorAll('.acct-head')].map(n=>{const c=n.querySelector('.cfold').getBoundingClientRect(),h=n.querySelector('.grp-h').getBoundingClientRect();return Math.round(Math.abs(c.top-h.top))})`);
  await openAwayBox(p); await sleep(300); const hole = await p.eval(`Math.round(document.querySelector('#away-says').getBoundingClientRect().top-document.querySelector('#away-until .seg').getBoundingClientRect().bottom)`); if (SHOTS) await p.shot(SHOTS + '/look6-12-375-100-dark.png');
  const d = await open('/devices.html', { ...SET(), width: 375, height: 800 }); await d.waitFor('document.querySelectorAll(".dev").length>2'); const pills = await d.eval(`[...document.querySelectorAll('.dev-head')].map(n=>new Set([...n.querySelectorAll('.badge')].map(b=>Math.round(b.getBoundingClientRect().top))).size)`); await d.eval('document.querySelector("[data-pending=true]").scrollIntoView({block:"center"})'); if (SHOTS) await d.shot(SHOTS + '/look6-17-375-100-dark.png');
  return [chev.length > 0 && chev.every((x) => x <= 14) && hole >= 0 && hole <= 20 && pills.every((x) => x <= 1), { chev, hole, pills }];
});

// ---------- accent (F35), panel width and two panels (F33), version compare (F36), the hub's own window (F1, F2, F27)
// the window's methods, as desktop/BRIDGE.md says them; `dead`: those that never answer. The size itself is the check's to change.
const DESK = (o = {}) => `;(()=>{const w=window.__w=Object.assign({calls:[],dead:[],mini:false},${JSON.stringify(o)});if(sessionStorage.getItem('w-mini'))w.mini=true;const f=(n,g)=>(...a)=>{w.calls.push([n,...a]);return w.dead.includes(n)?new Promise(()=>{}):w.says&&n in w.says?Promise.resolve(w.says[n]):Promise.resolve(g?g(...a):{ok:true})};
const api={win_state:f('win_state',()=>({ok:true,max:false,fullscreen:false,chrome:true,mini:w.mini}))};for(const n of ['win_min','win_zoom','win_close','win_drag','win_fullscreen','win_frame'])api[n]=f(n);
if(!w.old){api.win_badge=f('win_badge');api.win_notify=f('win_notify',()=>({ok:true,result:'shown'}));api.win_mini=f('win_mini',(v)=>{w.mini=v;return {ok:true}})}window.pywebview={api}})();`;
const told8 = (p, n) => p.eval(`window.__w.calls.filter(c=>c[0]==='${n}').map(c=>c.slice(1))`);
const sess = (hub, i, o) => { hub.state.list = hub.state.list.map((s) => (s.id === hub.uid(i) ? { ...s, ...o } : s)); };
const ASKS = { flag: 'needs_you', need: 'question', question: 'Which colour?' }, WORKS = { flag: 'working', need: null, question: null };
const polls = async (p, n = 2) => { const c = 'window.__net.log.filter(x=>x.url==="/api/sessions"&&x.b).length', was = await p.eval(c); await p.waitFor(`${c}>=${was + n}`, 20000); await sleep(150); };
const mouse = (p, type, x, y, o = {}) => p.s('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...o });
const OVER8 = `document.documentElement.scrollWidth-innerWidth`;
const shot8 = async (p, name) => { if (SHOTS) await p.shot(SHOTS + '/' + name + '.png'); };

for (const theme of ['dark', 'light']) def('F35@' + theme, 'accents: chosen in Settings, kept, words and controls can be read in each one, status colours and the default stay', async ({ open }) => {
  const p = await open('/', { ...SET(), theme }); await openSet(p); const out = {}, bad = []; let status = null;
  const TOK = `(()=>{const d=document.createElement('div');document.body.append(d);const c=(v)=>{d.style.color=v;const m=getComputedStyle(d).color,f=/srgb/.test(m);return m.match(/[\\d.]+(?:e-?\\d+)?/g).slice(0,3).map(x=>f?x*255:+x)},L=(v)=>{const [r,g,b]=v.map(x=>{x/=255;return x<=.03928?x/12.92:((x+.055)/1.055)**2.4});return .2126*r+.7152*g+.0722*b},R=(a,b)=>{a=L(a);b=L(b);return +((Math.max(a,b)+.05)/(Math.min(a,b)+.05)).toFixed(2)};
    const B=c('var(--blue)'),F=c('var(--bluefg)'),K=c('var(--card)'),W=c('var(--canvas)'),T=c('color-mix(in srgb,var(--blue) 22%,var(--card))');const r={blue:B.map(Math.round).join(),white:R([255,255,255],B),onCard:R(B,K),onPage:R(B,W),words:R(F,K),onTint:R(F,T),status:['green','orange','red','okfg','badfg','warnfg','okbg','badbg','warnbg','teal'].map(k=>c('var(--'+k+')').join()).join('|')};d.remove();return r})()`;
  const was = await p.eval('document.documentElement.hasAttribute("data-accent")');
  for (const a of ['blue', 'violet', 'pink', 'ocean', 'slate']) {
    await click(p, `document.querySelector('.acc-b[data-a=${a}]')`); await sleep(60); const t = out[a] = await p.eval(TOK);
    t.seen = (await p.eval(`(${CONTRAST})(['#gear.on'])`))['#gear.on']; t.on = await p.eval(`[...document.querySelectorAll('.acc-b[aria-pressed=true]')].map(n=>n.dataset.a).join()+' '+document.querySelector('.acc-n').textContent`);
    if (t.on !== a + ' ' + a[0].toUpperCase() + a.slice(1) || t.status !== (status ??= t.status) || t.seen < 3 || t.onCard < 3 || t.onPage < 3 || t.words < 4.5 || (a !== 'blue' && (t.white < 4.5 || t.onTint < 4.5))) bad.push(a);
    delete t.status; await shot8(p, 'F35-' + a + '-' + theme);
  }
  const same = out.blue.blue === (theme === 'dark' ? '75,118,255' : '47,91,255');
  await p.goto('/'); const kept = await p.eval('document.documentElement.dataset.accent'); await openSet(p); await click(p, 'document.querySelector(".acc-b[data-a=blue]")'); await p.goto('/');
  return [!was && !bad.length && same && kept === 'slate' && !(await p.eval('document.documentElement.hasAttribute("data-accent")')), { bad, kept, out }];
});
def('F35@odd', 'an accent this page does not know is the default one', async ({ open }) => {
  const p = await open('/', SET({ accent: 'x"]{}', panelWidth: 'wide', notices: 'yes' })); const r = await p.eval('({a:document.documentElement.getAttribute("data-accent"),w:document.documentElement.style.getPropertyValue("--panel-w")})');
  return [r.a === null && r.w === '440px', r];
});

const cmpBtn = (i) => `[...document.querySelectorAll('.ver-list [data-cmp]')].at(${i})`;
const vdOpen = async (p, i) => { await click(p, cmpBtn(i)); await p.waitFor('/differ|Nothing|No file|same/i.test(document.querySelector("dialog.vdiff[open] .status")?.textContent||"")', 20000); };
const vdShut = async (p) => { await p.key('Escape'); await p.waitFor('!document.querySelector("dialog.vdiff")'); };
def('F36', 'versions: what differs from now and from another one, older to newer, the lines as text', async ({ open, hub }) => {
  fs.writeFileSync(path.join(hub.project, 'src/cli.js'), '// v4\n' + HTML + '\nconst a = 1;\n'); fs.writeFileSync(path.join(hub.project, 'src/new.js'), 'new file\n'); fs.rmSync(path.join(hub.project, 'docs/a.md'));
  const p = await open('/', SET()); await openSet(p); await p.waitFor(`!!${cmpBtn(-1)}`); await vdOpen(p, -1);
  const one = await p.eval(`({st:document.querySelector('.vdiff .status').textContent,dir:document.querySelector('.vd-dir').textContent,g:[...document.querySelectorAll('.vd-list section')].map(s=>s.querySelector('h3').textContent+': '+[...s.querySelectorAll('.vd-path')].map(n=>n.textContent).join())})`);
  const asked = await p.eval('window.__net.log.filter(x=>x.url.includes("/diff")).length'); await click(p, '[...document.querySelectorAll(".vd-file")].find(n=>/cli/.test(n.textContent)).querySelector("summary")'); await p.waitFor('document.querySelectorAll(".vd-l").length>0');
  const lines = await p.eval(`[...document.querySelectorAll('.vd-l')].map(n=>n.dataset.s+' '+n.querySelector('.t').textContent)`), safe = await p.eval('!window.__pwn&&!document.querySelector(".vdiff img,.vdiff b")'); await shot8(p, 'F36-now');
  await p.eval(`(()=>{const s=document.querySelector('.vd-with select');s.value=s.options[1].value;s.dispatchEvent(new Event('change',{bubbles:true}))})()`); await p.waitFor('/differ/.test(document.querySelector(".vdiff .status").textContent)&&!/code now/.test(document.querySelector(".vd-dir").textContent)', 20000);
  const two = await p.eval(`({dir:document.querySelector('.vd-dir').textContent,g:[...document.querySelectorAll('.vd-list section')].map(s=>s.querySelector('h3').textContent+': '+[...s.querySelectorAll('.vd-path')].map(n=>n.textContent).join())})`);
  await click(p, 'document.querySelector(".vd-file summary")'); await p.waitFor('document.querySelectorAll(".vd-l").length>0'); const l2 = await p.eval(`[...document.querySelectorAll('.vd-l')].map(n=>n.dataset.s+' '+n.querySelector('.t').textContent)`); await vdShut(p);
  await vdOpen(p, 0); await p.eval(`(()=>{const s=document.querySelector('.vd-with select');s.value=s.options[s.options.length-1].value;s.dispatchEvent(new Event('change',{bubbles:true}))})()`); await p.waitFor('/^Changes from "Before/.test(document.querySelector(".vd-dir").textContent)&&/differ/.test(document.querySelector(".vdiff .status").textContent)', 20000); const back = await p.eval('document.querySelector(".vd-dir").textContent');
  return [one.g.join('|') === 'Changed (1): src/cli.js|Added (1): src/new.js|Removed (1): docs/a.md' && !asked && lines.includes('del // v1') && lines.includes('add // v4') && lines.includes('add ' + HTML) && safe && two.g.join() === 'Changed (1): src/cli.js' && l2.join() === 'del // v1,add // v3' && /^Changes from "Before/.test(two.dir) && /^Changes from "Before/.test(back), { one, lines, two, l2, back, safe, asked }];
});
def('F36@states', 'versions: every answer the hub can give for a file or a version is said in words, and can be tried again', async ({ open }) => {
  const p = await open('/', SET()); await openSet(p); await p.waitFor(`!!${cmpBtn(-1)}`); const out = {}, d = { path: 'src/cli.js', from: 'x', to: 'now', state: 'changed', hunks: [], cut: false };
  for (const [k, r, re] of [['big', { status: 200, body: { ...d, state: 'too_big' } }, /Too big/], ['binary', { status: 200, body: { ...d, state: 'binary' } }, /Not a text file/], ['same', { status: 200, body: { ...d, state: 'same' } }, /same/], ['ends', { status: 200, body: { ...d, hunks: [{ a: 1, b: 1, lines: [['-', 'x'], ['+', 'x']] }] } }, /Only the line ends/],
    ['cut', { status: 200, body: { ...d, cut: true, hunks: [{ a: 1, b: 1, lines: [['-', 'x'], ['+', 'y']] }] } }, /first 2,000/], ['damaged', { status: 409, body: { error: 'damaged' } }, /damaged/], ['link', { status: 409, body: { error: 'unsafe_path' } }, /link or junction/], ['gone', { status: 404, body: { error: 'unknown_path' } }, /Neither side/], ['busy', { status: 409, body: { error: 'busy' } }, /Try again/]]) {
    await vdOpen(p, -1); await rule(p, { m: 'GET', has: '/diff?', ...r }); await click(p, 'document.querySelector(".vd-file summary")'); await p.waitFor(`${re}.test(document.querySelector('.vd-body').textContent)`, 3000);
    const says = await p.eval('document.querySelector(".vd-body").textContent'), again = await p.eval(`!!${byText('document.querySelector(".vd-body")', /Try again/)}`); await noRules(p); let ok = re.test(says) && again === (r.status !== 200);
    if (again) { await click(p, byText('document.querySelector(".vd-body")', /Try again/)); ok = ok && await p.waitFor('document.querySelectorAll(".vd-l").length>0'); } if (!ok) out[k] = says; await vdShut(p);
  }
  await rule(p, { m: 'GET', has: '/plan', status: 409, body: { error: 'damaged' } }); await click(p, cmpBtn(-1)); const whole = await p.waitFor('/version is damaged/.test(document.querySelector(".vdiff .status.error,.vdiff .status").textContent)'); await vdShut(p); await noRules(p);
  for (const device of ['view', 'answer']) { const v = await open('/', { ...SET(), device }); await openSet(v); await sleep(500); if (await v.eval('document.querySelectorAll("[data-cmp]").length')) out[device] = 'sees Compare'; }
  return [!Object.keys(out).length && whole, { out, whole }];
});
for (const [w, ts, theme] of [[375, 100, 'dark'], [375, 140, 'light'], [768, 100, 'light'], [1280, 140, 'dark'], [1920, 100, 'light']]) def('F36@' + w + '/' + ts + '/' + theme, 'the compare box fits and can be read', async ({ open, hub }) => {
  fs.writeFileSync(path.join(hub.project, 'src/cli.js'), '// v4 ' + 'long'.repeat(120) + '\n'); const p = await open('/', { ...SET({ textSize: ts }), width: w, height: 800, theme }); await openSet(p); await p.waitFor(`!!${cmpBtn(-1)}`); await vdOpen(p, -1); await click(p, 'document.querySelector(".vd-file summary")'); await p.waitFor('document.querySelectorAll(".vd-l").length>0');
  const r = await p.eval(`(()=>{const d=document.querySelector('.vdiff'),b=d.getBoundingClientRect();return {over:d.scrollWidth-d.clientWidth,in:b.left>=0&&b.right<=innerWidth&&b.bottom<=innerHeight,page:${OVER8},row:Math.max(...[...document.querySelectorAll('.ver-list .set-row')].map(n=>n.scrollWidth-n.clientWidth))}})()`);
  const low = Object.entries(await p.eval(`(${CONTRAST})(['.vd-l[data-s=add] .t','.vd-l[data-s=del] .t','.vd-l .n','.vd-dir','.vd-path'])`)).filter(([, v]) => v === null || v < 4.5); await shot8(p, 'F36-' + w + '-' + ts + '-' + theme);
  return [r.over <= 1 && r.in && r.page <= 1 && r.row <= 1 && !low.length, { ...r, low }];
});

def('F2', 'the taskbar count goes to the window once after a load and when it changes, 0 when switched off; a window that never answers does no harm', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), init: DESK() }); await polls(p); const n = await p.eval('Number(document.querySelector(".chip[data-filter=needs]").textContent.replace(/\\D/g,""))'), a = await told8(p, 'win_badge');
  sess(hub, 1, ASKS); await polls(p); const b = await told8(p, 'win_badge'); await openSet(p); await click(p, 'document.querySelector(".sw[aria-label=\\"Count on the taskbar\\"]")'); await sleep(200); const c = await told8(p, 'win_badge');
  sess(hub, 1, WORKS); await polls(p); const d = await told8(p, 'win_badge');
  const q = await open('/', { ...SET(), init: DESK({ dead: ['win_badge'] }) }); await sleep(4000); const e = await told8(q, 'win_badge'), alive = await q.eval('document.querySelectorAll(".session").length>0');
  const u = await open('/usage.html', { ...SET(), init: DESK() }); await u.waitFor('window.__w.calls.some(c=>c[0]==="win_badge")', 15000); const f = await told8(u, 'win_badge');
  return [n > 0 && JSON.stringify([a, b, c, d]) === JSON.stringify([[[n]], [[n], [n + 1]], [[n], [n + 1], [0]], [[n], [n + 1], [0]]]) && e.length === 1 && alive && JSON.stringify(f) === JSON.stringify([[n]]), { n, a, b, c, d, e, f, alive }];
});
def('F2@away', 'the count and notices go on while the window is minimised', async ({ open, hub }) => {
  const p = await open('/', { ...SET({ notices: true, titleCount: false }), init: DESK() }); await polls(p); const was = (await told8(p, 'win_badge')).length; await p.eval('window.__hide(true)'); sess(hub, 1, ASKS); await p.waitFor(`window.__w.calls.filter(c=>c[0]==='win_badge').length>${was}`, 45000);
  const n = await told8(p, 'win_notify'); return [n.length === 1 && n[0][0] === hub.uid(1), { n }];
});
const NON = (o = {}) => ({ ...SET({ notices: true, ...o }), init: DESK() });
def('F1', 'a notice: off until switched on; nothing for what waited already; one per event, not per poll; a new one when it asks again', async ({ open, hub }) => {
  const off = await open('/', { ...SET(), init: DESK() }); await polls(off, 1); const p = await open('/', NON()); await polls(p, 1);
  sess(hub, 1, { ...ASKS, title: HTML + ' ' + '😀'.repeat(200), question: 'Which?\n' + 'x'.repeat(900) }); await polls(p, 3); await polls(off, 1); const none = await told8(off, 'win_notify'), a = await told8(p, 'win_notify');
  sess(hub, 1, WORKS); await polls(p); sess(hub, 1, ASKS); await polls(p); const b = await told8(p, 'win_notify');
  await openSet(off); await click(off, 'document.querySelector(".sw[aria-label=\\"Windows notices\\"]")'); await polls(off); const c = await told8(off, 'win_notify'); sess(hub, 6, ASKS); await polls(off); const d = await told8(off, 'win_notify');
  return [!none.length && a.length === 1 && a[0].length === 3 && a[0][0] === hub.uid(1) && [...a[0][1]].length === 120 && [...a[0][2]].length <= 500 && /Which\?/.test(a[0][2]) && b.length === 2 && !c.length && d.length === 1 && d[0][0] === hub.uid(6), { none, a: a.map((x) => [x[0], [...x[1]].length, [...x[2]].length]), b: b.length, c, d }];
});
def('F1@held', 'quiet hours and a hidden session hold a notice back, a pinned one comes through, an open one says nothing', async ({ open, hub }) => {
  const p = await open('/', NON(QUIETNOW())); await polls(p, 1); await p.eval(`import('/js/marks.js').then(m=>m.changeMarks('${hub.uid(6)}',{pin:true}))`); await polls(p, 1);
  sess(hub, 1, ASKS); sess(hub, 6, ASKS); await polls(p); const quiet = await told8(p, 'win_notify'); await p.eval('import("/js/util.js").then(m=>m.saveSetting("quietOn",false))'); await polls(p); const after = await told8(p, 'win_notify');
  const q = await open('/', NON()); await polls(q, 1); await q.eval(`import('/js/marks.js').then(m=>m.changeMarks('${hub.uid(4)}',{hide:Date.now()+3600000}))`); await polls(q, 1); sess(hub, 4, ASKS); await polls(q); const hid = await told8(q, 'win_notify'); await q.eval(`import('/js/marks.js').then(m=>m.changeMarks('${hub.uid(4)}',{hide:null}))`); await polls(q); const shown = await told8(q, 'win_notify');
  await openRow(q, 9); sess(hub, 9, ASKS); await polls(q); const opened = await told8(q, 'win_notify');
  return [quiet.length === 1 && quiet[0][0] === hub.uid(6) && after.length === 2 && after[1][0] === hub.uid(1) && !hid.length && shown.length === 1 && shown[0][0] === hub.uid(4) && opened.length === 1, { quiet, after, hid, shown, opened }];
});
def('F1@press', 'a press on a notice opens its session, from Settings and from another tab too', async ({ open, hub }) => {
  const out = []; for (const at of ['/', '/usage.html']) { const p = await open(at, NON()); await loaded4(p); if (at === '/') await openSet(p);
    const took = await p.eval(`!window.dispatchEvent(new CustomEvent('hub-open-session',{cancelable:true,detail:{id:'${hub.uid(3)}'}}))`); const ok = await p.waitFor(`!document.querySelector('#panel').hidden&&location.hash==='#s=${hub.uid(3)}'&&document.querySelector('#panel').getClientRects().length>0`); out.push([took, ok]); }
  return [out.every((x) => x[0] && x[1]), out];
});
def('F1@none', 'in a browser and in an older window: a browser has no Window card, an old window says what it lacks, no dead control; nothing in the palette', async ({ open }) => {
  const look = async (o) => { const p = await open('/', { ...SET(), ...o }); await openSet(p); await sleep(200); const r = await p.eval(`(()=>{const c=[...document.querySelectorAll('.set-card')].find(n=>/^Window/.test(n.textContent));return {card:!!c&&c.getClientRects().length>0,rows:c?[...c.querySelectorAll('.set-row')].filter(n=>n.getClientRects().length).length:0,line:c&&c.querySelector('.desk-none').getClientRects().length?c.querySelector('.desk-none').textContent:'',btn:!!document.querySelector('#mini-btn')}})()`);
    await p.key('K', { modifiers: 10 }); await p.waitFor('!!document.querySelector("dialog.palette[open]")'); r.pal = await p.eval('/Mini window/.test(document.querySelector("dialog.palette").textContent)'); return r; };
  const web = await look({}), old = await look({ init: DESK({ old: true }) }), own = await look({ init: DESK() });
  return [!web.card && !web.rows && !web.btn && !web.pal && old.card && !old.rows && /this version of the window/.test(old.line) && !old.btn && !old.pal && own.card && own.rows === 3 && !own.line && own.btn && own.pal, { web, old, own }];
});

const MINI8 = `(()=>{const d=document.querySelector('dialog.mini[open]');if(!d)return null;const b=d.getBoundingClientRect(),l=[...d.querySelectorAll('.mini-l li')],k=d.querySelector('.mini-back').getBoundingClientRect(),box=d.querySelector('.mini-l').getBoundingClientRect();return {full:b.left===0&&b.top===0&&Math.abs(b.width-innerWidth)<1&&Math.abs(b.height-innerHeight)<1,head:d.querySelector('.mini-c').textContent,n:l.length,seen:l.filter(n=>{const r=n.getBoundingClientRect();return r.top>=box.top-1&&r.bottom<=box.bottom+1}).length,back:k.right<=innerWidth&&k.bottom<=innerHeight&&k.height>=20,over:Math.max(d.scrollWidth-d.clientWidth,...l.map(n=>n.scrollWidth-n.clientWidth)),first:l.slice(0,4).map(n=>n.querySelector('.mini-why').textContent),line:d.querySelector('.mini-s').textContent}})()`;
const toMini = async (p, w = 380, h = 160) => { await click(p, 'document.querySelector("#mini-btn")'); await p.waitFor('window.__w.mini'); await p.viewport(w, h); await p.waitFor('!!document.querySelector("dialog.mini[open]")'); await sleep(200); };
def('F27', 'the mini window: opened by its button, it says how many need the owner and which first; a row leads to its session, Back to the page', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), init: DESK() }); const n = await p.eval('Number(document.querySelector(".chip[data-filter=needs]").textContent.replace(/\\D/g,""))'); await toMini(p); const a = await p.eval(MINI8); await p.key('Escape'); await p.key('k', { modifiers: 2 }); const stays = await p.eval(MINI8), under = await p.eval('document.activeElement.id');
  sess(hub, 1, ASKS); await polls(p); const b = await p.eval(MINI8); await click(p, 'document.querySelector(".mini-back")'); await p.waitFor('!window.__w.mini'); await p.viewport(1280, 900); const back = await p.waitFor('!document.querySelector("dialog.mini[open]")');
  await toMini(p); const key = await p.eval('document.querySelector(".mini-l li").dataset.key'); await click(p, 'document.querySelector(".mini-l li button")'); await p.waitFor('!window.__w.mini'); await p.viewport(1280, 900); const opened = await p.waitFor(`location.hash==='#s=${key}'&&!document.querySelector('#panel').hidden&&!document.querySelector("dialog.mini[open]")`);
  return [a.full && a.head === n + ' need you' && a.n === n && a.seen >= 3 && a.back && a.over <= 1 && !!stays && under !== 'search' && b.head === n + 1 + ' need you' && back && opened, { a, b: b && b.head, stays: !!stays, under, back, opened }];
});
def('F27@else', 'the mini window opened from the tray, and after a reload; left by the window itself; over an open dialog; a window that says no', async ({ open }) => {
  const p = await open('/', { ...SET(), init: DESK() }); await click(p, 'document.querySelector("#new-btn")'); await p.waitFor('document.querySelector("#new-dialog").open'); await p.eval('void (window.__w.mini=true)'); await p.viewport(380, 160); const tray = await p.waitFor('!!document.querySelector("dialog.mini[open]")'), top = await p.eval('!!document.elementFromPoint(190,80).closest("dialog.mini")');
  await p.eval('sessionStorage.setItem("w-mini","1")'); await p.goto('/', { wait: false }); const again = await p.waitFor('!!document.querySelector("dialog.mini[open]")', 12000); await sleep(300); const own = await p.eval(MINI8); await p.eval('sessionStorage.removeItem("w-mini");window.__w.mini=false'); await p.viewport(1000, 700); const left = await p.waitFor('!document.querySelector("dialog.mini[open]")'), page = await p.eval(visible('main.shell'));
  await p.eval('window.pywebview.api.win_mini=()=>Promise.resolve({ok:false})'); await click(p, 'document.querySelector("#mini-btn")'); const said = await toastSays(p, /did not open/); const u = await open('/usage.html', { ...SET(), init: DESK() }); await loaded4(u); await click(u, 'document.querySelector("#mini-btn")'); await u.viewport(380, 160); const usage = await u.waitFor('!!document.querySelector("dialog.mini[open]")&&document.querySelectorAll(".mini-l li").length>0');
  return [tray && top && again && !!own && own.n > 0 && left && page && said && usage, { tray, top, again, own, left, page, said, usage }];
});
for (const [w, h, ts, theme] of [[380, 160, 100, 'dark'], [380, 160, 100, 'light'], [380, 160, 140, 'dark'], [300, 120, 100, 'light'], [300, 120, 140, 'dark'], [640, 420, 100, 'light']]) def('F27@' + w + 'x' + h + '/' + ts + '/' + theme, 'the mini window fits and can be read, also with nobody waiting', async ({ open, hub }) => {
  const long = 'TheWholeInventoryReplicationController'.repeat(3); sess(hub, 2, { title: HTML + long, question: long }); const p = await open('/', { ...SET({ textSize: ts }), theme, init: DESK() }); await toMini(p, w, h); const a = await p.eval(MINI8), safe = await p.eval('!window.__pwn'); await shot8(p, 'F27-' + w + 'x' + h + '-' + ts + '-' + theme);
  const low = Object.entries(await p.eval(`(${CONTRAST})(['.mini-n','.mini-c','.mini-why','.mini-name','.mini-ago','.mini-back'])`)).filter(([, v]) => v === null || v < 4.5);
  hub.state.list = hub.state.list.map((s) => ({ ...s, flag: 'idle', need: null, question: null })); await p.waitFor('/^0 need/.test(document.querySelector(".mini-c").textContent)', 9000); await sleep(150); const b = await p.eval(MINI8), low2 = Object.entries(await p.eval(`(${CONTRAST})(['.mini-s'])`)).filter(([, v]) => v === null || v < 4.5); await shot8(p, 'F27-' + w + 'x' + h + '-' + ts + '-' + theme + '-none');
  return [a.full && a.back && a.over <= 1 && a.seen >= (h === 120 && ts === 140 ? 1 : 2) && safe && !low.length && !low2.length && b.n === 0 && /idle/.test(b.line) && b.over <= 1, { a, b, low, low2 }];
});

const PW = `(()=>{const r=(q)=>{const n=document.querySelector(q);if(!n||!n.getClientRects().length)return null;const b=n.getBoundingClientRect();return [Math.round(b.left),Math.round(b.width)]};return {panel:r('#panel'),side:r('#side'),board:r('#accounts'),ask:r('.explore'),over:${OVER8}}})()`;
const drag = async (p, sel, dx, end = true) => { const [x, y] = await p.eval(`(()=>{const b=document.querySelector('${sel} .pgrip').getBoundingClientRect();return [b.left+3,b.top+b.height/2]})()`); await mouse(p, 'mousePressed', x, y); await mouse(p, 'mouseMoved', x + dx / 2, y); await mouse(p, 'mouseMoved', x + dx, y); await sleep(60); if (end) await mouse(p, 'mouseReleased', x + dx, y); await sleep(80); };
const pressKey = (p, sel, key, o = {}) => p.eval(`document.querySelector('${sel}').dispatchEvent(new KeyboardEvent('keydown',{key:'${key}',bubbles:true,cancelable:true,...${JSON.stringify(o)}}))`);
const beside = async (p, i) => { await p.eval(`${row(i)}.dispatchEvent(new MouseEvent('click',{bubbles:true,ctrlKey:true}))`); await p.waitFor('!!document.querySelector("#side")&&!document.querySelector("#side").hidden&&document.querySelectorAll("#side-msgs .msg").length>0'); };
const typeSide = async (p, t) => { await p.eval('document.querySelector("#side-text").focus()'); await p.type(t); };
const queued = (hub) => hub.hub.outbox.items.filter((i) => i.type === 'reply' && i.deviceId !== undefined || i.type === 'reply').map((i) => [Number(i.targetId.slice(-12)), i.text]);
def('F33', 'the panel\'s width: dragged and by keys, kept, with limits, normal again by a double click and in the menu; the board stays usable', async ({ open }) => {
  const p = await open('/', { ...SET(), width: 1280, height: 800 }); await openRow(p, 1); const a = await p.eval(PW); await drag(p, '#panel', -150); const b = await p.eval(PW); await drag(p, '#panel', 2); const still = await p.eval(PW); await drag(p, '#panel', -2000); const most = await p.eval(PW); await drag(p, '#panel', 2000); const least = await p.eval(PW);
  await drag(p, '#panel', -100, false); await pressKey(p, '#panel .pgrip', 'Escape'); await sleep(80); const undone = await p.eval(PW), open1 = await p.eval('!document.querySelector("#panel").hidden'); await mouse(p, 'mouseReleased', 600, 400);
  await p.eval('document.querySelector("#panel .pgrip").focus()'); await p.key('ArrowLeft'); await p.key('ArrowLeft'); const keys = await p.eval(PW), aria = await p.eval('["valuenow","valuemin","valuemax"].map(k=>+document.querySelector("#panel .pgrip").getAttribute("aria-"+k))'); await p.goto('/'); await openRow(p, 1); const kept = await p.eval(PW);
  await click(p, 'document.querySelector("#panel-more")'); await pickItem(p, /Normal panel width/); await sleep(100); const normal = await p.eval(PW); await click(p, 'document.querySelector("#panel-more")'); await p.waitFor('!!document.querySelector("#ddmenu.on")'); const gone = await p.eval('!/Normal panel/.test(document.querySelector("#ddmenu").textContent)'); await p.key('Escape');
  await pressKey(p, '#panel .pgrip', 'End'); await sleep(60); await p.viewport(900, 800); await sleep(200); const small = await p.eval(PW); await p.viewport(1280, 800); await p.waitFor('document.querySelector("#panel").offsetWidth>500', 3000); const again = await p.eval(PW); await p.eval('document.querySelector("#panel .pgrip").dispatchEvent(new MouseEvent("dblclick",{bubbles:true}))'); await sleep(80); const dbl = await p.eval(PW); await p.viewport(768, 900); await sleep(200); const phone = await p.eval(PW), grip = await p.eval('document.querySelector("#panel .pgrip").getClientRects().length');
  const W = (x) => x.panel[1]; return [W(a) === 440 && W(b) === 590 && b.board[0] + b.board[1] <= b.panel[0] && b.ask[0] + b.ask[1] <= b.panel[0] && W(still) === 590 && W(most) > 640 && most.board[1] >= 430 && W(least) === 360 && W(undone) === 360 && open1 && W(keys) === 400 && aria[0] === 400 && aria[1] === 360 && aria[2] === W(most) && W(kept) === 400 && W(normal) === 440 && gone && W(small) <= 440 && small.board[1] >= 370 && W(again) === W(most) && W(dbl) === 440 && W(phone) >= 750 && !grip && [a, b, most, least, small, phone].every((x) => x.over <= 1), { a, b, still: W(still), most, least: W(least), undone: W(undone), keys: W(keys), aria, kept: W(kept), normal: W(normal), gone, small, again: W(again), dbl: W(dbl), phone, grip }];
});
def('F33@send', 'two sessions side by side: each box says to whom it sends, and what is sent goes there and nowhere else, also while the two change places', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), width: 1920, height: 1000 }), was = queued(hub).length, mine = () => queued(hub).slice(was); await openRow(p, 1); await beside(p, 3); const to = () => p.eval(`['#reply-form','#side-form'].map(q=>document.querySelector(q+' .reply-to').textContent+'|'+document.querySelector(q+' label').textContent)`), t1 = await to();
  await typeReply(p, 'for one'); await typeSide(p, 'for three'); const boxes = await p.eval('[document.querySelector("#reply-text").value,document.querySelector("#side-text").value]'); await click(p, 'document.querySelector("#side-form [type=submit]")'); await p.waitFor('document.querySelector("#side-text").value===""'); const a = mine(), left = await p.eval('document.querySelector("#reply-text").value'), says = await toastSays(p, /Sent to "Session 3/);
  await typeSide(p, 'second'); await rule(p, { m: 'POST', has: '/reply', before: 700, times: 1 }); await click(p, 'document.querySelector("#side-form [type=submit]")'); await sleep(60); await click(p, 'document.querySelector("#side-swap")'); await sleep(200); const t2 = await to(), at = await p.eval('[document.querySelector("#reply-text").value,document.querySelector("#side-text").value]'); await click(p, 'document.querySelector("#reply-form [type=submit]")'); await sleep(1100); const b = mine(), after = await p.eval('[document.querySelector("#reply-text").value,document.querySelector("#side-text").value]');
  await p.eval('document.querySelector("#side-text").focus()'); await p.key('Enter', { modifiers: 2 }); await p.waitFor('document.querySelector("#side-text").value===""'); const c = mine(); await typeReply(p, 'last'); await p.key('Enter', { modifiers: 2 }); await p.waitFor('document.querySelector("#reply-text").value===""'); const d = mine();
  await typeSide(p, 'late'); await rule(p, { m: 'POST', has: '/reply', before: 500, times: 1 }); await click(p, 'document.querySelector("#side-form [type=submit]")'); await sleep(40); await openRow(p, 7); await beside(p, 8); await typeSide(p, 'eight'); await sleep(900); const e = mine(), keep = await p.eval('document.querySelector("#side-text").value');
  const J = JSON.stringify; return [/^To: Session 1 build.*\|Reply to Session 1 /.test(t1[0]) && /^To: Session 3 build.*\|Reply to Session 3 /.test(t1[1]) && J(boxes) === J(['for one', 'for three']) && J(a) === J([[3, 'for three']]) && left === 'for one' && says && /Session 3/.test(t2[0]) && /Session 1/.test(t2[1]) && J(at) === J(['second', 'for one']) && J(b) === J([[3, 'for three'], [3, 'second']]) && J(after) === J(['', 'for one']) && J(c[2]) === J([1, 'for one']) && J(d[3]) === J([3, 'last']) && J(e[4]) === J([1, 'late']) && e.length === 5 && keep === 'eight', { t1, boxes, a, left, says, t2, at, b, after, c, d, e, keep }];
});
def('F33@two', 'two sessions: opened from the menu too, never the same one twice; closing, Escape, a narrow window and Select leave one or none; what is written stays', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), width: 1920, height: 1000 }), st = () => p.eval(`(()=>{const t=(q)=>{const n=document.querySelector(q);return n&&n.getClientRects().length?+(/Session (\\d+)/.exec(n.textContent)||[0,-1])[1]:0};return [t('#panel-title'),t('#side-title'),document.querySelectorAll('.session.selected').length].join()})()`), log = {};
  await openRow(p, 1); await click(p, `${li(3)}.querySelector('.more')`); await pickItem(p, /^Open beside the other$/); await p.waitFor('document.querySelectorAll("#side-msgs .msg").length>0'); log.menu = await st(); await typeSide(p, 'draft three'); await openRow(p, 3); await sleep(200); log.same = await st() + ' ' + await p.eval('document.querySelector("#reply-text").value'); await openRow(p, 7); await sleep(150); log.other = await st();
  await p.eval('document.querySelector("#side-text").focus()'); await p.key('Escape'); await sleep(300); log.esc = await st(); await beside(p, 8); await click(p, 'document.querySelector("#panel-close")'); await sleep(400); log.close = await st(); await beside(p, 3); await p.waitFor('document.querySelector("#side-text").value==="draft three"'); log.draft = await p.eval('document.querySelector("#side-text").value');
  await p.viewport(1100, 800); await sleep(300); log.narrow = await st(); await click(p, `${li(1)}.querySelector('.more')`); await p.waitFor('!!document.querySelector("#ddmenu.on")'); log.says = await p.eval('/window too narrow/.test(document.querySelector("#ddmenu").textContent)'); await p.key('Escape'); await p.eval(`${row(7)}.dispatchEvent(new MouseEvent('click',{bubbles:true,ctrlKey:true}))`); await sleep(200); log.ctrl = await st(); await p.viewport(1920, 1000); await p.waitFor('!document.querySelector("#side").hidden', 3000); log.wide = await st();
  await selecting(p); await sleep(400); log.select = await st(); await p.waitFor('document.querySelector("#panel").hidden'); const v = await open('/', { ...SET(), width: 1920, device: 'view' }); await openRow(v, 1); await beside(v, 3); await sleep(100); log.view = await v.eval('[document.querySelector("#side-text").disabled,document.querySelector("#side-form [type=submit]").disabled,document.querySelector("#side .viewonly-note").getClientRects().length].join()'); const n = queued(hub).length; await v.eval('document.querySelector("#side-form").requestSubmit()'); await sleep(200); log.viewSent = queued(hub).length - n;
  const want = { menu: '1,3,2', same: '3,1,2 draft three', other: '7,1,2', esc: '7,0,1', close: '8,0,1', draft: 'draft three', narrow: '8,0,1', says: true, ctrl: '7,0,1', wide: '7,3,2', select: '0,0,0', view: 'true,true,1', viewSent: 0 }; return [JSON.stringify(log) === JSON.stringify(want), log];
});
def('F33@poll', 'side by side: a poll moves nothing, new messages come in, an ended session says so and takes no reply', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), width: 1920, height: 1000 }); await openRow(p, 1); await beside(p, 3); await sleep(400); const at = `['#side','#side .panel-head','#side-msgs','#side-form','#panel','#msgs','#reply-form','#accounts'].map(q=>{const r=document.querySelector(q).getBoundingClientRect();return [r.left,r.top,r.width,r.height].map(Math.round).join()}).join(' ')`, a = await p.eval(at);
  hub.state.history = [...hub.state.history, { role: 'assistant', text: 'fresh ' + HTML, at: Date.now() }]; const fresh = await p.waitFor('/fresh <img/.test(document.querySelector("#side-msgs").textContent)', 9000); await polls(p); const b = await p.eval(at), safe = await p.eval('!window.__pwn&&!document.querySelector("#side img")');
  await typeSide(p, 'too late'); hub.state.list = hub.state.list.filter((s) => s.id !== hub.uid(3)); await p.waitFor('/ended/.test(document.querySelector("#side .panel-line").textContent)', 9000); const off = await p.eval('[document.querySelector("#side-text").readOnly,document.querySelector("#side-form [type=submit]").disabled,document.querySelector("#side-text").value,document.querySelector("#reply-form [type=submit]").disabled].join()'), n = queued(hub).length; await p.eval('document.querySelector("#side-form").requestSubmit()'); await sleep(200);
  return [a === b && fresh && safe && off === 'true,true,too late,false' && queued(hub).length === n, { same: a === b, a, b, fresh, safe, off }];
});
for (const [w, ts, theme] of [[1280, 100, 'dark'], [1280, 100, 'light'], [1440, 140, 'dark'], [1920, 100, 'dark'], [1920, 140, 'light']]) def('F33@' + w + '/' + ts + '/' + theme, 'side by side everything fits, the board stays usable, the messages keep their part of both panels (half with large text, as in the panel alone)', async ({ open, hub }) => {
  const long = 'TheWholeInventoryReplicationController'.repeat(3); STOPPED(hub); sess(hub, 2, { title: long, question: long + ' ' + long }); const p = await open('/', { ...SET({ textSize: ts }), width: w, height: 900, theme }); await openRow(p, 3); await beside(p, 2); await sleep(400); const r = await p.eval(PW), room = await p.eval(MSGROOM);
  const s = await p.eval(`(()=>{const q=(x)=>document.querySelector(x).getBoundingClientRect(),d=q('#side'),m=q('#side-msgs'),g=q('#side-form [type=submit]');return {share:Math.round(m.height/d.height*100),over:Math.max(...[...document.querySelectorAll('#side,#side .panel-body,#side-form,#side .panel-head,#panel,#panel .panel-body')].map(n=>n.scrollWidth-n.clientWidth)),btn:g.bottom<=d.bottom&&g.height>20,rows:[...document.querySelectorAll('#accounts .row-main')].filter(n=>n.getClientRects().length&&n.scrollWidth-n.clientWidth>1).length,lines:document.querySelector('#side .reply-note summary').getClientRects()[0].height}})()`);
  const low = Object.entries(await p.eval(`(${CONTRAST})(['#side .reply-to','#side .reply-note summary','#side .muted','#side .question p','#reply-form .reply-to'])`)).filter(([, v]) => v === null || v < 4.5); await shot8(p, 'F33-two-' + w + '-' + ts + '-' + theme);
  return [r.side && r.side[0] + r.side[1] <= r.panel[0] && r.board[0] + r.board[1] <= r.side[0] && r.board[1] >= 370 && r.ask[0] + r.ask[1] <= r.side[0] && r.over <= 1 && room >= (ts > 100 ? 50 : 35) && s.share >= 40 && s.over <= 1 && s.btn && !s.rows && !low.length, { r, room, s, low }];
});
for (const [w, h, ts, pw] of [[1280, 800, 140, 360], [1280, 600, 100, 700], [1920, 1000, 100, 360]]) def('F33@room' + w + 'x' + h + '/' + pw, 'at another width of the panel the messages still keep their half with a list open', async ({ open, hub }) => {
  STOPPED(hub); const p = await open('/', { ...SET({ textSize: ts, panelWidth: pw }), width: w, height: h }); await openRow(p, 3); await p.waitFor('!document.querySelector("#panel-work").hidden&&!document.querySelector("#files-toggle").hidden'); await sleep(400); const a = await p.eval(MSGROOM); await about(p); await click(p, 'document.querySelector("#files-toggle")'); await sleep(350); const b = await p.eval(MSGROOM), r = await p.eval(PW);
  return [b >= 50 && (ts === 100 && h > 900 ? a >= 30 : a >= 50) && r.over <= 1, { a, b, r }];
});
for (const [w, ts, theme] of [[375, 100, 'dark'], [375, 140, 'light'], [768, 100, 'light'], [1280, 100, 'dark']]) def('F33@to' + w + '/' + ts + '/' + theme, 'the reply box names its session in one line, with a long name too; Settings shows the new rows whole', async ({ open, hub }) => {
  sess(hub, 1, { title: 'TheWholeInventoryReplicationController'.repeat(3) }); const p = await open('/', { ...SET({ textSize: ts }), width: w, height: 800, theme, init: DESK() }); await openRow(p, 1); const r = await p.eval(`(()=>{const n=document.querySelector('.reply-note summary');return {h:n.getBoundingClientRect().height,t:n.textContent.slice(0,40),over:document.querySelector('#reply-form').scrollWidth-document.querySelector('#reply-form').clientWidth,page:${OVER8}}})()`); await shot8(p, 'F33-to-' + w + '-' + ts + '-' + theme);
  await click(p, 'document.querySelector("#panel-close")'); await sleep(200); await openSet(p); const s = await p.eval(`({page:${OVER8},rows:[...document.querySelectorAll('.set-row')].filter(n=>n.getClientRects().length&&[...n.querySelectorAll('*')].some(c=>c.getClientRects().length&&c.getBoundingClientRect().right>n.getBoundingClientRect().right+1)).map(n=>n.textContent.slice(0,30)),mini:document.querySelector('#mini-btn').getBoundingClientRect().right<=innerWidth})`); await p.eval('document.querySelector(".accents").scrollIntoView({block:"center"})'); await shot8(p, 'settings-look-' + w + '-' + ts + '-' + theme); await p.eval('document.querySelector(".desk-none").parentNode.scrollIntoView({block:"center"})'); await shot8(p, 'settings-window-' + w + '-' + ts + '-' + theme);
  return [r.h <= 24 * ts / 100 && /^To: TheWhole/.test(r.t) && r.over <= 1 && r.page <= 1 && s.page <= 1 && !s.rows.length && s.mini, { r, s }];
});
def('F33@motion', 'with full motion the second panel opens, changes places and closes without an error', async ({ open }) => {
  const p = await open('/', { settings: { refresh: 3 }, width: 1920, height: 1000 }); await openRow(p, 1); await sleep(500); await beside(p, 3); await sleep(600); const a = await p.eval(PW); await click(p, 'document.querySelector("#side-swap")'); await sleep(600); await click(p, 'document.querySelector("#side-close")'); await sleep(700); const b = await p.eval(PW); return [!!a.side && !b.side && !!b.panel, { a, b }];
});

// ---------- the panel with a list open, notices, the newest pages
// What stands round the messages: whole rows in the open list, whole chips, Send, and the share of the messages
const PANEL7 = `(()=>{const q=(s)=>document.querySelector(s),R=(n)=>n.getBoundingClientRect(),vis=(n)=>!!n&&n.getClientRects().length>0&&getComputedStyle(n).visibility!=='hidden',b=R(q('.panel-body')),p=R(q('#panel')),m=R(q('#msgs'));const whole=(n)=>{if(!vis(n))return false;const r=R(n);let t=r.top,o=r.bottom;for(let x=n.parentElement;x&&x.id!=='panel';x=x.parentElement)if(getComputedStyle(x).overflowY!=='visible'){t=Math.max(t,R(x).top);o=Math.min(o,R(x).bottom)}return r.height>4&&t<=r.top+1.5&&o>=r.bottom-1.5},n=(s)=>[...document.querySelectorAll(s)].filter(whole).length,g=q('#reply-form [type=submit]'),G=R(g),a=q('#about-toggle');return {msgs:Math.round((Math.min(m.bottom,b.bottom)-Math.max(m.top,b.top))/p.height*100),files:n('#work-files-list .work-file'),agents:n('#work-agents li'),chips:['steps','agents','files'].filter(k=>whole(q('#'+k+'-toggle'))).length,send:vis(g)&&G.height>=26&&G.bottom<=innerHeight&&document.elementFromPoint(G.left+G.width/2,G.top+G.height/2)===g,line:vis(a)?a.textContent:'',cut:vis(a)?a.scrollWidth-a.clientWidth:0,open:['files','agents'].filter(k=>q('#'+k+'-toggle').getAttribute('aria-expanded')==='true').join()}})()`;
for (const [w, h, ts, most] of [[1280, 800, 140, 3], [1280, 600, 140, 2], [1280, 600, 100, 3], [375, 800, 140, 3], [375, 600, 140, 2], [375, 600, 100, 3], [768, 900, 140, 3], [1280, 800, 100, 3]]) def('LK7@list' + w + 'x' + h + '/' + ts, 'Files or Agents open: whole rows in sight, half the panel for the messages, Send there all the time; the box written in closes nothing; the line opened shows its three chips', async ({ open, hub }) => {
  RUNNING(hub); const p = await open('/', { ...SET({ textSize: ts }), width: w, height: h }); await openRow(p, 3); await p.waitFor('!document.querySelector("#panel-work").hidden&&!document.querySelector("#files-toggle").hidden'); await sleep(400); const out = { plain: await p.eval(PANEL7) }, tag = w + '-' + ts + '-dark' + (h === 600 ? '-low' : '');
  const shut = await about(p); if (shut) { out.opened = await p.eval(PANEL7); if (SHOTS) await p.shot(SHOTS + '/look7-3-' + tag + '.png'); }
  for (const k of ['files', 'agents']) { await about(p); await click(p, `document.querySelector("#${k}-toggle")`); await sleep(300); out[k] = await p.eval(PANEL7); if (SHOTS) await p.shot(SHOTS + '/look7-' + (k === 'files' ? 2 : 1) + '-' + tag + '.png'); if (k === 'files') { await p.eval('document.querySelector("#reply-text").focus()'); await sleep(200); out.focus = await p.eval(PANEL7); if (SHOTS) await p.shot(SHOTS + '/look7-1-' + tag + '-focus.png'); await p.eval('document.activeElement.blur()'); await sleep(200); } await click(p, `document.querySelector("#${k}-toggle")`); await sleep(200); }
  return [Object.values(out).every((x) => x.send) && out.files.files >= most && out.agents.agents >= most && out.files.msgs >= 50 && out.agents.msgs >= 50 && out.focus.open === 'files' && (!shut || (out.opened.chips === 3 && out.opened.msgs >= 50 && out.plain.cut <= 1 && /3\/7 steps/.test(out.plain.line))), out];
});
def('LK7@usage', 'Usage at 1280x800 with large text: five identical tiles in one row and in view, no word cut; the history table scrolls in its own box and cuts no figure; the last hour fits a phone', async ({ open }) => {
  const go = (w, h) => open('/usage.html', { ...SET({ textSize: 140, usageAlert: 90 }), width: w, height: h, init: histInit() + burnInit() + usageInit(PLANS()) }), p = await go(1280, 800); await sleep(500);
  const t = await p.eval(`(()=>{const r=[...document.querySelectorAll('.utile')].map(n=>n.getBoundingClientRect());return {n:r.length,tops:new Set(r.map(x=>x.top)).size,sizes:new Set(r.map(x=>x.width.toFixed(1)+'x'+x.height.toFixed(1))).size,bottom:Math.round(Math.max(...r.map(x=>x.bottom))),cut:[...document.querySelectorAll('.utile *')].filter(n=>!n.children.length&&n.getClientRects().length&&n.scrollWidth>n.clientWidth+1&&getComputedStyle(n).overflowX!=='visible').map(n=>n.textContent)}})()`); if (SHOTS) await p.shot(SHOTS + '/look7-6-1280-140-dark.png');
  const q = await go(375, 800); await click(q, SEG('history')); await sleep(500); if (SHOTS) await q.shot(SHOTS + '/look7-10-375-140-dark.png'); await click(q, `[...document.querySelectorAll('#hs-bar button')].find(b=>/Table/.test(b.textContent))`); await sleep(300);
  const h = await q.eval(`({page:${OVER8},cut:[...document.querySelectorAll('.hist :is(td,th)')].filter(n=>n.getClientRects().length&&n.scrollWidth>n.clientWidth+1).map(n=>n.textContent)})`); if (SHOTS) await q.shot(SHOTS + '/look7-5-375-140-dark.png'); await click(q, SEG('tokens')); await sleep(400); await click(q, SEG('hour')); await sleep(400); const hour = await q.eval(OVER8); if (SHOTS) await q.shot(SHOTS + '/look7-7-375-140-dark.png');
  return [t.n === 5 && t.tops === 1 && t.sizes === 1 && t.bottom <= 800 && !t.cut.length && h.page <= 0 && !h.cut.length && hour <= 0, { t, h, hour }];
});
// large text on a low window: the tiles are measured where they stand, and the line that goes is the clock time, which the tooltip and Details keep
const TILES140 = `(()=>{const sc=document.querySelector('#scroller'),e=sc||document.scrollingElement,b=sc?sc.getBoundingClientRect():{top:0,bottom:innerHeight},t=[...document.querySelectorAll('main.ushell .utile')],r=t.map(n=>n.getBoundingClientRect()),S=getComputedStyle(document.querySelector('main.ushell'));return {n:r.length,tops:new Set(r.map(x=>x.top)).size,sizes:new Set(r.map(x=>x.width.toFixed(1)+'x'+x.height.toFixed(1))).size,rows:new Set(t.map(n=>JSON.stringify([...n.querySelectorAll('.uh,.ml,.mv b,.meter,.mv span,.mest,.mest2,.usage-meta,.ustat')].map(x=>{const q=x.getBoundingClientRect(),o=n.getBoundingClientRect();return [Math.round(q.top-o.top),Math.round(q.height)]})))).size,top:Math.round(Math.min(...r.map(x=>x.top))-b.top),spare:Math.round(Math.min(b.bottom,innerHeight)-Math.max(...r.map(x=>x.bottom))),scrolls:e.scrollHeight-e.clientHeight,cut:t.flatMap(n=>[...n.querySelectorAll('*')]).filter(n=>!n.children.length&&n.getClientRects().length&&n.getBoundingClientRect().height>1&&n.scrollWidth>n.clientWidth+1&&getComputedStyle(n).overflowX!=='visible').map(n=>n.textContent),clock:t.map(n=>[...n.querySelectorAll('.mest2')].map(x=>Math.round(x.getBoundingClientRect().height)+' '+x.textContent)),parts:[...document.querySelectorAll('main.ushell > *')].filter(x=>x.getClientRects().length).map(x=>{const q=x.getBoundingClientRect();return [(x.id||x.className),Math.round(q.top-b.top),Math.round(q.height)]}),low:['--room','--low','--tight','--least'].map(v=>S.getPropertyValue(v)),big:parseFloat(S.getPropertyValue('--hub-zoom'))}})()`;
for (const [w, h, desk] of [[1264, 712, 1], [1280, 720, 0], [1280, 800, 0], [1264, 852, 1]]) for (const alert of [90, 0]) def('USE140@' + w + 'x' + h + (alert ? '' : '/quiet'), 'Usage with the largest text on a low window: five identical tiles in one row, all in view, nothing scrolls, and the clock time of an estimate is in its tooltip and under Details', async ({ open }) => {
  const body = PLANS(), iso = (h) => new Date(Date.now() + h * 3600000).toISOString(), at = { readAt: iso(0), sinceAt: iso(-3), basis: 'recent', perHour: 4 };
  body.accounts[0].estimates = { '5-hour': { ...at, state: 'projected', hitAt: iso(1.5) }, 'Weekly · all models': { ...at, state: 'projected', hitAt: iso(28) } };
  body.accounts[1].estimates = { '5-hour': { ...at, state: 'resets_first', atReset: 40 }, 'Weekly · all models': { ...at, state: 'not_rising' } };
  const p = await open('/usage.html', { ...SET({ textSize: 140, usageAlert: alert }), width: w, height: h, init: usageInit(body) + (desk ? DESK() : '') }); await p.waitFor('document.querySelectorAll("main.ushell .utile").length===5' + (desk ? '&&!!document.querySelector("#scroller")' : '')); await sleep(500); const t = await p.eval(TILES140);
  const said = await p.eval(`[...document.querySelectorAll('main.ushell .utile')].flatMap(n=>{const d=n.querySelector('.udet').textContent;return [...n.querySelectorAll('.meter-row')].filter(r=>/^around /.test(r.querySelector('.mest2').textContent)).map(r=>{const c=/\\d+:\\d\\d [AP]M/.exec(r.querySelector('.mest2').textContent)[0];return [r.querySelector('.mest').title.includes(c),d.includes(c)]})})`);
  return [t.n === 5 && t.tops === 1 && t.sizes === 1 && t.rows === 1 && t.top >= 0 && t.spare >= 0 && t.scrolls <= 0 && !t.cut.length && said.length > 0 && said.every(([a, b]) => a && b), { ...t, said: said.length, ok: said.filter(([x, y]) => x && y).length }];
});
def('LK7@tip', 'the value bubble of the history chart stays inside its plot, at both ends', async ({ open }) => {
  const p = await open('/usage.html', { ...SET(), width: 375, height: 800, init: histInit() + burnInit() + usageInit(PLANS()) }); await click(p, SEG('history')); await sleep(500); const at = await p.eval('(()=>{const n=document.querySelectorAll(".hs-plot")[1];n.scrollIntoView({block:"center"});const r=n.getBoundingClientRect();return [r.left,r.width,r.top+20]})()'), out = [];
  for (const f of [0.03, 0.5, 0.97]) { await mouse(p, 'mouseMoved', at[0] + at[1] * f, at[2]); await sleep(80); out.push(await p.eval('(()=>{const n=document.querySelector(".hs-tip:not([hidden])");if(!n)return null;const r=n.getBoundingClientRect();return [Math.round(r.left),Math.round(r.right),n.scrollWidth-n.clientWidth]})()')); if (SHOTS && f < 0.1) await p.shot(SHOTS + '/look7-10-375-100-dark.png'); }
  const seen = out.filter(Boolean); return [seen.length > 0 && seen.every(([l, r, c]) => l >= at[0] - 1 && r <= at[0] + at[1] + 1 && c <= 1), { at, out }];
});
def('LK7@row', 'with the panel open and large text Away stands beside the operator, and a phone\'s search and operator words are whole', async ({ open }) => {
  const p = await open('/', { ...SET({ textSize: 140 }), width: 1280, height: 800 }); await openRow(p, 1); await sleep(300); const a = await p.eval(`(()=>{const T=(q)=>{const r=document.querySelector(q).getBoundingClientRect();return Math.round((r.top+r.bottom)/2)};return [T('#operator-status'),T('.away')]})()`); if (SHOTS) await p.shot(SHOTS + '/look7-14-1280-140-dark.png');
  const q = await open('/', { ...SET({ textSize: 140 }), width: 375, height: 800 }); await sleep(200); const b = await q.eval(`(()=>{const o=document.querySelector('#operator-status'),s=document.querySelector('.search'),c=document.createElement('canvas').getContext('2d');c.font=getComputedStyle(s).font;return {op:Math.max(...[o,...o.querySelectorAll('*')].map(n=>n.scrollWidth-n.clientWidth)),search:Math.round(s.clientWidth-c.measureText(s.placeholder).width)}})()`); if (SHOTS) await q.shot(SHOTS + '/look7-8-375-140-dark.png');
  return [Math.abs(a[0] - a[1]) <= 3 && b.op <= 1 && b.search >= -1, { a, b }];
});
// the notices (Keystone's: a column at the top right, under the bar): inside the window, and a press anywhere on them reaches what lies under
const UNDER = `(()=>{const T=[...document.querySelectorAll('#toasts .toast')].map(n=>n.getBoundingClientRect()),bar=document.querySelector('header.top,#chromebar').getBoundingClientRect();return {n:T.length,in:T.every((o,i)=>o.left>=0&&innerWidth-o.right>=15&&innerWidth-o.right<=27&&o.top>=Math.min(bar.bottom,innerHeight*.4)&&o.bottom<=innerHeight&&o.width<=420&&(!i||o.top>=T[i-1].bottom)),through:T.every(o=>[[.05,.5],[.5,.5],[.95,.5],[.5,.1],[.5,.9]].every(([x,y])=>{const h=document.elementFromPoint(o.left+o.width*x,o.top+o.height*y);return !h||!h.closest('#toasts')}))}})()`;
for (const [w, h] of [[375, 800], [768, 900], [1280, 800], [1920, 1000]]) for (const ts of [100, 140]) def('TOAST@' + w + '/' + ts, 'a long notice and a short one: at the top right, inside the window, taking no press, on every page, with the panel open and in Settings', async ({ open, hub }) => {
  RUNNING(hub); const out = {}; for (const [k, u] of [['board', '/'], ['panel', '/'], ['usage', '/usage.html'], ['devices', '/devices.html'], ['log', '/audit.html'], ['settings', '/']]) {
    const p = await open(u, { ...SET({ textSize: ts }), width: w, height: h, ...(k === 'usage' ? { init: usageInit(PLANS()) } : {}) }); if (k === 'panel') { await openRow(p, 3); await sleep(500); } if (k === 'settings') { await openSet(p); await sleep(400); }
    for (let i = 0; i < (k === 'settings' ? 3 : 1); i++) { if (i) { await p.eval('((n)=>{n.scrollTop+=500})(document.scrollingElement)'); await sleep(200); }
      await p.eval(`import('/js/util.js').then(m=>{document.querySelectorAll('.toast').forEach(n=>n.remove());m.toast('Not sent: the session is no longer running. The text is under "Replies for later", where it can be copied.','error');m.toast('Queued for the operator','ok')})`); await sleep(120); out[k + (i || '')] = await p.eval(UNDER); if (SHOTS && !i) await p.shot(SHOTS + '/look8-8-' + w + '-' + ts + '-dark-' + k + '.png'); }
  }
  return [Object.values(out).every((x) => x.n === 2 && x.in && x.through), out];
});
def('TOAST@stay', 'one under the other, the same words once; a plain one goes after 3.4 s, an error after 6.5 s', async ({ open }) => {
  const p = await open('/', { ...SET(), width: 1280, height: 800 }), T = () => p.eval('[...document.querySelectorAll("#toasts .toast")].filter(n=>!n.classList.contains("out")).map(n=>n.textContent)'), say8 = (l) => p.eval(`import('/js/util.js').then(m=>{for(const [t,k] of ${JSON.stringify(l)})m.toast(t,k)})`);
  await say8([['One', 'ok'], ['Two', 'ok'], ['Three', 'ok']]); await sleep(400); const most = await T(); await say8([['Broken', 'error'], ['Broken', 'error']]); await sleep(300); const once = (await T()).filter((x) => x === 'Broken').length; await sleep(4500); const left = await T(); await sleep(2700); const none = await T();
  return [most.join() === 'One,Two,Three' && once === 1 && left.join() === 'Broken' && !none.length, { most, once, left, none }];
});
def('LK8@mini', 'the mini window at its smallest with large text: the names have the room, a box to choose from is told from a question', async ({ open, hub }) => {
  sess(hub, 1, { flag: 'needs_you', need: 'box' }); sess(hub, 2, ASKS); const p = await open('/', { ...SET({ textSize: 140 }), init: DESK() }), Q = '[...document.querySelectorAll(".mini-l li")].map(n=>{const a=n.querySelector(".mini-why").getBoundingClientRect(),b=n.querySelector(".mini-name").getBoundingClientRect();return [n.querySelector(".mini-why").textContent,n.querySelector(".mini-why").title,Math.round(a.width),Math.round(b.width/innerWidth*100)]})';
  await toMini(p, 300, 120); const a = await p.eval(Q); if (SHOTS) await p.shot(SHOTS + '/look8-1-300-140-dark.png'); await p.viewport(380, 160); await p.eval('document.documentElement.style.setProperty("--hub-zoom","1")'); await sleep(200); const b = await p.eval(Q); if (SHOTS) await p.shot(SHOTS + '/look8-15-380-100-dark.png');
  return [a.every((x) => x[3] >= 45 && x[2] <= 34 && x[1]) && b.some((x) => x[0] === 'Pick an answer') && b.some((x) => x[0] === 'Question') && !b.some((x) => x[0] === 'Question box') && b.every((x) => x[3] >= 45), { a: a.slice(0, 3), b: b.slice(0, 4) }];
});
for (const [w, h, ts] of [[1280, 800, 100], [1440, 900, 140]]) def('LK8@two' + w + '/' + ts, 'two sessions whose long names begin alike: both boxes and headers say which; the box written in is marked; the question in whole lines; the search has its row, names take two lines at most', async ({ open, hub }) => {
  const same = 'Rework the whole inventory replication layer: the '; sess(hub, 3, { title: same + 'client half' }); sess(hub, 2, { title: same + 'server half and its tests', ...ASKS, question: 'Should the lists stay in one file or be split? '.repeat(12) });
  const p = await open('/', { ...SET({ textSize: ts }), width: w, height: h }); await openRow(p, 3); await beside(p, 2); await sleep(400); const shade = () => p.eval(`['#side-form','#reply-form'].map(q=>getComputedStyle(document.querySelector(q)).boxShadow.includes('3px'))`); await p.eval('document.querySelector("#side-text").focus()'); await sleep(150); const one = await shade(); if (SHOTS) await p.shot(SHOTS + '/look8-3-' + w + '-' + ts + '-dark.png'); await p.eval('document.querySelector("#reply-text").focus()'); await sleep(150); const two = await shade();
  const r = await p.eval(`(()=>{const R=(q)=>document.querySelector(q).getBoundingClientRect(),q=document.querySelector('.side-body > .question'),l=(n)=>parseFloat(getComputedStyle(n).lineHeight),i=q.querySelector('p'),f=(n)=>{const g=document.createRange();g.selectNodeContents(n);return g.getBoundingClientRect()};return {to:[...document.querySelectorAll('.reply-to')].map(n=>n.textContent),seen:[...document.querySelectorAll('.reply-to')].map(n=>f(n).right<=n.closest('summary').getBoundingClientRect().right+1),side:document.querySelector('#side-title').textContent,q:[q.scrollHeight-q.clientHeight,getComputedStyle(q).overflowY,i.clientHeight/l(i)],share:Math.round(R('#side-msgs').height/R('#side').height*100),search:Math.round(R('.titlerow').width-R('.search-box').width),lines:Math.max(...[...document.querySelectorAll('#accounts .title')].map(n=>n.clientHeight/l(n))),about:document.querySelector('.side-about').scrollWidth-document.querySelector('.side-about').clientWidth}})()`);
  return [/server half/.test(r.to[0]) && /client half/.test(r.to[1]) && r.seen.every(Boolean) && /server half/.test(r.side) && one.join() === 'true,false' && two.join() === 'false,true' && r.q[0] <= 1 && r.q[1] === 'visible' && Math.abs(r.q[2] - Math.round(r.q[2])) < 0.1 && r.share >= 30 && r.search <= 2 && r.lines <= 2.1 && r.about <= 1, { r, one, two }];
});
def('LK8@only', 'with large text "Only the answers" is in what the folded line opens', async ({ open, hub }) => {
  const out = {}; for (const w of [1280, 375]) { STOPPED(hub); const p = await open('/', { ...SET({ textSize: 140 }), width: w, height: 800 }); await openRow(p, 3); await p.waitFor('!document.querySelector("#files-toggle").hidden'); await sleep(400); const shut = await about(p); out[w] = [shut, await p.eval(visible('#panel .only')), await p.eval('(()=>{const n=document.querySelector("#panel .only");n.scrollIntoView({block:"nearest"});const r=n.getBoundingClientRect(),h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return !!h&&(n.contains(h)||h.contains(n))})()')]; if (SHOTS) await p.shot(SHOTS + '/look8-4-' + w + '-140-dark.png'); }
  return [Object.values(out).every((x) => x.every(Boolean)), out];
});
def('LK8@set', 'Settings: no hole between Look and Window, the accent\'s name on its label\'s line on a phone, plain words, and the versions without ids and commands until they are asked for', async ({ open }) => {
  const p = await open('/', { ...SET({ accent: 'slate' }), width: 1280, height: 900, init: DESK() }); await openSet(p); await p.waitFor('document.querySelectorAll(".ver-list .set-row").length>1'); await sleep(300); if (SHOTS) await p.shot(SHOTS + '/look8-10-1280-100-dark.png');
  const a = await p.eval(`(()=>{const c=[...document.querySelectorAll('.setview .set-card')].filter(n=>n.getClientRects().length).map(n=>n.getBoundingClientRect()),v=document.querySelector('.ver-card');return {gap:Math.round(c[2].top-c[0].bottom),but:/but for/.test(document.querySelector('.setview').textContent),plain:/npm run|restore\\.js|\\d{8}-\\d{6}-/.test(v.innerText),rgb:getComputedStyle(document.documentElement).getPropertyValue('--blue').trim()}})()`); await click(p, 'document.querySelector(".ver-help summary")'); await sleep(100); a.help = await p.eval('/npm run backups[\\s\\S]*npm run revert[\\s\\S]*restore\\.js/.test(document.querySelector(".ver-card").innerText)'); if (SHOTS) { await p.eval('document.querySelector(".ver-help").scrollIntoView({block:"end"})'); await p.shot(SHOTS + '/look8-12-1280-100-dark.png'); }
  const q = await open('/', { ...SET({ textSize: 140 }), width: 375, height: 800, init: DESK() }), logo = await q.eval(`(()=>{const n=document.querySelector('.wtitle .wlogo').getBoundingClientRect(),t=document.querySelector('.wtitle').getBoundingClientRect(),g=document.querySelector('.fsbtn').getBoundingClientRect(),l=document.querySelector('.lights').getBoundingClientRect();return n.width>=14&&n.left>=t.left-1&&n.right<=t.right+1&&[g,l].every(o=>n.right<=o.left||n.left>=o.right)})()`); await openSet(q); const b = await q.eval(`(()=>{const T=(s)=>document.querySelector(s).getBoundingClientRect(),n=T('.acc-n'),l=[...document.querySelectorAll('.set-lab')].find(x=>x.textContent==='Accent').getBoundingClientRect();return {off:Math.round(Math.abs(n.top+n.bottom-l.top-l.bottom)/2),free:n.bottom<=T('.accents').top}})()`); if (SHOTS) await q.shot(SHOTS + '/look8-14-375-140-dark.png');
  return [a.gap <= 24 && !a.but && !a.plain && a.help && logo && b.off <= 4 && b.free, { a, logo, b }];
});
def('LK8@quick', 'quick replies that go on at the right say so with a sign that stands on none of them being pressed', async ({ open }) => {
  const p = await open('/', { ...SET(), width: 375, height: 800 }); await openRow(p, 1); await sleep(300); const Q = '({more:document.querySelector("#quick").classList.contains("ovf-r"),sign:((c)=>c.content==="none"?"none":c.clipPath)(getComputedStyle(document.querySelector("#reply-form"),"::before"))})', a = await p.eval(Q); if (SHOTS) await p.shot(SHOTS + '/look8-13-375-100-dark.png'); await p.eval('((n)=>{n.scrollLeft=n.scrollWidth})(document.querySelector("#quick"))'); await sleep(300); const b = await p.eval(Q);
  return [a.more && a.sign.startsWith('path(') && !b.more && b.sign === 'none', { a, b }];
});
// names that begin alike for 60 characters: one with words, one without a space in it, and the same name twice
const SAME60 = 'Rework the whole inventory replication layer for the new world'.slice(0, 60), GLUED60 = 'TheWholeInventoryReplicationControllerForTheNewWorldOfTheShop'.slice(0, 60);
const NAMES = `(()=>{const vis=(n)=>!!n&&n.getClientRects().length>0&&getComputedStyle(n).visibility==='visible',one=(f,h)=>{f=document.querySelector(f);const sum=f.querySelector('.reply-note summary'),to=f.querySelector('.reply-to'),t=document.querySelector(h),box=f.querySelector('textarea').getBoundingClientRect(),r=sum.getBoundingClientRect(),g=f.querySelector('[type=submit]');return {to:to.textContent.slice(4),seen:vis(to)&&r.top>=0&&r.bottom<=box.top+1&&sum.scrollHeight<=sum.clientHeight+1&&sum.scrollWidth<=sum.clientWidth+1&&to.getBoundingClientRect().right<=r.right+1,head:t.textContent,headCut:t.scrollHeight-t.clientHeight>2,box:f.querySelector('label').textContent,send:g.getAttribute('aria-label'),sendSeen:vis(g)&&g.getBoundingClientRect().bottom<=innerHeight,used:f.closest('.panel').classList.contains('used'),bar:getComputedStyle(f).boxShadow.includes('3px')}};return [one('#reply-form','#panel-title'),one('#side-form','#side-title')]})()`;
for (const [w, h, ts, pw] of [[1220, 800, 100, 360], [1280, 800, 100], [1280, 600, 100, 360], [1380, 800, 140], [1440, 900, 100], [1440, 900, 140], [1440, 600, 140], [1920, 1000, 100], [1920, 1000, 140]]) def('F33@names' + w + 'x' + h + '/' + ts, 'two long names that begin alike: over each box stands, uncut, what tells them apart, in every state; box, Send and header name the same session; the box used last is marked; each reply goes to its own, after a swap and after a new title too', async ({ open, hub }) => {
  STOPPED(hub); const bad = [], first = {}; let p;
  const look = async (what, a, b, used) => { const [x, y] = await p.eval(NAMES); first[what] = [x.to, y.to, x.head, y.head]; for (const [n, full, end, k] of [[x, a[0], a[1], 0], [y, b[0], b[1], 1]]) if (!n.seen || !n.to.endsWith(end) || !n.head.endsWith(end) || n.headCut || n.box !== 'Reply to ' + full || n.send !== 'Send reply to ' + full || !n.sendSeen || n.used !== (used === k) || n.bar !== (used === k)) bad.push([what, k, n]); if (x.to === y.to || x.head === y.head) bad.push([what, 'alike']); };
  for (const [kind, base] of [['words', SAME60], ['glued', GLUED60]]) {
    const A = [base + ' client half', 'client half'], B = [base + ' server half', 'server half']; sess(hub, 3, { title: A[0] }); sess(hub, 2, { title: B[0] });
    p = await open('/', { ...SET({ textSize: ts, ...(pw ? { panelWidth: pw } : {}) }), width: w, height: h, theme: kind === 'words' ? 'dark' : 'light' }); await openRow(p, 3); await beside(p, 2); await sleep(400); await look(kind + ' empty', A, B);
    await p.eval('document.querySelector("#side-text").focus()'); await sleep(150); await look(kind + ' side focused', A, B, 1); await p.eval('document.querySelector("#reply-text").focus()'); await sleep(150); await look(kind + ' focused', A, B, 0); await p.eval('document.activeElement.blur()'); await sleep(200); await look(kind + ' left', A, B, 0); if (SHOTS) await p.shot(SHOTS + '/look8-names-' + w + (h === 600 ? 'x600' : '') + '-' + ts + '-' + (kind === 'words' ? 'dark' : 'light') + '.png');
    await about(p); await click(p, 'document.querySelector("#files-toggle")'); await sleep(300); await look(kind + ' list open', A, B, 0); await click(p, 'document.querySelector("#files-toggle")'); await sleep(200);
    if (kind === 'glued') continue;
    const was = queued(hub).length, mine = () => queued(hub).slice(was).map((x) => x.join(':')).sort().join(), send = async (q, n) => { await click(p, `document.querySelector("${q}-form [type=submit]")`); await p.waitFor(`document.querySelector("${q}-text").value===""`); await sleep(1100); };
    await typeReply(p, 'c1'); await typeSide(p, 's1'); await send('#reply'); await send('#side'); first.sent = mine(); if (first.sent !== '2:s1,3:c1') bad.push(['sent', first.sent]);
    await typeReply(p, 'c2'); await typeSide(p, 's2'); await click(p, 'document.querySelector("#side-swap")'); await sleep(300); await look('swapped', B, A, 0); await send('#reply'); await send('#side'); first.swapped = mine(); if (first.swapped !== '2:s1,2:s2,3:c1,3:c2') bad.push(['swapped', first.swapped]);
    const C = [base + ' tests only', 'tests only']; await typeReply(p, 's3'); await typeSide(p, 'c3'); sess(hub, 2, { title: C[0] }); await p.waitFor('/tests only/.test(document.querySelector("#panel-title").textContent)', 9000); await sleep(100); await look('new title', C, A, 1); await send('#side'); await send('#reply'); first.titled = mine(); if (first.titled !== '2:s1,2:s2,2:s3,3:c1,3:c2,3:c3') bad.push(['titled', first.titled]);
  }
  sess(hub, 2, { title: 'Fix the shop' }); sess(hub, 3, { title: 'Fix the shop' }); await sleep(3600); const [x, y] = await p.eval(NAMES); if (x.to === y.to || x.box === y.box || !x.seen || !y.seen) bad.push(['same name', x, y]);
  await click(p, 'document.querySelector("#side-close")'); await sleep(150); const alone = await p.eval('[document.querySelector("#panel-title").textContent,document.querySelector("#reply-form .reply-to").textContent].join("|")'); if (alone !== 'Fix the shop|To: Fix the shop') bad.push(['alone', alone]);
  return [!bad.length, { bad: bad.slice(0, 3), n: bad.length, same: [x.to, y.to], ...first }];
});
// ---------- History (F12, F15, F25), the reader of the panel (G7, G10, F23), what changed while away (F14)
const EVIL = '<img src=x onerror=window.__pwn=1>', HOUR = 3600000, TIME = /\d{1,2}:\d\d\s?[AP]M/;
const Q9 = (s) => `document.querySelector(${JSON.stringify(s)})`, T9 = (s) => `(${Q9(s)}||{textContent:''}).textContent`;
const ended9 = (i, o = {}) => ({ id: '00000000-0000-4000-9000-' + String(i).padStart(12, '0'), title: 'Ended ' + i + ' fixed the lobby', project: 'project ' + (i % 3), cwd: 'D:\\x', account: 'main', accountLabel: 'Main account', model: 'claude-opus-5-6', endedAt: Date.now() - i * HOUR, lastText: 'The lobby works again. ' + i, recap: null, ...o });
const seg9 = (p, scope, v) => click(p, Q9(`${scope} .seg-b[data-v="${v}"]`));
const past9 = async (p, v = 'ended') => { await click(p, Q9('#past-btn')); await p.waitFor(visible('#past')); if (v !== 'ended') await seg9(p, '#past .past-seg', v); await sleep(150); };
const read9 = async (p, i, v) => { await openRow(p, i); await click(p, Q9('#read-btn')); await p.waitFor(visible('.reader')); if (v) await seg9(p, '.reader', v); await sleep(200); };
const asked9 = (re) => `window.__net.log.filter(x=>${re}.test(x.url)).length`;
// what sticks out of `scope` to the side, outside rows that scroll by themselves
const OUT9 = (scope) => `(()=>{const n=${Q9(scope)},b=n.getBoundingClientRect(),bad=[];for(const x of n.querySelectorAll('*')){if(!x.getClientRects().length||x.closest('.rd-seg,pre,svg')&&!x.matches('.rd-seg'))continue;const r=x.getBoundingClientRect();if(r.width&&(r.right>b.right+1||r.left<b.left-1))bad.push(x.className+' '+Math.round(r.right-b.right))}return {bad:bad.slice(0,4),page:document.documentElement.scrollWidth-document.documentElement.clientWidth}})()`;
const SIZES9 = [[375, 'dark', 100], [375, 'light', 140], [768, 'light', 100], [1280, 'dark', 100], [1280, 'light', 140], [1920, 'light', 100], ...(SHOTS ? [[375, 'light', 100], [768, 'dark', 100], [1280, 'light', 100], [1920, 'dark', 100]] : [])];
const LOOK9 = (hub, ago, change) => { const s = Object.fromEntries(hub.state.list.map((x) => [x.id, x.flag === 'needs_you' || x.flag === 'stuck' ? 'n' : x.flag === 'working' ? 'w' : 'o'])); change(s); return `;if(!sessionStorage.getItem('l9')){sessionStorage.setItem('l9','1');localStorage.setItem('hub-look',${JSON.stringify(JSON.stringify({ at: Date.now() - ago, s }))})}`; };
const away9 = (hub) => { hub.state.list = hub.state.list.map((x, i) => (i === 3 || i === 6 ? { ...x, flag: 'idle' } : x)); hub.state.ended = [ended9(1, { id: hub.uid(77), endedAt: Date.now() - 600000, title: 'Gone ' + EVIL }), ended9(9)]; return LOOK9(hub, 40 * 60000, (s) => { s[hub.uid(4)] = 'w'; s[hub.uid(2)] = 'w'; delete s[hub.uid(5)]; delete s[hub.uid(10)]; s[hub.uid(77)] = 'w'; s[hub.uid(78)] = 'o'; }); };

def('F14', 'after a real absence one quiet line says what changed; the list opens on a press, asks for the ended ones only then, and goes away', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), init: away9(hub) }); const came = await p.waitFor(visible('#since'), 9000), line = await p.eval(T9('#since-go')), before = await p.eval(asked9('/api\\/ended/')), top = 'Math.round(document.querySelector(".session").getBoundingClientRect().top)', y = await p.eval(top);
  const shift = await p.eval('window.__shift'), dialogs = await p.eval('document.querySelectorAll("dialog[open]").length+window.__toasts.split("\\n").filter(x=>x&&!/ limit/.test(x)).join()'); // the usage alert speaks for itself
  await click(p, Q9('#since-go')); await p.waitFor(`/Gone/.test(${T9('#since-box')})`); const box = await p.eval(T9('#since-box')), asked = await p.eval(asked9('/api\\/ended/')), li = await p.eval('document.querySelectorAll("#since-box .since-one").length');
  await click(p, byText(Q9('#since-box'), '/Gone/')); await p.waitFor(visible('#panel')); const ended = await p.eval('({t:document.querySelector("#panel-title").textContent,e:document.querySelector("#panel").classList.contains("ended")})'); await click(p, Q9('#panel-close')); await sleep(300);
  await click(p, Q9('#since-x')); await sleep(400); const gone = await p.eval(`!${visible('#since')}&&!${visible('#since-box')}`), y2 = await p.eval(top), kept = JSON.parse(await p.eval('localStorage["hub-look"]')), texts = await p.eval('/Session|Gone|shop/.test(localStorage["hub-look"])');
  await p.goto('/'); await sleep(1500); const again = await p.eval(visible('#since'));
  return [came && /^Since .*[AP]M: /.test(line) && /need/.test(line) && /finished/.test(line) && /new/.test(line) && /2 ended/.test(line) && before === 0 && asked === 1 && dialogs === '0' && /Needs you/.test(box) && /no history to show/.test(box) && ended.e && /Gone <img/.test(ended.t) && gone && y === y2 && Date.now() - kept.at < 60000 && !texts && !again && !(await p.eval('window.__pwn')), { line, box: box.slice(0, 300), dialogs, age: Date.now() - kept.at, before, asked, li, shift, ended, gone, y, y2, texts, again }];
});
def('F14@short', 'a short absence, an unchanged board and the first visit say nothing; an idle window keeps its last look', async ({ open, hub }) => {
  const seen = []; for (const init of ['', LOOK9(hub, 5 * 60000, (s) => { delete s[hub.uid(1)]; }), LOOK9(hub, 3 * HOUR, () => {})]) { const p = await open('/', { ...SET(), init }); await sleep(1500); seen.push(await p.eval(visible('#since'))); }
  const p = await open('/', SET()); await sleep(1500); await p.eval('(()=>{const n=Date.now;window.__d=0;Date.now=()=>n()+window.__d})()'); const at = 'JSON.parse(localStorage["hub-look"]).at', a = await p.eval(at); await p.eval('window.__d=20*60000'); await sleep(7000); const idle = await p.eval(at);
  const gone = hub.state.list[0].id; hub.state.list = hub.state.list.slice(1); await p.waitFor(`!document.querySelector('.session[data-key="${gone}"]')`); await p.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 400, y: 300 }); const back = await p.waitFor(visible('#since'), 20000), line = await p.eval(T9('#since-go'));
  return [seen.every((x) => !x) && idle - a < 60000 && back && /1 ended/.test(line), { seen, kept: idle - a, back, line }];
});
def('F14@fit', 'the line stands in the room under the title: no row lower than without it, beside the hub\'s own line, 375 to 1920, 100 and 140 %', async ({ open, hub }) => {
  const init = away9(hub), out = []; for (const [w, theme, textSize] of SIZES9) { const tops = []; for (const i of ['', init]) { const p = await open('/', { ...SET({ textSize }), width: w, theme, init: i }); await p.waitFor(visible('.session')); if (i) await p.waitFor(visible('#since')); await sleep(300); tops.push(await p.eval('Math.round(document.querySelector(".session").getBoundingClientRect().top)'));
    if (i) { const r = await p.eval(`(()=>{const a=document.querySelector('#since').getBoundingClientRect(),h=document.querySelector('#health'),b=h.getClientRects().length?h.getBoundingClientRect():null,c=[...document.querySelectorAll('.titlerow ~ *')].find(n=>n.getClientRects().length&&n.getBoundingClientRect().height>8).getBoundingClientRect();return {hit:!!b&&b.right>a.left&&a.right>b.left&&b.bottom>a.top&&a.bottom>b.top,wide:Math.round(a.width),in:a.right<=innerWidth&&a.left>=0,over:Math.round(a.bottom-c.top)}})()`); if (SHOTS) await p.shot(`${SHOTS}/F14-${w}-${textSize}-${theme}.png`); await click(p, Q9('#since-go')); await sleep(700); if (SHOTS) await p.shot(`${SHOTS}/F14-open-${w}-${textSize}-${theme}.png`); out.push({ w, textSize, tops, ...r, ...(await p.eval(OUT9('#since-box'))) }); } } }
  return [out.every((x) => x.tops[0] === x.tops[1] && !x.hit && x.in && x.over <= 0 && !x.bad.length && x.page <= 0), out.filter((x) => x.tops[0] !== x.tops[1] || x.hit || !x.in || x.over > 0 || x.bad.length || x.page > 0).concat(out.length)];
});
def('F15', 'finished sessions have a place of their own: loading said, by day, 24 hours to 7 days; opening one shows its messages and nothing to send', async ({ open, hub }) => {
  hub.state.ended = [ended9(1, { title: EVIL, lastText: EVIL + ' ' + 'x'.repeat(900) }), ended9(2, { lastText: '', recap: { at: 1, text: 'A summary of it' } }), ended9(50)]; hub.state.endedMs = 900;
  const p = await open('/', SET()), n0 = await p.eval(asked9('/api\\/ended/')); await click(p, Q9('#past-btn')); await sleep(200); const load = await p.eval(T9('#past [data-v=ended].past-part')); await p.waitFor('document.querySelectorAll("#past .past-row").length===2'); const day = await p.eval(T9('#past [data-v=ended].past-part')), board = await p.eval(`!${visible('.session')}&&!${visible('#subrow')}`);
  await seg9(p, '#past [data-v=ended].past-part', '7'); await p.waitFor('document.querySelectorAll("#past .past-row").length===3'); const heads = await p.eval('document.querySelectorAll("#past .past-day").length');
  await click(p, Q9('#past .past-row')); await p.waitFor(msgsIn); await sleep(300); const r = await p.eval(`({t:document.querySelector('#panel-title').textContent,sub:document.querySelector('#panel-sub').textContent,note:(document.querySelector('.ended-note')||{}).textContent,form:${visible('#reply-form')},quick:${visible('#quick')},on:document.querySelectorAll('#past .past-row.on').length,sent:${visible('#panel-outbox')}})`);
  await p.key('Escape'); await sleep(400); const still = await p.eval(visible('#past')); await p.key('Escape'); await sleep(400); const back = await p.eval(`!${visible('#past')}&&${visible('.session')}&&document.activeElement.id`);
  await openRow(p, 1); const live = await p.eval(`${visible('#reply-form')}&&!document.querySelector('.ended-note')`);
  return [n0 === 0 && /can take a minute/.test(load) && TIME.test(day) && /A summary of it/.test(day) && board && heads >= 2 && r.t === EVIL && /ended/.test(r.sub) && /not replied to/.test(r.note) && !r.form && !r.quick && !r.sent && r.on === 1 && still && back === 'past-btn' && live && !(await p.eval('window.__pwn')), { n0, load, board, heads, r, still, back, live }];
});
def('F15@states', 'nothing, a failure with a second try, and no question while it is closed or the window is hidden', async ({ open, hub }) => {
  const p = await open('/', SET()); await past9(p); await p.waitFor(`/No session ended in the last 24 hours/.test(${T9('#past')})`); await rule(p, { m: 'GET', has: '/api/ended', status: 500, times: 1 }); await click(p, byText(Q9('#past [data-v=ended].past-part'), '/^Refresh/')); await p.waitFor(`!!(${byText(Q9('#past'), '/Try again/')})`); const err = await p.eval(T9('#past [data-v=ended] .rd-say'));
  await click(p, byText(Q9('#past'), '/Try again/')); const ok = await p.waitFor(`/No session ended/.test(${T9('#past')})`); await p.eval('window.__hide(true);window.__net.log.length=0'); await seg9(p, '#past [data-v=ended].past-part', '3'); await sleep(600); const hidden = await p.eval(asked9('/api\\/ended/')); await p.eval('window.__hide(false)'); await p.waitFor(asked9('/api\\/ended/') + '===1');
  await p.key('Escape'); await sleep(300); await p.eval('window.__net.log.length=0'); await sleep(3500); const closed = await p.eval(asked9('/api\\/(ended|search|prompts\\/history)/')); await past9(p); await p.key('k', { modifiers: 2 }); await sleep(300); const ctrlK = await p.eval(`!${visible('#past')}&&document.activeElement.id`);
  await past9(p); await click(p, Q9('#tabs a[href="/"]')); await sleep(400); const tab = await p.eval(`!${visible('#past')}&&${visible('.session')}`);
  return [ok && err.length > 10 && hidden === 0 && closed === 0 && ctrlK === 'search' && tab, { err, hidden, closed, ctrlK, tab }];
});
def('F12', 'search inside the messages: progress, places by session with the words marked, a live one opens at that message', async ({ open, hub }) => {
  hub.state.history = Array.from({ length: 700 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: i === 101 ? 'intro\n' + 'long line\n'.repeat(5) + 'the Purple Lantern ' + EVIL : 'message ' + i, at: Date.now() - (700 - i) * 60000 }));
  const hit = (o) => ({ sessionId: hub.uid(3), title: 'Session 3 ' + EVIL, project: 'project 2', at: Date.now() - HOUR, role: 'assistant', text: '…the Purple Lantern ' + EVIL, key: 'k2t.0.00000000', live: true, ...o }), hits = [hit({}), hit({ key: 'k2s.0.00000000', role: 'user', text: 'a purple lantern, please' }), hit({ sessionId: ended9(5).id, title: 'Old one', live: false, key: 'k1.0.00000000' })];
  const p = await open('/', SET()); await past9(p, 'search'); const none = await p.eval(asked9('/api\\/search/')); await p.eval(Q9('#past-q') + '.focus()'); await p.type('pu'); await p.key('Enter'); await sleep(200); const short = await p.eval(`${asked9('/api\\/search/')}+${T9('.past-say')}`);
  await rule(p, { m: 'POST', has: '/api/search', status: 200, body: { id: 'a', state: 'running', done: 40, total: 100, hits: [hits[0]], more: false }, times: 1 }); await rule(p, { m: 'POST', has: '/api/search', status: 200, body: { id: 'a', state: 'done', done: 100, total: 100, hits, more: false } });
  await p.type('rple lantern'); await p.key('Enter'); await p.waitFor(`/40 of 100/.test(${T9('.past-say')})`); const bar = await p.eval(`${visible('.past-say .rd-bar')}&&document.querySelector('.past-say .rd-bar').value`); await p.waitFor(`/3 places in 2 sessions/.test(${T9('.past-say')})`);
  const r = await p.eval(`({groups:document.querySelectorAll('.past-group').length,marks:[...document.querySelectorAll('.past-hits mark')].map(n=>n.textContent),img:document.querySelectorAll('#past img').length,all:document.querySelector('.hits').textContent})`); await sleep(1500); const calm = await p.eval(asked9('/api\\/search/'));
  await click(p, Q9('.past-hits .past-row')); await p.waitFor('!!document.querySelector("#msgs .msg.sought")', 9000); await sleep(200); const m = await p.eval(`(()=>{const n=document.querySelector('#msgs .msg.sought'),a=n.getBoundingClientRect(),b=document.querySelector('#msgs').getBoundingClientRect();return {t:n.textContent.includes('Purple Lantern'),in:a.top>=b.top-2&&a.top<b.bottom,rows:document.querySelectorAll('#msgs .msg').length}})()`);
  return [none === 0 && /^0.*at least 3/.test(short) && bar === 40 && r.groups === 2 && r.marks.join() === 'Purple Lantern,purple lantern,Purple Lantern' && !r.img && /has ended/.test(r.all) && /still running/.test(r.all) && calm === 2 && m.t && m.in && !(await p.eval('window.__pwn')), { none, short, bar, r: { ...r, all: '' }, calm, m }];
});
def('F12@go', 'offered in the board\'s search box and clearly another thing; stopped, nothing found and too far back say so; closed it asks no more', async ({ open, hub }) => {
  const p = await open('/', SET()); await p.eval(Q9('#search') + '.focus()'); await p.type('zebra stripes'); await p.waitFor('!!document.querySelector("#ddmenu.on")'); const item = await p.eval('[...document.querySelectorAll("#ddmenu.on .ddi")].map(n=>n.textContent).join("|")');
  await rule(p, { m: 'POST', has: '/api/search', status: 200, body: { id: 'a', state: 'stopped', done: 4, total: 100, hits: [], more: false }, times: 1 }); await rule(p, { m: 'POST', has: '/api/search', status: 200, body: { id: 'b', state: 'done', done: 100, total: 100, hits: [], more: false }, times: 1 }); await rule(p, { m: 'POST', has: '/api/search', status: 200, body: { id: 'b', state: 'running', done: 1, total: 100, hits: [], more: false } });
  await click(p, '[...document.querySelectorAll("#ddmenu.on .ddi")].pop()'); await p.waitFor(`/stopped before the end/.test(${T9('.past-say')})`); const q = await p.eval(Q9('#past-q') + '.value'), body = await p.eval(T9('#past .note')); await click(p, byText(Q9('.past-say'), '/Search again/')); const nothing = await p.waitFor(`/Nothing found in the last 7 days/.test(${T9('.past-say')})`);
  await seg9(p, '#past [data-v=search].past-part', '30'); await p.waitFor(`/1 of 100/.test(${T9('.past-say')})`); await p.key('Escape'); await sleep(100); await p.key('Escape'); await sleep(300); const shut = await p.eval(`!${visible('#past')}`); await p.eval('window.__net.log.length=0'); await sleep(2600); const after = await p.eval(asked9('/api\\/search/'));
  const v = await open('/', { ...SET(), device: 'view' }); await past9(v, 'search'); await v.eval(Q9('#past-q') + '.focus()'); await v.type('zebra'); await v.key('Enter'); await v.waitFor(`/cannot search/.test(${T9('.past-say')})`); const view = await v.eval(`${T9('.past-say')}+${visible('.past-form')}`);
  return [/Search messages for "zebra stripes"/.test(item) && q === 'zebra stripes' && /board looks for names/.test(body) && nothing && shut && after === 0 && /true$/.test(view), { item, q, nothing, shut, after, view }];
});
def('F12@far', 'a place that is gone or too far back says so; one hidden by "Only the answers" shows all again; words in a cut part open it', async ({ open, hub }) => {
  hub.state.history = Array.from({ length: 9000 }, (_, i) => ({ role: i === 8900 ? 'peer' : i % 2 ? 'assistant' : 'user', text: i === 8900 ? 'only the start' : 'message ' + i, ...(i === 8900 ? { whole: 'only the start and then the lantern' } : {}), at: Date.now() - (9000 - i) * 60000 }));
  const p = await open('/', SET()), go = async (n) => { await p.eval('window.__toasts=""'); await p.eval(`import('/js/messages.js').then(m=>{m.goToMsg(${JSON.stringify(hub.uid(3))},'k'+(${n}).toString(36)+'.0.0000000'+(${n}===8950?'1':'0'),'the lantern')})`); }; await openRow(p, 3); await sleep(400);
  await go(8950); const gone = await p.waitFor('/no longer in this history/.test(window.__toasts)', 9000); await click(p, Q9('#only-answers')); await sleep(300); await go(8900); const all = await p.waitFor('/All messages are shown again/.test(window.__toasts)', 9000), whole = await p.waitFor('/and then the lantern/.test((document.querySelector("#msgs .msg.sought")||{textContent:""}).textContent)', 5000);
  await go(20); const far = await p.waitFor('/too far back/.test(window.__toasts)', 60000), usable = await p.eval('document.querySelectorAll("#msgs .msg").length');
  return [gone && all && whole && far && usable > 8000, { gone, all, whole, far, usable }];
});
def('F25', 'the prompts since the hub started: that said plainly, what was asked and answered, as text; a view device reads it too', async ({ open, hub }) => {
  hub.ask(); const [a] = hub.hub.prompts.list(); hub.hub.prompts.decide(a.id, a.kind === 'question' ? { decision: 'release' } : { decision: 'deny', note: 'use the old one' }); const items = hub.hub.prompts.history.list(); items[0] && (items[0].title = EVIL);
  const p = await open('/', { ...SET(), device: 'view' }); await past9(p, 'prompts'); await p.waitFor('document.querySelectorAll(".past-prompt").length>0'); const t = await p.eval(T9('#past [data-v=prompts].past-part')), n = await p.eval(asked9('/prompts\\/history/')); await sleep(3500); const calm = await p.eval(asked9('/prompts\\/history/'));
  await rule(p, { m: 'GET', has: '/api/prompts/history', status: 200, body: { since: Date.now() - HOUR, items: [] }, times: 1 }); await click(p, byText(Q9('#past [data-v=prompts].past-part'), '/^Refresh/')); await p.waitFor(`/held no prompt/.test(${T9('#past')})`); const empty = await p.eval('document.querySelectorAll(".past-prompt").length');
  return [/^Since \d.*M, when the hub started\. A restart of the hub empties/.test(t) && /You said no: use the old one/.test(t) && !/Answer: |Denied/.test(t) && n === 1 && calm === 1 && empty === 0 && !(await p.eval('window.__pwn')), { t: t.slice(0, 300), n, calm, empty }];
});
def('G7', 'the story of a session: how far it is read, then its steps in order; closed or hidden it stops asking', async ({ open, hub }) => {
  const run = (percent) => ({ state: 'reading', percent, startedAt: null, startedBy: null, events: [], more: 0, files: 0, agents: 0 }), t = Date.now() - 30 * HOUR, ev = (i, kind, text) => ({ at: t + i * 5 * HOUR, kind, text });
  hub.state.story = [run(12), run(61), { state: 'done', percent: 100, startedAt: t, startedBy: { id: hub.uid(2), title: EVIL }, events: [ev(0, 'task', 'Build ' + EVIL), ev(1, 'agent', 'Explore'), ev(2, 'compact', ''), ev(3, 'child', 'A child'), ev(4, 'recap', 'All done')], more: 7, files: 12, agents: 1 }];
  const p = await open('/', SET()); await openRow(p, 1); const n0 = await p.eval(asked9('/\\/story/')); await click(p, Q9('#read-btn')); await p.waitFor(`/12%/.test(${T9('.rd-body')})`); await p.waitFor(`/61%/.test(${T9('.rd-body')})`, 6000); const bar = await p.eval(Q9('.rd-body .rd-bar') + '.value'); await p.waitFor('document.querySelectorAll(".rd-list > li[data-kind]").length===5', 6000);
  const s = await p.eval(`({t:${T9('.rd-body')},days:document.querySelectorAll('.rd-body .past-day').length,first:document.querySelector('.rd-list > li[data-kind]').dataset.kind,inert:document.querySelector('.panel-body').inert})`), n = await p.eval(asked9('/\\/story/')); await sleep(3000); const calm = await p.eval(asked9('/\\/story/')) === n;
  await p.key('Escape'); await sleep(300); const esc = await p.eval(`!${visible('.reader')}&&${visible('#panel')}&&!document.querySelector('.panel-body').inert&&document.activeElement.id`);
  hub.state.story = run(3); await click(p, Q9('#read-btn')); await p.waitFor(`/ 3%/.test(${T9('.rd-body')})`); await p.eval('window.__hide(true);window.__net.log.length=0'); await sleep(3200); const hid = await p.eval(asked9('/\\/story/')); await p.eval('window.__hide(false)'); const on = await p.waitFor(asked9('/\\/story/') + '>0', 3000); await click(p, Q9('#panel-close')); await sleep(400); await p.eval('window.__net.log.length=0'); await sleep(3200); const shut = await p.eval(asked9('/\\/story/'));
  return [n0 === 0 && bar === 61 && /12 files changed · 1 agent/.test(s.t) && /7 earlier steps left out/.test(s.t) && s.days >= 1 && s.first === 'task' && s.inert && calm && esc === 'read-btn' && hid === 0 && on && shut === 0 && !(await p.eval('window.__pwn')), { n0, bar, s, calm, esc, hid, on, shut }];
});
def('G10', 'who wrote what to whom, newest last: from the Families view and from the panel; without a family it is not offered', async ({ open, hub }) => {
  const w = hub.state.list.find((x) => x.parentId), par = w.parentId; hub.state.talk = Array.from({ length: 40 }, (_, i) => ({ at: Date.now() - (40 - i) * HOUR, from: i % 2 ? par : w.id, to: i % 2 ? w.id : par, text: i === 39 ? 'newest ' + EVIL : 'line ' + i + '\n'.repeat(i % 9) + 'end', sessionId: par }));
  const p = await open('/', SET()); await family(p); await click(p, `[...document.querySelectorAll('.talk-btn')].find(n=>n.getClientRects().length&&n.closest('.account,.acct,section').dataset.key==='f:${par}')`); await p.waitFor('document.querySelectorAll(".rd-list.talk > li").length>30'); await sleep(300);
  const r = await p.eval(`(()=>{const b=document.querySelector('.rd-body'),l=[...b.querySelectorAll('.talk > li:not(.past-day)')];return {n:l.length,last:l.at(-1).textContent,end:b.scrollHeight-b.scrollTop-b.clientHeight<4,facts:b.querySelector('.rd-facts').textContent,on:document.querySelector('.reader [aria-pressed=true]').textContent,cut:b.querySelectorAll('.msg-more').length}})()`), none = await p.eval(`[...document.querySelectorAll('.talk-btn')].filter(n=>n.getClientRects().length&&n.closest('[data-key]').dataset.key==='f:none').length`);
  await click(p, '[...document.querySelectorAll(".rd-list.talk .goto")].at(-1)'); await sleep(400); const other = await p.eval(`document.querySelector('.session.selected').dataset.key===${JSON.stringify(w.id)}&&!${visible('.reader')}`);
  const lone = hub.state.list.findIndex((x) => !x.parentId && !hub.state.list.some((y) => y.parentId === x.id)) + 1; await read9(p, lone); const hidden = await p.eval('document.querySelector(".reader [data-v=family]").hidden');
  return [r.n === 40 && /This session to |to This session/.test(r.last) && /newest <img/.test(r.last) && r.end && /2 sessions|\d sessions · 40 messages/.test(r.facts) && r.on === 'Messages' && r.cut > 0 && none === 0 && other && hidden && !(await p.eval('window.__pwn')), { r, none, other, hidden }];
});
def('F23', 'HANDOFF.md and CLAUDE.md of its folder: read only, with date, path and "cut"; a missing one and a failure say so; an ended one too', async ({ open, hub }) => {
  hub.state.docs = { 'HANDOFF.md': { name: 'HANDOFF.md', path: 'D:\\claude\\shop\\HANDOFF.md', at: Date.now() - 50 * HOUR, text: '# State\n\n- one\n- ' + EVIL + '\n\n' + 'word '.repeat(4000), cut: true } }; hub.state.ended = [ended9(1)];
  const p = await open('/', { ...SET(), device: 'view' }); await read9(p, 1, 'HANDOFF.md'); await p.waitFor('!!document.querySelector(".rd-doc")'); const r = await p.eval(`({t:${T9('.rd-body')}.slice(0,140),foot:${T9('.rd-foot')},cut:${visible('.rd-cutnote')},edit:document.querySelectorAll('.reader :is(input,textarea,[contenteditable])').length})`);
  await seg9(p, '.reader', 'CLAUDE.md'); await p.waitFor(`/There is no CLAUDE\\.md/.test(${T9('.rd-body')})`); const miss = await p.eval(`!!(${byText(Q9('.rd-body'), '/Try again/')})`); await rule(p, { m: 'GET', has: '/doc?name=HANDOFF', status: 500, times: 1 }); await seg9(p, '.reader', 'HANDOFF.md'); await p.waitFor(`!!(${byText(Q9('.rd-body'), '/Try again/')})`); await click(p, byText(Q9('.rd-body'), '/Try again/')); const again = await p.waitFor('!!document.querySelector(".rd-doc")');
  await p.key('Escape'); await click(p, Q9('#panel-close')); await sleep(300); await past9(p); await p.waitFor('document.querySelectorAll("#past .past-row").length===1'); await click(p, Q9('#past .past-row')); await p.waitFor(msgsIn); await click(p, Q9('#read-btn')); const old = await p.waitFor('!!document.querySelector(".rd-doc")');
  return [/shop\\HANDOFF\.md/.test(r.t) && /Changed .*\d.*[AP]M/.test(r.foot) && r.cut && r.edit === 0 && !miss && again && old && !(await p.eval('window.__pwn')), { r, miss, again, old }];
});
def('F23@room', 'the "Read" button and the reader change nothing in the panel under them: messages keep their share, the bar its height', async ({ open, hub }) => {
  RUNNING(hub); const out = []; for (const [w, h, textSize] of [[1280, 800, 100], [1280, 800, 140], [375, 800, 100], [375, 800, 140], [768, 900, 100], [1920, 1000, 140]]) { const p = await open('/', { ...SET({ textSize }), width: w, height: h }); await openRow(p, 3); await sleep(500); const bar = 'Math.round(document.querySelector(".msgs-bar").getBoundingClientRect().height)', a = [await p.eval(MSGROOM), await p.eval(bar)]; await p.eval('document.querySelector("#read-btn").style.display="none"'); await sleep(200); const b = [await p.eval(MSGROOM), await p.eval(bar)]; await p.eval('document.querySelector("#read-btn").style.display=""'); await click(p, Q9('#read-btn')); await sleep(300); const c = [await p.eval(MSGROOM), await p.eval(bar)], head = await p.eval('Math.abs(document.querySelector(".reader").getBoundingClientRect().top-document.querySelector(".panel-head").getBoundingClientRect().bottom)<1.5'); out.push({ w, textSize, a, b, c, head }); }
  return [out.every((x) => x.head && String(x.a) === String(x.b) && String(x.a) === String(x.c)), out];
});
def('F15@fit', 'History and the reader fit and read well at 375 to 1920, dark and light, 100 and 140 %', async ({ open, hub }) => {
  const long = 'Supercalifragilistic_unbroken_identifier_'.repeat(5); hub.state.ended = [ended9(1, { title: long, lastText: long + ' and more words. '.repeat(20) }), ...Array.from({ length: 12 }, (_, i) => ended9(i + 2))]; hub.ask(); const [a] = hub.hub.prompts.list(); hub.hub.prompts.decide(a.id, a.kind === 'question' ? { decision: 'release' } : { decision: 'deny', note: 'use the old one' });
  const w0 = hub.state.list.find((x) => x.parentId), par = Number(w0.parentId.slice(-3)); hub.state.talk = [{ at: Date.now() - HOUR, from: w0.id, to: w0.parentId, text: long }, { at: Date.now(), from: w0.parentId, to: w0.id, text: 'Go on, please. '.repeat(60) }]; hub.state.docs = { 'HANDOFF.md': { name: 'HANDOFF.md', path: 'D:\\claude\\' + long, at: Date.now(), text: '# State\n\n' + long + '\n\n```\n' + long + '\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |', cut: true } };
  hub.state.story = { state: 'done', percent: 100, startedAt: Date.now() - HOUR, startedBy: null, events: Array.from({ length: 30 }, (_, i) => ({ at: Date.now() - HOUR + i * 60000, kind: ['task', 'agent', 'compact', 'child', 'recap'][i % 5], text: i % 5 === 2 ? '' : long.slice(0, 180) })), more: 0, files: 3, agents: 6 };
  const hits = Array.from({ length: 9 }, (_, i) => ({ sessionId: hub.uid(1 + i % 3), title: i % 3 ? 'Session ' + i : long, project: 'project', at: Date.now() - i * HOUR, role: ['user', 'assistant', 'peer'][i % 3], text: '…some words with the lantern in it ' + long, key: 'k' + i + '.0.00000000', live: i % 3 !== 1 })), out = [], low = [];
  for (const [w, theme, textSize] of SIZES9) { const p = await open('/', { ...SET({ textSize }), width: w, theme }), pic = async (n) => { await sleep(250); if (SHOTS) await p.shot(`${SHOTS}/${n}-${w}-${textSize}-${theme}.png`); }, note = async (n, scope) => { const r = await p.eval(OUT9(scope)); if (r.bad.length || r.page > 0) out.push({ n, w, textSize, ...r }); };
    await past9(p); await p.waitFor('document.querySelectorAll("#past .past-row").length>9'); await pic('F15'); await note('ended', '#past'); await rule(p, { m: 'POST', has: '/api/search', status: 200, body: { id: 'a', state: 'done', done: 9, total: 9, hits, more: true } }); await seg9(p, '#past .past-seg', 'search'); await p.eval(Q9('#past-q') + '.focus()'); await p.type('lantern'); await p.key('Enter'); await p.waitFor('document.querySelectorAll(".past-hits li").length===9'); await pic('F12'); await note('search', '#past'); low.push(...Object.entries(await p.eval(`(${CONTRAST})(['#past .muted','.past-hits .past-x','#past mark','#past .note'])`)).filter((x) => !(x[1] >= 4.5)).map((x) => [w, theme, ...x]));
    await seg9(p, '#past .past-seg', 'prompts'); await p.waitFor('document.querySelectorAll(".past-prompt").length>0'); await pic('F25'); await note('prompts', '#past'); await p.key('Escape'); await sleep(300);
    await read9(p, par, 'story'); await p.waitFor('document.querySelectorAll(".rd-list li").length>20'); await pic('G7'); await note('story', '.reader'); low.push(...Object.entries(await p.eval(`(${CONTRAST})(['.reader .muted','.reader time','.reader .rd-facts'])`)).filter((x) => !(x[1] >= 4.5)).map((x) => [w, theme, ...x])); await seg9(p, '.reader', 'family'); await p.waitFor('document.querySelectorAll(".rd-list.talk").length>0'); await pic('G10'); await note('family', '.reader'); await seg9(p, '.reader', 'HANDOFF.md'); await p.waitFor('!!document.querySelector(".rd-doc")'); await pic('F23'); await note('doc', '.reader'); }
  return [!out.length && !low.length, { out: out.slice(0, 5), low: low.slice(0, 4) }];
});
def('F15@lock', 'locked: nothing of the new parts is left on the page or in the browser, and nothing is asked', async ({ open, hub }) => {
  hub.state.ended = [ended9(1, { title: 'Secret lobby plan', lastText: 'Secret last words' })]; hub.state.story = { state: 'done', percent: 100, startedAt: 1, startedBy: null, events: [{ at: Date.now(), kind: 'task', text: 'Secret task text' }], more: 0, files: 0, agents: 0 }; const init = away9(hub); hub.state.ended.push(ended9(2, { id: hub.uid(77), endedAt: Date.now() - 60000, title: 'Secret lobby plan', lastText: 'Secret last words' }));
  const p = await open('/', { ...SET(), init }); await p.waitFor(visible('#since')); await click(p, Q9('#since-go')); await p.waitFor(`/Secret lobby/.test(${T9('#since-box')})`); await past9(p); await p.waitFor('document.querySelectorAll("#past .past-row").length>0'); await read9(p, 1); await p.waitFor(`/Secret task/.test(${T9('.rd-body')})`);
  await p.eval(`import('/js/api.js').then(m=>m.request('POST','/api/screen/lock')).catch(()=>0)`); const locked = await p.waitFor(LOCKED, 12000); await sleep(400); const left = await p.eval(LEAKS(hub)), mine = await p.eval(`/Secret|Gone/.test([document.documentElement.outerHTML,JSON.stringify(localStorage),JSON.stringify(sessionStorage)].join(' '))`); await p.eval('window.__net.log.length=0'); await sleep(3000); const n = await p.eval(asked9('/ended|story|search|family|doc|history/'));
  return [locked && !left.length && !mine && n === 0, { locked, left, mine, n }];
});

// ---------- reports: a project's page (G15), the day (G44), Waste (G29), PC (G38, G39), read aloud (G49)
const FIG = (n) => ({ input: n, output: n * 2, cacheWrite: n * 3, cacheRead: n * 4, replies: 12 });
const isoB = (back) => { const d = new Date(), x = new Date(d.getFullYear(), d.getMonth(), d.getDate() - back); return [x.getFullYear(), String(x.getMonth() + 1).padStart(2, '0'), String(x.getDate()).padStart(2, '0')].join('-'); };
const dayB = (hub, back = 0, o = {}) => ({ date: isoB(back), answers: 3, projects: [
  { project: 'project 0', finished: [1, 2, 3, 4, 5, 6].map((i) => ended9(i, { id: ended9(i).id, title: i === 1 ? EVIL : 'Done ' + i, recap: i % 2 ? { at: 1, text: 'Recap ' + i + ' ' + EVIL } : null })), live: [hub.uid(1), hub.uid(3)], files: 4, tokens: FIG(1234567), ...o },
  { project: 'project 1', finished: [], live: [hub.uid(2)], files: null, tokens: null }] });
const projB = (hub, o = {}) => ({ project: 'project 0', folder: 'D:\\work\\project 0', live: [hub.uid(1), hub.uid(3)], ended: Array.from({ length: 9 }, (_, i) => ended9(i + 1, { title: i ? 'Ended ' + i : EVIL })), recap: { at: Date.now() - HOUR, sessionId: hub.uid(1), text: 'The shop opens. ' + EVIL }, tokens: { week: FIG(98765) }, handoff: { at: new Date().setHours(12, 0, 0, 0) - 24 * HOUR }, ...o });
const procB = (hub, o = {}) => ({ at: Date.now(), cpu: 31.4, memory: { used: 30e9, total: 64e9 }, other: { cpu: 6.2, bytes: 9e9 }, families: Array.from({ length: 14 }, (_, i) => ({ sessionId: hub.uid(i + 1), title: i === 1 ? EVIL : 'Family ' + (i + 1), accountLabel: i === 2 ? null : 'Main account', cpu: i ? 14 - i : 0.4, bytes: (i + 1) * 4e8, processes: [{ pid: 4000 + i, name: 'claude.exe', what: 'Claude', cpu: 0.2, bytes: 3e8, startedAt: Date.now() - 5 * HOUR }, ...(i ? Array.from({ length: i === 3 ? 20 : 2 }, (_, k) => ({ pid: 5000 + i * 30 + k, name: 'node.exe', what: k ? '' : 'server' + i + '.mjs', cpu: 1, bytes: 1e8, startedAt: Date.now() - 2 * HOUR })) : [])] })), ...o });
const wasteB = (hub, o = {}) => ({ since: Date.now() - 50 * HOUR, long: Array.from({ length: 8 }, (_, i) => ({ sessionId: i ? ended9(i).id : hub.uid(1), title: i === 1 ? EVIL : i === 2 ? '' : 'Long ' + i, project: 'project ' + i, model: 'claude-opus-5-6', tokens: 400000 - i * 1000, replies: 90, at: Date.now() - i * HOUR })), wakes: [{ sessionId: hub.uid(2), title: 'Woken one', project: 'project 1', model: 'claude-fable-5-2', tokens: 2500000, replies: 1, at: Date.now() - HOUR }], models: [], ...o });
const get9 = (has, body, more = {}) => ({ m: 'GET', has, status: 200, body, ...more });
const initB = (...rules) => rules.map((r) => ';window.__net.rules.push(' + JSON.stringify(r) + ')').join('');
const headB = (n) => `[...document.querySelectorAll('#accounts .project > .grp-h .proj-go')].find(b=>b.textContent===${JSON.stringify(n)})`;
const SHOWB = (v) => `document.querySelector('main.ushell').getAttribute('data-show')===${JSON.stringify(v)}`;
def('G15', 'a project\'s name on the board opens its page: running, ended, recap, tokens, handoff, as text; a session opens; back by Escape to the same name', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), init: initB(get9('/api/project?', projB(hub), { hold: true })) }); await p.waitFor(headB('project 0') + '!==undefined'); const n0 = await p.eval(asked9('/api\\/project/')); await p.eval(`${headB('project 0')}.focus()`); await click(p, headB('project 0')); await p.waitFor(visible('#past [data-v=project].past-part')); await p.waitFor('window.__net.held.length===1'); const load = await p.eval(T9('#past [data-v=project].past-part')); await p.eval('void window.__net.free()'); await p.waitFor('document.querySelectorAll(".pj-s").length===4');
  const t = await p.eval(T9('#past')), r = await p.eval(`({h:document.querySelector('#past-h').textContent,seg:${visible('#past .past-seg')},sub:${visible('#subrow')},url:window.__net.log.filter(x=>/api.project/.test(x.url)).at(-1).url,rows:document.querySelectorAll('.pj .past-row').length,sum:document.querySelector('.pj .rp-sum').textContent})`);
  await click(p, byText(Q9('.pj'), '/^Show 3 more/')); const all = await p.eval('document.querySelectorAll(".pj .past-row").length');
  await click(p, '[...document.querySelectorAll(".pj .past-row")].at(-1)'); await p.waitFor(visible('.ended-note')); const read = await p.eval(`!${visible('#reply-form')}`); await p.key('Escape'); await sleep(400); const still = await p.eval(visible('#past')); await p.key('Escape'); await sleep(400); const back = await p.eval(`!${visible('#past')}&&document.activeElement===${headB('project 0')}`);
  return [n0 === 0 && /takes a few seconds/.test(load) && r.h === 'project 0' && !r.seg && !r.sub && /name=project%200$/.test(r.url) && r.rows === 8 && all === 11 && /^2 running · 9 sessions ended in the last 7 days · HANDOFF\.md written yesterday \d.*M$/.test(r.sum) && /The shop opens\. <img/.test(t) && /Input98\.8K/.test(t) && !/total/i.test(t) && read && still && back && !(await p.eval('window.__pwn')), { n0, load, r, all, read, still, back }];
});
def('G15@states', 'two folders of one name are offered; an unknown one and missing parts are said plainly; the palette and a project\'s card lead there; nothing is asked while hidden', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), init: initB({ m: 'GET', has: '/api/project?name=project%200', status: 409, body: { error: 'ambiguous_project', names: ['lobby (games)', EVIL] }, times: 1 }, get9('/api/project?name=lobby', projB(hub, { project: 'lobby (games)', folder: '', live: [], ended: [], recap: null, tokens: null, handoff: null }), { times: 1 }), { m: 'GET', has: '/api/project?name=project%201', status: 404, body: { error: 'unknown_project' }, times: 1 }) });
  await p.waitFor(headB('project 0') + '!==undefined'); await click(p, headB('project 0')); await p.waitFor(visible('.pj-names')); const names = await p.eval('[...document.querySelectorAll(".pj-names .btn")].map(b=>b.textContent)'); await click(p, Q9('.pj-names .btn')); await p.waitFor('document.querySelectorAll(".pj-s").length===4'); const t = await p.eval(T9('.pj')), h = await p.eval(T9('#past-h'));
  await p.key('Escape'); await sleep(400); await p.key('K', { modifiers: 10 }); await p.waitFor(visible('.pal-row input')); await p.eval(`{const n=document.querySelector('.pal-row input');n.value='project: project 1';n.dispatchEvent(new Event('input',{bubbles:true}))}`); await sleep(200); await p.key('Enter'); await p.waitFor(`/finds no session of this project/.test(${T9('#past [data-v=project].past-part')})`); const pal = await p.eval(T9('#past-h'));
  await p.key('Escape'); await sleep(400); await p.eval('window.__hide(true)'); const n1 = await p.eval(asked9('/api\\/project/')); await click(p, headB('project 1')); await sleep(500); const n2 = await p.eval(asked9('/api\\/project/'));
  return [names.length === 2 && names[1] === EVIL && h === 'lobby (games)' && /0 running · 0 sessions ended in the last 7 days · no HANDOFF\.md/.test(t) && /has written a recap yet/.test(t) && /Not known: the hub has not counted/.test(t) && /No session runs here right now/.test(t) && pal === 'project 1' && n1 === n2 && !(await p.eval('window.__pwn')), { names, h, t, pal, n1, n2 }];
});
def('G44', 'the day: what was finished per project, still running, files and tokens; the day before and back; gaps said; copied as text', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), init: initB(get9('/api/day?date=' + isoB(0), dayB(hub), { before: 700 }), get9('/api/day?date=' + isoB(1), dayB(hub, 1, { files: null }))) + ';window.__clip="";navigator.clipboard.writeText=async(t)=>{window.__clip=t}' });
  const n0 = await p.eval(asked9('/api\\/day/')); await past9(p, 'day'); const load = await p.eval(T9('#past [data-v=day].past-part')); await p.waitFor('document.querySelectorAll(".rp-p").length===2'); const t = await p.eval(T9('#past [data-v=day].past-part')), a = await p.eval(`({name:document.querySelector('.day-name').textContent,next:document.querySelector('.day-pick [aria-label="The day after"]').disabled,rows:document.querySelectorAll('.rp-p .past-row').length,chips:document.querySelectorAll('.rp-chips .goto').length,note:document.querySelector('[data-v=day] > .uhow').textContent})`);
  await click(p, byText(Q9('#past [data-v=day].past-part'), '/^Copy$/')); await sleep(200); const clip = await p.eval('window.__clip');
  await click(p, Q9('.day-pick [aria-label="The day before"]')); await p.waitFor('/^Yesterday/.test(document.querySelector(".day-name").textContent)&&/usual for a past day/.test(document.querySelector("[data-v=day] > .uhow").textContent)'); const y = await p.eval(T9('.rp-facts')); await click(p, byText(Q9('.day-pick'), '/^Today$/')); await sleep(300); const n = await p.eval(asked9('/api\\/day/'));
  await rule(p, get9('/api/project?', projB(hub))); await click(p, byText(Q9('.rp-p'), '/^project 0$/')); await p.waitFor('document.querySelectorAll(".pj-s").length===4'); const from = await p.eval(T9('#past-back')); await click(p, Q9('#past-back')); await sleep(300); const back = await p.eval(visible('#past [data-v=day].past-part'));
  return [n0 === 0 && /can take a few seconds/.test(load) && /6 sessions finished in 2 projects · you answered 3 times through this hub/.test(t) && /6 sessions finished · 2 still running · 4 files changed/.test(t) && /Nothing finished · 1 still running · changed files not known/.test(t) && a.name === 'Today' && a.next && a.rows === 4 && a.chips === 3 && /Tokens are left out/.test(a.note) && /^Day report, .*20\d\d-\d\d-\d\d\n/.test(clip) && clip.includes('- ' + EVIL + ', ended ') && /Tokens: input 1\.2M, output 2\.5M/.test(clip) && /Files changed: not known\nTokens: not counted/.test(clip) && !/\b(1[3-9]|2[0-3]):\d\d\b/.test(clip) && /changed files not known/.test(y) && n === 2 && from === 'Back to History' && back && !(await p.eval('window.__pwn')), { load, a, y, n, from, back, clip: clip.slice(0, 300) }];
});
def('G44@states', 'an empty day, a failure with a second try, 30 days back at most, no question while closed or hidden', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), init: initB({ m: 'GET', has: '/api/day?', status: 500, body: { error: 'internal' }, times: 1 }, get9('/api/day?', { date: isoB(0), projects: [], answers: 0 })) }); await past9(p, 'day'); await p.waitFor(byText(Q9('#past [data-v=day].past-part'), '/^Try again/') + '!==undefined'); await click(p, byText(Q9('#past [data-v=day].past-part'), '/^Try again/')); const none = await p.waitFor(`/Nothing happened on this PC/.test(${T9('#past [data-v=day].past-part')})`), off = await p.eval(`${byText(Q9('#past [data-v=day].past-part'), '/^Copy$/')}.disabled`);
  for (let i = 0; i < 32; i++) await click(p, Q9('.day-pick [aria-label="The day before"]')); await sleep(500); const last = await p.eval('window.__net.log.filter(x=>/api.day/.test(x.url)).at(-1).url'), end = await p.eval(`document.querySelector('.day-pick [aria-label="The day before"]').disabled`);
  await p.key('Escape'); await sleep(300); const n1 = await p.eval(asked9('/api\\/day/')); await sleep(3500); const n2 = await p.eval(asked9('/api\\/day/'));
  return [none && off && end && !/date=/.test(last) === false && n1 === n2, { none, off, end, last, n1, n2 }];
});
def('G38', 'PC: asked for only when it is opened; what each session started with number, age and memory; the rest as one figure; nothing there ends anything', async ({ open, hub }) => {
  const p = await open('/usage.html', { ...SET(), init: usageInit(PLANS()) + initB(get9('/api/processes', procB(hub), { before: 700 })) }); await sleep(600); const n0 = await p.eval(asked9('/api\\/processes/')); await click(p, SEG('pc')); await sleep(150); const load = await p.eval(T9('#pc-body')); await p.waitFor('document.querySelectorAll(".pc-row").length===8');
  const first = await p.eval('document.querySelector(".pc-row b").textContent'); await click(p, '[...document.querySelectorAll(".pc-row")].find(b=>/Family 4/.test(b.textContent))'); const list = await p.eval(`({n:document.querySelectorAll('.pc-in li').length,t:document.querySelector('.pc-in').textContent,exp:document.querySelectorAll('.pc-row[aria-expanded=true]').length})`);
  await click(p, SEG('bytes')); const mem = await p.eval('document.querySelector(".pc-row b").textContent'); await click(p, byText(Q9('.pc-list'), '/^Show 6 more/')); const all = await p.eval('document.querySelectorAll(".pc-row").length'), words = await p.eval(`[...document.querySelectorAll('#pc-body button')].map(b=>b.textContent).filter(t=>/stop|end|kill|close/i.test(t))`), t = await p.eval(T9('#pc-body'));
  await click(p, SEG('limits')); await sleep(300); await click(p, SEG('pc')); await sleep(400); const n = await p.eval(asked9('/api\\/processes/'));
  return [n0 === 0 && /first time takes about 5 seconds/.test(load) && first === EVIL && list.n === 12 && /And 9 smaller ones/.test(list.t) && /server3\.mjs/.test(list.t) && /process 5\d\d\d/.test(list.t) && /Right now, all cores/.test(t) && /Memory used by everything else: \d/.test(t) && /since \d|since yesterday/.test(list.t) && list.exp === 1 && mem === 'Family 14' && all === 14 && !words.length && /started over|started 2 programs/.test(t) && /started nothing else/.test(t) && /under 1%/.test(t) && n === 1 && !(await p.eval('window.__pwn')), { n0, load, first, list: { ...list, t: list.t.slice(0, 200) }, mem, all, words, n }];
});
def('G39', 'PC says in one sentence what slows it and what to close: one session, other programs, the memory, nothing; no answer, nothing running', async ({ open, hub }) => {
  const f = procB(hub).families, p = await open('/usage.html', { ...SET(), init: usageInit(PLANS()) + initB(get9('/api/processes', procB(hub), { times: 1 })) }); await click(p, SEG('pc')); await p.waitFor(`${T9('.pc-line')}!==''`); const out = [await p.eval(T9('.pc-line'))];
  const next = async (body, status = 200) => { await rule(p, { m: 'GET', has: '/api/processes', status, body, times: 1 }); await click(p, byText(Q9('.pc-bar'), '/^Refresh/')); await sleep(500); return p.eval(`${T9('.pc-line')}+'|'+${T9('.pc-say')}`); };
  out.push(await next(procB(hub, { cpu: 96, families: [{ ...f[1], title: 'Test run', cpu: 71 }, ...f.slice(2)] })), await next(procB(hub, { cpu: 93, other: { cpu: 60, bytes: 9e9 } })), await next(procB(hub, { memory: { used: 62e9, total: 64e9 } })), await next(procB(hub, { families: [] })), await next({ error: 'processes_unavailable' }, 503));
  return [/^Nothing slows this PC/.test(out[0]) && /most of it with "Test run"\. If its work can wait, stop it in the Claude app of Main account\./.test(out[1]) && /not with Claude sessions\. Task Manager/.test(out[2]) && /memory is nearly full/.test(out[3]) && /No live session has a program/.test(out[4]) && /could not be read right now/.test(out[5]) && /Try again/.test(out[5]), out];
});
def('G29', 'Waste: long sessions, woken ones, workers, each with what it means and what to do; since when; never a share; a row opens the session', async ({ open, hub }) => {
  const p = await open('/usage.html', { ...SET(), init: usageInit(PLANS()) + initB(get9('/api/waste?days=7', wasteB(hub), { before: 700 }), get9('/api/waste?days=1', wasteB(hub, { since: null, long: [], wakes: [], models: [] })), get9('/api/waste?days=30', wasteB(hub, { since: null }))) }); const n0 = await p.eval(asked9('/api\\/waste/')); await click(p, SEG('waste')); await sleep(150); const load = await p.eval(T9('#ws-body')); await p.waitFor('document.querySelectorAll(".ws-p").length===3'); const t = await p.eval(T9('#ws-body')), rows = await p.eval('document.querySelectorAll(".ws-row").length');
  await seg9(p, '#ws-body', '30'); const gap = await p.waitFor(`/Not complete yet/.test(${T9('#ws-body')})`); await seg9(p, '#ws-body', '1'); const none = await p.waitFor(`/Nothing counted for this time yet/.test(${T9('#ws-body')})`); await seg9(p, '#ws-body', '7'); await sleep(200);
  await p.eval('void addEventListener("hub-open-session",(e)=>{e.preventDefault();e.stopImmediatePropagation();window.__open=e.detail.id},true)'); await click(p, '[...document.querySelectorAll(".ws-row")].find(b=>/Woken one/.test(b.textContent))'); const id = await p.eval('window.__open');
  return [n0 === 0 && /Reading the token count/.test(load) && rows === 6 && /400K read for each reply · 90 replies/.test(t) && /woken once · 2\.5M read in again/.test(t) && /start a fresh session from HANDOFF\.md/.test(t) && /Ask for Sonnet/.test(t) && /None in this time/.test(t) && /Woken sessions and workers are only counted from .*[AP]M\. /.test(t) && !/some are missing|stored/.test(t) && /not a share of your plan limit/.test(t) && !/\d%/.test(t) && gap && none && id === hub.uid(2) && !(await p.eval('window.__pwn')), { n0, load, rows, gap, none, id, t: t.slice(0, 400) }];
});
for (const [name, title, parts] of [['G15', 'a project\'s page', ['project']], ['G44', 'the day report', ['day']], ['G29', 'Waste', ['waste']], ['G39', 'PC', ['pc']]]) def(name + '@fit', title + ' at 375 to 1920, 100 and 140 %: nothing sticks out, no part is cut, the text is readable; the pictures', async ({ open, hub }) => {
  const out = []; for (const [w, theme, textSize] of [...SIZES9, [375, 'dark', 140]]) {
    const v = parts[0], use = v === 'waste' || v === 'pc', p = await open(use ? '/usage.html' : '/', { ...SET({ textSize }), width: w, height: 800, theme, init: usageInit(PLANS()) + initB(get9('/api/project?', projB(hub)), get9('/api/day?', dayB(hub)), get9('/api/processes', procB(hub, { cpu: 91 })), get9('/api/waste?', wasteB(hub))) });
    if (use) await click(p, SEG(v)); else if (v === 'day') await past9(p, 'day'); else { await p.waitFor(headB('project 0') + '!==undefined'); await click(p, headB('project 0')); }
    await p.waitFor({ project: 'document.querySelectorAll(".pj-s").length===4', day: 'document.querySelectorAll(".rp-p").length===2', waste: 'document.querySelectorAll(".ws-p").length===3', pc: 'document.querySelectorAll(".pc-row").length>0' }[v]); if (v === 'pc') await click(p, Q9('.pc-row')); await sleep(400);
    const scope = { project: '#past', day: '#past', waste: '#ws-body', pc: '#pc-body' }[v], r = await p.eval(OUT9(scope)), seg = await p.eval(`(()=>{const g=document.querySelector(${JSON.stringify(use ? '#use-switch .seg' : '#past .past-seg')});if(!g.getClientRects().length)return true;const a=g.getBoundingClientRect();return a.right<=innerWidth&&a.left>=0&&[...g.querySelectorAll('.seg-b')].every(b=>{const x=b.getBoundingClientRect();return x.right<=a.right+1&&x.left>=a.left-1&&b.scrollWidth<=b.clientWidth+1})})()`);
    const low = await p.eval(`(${CONTRAST})(${JSON.stringify({ project: ['.pj .muted', '.rp-four dt', '.pj .uhow'], day: ['.rp-facts', '.rp-four dt', '.day-name'], waste: ['.ws-what', '.ws-row .muted', '.ws-n'], pc: ['.pc-line', '.pc-row .muted', '.pc-v'] }[v])})`);
    if (SHOTS) await p.shot(`${SHOTS}/${{ project: 'G15', day: 'G44', waste: 'G29', pc: 'G39' }[v]}-${w}-${textSize}-${theme}.png`); out.push({ w, textSize, theme, seg, ...r, low: Object.entries(low).filter(([, x]) => x < 4.5) });
  }
  const bad = out.filter((x) => x.bad.length || x.page > 0 || !x.seg || x.low.length); return [!bad.length && out.length >= 7, bad.length ? bad : out.length];
});
def('G29@tiles', 'with two more places in the Usage tab the five tiles stay: same size, one row, in view, and nothing moves between the views', async ({ open, hub }) => {
  const out = []; for (const [w, h] of [[1280, 800], [1920, 1000]]) { const p = await open('/usage.html', { width: w, height: h, init: usageInit(PLANS()) + initB(get9('/api/processes', procB(hub)), get9('/api/waste?', wasteB(hub))) }), look = `(()=>{const r=[...document.querySelectorAll(".utile")].map(n=>n.getBoundingClientRect()),t=document.querySelector('#use-switch').getBoundingClientRect();return JSON.stringify({n:r.length,tops:new Set(r.map(x=>x.top)).size,sizes:new Set(r.map(x=>x.width.toFixed(1)+"x"+x.height)).size,low:r.every(x=>x.bottom<=innerHeight),at:[t.left,t.top,t.width]})}`; await p.waitFor('document.querySelectorAll(".utile").length===5'); await sleep(300); const a = await p.eval(look + ')()'), page = await p.eval(over); const at = []; for (const v of ['waste', 'pc', 'limits']) { await click(p, SEG(v)); await sleep(400); at.push(await p.eval(`(()=>{const t=document.querySelector('#use-switch').getBoundingClientRect();return [t.left,t.top,t.width].join()})()`)); } const b = await p.eval(look + ')()'); out.push({ w, a: JSON.parse(a), same: a === b, page, at }); }
  return [out.every((x) => x.a.n === 5 && x.a.tops === 1 && x.a.sizes === 1 && x.a.low && x.same && !x.page[0] && !x.page[1] && new Set(x.at).size === 1), out];
});
const VOICES = (l) => `;{const L=${JSON.stringify(l)},ears=[];window.__said=[];window.__cancel=0;const S={getVoices:()=>L,speak(u){window.__said.push([u.text,u.voice&&u.voice.name]);window.__u=u},cancel(){window.__cancel++;window.__u=null},addEventListener:(t,f)=>ears.push(f),removeEventListener(){}};Object.defineProperty(window,'speechSynthesis',{configurable:true,value:S});window.SpeechSynthesisUtterance=class{constructor(t){this.text=t}};window.__voices=(l)=>{L.splice(0,9,...l);ears.forEach(f=>f())};window.__end=()=>window.__u&&window.__u.onend()}`;
const LOCAL = { name: 'Microsoft Zira - English (United States)', lang: 'en-US', localService: true, default: false }, ONLINE = { name: 'Online Natural', lang: 'en-US', localService: false, default: true };
const talkB = (hub) => { hub.state.history = [{ role: 'user', text: 'Please fix it', at: Date.now() - 60000 }, { role: 'assistant', text: 'First line of it.\n\n```js\nsecretCode()\n```\n\nSee https://example.com/a/b?c=1 for **more**.', at: Date.now() - 50000 }, { role: 'assistant', text: 'A second answer.', at: Date.now() - 40000 }]; };
def('G49', 'Listen reads a message with a voice of this device only, code left out, one at a time; it stops by its button, with another session, the panel, another tab', async ({ open, hub }) => {
  talkB(hub); const p = await open('/', { ...SET(), init: VOICES([ONLINE, LOCAL]) }); await openRow(p, 1); await sleep(300); const quiet = await p.eval('window.__said.length'), b = (i) => `[...document.querySelectorAll('#msgs .aloud')][${i}]`; const n = await p.eval('document.querySelectorAll("#msgs .aloud").length');
  await click(p, b(1)); const lab = await p.eval(`${b(1)}.textContent`); if (SHOTS) await p.shot(SHOTS + '/G49-1280-100-dark.png'); for (let i = 0; i < 6; i++) await p.eval('window.__end()'); const said = await p.eval('window.__said'), done = await p.eval(`${b(1)}.textContent`);
  await click(p, b(1)); await click(p, b(2)); const one = await p.eval(`[...document.querySelectorAll('#msgs .aloud')].map(x=>x.textContent).join()`); await sleep(3500); const poll = await p.eval(`${b(2)}.textContent`); await click(p, b(2)); const off = await p.eval(`${b(2)}.textContent+(window.__u===null)`);
  const stops = []; for (const how of [() => openRow(p, 2), () => p.key('Escape'), () => click(p, '[...document.querySelectorAll("#tabs a")].find(a=>/Usage/.test(a.textContent))')]) { if (await p.eval(`!${visible('#panel')}`)) await openRow(p, 1); await sleep(300); await click(p, b(1)); await how(); await sleep(500); stops.push(await p.eval('window.__u===null')); }
  return [quiet === 0 && n === 3 && lab === 'Stop reading' && said.map((x) => x[0]).join('|') === 'First line of it.|Code left out.|See a link to example.com for more.' && said.every((x) => x[1] === LOCAL.name) && done === 'Listen' && one === 'Listen,Listen,Stop reading' && poll === 'Stop reading' && off === 'Listentrue' && stops.every(Boolean), { quiet, n, lab, said, done, one, poll, off, stops }];
});
def('G49@none', 'only online voices, or none: no button, no row in Settings, nothing is sent; a voice that arrives late brings the button', async ({ open, hub }) => {
  talkB(hub); const p = await open('/', { ...SET(), init: VOICES([ONLINE, { ...LOCAL, localService: 'yes' }]) }); await openRow(p, 1); await sleep(300); const none = await p.eval(visible('#msgs .aloud')); await click(p, Q9('#gear')); await sleep(500); const row49 = await p.eval(`/read aloud/i.test(document.querySelector('.setview').innerText)`); await p.key('Escape'); await sleep(500);
  await p.eval(`window.__voices([${JSON.stringify(LOCAL)}])`); const late = await p.eval(visible('#msgs .aloud')); await click(p, Q9('#msgs .aloud')); await p.eval('window.__voices([])'); await p.eval('window.__end()'); const gone = await p.eval(`!${visible('#msgs .aloud')}`), said = await p.eval('window.__said.length');
  return [!none && !row49 && late && gone && said === 1, { none, row49, late, gone, said }];
});
def('G49@lock', 'locked: the voice stops at once, and nothing of the reports is left on the page or asked for', async ({ open, hub }) => {
  talkB(hub); hub.state.history[1].text = 'Secret reading of it. ' + 'And more of it. '.repeat(40); const sec = (o) => JSON.parse(JSON.stringify(o).replace(/Family|Long|Done|The shop opens/g, 'Secret'));
  const p = await open('/', { ...SET(), init: VOICES([LOCAL]) + usageInit(PLANS()) + initB(get9('/api/project?', sec(projB(hub))), get9('/api/day?', sec(dayB(hub))), get9('/api/processes', sec(procB(hub))), get9('/api/waste?', sec(wasteB(hub)))) }); await past9(p, 'day'); await p.waitFor(`/Secret/.test(${T9('.rp-list')})`); await click(p, byText(Q9('.rp-p'), '/^project 0$/')); await p.waitFor('document.querySelectorAll(".pj-s").length===4');
  await click(p, '[...document.querySelectorAll("#tabs a")].find(a=>/Usage/.test(a.textContent))'); await p.waitFor(SEG('pc') + '!==null'); await sleep(500); await click(p, SEG('pc')); await p.waitFor('document.querySelectorAll(".pc-row").length>0'); await click(p, SEG('waste')); await p.waitFor('document.querySelectorAll(".ws-p").length===3'); await click(p, '[...document.querySelectorAll("#tabs a")].find(a=>/Board/.test(a.textContent))'); await sleep(700); await p.eval(`window.dispatchEvent(new CustomEvent('hub-open-session',{detail:{id:${JSON.stringify(hub.uid(1))}},cancelable:true}))`); await p.waitFor(msgsIn); await sleep(300); await click(p, '[...document.querySelectorAll("#msgs .aloud")][1]'); const on = await p.eval('!!window.__u'), n1 = await p.eval('window.__said.length');
  await p.eval(`import('/js/api.js').then(m=>m.request('POST','/api/screen/lock')).catch(()=>0)`); const locked = await p.waitFor(LOCKED, 12000); await sleep(300); const cut = await p.eval('window.__u===null'), left = await p.eval(LEAKS(hub)), mine = await p.eval(`/Secret/.test([document.documentElement.outerHTML,JSON.stringify(localStorage),JSON.stringify(sessionStorage)].join(' '))`); await p.eval('window.__net.log.length=0'); await sleep(2500); const n = await p.eval(asked9('/api\\/(project|day|processes|waste)/')), n2 = await p.eval('window.__said.length');
  return [on && locked && cut && n1 === n2 && !left.length && !mine && n === 0, { on, locked, cut, n1, n2, left, mine, n }];
});
def('G44@view', 'a view-only device sees every report and can send from none', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), device: 'view', init: usageInit(PLANS()) + initB(get9('/api/project?', projB(hub)), get9('/api/day?', dayB(hub)), get9('/api/processes', procB(hub)), get9('/api/waste?', wasteB(hub))) }); await past9(p, 'day'); await p.waitFor('document.querySelectorAll(".rp-p").length===2'); await click(p, byText(Q9('.rp-p'), '/^project 0$/')); await p.waitFor('document.querySelectorAll(".pj-s").length===4'); await click(p, Q9('.pj .past-row')); await p.waitFor(msgsIn); const send = await p.eval(`${visible('#reply-form')}&&!document.querySelector('#reply-text').disabled`);
  await p.goto('/usage.html'); await click(p, SEG('pc')); await p.waitFor('document.querySelectorAll(".pc-row").length>0'); await click(p, SEG('waste')); await p.waitFor('document.querySelectorAll(".ws-p").length===3'); const posts = await p.eval('window.__net.log.filter(x=>x.m==="POST"&&!/screen|auth/.test(x.url)).length');
  return [!send && posts === 0, { send, posts }];
});
// ---------- History and the reader: looks
const HITS = `[...document.querySelectorAll('#toasts .toast')].map(n=>n.getBoundingClientRect()).flatMap(r=>[[.05,.5],[.5,.5],[.95,.5]].map(([x,y])=>document.elementFromPoint(r.left+r.width*x,r.top+r.height*y))).filter(n=>n&&n.closest('#toasts')).map(n=>n.className)`;
const NOTE = (t) => `import('/js/util.js').then(m=>{m.toast(${JSON.stringify(t)},'warn')})`;
def('LK9A@4', 'a notice takes no press: the board, the History parts, Usage and its places, 375 to 1920', async ({ open, hub }) => {
  hub.state.ended = [ended9(1), ended9(2), ended9(30)]; const bad = [], text = 'This window is too narrow for two sessions side by side.'; let n = 0;
  for (const [w, theme, textSize] of [[375, 'light', 100], [375, 'dark', 140], [768, 'dark', 100], [1280, 'light', 140], [1920, 'dark', 100]]) {
    const see = async (p, name) => { await p.eval(NOTE(text)); await sleep(120); const h = await p.eval(HITS), b = await p.eval(`(()=>{const r=document.querySelector('#toasts .toast').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth})()`); n++; if (h.length || !b) bad.push({ w, textSize, name, h: h.slice(0, 4), b }); if (SHOTS) await p.shot(`${SHOTS}/look9a-4-${name}-${w}-${textSize}-${theme}.png`); await p.eval('document.querySelector("#toasts").replaceChildren()'); };
    const p = await open('/', { ...SET({ textSize }), width: w, height: 800, theme, init: initB(get9('/api/day?', dayB(hub))) }); await p.waitFor(visible('.session')); if (w === 375 && textSize === 140) await p.waitFor('window.__toasts&&!document.querySelector("#toasts .toast")', 9000); /* the page's own notice and this one at once have no room there: 135 px, and no gap is that high */ await see(p, 'board'); for (const v of ['ended', 'search', 'prompts', 'day']) { if (v === 'ended') await past9(p); else await seg9(p, '#past .past-seg', v); await sleep(400); await see(p, v); }
    const u = await open('/usage.html', { ...SET({ textSize }), width: w, height: 800, theme, init: usageInit(PLANS()) + initB(get9('/api/processes', procB(hub)), get9('/api/waste?', wasteB(hub))) }); await u.waitFor('document.querySelectorAll(".utile").length===5'); await see(u, 'usage'); for (const v of ['waste', 'pc']) { await click(u, SEG(v)); await sleep(500); await see(u, v); }
  }
  return [!bad.length && n === 40, bad.length ? bad : n];
});
def('LK9A@1', 'the reader: all four views fit the panel at 100 %, the chosen one is always in sight, and only it can hold the focus', async ({ open, hub }) => {
  hub.state.docs = { 'HANDOFF.md': '# Hi\n\n```sh\nnpm test\n```', 'CLAUDE.md': 'x' }; const bad = [], kids = hub.state.list; hub.state.list = kids.map((x, i) => (i === 1 ? { ...x, parentId: hub.uid(1) } : x));
  for (const [w, theme, textSize] of [[375, 'dark', 100], [375, 'light', 140], [768, 'dark', 100], [1280, 'dark', 100], [1280, 'light', 140], [1920, 'light', 100]]) { const p = await open('/', { ...SET({ textSize }), width: w, height: 800, theme }); await read9(p, 1); for (const v of ['story', 'family', 'HANDOFF.md', 'CLAUDE.md']) { await seg9(p, '.reader', v); await sleep(350); const r = await p.eval(`(()=>{const g=document.querySelector('.rd-seg'),a=g.getBoundingClientRect(),b=g.querySelector('[aria-pressed=true]'),x=b.getBoundingClientRect(),d=document.querySelector('#panel').getBoundingClientRect(),c=document.querySelector('.rd-body .copy');return {on:b.dataset.v,v:x.left>=a.left-1&&x.right<=a.right+1&&x.right<=d.right,fit:g.scrollWidth<=g.clientWidth+1,focus:!g.contains(document.activeElement)||document.activeElement===b,round:!c||parseFloat(getComputedStyle(c).borderRadius)>=10}})()`); if (r.on !== v || !r.v || !r.focus || !r.round || (textSize === 100 && !r.fit)) bad.push({ w, textSize, v, ...r }); if (SHOTS && v !== 'family') await p.shot(`${SHOTS}/look9a-1-${v}-${w}-${textSize}-${theme}.png`); } }
  return [!bad.length, bad];
});
def('LK9A@5', 'large text on a phone: the search has room for its words, the operator\'s state is whole; the away line keeps its time and a labelled Show, and leaves out whole parts, never half a word', async ({ open, hub }) => {
  const init = away9(hub), out = []; for (const [w, theme, textSize] of [[375, 'light', 140], [375, 'dark', 100], [768, 'light', 100], [1280, 'light', 140], [1280, 'dark', 100]]) { const p = await open('/', { ...SET({ textSize }), width: w, height: 800, theme, init }); await p.waitFor(visible('#since')); await sleep(300);
    const r = await p.eval(`(()=>{const q=(s)=>document.querySelector(s),b=(s)=>q(s).getBoundingClientRect(),o=q('#operator-status'),h=q('#since-go b');return {search:Math.round(b('#search').width),op:[...o.children].filter(n=>{const x=n.getBoundingClientRect(),y=o.getBoundingClientRect();return x.width&&x.top<y.bottom-2&&(x.right>y.right+1||x.bottom>y.bottom+1)}).length===0,time:/^Since .*\\d{1,2}:\\d\\d.[AP]M: $/.test(q('.since-w').textContent)&&(innerWidth>640?q('.since-w').getClientRects().length>0:q('#since-go').title.startsWith(q('.since-w').textContent)),parts:[...h.children].filter(n=>n.getBoundingClientRect().top<h.getBoundingClientRect().bottom-2).length,half:[...h.children].filter(n=>{const x=n.getBoundingClientRect(),y=h.getBoundingClientRect();return x.width&&x.top<y.bottom-2&&(x.right>y.right+1)}).length,cutw:q('.since-w').scrollWidth-q('.since-w').clientWidth,kbd:!!q('.search-box kbd').getClientRects().length,health:Math.round(b('#health').width),said:!!q('.since-m').getClientRects().length,show:q('.since-m').textContent}})()`); await click(p, Q9('#since-go')); await sleep(500); const o = await p.eval(`(()=>{const q9=(s)=>document.querySelector(s),l=[...document.querySelectorAll('#since-box > section')].map(n=>n.getBoundingClientRect()),rows={};for(const x of l)rows[Math.round(x.top)]=(rows[Math.round(x.top)]||0)+1;const c=Object.values(rows);return {n:l.length,at:!!q9('.since-at').getClientRects().length&&/^Since .*[AP]M$/.test(q9('.since-at').textContent),rows:c,even:new Set(c).size===1,hide:document.querySelector('.since-m').textContent,gone:document.querySelectorAll('.since-one.gone').length}})()`); if (SHOTS) await p.shot(`${SHOTS}/look9a-5-6-7-11-14-${w}-${textSize}-${theme}.png`); out.push({ w, textSize, ...r, ...o }); }
  const bad = out.filter((x) => x.search < (x.w === 375 && x.textSize === 140 ? 200 : 95) || !x.op || !x.time || x.at !== (x.w === 375) || x.parts !== 4 || x.half || x.cutw > 1 || (x.w === 375 && x.kbd) || (x.textSize === 100 && !x.said) || x.show !== 'Show' || x.hide !== 'Hide' || !x.even || !x.gone); return [!bad.length, bad.length ? bad : out];
});
def('LK9A@9', 'a long family message ends at a whole line with its mark; a prompt is told in plain words, its command in a box', async ({ open, hub }) => {
  hub.state.list = hub.state.list.map((x, i) => (i === 1 ? { ...x, parentId: hub.uid(1) } : x)); const long = Array.from({ length: 14 }, (_, i) => (i % 5 === 1 ? '## Part ' + i : 'Line ' + i + ' of a long message with some words in it. ' + 'And more. '.repeat(i % 4))).join('\n\n');
  const p = await open('/', { ...SET(), init: initB(get9('/api/family/', { members: [{ id: hub.uid(1), title: 'a' }, { id: hub.uid(2), title: 'b' }], messages: [{ from: hub.uid(1), to: hub.uid(2), at: Date.now(), text: long }] }), get9('/api/prompts/history', { since: Date.now() - HOUR, items: [{ id: 'a', at: Date.now(), decidedAt: Date.now(), sessionId: hub.uid(1), title: 'One', kind: 'permission', tool: 'Bash', text: 'command: npm test\npath: stays in it\ndescription: Run the tests', answer: 'Denied: use the old one' }, { id: 'b', at: Date.now(), decidedAt: Date.now(), sessionId: hub.uid(2), title: 'Two', kind: 'question', tool: 'AskUserQuestion', text: 'Which map?', answer: 'The big one' }, { id: 'c', at: Date.now(), decidedAt: null, sessionId: hub.uid(2), title: 'Three', kind: 'permission', tool: 'mcp__studio__run_code', text: 'command: x', answer: 'Allowed' }] })) }); await read9(p, 1, 'family'); await p.waitFor(visible('.rd-body .rd-cut'));
  const cut = await p.eval(`(()=>{const n=document.querySelector('.rd-body .rd-cut'),b=n.getBoundingClientRect(),w=document.createTreeWalker(n,4),half=[];for(let t;t=w.nextNode();){const r=document.createRange();r.selectNodeContents(t);for(const q of r.getClientRects())if(q.top<b.bottom-2&&q.bottom>b.bottom+3)half.push(t.data.slice(0,20))}return {half,clamp:getComputedStyle(n).webkitLineClamp,h:Math.round(b.height),more:n.scrollHeight>n.clientHeight}})()`); if (SHOTS) await p.shot(SHOTS + '/look9a-9-1280-100-dark.png'); await p.key('Escape'); await p.key('Escape'); await sleep(400); await past9(p, 'prompts'); await p.waitFor('document.querySelectorAll(".past-prompt").length===3'); const t = await p.eval('[...document.querySelectorAll(".past-prompt")].map(n=>n.textContent)'), code = await p.eval(T9('.pw-code')); if (SHOTS) await p.shot(SHOTS + '/look9a-10-1280-100-dark.png');
  return [!cut.half.length && cut.clamp === '6' && cut.more && cut.h < 220 && /Wanted to run a command/.test(t[0]) && code === 'npm test\npath: stays in it' && /You said no: use the old one/.test(t[0]) && !/command:|description:|Bash|Denied/.test(t[0]) && /Asked you/.test(t[1]) && /You answered: The big one/.test(t[1]) && /Wanted to use run code \(studio\)/.test(t[2]) && /You said yes/.test(t[2]), { cut, t, code }];
});

// ---------- reports and History together
for (const [w, ts, most] of [[375, 100, 400], [375, 140, 660], [768, 100, 0], [768, 140, 0]]) def('LK9B@2-' + w + '/' + ts, 'the hub\'s own line and "while you were away" each have a row of their own under the title: whole on a phone, nothing under them moves, the first session stays high', async ({ open, hub }) => {
  const top = 'Math.round(document.querySelector(".session").getBoundingClientRect().top)', out = {}, init = away9(hub);
  for (const [k, i] of [['none', ''], ['both', init]]) { const p = await open('/', { ...SET({ textSize: ts }), width: w, height: 800, init: i }); await p.waitFor(visible('.session')); if (i) { await p.waitFor(visible('#since')); await asHealth(p, HBAD(), NOW_ON()); } await sleep(300); out[k] = await p.eval(top); if (!i) continue;
    out.r = await p.eval(`(()=>{const q=(s)=>document.querySelector(s),B=(n)=>n.getBoundingClientRect(),h=B(q('#health')),s=B(q('#since')),b=q('#since-go b'),g=q('.account').getBoundingClientRect();return {own:h.bottom<=s.top+1&&s.bottom<=g.top,health:q('#health-text').scrollWidth-q('#health-text').clientWidth,parts:[...b.children].filter(n=>B(n).top<B(b).bottom-2&&B(n).right<=B(b).right+1).length+'/'+b.children.length,in:h.right<=innerWidth&&s.right<=innerWidth,x:B(q('#since-x')).right<=innerWidth,says:q('#health').innerText.replace(/\\s+/g,' ')+' | '+q('#since').innerText.replace(/\\s+/g,' ')}})()`);
    if (SHOTS) await p.shot(`${SHOTS}/look9b-2-both-${w}-${ts}-dark.png`); }
  return [out.none === out.both && (!most || out.both <= most) && out.r.own && out.r.health <= 0 && out.r.parts === '4/4' && out.r.in && out.r.x, out];
});
def('LK9B@4', 'one limit is told once and in one wording: "… used", in the line under the title, its list, the tile\'s note and no toast', async ({ open }) => {
  const p = await open('/usage.html', { ...SET(), init: usageInit(plans([[], [], [40, 2, 100, 30], [], []])) }); await p.waitFor('/used/.test(document.querySelector("#uhealth").textContent)', 5000); const line = await p.eval('document.querySelector("#uhealth .h-text").textContent'); await click(p, Q9('#uhealth')); await sleep(300); const list = await p.eval('[...document.querySelectorAll("dialog[open] .health-l b")].map(n=>n.textContent)'), all = await p.eval('document.body.innerText'), toasts = await p.eval('window.__toasts');
  return [/^Account 3: weekly limit 100% used$/.test(line) && list.join() === line && !/is at \d+%/.test(all) && !toasts, { line, list, toasts }];
});
def('LK9B@6', 'a limit without enough readings says so in one plain line, and every tile keeps its size', async ({ open }) => {
  const p = await open('/usage.html', { ...SET(), init: usageInit(PLANS()) }); await p.waitFor('document.querySelectorAll(".utile").length===5'); const r = await p.eval(`({none:[...new Set([...document.querySelectorAll('.mest[data-kind=none]')].filter(n=>n.textContent).map(n=>n.textContent+'|'+n.nextSibling.textContent))],h:new Set([...document.querySelectorAll('.utile')].map(n=>Math.round(n.getBoundingClientRect().height))).size})`);
  return [r.none.length > 0 && r.none.every((t) => t === 'no estimate yet|') && r.h === 1, r];
});
def('LK9B@8', 'a phone with large text: the search has a row of its own and shows its words, History and New share the next one', async ({ open }) => {
  const p = await open('/', { ...SET({ textSize: 140 }), width: 375, height: 800 }); const r = await p.eval(`(()=>{const T=(q)=>document.querySelector(q).getBoundingClientRect(),s=document.querySelector('#search'),c=document.createElement('canvas').getContext('2d');c.font=getComputedStyle(s).font;const z=T('.titlerow').width;return {search:Math.round(T('.search-box').width/z*100),words:Math.round(s.clientWidth-c.measureText(s.placeholder).width),tops:['#past-btn','#new-btn'].map(q=>Math.round(T(q).top)),under:T('#new-btn').top>=T('.search-box').bottom,fill:Math.round(T('#new-btn').right-T('.titlerow').right),state:Math.abs(T('#operator-status').top-T('#away').top)<2}})()`);
  return [r.search >= 99 && r.words >= 0 && new Set(r.tops).size === 1 && r.under && Math.abs(r.fill) <= 1 && r.state, r];
});
def('LK9B@9', 'the button of what is being read says "Stop reading", in the reading\'s own quiet look, not as a filled button; readable in both themes', async ({ open, hub }) => {
  talkB(hub); const out = []; for (const theme of ['dark', 'light']) { const p = await open('/', { ...SET(), theme, init: VOICES([LOCAL]) }); await openRow(p, 1); await sleep(300); const b = '[...document.querySelectorAll("#msgs .aloud")][1]'; await click(p, b); out.push(await p.eval(`({t:${b}.textContent,label:${b}.getAttribute('aria-label'),bg:getComputedStyle(${b}).backgroundColor,seen:getComputedStyle(${b}).opacity})`)); out.at(-1).low = Object.values(await p.eval(`(${CONTRAST})(['#msgs .aloud.on'])`))[0]; if (SHOTS) await p.shot(`${SHOTS}/look9b-9-1280-100-${theme}.png`); }
  return [out.every((x) => x.t === 'Stop reading' && /^Stop reading/.test(x.label) && !/^rgb\(/.test(x.bg) && x.seen === '1' && x.low >= 4.5), out];
});
def('LK9B@10', 'more quick replies than fit: what goes on beyond the edge has faded out before the arrow; at the end the last one is whole', async ({ open }) => {
  const out = []; for (const [w, ts] of [[1280, 100], [1280, 140], [375, 100]]) { const p = await open('/', { ...SET({ textSize: ts }), width: w, height: 800 }); await openRow(p, 1); await sleep(300); const at = `(()=>{const q=document.querySelector('#quick'),r=q.getBoundingClientRect(),s=getComputedStyle(q);return {more:q.classList.contains('ovf-r'),fr:s.getPropertyValue('--fr').trim(),fe:s.getPropertyValue('--fe').trim(),mask:/26px/.test(s.maskImage),last:Math.round(r.right-q.lastElementChild.getBoundingClientRect().right)}})()`, a = await p.eval(at); if (SHOTS) await p.shot(`${SHOTS}/look9b-10-${w}-${ts}-dark.png`); await p.eval('void(document.querySelector("#quick").scrollLeft=9999)'); await sleep(200); out.push({ w, ts, a, b: await p.eval(at) }); }
  return [out.some((x) => x.a.more) && out.every((x) => (!x.a.more || (x.a.fr === '76px' && x.a.mask)) && !x.b.more && x.b.last >= 0), out];
});
def('LK9B@11', 'opened with the mouse, a project\'s page and History ring no button; opened by the keyboard, "Back" has the ring', async ({ open, hub }) => {
  const out = {}, ring = `(()=>{const a=document.activeElement,s=getComputedStyle(a);return a.id+' '+(s.outlineStyle!=='none'&&parseFloat(s.outlineWidth)>0)})()`; const at = (p, e) => p.eval(`(()=>{const n=${e};n.scrollIntoView({block:'center'});const r=n.getBoundingClientRect();return [r.left+Math.min(20,r.width/2),r.top+r.height/2]})()`), hit = async (p, e) => { const [x, y] = await at(p, e); await mouse(p, 'mousePressed', x, y); await mouse(p, 'mouseReleased', x, y); };
  const p = await open('/', { ...SET(), height: 900, init: initB(get9('/api/project?', projB(hub))) }); await hit(p, Q9('.proj-go')); await p.waitFor(visible('.pj')); await sleep(300); out.mouse = await p.eval(ring); if (SHOTS) await p.shot(SHOTS + '/look9b-11-1280-100-dark.png'); await p.key('Escape'); await sleep(400);
  await p.key('Tab'); await p.eval(`${Q9('.proj-go')}.focus()`); await p.key('Enter'); await p.waitFor(visible('.pj')); await sleep(300); out.keys = await p.eval(ring);
  return [out.mouse === 'past-back false' && out.keys === 'past-back true', out];
});
def('BOTH@read', 'the reader beside a second panel: Escape closes the topmost thing only, wherever the keyboard is; the reader never shows one session over the other', async ({ open, hub }) => {
  const list = hub.state.list; hub.state.story = { state: 'done', percent: 100, startedAt: Date.now() - HOUR, startedBy: null, events: [{ at: Date.now() - HOUR, kind: 'task', text: 'Build it' }], more: 0, files: 1, agents: 0 };
  const p = await open('/', { ...SET(), width: 1920, height: 1000 }), st = () => p.eval(`(()=>{const v=(q)=>{const n=document.querySelector(q);return !!n&&n.getClientRects().length>0},s=(q)=>v(q)?+(/Session (\\d+)/.exec(document.querySelector(q).textContent)||[0,-1])[1]:0;return [s('#panel-title'),s('#side-title'),v('.reader')?1:0].join()})()`), log = {};
  const read = async () => { await click(p, Q9('#read-btn')); await p.waitFor(visible('.reader')); await p.waitFor('/Build it/.test(document.querySelector(".rd-body").textContent)'); };
  await openRow(p, 1); await beside(p, 3); await read(); log.open = await st(); log.grip = await p.eval('[...document.querySelectorAll("#panel .pgrip")].every(n=>!n.inert)');
  await p.eval(`${row(7)}.focus()`); await p.key('Escape'); await sleep(300); log.row = await st(); await read(); await p.eval('document.querySelector("#side-text").focus()'); await p.key('Escape'); await sleep(300); log.side = await st(); await p.key('Escape'); await sleep(300); log.then = await st(); await p.key('Escape'); await sleep(300); log.last = await st();
  await openRow(p, 1); await beside(p, 3); await read(); const n = await p.eval('window.__net.log.filter(x=>/story/.test(x.url)).length'); await click(p, 'document.querySelector("#side-swap")'); await sleep(400); log.swap = await st(); log.shut = await p.eval('document.querySelector(".rd-body").childElementCount'); log.free = await p.eval('[...document.querySelector("#panel").children].every(n=>!n.inert)'); await read(); log.again = await p.eval(`window.__net.log.filter(x=>/story/.test(x.url)).slice(${n}).every(x=>x.url.includes(${JSON.stringify(hub.uid(3))}))`);
  await p.eval('document.querySelector("#search").focus()'); await p.key('Escape'); await sleep(200); log.search = await st(); hub.state.list = list;
  const want = { open: '1,3,1', grip: true, row: '1,3,0', side: '1,0,1', then: '1,0,0', last: '0,0,0', swap: '3,1,0', shut: 0, free: true, again: true }; const s = log.search; delete log.search; return [JSON.stringify(log) === JSON.stringify(want) && s === '3,1,1', { ...log, search: s }];
});
def('BOTH@ended', 'a session that has ended changes places with the second one: each keeps its own name, the ended one takes no reply on either side', async ({ open, hub }) => {
  hub.state.ended = [ended9(1)]; const p = await open('/', { ...SET(), width: 1920, height: 1000 }), st = () => p.eval(`['#panel-title','#side-title'].map(q=>document.querySelector(q).textContent)`); await past9(p); await p.waitFor('document.querySelectorAll("#past .past-row").length>0'); await click(p, Q9('#past .past-row')); await p.waitFor(msgsIn); await p.eval(`import('/js/side.js').then(m=>m.openBeside(${JSON.stringify(hub.uid(3))}))`); await p.waitFor(visible('#side')); await sleep(300); const a = await st();
  await click(p, 'document.querySelector("#side-swap")'); await sleep(500); const b = await st(), note = await p.eval('document.querySelectorAll("#panel .ended-note").length'), side = await p.eval('[document.querySelector("#side-text").readOnly,document.querySelector("#side-form [type=submit]").disabled].join()'), to = await p.eval('document.querySelector("#side-form .reply-to").textContent'), msgs = await p.waitFor('document.querySelectorAll("#side-msgs .msg").length>0'); await click(p, 'document.querySelector("#side-swap")'); await sleep(500); const c = await st(), form = await p.eval(visible('#reply-form')), again = await p.eval('document.querySelectorAll("#panel .ended-note").length');
  return [/^Ended 1/.test(a[0]) && /^Session 3/.test(a[1]) && /^Session 3/.test(b[0]) && /^Ended 1/.test(b[1]) && /Ended 1/.test(to) && !note && side === 'true,true' && msgs && /^Ended 1/.test(c[0]) && /^Session 3/.test(c[1]) && !form && again === 1, { a, b, c, to, note, side, msgs, form, again }];
});
def('BOTH@listen', 'reading aloud stops when two sessions change places, and when the mini window opens', async ({ open, hub }) => {
  talkB(hub); const p = await open('/', { ...SET(), width: 1920, height: 1000, init: VOICES([LOCAL]) }); await openRow(p, 1); await beside(p, 3); await sleep(300); await click(p, '[...document.querySelectorAll("#msgs .aloud")][1]'); const on = await p.eval('!!window.__u'); await click(p, 'document.querySelector("#side-swap")'); await sleep(300); const swap = await p.eval('window.__u===null');
  const m = await open('/', { ...SET(), init: VOICES([LOCAL]) + DESK() }); await openRow(m, 1); await sleep(300); await click(m, '[...document.querySelectorAll("#msgs .aloud")][1]'); const on2 = await m.eval('!!window.__u'); await toMini(m); const mini = await m.eval('window.__u===null');
  return [on && swap && on2 && mini, { on, swap, on2, mini }];
});
for (const [w, h] of [[375, 800], [768, 900], [1280, 800], [1920, 1000]]) for (const ts of [100, 140]) def('TOAST@more' + w + '/' + ts, 'a long notice and a short one take no press on History, the day, a project\'s page, PC, Waste and the reader', async ({ open, hub }) => {
  hub.state.ended = [ended9(1), ended9(2), ended9(30)]; const out = {}, say = async (p, k) => { await p.eval(`import('/js/util.js').then(m=>{document.querySelectorAll('.toast').forEach(n=>n.remove());m.toast('Not sent: the session is no longer running. The text is under "Replies for later", where it can be copied.','error');m.toast('Queued for the operator','ok')})`); await sleep(120); out[k] = await p.eval(UNDER); if (SHOTS) await p.shot(`${SHOTS}/look9b-3-${k}-${w}-${ts}-dark.png`); await p.eval(`document.querySelectorAll('.toast').forEach(n=>n.remove())`); };
  const p = await open('/', { ...SET({ textSize: ts }), width: w, height: h, init: initB(get9('/api/day?', dayB(hub)), get9('/api/project?', projB(hub))) }); await past9(p); await p.waitFor('document.querySelectorAll("#past .past-row").length>0'); await say(p, 'ended'); for (const v of ['search', 'prompts', 'day']) { await seg9(p, '#past .past-seg', v); await sleep(400); await say(p, v); }
  await click(p, byText(Q9('.rp-p'), '/^project 0$/')); await p.waitFor('document.querySelectorAll(".pj-s").length===4'); await sleep(200); await say(p, 'project'); await p.key('Escape'); await p.key('Escape'); await sleep(400); if (await p.eval(visible('#past'))) { await p.key('Escape'); await sleep(300); } await read9(p, 1); await sleep(300); await say(p, 'reader');
  const u = await open('/usage.html', { ...SET({ textSize: ts }), width: w, height: h, init: usageInit(PLANS()) + initB(get9('/api/processes', procB(hub)), get9('/api/waste?', wasteB(hub))) }); for (const v of ['waste', 'pc']) { await u.waitFor(SEG(v) + '!==null'); await click(u, SEG(v)); await sleep(500); await say(u, v); }
  return [Object.keys(out).length === 8 && Object.values(out).every((x) => x.n === 2 && x.in && x.through), out];
});

// ---------- names, peers, phone head
const LONGN = 'Rework the whole inventory replication layer: the server half and its tests and every other thing that belongs to it, in the order of the plan from last week Supercalifragilisticexpialidocious_InventoryReplicationLayer';
const peers = (hub) => { hub.state.history = [{ role: 'user', text: 'Hi there', at: Date.now() - 9e5 }, { role: 'peer', from: LONGN, text: 'The three tabs stand and all 24 prices come from the config. '.repeat(4), at: Date.now() - 8e5 }, { role: 'peer', from: 'Icons', text: 'A short name.', at: Date.now() - 7e5 }, { role: 'assistant', text: 'Good.', at: Date.now() - 6e5 }]; };
for (const [w, ts] of [[1280, 100], [1280, 140], [1920, 140], [375, 140]]) for (const two of w > 640 ? [1, 2] : [1]) def('PEER@' + w + '/' + ts + '/' + two, 'a message from a session with a very long name: the name is one line, cut with "…", whole in its title, and the text keeps its width', async ({ open, hub }) => {
  peers(hub); const p = await open('/', { ...SET({ textSize: ts }), width: w, height: w > 1500 ? 1000 : 800 }); await openRow(p, 3); if (two === 2) await beside(p, 2); await sleep(300);
  const r = await p.eval(`[...document.querySelectorAll('#msgs .msg,#side-msgs .msg')].filter(n=>n.getClientRects().length).map(n=>{const h=n.querySelector('.msg-h'),w=n.querySelector('.who'),B=(x)=>x.getBoundingClientRect(),s=getComputedStyle(n),z=B(n).width/n.offsetWidth,room=B(n).width-(parseFloat(s.paddingLeft)+parseFloat(s.paddingRight))*z,line=parseFloat(getComputedStyle(w).lineHeight)*z||18*z;return {at:n.closest('#side')?'side':'panel',peer:n.classList.contains('peer'),long:w.scrollWidth>w.clientWidth+1,lines:Math.round(B(w).height/line*10)/10,head:Math.round(B(h).height/line*10)/10,wide:Math.round(B(w).width/room*100),text:Math.round(B(n.querySelector('.msg-t')).width/room*100),dots:getComputedStyle(w).textOverflow,title:w.title,over:[...h.querySelectorAll('time,button')].filter(x=>B(x).right>B(n).right+1||(B(x).left<B(w).right-1&&B(x).top<B(w).bottom-1&&B(x).bottom>B(w).top+1)).length}})`);
  const big = r.filter((x) => x.long); if (SHOTS) await p.shot(`${SHOTS}/peer-${w}-${ts}-${two}.png`);
  return [big.length === (two === 2 && await p.eval(visible('#side')) ? 2 : 1) && r.every((x) => x.lines <= 1.3 && x.head <= (w === 375 ? 4.8 : 2.6) && x.text >= 99 && !x.over) && big.every((x) => x.peer && x.wide >= 99 && x.dots === 'ellipsis' && x.title === 'From ' + LONGN), r];
});
// The same questions as the desktop window's own self-test asks (desktop/selftest.py, usageFitsFive and usageSameBoxes), with its own
// measuring scripts and the same figures, at each of its window sizes less the frame: this run misses nothing it would find.
const DESKPY = (name) => { const s = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'desktop', 'selftest.py'), 'utf8'), m = new RegExp('^' + name + ' = """([\\s\\S]*?)"""', 'm').exec(s); if (!m) throw new Error(name + ' is not in selftest.py'); return m[1].replace(/\\\\/g, '\\'); };
const fitSeed = (hub) => {
  const now = Date.now(), H = HOUR, D = 24 * H, iso = (t) => new Date(t).toISOString().slice(0, 19) + 'Z', five = '5-hour', week = 'Weekly · all models', fable = 'Weekly · Fable', opus = 'Weekly · Opus', read = now - 3000e3;
  const seed = { main: ['Ultra', read, [[five, 62, 3 * H, [H, 40]], [week, 49.5, 5 * D, [23 * H, 30]], [fable, 37.5, 3 * D, [20 * H, 37.5]], [opus, 84, 3 * D]]], account2: ['Max', now - H - 60e3, [[five, 90, 2 * H], [week, 9.8, D, [20 * H, 9.5]], [fable, 44, null]]], account3: [null, read, [[five, 81, -300e3], [week, 99, 4 * D, [H, 20]]]] };
  const accounts = {}, hist = {}; for (const [k, [plan, at, rows]] of Object.entries(seed)) { accounts[k] = { plan, readAt: iso(at), windows: rows.map(([label, percentUsed, rs]) => ({ label, percentUsed, resetsAt: rs === null ? null : iso(now + rs) })) }; hist[k] = Object.fromEntries(rows.filter((r) => r[3]).map((r) => [r[0].toLowerCase(), [{ t: at - r[3][0], p: r[3][1], r: null }]])); }
  hist.account3[fable.toLowerCase()] = [{ t: now - 7.5 * D, p: 91, r: null }];
  fs.writeFileSync(path.join(hub.data, 'usage.json'), JSON.stringify({ version: 1, accounts })); fs.writeFileSync(path.join(hub.data, 'usage-history.json'), JSON.stringify({ version: 1, accounts: hist }));
  const root = path.join(hub.dir, 'local'), pad = (n) => String(n).padStart(2, '0'), stamp = (t) => { const d = new Date(t); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };
  fs.rmSync(root, { recursive: true, force: true }); for (const [n, at, u, t, say] of [[2, now - 360e3, { fh: 100, sd: 10 }, now - 2 * H, 'background poll resumed'], [5, now - 2 * D, { sd: 71 }, now - D, 'background poll paused']]) { const d = path.join(root, 'Claude-Account' + n); fs.mkdirSync(path.join(d, 'logs'), { recursive: true }); fs.writeFileSync(path.join(d, 'plan-usage-history.json'), JSON.stringify({ version: 2, samples: [{ t: Math.round(at), u }] })); fs.writeFileSync(path.join(d, 'logs', 'main.log'), stamp(t) + ' [info] [plan-usage] ' + say + '\n'); }
};
/** What makes the five tiles differ (selftest.py _same_why). */
const sameWhy = ({ tiles: ms = [], page = [] }) => {
  const far = (v, d = 1) => Math.max(...v) - Math.min(...v) > d, why = []; if (ms.length !== 5) return [ms.length + ' tiles'];
  for (const [i, k] of [[2, 'width'], [3, 'height'], [1, 'top']]) if (far(ms.map((m) => m.box[i]))) why.push(k + 's ' + ms.map((m) => m.box[i]));
  for (const k of Object.keys(ms[0].rows)) { const n = ms.map((m) => m.rows[k].length); if (new Set(n).size !== 1) { why.push(k + ' rows ' + n); continue; } for (let i = 0; i < n[0]; i++) for (const j of [0, 1]) if (far(ms.map((m) => m.rows[k][i][j]))) why.push(k + ' ' + i + ' ' + ms.map((m) => m.rows[k][i][j])); }
  if (new Set(ms.map((m) => JSON.stringify(m.names))).size !== 1 || ms[0].names.length !== 3) why.push('names ' + JSON.stringify(ms.map((m) => m.names)));
  if (ms.some((m) => m.wide.some((x) => x < 0.8))) why.push('not full width'); if (ms.some((m) => m.metaText.length !== 4 || m.metaText[1] !== m.plan)) why.push('meta ' + JSON.stringify(ms.map((m) => m.metaText))); else for (let i = 0; i < 4; i++) if (far(ms.map((m) => m.metaLeft[i]))) why.push('meta column ' + i);
  if (ms.some((m) => far(m.metaTops, 1.5))) why.push('meta breaks'); for (const k of ['cut', 'wraps', 'over']) { const b = ms.flatMap((m) => m[k]); if (b.length) why.push(k + ' ' + b); }
  if (ms.some((m) => m.opacity !== 1)) why.push('dimmed'); if (ms.some((m) => m.align.some((a) => a !== 'left' && a !== 'start'))) why.push('align'); if (!ms.every((m) => m.inside) || page[0] > page[1]) why.push('not all inside, page ' + page); return why;
};
for (const [w, h] of [[1264, 852], [1264, 712], [1904, 1072], [1920, 1032]]) for (const alert of [90, 0]) def('FIVE@' + w + 'x' + h + (alert ? '' : '/quiet'), 'the desktop window: all five accounts in view with nothing to scroll, five identical tiles at rest, while one reads and after; Details open under one of them alone' + (alert ? '; with a limit that got close' : ''), async ({ open, hub }) => {
  fitSeed(hub); const p = await open('/usage.html', { ...SET({ usageAlert: alert }), width: w, height: h, init: DESK() }); await p.waitFor('document.querySelectorAll("main.ushell .ucard").length===5&&!!document.querySelector("#scroller")'); await sleep(400);
  const fit = async () => JSON.parse(await p.eval(DESKPY('_FIT_JS'))), same = async () => JSON.parse(await p.eval(DESKPY('_SAME_JS'))), why = [], m = await fit(), sc = m.scroller, told = await p.eval(visible('#uhealth'));
  if (m.view !== 'usage' || m.rects.length !== 5 || m.limits.join() !== '3,3,3,3,3') why.push('tiles ' + m.limits); if (!m.rects.every((r) => r[0] >= 0 && r[2] <= m.vw && r[1] >= sc[1] && r[3] <= Math.min(m.vh, sc[3]))) why.push('outside'); if (m.scrollH > m.clientH) why.push('scrolls ' + (m.scrollH - m.clientH)); if (Math.min(...m.pct) < 24) why.push('small'); if (m.cardScrolls.some(Boolean) || m.cut.length || m.wraps3.length || Math.max(...m.ratio) > 1.3) why.push('text ' + JSON.stringify([m.cut, m.wraps3, m.ratio]));
  if (SHOTS) await p.shot(`${SHOTS}/five-${w}x${h}-${alert}.png`);
  const s = { rest: await same() }; await p.eval('document.querySelectorAll("main.ushell .ucard")[4].querySelector(".uh .btn").click()'); await sleep(250); s.busy = await same(); await sleep(1600); s.after = await same(); for (const k in s) why.push(...sameWhy(s[k]).map((x) => k + ': ' + x));
  if (new Set(Object.values(s).map((x) => JSON.stringify(x.tiles.map((t) => [t.box, t.rows])))).size !== 1) why.push('moved'); if (!s.busy.tiles[4].btn.startsWith('Reading') || !s.after.tiles[4].text.some((x) => /Nothing newer/.test(x))) why.push('not read');
  await p.eval('document.querySelector("main.ushell .ucard .dtoggle").click()'); await sleep(600); const d = await fit(), g = d.detGap; if (!(g[0] >= 0 && g[0] <= 12) || g[0] === null || g.slice(1).some((x) => x !== null) || d.rects.length !== 5 || JSON.stringify(d.rects[1]) !== JSON.stringify(m.rects[1])) why.push('details ' + JSON.stringify([g, d.rects[1], m.rects[1]]));
  return [!why.length && told === !!alert, { why, top: m.rects[0][1], page: [m.scrollH, m.clientH], told }];
});
for (const ts of [100, 140]) def('PHONE@head' + ts, 'the board on a phone: a warning keeps all its words, the first session\'s name is in sight, and nothing moves when a warning comes', async ({ open, hub }) => {
  const init = away9(hub), out = {}; for (const [k, bad] of [['quiet', null], ['signin', { signin: { wrongCodes: 3, newDevices: 2, desktop: 0, lastAt: Date.now() - 60000 } }], ['usage', { signin: { wrongCodes: 0, newDevices: 0, desktop: 0, lastAt: 0 } }]]) {
    hub.state.list = hub.state.list.map((x, i) => (i < 40 && String(x.project).length > 60 ? { ...x, project: 'inventory' } : x)); const p = await open('/', { ...SET({ textSize: ts, usageAlert: k === 'usage' ? 90 : 0 }), width: 375, height: 800, init }); await p.waitFor(visible('.session')); if (bad) await asHealth(p, bad, NOW_ON()); await sleep(400);
    out[k] = await p.eval(`(()=>{const B=(s)=>document.querySelector(s).getBoundingClientRect(),t=document.querySelector('#health-text'),n=B('.session .title'),s=document.querySelector('.since');const r=document.createRange();r.selectNodeContents(document.querySelector('.session .title'));const q=r.getClientRects()[0];return {says:document.querySelector('#health').hidden?'':t.innerText.replace(/\\s+/g,' '),cut:t.scrollHeight>t.clientHeight+1||t.scrollWidth>t.clientWidth+1,over:!document.querySelector('#health').hidden&&!s.hidden&&B('#health').bottom>B('.since').top+1,name:Math.round(n.top),line:Math.round(q.bottom),bar:Math.round(B('#explore').top)}})()`); if (SHOTS) await p.shot(`${SHOTS}/phone-${k}-${ts}.png`); }
  const l = Object.values(out); return [l.every((x) => !x.cut && !x.over && x.line <= x.bar - 4) && new Set(l.map((x) => x.name)).size === 1 && !out.quiet.says && /^3 wrong codes and 2 new sign-ins in (the last )?24 hours$/.test(out.signin.says) && /96% used$/.test(out.usage.says), out];
});
def('ENDED@fill', 'a session that has ended: its messages have the panel to its foot, and are the only thing that scrolls', async ({ open, hub }) => {
  hub.state.ended = [ended9(1)]; hub.state.history = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: 'Line ' + i + '. ' + 'Some words. '.repeat(12), at: Date.now() - (40 - i) * 60000 })); const out = [];
  for (const [w, h, textSize] of [[1280, 800, 100], [1280, 800, 140], [1920, 1000, 100], [375, 800, 100], [375, 800, 140]]) { const p = await open('/', { ...SET({ textSize }), width: w, height: h }); await past9(p); await p.waitFor('document.querySelectorAll("#past .past-row").length>0'); await click(p, Q9('#past .past-row')); await p.waitFor(msgsIn); await sleep(400); out.push(await p.eval(`(()=>{const B=(s)=>document.querySelector(s).getBoundingClientRect(),b=document.querySelector('#panel .panel-body');return {w:innerWidth,free:Math.round(B('#panel .ended-note').top-B('#msgs').bottom),body:b.scrollHeight-b.clientHeight,list:document.querySelector('#msgs').scrollHeight>document.querySelector('#msgs').clientHeight,time:[...document.querySelectorAll('#panel-sub > span:not(.sr)')].filter(s=>s.firstChild).map(s=>{const n=s.firstChild,i=n.data.search(/[AP]M$/);if(i<0)return 0;const r=document.createRange(),t=(a,b)=>{r.setStart(n,a);r.setEnd(n,b);return r.getBoundingClientRect().top};return Math.abs(t(i,i+2)-t(i-3,i-1))}).reduce((a,b)=>Math.max(a,b))}})()`)); if (SHOTS) await p.shot(`${SHOTS}/ended-${w}-${textSize}.png`); }
  return [out.every((x) => x.free >= 0 && x.free <= 24 && x.body <= 1 && x.list && x.time < 2), out];
});
def('SIDE@ask', 'a long question in the second panel shows its first lines and opens whole with "Show all"; a short one has no such button', async ({ open, hub }) => {
  const q = 'Which of these should it be? ' + 'The first way keeps the old saves and needs one more step for each player. '.repeat(3) + 'Last words.'; sess(hub, 2, { ...ASKS, question: q }); sess(hub, 4, ASKS); const out = [];
  for (const [w, textSize] of [[1280, 100], [1920, 140]]) { const p = await open('/', { ...SET({ textSize }), width: w, height: w > 1500 ? 1000 : 800 }); await openRow(p, 3); await beside(p, 2); await sleep(300); const at = () => p.eval(`(()=>{const n=document.querySelector('#side .question p'),b=document.querySelector('#side .question .msg-more');return {more:n.scrollHeight>n.clientHeight+1,b:b.getClientRects().length?b.textContent:'',msgs:Math.round(document.querySelector('#side-msgs').getBoundingClientRect().height)}})()`), a = await at(); if (SHOTS) await p.shot(`${SHOTS}/ask-${w}-${textSize}.png`); await click(p, 'document.querySelector("#side .question .msg-more")'); await sleep(200); const b = await at(); await polls(p, 1); const c = await at(); await beside(p, 4); await sleep(200); out.push({ w, a, b, c, d: await at() }); }
  return [out.every((x) => x.a.more && x.a.b === 'Show all' && !x.b.more && x.b.b === 'Show less' && x.b.msgs >= 100 && x.c.b === 'Show less' && !x.d.more && x.d.b === ''), out];
});
def('QUIET@set', 'Settings: the words of "Quiet hours" have room, its two times go under them where there is too little', async ({ open }) => {
  const out = []; for (const [w, textSize] of [[1280, 100], [1280, 140], [1920, 140], [768, 140], [375, 100], [375, 140]]) { const p = await open('/', { ...SET({ textSize, quietOn: true }), width: w, height: 800 }); await openSet(p); out.push(await p.eval(`(()=>{const r=document.querySelector('.quiet-row'),t=r.querySelector('.set-hint'),z=r.getBoundingClientRect().width/r.offsetWidth,a=t.getBoundingClientRect(),c=r.querySelector('.set-ctl').getBoundingClientRect(),b=r.getBoundingClientRect();return {w:innerWidth,z:Math.round(z*10)/10,text:Math.round(a.width/z),lines:Math.round(a.height/z/parseFloat(getComputedStyle(t).lineHeight)),in:c.right<=b.right+1&&c.left>=b.left-1,page:${OVER8}}})()`)); if (SHOTS) { await p.eval('document.querySelector(".quiet-row").scrollIntoView({block:"center"})'); await p.shot(`${SHOTS}/quiet-${w}-${textSize}.png`); } }
  return [out.every((x) => x.text >= 200 && x.in && x.page <= 0), out];
});
def('NOTE@thin', 'a phone: a plain notice is no wider than the window allows and at most two lines; the board, History and the PC list', async ({ open, hub }) => {
  hub.state.ended = [ended9(1), ended9(2), ended9(30)]; const out = []; for (const textSize of [100, 140]) { const p = await open('/', { ...SET({ textSize }), width: 375, height: 800 }), u = await open('/usage.html', { ...SET({ textSize }), width: 375, height: 800, init: usageInit(PLANS()) + initB(get9('/api/processes', procB(hub))) }); const see = async (q, t) => { await q.eval('document.querySelector("#toasts").replaceChildren()'); await q.eval(NOTE(t)); await sleep(120); out.push(await q.eval(`(()=>{const r=document.querySelector('#toasts .toast').getBoundingClientRect();return {h:Math.round(r.height),w:Math.round(r.width)}})()`)); };
    await p.waitFor(visible('.session')); await see(p, 'Queued for the operator, to: the long name of a session'); await past9(p); await see(p, 'All messages are shown again.'); await u.waitFor('document.querySelectorAll(".utile").length===5'); await click(u, SEG('pc')); await sleep(400); await see(u, 'Nothing newer on this PC than what is shown.'); }
  return [out.length === 6 && out.every((x) => x.h <= 60 && x.w <= 359), out];
});
def('WORDS@whole', 'small things that were cut: the names over the history table break at words only, the reader\'s four names fit at 1280 with large text, a command to type is on one line, a session that has nothing to show is not bold', async ({ open, hub }) => {
  const out = {}, q = await open('/usage.html', { ...SET({ textSize: 140 }), width: 375, height: 800, init: usageInit(PLANS()) + histInit(7) }); await click(q, SEG('history')); await q.waitFor('document.querySelectorAll(".hist th").length>3'); await sleep(200);
  out.half = await q.eval(`[...document.querySelectorAll('.hist thead th')].flatMap(n=>{const o=[],w=document.createTreeWalker(n,4),r=document.createRange();for(let t;t=w.nextNode();)for(const m of t.data.matchAll(/\\S+/g)){r.setStart(t,m.index);r.setEnd(t,m.index+m[0].length);if(new Set([...r.getClientRects()].map(x=>Math.round(x.top))).size>1||r.getBoundingClientRect().right>n.getBoundingClientRect().right+1)o.push(m[0])}return o})`); if (SHOTS) await q.shot(SHOTS + '/words-hist.png');
  hub.state.docs = { 'HANDOFF.md': '# Hi', 'CLAUDE.md': 'x' }; hub.state.list = hub.state.list.map((x, i) => (i === 1 ? { ...x, parentId: hub.uid(1) } : x)); const p = await open('/', { ...SET({ textSize: 140 }), width: 1280, height: 800 }); await read9(p, 1); out.tabs = await p.eval('(()=>{const g=document.querySelector(".rd-seg");return [g.querySelectorAll(".seg-b").length,g.scrollWidth-g.clientWidth]})()'); if (SHOTS) await p.shot(SHOTS + '/words-reader.png');
  const d = await open('/devices.html', { ...SET(), width: 375, height: 800 }); out.code = await d.eval('[...document.querySelectorAll(".cmdbox code")].filter(n=>n.getClientRects().length).map(n=>{const r=document.createRange();r.selectNodeContents(n);return new Set([...r.getClientRects()].map(x=>Math.round(x.top))).size})'); const s = await open('/', { ...SET(), init: away9(hub) }); await s.waitFor(visible('#since')); await click(s, Q9('#since-go')); await sleep(300); out.bold = await s.eval('[...document.querySelectorAll(".since-one")].map(n=>n.tagName+" "+getComputedStyle(n.querySelector("b")).fontWeight+" "+n.textContent.slice(0,30))'); if (SHOTS) await s.shot(SHOTS + '/words-since.png');
  return [!out.half.length && out.tabs[0] === 4 && out.tabs[1] <= 1 && out.code.join() === '1' && out.bold.some((x) => /^SPAN 400 /.test(x)) && !out.bold.some((x) => /^SPAN [5-9]/.test(x)), out];
});

// ---------- settings at rest, the plan on a tile, why it stopped, a long question
for (const [w, h, ts] of [[1264, 852, 100], [1280, 800, 140], [1920, 1000, 100], [375, 800, 100], [375, 800, 140]]) def('SET@still' + w + '/' + ts, 'Settings opens at its height: from the first frame nothing in it gets higher and no switch changes or slides, also when the list of voices comes a moment later; Versions comes after the change', async ({ open }) => {
  const p = await open('/', { settings: { titleCount: true, badge: true, notices: true, refresh: 3, textSize: ts }, width: w, height: h, init: (w > 700 ? DESK() : '') + VOICES([]) });
  const r = await p.eval(`(async()=>{const seen=[],t0=performance.now();document.querySelector('#gear').click();const s=document.querySelector('#setpanel');let told=0,v=0;while(performance.now()-t0<2500){const c=s.querySelector('.ver-card');if(!c.hidden){v=Math.round(performance.now()-t0);break}
    seen.push([s.offsetHeight,[...s.querySelectorAll('.sw')].map(b=>b.getAttribute('aria-checked')).join(),s.getAnimations({subtree:true}).filter(a=>a.transitionProperty&&a.effect.target.matches('.sw')).length].join('|'));
    if(!told&&seen.length>2){told=1;window.__voices([{name:'Microsoft David - English',lang:'en-US',localService:true,default:true}])}await new Promise(requestAnimationFrame)}
    return {states:[...new Set(seen)],frames:seen.length,versions:v,on:s.querySelectorAll('.sw[aria-checked=true]').length}})()`);
  if (SHOTS) await p.shot(`${SHOTS}/fix13-1-settings-${w}x${h}-${ts}-dark.png`);
  return [r.states.length === 1 && r.states[0].endsWith('|0') && r.frames > 5 && r.versions > 300 && r.on >= 1, r];
});
for (const [w, h, ts] of [[1264, 712, 100], [1280, 800, 100], [1440, 900, 100], [1920, 1032, 100], [1264, 852, 140], [1280, 800, 140], [1440, 900, 140], [1920, 1032, 140], [768, 1000, 100], [375, 800, 140]]) def('PLAN@' + w + '/' + ts, 'the plan on a Usage tile is read whole (Max 20x, Enterprise), or ends in "…" with the whole name in its title; long names change nothing about five identical tiles in view, and cut nothing beside them', async ({ open }) => {
  const out = [], bad = []; for (const [i, names] of [['Max (20x)', 'Enterprise Plan', null, 'Max (5x)', 'Ultra'], ['Enterprise Premium Plan', 'Max (20x)', null, 'Ultra', 'Team Plan'], ['Ultra', 'Ultra', 'Ultra', 'Ultra', 'Ultra']].entries()) {
    const body = PLANS(); body.accounts = body.accounts.map((a, k) => ({ ...a, plan: names[k], readAt: new Date(Date.now() - 59.5 * 60000).toISOString(), ageSec: 3570 })); const p = await open('/usage.html', { ...SET({ textSize: ts }), width: w, height: h, theme: i ? 'dark' : 'light', init: usageInit(body) + (w > 1000 ? DESK() : '') }); await sleep(300);
    const r = await p.eval(`[...document.querySelectorAll('.utile')].map(t=>{const b=t.querySelector('.uplan .badge'),z=${ts / 100},g=document.createRange();g.selectNodeContents(b);const B=b.getBoundingClientRect(),U=t.querySelector('.uplan').getBoundingClientRect(),T=g.getBoundingClientRect(),m=t.querySelector('.usage-meta').getBoundingClientRect();return {t:b.hidden?null:b.textContent,whole:T.right<=B.right-4*z&&B.right<=U.right+.6,dots:getComputedStyle(b).textOverflow==='ellipsis'&&getComputedStyle(b).display==='block'&&B.right<=U.right+.6&&b.scrollWidth>b.clientWidth,title:b.title,meta:Math.round(m.height/z),cut:[...t.querySelectorAll('.usrc,.age,.dtoggle')].filter(n=>n.scrollWidth>n.clientWidth).map(n=>n.textContent)}})`);
    const m = JSON.parse(await p.eval(DESKPY('_SAME_JS'))); if (SHOTS && i < 2) await p.shot(`${SHOTS}/fix13-2-plan${i}-${w}x${h}-${ts}-${i ? 'dark' : 'light'}.png`);
    if (w > 1000) bad.push(...sameWhy(m).filter((x) => x !== 'meta breaks' && !(ts > 100 && x.startsWith('over ') && x.slice(5).split(',').every((y) => / over $/.test(y))) && // (two rows are allowed here; beside an empty text nothing is covered)
      !(ts > 100 && /^cut Enterprise Premium|^cut Max|^cut Ultra|^cut Team|^cut  /.test(x))));
    if (w > 1000 && (!m.tiles.every((x) => x.inside) || m.page[0] > m.page[1])) bad.push('out of view ' + m.page);
    r.forEach((x, k) => { if (names[k] === null ? x.t !== null : !(x.whole || (x.dots && w > 1000 && (ts > 100 || x.t.length > 10))) || !x.title.endsWith(names[k])) bad.push([names[k], x]); if (x.cut.length) bad.push(x.cut); }); out.push([r.map((x) => x.t + (x.whole ? '' : ' …')).join(), r[0].meta]);
  }
  return [!bad.length && out[2][1] === (ts === 100 || w === 1920 || w < 1000 ? 20 : 38) && (ts > 100 || w < 1000 || out.every((x) => x[1] === 20)), { bad: bad.slice(0, 4), out }];
});
for (const [w, h, ts] of [[1280, 800, 140], [375, 800, 140], [768, 900, 140], [1280, 600, 100], [375, 600, 100], [1280, 600, 140]]) for (const known of [0, 1]) def('WHY@' + w + 'x' + h + '/' + ts + (known ? 'r' : ''), 'the folded line opened: why the session stopped is read whole' + (known ? ', also with the time its limit resets' : '') + '; Steps, Agents and Files stay in sight; the messages keep half while it is shut', async ({ open, hub }) => {
  STOPPED(hub); const body = PLANS(); body.accounts = body.accounts.map((a) => ({ ...a, windows: !known ? [] : [{ label: 'Weekly · all models', percentUsed: 100, resetsAt: new Date(Date.now() + 3 * 86400000).toISOString() }] })); const p = await open('/', { ...SET({ textSize: ts }), width: w, height: h, theme: known ? 'light' : 'dark', init: usageInit(body) }); await openRow(p, 3); await p.waitFor('!document.querySelector("#files-toggle").hidden'); await sleep(400);
  const shut = await p.eval(MSGROOM), was = await about(p); await sleep(200); const open1 = await p.eval(MSGROOM); if (SHOTS) await p.shot(`${SHOTS}/fix13-3-fold-${w}x${h}-${ts}-${known ? 'light' : 'dark'}.png`);
  const r = await p.eval(`(()=>{const R=(q)=>document.querySelector(q).getBoundingClientRect(),l=R('#panel-stopped-line'),a=R('#panel-about'),b=R('.panel-body'),f=R('#panel-facts'),t=document.querySelector('#about-toggle');return {left:Math.round(Math.min(a.bottom,b.bottom,R('#msgs').top)-l.bottom),top:l.top>=f.bottom-1&&l.top>=a.top,facts:f.top>=a.top-1&&f.bottom<=a.bottom+1,line:t.textContent,cut:t.scrollWidth>t.clientWidth+1,says:document.querySelector('#panel-stopped-line').textContent}})()`);
  await click(p, 'document.querySelector("#about-toggle")'); await sleep(200); const back = await p.eval(MSGROOM);
  return [was && shut >= 49 && back === shut && open1 >= 30 && r.left >= 0 && r.top && r.facts && !r.cut && /limit resets/.test(r.says) === !!known, { shut, open: open1, back, ...r }];
});
const LONGASK = 'Which of these should it be? ' + 'The first way keeps the old saves and needs one more step for each player. '.repeat(9) + 'Last words.';
for (const [w, h, ts] of [[1280, 600, 140], [375, 600, 140], [1920, 600, 140], [1280, 600, 100], [375, 600, 100], [1280, 800, 140], [1280, 800, 100]]) def('ASK@' + w + 'x' + h + '/' + ts, 'a long question where there is little room shows its first lines and "Show all"; the messages and Send stay in sight; whole it can be read to its end, and "Show less" goes back; a short one has no such button', async ({ open, hub }) => {
  sess(hub, 3, { ...ASKS, question: LONGASK }); sess(hub, 4, ASKS); const p = await open('/', { ...SET({ textSize: ts }), width: w, height: h, theme: w === 375 ? 'light' : 'dark' }); await openRow(p, 3); await sleep(400);
  const at = () => p.eval(`(()=>{const q=document.querySelector('#panel-question'),t=q.querySelector('p'),b=q.querySelector('.msg-more'),s=document.querySelector('#reply-form [type=submit]').getBoundingClientRect(),R=b.getBoundingClientRect(),hit=R.width?document.elementFromPoint(R.left+R.width/2,R.top+R.height/2):null,g=document.createRange(),h=q.querySelector('h3'),body=document.querySelector('.panel-body'),l=document.querySelector('#msgs');g.selectNodeContents(h);return {more:t.scrollHeight>t.clientHeight+1,b:hit===b?b.textContent:'',over:R.width>0&&[...g.getClientRects()].some(x=>x.right>R.left&&x.bottom>R.top+4&&x.top<R.bottom-4),room:${MSGROOM},send:s.height>20&&s.bottom<=innerHeight,end:(()=>{const L=l.getBoundingClientRect(),n=[...l.querySelectorAll('.msg')].filter(x=>x.getClientRects().length).pop().getBoundingClientRect();return Math.round(Math.min(l.scrollHeight-l.clientHeight-l.scrollTop,Math.abs(n.top-L.top)))})(),around:body.scrollHeight-body.clientHeight,lines:Math.round(t.clientHeight/parseFloat(getComputedStyle(t).lineHeight)*10)/10}})()`);
  const a = await at(); if (SHOTS) await p.shot(`${SHOTS}/fix13-4-ask-${w}x${h}-${ts}-${w === 375 ? 'light' : 'dark'}.png`); await click(p, 'document.querySelector("#panel-question .msg-more")'); await sleep(250); const b = await at(); if (SHOTS) await p.shot(`${SHOTS}/fix13-4-whole-${w}x${h}-${ts}-${w === 375 ? 'light' : 'dark'}.png`);
  const end = await p.eval(`(async()=>{const b=document.querySelector('.panel-body');b.scrollTop=9999;await new Promise(r=>setTimeout(r,80));const g=document.createRange(),t=document.querySelector('#panel-question p').firstChild;g.setStart(t,t.length-11);g.setEnd(t,t.length);const m=${MSGROOM};document.querySelector('#panel-question p').scrollIntoView({block:'end'});const r=g.getBoundingClientRect(),B=b.getBoundingClientRect();const ok=r.top>=B.top-1&&r.bottom<=B.bottom+1;b.scrollTop=0;return {last:ok,msgs:m}})()`);
  await click(p, 'document.querySelector("#panel-question .msg-more")'); await sleep(250); const c = await at(); await openRow(p, 4); await sleep(300); const d = await at();
  return [a.more && a.b === 'Show all' && !a.over && a.room >= 40 && a.send && a.end < 40 * ts / 100 && a.around <= 1 && Math.abs(a.lines - Math.round(a.lines)) < 0.15 && !b.more && b.b === 'Show less' && b.send && end.last && end.msgs >= 35 && JSON.stringify(c) === JSON.stringify(a) && !d.more && d.b === '', { a, b, end, c, d }];
});
def('ASK@card', 'a question that can be answered on the page: its answers and Send are in sight, also low and with large text, or a scroll away and never under something', async ({ open, hub }) => {
  hub.ask(); sess(hub, 2, { ...ASKS, need: 'box', question: LONGASK }); const out = []; for (const [w, h, textSize] of [[1280, 600, 140], [1280, 800, 100]]) { const p = await open('/', { ...SET({ textSize }), width: w, height: h }); await openRow(p, 2); await sleep(500); out.push(await p.eval(`(()=>{const R=(q)=>{const n=document.querySelector(q);if(!n||!n.getClientRects().length)return 0;const r=n.getBoundingClientRect();return [Math.round(r.top),Math.round(r.bottom)]},b=document.querySelector('.panel-body');return {cls:document.querySelector('#panel').className,body:R('.panel-body'),card:R('#panel-prompts'),ask:R('#panel-question'),msgs:R('#msgs'),send:R('#reply-form [type=submit]'),h:innerHeight,scroll:b.scrollHeight-b.clientHeight,ov:getComputedStyle(b).overflowY}})()`)); if (SHOTS) await p.shot(`${SHOTS}/fix13-4-card-${w}x${h}-${textSize}-dark.png`); }
  return [out.every((x) => x.send[1] <= x.h && x.card && x.ask[0] >= x.card[1] && x.msgs[0] >= x.ask[1] && x.msgs[1] - x.msgs[0] >= 100 && x.ov === 'auto'), out];
});

const SWITCH = (sel, a, b) => `(async()=>{
  const main=document.querySelector('main.shell:not([hidden])')&&[...document.querySelectorAll('${sel}')].find(n=>n.getClientRects().length&&!n.closest('#m-screen')),lens=main.querySelector('.lens'),btn=(v)=>main.querySelector('[data-v="'+v+'"]');
  const X=()=>{const r=lens.getBoundingClientRect();return {x:r.left,y:r.top,w:r.width}},Y=()=>main.getBoundingClientRect().top;
  const cut=()=>{for(let x=main;x&&x!==document.body;x=x.parentElement)if(getComputedStyle(x).clipPath!=='none'||x.classList.contains('m-bare'))return x.className||x.tagName;return ''};
  const twice=()=>[...document.querySelectorAll('#m-screen .lens')].filter(n=>n.closest('${sel}')&&n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden').length;
  const hold=()=>{const A=document.getAnimations().filter(q=>q.effect.getTiming().duration>=300&&q.playState==='running');for(const q of A)q.pause();return A};
  const s0=X(),y0=Y();btn('${a}').click();let A=hold();const n=A.length,cuts=[],dbl=[];for(const t of [0,60,130,220,310,400]){for(const q of A)q.currentTime=t;cuts.push(cut());dbl.push(twice());if(t===0){var s1=X(),y1=Y()}}
  for(const q of A){q.currentTime=130;q.play()}const mid=X();btn('${b}').click();A=hold();for(const q of A)q.currentTime=0;const go=X(),y2=Y();cuts.push(cut());dbl.push(twice());
  for(const q of A){q.play();q.finish()}await new Promise(r=>setTimeout(r,700));const e=X(),t=btn('${b}').getBoundingClientRect();
  return {n,cuts:cuts.filter(Boolean),dbl:Math.max(...dbl),start:Math.abs(s1.x-s0.x)+Math.abs(s1.y-s0.y)+Math.abs(y1-y0),on:Math.abs(go.x-mid.x)+Math.abs(go.w-mid.w),end:Math.abs(e.x-t.left)+Math.abs(e.w-t.width),left:document.querySelectorAll('#m-screen').length}})()`;
const okSwitch = (r) => r.n > 2 && !r.cuts.length && r.dbl === 0 && r.start < 1.5 && r.on < 12 && r.end < 1.5 && r.left === 0;
for (const [w, ts] of [[1280, 100], [900, 100], [1280, 140], [375, 100]]) def('SW1@' + w + '/' + ts, 'Usage: while the view changes the buttons stay whole, with one pill, which goes on from where it is when another is pressed', async ({ open }) => {
  const p = await open('/usage.html', { width: w, height: 800, settings: { reduceMotion: false, textSize: ts }, init: usageInit(PLANS()) }); await p.waitFor(SEG('pc') + '!==null'); await sleep(900);
  const out = []; for (const [a, b] of [['tokens', 'pc'], ['limits', 'history']]) { out.push(await p.eval(SWITCH('#use-switch .seg,.use-switch .seg', a, b))); await sleep(300); }
  return [out.every(okSwitch), out];
});
def('SW2', 'History: the same for its buttons', async ({ open }) => {
  const p = await open('/', { settings: { reduceMotion: false } }); await p.waitFor(visible('#past-btn')); await sleep(900); await click(p, 'document.querySelector("#past-btn")'); await p.waitFor(visible('.past-seg')); await sleep(900);
  const vs = await p.eval('[...document.querySelectorAll(".past-seg .seg-b")].map(b=>b.dataset.v)'), at = await p.eval('document.querySelector(".past-seg [aria-pressed=true]").dataset.v'), rest = vs.filter((v) => v !== at);
  const r = await p.eval(SWITCH('.past-seg', rest[0], rest[rest.length - 1])); return [okSwitch(r), { vs, at, r }];
});

// ---------- measures as in Keystone
async function mouse9(p, sel) { // a real press of the page's mouse, in the middle of it
  const [x, y] = await p.eval(`(()=>{const r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);
  for (const type of ['mousePressed', 'mouseReleased']) await p.s('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  await sleep(120);
}
for (const [w, theme] of [[1280, 'dark'], [375, 'light']]) def('RL1@' + w, 'a question has Close at its top right, and it does what Cancel does: nothing asked of the hub, the box gone, the focus back; the first focus is on Cancel, Esc still closes', async ({ open }) => {
  const p = await open('/devices.html', { width: w, theme }), out = {}, posts = () => p.eval('window.__net.log.filter(x=>x.m!=="GET").length'), n0 = await posts();
  const top = 'document.querySelector("dialog.confirm[open]")';
  for (const how of ['Close', 'Cancel', 'Esc']) {
    await p.eval('document.querySelector("#revoke-others").focus()'); await click(p, 'document.querySelector("#revoke-others")'); await p.waitFor('!!' + top); await sleep(300);
    const s = await p.eval(`(()=>{const d=${top},b=[...d.querySelectorAll('button')],c=b.find(x=>x.textContent==='Close'),r=c&&c.getBoundingClientRect(),q=d.getBoundingClientRect(),h=d.querySelector('h2').getBoundingClientRect(),y=d.querySelector('.btn.primary'),pad=parseFloat(getComputedStyle(d).paddingRight);
      return {close:!!c,right:c&&Math.abs(q.right-pad-r.right)<=2,top:c&&r.top<h.bottom&&r.bottom<=y.getBoundingClientRect().top,beside:c&&h.right<=r.left+.5,focus:document.activeElement===b.find(x=>x.textContent==='Cancel'),wide:d.scrollWidth<=d.clientWidth+1,order:b.map(x=>x.textContent)}})()`);
    if (how === 'Esc') await p.key('Escape'); else await click(p, `[...${top}.querySelectorAll('button')].find(x=>x.textContent==='${how}')`);
    await sleep(700);
    out[how] = { ...s, left: await p.eval('document.querySelectorAll("dialog.confirm").length'), posts: await posts() - n0, back: await p.eval('document.activeElement.id||document.activeElement.tagName') };
  }
  const { Close: a, Cancel: b, Esc: c } = out;
  return [a.close && a.right && a.top && a.beside && a.wide && [a, b, c].every((x) => x.focus && x.left === 0 && x.posts === 0) && a.back === b.back && c.back === b.back, out];
});
def('RL2', 'the fold arrows of an account and of a program are Lucide\'s, and turn', async ({ open, hub }) => {
  const seen = (s) => `(()=>{const n=document.querySelector('${s}');if(!n)return null;const i=n.querySelector('svg.ic[data-ic=down]'),c=getComputedStyle(n),r=i&&i.getBoundingClientRect(),m=new DOMMatrix(c.transform==='none'?'':c.transform);return {icon:!!i,d:i&&i.querySelector('path').getAttribute('d'),border:parseFloat(c.borderBottomWidth),w:r&&Math.round(r.width),turn:Math.round(Math.atan2(m.b,m.a)*180/Math.PI)}})()`;
  const p = await open('/'), a = await p.eval(seen('.cfold span')); await click(p, 'document.querySelector(".cfold")'); await sleep(400); const b = await p.eval(seen('.cfold span')); await click(p, 'document.querySelector(".cfold")');
  const q = await open('/usage.html', { ...SET(), init: usageInit(PLANS()) + initB(get9('/api/processes', procB(hub))) }); await click(q, SEG('pc')); await q.waitFor('!!document.querySelector(".pc-row")');
  const c = await q.eval(seen('.pc-c')); await click(q, Q9('.pc-row')); await sleep(300); const d = await q.eval(seen('.pc-c'));
  const ok = (x) => x && x.icon && x.d === 'm6 9l6 6l6-6' && !x.border && x.w >= 12 && x.w <= 18;
  return [[a, b, c, d].every(ok) && a.turn === 0 && b.turn === -90 && c.turn === 0 && Math.abs(d.turn) === 180, { a, b, c, d }];
});
def('RL3', 'one space in "+ New session", and only "New" on a phone', async ({ open }) => {
  const go = async (w) => { const p = await open('/', { width: w }); return p.eval(`(()=>{const b=document.querySelector('#new-btn'),w=b.querySelector('.w'),r=document.createRange(),x=[...b.querySelectorAll('span')].find(s=>s.firstChild.nodeType===3&&s.firstChild.data==='New').firstChild;r.selectNodeContents(x);const a=r.getBoundingClientRect();if(!w.getClientRects().length)return {hidden:true,text:b.innerText.trim()};r.setStart(w.firstChild,1);r.setEnd(w.firstChild,2);const s=r.getBoundingClientRect(),c=document.createElement('canvas').getContext('2d');c.font=getComputedStyle(b).font;return {gap:+(s.left-a.right).toFixed(1),space:+c.measureText(' ').width.toFixed(1),text:b.innerText.trim()}})()`); };
  const a = await go(1280), b = await go(375);
  return [Math.abs(a.gap - a.space) <= 1 && a.text === 'New session' && b.hidden === true && b.text === 'New', { a, b }];
});
def('RL4', 'what could not be read says so in a bold line in the trouble colour, with the reason quiet under it', async ({ open }) => {
  const look = (s) => `(()=>{const n=document.querySelector('${s}');const b=n&&n.querySelector('.oops'),w=n&&n.querySelector('.oops-why');if(!b||!w)return n?n.textContent:null;const x=getComputedStyle(b),y=getComputedStyle(w),v=document.createElement('i');n.append(v);const col=(k)=>{v.style.color='var('+k+')';return getComputedStyle(v).color},r={b:b.textContent,w:w.textContent,ok:+x.fontWeight>=600&&+y.fontWeight<=400&&x.color===col('--badfg')&&y.color===col('--mute')&&w.getBoundingClientRect().top>=b.getBoundingClientRect().bottom-.5};v.remove();return r})()`;
  const down = (has) => ';window.__net.rules.push(' + JSON.stringify({ m: 'GET', has, down: true }) + ')', out = {};
  { const p = await open('/', { ...SET(), meant: ['board: ApiError: network'] }); await rule(p, { m: 'GET', has: '/api/sessions', down: true }); await p.waitFor('document.querySelector("#conn").textContent!==""', 20000); out.board = await p.eval(look('#conn')); }
  { const p = await open('/usage.html', { ...SET(), init: down('/api/usage') + down('/api/tokens') + down('/api/processes') + down('/api/waste'), meant: ['usage: ApiError: network'], ready: 'document.querySelector("#use-status").textContent!==""' }); out.usage = await p.eval(look('#use-status'));
    for (const [k, s] of [['tokens', '#tk-status'], ['history', '#hs-status'], ['pc', '.pc-say'], ['waste', '#ws-body .rd-say']]) { await click(p, SEG(k)); await p.waitFor(`document.querySelector('${s} .oops')`, 6000); out[k] = await p.eval(look(s)); } }
  return [Object.values(out).every((x) => x && x.ok === true && /^Could not /.test(x.b) && /reach the hub/.test(x.w)), out];
});
def('RL5', 'the ring round the chosen part when Settings opens is the keyboard\'s: none after a click on the gear, there after Ctrl+, and Tab', async ({ open }) => {
  const p = await open('/'), ring = `(()=>{const n=document.activeElement,c=getComputedStyle(n);return {on:n.className,ring:c.outlineStyle==='solid'&&parseFloat(c.outlineWidth)>0}})()`;
  await mouse9(p, '#gear'); await p.waitFor('document.body.classList.contains("set-view")'); await sleep(300); const mouse = await p.eval(ring);
  await mouse9(p, '#gear'); await sleep(400); await p.key('Tab'); await p.key(',', { modifiers: 2 }); await p.waitFor('document.body.classList.contains("set-view")'); await sleep(300); const keys = await p.eval(ring);
  return [!mouse.ring && keys.ring && /seg-b/.test(keys.on), { mouse, keys }];
});
def('RL6', 'Refresh on a narrow usage tile is as high as every other button (26 px only where a low window needs the room), its word whole, and five tiles still fit', async ({ open }) => {
  const out = []; for (const [w, h, textSize] of [[1280, 800, 100], [1280, 852, 140], [1280, 831, 140], [1280, 800, 140], [1280, 720, 140], [1280, 720, 100]]) {
    const p = await open('/usage.html', { ...SET({ textSize }), width: w, height: h, init: usageInit(PLANS()) }); await p.waitFor('document.querySelectorAll(".utile").length===5'); await sleep(300);
    out.push({ w, h, textSize, ...await p.eval(`(()=>{const z=document.querySelector('.utile').currentCSSZoom||1,b=[...document.querySelectorAll('.utile .uh .btn')].filter(n=>n.getClientRects().length),r=[...document.querySelectorAll('.utile')].map(n=>n.getBoundingClientRect());return {btn:b.map(n=>+(n.getBoundingClientRect().height/z).toFixed(1)),cut:b.filter(n=>n.scrollWidth>n.clientWidth+1).length,narrow:Math.round(r[0].width/z),n:r.length,tops:new Set(r.map(x=>x.top)).size,bottom:Math.round(Math.max(...r.map(x=>x.bottom)))}})()`) });
  }
  return [out.every((x) => x.btn.length === 5 && x.btn.every((h) => (x.h <= 800 && x.textSize === 140 ? Math.abs(h - 26) < 0.6 : h >= 30.9)) && !x.cut && x.n === 5 && x.tops === 1 && x.bottom <= x.h), out];
});

// ---------- notices, the time picker, menus, the code box
for (const theme of ['dark', 'light']) def('SW@toast/' + theme, 'a notice lies sharp over an open dialog, whichever came first, and is a plain box again without one', async ({ open }) => {
  const p = await open('/', { ...SET(), width: 1280, height: 800, theme }), Q = '({up:document.querySelector("#toasts").matches(":popover-open"),n:document.querySelectorAll(".toast").length,right:Math.round(innerWidth-document.querySelector(".toast").getBoundingClientRect().right),border:getComputedStyle(document.querySelector("#toasts")).borderTopWidth,bg:getComputedStyle(document.querySelector("#toasts")).backgroundColor})', say = (t) => p.eval(`import('/js/util.js').then(m=>void m.toast(${JSON.stringify(t)},'ok'))`);
  await say('Before'); await sleep(150); const a = await p.eval(Q); await p.eval(`void import('/js/later.js').then(m=>m.laterList())`); await p.waitFor('!!document.querySelector("dialog[open]")'); await sleep(150); const b = await p.eval(Q);
  await say('Reply copied'); await sleep(200); const c = await p.eval(Q); if (SHOTS) await p.shot(SHOTS + '/toast-' + theme + '.png'); await p.key('Escape'); await p.waitFor('!document.querySelector("dialog[open]")'); await sleep(400); await say('After'); await sleep(150); const d = await p.eval(Q);
  return [!a.up && b.up && c.up && !d.up && c.n === 2 && [a, b, c, d].every((x) => x.right >= 15 && x.right <= 27 && x.border === '0px' && x.bg === 'rgba(0, 0, 0, 0)'), { a, b, c, d }];
});
for (const [w, h, theme] of [[1280, 800, 'dark'], [1280, 800, 'light'], [375, 740, 'dark'], [900, 500, 'light']]) def('SW@pick/' + w + '/' + theme, 'the time picker: from the calendar sign, F4 and Space; a day, an hour, a minute, AM or PM; Escape closes it alone and leaves the field; never the browser\'s own', async ({ open }) => {
  const p = await open('/', { ...SET(), width: w, height: h, theme }); await typed(p, 3, 'soon'); await later(p, '/^Another time/'); await p.waitFor('!!document.querySelector("dialog[open] input.dt")'); await sleep(200);
  const V = 'document.querySelector("dialog[open] input.dt").value', M = '!!document.querySelector("dialog[open] .dpmenu")', at = await p.eval('((r)=>[r.right-19,r.top+r.height/2])(document.querySelector("dialog[open] input.dt").getBoundingClientRect())');
  const press = async (x, y) => { await mouse(p, 'mousePressed', x, y); await mouse(p, 'mouseReleased', x, y); await sleep(150); }, hit = async (sel) => { const r = await p.eval(`((n)=>{n.scrollIntoView({block:'nearest'});const r=n.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})(document.querySelector(${JSON.stringify('.dpmenu ' + sel)}))`); await press(...r); };
  const was = await p.eval(V); await press(...at); const opened = await p.eval(M), box = await p.eval('((n)=>{const r=n.getBoundingClientRect();return {in:r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight,over:n.scrollWidth-n.clientWidth,sel:n.querySelectorAll(".dpg .sel").length}})(document.querySelector(".dpmenu"))'); if (SHOTS) await p.shot(SHOTS + '/pick-' + w + '-' + theme + '.png');
  await hit('[data-dp=h][data-v="4"]'); await p.key('Escape'); await sleep(150); const kept = await p.eval(`${V}===${JSON.stringify(was)}&&!${M}&&!!document.querySelector("dialog[open]")`);
  // tomorrow at 4:35 PM, one press after the other; the last column closes it
  const t = new Date(Date.now() + 86400000), day = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  await press(...at); if (!await p.eval(`!!document.querySelector('.dpmenu [data-v="${day}"]')`)) await hit('[data-dp=step][data-v="1"]'); await hit(`[data-v="${day}"]`); await hit('[data-dp=h][data-v="4"]'); await hit('[data-dp=min][data-v="35"]'); await hit('[data-dp=ap][data-v="1"]'); const v = await p.eval(V), gone = !await p.eval(M), says = await p.eval('document.querySelector("dialog[open] .later-says").textContent');
  const keys = {}; for (const k of ['F4', ' ']) { await p.eval('document.querySelector("dialog[open] input.dt").focus()'); if (k === 'F4') await p.s('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'F4', code: 'F4', windowsVirtualKeyCode: 115 }); else await p.key(k); await sleep(150); keys[k] = await p.eval(M); await p.key('Escape'); await sleep(100); }
  const native = await p.eval('((n)=>n.matches(":open"))(document.querySelector("dialog[open] input.dt"))');
  await press(...at); await p.eval('document.hasFocus=()=>false;void window.dispatchEvent(new Event("blur"))'); await sleep(200); const blurred = !await p.eval(M);
  return [opened && box.in && box.over <= 0 && box.sel === 1 && kept && v === day + 'T16:35' && gone && /4:35 PM/.test(says) && keys.F4 && keys[' '] && !native && blurred, { opened, box, kept, v, gone, says, keys, native, blurred }];
});
def('SW@blur', 'an open menu closes when the window loses the focus, and stays when it did not', async ({ open }) => {
  const p = await open('/', SET()), on = 'document.querySelectorAll("#ddmenu.on").length'; await click(p, `${li(3)}.querySelector('.more')`); await p.waitFor(on + '===1');
  await p.eval('document.hasFocus=()=>true;void window.dispatchEvent(new Event("blur"))'); await sleep(150); const stays = await p.eval(on); await p.eval('document.hasFocus=()=>false;void window.dispatchEvent(new Event("blur"))'); await sleep(150); return [stays === 1 && await p.eval(on) === 0, { stays }];
});
for (const theme of ['dark', 'light']) def('SW@code/' + theme, 'the code box of a revert: "Close" at the title\'s right and a press beside it leave it; both do nothing while the revert runs', async ({ open, hub }) => {
  const p = await open('/', { ...SET(), width: 1280, height: 800, theme }); await openSet(p); await p.waitFor('document.querySelectorAll(".ver-list .set-row").length>1'); fs.writeFileSync(path.join(hub.project, 'src/cli.js'), '// changed for the code box\n');
  const D = 'document.querySelector("dialog[open] .code-input")', ask = async () => { await click(p, `[...document.querySelectorAll('.ver-list .btn')].filter(b=>/^Revert/.test(b.textContent)).pop()`); await p.waitFor('!!document.querySelector("dialog.confirm[open]")'); await sleep(100); await click(p, 'document.querySelector("dialog.confirm[open] .primary")'); return p.waitFor('!!' + D); };
  const one = await ask(); await sleep(300); const head = await p.eval('((d)=>{const t=d.querySelector(".sheet-top"),b=t&&t.lastElementChild;return !!b&&b.textContent==="Close"&&Math.abs(b.getBoundingClientRect().right-t.getBoundingClientRect().right)<=1&&getComputedStyle(t).marginBottom==="14px"})(document.querySelector("dialog[open]"))'); if (SHOTS) await p.shot(SHOTS + '/code-' + theme + '.png');
  await click(p, 'document.querySelector("dialog[open] .sheet-top .btn")'); const byClose = await p.waitFor('!' + D, 2000); await sleep(300); const two = await ask(); await sleep(200);
  await mouse(p, 'mousePressed', 20, 700); await mouse(p, 'mouseReleased', 20, 700); const beside = await p.waitFor('!' + D, 2000); await sleep(300);
  await ask(); await rule(p, { m: 'POST', has: '/revert', before: 1500, status: 403, body: { error: 'denied' } }); await p.eval(`{const n=${D};n.value='1234567';n.dispatchEvent(new Event('input'))}`); await click(p, 'document.querySelector("dialog[open] [type=submit]")'); await sleep(200); const off = await p.eval('document.querySelector("dialog[open] .sheet-top .btn").disabled'); await mouse(p, 'mousePressed', 20, 700); await mouse(p, 'mouseReleased', 20, 700); await sleep(200); const held = await p.eval('!!' + D); await sleep(1600); const again = await p.eval('!document.querySelector("dialog[open] .sheet-top .btn").disabled');
  return [one && two && head && byClose && beside && off && held && again, { one, two, head, byClose, beside, off, held, again }];
});
for (const theme of ['dark', 'light']) def('SW@look/' + theme, 'Settings, the log\'s line, the ask bar, the reply line and the sign-in button at Keystone\'s measures', async ({ open, hub }) => {
  sess(hub, 3, { model: 'claude-opus-5-5' }); const O = { ...SET(), width: 1280, height: 900, theme }, p = await open('/', O); await openRow(p, 1); await askOpen(p); await sleep(300); if (SHOTS) await p.shot(SHOTS + '/board-' + theme + '.png');
  const r = await p.eval(`(()=>{const I=(q)=>{const n=document.querySelector(q);return n?[n.dataset.ic,Math.round(n.getBoundingClientRect().width),getComputedStyle(n).fill!=='none']:null};return {spark:I('.spark svg'),info:I('#reply-form summary svg'),warn:I('.mmark:not([hidden]) svg')}})()`);
  await openSet(p); await p.waitFor('document.querySelectorAll(".ver-list .set-row").length>1'); await sleep(300); r.set = await p.eval(`({m:[...document.querySelectorAll('.set-card .chead')].map(n=>getComputedStyle(n).marginBottom),p:[...document.querySelectorAll('.set-card .chead + .set-row')].map(n=>getComputedStyle(n).paddingTop)})`); if (SHOTS) await p.shot(SHOTS + '/settings-' + theme + '.png');
  const l = await open('/audit.html', O); await l.waitFor('document.querySelector("#chain").dataset.state==="ok"'); r.log = await l.eval('[document.querySelector("#chain svg").dataset.ic,document.querySelector("#chain").textContent.slice(0,14)]'); if (SHOTS) await l.shot(SHOTS + '/log-' + theme + '.png');
  const s = await open('/login.html', { ...O, cookie: false }); r.btn = await s.eval('((n)=>[n.getBoundingClientRect().height,getComputedStyle(n).fontSize])(document.querySelector(".login-card .btn.wide"))'); if (SHOTS) await s.shot(SHOTS + '/login-' + theme + '.png');
  return [JSON.stringify([r.spark, r.info, r.warn]) === '[["sparkle",13,true],["info",14,false],["warn",14,false]]' && r.set.m.length > 3 && r.set.m.every((x) => x === '14px') && r.set.p.length > 0 && r.set.p.every((x) => x === '0px') && r.log.join() === 'check,Log checks out' && r.btn.join() === '31,13px', r];
});

// ---- questions of the sessions, orders and the queue. Made-up files in the throwaway hub's own folder.
const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const n = Buffer.alloc(4), e = Buffer.alloc(4), b = Buffer.concat([Buffer.from(t), d]); n.writeUInt32BE(d.length); e.writeUInt32BE(crc(b)); return Buffer.concat([n, b, e]); };
/** A real picture, one colour running into another. */
function png(w, h, [r, g, b]) {
  const raw = Buffer.alloc((w * 3 + 1) * h), head = Buffer.alloc(13);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * (w * 3 + 1) + 1 + x * 3; raw[i] = r * x / w; raw[i + 1] = g * y / h; raw[i + 2] = b; }
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const askRow = (hub, id, more = {}) => ({ do: 'ask', id, at: Date.now() / 1000 - 600, session: hub.uid(1), link: hub.uid(1), project: 'my game', text: 'Which sword?', choices: ['The red one', 'The blue one'], pictures: [], ...more });
const askDir = (hub) => { const d = path.join(hub.link, 'questions'); fs.mkdirSync(d, { recursive: true }); return d; };
const addRow = (hub, r) => fs.appendFileSync(path.join(askDir(hub), 'questions.jsonl'), JSON.stringify(r) + '\n');
const answered = (hub) => { try { return fs.readFileSync(path.join(hub.link, 'questions', 'answers.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } };
const cards = '[...document.querySelectorAll("#asks .ask-card")]', tabN = '(document.querySelector("#tabs .tab-n b")?.getClientRects().length?document.querySelector("#tabs .tab-n b").textContent:"")';
const picsOf = (hub, n) => Array.from({ length: n }, (_, i) => { const f = path.join(hub.link, 'pic' + i + '.png'); fs.mkdirSync(hub.link, { recursive: true }); fs.writeFileSync(f, png(640, 400, [[230, 60, 90], [40, 160, 240], [250, 190, 60]][i % 3])); return f; });

def('Q1', 'no questions folder: no Questions, no number in the tab, no orders, nothing made', async ({ open, hub }) => {
  const p = await open('/');
  await sleep(1200);
  const r = await p.eval(`({asks:document.querySelector('#asks').getClientRects().length,orders:document.querySelector('#orders').getClientRects().length,n:${tabN}})`);
  return [r.asks === 0 && r.orders === 0 && r.n === '' && !fs.existsSync(hub.link), r];
});
def('Q2', 'a question: its words and buttons are text, never markup; answered by a pick and own words; it goes and the answer is in the file', async ({ open, hub }) => {
  const evil = '<img src=x onerror="window.__evil=1"><b>bold</b>';
  addRow(hub, askRow(hub, 'aaaaa1', { text: evil, project: evil, choices: [evil, 'Blue'], until_then: evil }));
  addRow(hub, askRow(hub, 'aaaaa2', { text: 'Second?', choices: [] }));
  const p = await open('/');
  await p.waitFor(cards + '.length===2');
  const r = await p.eval(`(()=>{const c=${cards}[0];return{n:${tabN},html:c.querySelectorAll('img,b:not(.ask-note b)').length,text:c.querySelector('.ask-text').textContent,send:c.querySelector('.btn.primary').disabled,says:c.closest('#asks').textContent,evil:!!window.__evil,orange:getComputedStyle(c).boxShadow}})()`);
  await click(p, cards + '[0].querySelectorAll(".ask-choice")[1]');
  await p.eval(cards + '[0].querySelector("textarea").focus()'); await p.type('but darker'); await sleep(50);
  await click(p, cards + '[0].querySelector(".btn.primary")');
  await p.waitFor(cards + '.length===1');
  await sleep(300);
  const a = answered(hub), after = await p.eval(`({n:${tabN},toast:window.__toasts,focus:document.activeElement.className,fold:document.querySelector('#asks-done-b').textContent})`);
  await click(p, 'document.querySelector("#asks-done-b")'); await sleep(300);
  after.done = await p.eval('document.querySelector("#asks-done").innerText');
  return [r.n === '2' && r.html === 0 && r.text === evil && r.send && !r.evil && r.orange === 'none' && !/\b(allow|deny|permission)\b/i.test(r.says) && a.length === 1 && a[0].id === 'aaaaa1' && a[0].choice === 2 && a[0].text === 'but darker'
    && after.n === '1' && /Answer saved/.test(after.toast) && after.focus === 'ask-card' && after.fold === 'Answered questions · 1' && after.done.includes('Blue · but darker'), { r, a, after }];
});
def('Q3', 'taken back while something is typed in it: said, gone; a new one opens; typing in another stays', async ({ open, hub }) => {
  addRow(hub, askRow(hub, 'aaaaa1')); addRow(hub, askRow(hub, 'aaaaa2', { text: 'Second?' }));
  const p = await open('/');
  await p.waitFor(cards + '.length===2');
  await click(p, cards + '[0].querySelector(".ask-choice")');
  await p.eval(cards + '[1].querySelector("textarea").focus()'); await p.type('half a sen');
  addRow(hub, { do: 'withdraw', id: 'aaaaa1', at: Date.now() / 1000, session: hub.uid(1) }); addRow(hub, askRow(hub, 'aaaaa3', { text: 'Third?' }));
  await p.waitFor(cards + '.map(c=>c.dataset.key).join()==="aaaaa2,aaaaa3"', 9000); await sleep(200);
  const r = await p.eval(`({keys:${cards}.map(c=>c.dataset.key).join(),toast:window.__toasts,typed:${cards}[0].querySelector('textarea').value,at:document.activeElement===${cards}[0].querySelector('textarea')})`);
  // answered elsewhere between two looks: the hub says so, and nothing is written twice
  fs.appendFileSync(path.join(hub.link, 'questions', 'answers.jsonl'), JSON.stringify({ id: 'aaaaa2', at: Date.now() / 1000, choice: 1, text: '' }) + '\n');
  await click(p, cards + '[0].querySelector(".btn.primary")');
  await p.waitFor('window.__toasts.includes("already answered")');
  return [r.keys === 'aaaaa2,aaaaa3' && /took that question back/.test(r.toast) && r.typed === 'half a sen' && r.at && answered(hub).length === 1, { r, saved: answered(hub).length }];
});
for (const [name, O] of [['wide', { width: 1280, height: 900 }], ['phone', { width: 375, height: 812 }]]) def('Q4@' + name, 'pictures: large, all there, one that is none says so; the large view turns pages by key, shows full size and closes', async ({ open, hub }) => {
  const bad = path.join(hub.link, 'bad.png');
  addRow(hub, askRow(hub, 'aaaaa1', { pictures: [...picsOf(hub, 3), bad] })); fs.writeFileSync(bad, 'no picture');
  const p = await open('/', O);
  await p.waitFor(cards + '.length===1');
  await p.waitFor('(document.querySelector(".ask-pics").scrollLeft=9999,document.querySelector(".ask-pic-b.bad"))'); await p.waitFor('[...document.querySelectorAll(".ask-pic img")].length===3&&[...document.querySelectorAll(".ask-pic img")].every(i=>i.naturalWidth===640)');
  const r = await p.eval(`(()=>{const B=(n)=>n.getBoundingClientRect(),b=B(document.querySelector('.ask-pic-b'));return{w:Math.round(b.width),h:Math.round(b.height),bad:document.querySelector('.ask-pic-b.bad').innerText.split(String.fromCharCode(10)).filter(Boolean).join('|'),wide:document.documentElement.scrollWidth-innerWidth}})()`);
  await p.eval('document.querySelector(".ask-pics").scrollLeft=0'); await p.eval('document.querySelector(".ask-pic-b").focus()'); await click(p, 'document.querySelector(".ask-pic-b")'); await p.waitFor('!!document.querySelector("#ask-view img")?.naturalWidth'); await sleep(500);
  const at = 'document.querySelector("#ask-view-title").textContent+"/"+(document.querySelector("#ask-view img")?"img":"none")';
  const v = [await p.eval(at)]; await p.key('ArrowRight'); await sleep(200); v.push(await p.eval(at)); await p.key('ArrowLeft'); await p.key('ArrowLeft'); await sleep(200); v.push(await p.eval(at));
  const big = await p.eval('Math.round(document.querySelector("#ask-view-stage").getBoundingClientRect().height)');
  await click(p, 'document.querySelector("#ask-view-size")'); await sleep(100); const full = await p.eval('document.querySelector("#ask-view img").getBoundingClientRect().width');
  await p.key('Escape'); await sleep(500);
  const shut = await p.eval('({open:document.querySelector("#ask-view").open,back:document.activeElement.className})');
  return [r.wide <= 0 && r.w >= (name === 'phone' ? 280 : 350) && Math.abs(r.w / r.h - 1.6) < 0.01 && r.bad === "This picture can't be shown|bad.png" && v.join() === 'Picture 1 of 4/img,Picture 2 of 4/img,Picture 1 of 4/img' && big > O.height * 0.75 && full === 640 && !shut.open && shut.back === 'ask-pic-b', { r, v, big, full, shut }];
});
def('Q5', 'a device that may only look sees the answers as words and has no buttons; one that may answer has them', async ({ open, hub }) => {
  addRow(hub, askRow(hub, 'aaaaa1', { pictures: picsOf(hub, 1) }));
  const look = `(()=>{const c=${cards}[0];return[c.querySelectorAll('.ask-choice,textarea,.btn').length,c.innerText.includes('The red one'),c.innerText.includes('may only look'),c.querySelector('img').naturalWidth]})()`;
  const p = await open('/', { device: 'view' }); await p.waitFor('document.querySelector(".ask-pic img")?.naturalWidth>0');
  const v = await p.eval(look);
  const q = await open('/', { device: 'answer' }); await q.waitFor(cards + '.length===1');
  const a = await q.eval(look);
  return [v.join() === '0,true,true,640' && a[0] === 4 && !a[2], { v, a }];
});
def('Q6', 'orders and the queue: one quiet line, opened to the words; nothing to press but looking', async ({ open, hub }) => {
  const d = path.join(hub.link, 'orders'), now = Date.now() / 1000; fs.mkdirSync(d, { recursive: true });
  const add = (id, words, state = 'asked') => JSON.stringify({ do: 'add', id, at: now - 900, by: hub.uid(1), link: 'x', project: 'my game', words, state }) + '\n';
  fs.writeFileSync(path.join(d, 'p-my-game.jsonl'), add('1', '<b>make the sword red</b>') + add('2', 'faster doors', 'doing') + add('3', 'old', 'finished'));
  fs.writeFileSync(path.join(hub.link, 'queue.json'), JSON.stringify({ tickets: [{ id: 'a', thing: 'blender', session: hub.uid(2), for: 'a render', asked: now - 60, minutes: 30, free: 0, start: now - 60 }, { id: 'b', thing: 'blender', session: hub.uid(1), for: 'a mesh', asked: now, minutes: 5, free: 0 }] }));
  const p = await open('/'); await p.waitFor(visible('#orders'));
  const line = await p.eval('({h:document.querySelector("#orders").getBoundingClientRect().height,t:document.querySelector("#orders").innerText,under:document.querySelector("#orders").getBoundingClientRect().top>=document.querySelector("#accounts").getBoundingClientRect().bottom})');
  await click(p, 'document.querySelector("#orders-b")'); await sleep(500);
  const l = await p.eval('({t:document.querySelector("#orders-list").innerText,b:document.querySelectorAll("#orders-list b,#orders-list .btn,#orders-list input").length})');
  return [line.h < 60 && line.under && /Orders and queue\s+1 asked · 1 being done · Blender in use until \d+:\d\d [AP]M/.test(line.t) && l.b === 0 && l.t.includes('<b>make the sword red</b>') && /Being done\s+faster doors/.test(l.t) && /Waits: a mesh/.test(l.t) && l.t.includes('1 asked · 1 being done · 1 finished'), { line, l }];
});
def('Q7', 'the number is in the Board tab on the other tabs too, and a locked screen shows no question', async ({ open, hub }) => {
  addRow(hub, askRow(hub, 'aaaaa1', { text: 'Only for the owner' }));
  const p = await open('/usage.html'); await p.waitFor(tabN + '==="1"', 15000);
  const n = await p.eval(tabN);
  const b = await open('/'); await b.waitFor(cards + '.length===1');
  await b.eval(`fetch('/api/auth/state').then(r=>r.json()).then(s=>fetch('/api/screen/lock',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':s.csrf||s.csrfToken||''},body:'{}'}))`);
  await b.waitFor('!document.body.textContent.includes("Only for the owner")', 9000);
  const gone = await b.eval('!document.body.textContent.includes("Only for the owner")');
  return [n === '1' && gone, { n, gone }];
});

def('Q9', 'a blank choice is not shown and the others keep their numbers; an answer that is not in the security log says so, also the owner\'s own', async ({ open, hub }) => {
  const add = (id, choice, text) => fs.appendFileSync(path.join(askDir(hub), 'answers.jsonl'), JSON.stringify({ id, at: Date.now() / 1000 - 60, choice, text }) + '\n');
  addRow(hub, askRow(hub, 'aaaaa1', { choices: ['Red', ' ', 'Blue'] })); addRow(hub, askRow(hub, 'aaaaa2', { text: 'Second?' })); addRow(hub, askRow(hub, 'aaaaa3', { text: 'Third?' }));
  add('aaaaa3', 1, 'not from the page');
  const p = await open('/');
  await p.waitFor(cards + '.length===2');
  const names = await p.eval(cards + '[0].innerText'), n = await p.eval(cards + '[0].querySelectorAll(".ask-choice").length');
  await click(p, cards + '[0].querySelectorAll(".ask-choice")[1]'); const on = await p.eval(cards + '[0].querySelector("[aria-pressed=true]").innerText.trim()');
  await click(p, cards + '[0].querySelector(".btn.primary")'); await p.waitFor(cards + '.length===1');
  const toast1 = await p.eval('window.__toasts');
  const append = hub.hub.audit.append; hub.hub.audit.append = () => { throw Object.assign(new Error('held'), { code: 'EBUSY' }); };
  try { await click(p, cards + '[0].querySelector(".ask-choice")'); await click(p, cards + '[0].querySelector(".btn.primary")'); await p.waitFor(cards + '.length===0'); } finally { hub.hub.audit.append = append; }
  const toast2 = await p.eval('window.__toasts');
  await click(p, 'document.querySelector("#asks-done-b")'); await sleep(300);
  const seen = () => p.eval('[...document.querySelectorAll("#asks-done .ask-done")].map(l=>l.querySelector(".ask-done-q").textContent+":"+/Not in the security log/.test(l.innerText)).sort().join()');
  const now = await seen(); await sleep(4000); const later = await seen(); // after the next look at the hub too
  const a = answered(hub).map((x) => x.id + x.choice).join();
  return [n === 2 && /Red/.test(names) && /Blue/.test(names) && on === 'Blue' && a === 'aaaaa31,aaaaa13,aaaaa21' && !/not in the security log/.test(toast1) && /saved, but not in the security log/.test(toast2)
    && now === 'Second?:true,Third?:true,Which sword?:false' && later === now, { n, on, a, toast1, toast2, now, later }];
});
def('TELL', 'an answered question can be told to other sessions: those of its folder first, none ticked, text only, sent by the tap alone', async ({ open, hub }) => {
  // session 1 asks; 5, 9 and 13 work in its folder. Each has a title of its own: the folders are looked up by it
  hub.state.list.forEach((x, i) => { x.title = 'Room ' + (i + 1); });
  hub.state.list[4].title = 'Neighbour ' + HTML; hub.state.list[1].title = 'Far away';
  addRow(hub, askRow(hub, 'aaaaa1', { text: 'Which sword? ' + HTML }));
  const p = await open('/', SET()), look = () => p.eval(`(()=>{const d=${DLG};return{t:d.querySelector('.pass-text').textContent,to:d.querySelector('.for').textContent,go:${dlgSend}.textContent,off:${dlgSend}.disabled,on:d.querySelectorAll('[aria-pressed=true]').length,status:d.querySelector('.status').textContent}})()`);
  await p.waitFor(cards + '.length===1');
  await click(p, cards + '[0].querySelectorAll(".ask-choice")[1]'); await click(p, cards + '[0].querySelector(".btn.primary")'); await p.waitFor(cards + '.length===0');
  const B = byText("document.querySelector('#asks-done')", '/^Tell other sessions/'), there = await p.waitFor('!!' + B); // in sight without opening the list
  await sleep(3500); const still = await p.eval('!!' + B), none = replies(hub).length;
  await click(p, B); await p.waitFor('!!' + DLG); const a = await look();
  const order = await p.eval(`[...${DLG}.querySelectorAll('.later-pick > li')].map(n=>n.classList.contains('pick-h')?'# '+n.textContent:n.querySelector('b').textContent)`), at = order.indexOf('# Other folders');
  const cwd = (l) => l.map((t) => hub.state.list.find((s) => s.title === t)?.cwd), near = cwd(order.slice(1, at)), far = cwd(order.slice(at + 1)), own = hub.state.list[0].cwd;
  const tap = (t) => click(p, `[...${DLG}.querySelectorAll('.later-pick button')].find(n=>n.querySelector('b').textContent.startsWith('${t}'))`);
  await pickNamed(p, 'far away'); const alone = await look(); // the only one left is not ticked by itself
  await tap('Far away'); await p.eval(`(()=>{const f=${DLG}.querySelector('input');f.value='';f.dispatchEvent(new Event('input',{bubbles:true}))})()`); await tap('Neighbour');
  const b = await look(), sent = await p.eval(posts('/api/replies'));
  // one of the two cannot take it: it stays picked, the other is done
  hub.hub.outbox.maxItems = hub.hub.outbox.items.filter((i) => ['queued', 'picked', 'waiting'].includes(i.status)).length + 1;
  await click(p, dlgSend); await p.waitFor(`/^Sent to 1 of 2/.test(${DLG}.querySelector('.status').textContent)`); const c = await look(), first = replies(hub);
  hub.hub.outbox.maxItems = 200; await click(p, dlgSend); await p.waitFor('!' + DLG); const both = replies(hub);
  const pwn = await p.eval('!!window.__pwn||document.querySelectorAll("dialog img,#asks img,.toast img").length>0'), words = `I answered a question from another session (my game): "Which sword? ${HTML}"\nMy answer: The blue one`;
  const v = await open('/', { device: 'view' }); await v.waitFor(visible('#asks-done-b')); await click(v, 'document.querySelector("#asks-done-b")'); await v.waitFor('document.querySelectorAll(".ask-done").length===1'); const seen = await v.eval('document.querySelectorAll("#asks-done .btn").length');
  return [there && still && none === 0 && a.t === words && a.off && a.on === 0 && a.go === 'Send' && order[0] === '# In the same folder' && near.length > 1 && near.every((x) => x === own) && far.length > 1 && !far.includes(own) && !far.includes(undefined)
    && alone.on === 0 && b.on === 2 && b.go === 'Send to 2 sessions' && sent === 0 && first.length === 1 && c.on === 1 && c.go === 'Send to 1 session' && both.map((x) => x.split(':')[0]).sort().join() === '2,5' && both.every((x) => x.endsWith(':' + words)) && !pwn && seen === 0,
  { there, still, none, head: order.slice(0, 2), at, near: near.length, far: far.length, off: a.off, on: [a, alone, b, c].map((x) => x.on), go: [a, b, c].map((x) => x.go), sent, c: c.status, first: first.length, both: both.map((x) => x.split(':')[0]), pwn, seen }];
});
for (const [name, [w, h]] of Object.entries(FITSZ)) def('TELL@fit' + name, 'the title, Close and Send stay in sight in "Tell other sessions" at ' + w + 'x' + h + ', with a short, a long and the longest answer, 20 long names picked, and an error for 20', async ({ open, hub }) => {
  hub.state.list.forEach((x, i) => { x.title = LONGNAME + (i + 1); });
  const answer = { short: 'The blue one', eight: 'The blue one ' + 'with a long reason for it. '.repeat(w > 600 ? 16 : 8), most: ('The blue one ' + 'and a word '.repeat(200)).slice(0, 1500).trim() }, out = {}, ask = 'Which of these layouts should the shop use, considering phones and very wide screens? ';
  const p = await open('/', { ...SET(), width: w, height: h }); if (w < 600) await phone(p, w, h);
  for (const [i, k] of Object.keys(answer).entries()) {
    addRow(hub, askRow(hub, 'bbbbb' + i, { text: k === 'short' ? 'Which sword?' : ask, choices: [] })); await p.waitFor(cards + '.length===1', 9000);
    await p.eval(`(()=>{const n=${cards}[0].querySelector('textarea,input[type=text]');n.value=${JSON.stringify(answer[k])};n.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await click(p, cards + '[0].querySelector(".btn.primary")'); await p.waitFor(cards + '.length===0');
    const B = byText("document.querySelector('#asks-done')", '/^Tell other sessions/'); await p.waitFor('!!' + B); await click(p, B); await p.waitFor('!!' + DLG); await sleep(500);
    if (!await p.eval(`${DLG}.querySelector('.pass-text').textContent.includes(${JSON.stringify(answer[k].trim())})`)) throw new Error('not this answer: ' + k);
    out[k] = await p.eval(FITS());
    await p.eval(`(()=>{for(const b of [...${DLG}.querySelectorAll('.later-pick button')].slice(0,20))b.click()})()`); await sleep(100); out[k + ' 20'] = await p.eval(FITS());
    if (out[k].listTop !== out[k + ' 20'].listTop) out[k].bad.push('the list moved under the press');
    const ids = hub.state.list.map((x) => x.id);
    await rule(p, { m: 'POST', has: '/api/replies', status: 200, body: { results: ids.slice(1, 21).map((sessionId) => ({ sessionId, error: 'outbox_full' })) }, times: 1 });
    await click(p, dlgSend); await p.waitFor(`/Not sent/.test(${DLG}.querySelector('.status').textContent)`); await sleep(100); out[k + ' error'] = await p.eval(FITS());
    await click(p, DLG + '.querySelector(".sheet-top .btn")'); await p.waitFor('!' + DLG); await sleep(700);
  }
  return [Object.keys(out).length === 9 && Object.values(out).every((x) => !x.bad.length), fitSum(out)];
});
def('TELL@why', 'what could not be sent to several is said once per reason, with every name', async ({ open, hub }) => {
  hub.state.list.forEach((x, i) => { x.title = 'Room ' + (i + 1); });
  addRow(hub, askRow(hub, 'aaaaa1')); const p = await open('/', SET()); await p.waitFor(cards + '.length===1');
  await click(p, cards + '[0].querySelectorAll(".ask-choice")[1]'); await click(p, cards + '[0].querySelector(".btn.primary")'); await p.waitFor(cards + '.length===0');
  const B = byText("document.querySelector('#asks-done')", '/^Tell other sessions/'); await p.waitFor('!!' + B); await click(p, B); await p.waitFor('!!' + DLG);
  await p.eval(`(()=>{for(const b of [...${DLG}.querySelectorAll('.later-pick button')].filter(n=>/^Room [2-6]$/.test(n.querySelector('b').textContent)))b.click()})()`);
  const id = (i) => hub.state.list[i - 1].id;
  await rule(p, { m: 'POST', has: '/api/replies', status: 200, body: { results: [{ sessionId: id(2) }, { sessionId: id(3), error: 'outbox_full' }, { sessionId: id(4), error: 'unknown_session' }, { sessionId: id(5), error: 'outbox_full' }, { sessionId: id(6), error: 'outbox_full' }] }, times: 1 });
  await click(p, dlgSend); await p.waitFor(`/Not sent/.test(${DLG}.querySelector('.status').textContent)`);
  const t = await p.eval(DLG + '.querySelector(".status").textContent'), says = await p.eval(`import('/js/several.js').then(m=>['outbox_full','unknown_session'].map(m.why))`);
  return [t === `Sent to 1 of 5. Arrives in a moment. Not sent to "Room 3", "Room 5", "Room 6": ${says[0]} Not sent to "Room 4": ${says[1]}` && says[0] !== says[1], { t, says }];
});
def('Q8', 'when the questions or orders cannot be read, the page says so', async ({ open, hub }) => {
  fs.writeFileSync(path.join(askDir(hub), 'questions.jsonl'), 'x'.repeat(6000001));
  fs.writeFileSync(path.join(hub.link, 'queue.json'), '{"tick');
  const says = "[document.querySelector('#asks').innerText,document.querySelector('#orders').innerText].join('|')";
  const p = await open('/'); await p.waitFor(visible('#orders')); await p.waitFor(visible('#asks'));
  const files = await p.eval(says);
  const q = await open('/', { init: ';window.__net.rules.push({m:"GET",has:"/api/questions",status:500},{m:"GET",has:"/api/orders",status:500})', meant: ['questions: ApiError: 500', 'orders: ApiError: 500'] }); await q.waitFor(visible('#orders')); await q.waitFor(visible('#asks'));
  const hubs = await q.eval(says);
  return [/too long to read/.test(files) && /can't be read right now/.test(files.split('|')[1]) && /can't be read right now/.test(hubs.split('|')[0]) && /can't be read right now/.test(hubs.split('|')[1]), { files, hubs }];
});

def('LB1', 'a long board comes back with only what shows laid out, at the same height and place, and the rest follows', async ({ open, hub }) => {
  const one = hub.state.list[0];
  for (let i = 0; i < 150; i++) hub.state.list.push({ ...one, id: 'long-' + i, title: 'Long board row ' + i });
  const p = await open('/', { settings: { reduceMotion: false }, height: 900 });
  await p.waitFor('document.querySelectorAll(".session").length>150'); await sleep(800);
  const look = `(()=>{const sc=document.getElementById('scroller')||document.scrollingElement;const all=[...document.querySelectorAll('.account,.session')];
    return {tall:sc.scrollHeight,y:sc.scrollTop,off:all.filter(e=>e.style.contentVisibility==='hidden'),seen:all.filter(e=>e.getClientRects().length).map(e=>{const r=e.getBoundingClientRect();return r.top.toFixed(1)+' '+r.height.toFixed(1)}),all}})()`;
  const short = `((l)=>({tall:l.tall,y:l.y,off:l.off.length,blank:l.off.filter(e=>{const r=e.getBoundingClientRect();return r.bottom>0&&r.top<innerHeight}).length,marks:l.all.filter(e=>e.getAttribute('style')==='').length}))`;
  await p.eval(`(document.getElementById('scroller')||document.scrollingElement).scrollTop=1500`); await sleep(300);
  const before = await p.eval(`(()=>{const l=${look};window.__was=l.seen;return ${short}(l)})()`), out = {};
  const ways = { tab: [`document.querySelector('#tabs a[href^="/devices"]').click()`, `document.querySelector('#tabs a[href="/"]').click()`], settings: [`(window.__u.openSettings(),0)`, `(window.__u.closeSettings(),0)`] };
  await p.eval(`import('/js/util.js').then(m=>{window.__u=m;return 1})`);
  for (const [way, [go, back]] of Object.entries(ways)) {
    await p.eval(go); await sleep(1500);
    out[way] = await p.eval(`(()=>{${back};const l=${look},s=${short}(l);s.moved=l.seen.filter((x,i)=>x!==window.__was[i]).length;return s})()`);
    await p.waitFor('!document.querySelector("#m-screen")'); await sleep(900);
    out[way + ' after'] = await p.eval(`(()=>{const l=${look},s=${short}(l);s.moved=l.seen.filter((x,i)=>x!==window.__was[i]).length;return s})()`);
  }
  // a scroll while the change runs shows rows, never blank places; a key lays out the rest at once
  await p.eval(ways.tab[0]); await sleep(1500);
  out.scroll = await p.eval(`new Promise(r=>{${ways.tab[1]};const sc=document.getElementById('scroller')||document.scrollingElement;sc.scrollTop=5000;requestAnimationFrame(()=>requestAnimationFrame(()=>r(${short}(${look}))))})`);
  await sleep(1200); await p.eval(ways.tab[0]); await sleep(1500);
  out.key = await p.eval(`(()=>{${ways.tab[1]};document.dispatchEvent(new KeyboardEvent('keydown',{key:'Shift',bubbles:true}));return ${short}(${look})})()`);
  // another window width while it was away: nothing keeps its old size
  await sleep(1200); await p.eval(ways.tab[0]); await sleep(1500);
  await p.s('Emulation.setDeviceMetricsOverride', { width: 760, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(400);
  out.width = await p.eval(`(()=>{${ways.tab[1]};return ${short}(${look})})()`);
  const same = (s) => s.tall === before.tall && s.y === before.y && !s.moved && !s.blank && !s.marks;
  return [before.off === 0 && before.y > 0 && ['tab', 'settings'].every((w) => out[w].off > 20 && same(out[w]) && out[w + ' after'].off === 0 && same(out[w + ' after'])) && out.scroll.blank === 0 && out.key.off === 0 && out.width.off === 0, { before, ...out }];
});

def('LB2', 'the first visit to a long board lays out only what shows, moves nothing that shows, and a closed card keeps no hidden rows', async ({ open, hub }) => {
  const one = hub.state.list[0];
  for (let i = 0; i < 150; i++) hub.state.list.push({ ...one, id: 'long-' + i, title: 'Long board row ' + i, account: i % 2 ? one.account : 'account2' });
  const p = await open('/', { settings: { reduceMotion: false }, height: 900 });
  await p.waitFor('document.querySelectorAll(".session").length>150'); await sleep(800);
  const look = `(()=>{const sc=document.getElementById('scroller')||document.scrollingElement,all=[...document.querySelectorAll('.session')],off=all.filter(e=>e.style.contentVisibility);
    const show=e=>{const r=e.getBoundingClientRect();return r.height>0&&r.bottom>0&&r.top<innerHeight};
    const top=e=>{let y=-sc.scrollTop;for(let x=e;x;x=x.offsetParent)y+=x.offsetTop;return y}; // where it is laid out: the change slides the cards while it runs
    return {tall:sc.scrollHeight,off:off.length,blank:off.filter(show).length,shut:all.filter(e=>!e.getClientRects().length).length,at:all.filter(e=>e.getClientRects().length&&top(e)+e.offsetHeight>0&&top(e)<innerHeight).map(e=>all.indexOf(e)+' '+top(e)+' '+e.offsetHeight)}})()`;
  await p.eval(`[...document.querySelectorAll('.account')].filter(a=>a.querySelectorAll('.session').length>50).pop().querySelector('.cfold').click()`); await sleep(1200);
  const want = await p.eval(look);
  await p.goto('/usage.html');
  await p.waitFor('document.querySelectorAll(".session").length>150'); await sleep(1200);
  const first = await p.eval(`(()=>{document.querySelector('#tabs a[href="/"]').click();return ${look}})()`);
  await p.waitFor('!document.querySelector("#m-screen")'); await sleep(900);
  const after = await p.eval(look);
  // left again at once, before the rest was laid out: the way back still has every real height
  await p.goto('/usage.html');
  await p.waitFor('document.querySelectorAll(".session").length>150'); await sleep(1200);
  await p.eval(`document.querySelector('#tabs a[href="/"]').click()`); await sleep(120);
  await p.eval(`document.querySelector('#tabs a[href^="/devices"]').click()`); await sleep(1500);
  await p.eval(`document.querySelector('#tabs a[href="/"]').click()`); await sleep(1500);
  const again = await p.eval(look), at = (l) => l.at.join('|');
  return [want.off === 0 && want.shut > 50 && want.at.length > 3 && first.off > 60 && first.blank === 0 && at(first) === at(want) && [after, again].every((l) => l.off === 0 && l.tall === want.tall && at(l) === at(want)),
    { want: { ...want, at: want.at.slice(0, 2) }, first: { ...first, at: first.at.length, same: at(first) === at(want), other: want.at.map((x, i) => [x, first.at[i]]).filter(([x, y]) => x !== y).slice(0, 4), counts: [want.at.length, first.at.length] }, after: { ...after, at: at(after) === at(want) }, again: { ...again, at: at(again) === at(want) } }];
});

// ---------- the faults repaired on 2026-12-31: a lock while something is on its way, answers kept, the sheets' edge, toasts, the blue
const KEPT = 'JSON.stringify(Object.values(sessionStorage))', HOLDS = (t) => `Object.keys(sessionStorage).filter(k=>sessionStorage[k].includes(${JSON.stringify(t)}))`;
/** `act` sends; the hub takes it, and the screen is locked before its answer is back. Then the code, and what stands in the boxes. */
const lockedOnTheWay = async (p, hub, has, act, words) => {
  await rule(p, { m: 'POST', has, late: true, times: 1 });
  await act(); const on = `window.__net.log.find(x=>x.m==='POST'&&x.url.includes(${JSON.stringify(has)}))`;
  const took = await p.waitFor(`!!${on}?.got`); await p.eval(`import('/js/lock.js').then(m=>m.lockNow())`); const locked = await p.waitFor(LOCKED);
  const late = await p.eval(`!${on}.b`); await p.eval('window.__net.free()'); const back = await p.waitFor(`!!${on}.b`); await sleep(500);
  const left = await p.eval(LEAKS(hub)), seen = await p.eval(`(document.documentElement.outerHTML+[...document.querySelectorAll('input,textarea')].map(n=>n.value)+${KEPT}).includes(${JSON.stringify(words)})`);
  await unlock(p, hub.code()); await p.waitFor('document.body.classList.contains("board-ready")', 9000); await sleep(600);
  return { ok: !!(took && locked && late && back) && !left.length && !seen, took, locked, late, left: left.slice(0, 2), seen };
};
def('SENT@reply', 'locked after a reply was taken by the hub: it is sent once, and after the code it is not in its box again; another half-written one is', async ({ open, hub }) => {
  const p = await open('/', SET()); await openRow(p, 3); await typeReply(p, 'still thinking'); await openRow(p, 1); await typeReply(p, 'went out');
  const r = await lockedOnTheWay(p, hub, '/reply', () => p.eval('document.querySelector("#reply-form").requestSubmit()'), 'went out');
  const box = await p.eval('document.querySelector("#reply-text").value'), kept = await p.eval(KEPT + '.includes("went out")'); await openRow(p, 3); const other = await p.eval('document.querySelector("#reply-text").value');
  return [r.ok && box === '' && !kept && other === 'still thinking' && replies(hub).filter((x) => x === '1:went out').length === 1, { r, box, kept, other, sent: replies(hub) }];
});
def('SENT@ask', 'locked after the operator got a question: it is not in the box again', async ({ open, hub }) => {
  const p = await open('/', SET()); await askOpen(p); await p.type('how far is it');
  const r = await lockedOnTheWay(p, hub, '/operator/ask', () => p.eval('document.querySelector("#ask-form").requestSubmit()'), 'how far is it');
  const box = await p.eval('document.querySelector("#ask-text").value');
  return [r.ok && box === '' && hub.hub.outbox.items.filter((i) => i.type === 'ask' && i.text === 'how far is it').length === 1, { r, box }];
});
def('SENT@queue', 'locked after an answer from the answer queue was taken: it is not in that session\'s box again', async ({ open, hub }) => {
  const p = await open('/', SET()); await qOpen(p); await qShows(p, 32); await qSet(p, 'answer one');
  const r = await lockedOnTheWay(p, hub, '/reply', () => click(p, Q('send')), 'answer one'); await openRow(p, 32); const box = await p.eval('document.querySelector("#reply-text").value');
  return [r.ok && box === '' && replies(hub).join() === '32:answer one', { r, box, sent: replies(hub) }];
});
def('SENT@several', 'locked after one text for several sessions was taken: it is not in their box again', async ({ open, hub }) => {
  const p = await open('/', SET()); await selecting(p); await click(p, row(1)); await click(p, row(3));
  await p.eval(`{const n=${SV('text')};n.value='for the two';n.dispatchEvent(new Event('input'))}`);
  const r = await lockedOnTheWay(p, hub, '/api/replies', () => click(p, SV('send')), 'for the two'); const kept = await p.eval(KEPT + '.includes("for the two")');
  return [r.ok && !kept && replies(hub).sort().join() === '1:for the two,3:for the two', { r, kept, sent: replies(hub) }];
});
def('SENT@move', 'locked after a message reached the other session: its old box holds only what stood there before', async ({ open, hub }) => {
  item(hub, { text: 'on its way' }); const p = await open('/', SET()); await openRow(p, 1); await typeReply(p, 'my own'); await p.waitFor('!!' + outOf('on its way'));
  await click(p, outOf('on its way') + '.querySelector(".pass-on")'); await p.waitFor('!!' + DLG); await click(p, DLG + '.querySelector(".later-pick button")');
  const r = await lockedOnTheWay(p, hub, '/reply', () => click(p, dlgSend), 'on its way'); const box = await p.eval('document.querySelector("#reply-text").value'), n = replies(hub).filter((x) => x.endsWith(':on its way')).length;
  return [r.ok && box === 'my own' && n === 1, { r, box, n, sent: replies(hub) }];
});
def('SENT@back', 'locked after a queued message was taken back at the hub: it is in its reply box after the code, under what stood there', async ({ open, hub }) => {
  item(hub, { text: 'take me back' }); const p = await open('/', SET()), T = 'document.querySelector("#panel-outbox .take")'; await openRow(p, 1); await typeReply(p, 'my own'); await p.waitFor('!!' + T);
  const r = await lockedOnTheWay(p, hub, '/cancel', () => click(p, T), 'take me back'); const box = await p.eval('document.querySelector("#reply-text").value');
  return [r.ok && box === 'my own\n\ntake me back' && !replies(hub).some((x) => x.endsWith('take me back')), { r, box, sent: replies(hub) }];
});
const A1 = (key) => `${cards}.find(c=>c.dataset.key==='${key}')`, ansOf = (key) => `((c)=>c?c.querySelector('textarea').value+'|'+[...c.querySelectorAll('.ask-choice')].map(b=>b.getAttribute('aria-pressed')).join():'none')(${A1(key)})`;
const typeAnswer = async (p, key, t) => { await p.waitFor('!!' + A1(key)); await p.eval(`${A1(key)}.querySelector('textarea').focus()`); await p.type(t); };
def('ANS@kept', 'a half-typed answer and its pick outlive a reload and a lock, go when answered and with the sign-in; one taken back is said', async ({ open, hub }) => {
  for (const [id, text] of [['aaaaa1', 'One?'], ['aaaaa2', 'Two?'], ['aaaaa3', 'Three?']]) addRow(hub, askRow(hub, id, { text }));
  const p = await open('/', { ...SET(), meant: ['board: ApiError: unauthorized'] }); await typeAnswer(p, 'aaaaa1', 'but dar'); await click(p, A1('aaaaa1') + '.querySelectorAll(".ask-choice")[1]'); await typeAnswer(p, 'aaaaa2', 'half of two'); await typeAnswer(p, 'aaaaa3', 'half of three');
  await p.goto('/'); await p.waitFor(cards + '.length===3'); const back = await p.eval(ansOf('aaaaa1')), able = await p.eval(`!${A1('aaaaa1')}.querySelector('.btn.primary').disabled`), local = await p.eval('Object.values(localStorage).join().includes("but dar")');
  await p.eval(`import('/js/lock.js').then(m=>m.lockNow())`); await p.waitFor(LOCKED); await sleep(300); const dark = await p.eval(`!(document.documentElement.outerHTML+${KEPT}).includes('but dar')`);
  await unlock(p, hub.code()); await p.waitFor(cards + '.length===3', 9000); const again = await p.eval(ansOf('aaaaa1'));
  await click(p, A1('aaaaa1') + '.querySelector(".btn.primary")'); await p.waitFor(cards + '.length===2'); const holds = await p.eval(HOLDS('but dar')), gone = !holds.length && await p.eval(`${KEPT}.includes('half of two')`);
  // taken back while the page was away: after the reload it is said all the same
  await p.goto('/devices.html'); addRow(hub, { do: 'withdraw', id: 'aaaaa2', at: Date.now() / 1000, session: hub.uid(1) }); await p.goto('/'); const told = await toastSays(p, '/took that question back/', 9000), less = await p.eval(`!${KEPT}.includes('half of two')&&${KEPT}.includes('half of three')`);
  await rule(p, { m: 'GET', has: '/api/sessions', status: 401, body: { error: 'unauthorized' } }); await p.waitFor('/login/.test(location.pathname)', 15000); const out = await p.eval(`!${KEPT}.includes('half of three')`);
  const a = answered(hub);
  return [back === 'but dar|false,true' && able && !local && dark && again === back && gone && told && less && out && a.length === 1 && a[0].choice === 2 && a[0].text === 'but dar', { back, able, local, dark, again, holds, gone, told, less, out, a }];
});
def('SENT@answer', 'locked after an answer to a question was saved: nothing of it comes back', async ({ open, hub }) => {
  addRow(hub, askRow(hub, 'aaaaa1')); addRow(hub, askRow(hub, 'aaaaa2', { text: 'Two?' })); const p = await open('/', SET()); await typeAnswer(p, 'aaaaa2', 'half of two'); await typeAnswer(p, 'aaaaa1', 'the blue');
  const r = await lockedOnTheWay(p, hub, '/answer', () => click(p, A1('aaaaa1') + '.querySelector(".btn.primary")'), 'the blue'); await p.waitFor(cards + '.length===1'); const kept = await p.eval(KEPT), two = await p.eval(ansOf('aaaaa2')), a = answered(hub);
  return [r.ok && !kept.includes('the blue') && two.startsWith('half of two|') && a.length === 1 && a[0].text === 'the blue', { r, two, kept, a }];
});
def('SENT@store', 'a text that went out is out of the page\'s storage the moment its box is empty: reply, operator, answer queue, several, moved', async ({ open, hub }) => {
  item(hub, { text: 'moved away' }); const out = {}, p = await open('/', SET());
  // waits until it is kept, sends, and looks in the same step in which the box is empty
  const sent = async (name, text, box, act) => { const kept = await p.waitFor(`${HOLDS(text)}.length`); await act();
    out[name] = [kept, await p.eval(`new Promise(r=>{const t=performance.now(),i=setInterval(()=>{if(!${box}.value.includes(${JSON.stringify(text)})){clearInterval(i);r(${HOLDS(text)}.join()||'none')}else if(performance.now()-t>6000){clearInterval(i);r('still in the box')}},4)})`)]; };
  await openRow(p, 1); await typeReply(p, 'a reply'); await sent('reply', 'a reply', 'document.querySelector("#reply-text")', () => p.eval('document.querySelector("#reply-form").requestSubmit()'));
  await askOpen(p); await p.type('an asking'); await sent('ask', 'an asking', 'document.querySelector("#ask-text")', () => p.eval('document.querySelector("#ask-form").requestSubmit()'));
  await p.waitFor('!!' + outOf('moved away')); await click(p, outOf('moved away') + '.querySelector(".pass-on")'); await p.waitFor('!!' + DLG); await click(p, DLG + '.querySelector(".later-pick button")');
  await rule(p, { m: 'POST', has: '/reply', hold: true, times: 1 }); await click(p, dlgSend); await p.waitFor('window.__net.held.length>0'); await sent('moved', 'moved away', 'document.querySelector("#reply-text")', () => p.eval('window.__net.free()')); await p.waitFor('!' + DLG);
  await p.goto('/'); await qOpen(p); await qShows(p, 32); await qSet(p, 'from the queue'); await sent('queue', 'from the queue', Q('text'), () => click(p, Q('send'))); await p.key('Escape'); await p.waitFor('!' + DLG);
  await p.goto('/'); await selecting(p); await click(p, row(1)); await click(p, row(3)); await p.eval(`{const n=${SV('text')};n.value='for both of them';n.dispatchEvent(new Event('input'))}`); await sent('several', 'for both of them', SV('text'), () => click(p, SV('send')));
  return [Object.keys(out).length === 5 && Object.values(out).every(([kept, left]) => kept === true && left === 'none'), out];
});
def('SAID', 'the window says when a size switch or a setting did not take, in the suite\'s words, and nothing when it was minimized', async ({ open }) => {
  const FS = 'Couldn’t switch to full screen', OUT = 'Couldn’t leave full screen', SIZE = 'Couldn’t change the window’s size', KEEP = 'This setting couldn’t be saved. It counts until you close the window.', out = {};
  const p = await open('/', { ...SET(), init: DESK(), meant: ['browser storage:'] }); await p.waitFor('!!document.querySelector("#wzoom")'); await sleep(300);
  const said = async (name, says, act) => { await p.eval(`{window.__w.says=${JSON.stringify(says)};window.__toasts=''}`); await act(); await sleep(1100); out[name] = (await p.eval('window.__toasts')).trim(); };
  const zoom = () => click(p, 'document.querySelector("#wzoom")'), full = () => click(p, 'document.querySelector("#wfull")');
  await said('zoom', { win_zoom: { ok: false } }, zoom); await said('zoomOff', { win_zoom: { ok: false, off: true } }, zoom); await said('zoomOk', {}, zoom);
  await said('full', { win_fullscreen: { ok: false } }, full); await said('fullOff', { win_fullscreen: { ok: false, off: true } }, full); await said('fullOk', {}, full);
  const fs = { ok: true, max: false, fullscreen: true, chrome: true, mini: false }; await p.eval(`window.__w.says={win_state:${JSON.stringify(fs)}};window.dispatchEvent(new Event('resize'))`); await p.waitFor('document.body.classList.contains("fs")'); await said('leave', { win_state: fs, win_fullscreen: { ok: false } }, full);
  await p.eval(`{const s=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(this===localStorage&&(k==='hub-settings'||k==='hub-theme'))throw new DOMException('full','QuotaExceededError');return s.call(this,k,v)}}`);
  await said('setting', {}, () => p.eval(`import('/js/util.js').then(m=>void m.saveSetting('compact',true))`)); await said('theme', {}, () => p.eval(`import('/js/util.js').then(m=>void m.setTheme('light'))`));
  const want = { zoom: SIZE, zoomOff: '', zoomOk: '', full: FS, fullOff: '', fullOk: '', leave: OUT, setting: KEEP, theme: KEEP };
  return [Object.keys(want).every((k) => out[k] === want[k]), out];
});
def('EDGE', 'a press on a sheet\'s own empty edge keeps it open, one beside it closes it', async ({ open, hub }) => {
  addRow(hub, askRow(hub, 'aaaaa1', { pictures: picsOf(hub, 1) })); const out = {};
  const see = async (p, name) => { await sleep(500); const b = await p.eval(`((r)=>[r.left,r.top,r.width,r.height])(${DLG}.getBoundingClientRect())`);
    const press = async (x, y) => { const on = await p.eval(`document.elementFromPoint(${x},${y})===${DLG}`); for (const type of ['mousePressed', 'mouseReleased']) await p.s('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); await sleep(400); return (on ? 'dialog ' : 'inside ') + (await p.eval('!!' + DLG) ? 'open' : 'shut'); };
    out[name] = [await press(b[0] + 3, b[1] + b[3] / 2), b[0] > 16 ? await press(b[0] - 12, b[1] + b[3] / 2) : 'no room']; if (await p.eval('!!' + DLG)) { await p.key('Escape'); await sleep(400); } };
  const p = await open('/', { ...SET(), width: 1280, height: 800 }); await p.waitFor(visible('.ask-pic-b'));
  await click(p, 'document.querySelector("#new-btn")'); await see(p, 'new'); await click(p, 'document.querySelector(".ask-pic-b")'); await see(p, 'picture'); await openAwayBox(p); await see(p, 'away'); await p.key('K', { modifiers: 10 }); await p.waitFor('!!' + DLG); await see(p, 'palette');
  const d = await open('/devices.html', { width: 1280, height: 800 }); await click(d, 'document.querySelector("#revoke-others")'); await d.waitFor('!!' + DLG); await see(d, 'confirm');
  return [Object.values(out).every(([a, b]) => a === 'dialog open' && (b === 'dialog shut' || b === 'no room')) && Object.keys(out).length === 5, out];
});
for (const [w, h, ts] of [[375, 740, 100], [375, 740, 140], [375, 560, 100], [768, 900, 100], [1280, 800, 100], [1280, 600, 140]]) def('TOAST@' + w + 'x' + h + '/' + ts, 'a notice never covers an open sheet\'s title or its buttons, and stays in the window', async ({ open, hub }) => {
  addRow(hub, askRow(hub, 'aaaaa1', { pictures: picsOf(hub, 1) })); const bad = [], p = await open('/', { ...SET({ textSize: ts }), width: w, height: h }); if (w < 600) await phone(p, w, h); await p.waitFor(visible('.ask-pic-b'));
  const see = async (name) => { await sleep(300); for (const t of ['Answer saved.', 'Not sent: the session is no longer running. The text is under "Replies for later", where it can be taken back or passed on.']) for (const before of [false, true]) {
    await p.eval(`import('/js/util.js').then(m=>{document.querySelectorAll('.toast').forEach(n=>n.remove());m.toast(${JSON.stringify(t)},'ok');if(${before})window.dispatchEvent(new Event('resize'))})`); await sleep(60);
    const r = await p.eval(`(()=>{const d=${DLG},B=(n)=>n.getBoundingClientRect(),t=B(document.querySelector('.toast')),hit=(n)=>{const r=B(n);return r.width&&r.left<t.right&&r.right>t.left&&r.top<t.bottom&&r.bottom>t.top},heads=[...d.querySelectorAll('.sheet-top h2,.sheet-top .btn,.queue-top .btn,.queue-head h2')].filter(n=>n.getClientRects().length);return {heads:heads.length,hit:heads.filter(hit).map(n=>n.id||n.textContent),in:t.left>=0&&t.right<=innerWidth&&t.top>=0&&t.bottom<=innerHeight,over:document.querySelector('#toasts').matches(':popover-open')}})()`);
    if (!r.heads || r.hit.length || !r.in || !r.over) bad.push([name, t.length, r]); } await p.key('Escape'); await sleep(300); };
  await click(p, 'document.querySelector("#new-btn")'); await p.waitFor('!!' + DLG); await see('new'); await qOpen(p); await see('queue'); await click(p, 'document.querySelector(".ask-pic-b")'); await p.waitFor('!!' + DLG); await see('picture');
  await p.eval(`import('/js/util.js').then(m=>{document.querySelectorAll('.toast').forEach(n=>n.remove());m.toast('Plain')})`); const plain = await p.eval(`(()=>{const t=document.querySelector('.toast').getBoundingClientRect();return Math.round(document.documentElement.clientWidth-t.right)+'/'+(document.querySelector('#toasts').style.top||'own')})()`);
  return [!bad.length && /^16\/\d/.test(plain), { bad: bad.slice(0, 4), n: bad.length, plain }];
});
for (const theme of ['dark', 'light']) def('BLUE@' + theme, 'white words on the blue can be read (4.5:1) in every accent, under the pointer too; lines and dots keep the lighter blue', async ({ open, hub }) => {
  addRow(hub, askRow(hub, 'aaaaa1')); const p = await open('/', { ...SET(), theme }); await openRow(p, 1); await typeReply(p, 'x'); await p.waitFor(visible('#tabs .tab-n b')); await p.eval('document.querySelector(".skip").style.left="0"'); const out = {};
  for (const a of ['', 'violet', 'pink', 'ocean', 'slate']) { await p.eval(a ? `document.documentElement.setAttribute('data-accent','${a}')` : 'document.documentElement.removeAttribute("data-accent")'); await sleep(350);
    const xy = await p.eval('((r)=>[r.left+r.width/2,r.top+r.height/2])(document.querySelector("#reply-form .btn.primary").getBoundingClientRect())'); await p.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 300 }); await sleep(250);
    const c = await p.eval(`(${CONTRAST})(['.skip','#reply-form .btn.primary','#tabs .tab-n b'])`); await p.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: xy[0], y: xy[1] }); await sleep(300); c.hover = (await p.eval(`(${CONTRAST})(['#reply-form .btn.primary'])`))['#reply-form .btn.primary']; out[a || 'blue'] = Object.values(c); }
  await p.eval('document.documentElement.removeAttribute("data-accent")'); const line = await p.eval('getComputedStyle(document.documentElement).getPropertyValue("--blue").trim()');
  return [Object.values(out).every((v) => v.length === 4 && v.every((x) => x >= 4.5)) && line === (theme === 'dark' ? '#4b76ff' : '#2f5bff'), { out, line }];
});

// ---------- 1.5.0: easier, more organized, more intuitive
const needKeys = '[...document.querySelectorAll("#accounts > .account.needs .session")].map(n=>n.dataset.key)';
const ASK_OPEN = 'document.querySelector("#explore").classList.contains("open")';
def('V1', 'a dialog that ends something starts on Cancel: Enter does nothing bad', async ({ open, hub }) => {
  const p = await open('/devices.html'); const n = hub.hub.devices.list().filter((d) => !d.revoked).length; await p.waitFor(visible('#revoke-others'));
  await click(p, 'document.querySelector("#revoke-others")'); await p.waitFor('!!document.querySelector("dialog.confirm[open]")'); await sleep(300); const on = await p.eval('document.activeElement.textContent');
  await p.key('Enter'); await p.waitFor('!document.querySelector("dialog.confirm[open]")'); await sleep(400); const after = hub.hub.devices.list().filter((d) => !d.revoked).length;
  return [on === 'Cancel' && n === after && n > 2, { on, n, after }];
});
def('V2', 'quick replies say which ones send at once and which only fill the box', async ({ open }) => {
  const p = await open('/', SET()); await openRow(p, 1); const say = (q) => p.eval(`(()=>{const n=document.querySelector('${q}');return n.querySelector('.quick-l').textContent+'|'+[...n.querySelectorAll('button')].map(b=>b.title.split(':')[0]).filter((x,i,a)=>a.indexOf(x)===i).join()})()`), panel = await say('#quick');
  await click(p, 'document.querySelector("#queue-btn")'); await p.waitFor('document.querySelector("#queue-dialog").open&&document.querySelectorAll("#queue-quick button").length>1'); const queue = await say('#queue-quick'); await p.key('Escape'); await p.waitFor('!document.querySelector("#queue-dialog").open');
  await selecting(p); await p.waitFor('document.querySelectorAll("#several-quick button").length>1'); const several = await say('#several-quick');
  return [/^Sends at once:\|Sends at once$/.test(panel) && /^Sends at once:\|Sends at once/.test(queue) && /^Puts into the box:\|Puts into the box$/.test(several), { panel, queue, several }];
});
def('V3', 'who needs you stands first, each once, with its account; its own card says how many are above; Answer is the blue button then', async ({ open, hub }) => {
  sess(hub, 3, { flag: 'needs_you' }); const p = await open('/', SET()), want = hub.state.list.filter((s) => s.flag === 'needs_you').map((s) => s.id).sort(), look = () => p.eval(`({first:document.querySelector('#accounts > .account').classList.contains('needs'),keys:${needKeys},once:[...document.querySelectorAll('.session')].map(n=>n.dataset.key),acct:[...document.querySelectorAll('.account.needs .session .acctn')].filter(n=>n.getClientRects().length).length,above:[...document.querySelectorAll('.abv')].filter(n=>n.getClientRects().length).map(n=>n.textContent),answer:document.querySelector('#queue-btn').textContent,blue:['queue-btn','new-btn'].filter(i=>document.getElementById(i).classList.contains('primary')).join(),counts:!!document.querySelector('#counts')})`);
  const a = await look(); hub.state.list = hub.state.list.map((s) => ({ ...s, flag: 'idle', need: null })); await p.waitFor('!document.querySelector(".account.needs")', 9000); const b = await look();
  return [a.first && a.keys.slice().sort().join() === want.join() && new Set(a.once).size === a.once.length && a.once.length === b.once.length + hub.state.list.filter((s) => s.parentId && want.includes(s.id)).length && b.once.every((k) => a.once.includes(k)) && a.acct === want.length && a.above.length === 2 && a.above.every((t) => /^\d+ (more )?above/.test(t)) && a.answer === 'Answer' + want.length && a.blue === 'queue-btn' && !a.counts && !b.first && !b.above.length && b.answer === 'Answer' && b.blue === 'new-btn', { ...a, keys: a.keys.length, once: a.once.length, want: want.length, b: { ...b, keys: 0, once: b.once.length } }];
});
def('V3@moves', 'a row goes up into "Needs you" when it asks and back into its account when it is answered; the open panel stays', async ({ open, hub }) => {
  hub.state.list = hub.state.list.map((s) => ({ ...s, flag: 'idle', need: null })); const p = await open('/', SET()); await openRow(p, 3); const at = () => p.eval(`(()=>{const n=[...document.querySelectorAll('.session')].filter(n=>n.dataset.key.endsWith('0003'));return n.length+':'+n.map(x=>x.closest('.account').classList.contains('needs')).join()+':'+(document.querySelector('.session.selected')||{dataset:{key:''}}).dataset.key.slice(-2)+':'+document.querySelector('#panel').hidden})()`);
  const a = await at(); sess(hub, 3, { flag: 'needs_you' }); await p.waitFor('!!document.querySelector(".account.needs")', 9000); await sleep(300); const b = await at(); sess(hub, 3, { flag: 'working' }); await p.waitFor('!document.querySelector(".account.needs")', 9000); await sleep(300); const c = await at();
  return [a === '1:false:03:false' && b === '1:true:03:false' && c === a, { a, b, c }];
});
def('V4', 'a row in peace: state, name, what it does, how long ago; the rest as small pictures with words in the tooltip, or the setting', async ({ open, hub }) => {
  hub.state.list = hub.state.list.map((s, i) => ({ ...s, flag: 'working', need: null, model: i === 2 ? 'claude-haiku-4-5' : 'claude-opus-5-6', contextTokens: i === 3 ? 200000 : 60000, title: 'Room ' + (i + 1), clash: i === 0 ? [{ file: 'src/a.js', with: [hub.uid(3)], at: Date.now() }] : [] }));
  const look = `(()=>{const S=(i)=>[...document.querySelectorAll('.session')].find(n=>n.dataset.key.endsWith('-'+String(i).padStart(12,'0'))),on=(n)=>!!n&&n.getClientRects().length>0&&getComputedStyle(n).clipPath==='none',R=(i)=>({calm:S(i).classList.contains('calm'),flag:on(S(i).querySelector('.flag .word')),title:S(i).querySelector('.title').textContent,act:on(S(i).querySelector('.act')),ago:on(S(i).querySelector('.ago')),model:on(S(i).querySelector('.model')),bar:on(S(i).querySelector('progress')),num:on(S(i).querySelector('.ctxnum')),link:on(S(i).querySelector('.xmark')),pic:!!S(i).querySelector('.xmark svg'),tip:S(i).querySelector('.xmark').title});return {plain:R(2),clash:R(1),odd:R(3),full:R(4)}})()`;
  const p = await open('/', SET()), a = await p.eval(look); await openSet(p); await click(p, `[...document.querySelectorAll('.set-row')].find(n=>/^Show everything in rows/.test(n.textContent)).querySelector('.sw')`); await sleep(300); await click(p, 'document.querySelector("#gear")'); await p.waitFor('!document.body.classList.contains("set-view")'); await sleep(400); const b = await p.eval(look);
  return [a.plain.calm && a.plain.flag && a.plain.title === 'Room 2' && a.plain.act && a.plain.ago && !a.plain.model && !a.plain.bar && !a.plain.num && !a.plain.link && a.clash.link && a.clash.pic && /src\/a\.js/.test(a.clash.tip) && a.odd.model && a.full.bar && !a.full.num && !b.plain.calm && b.plain.model && b.plain.bar && b.plain.num && b.clash.link, { a, b }];
});
def('V5', 'plain words: whether messages go out, and how to start the operator when they wait', async ({ open, hub }) => {
  const p = await open('/', SET()), pill = 'document.querySelector("#operator-status").innerText.replace(/\\s+/g," ").trim()', on = await p.eval(`${pill}+'|'+document.querySelector("#operator-status").title.split('\\n')[0]`);
  await p.eval(`(async()=>{const d=await(await fetch('/api/sessions')).json();d.operator={attached:false,lastSeenAt:Date.now()-9e5};window.__net.rules.push({m:'GET',has:'/api/sessions',status:200,body:d})})()`); await p.waitFor(`/^Messages wait/.test(${pill})`, 9000); const off = await p.eval(pill);
  await click(p, 'document.querySelector("#op-how")'); await p.waitFor('!!document.querySelector("dialog[open] .cmdbox")'); const how = await p.eval('document.querySelector("dialog[open]").innerText');
  return [/^● ?Messages go out\|The operator session is running, seen /.test(on) && /^○ ?Messages wait ?: the operator session isn't running\. ?How to start it$/.test(off) && /operator-brief\.md/.test(how) && /Copy/.test(how), { on, off, how }];
});
def('V6', 'one word for leaving: "Sign out", and "Sign out everything" for the whole hub', async ({ open }) => {
  const p = await open('/devices.html'); await p.waitFor(visible('#revoke-others')); const t = await p.eval(`document.body.innerText`), l = await open('/login.html', { cookie: false }), t2 = await l.eval('document.body.innerText');
  return [/Sign out everything/.test(t) && !/log ?out|lock hub/i.test(t + t2), { has: /Sign out everything/.test(t), old: (t + t2).match(/log ?out|lock hub/gi) }];
});
def('V7', '"Ask the operator" is a round button; a press or its key opens the bar, Esc and a press beside it close it, typed text and the chat keep it open', async ({ open }) => {
  const p = await open('/', { ...SET(), width: 1280, height: 800 }), st = () => p.eval(`(()=>{const x=document.querySelector('#explore').getBoundingClientRect(),b=document.querySelector('#ask-btn');return {open:${ASK_OPEN},w:Math.round(x.width),h:Math.round(x.height),right:Math.round(innerWidth-x.right),low:Math.round(innerHeight-x.bottom),at:document.activeElement.id,exp:b.getAttribute('aria-expanded'),text:${visible('#ask-text')},tip:b.title}})()`), a = await st();
  await click(p, 'document.querySelector("#ask-btn")'); await sleep(500); const b = await st(); await p.key('Escape'); await sleep(500); const c = await st(); await p.key('o'); await sleep(500); const d = await st();
  await p.type('half a question'); const beside = async () => { for (const type of ['mousePressed', 'mouseReleased']) await p.s('Input.dispatchMouseEvent', { type, x: 300, y: 130, button: 'left', clickCount: 1 }); await sleep(500); }; await beside(); const kept = await st(); await p.eval('(()=>{const n=document.querySelector("#ask-text");n.value="";n.dispatchEvent(new Event("input",{bubbles:true}))})()'); await beside(); const gone = await st();
  await click(p, 'document.querySelector("#ask-btn")'); await click(p, 'document.querySelector("#chat-toggle")'); await p.waitFor('document.querySelectorAll("#chat-log .msg").length>0'); await beside(); const chat = await st();
  return [!a.open && a.w === a.h && a.w >= 44 && a.w <= 56 && a.right < 40 && a.low < 40 && !a.text && /^Ask the operator/.test(a.tip) && b.open && b.text && b.at === 'ask-text' && b.exp === 'true' && !c.open && c.at === 'ask-btn' && c.exp === 'false' && d.open && kept.open && !gone.open && chat.open, { a, b, c, d, kept: kept.open, gone: gone.open, chat: chat.open }];
});
def('V8', 'two quiet head rows: selecting, families and saved views are in the View menu; on narrow windows the filters without a session are left out', async ({ open, hub }) => {
  hub.state.list = hub.state.list.map((s, i) => ({ ...s, flag: i % 2 ? 'idle' : 'working', need: null, contextTokens: 1000 })); const p = await open('/', { ...SET(), width: 1280 }); const chips = () => p.eval(`[...document.querySelectorAll('.chip')].filter(n=>n.getClientRects().length).map(n=>n.dataset.filter).join()`), wide = await chips();
  const inRow = await p.eval(`[...document.querySelectorAll('#subrow button:not(.chip),.ctrls button')].filter(n=>n.getClientRects().length).map(n=>n.id).join()`); await click(p, 'document.querySelector("#sort-btn")'); await p.waitFor('!!document.querySelector("#ddmenu.on")'); const menu = await p.eval('[...document.querySelectorAll("#ddmenu.on .ddi")].map(n=>n.lastChild.textContent).join("|")'); await p.key('Escape');
  const q = await open('/', { ...SET(), width: 900 }), narrow = await q.eval(`[...document.querySelectorAll('.chip')].filter(n=>n.getClientRects().length).map(n=>n.dataset.filter).join()`);
  return [/^all,needs,working,idle,stuck/.test(wide) && narrow === 'all,working,idle' && inRow === 'queue-btn,sort-btn,away-sw,past-btn,new-btn' && /Main and side sessions\|Select several…\|Replies for later.*\|Notes and reminders.*\|Save this view…/.test(menu), { wide, narrow, inRow, menu }];
});
def('V9', 'Away: first what to do before leaving, then how long, then the code and where it comes from; a question box is not answered in the queue, but leads there', async ({ open, hub }) => {
  hub.state.list = hub.state.list.map((s, i) => ({ ...s, flag: i === 1 ? 'needs_you' : 'idle', need: i === 1 ? 'box' : null, question: i === 1 ? 'Which one?' : undefined })); const p = await open('/', SET()); await p.waitFor(visible('#away'));
  await click(p, 'document.querySelector("#queue-btn")'); await p.waitFor('document.querySelector("#queue-dialog").open'); await p.waitFor(visible('#queue-away')); const says = await p.eval('document.querySelector("#queue-dialog").innerText'); await click(p, 'document.querySelector("#queue-away")'); await p.waitFor('document.querySelector("#away-dialog").open'); await sleep(300);
  const r = await p.eval(`(()=>{const T=(i)=>document.getElementById(i).getBoundingClientRect().top;return {order:['away-ready','away-until','away-code-from','away-code','away-go'].map(T),from:document.querySelector('#away-code-from').textContent,cmd:document.querySelector('#away-dialog .cmdbox code').textContent,at:document.activeElement.id}})()`);
  return [/own box/.test(says) && /Away mode/.test(says) && r.order.every((y, i, a) => !i || y > a[i - 1]) && /shown on the PC/.test(r.from) && r.cmd === 'npm run code', { ...r, says: says.slice(0, 400) }];
});
def('V10', 'a command stands in a box with Copy under a plain sentence; a stranger\'s sign-in page names the same command as before and nothing more', async ({ open, hub }) => {
  const p = await open('/login.html', { cookie: false }), t = await p.eval('document.body.innerText.replace(/\\s+/g," ")'), box = await p.eval('[...document.querySelectorAll(".cmdbox")].map(n=>n.querySelector("code").textContent+"|"+n.querySelector("button").textContent).join()');
  return [box === 'npm run code|Copy' && !/session|account|operator|D:\\\\|version/i.test(t), { box, t }];
});
def('V11', '"Send to another session…" looks like a small button with its picture', async ({ open }) => {
  const p = await open('/', SET()); await openRow(p, 1); await p.waitFor('!!document.querySelector("#msgs .msg-pass")'); const r = await p.eval(`(()=>{const n=document.querySelector('#msgs .msg-pass'),c=getComputedStyle(n),b=n.getBoundingClientRect(),m=n.closest('.msg').getBoundingClientRect();return {small:n.matches('.btn.small'),pic:!!n.querySelector('svg'),pad:parseFloat(c.paddingLeft),edge:c.boxShadow!=='none'||parseFloat(c.borderTopWidth)>0||c.backgroundColor!=='rgba(0, 0, 0, 0)'||c.backgroundImage!=='none',h:Math.round(b.height),in:b.right<=m.right+1,tip:n.title,text:n.textContent}})()`);
  return [r.small && r.pic && r.pad >= 6 && r.edge && r.h >= 22 && r.in && /^Send to another session/.test(r.text) && r.tip.length > 10, r];
});
def('V12', 'a right click on a row opens the same menu as its "..." button, and not the panel', async ({ open }) => {
  const p = await open('/', SET()), items = '[...document.querySelectorAll("#ddmenu.on .ddi")].map(n=>n.lastChild.textContent).join("|")'; await click(p, `${row(1)}.nextElementSibling`); await p.waitFor('!!document.querySelector("#ddmenu.on")'); const a = await p.eval(items); await p.key('Escape'); await p.waitFor('!document.querySelector("#ddmenu.on")');
  await p.eval(`${row(1)}.scrollIntoView({block:'center'})`); await sleep(200);
  const at = await p.eval(`(()=>{const r=${row(1)}.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`); for (const type of ['mousePressed', 'mouseReleased']) await p.s('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'right', clickCount: 1 }); const there = await p.waitFor('!!document.querySelector("#ddmenu.on")', 4000), b = await p.eval(items), panel = await p.eval('document.querySelector("#panel").hidden');
  return [there && a.length > 10 && a === b && panel, { a, b, panel }];
});
def('V13', '"Replies for later" and "Notes and reminders" are in the View menu with their number, and a notice that names them has "Show"', async ({ open, hub }) => {
  for (const i of [1, 3]) hub.hub.outbox.add({ type: 'reply', targetId: hub.uid(i), targetTitle: 'x', text: 'later ' + i, when: { at: Date.now() + 7200000 } }); const p = await open('/', SET()); await p.eval(`(async()=>{const c=(await (await fetch('/api/auth/state')).json()).csrfToken;await fetch('/api/sessions/${hub.uid(4)}/marks',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':c},body:JSON.stringify({note:'look here'})})})()`);
  const items = async () => { await click(p, 'document.querySelector("#sort-btn")'); await p.waitFor('!!document.querySelector("#ddmenu.on")'); const t = await p.eval('[...document.querySelectorAll("#ddmenu.on .ddi")].map(n=>n.lastChild.textContent).filter(t=>/^(Replies|Notes)/.test(t)).join("|")'); await p.key('Escape'); await sleep(200); return t; };
  let t = ''; for (let k = 0; k < 20 && t !== 'Replies for later (2)|Notes and reminders (1)'; k++) { t = await items(); await sleep(300); }
  await viewPick(p, '/^Replies for later/'); await p.waitFor('!!document.querySelector("dialog[open]")'); const list = await p.eval('/later 1[\\s\\S]*later 3|later 3[\\s\\S]*later 1/.test(document.querySelector("dialog[open]").innerText)'); await p.key('Escape'); await p.waitFor('!document.querySelector("dialog[open]")');
  await typed(p, 8, 'never'); await later(p, '/^In 15 minutes/'); await p.waitFor(`/Waits until/.test(${outText})`); await shut(p); // (one that was written in the page: the hub then looks at the times)
  hub.state.list = hub.state.list.filter((s) => num(s.id) !== 8); hub.hub.outbox.items.find((i) => i.text === 'never').when.at = Date.now() + 200;
  await p.waitFor('!!document.querySelector(".toast.has-btn")', 25000); const toast = await p.eval('(document.querySelector(".toast.has-btn")||{}).textContent||""'); await click(p, '[...document.querySelectorAll(".toast button")].find(b=>b.textContent==="Show")'); const shown = await p.waitFor('!!document.querySelector("dialog[open]")&&/never/.test(document.querySelector("dialog[open]").innerText)', 4000);
  return [t === 'Replies for later (2)|Notes and reminders (1)' && list && /^Not sent to .*Replies for later.*Show$/.test(toast) && shown, { t, list, toast, shown }];
});
for (const [w, h, ts] of [[1280, 800, 100], [375, 800, 100], [1280, 800, 140]]) def('V14@' + w + '/' + ts, 'the panel\'s head: the project first with its account, under it the model and how full it is', async ({ open }) => {
  const p = await open('/', { ...SET({ textSize: ts }), width: w, height: h }); await openRow(p, 1); await sleep(400); const r = await p.eval(`(()=>{const s=document.querySelector('#panel-sub'),[a,,b]=s.children,R=(n)=>n.getBoundingClientRect(),h=R(document.querySelector('.panel-head'));return {a:a.textContent,b:b.textContent,two:R(b).top>=R(a).bottom-2,cut:[a,b].some(n=>n.scrollWidth>n.clientWidth+1),in:R(b).right<=h.right&&R(a).right<=h.right,tip:s.title,all:s.textContent}})()`);
  return [r.a === 'project 0 · Main account' && /^Opus · \S+\/240k$/.test(r.b) && r.two && !r.cut && r.in && r.all === r.a + ' · ' + r.b && r.tip === r.all, r];
});
for (const [w, h, ts] of [[1280, 800, 140], [375, 800, 140], [1280, 600, 100], [375, 600, 100]]) def('V14@fold' + w + 'x' + h + '/' + ts, 'the folded line is a row of small buttons, two lines at most and whole; a press on Files opens its list, one on "+2" shows all parts', async ({ open, hub }) => {
  RUNNING(hub); hub.state.list = hub.state.list.map((s, i) => (i !== 2 ? s : { ...s, clash: [{ file: 'src/a.js', with: [hub.uid(4), hub.uid(5)], at: Date.now() }] })); const p = await open('/', { ...SET({ textSize: ts }), width: w, height: h }); await openRow(p, 3); await p.waitFor('!document.querySelector("#panel-work").hidden&&document.querySelectorAll("#about-toggle .pc").length>2'); await sleep(400);
  const r = await p.eval(`(()=>{const b=document.querySelector('#about-toggle'),B=b.getBoundingClientRect(),P=[...b.querySelectorAll('.pc')].map(n=>n.getBoundingClientRect());return {t:[...b.querySelectorAll('.pc')].map(n=>n.textContent),tip:b.title,lines:new Set(P.map(r=>Math.round(r.top))).size,in:P.every(r=>r.left>=B.left-1&&r.right<=B.right+1&&r.top>=B.top-1&&r.bottom<=B.bottom+1)}})()`);
  const own = await p.eval('!!document.querySelector("#about-toggle .pc[data-go=files-toggle]")'); await click(p, own ? 'document.querySelector("#about-toggle .pc[data-go=files-toggle]")' : '[...document.querySelectorAll("#about-toggle .pc")].at(-1)'); await sleep(400);
  if (!own) { await click(p, 'document.querySelector("#files-toggle")'); await sleep(400); } const files = (own || /^\+\d$/.test(r.t.at(-1))) && await p.eval(visible('#work-files'));
  return [r.t.length > 2 && r.lines <= 2 && r.in && /2 sessions change the same file/.test(r.tip) && !/in its way/.test(r.tip) && files, { ...r, files }];
});
def('V15', 'a sign-in warning is an orange pill like the others, with its text and its way to Devices as before', async ({ open }) => {
  const p = await open('/', SET({ usageAlert: 0 })); await asHealth(p, { restart: null, operator: null, readings: null, signin: { wrongCodes: 6, newDevices: 0, desktop: 0, logBroken: false, lastAt: 1000 } }); await p.waitFor(visible('#health'), 9000); await sleep(300);
  const r = await p.eval(`(()=>{const n=document.querySelector('#health'),c=getComputedStyle(n);return {text:n.innerText,r:parseFloat(c.borderTopLeftRadius),h:n.getBoundingClientRect().height,bg:c.backgroundColor,warn:(()=>{const i=document.createElement('i');i.style.background='var(--warnbg)';document.body.append(i);const v=getComputedStyle(i).backgroundColor;i.remove();return v})()}})()`);
  return [r.bg === r.warn && r.bg !== 'rgba(0, 0, 0, 0)' && r.r >= 12 && r.h < 48 && /6/.test(r.text), r];
});
for (const w of [1280, 1000, 768]) def('V16@' + w, 'a notice does not lie on History, View, Answer or New session', async ({ open }) => {
  const p = await open('/', { ...SET(), width: w, height: 800 }); await p.eval(`import('/js/util.js').then(m=>{m.toast('Short.','ok');m.toast('Not sent: the session is no longer running. The text is under "Replies for later", where it can be copied.','error')})`); await sleep(700);
  const r = await p.eval(`(()=>{const T=[...document.querySelectorAll('#toasts .toast')].map(n=>n.getBoundingClientRect());return {n:T.length,on:['past-btn','sort-btn','queue-btn','new-btn'].filter(i=>{const b=document.getElementById(i).getBoundingClientRect();return T.some(t=>t.left<b.right&&t.right>b.left&&t.top<b.bottom&&t.bottom>b.top)})}})()`);
  return [r.n === 2 && !r.on.length, r];
});
def('V17', 'an empty Board says so first, with New session, and shows no empty cards; Settings in a browser has no Window card and no "Read aloud" without a voice', async ({ open, hub }) => {
  hub.state.list = []; const p = await open('/', { ...SET(), ready: 'document.querySelector("#empty").getClientRects().length>0', init: ';speechSynthesis.getVoices=()=>[];' }); const r = await p.eval(`({text:document.querySelector('#empty').innerText.replace(/\\s+/g,' ').trim(),cards:[...document.querySelectorAll('#accounts .account')].filter(n=>n.getClientRects().length).length})`);
  await click(p, 'document.querySelector("#empty-new")'); await p.waitFor('!!document.querySelector("dialog[open]")'); await p.key('Escape'); await p.waitFor('!document.querySelector("dialog[open]")'); await openSet(p); const s = await p.eval(`({heads:[...document.querySelectorAll('.set-card h2,.set-card h3')].filter(n=>n.getClientRects().length).map(n=>n.textContent).join('|'),aloud:/read aloud/i.test(document.querySelector('.setview').innerText)})`);
  return [/^No Claude session is running\. New session$/.test(r.text) && r.cards === 0 && !/Window/.test(s.heads) && !s.aloud, { ...r, ...s }];
});

// small display faults of 1.5.0 before it went live
for (const [w, h] of [[1920, 1080], [1280, 1000]]) def('V18@' + w, 'who changes the same file stands whole in the panel; many of them scroll in a quarter of the window, and the messages keep their room', async ({ open, hub }) => {
  const clash = (...ids) => sess(hub, 3, { flag: 'working', need: null, stopped: null, double: null, tools: null, project: 'Northwind Harbor Trading Company Inventory and Quest Replication Rework', title: 'Rework the whole inventory replication layer so every remote validates its arguments', clash: [{ file: 'src/shop.js', with: ids.map(hub.uid), at: Date.now() }] });
  const look = `(()=>{const n=document.querySelector('#panel-links');return {n:n.children.length,h:n.clientHeight,all:n.scrollHeight,clear:Math.round(document.querySelector('.msgs-bar').getBoundingClientRect().top-n.getBoundingClientRect().bottom),msgs:${MSGROOM}}})()`, out = [];
  for (const ids of [[1], [1, 4, 5, 6, 7, 8, 9, 10]]) { clash(...ids); const p = await open('/', { ...SET(), width: w, height: h }); await openRow(p, 3); await p.waitFor(visible('#panel-links')); await sleep(400); out.push(await p.eval(look)); }
  const [one, many] = out;
  return [out.every((x) => x.clear >= 0) && one.n === 1 && one.h >= 40 && one.all <= one.h && one.msgs >= 33 && many.n === 8 && many.all > many.h && Math.abs(many.h - h * 0.26) < 2 && many.msgs >= 14, out];
});
for (const [w, theme] of [[1280, 'dark'], [390, 'light']]) def('V19@' + w, 'the focus of "Ask the operator" goes round its whole row in the row\'s own shape; with the next key it goes on to the next control', async ({ open }) => {
  const p = await open('/', { ...SET(), width: w, height: 844, theme }); await askOpen(p); await sleep(300);
  const ring = `(()=>{const o=(n)=>{const c=getComputedStyle(n);return c.outlineStyle==='none'?0:parseFloat(c.outlineWidth)},x=document.querySelector('#ask-form'),c=getComputedStyle(x),a=document.activeElement,i=document.createElement('i');i.style.color='var(--ring)';document.body.append(i);const want=getComputedStyle(i).color;i.remove();return {at:a.id||a.textContent,own:o(a),row:o(x),ring:c.outlineColor===want,round:parseFloat(c.borderTopLeftRadius)}})()`;
  const text = await p.eval(ring); await p.key('Tab'); const next = await p.eval(ring);
  return [text.at === 'ask-text' && text.own === 0 && text.row === 2 && text.ring && text.round >= 12 && next.at !== 'ask-text' && next.own === 2 && next.row === 0, { text, next }];
});
def('V20', 'the words in "Ask the operator" are whole in every width, also beside an open panel; the long ones where they fit', async ({ open }) => {
  const p = await open('/', { ...SET(), width: 1280, height: 844 }); await askOpen(p); const out = [];
  const look = `(()=>{const t=document.querySelector('#ask-text'),c=getComputedStyle(t),s=document.createElement('span');s.style.cssText='position:absolute;white-space:pre;letter-spacing:'+c.letterSpacing;s.style.fontWeight=c.fontWeight;s.style.fontSize=c.fontSize;s.style.fontFamily=c.fontFamily;s.textContent=t.placeholder;document.body.append(s);const w=s.getBoundingClientRect().width;s.remove();return {words:t.placeholder,need:Math.ceil(w),room:t.clientWidth}})()`;
  const see = async (w) => { await p.viewport(w, 844); await sleep(150); out.push({ w, ...await p.eval(look) }); };
  for (const w of [1280, 320, 375, 390, 410, 430, 480, 768]) await see(w);
  await p.viewport(1280, 844); await openRow(p, 1); for (const w of [1280, 900, 940]) await see(w);
  return [out.every((x) => x.need <= x.room) && out[0].words === 'Ask the operator, or tell it what to do…' && out[2].words !== out[0].words && out[7].words === out[0].words, out];
});
for (const [h, ts] of [[560, 140], [440, 100]]) def('V21@390x' + h + '/' + ts, 'on a phone the folded reply box is as high as a finger needs, has no scrollbar while it is empty, and stays one line with a long draft', async ({ open, hub }) => {
  RUNNING(hub); const p = await open('/', { ...SET({ textSize: ts }), width: 390, height: h }); await phone(p, 390, h); await openRow(p, 3); await sleep(500);
  const look = `(()=>{const t=document.querySelector('#reply-text'),b=document.querySelector('#reply-form [type=submit]').getBoundingClientRect(),r=t.getBoundingClientRect(),z=t.currentCSSZoom;return {slim:document.querySelector('#panel').matches('.tight.slim:not(.writing)'),h:+(r.height/z).toFixed(1),send:+(b.height/z).toFixed(1),over:t.scrollHeight-t.clientHeight,form:document.querySelector('#reply-form').offsetHeight}})()`, empty = await p.eval(look);
  await p.eval(`{const t=document.querySelector('#reply-text');t.value='One more line of it. '.repeat(20);t.dispatchEvent(new Event('input',{bubbles:true}))}`); await sleep(200); const long = await p.eval(look);
  return [empty.slim && empty.over <= 0 && empty.h >= 43.9 && Math.abs(empty.h - empty.send) < 1 && long.slim && long.h === empty.h && long.form === empty.form, { empty, long }];
});
for (const [w, ts] of [[1280, 140], [390, 140], [375, 140]]) def('V22@' + w + '/' + ts, 'the folded line keeps whole words when a poll brings it more than it was fitted for: no "…" in place of a part, all of them in the tooltip, the same height', async ({ open, hub }) => {
  sess(hub, 5, { flag: 'working', need: null, stopped: null, clash: null, double: null, tools: null, marks: {}, contextTokens: 20000, plan: { done: 3, total: 7, current: 'running the tests' } }); hub.state.steps = Array.from({ length: 7 }, (_, i) => ({ text: 'Step ' + i, status: i < 3 ? 'completed' : 'pending' }));
  const p = await open('/', { ...SET({ textSize: ts }), width: w, height: 800 }); await openRow(p, 5); await p.waitFor('/3.7 steps/.test(document.querySelector("#about-toggle").title)'); await sleep(300);
  const look = `(()=>{const b=document.querySelector('#about-toggle'),B=b.getBoundingClientRect(),c=getComputedStyle(b);return {t:[...b.querySelectorAll('.pc')].map(n=>n.textContent),tip:b.title,h:b.offsetHeight,over:b.scrollWidth-b.clientWidth,down:b.scrollHeight-b.clientHeight,in:[...b.querySelectorAll('.pc')].every(n=>{const r=n.getBoundingClientRect();return r.right<=B.right+1&&r.bottom<=B.bottom+1&&n.scrollWidth<=n.clientWidth+1})}})()`, was = await p.eval(look);
  for (let i = 0; i < 3; i++) hub.hub.outbox.add({ type: 'reply', targetId: hub.uid(5), targetTitle: 'x', text: 'Go on ' + i, cwd: 'D:\\x', model: null });
  await p.waitFor('/3 replies wait/.test(document.querySelector("#about-toggle").title)', 15000); await sleep(200); const now = await p.eval(look);
  return [was.in && now.in && now.over <= 1 && now.down <= 1 && now.h === was.h && /^3.7/.test(now.t[0]) && /steps.*3 replies wait/.test(now.tip), { was, now }];
});
for (const [w, h] of [[1264, 712], [1280, 800]]) def('V23@' + w, 'Usage with the largest text: an account\'s name, a limit\'s name, when it resets and how old its figure is are whole; "Likely full now" is one line; five identical tiles in view', async ({ open }) => {
  const body = PLANS(), iso = (x) => new Date(Date.now() + x * 3600000).toISOString(), A = body.accounts; A[0].label = 'Main account'; A[0].estimates = { '5-hour': { state: 'likely_full', hitAt: iso(-0.2), readAt: iso(-0.5), sinceAt: iso(-3), basis: 'recent', perHour: 4 } };
  A[1].windows.push({ label: 'Weekly · Fable', percentUsed: 83.7, resetsAt: iso(23.9), older: true, readAt: iso(-22.5) }); A[2].windows.push({ label: 'Weekly · Fable', percentUsed: 71, resetsAt: iso(47.9), older: true, readAt: iso(-22.5) });
  const p = await open('/usage.html', { ...SET({ textSize: 140 }), width: w, height: h, init: usageInit(body) + (w === 1264 ? DESK() : '') }); await p.waitFor('document.querySelectorAll(".utile").length===5'); await sleep(500); const t = await p.eval(TILES140);
  const r = await p.eval(`(()=>{const s=document.querySelector('#soonest'),g=document.createRange();g.selectNodeContents(s);const old=[...document.querySelectorAll('.utile .mold')].filter(n=>n.textContent);return {cut:[...document.querySelectorAll('.utile :is(.uname,.ml,.mold,.mv > span,.mest,.mest2)')].filter(n=>n.scrollWidth>n.clientWidth).map(n=>[n.textContent,n.scrollWidth,n.clientWidth]),pill:s.textContent,lines:new Set([...g.getClientRects()].filter(x=>x.width>1).map(x=>Math.round(x.bottom/8))).size,pillCut:s.scrollWidth>s.clientWidth,old:old.map(n=>n.textContent),apart:old.every(n=>n.getBoundingClientRect().left>=n.previousElementSibling.getBoundingClientRect().right)}})()`);
  return [!r.cut.length && r.pill === 'Likely full now: Main account, 5-hour limit' && r.lines === 1 && !r.pillCut && r.old.join() === 'from 22h ago,from 22h ago' && r.apart && t.n === 5 && t.tops === 1 && t.sizes === 1 && t.rows === 1 && t.spare >= 0 && t.scrolls <= 0, { ...r, sizes: t.sizes, rows: t.rows, spare: t.spare, scrolls: t.scrolls }];
});
for (const [w, ts] of [[390, 140], [375, 140], [390, 100]]) def('V24@' + w + '/' + ts, 'on a phone how long ago stands beside every pill, whatever the pill says; short of room it says "23m", never half a word', async ({ open, hub }) => {
  const needs = ['question', 'box', 'prompt', 'slow', 'limit', 'error'], at = Date.now() - 23.5 * 60000; hub.state.list = hub.state.list.slice(0, 8).map((s, i) => ({ ...s, lastActivityAt: at, answeredAt: at, clash: null, double: null, tools: null, marks: {}, parentId: null, plan: null, stopped: i === 4 || i === 5 ? { kind: needs[i], at } : null, flag: i < 4 ? 'needs_you' : 'idle', need: i < 4 ? needs[i] : null, question: 'Which?' }));
  const p = await open('/', { ...SET({ textSize: ts }), width: w, height: 844 }); await phone(p, w, 844); await sleep(400);
  const r = await p.eval(`[...document.querySelectorAll('.session')].filter(n=>n.getClientRects().length).map(n=>{const a=n.querySelector('.ago'),f=n.querySelector('.flag').getBoundingClientRect(),A=a.getBoundingClientRect(),t=a.firstChild,g=document.createRange(),q=(i,j)=>{g.setStart(t,i);g.setEnd(t,j);const r=g.getBoundingClientRect();return r.top<A.bottom-2&&r.bottom>A.top+2?(r.left>=A.left-1&&r.right<=A.right+1?'whole':'cut'):'away'},k=t.data.indexOf(' ');return {pill:n.querySelector('.flag').textContent,says:t.data,line:Math.abs((A.top+A.bottom-f.top-f.bottom)/2)<4&&A.left>=f.right,n:q(0,k),ago:q(k+1,t.data.length)}})`);
  return [r.length === 8 && r.every((x) => /^2[34]m ago$/.test(x.says) && x.line && x.n === 'whole' && x.ago !== 'cut') && (ts !== 100 || r.every((x) => x.ago === 'whole')), r];
});
for (const [w, h] of [[1280, 800], [390, 844]]) def('V25@' + w, 'the sign-in page: clear room between the logo and the first field, more than between two fields', async ({ open }) => {
  const p = await open('/login.html', { ...SET(), width: w, height: h, cookie: false }); const r = await p.eval(`(()=>{const R=(s)=>document.querySelector(s).getBoundingClientRect(),a=R('label[for=code]');return {logo:Math.round(a.top-R('.oaw').bottom),fields:Math.round(R('label[for=device]').top-R('#code').bottom),card:R('#card').bottom<=innerHeight}})()`);
  return [r.logo > r.fields && r.logo >= 16 && r.card, r];
});

const only = process.argv[2] ? process.argv[2].split(',') : null;
const names = Object.keys(C).filter((k) => !only || only.includes(k) || only.includes(k.split(/[@ ]/)[0]));
// Three lanes, each a process of its own with its own browser and hubs: a starting hub blocks its whole process.
if (!process.env.HUB_UI_LANE) {
  console.log('Code under test: ' + CODE);
  const bad = [];
  let next = 0, done = 0, good = 0;
  await Promise.all([0, 1, 2].slice(0, names.length).map((n) => new Promise((end) => {
    const kid = fork(fileURLToPath(import.meta.url), { env: { ...process.env, HUB_UI_LANE: String(n) } });
    let on = null;
    kid.on('message', (m) => {
      if (m.line) { done++; on = null; if (m.ok) good++; else bad.push(m.id); console.log(m.line); }
      kid.send({ id: on = names[next++] || null }, () => {});
    });
    kid.on('exit', (code) => { if (on) { bad.push(on); console.log('FAIL  ' + on + '  its lane ended, code ' + code); } end(); });
  })));
  const missed = names.length - done;
  console.log(good + ' of ' + names.length + ' ok' + (bad.length ? '; failed: ' + bad.join(', ') : '') + (missed ? '; not finished: ' + missed : ''));
  process.exit(bad.length || missed ? 1 : 0);
}
const br = await startBrowser();
process.on('disconnect', () => { br.close().finally(() => process.exit(1)); }); // the run was stopped: no browser stays
const ask = (m) => new Promise((r) => { process.once('message', (a) => r(a.id)); process.send(m); });
async function lane() {
  for (let id = await ask({}); id;) {
    const c = C[id];
    const hub = await startHub({ prompts: false });
    const pages = [];
    let ok = false, info;
    try {
      [ok, info] = await c.fn({ hub, br, open: async (path, o = {}) => {
        const p = await openPage(br, hub, { height: 900, ...o, init: NET + (o.init || '') });
        pages.push(p);
        p.meant.push(...(o.meant || []));
        await p.goto(path, { ready: o.ready });
        return p;
      } });
    } catch (e) { info = 'ERROR ' + e.message; }
    // what the page said: only what a check brings about on purpose and names (`meant`: how the line starts), and that must come
    const logs = pages.flatMap((p) => [...p.logs.filter((x) => !p.meant.some((m) => x.startsWith(m))), ...p.meant.filter((m) => !p.logs.some((x) => x.startsWith(m))).map((m) => 'never said: ' + m)]);
    if (logs.length) { ok = false; info = { page: logs.slice(0, 2), info }; }
    for (const p of pages) await closePage(br, p).catch((e) => console.error('page not closed: ' + e.message));
    await hub.stop();
    id = await ask({ id, ok, line: (ok ? 'ok    ' : 'FAIL  ') + id.padEnd(12) + c.what + '  ' + JSON.stringify(info).slice(0, ok ? 260 : 900) });
  }
}
try { await lane(); } finally { await br.close(); }
process.exit(0);
