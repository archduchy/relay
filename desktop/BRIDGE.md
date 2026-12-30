# What the window offers the pages

The hub's own window gives its page `window.pywebview.api`. In a browser that object does not exist, and an older window
lacks the newer methods, so check each one by itself, once it is ready (the names are the ones all the owner's apps use;
the window itself is the shared Electron window since 1.2.0, `desktop/kit/`):

```js
const has = (name) => typeof window.pywebview?.api?.[name] === 'function';
// true at the earliest after the window's 'pywebviewready' event (it may already have fired: check first, then listen)
```

Every method returns a promise. It resolves to `{ok: true, …}`, or to `{ok: false}` when the window could not do it.
**A call with wrong arguments is refused:** the promise rejects with the error `refused` (up to 1.1.2 it stayed open for
ever). So keep to the limits below, catch the error, and never wait for an answer without a time limit of your own.

| Method | Arguments | Answer |
|---|---|---|
| `win_badge(n)` | `n`: whole number, 0 to 9999 | `{ok}` |
| `win_notify(id, title, text)` | exactly three strings: `id` the session's UUID; `title` 1 to 120 characters; `text` 0 to 500 | `{ok, result}`, `result` is `"shown"`, `"later"` or `"front"` |
| `win_mini(on)` | `true` or `false`, nothing else | `{ok}`: accepted. The change itself follows at once |
| `win_state()` | none | as before, plus `mini: true/false` |

The other six (`win_min`, `win_zoom`, `win_close`, `win_drag`, `win_fullscreen`, `win_frame`) are as they were. Lengths count like Python's `len` (an emoji is 1).

## win_badge
- The number of sessions that need the owner, on the taskbar button; `0` takes it away, above 9 it says `9+`. The tray icon's
  tip says it in words.
- Send it when the number changes, and once after every load. The same number twice costs nothing.
- The window keeps it across page loads and an Explorer restart. It clears it by itself when the hub is lost and the window
  shows its own "not reachable" page; after that the next load has to send it again.

## win_notify
- `"shown"`: Windows was given the notice. `"later"`: there was one less than a minute ago; this one waits, and only the
  newest waiting one is shown, with "(and 2 more sessions)" behind its text. `"front"`: the window is in front, so nothing
  is shown, now or later. Bringing the window to the front also drops a waiting one.
- "In front" means it has the keyboard focus. A mini window that is only on top of others does not count.
- Send text that the server has already redacted. The window makes it one line, takes out control characters and cuts it to
  63 (title) and 255 (text) characters.
- Windows decides about Focus Assist and plays its usual notice sound.

**A click on the notice** brings the window forward in its normal size, then asks the page first:

```js
window.addEventListener('hub-open-session', (e) => {
  e.preventDefault();          // "the page does it": nothing is loaded
  openSession(e.detail.id);    // a UUID, checked by the window
});
```

If nobody calls `preventDefault()` during the event, the window loads `/#s=<id>`. On `/` that is only a hash change; from
another tab it is a page load. On `/login.html` only the window comes forward.

## win_mini
- The same window and the same page, about 380 x 160 at 100 % scaling (`innerWidth` and `innerHeight` in CSS pixels), always
  on top. It can be dragged to between 300 x 120 and 640 x 420, and remembers its place. It cannot be maximised.
- `false` brings back the exact place, size and maximised or full-screen state. So do the tray's Open, a notice, a second
  start and `win_zoom()`; `win_fullscreen()` goes from mini straight to full screen. So the page is not always the one that
  asked: read `win_state().mini` after each `resize`, and after a load.
- The switch morphs like every other size change: the window calls the page's existing size-change code, nothing new to do.
- Closed while small, the next start has the normal window.

## The tray icon
Needs nothing from the page. Left click: forward. Menu: Open, Mini window, Close window (the hub goes on).

## The theme (nothing to call)
After each load, and on every `win_state`, the window reads the page's theme (the class `light` on the page) for its caption,
border and the colour behind the page, and keeps it in `theme.json` beside `window.json` for the next start.
