import { request, requireAuth, authState, friendly, forget } from './api.js';
import { rights } from './role.js';
import { lockNow } from './lock.js';
import { minOptions } from './stuck.js';
import { el, clock, ago, guessDevice, say, morphList, sameNodes, openWhole, toast, confirmBox, command, viewMain, onView, currentView, afterScreen, screenRest, viewDrawn, setText, setHidden, setProp, commandBoxes } from './util.js';
import { fault } from './fault.js';

// this page's nodes, looked up inside its own view: the board and the log may share this document (util.js views)
const ROOT = viewMain('devices');
const $ = (id) => ROOT.querySelector('#' + id);
let canControl = false;
let devices = [];
let editing = null;
let lockArmed = null;

// #dev-status is the page's own line for a list that will not load; what an action did is a toast (Overarch OA.toast)
// one plain sentence per role, on every card
const ROLE = {
  control: ['Control', 'May do everything: send, start sessions, Away mode, devices and the security log.'],
  answer: ['May answer', 'May reply to sessions, take a reply back, pin, name and note them, and answer their prompts and questions while Away mode is on. It starts nothing and changes no device.'],
  view: ['View only', 'May look at everything but the security log, and send nothing.'],
};
const roleOf = (d) => (ROLE[d.role] ? d.role : 'view');
const LOCK_MINS = [1, 2, 5, 10, 15, 30, 60, 120, 240];
const status = (m, err) => say($('dev-status'), m, err);

async function act(path, body, done, ok) {
  try {
    const r = await request('POST', path, body);
    if (ok) ok();
    if (done) toast(done(r), 'ok');
    await load();
    return r;
  } catch (e) {
    toast(friendly(e), 'error');
    render(); // the controls show what is true again (a refused role change left the new role in its menu)
    return null;
  }
}
// what this device may do (role.js; its role can be changed here or on another device)
function applyRole() {
  canControl = rights().canControl;
  for (const n of ROOT.querySelectorAll('[data-send]')) if (n.id !== 'revoke-others') setProp(n, 'disabled', !canControl);
}

function fact(label, value, title) {
  return [el('dt', { text: label }), el('dd', { text: value, title })];
}
// "Last seen 4m ago", the full date on hover; the words move on by themselves (Overarch's phone list)
function seen(t) {
  return [el('dt', { text: 'Last seen' }), el('dd', { class: 'ago', 'data-at': String(t || ''), text: ago(t), title: clock(t) })];
}

