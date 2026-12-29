// What this device may do (docs/features-build.md G36): "control" everything, "answer" (May answer) replies, marks and
// taking a reply back, "view" only looking. The hub decides every request itself; the pages show what it would allow.
// Set with every answer of auth/state (api.js), so a role changed on another device arrives here too.
let R = { role: null, desktop: false, canControl: true, canSend: true, canDecide: true };
/** { role, canControl, canSend: replies and marks, canDecide: prompts and question boxes } */
export const rights = () => R;
export function rightsOf(device) {
  if (!device) return { role: null, desktop: false, canControl: true, canSend: true, canDecide: true };
  const role = device.role === 'control' || device.role === 'answer' ? device.role : 'view', control = role === 'control';
  // (an older hub does not say who may decide: there it was control alone)
  return { role, desktop: !!device.desktop, canControl: control, canSend: control || role === 'answer', canDecide: typeof device.canDecide === 'boolean' ? device.canDecide : control };
}
export function setRights(device) {
  const was = R, now = rightsOf(device);
  R = now;
  const b = document.body, cls = { 'view-only': !now.canSend, 'may-answer': now.canSend && !now.canControl, 'no-control': !now.canControl };
  for (const [c, on] of Object.entries(cls)) if (b.classList.contains(c) !== on) b.classList.toggle(c, on);
  const audit = document.getElementById('audit-link');
  for (const n of document.querySelectorAll('.viewonly-badge')) { const t = now.canSend ? 'May answer' : 'View only'; if (n.textContent !== t) n.textContent = t; }
  if (audit && audit.hidden !== !now.canControl) audit.hidden = !now.canControl;
  if (Object.keys(now).some((k) => was[k] !== now[k])) document.dispatchEvent(new CustomEvent('hub-role', { detail: now }));
}
