import { request, requireAuth, friendly } from './api.js';
import { el, clock, toMs, morphSelf, sameNodes, openWhole, command, viewMain, onView, currentView, afterScreen, screenRest, viewDrawn, setText, setHidden, setAttr, setMark } from './util.js';
import { fault } from './fault.js';

// this page's nodes, looked up inside its own view: the board and the devices may share this document (util.js views)
const ROOT = viewMain('audit');
const $ = (id) => ROOT.querySelector('#' + id);
const LIMIT = 200;
let entries = [];
let dev = new Map();
let past = new Map(); // names of devices that are gone, from the log's own entries
let loaded = false;

/** mark: the icon before the words, or none. */
function banner(state, text, mark = '') {
  const b = $('chain');
  setAttr(b, 'data-state', state);
  if (!b.firstElementChild) b.replaceChildren(el('span', { class: 'ban-i', 'aria-hidden': 'true' }), el('span'));
  setMark(b.firstElementChild, mark);
  setText(b.lastElementChild, text);
}

// the hub's event codes in words; an event not named here shows its code
const EVENTS = {
  start: 'Hub started', stop: 'Hub stopped', login_ok: 'Signed in', login_fail: 'Sign-in refused', lockout: 'Sign-in locked for a while',
  lock: 'Hub locked', device_pending: 'Device waits for approval', device_approved: 'Device approved', device_renamed: 'Device renamed',
  device_role: 'Role changed', device_revoked: 'Device logged out', revoke_others: 'Other devices logged out',
  reply_queued: 'Reply queued', reply_waiting: 'Reply kept for later', reply_due: 'Kept reply queued', reply_expired: 'Kept reply expired', outbox_cancelled: 'Queued message taken back', ask_queued: 'Question queued', new_session_queued: 'New session requested', op_result: 'Operator reported back',
  away_on: 'Away mode on', away_off: 'Away mode off', away_fail: 'Away mode refused', prompt_held: 'Prompt waits for an answer', prompt_decided: 'Prompt answered', prompt_released: 'Prompt sent back to the PC',
  screen_locked: 'Screen locked', screen_unlocked: 'Screen unlocked', screen_unlock_fail: 'Unlocking refused', screen_lock_set: 'Screen lock changed',
  question_answered: 'Session\'s question answered',
  marks_changed: 'Marks changed', stuck_changed: 'Stuck limit changed',
  backup_made: 'Version saved', backup_fail: 'Saving a version failed', revert_done: 'Reverted', revert_fail: 'Revert refused',
  log_end_kept: 'Hub began to record where the log ends',
  usage_refresh_cooldown: 'Usage refresh too soon',
};
const eventText = (e) => (Object.hasOwn(EVENTS, String(e.event)) ? EVENTS[e.event] : String(e.event || ''));
const rawText = (d) => (d === null || d === undefined ? '' : typeof d === 'string' ? d : JSON.stringify(d));
/** {"itemId":"x","chars":5,"preview":"hi"} as "length: 5 · text: hi" (the raw line, ids too, is the tooltip; the search finds it). */
const WORDS = { chars: 'length', preview: 'text', cwd: 'folder', targetId: 'session' }, HUSH = ['itemId'];
function detailText(d) {
  if (d === null || typeof d !== 'object' || Array.isArray(d)) return rawText(d);
  const word = (k) => Object.hasOwn(WORDS, k) ? WORDS[k] : k.replace(/[A-Z]/g, (c) => ' ' + c.toLowerCase()).replace(/_/g, ' ');
  return Object.entries(d).filter(([k, v]) => v !== null && v !== undefined && v !== '' && !HUSH.includes(k))
    .map(([k, v]) => word(k) + ': ' + (typeof v === 'object' ? JSON.stringify(v) : v === true ? 'yes' : v === false ? 'no' : String(v))).join(' · ');
}

async function names() {
  try {
    const d = await request('GET', '/api/devices');
    return new Map((d.devices || []).map((x) => [x.id, x.name]));
  } catch (e) {
    fault('device names', e);
    return new Map();
  }
}

