"""The window parts every app of the suite shares (pywebview: WinForms + WebView2). Part of the suite kit: change it
there, never in one app.

    class App(suitewin.Window)      the native frame with a page-drawn title bar, the colours of the frame, the remembered
                                    place, full screen, and size switches that morph (winmotion.py)
    class Api(suitewin.WinApi)      the messages the page's suite.js sends: win_state, win_min, win_zoom, win_close,
                                    win_drag, win_fullscreen, win_frame, win_theme, win_motion
    Window.win_allowed(name, args)  True or False for one of those messages, None for any other name

Window needs from the app: self.data, self.hidden, self.log(text), self._read(name) and self._write(name, dict).
It may define signing_out(): what must end before Windows signs out.
The app calls look_load() when it starts and dress(saved) in before_show."""
from __future__ import annotations

import collections
import ctypes
import threading
import time
import traceback
from ctypes import wintypes as W
from pathlib import Path

from . import winmotion

EDGES = {"move": 2, "n": 12, "nw": 13, "ne": 14}  # HTCAPTION, HTTOP, HTTOPLEFT, HTTOPRIGHT
MIN_SIZE = (800, 500)
BACK = {"dark": "#111115", "light": "#f5f5f7"}  # the first colour painted: the page's own background
# caption, border, caption text (0x00BBGGRR)
FRAME = {"dark": (0x000C0A0A, 0x00332A2A, 0x00F5F1F1), "light": (0x00F7F5F5, 0x00D6D1D1, 0x001F1D1D)}
WM_FULLSCREEN, WM_SHOWN, WM_BRING, WM_STAGE_END = 0x8051, 0x8052, 0x8053, 0x8054
REVEAL_TIMEOUT = 1.0  # seconds: the window is shown again anyway if the page never reports a frame
PLAIN = ("win_state", "win_min", "win_zoom", "win_close", "win_fullscreen")  # messages without arguments

_u = ctypes.WinDLL("user32", use_last_error=True)
_dwm = ctypes.WinDLL("dwmapi")
_vp, _int = ctypes.c_void_p, ctypes.c_int
_rc = ctypes.POINTER(W.RECT)
for _n, _a, _r in (
        ("GetWindowLongPtrW", [W.HWND, _int], _vp), ("SetWindowLongPtrW", [W.HWND, _int, _vp], _vp),
        ("CallWindowProcW", [_vp, W.HWND, W.UINT, W.WPARAM, W.LPARAM], ctypes.c_ssize_t),
        ("SetWindowPos", [W.HWND, W.HWND] + [_int] * 4 + [W.UINT], W.BOOL),
        ("PostMessageW", [W.HWND, W.UINT, W.WPARAM, W.LPARAM], W.BOOL),
        ("IsZoomed", [W.HWND], W.BOOL), ("IsIconic", [W.HWND], W.BOOL), ("IsWindow", [W.HWND], W.BOOL),
        ("GetDpiForWindow", [W.HWND], W.UINT), ("GetSystemMetricsForDpi", [_int, W.UINT], _int),
        ("GetSystemMetrics", [_int], _int), ("GetCursorPos", [ctypes.POINTER(W.POINT)], W.BOOL),
        ("GetAsyncKeyState", [_int], ctypes.c_short), ("ReleaseCapture", [], W.BOOL),
        ("GetClientRect", [W.HWND, _rc], W.BOOL), ("ShowWindow", [W.HWND, _int], W.BOOL),
        ("SetForegroundWindow", [W.HWND], W.BOOL), ("GetAncestor", [W.HWND, W.UINT], W.HWND),
        ("GetWindow", [W.HWND, W.UINT], W.HWND), ("GetClassNameW", [W.HWND, W.LPWSTR, _int], _int),
        ("MonitorFromRect", [_rc, W.DWORD], W.HMONITOR), ("MonitorFromWindow", [W.HWND, W.DWORD], W.HMONITOR),
        ("GetMonitorInfoW", [W.HMONITOR, _vp], W.BOOL),
        ("SetWinEventHook", [W.DWORD, W.DWORD, W.HMODULE, _vp, W.DWORD, W.DWORD, W.DWORD], _vp),
        ("UnhookWinEvent", [_vp], W.BOOL),
        ("GetWindowPlacement", [W.HWND, _vp], W.BOOL), ("SetWindowPlacement", [W.HWND, _vp], W.BOOL)):
    _f = getattr(_u, _n)
    _f.argtypes, _f.restype = _a, _r
