'Relay (the Claude Control Hub) desktop app:'
from __future__ import annotations

import atexit
import collections
import base64
import ctypes
import html as _html
import inspect
import json
import re
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
import winmotion  # noqa: E402  the window morph (ctypes only; reads the page's curve from public/)
import winshell  # noqa: E402  taskbar badge, tray icon and notices (ctypes only)
TITLE = "Relay"
APP_ID = "ClaudeControlHub.Desktop.M2"  # the taskbar caches its icon by this ID too
# named for the design: Explorer caches a window's icon by path, so a changed mark needs a new file name
ICON = HERE / "control-hub-m2.ico"
NAMES = ("win_state", "win_frame", "win_drag", "win_min", "win_zoom", "win_fullscreen", "win_close",
         "win_badge", "win_notify", "win_mini")
LOG_CAP = 200_000  # bytes; past this the oldest half of app.log is dropped
# another pair of ports when a second session has a test hub on these: HUB_SELFTEST_PORTS=4394,4395
SELFTEST_PORT, NOHUB_PORT = (int(x) for x in os.environ.get("HUB_SELFTEST_PORTS", "4398,4399").split(","))



def _desktop_dir(env=None) -> Path:
    '<hub data folder>/desktop:'
    e = os.environ if env is None else env
    return (ROOT / (e.get("HUB_DATA_DIR") or "data")).resolve() / "desktop"


# Where the app keeps its things. The self-test points every path at a temp folder; nothing else changes them.
_D0 = _desktop_dir()
_CFG: dict = {"dir": _D0, "state": _D0 / "window.json", "log": _D0 / "app.log", "profile": _D0 / ".webview",
              "mutex": "Local\\" + APP_ID, "prop": APP_ID, "app_id": APP_ID, "device": "Desktop app", "env": None,
              "hooks": {}, "break": (),
              "shell": None}
_LOG_LOCK = threading.Lock()
_W: dict = {"hwnd": 0, "allow_local": 1, "local_navs": [], "nav_blocked": [], "new_windows": 0, "forwards": 0,
            "hub": None, "signed": None, "mode": "starting", "state_ignored": None, "state_applied": None,
            "loaded": threading.Event(), "closed": False, "keep": [],
            "page": None,  # the tab last shown (None: not known, so the start page)
            "refused": False, "ours_at": 0.0,  # a hub page refused because the port is not our hub's; when it last was
            "wake": threading.Event(), "crashes": 0, "recovered": 0,  # the watcher (_watch)
            "win": None, "shell": None, "opened": collections.deque(maxlen=16),  # opened: sessions opened from a notice
            "bridge": {"passed": 0, "refused": 0, "names": collections.deque(maxlen=64)}}
# The hub is loaded only when every one of these is True (fail closed): the bridge filter is installed, the new-window
# handler is ours, the renderer is WebView2 with our filter, both navigation locks (WinForms control and CoreWebView2)
# are attached, and the request lock can refuse requests. The locks also refuse hub URLs while any of these is False.
_GATE: dict = {"bridge": False, "newwin": False, "renderer": False, "nav": False, "nav2": False, "requests": False}
_NAV: dict = {"guard": None, "seen": collections.OrderedDict()}  # the navigation guard; decisions by NavigationId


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
        except OSError:
            pass


def _hub_side():
    """hub_side reads HUB_PORT at import, so it is imported only when first needed (after the self-test sets it)."""
    if str(HERE) not in sys.path:
        sys.path.insert(0, str(HERE))
    import hub_side
    return hub_side


# ---- Win32 -------------------------------------------------------------------------------------------------------
def _u32():
    """A PRIVATE user32 with full 64-bit signatures. Never set argtypes on ctypes.windll.user32: pywebview
    shares that one untyped."""
    u = getattr(_u32, "dll", None)
    if u is not None:
        return u
    from ctypes import wintypes as W
    u = ctypes.WinDLL("user32", use_last_error=True)
    vp, lr, pt, rc = ctypes.c_void_p, ctypes.c_ssize_t, ctypes.POINTER(W.POINT), ctypes.POINTER(W.RECT)
    for name, args, res in (
            ("GetWindowLongPtrW", [W.HWND, ctypes.c_int], vp),
            ("SetWindowLongPtrW", [W.HWND, ctypes.c_int, vp], vp),
            ("CallWindowProcW", [vp, W.HWND, W.UINT, W.WPARAM, W.LPARAM], lr),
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
            ("ReleaseCapture", [], W.BOOL),
            ("ClientToScreen", [W.HWND, pt], W.BOOL),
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
            ("SetWinEventHook", [W.DWORD, W.DWORD, W.HMODULE, vp, W.DWORD, W.DWORD, W.DWORD], vp),
            ("UnhookWinEvent", [vp], W.BOOL),
            ("GetWindowPlacement", [W.HWND, vp], W.BOOL),
            ("SetWindowPlacement", [W.HWND, vp], W.BOOL),
            ("SetForegroundWindow", [W.HWND], W.BOOL),
            ("AllowSetForegroundWindow", [W.DWORD], W.BOOL),
            ("GetWindowThreadProcessId", [W.HWND, ctypes.POINTER(W.DWORD)], W.DWORD),
            ("EnumWindows", [vp, W.LPARAM], W.BOOL),
            ("SetPropW", [W.HWND, W.LPCWSTR, W.HANDLE], W.BOOL),
            ("GetPropW", [W.HWND, W.LPCWSTR], W.HANDLE),
            ("RemovePropW", [W.HWND, W.LPCWSTR], W.HANDLE),
            ("GetForegroundWindow", [], W.HWND)):
        f = getattr(u, name)
        f.argtypes, f.restype = args, res
    _u32.dll = u
    return u


def _dwm():
    """A private dwmapi (pywebview sets its own argtypes on windll.dwmapi)."""
    dwm = getattr(_dwm, "dll", None)
    if dwm is None:
        from ctypes import wintypes as W
        dwm = ctypes.WinDLL("dwmapi")
        for name in ("DwmSetWindowAttribute", "DwmGetWindowAttribute"):
            f = getattr(dwm, name)
            f.argtypes, f.restype = [W.HWND, W.DWORD, ctypes.c_void_p, W.DWORD], ctypes.c_long
        _dwm.dll = dwm
    return dwm


def _tint(hwnd: int, dark: bool = True) -> None:
    """Keystone's caption, border and caption text for the page's theme (COLORREF is 0x00BBGGRR); rounded corners,
    but neither those nor a border while the window fills the screen."""
    dwm, fs = _dwm(), _FS["on"]
    for attr, val in ((20, int(dark)), (35, 0x000C0A0A if dark else 0x00F7F5F5), (34, _border(dark, fs)),
                      (36, 0x00F5F1F1 if dark else 0x001F1D1D), (33, 1 if fs else 2)):
        dwm.DwmSetWindowAttribute(hwnd, attr, ctypes.byref(ctypes.c_int(val)), 4)


def _border(dark: bool, fs: bool) -> int:
    """DWMWA_BORDER_COLOR as a signed int; 0xFFFFFFFE (DWMWA_COLOR_NONE) in full screen, or a line stays round it."""
    return -2 if fs else 0x00332A2A if dark else 0x00D6D1D1


# ---- the page's theme (Settings > Look), so the frame, the first paint and the app's own two pages match it ----------
# The bridge stays as it is: the window looks at the page itself, after every load and whenever the page asks for the
# window's state (it does so right after a theme change), and keeps the answer in theme.json for the next start.
_THEME: dict = {"dark": True, "busy": False, "again": False}


def _theme_file() -> Path:
    return Path(_CFG["state"]).with_name("theme.json")


def _load_theme() -> None:
    try:
        p = _theme_file()
        _THEME["dark"] = not (p.is_file() and json.loads(p.read_text(encoding="utf-8")).get("theme") == "light")
    except Exception:
        _THEME["dark"] = True
        _log()


def _theme_look() -> None:
    """Ask the page which theme it shows, on a thread of its own (a script call may not wait inside a bridge call)."""
    if _W["closed"] or _W.get("win") is None:
        return
    if _THEME["busy"]:
        _THEME["again"] = True
        return
    _THEME["busy"] = True
    threading.Thread(target=_theme_read, name="hub-theme", daemon=True).start()


def _theme_read() -> None:
    try:
        while not _W["closed"]:
            _THEME["again"] = False
            # only a page of the hub: the app's own two pages are drawn from what is known already
            got = _W["win"].run_js("location.protocol==='http:'?(document.documentElement.classList.contains('light')?'light':'dark'):null")
            if got in ("light", "dark") and (got == "dark") != _THEME["dark"]:
                _THEME["dark"] = got == "dark"
                _tint(_W["hwnd"], _THEME["dark"])
                p = _theme_file()
                tmp = p.with_name(p.name + ".tmp")
                tmp.write_text(json.dumps({"theme": got}), encoding="utf-8")
                os.replace(tmp, p)
            if not _THEME["again"]:
                break
    except Exception:
        if not _W["closed"]:
            _log()
    finally:
        _THEME["busy"] = False


def _structs():
    from ctypes import Structure, c_uint
    from ctypes import wintypes as W

    class WINDOWPLACEMENT(Structure):
        _fields_ = [("length", c_uint), ("flags", c_uint), ("showCmd", c_uint), ("ptMin", W.POINT),
                    ("ptMax", W.POINT), ("rcNormal", W.RECT)]

    class MONITORINFO(Structure):
        _fields_ = [("cbSize", W.DWORD), ("rcMonitor", W.RECT), ("rcWork", W.RECT), ("dwFlags", W.DWORD)]
    return WINDOWPLACEMENT, MONITORINFO


def _monitor_info(hmon):
    _, MONITORINFO = _structs()
    mi = MONITORINFO()
    mi.cbSize = ctypes.sizeof(mi)
    return mi if hmon and _u32().GetMonitorInfoW(hmon, ctypes.byref(mi)) else None


def _monitor_rect(h: int):
    mi = _monitor_info(_u32().MonitorFromWindow(h, 2))  # MONITOR_DEFAULTTONEAREST
    return mi.rcMonitor if mi else None


def _rects(h: int) -> dict:
    """Window rect and its monitor's rect, in physical pixels [left, top, right, bottom] (for win_state)."""
    try:
        from ctypes import wintypes
        if not h:
            return {}
        rc = wintypes.RECT()
        _u32().GetWindowRect(h, ctypes.byref(rc))
        m = _monitor_rect(h)
        return {"rect": [rc.left, rc.top, rc.right, rc.bottom], "monitor": [m.left, m.top, m.right, m.bottom] if m else None}
    except Exception:
        _log()
        return {}


def _client_size(h: int) -> tuple[int, int]:
    from ctypes import wintypes
    rc = wintypes.RECT()
    _u32().GetClientRect(h, ctypes.byref(rc))
    return rc.right - rc.left, rc.bottom - rc.top


def _window_rect(h: int) -> list[int]:
    from ctypes import wintypes
    rc = wintypes.RECT()
    _u32().GetWindowRect(h, ctypes.byref(rc))
    return [rc.left, rc.top, rc.right, rc.bottom]


# ---- window chrome, cloaked size switches and full screen (as Overarch's app.py) -----------------------------------
_CHROME: dict = {"on": False, "hwnd": 0, "keep": []}  # keep: wndproc callbacks, referenced forever (never GC'd)
_HT = {"move": 2, "w": 10, "e": 11, "n": 12, "nw": 13, "ne": 14}  # HTCAPTION, HTLEFT, HTRIGHT, HTTOP, ...
_FS: dict = {"on": False, "style": 0, "exstyle": 0, "place": None, "hidden": False, "seq": 0, "moved": 0, "hook": None,
             "above": False, "log": collections.deque(maxlen=64)}
_FS_LOCK = threading.Lock()
_FS_REVEAL_TIMEOUT = 1.0  # seconds: show the window anyway if the page never reports a frame (Overarch's value)
_WM_FULLSCREEN = 0x8051  # WM_APP + 0x51: Api.win_fullscreen -> _fs_toggle on the UI thread
_WM_FS_SHOWN = 0x8052  # WM_APP + 0x52: _fs_reveal -> _mark_fullscreen on the UI thread
_WM_BRING = 0x8053  # WM_APP + 0x53: a second launch asks the first window to come forward
_WM_MINI = 0x8055  # WM_APP + 0x55: the mini window: wParam 1 on, 0 off, 2 the other way, 3 back onto the screen
_WM_STAGE_END = 0x8054  # WM_APP + 0x54: the stage's morph has ended (wParam: seq) -> uncloak under it, taskbar, handed
# The window morph (winmotion.py, Overarch's fifteenth pass): a stage window shows the app's picture while the real
# window is cloaked for a size switch, warps it to the new rect on the page's curve, and hands over on a frame where both
# match. off: the self-test's "before" rounds (the cloak alone, exactly the old path); path: why the last switch did or
# did not use the stage.
_STAGE: dict = {"s": None, "off": False, "path": None}
# The self-test window runs out of sight: cloaked from before it is first shown to when it closes, never activated, no
# taskbar button. `--show` opts out. The normal app never sets this.
_HIDDEN: dict = {"on": False, "cloak": False}
_HIDDEN_ARGS = ("--disable-features=ElasticOverscroll,CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows "
                "--disable-renderer-backgrounding --disable-background-timer-throttling")


def _placement(h: int):
    WINDOWPLACEMENT, _ = _structs()
    wp = WINDOWPLACEMENT()
    wp.length = ctypes.sizeof(wp)
    return wp if _u32().GetWindowPlacement(h, ctypes.byref(wp)) else None


def _fs_toggle(h: int) -> None:
    """True full screen on the window's monitor (taskbar included); leaving restores the exact placement saved on
    entry. Cloaked for the switch; the page's win_frame (or the timer) uncloaks. From the mini window: straight there."""
    if _MINI["on"]:
        _mini_leave(h, fs=True)
        return
    m = None
    if not _FS["on"]:
        m = _monitor_rect(h)
        if m is None:
            return
    seq = _size_cloak(h, "fs-out" if _FS["on"] else "fs-in")
    try:
        if not _FS["on"]:
            _fs_enter(h, m)
        else:
            _fs_exit(h)
    finally:
        _size_moved(h, seq)


def _fs_enter(h: int, m) -> None:
    u, wp = _u32(), _placement(h)
    _FS.update(place=wp, style=u.GetWindowLongPtrW(h, -16) or 0, exstyle=u.GetWindowLongPtrW(h, -20) or 0, on=True)
    if u.IsZoomed(h):
        u.ShowWindow(h, 4 if _HIDDEN["on"] else 9)  # SW_SHOWNOACTIVATE (hidden test) / SW_RESTORE
    u.SetWindowLongPtrW(h, -16, _FS["style"] & ~0x00C40000)      # minus WS_CAPTION | WS_THICKFRAME
    u.SetWindowLongPtrW(h, -20, _FS["exstyle"] & ~0x00020301)    # minus the edge ex-styles
    u.SetWindowPos(h, -1 if _CHROME["on"] else 0, m.left, m.top, m.right - m.left, m.bottom - m.top,
                   0x0020 | 0x0040 | 0x0100 | (0x0010 if _HIDDEN["on"] else 0))
    _fs_watch(h, True)
    _corners(h, 1)


def _fs_exit(h: int, place: bool = True) -> None:
    """place False: only the frame and the level; the caller (the mini window) puts the window somewhere else."""
    u = _u32()
    _FS["on"] = _FS["above"] = False
    _fs_watch(h, False)
    u.SetWindowPos(h, -2, 0, 0, 0, 0, 0x0002 | 0x0001 | 0x0010)  # HWND_NOTOPMOST; NOMOVE | NOSIZE | NOACTIVATE
    u.SetWindowLongPtrW(h, -16, _FS["style"])
    u.SetWindowLongPtrW(h, -20, _FS["exstyle"])
    if place and _FS["place"] is not None:
        if _HIDDEN["on"] and _FS["place"].showCmd == 1:
            _FS["place"].showCmd = 4  # SW_SHOWNOACTIVATE: the hidden self-test window never activates
        u.SetWindowPlacement(h, ctypes.byref(_FS["place"]))
    if place:
        u.SetWindowPos(h, None, 0, 0, 0, 0, 0x0020 | 0x0002 | 0x0001 | 0x0004 | 0x0010 | 0x0100)
    _corners(h, 2)


# ---- the mini window (F27): the same window made small and kept on top -----------------------------------------------
_MINI: dict = {"on": False, "place": None, "fs": False,  # where the normal window goes back to (and whether to full screen)
               "real": None,  # its rect as it stood: a window snapped to half the screen has another "normal" rect
               "rect": None, "next": None}  # its own place, remembered over restarts; the one it is about to take
# what is seen of it at 100 % scaling: its first size, the smallest and the largest it can be dragged to
_MINI_SIZE, _MINI_MIN, _MINI_MAX = (380, 160), (300, 120), (640, 420)
_MINI_GAP = 16  # from the corner of the screen, the first time


def _mini_px(h: int, size) -> tuple[int, int, int]:
    """Window size for a visible size at 100 %, and the invisible resize border (left, right and below) it includes."""
    u = _u32()
    dpi = u.GetDpiForWindow(h) or 96
    b = u.GetSystemMetricsForDpi(33, dpi) + u.GetSystemMetricsForDpi(92, dpi)
    return round(size[0] * dpi / 96) + 2 * b, round(size[1] * dpi / 96) + b, b


def _mini_fit(h: int, rect) -> list:
    """rect in the mini window's limits and wholly inside the work area of the monitor nearest to it."""
    from ctypes import wintypes as W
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
    wp = _placement(h)
    if wp is None:
        return None
    (ox, oy), n = _ws_offset(h), wp.rcNormal
    return [n.left + ox, n.top + oy, n.right + ox, n.bottom + oy]


def _mini_enter(h: int) -> None:
    from ctypes import wintypes as W
    u, fs, iconic = _u32(), bool(_FS["on"]), bool(_u32().IsIconic(h))
    place = _FS["place"] if fs else _placement(h)
    if _MINI["on"] or place is None:
        return
    if place.showCmd == 2:  # minimized: back to what a click on its taskbar button would have brought
        place.showCmd = 3 if place.flags & 2 else 1
    real = _window_rect(h) if not (fs or iconic or u.IsZoomed(h)) else None
    rect = _MINI["next"] = _mini_rect(h)
    seq = _size_cloak(h, None if iconic else "mini-in")  # a minimized window has no picture to morph from
    try:
        if fs:
            _fs_exit(h, place=False)
        _MINI.update(on=True, place=place, fs=fs, real=real, next=None)  # from here WM_GETMINMAXINFO has the small limits
        # no maximize box: Windows would snap the small window to half a screen
        u.SetWindowLongPtrW(h, -16, (u.GetWindowLongPtrW(h, -16) or 0) & ~0x00010000)
        wp = _placement(h)
        ox, oy = _ws_offset(h)
        wp.rcNormal = W.RECT(rect[0] - ox, rect[1] - oy, rect[2] - ox, rect[3] - oy)
        wp.showCmd, wp.flags = 4, 0  # SW_SHOWNOACTIVATE: normal size, and never the focus
        u.SetWindowPlacement(h, ctypes.byref(wp))
        u.SetWindowPos(h, -1, rect[0], rect[1], rect[2] - rect[0], rect[3] - rect[1], 0x0010 | 0x0020 | 0x0200)
    finally:
        _MINI["next"] = None
        _size_moved(h, seq)


def _mini_leave(h: int, fs: bool | None = None) -> None:
    """Back to the exact place, size and state from before. fs: to full screen or not, whatever it was before."""
    if not _MINI["on"]:
        return
    u, place, real = _u32(), _MINI["place"], _MINI["real"]
    fs = _MINI["fs"] if fs is None else fs
    _MINI["rect"] = _normal_rect(h) or _MINI["rect"]
    seq = _size_cloak(h, None if u.IsIconic(h) else "mini-out")
    try:
        _MINI.update(on=False, place=None, fs=False, real=None)
        u.SetWindowLongPtrW(h, -16, (u.GetWindowLongPtrW(h, -16) or 0) | 0x00010000)
        u.SetWindowPos(h, -2, 0, 0, 0, 0, 0x0002 | 0x0001 | 0x0010)  # HWND_NOTOPMOST; NOMOVE | NOSIZE | NOACTIVATE
        if _HIDDEN["on"] and place.showCmd == 1:
            place.showCmd = 4
        place.length = ctypes.sizeof(place)
        u.SetWindowPlacement(h, ctypes.byref(place))
        u.SetWindowPos(h, None, 0, 0, 0, 0, 0x0020 | 0x0002 | 0x0001 | 0x0004 | 0x0010 | 0x0100)
        if real and real != _window_rect(h) and _on_screen(real):
            u.SetWindowPos(h, None, real[0], real[1], real[2] - real[0], real[3] - real[1], 0x0004 | 0x0010 | 0x0200)
        m = _monitor_rect(h) if fs else None
        if m is not None:
            _fs_enter(h, m)
    finally:
        _size_moved(h, seq)


def _mini_back(h: int) -> None:
    """After a drag, or when a monitor or the taskbar changed: all of the mini window stays on the screen."""
    u = _u32()
    if not _MINI["on"] or u.IsIconic(h):
        return
    now = _window_rect(h)
    want = _mini_fit(h, now)
    if want != now:
        u.SetWindowPos(h, None, want[0], want[1], want[2] - want[0], want[3] - want[1], 0x0004 | 0x0010 | 0x0200)
    _MINI["rect"] = want


def _load_mini():
    """The mini window's saved place, or None. Off the screen or too big is put right when it is used."""
    try:
        got = json.loads(Path(_CFG["state"]).read_text(encoding="utf-8")).get("mini")
        if (type(got) is list and len(got) == 4 and all(type(v) is int and abs(v) <= 100_000 for v in got)
                and got[2] > got[0] and got[3] > got[1]):
            return got
    except Exception:
        pass  # none yet, or damaged: _load_state says so
    return None


def _stage_start() -> None:
    """Start the stage thread (its own message loop and windows); off with HUB_STAGE=0 or without the chrome."""
    if not winmotion.enabled() or _STAGE["s"] is not None:
        return
    try:
        _STAGE["s"] = winmotion.Stage(hidden=_HIDDEN["on"], on_end=_stage_end, taskbar_over=_stage_taskbar,
                                      reveal=lambda seq, why: _fs_reveal(seq, why))
        if not _STAGE["s"].ok:
            _log(f"stage off: {_STAGE['s'].error}")
    except Exception:
        _log()


def _stage_end(seq: int) -> None:
    """Stage thread: its hand-over picture covers the new rect at scale 1; the UI thread uncloaks under it. If the post
    fails, the window is shown from here (the last resort always reveals the real window)."""
    h = _CHROME["hwnd"]
    if not (h and _u32().PostMessageW(h, _WM_STAGE_END, int(seq), 0)):
        _fs_reveal(seq, "stage")
        st = _STAGE.get("s")
        if st:
            st.handed(seq)


def _stage_taskbar() -> bool:
    """Stage thread, before it goes: in full screen, is a taskbar still above the page? Then raise the page again."""
    h = _CHROME["hwnd"]
    over = bool(h and _FS["on"] and _taskbar_over(h))
    if over:
        _u32().PostMessageW(h, _WM_FS_SHOWN, 0, 0)
    return over


def _stage_path(h: int, why: str) -> str:
    """'stage', or 'cloak: ...' when a monitor the switch starts or ends on has another DPI than the system's (the
    process is only system-DPI-aware, so the pictures would be mis-sized there; Overarch's review finding 5)."""
    rects = []
    try:
        WINDOWPLACEMENT, _ = _structs()
        wp = WINDOWPLACEMENT()
        wp.length = ctypes.sizeof(wp)
        if _u32().GetWindowPlacement(h, ctypes.byref(wp)):  # where a restore goes
            rects.append((wp.rcNormal.left, wp.rcNormal.top, wp.rcNormal.right, wp.rcNormal.bottom))
        if _FS["on"] and _FS.get("place") is not None:  # where leaving full screen goes
            n = _FS["place"].rcNormal
            rects.append((n.left, n.top, n.right, n.bottom))
        if _MINI["on"] and _MINI["place"] is not None:  # and leaving the mini window
            n = _MINI["place"].rcNormal
            rects.append((n.left, n.top, n.right, n.bottom))
        if _MINI["next"]:
            rects.append(tuple(_MINI["next"]))
        d = winmotion.monitor_dpis(h, rects)
    except Exception:
        _log()
        return "stage"
    return winmotion.dpi_path(d["system"], d["monitors"])


