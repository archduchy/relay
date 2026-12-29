// Settings › Versions: save the hub's own code as a dated version and put an older one back (src/backups.js).
// Control devices only: GET /api/backups answers 403 to a view device and the card then stays hidden. A revert is
// confirmed in the hub's own dialog and needs a fresh sign-in code. The hub never restarts itself or anything else,
// so the card says what a revert needs afterwards. Text from the hub goes in with textContent only.
import { request, friendly, CLOCK_BEHIND } from './api.js';
import { compareVersions } from './version-diff.js';
import { el, clock, ago, say, toast, confirmBox, showDialog, closeDialog, T, mode, box, clipRun, afterScreen, screenRest, sameNodes } from './util.js';

const KIND = { manual: 'Saved by hand', auto: 'Saved at hub start', 'pre-revert': 'Saved before a revert' };
const NEEDS = {
  reload: 'reload this page (the pages changed)',
  hub_restart: 'restart the hub: npm stop, then npm start (the server changed)',
  app_restart: 'close and open the desktop app again (the desktop app changed)',
};
const size = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const needsText = (needs) => (needs && needs.length ? 'Afterwards ' + needs.map((n) => NEEDS[n]).filter(Boolean).join('; then ') + '.' : 'Nothing needs a restart afterwards.');
const plural = (n, one) => n + ' ' + one + (Number(n) === 1 ? '' : 's');
const nameOf = (v) => (v.label && v.label.length >= 80 ? v.label + '…' : v.label) || KIND[v.kind] || 'Version'; // 80: where the hub cuts one
const skippedText = (s) => (s ? [s.big ? s.big + ' over 20 MB' : '', s.links ? plural(s.links, 'link') : '', s.names ? plural(s.names, 'odd name') : ''].filter(Boolean).join(', ') : '');
// the emergency path when the pages or the CLI's own imports are broken (src/restore.js, Node built-ins only)
const RESTORE = 'node "D:\\claude\\claude app\\backups\\versions\\<any id>\\files\\src\\restore.js" --root "D:\\claude\\claude app" <id>';

function row(label, hint, ...ctl) {
  return el('div', { class: 'set-row' },
    el('div', { class: 'set-text' }, el('div', { class: 'set-lab', text: label }), hint ? el('div', { class: 'set-hint', text: hint }) : null),
    el('div', { class: 'set-ctl' }, ...ctl));
}