function card(d) {
  const nameBox = editing === d.id
    ? el('form', { class: 'rename', on: { submit: (e) => {
        e.preventDefault();
        const name = e.target.elements.name.value.trim();
        // the field closes once the name is saved; a refused one stays there to try again
        if (name) act('/api/devices/' + encodeURIComponent(d.id), { name }, () => 'Renamed.', () => { if (editing === d.id) editing = null; });
        else { editing = null; render(); }
      } } },
      el('label', { class: 'sr', for: 'rename-' + d.id, text: 'Device name' }),
      el('input', { id: 'rename-' + d.id, name: 'name', type: 'text', maxlength: 40, value: d.name, required: true,
        on: { keydown: (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); editing = null; render(); } } } }),
      el('button', { class: 'btn primary', type: 'submit', text: 'Save' }),
      el('button', { class: 'btn', type: 'button', text: 'Cancel', on: { click: () => { editing = null; render(); } } }))
    : el('h2', { class: 'dev-name', text: d.name || 'Unnamed device' });

  const roleSel = el('select', { id: 'role-' + d.id, 'data-k': 'role', disabled: !canControl, on: { change: (e) => act('/api/devices/' + encodeURIComponent(d.id), { role: e.target.value }, () => 'Role changed.') } },
    Object.entries(ROLE).map(([v, [t]]) => el('option', { value: v, text: t })));
  roleSel.value = roleOf(d);
  // the screen lock (G35): not for the hub's own window, and an older hub has none
  const lockSel = d.desktop || d.lockMinutes === undefined ? null : el('select', { id: 'lockmin-' + d.id, 'data-k': 'lockmin', disabled: !canControl,
    on: { change: (e) => act('/api/devices/' + encodeURIComponent(d.id), { lockMinutes: e.target.value ? Number(e.target.value) : null }, () => 'Screen lock changed.') } });
  if (lockSel) minOptions(lockSel, d.lockMinutes, 'Never', LOCK_MINS);

  const actions = el('div', { class: 'actions' },
    editing === d.id ? null : el('button', { class: 'btn', type: 'button', 'data-k': 'rename', disabled: !canControl, text: 'Rename', on: { click: () => { editing = d.id; render(); } } }),
    el('label', { class: 'inline', for: 'role-' + d.id }, 'Role ', roleSel),
    lockSel ? el('label', { class: 'inline', for: 'lockmin-' + d.id, title: 'Its screen locks after this long without use and asks for a sign-in code' }, 'Lock after ', lockSel) : null,
    d.current && lockSel ? el('button', { class: 'btn', type: 'button', 'data-k': 'locknow', text: 'Lock this screen', on: { click: lockNow } }) : null,
    d.pending ? el('button', { class: 'btn primary', type: 'button', disabled: !canControl, text: 'Approve', on: { click: () => act('/api/devices/' + encodeURIComponent(d.id) + '/approve', {}, () => 'Approved.') } }) : null,
    el('button', { class: 'btn', type: 'button', 'data-k': 'logout', disabled: !canControl && !d.current, text: d.current ? 'Sign out (this device)' : 'Sign out',
      on: { click: async () => {
        const go = await confirmBox(d.current
          ? { title: 'Sign out this device?', text: 'You will need a new code to sign in here again.', ok: 'Sign out', danger: true }
          : { title: 'Sign out ' + (d.name || 'this device') + '?', text: 'It will need a new code to sign in again.', ok: 'Sign out', danger: true });
        if (!go) return;
        const r = await act('/api/devices/' + encodeURIComponent(d.id) + '/revoke', {}, () => 'Signed out ' + (d.name || 'device') + '.');
        if (d.current && r !== null) { forget(); location.assign('/login.html'); }
      } } }));

  return el('article', { class: 'dev card span6 m12', 'data-key': d.id, 'data-current': d.current ? 'true' : 'false', 'data-pending': d.pending ? 'true' : 'false' },
    el('div', { class: 'dev-head' }, nameBox,
      el('span', { class: 'dev-badges' },
        el('span', { class: 'badge', text: ROLE[roleOf(d)][0] }),
        d.current ? el('span', { class: 'badge accent', text: 'This device' }) : null,
        d.locked ? el('span', { class: 'badge', text: 'Locked' }) : null,
        d.pending ? el('span', { class: 'badge warn', text: 'Pending approval' }) : null)),
    el('p', { class: 'dev-may', text: ROLE[roleOf(d)][1] }),
    el('dl', { class: 'facts' },
      fact('Created', clock(d.createdAt)), seen(d.lastSeenAt),
      fact('Last address', d.lastIp || '—'), fact('Browser', guessDevice(d.userAgent || ''), d.userAgent || ''),
      el('dt', { text: 'Expires' }), el('dd', { class: 'exp', text: clock(d.expiresAt) })),
    actions);
}

function render() {
  const list = $('list');
  // a rebuilt card keeps the keyboard where it was, and a name being typed is not thrown away by a re-read
  const a = document.activeElement, inCard = a && a.closest && a.closest('.dev');
  const spot = inCard ? { key: inCard.dataset.key, k: a.dataset.k } : null;
  const typed = editing && $('rename-' + editing) ? $('rename-' + editing).value : null;
  // a renamed card warps to its new size where it stands; a signed-out one squeezes away into its neighbour
  const cards = devices.map(card);
  // a re-read that brings the same cards touches nothing (they are not rebuilt; a rename box keeps its focus); this
  // device's "last seen" and "Expires" move on with every read: only those words change, in place
  if (editing || !sameNodes(list, cards, 'dd.ago, dd.exp')) morphList(list, '.dev', (n) => n.dataset.key, () => list.replaceChildren(...cards));
  setText($('dev-empty'), 'No devices yet.');
  setHidden($('dev-empty'), devices.length > 0);
  // nobody to sign out while this is the only device (a view-only device has it off anyway)
  setProp($('revoke-others'), 'disabled', !!(!canControl || !devices.some((d) => !d.current)));
  if (editing) {
    const i = $('rename-' + editing);
    if (i && typed !== null) { i.value = typed; if (spot) i.focus({ preventScroll: true }); }
    else if (i) { i.focus(); i.select(); }
  } else if (spot && !document.querySelector('dialog[open]') && (!document.activeElement || document.activeElement === document.body)) {
    const c = [...list.children].find((n) => n.dataset.key === spot.key);
    const to = c && (c.querySelector('[data-k="' + (spot.k || 'rename') + '"]') || c.querySelector('[data-k=rename]'));
    (to && !to.disabled ? to : $('dev-reload')).focus({ preventScroll: true });
  }
}