def _stage_begin(h: int, seq: int, why: str) -> bool:
    st = _STAGE.get("s")
    if _STAGE["off"] or not (st and st.ok and _CHROME["on"]):
        _STAGE["path"] = "cloak: stage off"
        return False
    path = os.environ.get("HUB_STAGE_PATH") if _HIDDEN["on"] else None  # a self-test may force the mixed-DPI path
    path = path or _stage_path(h, why)
    _STAGE["path"] = path
    if path != "stage":
        _log(f"window switch {why}: {path}")
        st.cancel("mixed-dpi")  # a stage still up from the last switch goes too
        return False
    try:
        return st.begin(h, seq, why)
    except Exception:
        _log()
        return False


def _stage_cancel(why: str) -> bool:
    """Minimize (or close) during a morph: the real window is shown and the stage goes at once, so Windows' minimize
    animation plays on the real window and no picture stays up (as Overarch; minimize itself is not morphed)."""
    st = _STAGE.get("s")
    if not (st and (st.run is not None or st.hand is not None or st.shown)):
        return False
    try:
        _fs_reveal(_FS["seq"], why)
        return st.cancel(why)
    except Exception:
        _log()
        return False


def _size_cloak(h: int, why) -> int:
    """Cloak the window for a size switch (full screen, or maximize/restore when why == "zoom"); returns its seq.
    With the stage (winmotion), the app's picture is put on screen first, on the window's exact client rect. why None:
    the cloak alone (the self-test's timer round)."""
    with _FS_LOCK:
        _FS["seq"] += 1
        seq = _FS["seq"]
        _FS["hidden"] = True
    staged = _stage_begin(h, seq, str(why)) if why else False
    try:
        _cloak(h, True)
    except Exception:
        _log()
    e = {"ev": "cloak", "t": time.time() * 1000, "seq": seq, "to": not _FS["on"], "stage": staged, "path": _STAGE.get("path")}
    if why:
        e["why"] = why
    _FS["log"].append(e)
    return seq


def _size_moved(h: int, seq: int) -> None:
    """The switch has resized the window: from now a matching page frame (win_frame) uncloaks it (or, with the stage,
    starts the end of its morph), or the timer does."""
    st = _STAGE.get("s")
    wait = _FS_REVEAL_TIMEOUT
    staged = bool(st and st.engaged(seq))
    if staged:  # before _FS["moved"]: a page frame that comes in between must find the run already moved
        st.moved(seq, winmotion.client_rect(h))
    _FS["moved"] = seq
    _FS["log"].append({"ev": "moved", "t": time.time() * 1000, "seq": seq, "client": list(_client_size(h))})
    if staged:
        wait += (winmotion.DUR_MS + winmotion.LATE_LIMIT_MS + winmotion.HAND_LIMIT_MS) / 1000  # the stage's own nets first
    t = threading.Timer(wait, _fs_reveal, (seq, "timeout"))
    t.daemon = True
    t.start()


def _corners(h: int, pref: int) -> None:
    """2 round with the border, 1 square and without it (full screen)."""
    try:
        for attr, val in ((33, pref), (34, _border(_THEME["dark"], pref == 1))):
            _dwm().DwmSetWindowAttribute(h, attr, ctypes.byref(ctypes.c_int(val)), 4)
    except Exception:
        _log()


def _cloak(h: int, on: bool) -> None:
    """DWMWA_CLOAK. A hidden self-test window stays cloaked for its whole life; the app's own cloak state is kept."""
    _HIDDEN["cloak"] = bool(on)
    _dwm().DwmSetWindowAttribute(h, 13, ctypes.byref(ctypes.c_int(int(on or _HIDDEN["on"]))), 4)


def _is_cloaked_real(h: int) -> bool:
    v = ctypes.c_int(0)
    _dwm().DwmGetWindowAttribute(h, 14, ctypes.byref(v), 4)  # DWMWA_CLOAKED
    return bool(v.value)


def _fs_reveal(seq: int, why: str, inline: bool = False) -> bool:
    """Show the window again after a size switch (any thread), unless a newer switch has started. inline (UI thread,
    the stage's hand-over): the taskbar is dealt with right here, while the stage still covers the screen."""
    with _FS_LOCK:
        if not _FS["hidden"] or seq != _FS["seq"]:
            return False
        _FS["hidden"] = False
    h = _CHROME["hwnd"]
    try:
        _cloak(h, False)
    except Exception:
        _log()
    e = {"ev": "reveal", "t": time.time() * 1000, "why": why, "seq": seq}
    try:
        e["client"] = list(winmotion.client_rect(h) or [])
    except Exception:
        pass
    _FS["log"].append(e)
    if inline:
        try:
            if _FS["on"]:
                _fs_level(h, h)
            _mark_fullscreen(h, _FS["on"])
        except Exception:
            _log()
    elif not (_CHROME["on"] and _u32().PostMessageW(h, _WM_FS_SHOWN, 0, 0)):
        _mark_fullscreen(h, _FS["on"])
    st = _STAGE.get("s")
    if st:
        st.revealed(seq, why)
    return True


def _fs_watch(h: int, on: bool) -> None:
    """While full screen, follow which window is in use (UI thread only: the callback needs its message loop)."""
    from ctypes import wintypes as W
    u = _u32()
    if _FS["hook"]:
        u.UnhookWinEvent(_FS["hook"][0])
        _FS["hook"] = None
    if not (on and _CHROME["on"]):
        return

    def changed(_hook, _event, fg, *_):
        try:
            if _FS["on"] and fg:
                _fs_level(h, fg)
        except Exception:
            _log()

    cb = ctypes.WINFUNCTYPE(None, ctypes.c_void_p, W.DWORD, W.HWND, W.LONG, W.LONG, W.DWORD, W.DWORD)(changed)
    hook = u.SetWinEventHook(3, 3, None, ctypes.cast(cb, ctypes.c_void_p), 0, 0, 0)  # EVENT_SYSTEM_FOREGROUND
    if hook:
        _FS["hook"] = (hook, cb)


def _fs_level(h: int, fg: int) -> None:
    """Above the taskbar while the app is in use or the work is on another monitor; behind the window in use when
    that one is on the same monitor, so Alt+Tab and the Start menu behave as usual."""
    u = _u32()
    if u.GetAncestor(fg, 3) == h or u.MonitorFromWindow(fg, 2) != u.MonitorFromWindow(h, 2):  # GA_ROOTOWNER
        after = -1  # HWND_TOPMOST
    elif (u.GetWindowLongPtrW(fg, -20) or 0) & 8:
        after = -2  # HWND_NOTOPMOST: the window in use is topmost itself
    else:
        after = fg
    _FS["above"] = after == -1
    u.SetWindowPos(h, after, 0, 0, 0, 0, 0x0002 | 0x0001 | 0x0010 | 0x0200)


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


def _mark_fullscreen(h: int, on: bool) -> bool:
    """ITaskbarList2::MarkFullscreenWindow, once the window is uncloaked (Windows cannot see a cloaked window resize)."""
    try:
        ole = ctypes.WinDLL("ole32")
        guid = ctypes.c_ubyte * 16
        clsid, iid = guid(), guid()
        ole.CLSIDFromString(ctypes.c_wchar_p("{56FDF344-FD6D-11d0-958A-006097C9A090}"), clsid)  # TaskbarList
        ole.CLSIDFromString(ctypes.c_wchar_p("{602D4995-B13A-429b-A66E-1935E44F4317}"), iid)  # ITaskbarList2
        hr0 = ole.CoInitializeEx(None, 2)
        obj = ctypes.c_void_p()
        try:
            if ole.CoCreateInstance(clsid, None, 1, iid, ctypes.byref(obj)) or not obj.value:
                return False
            vt = ctypes.cast(ctypes.cast(obj, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p))
            call = lambda i, *types: ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, *types)(vt[i])
            try:
                return call(3)(obj) == 0 and call(8, ctypes.c_void_p, ctypes.c_int)(obj, h, int(bool(on))) == 0
            finally:
                call(2)(obj)
        finally:
            if hr0 in (0, 1):
                ole.CoUninitialize()
    except Exception:
        _log()
        return False


def _bring_forward(h: int) -> None:
    """A second launch, the tray icon or a notice asked for this window (UI thread): the normal window, in front. The
    hidden self-test only counts the request."""
    _W["forwards"] += 1
    if _MINI["on"]:
        _mini_leave(h)
    if _HIDDEN["on"]:
        return
    u = _u32()
    if u.IsIconic(h):
        u.ShowWindow(h, 9)  # SW_RESTORE
    u.SetForegroundWindow(h)


def _install_chrome(hwnd: int) -> None:
    """Subclass the form so its caption becomes client area. Runs on the UI thread (before_show)."""
    from ctypes import wintypes as W
    u = _u32()
    old = u.GetWindowLongPtrW(hwnd, -4)  # GWLP_WNDPROC
    if not old:
        raise OSError("GetWindowLongPtrW(GWLP_WNDPROC) failed")
    ours = set(_HT.values())
    WNDPROC = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, W.HWND, W.UINT, W.WPARAM, W.LPARAM)

    class WINDOWPOS(ctypes.Structure):
        _fields_ = [("hwnd", W.HWND), ("after", W.HWND), ("x", ctypes.c_int), ("y", ctypes.c_int),
                    ("cx", ctypes.c_int), ("cy", ctypes.c_int), ("flags", W.UINT)]

    nest = [0]  # depth of WM_WINDOWPOSCHANGED handling
    button = winshell.message("TaskbarButtonCreated")  # Explorer has made (or, after a restart, made again) our button
    winshell.let_through(hwnd, button)

    def proc(h, msg, wp, lp):
        if _HIDDEN["on"]:
            # The hidden self-test window must never activate: SWP_NOACTIVATE on every position change.
            if msg == 0x0046 and lp:  # WM_WINDOWPOSCHANGING
                try:
                    WINDOWPOS.from_address(lp).flags |= 0x0010
                except Exception:
                    _log()
            elif msg == 0x0021:  # WM_MOUSEACTIVATE
                return 3  # MA_NOACTIVATE
            elif msg == 0x0006 and (wp & 0xFFFF):  # WM_ACTIVATE: counted, the gate is 0
                _HIDDEN["activations"] = _HIDDEN.get("activations", 0) + 1
                _HIDDEN.setdefault("activationLog", []).append({"t": round(time.time() * 1000), "wp": int(wp & 0xFFFF),
                                                                "step": _HIDDEN.get("step")})
        if msg == 0x0047:  # WM_WINDOWPOSCHANGED
            nest[0] += 1
            try:
                return u.CallWindowProcW(old, h, msg, wp, lp)
            finally:
                nest[0] -= 1
        if msg == 0x0046 and nest[0] and lp:  # WM_WINDOWPOSCHANGING nested in WM_WINDOWPOSCHANGED
            # WinForms re-applies the size saved at maximize as a CLIENT size with a standard caption, so every
            # maximize/restore would grow the window by the caption height. Windows has already restored the right rect.
            try:
                if not (u.IsZoomed(h) or u.IsIconic(h)):
                    WINDOWPOS.from_address(lp).flags |= 0x0003  # SWP_NOSIZE|SWP_NOMOVE
            except Exception:
                _log()
            return u.CallWindowProcW(old, h, msg, wp, lp)
        if msg == 0x0024 and lp and _MINI["on"]:  # WM_GETMINMAXINFO: the normal window's minimum does not count now
            r = u.CallWindowProcW(old, h, msg, wp, lp)
            try:
                (w0, h0, _), (w1, h1, _) = _mini_px(h, _MINI_MIN), _mini_px(h, _MINI_MAX)
                t = (W.POINT * 5).from_address(lp)  # MINMAXINFO: reserved, max size, max position, min track, max track
                t[3], t[4] = W.POINT(w0, h0), W.POINT(w1, h1)
            except Exception:
                _log()
            return r
        if msg == _WM_MINI:
            try:
                if wp == 3:
                    _mini_back(h)
                elif _MINI["on"] and wp != 1:
                    _mini_leave(h)
                elif not _MINI["on"] and wp != 0:
                    _mini_enter(h)
            except Exception:
                _log()
            return 0
        if msg == 0x0112 and (wp & 0xFFF0) == 0xF030 and _MINI["on"]:  # maximize (title-bar double-click, green light)
            try:
                _mini_leave(h)
            except Exception:
                _log()
            return 0
        if _MINI["on"] and (msg in (0x0232, 0x007E) or (msg == 0x001A and wp == 0x2F)):
            u.PostMessageW(h, _WM_MINI, 3, 0)  # WM_EXITSIZEMOVE, WM_DISPLAYCHANGE, SPI_SETWORKAREA
        if _W["shell"] is not None and (msg == button or (msg == 0x0006 and (wp & 0xFFFF))):
            _W["shell"].again() if msg == button else _W["shell"].seen()  # the badge again; in front: no notice waits
        if msg == 0x0083 and wp and _FS["on"]:  # full screen: the client area is the whole window
            return 0
        if msg == 0x0112 and (wp & 0xFFF0) == 0xF020:  # SC_MINIMIZE during a morph: the real window, no picture left
            _stage_cancel("minimize")
        if msg == _WM_STAGE_END:  # the stage's hand-over picture covers the new rect: uncloak under it, then the taskbar
            try:
                _fs_reveal(int(wp), "stage", inline=True)
            except Exception:
                _log()
            st = _STAGE.get("s")
            if st:
                st.handed(int(wp))
            return 0
        if msg == 0x0112 and (wp & 0xFFF0) in (0xF030, 0xF120) and not _FS["on"]:  # WM_SYSCOMMAND maximize/restore
            # The zoom light, a title-bar double-click, Win+Up/Down and the system menu all come here: cloaked until
            # the page has drawn at the new size (no stretched old frame).
            seq = 0
            try:
                if not u.IsIconic(h) and bool(u.IsZoomed(h)) == ((wp & 0xFFF0) == 0xF120):
                    seq = _size_cloak(h, "zoom")
            except Exception:
                _log()
            try:
                return u.CallWindowProcW(old, h, msg, wp, lp)
            finally:
                if seq:
                    _size_moved(h, seq)
        if msg == _WM_FULLSCREEN:
            try:
                _fs_toggle(h)
            except Exception:
                _log()
            return 0
        if msg == _WM_FS_SHOWN:
            try:
                if _FS["on"]:
                    _fs_level(h, h)
                _mark_fullscreen(h, _FS["on"])
            except Exception:
                _log()
            return 0
        if msg == _WM_BRING:
            try:
                _bring_forward(h)
            except Exception:
                _log()
            return 0
        if msg == 0x0083 and wp:  # WM_NCCALCSIZE: default insets keep the side/bottom resize borders
            r = W.RECT.from_address(lp)
            top = r.top
            u.CallWindowProcW(old, h, msg, wp, lp)
            try:
                extra = 0
                if u.IsZoomed(h):  # maximized windows hang off-screen by the frame; keep the page on screen
                    dpi = u.GetDpiForWindow(h)
                    extra = u.GetSystemMetricsForDpi(33, dpi) + u.GetSystemMetricsForDpi(92, dpi)
                r.top = top + extra
            except Exception:
                _log()
            return 0
        try:
            if msg == 0x00A1 and wp in ours:  # WM_NCLBUTTONDOWN from win_drag: free the WebView's capture here
                u.ReleaseCapture()
            elif msg == 0x0082:  # WM_NCDESTROY: unhook before the form goes away; the stage goes with the window
                u.SetWindowLongPtrW(h, -4, old)
                st = _STAGE.get("s")
                if st:
                    _STAGE["s"] = None
                    st.close()
                _CHROME["on"], _CHROME["hwnd"] = False, 0
                _shell_stop()
        except Exception:
            _log()
        return u.CallWindowProcW(old, h, msg, wp, lp)

    cb = WNDPROC(proc)
    _CHROME["keep"].append(cb)  # a collected callback would crash the app on the next message
    u.SetWindowLongPtrW(hwnd, -4, ctypes.cast(cb, ctypes.c_void_p))
    u.SetWindowPos(hwnd, None, 0, 0, 0, 0, 0x0027)  # NOSIZE|NOMOVE|NOZORDER|FRAMECHANGED


def _post(msg: int, wp: int) -> dict:
    h = _CHROME["hwnd"]
    if not h:
        return {"ok": False}
    return {"ok": bool(_u32().PostMessageW(h, msg, wp, 0))}


def _px(v) -> bool:
    """A device-pixel count from the page: a plain int (not bool) in 0..100000."""
    return type(v) is int and 0 <= v <= 100_000


def _args_ok(name: str, params) -> bool:
    """The exact argument list each bridge method accepts from the page (anything else is refused before the call)."""
    if type(params) is not list:
        return False
    if name == "win_frame":
        return len(params) == 3 and _px(params[0]) and _px(params[1]) and type(params[2]) is bool
    if name == "win_drag":
        return len(params) == 0 or (len(params) == 1 and type(params[0]) is str and params[0] in _HT)
    if name == "win_badge":
        return len(params) == 1 and type(params[0]) is int and 0 <= params[0] <= 9999
    if name == "win_notify":
        return (len(params) == 3 and all(type(p) is str for p in params) and bool(winshell.SESSION_ID.fullmatch(params[0]))
                and 1 <= len(params[1]) <= 120 and len(params[2]) <= 500)
    if name == "win_mini":
        return len(params) == 1 and type(params[0]) is bool
    return name in NAMES and len(params) == 0


def _guarded(fn, *a) -> dict:
    """Run a bridge method body; an exception goes to app.log and the page gets {"ok": false}, never a traceback."""
    try:
        return fn(*a)
    except Exception:
        _log()
        return {"ok": False}


def _do_state() -> dict:
    h = _CHROME["hwnd"]
    _theme_look()
    try:
        mx = bool(h and _u32().IsZoomed(h))
    except Exception:
        mx = False
    return {"chrome": bool(_CHROME["on"]), "max": mx, "fullscreen": bool(_FS["on"]), "hidden": bool(_FS["hidden"]),
            "mini": bool(_MINI["on"]), "taskbarOver": bool(_FS["above"] and _taskbar_over(h)), **_rects(h)}


def _do_frame(w, hgt, fs) -> dict:
    h, seq = _CHROME["hwnd"], _FS["seq"]
    shown = staged = False
    if _px(w) and _px(hgt) and type(fs) is bool:
        try:
            if h and _FS["hidden"] and _FS["moved"] == seq:
                cw, ch = _client_size(h)
                if abs(w - cw) <= 2 and abs(hgt - ch) <= 2 and fs == bool(_FS["on"]):
                    st = _STAGE.get("s")
                    if st and st.ready(seq):  # with the stage up, it reveals at the end of its morph
                        staged = True
                    else:
                        shown = _fs_reveal(seq, "frame")
        except Exception:
            _log()
    # staged: the stage has the matching frame, so the page may stop asking (Overarch's review finding 7)
    return {"fullscreen": bool(_FS["on"]), "hidden": bool(_FS["hidden"]), "shown": shown, "staged": staged}


def _do_drag(edge) -> dict:
    h = _CHROME["hwnd"]
    if not (type(edge) is str and edge in _HT and _CHROME["on"] and h) or _FS["on"]:
        return {"ok": False}
    u = _u32()
    if not (u.GetAsyncKeyState(2 if u.GetSystemMetrics(23) else 1) & 0x8000):  # button already released
        return {"ok": False}
    if edge != "move" and u.IsZoomed(h):
        return {"ok": False}
    from ctypes import wintypes
    pt = wintypes.POINT()
    u.GetCursorPos(ctypes.byref(pt))
    u.PostMessageW(h, 0x00A1, _HT[edge], ((pt.y & 0xFFFF) << 16) | (pt.x & 0xFFFF))  # WM_NCLBUTTONDOWN
    return {"ok": True}


def _do_fullscreen() -> dict:
    h = _CHROME["hwnd"]
    if not h:
        return {"ok": False}
    if _CHROME["on"]:
        return _post(_WM_FULLSCREEN, 0)
    _fs_toggle(h)
    return {"ok": True}


def _do_zoom() -> dict:
    h = _CHROME["hwnd"]
    if _FS["on"]:  # the green light leaves full screen first
        return _do_fullscreen()
    return _post(0x0112, 0xF120 if (h and _u32().IsZoomed(h)) else 0xF030)  # SC_RESTORE / SC_MAXIMIZE


def _do_badge(n) -> dict:
    s = _W["shell"]
    if not (s and _args_ok("win_badge", [n])):
        return {"ok": False}
    s.badge(n)
    return {"ok": True}


def _do_notify(sid, title, text) -> dict:
    s = _W["shell"]
    if not (s and _args_ok("win_notify", [sid, title, text])):
        return {"ok": False}
    return {"ok": True, "result": s.notice(sid.lower(), title, text)}


def _do_mini(on) -> dict:
    if not (_args_ok("win_mini", [on]) and _CHROME["on"]):
        return {"ok": False}
    return _post(_WM_MINI, int(on))


# ---- the tray icon, the notices and the badge (winshell.py) ----------------------------------------------------------
_OPENING = threading.Lock()
_OPEN_JS = """(()=>{if(location.origin!==ORIGIN)return 'away';if(location.pathname==='/login.html')return 'signin';
const e=new CustomEvent('hub-open-session',{detail:{id:ID},cancelable:true});window.dispatchEvent(e);return e.defaultPrevented?'page':'load'})()"""


def _shell_start(hwnd: int) -> None:
    if _HIDDEN["on"] and _CFG["shell"] is None:
        raise RuntimeError("self-test without its stand-in for the tray and the taskbar")
    _W["shell"] = winshell.Shell(hwnd, str(ICON), _shell_act, lambda: _MINI["on"], _CFG["shell"], _log, TITLE)


def _shell_stop() -> None:
    s = _W["shell"]
    if s is not None:
        _W["shell"] = None
        s.close()


def _shell_act(what: str, sid) -> None:
    """The shell's thread: a click on the icon, in its menu or on a notice. Never waits."""
    if what == "open":
        _post(_WM_BRING, 0)
        if sid:
            threading.Thread(target=_open_session, args=(sid,), name="hub-open", daemon=True).start()
    elif what == "mini":
        _post(_WM_MINI, 2)
    elif what == "close":
        _post(0x0010, 0)  # WM_CLOSE: the window only, the hub goes on


def _open_session(sid: str) -> str:
    """Show the session of a notice. The page is asked first (a cancelable "hub-open-session" event: BRIDGE.md); when it does
    not take it, the board's own address of the session is loaded, through the same locks as every load."""
    how = "none"
    try:
        with _OPENING:
            win, hs = _W["win"], _hub_side()
            _wait(lambda: not _MINI["on"], 2)
            _wait(lambda: not _FS["hidden"], 3)
            if win is None or _W["closed"] or _W["mode"] != "hub" or not winshell.SESSION_ID.fullmatch(sid):
                return how  # our own page is up: only the window came forward
            try:
                how = str(hs._run(win, _OPEN_JS.replace("ORIGIN", json.dumps(hs.HUB_ORIGIN)).replace("ID", json.dumps(sid)), 3))
            except Exception:
                how = "load"  # no answer
            if how not in ("away", "signin", "page"):
                how = "load"
                if _gate_ok() and _bridge_filter_on() and _port_ours(hs, page=True):  # first here: see _open_hub
                    _navigate(win, hs.HUB_ORIGIN + "/#s=" + sid)
                else:
                    how = "refused"
    except Exception:
        _log()
    finally:
        _W["opened"].append([sid, how])
    return how


