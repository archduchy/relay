'Relay (the Claude Control Hub) desktop app:'
from __future__ import annotations

import atexit
import base64
import collections
import ctypes
import html as _html
import json
import os
import subprocess
import sys
import threading
import time
import traceback
from ctypes import wintypes as W
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
import carry  # noqa: E402  the page's settings from the window before this one
import winmotion  # noqa: E402  the window morph (ctypes only; reads the page's curve from public/)
import winshell  # noqa: E402  taskbar badge, tray icon and notices (ctypes only)
from kit import suitewin  # noqa: E402  the shared window

TITLE = "Relay"
APP_ID = "ClaudeControlHub.Desktop.M2"  # the taskbar caches its icon by this ID too; a second start finds the window by it
# named for the design: Explorer caches a window's icon by path, so a changed mark needs a new file name
ICON = HERE / "control-hub-m2.ico"
NAMES = ("win_state", "win_frame", "win_drag", "win_min", "win_zoom", "win_fullscreen", "win_close",
         "win_badge", "win_notify", "win_mini")
LOCAL = ("win_state", "win_frame", "win_drag", "win_min", "win_zoom", "win_fullscreen", "win_close")  # our own two pages
SIZE, MIN_SIZE = (1280, 860), (800, 500)
LONGEST = 4096  # characters: the longest arguments a call of the page ever needs
LOG_CAP = 200_000  # bytes; past this the oldest half of app.log is dropped
FIRST_LIMIT = 115.0  # seconds: longer than the kit may take to end a closed window (its CALL, END and KILL limits: 108); only then is the way free
# another pair of ports when a second session has a test hub on these: HUB_SELFTEST_PORTS=4394,4395
SELFTEST_PORT, NOHUB_PORT = (int(x) for x in os.environ.get("HUB_SELFTEST_PORTS", "4398,4399").split(","))

def _desktop_dir(env=None) -> Path:
    '<hub data folder>/desktop:'
    e = os.environ if env is None else env
    return (ROOT / (e.get("HUB_DATA_DIR") or "data")).resolve() / "desktop"

# Where the app keeps its things. The self-test points every path at a temp folder; nothing else changes them.
_D0 = _desktop_dir()
_CFG: dict = {"dir": _D0, "log": _D0 / "app.log", "profile": _D0 / ".window",
              "mutex": "Local\\" + APP_ID, "app_id": APP_ID, "device": "Desktop app", "env": None,
              "hooks": {}, "break": (),
              "shell": None}
_LOG_LOCK = threading.Lock()
_W: dict = {"hwnd": 0, "nav_blocked": collections.deque(maxlen=64), "blocked": collections.deque(maxlen=64), "new_windows": 0,
            "forwards": 0, "hub": None, "signed": None, "mode": "starting", "state_ignored": None, "state_applied": None,
            "loaded": threading.Event(), "local_loads": 0, "closed": False, "keep": [],
            "page": None,  # the tab last shown (None: not known, so the start page)
            "refused": False, "failed": False,  # a hub page refused because the port is not our hub's; a page that did not load
            "ours_at": 0.0,  # when the port was last proven ours
            "old_hub": None,  # the pid of a hub from before the login field `window`: no sign-in to that one
            "wake": threading.Event(), "crashes": 0, "recovered": 0,  # the watcher (_watch)
            "win": None, "shell": None, "opened": collections.deque(maxlen=16),  # opened: sessions opened from a notice
            "asked": collections.Counter(),  # the guard's questions: yes, no, probe
            "shut": None, "focused": 0}  # our page for a window whose locks do not hold; how often the window was in front
# The hub is loaded only when every one of these is True (fail closed): see _prove.
_GATE: dict = {"api": False, "guard": False, "other": False}
LOGIN = "/login.html#window"  # the sign-in page, covered with "Signing in" as long as the window does it by itself (login.js)
PROBE = "/__guard-probe"  # asked for by our own page to see that the guard is there; it never reaches the port
OTHER = "https://relay-probe.invalid/"  # a name that exists nowhere (RFC 2606), should the lock ever fail
_HIDDEN: dict = {"on": False}  # the self-test's window: never seen, never active, no taskbar button


def _box(text: str) -> None:
    """Something went wrong before or without a window: say so (pythonw has no console). Never in a self-test."""
    if not _HIDDEN["on"]:
        try:
            ctypes.WinDLL("user32").MessageBoxW(None, ctypes.c_wchar_p(text), ctypes.c_wchar_p(TITLE), 0x10010)
        except Exception:
            _log()


