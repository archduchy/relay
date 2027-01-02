import { request, friendly } from './api.js';
import { el, segCtl, edgeFade, setText, setHidden, foldOpen, foldClose, clearClosing, command, onSettingsClosed, onView, icon } from './util.js';
import { nameOf } from './marks.js';
import { hhmm } from './limits.js';
import { many, when, dayName, longText, quietLine, progress } from './read-bits.js';
import { formatted } from './format.js';

const readAt = () => 'Read ' + hhmm(Date.now()).replace(' ', '\u00a0'); // the time stays in one piece
const KINDS = [['story', 'Story'], ['family', 'Messages'], ['HANDOFF.md', 'HANDOFF.md'], ['CLAUDE.md', 'CLAUDE.md']];
const ASK = 2500; // a story that is still being read is asked for again
let B = null; // the board's side: { S, onBoard, openPanel }
const views = new WeakMap(); // panel -> its reader
let last = 'story'; // the part shown last
const api = (id, rest) => request('GET', '/api/sessions/' + encodeURIComponent(id) + rest, null, { timeoutMs: 60000 });
/** Is it one of several sessions that started each other? */
export const inFamily = (id) => { const s = B.S.byId.get(id); return !!s && ((!!s.parentId && B.S.byId.has(s.parentId)) || (B.S.kids.get(id) || []).length > 0); };

function build(panel) {
  const v = { panel, id: null, kind: 'story', open: false, run: 0, timer: 0 };
  const back = el('button', { class: 'btn small', type: 'button', on: { click: () => closeView(panel) } }, icon('left'), 'Messages');
  v.seg = segCtl('What to read', KINDS, () => v.kind, (k) => show(v, k));
  v.fresh = el('button', { class: 'btn small', type: 'button', text: 'Refresh', on: { click: () => load(v) } });
  v.at = el('span', { class: 'muted', role: 'status' });
  v.body = el('div', { class: 'rd-body', tabindex: '0', role: 'group', 'aria-label': 'What was read' });
  const row = el('div', { class: 'rd-seg' }, v.seg);
  v.node = el('section', { class: 'reader', 'aria-label': 'Read about this session', hidden: true }, el('div', { class: 'rd-foot' }, back, v.at, v.fresh), el('div', { class: 'rd-bar-row' }, row), v.body);
  panel.append(v.node);
  edgeFade(row);
  const head = panel.querySelector('.panel-head');
  const place = () => v.node.style.setProperty('top', head.offsetTop + head.offsetHeight + 'px');
  place();
  if (window.ResizeObserver) new ResizeObserver(place).observe(head);
  views.set(panel, v);
  return v;
}
const lens = (v) => {
  if (!v.open) return;
  v.seg.querySelector('.lens')._at = null;
  v.seg._sync();
  // large text on a narrow screen: the row of views scrolls, and the one that shows is always in sight
  const row = v.seg.parentNode, on = v.seg.querySelector('[aria-pressed=true]');
  if (on && row.scrollWidth > row.clientWidth) row.scrollLeft = on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2;
};
const under = (v) => [...v.panel.children].filter((n) => n !== v.node && !n.matches('.panel-head,.pgrip'));