// the search box (Overarch's Explore bar, Ctrl+K or /): every word must appear somewhere in the row
const cells = (e) => [clock(e.at), eventText(e), e.deviceId ? dev.get(e.deviceId) || past.get(e.deviceId) || String(e.deviceId).slice(0, 8) : '—', e.ip || '—', detailText(e.detail)];
const hay = (e) => [...cells(e), String(e.event || ''), rawText(e.detail)].join(' ').toLowerCase(); // the codes are found too
function render() {
  const q = $('audit-search').value.trim();
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = entries.filter((e) => { const h = hay(e); return words.every((w) => h.includes(w)); });
  // the table reshapes in place to its new height; nothing slides in from outside
  const rows = shown.map((e) => {
    const [t, ev, d, ip, det] = cells(e);
    return el('tr', {},
      el('td', { 'data-label': 'Time', text: t }),
      el('td', { 'data-label': 'Event', class: 'ev', title: String(e.event || ''), text: ev }),
      el('td', { 'data-label': 'Device', text: d }),
      el('td', { 'data-label': 'Address', text: ip }),
      el('td', { 'data-label': 'Detail', class: 'detail', title: det ? rawText(e.detail) : null, text: det }));
  });
  // a re-read that brings the same rows touches nothing (the table is not rebuilt: nothing to repaint)
  if (sameNodes($('rows'), rows)) return void showEmpty(q);
  morphSelf('log', ROOT.querySelector('.table-wrap'), () => $('rows').replaceChildren(...rows));
  showEmpty(q);
}
function showEmpty(q) {
  const shown = $('rows').children.length;
  setText($('audit-empty'), !loaded ? 'Loading the log…' : entries.length ? 'No entries match "' + q + '".' : 'No entries yet.');
  setHidden($('audit-empty'), loaded && shown > 0);
  // the hub sends the newest entries only; the search looks through these too
  setHidden($('audit-more'), !(loaded && entries.length >= LIMIT));
}

// quiet: the re-read after a tab change (no disabled-and-back blink of the Reload button)
async function load(quiet = false) {
  const btn = $('audit-reload');
  if (!quiet) btn.disabled = true;
  try {
    // (an answer that lands while this view comes in is drawn once the change is at rest)
    const [d, names_] = await Promise.all([request('GET', '/api/audit?limit=' + LIMIT), names()])
      .finally(() => { const v = currentView(); return !v || v === 'audit' ? screenRest() : null; });
    dev = names_;
    banner(d.chainOk ? 'ok' : 'broken', d.chainOk
      ? 'Log checks out: every entry follows on from the one before, and the log ends where the hub last wrote.'
      : 'Log BROKEN: entries were changed, removed or cut off, or the record of where the log ends is gone. Treat the hub as compromised and run npm run lock on the PC.', d.chainOk ? 'check' : 'x');
    entries = (d.entries || []).slice().sort((a, b) => (toMs(b.at) || 0) - (toMs(a.at) || 0));
    past = new Map();
    for (const e of entries.slice().reverse()) {
      const x = e.detail || {};
      if (typeof x.name !== 'string' || !x.name) continue;
      const id = typeof x.target === 'string' ? x.target : /^(login_ok|device_pending)$/.test(e.event) ? e.deviceId : null;
      if (id) past.set(id, x.name);
    }
    loaded = true;
    render();
  } catch (e) {
    // not the red "chain broken" look: nothing is known about the log, it just could not be read. What is on screen
    // stays when only the hub is away for a moment
    const no = e && e.status === 403;
    banner('unknown', no ? "This device can't read the security log (only devices with control can)." : friendly(e) + (loaded && entries.length ? ' Showing the entries read before.' : ''));
    if (no || !loaded) { entries = []; $('rows').replaceChildren(); setHidden($('audit-empty'), true); setHidden($('audit-more'), true); }
  } finally {
    if (!quiet) btn.disabled = false;
  }
}

function focusSearch() { const i = $('audit-search'); i.focus(); i.select(); }

(async () => {
  await requireAuth((e) => banner('unknown', friendly(e) + ' Retrying…'));
  $('audit-reload').addEventListener('click', () => load());
  let raf = 0;
  $('audit-search').addEventListener('input', () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (loaded) render(); }); });
  $('audit-search').addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    const i = e.target;
    if (i.value) { i.value = ''; if (loaded) render(); } else i.blur();
  });
  command({ title: 'Search the log', keys: 'Ctrl+K', run: focusSearch, view: 'audit' });
  command({ title: 'Search the log', keys: '/', run: focusSearch, hidden: true, view: 'audit' });
  command({ title: 'Reload the log', run: () => load(), view: 'audit' });
  openWhole(ROOT);
  onView('audit', () => afterScreen(() => load(true)));
  load().then(() => viewDrawn('audit'));
})();