def _log(message: str | None = None) -> None:
    """Append the current traceback (or `message`) to app.log; keeps the file under LOG_CAP. Never raises."""
    body = (str(message) + "\n") if message else traceback.format_exc()
    text = f"--- {time.strftime('%Y-%m-%d %H:%M:%S')} [{threading.current_thread().name}]\n{body}"
    log = Path(_CFG["log"])
    with _LOG_LOCK:
        try:
            if log.is_file() and log.stat().st_size + len(text) > LOG_CAP:
                old = log.read_text(encoding="utf-8", errors="replace")
                old = old[len(old) // 2:]
                cut = old.find("\n--- ")
                log.write_text(old[cut + 1:] if cut >= 0 else "", encoding="utf-8")
            with open(log, "a", encoding="utf-8") as f:
                f.write(text)
        except OSError as e:
            if sys.stderr:  # None without a console
                print(f"app.log not written: {e!r}", file=sys.stderr)


def _hub_side():
    """hub_side reads HUB_PORT at import, so it is imported only when first needed (after the self-test sets it)."""
    if str(HERE) not in sys.path:
        sys.path.insert(0, str(HERE))
    import hub_side
    hub_side.LOG = _log
    return hub_side


# ---- Win32 -------------------------------------------------------------------------------------------------------
def _u32():
    """A private user32 with full 64-bit signatures (suitewin and winmotion have their own)."""
    u = getattr(_u32, "dll", None)
    if u is not None:
        return u
    u = ctypes.WinDLL("user32", use_last_error=True)
    vp, pt, rc = ctypes.c_void_p, ctypes.POINTER(W.POINT), ctypes.POINTER(W.RECT)
    for name, args, res in (
            ("GetWindowLongPtrW", [W.HWND, ctypes.c_int], vp),
            ("SetWindowLongPtrW", [W.HWND, ctypes.c_int, vp], vp),
            ("SetWindowPos", [W.HWND, W.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, W.UINT], W.BOOL),
            ("PostMessageW", [W.HWND, W.UINT, W.WPARAM, W.LPARAM], W.BOOL),
            ("IsZoomed", [W.HWND], W.BOOL),
            ("IsIconic", [W.HWND], W.BOOL),
            ("IsWindow", [W.HWND], W.BOOL),
            ("GetDpiForWindow", [W.HWND], W.UINT),
            ("GetSystemMetricsForDpi", [ctypes.c_int, W.UINT], ctypes.c_int),
            ("GetSystemMetrics", [ctypes.c_int], ctypes.c_int),
            ("GetCursorPos", [pt], W.BOOL),
            ("GetAsyncKeyState", [ctypes.c_int], ctypes.c_short),
            ("GetWindowRect", [W.HWND, rc], W.BOOL),
            ("GetClientRect", [W.HWND, rc], W.BOOL),
            ("ShowWindow", [W.HWND, ctypes.c_int], W.BOOL),
            ("MonitorFromWindow", [W.HWND, W.DWORD], W.HMONITOR),
            ("MonitorFromRect", [rc, W.DWORD], W.HMONITOR),
            ("MonitorFromPoint", [W.POINT, W.DWORD], W.HMONITOR),
            ("GetMonitorInfoW", [W.HMONITOR, vp], W.BOOL),
            ("GetAncestor", [W.HWND, W.UINT], W.HWND),
            ("GetWindow", [W.HWND, W.UINT], W.HWND),
            ("GetClassNameW", [W.HWND, W.LPWSTR, ctypes.c_int], ctypes.c_int),
            ("GetWindowTextW", [W.HWND, W.LPWSTR, ctypes.c_int], ctypes.c_int),
            ("SetWindowPlacement", [W.HWND, vp], W.BOOL),
            ("AllowSetForegroundWindow", [W.DWORD], W.BOOL),
            ("GetWindowThreadProcessId", [W.HWND, ctypes.POINTER(W.DWORD)], W.DWORD),
            ("EnumWindows", [vp, W.LPARAM], W.BOOL),
            ("GetPropW", [W.HWND, W.LPCWSTR], W.HANDLE),
            ("GetForegroundWindow", [], W.HWND)):
        f = getattr(u, name)
        f.argtypes, f.restype = args, res
    _u32.dll = u
    return u


class MONITORINFO(ctypes.Structure):
    _fields_ = [("cbSize", W.DWORD), ("rcMonitor", W.RECT), ("rcWork", W.RECT), ("dwFlags", W.DWORD)]


def _monitor_info(hmon):
    mi = MONITORINFO(cbSize=ctypes.sizeof(MONITORINFO))
    return mi if hmon and _u32().GetMonitorInfoW(hmon, ctypes.byref(mi)) else None


def _monitor_rect(h: int):
    mi = _monitor_info(_u32().MonitorFromWindow(h, 2))  # MONITOR_DEFAULTTONEAREST
    return mi.rcMonitor if mi else None


def _window_rect(h: int) -> list[int]:
    rc = W.RECT()
    _u32().GetWindowRect(h, ctypes.byref(rc))
    return [rc.left, rc.top, rc.right, rc.bottom]


def _rects(h: int) -> dict:
    """Window rect and its monitor's rect, in physical pixels [left, top, right, bottom] (for win_state)."""
    try:
        if not h:
            return {}
        rc = W.RECT()
        _u32().GetWindowRect(h, ctypes.byref(rc))
        m = _monitor_rect(h)
        return {"rect": [rc.left, rc.top, rc.right, rc.bottom], "monitor": [m.left, m.top, m.right, m.bottom] if m else None}
    except Exception:
        _log()
        return {}


def _taskbar_over(h: int) -> bool:
    """Is a taskbar of this window's monitor drawn above the window?"""
    u, x = _u32(), h
    name = ctypes.create_unicode_buffer(64)
    for _ in range(2000):
        x = u.GetWindow(x, 3)  # GW_HWNDPREV
        if not x:
            return False
        u.GetClassNameW(x, name, 64)
        if name.value in ("Shell_TrayWnd", "Shell_SecondaryTrayWnd") and u.MonitorFromWindow(x, 2) == u.MonitorFromWindow(h, 2):
            return True
    return False


def _handed(api) -> list:
    """The names the page gets: every public method of the api, as suitewin.show_window hands them over."""
    return sorted(n for n in dir(api) if not n.startswith("_") and callable(getattr(api, n)))


# ---- the mini window (F27): the same window made small and kept on top -----------------------------------------------
_MINI: dict = {"on": False, "place": None, "fs": False,  # where the normal window goes back to (and whether to full screen)
               "real": None,  # its rect as it stood: a window snapped to half the screen has another "normal" rect
               "rect": None, "next": None}  # its own place, remembered over restarts; the one it is about to take
# what is seen of it at 100 % scaling: its first size, the smallest and the largest it can be dragged to
_MINI_SIZE, _MINI_MIN, _MINI_MAX = (380, 160), (300, 120), (640, 420)
_MINI_GAP = 16  # from the corner of the screen, the first time
_EDGE = (16, 8)  # the unseen strips for resizing that the window program counts into its smallest size


def _mini_px(h: int, size) -> tuple[int, int, int]:
    """Window size for a visible size at 100 %, and the invisible resize border (left, right and below) it includes."""
    u = _u32()
    dpi = u.GetDpiForWindow(h) or 96
    b = u.GetSystemMetricsForDpi(33, dpi) + u.GetSystemMetricsForDpi(92, dpi)
    return round(size[0] * dpi / 96) + 2 * b, round(size[1] * dpi / 96) + b, b


def _mini_fit(h: int, rect) -> list:
    """rect in the mini window's limits and wholly inside the work area of the monitor nearest to it."""
    (w0, h0, b), (w1, h1, _) = _mini_px(h, _MINI_MIN), _mini_px(h, _MINI_MAX)
    l, t, r, bt = rect
    rect = [l, t, l + min(max(r - l, w0), w1), t + min(max(bt - t, h0), h1)]
    mi = _monitor_info(_u32().MonitorFromRect(ctypes.byref(W.RECT(*rect)), 2))  # MONITOR_DEFAULTTONEAREST
    if not mi:
        return rect
    a = mi.rcWork
    return winshell.fit_inside(rect, (a.left - b, a.top, a.right + b, a.bottom + b))  # the invisible border may hang over


def _mini_rect(h: int) -> list:
    """Where the mini window goes: its last place, else the lower right corner of the window's monitor."""
    if _MINI["rect"]:
        return _mini_fit(h, _MINI["rect"])
    w, ht, b = _mini_px(h, _MINI_SIZE)
    a = _monitor_info(_u32().MonitorFromWindow(h, 2)).rcWork
    gap = round(_MINI_GAP * (_u32().GetDpiForWindow(h) or 96) / 96)
    r, bt = a.right - gap + b, a.bottom - gap + b
    return _mini_fit(h, [r - w, bt - ht, r, bt])


def _normal_rect(h: int):
    """The window's normal rect in screen pixels, also while it is minimized."""
    wp = suitewin._placement(h)
    if wp is None:
        return None
    (ox, oy), n = _ws_offset(h), wp.normal
    return [n.left + ox, n.top + oy, n.right + ox, n.bottom + oy]


def _mini_saved(kept: dict):
    """The mini window's saved place, or None. Off the screen or too big is put right when it is used."""
    got = kept.get("mini")
    if (type(got) is list and len(got) == 4 and all(type(v) is int and abs(v) <= 100_000 for v in got)
            and got[2] > got[0] and got[3] > got[1]):
        return got
    return None


# ---- window memory ---------------------------------------------------------------------------------------------------
def _ws_offset(h: int) -> tuple[int, int]:
    """WINDOWPLACEMENT uses workspace coordinates (relative to the primary work area) unless WS_EX_TOOLWINDOW."""
    if (_u32().GetWindowLongPtrW(h, -20) or 0) & 0x80:
        return 0, 0
    mi = _monitor_info(_u32().MonitorFromPoint(W.POINT(0, 0), 1))  # MONITOR_DEFAULTTOPRIMARY
    if not mi:
        return 0, 0
    return mi.rcWork.left - mi.rcMonitor.left, mi.rcWork.top - mi.rcMonitor.top


def _on_screen(rect) -> bool:
    """The window's top strip (where it is dragged from) lies on some monitor."""
    l, t, r, _b = rect
    strip = W.RECT(l + 40, t, max(l + 41, r - 40), t + 32)
    return bool(_u32().MonitorFromRect(ctypes.byref(strip), 0))  # MONITOR_DEFAULTTONULL


def _fit_monitor(rect: list) -> list:
    """A size saved on a bigger screen: cut down to its monitor's work area and moved inside it. Any other rect as it is."""
    mi = _monitor_info(_u32().MonitorFromRect(ctypes.byref(W.RECT(*rect)), 2))  # MONITOR_DEFAULTTONEAREST
    if not mi:
        return rect
    l, t, r, b = rect
    w = mi.rcWork
    border = 16  # the invisible resize border may hang over on both sides
    if r - l > w.right - w.left + border:
        l, r = w.left, w.right
    if b - t > w.bottom - w.top + border:
        t, b = w.top, w.bottom
    return [l, t, r, b]


# ---- the window -------------------------------------------------------------------------------------------------------
_SIZEMOVE_END, _DISPLAY, _SETTING = 0x0232, 0x007E, 0x001A  # WM_EXITSIZEMOVE, WM_DISPLAYCHANGE, WM_SETTINGCHANGE


class Relay(suitewin.Window):
    """The suite's window with the hub in it: the locks (guard, window_event), the mini window, the place on the screen."""
    LOOK = "theme.json"  # {"theme": "dark" | "light"}, as the window before this one kept it

    def __init__(self, hs):
        self.hs, self.title, self.app_id, self.hidden = hs, TITLE, _CFG["app_id"], bool(_HIDDEN["on"])
        self.data, self.log = Path(_CFG["dir"]), _log
        self.button = winshell.message("TaskbarButtonCreated")  # Explorer has made (or made again) our taskbar button
        self._looking, self._look_again = False, False
        self.look_load()
        _MINI["rect"] = _mini_saved(self.kept("window.json"))

    def run_js(self, code: str):
        return self.shell.js(code)

    # ---- small files
    def _read(self, name: str) -> dict:
        """Only a missing file is empty. OSError: it is there and can't be read just now, so nothing may be saved over it."""
        p = self.data / name
        for left in range(20, -1, -1):
            try:
                d = json.loads(p.read_text(encoding="utf-8"))
                if isinstance(d, dict):
                    return d
                raise ValueError("not a list of names and values")
            except FileNotFoundError:
                return {}
            except (OSError, ValueError) as e:
                if left:
                    time.sleep(0.05)
                    continue
                if isinstance(e, OSError):
                    raise
                os.replace(p, self.data / (name + ".damaged"))  # kept, and the next save starts a new one
                self.log(f"{name} was damaged and is kept as {name}.damaged: {e}")
                return {}

    def _write(self, name: str, d: dict) -> bool:
        """False when it was not saved: suitewin counts on that."""
        try:
            tmp = self.data / (name + ".tmp")
            tmp.write_text(json.dumps(d), encoding="utf-8")
            for left in range(20, -1, -1):
                try:
                    os.replace(tmp, self.data / name)
                    return True
                except PermissionError:  # somebody reads the file just now (a virus scanner): once more in a moment
                    if not left:
                        raise
                    time.sleep(0.05)
        except OSError:
            self.log()
        return False

    # ---- what the page may call
    def allowed(self, name, args) -> bool:
        return _args_ok(name, args)

    # ---- the guard: asked before every request to the hub's address, page loads, redirects and sockets too
    def may_ask(self, url: str, page: bool) -> bool:
        """True only for the hub's own address, while every safety step holds and the port is proven to be our hub's."""
        hs, asked = self.hs, _W["asked"]
        if url.split("?")[0] == hs.HUB_ORIGIN + PROBE:
            asked["probe"] += 1
            return "guard-yes" in _CFG["break"]  # a self-test: a guard whose "no" would not count
        if not (hs.is_hub_url(url) and _gate_ok()):
            asked["no"] += 1
            return False
        if page:
            _remember_page(hs, url)
        ok = _port_ours(hs, page=page, api=urlsplit(url).path.startswith("/api/"))
        asked["yes" if ok else "no"] += 1
        if page and not ok:
            _W["refused"] = True  # no hub on the port, or another program: _watch shows our own page
            _W["loaded"].set()  # nothing more to wait for
            _W["wake"].set()
        return ok

    # ---- the window's news (the reader thread: nothing that waits)
    def window_event(self, m: dict) -> None:
        ev = m.get("ev")
        if ev == "window":
            _W["hwnd"] = self.hwnd
        elif ev == "loaded":
            _W["local_loads"] += bool(m.get("local"))
            _W["loaded"].set()
            _W["wake"].set()
            self.look_at_page()
        elif ev == "load-failed":
            _W["failed"] = True
            _W["loaded"].set()
            _W["wake"].set()
            if _W["shut"]:  # a window whose locks do not hold has only this page, and no watcher
                self._soon(_show_local, self, _W["shut"])
        elif ev == "page-gone" and m.get("reason") != "clean-exit":
            _W["crashes"] += 1
            _W["wake"].set()
        elif ev == "blocked":
            url = str(m.get("url"))
            probe = url in (OTHER, self.hs.HUB_ORIGIN + PROBE)
            if url == OTHER and "other" in _CFG["break"]:
                return  # a self-test: a lock on addresses that does not hold
            _W["blocked" if probe else "nav_blocked"].append(url if probe else url.split("?")[0][:60])
        elif ev == "link":
            self._link(m)
        elif ev == "focus":
            _W["focused"] += 1
            if _W["shell"]:
                _W["shell"].seen()  # in front: no notice waits
        elif ev == "message" and m.get("msg") == self.button:
            if _W["shell"]:
                _W["shell"].again()  # the badge again
        elif ev == "message" and _MINI["on"] and (m.get("msg") in (_SIZEMOVE_END, _DISPLAY)
                                                   or (m.get("msg") == _SETTING and m.get("wp") == 0x2F)):  # SPI_SETWORKAREA
            self._soon(self.mini_back)
        elif ev == "maximize" and _MINI["on"]:
            self._soon(self.mini_leave)
        elif ev == "closed":
            self._over()

    def window_lost(self, why: str) -> None:
        super().window_lost(why)
        self._over()

    def _over(self) -> None:
        _W["closed"] = True
        _W["loaded"].set()
        _W["wake"].set()
        self._soon(_shell_stop)

    def signing_out(self) -> None:
        _shell_stop()

    def _soon(self, fn, *a, **kw) -> None:
        def go():
            try:
                fn(*a, **kw)
            except Exception:
                if not _W["closed"]:
                    _log()
        threading.Thread(target=go, name=getattr(fn, "__name__", "soon"), daemon=True).start()

    def _link(self, m: dict) -> None:
        "A new window or a way out of the hub's address."
        url = str(m.get("url") or "")
        if self.hs.is_hub_url(url) and _gate_ok():
            self.shell.post("load", url=url)
        elif self.hs.is_hub_url(url) or not self.open_link(m):
            _W["new_windows"] += 1

    # ---- the page's theme (Settings > Look) and its tab, so the frame, the first paint and our own two pages match it
    # The bridge stays as it is: the window looks at the page itself, after every load and whenever the page asks for the
    # window's state (it does so right after a theme change and after a change of tab).
    def look_at_page(self) -> None:
        if _W["closed"]:
            return
        if self._looking:
            self._look_again = True
            return
        self._looking = True
        self._soon(self._look)

    def _look(self) -> None:
        try:
            while not _W["closed"]:
                self._look_again = False
                got = self.hs._run(self, f"location.origin==={json.dumps(self.hs.HUB_ORIGIN)}?[document.documentElement.classList."
                                         "contains('light')?'light':'dark',location.href]:null", 10)
                if type(got) is list and len(got) == 2:  # only a page of the hub: our own two are drawn from what is known
                    _remember_page(self.hs, str(got[1]))
                    if got[0] in suitewin.BACK and got[0] != self.theme:
                        self.look_save(theme=got[0])
                        self.tint()
                        self.shell.post("back", color=suitewin.BACK[got[0]])
                if not self._look_again:
                    break
        finally:
            self._looking = False

    # ---- the remembered place
    def place(self) -> dict | None:
        """The saved place, on the screen it is on now, or None (missing, damaged or off every monitor)."""
        s = self.kept("window.json")
        if not s:
            if (self.data / "window.json.damaged").exists():
                _W["state_ignored"] = "unreadable"
            return None
        try:
            rect = [int(v) for v in s["rect"]]
            w, h = rect[2] - rect[0], rect[3] - rect[1]
            fits = len(rect) == 4 and 300 <= w <= 20000 and 200 <= h <= 20000
        except (KeyError, TypeError, ValueError, IndexError):
            fits = False
        if not fits or not _on_screen(rect):
            _W["state_ignored"] = "off every monitor" if fits else "bad size"
            if not fits:
                self.log("the saved place of the window is not used: bad size")
            return None
        _W["state_applied"] = {"rect": _fit_monitor(rect), "max": bool(s.get("max"))}
        return dict(_W["state_applied"])

    def save_place(self) -> None:
        """On closing: the normal rect (screen pixels) and whether it was maximized (also when minimized or full screen)."""
        h, fs = self.hwnd, self.full
        if not _u32().IsWindow(h):
            self.log("the window's place can't be read and was not saved")
            return
        if _MINI["on"]:  # closed while small: the next start has the normal window
            _MINI["rect"] = _normal_rect(h) or _MINI["rect"]
        wp = fs.place if fs.on and fs.place else _MINI["place"] if _MINI["on"] else suitewin._placement(h)
        if wp is None:
            self.log("the window's place can't be read and was not saved")
            return
        ox, oy = _ws_offset(h)
        r = wp.normal
        d = {"rect": [r.left + ox, r.top + oy, r.right + ox, r.bottom + oy],
             "max": wp.show == 3 or (wp.show == 2 and bool(wp.flags & 2))}  # maximized; minimized from maximized
        if not self._write("window.json", {**d, "mini": _MINI["rect"]} if _MINI["rect"] else d):
            self.log("the window's place was not saved")

    # ---- coming forward
    def forward(self) -> None:
        """A second launch, the tray icon or a notice: the normal window, in front. The hidden self-test only counts it."""
        _W["forwards"] += 1
        self.brought += 1
        self._soon(self._forward)

    def _forward(self) -> None:
        if _MINI["on"]:
            self.mini_leave()
        if not self.hidden:
            _u32().AllowSetForegroundWindow(self.shell.pid)  # counts when we may: right after a click on our tray icon
            self.shell.post("forward")

    # ---- size switches: suitewin's, and the mini window's two
    def _stage_begin(self, seq: int, why: str, drawn: bool = True) -> bool:
        """The morph for this switch, or False and the plain one: also when it starts or ends on a monitor with another scaling."""
        fs, st = self.full, self.full.stage
        if not (st and st.ok) or _HIDDEN.get("noStage"):
            fs.path = "cloak: stage off"
            return False
        if not drawn:
            fs.path = "cloak: page not drawn"
            return False
        places = (suitewin._placement(self.hwnd), fs.place if fs.on else None, _MINI["place"] if _MINI["on"] else None)
        rects = [(p.normal.left, p.normal.top, p.normal.right, p.normal.bottom) for p in places if p]
        if _MINI["next"]:
            rects.append(tuple(_MINI["next"]))
        dpi = winmotion.monitor_dpis(self.hwnd, rects)
        forced = os.environ.get("HUB_STAGE_PATH") if self.hidden else None  # a self-test may force the mixed-scaling path
        fs.path = forced or winmotion.dpi_path(dpi["system"], dpi["monitors"])
        if fs.path != "stage":
            self.log(f"window switch {why}: {fs.path}")
            st.cancel("mixed-dpi")  # a stage still up from the last switch goes too
            return False
        if (began := st.begin(self.hwnd, seq, why)) is not None:
            return began
        fs.path, fs.drawn = "cloak: no picture", False  # as suitewin: the page's frame of this size is not there yet
        if self._off_screen() or not self._drawn() or self._off_screen():
            return False
        if (began := st.begin(self.hwnd, seq, why)) is not None:
            fs.path = "stage"
            return began
        if not self._off_screen():
            st.no_picture()
        return False

    def _begin(self, why: str, morph: bool, drawn: bool = True) -> int | None:
        """With fs.turn: the window is not to be seen until the page has drawn its new size. The number of this switch, or None:
        it was minimized or closed while its picture was taken, and nothing changes."""
        fs, staged = self.full, False
        with fs.lock:
            fs.seq += 1
            seq, fs.hidden = fs.seq, True
        try:
            staged = morph and self._stage_begin(seq, why, drawn)
            if morph and not staged and self._off_screen():
                with fs.lock:
                    fs.hidden = False
                return None
            self.shell.do("see", on=False)
        except Exception:
            self.log()
        fs.log.append({"ev": "cloak", "why": why, "seq": seq, "t": time.time() * 1000, "stage": staged, "path": fs.path})
        return seq

    def _full(self, on: bool, place=None) -> None:
        if on:
            self.full.place = place
        self.shell.do("full", on=on)
        self.full.on = on
        self.tint()

    def mini_enter(self) -> None:
        u, fs, h = _u32(), self.full, self.hwnd
        with fs.turn:
            iconic = bool(u.IsIconic(h))
            drawn = iconic or self._drawn()
            if not iconic and self._off_screen():  # minimized or closed while it waited
                return
            was_full = fs.on
            place = fs.place if was_full else suitewin._placement(h)
            if _MINI["on"] or place is None or _W["closed"]:
                return
            if place.show == 2:  # minimized: back to what a click on its taskbar button would have brought
                place.show = 3 if place.flags & 2 else 1
            real = _window_rect(h) if not (was_full or iconic or u.IsZoomed(h)) else None
            rect = _MINI["next"] = _mini_rect(h)
            seq = self._begin("mini-in", not iconic, drawn)  # a minimized window has no picture to morph from
            if seq is None:
                _MINI["next"] = None
                return
            try:
                if was_full:
                    self._full(False)
                _MINI.update(on=True, place=place, fs=was_full, real=real, next=None)
                self.shell.do("minsize", w=_MINI_MIN[0] + _EDGE[0], h=_MINI_MIN[1] + _EDGE[1])
                # no maximize box: Windows would snap the small window to half a screen
                u.SetWindowLongPtrW(h, -16, (u.GetWindowLongPtrW(h, -16) or 0) & ~0x00010000)
                self.shell.do("top", on=True)
                wp = suitewin._placement(h)
                ox, oy = _ws_offset(h)
                wp.normal = W.RECT(rect[0] - ox, rect[1] - oy, rect[2] - ox, rect[3] - oy)
                wp.show, wp.flags = 4, 0  # SW_SHOWNOACTIVATE: normal size, and never the focus
                u.SetWindowPlacement(h, ctypes.byref(wp))
                # -1: on top of all windows. The shell's own "top" can leave it undone and still say it is done
                u.SetWindowPos(h, -1, rect[0], rect[1], rect[2] - rect[0], rect[3] - rect[1], 0x0010 | 0x0020 | 0x0200)
            except Exception:
                self.log()
            finally:
                _MINI["next"] = None
                self._size_moved(seq)

    def mini_leave(self, full: bool | None = None) -> None:
        """Back to the exact place, size and state from before. full: to full screen or not, whatever it was before."""
        u, fs, h = _u32(), self.full, self.hwnd
        with fs.turn:
            iconic = bool(u.IsIconic(h))
            drawn = iconic or self._drawn()
            if not _MINI["on"] or _W["closed"] or not iconic and self._off_screen():
                return
            place, real = _MINI["place"], _MINI["real"]
            full = _MINI["fs"] if full is None else full
            _MINI["rect"] = _normal_rect(h) or _MINI["rect"]
            seq = self._begin("mini-out", not iconic, drawn)
            if seq is None:
                return
            try:
                _MINI.update(on=False, place=None, fs=False, real=None)
                u.SetWindowLongPtrW(h, -16, (u.GetWindowLongPtrW(h, -16) or 0) | 0x00010000)
                self.shell.do("top", on=False)
                if self.hidden and place.show == 1:
                    place.show = 4
                u.SetWindowPlacement(h, ctypes.byref(place))
                u.SetWindowPos(h, -2, 0, 0, 0, 0, 0x0020 | 0x0002 | 0x0001 | 0x0010 | 0x0200)
                if real and real != _window_rect(h) and _on_screen(real):
                    u.SetWindowPos(h, None, real[0], real[1], real[2] - real[0], real[3] - real[1], 0x0004 | 0x0010 | 0x0200)
                self.shell.do("minsize", w=MIN_SIZE[0], h=MIN_SIZE[1])
                if full:
                    self._full(True, suitewin._placement(h))
            except Exception:
                self.log()
            finally:
                self._size_moved(seq)

    def mini_switch(self, on: bool | None = None) -> None:
        if not _MINI["on"] and on is not False:
            self.mini_enter()
        elif _MINI["on"] and on is not True:
            self.mini_leave()

    def mini_back(self) -> None:
        """After a drag, or when a monitor or the taskbar changed: all of the mini window stays on the screen, in its limits."""
        u, h = _u32(), self.hwnd
        with self.full.turn:
            if not _MINI["on"] or u.IsIconic(h):
                return
            now = _window_rect(h)
            want = _mini_fit(h, now)
            if want != now:
                u.SetWindowPos(h, None, want[0], want[1], want[2] - want[0], want[3] - want[1], 0x0004 | 0x0010 | 0x0200)
            _MINI["rect"] = want

    def win_frame(self, w: int, h: int, full: bool) -> dict:
        was, s = self.full.hidden, super().win_frame(w, h, full)
        return {**s, "shown": was and not s["hidden"]}  # shown: by this very frame

    def win_state(self) -> dict:
        s = super().win_state()
        return {"chrome": True, **s, "mini": bool(_MINI["on"]), "taskbarOver": bool(s["fullscreen"] and _taskbar_over(self.hwnd)),
                **_rects(self.hwnd)}


def _args_ok(name: str, params) -> bool:
    """The exact argument list each bridge method accepts from the page (anything else is refused before the call)."""
    if type(params) is not list:
        return False
    if name == "win_badge":
        return len(params) == 1 and type(params[0]) is int and 0 <= params[0] <= 9999
    if name == "win_notify":
        return (len(params) == 3 and all(type(p) is str for p in params) and bool(winshell.SESSION_ID.fullmatch(params[0]))
                and 1 <= len(params[1]) <= 120 and len(params[2]) <= 500)
    if name == "win_mini":
        return len(params) == 1 and type(params[0]) is bool
    if name == "win_drag" and not params:
        return True
    return name in NAMES and suitewin.Window.win_allowed(None, name, params) is True


def _guarded(fn, *a) -> dict:
    """Run a bridge method body; an exception goes to app.log and the page gets {"ok": false}, never a traceback."""
    try:
        return fn(*a)
    except Exception:
        _log()
        return {"ok": False}


def _do_badge(n) -> dict:
    s = _W["shell"]
    if not s:
        return {"ok": False}
    s.badge(n)
    return {"ok": True}


def _do_notify(sid, title, text) -> dict:
    s = _W["shell"]
    if not s:
        return {"ok": False}
    return {"ok": True, "result": s.notice(sid.lower(), title, text)}


class Api:
    """All the page can reach: the suite's seven window controls and the hub's own three (badge, notice, mini window; described
    for the page in BRIDGE.md). Relay.allowed has checked the arguments before one of these runs; none raises."""

    def __init__(self, win: Relay):
        self._w, self._kit = win, suitewin.WinApi(win)

    def win_state(self) -> dict:
        self._w.look_at_page()
        return _guarded(self._w.win_state)

    def win_frame(self, w: int, hgt: int, fs: bool) -> dict:
        """The page has drawn a frame at w x hgt device pixels with body.fs == fs: shows the window again after a size switch
        once that frame matches the window's new client size and state."""
        return _guarded(self._w.win_frame, w, hgt, fs)

    def win_drag(self, edge: str = "move") -> dict:
        """Hand a title-bar drag (edge "move") or top-edge resize ("n", "nw", "ne") back to Windows."""
        return _guarded(self._kit.win_drag, edge)

    def win_min(self) -> dict:
        return _guarded(self._kit.win_min)

    def win_zoom(self) -> dict:
        """The green light: leaves the mini window or full screen first, else maximize and back."""
        if _MINI["on"]:
            self._w._soon(self._w.mini_leave)
            return {"ok": True}
        return _guarded(self._kit.win_zoom)

    def win_fullscreen(self) -> dict:
        if _MINI["on"]:  # straight there
            self._w._soon(self._w.mini_leave, full=True)
            return {"ok": True}
        return _guarded(self._kit.win_fullscreen)

    def win_close(self) -> dict:
        return _guarded(self._kit.win_close)

    def win_badge(self, n: int) -> dict:
        """The number on the taskbar button; 0 takes it away."""
        return _guarded(_do_badge, n)

    def win_notify(self, sid: str, title: str, text: str) -> dict:
        """A Windows notice about session sid; a click on it opens that session."""
        return _guarded(_do_notify, sid, title, text)

    def win_mini(self, on: bool) -> dict:
        """The small window on top, or back to the normal one. The answer comes at once, the switch right after it."""
        self._w._soon(self._w.mini_switch, on)
        return {"ok": True}


# ---- the tray icon, the notices and the badge (winshell.py) ----------------------------------------------------------
_OPENING = threading.Lock()
_SHELL_LOCK = threading.Lock()
_OPEN_JS = """(()=>{if(location.origin!==ORIGIN)return 'away';if(location.pathname==='/login.html')return 'signin';
const e=new CustomEvent('hub-open-session',{detail:{id:ID},cancelable:true});window.dispatchEvent(e);return e.defaultPrevented?'page':'load'})()"""


def _shell_start(win: Relay) -> None:
    if win.hidden and _CFG["shell"] is None:
        raise RuntimeError("self-test without its stand-in for the tray and the taskbar")
    _W["shell"] = winshell.Shell(win.hwnd, str(ICON), _shell_act, lambda: _MINI["on"], _CFG["shell"], _log, TITLE)
    if _W["closed"]:
        _shell_stop()


def _shell_stop() -> None:
    """Returns when the icon is gone, also when another thread is taking it down just now: the program may end after this, and
    an icon left behind would stay until the mouse touches it."""
    with _SHELL_LOCK:
        s, _W["shell"] = _W["shell"], None
        if s is not None:
            s.close()


def _shell_act(what: str, sid) -> None:
    """The shell's thread: a click on the icon, in its menu or on a notice. Never waits."""
    win = _W["win"]
    if win is None or _W["closed"]:
        return
    if what == "open":
        win.forward()
        if sid:
            threading.Thread(target=_open_session, args=(sid,), name="hub-open", daemon=True).start()
    elif what == "mini":
        win._soon(win.mini_switch)
    elif what == "close":
        win.shell.post("close")  # the window only, the hub goes on


def _open_session(sid: str) -> str:
    """Show the session of a notice. The page is asked first (a cancelable "hub-open-session" event: BRIDGE.md); when it does
    not take it, the board's own address of the session is loaded, through the same locks as every load."""
    how = "none"
    try:
        with _OPENING:
            win, hs = _W["win"], _hub_side()
            if win is None:
                return how
            _wait(lambda: not _MINI["on"], 2)
            _wait(lambda: not win.full.hidden, 3)
            if _W["closed"] or _W["mode"] != "hub" or not winshell.SESSION_ID.fullmatch(sid):
                return how  # our own page is up: only the window came forward
            try:
                how = str(hs._run(win, _OPEN_JS.replace("ORIGIN", json.dumps(hs.HUB_ORIGIN)).replace("ID", json.dumps(sid)), 3))
            except Exception:
                _log()
                how = "load"
            if how not in ("away", "signin", "page"):
                how = "load"
                if _gate_ok() and _port_ours(hs, page=True):
                    _navigate(win, hs.HUB_ORIGIN + "/#s=" + sid)
                else:
                    how = "refused"
    except Exception:
        _log()
    finally:
        _W["opened"].append([sid, how])
    return how


def _wait(pred, secs: float, step: float = 0.05) -> bool:
    end = time.monotonic() + secs
    while not pred():
        if time.monotonic() >= end:
            return bool(pred())
        time.sleep(step)
    return True


# ---- the app's folder, one window at a time --------------------------------------------------------------------------
def _prepare_dir() -> dict:
    'Details left out.'
    d = Path(_CFG["dir"])
    out = {"dir": str(d), "made": not d.is_dir(), "acl": None}
    try:
        d.mkdir(parents=True, exist_ok=True)
        for k in ("log", "profile"):
            Path(_CFG[k]).parent.mkdir(parents=True, exist_ok=True)
    except OSError:
        _log()
    user = os.environ.get("USERNAME")
    icacls = Path(os.environ.get("SystemRoot") or r"C:\Windows") / "System32" / "icacls.exe"

    def own():
        try:
            r = subprocess.run([str(icacls), str(d), "/inheritance:r", "/grant:r", f"{user}:(OI)(CI)F"],
                               stdin=subprocess.DEVNULL, capture_output=True, timeout=15, creationflags=0x08000000)
            out["acl"] = r.returncode == 0
        except Exception:
            out["acl"] = False
            _log()
    if user and icacls.is_file():
        if out["made"]:
            own()
        else:
            threading.Thread(target=own, name="hub-acl", daemon=True).start()
    _W["dir"] = out
    return out


def _claim_instance() -> bool:
    """True for the first instance (it keeps the mutex for its life). A second one finds the first window (marked
    with a window property), lets it take the foreground, asks it to come forward and returns False. When there is no
    such window (the first one is still being built, or was just closed and is ending) it waits, and becomes the first
    instance if the mutex is let go meanwhile. When the first one has closed and Windows is still clearing it away, a small
    box says so."""
    end = time.time() + FIRST_LIMIT
    with suitewin.StillClosing(TITLE, _CFG["app_id"], quiet=bool(_HIDDEN["on"])) as note:
        while True:
            if _take_mutex():
                return True
            r = _forward()
            if r["ok"] or time.time() >= end:
                _W["forwarded"] = r
                return False
            note.look()
            time.sleep(0.2)


def _take_mutex() -> bool:
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
    k32.CreateMutexW.restype = ctypes.c_void_p
    h = k32.CreateMutexW(None, 0, _CFG["mutex"])
    err = ctypes.get_last_error()
    if h:
        _W["keep"].append(h)
    if h and err != 183:  # ERROR_ALREADY_EXISTS
        return True
    _release_instance()
    return False


def _release_instance() -> None:
    k32 = ctypes.WinDLL("kernel32")
    k32.CloseHandle.argtypes = [ctypes.c_void_p]
    while _W["keep"]:
        k32.CloseHandle(_W["keep"].pop())


def _find_window() -> int:
    u, found = _u32(), []

    def each(hwnd, _lp):
        if u.GetPropW(hwnd, _CFG["app_id"]):
            found.append(int(hwnd))
            return False
        return True
    cb = ctypes.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)(each)
    u.EnumWindows(ctypes.cast(cb, ctypes.c_void_p), 0)
    return found[0] if found else 0


