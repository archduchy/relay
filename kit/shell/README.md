# Moving an app to the shared Electron window

Why: the owner wants no Microsoft Edge in any app, and WebView2 is Edge's engine. pywebview goes; Python stays the app.
Pattern to copy: Checkpoint (`marquee/window.py`, `tests/window_check.py`). State of the whole job: `work/shell/HANDOFF.md`.
The window's own checks: `check/drag_check.py` (moving and sizing by the page, on a hidden desktop) and `check/shell_check.py` (parts `plain talk signout guard killed ways local front through notes`; `low` only by name, it shows a window on the taskbar). After a change there: `python sync.py --program`, then `python sync.py <app folder>` with each app's next version.

| File | What it is |
|---|---|
| `app/` | the window program (Electron main and preload). One copy for all apps: `D:\claude\overarch\shell\runtime\resources\app`, put there by `python sync.py --program` |
| `shellwin.py` | starts the window program as a child, talks to it over a private pipe (`Shell`) |
| `suitewin.py` | the kit's `Window` and `WinApi` for this window; same names as before |
| `suiteparts.py`, `app/parts.cjs` | what an app can ask for beyond that, see "Parts" |
| `spelling.py`, `words/` | the word list for the red lines and its reader |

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
4. Python to page: `self.shell.js(code)` (value back; `None` also for a value that can't be sent over, like a function or an element), `self.shell.do("dialog", kind="open"|"save", options={...})` for file
   dialogs, `"title"`, `"load"`, `"html"`, `"top"`, `"minsize"`, `"icon"` (badge), `"blur"` (`until=` in ms: gives the keyboard to the window below; Overarch uses it). Options of `show_window`: `downloads=True`,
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

## What the window program writes down
What it can't do or won't allow comes as `note` and stands in the app's log as `window: ...`, each text once, at most 200 per
start: a refused permission or download, an icon, picture or sound that can't be read, a frame that fails to load, a page that
hangs while it closes, errors in the page's console (addresses without what follows the `?`), a hotkey or tray menu that fails.

## Started small
A shortcut with "Run: Minimized" (or `STARTUPINFO` with `SW_SHOWMINNOACTIVE`) opens the window on the taskbar, without the
focus. Opened from there it has its saved size, maximized too. Check: `check/shell_check.py low`.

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
  `show_window` has returned. From the moment the window closes until then a second start can tell that this one is ending
  (`suitewin.StillClosing`, README.md step 2).
- **Sign-out and shut-down.** Nobody is asked and `on_close` is not called. An unseen window of the Python process gets Windows'
  message; the place is saved, running calls get 1.5 seconds, then `signing_out()` runs, all inside that message. Windows waits
  about 5 seconds in all: keep `signing_out()` under 3. It runs in its own thread, the page is usually still there and may be
  asked (short limit). It must not wait for `show_window` to return.
- **Links.** `link` carries http(s) addresses only; anything else (`file:`, `ms-settings:`...) comes as `blocked`. To open one:
  `if m["ev"] == "link": self.open_link(m)`. It opens the owner's default browser, only right after his own click or Enter, one
  link per press, and never in a hidden window. Never pass an address to `os.startfile` or `webbrowser` yourself.
- Answers must be plain JSON: NaN or Infinity makes that call fail in the page (and is logged).
- `OVERARCH_SHELL` (another copy of the window program) counts in hidden windows only.
- No sound from a test: a hidden window is always mute; `TESTS_SILENT=1` also mutes a shown one and the "still closing" message. It does not reach
  the app's own `MessageBoxW`, a browser the test starts itself, or `speechSynthesis`. Check: `check/shell_check.py sound`.
- A hidden window that starts maximized is shown first and made large afterwards, while it is switched off, so that it never takes the
  keyboard: wait for `IsZoomed`, don't ask once. Check: `python check/shell_check.py front`.
- The window program is tied to the app's process: it ends when the app ends, also when either of them hangs.
- **File dialogs.** What a program of the window's job starts through Windows' "open" joins the job and is ended with the app
  (tried 2026-12-27 with our own Python, not with a dialog). So something he starts from the right-click menu of
  `shell.do("dialog")` most likely goes when the app is closed. Try it before moving an app with dialogs, or open them from Python.

## Parts
Each is off unless the app asks for it; an app that asks for nothing loads neither `suiteparts.py` nor `parts.cjs`. To begin: put
`shell/suiteparts.py` into the app's package (for red lines `shell/spelling.py` too), then `python sync.py <app folder>`; the
app's release list has to name the new files (`words/*` as well). In short, with what to test: `../TAKE-IN.md`; per app: `../for-<app>.md`. An unknown name or a part without the one it needs is a
`ValueError` at the start.

```python
class Hub(suitewin.Window):
    parts = {"text": True, "tray": True}      # only what this app wants
```
```js
Suite.init({ back: () => goBack(), search: '#q' });     // what needs nothing from Python
```

| Part | Switched on by | What the app adds |
|---|---|---|
| Right-click in text | `"text": True` | nothing. The app's own menu wins if it calls `preventDefault()` or opens `Suite.menu` at once (not after an `await`). `data-secret` on a field: Paste only, as in password and one-time-code fields |
| All keys with `?` | `init({keys: [['Anywhere', [['Ctrl K', 'Jump']]]]})` | its own list; the kit adds its own active keys. `Suite.keyList()` gives it to a check |
| Where one left off | `"keep": {"tab": ("home", "list"), "scroll": range(0, 100000), "open": "id", "wide": bool}` | `Suite.keep('tab', 'list')`; at the start `await Suite.kept('open', id => items.has(id))`, `undefined` if it is gone. Never typed text. In `left.json` |
| Back | `init({back: fn})` | `fn`. Alt+Left (not in a field) and the mouse's side button; Settings closes first. Remove an own Alt+Left |
| Settings, search | `init({settingsKey: true, search: '#q'})` | Ctrl+, / Ctrl+F and `/`. `slash: false`: no `/`. `search` may be a function that gives the field |
| Text size | `"size": True` | nothing. Ctrl with + − 0, 80 to 150 %, a row in Settings. Look at the app at 150 % once. Not for an app that zooms something itself |
| Red lines | `"words": True` | `spellcheck="true"` on each field that wants them; brings the text menu along. Own words in `words.json`, or per book: `own_words()`, `own_word(word, add)`, and `self.more.new_words()` when another book opens |
| Files dragged out | `"drag": True` | `drag_file(id) -> Path or None`, `drag_folders() -> [Path]`; in the page `Suite.dragOut(node, () => id)` or a list of ids |
| Icon beside the clock | `"tray": True`, `icon=` in `show_window` | optional: `tray_menu()`, `tray_click(id)`, `self.more.put(tip=..., icon=...)` |
| Start with Windows | `"startup": True` with tray, `relaunch=` in `show_window` | the app must accept the argument `--quiet-start` (`suiteparts.QUIET`) and open its window as usual: the kit holds it back |
| Hotkey | `"hotkey": "Super+Alt+O"` with tray | `init({search})`, so that it opens ready to search |

Settings gets the card "This app" with the switches of the parts that are on.

**With the icon, "closed" has two meanings.**
- The X, Alt+F4 and the taskbar's Close only put the window away. `on_close` is **not** called then; `window_event` gets `away`, and
  `back` when it returns. Work that must be saved: do it on `away` too. The first time, a message says so and offers "Quit instead".
- A plain close message from another program (`_start_again`, Overarch's Close, the tests) and `self.quit()` end the app as ever,
  `on_close` included, also while the window is away. So a restart never leaves two programs. If `on_close` refuses or takes longer
  than 1.5 seconds, the window comes back, as it may be asking something.
- Away it stays loaded, draws nothing, and the page's timers run once a second at most. Python goes on: stop your own asking on `away`.
- A window that is away or was never shown is not visible to Windows (`IsWindowVisible`): whoever looks for the app's window must
  not leave out hidden ones. Overarch's `hub/winapi.py` does today, so it would take Overarch or Tether for closed.
- A quiet start sends `quiet` and calls `started_quietly()` if the app has it. If the icon can't be made, the window comes after all.

**Start with Windows** writes one value, named after `self.title`, under the owner's own `...\CurrentVersion\Run`, only by the switch,
and deletes it again by the switch. Switched off in Task Manager it shows as off and is never forced. A session of the Claude app
writes to a copy of the registry of its own: switch it on in the app itself. A check names a made-up key
(`check_run_key = r"Software\MyCheck-123"`) and removes it; without one a hidden window writes nothing.

**Hotkey**: two of Super (Win), Ctrl, Alt, Shift and a letter, digit, F key or Space; never Ctrl+Alt without Win (AltGr). Taken: it is
said in Settings, and asked for again for a minute, as the old program still has it during a restart.

**Red lines**: `words/en_US.dic` and `.aff`, version 2020.12.07 of the English Hunspell list (SCOWL, Kevin Atkinson), copied unchanged from
the LibreOffice installed on this PC. Free to use, copy, change, sell and pass on as long as `README_en_US.txt` with its notices stays
beside it. Chromium's own checker stays off; nothing goes online. Chromium looks at no word before the first real key or click in the window. A
field the page itself focuses shows its old mistakes from the first word typed; one the owner clicks into shows them at once. After "Add to my words"
and the like the kit has the field looked at again by itself (`again` in `parts.cjs`; the caret goes one step and back). That
works only while the owner's own focus is in the field, so the text menu leaves it there (`stay: true` in `Suite.menu`). After a focus
given back by the page an added word stays marked until the next word is typed; no other mark is lost. American spelling: "colour" is marked.

**Checks**: `python check/parts_check.py [part...]`, under the lock, about ten minutes for all. In a hidden window the clipboard, icon, hotkey and drag
are stand-ins: `self.shell.do("stand", what="menu" | "click" | "pick" | "press" | "state", ...)`. `check_parts` (a dict) and
`check_full_screen` change what a check starts with; both count in hidden windows only.
`python check/shell_check.py [part...]` is the check of the window itself (the same as `check/shell_check.py`) with this
folder's `shell/app`: run both after any change in `shell/`. Each makes a copy of the shared program out of links and removes it.
