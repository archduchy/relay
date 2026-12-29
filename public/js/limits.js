// What a plan limit is, in words and times, for the Usage tab's parts (usage.js, usage-views.js, usage-history.js) and the
// alert (usage-alert.js). Only the figures of GET /api/usage, which come from files on this PC; nothing is asked of anyone.
import { until, ago, isoDay } from './util.js';

const HOUR = 3600000, DAY = 24 * HOUR;
export const pct = (v) => { const n = Math.max(0, Math.min(100, Number(v) || 0)); return (Math.round(n * 10) / 10).toLocaleString([], { maximumFractionDigits: 1 }) + '%'; };
export const level = (v) => (v >= 95 ? 'danger' : v >= 80 ? 'warn' : 'ok');
/** "5:50 PM": always with AM or PM, whatever the PC shows. */
export const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });
const midnight = (t) => new Date(t).setHours(0, 0, 0, 0);
export const daysTo = (t, now = Date.now()) => Math.round((midnight(t) - midnight(now)) / DAY);
export function whenText(t) {
  const d = new Date(t), diff = daysTo(d);
  if (diff === 0) return 'today ' + hhmm(d);
  if (diff === 1) return 'tomorrow ' + hhmm(d);
  if (diff === -1) return 'yesterday ' + hhmm(d);
  return isoDay(d) + ' ' + hhmm(d);
}
/** "5:50 PM" today, "Wed 3:10 AM" later: short enough for a tile's narrow column. */
export const whenShort = (t) => (daysTo(t) === 0 ? '' : new Date(t).toLocaleDateString([], { weekday: 'short' }) + ' ') + hhmm(t);

/** A limit's label ("Weekly · Opus", "5-hour") as a plain name, a qualifier and one line on what it is. */
export function limitWords(label) {
  const [head, ...rest] = String(label || '').split(/\s*·\s*/);
  const sub = rest.join(' · ');
  const h = head.toLowerCase();
  if (/^\d+-hour$/.test(h)) return { name: head + ' limit', sub, hint: 'A short limit. It starts with your first message and refills ' + head.split('-')[0] + ' hours later.' };
  if (h === 'weekly') {
    const s = sub.toLowerCase();
    const hint = !sub || s === 'all models' ? 'Everything you use in 7 days, all models together.'
      : /^(opus|sonnet|haiku|fable)/.test(s) ? 'Your ' + sub + ' use in 7 days, on top of the all-models limit.'
        : 'Use through ' + sub + ' in 7 days.';
    return { name: 'Weekly limit', sub: sub ? sub[0].toUpperCase() + sub.slice(1) : '', hint };
  }
  if (h === 'extra usage') return { name: 'Extra usage', sub, hint: 'Paid use beyond the plan, if it is turned on.' };
  return { name: head || 'Limit', sub, hint: '' };
}
export const WEEK = 'weekly · all models', FIVE = '5-hour';
// the order every part names the limits in; one not named here comes after these, by name
const ORDER = [WEEK, FIVE, 'weekly · fable', 'weekly · opus', 'weekly · sonnet', 'weekly · haiku',
  'weekly · cowork', 'weekly · claude design', 'weekly · oauth apps', 'claude design grant', 'extra usage'];
export const keyOf = (label) => { const k = String(label || '').toLowerCase(); return k === 'weekly' ? WEEK : k; };
const rank = (k) => (ORDER.includes(k) ? ORDER.indexOf(k) : ORDER.length);
export const byLimit = (a, b) => rank(a) - rank(b) || a.localeCompare(b);
/** A limit's label in one short piece: "Weekly · All models", "5-hour", "Weekly · Design". */
const SHORT = { [WEEK]: 'Weekly · All models', 'weekly · claude design': 'Weekly · Design', 'weekly · oauth apps': 'Weekly · OAuth', 'claude design grant': 'Design grant' };
export function shortLabel(label) {
  const x = limitWords(label), base = x.name.replace(/ limit$/, '');
  const full = SHORT[keyOf(label)] || base + (x.sub ? ' · ' + x.sub : '');
  return full.length > 20 && x.sub ? x.sub : full;
}
/** How long a limit runs before it starts over; a label that names no length counts as a week (as src/usage.js does). */
export function lengthMs(label) {
  const h = /(\d+)\s*-?\s*h(ou)?r/i.exec(String(label || ''));
  return h ? Number(h[1]) * HOUR : 7 * DAY;
}
export const readOf = (a, w) => Date.parse((w.older && w.readAt) || a.readAt);
/** A figure from before the limit started over, or older than the limit is long, says nothing about now. */
export function outdated(a, w) {
  return (!!w.resetsAt && Date.parse(w.resetsAt) <= Date.now()) || !(Date.now() - readOf(a, w) < lengthMs(w.label));
}
/** This account's figure for one limit that still says something about now, or null. */
function figure(a, key) {
  const w = (a.source && (a.windows || []).find((x) => keyOf(x.label) === key)) || null;
  return w && typeof w.percentUsed === 'number' && !outdated(a, w) ? w : null;
}