def _forward() -> dict:
    u = _u32()
    h = _find_window()
    if not h:
        return {"ok": False, "hwnd": 0}
    if not _HIDDEN["on"]:
        pid = W.DWORD(0)
        u.GetWindowThreadProcessId(h, ctypes.byref(pid))
        u.AllowSetForegroundWindow(pid.value)
    return {"ok": bool(u.PostMessageW(h, suitewin.WM_BRING, 0, 0)), "hwnd": h}


# ---- the app's own two pages (starting, hub not reachable) -----------------------------------------------------------
# Keystone's bar (42 px, no line under it), its glass pill of lights on the right, its logo; both themes; no slide-in.
_PAGE_CSS = """:root{color-scheme:dark;--canvas:#111115;--bar:#0a0a0c;--ink:#f1f1f5;--ink2:#c8c8d2;--mute:#90909d;
--blue:#4B76FF;--fill:rgba(255,255,255,.07);--lgf:rgba(255,255,255,.055);
--lgsheen:linear-gradient(135deg,rgba(255,255,255,.12),rgba(255,255,255,.02) 38%,rgba(255,255,255,0) 62%,rgba(255,255,255,.045));
--lgsh:inset 0 1px 0 rgba(255,255,255,.30),inset 0 -1px 0 rgba(255,255,255,.07),inset 0 0 0 1px rgba(255,255,255,.08),inset 0 -12px 20px -14px rgba(255,255,255,.22);
--sans:-apple-system,"Segoe UI Variable Text","Segoe UI",system-ui,sans-serif}
:root.light{color-scheme:light;--canvas:#f5f5f7;--bar:#f5f5f7;--ink:#1d1d1f;--ink2:#424245;--mute:#67676c;--blue:#2F5BFF;--fill:rgba(118,118,128,.12);
--lgf:rgba(255,255,255,.42);--lgsheen:linear-gradient(135deg,rgba(255,255,255,.5),rgba(255,255,255,.1) 40%,rgba(255,255,255,0) 62%,rgba(255,255,255,.25));
--lgsh:inset 0 1px 0 rgba(255,255,255,.95),inset 0 -1px 0 rgba(255,255,255,.45),inset 0 0 0 1px rgba(0,0,0,.06),inset 0 -12px 20px -14px rgba(255,255,255,.8)}
*{box-sizing:border-box}html,body{margin:0;height:100%}body{background:var(--canvas);color:var(--ink);font:14px/1.5 var(--sans);
display:flex;flex-direction:column;overflow:hidden}
.tbar{position:relative;height:42px;flex:none;display:flex;align-items:center;justify-content:flex-end;padding:0 14px;
background:var(--bar);user-select:none;-webkit-user-select:none}
.wtitle{position:absolute;inset:0;width:max-content;margin:0 auto;pointer-events:none;display:flex;align-items:center;font:500 13px var(--sans);color:var(--ink2)}
.wlogo{--m:16px;--u:calc(var(--m)*.9375/320);display:flex;align-items:flex-end;height:var(--m);margin-bottom:4px}
.oam{width:var(--m);height:var(--m);margin-right:calc(var(--m)*.397);transform:translateY(calc(var(--m)*.109));background:center/contain no-repeat}
.oaw{width:calc(var(--u)*971);height:calc(var(--u)*420);margin-bottom:calc(var(--u)*-100);background:calc(var(--u)*-508) 0/calc(var(--u)*1478.78) calc(var(--u)*420) no-repeat}
.lights{display:flex;gap:8px;width:70px;justify-content:center;border-radius:99px;padding:4px 8px;background-color:var(--lgf);
background-image:var(--lgsheen);box-shadow:var(--lgsh),0 2px 8px rgba(0,0,0,.3)}
.lights button{width:12px;height:12px;flex:none;border-radius:50%;border:.5px solid rgba(0,0,0,.14);padding:0;display:grid;place-items:center;cursor:default}
.lights .c{background:#ff5f57}.lights .m{background:#febc2e}.lights .z{background:#28c840}
.lights svg{width:8px;height:8px;opacity:0;fill:none;stroke:rgba(0,0,0,.55);stroke-width:1.1;stroke-linecap:round}
.lights .f{fill:rgba(0,0,0,.55);stroke:none}.lights:hover svg{opacity:1}
body.inactive .lights button{background:var(--fill);border-color:transparent}
.rz{position:fixed;top:0;height:5px;z-index:9}.rz.n{left:8px;right:8px}.rz.nw{left:0;width:8px;cursor:nw-resize}.rz.ne{right:0;width:8px;cursor:ne-resize}.rz.n{cursor:n-resize}
main{flex:1;display:grid;place-items:center;padding:32px}
.card{max-width:560px;text-align:center}
h1{font:600 21px/1.3 var(--sans);margin:18px 0 8px;letter-spacing:-.022em}p{margin:6px 0;color:var(--ink2)}
code{font:13px ui-monospace,"Cascadia Code",Consolas,monospace;background:var(--fill);padding:2px 7px;border-radius:6px;color:var(--ink)}
.why{color:var(--mute);font-size:13px}
.dot{width:14px;height:14px;border-radius:50%;background:var(--blue);margin:0 auto;animation:breathe 1.6s ease-in-out infinite}
.dot.off{background:#ff5f57;animation:none}
@keyframes breathe{0%,100%{transform:scale(.72);opacity:.55}50%{transform:scale(1);opacity:1}}
@media (prefers-reduced-motion:reduce){.dot{animation:none}}"""