/** Opens the reader of `panel` on the session `id`. */
export function openView(panel, id, kind = last) {
  const v = views.get(panel) || build(panel);
  if (kind === 'family' && !inFamily(id)) kind = 'story';
  clearClosing('reader', v.node);
  const was = v.open && v.id === id;
  v.id = id;
  setHidden(v.seg.querySelector('[data-v=family]'), !inFamily(id));
  if (!was) {
    v.open = true;
    v.node.hidden = false;
    for (const n of under(v)) n.inert = true;
    foldOpen('reader', v.node);
  }
  v.kind = '';
  show(v, kind);
  v.seg.querySelector('[aria-pressed=true]').focus({ preventScroll: true });
}
export function closeView(panel, quick = false) {
  const v = views.get(panel);
  if (!v || !v.open) return false;
  v.open = false;
  stop(v);
  for (const n of under(v)) n.inert = false;
  const end = () => { if (v.open) return; v.node.hidden = true; v.body.replaceChildren(); setText(v.at, ''); };
  if (quick) { clearClosing('reader', v.node); end(); return true; }
  foldClose('reader', v.node, end);
  const b = panel.querySelector('.read-btn');
  if (b) b.focus({ preventScroll: true });
  return true;
}
function stop(v) { clearTimeout(v.timer); v.timer = 0; v.run++; }
function show(v, kind) {
  if (kind === v.kind) return;
  v.kind = last = kind;
  lens(v);
  // the focus goes with the view, so no other one keeps the ring
  if (v.seg.contains(document.activeElement)) v.seg.querySelector('[aria-pressed=true]').focus({ preventScroll: true });
  v.body.replaceChildren();
  v.body.scrollTop = 0;
  v.got = null;
  load(v);
}
const put = (v, ...kids) => { v.body.replaceChildren(...kids.filter(Boolean)); };
async function load(v) {
  stop(v);
  if (!v.open || document.hidden || !B.onBoard()) return;
  const run = v.run, mine = () => run === v.run && v.open, part = PARTS[v.kind] || PARTS.doc;
  if (!v.got) { setText(v.at, ''); put(v, quietLine(part.wait)); }
  v.fresh.disabled = true;
  setText(v.fresh, v.got ? 'Reading…' : 'Refresh');
  const done = () => { v.fresh.disabled = false; setText(v.fresh, 'Refresh'); };
  try {
    const d = await part.ask(v);
    if (!mine()) return;
    const more = part.draw(v, d);
    v.got = !more;
    if (more) { v.timer = setTimeout(() => load(v), ASK); return; }
    done();
    if (!v.at.textContent) setText(v.at, readAt());
  } catch (e) {
    if (!mine()) return;
    done();
    v.got = null;
    setText(v.at, '');
    const none = part.wrong(e, v); // there is nothing to read: that is no failure
    put(v, quietLine(none || friendly(e), e.status === 404 ? null : () => load(v), none ? '' : part.bad));
  }
}
const goTo = (id, title) => (B.S.byId.has(id) ? el('button', { class: 'goto', type: 'button', text: title, on: { click: () => B.openPanel(id) } }) : el('b', { text: title }));

