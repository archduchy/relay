// The words for a message on its way to a session, the same ones everywhere. Nothing imported: a test reads them in Node.
// "Arrived" is the hub's `delivered`, which a reply gets only when the session's own history shows it (src/outbox.js); a
// question to the operator or a new session has no history of its own to prove it, so that one is "Done".
const STEP = { waiting: 'For later', queued: 'Waiting', picked: 'On its way', sent: 'Sent', delivered: 'Arrived', held: 'Held by Claude', failed: 'Failed' };
export const stepWord = (status, type = 'reply') => (status === 'delivered' && type !== 'reply' ? 'Done' : STEP[status] || String(status || ''));

/** What a notice says after the hub took a message. op: the operator's state; to: the name of the session, or "3 sessions". */
export function sentWords(op, to = '') {
  const goes = !!(op && op.attached);
  if (!to) return goes ? 'Sent. Arrives in a moment.' : 'Waiting to be sent.';
  return goes ? 'Sent to ' + to + '. Arrives in a moment.' : 'Waiting to be sent to ' + to + '.';
}

/** The pill in the title row: the words that always stand there, the rest for where there is room, and its tooltip. */
export function goesOut(op, seen = '') {
  const on = !!(op && op.attached);
  return on ? { on, first: 'Messages go out', rest: '', tip: 'The operator session is running' + (seen ? ', seen ' + seen : '') + '.' }
    : { on, first: 'Messages wait', rest: ": the operator session isn't running.", tip: 'Messages wait: the operator session isn\'t running.' };
}