class Api:
    """The whole bridge: Overarch's seven window controls, same behaviour and return shapes, and the hub's own three
    (badge, notice, mini window; described for the page in BRIDGE.md). They run on pywebview's
    JS-call threads, so they only PostMessage to the window (never Invoke/destroy). Page calls reach them only through
    _bridge_notify (exact name, checked arguments); each validates again and never raises."""

    def win_state(self) -> dict:
        return _guarded(_do_state)

    def win_frame(self, w: int, hgt: int, fs: bool) -> dict:
        """The page has drawn a frame at w x hgt device pixels with body.fs == fs: uncloaks a size switch once that
        frame matches the window's new client size and state."""
        return _guarded(_do_frame, w, hgt, fs)

    def win_drag(self, edge: str = "move") -> dict:
        """Hand a title-bar drag (edge "move") or top-edge resize ("n", "nw", "ne", ...) back to Windows."""
        return _guarded(_do_drag, edge)

    def win_min(self) -> dict:
        return _guarded(_post, 0x0112, 0xF020)  # WM_SYSCOMMAND SC_MINIMIZE

    def win_zoom(self) -> dict:
        return _guarded(_do_zoom)

    def win_fullscreen(self) -> dict:
        return _guarded(_do_fullscreen)

    def win_close(self) -> dict:
        return _guarded(_post, 0x0010, 0)  # WM_CLOSE

    def win_badge(self, n: int) -> dict:
        """The number on the taskbar button; 0 takes it away."""
        return _guarded(_do_badge, n)

    def win_notify(self, sid: str, title: str, text: str) -> dict:
        """A Windows notice about session sid; a click on it opens that session."""
        return _guarded(_do_notify, sid, title, text)

    def win_mini(self, on: bool) -> dict:
        """The small window on top, or back to the normal one."""
        return _guarded(_do_mini, on)


# ---- the bridge filter (pywebview 6.2.1 internals: see _install_bridge_filter) ---------------------------------------
_BRIDGE_ID = re.compile(r"[0-9A-Za-z-]{1,40}")  # pywebview's call ids are digits from Math.random()
_BRIDGE_MAX = 4096  # bytes: the largest page message the methods ever need


def _bridge_parse(raw):
    """(name, params, id) for a page message the hub may run, else None. Exact name from NAMES only (so no dotted
    walk, no leading underscore and none of pywebview's own commands), a safe id, and the exact arguments."""
    if type(raw) is not str or len(raw) > _BRIDGE_MAX:
        return None
    try:
        msg = json.loads(raw)
        if type(msg) is not list or len(msg) != 3 or not all(type(x) is str for x in msg):
            return None
        name, param_text, vid = msg
        if name not in NAMES or "." in name or name.startswith("_") or not _BRIDGE_ID.fullmatch(vid):
            return None
        params = json.loads(param_text)
        return (name, params, vid) if _args_ok(name, params) else None
    except Exception:
        return None


def _install_bridge_filter() -> None:
    """Replace pywebview's page-message entry point (EdgeChrome.on_script_notify) before any window exists.
    pywebview binds it in EdgeChrome.__init__ (WebMessageReceived += self.on_script_notify), so the class attribute
    set here is what every window uses. Ours drops everything but the methods in NAMES with checked arguments and hands
    those to pywebview's js_bridge_call, which then finds them by their exact (undotted) name on Api. Raises when
    pywebview no longer looks the way this relies on; the caller then never loads the hub."""
    if "bridge" in _CFG["break"]:
        raise RuntimeError("self-test: bridge filter deliberately not installed")
    from webview.platforms import edgechromium as ec
    call = getattr(ec, "js_bridge_call", None)
    src = inspect.getsource(ec.EdgeChrome.__init__)
    if not callable(call) or "WebMessageReceived += self.on_script_notify" not in src:
        raise RuntimeError("pywebview changed: on_script_notify / js_bridge_call not where expected")
    stats = _W["bridge"]

    def on_script_notify(self, _sender, args):
        try:
            raw = str(args.get_WebMessageAsJson())
        except Exception:
            raw = None
        got = _bridge_parse(raw)
        if got is None:
            stats["refused"] += 1
            stats["names"].append((raw or "")[:60])
            return
        try:
            stats["passed"] += 1
            call(self.pywebview_window, got[0], got[1], got[2])
        except Exception:
            _log()

    on_script_notify._ch_filter = True
    ec.EdgeChrome.on_script_notify = on_script_notify


def _bridge_filter_on() -> bool:
    try:
        from webview.platforms import edgechromium as ec
        return bool(getattr(ec.EdgeChrome.on_script_notify, "_ch_filter", False))
    except Exception:
        return False


# ---- app identity, profile, hidden test window ---------------------------------------------------------------------
def _app_identity() -> dict:
    """Our own AppUserModelID (the taskbar groups the window as Relay, not python) and the icon for the form."""
    try:
        ctypes.WinDLL("shell32").SetCurrentProcessExplicitAppUserModelID(ctypes.c_wchar_p(_CFG["app_id"]))
    except Exception:
        _log()
    return {"icon": str(ICON)} if ICON.is_file() else {}


def _prepare_dir() -> dict:
    'Details left out.'
    d = Path(_CFG["dir"])
    out = {"dir": str(d), "made": not d.is_dir(), "acl": None}
    try:
        d.mkdir(parents=True, exist_ok=True)
        for k in ("state", "log", "profile"):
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


def _profile_kw() -> dict:
    """webview.start() arguments: the on-disk WebView2 profile, NOT private mode, so the remembered device (its
    cookie) and the shader cache survive restarts. On close the browser is shut down and given time to write."""
    path = Path(_CFG["profile"])
    try:
        path.mkdir(parents=True, exist_ok=True)
    except OSError:
        _log()
    try:
        from webview.platforms import edgechromium

        def clear_user_data(self):  # pywebview does nothing here outside private mode; shut the browser down cleanly
            try:
                from System import Convert
                from System.Diagnostics import Process
                pid = Convert.ToInt32(self.webview.CoreWebView2.BrowserProcessId)
                self.webview.Dispose()
                Process.GetProcessById(pid).WaitForExit(5000)
            except Exception:
                pass
        edgechromium.EdgeChrome.clear_user_data = clear_user_data
    except Exception:
        _log()
    return {"private_mode": False, "storage_path": str(path)}


def _set_relaunch(hwnd: int) -> None:
    """Per-window taskbar properties, so a pinned Relay keeps its name and icon and relaunches ControlHub.pyw
    (otherwise Windows pins pythonw.exe). ctypes COM: SHGetPropertyStoreForWindow -> IPropertyStore. Best effort."""
    try:
        import uuid
        from ctypes import wintypes as W

        class GUID(ctypes.Structure):
            _fields_ = [("b", ctypes.c_byte * 16)]

        def guid(s):
            g = GUID()
            ctypes.memmove(g.b, uuid.UUID(s).bytes_le, 16)
            return g

        class PKEY(ctypes.Structure):
            _fields_ = [("fmtid", GUID), ("pid", W.DWORD)]

        class PROPVARIANT(ctypes.Structure):
            _fields_ = [("vt", ctypes.c_ushort), ("r1", ctypes.c_ushort), ("r2", ctypes.c_ushort),
                        ("r3", ctypes.c_ushort), ("p", ctypes.c_void_p), ("pad", ctypes.c_void_p)]

        exe = Path(sys.executable)
        pyw = exe.with_name("pythonw.exe") if exe.with_name("pythonw.exe").is_file() else exe
        values = {5: _CFG["app_id"], 2: f'"{pyw}" "{ROOT / "ControlHub.pyw"}"', 4: TITLE}
        if ICON.is_file():
            values[3] = f"{ICON},0"
        store = ctypes.c_void_p()
        hr = ctypes.WinDLL("shell32").SHGetPropertyStoreForWindow(
            W.HWND(hwnd), ctypes.byref(guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99")), ctypes.byref(store))
        if hr != 0 or not store:
            return
        vt = ctypes.cast(store, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
        set_value = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(PKEY),
                                       ctypes.POINTER(PROPVARIANT))(vt[6])
        commit = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p)(vt[7])
        release = ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)(vt[2])
        fmt = guid("9f4c2855-9f79-4b39-a8d0-e1d42de1d5f3")
        keep = []
        try:
            for pid in sorted(values, key=lambda k: k == 5):  # the ID goes last
                buf = ctypes.create_unicode_buffer(values[pid])
                keep.append(buf)
                pv = PROPVARIANT(vt=31, p=ctypes.cast(buf, ctypes.c_void_p))  # VT_LPWSTR
                set_value(store, ctypes.byref(PKEY(fmt, pid)), ctypes.byref(pv))
            commit(store)
        finally:
            release(store)
    except Exception:
        _log()


def _hide_window(hwnd: int) -> None:
    """Cloak, never activate, no taskbar button (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, no WS_EX_APPWINDOW)."""
    u = _u32()
    ex = u.GetWindowLongPtrW(hwnd, -20) or 0
    u.SetWindowLongPtrW(hwnd, -20, (ex | 0x80 | 0x08000000) & ~0x40000)
    _dwm().DwmSetWindowAttribute(hwnd, 13, ctypes.byref(ctypes.c_int(1)), 4)


def _no_focus_on_show() -> None:
    """Hidden self-test only: no focus on Shown, and a WH_CBT hook on the UI thread refuses every activation."""
    try:
        from webview.platforms import winforms as wf
        form = wf.BrowserView.BrowserForm
        if getattr(form, "_ch_nofocus", False):
            return

        def on_shown(self, *_):
            self.shown.set()

        init = form.__init__

        def __init__(self, *a, **k):
            _no_activate_thread()
            init(self, *a, **k)

        form.on_shown = on_shown
        form.__init__ = __init__
        form._ch_nofocus = True
    except Exception:
        _log()


def _no_activate_thread() -> None:
    k32 = ctypes.WinDLL("kernel32")
    tid = k32.GetCurrentThreadId()
    if tid in _HIDDEN.setdefault("cbt", {}):
        return
    u = ctypes.WinDLL("user32")
    HOOKPROC = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, ctypes.c_int, ctypes.c_size_t, ctypes.c_ssize_t)
    u.CallNextHookEx.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_size_t, ctypes.c_ssize_t]
    u.CallNextHookEx.restype = ctypes.c_ssize_t
    u.SetWindowsHookExW.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint]
    u.SetWindowsHookExW.restype = ctypes.c_void_p

    def proc(code, wp, lp):
        if code == 5 and _HIDDEN["on"]:  # HCBT_ACTIVATE: refused
            _HIDDEN["refused"] = _HIDDEN.get("refused", 0) + 1
            return 1
        return u.CallNextHookEx(None, code, wp, lp)

    cb = HOOKPROC(proc)
    h = u.SetWindowsHookExW(5, ctypes.cast(cb, ctypes.c_void_p), None, tid)  # WH_CBT, this thread only
    _HIDDEN["cbt"][tid] = (h, cb)


# ---- single instance -------------------------------------------------------------------------------------------------
def _claim_instance() -> bool:
    """True for the first instance (it keeps the mutex for its life). A second one finds the first window (marked
    with a window property), lets it take the foreground, asks it to come forward and returns False. When there is no
    such window (the first one is still being built, or was just closed and is ending) it waits, and becomes the first
    instance if the mutex is let go meanwhile."""
    end = time.time() + 10
    while True:
        if _take_mutex():
            return True
        r = _forward()
        if r["ok"] or time.time() >= end:
            _W["forwarded"] = r
            return False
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
    from ctypes import wintypes as W
    u, found = _u32(), []

    def each(hwnd, _lp):
        if u.GetPropW(hwnd, _CFG["prop"]):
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
        from ctypes import wintypes as W
        pid = W.DWORD(0)
        u.GetWindowThreadProcessId(h, ctypes.byref(pid))
        u.AllowSetForegroundWindow(pid.value)
    return {"ok": bool(u.PostMessageW(h, _WM_BRING, 0, 0)), "hwnd": h}


# ---- window memory ---------------------------------------------------------------------------------------------------
def _ws_offset(h: int) -> tuple[int, int]:
    """WINDOWPLACEMENT uses workspace coordinates (relative to the primary work area) unless WS_EX_TOOLWINDOW."""
    if (_u32().GetWindowLongPtrW(h, -20) or 0) & 0x80:
        return 0, 0
    from ctypes import wintypes as W
    mi = _monitor_info(_u32().MonitorFromPoint(W.POINT(0, 0), 1))  # MONITOR_DEFAULTTOPRIMARY
    if not mi:
        return 0, 0
    return mi.rcWork.left - mi.rcMonitor.left, mi.rcWork.top - mi.rcMonitor.top


def _on_screen(rect) -> bool:
    """The window's top strip (where it is dragged from) lies on some monitor."""
    from ctypes import wintypes as W
    l, t, r, _b = rect
    strip = W.RECT(l + 40, t, max(l + 41, r - 40), t + 32)
    return bool(_u32().MonitorFromRect(ctypes.byref(strip), 0))  # MONITOR_DEFAULTTONULL


def _fit_monitor(rect: list) -> list:
    """A size saved on a bigger screen: cut down to its monitor's work area and moved inside it. Any other rect as it is."""
    from ctypes import wintypes as W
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


def _load_state():
    """The saved {"rect": [l, t, r, b] in screen pixels, "max": bool}, or None (missing, damaged or off every monitor)."""
    p = Path(_CFG["state"])
    try:
        if not p.is_file():
            return None
        s = json.loads(p.read_text(encoding="utf-8"))
        rect = [int(v) for v in s["rect"]]
        w, h = rect[2] - rect[0], rect[3] - rect[1]
        if len(rect) != 4 or not (300 <= w <= 20000 and 200 <= h <= 20000):
            _W["state_ignored"] = "bad size"
            return None
        if not _on_screen(rect):
            _W["state_ignored"] = "off every monitor"
            return None
        return {"rect": _fit_monitor(rect), "max": bool(s.get("max"))}
    except Exception:
        _W["state_ignored"] = "unreadable"
        _log()
        return None


def _apply_state(h: int, st: dict) -> None:
    """Before the first show: the saved normal rect (maximized state comes from create_window(maximized=...))."""
    WINDOWPLACEMENT, _ = _structs()
    from ctypes import wintypes as W
    u = _u32()
    wp = WINDOWPLACEMENT()
    wp.length = ctypes.sizeof(wp)
    u.GetWindowPlacement(h, ctypes.byref(wp))
    ox, oy = _ws_offset(h)
    l, t, r, b = st["rect"]
    wp.rcNormal = W.RECT(l - ox, t - oy, r - ox, b - oy)
    wp.showCmd, wp.flags = 0, 0  # SW_HIDE: the window is not shown yet; WinForms shows it (maximized or not)
    u.SetWindowPlacement(h, ctypes.byref(wp))
    _W["state_applied"] = st


def _save_state(h: int) -> None:
    """On closing: the normal rect (screen pixels) and whether it was maximized (also when minimized or full screen)."""
    try:
        if not (h and _u32().IsWindow(h)):
            return
        if _MINI["on"]:  # closed while small: the next start has the normal window
            _MINI["rect"] = _normal_rect(h) or _MINI["rect"]
        wp = _FS["place"] if _FS["on"] and _FS["place"] is not None else _MINI["place"] if _MINI["on"] else _placement(h)
        if wp is None:
            return
        mx = wp.showCmd == 3 or (wp.showCmd == 2 and bool(wp.flags & 2))  # SW_MAXIMIZE / minimized, WPF_RESTORETOMAXIMIZED
        if _FS["on"]:
            mx = bool(wp.showCmd == 3)
        ox, oy = _ws_offset(h)
        rc = wp.rcNormal
        data = {"rect": [rc.left + ox, rc.top + oy, rc.right + ox, rc.bottom + oy], "max": mx}
        if _MINI["rect"]:
            data["mini"] = _MINI["rect"]
        p = Path(_CFG["state"])
        tmp = p.with_name(p.name + ".tmp")
        tmp.write_text(json.dumps(data), encoding="utf-8")
        os.replace(tmp, p)
    except Exception:
        _log()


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
    light = not _THEME["dark"]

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


def _gate_ok() -> bool:
    return all(v is True for v in _GATE.values())


# ---- the app ---------------------------------------------------------------------------------------------------------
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


def _patch_webview(hs) -> None:
    """window.open: a hub address opens in this window; anything else is refused (never a browser, never a second
    window). pywebview binds the handler in on_webview_ready (NewWindowRequested += self.on_new_window_request), so
    the class attribute counts; raises when that is no longer so (the hub is then never loaded)."""
    from webview.platforms import edgechromium
    ready = getattr(edgechromium.EdgeChrome.on_webview_ready, "_ch_orig", edgechromium.EdgeChrome.on_webview_ready)
    src_ready = inspect.getsource(ready)
    if ("NewWindowRequested += self.on_new_window_request" not in src_ready
            or "CoreWebView2InitializationCompleted += self.on_webview_ready"
            not in inspect.getsource(edgechromium.EdgeChrome.__init__)):
        raise RuntimeError("pywebview changed: on_new_window_request / on_webview_ready not bound where expected")

    def on_new_window_request(self, sender, args):
        args.set_Handled(True)
        try:
            uri = str(args.get_Uri())
            if hs.is_hub_url(uri) and _gate_ok() and _bridge_filter_on():
                if _port_ours(hs, page=True):  # first here: see _open_hub
                    self.webview.CoreWebView2.Navigate(uri)
                else:
                    _W["refused"] = True
                    _W["wake"].set()
                return
        except Exception:
            _log()
        _W["new_windows"] += 1

    def on_webview_ready(self, sender, args):
        """Second, independent navigation lock: the same guard on CoreWebView2.NavigationStarting, attached before
        pywebview's own handler loads the first page. The hub loads only when both locks are attached."""
        try:
            if "nav2" in _CFG["break"]:
                raise RuntimeError("self-test: second navigation lock deliberately not attached")
            if args.IsSuccess and _NAV["guard"] is not None:
                sender.CoreWebView2.NavigationStarting += _NAV["guard"]
                _GATE["nav2"] = True
        except Exception:
            _GATE["nav2"] = False
            _log()
        try:  # the request lock needs to make a refusal response: prove it can before the hub is ever loaded
            if "requests" in _CFG["break"]:
                raise RuntimeError("self-test: request lock deliberately unproven")
            _GATE["requests"] = sender.CoreWebView2.Environment.CreateWebResourceResponse(None, 403, "Blocked", "") is not None
        except Exception:
            _GATE["requests"] = False
            _log()
        try:  # not a gate: without them the window only cannot repair itself
            sender.CoreWebView2.ProcessFailed += process_failed
            sender.CoreWebView2.NavigationCompleted += navigated
            sender.CoreWebView2.SourceChanged += source_changed
        except Exception:
            _log()
        ready(self, sender, args)

    def process_failed(_sender, args):
        kind = str(args.ProcessFailedKind)
        _log(f"WebView2 process failed: {kind}")
        if kind in ("RenderProcessExited", "1"):
            _W["crashes"] += 1
            _W["wake"].set()

    def navigated(_sender, _args):
        _W["wake"].set()

    def source_changed(sender, _args):
        """A tab click swaps the view with history.pushState, which starts no navigation."""
        try:
            uri = str(sender.Source)
            if hs.is_hub_url(uri):
                _remember_page(hs, uri)
        except Exception:
            _log()

    req = getattr(edgechromium.EdgeChrome.on_web_resource_request, "_ch_orig",
                  edgechromium.EdgeChrome.on_web_resource_request)
    if ("WebResourceRequested += self.on_web_resource_request" not in src_ready
            or "AddWebResourceRequestedFilter('*', CoreWebView2WebResourceContext.All)" not in src_ready):
        raise RuntimeError("pywebview changed: on_web_resource_request not bound where expected")

    def on_web_resource_request(self, sender, args):
        """Every request the window makes. WebView2 sends a navigation's request even when NavigationStarting cancels
        it, so the lock is repeated here: a hub request only while every safety step holds and never to another program
        on the hub's port (it carries the sign-in cookie), never another site."""
        try:
            uri = str(args.Request.Uri)
            scheme = uri.split(":", 1)[0].lower()
            if scheme in ("http", "https", "ws", "wss") and not (hs.is_hub_url(uri) and _gate_ok() and _bridge_filter_on()
                                                                   and _port_ours(hs, page=False, api=uri[len(hs.HUB_ORIGIN):].startswith("/api/"))):
                env = self.webview.CoreWebView2.Environment
                args.Response = env.CreateWebResourceResponse(None, 403, "Blocked", "")
                _W["requests_blocked"] = _W.get("requests_blocked", 0) + 1
                return
        except Exception:
            _log()
            try:  # could not tell: refused as well
                args.Response = self.webview.CoreWebView2.Environment.CreateWebResourceResponse(None, 403, "Blocked", "")
            except Exception:
                _log()
            return
        req(self, sender, args)

    on_web_resource_request._ch_orig = req
    on_webview_ready._ch_orig = ready
    edgechromium.EdgeChrome.on_web_resource_request = on_web_resource_request
    edgechromium.EdgeChrome.on_new_window_request = on_new_window_request
    edgechromium.EdgeChrome.on_webview_ready = on_webview_ready


def _show_local(win, page: str) -> None:
    _W["allow_local"] += 1  # the next local (data:/about:) navigation is ours
    win.load_html(page)


def _navigate(win, url: str) -> None:
    """Load a hub address (through the navigation locks, as every load). Not pywebview's load_url: that sets
    WebView2's Source, which does nothing when the address is the one last refused, and it blocks every script call
    until a page has loaded, which a refused one never does."""
    from System import Action

    def go():
        browser = win.native.browser
        browser.ishtml = False
        browser.webview.CoreWebView2.Navigate(url)
    win.native.Invoke(Action(go))


def _open_hub(win, hs, only_expired: bool) -> bool:
    """Back from one of our own pages to the hub, on the tab the window was on. False when the navigation lock found the
    port in other hands: our page then stays."""
    if not _port_ours(hs, page=True):  # first here: a load started by code is sent even when the lock then cancels it
        return False
    _W["loaded"].clear()
    _W["refused"] = False
    _navigate(win, hs.HUB_ORIGIN + (_W["page"] or hs.START_PAGE))
    _W["loaded"].wait(30)
    if _W["refused"]:
        return False
    _W["mode"] = "hub"
    _sign_in(win, hs, only_expired)
    return True


def _sign_in(win, hs, only_expired: bool = False) -> None:
    ok = hs.sign_in(win, env=_CFG["env"], device_name=_CFG["device"], only_expired=only_expired,
                    page=_W["page"] or hs.START_PAGE)
    _W["signed"] = bool(ok or _W["signed"])


def _watch(win, hs) -> None:
    "For the window's whole life:"
    seen, times = 0, collections.deque(maxlen=5)  # crashes handled, and when
    lost, crashed, fails = False, False, 0  # lost stays set until our page is up
    blank = 0  # looks in a row that found our own page gone (a reload of it can leave an empty one, with no title bar)
    while not _W["closed"]:
        try:
            if _W["mode"] == "error":
                if hs.verify_hub(_CFG["env"])["ok"] and hs._answers() and _open_hub(win, hs, _W["signed"] is not None):
                    _W["recovered"] += 1
                else:
                    time.sleep(1)
                    gone = _W["mode"] == "error" and hs._run(win, "document.readyState==='complete'&&!document.getElementById('wclose')", 5) is True
                    blank = blank + 1 if gone else 0
                    if blank >= 2 and _gate_ok() and _bridge_filter_on() and not _W["closed"]:
                        blank, why = 0, hs.verify_hub(_CFG["env"])
                        _log("our own page was gone: shown again")
                        _W["loaded"].clear()
                        _show_local(win, _starting_page() if why["ok"] else _error_page(why["reason"], "The hub is not running"))
                        _W["loaded"].wait(20)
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
            elif _W["refused"]:
                lost = True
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
                _W["refused"] = False
                _W["loaded"].clear()
                _show_local(win, _starting_page() if why["ok"] else _error_page(why["reason"], "The hub is not running"))
                _W["loaded"].wait(20)
                _W["mode"] = "error"
                lost = crashed = False
            fails = 0
        except Exception:
            _log()
            fails += 1
            time.sleep(min(30, 2 ** fails))
            _W["wake"].set()  # what woke it is still to be looked at


