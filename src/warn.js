// One line in the hub's log about something that could not be read or written. Only the error's code or name goes into
// it: a message can name a path or quote a file. The same line is written at most once an hour, for work that repeats
// every few seconds.
const AGAIN_MS = 3600000, MAX = 200;
const said = new Map(); // line -> when it was written last

export const codeOf = (err) => String(err?.code || err?.name || 'error');

export function warnOnce(what, err, { say = (m) => console.warn(m), now = Date.now() } = {}) {
  const line = `warning: ${what} (${codeOf(err)})`;
  if (now - (said.get(line) ?? -Infinity) < AGAIN_MS) return;
  if (said.size >= MAX) said.clear();
  said.set(line, now);
  say(line);
}

/** A file or folder that is not there is no fault for the caller: everything else is said. */
export function warnUnlessMissing(what, err, opts) {
  if (err?.code !== 'ENOENT') warnOnce(what, err, opts);
}

/** For JSON.parse of one line: not JSON is the caller's case, anything else is thrown again. */
export function notJson(err) {
  if (!(err instanceof SyntaxError)) throw err;
}

/** For `.catch(orNull('a history'))`: null for what cannot be read, said unless it is simply gone. */
export const orNull = (what) => (err) => { warnUnlessMissing(what, err); return null; };
