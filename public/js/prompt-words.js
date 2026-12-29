import { el } from './util.js';
import { longText } from './read-bits.js';

const WANTED = {
  Bash: 'Wanted to run a command', PowerShell: 'Wanted to run a command', Write: 'Wanted to write a file', Edit: 'Wanted to change a file', MultiEdit: 'Wanted to change a file',
  NotebookEdit: 'Wanted to change a notebook', Read: 'Wanted to read a file', WebFetch: 'Wanted to open a web page', WebSearch: 'Wanted to search the web', ExitPlanMode: 'Wanted to start on its plan',
};
export function wanted(i) {
  if (i.kind === 'question') return 'Asked you';
  const tool = String(i.tool || ''), app = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (Object.hasOwn(WANTED, tool)) return WANTED[tool];
  return app ? 'Wanted to use ' + app[2].replace(/_/g, ' ') + ' (' + app[1].replace(/_/g, ' ') + ')' : tool ? 'Wanted to use ' + tool : 'Asked for permission';
}
const FIELDS = ['command', 'description', 'timeout', 'run_in_background', 'file_path', 'notebook_path', 'path', 'url', 'prompt', 'query', 'pattern', 'content', 'old_string', 'new_string', 'new_source', 'replace_all', 'plan'];
const NAMES = { timeout: 'Time limit in milliseconds', run_in_background: 'In the background', prompt: 'To find out', content: 'With this text', old_string: 'Old text', new_string: 'New text', new_source: 'New text', replace_all: 'Every place' };
const CODE = ['command', 'file_path', 'notebook_path', 'path', 'url', 'query', 'pattern'];
const SHELL = ['command', 'description', 'timeout', 'run_in_background'];
const OF = { Bash: SHELL, PowerShell: SHELL, Write: ['file_path', 'content'], Edit: ['file_path', 'old_string', 'new_string', 'replace_all'], WebFetch: ['url', 'prompt'], WebSearch: ['query'], ExitPlanMode: ['plan'] };
/** [[field, text]] of the lines the hub kept. Only the tool's own fields count, each once, so a line inside a command stays there. */
export function fieldsOf(text, tool = '') {
  const mine = Object.hasOwn(OF, tool) ? OF[tool] : FIELDS;
  const out = [], seen = new Set();
  for (const line of String(text || '').split('\n')) {
    const m = /^([a-z_]+): ?(.*)$/.exec(line);
    if (m && mine.includes(m[1]) && !seen.has(m[1])) { seen.add(m[1]); out.push([m[1], m[2]]); } else if (out.length) out[out.length - 1][1] += '\n' + line; else out.push(['', line]);
  }
  return out;
}
export function askedNodes(i) {
  if (i.kind === 'question') return longText(i.text, true);
  const l = fieldsOf(i.text, String(i.tool || '')), said = l.find(([k]) => k === 'description');
  return [said && said[1] ? el('p', { class: 'pw-why', text: said[1] }) : null, ...l.filter((x) => x !== said).flatMap(([k, t]) => {
    const body = longText(t, true);
    if (CODE.includes(k)) body[0].classList.add('pw-code');
    return [NAMES[k] ? el('p', { class: 'muted pw-k', text: NAMES[k] }) : null, ...body];
  })].filter(Boolean);
}
export function saidNodes(i) {
  const a = String(i.answer || ''), no = /^Denied(?:: ([\s\S]*))?$/.exec(a);
  if (i.kind !== 'question' && no) return [el('b', { text: 'You said no' }), no[1] ? ': ' + no[1] : ''];
  if (i.kind !== 'question' && a === 'Allowed') return [el('b', { text: 'You said yes' })];
  if (/^(Released|Timed out|Answered at the PC)/.test(a)) return [a];
  return a ? [el('b', { text: 'You answered: ' }), a] : ['No answer from here'];
}