def _startup(win, hs) -> None:
    """After the window opens: make sure the hub runs, show it, sign the window in. Never raises."""
    hooks, env = _CFG["hooks"], _CFG["env"]
    gates = False
    try:
        _W["loaded"].wait(30)  # the starting page
        gates = _gate_ok() and _bridge_filter_on()
        if not gates:
            # Fail closed: without the bridge filter, our new-window handler or the navigation lock, the hub (and so
            # the sign-in code) never reaches this window.
            _W["mode"] = "error"
            _W["loaded"].clear()
            _show_local(win, _error_page("The window's safety checks could not be set up, so it will not open the hub.",
                                         "Relay cannot open safely",
                                         "Details are in <code>data\\desktop\\app.log</code>. The hub itself is "
                                         "unaffected: open it in a browser at the address <code>npm start</code> prints."))
            _W["loaded"].wait(20)
            _log(f"safety gate closed: {_GATE}")
        else:
            r = _W["hub"] = hs.ensure_hub(timeout=25, env=env)
            _W["loaded"].clear()
            if not r.get("ok"):
                _W["mode"] = "error"
                if r.get("notHub"):
                    page = _error_page(_reason(hs, r), "The hub is not reachable",
                                       f"Close the program that holds port {int(hs.HUB_PORT)}, then run <code>npm start</code> "
                                       r"in <code>D:\claude\claude app</code>. This window then opens the hub by itself.")
                else:
                    page = _error_page(_reason(hs, r))
                _show_local(win, page)
                _W["loaded"].wait(20)
                _log(f"hub not reachable: {r}")
            else:
                _navigate(win, hs.HUB_ORIGIN + hs.START_PAGE)
                _W["loaded"].wait(30)
                _W["mode"] = "hub"
                if not _W["refused"]:  # refused: the port changed hands just now; _watch shows our page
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