_PAGE_JS = """(()=>{const api=()=>window.pywebview&&pywebview.api;let down=null;
const bar=document.getElementById('tbar'),free=t=>!t.closest('button');
bar.addEventListener('mousedown',e=>{if(e.button===0&&free(e.target))down=[e.screenX,e.screenY]});
addEventListener('mousemove',e=>{if(down&&Math.abs(e.screenX-down[0])+Math.abs(e.screenY-down[1])>3){down=null;api()&&api().win_drag('move')}});
addEventListener('mouseup',()=>{down=null});
bar.addEventListener('dblclick',e=>{if(free(e.target)&&api())api().win_zoom()});
document.getElementById('wclose').onclick=()=>api()&&api().win_close();
document.getElementById('wmin').onclick=()=>api()&&api().win_min();
document.getElementById('wzoom').onclick=()=>api()&&api().win_zoom();
document.querySelectorAll('.rz').forEach(g=>g.addEventListener('mousedown',e=>{if(e.button===0&&api()){e.preventDefault();api().win_drag(g.dataset.rz)}}));
const act=()=>document.body.classList.toggle('inactive',!document.hasFocus());addEventListener('focus',act);addEventListener('blur',act);act();
let busy=0;const frame=()=>{if(busy)return;busy=1;requestAnimationFrame(()=>requestAnimationFrame(async()=>{try{const a=api();
 if(a){const s=await a.win_state();await a.win_frame(Math.round(innerWidth*devicePixelRatio),Math.round(innerHeight*devicePixelRatio),!!(s&&s.fullscreen))}}catch(e){}busy=0}))};
addEventListener('resize',frame);})();"""