_dwm.DwmSetWindowAttribute.argtypes = [W.HWND, W.DWORD, _vp, W.DWORD]


class PLACEMENT(ctypes.Structure):
    _fields_ = [("length", W.UINT), ("flags", W.UINT), ("show", W.UINT), ("min", W.POINT), ("max", W.POINT),
                ("normal", W.RECT)]


class MONITORINFO(ctypes.Structure):
    _fields_ = [("size", W.DWORD), ("monitor", W.RECT), ("work", W.RECT), ("flags", W.DWORD)]


class WINDOWPOS(ctypes.Structure):
    _fields_ = [("hwnd", W.HWND), ("after", W.HWND), ("x", _int), ("y", _int), ("cx", _int), ("cy", _int),
                ("flags", W.UINT)]


def page_parts() -> dict[str, str]:
    """What the kit puts into the page's text: the placeholders of index.html and the files for them."""
    page = Path(__file__).resolve().parent / "page"
    return {mark: (page / name).read_text(encoding="utf-8") for mark, name in
            (("/*SUITE_CSS*/", "suite.css"), ("/*SUITE_ICONS*/", "icons.js"), ("/*SUITE_JS*/", "suite.js"))}


def _attr(h: int, attr: int, value: int) -> None:
    _dwm.DwmSetWindowAttribute(h, attr, ctypes.byref(_int(value)), 4)


def _placement(h: int) -> PLACEMENT | None:
    wp = PLACEMENT(length=ctypes.sizeof(PLACEMENT))
    return wp if _u.GetWindowPlacement(h, ctypes.byref(wp)) else None


def _monitor(h: int) -> W.RECT | None:
    mi = MONITORINFO(size=ctypes.sizeof(MONITORINFO))
    return mi.monitor if _u.GetMonitorInfoW(_u.MonitorFromWindow(h, 2), ctypes.byref(mi)) else None


def _px(v) -> bool:
    return type(v) is int and 0 <= v <= 100_000


class _Full:
    """What the full screen and the size switches keep."""

    def __init__(self):
        self.on = self.hidden = self.above = self.cloak = False  # hidden: cloaked until the page has drawn the new size
        self.style = self.exstyle = self.seq = self.moved = 0
        self.place: PLACEMENT | None = None
        self.hook = None
        self.lock = threading.Lock()
        self.stage: winmotion.Stage | None = None
        self.path = None
        self.log: collections.deque = collections.deque(maxlen=64)


