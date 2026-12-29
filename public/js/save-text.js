// The open conversation as plain text (F24): copied, or saved as a .txt. Made here from the messages the hub sent, in
// which secrets are hidden already; nothing is asked for again.
import { el, copyText, toast, toMs } from './util.js';
import { loaded, inView, onlyAnswers } from './messages.js';
import { hhmm } from './limits.js';

const pad = (n) => String(n).padStart(2, '0');
const day = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const when = (t) => { const ms = toMs(t); if (ms === null) return ''; const d = new Date(ms); return day(d) + ' ' + hhmm(d).replace(/\s/g, ' '); };
const WHO = { user: 'User', assistant: 'Claude', peer: 'From ' };

function asText(s, title) {
  const { list, older, whole } = loaded(), own = list.filter(inView);
  const head = [title || 'Session', s ? [s.accountLabel, s.project || s.cwd].filter(Boolean).join(' · ') : '',
    when(Date.now()) + ' · ' + count(own.length) + (onlyAnswers() ? ' (only the answers)' : '') + (older ? ' · earlier ones were not loaded' : '')];
  return head.filter(Boolean).join('\n') + '\n\n' + own.map((m) => {
    const w = m.key && whole.get(m.key), cut = w ? w.cut : m.cut;
    return [when(m.at), (WHO[m.role] || 'Tool') + (m.role === 'peer' ? m.from || 'another session' : '')].filter(Boolean).join('  ') + '\n' + String((w ? w.text : m.text) || '') + (cut ? '\n(shortened)' : '');
  }).join('\n\n') + '\n';
}
const count = (n) => n + (n === 1 ? ' message' : ' messages');
const some = () => loaded().list.filter(inView).length || (toast('There are no messages to take yet.', 'warn'), 0);
function copyAll(s, title) { const n = some(); if (n) copyText(asText(s, title), 'Copied ' + count(n)); }
function save(s, title) {
  const n = some();
  if (!n) return;
  const name = String(title || '').replace(/[^\p{L}\p{N} _-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).trim() || 'Session';
  const url = URL.createObjectURL(new Blob([asText(s, title)], { type: 'text/plain;charset=utf-8' }));
  const a = el('a', { href: url, download: name + ' ' + when(Date.now()).replace(':', '.') + '.txt', hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  toast('Saving ' + count(n) + ' as a text file', 'ok');
}
/** For the panel's "⋯" menu. The hub's own window refuses every download, so there it says where saving works. */
export const textItems = (s, title) => [
  { text: 'Copy conversation', run: () => copyAll(s, title) },
  window.pywebview ? { text: 'Save as text: only in a browser', disabled: true, run: () => {} } : { text: 'Save as text…', run: () => save(s, title) },
];