def _page_logo(light: bool) -> str:
    """The pages' own logo files as styles (these two pages have no server to ask); the name in letters without them."""
    try:
        img = ROOT / "public" / "img"
        mark, word = ((img / n).read_bytes() for n in (("control-hub-mark-bare-light.svg", "control-hub-lockup.svg") if light else
                                                       ("control-hub-mark-bare.svg", "control-hub-lockup-on-dark.svg")))
        css = "".join(f".{c}{{background-image:url(data:image/svg+xml;base64,{base64.b64encode(b).decode()})}}"
                      for c, b in (("oam", mark), ("oaw", word)))
        return f'<style>{css}</style><span class="wlogo" role="img" aria-label="{TITLE}"><i class="oam"></i><i class="oaw"></i></span>'
    except Exception:
        _log()
        return TITLE


def _page(title: str, body: str) -> str:
    light = getattr(_W["win"], "theme", "dark") == "light"

    def button(cls, bid, name, icon):
        return f'<button class="{cls}" id="{bid}" title="{name}" aria-label="{name}"><svg viewBox="0 0 8 8">{icon}</svg></button>'
    return (f'<!doctype html><html lang="en"{" class=light" if light else ""}><head><meta charset="utf-8"><title>{_html.escape(title)}</title>'
            f'<style>{_PAGE_CSS}</style></head><body><div class="tbar" id="tbar"><div class="wtitle">{_page_logo(light)}</div>'
            '<div class="lights">' + button("m", "wmin", "Minimize", '<path d="M1.3 4h5.4"/>')
            + button("z", "wzoom", "Maximize", '<path class="f" d="M2 2h3.2L2 5.2zM6 6H2.8L6 2.8z"/>')
            + button("c", "wclose", "Close", '<path d="M1.6 1.6l4.8 4.8M6.4 1.6L1.6 6.4"/>') + '</div></div>'
            '<div class="rz nw" data-rz="nw"></div><div class="rz n" data-rz="n"></div><div class="rz ne" data-rz="ne"></div>'
            f'<main>{body}</main><script>{_PAGE_JS}</script></body></html>')