def run_app() -> int:
    """Open the Control Hub window (or bring the open one forward). Returns when the window closes."""
    if not _claim_instance():
        return 0
    _prepare_dir()
    hs = _hub_side()
    threading.Thread(target=hs.prestart, args=(_CFG["env"],), name="hub-prestart", daemon=True).start()
    import webview
    for k in _GATE:
        _GATE[k] = False
    try:
        _install_bridge_filter()
        _GATE["bridge"] = _bridge_filter_on()
    except Exception:
        _log()
    try:
        _patch_webview(hs)
        _GATE["newwin"] = True
    except Exception:
        _log()
    saved = _load_state()
    _load_theme()
    _MINI["rect"] = _load_mini()
    kw: dict = {}
    if saved:
        kw.update(x=0, y=0, maximized=saved["max"])  # manual start position; before_show puts the saved rect in
    if _HIDDEN["on"]:
        kw["focus"] = False  # pywebview adds WS_EX_NOACTIVATE
        os.environ["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = _HIDDEN_ARGS
    win = webview.create_window(TITLE, html=_starting_page(), js_api=Api(), width=1280, height=860, shadow=False,
                                background_color="#111115" if _THEME["dark"] else "#f5f5f7", min_size=(800, 500), **kw)
    _W["win"] = win
    if _HIDDEN["on"]:
        _no_focus_on_show()

    def decide(uri: str) -> bool:
        """Allow this navigation? The hub only while every safety step holds and the port is proven to be our hub's (every
        load, reload and page change comes through here); our local pages; nothing else."""
        if hs.is_hub_url(uri):
            if _gate_ok() and _bridge_filter_on():
                _remember_page(hs, uri)
                if _port_ours(hs, page=True):
                    return True
                _W["refused"] = True  # no hub on the port, or another program: _watch shows our own page
                _W["wake"].set()
                _W["loaded"].set()  # nothing more to wait for
                return False
            _W["nav_blocked"].append(uri.split("?")[0][:60])
            return False
        if uri == "about:blank" or (uri.startswith("data:") and _W["allow_local"] > 0):
            _W["allow_local"] = max(0, _W["allow_local"] - (uri != "about:blank"))
            _W["local_navs"].append(uri.split(",")[0][:40])
            return True
        _W["nav_blocked"].append(uri.split("?")[0][:60])
        return False

    def guard(sender, args):
        # Attached twice (WinForms control and CoreWebView2); the second call for a navigation reuses the first answer.
        try:
            uri = str(args.Uri)
            try:
                key = (int(args.NavigationId), uri)
            except Exception:
                key = None
            seen = _NAV["seen"]
            if key is not None and key in seen:
                ok = seen[key]
            else:
                ok = decide(uri)
                if key is not None:
                    seen[key] = ok
                    while len(seen) > 64:
                        seen.popitem(last=False)
            if ok:
                return
        except Exception:
            _log()
        args.Cancel = True  # anything not allowed above, or any failure here, is refused

    _NAV["guard"] = guard
    _NAV["seen"].clear()

    def before_show():
        # Step 1, on its own: the navigation lock, on a WebView2 browser that uses our bridge filter. If any of it
        # fails the gate stays closed and _startup never loads the hub (the guard also refuses hub URLs then).
        try:
            from webview.platforms import edgechromium
            browser = win.native.browser
            _GATE["renderer"] = isinstance(browser, edgechromium.EdgeChrome) and _bridge_filter_on()
            if "nav" in _CFG["break"]:
                raise RuntimeError("self-test: navigation lock deliberately not attached")
            browser.webview.NavigationStarting += guard
            _GATE["nav"] = True
        except Exception:
            _GATE["nav"] = False
            _log()
        try:  # no dropping of links or files onto the window (the guard would refuse them anyway); logged, not a gate
            win.native.browser.webview.AllowExternalDrop = False
            _W["externalDrop"] = bool(win.native.browser.webview.AllowExternalDrop)
        except Exception:
            _W["externalDrop"] = "unset"
            _log()
        try:
            hwnd = int(win.native.Handle.ToInt64())
            _W["hwnd"] = _CHROME["hwnd"] = hwnd
            if _HIDDEN["on"]:
                _hide_window(hwnd)  # before the first show: it never flashes
            else:
                _set_relaunch(hwnd)
            _u32().SetPropW(hwnd, _CFG["prop"], 1)  # how a second launch finds this window
            _tint(hwnd, _THEME["dark"])
            if saved:
                _apply_state(hwnd, saved)
            _install_chrome(hwnd)
            _CHROME["on"] = True
            threading.Thread(target=_stage_start, name="hub-stage-start", daemon=True).start()
        except Exception:
            _CHROME["on"] = False
            _log()
        try:  # not a gate either: without it there is no badge, notice or tray icon
            if _CHROME["on"]:
                _shell_start(hwnd)
        except Exception:
            _log()
        try:
            if saved and saved["max"]:
                # Every position change before the first show (the saved rect, the chrome's FRAMECHANGED) makes WinForms
                # read the placement of a never-shown window as "normal": ask for maximized last; Show applies it.
                from System.Windows.Forms import FormWindowState
                win.native.WindowState = FormWindowState.Maximized
        except Exception:
            _log()

    def loaded():
        _W["loaded"].set()
        _theme_look()

    def closing():
        _save_state(_W["hwnd"])  # runs on the UI thread before the window goes; never cancels
        try:  # a launch from here on must not find this window: it waits for this process to end and opens its own
            _u32().RemovePropW(_W["hwnd"], _CFG["prop"])
        except Exception:
            _log()

    def closed():
        _W["closed"] = True
        _W["wake"].set()

    win.events.before_show += before_show
    win.events.loaded += loaded
    win.events.closing += closing
    win.events.closed += closed
    atexit.register(_shell_stop)
    try:
        webview.start(_startup, (win, hs), gui="edgechromium", **_app_identity(), **_profile_kw())
    finally:
        _shell_stop()  # on every way out; a window that closed as usual has done it already
        _release_instance()
    return 0


def main(argv: list[str] | None = None) -> int:
    a = list(sys.argv[1:] if argv is None else argv)
    if "--selftest-child" in a:
        return _selftest_child(Path(a[a.index("--selftest-child") + 1]))
    if "--selftest" in a:
        if "motion" in a:
            return selftest_motion(require_page="--require-page" in a)
        return selftest("--show" in a)
    if a and a[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    try:
        return run_app()
    except Exception:
        _log()
        _box(f"Relay could not open its window.\n\n{traceback.format_exc(limit=0).strip()[-300:]}\n\nDetails: {_CFG['log']}")
        return 1


# ---- self-test -------------------------------------------------------------------------------------------------------
def _listening(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), 0.3):
            return True
    except OSError:
        return False


def _wait(pred, secs: float, step: float = 0.05):
    end = time.time() + secs
    while time.time() < end:
        try:
            v = pred()
        except Exception:
            v = None
        if v:
            return v
        time.sleep(step)
    return None


def _js(win, expr: str, secs: float = 10.0):
    """Run an async expression in the page (no eval: the hub's CSP allows it) and wait for its JSON value."""
    key = "__hubApp" + str(time.time_ns())
    win.run_js(f"(async()=>{{let v;try{{v=await ({expr})}}catch(e){{v={{jsError:String(e&&e.message||e)}}}}"
               f"window.{key}=JSON.stringify(v===undefined?null:v)}})();0")
    got = _wait(lambda: win.run_js(f"(()=>{{const v=window.{key};if(v!==undefined)delete window.{key};return v===undefined?null:v}})()"), secs)
    return json.loads(got) if isinstance(got, str) else None


def _reveal_of(seq0: int):
    """The cloak/reveal events of the first size switch after seq0."""
    ev = list(_FS["log"])
    cl = next((e for e in ev if e["ev"] == "cloak" and e["seq"] > seq0), None)
    if not cl:
        return None, None
    rv = next((e for e in ev if e["ev"] == "reveal" and e["seq"] == cl["seq"]), None)
    return cl, rv


def _switch(api, fn, frame: bool) -> dict:
    """Run one cloaked size switch and report how its cloak was released."""
    h = _CHROME["hwnd"]
    seq0 = _FS["seq"]
    t0 = time.time()
    r = fn()
    moved = _wait(lambda: _FS["seq"] > seq0 and _FS["moved"] == _FS["seq"], 5)
    out = {"call": r, "cloaked": bool(moved)}
    if frame and moved and _FS["hidden"]:
        cw, ch = _client_size(h)
        out["frame"] = api.win_frame(cw, ch, _FS["on"])
    _wait(lambda: not _FS["hidden"], 3)
    time.sleep(0.25)
    cl, rv = _reveal_of(seq0)
    out["revealedBy"] = rv and rv["why"]
    out["revealMs"] = rv and round(rv["t"] - t0 * 1000)
    out["stillCloaked"] = bool(_HIDDEN["cloak"])
    out["state"] = api.win_state()
    return out


_PROBE_JS = """(async()=>{const cb=pywebview._returnValuesCallbacks,got=[];
const send=(name,ptext,id)=>{try{cb[name]=cb[name]||{};cb[name][id]=v=>got.push({name:name,id:id,v:JSON.stringify(v).slice(0,300)});
window.chrome.webview.postMessage([name,ptext,id])}catch(e){got.push({name:name,sendError:String(e)})}};
const raw=m=>{try{window.chrome.webview.postMessage(m)}catch(e){got.push({raw:String(e)})}};
SENDS;await new Promise(r=>setTimeout(r,1500));return got})()"""

# Page messages that must be refused: dotted walks into Python, underscore names, pywebview's own commands, bad ids and
# bad arguments for real method names. Each is (name, params as the JSON text pywebview would send, call id).
_PROBE_REFUSED = [
    ("win_state.__globals__.get", '["_CFG"]', "201"),
    ("win_state.__globals__.__setitem__", '["_CFG", {"log": "C:/probe.log"}]', "202"),
    ("win_frame.__func__.__globals__.get", '["_CFG"]', "203"),
    ("_install_bridge_filter", "[]", "204"),
    ("__class__", "[]", "205"),
    ("pywebviewMoveWindow", "[7, 7]", "move"),
    ("pywebviewStateUpdate", '{"key": "probe", "value": 1}', "206"),
    ("pywebviewStateDelete", '"probe"', "207"),
    ("pywebviewAsyncCallback", '"null"', "208"),
    ("pywebviewEventHandler", '{"event": {"type": "click"}, "nodeId": "x"}', "209"),
    ("console", '"probe"', "210"),
    ("win_state", "[]", 'a"];alert(1);//'),
    ("win_frame", '["a", 1, false]', "211"),
    ("win_frame", "[1, 2, 3, 4]", "212"),
    ("win_frame", "[true, 1, false]", "213"),
    ("win_frame", "[1, 999999999, false]", "214"),
    ("win_drag", '["bogus"]', "215"),
    ("win_drag", '["move", "x"]', "216"),
    ("win_state", '{"a": 1}', "217"),
    ("WIN_STATE", "[]", "218"),
    ("win_badge", "[]", "220"),
    ("win_badge", '["3"]', "221"),
    ("win_badge", "[true]", "222"),
    ("win_badge", "[-1]", "223"),
    ("win_badge", "[10000]", "224"),
    ("win_badge", "[1.5]", "225"),
    ("win_badge", "[3, 3]", "226"),
    ("win_notify", '["11111111-2222-3333-4444-555555555555", "t"]', "227"),
    ("win_notify", '["../../x", "t", "x"]', "228"),
    ("win_notify", '["11111111-2222-3333-4444-555555555555\\n", "t", "x"]', "229"),
    ("win_notify", '["11111111-2222-3333-4444-555555555555", "", "x"]', "230"),
    ("win_notify", '["11111111-2222-3333-4444-555555555555", 5, "x"]', "231"),
    ("win_notify", json.dumps(["11111111-2222-3333-4444-555555555555", "t" * 121, "x"]), "232"),
    ("win_notify", json.dumps(["11111111-2222-3333-4444-555555555555", "t", "x" * 501]), "233"),
    ("win_mini", "[]", "234"),
    ("win_mini", "[1]", "235"),
    ("win_mini", '["true"]', "236"),
    ("win_mini", "[true, true]", "237"),
]
_PROBE_RAW = ['"FilesDropped"', "'not json ['", "{a: 1}"]  # JS expressions posted as the whole message


def _bridge_probe(win, h: int) -> dict:
    """Post every refused message (and one allowed control call) through the page's real chrome.webview.postMessage."""
    stats = _W["bridge"]
    cfg_obj, snap = globals()["_CFG"], {k: str(v) for k, v in _CFG.items() if k != "hooks"}
    rect0, refused0, passed0 = _window_rect(h), stats["refused"], stats["passed"]
    sends = ";".join([f"send({json.dumps(n)},{json.dumps(p)},{json.dumps(i)})" for n, p, i in _PROBE_REFUSED]
                     + [f"raw({m})" for m in _PROBE_RAW] + ['send("win_state","[]","200")'])
    got = _js(win, _PROBE_JS.replace("SENDS", sends), 15)
    res = {"got": got, "refused": stats["refused"] - refused0, "passed": stats["passed"] - passed0,
           "want": len(_PROBE_REFUSED) + len(_PROBE_RAW)}
    leaks = [g for g in (got or []) if g.get("id") != "200"]
    if got is not None and not leaks:  # only once nothing leaked: a pywebview alert would block the UI thread
        r1 = stats["refused"]
        res["alert"] = _js(win, _PROBE_JS.replace("SENDS", 'send("_pywebviewAlert","\\"probe\\"","alert")'), 10)
        res["alertRefused"] = stats["refused"] - r1
    time.sleep(0.3)
    res.update(cfgSame=globals()["_CFG"] is cfg_obj and {k: str(v) for k, v in _CFG.items() if k != "hooks"} == snap,
               rectSame=_window_rect(h) == rect0, stateUntouched=getattr(win.state, "probe", None) is None,
               leaks=leaks, traceback=any("Traceback" in (g.get("v") or "") or "stack" in (g.get("v") or "")
                                          for g in (got or [])),
               control=[g for g in (got or []) if g.get("id") == "200"])
    res["ok"] = bool(got is not None and not leaks and res["refused"] == res["want"] and res["cfgSame"]
                     and res["rectSame"] and res["stateUntouched"] and not res["traceback"]
                     and len(res["control"]) == 1 and _control_chrome(res["control"][0])
                     and res.get("alert") == [] and res.get("alertRefused") == 1)
    return res


def _control_chrome(g) -> bool:
    """The allowed control call came back as pywebview's normal reply {value: '<json>'} with chrome true."""
    try:
        return json.loads(json.loads(g["v"])["value"])["chrome"] is True
    except Exception:
        return False


def _signin_recheck(win, hs, tmp: Path) -> dict:
    """sign_in must prove the listener is our hub first: with a data folder whose hub.pid is missing it fetches no code."""
    env = dict(_CFG["env"] or os.environ, HUB_DATA_DIR=str(tmp / "fake-nopid"))
    c0 = hs._STATS["codes"]
    r = {"signed": hs.sign_in(win, retries=0, env=env), "verify": hs.verify_hub(env)["why"]}
    r["codes"] = hs._STATS["codes"] - c0
    r["ok"] = r["signed"] is False and r["codes"] == 0 and r["verify"] == "no hub.pid"
    return r


def _proxy_probe(hs) -> dict:
    """With HTTP_PROXY pointing at a dead port, urllib's default opener fails but hub_side's own opener still answers."""
    keys = ("HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy")
    saved = {k: os.environ.get(k) for k in keys}
    try:
        for k in ("NO_PROXY", "no_proxy"):
            os.environ.pop(k, None)
        os.environ["HTTP_PROXY"] = os.environ["http_proxy"] = "http://127.0.0.1:9"
        import urllib.request
        try:
            with urllib.request.urlopen(hs.HUB_ORIGIN + "/api/auth/state", timeout=2) as r:
                default = r.status
        except Exception as exc:
            default = type(exc).__name__
        ours = hs._answers()
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
    return {"defaultOpener": default, "hubSide": ours, "ok": ours is True and default != 200}


def _board_tab(win) -> dict:
    """The board still opens, signed in, from the start page's own tab, and Usage again after it."""
    def click(href):
        win.run_js("(function(){var a=document.querySelector('#tabs a[href=\"%s\"]');if(a)a.click()})();0" % href)
        return bool(_wait(lambda: win.run_js(f"location.pathname==={json.dumps(href)}&&document.readyState==='complete'&&!!window.pywebview"), 20))
    r = {"board": click("/")}
    r["auth"] = _js(win, "(async()=>{const a=await(await fetch('/api/auth/state',{cache:'no-store'})).json();"
                         "return {authenticated:!!a.authenticated,device:a.device&&a.device.name}})()", 20)
    r["usageAgain"] = click("/usage.html")
    time.sleep(0.8)
    return r


_SIDS = tuple(f"{i}1111111-2222-4333-8444-55555555555{i}" for i in range(1, 6))


def _shell_probe(win, h: int, api) -> dict:
    "Badge, notices and tray icon through the page's bridge and the messages Explorer would send."
    u, sh, fake, o = _u32(), _W["shell"], _CFG["shell"], {}
    if not (sh and sh.ready.wait(5)):
        return {"error": "no shell"}

    def call(js):
        return _js(win, js, 10)

    def explorer(event, x=5, y=7):  # as NOTIFYICON_VERSION_4 sends it: the place in wParam, event and icon id in lParam
        u.PostMessageW(sh.host, winshell.WM_TRAY, (y << 16) | x, (1 << 16) | event)

    def n(op):
        return len(fake.of(op))

    def infos():
        return [e for e in fake.of("modify") if e["flags"] & winshell.NIF_INFO]
    o["added"] = {"add": fake.of("add")[:1], "version": n("version")}
    # the badge
    o["badgeCalls"] = []
    for k in (3, 3, 12, 0, 5):  # one after the other: the shell's thread skips a number that is already out of date
        o["badgeCalls"].append(call(f"pywebview.api.win_badge({k})"))
        _wait(lambda: n("overlay") and fake.of("overlay")[-1]["alt"] == winshell.badge_alt(k), 5)
    o["badges"] = [[e["icon"], e["alt"], e.get("real")] for e in fake.of("overlay")]
    o["tip"] = fake.of("modify")[-1]["tip"]
    k = n("overlay")
    u.PostMessageW(h, winshell.message("TaskbarButtonCreated"), 0, 0)
    o["badgeAgain"] = bool(_wait(lambda: n("overlay") > k and fake.of("overlay")[-1]["icon"], 5))
    # Explorer restarted: its icon is gone and comes back; the message alone (a new scaling) must not lose the icon
    k, fake.icon_there, fake.fail_adds = n("add"), False, 1
    u.PostMessageW(sh.host, sh.created, 0, 0)
    o["iconAgain"] = bool(_wait(lambda: sh.added and n("add") >= k + 2, 6))  # the first try was refused
    k = n("add")
    u.PostMessageW(sh.host, sh.created, 0, 0)
    o["iconKept"] = bool(_wait(lambda: n("add") > k, 5) and _wait(lambda: sh.added, 2))
    # the icon: a left click, the menu
    f0 = _W["forwards"]
    explorer(winshell.NIN_SELECT)
    o["clickForward"] = bool(_wait(lambda: _W["forwards"] == f0 + 1, 5))
    fake.choice = 0
    explorer(0x007B)
    _wait(lambda: n("menu") == 1, 5)
    fake.choice = winshell.M_MINI
    explorer(0x007B)
    o["menuMini"] = bool(_wait(lambda: _MINI["on"] and not _FS["hidden"], 5))
    explorer(0x007B)
    o["menuMiniOff"] = bool(_wait(lambda: not _MINI["on"] and n("menu") == 3 and not _FS["hidden"], 5))
    fake.choice = winshell.M_OPEN
    f0 = _W["forwards"]
    explorer(0x007B)
    o["menuOpen"] = bool(_wait(lambda: _W["forwards"] == f0 + 1, 5))
    fake.choice = 0
    o["menus"] = [e["items"] for e in fake.of("menu")]
    # notices
    o["gap"], sh.notices.gap = sh.notices.gap, 3.0

    def notify(sid, title, text):
        return call(f"pywebview.api.win_notify({json.dumps(sid)},{json.dumps(title)},{json.dumps(text)})")
    fake.in_front = True
    o["inFront"] = [notify(_SIDS[0], "t", "x"), len(infos())]
    fake.in_front = False
    o["first"] = notify(_SIDS[0], "Fix\nthe \u202ebuild\u0007", "line one\r\n  line two " + "x" * 400)
    o["second"] = notify(_SIDS[1], "Second", "asks")
    o["third"] = notify(_SIDS[2], "Third", "asks too")
    o["atOnce"] = len(infos())
    o["merged"] = bool(_wait(lambda: len(infos()) == 2, 8))
    o["notices"] = [[e["title"], e["text"]] for e in infos()]
    # a click on it: the page is on Usage, so the board's address of that session is loaded
    f0 = _W["forwards"]
    explorer(winshell.NIN_BALLOONUSERCLICK)
    at = "location.pathname==='/'&&location.hash==='#s=%s'&&document.readyState==='complete'&&!!window.pywebview&&!!pywebview.api.win_mini"
    o["opened"] = bool(_wait(lambda: win.run_js(at % _SIDS[2]), 20))
    o["openedForward"] = _W["forwards"] == f0 + 1
    # on the board already: the page takes it (public/js/link.js) and the same document goes on
    win.run_js("window.__same=1;0")
    o["openedInPage"] = _open_session(_SIDS[1]) == "page" and win.run_js("location.pathname==='/'&&window.__same===1") is True
    # a page that does not take it: the window loads the address, still in the same document
    win.run_js("window.__deaf=1;window.dispatchEvent=e=>{if(e.type!=='hub-open-session')return EventTarget.prototype.dispatchEvent.call(window,e);if(!window.__deaf){window.__got=e.detail.id;e.preventDefault=()=>{};Object.defineProperty(e,'defaultPrevented',{value:true})}return !!window.__deaf};0")
    o["openedAgain"] = _open_session(_SIDS[3]) == "load" and bool(_wait(lambda: win.run_js((at + "&&window.__same===1") % _SIDS[3]), 20))
    # a page that takes the event: nothing is loaded
    win.run_js("window.__deaf=0;0")
    o["byPage"] = _open_session(_SIDS[4]) == "page" and win.run_js("window.__got") == _SIDS[4] and bool(win.run_js(at % _SIDS[3]))
    o["badId"] = _open_session("x';alert(1)//") == "none"
    o["direct"] = [api.win_badge(True), api.win_badge(-1), api.win_notify("x", "t", "t"), api.win_mini(1)]  # past the filter
    o["openedLog"] = list(_W["opened"])
    win.run_js("location.assign('/usage.html');0")
    _wait(lambda: win.run_js("location.pathname==='/usage.html'&&document.readyState==='complete'&&!!window.pywebview&&!window.__same"), 20)
    time.sleep(0.8)
    return o


def _shell_ok(o: dict) -> dict:
    ok, shown = {"ok": True}, o.get("notices") or [["", ""], ["", ""]]
    menu = [[1, "Open", False], [2, "Mini window", False], [0, "", False], [3, "Close window", False]]
    ticked = [[2, "Mini window", True] if m[0] == 2 else m for m in menu]
    add = ((o.get("added") or {}).get("add") or [{}])[0]
    return {
        "badge": o.get("badgeCalls") == [ok] * 5 and o.get("badgeAgain") is True and o.get("tip") == "Relay: 5 sessions need you"
                 and [b[:2] for b in o.get("badges") or []][-4:] == [[True, "3 sessions need you"], [True, "12 sessions need you"], [False, ""], [True, "5 sessions need you"]],
        "badgeReal": bool(o.get("badges")) and all(b[2] in (True, None) for b in o["badges"]),
        "tray": add.get("icon") is True and add.get("tip") == "Relay" and add.get("size") == 976 and (o.get("added") or {}).get("version") == 1
                and all(o.get(k) is True for k in ("iconAgain", "iconKept", "clickForward")),
        "trayMenu": o.get("menus") == [menu, menu, ticked, menu] and all(o.get(k) is True for k in ("menuMini", "menuMiniOff", "menuOpen")),
        "notice": o.get("gap") == 60.0 and o.get("inFront") == [{"ok": True, "result": "front"}, 0] and o.get("first") == {"ok": True, "result": "shown"}
                  and shown[0][0] == "Fix the build" and shown[0][1].startswith("line one line two xxx") and len(shown[0][1]) == 255,
        "noticeMerged": o.get("second") == o.get("third") == {"ok": True, "result": "later"} and o.get("atOnce") == 1 and o.get("merged") is True
                        and len(shown) == 2 and shown[1] == ["Third", "asks too (and 1 more session)"],
        "noticeOpens": all(o.get(k) is True for k in ("opened", "openedForward", "openedInPage", "openedAgain", "byPage", "badId")),
        "argsCheckedTwice": o.get("direct") == [{"ok": False}] * 4,
    }


def _mini_probe(win, h: int, api) -> dict:
    """The mini window from each state and back, its own place, and the ways out of it."""
    from ctypes import wintypes as W
    u, o = _u32(), {}

    def now():
        s = api.win_state()
        ex, st = u.GetWindowLongPtrW(h, -20) or 0, u.GetWindowLongPtrW(h, -16) or 0
        n = _normal_rect(h)
        mi, b = _monitor_info(u.MonitorFromWindow(h, 2)), _mini_px(h, _MINI_SIZE)[2]
        r = s["rect"]
        inside = r[0] >= mi.rcWork.left - b and r[1] >= mi.rcWork.top and r[2] <= mi.rcWork.right + b and r[3] <= mi.rcWork.bottom + b
        return {"mini": s["mini"], "max": s["max"], "fs": s["fullscreen"], "rect": r, "normal": n, "top": bool(ex & 8),
                "maxBox": bool(st & 0x10000), "iconic": bool(u.IsIconic(h)), "inside": inside, "hidden": s["hidden"]}

    def trip(name, before=None, back=None):
        """In and out again; before: how the window got into the state it starts from."""
        _HIDDEN["step"] = "mini " + name
        d = {"before": now()}
        d["in"] = _switch(api, lambda: api.win_mini(True), frame=False)
        d["small"] = now()
        d["out"] = _switch(api, back or (lambda: api.win_mini(False)), frame=False)
        d["after"] = now()
        o[name] = d
    o["want"] = list(_mini_px(h, _MINI_SIZE)[:2])
    trip("normal")
    o["byPage"] = _switch(api, lambda: _js(win, "pywebview.api.win_mini(true)", 10), frame=False)
    o["twice"] = [api.win_mini(True), _FS["seq"]]
    time.sleep(0.3)
    o["twice"].append(_FS["seq"])
    # it is dragged somewhere else (kept), then half off the screen (put back when the drag ends)
    r = _window_rect(h)
    want = [r[0] - 200, r[1] - 150, r[2] - 200 + 40, r[3] - 150 + 30]
    u.SetWindowPos(h, None, want[0], want[1], want[2] - want[0], want[3] - want[1], 0x0014)
    u.PostMessageW(h, 0x0232, 0, 0)  # WM_EXITSIZEMOVE
    time.sleep(0.4)
    o["dragged"] = {"want": want, "got": _window_rect(h)}
    _switch(api, lambda: api.win_mini(False), frame=False)
    _switch(api, lambda: api.win_mini(True), frame=False)
    o["dragged"]["again"] = _window_rect(h)
    vx, vy = u.GetSystemMetrics(76), u.GetSystemMetrics(77)  # the virtual screen's corner: no monitor beyond it
    u.SetWindowPos(h, None, vx - 150, vy - 60, 0, 0, 0x0015)
    u.PostMessageW(h, 0x0232, 0, 0)
    time.sleep(0.4)
    o["offScreen"] = now()
    u.SetWindowPos(h, None, 0, 0, 50, 50, 0x0016)
    lo = _window_rect(h)
    u.SetWindowPos(h, None, 0, 0, 3000, 3000, 0x0016)
    hi = _window_rect(h)
    o["limits"] = {"small": [lo[2] - lo[0], lo[3] - lo[1]], "large": [hi[2] - hi[0], hi[3] - hi[1]],
                   "want": [list(_mini_px(h, _MINI_MIN)[:2]), list(_mini_px(h, _MINI_MAX)[:2])]}
    _switch(api, lambda: api.win_mini(False), frame=False)
    _MINI["rect"] = None  # the rest starts from the corner again
    u.SetWindowPos(h, None, 0, 0, 200, 200, 0x0016)
    r = _window_rect(h)
    o["limits"]["normal"] = [r[2] - r[0], r[3] - r[1]]
    b = o["normal"]["before"]["rect"]
    u.SetWindowPos(h, None, b[0], b[1], b[2] - b[0], b[3] - b[1], 0x0014)
    _switch(api, api.win_zoom, frame=False)
    trip("maximized")
    # full screen from maximized, and back to it
    _switch(api, api.win_fullscreen, frame=False)
    trip("fullscreen")
    _switch(api, api.win_fullscreen, frame=False)
    o["afterFullscreen"] = now()
    _switch(api, api.win_zoom, frame=False)
    trip("zoomOut", back=api.win_zoom)  # the green light, and a double click on the title bar
    trip("toFullscreen", back=api.win_fullscreen)
    _switch(api, api.win_fullscreen, frame=False)
    o["fromFullscreen"] = now()
    # from the taskbar: minimized, then the tray's Mini window
    _HIDDEN["step"] = "mini minimized"
    before = now()
    api.win_min()
    _wait(lambda: u.IsIconic(h), 3)
    d = o["minimized"] = {"before": before, "in": _switch(api, lambda: api.win_mini(True), frame=False), "small": now()}
    d["out"] = _switch(api, lambda: api.win_mini(False), frame=False)
    d["after"] = now()
    return o


def _mini_ok(o: dict) -> dict:
    keys = ("max", "fs", "rect", "normal", "top", "maxBox", "iconic")

    def trip(name, same=keys, **want):
        d = o.get(name) or {}
        b, s, a = d.get("before") or {}, d.get("small") or {}, d.get("after") or {}
        r = s.get("rect") or [0, 0, 0, 0]
        return bool(s.get("mini") is True and s.get("top") and not s.get("max") and not s.get("fs") and not s.get("maxBox")
                    and not s.get("iconic") and s.get("inside") and not s.get("hidden")
                    and [r[2] - r[0], r[3] - r[1]] == o.get("want")
                    and a.get("mini") is False and not a.get("hidden") and all(a.get(k) == b.get(k) for k in same)
                    and all(a.get(k) == v for k, v in want.items()))
    n, dr, li = (o.get("normal") or {}).get("before") or {}, o.get("dragged") or {}, o.get("limits") or {}
    tw = o.get("twice") or [None, 0, 1]
    ff, af = o.get("fromFullscreen") or {}, o.get("afterFullscreen") or {}
    return {
        "miniAndBack": trip("normal") and trip("minimized"),
        "miniFromMaximized": trip("maximized", max=True),
        "miniFromFullscreen": trip("fullscreen", fs=True) and af.get("max") is True and af.get("normal") == n.get("rect"),
        "miniZoomLeaves": trip("zoomOut"),
        "miniToFullscreen": trip("toFullscreen", same=("mini",), fs=True) and ff.get("rect") == n.get("rect") and not ff.get("top"),
        "miniByPage": ((o.get("byPage") or {}).get("state") or {}).get("mini") is True and tw[0] == {"ok": True} and tw[1] == tw[2],
        "miniOwnPlace": bool(dr) and dr["got"] == dr["want"] == dr["again"],
        "miniStaysOnScreen": (o.get("offScreen") or {}).get("inside") is True,
        "miniLimits": bool(li) and [li["small"], li["large"]] == li["want"] and li["normal"][0] >= 790 and li["normal"][1] >= 490,
    }


def _tray_left() -> dict:
    """After the window has closed: is the icon gone, and its thread?"""
    f = _CFG["shell"]
    return {"icon": f.icon_there, "deletes": len(f.of("delete")), "overlay": (f.of("overlay") or [{"icon": False}])[-1]["icon"],
            "thread": any(t.name == "hub-shell" for t in threading.enumerate())}


def _tray_gone(r) -> bool:
    return (r or {}).get("tray") == {"icon": False, "deletes": 1, "overlay": False, "thread": False}


def _drive_main(win, hs, out: dict, tmp: Path, show: bool) -> None:
    """The main self-test run, inside the app's own startup thread once the hub is shown and signed in."""
    api = Api()
    try:
        out["firstLoad"] = {"localNavs": list(_W["local_navs"]), "mode": _W["mode"], "hub": _W["hub"], "signed": _W["signed"]}
        _wait(lambda: win.run_js("location.pathname==='/usage.html'&&document.readyState==='complete'&&!!window.pywebview"), 20)
        time.sleep(0.8)
        out["signInAgain"] = hs.sign_in(win, env=_CFG["env"], device_name=_CFG["device"])
        page = _js(win, """(async()=>{const r={};r.apiNames=Object.keys(pywebview.api).sort();
 const mu=document.querySelector('main.shell[data-view=usage]');r.usageShown=!!mu&&mu.getBoundingClientRect().height>0;
 r.current=(document.querySelector('#tabs a[aria-current=page]')||{}).textContent||'';
 const res=await fetch('/',{cache:'no-store'});r.csp=res.headers.get('content-security-policy');
 try{eval('1');r.evalInPage='allowed'}catch(e){r.evalInPage='blocked'}
 r.state=await pywebview.api.win_state();r.frame=await pywebview.api.win_frame(1,1,false);r.drag=await pywebview.api.win_drag('move');
 const a=await(await fetch('/api/auth/state',{cache:'no-store'})).json();r.auth={authenticated:!!a.authenticated,device:a.device&&a.device.name};
 r.path=location.pathname;return r})()""", 20) or {}
        out["page"] = page
        out["boardTab"] = _board_tab(win)
        h = _CHROME["hwnd"]
        u = _u32()
        out["bridgeProbe"] = _bridge_probe(win, h)
        out["signInRecheck"] = _signin_recheck(win, hs, tmp)
        out["noProxy"] = _proxy_probe(hs)
        c = {}
        # the user may be holding his mouse button right now: a drag would then really start and swallow what follows
        _wait(lambda: not u.GetAsyncKeyState(1) & 0x8000, 30)
        btn = bool(u.GetAsyncKeyState(1) & 0x8000)
        c["dragNoButton"] = {"buttonDownNow": btn, "move": api.win_drag("move"), "n": api.win_drag("n"),
                             "bogus": api.win_drag("bogus")}
        normal0 = _window_rect(h)
        _HIDDEN["step"] = "maximize"
        c["maximize"] = _switch(api, api.win_zoom, frame=True)
        _HIDDEN["step"] = "restore"
        c["restore"] = _switch(api, api.win_zoom, frame=False)
        c["restoreRect"] = {"before": normal0, "after": _window_rect(h)}
        _HIDDEN["step"] = "fullscreen"
        c["fullscreen"] = _switch(api, api.win_fullscreen, frame=True)
        c["dragInFullscreen"] = api.win_drag("move")
        _HIDDEN["step"] = "fullscreenBack"
        c["fullscreenBack"] = _switch(api, api.win_fullscreen, frame=False)
        c["fullscreenRect"] = {"before": normal0, "after": _window_rect(h)}
        _HIDDEN["step"] = "fullscreenAgain"
        c["fullscreenAgain"] = _switch(api, api.win_fullscreen, frame=False)
        _HIDDEN["step"] = "zoomLeavesFullscreen"
        c["zoomLeavesFullscreen"] = _switch(api, api.win_zoom, frame=False)
        _HIDDEN["step"] = "minimize"
        c["minimize"] = {"call": api.win_min(), "iconic": bool(_wait(lambda: u.IsIconic(h), 3))}
        c["minimize"]["state"] = api.win_state()
        _HIDDEN["step"] = "unminimize"
        if _HIDDEN["on"]:  # SC_RESTORE (a taskbar click) activates; the hidden window must not
            u.ShowWindow(h, 4)  # SW_SHOWNOACTIVATE
        else:
            u.PostMessageW(h, 0x0112, 0xF120, 0)  # SC_RESTORE, as a taskbar click does
        c["minimize"]["restored"] = bool(_wait(lambda: not u.IsIconic(h), 3))
        time.sleep(0.3)
        _HIDDEN["step"] = "timer"
        seq = _size_cloak(h, None)  # a switch the page never answers (no resize, no stage): the timer must uncloak it
        _size_moved(h, seq)
        t0 = time.time()
        _wait(lambda: not _FS["hidden"], 3)
        rv = next((e for e in _FS["log"] if e["ev"] == "reveal" and e["seq"] == seq), None)
        c["timer"] = {"revealedBy": rv and rv["why"], "ms": round((time.time() - t0) * 1000)}
        out["controls"] = c
        _HIDDEN["step"] = "shell"
        out["shell"] = _shell_probe(win, h, api)
        _HIDDEN["step"] = "mini"
        out["mini"] = _mini_probe(win, h, api)
        api.win_badge(7)  # still there when the window closes: it must go with it
        # single instance: a second launch forwards to this window and exits without opening one
        _HIDDEN["step"] = "second"
        f0 = _W["forwards"]
        out["secondLaunch"] = _child("second", tmp, {})
        out["secondLaunch"]["forwardSeen"] = bool(_wait(lambda: _W["forwards"] > f0, 5))
        # navigation lock
        _HIDDEN["step"] = "nav"
        win.run_js("location.href='https://example.com/';0")
        time.sleep(1.5)
        win.run_js("window.open('https://example.com/');0")
        time.sleep(1.0)
        n = {"blocked": list(_W["nav_blocked"]), "newWindowsRefused": _W["new_windows"],
             "stillOn": win.run_js("location.origin+location.pathname")}
        n["ok"] = len(n["blocked"]) >= 1 and n["newWindowsRefused"] >= 1 and n["stillOn"] == hs.HUB_ORIGIN + hs.START_PAGE
        out["nav"] = n
        out["hiddenWindow"] = {"cloaked": _is_cloaked_real(h), "activations": _HIDDEN.get("activations", 0),
                               "fgOurs": int(u.GetForegroundWindow() or 0) == h, "refused": _HIDDEN.get("refused", 0),
                               "activationLog": _HIDDEN.get("activationLog", [])[:8]}
        # window memory: a known normal rect, then maximized, then closed through the bridge
        _HIDDEN["step"] = "memory"
        mon = _monitor_rect(h)
        want = [mon.left + 120, mon.top + 90, mon.left + 120 + 1000, mon.top + 90 + 700]
        u.SetWindowPos(h, None, want[0], want[1], 1000, 700, 0x0004 | 0x0010)
        time.sleep(0.3)
        out["memoryWant"] = {"rect": want, "max": True, "got": _window_rect(h)}
        out["memoryMax"] = _switch(api, api.win_zoom, frame=False)
    except Exception:
        out["driveError"] = traceback.format_exc()[-1200:]
    finally:
        try:
            win.run_js("pywebview.api.win_close();0")
            if not _wait(lambda: _W["closed"], 8):
                win.destroy()
        except Exception:
            out["closeError"] = traceback.format_exc()[-400:]


def _child(mode: str, tmp: Path, extra_env: dict, timeout: float = 90) -> dict:
    """Run this file as a hidden child app (`--selftest-child`) and return its result."""
    d = tmp / "data" / "desktop"
    cfg = {"mode": mode, "dir": str(d), "state": str(d / "window.json"), "log": str(d / "app.log"),
           "profile": str(d / ".webview"), "mutex": _CFG["mutex"], "prop": _CFG["prop"], "app_id": _CFG["app_id"],
           "hidden": _HIDDEN["on"], "result": str(tmp / f"child-{mode}-{time.time_ns()}.json"), "break": []}
    if mode in ("nohub", "lost", "foreign") or mode.startswith("nogate-"):
        cfg.update(mutex=_CFG["mutex"] + "." + mode, prop=_CFG["prop"] + "." + mode, state=str(tmp / f"{mode}-window.json"))
    if mode.startswith("nogate-"):
        cfg["break"] = [mode.split("-", 1)[1]]
    if mode in ("leak", "mini"):
        cfg.update(mutex=_CFG["mutex"] + "." + mode, prop=_CFG["prop"] + "." + mode, state=str(tmp / f"{mode}-window.json"),
                   **{"break": ["bridge"] if mode == "leak" else []})
    path = tmp / f"cfg-{mode}.json"
    path.write_text(json.dumps(cfg), encoding="utf-8")
    env = dict(os.environ, **extra_env)
    t0 = time.time()
    try:
        p = subprocess.run([sys.executable, str(Path(__file__).resolve()), "--selftest-child", str(path)], env=env,
                           capture_output=True, text=True, timeout=timeout, creationflags=0x08000000)
        rc, err = p.returncode, (p.stderr or "")[-600:]
    except subprocess.TimeoutExpired:
        rc, err = "timeout", ""
    # a child that was ended in the middle cannot stop its hub any more; one that ended by itself must have
    main = [q.pid for q in (_hub_side()._OURS.get("proc"), _hub_side()._OURS.get("pre")) if q]
    left = _JOB[0].stop_nodes(keep=main) if _JOB else []
    if left and rc != "timeout":
        _W.setdefault("childLeft", []).append([mode, rc, left])
    res = {}
    try:
        res = json.loads(Path(cfg["result"]).read_text(encoding="utf-8"))
    except Exception:
        res = {"noResult": True}
    res.update(exit=rc, ms=round((time.time() - t0) * 1000))
    if rc != 0 and err:
        res["stderr"] = err
    return res


def _selftest_child(cfg_path: Path) -> int:
    """One hidden child app for the self-test: second launch, restore from window.json, or hub not reachable."""
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    res: dict = {"mode": cfg["mode"]}
    _CFG.update(dir=Path(cfg["dir"]), state=Path(cfg["state"]), log=Path(cfg["log"]), profile=Path(cfg["profile"]),
                mutex=cfg["mutex"], prop=cfg["prop"], app_id=cfg["app_id"], env=os.environ.copy(),
                **{"break": tuple(cfg.get("break") or ())})
    _HIDDEN["on"] = bool(cfg["hidden"])
    _CFG["shell"] = winshell.FakeCalls(real_overlay=_HIDDEN["on"])
    api = Api()

    def finish(win):
        try:
            if cfg["mode"] == "restore" and _W["shell"]:  # by the tray's menu
                _CFG["shell"].choice = winshell.M_CLOSE
                _u32().PostMessageW(_W["shell"].host, winshell.WM_TRAY, 0, 0x1007B)
                res["closedByMenu"] = bool(_wait(lambda: _W["closed"], 8))
                if res["closedByMenu"]:
                    return
            win.run_js("pywebview.api.win_close();0")
            if not _wait(lambda: _W["closed"], 8):
                win.destroy()
        except Exception:
            res["closeError"] = traceback.format_exc()[-300:]
            _post(0x0010, 0)  # WM_CLOSE: the page side never came up (a very busy PC)
            if not _wait(lambda: _W["closed"], 15):  # nor does the window close: failed, and no longer in the way
                res["left"] = _hub_side().stop_hub(env=_CFG["env"])
                Path(cfg["result"]).write_text(json.dumps(res), encoding="utf-8")
                os._exit(1)

    def ready(win, hs):  # hub page loaded, before sign-in: is the device remembered from the last run?
        res["authBeforeSignIn"] = (hs._page(win, hs._STATE_JS) or {}).get("state")

    def lost(win, hs):
        """The hub stops, the page reloads, the hub comes back; then the page process dies, once while the watcher waits
        for an answer from it; then log-out and expiry. On other tabs than the start page, or coming back to the right
        one would prove nothing."""
        env, ours = _CFG["env"], "!!document.getElementById('nohub')&&!!document.getElementById('wclose')&&!!window.pywebview"

        def on(path):
            return "location.origin===%s&&location.pathname==='%s'&&!!document.getElementById('wclose')" % (json.dumps(hs.HUB_ORIGIN), path)
        back = on("/devices.html")
        win.run_js("location.assign('/devices.html');0")
        res["onDevices"] = bool(_wait(lambda: win.run_js(back), 120, 0.2))
        res["stopped"] = hs.stop_hub(env=env)["stopped"]
        win.run_js("location.reload();0")
        res["ownPage"] = bool(_wait(lambda: win.run_js(ours), 120, 0.2))
        res["ownText"] = win.run_js("document.body.innerText") or ""
        time.sleep(2.5)
        res["hubLeftAlone"] = not hs._listening()  # the window never starts a hub that was stopped
        codes = hs._STATS["codes"]
        res["restarted"] = hs.ensure_hub(env=env)
        res["backOnTab"] = bool(_wait(lambda: win.run_js(back), 120, 0.2))
        res["stateAfter"] = (hs._page(win, hs._STATE_JS) or {}).get("state")
        # a tab click: the view is swapped in the same document, no navigation tells the window
        res["preloaded"] = bool(_wait(lambda: (lambda v: v and json.loads(v)["ready"].get("audit") == "ready")(win.run_js(_VIEWS_JS)), 120, 0.25))
        win.run_js("window.__same=1;document.querySelector('#tabs a[href=\"/audit.html\"]').click();0")
        back = on("/audit.html")
        res["tabSwapped"] = bool(_wait(lambda: win.run_js(back + "&&window.__same===1"), 120, 0.2))
        time.sleep(1)

        def kill_pages():  # this child's own WebView2 page processes, from its own environment
            pids = []
            win.native.Invoke(Action(lambda: grab(pids)))
            for p in pids:
                subprocess.run(["taskkill", "/F", "/PID", str(p)], capture_output=True, creationflags=0x08000000)
            return len(pids)

        def grab(pids):
            pids.extend(int(p.ProcessId) for p in win.native.browser.webview.CoreWebView2.Environment.GetProcessInfos()
                        if str(p.Kind) in ("Renderer", "1"))
        from System import Action
        n0 = _W["recovered"]
        res["renderers"] = kill_pages()
        res["crashBack"] = bool(_wait(lambda: _W["recovered"] > n0, 120, 0.2) and _wait(lambda: win.run_js(back), 120, 0.2))
        time.sleep(2)
        n0, t0 = _W["recovered"], hs._STATS["timeouts"]
        win.run_js("setTimeout(()=>{for(;;);},0);0")  # the page answers nothing any more
        time.sleep(0.5)
        _W["wake"].set()  # the watcher asks it where it is ...
        time.sleep(1.5)
        res["hungKilled"] = kill_pages()  # ... and its process dies while that call is pending
        res["hungBack"] = bool(_wait(lambda: _W["recovered"] > n0, 120, 0.2) and _wait(lambda: hs._run(win, back, 3), 120, 0.2))
        res["hungTimeouts"] = hs._STATS["timeouts"] - t0
        res["watcherAlive"] = any(t.name == "hub-watch" for t in threading.enumerate())
        res["codesUsed"] = hs._STATS["codes"] - codes
        win.run_js("(async()=>{const s=await(await fetch('/api/auth/state')).json();await fetch('/api/auth/logout',{method:'POST',"
                   "headers:{'Content-Type':'application/json','X-CSRF-Token':s.csrfToken},body:'{}'});location.assign('/login.html')})();0")
        res["loggedOut"] = bool(_wait(lambda: win.run_js("location.pathname==='/login.html'"), 120, 0.2))
        time.sleep(4)
        res["staysOut"] = win.run_js("location.pathname") == "/login.html" and hs._STATS["codes"] - codes == res["codesUsed"]
        res["stopHub"] = hs.stop_hub(env=env)["stopped"]

    def foreign(win, hs):
        'The hub stops and another program takes its port:'
        env, ours = _CFG["env"], "!!document.getElementById('nohub')&&!!document.getElementById('wclose')&&!!window.pywebview"
        back = "location.origin===%s&&location.pathname==='/devices.html'&&!!document.getElementById('wclose')" % json.dumps(hs.HUB_ORIGIN)
        win.run_js("location.assign('/devices.html');0")
        res["onDevices"] = bool(_wait(lambda: win.run_js(back), 120, 0.2))
        codes = hs._STATS["codes"]
        res["stopped"] = hs.stop_hub(env=env)["stopped"]
        fake = _FakeHub(hs.HUB_PORT)
        try:
            res["pageFetch"] = _js(win, "(async()=>{const r=await fetch('/api/auth/state',{cache:'no-store'});return r.status})()", 10)
            time.sleep(4)  # the open page's own polling meanwhile
            res["byPage"] = list(fake.requests)
            res["alreadyOwn"] = bool(win.run_js(ours))
            win.run_js("location.reload();0")
            res["ownPage"] = bool(_wait(lambda: win.run_js(ours), 120, 0.2))
            res["ownText"] = win.run_js("document.body.innerText") or ""
            tab = json.dumps(hs.HUB_ORIGIN + "/devices.html")
            res["byReload"] = len(fake.requests)
            win.run_js(f"location.href={tab};0")
            time.sleep(2)
            res["byLink"] = len(fake.requests)
            win.run_js(f"window.open({tab});0")
            time.sleep(2)
            res["byOpen"] = len(fake.requests)
            res["openRefused"] = _open_hub(win, hs, only_expired=True) is False  # by the window's own code
            time.sleep(1)
            res["directSignIn"] = hs.sign_in(win, retries=0, env=env)
            res["stillOwn"] = bool(win.run_js(ours))
            win.run_js("document.body.innerHTML='';0")  # our own page gone blank: it comes back by itself
            res["wentBlank"] = not win.run_js(ours)
            res["blankHeals"] = bool(_wait(lambda: win.run_js(ours), 30, 0.2))
            res["requests"], res["foreignCodes"] = list(fake.requests), hs._STATS["codes"] - codes
        finally:
            fake.close()
        _W["signed"] = None  # as after a start-up error page ...
        real, hs._code = hs._code, lambda env: None  # ... when the first sign-in on the way back fails
        try:
            # the sign-in cookie goes first, or there would be nothing to sign in to
            from System import Action
            win.native.Invoke(Action(lambda: win.native.browser.webview.CoreWebView2.CookieManager.DeleteAllCookies()))
            res["restarted"] = hs.ensure_hub(env=env)
            login = "location.pathname==='/login.html'"
            # the browser may still hold a connection to the other program and would load the page over it: the window
            # stays on its own page until that one is gone
            time.sleep(4)
            res["heldWhy"] = hs.verify_hub(env)["why"]
            res["heldBack"] = res["heldWhy"] == "ours" or bool(win.run_js(ours))
            fake.drop()
            res["atLogin"] = bool(_wait(lambda: win.run_js(login), 120, 0.2) and _wait(lambda: _W["signed"] is not None, 120))
            res["signedAfterFail"], res["loginAt"] = _W["signed"], win.run_js("location.href")
        finally:
            hs._code = real
        codes = hs._STATS["codes"]
        res["stopped2"] = hs.stop_hub(env=env)["stopped"]
        win.run_js("location.reload();0")
        res["ownPage2"] = bool(_wait(lambda: win.run_js(ours), 120, 0.2))
        res["restarted2"] = hs.ensure_hub(env=env)
        res["atLogin2"] = bool(_wait(lambda: win.run_js(login), 120, 0.2))
        time.sleep(4)
        res["noCode"] = hs._STATS["codes"] == codes and bool(win.run_js(login))
        res["signsInWhenAsked"] = hs.sign_in(win, env=env, device_name=_CFG["device"], page=_W["page"])
        res["backOnTab"] = bool(_wait(lambda: win.run_js(back), 120, 0.2))
        res["requestsAfter"] = list(fake.requests)
        res["stopHub"] = hs.stop_hub(env=env)["stopped"]

    def done(win, hs):
        try:
            if cfg["mode"] in ("lost", "foreign") and _W["mode"] != "hub":
                raise RuntimeError(f"the hub was never opened, so there is nothing to test: {_GATE}")  # not minutes of waits
            if cfg["mode"] == "lost":
                lost(win, hs)
            if cfg["mode"] == "foreign":
                foreign(win, hs)
            h = _CHROME["hwnd"]
            res.update(chrome=_CHROME["on"], applied=_W["state_applied"], ignored=_W["state_ignored"], mode2=_W["mode"], hub=_W["hub"],
                       signed=_W["signed"], zoomed=bool(_u32().IsZoomed(h)), rect=_window_rect(h),
                       onScreen=_on_screen(_window_rect(h)), cloakedReal=_is_cloaked_real(h))
            WINDOWPLACEMENT, _ = _structs()
            wp = WINDOWPLACEMENT()
            wp.length = ctypes.sizeof(wp)
            _u32().GetWindowPlacement(h, ctypes.byref(wp))
            ox, oy = _ws_offset(h)
            res["normal"] = [wp.rcNormal.left + ox, wp.rcNormal.top + oy, wp.rcNormal.right + ox, wp.rcNormal.bottom + oy]
            if cfg["mode"] == "restore" and res["zoomed"]:
                res["unmaximize"] = _switch(api, api.win_zoom, frame=False)
                res["rectAfterUnmaximize"] = _window_rect(h)
            res.update(gate=dict(_GATE), codes=hs._STATS["codes"], verified=hs._STATS["verify"],
                       protocol=win.run_js("location.protocol"))
            res["externalDrop"] = _W.get("externalDrop")
            if cfg["mode"] == "mini":  # small, and closed while it is; the place is the one from the run before
                res["miniAtStart"] = api.win_state()["mini"]
                _switch(api, lambda: api.win_mini(True), frame=False)
                res["miniRect"] = _window_rect(h)
                if not Path(_CFG["state"]).is_file():
                    _u32().SetWindowPos(h, None, res["miniRect"][0] - 90, res["miniRect"][1] - 60, 0, 0, 0x0015)
                    res["miniRect"] = _window_rect(h)
            if cfg["mode"] == "nohub" or cfg["mode"].startswith("nogate-"):
                res["text"] = win.run_js("document.body?document.body.innerText:''")
                res["hasControls"] = win.run_js("!!document.getElementById('wclose')&&!!window.pywebview")
                res["localNavs"] = list(_W["local_navs"])
            if cfg["mode"].startswith("nogate-"):  # from the error page, try to reach the hub anyway
                b0, n0 = len(_W["nav_blocked"]), _W["new_windows"]
                res["tNav"] = round(time.time(), 2)
                win.run_js(f"location.href={json.dumps(hs.HUB_URL)};0")
                time.sleep(1.5)
                win.run_js(f"window.open({json.dumps(hs.HUB_URL + 'board')});0")
                time.sleep(1.0)
                res["navTry"] = {"blocked": [x for x in _W["nav_blocked"][b0:] if hs.is_hub_url(x)],
                                 "newWindowsRefused": _W["new_windows"] - n0, "protocol": win.run_js("location.protocol"),
                                 "text": (win.run_js("document.body?document.body.innerText:''") or "")[:80]}
        except Exception:
            res["error"] = traceback.format_exc()[-800:]
        finish(win)

    _CFG["hooks"] = {"ready": ready, "done": done}
    try:
        rc = run_app()
        res["forwarded"] = _W.get("forwarded")
        res["opened"] = bool(_W["hwnd"])
        res["rc"] = rc
    except Exception:
        res["error"] = traceback.format_exc()[-800:]
    res["tray"] = _tray_left()
    # whatever happened to the window: a hub this child started ends with it
    res["left"] = _hub_side().stop_hub(env=_CFG["env"])
    Path(cfg["result"]).write_text(json.dumps(res), encoding="utf-8")
    return 0 if "error" not in res else 1


class _FakeHub:
    """Something on the port that pretends to be the hub: answers every request with 200 and a signed-out auth state,
    and records each request line. The window must never send it one (no page load, no bridge, no code)."""

    def __init__(self, port: int):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        seen = self.requests = []
        held = self.held = []

        class H(BaseHTTPRequestHandler):
            def setup(self):
                held.append(self.request)
                super().setup()

            def _answer(self):
                hd = self.headers
                seen.append(f"{self.command} {self.path} t={round(time.time(), 2)} mode={hd.get('Sec-Fetch-Mode')} "
                            f"cookie={'yes' if hd.get('Cookie') else 'no'} purpose={hd.get('Sec-Purpose') or hd.get('Purpose')} ua={(hd.get('User-Agent') or '')[:24]}")
                body = b'{"authenticated":false,"pending":false,"lockedForSec":0,"csrfToken":"x"}'
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            do_GET = do_POST = _answer

            def log_message(self, *a):
                pass

        self.srv = ThreadingHTTPServer(("127.0.0.1", port), H)
        self.srv.daemon_threads = True
        threading.Thread(target=self.srv.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True).start()

    def close(self):
        """Leave the port. Connections the browser opened ahead of time stay, as with a program that lives on."""
        self.srv.shutdown()
        self.srv.server_close()

    def drop(self):
        """End those too, as when the program ends."""
        import socket
        for c in self.held:
            try:
                c.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass


def _write_pid(folder: Path, pid: int, port: int) -> dict:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "hub.pid").write_text(json.dumps({"pid": pid, "port": port}), encoding="utf-8")
    return dict(os.environ, HUB_DATA_DIR=str(folder))


