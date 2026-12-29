// The board by family (docs/features-build.md F10): one card per coordinator with its workers as a tree, whatever account
// they run in, and one last card with every session that has no family. A family's rows also say who waits for whom, as
// far as the hub knows it: from the flags, and from a reply that waits until another session is done (later.js).
import { asksYou, stopOf } from './row-bits.js';
import { nameOf } from './marks.js';
import { rowWait } from './later.js';

export const NONE = 'f:none';
const kidsIn = (S, s) => S.kids.get(s.id) || [];
const tree = (S, s) => [s, ...kidsIn(S, s).flatMap((k) => tree(S, k))];

export function familyCards(S, tops, cmp) {
  const fams = tops.filter((s) => kidsIn(S, s).length).map((s) => {
    const all = tree(S, s);
    return { s, n: all.length, first: all.reduce((a, b) => (cmp(b, a) < 0 ? b : a)) };
  }).sort((a, b) => cmp(a.first, b.first));
  const alone = tops.filter((s) => !kidsIn(S, s).length), place = (s) => s.project || s.cwd || 'Family';
  // two families of one project: each says whose it is
  const twin = (s) => fams.some((f) => f.s !== s && place(f.s) === place(s));
  return [
    ...fams.map(({ s, n }) => ({ key: 'f:' + s.id, label: place(s) + (twin(s) ? ' · ' + nameOf(s) : '') + ' · ' + n + ' sessions', tip: nameOf(s), more: twin(s) ? '' : nameOf(s), tops: [s] })),
    ...(alone.length ? [{ key: NONE, label: 'Not in a family', folders: true, tops: alone }] : []),
  ];
}

const names = (list) => list.map((s) => '"' + nameOf(s) + '"').join(', ');
/** Who waits for whom, for one row of a family; '' when there is nothing the hub knows. */
export function waitsLine(S, s) {
  const out = [], kids = kidsIn(S, s), ask = kids.filter(asksYou), work = kids.filter((k) => k.flag === 'working' && !asksYou(k));
  if (work.length && (s.flag === 'idle' || s.flag === 'near_full') && !stopOf(s)) out.push('Quiet while ' + (work.length === 1 ? names(work) + ' works' : work.length + ' workers work'));
  if (ask.length) out.push(ask.length === 1 ? names(ask) + ' waits for you' : ask.length + ' workers wait for you');
  const w = rowWait(s.id).trim().replace(/\.$/, '');
  if (w) out.push(w);
  return out.join(' · ');
}