def _starting_page() -> str:
    return _page("Relay", '<div class="card"><div class="dot"></div><h1>Starting the hub</h1>'
                                '<p>One moment.</p></div>')


def _error_page(reason: str, title: str = "The hub could not be started", advice: str | None = None) -> str:
    advice = advice or (r'Run <code>npm start</code> in <code>D:\claude\claude app</code>. '
                        'This window opens the hub by itself as soon as it runs.')
    return _page("Relay: hub not reachable",
                 f'<div class="card" id="nohub"><div class="dot off"></div><h1>{_html.escape(title)}</h1>'
                 f'<p class="why">{_html.escape(reason)}</p><p>{advice}</p></div>')


def _reason(hs, r: dict) -> str:
    if r.get("notHub"):
        return r.get("reason") or f"Something else is using port {hs.HUB_PORT}."
    if r.get("error") == "NodeNotFound":
        return "Node.js was not found on PATH or in Program Files."
    if r.get("error"):
        return f"Starting it failed ({r['error']}). Is Node.js installed?"
    return f"Nothing answered on {hs.HUB_ORIGIN} in time."


# ---- the locks -------------------------------------------------------------------------------------------------------
def _gate_ok() -> bool:
    return all(v is True for v in _GATE.values())


def _prove(win: Relay, hs) -> None:
    """Before the hub is ever loaded, from our own starting page: does each lock really hold in this window? Closed until then."""
    _GATE["api"] = (_handed(_W["api"]) == sorted(NAMES)
                    and hs._run(win, "Object.keys(window.pywebview.api).sort().join()", 30) == ",".join(sorted(LOCAL)))
    if not _GATE["api"]:
        return
    for gate, url in (("guard", hs.HUB_ORIGIN + PROBE), ("other", OTHER)):
        for _ in range(3):  # a request of nothing, without cookies, that must be stopped before it leaves the window
            js = f"fetch({json.dumps(url)},{{mode:'no-cors',credentials:'omit',cache:'no-store'}}).then(()=>'through',()=>'refused')"
            got = hs._run(win, js, 30)
            if (got == "refused" and _wait(lambda: url in _W["blocked"], 5)  # the window program itself stopped it
                    and (gate == "other" or _wait(lambda: _W["asked"]["probe"] > 0, 5))):  # and it had asked us
                _GATE[gate] = True
                break
            if got == "through" or _W["closed"]:
                break
        if not _GATE[gate]:
            return