def _verify_cases(hs, tmp: Path, hub_pid) -> dict:
    """verify_hub straight from Python: the real self-test hub passes; a listener the pid file does not own, a pid
    file naming a non-node process and a missing pid file are all refused."""
    r = {"realHub": hs.verify_hub(_CFG["env"]),
         "pidIsPython": hs.verify_hub(_write_pid(tmp / "fv-python", os.getpid(), NOHUB_PORT), NOHUB_PORT),
         "pidIsOtherNode": hs.verify_hub(_write_pid(tmp / "fv-node", hub_pid or 0, NOHUB_PORT), NOHUB_PORT),
         "noPidFile": hs.verify_hub(dict(os.environ, HUB_DATA_DIR=str(tmp / "fv-none")), NOHUB_PORT)}
    # nobody listens any more, but the program that did still holds a connection the browser could use
    import socket
    with socket.create_server(("127.0.0.1", 0)) as srv:
        port = srv.getsockname()[1]
        client = socket.create_connection(("127.0.0.1", port), 5)
        held, _ = srv.accept()
    r["heldConnection"] = hs.verify_hub(_CFG["env"], port)
    client.close()
    held.close()
    r["ok"] = bool(r["heldConnection"]["why"] == "connection held by another process"
                   and r["realHub"]["ok"] and r["pidIsPython"]["why"] == "hub.pid process is not node"
                   and r["pidIsOtherNode"]["why"] == "port owned by another process"
                   and r["noPidFile"]["why"] == "no hub.pid" and not any(r[k]["ok"] for k in r if k != "realHub"))
    return r


def _static_checks(hs, tmp: Path) -> dict:
    node = hs._node()
    d = {"defaultDir": str(_desktop_dir({})), "envDir": str(_desktop_dir({"HUB_DATA_DIR": str(tmp / "data")})),
         "usedDir": str(_CFG["dir"]), "prep": _W.get("dir"),
         "nothingInDesktop": not any((HERE / n).exists() for n in (".webview", "app.log", "window.json")),
         "node": node, "nodeAbsolute": bool(node and os.path.isabs(node) and os.path.isfile(node)
                                            and os.path.normcase(os.path.dirname(node)) != os.path.normcase(os.getcwd())),
         "gate": dict(_GATE), "filterOn": _bridge_filter_on(), "externalDrop": _W.get("externalDrop")}
    d["ok"] = bool(d["defaultDir"] == str(ROOT / "data" / "desktop") and d["envDir"] == str(tmp / "data" / "desktop")
                   and d["usedDir"] == d["envDir"] and (d["prep"] or {}).get("acl") is True and d["nothingInDesktop"]
                   and d["nodeAbsolute"] and all(v is True for v in d["gate"].values()) and d["filterOn"])
    return d


_JOB: list = []  # the self-test's own Windows job (hub_side.Job)


def _stop_all(hs, out: dict) -> None:
    """The end of a self-test, however it went: its own hub, then any node process still in its job."""
    out["stopHub"] = hs.stop_hub(env=_CFG["env"]) if hs else None
    out["leftOver"] = _JOB[0].stop_nodes() if _JOB else []
    out["childLeft"] = _W.get("childLeft", [])


def _leak_check(hs, tmp: Path) -> dict:
    """A window whose safety gate closes never asks for the hub, but it has started one ahead: that one must end too."""
    r = _child("leak", tmp, {"HUB_PORT": str(NOHUB_PORT), "HUB_DATA_DIR": str(tmp / "data-leak")})
    left = r.get("left") or {}
    return {"child": {k: r.get(k) for k in ("exit", "mode2", "hub", "codes", "left", "tray", "error")}, "portFree": not _listening(NOHUB_PORT),
            "ok": bool(r.get("exit") == 0 and r.get("mode2") == "error" and r.get("hub") is None and r.get("codes") == 0
                       and left.get("stopped") and not _listening(NOHUB_PORT))}


def _reopen_check() -> dict:
    """A launch while the last window is ending: the mutex is still held and no window is left; it is let go 1.5 s later."""
    k = ctypes.WinDLL("kernel32")
    k.CreateMutexW.argtypes, k.CreateMutexW.restype = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p], ctypes.c_void_p
    k.CloseHandle.argtypes = [ctypes.c_void_p]
    _release_instance()
    h = k.CreateMutexW(None, 0, _CFG["mutex"])
    threading.Timer(1.5, k.CloseHandle, (h,)).start()
    t0 = time.time()
    r = {"first": _claim_instance(), "secs": round(time.time() - t0, 1)}
    _release_instance()
    return r


def selftest(show: bool) -> int:
    _HIDDEN["on"] = not show
    for port in (SELFTEST_PORT, NOHUB_PORT):
        if _listening(port):
            print(json.dumps({"ok": False, "error": f"port {port} is in use; not touching it"}))
            return 2
    tmp = Path(tempfile.mkdtemp(prefix="control-hub-selftest-"))
    _selftest_paths(tmp, "SelfTest")
    out: dict = {"hidden": not show}
    hs = None
    fake = None
    try:
        hs = _hub_side()
        _JOB[:] = [hs.Job()]
        out["job"] = _JOB[0].ok
        out["hubUrl"] = hs.HUB_URL
        u = {"hub": hs.is_hub_url(hs.HUB_URL + "x"), "otherPort": hs.is_hub_url("http://127.0.0.1:4317/"),
             "localhost": hs.is_hub_url(f"http://localhost:{SELFTEST_PORT}/"),
             "userinfo": hs.is_hub_url(f"http://a@127.0.0.1:{SELFTEST_PORT}/"),
             "https": hs.is_hub_url(f"https://127.0.0.1:{SELFTEST_PORT}/"), "outside": hs.is_hub_url("https://example.com/")}
        u["ok"] = u["hub"] and not any(v for k, v in u.items() if k != "hub")
        out["isHubUrl"] = u
        _CFG["hooks"] = {"done": lambda win, h: _drive_main(win, h, out, tmp, show)}
        t0 = time.time()
        out["mainRc"] = run_app()
        out["mainMs"] = round((time.time() - t0) * 1000)
        out["tray"] = _tray_left()
        out["static"] = _static_checks(hs, tmp)
        out["hubAfterClose"] = _listening(SELFTEST_PORT)  # closing the window never stops the hub
        try:
            out["saved"] = json.loads(Path(_CFG["state"]).read_text(encoding="utf-8"))
        except Exception:
            out["saved"] = None
        out["restore"] = _child("restore", tmp, {})
        Path(_CFG["state"]).write_text(json.dumps({"rect": [-40000, -40000, -39000, -39300], "max": False}),
                                       encoding="utf-8")
        out["restoreOffScreen"] = _child("restore", tmp, {})
        out["miniClosed"] = _child("mini", tmp, {})
        try:
            out["miniSaved"] = json.loads((tmp / "mini-window.json").read_text(encoding="utf-8"))
        except Exception:
            out["miniSaved"] = None
        out["miniReopened"] = _child("mini", tmp, {})
        hub_pid = getattr(hs._OURS.get("proc"), "pid", None)
        fake = _FakeHub(NOHUB_PORT)
        # The fail-closed children point at the fake "hub", which records any request the window sends it.
        out["noGateBridge"] = _child("nogate-bridge", tmp, {"HUB_PORT": str(NOHUB_PORT)})
        out["noGateNav"] = _child("nogate-nav", tmp, {"HUB_PORT": str(NOHUB_PORT)})
        out["noGateNav2"] = _child("nogate-nav2", tmp, {"HUB_PORT": str(NOHUB_PORT)})
        out["fakeHubRequestsNoGate"] = list(fake.requests)
        out["verifyHub"] = _verify_cases(hs, tmp, hub_pid)
        _write_pid(tmp / "data-nohub", hub_pid or 0, NOHUB_PORT)  # a live node process that does not own the port
        out["noHub"] = _child("nohub", tmp, {"HUB_PORT": str(NOHUB_PORT), "HUB_DATA_DIR": str(tmp / "data-nohub")})
        out["fakeHubRequests"] = list(fake.requests)
        fake.close()
        fake = None
        out["leak"] = _leak_check(hs, tmp)
        out["lost"] = _child("lost", tmp, {"HUB_PORT": str(NOHUB_PORT), "HUB_DATA_DIR": str(tmp / "data-lost")}, 900)
        out["foreign"] = _child("foreign", tmp, {"HUB_PORT": str(NOHUB_PORT), "HUB_DATA_DIR": str(tmp / "data-foreign")}, 900)
        out["reopen"] = _reopen_check()
        out["bigRect"] = _fit_monitor([0, 0, 15000, 9000])
    except Exception:
        out["error"] = traceback.format_exc()[-1200:]
    finally:
        if fake:
            fake.close()
        _stop_all(hs, out)
        out["portFreeAfter"] = not _listening(SELFTEST_PORT) and not _listening(NOHUB_PORT)
        try:
            out["appLog"] = Path(_CFG["log"]).read_text(encoding="utf-8")[-600:]
        except OSError:
            pass
        for _ in range(60):
            shutil.rmtree(tmp, ignore_errors=True)
            if not tmp.exists():
                break
            time.sleep(0.25)
        out["tempDeleted"] = not tmp.exists()
    out["checks"] = ck = _verdict(out, show)
    out["ok"] = all(ck.values())
    print(json.dumps(out, indent=1))
    return 0 if out["ok"] else 1


_MOTION_ROUNDS = (("maximize", "zoom"), ("restore", "zoom"), ("fullscreenIn", "fs"), ("fullscreenOut", "fs"))
_MOTION_MINI = ("miniIn", "miniOut", "maximize", "miniIn", "miniOut", "restore")
_MOTION_PAGE_WAIT = 60.0  # seconds for window.__hubMotion.test()


def _motion_probe(h: int):
    """Sample every ~1 ms: [t ms since the epoch, the app's logical cloak, the stage shows the app's picture, client w, h].
    Returns stop() -> rows."""
    stop, rows = threading.Event(), []
    winmm = ctypes.WinDLL("winmm")

    def run():
        st = _STAGE.get("s")
        winmm.timeBeginPeriod(1)
        try:
            nxt = time.perf_counter()
            while not stop.is_set():
                rows.append([time.time() * 1000, int(bool(_HIDDEN["cloak"])), int(bool(st and st.showing())), *_client_size(h)])
                nxt += 0.001
                while time.perf_counter() < nxt and not stop.is_set():
                    time.sleep(0)
        finally:
            winmm.timeEndPeriod(1)
    t = threading.Thread(target=run, name="hub-motion-probe", daemon=True)
    t.start()

    def end():
        stop.set()
        t.join(2)
        return rows
    return end


def _motion_hole(rows) -> dict:
    "From the probe's rows:"
    hole = cloaked = 0.0
    longest = cur = 0.0
    first = last = None
    for a, b in zip(rows, rows[1:]):
        dt = b[0] - a[0]
        if a[1]:
            cloaked += dt
            first = a[0] if first is None else first
            last = b[0]
            if not a[2]:
                hole += dt
                cur += dt
                longest = max(longest, cur)
                continue
        cur = 0.0
    gaps = [b[0] - a[0] for a, b in zip(rows, rows[1:])]
    return {"holeMs": round(hole, 1), "longestHoleMs": round(longest, 1), "cloakedMs": round(cloaked, 1),
            "samples": len(rows), "maxSampleGapMs": round(max(gaps), 1) if gaps else None,
            "stageAtEnd": bool(rows and rows[-1][2]), "cloakedAtEnd": bool(rows and rows[-1][1])}


def _motion_stage_runs(seqs: set) -> list:
    st = _STAGE.get("s")
    if not st:
        return []
    return [r for r in list(st.log) if set(r.get("seqs") or [r.get("seq")]) & seqs]


def _motion_run_summary(r: dict) -> dict:
    """The numbers of one stage run (winmotion's log entry): where it handed over, with which picture, its pace."""
    fr = r.get("frames") or []
    walls = [f[0] for f in fr]
    gaps = [b - a for a, b in zip(walls, walls[1:])]
    ev = {e[0]: e[1] for e in r.get("ev") or []}
    out = {"seqs": r.get("seqs"), "why": r.get("why"), "end": r.get("end"), "r0": r.get("r0"), "r1": r.get("r1"),
           "handRect": r.get("handRect"), "handWith": r.get("handWith"), "handT": r.get("handT"),
           "handPixels": r.get("handPixels"), "snapMs": r.get("snapMs"), "frames": len(fr),
           "maxFrameGapMs": round(max(gaps), 1) if gaps else None,
           "meanFrameGapMs": round(sum(gaps) / len(gaps), 2) if gaps else None,
           "stageToGoneMs": round(ev["gone"] - ev["stage"], 1) if "gone" in ev and "stage" in ev else None,
           "newPicture": next((e[2] for e in r.get("ev") or [] if e[0] == "newPicture" and len(e) > 2), None),
           "late": any(e[0] == "handOver" and len(e) > 2 and e[2].get("late") for e in r.get("ev") or [])}
    return out


def _motion_round(api, name: str, fn) -> dict:
    """One switch through the bridge, measured: cloak-to-reveal, the hole, the stage's run, the state after."""
    h = _CHROME["hwnd"]
    u = _u32()
    st = _STAGE.get("s")
    staged_on = bool(st and st.ok and not _STAGE["off"])
    end = _motion_probe(h)
    time.sleep(0.05)
    seq0 = _FS["seq"]
    t0 = time.time() * 1000
    call = fn()

    def settled():
        return (_FS["seq"] > seq0 and _FS["moved"] == _FS["seq"] and not _FS["hidden"]
                and not (st and (st.run is not None or st.hand is not None or st.shown)))
    ok = bool(_wait(settled, 6, 0.01))
    time.sleep(0.12)
    rows = end()
    log = [e for e in list(_FS["log"]) if e.get("seq", 0) > seq0]
    cl = next((e for e in log if e["ev"] == "cloak"), None)
    rv = next((e for e in reversed(log) if e["ev"] == "reveal"), None)
    seqs = {e["seq"] for e in log if e["ev"] == "cloak"}
    out = {"name": name, "call": call, "settled": ok, "stagePath": cl and cl.get("path"), "staged": bool(cl and cl.get("stage")),
           "stageOn": staged_on, "revealedBy": rv and rv["why"], "callToRevealMs": rv and round(rv["t"] - t0, 1),
           "cloakToRevealMs": (rv and cl) and round(rv["t"] - cl["t"], 1), "revealClient": rv and rv.get("client"),
           **_motion_hole(rows)}
    runs = [_motion_run_summary(r) for r in _motion_stage_runs(seqs)]
    out["runs"] = runs
    if runs:
        last = runs[-1]
        hr, rc = last.get("handRect"), out.get("revealClient")
        out["handOffPx"] = max(abs(a - b) for a, b in zip(hr, rc)) if hr and rc and len(hr) == len(rc) == 4 else None
    out["after"] = {"hidden": bool(_FS["hidden"]), "cloakLogical": bool(_HIDDEN["cloak"]), "cloakedReal": _is_cloaked_real(h),
                    "stageActive": bool(st and (st.run is not None or st.hand is not None)), "stageShown": bool(st and st.shown),
                    "max": bool(u.IsZoomed(h)), "fullscreen": bool(_FS["on"]), "iconic": bool(u.IsIconic(h)), "mini": bool(_MINI["on"]),
                    "client": list(winmotion.client_rect(h) or []), **_rects(h)}
    return out


