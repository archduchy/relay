// More of Settings: the usage alert (F20, usage-alert.js), the quiet hours (F26, quiet.js) and how much room the session histories take (G40).
// Only functions at the top level: util.js and this file import each other.
import { request, friendly } from './api.js';
import { el, setProp, setText, setHidden, setRow, swCtl, setting, saveSetting, clock, ALERTS } from './util.js';

export function alertRow(add) {
  const s = el('select', { class: 'set-sel', 'aria-label': 'Usage alert' }, ...ALERTS.map((v) => el('option', { value: String(v), text: v ? 'At ' + v + '%' : 'Off' })));
  s.addEventListener('change', () => saveSetting('usageAlert', Number(s.value)));
  add({ _sync: () => setProp(s, 'value', String(setting('usageAlert'))) });
  return setRow('Usage alert', 'One notice when a limit gets this full, once until it starts over.', s);
}
const half = (m) => ((Math.floor(m / 60) + 11) % 12) + 1 + ':' + (m % 60 ? '30' : '00') + (m < 720 ? ' AM' : ' PM');
export function quietRows(add) {
  const pick = (key, label) => {
    const s = el('select', { class: 'set-sel', 'aria-label': label }, ...Array.from({ length: 48 }, (_, i) => el('option', { value: String(i * 30), text: half(i * 30) })));
    s.addEventListener('change', () => saveSetting(key, Number(s.value)));
    return s;
  };
  const from = pick('quietFrom', 'Quiet from'), to = pick('quietTo', 'Quiet until');
  const sw = add(swCtl('Quiet hours', () => setting('quietOn'), (v) => saveSetting('quietOn', v)));
  const row = setRow('Quiet hours', 'No chime and no notices in that time, except for pinned sessions. Reminders come afterwards.', from, el('span', { class: 'set-to', text: 'to' }), to, sw);
  row.classList.add('quiet-row');
  add({ _sync: () => { for (const [s, k] of [[from, 'quietFrom'], [to, 'quietTo']]) { setProp(s, 'value', String(setting(k))); setProp(s, 'disabled', !setting('quietOn')); } } });
  return [row];
}

// ---------- history sizes ----------
const size = (b) => (b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b >= 1e6 ? Math.round(b / 1e6) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB');
const TOP = 8;
const table = (title, rows) => el('div', { class: 'size-t' }, el('h4', { text: title }), el('ul', {}, ...rows.map(([name, sub, b]) =>
  el('li', {}, el('span', { class: 'n' }, el('span', { text: name }), sub ? el('span', { class: 'muted', text: sub }) : null), el('b', { text: size(b) })))));
export function sizesCard() {
  const btn = el('button', { class: 'btn small', type: 'button', text: 'Show sizes' });
  const line = el('p', { class: 'set-hint', role: 'status', text: 'How much room the session histories take, by project, and the largest ones.' });
  const out = el('div', { class: 'sizes', hidden: true });
  btn.addEventListener('click', async () => {
    if (btn.disabled) return;
    btn.disabled = true;
    setText(line, 'Counting… The first time takes up to half a minute.');
    try {
      const d = await request('GET', '/api/histories', null, { timeoutMs: 120000 });
      const p = (d.projects || []).slice().sort((a, b) => b.bytes - a.bytes), files = p.reduce((n, x) => n + x.files, 0);
      setText(line, size(p.reduce((n, x) => n + x.bytes, 0)) + ' in ' + files + (files === 1 ? ' file' : ' files') + ', counted ' + clock(d.at) + '.');
      const more = p.slice(TOP);
      out.replaceChildren(
        table('By project', [...p.slice(0, TOP).map((x) => [x.project || '(no folder)', x.files + (x.files === 1 ? ' file' : ' files'), x.bytes]),
          ...(more.length ? [[more.length + ' more projects', '', more.reduce((n, x) => n + x.bytes, 0)]] : [])]),
        table('The largest', (d.largest || []).slice(0, TOP).map((x) => [x.title || '(untitled)', [x.project, clock(x.lastAt)].filter(Boolean).join(' · '), x.bytes])));
      setHidden(out, false);
      setText(btn, 'Count again');
    } catch (e) {
      setText(line, e.status === 404 ? 'This hub cannot count them yet: it needs a restart.' : 'Not counted. ' + friendly(e));
    }
    btn.disabled = false;
    if (document.activeElement === document.body) btn.focus({ preventScroll: true });
  });
  return el('section', { class: 'card span12 set-card sizes-card', 'aria-label': 'Histories on this PC' },
    el('div', { class: 'chead' }, el('h3', { text: 'Histories on this PC' }), btn), line, out,
    el('p', { class: 'set-hint', text: 'The hub only reads the histories and cannot delete them. To make room, delete old sessions in the Claude app.' }));
}