_PAGES = ("/", "/usage.html", "/devices.html", "/audit.html")


def _remember_page(hs, uri: str) -> None:
    """Which tab the window is on, to come back to it after a crash or a lost hub. Other addresses (sign-in) are not."""
    path = uri[len(hs.HUB_ORIGIN):].split("?")[0].split("#")[0]
    path = "/" if path == "/index.html" else path
    if path in _PAGES:
        _W["page"] = path


def _port_ours(hs, page: bool, api: bool = False) -> bool:
    """May a request go to the hub's port? A page (page=True) only when hub.pid's node process owns the port right now.
    Anything a shown page asks for: also while nothing listens (it simply fails, and the page says so). A look takes
    about 1.3 ms: every /api/ request (api=True) gets its own, page files share an answer of "ours" for 0.02 s, so another
    program that takes the port right after a stop gets no request with the sign-in cookie."""
    if not page and not api and time.monotonic() - _W["ours_at"] < 0.02:
        return True
    why = hs.verify_hub(_CFG["env"])["why"]
    _W["ours_at"] = time.monotonic() if why == "ours" else 0.0
    return why == "ours" or (not page and why == "nothing listening")


# ---- the app ---------------------------------------------------------------------------------------------------------
def _show_local(win: Relay, page: str, secs: float = 20) -> None:
    """One of our own two pages, and a moment for it to be there. They have the title bar and seven window calls, nothing else."""
    _W["loaded"].clear()
    win.shell.post("html", html=page)
    _W["loaded"].wait(secs)


def _navigate(win: Relay, url: str) -> None:
    """Load a hub address. The guard is asked about it like about every other load."""
    win.shell.post("load", url=url)


def _go(win: Relay, hs, path: str) -> bool:
    """A page of the hub instead of our own. False: refused or not loaded, and then _watch shows our page."""
    _W["loaded"].clear()
    _W["refused"] = _W["failed"] = False
    _navigate(win, hs.HUB_ORIGIN + path)
    _W["loaded"].wait(30)
    if _W["refused"] or _W["failed"]:
        return False
    _W["mode"] = "hub"
    return True


def _open_hub(win: Relay, hs, only_expired: bool) -> bool:
    """Back from one of our own pages to the hub, on the tab the window was on. A window that never signed in goes through the
    sign-in page as at a fresh start. False when the port is in other hands: then our page is there again."""
    if not _port_ours(hs, page=True):
        return False
    first = _W["signed"] is None
    if not _go(win, hs, LOGIN if first else _W["page"] or hs.START_PAGE):
        _show_local(win, _own_page(hs))  # the page that did not load has taken the place of ours
        return False
    _sign_in(win, hs, only_expired)
    return _W["mode"] == "hub"


def _sign_in(win: Relay, hs, only_expired: bool = False) -> None:
    ok = hs.sign_in(win, env=_CFG["env"], device_name=_CFG["device"], only_expired=only_expired,
                    page=_W["page"] or hs.START_PAGE)
    if not ok and hs.LAST["why"] == "old hub":  # no code was typed
        _W["old_hub"] = hs.verify_hub(_CFG["env"]).get("pid")
        _log("the hub on the port is from before 1.2.0: no sign-in")
        _show_local(win, _error_page("The hub is still running its old version, which this window does not sign in to.",
                                     "The hub needs a restart",
                                     r"Run <code>npm stop</code>, then <code>npm start</code> in <code>D:\claude\claude app</code>. "
                                     "This window then opens the hub by itself."))
        _W["mode"] = "error"
        return
    _W["signed"] = bool(ok or _W["signed"])


def _own_page(hs, title: str = "The hub is not running") -> str:
    why = hs.verify_hub(_CFG["env"])
    return _starting_page() if why["ok"] else _error_page(why["reason"], title)