// ---------- which account next (F18) ----------
const nameOf = (a) => a.label || a.id;
const OLD = HOUR; // a figure older than this says how old it is
/**
 * The account with most room now, going by the tighter of its two main limits. Only accounts whose weekly and 5-hour
 * figures are both known and still say something about now; one that is probably full by now is not named either.
 * { name, text, why } with `name` null when none can be named; why: what became of the others, for the tooltip.
 */
export function nextAccount(list) {
  const fit = [], full = [], why = [];
  for (const a of list) {
    const week = figure(a, WEEK), five = figure(a, FIVE), est = a.estimates || {};
    if (!week || !five) { why.push(nameOf(a) + ': no current ' + (week ? '5-hour' : five ? 'weekly' : 'weekly and 5-hour') + ' figure'); continue; }
    const over = [week, five].filter((w) => w.percentUsed >= 99.5 || ['full', 'likely_full'].includes((est[w.label] || {}).state));
    if (over.length) { full.push({ a, over }); why.push(nameOf(a) + ': ' + (over.some((w) => w.percentUsed >= 99.5) ? 'full' : 'probably full by now')); continue; }
    const left = [100 - week.percentUsed, 100 - five.percentUsed];
    why.push(nameOf(a) + ': ' + pct(left[0]) + ' of the week and ' + pct(left[1]) + ' of the 5 hours left');
    fit.push({ a, week, five, left, room: Math.min(...left) });
  }
  const tip = 'Only a hint from the figures on this page; it changes nothing.' + (why.length ? '\n' + why.join('\n') : '');
  const best = fit.sort((x, y) => y.room - x.room || y.left[0] - x.left[0] || (Date.parse(x.week.resetsAt) || Infinity) - (Date.parse(y.week.resetsAt) || Infinity))[0];
  if (best) {
    const reset = (w) => (w.resetsAt ? ' (resets ' + whenShort(w.resetsAt) + ')' : '');
    const at = Math.min(readOf(best.a, best.week), readOf(best.a, best.five));
    const model = (best.a.windows || []).filter((w) => ![WEEK, FIVE].includes(keyOf(w.label)) && /^weekly/i.test(w.label) && figure(best.a, keyOf(w.label)) && w.percentUsed >= 95).map((w) => limitWords(w.label).sub);
    return { name: nameOf(best.a), title: tip,
      text: ': ' + pct(best.left[0]) + ' of the week left' + reset(best.week) + ', ' + pct(best.left[1]) + ' of the 5 hours left' + reset(best.five)
        + (model.length ? '; little left for ' + model.join(', ') : '') + (Date.now() - at > OLD ? '; figures from ' + ago(at) : '') + '.' };
  }
  if (!full.length) return { name: null, title: tip, text: 'Which account has most room cannot be said: none has a current weekly and 5-hour figure.' };
  // when the first of them has room again: when the last of its full limits starts over
  const back = full.map((f) => ({ f, t: Math.max(...f.over.map((w) => Date.parse(w.resetsAt) || Infinity)) })).sort((x, y) => x.t - y.t)[0];
  return { name: null, title: tip, text: 'No account with current figures has room now.' + (back.t < Infinity ? ' ' + nameOf(back.f.a) + ' is the first to have some again, ' + whenText(back.t) + '.' : '') };
}

// ---------- the reset calendar (F21) ----------
/**
 * Every reset that is known and still to come, soonest first; limits of one account that start over together are one row.
 * { rows: [{ key, at, account, limits: [{ label, used }] }], unknown: ["Account 4 (5-hour)"] }
 */
export function resetRows(list, now = Date.now()) {
  const rows = [], unknown = [];
  for (const a of list) {
    const own = [], none = [];
    const windows = (a.source ? a.windows || [] : []).slice().sort((x, y) => byLimit(keyOf(x.label), keyOf(y.label)));
    for (const w of windows) {
      const at = Date.parse(w.resetsAt);
      if (!(at > now)) { if (keyOf(w.label) !== 'extra usage') none.push(shortLabel(w.label)); continue; }
      const limit = { label: shortLabel(w.label), used: typeof w.percentUsed === 'number' && !outdated(a, w) ? w.percentUsed : null };
      const same = own.find((r) => Math.abs(r.at - at) < 90000);
      if (same) same.limits.push(limit); else own.push({ key: a.id + '|' + keyOf(w.label), at, account: nameOf(a), limits: [limit] });
    }
    rows.push(...own);
    if (!windows.length) unknown.push(nameOf(a)); else if (none.length) unknown.push(nameOf(a) + ' (' + none.join(', ') + ')');
  }
  return { rows: rows.sort((x, y) => x.at - y.at || x.account.localeCompare(y.account)), unknown };
}
/** "Today, Mon 6:40 PM", "Tomorrow, Tue 3:10 AM", "Fri, 2026-12-26 3:00 AM". */
export function dayTime(t) {
  const d = daysTo(t), wd = new Date(t).toLocaleDateString([], { weekday: 'short' });
  return (d === 0 ? 'Today, ' + wd + ' ' : d === 1 ? 'Tomorrow, ' + wd + ' ' : wd + ', ' + isoDay(t) + ' ') + hhmm(t);
}
export const inTime = (t) => { const u = until(t); return !u ? 'now' : u === 'under a minute' ? 'in 1m' : 'in ' + u; };
