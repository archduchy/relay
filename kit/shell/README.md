# Moving an app to the shared Electron window

Why: the owner wants no Microsoft Edge in any app, and WebView2 is Edge's engine. pywebview goes; Python stays the app.
Pattern to copy: Checkpoint (`marquee/window.py`, `tests/window_check.py`). State of the whole job: `work/shell/HANDOFF.md`.
The window's own checks: `work/shell/tests/shell_check.py` (parts `plain talk signout guard killed ways local`). After a change there: `sh work/shell/sync.sh` copies it everywhere.

| File | What it is |
|---|---|
| `app/` | the window program (Electron main and preload). One copy for all apps: `D:\claude\overarch\shell\runtime\resources\app`, put there by `python sync.py --program` |
| `shellwin.py` | starts the window program as a child, talks to it over a private pipe (`Shell`) |
| `suitewin.py` | the kit's `Window` and `WinApi` for this window; same names as before |

## Steps
1. Put `shellwin.py` into the app's package, then `python sync.py <app folder>`: `suitewin.py` becomes the new one.
2. `window.py`: delete `_patch_webview`, `parse`, `_never_active`, `redraw` by `load_html`, `give_up`, `self.win`, `self.hwnd = 0`,
   `before_show`, `closing`, every `webview` import. `run()` calls
   `self.show_window(Api(self), html=self.page(), origin="app://<id>", profile=self.data / ".window", icon=..., relaunch=..., then=then, size=(w, h), longest=...)`
   (or `url=` and `origin="http://127.0.0.1:<port>"` for an app with its own server, see "Own pages beside a server"). It
   returns when the window is gone.
   `icon` and `relaunch` replace `set_window_identity`. The old `.webview` folder stays where it is.
3. News of the window: `window_event(m)` with `m["ev"]`: loaded, link (`url`, `gesture`), blocked, download, page-gone, load-failed,
   focus, blur, minimize... It runs on the reader thread: start a thread for anything that waits. `window_lost(why)`: the
   window program died; write it down, nothing that waits. The box for the owner comes after `show_window` has returned and the
   app's lock is free: `self.lost` says why (Checkpoint: end of `run()`).
4. Python to page: `self.shell.js(code)` (value back), `self.shell.do("dialog", kind="open"|"save", options={...})` for file
   dialogs, `"title"`, `"load"`, `"html"`, `"top"`, `"minsize"`, `"icon"` (badge). Options of `show_window`: `downloads=True`,
   `permissions=[...]`, `media={"name": folder}` (`media://name/file`, pictures, sound and video of that one folder).
5. Page: nothing changes (`window.pywebview.api.<name>` is still there, a refused call now throws). Drop `'unsafe-eval'` from
   the content security policy; it was only there for pywebview.
6. A window is found by its property (`find_window(app_id)`), class `Chrome_WidgetWin_1`, and belongs to the child process:
   a check "is it in front" by process id must use `self.hwnd` or `self.shell.focused`. Overarch reads "Overarch.App".