def _watch(win: Relay, hs) -> None:
    "For the window's whole life:"
    seen, times = 0, collections.deque(maxlen=5)  # crashes handled, and when
    lost, crashed, fails = False, False, 0  # lost stays set until our page is up
    blank = 0  # looks in a row that found our own page gone (a reload of it can leave an empty one, with no title bar)
    while not _W["closed"]:
        try:
            if _W["mode"] == "error":
                now = hs.verify_hub(_CFG["env"])
                if (now["ok"] and now["pid"] != _W["old_hub"] and _gate_ok() and hs._answers()
                        and _open_hub(win, hs, _W["signed"] is not None)):
                    _W["recovered"] += 1
                else:
                    time.sleep(1)
                    gone = _W["mode"] == "error" and hs._run(win, "document.readyState==='complete'&&!document.getElementById('wclose')", 5) is True
                    blank = blank + 1 if gone else 0
                    if blank >= 2 and not _W["closed"]:
                        blank = 0
                        _log("our own page was gone: shown again")
                        _show_local(win, _own_page(hs))
                continue
            if not lost:
                _W["wake"].wait()
            _W["wake"].clear()
            if _W["closed"]:
                return
            if _W["crashes"] > seen:
                lost = crashed = True
                seen = _W["crashes"]
                times.append(time.time())
                time.sleep(3 * sum(t > time.time() - 60 for t in times) - 3)  # never a tight loop of reloads
            elif _W["refused"] or _W["failed"]:
                lost = True
                _wait(lambda: _W["failed"], 1)  # a refused page is also one that failed: both belong to this one
            elif not lost:
                at = str(hs._run(win, "location.protocol+location.pathname", 5) or "")
                lost = at.startswith("chrome-error:")
                if at.startswith("http:"):  # the port changed hands between the lock's look and the load?
                    lost = hs._verify_settled(_CFG["env"], 1.0)["why"] not in ("ours", "nothing listening")
                if at == "http:/login.html" and _W["signed"] and not lost:
                    _sign_in(win, hs, only_expired=True)
            if lost and not _W["closed"]:
                why = hs.verify_hub(_CFG["env"])
                if _W["shell"]:  # nobody counts any more: no old number, no old news
                    _W["shell"].badge(0)
                    _W["shell"].seen()
                _log(f"page lost ({'crash' if crashed else 'refused' if _W['refused'] else 'load failed'}), hub: {why['why']}")
                _W["refused"] = _W["failed"] = False
                _show_local(win, _starting_page() if why["ok"] else _error_page(why["reason"], "The hub is not running"))
                _W["mode"] = "error"
                lost = crashed = False
            fails = 0
        except Exception:
            _log()
            fails += 1
            time.sleep(min(30, 2 ** fails))
            _W["wake"].set()  # what woke it is still to be looked at


def _startup(win: Relay, hs) -> None:
    """After the window opens: prove its locks, make sure the hub runs, show it, sign the window in. Never raises."""
    hooks, env = _CFG["hooks"], _CFG["env"]
    gates = False
    try:
        win.shell.has_window.wait(30)
        try:  # not a gate: without it there is no badge, notice or tray icon
            _shell_start(win)
        except Exception:
            _log()
        _W["loaded"].wait(30)  # the starting page
        try:
            _prove(win, hs)
        except Exception:
            if not _W["closed"]:
                _log()
        gates = _gate_ok()
        if _W["closed"]:
            return
        if not gates:
            # Fail closed: without its locks the hub (and so the sign-in code) never reaches this window.
            _W["mode"] = "error"
            _log(f"safety gate closed: {_GATE}")
            _W["shut"] = _error_page("The window's safety checks could not be set up, so it will not open the hub.",
                                     "Relay cannot open safely",
                                     "Details are in <code>data\\desktop\\app.log</code>. The hub itself is "
                                     "unaffected: open it in a browser at the address <code>npm start</code> prints.")
            _show_local(win, _W["shut"])
        else:
            r = _W["hub"] = hs.ensure_hub(timeout=25, env=env)
            if not r.get("ok"):
                _W["mode"] = "error"
                _log(f"hub not reachable: {r}")
                if r.get("notHub"):
                    page = _error_page(_reason(hs, r), "The hub is not reachable",
                                       f"Close the program that holds port {int(hs.HUB_PORT)}, then run <code>npm start</code> "
                                       r"in <code>D:\claude\claude app</code>. This window then opens the hub by itself.")
                else:
                    page = _error_page(_reason(hs, r))
                _show_local(win, page)
            else:
                shown = _go(win, hs, LOGIN)
                _W["mode"] = "hub"
                if shown:  # else the port changed hands just now, or the hub went: _watch shows our page
                    if hooks.get("ready"):
                        hooks["ready"](win, hs)
                    _sign_in(win, hs)
    except Exception:
        _log()
        if _W["mode"] == "starting":
            _W["mode"] = "error"  # still on our starting page: _watch opens the hub from there
    finally:
        if gates:
            _W["wake"].set()  # whatever happened to the page meanwhile is looked at once
            threading.Thread(target=_watch, args=(win, hs), name="hub-watch", daemon=True).start()
    if hooks.get("done"):
        try:
            hooks["done"](win, hs)
        except Exception:
            _log()


def _relaunch() -> str:
    """So a pinned Relay keeps its name and icon and starts ControlHub.pyw, not the window program."""
    pyw = Path(sys.executable).with_name("pythonw.exe")
    return f'"{pyw if pyw.is_file() else sys.executable}" "{ROOT / "ControlHub.pyw"}"'


def _api(win: Relay) -> Api:
    if "api" in _CFG["break"]:  # a self-test: one call too many
        return type("More", (Api,), {"win_more": lambda self: {"ok": True}})(win)
    return Api(win)


def run_app() -> int:
    """Open the Relay window (or bring the open one forward). Returns when the window has closed."""
    if not _claim_instance():
        if not _W["forwarded"]["ok"]:
            _log("another start holds the lock but has no window")
            _box("Relay is already starting, or it is not responding. Try again in a moment.")
        return 0
    try:
        _prepare_dir()
        hs = _hub_side()
        threading.Thread(target=hs.prestart, args=(_CFG["env"],), name="hub-prestart", daemon=True).start()
        try:  # the taskbar groups our notices and window as Relay, not as python
            ctypes.WinDLL("shell32").SetCurrentProcessExplicitAppUserModelID(ctypes.c_wchar_p(_CFG["app_id"]))
        except Exception:
            _log()
        for k in _GATE:
            _GATE[k] = False
        _W["carried"] = carry.carry(Path(_CFG["dir"]), Path(_CFG["profile"]), _log)
        win = _W["win"] = Relay(hs)
        api = _W["api"] = _api(win)
        atexit.register(_shell_stop)
        try:
            win.show_window(api, html=_starting_page(), origin=hs.HUB_ORIGIN, size=SIZE, min_size=MIN_SIZE,
                            profile=Path(_CFG["profile"]), icon=ICON if ICON.is_file() else None, relaunch=_relaunch(),
                            then=lambda w: _startup(w, hs), local_api=LOCAL, longest=LONGEST,
                            guard=None if "guard" in _CFG["break"] else win.may_ask,
                            messages=[suitewin.WM_BRING, _SIZEMOVE_END, _DISPLAY, _SETTING, win.button])
        finally:
            _W["closed"] = True
            _W["wake"].set()
            _shell_stop()
    finally:
        _release_instance()
    if win.lost:  # the window program ended by itself: say so, not just a window that vanishes
        _box(f"Relay's window stopped working and has closed. The hub goes on; open Relay again.\n\nDetails: {_CFG['log']}")
    return 0


def main(argv: list[str] | None = None) -> int:
    a = list(sys.argv[1:] if argv is None else argv)
    if "--selftest-child" in a or "--selftest" in a:
        import selftest
        return selftest.main(a)
    if a and a[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    try:
        return run_app()
    except Exception:
        _log()
        _box(f"Relay could not open its window.\n\n{traceback.format_exc(limit=0).strip()[-300:]}\n\nDetails: {_CFG['log']}")
        return 1


if __name__ == "__main__":
    import hub_app  # one copy of this module's state, whoever imports it
    sys.exit(hub_app.main())