class Window:
    LOOK = "settings.json"  # where the theme and "Reduce motion" are kept, beside whatever else the app keeps there
    hwnd = 0

    # ---- the look: theme and reduced motion ----------------------------------------------------------------------------
    def look_load(self) -> None:
        kept = self._read(self.LOOK)
        self.theme = "light" if kept.get("theme") == "light" else "dark"
        self.reduce_motion = kept.get("reduce_motion") is True
        self.keep: list = getattr(self, "keep", [])  # callbacks Windows holds: never collected
        self.brought = 0
        self.full = _Full()

    def look_save(self, **new) -> None:
        for k, v in new.items():
            setattr(self, k, v)
        self._write(self.LOOK, {**self._read(self.LOOK), **new})

    def look_class(self) -> str:
        """The classes of <html>, so the first paint is already right."""
        return self.theme + (" oa-reduced" if self.reduce_motion else "")

    def tint(self) -> None:
        cap, line, ink = FRAME[self.theme]
        fs = self.full.on
        for attr, val in ((20, int(self.theme == "dark")), (35, cap), (34, -2 if fs else line), (36, ink), (33, 1 if fs else 2)):
            _attr(self.hwnd, attr, val)  # -2: no border; 33: square corners in full screen, round ones else

    # ---- what the page may call ----------------------------------------------------------------------------------------
    def win_allowed(self, name, args) -> bool | None:
        if name in PLAIN:
            return not args
        if name == "win_theme":
            return len(args) == 1 and args[0] in ("dark", "light")
        if name == "win_motion":
            return len(args) == 1 and type(args[0]) is bool
        if name == "win_drag":
            return len(args) == 1 and type(args[0]) is str and args[0] in EDGES
        if name == "win_frame":
            return len(args) == 3 and _px(args[0]) and _px(args[1]) and type(args[2]) is bool
        return None

    # ---- the frame -----------------------------------------------------------------------------------------------------
    def dress(self, saved: dict | None = None) -> None:
        """before_show, on the UI thread: hidden for a check, colours, place, own title bar."""
        if self.hidden:
            ex = _u.GetWindowLongPtrW(self.hwnd, -20) or 0
            _u.SetWindowLongPtrW(self.hwnd, -20, (ex | 0x08000080) & ~0x40000)  # never active, no taskbar button
            _attr(self.hwnd, 13, 1)  # cloaked, for its whole life
        self.tint()
        if saved:
            self.apply_place(saved)
        self.chrome()
        if saved and saved["max"]:
            # last: any change of place before the first show makes WinForms forget it was to open maximized
            from System.Windows.Forms import FormWindowState
            self.win.native.WindowState = FormWindowState.Maximized
        if winmotion.enabled():
            try:
                self.full.stage = winmotion.Stage(hidden=self.hidden, on_end=self._stage_end,
                                                  taskbar_over=self._stage_taskbar, reveal=self.fs_reveal, log=self.log)
                if not self.full.stage.ok:
                    self.log(f"no morph, the plain switch instead: {self.full.stage.error}")
            except Exception:
                self.log(traceback.format_exc())

    def chrome(self) -> None:
        """The native frame stays (resizing, snapping, shadow); its caption becomes page area. UI thread only."""
        hwnd, old = self.hwnd, _u.GetWindowLongPtrW(self.hwnd, -4)
        if not old:
            raise OSError("no window procedure")
        proto = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, W.HWND, W.UINT, W.WPARAM, W.LPARAM)
        nest, fs = [0], self.full

        def proc(h, msg, wp, lp):
            try:
                if self.hidden and msg == 0x0046 and lp:
                    WINDOWPOS.from_address(lp).flags |= 0x0010  # SWP_NOACTIVATE
                if self.hidden and msg == 0x0021:
                    return 3  # MA_NOACTIVATE
                if msg == 0x0047:  # WM_WINDOWPOSCHANGED
                    nest[0] += 1
                    try:
                        return _u.CallWindowProcW(old, h, msg, wp, lp)
                    finally:
                        nest[0] -= 1
                if msg == 0x0046 and nest[0] and lp and not (_u.IsZoomed(h) or _u.IsIconic(h)):
                    # WinForms puts back the size it saved as if there were a caption: the window would grow every time
                    WINDOWPOS.from_address(lp).flags |= 0x0003
                if msg == 0x0011:  # WM_QUERYENDSESSION: signing out or shutting down is never held up
                    return 1
                if msg == 0x0016 and wp:  # WM_ENDSESSION: Windows gives about 5 seconds, then the process is gone
                    for last in (self.save_place, self.signing_out):
                        try:
                            last()
                        except Exception:
                            self.log(traceback.format_exc())
                if msg == WM_BRING:
                    self.forward()
                    return 0
                if msg == WM_FULLSCREEN:
                    self._fs_toggle()
                    return 0
                if msg == WM_SHOWN:
                    self._fs_level_now()
                    return 0
                if msg == WM_STAGE_END:  # the stage covers the new place: the window is shown under it
                    self.fs_reveal(int(wp), "stage", inline=True)
                    if fs.stage:
                        fs.stage.handed(int(wp))
                    return 0
                if msg == 0x0083 and wp:  # WM_NCCALCSIZE
                    if fs.on:
                        return 0  # the page is the whole window
                    r = W.RECT.from_address(lp)
                    top = r.top
                    _u.CallWindowProcW(old, h, msg, wp, lp)
                    dpi = _u.GetDpiForWindow(h)
                    r.top = top + ((_u.GetSystemMetricsForDpi(33, dpi) + _u.GetSystemMetricsForDpi(92, dpi))
                                   if _u.IsZoomed(h) else 0)
                    return 0
                if msg == 0x0112:
                    cmd = wp & 0xFFF0
                    if cmd == 0xF020:  # minimize during a morph: the real window, no picture left behind
                        self._stage_cancel("minimize")
                    elif (cmd in (0xF030, 0xF120) and not fs.on and not _u.IsIconic(h)
                          and bool(_u.IsZoomed(h)) == (cmd == 0xF120)):
                        # the green button, a double click, Win+Up and the system menu all come here
                        seq = self._size_cloak("zoom")
                        try:
                            return _u.CallWindowProcW(old, h, msg, wp, lp)
                        finally:
                            self._size_moved(seq)
                if msg == 0x00A1 and wp in EDGES.values():
                    _u.ReleaseCapture()
                if msg == 0x0082:
                    _u.SetWindowLongPtrW(h, -4, old)
                    if fs.hook:
                        _u.UnhookWinEvent(fs.hook[0])
                        fs.hook = None
                    stage, fs.stage = fs.stage, None
                    if stage:
                        stage.close()
            except Exception:
                self.log(traceback.format_exc())
            return _u.CallWindowProcW(old, h, msg, wp, lp)
        cb = proto(proc)
        self.keep.append(cb)
        _u.SetWindowLongPtrW(hwnd, -4, ctypes.cast(cb, _vp))
        _u.SetWindowPos(hwnd, None, 0, 0, 0, 0, 0x0027)

    def signing_out(self) -> None:
        """Windows signs out or shuts down; the window's place is saved. For an app that has something to end first (a
        server, a copy): on the UI thread, done within 3 seconds, no question to anyone."""

    def forward(self) -> None:
        self.brought += 1
        if self.hidden:
            return
        if _u.IsIconic(self.hwnd):
            _u.ShowWindow(self.hwnd, 9)
        _u.SetForegroundWindow(self.hwnd)

    # ---- the remembered place ------------------------------------------------------------------------------------------
    def place(self) -> dict | None:
        """The saved window place, or None when it is damaged or no longer on a screen."""
        try:
            s = self._read("window.json")
            if not s:
                return None  # no file yet
            l, t, r, b = (int(v) for v in s["rect"])
            strip = W.RECT(l + 40, t, max(l + 41, r - 40), t + 32)
            if not (300 <= r - l <= 20000 and 200 <= b - t <= 20000):
                raise ValueError("size")
            if _u.MonitorFromRect(ctypes.byref(strip), 0):
                return {"rect": (l, t, r, b), "max": bool(s.get("max"))}
        except (KeyError, TypeError, ValueError, OverflowError, AttributeError, ctypes.ArgumentError) as e:
            self.log(f"window.json is damaged, the window opens in its usual place: {type(e).__name__}")
        return None

    def apply_place(self, saved: dict) -> None:
        """Before the first show: the normal (not maximized) rect. Same coordinates as save_place reads."""
        wp = _placement(self.hwnd)
        if wp:
            wp.normal, wp.show, wp.flags = W.RECT(*saved["rect"]), 0, 0  # SW_HIDE: WinForms does the showing
            _u.SetWindowPlacement(self.hwnd, ctypes.byref(wp))

    def save_place(self) -> None:
        wp = self.full.place if self.full.on else (_placement(self.hwnd) if _u.IsWindow(self.hwnd) else None)
        if wp:  # closed in full screen: the place from before it
            r = wp.normal
            self._write("window.json", {"rect": [r.left, r.top, r.right, r.bottom],
                                        "max": wp.show == 3 or (wp.show == 2 and bool(wp.flags & 2))})

    # ---- full screen ---------------------------------------------------------------------------------------------------
    def _fs_toggle(self) -> None:
        """Full screen on the window's monitor, taskbar included; leaving brings back the exact place from before."""
        fs, m = self.full, _monitor(self.hwnd)
        if not fs.on and (m is None or _u.IsIconic(self.hwnd)):
            return
        seq = self._size_cloak("fs-out" if fs.on else "fs-in")
        try:
            self._fs_exit() if fs.on else self._fs_enter(m)
            self.tint()
        finally:
            self._size_moved(seq)

    def _fs_enter(self, m) -> None:
        fs, h, wp = self.full, self.hwnd, _placement(self.hwnd)
        fs.place, fs.style, fs.exstyle = wp, _u.GetWindowLongPtrW(h, -16) or 0, _u.GetWindowLongPtrW(h, -20) or 0
        fs.on = True
        if _u.IsZoomed(h):
            _u.ShowWindow(h, 4 if self.hidden else 9)
        _u.SetWindowLongPtrW(h, -16, fs.style & ~0x01C40000)    # minus caption, resize frame and the maximized bit
        _u.SetWindowLongPtrW(h, -20, fs.exstyle & ~0x00020301)  # minus the edge styles
        _u.SetWindowPos(h, -1, m.left, m.top, m.right - m.left, m.bottom - m.top,
                        0x0020 | 0x0040 | 0x0100 | (0x0010 if self.hidden else 0))
        self._fs_watch(True)

    def _fs_exit(self) -> None:
        fs, h = self.full, self.hwnd
        fs.on = fs.above = False
        self._fs_watch(False)
        _u.SetWindowPos(h, -2, 0, 0, 0, 0, 0x0013)  # no longer topmost
        _u.SetWindowLongPtrW(h, -16, fs.style & ~0x01000000)
        _u.SetWindowLongPtrW(h, -20, fs.exstyle)
        if fs.place:
            if self.hidden and fs.place.show == 1:
                fs.place.show = 4  # SW_SHOWNOACTIVATE
            _u.SetWindowPlacement(h, ctypes.byref(fs.place))
        _u.SetWindowPos(h, None, 0, 0, 0, 0, 0x0020 | 0x0017 | 0x0100)

    def _fs_watch(self, on: bool) -> None:
        """While in full screen, follow which window is in use (UI thread: the callback needs its message loop)."""
        fs = self.full
        if fs.hook:
            _u.UnhookWinEvent(fs.hook[0])
            fs.hook = None
        if not on:
            return

        def changed(_hook, _event, front, *_):
            try:
                if fs.on and front:
                    self._fs_level(front)
            except Exception:
                self.log(traceback.format_exc())
        cb = ctypes.WINFUNCTYPE(None, _vp, W.DWORD, W.HWND, W.LONG, W.LONG, W.DWORD, W.DWORD)(changed)
        hook = _u.SetWinEventHook(3, 3, None, ctypes.cast(cb, _vp), 0, 0, 0)  # EVENT_SYSTEM_FOREGROUND
        if hook:
            fs.hook = (hook, cb)

    def _fs_level(self, front: int) -> None:
        """Above the taskbar while the app is in use or the work is on another monitor; behind the window in use when
        that one is on the same monitor, so Alt+Tab and the Start menu behave as usual."""
        h = self.hwnd
        if _u.GetAncestor(front, 3) == h or _u.MonitorFromWindow(front, 2) != _u.MonitorFromWindow(h, 2):
            after = -1  # topmost
        elif (_u.GetWindowLongPtrW(front, -20) or 0) & 8:
            after = -2  # the window in use is topmost itself
        else:
            after = front
        self.full.above = after == -1
        _u.SetWindowPos(h, after, 0, 0, 0, 0, 0x0213)

    def _fs_level_now(self) -> None:
        if self.full.on and not self.hidden:
            self._fs_level(self.hwnd)
        self._mark_fullscreen(self.full.on)

    def _taskbar_over(self) -> bool:
        x, name = self.hwnd, ctypes.create_unicode_buffer(64)
        for _ in range(2000):
            x = _u.GetWindow(x, 3)  # the next one above
            if not x:
                return False
            _u.GetClassNameW(x, name, 64)
            if name.value in ("Shell_TrayWnd", "Shell_SecondaryTrayWnd") and \
                    _u.MonitorFromWindow(x, 2) == _u.MonitorFromWindow(self.hwnd, 2):
                return True
        return False

    def _mark_fullscreen(self, on: bool) -> None:
        """Tells Windows' taskbar (ITaskbarList2::MarkFullscreenWindow), once the window is shown again."""
        if self.hidden:
            return
        ole = ctypes.WinDLL("ole32")
        guid = ctypes.c_ubyte * 16
        clsid, iid, obj = guid(), guid(), _vp()
        ole.CLSIDFromString(ctypes.c_wchar_p("{56FDF344-FD6D-11d0-958A-006097C9A090}"), clsid)
        ole.CLSIDFromString(ctypes.c_wchar_p("{602D4995-B13A-429b-A66E-1935E44F4317}"), iid)
        hr = ole.CoInitializeEx(None, 2)
        try:
            if ole.CoCreateInstance(clsid, None, 1, iid, ctypes.byref(obj)) or not obj.value:
                return
            vt = ctypes.cast(ctypes.cast(obj, ctypes.POINTER(_vp))[0], ctypes.POINTER(_vp))

            def method(i, *types):
                return ctypes.WINFUNCTYPE(ctypes.c_long, _vp, *types)(vt[i])
            try:
                if method(3)(obj) == 0:
                    method(8, _vp, _int)(obj, self.hwnd, int(on))
            finally:
                method(2)(obj)
        finally:
            if hr in (0, 1):
                ole.CoUninitialize()

    # ---- size switches that morph --------------------------------------------------------------------------------------
    def _cloak(self, on: bool) -> None:
        self.full.cloak = on
        _attr(self.hwnd, 13, int(on or self.hidden))

    def _size_cloak(self, why: str) -> int:
        """UI thread, before a size switch: the app's picture goes on the stage, the window is cloaked."""
        fs = self.full
        with fs.lock:
            fs.seq += 1
            seq, fs.hidden = fs.seq, True
        staged = False
        try:
            staged = self._stage_begin(seq, why)
            self._cloak(True)
        except Exception:
            self.log(traceback.format_exc())
        fs.log.append({"ev": "cloak", "why": why, "seq": seq, "t": time.time() * 1000, "stage": staged, "path": fs.path})
        return seq

    def _size_moved(self, seq: int) -> None:
        """The window has its new size: a page frame of that size (win_frame) shows it, or the timer does."""
        fs, wait = self.full, REVEAL_TIMEOUT
        if fs.stage and fs.stage.engaged(seq):
            fs.stage.moved(seq, winmotion.client_rect(self.hwnd))  # before fs.moved: a frame in between must find it
            wait += (winmotion.DUR_MS + winmotion.LATE_LIMIT_MS + winmotion.HAND_LIMIT_MS) / 1000  # its own nets first
        fs.moved = seq
        t = threading.Timer(wait, self.fs_reveal, (seq, "timeout"))
        t.daemon = True
        t.start()

    def fs_reveal(self, seq: int, why: str, inline: bool = False) -> bool:
        """Shows the window again after a size switch (any thread), unless a newer switch has started."""
        fs = self.full
        with fs.lock:
            if not fs.hidden or seq != fs.seq:
                return False
            fs.hidden = False
        try:
            self._cloak(False)
            if inline:
                self._fs_level_now()
            else:
                _u.PostMessageW(self.hwnd, WM_SHOWN, 0, 0)
        except Exception:
            self.log(traceback.format_exc())
        fs.log.append({"ev": "reveal", "why": why, "seq": seq, "t": time.time() * 1000})
        if fs.stage:
            fs.stage.revealed(seq, why)
        return True

    def _stage_begin(self, seq: int, why: str) -> bool:
        fs = self.full
        if not (fs.stage and fs.stage.ok):
            fs.path = "cloak: no stage"
            return False
        rects = [(p.normal.left, p.normal.top, p.normal.right, p.normal.bottom)
                 for p in (_placement(self.hwnd), fs.place if fs.on else None) if p]
        dpi = winmotion.monitor_dpis(self.hwnd, rects)
        fs.path = winmotion.dpi_path(dpi["system"], dpi["monitors"])
        if fs.path != "stage":
            fs.stage.cancel("mixed-dpi")
            return False
        return fs.stage.begin(self.hwnd, seq, why)

    def _stage_end(self, seq: int) -> None:
        """Stage thread: its last picture covers the new place; the UI thread shows the window under it."""
        if not _u.PostMessageW(self.hwnd, WM_STAGE_END, int(seq), 0):
            self.fs_reveal(seq, "stage")
            if self.full.stage:
                self.full.stage.handed(seq)

    def _stage_taskbar(self) -> bool:
        over = bool(self.full.on and not self.hidden and self._taskbar_over())
        if over:
            _u.PostMessageW(self.hwnd, WM_SHOWN, 0, 0)
        return over

    def _stage_cancel(self, why: str) -> None:
        s = self.full.stage
        if s and (s.run is not None or s.hand is not None or s.shown):
            self.fs_reveal(self.full.seq, why)
            s.cancel(why)

    # ---- the page's messages -------------------------------------------------------------------------------------------
    def win_state(self) -> dict:
        fs = self.full
        return {"max": bool(_u.IsZoomed(self.hwnd)), "fullscreen": fs.on, "hidden": fs.hidden}

    def win_frame(self, w: int, h: int, full: bool) -> dict:
        """The page has drawn a frame of this size (device pixels). staged: the morph takes it from here."""
        fs, seq, staged = self.full, self.full.seq, False
        if fs.hidden and fs.moved == seq:
            rc = W.RECT()
            _u.GetClientRect(self.hwnd, ctypes.byref(rc))
            if abs(w - rc.right) <= 2 and abs(h - rc.bottom) <= 2 and full == fs.on:
                staged = bool(fs.stage and fs.stage.ready(seq))
                if not staged:
                    self.fs_reveal(seq, "frame")
        return {"fullscreen": fs.on, "hidden": fs.hidden, "staged": staged}

    def win_post(self, msg: int, wp: int = 0, lp: int = 0) -> dict:
        return {"ok": bool(self.hwnd and _u.PostMessageW(self.hwnd, msg, wp, lp))}