7. Tests: `me.win.evaluate_js` -> `me.shell.js`; messages the page should not be able to send -> `window.pywebview.api[name](...)`
   (see Checkpoint's "odd messages refused"); headless Edge -> the installed Chrome. No check is dropped or made weaker.
8. Go through "What every app has to do" below, point by point.
9. No compiled helper programs and no changed `electron.exe`: Bitdefender flagged one of our own (Emboss, 2026-12-27).
   Before and after going live, check that every program file is still there.

## Own pages beside a server (Relay: "starting", "not running")
With an http origin, `html=` is the app's own local page, on the fixed address `app://local/`. Without `url=` the window starts
with it; `self.shell.post("html", html=...)` shows it again at any time, `self.shell.post("load", url=...)` goes to the server.
- It has no `window.pywebview` at all, unless the app names the few calls it needs: `local_api=("win_state", "win_min", ...)`.
- From it the page itself can go to the app's address (a link, `location.href`), through the guard, and nowhere else. The
  server's pages can't open, frame or read it. A cookie with `SameSite=Strict` (Relay's sign-in) goes along only when the app
  sends the window there (`"load"`), not when the local page does.
- `loaded` says which one it is: `m["local"]`. A server page that is refused or does not answer gives `load-failed`, and the
  window is shown even if it was the first one: show the local page then.

## What every app has to do
- **Small files.** `_read(name)` returns `{}` only when the file is missing. When it is there and can't be read just now, it
  tries for a moment and then raises OSError, so that nothing is saved over it (Checkpoint's `window.py`). To only show
  something, use `self.kept(name)`.
- **Guard: compulsory for Relay**, and for any app that shows a page from a port while a sign-in (cookie, key) goes with it.
  `show_window(..., guard=fn)`: `fn(url, page) -> bool` is asked in a thread of its own before each request, page load, redirect
  and socket to the app's address; `page` is True for a page (also in a frame). Only a plain `True` within 5 seconds lets it
  through; an error, another value or no answer refuses it and nothing reaches the port. A refused page load gives `load-failed`.
  For Relay: `guard=lambda url, page: _gate_ok() and _port_ours(hs, page=page, api=urlsplit(url).path.startswith("/api/"))`.
  Relay must not go live without it, and its own test must show that a stranger on the port gets no request.
  There are no service workers and no shared workers in any app: their web sockets pass neither the guard nor the address lock (found 2026-12-27).
  WebRTC and WebTransport are not covered by the checks: don't use them in a page that needs the guard.
- **Order of saves.** Page calls run side by side, each in its own thread, so a slow one never holds up a quick one, and two quick
  ones can overtake each other. Define `in_order(name, args) -> bool` and return True for **every call that saves or changes
  something**: those run one after another, as the page sent them. Keep slow things that save nothing (file dialogs, opening
  programs, reading) out of it. A call that is in order must not wait for another one that is: neither would end. The kit's
  own `win_theme` and `win_motion` are in order already.
- **Closing.** `on_close()` may wait, may ask the page and returns False to stay open. It is asked once at a time, however often
  he clicks, so give every wait in it a limit. An error in it keeps the window open and asks him "Keep open / Close anyway"
  (`close_anyway()`, in the window program's own box). After the yes a page's `beforeunload` no longer counts: unsaved work is
  `on_close`'s job, also what the page saves a moment after the last key: Alt+F4 and the taskbar's Close do not go through the
  page's own close button (Checkpoint's `on_close`, 2 seconds at most, errors never hold the window). The window waits up to 3 seconds for calls that still run, the app up to 8 more after the window has gone,
  then `show_window` waits for the window program to put its profile away. So release the app's "one at a time" lock only after
  `show_window` has returned.
- **Sign-out and shut-down.** Nobody is asked and `on_close` is not called. An unseen window of the Python process gets Windows'
  message; the place is saved, running calls get 1.5 seconds, then `signing_out()` runs, all inside that message. Windows waits
  about 5 seconds in all: keep `signing_out()` under 3. It runs in its own thread, the page is usually still there and may be
  asked (short limit). It must not wait for `show_window` to return.
- **Links.** `link` carries http(s) addresses only; anything else (`file:`, `ms-settings:`...) comes as `blocked`. To open one:
  `if m["ev"] == "link": self.open_link(m)`. It opens the owner's default browser, only right after his own click or Enter, one
  link per press, and never in a hidden window. Never pass an address to `os.startfile` or `webbrowser` yourself.
- Answers must be plain JSON: NaN or Infinity makes that call fail in the page (and is logged).
- `OVERARCH_SHELL` (another copy of the window program) counts in hidden windows only.
- The window program is tied to the app's process: it ends when the app ends, also when either of them hangs.
- **File dialogs.** What a program of the window's job starts through Windows' "open" joins the job and is ended with the app
  (tried 2026-12-27 with our own Python, not with a dialog). So something he starts from the right-click menu of
  `shell.do("dialog")` most likely goes when the app is closed. Try it before moving an app with dialogs, or open them from Python.
