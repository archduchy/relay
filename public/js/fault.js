const failing = new Set();
/** True the first time, for a page that wants to say it too. */
export function fault(what, err) {
  if (failing.has(what)) return false;
  failing.add(what);
  console.error(what + ':', err);
  return true;
}
export function works(what) { failing.delete(what); }
/** This browser's storage is off, full or holds something damaged. */
export const noStore = (err) => fault('browser storage', err);
