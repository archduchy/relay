// "PC", one of the places of the Usage tab (usage-views.js): what the live sessions started and what slows this PC (G38,
// G39). The hub looks at the processes only when this is opened or Refresh is pressed: a look costs the PC some seconds
// itself. Read only: nothing is ended here, it says in plain words what to close and where.
import { request, friendly } from './api.js';
import { el, icon, segCtl, currentView, screenRest, setMeter, setText, setHidden, setProp, setAttr } from './util.js';
import { hhmm } from './limits.js';
import { many, when, quietLine } from './read-bits.js';
import { openSession, size, sayLine } from './report-bits.js';

const FRESH = 60000, SHOWN = 8, ROWS = 12;
const BUSY = 85, FULL = 90, MUCH = 20; // percent: of the processor, of the memory, of one session
const pc = (n) => (n > 0 && n < 1 ? 'under 1%' : Math.round(n) + '%');
const share = (m) => (m && m.total ? (100 * m.used) / m.total : 0);

export function mountPc(ROOT) {
  const X = { on: false, d: null, at: 0, busy: false, err: '', by: 'cpu', all: false, open: new Set() };
  const showing = () => { const v = currentView(); return X.on && (!v || v === 'usage') && !document.hidden; };
  const by = segCtl('Sorted by', [['cpu', 'Processor'], ['bytes', 'Memory']], () => X.by, (v) => { X.by = v; by._sync(); rows(); });
  const at = el('span', { class: 'muted' }), again = el('button', { class: 'btn small', type: 'button', text: 'Refresh', on: { click: () => read(true) } });
  const say = el('div', { class: 'pc-say' }), line = el('p', { class: 'pc-line', role: 'status' });
  const card = (name, id) => { const n = el('b', {}), w = el('span', { class: 'tk-what' }), i = el('i'), m = id ? el('div', { class: 'meter', 'aria-hidden': 'true' }, i) : null; return { n, w, i, m, node: el('div', { class: 'card kpi tk-sum pc-sum', 'data-level': 'ok' }, el('span', { class: 'tk-k', text: name }), n, m, w) }; };
  const cpu = card('Processor in use', true), mem = card('Memory in use', true), rest = card('Everything else on this PC', false);
  const sums = el('div', { class: 'tk-sums pc-sums', hidden: true }, cpu.node, mem.node, rest.node);
  const head = el('div', { class: 'pc-head', hidden: true }, el('h2', { class: 'sect', text: 'What each session takes' }), by);
  const list = el('ul', { class: 'pc-list card', hidden: true });
  const note = el('p', { class: 'uhow', hidden: true, text: 'Only what live sessions started is listed by name. The hub ends nothing: to end one program, ask its session, or end it by its process number (PID) in Task Manager under Details.' });
  const body = ROOT.querySelector('#pc-body'), kids = [el('div', { class: 'tk-bar pc-bar' }, line, el('span', { class: 'past-at' }, at, again)), say, sums, head, list, note]; // (they come into the page with the first look at this place)

  async function read(force = false) {
    if (!showing() || X.busy || (!force && X.d && Date.now() - X.at < FRESH)) return;
    X.busy = true;
    X.err = '';
    draw();
    let got = null, err = '';
    try { got = await request('GET', '/api/processes', null, { timeoutMs: 60000 }); } catch (e) {
      err = e.code === 'processes_unavailable' ? 'They could not be read right now.' : e.status === 404 ? 'This hub cannot tell this yet: it needs a restart.' : friendly(e);
    }
    X.busy = false;
    if (showing()) await screenRest();
    if (got) { X.d = got; X.at = Date.now(); }
    X.err = err;
    draw();
  }
  const nameOf = (f) => f.title || '(untitled)';
  /** The one sentence on top: is the PC slow, by whom, and what to do. */
  function verdict(d) {
    const m = share(d.memory), top = [...d.families].sort((a, b) => b.cpu - a.cpu)[0], big = [...d.families].sort((a, b) => b.bytes - a.bytes)[0];
    const where = (f) => ' If its work can wait, stop it in ' + (f.accountLabel ? 'the Claude app of ' + f.accountLabel : 'its Claude app') + '.';
    if (d.cpu >= BUSY) {
      if (top && top.cpu >= MUCH && top.cpu >= d.other.cpu) return ['danger', 'This PC is busy, most of it with "' + nameOf(top) + '".' + where(top)];
      return ['danger', d.other.cpu >= MUCH ? 'This PC is busy, but not with Claude sessions. Task Manager shows which program it is.' : 'This PC is busy with many sessions at once. Let some finish before you start more.'];
    }
    if (m >= FULL) return ['warn', 'The memory is nearly full, which slows everything.' + (big && big.bytes > d.other.bytes / 3 ? ' "' + nameOf(big) + '" takes the most of all sessions: close it if you are done with it.' : ' Close programs or sessions you are done with.')];
    return ['ok', 'Nothing slows this PC right now.'];
  }
  function program(p) {
    const name = p.what || p.name || 'A program', since = p.startedAt ? 'since ' + when(p.startedAt) : '';
    return el('li', {}, el('span', { class: 'pc-n' }, el('b', { text: name }), el('span', { class: 'muted', text: [p.what && p.name !== p.what ? p.name : '', since, 'process ' + p.pid].filter(Boolean).join(' · ') })), el('span', { class: 'pc-v', text: pc(p.cpu) }), el('span', { class: 'pc-v', text: size(p.bytes) }));
  }
  function programs(f) {
    const l = [...f.processes].sort((a, b) => b[X.by] - a[X.by]);
    return el('div', { class: 'pc-in' }, el('ul', {}, ...l.slice(0, ROWS).map(program)), l.length > ROWS ? el('p', { class: 'muted', text: 'And ' + many(l.length - ROWS, 'smaller one') + '.' }) : null,
      el('button', { class: 'btn small', type: 'button', text: 'Open the session', on: { click: () => openSession(f.sessionId) } }));
  }
  function family(f) {
    const open = X.open.has(f.sessionId), own = f.processes.filter((p) => p.what !== 'Claude').length;
    const b = el('button', { class: 'pc-row', type: 'button', 'aria-expanded': open }, el('span', { class: 'pc-n' }, el('b', { text: nameOf(f) }), el('span', { class: 'muted', text: [f.accountLabel, own ? 'started ' + (f.processes.length >= 100 ? 'over ' : '') + many(own, 'program') : 'started nothing else'].filter(Boolean).join(' · ') })),
      el('span', { class: 'pc-v', text: pc(f.cpu) }), el('span', { class: 'pc-v', text: size(f.bytes) }), el('span', { class: 'pc-c', 'aria-hidden': 'true' }, icon('down')));
    const li = el('li', {}, b, open ? programs(f) : null);
    b.addEventListener('click', () => {
      const on = !X.open.has(f.sessionId);
      if (on) X.open.add(f.sessionId); else X.open.delete(f.sessionId);
      setAttr(b, 'aria-expanded', on);
      if (on) li.append(programs(f)); else li.lastElementChild.remove();
    });
    return li;
  }
  function rows() {
    const l = X.d ? [...X.d.families].sort((a, b) => b[X.by] - a[X.by]) : [], cut = !X.all && l.length > SHOWN + 1;
    const more = cut ? el('li', { class: 'rp-more' }, el('button', { class: 'btn small', type: 'button', text: 'Show ' + (l.length - SHOWN) + ' more', on: { click: () => { X.all = true; rows(); const n = list.children[SHOWN]; if (n) n.firstElementChild.focus({ preventScroll: true }); } } })) : null;
    list.replaceChildren(...(cut ? l.slice(0, SHOWN) : l).map(family), ...(more ? [more] : []));
  }
  function draw() {
    if (!X.on) return;
    const d = X.d, some = !!d && d.families.length > 0;
    setText(at, d ? 'Read ' + hhmm(d.at || X.at) : '');
    setProp(again, 'disabled', X.busy);
    setText(again, X.busy && d ? 'Looking…' : 'Refresh');
    const text = X.err ? X.err + (d ? ' These are the last figures.' : '') : !d ? 'Looking at the programs on this PC. The first time takes about 5 seconds.' : some ? '' : 'No live session has a program running on this PC right now.';
    sayLine(say, text, (t) => quietLine(t, X.err ? () => read(true) : null, X.err ? 'Could not read the programs on this PC' : ''));
    const [level, words] = d ? verdict(d) : ['ok', ''];
    setText(line, words);
    setAttr(line, 'data-level', level);
    setHidden(sums, !d);
    for (const n of [head, list, note]) setHidden(n, !some);
    if (!d) return;
    const m = share(d.memory);
    setText(cpu.n, pc(d.cpu));
    setMeter(cpu.i, d.cpu);
    setAttr(cpu.node, 'data-level', d.cpu >= BUSY ? 'danger' : 'ok');
    setText(cpu.w, 'Right now, all cores');
    setText(mem.n, pc(m));
    setMeter(mem.i, m);
    setAttr(mem.node, 'data-level', m >= FULL ? 'warn' : 'ok');
    setText(mem.w, d.memory && d.memory.total ? size(d.memory.used) + ' of ' + size(d.memory.total) : 'Not known');
    setText(rest.n, pc(d.other.cpu));
    setText(rest.w, 'Memory used by everything else: ' + size(d.other.bytes));
    if (list._d !== d) { list._d = d; rows(); }
    by._sync();
  }
  return { draw: () => { X.on = true; if (!body.firstChild) body.append(...kids); draw(); }, show: () => read(), hide: () => { X.on = false; }, sync: () => by._sync() };
}
