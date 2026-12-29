// Settings › Window: the count on the taskbar button (F2), Windows notices (F1), the mini window (F27). They work in
// the hub's own window only; elsewhere one line says so, and no control stands there that could do nothing.
// (util.js and this file load each other: nothing but functions at the top here)
import { el, setRow, swCtl, setHidden, setText, setting, saveSetting } from './util.js';
import { has } from './desk-bridge.js';

export function deskCard(add, card) {
  const badge = setRow('Count on the taskbar', 'How many sessions need you, on the button of this window.', add(swCtl('Count on the taskbar', () => setting('badge'), (v) => saveSetting('badge', v))));
  const notices = setRow('Windows notices', 'One when a session starts needing you and this window is not in front. Not in the quiet hours, except for pinned sessions.', add(swCtl('Windows notices', () => setting('notices'), (v) => saveSetting('notices', v))));
  const mini = setRow('Mini window', 'Small and always on top: how many need you, and which.', el('button', { class: 'btn small', type: 'button', text: 'Open', 'aria-label': 'Open the mini window', on: { click: () => window.dispatchEvent(new CustomEvent('hub-mini')) } }));
  const none = el('p', { class: 'set-hint desk-none' });
  const rows = [['win_badge', badge, 'the count on the taskbar'], ['win_notify', notices, 'Windows notices'], ['win_mini', mini, 'the mini window']];
  const sync = () => {
    for (const [m, r] of rows) setHidden(r, !has(m));
    const gone = rows.filter(([m]) => !has(m)).map((r) => r[2]), list = gone.length > 1 ? gone.slice(0, -1).join(', ') + ' and ' + gone.at(-1) : gone.join('');
    setHidden(none, !gone.length);
    setText(none, has('win_state') ? 'Not in this version of the window: ' + list + '. Close and open the desktop app again.' : gone.length ? list[0].toUpperCase() + list.slice(1) + ' work in the hub\'s own window, not in a browser.' : '');
  };
  add({ _sync: sync });
  window.addEventListener('pywebviewready', sync);
  sync();
  return card('Window', badge, notices, mini, none);
}