const showing = () => { const v = currentView(); return !v || v === 'devices'; };
async function load() {
  try {
    // (an answer that lands while this view comes in is drawn once the change is at rest)
    const d = await request('GET', '/api/devices').finally(() => (showing() ? screenRest() : null));
    devices = (d.devices || []).slice().sort((a, b) => (b.current ? 1 : 0) - (a.current ? 1 : 0) || (b.pending ? 1 : 0) - (a.pending ? 1 : 0));
    status('');
    const mine = devices.find((d) => d.current);
    if (mine && mine.role !== rights().role) await authState().catch((e) => fault('rights', e)); // (every page of this document follows)
    render();
  } catch (e) {
    status(friendly(e), true);
    if (!devices.length) setHidden($('dev-empty'), true);
  }
}

function disarm() {
  clearTimeout(lockArmed);
  lockArmed = null;
  setText($('lock'), 'Sign out everything');
  $('lock').classList.remove('armed');
}

(async () => {
  await requireAuth((e) => status(friendly(e) + ' Retrying…', true));
  applyRole();
  commandBoxes(ROOT);
  document.addEventListener('hub-role', () => { applyRole(); if (devices.length) render(); });

  $('dev-reload').addEventListener('click', load);
  $('signout').addEventListener('click', async () => {
    if (!(await confirmBox({ title: 'Sign out?', text: 'This browser will need a new code to come back.', ok: 'Sign out' }))) return;
    try { await request('POST', '/api/auth/logout', {}); } catch (e) { toast('Not signed out. ' + friendly(e), 'error'); return; }
    forget();
    location.assign('/login.html');
  });
  const revokeOthers = async () => {
    if (!canControl) return;
    if (!(await confirmBox({ title: 'Sign out every other device?', text: 'Each of them will need a new code to sign in again. This one stays signed in.', ok: 'Sign out others', danger: true }))) return;
    act('/api/devices/revoke-others', {}, (r) => { const n = (r && r.revoked) || 0; return 'Signed out ' + n + (n === 1 ? ' other device.' : ' other devices.'); });
  };
  $('revoke-others').addEventListener('click', revokeOthers);
  command({ title: 'Reload the device list', run: load, view: 'devices' });
  command({ title: 'Sign out every other device', run: revokeOthers, when: () => canControl, view: 'devices' });
  setInterval(() => { for (const n of ROOT.querySelectorAll('dd.ago')) setText(n, ago(n.dataset.at)); }, 30000);
  $('lock').addEventListener('click', async () => {
    if (!lockArmed) {
      setText($('lock'), 'Really sign out?');
      $('lock').classList.add('armed');
      lockArmed = setTimeout(disarm, 6000);
      return;
    }
    disarm();
    try {
      await request('POST', '/api/lock', {});
      forget();
      location.assign('/login.html');
    } catch (e) {
      status(friendly(e), true);
    }
  });
  $('lock').addEventListener('blur', disarm);
  await load();
  viewDrawn('devices');
  openWhole(ROOT);
  onView('devices', () => afterScreen(load));
  // only while this view shows (another tab in this document refreshes it when it is shown again: onView)
  const reread = () => { if (!editing && !document.hidden && showing()) load(); };
  setInterval(reread, 15000);
  document.addEventListener('visibilitychange', reread); // back from a minimised window: at once
})();
