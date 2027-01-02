# Suite kit

The look, the motion and the window of the suite, taken from Keystone, for the small apps that are a window with
one plain page (Overarch, Checkpoint, Foley, Airtime, Tether, Commons). The window itself is the shared Electron window: `shell/`. Every value comes from `docs/keystone-reference.md`; when
Keystone's code and this kit differ, Keystone's code wins.

| File | Goes to | What it is |
|---|---|---|
| `suite.css` | `<package>/page/` | tokens (dark, light), bars, controls, cards, table, menu, dialog, toast, Settings, reduced motion |
| `suite.js` | `<package>/page/` | one global, `Suite`: title bar, full screen, theme, Settings, menus, dialogs, toasts, motion |
| `icons.js` | `<package>/page/` | `SuiteIcons`: 53 Lucide icons (made by `work/icons/make-lucide.mjs`; its first comment, the licence, stays in) |
| `shell/` | `<package>/` | the shared window (`shellwin.py`, `suitewin.py`) and the parts an app asks for: `shell/README.md` |
| `winmotion.py` | `<package>/` | the morph of maximize, restore and full screen |

Stays here: `sync.py`, `test_winmotion.py`, `logo.py`, `check/` (`compare.mjs`: the comparison with Keystone; the rest under "Checks").

**Change the kit only here**, then run `python sync.py <app folder>...` for every app. Never edit an app's copy:
`python sync.py --check <app folder>...` fails when one differs (each app's tests should call it).

## Taking it into an app

1. `python sync.py "D:\claude\<app>"`. The app folder needs exactly one package with `window.py` and `page/`.
2. `window.py`:
   - `from . import suitewin`; `class Hub(suitewin.Window)`. It needs `self.data`, `self.hidden`, `self.win`, `self.hwnd`,
     `self.log(text)`, `self._read(name)`, `self._write(name, dict)`. `_write` raises an `OSError` or gives `False` when nothing was
     saved; any other answer counts as saved. `LOOK = "..."` when the look is not kept in
     `settings.json`.
   - In `__init__`: `self.look_load()` (gives `theme`, `reduce_motion`, `keep`, `brought`, `full`) once `data` is set.
   - Delete the app's own `EDGES`, `WM_BRING`, `PLACEMENT`, `tint`, `chrome`, `forward`, `place`, `apply_place`,
     `save_place` and the `_u` entries only they used. Use `suitewin.WM_BRING`.
   - `allowed()`: first `known = self.win_allowed(name, args)`, and when it is not `None`, return it. Drop the app's theme
     message (`hub_theme`, `app_theme`...).
   - `self.show_window(Api(self), html=..., origin=..., profile=..., then=...)`: size, colours, place, title bar, maximized
     start and the morph are its own work (`shell/README.md`).
   - `class Api(suitewin.WinApi)`: only the app's own messages; the window is `self._win`.
   - A second start that waits for the last run to end: `with suitewin.StillClosing(self.title, self.app_id, quiet=self.hidden) as note:`
     around the waiting loop, and `note.look()` each time round. After 2 seconds a small box says that the app is still closing and opens
     by itself; it goes when the waiting is over. It never comes for a run that is only slow to start. The app's own "try again"
     box comes after the `with`.
   - Something to end before Windows signs out (a server, a copy): define `signing_out()`, done within 3 seconds; the
     place is saved already and signing out is never held up.
   - `build_page`: `"THEME": self.look_class()` and `**suitewin.page_parts()`.
   - Settings of the app in the same file: write them merged (`look_save(name=value)` does), or theme and motion are lost.
3. `index.html`: `/*SUITE_CSS*/` before the app's CSS; `/*SUITE_ICONS*/` and `/*SUITE_JS*/` in their own `<script>`s
   before the app's; the content security policy stays. The body:

```html
<header class="chrome">
 <div class="tbar"><span class="wtitle"><!-- the line logo.py prints --></span></div>
 <div class="top"><nav class="tabs">...</nav><div class="tright"></div></div>
</header>
<main class="scroller"><div class="shell"><div class="titlerow"><h1>...</h1>...</div>...</div></main>
```
   **Logo:** `python -B "D:\claude\claude app\kit\logo.py" "D:\claude\claude app\logo\family\<app>\svg" <app>` prints one
   line: the approved mark and drawn name as inline SVG. Paste it into `.wtitle`. It takes the two files as they are and
   only turns the letter colour into `--ink`, the dots into `--blue` and the name's frame into 0 to 320 (its baseline), so
   the kit's CSS stands any app's logo as Keystone's: 16px mark, 6.35px gap, 15px name, `p` and `y` hanging below. No CSS
   of the app's own; both themes follow by themselves; no tile, no plain-type name, no version number. A line under the logo: `.wtitle.two` and `.wsub`. No tabs: a search field in `<div class="mid">`. Full-screen
   button, window buttons, resize strips and the gear are added by `Suite.init`.
4. `app.js`: delete the bar, drag, theme and focus code; call `Suite.init({cards: [...]})` once, before drawing, and
   `Suite.ready(run)` for the first call to Python.
5. `app.css`: only what the app alone has. No `:root` colours; white text on blue gets `var(--bluefill)` as its ground, not `var(--blue)`; `.btn.icon` becomes `.iconbtn`, `.banner` `.notice`.
6. **Icon and app id** (Windows caches both): copy the set to the app's `logo\<app>\`, and `icons\<app>.ico` to its `icon\`
   under a new file name (`<app>-1.ico`; the next change is `-2`). Point the window and the shortcut at it, and raise the
   number at the end of the app id by one, in the app and its shortcut together (the shortcut maker reads the same value).
   Steps for `apps.json`: `logo\family\WIRE-IN.md`; that file belongs to whoever works on Overarch.
7. The release list must name `page/*.css`, `page/*.js` and the two `.py` files.
8. Tests: the messages below refused with wrong arguments; full screen in and out; theme and motion kept. Overarch's
   `tests/window_check.py` has them all.

**Icons** (rules and swaps: `work\icons\SWAPS.md`): only Lucide. In the page `<svg class="ic" data-ic="gear"></svg>`, in a script
`Suite.icon('gear')`; `class="ic solid"` fills it (play, pause, a star that is on). In CSS: `var(--ic-updown | --ic-check | --ic-clear |
--ic-calendar | --ic-clock)`. Another icon: a line in `make-lucide.mjs`, run it, copy the result here. Never draw one by hand.

Messages: `win_state`, `win_min`, `win_zoom`, `win_close`, `win_fullscreen` (no arguments), `win_drag(edge)`,
`win_frame(width, height, full)`, `win_theme("dark" | "light")`, `win_motion(true | false)`. Nothing else is added,
unless the app asks for parts (`shell/README.md`, "Parts").

## Suite, in short

| Call | Does |
|---|---|
| `init({cards, onSettings, beforeClose, keys, back, settingsKey, search, slash, searchKeys, toastUnder})` | `keys` to `slash`: `shell/README.md`, "Parts". `toastUnder: '<selector>'`: messages begin under the lowest edge of it that is in sight and leaves them room, else under the bar. `searchKeys: 'Ctrl K'` (or a list): the keys with which the app itself opens its search; the list of keys then has one line, `Ctrl K or / or Ctrl F`, and the app leaves its own out. Builds the bar and Settings. `cards`: functions giving `Suite.card(...)` nodes; `beforeClose` is awaited (3 s at most) before the red button closes; when it fails or takes longer, the page says "Couldn’t save before closing" and closes |
| `card(title, nodes)`, `row(label, control, hint)` | parts of a Settings page |
| `settings(on)`, `busy()` | open or close Settings; true while a menu, a dialog or Settings is open: the app's own keys should rest then |
| `call(name, ...args)`, `ready(run)` | the Python side; `call` gives `null` on any failure and after 15 s; `callLong(name, ...args)` has no limit. The console names the call and the kind of failure, once each |
| `el(tag, class, text)`, `btn(text, class, run, {disabled})`, `icon(name)` | nodes; text is always text |
| `disable(button, 'Choose two clips first')` | off, and why: the reason is its tooltip and read out, Tab still gets there, a press does nothing. `false`: on again with its own tooltip; `true`: off without a reason, as `button.disabled`. Use it for both ways, don't mix it with `button.disabled` |
| `menu(at, items, {label})` | `at`: a control, or `{x, y}` for a right click. Items `{text, on, icon, count, title, danger, disabled, run, value, key, items}`, `'-'`, `{head}`; `disabled: 'reason'` as with `disable`, `true` is passed over; `key: 'Ctrl D'` stands grey at the right (the app handles the key itself); `items: [...]` is a list that opens beside the row (right arrow, a press, the resting mouse; left arrow goes back), its value comes out of the same promise, `filter` on the row gives it a field of its own; `{filter: 'Find a folder'}` puts a search field on a long one |
| `dialog({title, body, foot, wide, mayClose})`, `confirm({title, text, ok, cancel, danger})` | `foot: [buttons]`: a row under the body that never scrolls away, the main one (blue, else red) at the right, a line above while the body can scroll. The keyboard starts in a field, else on the blue button, never on a red one: then on the button beside it (Cancel). `confirm` resolves to true or false; `mayClose: () => false` holds a dialog open (Close, Esc, a press beside it) |
| `toast(text, {kind, ms, button})` | `kind`: `ok`, `warn`, `error`. The same text again within 4 s takes the place of the old one (not when one has a button) |
| `page(swap)` | another tab or view: `swap` changes what is shown |
| `list(box, change)` | a filter or a new order of `box`'s children |
| `show(node, on)` | a message or notice that comes or goes (it hides 220 ms later) |
| `outline(node, fromRect, back)` | the base of all of these: a panel opening out of a rect, or going back into it |
| `pick(group, button)`, `seg(choices, value, run, label)`, `toggle(on, run, label)` | the lens in `.tabs` and `.seg`, a new segmented control, a switch |
| `when(seconds)` | a date as `2026-12-22 5:31 PM` (`when(seconds, true)` with seconds): tables and logs |
| `ago(time)`, `agoNode(time)` | the same for people, seconds or a Date: `just now`, `12 min ago`, `today 5:08 AM`, `yesterday 9:30 PM`, `Dec 24, 5:31 PM`, with the year when it is another one; `''` for what is no time. `agoNode`: a `<time>` with the full date as its tooltip. The text does not count on by itself: draw it again |
| `empty({title, text, button: {text, run, primary}})` | a place with nothing in it. Three cases, three texts: nothing yet (what to do first), nothing found (`Clear search`), couldn't be read (what happened, `Try again`) |
| `keys()`, `keyList()`, `keep(name, value)`, `kept(name, known)`, `dragOut(node, ids)` | parts an app asks for: `shell/README.md`, "Parts" |
| `arrow()` | the double arrow at the end of a button that opens a list of choices (`btn.append(Suite.arrow())`), as a `<select>` has it; the single `down` is only for something that folds open |

The bar under the title bar is 50.85 px high whatever is in it (Keystone's height with its tabs; with the title bar 92.85 px): put
nothing higher than 34 px there. While Settings is open no tab is lit, only the gear. A busy button that must keep the focus gets
`aria-disabled="true"` instead of `disabled`; the app must ignore presses on it. The focus ring of a blue button lies outside it:
leave 4 px of room, a clipping box would cut it (dialogs have it).
A row of Settings with one switch or one button never breaks; with more in it, what doesn't fit beside 220 px of text goes below it, at
the left. To aim at, every control of the kit is 24 px high, whatever its picture measures; `class="aim24"` gives the same to a small
button, fold or link of an app that has that much room around it (two areas must never overlap; it uses `::before`). Tabs wider than
their room fade and show a small arrow where they go on.

**Blue:** `--blue` is the owner's colour, for lines, icons, rings and ticks. `--bluefill` is the same hue just dark enough for white text
(4.5 to 1: dark theme `#3a69ff`, 4.52; light theme the blue itself, 5.17). Only the ground right behind white text takes it.
Said by the kit itself, as a toast: full screen or the window's size that did not change, a setting that could not be kept.

Every `<select>` opens the suite's menu by itself, and `change` fires as usual. Esc closes, in this order: menu, dialog,
the app's own (it must call `preventDefault` when it used the key), Settings, full screen.
Text on the page cannot be marked with the mouse; `class="copyable"` allows it (a path, an error).
An element in motion gets a neighbour `<i class="rim">`: leave it out of `:nth-child` rules and child counts.

## Checks

- `python check/parts_check.py`: the parts of `shell/README.md`, and that an app without them behaves as with the kit before
  (`OLD_KIT=<folder>` names the one to compare with)
- `python test_winmotion.py`
- `python check/faults_check.py` and `node check/faults.mjs`: what goes wrong is said once in the app's log or the page's console,
  without what was in it, and closing keeps its time limits
- `python check/shell_check.py`: the shared window by itself
- `python check/drag_check.py`: the title bar moves the window and its top edge sizes it, on a hidden desktop
- `node check/across.mjs [kit] [kit before] [menus] [panels] [look]`: everything of 2027-01-01 (names, questions, messages, rows, room to
  aim, times, tabs, lists beside), about a minute; with a kit before, also the same pictures
- `node check/menus.mjs`: menus and outlines; `node check/parts.mjs <page.html>`: menu filter, held dialog and the like on an app's page
- `node check/compare.mjs <dark.html> <light.html>`: the app's page as files (Overarch: `python tests/shots.py <folder>
  --pages`) against Keystone's real page, about 130 values per theme and kind. `check/explained.json` lists the wanted
  differences. A window or headless browser: take the lock of the look audit first while that work runs.