def _motion_round_ok(r: dict, staged: bool) -> dict:
    """The gates of one round. staged: the stage must have carried it (no hole, hand-over on the new rect, all gone)."""
    a = r.get("after") or {}
    g = {"settled": bool(r.get("settled")), "uncloaked": not a.get("hidden") and not a.get("cloakLogical"),
         "hiddenWindowStillCloaked": a.get("cloakedReal") is True}
    if staged:
        run = (r.get("runs") or [{}])[-1]
        g.update(staged=bool(r.get("staged")) and r.get("stagePath") == "stage",
                 noHole=r.get("holeMs") == 0.0 and r.get("longestHoleMs") == 0.0,
                 revealedByStage=r.get("revealedBy") == "stage",
                 handOnNewRect=r.get("handOffPx") is not None and r["handOffPx"] <= 1,
                 newPicture=run.get("handWith") == "new" and not run.get("late"),
                 pictureNotBlank=bool((run.get("handPixels") or {}).get("ok")),
                 handed=run.get("end") == "handed",
                 nothingLeft=not a.get("stageActive") and not a.get("stageShown") and not r.get("stageAtEnd"),
                 timing=bool(r.get("cloakToRevealMs") is not None
                             and r["cloakToRevealMs"] <= winmotion.DUR_MS + 600),
                 pace=bool(run.get("frames", 0) >= 8 and (run.get("maxFrameGapMs") or 999) <= 100))
    return g


def _motion_curve(win, rounds: list) -> dict:
    """The stage's path against the page's own curve: the browser's cubic-bezier (a paused Web Animation on the EASE the
    page exports) at each frame's time, applied to the run's old and new rects; the worst difference in px. Also checks
    that winmotion read the same tokens the page uses."""
    st = _STAGE.get("s")
    runs = [r for r in list(st.log) if len(r.get("seqs") or []) == 1 and r.get("r1") and r.get("frames")] if st else []
    ts = sorted({round(f[1], 2) for r in runs for f in r["frames"]})
    page = _js(win, """(async()=>{const m=await import('/js/util.js');const css=getComputedStyle(document.documentElement).getPropertyValue('--oa-t-warp').trim();
 const ms=parseFloat(css)||(m.T&&m.T.warp),el=document.createElement('i');el.style.cssText='position:fixed;left:0;top:0;width:1px;height:1px;visibility:hidden;pointer-events:none';
 document.body.appendChild(el);const an=el.animate([{transform:'translateX(0px)'},{transform:'translateX(10000px)'}],{duration:ms,easing:m.EASE,fill:'both'});an.pause();
 const at=t=>{an.currentTime=Math.max(0,Math.min(ms,t));return new DOMMatrix(getComputedStyle(el).transform).m41/10000};
 const v=TS.map(at);an.cancel();el.remove();return {ease:m.EASE,warp:m.T&&m.T.warp,css:css,ms:ms,v:v}})()""".replace("TS", json.dumps(ts)), 20) or {}
    pe = dict(zip(ts, page.get("v") or []))
    worst, n = 0.0, 0
    for r in runs:
        r0, r1 = r["r0"], r["r1"]
        for f in r["frames"]:
            e = pe.get(round(f[1], 2))
            if e is None:
                continue
            want = [a + (b - a) * e for a, b in zip(r0, r1)]
            worst = max(worst, max(abs(x - y) for x, y in zip(f[2:6], want)))
            n += 1
    tok = winmotion._TOK
    ease_txt = "cubic-bezier(" + ",".join(f"{x:g}".lstrip("0") if 0 < x < 1 else f"{x:g}" for x in tok["ease"]) + ")"
    out = {"runs": len(runs), "frames": n, "worstPx": round(worst, 2), "page": {k: page.get(k) for k in ("ease", "warp", "css")},
           "winmotion": {"ease": tok["ease"], "ms": tok["ms"]}, "easeAsCss": ease_txt}
    out["tokensMatch"] = bool(page.get("ease") and page["ease"].replace(" ", "") == ease_txt
                              and float(page.get("warp") or 0) == tok["ms"] and page.get("css") == f"{tok['ms']:g}ms")
    out["ok"] = bool(n >= 20 and worst <= 1.0 and out["tokensMatch"])
    return out


def _motion_page(win, require: bool) -> dict:
    """The page's own motion test (public/js/util.js: window.__hubMotion.test()); 'not available' until it exists."""
    win.run_js("window.__selftest=true;0")
    seen = win.run_js("window.__selftest===true")
    have = win.run_js("typeof window.__hubMotion!=='undefined'&&!!window.__hubMotion&&typeof window.__hubMotion.test==='function'")
    out = {"selftestFlagSeen": seen is True, "available": have is True}
    if have is not True:
        out.update(status="not available", ok=not require)
        return out
    win.run_js("window.__hubMotionResult=undefined;0")
    t0 = time.time()
    res = _js(win, "window.__hubMotion.test()", _MOTION_PAGE_WAIT)
    if res is None:  # the promise did not come back through evaluate_js: the page may store it instead
        left = max(1.0, _MOTION_PAGE_WAIT - (time.time() - t0))
        got = _wait(lambda: win.run_js("window.__hubMotionResult==null?null:JSON.stringify(window.__hubMotionResult)"), left, 0.25)
        res = json.loads(got) if isinstance(got, str) else None
    out["ms"] = round((time.time() - t0) * 1000)
    if not isinstance(res, dict):
        out.update(status="no result (timeout)", ok=False, result=res)
        return out
    out["result"] = res
    out["status"] = "ran"
    out["ok"] = res.get("ok") is True and not res.get("jsError")
    return out


_VIEWS_JS = "window.__hubMotion&&window.__hubMotion.views?JSON.stringify(window.__hubMotion.views()):null"
# Usage opened by its own address, then each tab by a click and back to Usage: what a step must show
_VIEW_STEPS = ((None, "usage"), ("/", "board"), ("/usage.html", "usage"), ("/devices.html", "devices"),
               ("/usage.html", "usage"), ("/audit.html", "audit"), ("/usage.html", "usage"), ("/usage.html", "usage"))


def _views_direct(win, hs) -> dict:
    'Details left out.'
    def views():
        got = win.run_js(_VIEWS_JS)
        return json.loads(got) if isinstance(got, str) else None

    out: dict = {"steps": []}
    win.run_js(f"location.href={json.dumps(hs.HUB_URL + 'usage.html')};0")
    out["loaded"] = bool(_wait(lambda: win.run_js("location.pathname==='/usage.html'&&document.readyState==='complete'"), 20))
    # every other tab loaded ahead (util.js preloadViews), so the clicks below are view swaps, not page loads
    out["preloaded"] = bool(_wait(lambda: (lambda v: v and all(x == "ready" for x in v["ready"].values()))(views()), 30, 0.25))
    for href, want in _VIEW_STEPS:
        if href:
            win.run_js("(function(h){var a=[].slice.call(document.querySelectorAll('#tabs a')).find(function(x){return x.getAttribute('href')===h});"
                       f"if(a)a.click()}})({json.dumps(href)});0")
        _wait(lambda: (views() or {}).get("view") == want, 5, 0.1)
        time.sleep(1.0)  # past the screen change (T.warp) and the view's re-read
        v = views() or {}
        out["steps"].append({"click": href, "want": want, "view": v.get("view"), "path": v.get("path"),
                             "mains": v.get("mains"), "stray": v.get("stray"),
                             "ok": v.get("view") == want and v.get("mains") == [want] and not v.get("stray")})
    out["ok"] = bool(out["loaded"] and out["preloaded"] and len(out["steps"]) == len(_VIEW_STEPS)
                     and all(x["ok"] for x in out["steps"]))
    return out


_FIT_SLOTS = 3
_FIT_SIZES = (("default", 1280, 860), ("1280x720", 1280, 720), ("1920x1080", 1920, 1080), ("maximized", None, None))
_FIT_JS = """(function(){var sc=document.getElementById('scroller')||document.scrollingElement;
var m=document.querySelector('main.shell[data-view=usage]')||document.querySelector('main.shell');
var cs=[].slice.call(m.querySelectorAll('.ucard'));
function r(n){var b=n.getBoundingClientRect();return [Math.round(b.left),Math.round(b.top),Math.round(b.right),Math.round(b.bottom)]}
function shown(n){return n.offsetParent!==null&&getComputedStyle(n).display!=='none'}
function need(c){var b=c.getBoundingClientRect(),cs2=getComputedStyle(c),lo=b.top;[].forEach.call(c.children,function(k){if(shown(k))lo=Math.max(lo,k.getBoundingClientRect().bottom)});return lo-b.top+parseFloat(cs2.paddingBottom)}
function lines(n){var lh=parseFloat(getComputedStyle(n).lineHeight)||16;return Math.round(n.getBoundingClientRect().height/lh)}
var sm=[].concat.apply([],cs.map(function(c){return [].slice.call(c.querySelectorAll('.uname,.ml,.mv b,.mv span,.mest,.mest2,.uline,.usage-meta>*'))})).filter(shown);
return JSON.stringify({vw:document.documentElement.clientWidth,vh:document.documentElement.clientHeight,view:document.documentElement.dataset.view,
 names:cs.map(function(c){var h=c.querySelector('.uname');return h?h.textContent:''}),limits:cs.map(function(c){return c.querySelectorAll('.meter-row').length}),
 rects:cs.map(r),scroller:r(sc===document.scrollingElement?document.documentElement:sc),scrollH:sc.scrollHeight,clientH:sc.clientHeight,
 cardScrolls:cs.map(function(c){return c.scrollHeight>c.clientHeight+1}),
 ratio:cs.map(function(c){return +(c.getBoundingClientRect().height/need(c)).toFixed(3)}),
 cut:sm.filter(function(n){return n.scrollWidth>n.clientWidth+1}).map(function(n){return (n.className||n.tagName)+':'+n.textContent+':'+n.scrollWidth+'/'+n.clientWidth}),
 detGap:cs.map(function(c){var d=c.querySelector('.udet'),mt=c.querySelector('.usage-meta');return d&&shown(d)&&mt?Math.round(d.getBoundingClientRect().top-mt.getBoundingClientRect().bottom):null}),
 wraps3:sm.filter(function(n){return lines(n)>=3}).map(function(n){return (n.className||n.tagName)+':'+n.textContent}),
 rows:cs.map(function(c){return Math.round(c.getBoundingClientRect().top)}).filter(function(v,i,a){return a.indexOf(v)===i}).length,
 pct:cs.map(function(c){var p=c.querySelector('.meters:not(.more) .mv b');return p?parseFloat(getComputedStyle(p).fontSize):0})})})()"""


def _fit_seed(data_dir: Path) -> None:
    """Figures for the fit and same-box checks: five accounts, mixed sources and states, every estimate outcome once.
    main: a saved reading with four limits, one more than the slots (projected twice, not rising). account2: the Claude
    app's own newer record without the third limit, which a reading saved an hour ago had (full, resets first; the
    older one: too few readings), plan known. account3: a saved reading with two limits and only an outdated history
    point of the third (reset since, probably full), no plan. account4: nothing at all. account5: one limit, from the
    app's record of two days ago (too old), with its recording paused."""
    now = time.time()
    ms = lambda t: int(t * 1000)
    iso = lambda t: time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))
    read, H, D = now - 3000, 3600, 86400  # "50m ago": about as wide as an age gets
    five, week, fable, opus = "5-hour", "Weekly · all models", "Weekly · Fable", "Weekly · Opus"
    # label, percent, reset (seconds from now, or None), earlier point (seconds before the reading, percent) or None
    seed = {
        "main": ("Ultra", read, [(five, 62, 3 * H, (H, 40)), (week, 49.5, 5 * D, (23 * H, 30)),
                                 (fable, 37.5, 3 * D, (20 * H, 37.5)), (opus, 84, 3 * D, None)]),
        "account2": ("Max", now - H - 60, [(five, 90, 2 * H, None), (week, 9.8, D, (20 * H, 9.5)), (fable, 44, None, None)]),
        "account3": (None, read, [(five, 81, -300, None), (week, 99, 4 * D, (H, 20))]),
    }
    acc, hist = {}, {}
    for k, (plan, at, rows) in seed.items():
        acc[k] = {"plan": plan, "readAt": iso(at), "windows": [
            {"label": lb, "percentUsed": pc, "resetsAt": iso(now + rs) if rs is not None else None} for lb, pc, rs, _ in rows]}
        hist[k] = {lb.lower(): [{"t": ms(at - e[0]), "p": e[1], "r": None}] for lb, _, _, e in rows if e}
    hist["account3"][fable.lower()] = [{"t": ms(now - 7.5 * D), "p": 91, "r": None}]  # its week is over: no figure
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / "usage.json").write_text(json.dumps({"version": 1, "accounts": acc}), encoding="utf-8")
    (data_dir / "usage-history.json").write_text(json.dumps({"version": 1, "accounts": hist}), encoding="utf-8")
    root = data_dir.parent / "apps"

    def app(n, at, u, log=None):
        d = root / f"Claude-Account{n}"
        (d / "logs").mkdir(parents=True, exist_ok=True)
        (d / "plan-usage-history.json").write_text(json.dumps({"version": 2, "samples": [{"t": ms(at), "u": u}]}), encoding="utf-8")
        if log:
            (d / "logs" / "main.log").write_text(time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(log[0]))
                                                 + f" [info] [plan-usage] {log[1]}\n", encoding="utf-8")
    app(2, now - 360, {"fh": 100, "sd": 10}, (now - 2 * H, "background poll resumed"))
    app(5, now - 2 * D, {"sd": 71}, (now - D, "background poll paused"))
    for env in (os.environ, _CFG.get("env") or {}):
        env["HUB_USAGE_ROOT"] = str(root)


_FIT_STATES = {"projected", "likely_full", "resets_first", "not_rising", "full", "reset_since", "too_old", "not_enough"}
# each tile: its box, and every row in it measured from the tile's own top left corner
_SAME_JS = """(function(){var m=document.querySelector('main.shell[data-view=usage]')||document.querySelector('main.shell');
var sc=document.getElementById('scroller')||document.scrollingElement,sr=sc.getBoundingClientRect();
var cs=[].slice.call(m.querySelectorAll('.ucard'));function f(v){return Math.round(v*10)/10}
function seen(n){var r=n.getBoundingClientRect();return n.offsetParent!==null&&r.width>0&&getComputedStyle(n).visibility!=='hidden'}
function low(n){var o=1;[n].concat([].slice.call(n.querySelectorAll('*'))).forEach(function(k){if(!k.closest('.btn'))o=Math.min(o,parseFloat(getComputedStyle(k).opacity))});return o}
// lines a node's own text takes, from the boxes the text is painted in
function lines(n){var g=document.createRange();g.selectNodeContents(n);var ys=[];[].forEach.call(g.getClientRects(),function(r){if(r.width>0&&!ys.some(function(y){return Math.abs(y-r.bottom)<6}))ys.push(r.bottom)});return ys.length}
return JSON.stringify({page:[sc.scrollHeight,sc.clientHeight],tiles:cs.map(function(c){var t=c.getBoundingClientRect();
 function b(n){var r=n.getBoundingClientRect();return [f(r.top-t.top),f(r.height)]}
 var rows=[].slice.call(c.querySelectorAll('.meter-row')).filter(seen),mt=c.querySelector('.usage-meta'),kids=[].slice.call(mt.children).filter(seen);
 var text=[].slice.call(c.querySelectorAll('.uname,.ml,.mv b,.mv span,.mold,.mest,.mest2,.uline')).concat(kids).filter(seen);
 var over=[];[mt].concat(rows).forEach(function(w){var k=[].slice.call(w.querySelectorAll('.ml,.mv b,.mv span,.mold')).concat(w===mt?kids:[]).filter(seen).map(function(n){return [n,n.getBoundingClientRect()]});
   k.forEach(function(x,i){if(x[1].right>t.right-8||x[1].left<t.left+8)over.push('out: '+x[0].textContent);k.slice(i+1).forEach(function(y){
     if(x[1].left<y[1].right-.5&&y[1].left<x[1].right-.5&&x[1].top<y[1].bottom-2&&y[1].top<x[1].bottom-2&&!x[0].contains(y[0])&&!y[0].contains(x[0]))over.push(x[0].textContent+' over '+y[0].textContent)})})});
 return {box:[f(t.left),f(t.top),f(t.width),f(t.height)],inside:t.left>=0&&t.right<=document.documentElement.clientWidth&&t.top>=sr.top-1&&t.bottom<=Math.min(innerHeight,sr.bottom)+.5,
  rows:{head:[b(c.querySelector('.uh'))],limits:rows.map(b),label:rows.map(function(r){return b(r.querySelector('.ml'))}),percent:rows.map(function(r){return b(r.querySelector('.mv b'))}),
   meter:rows.map(function(r){return b(r.querySelector('.meter'))}),reset:rows.map(function(r){return b(r.querySelector('.mv span'))}),
   est1:rows.map(function(r){return b(r.querySelector('.mest'))}),est2:rows.map(function(r){return b(r.querySelector('.mest2'))}),
   meta:[b(mt)],status:[].map.call(c.querySelectorAll('.uline'),b)},
  names:rows.map(function(r){return r.querySelector('.ml').textContent}),wide:rows.map(function(r){return f(r.getBoundingClientRect().width/t.width)}),
  metaText:kids.map(function(n){return n.textContent}),metaLeft:kids.map(function(n){return f(n.getBoundingClientRect().left-t.left)}),
  metaTops:kids.map(function(n){var r=n.getBoundingClientRect();return f((r.top+r.bottom)/2-t.top)}),
  align:[].map.call(c.querySelectorAll('.ml,.mest,.mest2,.uline'),function(n){return getComputedStyle(n).textAlign}).filter(function(v,i,a){return a.indexOf(v)===i}),
  opacity:low(c),btn:c.querySelector('.uh .btn').textContent,plan:(function(p){return p&&seen(p)?p.textContent:''})(c.querySelector('.usage-meta .badge.accent')),
  text:text.map(function(n){return n.textContent}),pct:rows.map(function(r){return r.querySelector('.mv b').textContent}),
  wraps:text.filter(function(n){return lines(n)>1}).map(function(n){return n.textContent}),over:over,
  cut:text.filter(function(n){return n.scrollWidth>n.clientWidth&&n.clientWidth>0}).map(function(n){return n.textContent+' '+n.scrollWidth+'/'+n.clientWidth})}})})})()"""


def _same_why(got: dict) -> list:
    """What makes the five tiles differ, in words; an empty list when they are laid out the same. 1 px is the limit."""
    ms = (got or {}).get("tiles") or []
    if len(ms) != 5:
        return [f"{len(ms)} tiles, not 5"]
    why = []
    for i, k in ((2, "width"), (3, "height"), (1, "top")):
        v = [m["box"][i] for m in ms]
        if max(v) - min(v) > 1:
            why.append(f"tile {k}s differ: {v}")
    for k in ms[0]["rows"]:
        sizes = [len(m["rows"][k]) for m in ms]
        if len(set(sizes)) != 1:
            why.append(f"{k}: tiles have {sizes} of these rows")
            continue
        for n in range(sizes[0]):
            for j, what in ((0, "top"), (1, "height")):
                v = [m["rows"][k][n][j] for m in ms]
                if max(v) - min(v) > 1:
                    why.append(f"{k} {n + 1} {what}s differ: {v}")
    names = [m["names"] for m in ms]
    if any(n != names[0] for n in names) or len(names[0]) != _FIT_SLOTS:
        why.append(f"the limits are not the same {_FIT_SLOTS} slots in the same order: {names}")
    if any(w < 0.8 for m in ms for w in m["wide"]):
        why.append(f"a limit is not a full-width row: {[m['wide'] for m in ms]}")
    if any(len(m["metaText"]) != 4 or m["metaText"][1] != m["plan"] for m in ms):  # the plan's place is there without one
        why.append(f"the meta line is not source, plan, age, Details: {[m['metaText'] for m in ms]}")
    else:
        for n in range(4):  # the same columns on every tile
            v = [m["metaLeft"][n] for m in ms]
            if max(v) - min(v) > 1:
                why.append(f"meta column {n + 1} starts differ: {v}")
    if any(max(m["metaTops"]) - min(m["metaTops"]) > 1.5 for m in ms):
        why.append(f"the meta line breaks: {[m['metaTops'] for m in ms]}")
    for k, what in (("cut", "cut"), ("wraps", "wraps"), ("over", "overlaps")):
        bad = [x for m in ms for x in m[k]]
        if bad:
            why.append(f"text {what}: {bad}")
    if any(m["opacity"] != 1 for m in ms):
        why.append(f"dimmed: {[m['opacity'] for m in ms]}")
    if any(not set(m["align"]) <= {"left", "start"} for m in ms):
        why.append(f"text not left-aligned: {[m['align'] for m in ms]}")
    if not all(m["inside"] for m in ms) or got["page"][0] > got["page"][1]:
        why.append(f"not all inside the window without scrolling: page {got['page']}, boxes {[m['box'] for m in ms]}")
    return why


def _usage_same(win) -> dict:
    'Details left out.'
    def measure():
        got = win.run_js(_SAME_JS)
        return json.loads(got) if isinstance(got, str) else {}

    states = win.run_js("(function(){var x=new XMLHttpRequest();x.open('GET','/api/usage',false);x.send();var s={};JSON.parse(x.responseText).accounts.forEach(function(a){Object.keys(a.estimates||{}).forEach(function(k){s[a.estimates[k].state]=1})});return JSON.stringify(Object.keys(s))})()")
    out: dict = {"states": sorted(json.loads(states)) if isinstance(states, str) else []}
    # the note of a Refresh at the window size before may still show (it stays 8 s): start from tiles at rest
    _wait(lambda: not any("Nothing newer" in x for m in measure().get("tiles") or [] for x in m["text"]), 60, 0.5)
    out["rest"] = measure()
    win.run_js("(function(){var c=document.querySelectorAll('main.shell[data-view=usage] .ucard')[4];c.querySelector('.uh .btn').click()})();0")
    time.sleep(0.25)
    out["busy"] = measure()
    time.sleep(1.6)
    out["after"] = measure()
    out["why"] = {k: _same_why(out[k]) for k in ("rest", "busy", "after")}
    out["pass"] = {k: not v for k, v in out["why"].items()}
    t = {k: out[k].get("tiles") or [] for k in ("rest", "busy", "after")}
    five = all(len(v) == 5 for v in t.values())
    out["pass"].update(
        states=set(out["states"]) == _FIT_STATES,
        wasBusy=five and t["busy"][4]["btn"].startswith("Reading") and not t["after"][4]["btn"].startswith("Reading"),
        said=five and any("Nothing newer" in x for x in t["after"][4]["text"]),
        nothingMoved=five and len({json.dumps([[m["box"], m["rows"]] for m in v]) for v in t.values()}) == 1,
        plans=[m["plan"] for m in t["rest"]] == ["Ultra", "Max", "", "", ""],
        # a limit the newest source lacks keeps its last figure with its age; one whose week is over, or that was never
        # there, has none; the outdated 91 % is on no tile
        older=five and t["rest"][1]["pct"][2:] == ["44%"] and "from 1h ago" in t["rest"][1]["text"],
        noFigure=five and [m["pct"][2:] for m in t["rest"][2:]] == [["–"]] * 3 and not any("91%" in m["pct"] for m in t["rest"]),
        # a limit that has started over since its figure shows no share, not the old one
        resetHidden=five and t["rest"][2]["pct"][1] == "–" and "has reset" in t["rest"][2]["text"])
    out["ok"] = all(out["pass"].values())
    return out