class WinApi:
    """The window's messages. win_allowed has checked the arguments before one of these runs."""

    def __init__(self, win: Window):
        self._win = win

    def win_state(self):
        return self._win.win_state()

    def win_frame(self, w, h, full):
        return self._win.win_frame(w, h, full)

    def win_theme(self, theme):
        w = self._win
        w.look_save(theme=theme)
        w.tint()
        return {"ok": True}

    def win_motion(self, reduce):
        self._win.look_save(reduce_motion=reduce)
        return {"ok": True}

    def win_min(self):
        return self._win.win_post(0x0112, 0xF020)

    def win_zoom(self):
        w = self._win
        if w.full.on:  # the green button leaves full screen first
            return w.win_post(WM_FULLSCREEN)
        return w.win_post(0x0112, 0xF120 if _u.IsZoomed(w.hwnd) else 0xF030)

    def win_fullscreen(self):
        return self._win.win_post(WM_FULLSCREEN)

    def win_close(self):
        return self._win.win_post(0x0010)

    def win_drag(self, edge):
        w = self._win
        pressed = _u.GetAsyncKeyState(2 if _u.GetSystemMetrics(23) else 1) & 0x8000
        if not pressed or w.full.on or (edge != "move" and _u.IsZoomed(w.hwnd)):
            return {"ok": False}
        pt = W.POINT()
        _u.GetCursorPos(ctypes.byref(pt))
        return w.win_post(0x00A1, EDGES[edge], ((pt.y & 0xFFFF) << 16) | (pt.x & 0xFFFF))