/** Fills the (hidden) Versions card; card._sync() reloads the list each time Settings opens. */
export function mountVersions(card) {
  const badge = el('span', { class: 'badge', hidden: true });
  const label = el('input', { type: 'text', maxlength: '80', placeholder: 'Label (optional)', 'aria-label': 'Label for the new version', autocomplete: 'off', spellcheck: 'false' });
  const save = el('button', { class: 'btn primary', type: 'button', text: 'Back up now' });
  const status = el('p', { class: 'status', role: 'status', 'aria-live': 'polite' });
  const reload = el('button', { class: 'btn small', type: 'button', text: 'Reload page', hidden: true });
  const list = el('div', { class: 'ver-list' });
  const warn = el('p', { class: 'status error', role: 'alert', hidden: true });
  let busy = false, asking = false;
  let versions = [];

  card.replaceChildren(
    el('div', { class: 'chead' }, el('h3', { text: 'Versions' }), badge),
    row('Back up now', "Saves the app's code (pages, server, desktop app, docs, tests, logo) as a dated version. Never sign-ins, devices, logs or these settings.", label, save),
    warn,
    el('div', { class: 'ver-out' }, status, reload),
    list,
    el('p', { class: 'note', text: 'The newest 30 versions are kept; one is also saved when the hub starts with changed code. A revert saves the code it replaces first, so it can be undone, and says what to reload or restart afterwards.' }),
    el('details', { class: 'note ver-help' }, el('summary', { text: 'If the pages are broken' }),
      el('p', { text: 'On this PC, in the folder of the hub: the first line lists the versions with their ids, the second puts one back.' }), el('code', { text: 'npm run backups' }), el('code', { text: 'npm run revert -- <id>' }),
      el('p', { text: 'If that fails too, this stored copy needs nothing from the live code (--list instead of <id> lists the versions):' }), el('code', { text: RESTORE })));

  function paint() {
    const rows = versions.length
      ? versions.map((v) => {
        const b = el('button', { class: 'btn small', type: 'button', text: 'Revert to this', 'data-id': v.id, on: { click: () => revert(v) } });
        return row(nameOf(v), [clock(v.createdAt) + ' (' + ago(v.createdAt) + ')', size(v.bytes), plural(v.files, 'file'), v.skipped ? 'not saved: ' + skippedText(v.skipped) : null, v.label ? KIND[v.kind] : null].filter(Boolean).join(' · '),
          el('button', { class: 'btn small', type: 'button', text: 'Compare', 'data-cmp': v.id, 'aria-label': 'Compare: ' + nameOf(v), on: { click: () => compareVersions(v, versions, nameOf) } }), b);
      })
      : [el('p', { class: 'cmp', text: 'No versions yet.' })];
    // the same versions read again (Settings opened again) keep their rows and the focus in them; only "x min ago"
    // moves on (the button carries the id: another version never keeps an old row's button)
    if (!sameNodes(list, rows, '.set-hint')) list.replaceChildren(...rows);
  }

  // the card first shows once the screen change that opened Settings is at rest, opening out of a flat bar like a view
  function show() {
    if (!card.hidden) return;
    afterScreen(() => {
      if (!card.hidden) return;
      card.hidden = false;
      const r = box(card);
      if (mode() === 'full' && r.width && r.height) clipRun('ver-card', card, { left: r.left + r.width * 0.08, top: r.top, width: r.width * 0.84, height: 10 }, { r0: 3, duration: T.warp, still: true });
    });
  }

  async function load() {
    try {
      const d = await request('GET', '/api/backups', null, { timeoutMs: 120000 }).finally(() => screenRest());
      versions = Array.isArray(d && d.versions) ? d.versions : [];
      show();
      badge.hidden = d.changed === null || d.changed === undefined;
      badge.className = 'badge ' + (d.changed ? 'warn' : 'ok');
      badge.textContent = d.changed ? (versions.length ? 'Changed since the newest version' : 'Not saved yet') : 'Same as the newest version';
      const u = d.unfinished;
      warn.hidden = !u;
      if (u) warn.textContent = 'A revert' + (u.to ? ' to ' + u.to : '') + ' did not finish (cut off?), so the code may be half reverted.' + (u.safety ? ' The code from before it is version ' + u.safety + ': revert to it, or run npm run revert -- ' + u.safety + '.' : '');
      paint();
    } catch (e) {
      if (e.status === 403) { card.hidden = true; return; } // a view-only device sees no controls
      show();
      say(status, 'The list of versions did not load. ' + friendly(e), true);
    }
  }

  save.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    save.disabled = true;
    say(status, 'Saving…');
    reload.hidden = true;
    try {
      const d = await request('POST', '/api/backups', { label: label.value });
      label.value = '';
      if (d.same) {
        say(status, 'Nothing new to save: the code is the same as the newest version.');
      } else {
        const extra = [d.version.skipped ? 'Not saved: ' + skippedText(d.version.skipped) + '.' : '', d.pruned && d.pruned.length ? 'Removed to keep the newest 30: ' + d.pruned.join(', ') + '.' : ''].filter(Boolean).join(' ');
        say(status, extra);
        toast('Version saved (' + plural(d.version.files, 'file') + ')', 'ok');
      }
    } catch (e) {
      say(status, e.code === 'cooldown' ? 'A version was just saved. Try again in a few seconds.' : e.code === 'busy' ? 'Another backup or revert is running.' : e.code === 'label_too_long' ? 'The label is longer than 80 characters.' : friendly(e), true);
    }
    busy = false;
    save.disabled = false;
    load();
  });
  label.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save.click(); } });
  reload.addEventListener('click', () => location.reload());

  async function revert(v) {
    if (busy) { toast('Another backup or revert is running.', 'warn'); return; }
    if (asking) return; // one press, one question: until the box is answered
    asking = true;
    try { await revertAsk(v); } finally { asking = false; }
  }
  async function revertAsk(v) {
    let plan;
    try {
      plan = await request('GET', '/api/backups/' + encodeURIComponent(v.id) + '/plan', null, { timeoutMs: 120000 });
    } catch (e) {
      if (e.status === 404) { toast('That version is gone.', 'error'); load(); return; }
      toast(e.code === 'damaged' ? 'That version is damaged and cannot be put back.' : friendly(e), 'error');
      return;
    }
    if (!plan.write && !plan.remove) { toast('That version is the same as the code now.', 'ok'); return; }
    if (plan.tooLarge && plan.tooLarge.length) { toast('A file the revert would overwrite is over 20 MB and cannot be saved first: ' + plan.tooLarge.join(', '), 'error'); return; }
    const ok = await confirmBox({
      title: 'Revert to this version?',
      text: 'The app\'s code goes back to "' + nameOf(v) + '" from ' + clock(v.createdAt) + ': ' + plural(plan.write, 'file') + ' written, ' + plan.remove + ' removed. The code now is saved as a version first, so this can be undone. ' + needsText(plan.needs),
      body: pathLists(plan),
      ok: 'Continue',
      danger: true,
    });
    if (!ok) return;
    const r = await askCode(v);
    if (!r) return;
    reload.hidden = !r.needs.includes('reload');
    say(status, 'Put back "' + nameOf(r.restored) + '". The code from before is version ' + r.safety.id + '. ' + needsText(r.needs));
    toast('Reverted: ' + plural(r.written, 'file') + ' written, ' + r.removed + ' removed', 'ok');
    load();
  }

  // which files go back: changed, added and removed paths (at most 40 each from the server), text only
  function pathLists(plan) {
    const groups = [['Changed', plan.changed], ['Added', plan.added], ['Removed', plan.removed]].filter(([, g]) => g && g.paths && g.paths.length);
    if (!groups.length) return null;
    return el('div', { class: 'ver-paths' }, ...groups.map(([name, g]) => el('details', {},
      el('summary', { text: name + ' (' + (g.paths.length + (g.more || 0)) + ')' }),
      el('ul', {}, ...g.paths.map((p) => el('li', { text: p })), g.more ? el('li', { class: 'muted', text: '+' + g.more + ' more' }) : null))));
  }

  // the fresh sign-in code, in a sheet like Away mode's
  function askCode(v) {
    return new Promise((resolve) => {
      const inp = el('input', { type: 'text', class: 'code-input', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '40', placeholder: '0000000', 'aria-label': 'Sign-in code' });
      const st = el('p', { class: 'status', role: 'status', 'aria-live': 'polite' });
      const no = el('button', { class: 'btn', type: 'button', text: 'Cancel' });
      const shut = el('button', { class: 'btn', type: 'button', title: 'Close (Esc)', text: 'Close' });
      const go = el('button', { class: 'btn primary solid-danger', type: 'submit', text: 'Revert', disabled: true });
      const form = el('form', { autocomplete: 'off' },
        el('div', { class: 'sheet-top' }, el('h2', { id: 'rev-title', text: 'Enter the sign-in code' }), shut),
        el('p', { class: 'note', text: 'A revert changes the hub\'s own code, so it needs a fresh sign-in code (npm run code on this PC).' }),
        inp, st, el('div', { class: 'row-end' }, no, go));
      const dlg = el('dialog', { class: 'sheet', 'aria-labelledby': 'rev-title' }, form);
      document.body.appendChild(dlg);
      let done = false, sent = false;
      const finish = (val) => { if (done) return; done = true; closeDialog(dlg); setTimeout(() => dlg.remove(), T.exit + 200); resolve(val); };
      inp.addEventListener('input', () => { inp.value = inp.value.replace(/\D/g, '').slice(0, 7); go.disabled = !/^\d{7}$/.test(inp.value); });
      no.addEventListener('click', () => finish(null));
      // Close and a press beside the box: the same as Cancel, and like Escape nothing while the revert is on its way
      const leave = () => { if (!busy) finish(null); };
      shut.addEventListener('click', leave);
      dlg.addEventListener('mousedown', (e) => { if (e.target === dlg) leave(); });
      dlg.addEventListener('cancel', (e) => { e.preventDefault(); if (!busy) finish(null); });
      // closed from outside (a tab change): that is Cancel, unless the revert is already on its way
      dlg.addEventListener('close', () => { if (!sent) finish(null); });
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (busy || !/^\d{7}$/.test(inp.value)) return;
        busy = sent = true;
        go.disabled = true;
        no.disabled = shut.disabled = true;
        say(st, 'Saving the code now, then putting the version back…');
        try {
          const r = await request('POST', '/api/backups/' + encodeURIComponent(v.id) + '/revert', { code: inp.value }, { noRedirect: true });
          busy = false;
          finish(r);
        } catch (err) {
          busy = sent = false;
          no.disabled = shut.disabled = false;
          inp.value = '';
          const s = err.data && err.data.retryAfterSec;
          const msg = {
            denied: 'That code was not accepted. Each code works once: wait for the next one.',
            clock_behind: CLOCK_BEHIND,
            locked: s ? 'Too many wrong codes. Try again in ' + s + ' s.' : 'Too many wrong codes. Wait a moment and try again.',
            busy: 'Another backup or revert is running.',
            damaged: 'That version is damaged (a file is missing or changed). Nothing was written.',
            unsafe_path: 'A folder on the way is a link or junction. Nothing was written.',
            live_too_large: 'A file the revert would overwrite is over 20 MB, so it could not be saved first. Nothing was written.',
            not_found: 'That version is gone.',
            revert_failed: err.data && err.data.rolledBack ? 'Writing failed, so the code from before was put back.' : 'Writing failed half-way. Put version ' + (err.data && err.data.safety) + ' back from the command line: npm run revert -- ' + (err.data && err.data.safety),
          }[err.code];
          if (!dlg.open) { toast(msg || friendly(err), 'error'); finish(null); return; } // the sheet was left meanwhile
          say(st, msg || friendly(err), true);
          inp.focus();
        }
      });
      showDialog(dlg);
      inp.focus();
    });
  }

  card._sync = load;
  document.addEventListener('hub-role', load); // control gained or lost on the Devices tab
  load();
}