def _usage_fit(win, api) -> dict:
    'Details left out.'
    u, h = _u32(), _CHROME["hwnd"]

    def measure():
        got = win.run_js(_FIT_JS)
        return json.loads(got) if isinstance(got, str) else None

    def verdict(m):
        if not m:
            return False
        vw, vh, sc = m["vw"], m["vh"], m["scroller"]
        inside = all(r[0] >= 0 and r[2] <= vw and r[1] >= sc[1] and r[3] <= min(vh, sc[3]) for r in m["rects"])
        return bool(m["view"] == "usage" and len(m["rects"]) == 5 and m["limits"] == [_FIT_SLOTS] * 5
                    and inside and m["scrollH"] <= m["clientH"] and min(m["pct"] or [0]) >= 24)

    out: dict = {"sizes": []}
    mon = _monitor_rect(h)
    for name, w, ht in _FIT_SIZES:
        if w:
            if u.IsZoomed(h):
                api.win_zoom()
                _wait(lambda: not u.IsZoomed(h), 3)
            u.SetWindowPos(h, None, mon.left + 20, mon.top + 20, w, ht, 0x0004 | 0x0010)
        else:
            api.win_zoom()
            _wait(lambda: u.IsZoomed(h), 3)
        time.sleep(1.2)
        m = measure()
        row = {"size": name, "window": _window_rect(h), "m": m,
               "ok": bool(verdict(m) and not any(m["cardScrolls"]) and not m["cut"] and not m["wraps3"]
                          and max(m["ratio"] or [9]) <= 1.3)}
        if name == "1280x720":  # one card's Details open: its body scrolls inside the card, the page still does not
            win.run_js("(function(){var d=document.querySelector('main.shell[data-view=usage] .ucard .dtoggle');if(d)d.click()})();0")
            time.sleep(0.6)
            md = measure()
            # Details opens right under the tile's badge line and only that tile grows (the page may scroll then)
            g = (md or {}).get("detGap") or []
            row["detailsOpen"] = {"ok": bool(md and g and g[0] is not None and 0 <= g[0] <= 12 and len(md["rects"]) == 5
                                              and all(x is None for x in g[1:]) and md["rects"][1] == (m or {}).get("rects", [None, None])[1]),
                                  "m": md}
            win.run_js("(function(){var d=document.querySelector('main.shell[data-view=usage] .ucard .dtoggle');if(d)d.click()})();0")
            time.sleep(0.4)
            row["ok"] = row["ok"] and row["detailsOpen"]["ok"]
        out["same_" + name] = _usage_same(win)
        out["sizes"].append(row)
    if u.IsZoomed(h):
        api.win_zoom()
    out["sameOk"] = all((out.get("same_" + n) or {}).get("ok") is True for n, _, _ in _FIT_SIZES)
    out["ok"] = len(out["sizes"]) == len(_FIT_SIZES) and all(r["ok"] for r in out["sizes"])
    return out


def _drive_motion(win, hs, out: dict, require_page: bool) -> None:
    api = Api()
    h = _CHROME["hwnd"]
    u = _u32()
    try:
        out["firstLoad"] = {"mode": _W["mode"], "signed": _W["signed"]}
        _wait(lambda: win.run_js("location.pathname==='/usage.html'&&document.readyState==='complete'&&!!window.pywebview"), 20)
        time.sleep(0.8)
        st = _wait(lambda: _STAGE.get("s") if (_STAGE.get("s") and _STAGE["s"].ok) else None, 5)
        out["stage"] = {"ok": bool(st), "error": (_STAGE.get("s").error if _STAGE.get("s") else "not started"),
                        "dur": winmotion.DUR_MS, "ease": winmotion._TOK["ease"], "anim": winmotion.anim_settings()}
        win.run_js("window.__selftest=true;0")
        fns = {"zoom": api.win_zoom, "fs": api.win_fullscreen}
        # before: the cloak alone (exactly the old path)
        _STAGE["off"] = True
        out["before"] = [_motion_round(api, n, fns[k]) for n, k in _MOTION_ROUNDS]
        _STAGE["off"] = False
        out["after"] = [_motion_round(api, n, fns[k]) for n, k in _MOTION_ROUNDS]
        # the mini window, from the normal and from the maximized window
        small = {"miniIn": lambda: api.win_mini(True), "miniOut": lambda: api.win_mini(False), "maximize": api.win_zoom, "restore": api.win_zoom}
        out["mini"] = [_motion_round(api, n, small[n]) for n in _MOTION_MINI]
        # a second click during the morph re-aims it (full screen in, then out after 150 ms)
        out["retarget"] = _motion_round(api, "retarget", lambda: [api.win_fullscreen(), time.sleep(0.15), api.win_fullscreen()][0])
        # minimize during a morph: the stage goes at once and the real window is shown (minimize is not morphed)
        h0 = _wait(lambda: not _FS["hidden"], 2)
        seq0 = _FS["seq"]
        api.win_zoom()
        _wait(lambda: st and st.run is not None and st.run.phase == "morph", 1.0, 0.005)
        mid = {"activeBefore": bool(st and (st.run is not None or st.hand is not None)), "call": api.win_min()}
        mid["iconic"] = bool(_wait(lambda: u.IsIconic(h), 3))
        time.sleep(0.15)
        runs = _motion_stage_runs({s for s in range(seq0 + 1, _FS["seq"] + 1)})
        mid.update(stageActive=bool(st and (st.run is not None or st.hand is not None)), stageShown=bool(st and st.shown),
                   hidden=bool(_FS["hidden"]), cloakLogical=bool(_HIDDEN["cloak"]), ends=[r.get("end") for r in runs],
                   settledBefore=bool(h0))
        u.ShowWindow(h, 4)  # SW_SHOWNOACTIVATE: back without activating the hidden window
        mid["restored"] = bool(_wait(lambda: not u.IsIconic(h), 3))
        time.sleep(0.3)
        out["minimizeMid"] = mid
        if u.IsZoomed(h):
            out["restoreAfterMin"] = _motion_round(api, "restoreAfterMin", api.win_zoom)
        out["curve"] = _motion_curve(win, out["after"])
        out["hiddenWindow"] = {"cloaked": _is_cloaked_real(h), "activations": _HIDDEN.get("activations", 0),
                               "fgOurs": int(u.GetForegroundWindow() or 0) == h, "activationLog": _HIDDEN.get("activationLog", [])[:8]}
        out["page"] = _motion_page(win, require_page)
        out["views"] = _views_direct(win, hs)
        out["usageFit"] = _usage_fit(win, api)
        out["stageErrors"] = _STAGE["s"].error if _STAGE.get("s") else None
    except Exception:
        out["driveError"] = traceback.format_exc()[-1500:]
    finally:
        _STAGE["off"] = False
        try:
            win.run_js("pywebview.api.win_close();0")
            if not _wait(lambda: _W["closed"], 8):
                win.destroy()
        except Exception:
            out["closeError"] = traceback.format_exc()[-400:]


def _selftest_paths(tmp: Path, tag: str) -> None:
    'Details left out.'
    os.environ["HUB_PORT"] = str(SELFTEST_PORT)  # hub_side reads its port at import; the hub and its CLI read both
    os.environ["HUB_DATA_DIR"] = str(tmp / "data")
    dd = _desktop_dir()  # follows HUB_DATA_DIR, as the real app does
    _CFG.update(dir=dd, state=dd / "window.json", log=dd / "app.log", profile=dd / ".webview",
                mutex=f"Local\\ClaudeControlHub.{tag}." + tmp.name, prop=f"ClaudeControlHub.{tag}." + tmp.name,
                app_id=APP_ID + "." + tag, env=os.environ.copy(), shell=winshell.FakeCalls(real_overlay=_HIDDEN["on"]))


def selftest_motion(require_page: bool = False) -> int:
    """`--selftest motion`: hidden window, spare ports, temp data. Prints JSON; 0 only when every gate holds."""
    _HIDDEN["on"] = True
    for port in (SELFTEST_PORT, NOHUB_PORT):
        if _listening(port):
            print(json.dumps({"ok": False, "error": f"port {port} is in use; not touching it"}))
            return 2
    if not winmotion.enabled():
        print(json.dumps({"ok": False, "error": "HUB_STAGE=0 is set: the motion test needs the stage"}))
        return 2
    tmp = Path(tempfile.mkdtemp(prefix="control-hub-motion-"))
    _selftest_paths(tmp, "SelfTestMotion")
    _fit_seed(tmp / "data")
    out: dict = {"mode": "motion", "hidden": True}
    hs = None
    try:
        hs = _hub_side()
        _JOB[:] = [hs.Job()]
        out["job"] = _JOB[0].ok
        _CFG["hooks"] = {"done": lambda win, h: _drive_motion(win, h, out, require_page)}
        t0 = time.time()
        out["mainRc"] = run_app()
        out["mainMs"] = round((time.time() - t0) * 1000)
    except Exception:
        out["error"] = traceback.format_exc()[-1200:]
    finally:
        _stop_all(hs, out)
        out["portFreeAfter"] = not _listening(SELFTEST_PORT)
        try:
            out["appLog"] = Path(_CFG["log"]).read_text(encoding="utf-8")[-600:]
        except OSError:
            pass
        for _ in range(60):
            shutil.rmtree(tmp, ignore_errors=True)
            if not tmp.exists():
                break
            time.sleep(0.25)
        out["tempDeleted"] = not tmp.exists()
    out["summary"] = _motion_summary(out)
    out["checks"] = ck = _motion_verdict(out)
    out["fails"] = [k for k, v in ck.items() if not v]
    out["ok"] = not out["fails"]
    print(json.dumps(out, indent=1))
    return 0 if out["ok"] else 1


def _motion_summary(out: dict) -> dict:
    """The numbers side by side: before (cloak alone) and after (stage), per round."""
    def row(r):
        run = (r.get("runs") or [{}])[-1]
        return {"holeMs": r.get("holeMs"), "cloakToRevealMs": r.get("cloakToRevealMs"), "revealedBy": r.get("revealedBy"),
                "handOffPx": r.get("handOffPx"), "handWith": run.get("handWith"), "frames": run.get("frames"),
                "maxFrameGapMs": run.get("maxFrameGapMs"), "stageToGoneMs": run.get("stageToGoneMs")}
    s = {"before": {r["name"]: row(r) for r in out.get("before") or []},
         "after": {r["name"]: row(r) for r in out.get("after") or []},
         "mini": [{"name": r["name"], **row(r)} for r in out.get("mini") or []]}
    if out.get("retarget"):
        s["retarget"] = row(out["retarget"])
    s["curveWorstPx"] = (out.get("curve") or {}).get("worstPx")
    s["page"] = (out.get("page") or {}).get("status")
    return s


def _motion_verdict(out: dict) -> dict:
    ck: dict = {"stageUp": bool((out.get("stage") or {}).get("ok"))}
    want = {"maximize": {"max": True, "fullscreen": False}, "restore": {"max": False, "fullscreen": False},
            "fullscreenIn": {"fullscreen": True}, "fullscreenOut": {"fullscreen": False, "max": False}}
    for phase, staged in (("before", False), ("after", True)):
        rounds = out.get(phase) or []
        ck[f"{phase}Rounds"] = len(rounds) == len(_MOTION_ROUNDS)
        for r in rounds:
            g = _motion_round_ok(r, staged)
            a = r.get("after") or {}
            g["state"] = all(a.get(k) is v for k, v in want.get(r["name"], {}).items())
            if r["name"] == "fullscreenIn":
                g["state"] = g["state"] and a.get("rect") == a.get("monitor")
            r["gates"] = g
            ck[f"{phase}.{r['name']}"] = all(g.values())
    rounds = out.get("mini") or []
    ck["miniRounds"] = [r["name"] for r in rounds] == list(_MOTION_MINI)
    for i, r in enumerate(rounds):
        g, a = _motion_round_ok(r, True), r.get("after") or {}
        g["state"] = a.get("mini") is (r["name"] == "miniIn") and a.get("max") is (i in (2, 4)) and a.get("fullscreen") is False
        r["gates"] = g
        ck[f"mini.{i + 1}.{r['name']}"] = all(g.values())
    rt = out.get("retarget") or {}
    if rt:
        g = _motion_round_ok(rt, True)
        g.pop("handOnNewRect", None)  # checked below against the run's own end
        g.pop("timing", None)         # two switches: its own clock
        g.pop("pace", None)
        run = (rt.get("runs") or [{}])[-1]
        g["reaimed"] = len(run.get("seqs") or []) == 2
        g["handOnNewRect"] = rt.get("handOffPx") is not None and rt["handOffPx"] <= 1
        g["state"] = (rt.get("after") or {}).get("fullscreen") is False
        rt["gates"] = g
        ck["retarget"] = all(g.values())
    else:
        ck["retarget"] = False
    m = out.get("minimizeMid") or {}
    ck["minimizeMid"] = bool(m.get("activeBefore") and (m.get("call") or {}).get("ok") and m.get("iconic")
                             and not m.get("stageActive") and not m.get("stageShown") and not m.get("hidden")
                             and not m.get("cloakLogical") and "minimize" in (m.get("ends") or []) and m.get("restored"))
    if "restoreAfterMin" in out:
        ck["restoreAfterMin"] = all(_motion_round_ok(out["restoreAfterMin"], True).values())
    ck["curve"] = bool((out.get("curve") or {}).get("ok"))
    hw = out.get("hiddenWindow") or {}
    ck["hiddenOk"] = bool(hw.get("cloaked") and not hw.get("fgOurs") and hw.get("activations", 0) == 0)
    p = out.get("page") or {}
    ck["pageFlag"] = p.get("selftestFlagSeen") is True
    ck["pageMotion"] = p.get("ok") is True
    ck["viewsOnlyOwn"] = (out.get("views") or {}).get("ok") is True
    ck["usageSameBoxes"] = (out.get("usageFit") or {}).get("sameOk") is True
    ck["usageFitsFive"] = (out.get("usageFit") or {}).get("ok") is True
    ck["closed"] = out.get("mainRc") == 0
    ck["hubStopped"] = bool((out.get("stopHub") or {}).get("stopped"))
    ck["nothingLeft"] = out.get("job") is True and out.get("leftOver") == []
    ck["portFree"] = out.get("portFreeAfter") is True
    ck["tempDeleted"] = out.get("tempDeleted") is True
    ck["noErrors"] = not any(k in out for k in ("error", "driveError", "closeError"))
    return ck


def _near(a, b, tol=2) -> bool:
    return bool(a and b and len(a) == len(b) and all(abs(x - y) <= tol for x, y in zip(a, b)))


def _closed(r, which: str) -> bool:
    """A child whose `which` safety step was made to fail: error page, hub never asked for, no code, gate shows it."""
    r = r or {}
    g = r.get("gate") or {}
    n = r.get("navTry") or {}
    return bool(r.get("exit") == 0 and r.get("mode2") == "error" and r.get("hub") is None and r.get("signed") is None
                and r.get("codes") == 0 and r.get("verified") == 0 and r.get("protocol") in ("about:", "data:")
                and "safety checks" in (r.get("text") or "") and g.get(which) is False
                and all(v is True for k, v in g.items() if k != which and not (which == "bridge" and k == "renderer"))
                and len(n.get("blocked") or []) >= 1 and n.get("newWindowsRefused", 0) >= 1
                and n.get("protocol") in ("about:", "data:") and "safety checks" in (n.get("text") or ""))


def _verdict(out: dict, show: bool) -> dict:
    p, c = out.get("page") or {}, out.get("controls") or {}
    fl = out.get("firstLoad") or {}
    a = p.get("auth") or {}

    def sw(k, mx=None, fs=None):
        s = c.get(k) or {}
        st = s.get("state") or {}
        return bool(s.get("cloaked") and s.get("revealedBy") in ("frame", "timeout", "stage") and not s.get("stillCloaked")
                    and not st.get("hidden") and (mx is None or st.get("max") is mx)
                    and (fs is None or st.get("fullscreen") is fs))
    fsr = (c.get("fullscreen") or {}).get("state") or {}
    dn = c.get("dragNoButton") or {}
    m = c.get("minimize") or {}
    sl = out.get("secondLaunch") or {}
    rs, ro, nh = out.get("restore") or {}, out.get("restoreOffScreen") or {}, out.get("noHub") or {}
    want = (out.get("memoryWant") or {}).get("rect")
    saved = out.get("saved") or {}
    hw = out.get("hiddenWindow") or {}
    lo, br = out.get("lost") or {}, out.get("bigRect")
    bt, fo = out.get("boardTab") or {}, out.get("foreign") or {}
    mc, mr, ms = out.get("miniClosed") or {}, out.get("miniReopened") or {}, out.get("miniSaved") or {}
    return {
        "isHubUrl": bool((out.get("isHubUrl") or {}).get("ok")),
        "startingPageShown": any(x.startswith("data:") for x in fl.get("localNavs") or []),
        "hubStartedHidden": bool((fl.get("hub") or {}).get("ok") and (fl.get("hub") or {}).get("started")),
        "signedIn": fl.get("signed") is True and out.get("signInAgain") is True,
        "startPageUsage": p.get("path") == "/usage.html" and p.get("current") == "Usage" and p.get("usageShown") is True
                          and a.get("authenticated") is True and a.get("device") == "Desktop app",
        "board": bool(bt.get("board") and bt.get("usageAgain")) and bt.get("auth") == {"authenticated": True, "device": "Desktop app"},
        "bridgeExactList": p.get("apiNames") == sorted(NAMES),
        "bridgeShapes": set((p.get("state") or {})) >= {"chrome", "mini", "max", "fullscreen", "hidden", "taskbarOver", "rect", "monitor"}
                        and (p.get("state") or {}).get("chrome") is True
                        and set(p.get("frame") or {}) == {"fullscreen", "hidden", "shown", "staged"} and p.get("drag") == {"ok": False},
        "cspUnchanged": "script-src 'self'" in (p.get("csp") or "") and p.get("evalInPage") == "blocked",
        "dragRefusedNoButton": dn.get("buttonDownNow") is True or (dn.get("move") == {"ok": False} and dn.get("n") == {"ok": False}),
        "dragRefusedBadEdge": dn.get("bogus") == {"ok": False} and c.get("dragInFullscreen") == {"ok": False},
        **_shell_ok(out.get("shell") or {}),
        **_mini_ok(out.get("mini") or {}),
        "miniClosedSmall": bool(mc.get("exit") == 0 and mr.get("exit") == 0 and mc.get("miniAtStart") is False and mr.get("miniAtStart") is False
                                and ms.get("mini") == mc.get("miniRect") == mr.get("miniRect") and ms.get("max") is False
                                and ms.get("rect") == mc.get("rect") == mr.get("rect")),
        "trayGoneAfterClose": _tray_gone(out) and all(_tray_gone(out.get(k)) for k in ("restore", "restoreOffScreen", "miniClosed", "noHub", "lost", "foreign"))
                              and _tray_gone((out.get("leak") or {}).get("child")),
        "trayCloses": rs.get("closedByMenu") is True and ro.get("closedByMenu") is True,
        "gateClosedHubStopped": (out.get("leak") or {}).get("ok") is True,
        "maximize": sw("maximize", mx=True, fs=False),
        "restore": sw("restore", mx=False, fs=False) and _near((c.get("restoreRect") or {}).get("before"), (c.get("restoreRect") or {}).get("after")),
        "fullscreen": sw("fullscreen", fs=True) and fsr.get("rect") == fsr.get("monitor"),
        "fullscreenBack": sw("fullscreenBack", fs=False) and _near((c.get("fullscreenRect") or {}).get("before"), (c.get("fullscreenRect") or {}).get("after")),
        "zoomLeavesFullscreen": sw("fullscreenAgain", fs=True) and sw("zoomLeavesFullscreen", fs=False),
        "minimize": bool(m.get("call", {}).get("ok") and m.get("iconic") and m.get("restored")),
        "cloakTimer": (c.get("timer") or {}).get("revealedBy") == "timeout",
        "singleInstance": bool(sl.get("exit") == 0 and (sl.get("forwarded") or {}).get("ok") and sl.get("opened") is False
                               and sl.get("forwardSeen")),
        "nav": bool((out.get("nav") or {}).get("ok")),
        "hiddenOk": show or bool(hw.get("cloaked") and not hw.get("fgOurs") and hw.get("activations", 0) == 0),
        "closedHubKept": out.get("mainRc") == 0 and out.get("hubAfterClose") is True,
        "memorySaved": saved.get("max") is True and _near(saved.get("rect"), want),
        "memoryRestored": bool(rs.get("exit") == 0 and rs.get("zoomed") is True and _near(rs.get("normal"), want)
                               and _near(rs.get("rectAfterUnmaximize"), want)),
        "deviceRemembered": rs.get("authBeforeSignIn") == "in",
        "offScreenIgnored": bool(ro.get("exit") == 0 and ro.get("ignored") == "off every monitor" and ro.get("onScreen")
                                 and not ro.get("applied")),
        "noHubPage": bool(nh.get("exit") == 0 and nh.get("mode2") == "error" and (nh.get("hub") or {}).get("started") is False
                          and "npm start" in (nh.get("text") or "") and "D:\\claude\\claude app" in (nh.get("text") or "")
                          and nh.get("hasControls")),
        "fakeHubRefused": bool((nh.get("hub") or {}).get("notHub") == "port owned by another process"
                               and f"Something else is using port {NOHUB_PORT}" in (nh.get("text") or "")
                               and nh.get("codes") == 0 and nh.get("protocol") in ("about:", "data:") and nh.get("signed") is None
                               and out.get("fakeHubRequests") == []),
        "verifyHub": bool((out.get("verifyHub") or {}).get("ok")),
        "bridgeFilter": bool((out.get("bridgeProbe") or {}).get("ok")),
        "signInRechecks": bool((out.get("signInRecheck") or {}).get("ok")),
        "noProxy": bool((out.get("noProxy") or {}).get("ok")),
        "pathsNodeGate": bool((out.get("static") or {}).get("ok")),
        "failClosedBridge": _closed(out.get("noGateBridge"), "bridge"),
        "failClosedNav": _closed(out.get("noGateNav"), "nav"),
        "failClosedNav2": _closed(out.get("noGateNav2"), "nav2"),
        "failClosedNoHubRequest": out.get("fakeHubRequestsNoGate") == [],
        "externalDropOff": (out.get("static") or {}).get("externalDrop") is False,
        "hubLostOwnPage": bool(lo.get("onDevices") and lo.get("stopped") and lo.get("ownPage") and lo.get("hubLeftAlone")
                               and "npm start" in lo.get("ownText", "")),
        "hubLostComesBack": bool(lo.get("backOnTab") and lo.get("stateAfter") == "in"),
        "pageCrashComesBack": bool(lo.get("renderers") and lo.get("tabSwapped") and lo.get("crashBack")),
        "hungCallComesBack": bool(lo.get("hungKilled") and lo.get("hungBack") and lo.get("watcherAlive")),
        "foreignPortRefused": bool(fo.get("onDevices") and fo.get("stopped") and fo.get("pageFetch") == 403 and fo.get("ownPage") and fo.get("openRefused")
                                   and f"Something else is using port {NOHUB_PORT}" in fo.get("ownText", "") and fo.get("stillOwn") and fo.get("wentBlank") and fo.get("blankHeals")
                                   and fo.get("requests") == [] and fo.get("requestsAfter") == [] and fo.get("heldBack") and fo.get("foreignCodes") == 0 and fo.get("directSignIn") is False),
        "failedSignInStaysOut": bool(fo.get("atLogin") and fo.get("signedAfterFail") is False and fo.get("ownPage2")
                                     and fo.get("atLogin2") and fo.get("noCode") and fo.get("signsInWhenAsked") and fo.get("backOnTab")
                                     and fo.get("exit") == 0),
        "logOutStays": bool(lo.get("codesUsed") == 0 and lo.get("loggedOut") and lo.get("staysOut") and lo.get("exit") == 0),
        "reopenAfterClose": (out.get("reopen") or {}).get("first") is True,
        "bigWindowFits": bool(br and br[2] - br[0] < 15000 and br[3] - br[1] < 9000),
        "hubStopped": bool((out.get("stopHub") or {}).get("stopped")),
        "nothingLeft": out.get("job") is True and out.get("leftOver") == [] and out.get("childLeft") == [],
        "portsFree": out.get("portFreeAfter") is True,
        "tempDeleted": out.get("tempDeleted") is True,
        "noErrors": not any(k in out for k in ("error", "driveError", "closeError")),
    }


if __name__ == "__main__":
    sys.exit(main())
