// What an entry of the security log says, in words (audit.js). Only the showing: the log itself stays as the hub wrote
// it, and the raw line is the tooltip of every row.
const FIELD = { chars: 'length', preview: 'text', cwd: 'folder', revoked: 'devices signed out', retryAfterSec: 'seconds to wait', safety: 'code from before kept as', pruned: 'old versions removed' };
const MARK = { pin: 'pin', name: 'name', tag: 'tag', note: 'note', remindAt: 'reminder', hide: 'hidden' };
const BY = { page: 'this page', device: 'a device', cli: 'a command on the PC', start: 'the start of the hub', lock: 'Sign out everything', auto: 'the hub', idle: 'not in use', no_control_device: 'no device with control left' };
const REASON = {
  bad_code: 'wrong code', logout: 'signed out there', replaced_by_new_sign_in: 'signed in anew', too_many_devices: 'too many devices', damaged: 'the version is damaged',
  away_off: 'Away mode was turned off', expired: 'nobody answered in time', not_polled: 'the session no longer asks', owner: 'you chose to answer at the PC',
};
const ROLE = { control: 'Control', answer: 'May answer', view: 'View only' };
const NEED = { reload: 'reload the page', hub_restart: 'restart the hub', app_restart: 'open the app again' };
const TYPE = { reply: 'reply', ask: 'question to the operator', new_session: 'new session' };
const STATUS = { sent: 'sent', delivered: 'arrived', held: 'held by Claude', failed: 'failed', picked: 'on its way', queued: 'waiting', waiting: 'waiting' };
// ids that name nothing a person knows
const HUSH = ['itemId', 'questionId', 'id'];

const from = (map, v) => (Object.hasOwn(map, String(v)) ? map[v] : String(v).replace(/_/g, ' '));
const wordOf = (k) => (Object.hasOwn(FIELD, k) ? FIELD[k] : k.replace(/[A-Z]/g, (c) => ' ' + c.toLowerCase()).replace(/_/g, ' '));
function list(v) { return v.map((x) => (x !== null && typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', '); }

/** names: { device(id), session(id): its name or '', time(ms) }. An id without a name is said as what is known of it. */
export function detailWords(d, names) {
  if (d === null || d === undefined) return '';
  if (typeof d !== 'object' || Array.isArray(d)) return typeof d === 'string' ? d : JSON.stringify(d);
  const session = (id) => { const n = names.session(id); return n ? 'session: ' + n : 'a session that is not open now'; };
  const out = [];
  for (const [k, v] of Object.entries(d)) {
    if (v === null || v === undefined || v === '' || HUSH.includes(k)) continue;
    if (k === 'targetId' || k === 'sessionId' || k === 'session') out.push(session(v));
    // (an entry that also holds the device's name says that one)
    else if (k === 'target') { if (!d.name) out.push('device: ' + (names.device(v) || 'one that is gone')); }
    else if (k === 'fields' && Array.isArray(v)) out.push('changed: ' + v.map((f) => from(MARK, f)).join(', '));
    else if (k === 'by') out.push('by: ' + from(BY, v));
    else if (k === 'reason') out.push('reason: ' + from(REASON, v));
    else if (k === 'role') out.push('role: ' + from(ROLE, v));
    else if (k === 'type') out.push('what: ' + from(TYPE, v));
    else if (k === 'status') out.push(from(STATUS, v));
    else if (k === 'until' && Number.isFinite(v)) out.push('until: ' + names.time(v));
    else if (k === 'when' && typeof v === 'object') out.push(v.at !== undefined ? 'waits until: ' + names.time(v.at) : v.after !== undefined ? 'waits for ' + session(v.after) : 'waits until it is idle');
    else if (k === 'needs' && Array.isArray(v)) { if (v.length) out.push('afterwards: ' + v.map((x) => from(NEED, x)).join(', ')); }
    else if (Array.isArray(v)) { if (v.length) out.push(wordOf(k) + ': ' + list(v)); }
    else out.push(wordOf(k) + ': ' + (typeof v === 'object' ? JSON.stringify(v) : v === true ? 'yes' : v === false ? 'no' : String(v)));
  }
  return out.join(' · ');
}