// ---------- the story ----------
const WHAT = { task: 'Task', compact: 'Context made shorter', agent: 'Started an agent', child: 'Started a session', recap: 'Summary' };
/** Nodes for a list in the order of time, with a heading per day. */
function byDay(list, make) {
  const out = [];
  let day = '';
  for (const x of list) { const d = dayName(x.at); if (d && d !== day) { day = d; out.push(el('li', { class: 'past-day' }, el('h3', { class: 'sect', text: d }))); } out.push(make(x)); }
  return out;
}
const PARTS = {
  story: {
    wait: 'Reading the story…', bad: 'Could not read the story',
    ask: (v) => api(v.id, '/story'),
    wrong: (e) => (e.code === 'unknown_session' ? 'There is no history of this session to read.' : ''),
    draw(v, d) {
      if (d.state !== 'done') {
        let bar = v.body.querySelector('.rd-bar');
        if (!bar) { bar = progress('How much of the history was read'); put(v, el('div', { class: 'rd-say' }, el('p', { class: 'muted' }), bar)); }
        setText(v.body.querySelector('.rd-say p'), 'Reading the whole history: ' + (Number(d.percent) || 0) + '%. A long one takes half a minute.');
        bar._to(Number(d.percent) || 0);
        return true;
      }
      setText(v.at, readAt());
      const by = d.startedBy, facts = [d.startedAt && 'Started ' + when(d.startedAt), many(d.files || 0, 'file') + ' changed', many(d.agents || 0, 'agent')].filter(Boolean).join(' · ');
      const events = d.events || [];
      put(v, el('p', { class: 'rd-facts' }, facts, by ? ' · started by ' : null, by ? goTo(by.id, by.title || 'another session') : null),
        d.more ? el('p', { class: 'muted', text: many(d.more, 'earlier step') + ' left out: only the newest ' + events.length + ' are kept.' }) : null,
        events.length ? el('ol', { class: 'rd-list' }, ...byDay(events, (e) => el('li', { 'data-kind': e.kind }, el('span', { class: 'rd-h' }, el('b', { text: WHAT[e.kind] || 'Step' }), el('time', { text: e.at ? hhmm(e.at) : '' })), e.text ? el('p', { text: e.text }) : null)))
          : quietLine('Nothing to tell yet: no task, no agent and no summary in its history.'));
      return false;
    },
  },
  family: {
    wait: 'Reading what these sessions wrote to each other…', bad: 'Could not read what these sessions wrote to each other',
    ask: (v) => request('GET', '/api/family/' + encodeURIComponent(v.id) + '/messages', null, { timeoutMs: 60000 }),
    wrong: (e) => (e.code === 'unknown_session' ? 'Only sessions that are running can be read here, and this one has ended.' : ''),
    draw(v, d) {
      const l = d.messages || [], names = new Map((d.members || []).map((m) => [m.id, (B.S.byId.has(m.id) && nameOf(B.S.byId.get(m.id))) || m.title || '(untitled)']));
      const who = (id) => (id === v.id ? el('b', { text: 'This session' }) : goTo(id, names.get(id) || 'Another session'));
      const first = !v.got;
      put(v, el('p', { class: 'rd-facts', text: many(names.size, 'session') + ' · ' + many(l.length, 'message') + ' between them' + (l.length >= 200 ? ', the newest 200' : '') }),
        l.length ? el('ol', { class: 'rd-list talk' }, ...byDay(l, (m) => el('li', {}, el('span', { class: 'rd-h' }, el('span', { class: 'rd-who' }, who(m.from), el('span', { class: 'muted', text: ' to ' }), who(m.to)), el('time', { text: m.at ? hhmm(m.at) : '' })), ...longText(m.text))))
          : quietLine('They have not written to each other yet.'));
      if (first) v.body.scrollTop = v.body.scrollHeight; // the newest is the last
      return false;
    },
  },
  doc: {
    wait: 'Reading the file…', bad: 'Could not read the file',
    ask: (v) => api(v.id, '/doc?name=' + encodeURIComponent(v.kind)),
    wrong: (e, v) => (e.code === 'no_doc' ? 'There is no ' + v.kind + ' in the folder of this session.' : e.code === 'unknown_session' ? 'There is no history of this session, so its folder is not known.' : ''),
    draw(v, d) {
      setText(v.at, 'Changed ' + when(d.at));
      const t = formatted(d.text || '');
      t.classList.add('rd-doc');
      put(v, el('p', { class: 'rd-facts rd-path', text: d.path }), d.cut ? el('p', { class: 'rd-cutnote', text: 'The file is longer than this: only its beginning is shown.' }) : null, d.text ? t : quietLine('The file is empty.'));
      return false;
    },
  },
};

export function initPanelView(board) {
  B = board;
  const panel = document.getElementById('panel'), now = () => views.get(panel);
  document.getElementById('read-btn').addEventListener('click', () => { if (B.S.openId) openView(panel, B.S.openId); });
  // Escape closes the topmost thing: this reader before the panel under it, wherever the keyboard is, unless what has it
  // goes first itself: the second panel, or a field that Escape empties. Seen on its way down, before the board's own
  document.addEventListener('keydown', (e) => {
    const v = now();
    if (e.key !== 'Escape' || !v || !v.open || !B.S.openId || !B.onBoard() || !v.node.getClientRects().length || document.querySelector('dialog[open],#ddmenu.on')) return;
    const at = document.activeElement;
    if (at && !panel.contains(at) && at.closest('#side,input,textarea,select')) return;
    e.preventDefault();
    e.stopPropagation();
    closeView(panel);
  }, true);
  const again = () => { const v = now(); if (v && v.open && !v.got) load(v); };
  document.addEventListener('visibilitychange', () => { const v = now(); if (!v || !v.open) return; if (document.hidden) { if (!v.got) stop(v); } else again(); });
  onView('board', () => { const v = now(); if (v) lens(v); again(); });
  onSettingsClosed(() => { const v = now(); if (v) lens(v); });
  addEventListener('resize', () => requestAnimationFrame(() => { const v = now(); if (v) lens(v); }));
  const open = (kind) => ({ run: () => openView(panel, B.S.openId, kind), when: () => !!B.S.openId, view: 'board' });
  command({ title: 'Story of this session', ...open('story') });
  command({ title: 'Messages between the main and side sessions', ...open('family'), when: () => !!B.S.openId && inFamily(B.S.openId) });
  command({ title: 'Read HANDOFF.md', ...open('HANDOFF.md') });
  command({ title: 'Read CLAUDE.md', ...open('CLAUDE.md') });
}
