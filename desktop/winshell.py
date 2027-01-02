'Control Hub:'
from __future__ import annotations

import collections
import ctypes
import itertools
import os
import re
import sys
import threading
import time
import traceback
import unicodedata
from ctypes import wintypes as W

SESSION_ID = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
TITLE_MAX, TEXT_MAX = 63, 255      # UTF-16 units that fit into szInfoTitle and szInfo
TIP_MAX = 127
NOTICE_GAP = 60.0                  # seconds between two notices
BADGE_MAX = 9                      # above it "9+"
BADGE_RED, BADGE_INK = 0xFFD1343A, 0xFFFFFFFF  # white on it: 4.9 to 1
MENU = ((1, "Open"), (2, "Mini window"), (0, ""), (3, "Close window"))
M_OPEN, M_MINI, M_CLOSE = 1, 2, 3
WM_TRAY = 0x8000 + 0x71            # Explorer's messages about the icon
WM_CALL = 0x8000 + 0x72            # work for the thread
NIM_ADD, NIM_MODIFY, NIM_DELETE, NIM_SETVERSION = 0, 1, 2, 4
NIF_MESSAGE, NIF_ICON, NIF_TIP, NIF_INFO, NIF_SHOWTIP = 1, 2, 4, 0x10, 0x80
NIIF_USER, NIIF_LARGE_ICON, NIIF_RESPECT_QUIET_TIME = 4, 0x20, 0x80
NIN_SELECT, NIN_KEYSELECT, NIN_BALLOONUSERCLICK = 0x400, 0x401, 0x405
T_NOTICE, T_ADD = 1, 2             # timers


# ---- pure parts --------------------------------------------------------------------------------------------------------
def _units(s: str) -> int:
    return len(s) + sum(ord(c) > 0xFFFF for c in s)


def clean(text, cap: int) -> str:
    """One line of plain text of at most cap UTF-16 units: line breaks and control characters become a space, invisible
    formatting (direction overrides, zero-width) and half characters go, runs of spaces become one."""
    out = []
    for ch in str(text):
        cat = unicodedata.category(ch)
        if cat in ("Cc", "Zl", "Zp", "Zs"):
            out.append(" ")
        elif cat[0] != "C":  # Cf, Cs, Co, Cn
            out.append(ch)
    s = " ".join("".join(out).split())
    if _units(s) <= cap:
        return s
    n, cut = 0, []
    for ch in s:
        n += _units(ch)
        if n > cap - 1:
            break
        cut.append(ch)
    return "".join(cut).rstrip() + "\u2026"


def badge_label(n: int) -> str:
    return "" if n <= 0 else str(n) if n <= BADGE_MAX else f"{BADGE_MAX}+"


def badge_alt(n: int) -> str:
    """What a screen reader says for the badge."""
    return "" if n <= 0 else "1 session needs you" if n == 1 else f"{n} sessions need you"


def fit_inside(rect, area) -> list:
    """rect moved (and, when it is larger, cut down) so that all of it lies in area."""
    l, t, r, b = rect
    al, at, ar, ab = area
    w, h = min(r - l, ar - al), min(b - t, ab - at)
    l, t = min(max(l, al), ar - w), min(max(t, at), ab - h)
    return [l, t, l + w, t + h]


class Notices:
    """When a notice is shown: at once, or a minute after the last one, merged into the newest; none in front."""

    def __init__(self, gap: float = NOTICE_GAP):
        self.gap, self.last, self.pending = gap, None, None

    def wait(self, now: float) -> float:
        return 0.0 if self.last is None else max(0.0, self.last + self.gap - now)

    def add(self, sid: str, title: str, text: str, now: float, front: bool):
        """("shown", notice), ("later", None) or ("front", None)."""
        if front:
            self.pending = None
            return "front", None
        ids = (self.pending or {}).get("ids", [])
        self.pending = {"id": sid, "title": title, "text": text, "ids": [x for x in ids if x != sid] + [sid]}
        got = self.due(now, front)
        return ("shown", got) if got else ("later", None)

    def due(self, now: float, front: bool):
        'The notice to show now, or None.'
        if front:
            self.pending = None
        p = self.pending
        if p is None or self.wait(now) > 0:
            return None
        self.pending, self.last = None, now
        return {"id": p["id"], **self.words(p)}

    @staticmethod
    def words(p: dict) -> dict:
        title, text, more = clean(p["title"], TITLE_MAX), "", len(p["ids"]) - 1
        tail = "" if more < 1 else " (and 1 more session)" if more == 1 else f" (and {more} more sessions)"
        text = clean(p["text"], TEXT_MAX - len(tail))
        if not text:  # Windows shows no notice without a text
            title, text = "Relay", title or "A session needs you"
        return {"title": title or "Relay", "text": text + tail}


# ---- Win32 ---------------------------------------------------------------------------------------------------------------
class NOTIFYICONDATAW(ctypes.Structure):
    _fields_ = [("cbSize", W.DWORD), ("hWnd", W.HWND), ("uID", W.UINT), ("uFlags", W.UINT), ("uCallbackMessage", W.UINT),
                ("hIcon", W.HICON), ("szTip", W.WCHAR * 128), ("dwState", W.DWORD), ("dwStateMask", W.DWORD),
                ("szInfo", W.WCHAR * 256), ("uVersion", W.UINT), ("szInfoTitle", W.WCHAR * 64), ("dwInfoFlags", W.DWORD),
                ("guidItem", W.DWORD * 4), ("hBalloonIcon", W.HICON)]


def _api():
    """Private handles with full signatures (never the shared windll ones: other code sets its own there)."""
    a = getattr(_api, "ns", None)
    if a is not None:
        return a

    class NS:
        pass
    a, vp, ci = NS(), ctypes.c_void_p, ctypes.c_int
    a.WNDPROC = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, W.HWND, W.UINT, W.WPARAM, W.LPARAM)

    class WNDCLASSW(ctypes.Structure):
        _fields_ = [("style", W.UINT), ("lpfnWndProc", a.WNDPROC), ("cbClsExtra", ci), ("cbWndExtra", ci), ("hInstance", vp),
                    ("hIcon", vp), ("hCursor", vp), ("hbrBackground", vp), ("lpszMenuName", W.LPCWSTR), ("lpszClassName", W.LPCWSTR)]
    a.WNDCLASSW = WNDCLASSW
    u, k = ctypes.WinDLL("user32", use_last_error=True), ctypes.WinDLL("kernel32", use_last_error=True)
    s = ctypes.WinDLL("shell32", use_last_error=True)
    for lib, name, args, res in (
            (u, "RegisterClassW", [vp], W.ATOM),
            (u, "UnregisterClassW", [W.LPCWSTR, vp], W.BOOL),
            (u, "CreateWindowExW", [W.DWORD, W.LPCWSTR, W.LPCWSTR, W.DWORD, ci, ci, ci, ci, W.HWND, vp, vp, vp], W.HWND),
            (u, "DestroyWindow", [W.HWND], W.BOOL),
            (u, "DefWindowProcW", [W.HWND, W.UINT, W.WPARAM, W.LPARAM], ctypes.c_ssize_t),
            (u, "GetMessageW", [vp, W.HWND, W.UINT, W.UINT], ci),
            (u, "TranslateMessage", [vp], W.BOOL),
            (u, "DispatchMessageW", [vp], ctypes.c_ssize_t),
            (u, "PostMessageW", [W.HWND, W.UINT, W.WPARAM, W.LPARAM], W.BOOL),
            (u, "PostQuitMessage", [ci], None),
            (u, "SetTimer", [W.HWND, ctypes.c_size_t, W.UINT, vp], ctypes.c_size_t),
            (u, "KillTimer", [W.HWND, ctypes.c_size_t], W.BOOL),
            (u, "RegisterWindowMessageW", [W.LPCWSTR], W.UINT),
            (u, "ChangeWindowMessageFilterEx", [W.HWND, W.UINT, W.DWORD, vp], W.BOOL),
            (u, "LoadImageW", [vp, W.LPCWSTR, W.UINT, ci, ci, W.UINT], vp),
            (u, "DestroyIcon", [vp], W.BOOL),
            (u, "CreatePopupMenu", [], vp),
            (u, "AppendMenuW", [vp, W.UINT, ctypes.c_size_t, W.LPCWSTR], W.BOOL),
            (u, "SetMenuDefaultItem", [vp, W.UINT, W.UINT], W.BOOL),
            (u, "GetMenuItemCount", [vp], ci),
            (u, "GetMenuItemID", [vp, ci], W.UINT),
            (u, "GetMenuStringW", [vp, W.UINT, W.LPWSTR, ci, W.UINT], ci),
            (u, "GetMenuState", [vp, W.UINT, W.UINT], W.UINT),
            (u, "DestroyMenu", [vp], W.BOOL),
            (u, "EndMenu", [], W.BOOL),
            (u, "TrackPopupMenuEx", [vp, W.UINT, ci, ci, W.HWND, vp], ci),
            (u, "SetForegroundWindow", [W.HWND], W.BOOL),
            (u, "GetForegroundWindow", [], W.HWND),
            (u, "GetAncestor", [W.HWND, W.UINT], W.HWND),
            (u, "IsIconic", [W.HWND], W.BOOL),
            (u, "GetSystemMetrics", [ci], ci),
            (u, "GetSystemMetricsForDpi", [ci, W.UINT], ci),
            (u, "MonitorFromWindow", [W.HWND, W.DWORD], vp),
            (u, "MonitorFromPoint", [W.POINT, W.DWORD], vp),
            (u, "SetThreadDpiAwarenessContext", [vp], vp),
            (k, "GetModuleHandleW", [W.LPCWSTR], vp),
            (k, "OpenThread", [W.DWORD, W.BOOL, W.DWORD], W.HANDLE),
            (k, "WaitForSingleObject", [W.HANDLE, W.DWORD], W.DWORD),
            (k, "CloseHandle", [W.HANDLE], W.BOOL),
            (s, "Shell_NotifyIconW", [W.DWORD, vp], W.BOOL)):
        f = getattr(lib, name)
        f.argtypes, f.restype = args, res
    a.shcore = ctypes.WinDLL("shcore")
    a.shcore.GetDpiForMonitor.argtypes = [vp, ci, vp, vp]
    a.shcore.GetDpiForMonitor.restype = ctypes.c_long
    a.u, a.k, a.s = u, k, s
    _api.ns = a
    return a


def message(name: str) -> int:
    """The number of a registered window message ("TaskbarCreated", "TaskbarButtonCreated")."""
    return int(_api().u.RegisterWindowMessageW(name))


def let_through(hwnd: int, msg: int) -> None:
    """Explorer may send msg to hwnd also when this app runs as administrator."""
    _api().u.ChangeWindowMessageFilterEx(hwnd, msg, 1, None)  # MSGFLT_ALLOW


def small_px(hwnd: int = 0) -> int:
    """The size of a small icon in the taskbar: at the scaling of the main display, or of hwnd's display if that is
    larger. For a per-monitor-aware thread (the shell's own); elsewhere every display reports the system's scaling."""
    a, dpis = _api(), []
    for m in (a.u.MonitorFromPoint(W.POINT(0, 0), 1), a.u.MonitorFromWindow(hwnd, 2) if hwnd else None):
        x, y = W.UINT(0), W.UINT(0)
        if m and a.shcore.GetDpiForMonitor(m, 0, ctypes.byref(x), ctypes.byref(y)) == 0:
            dpis.append(int(x.value))
    return max(16, int(a.u.GetSystemMetricsForDpi(49, max(dpis or [96]))))  # SM_CXSMICON


# ---- the badge's picture (GDI+) ------------------------------------------------------------------------------------------
class _RectF(ctypes.Structure):
    _fields_ = [(n, ctypes.c_float) for n in ("x", "y", "w", "h")]


def _gdip():
    g = getattr(_gdip, "dll", None)
    if g is None:
        class Input(ctypes.Structure):
            _fields_ = [("version", W.UINT), ("callback", ctypes.c_void_p), ("noThread", W.BOOL), ("noCodecs", W.BOOL)]
        g = ctypes.WinDLL("gdiplus")
        vp, f, ci = ctypes.c_void_p, ctypes.c_float, ctypes.c_int
        for name, args in (("GdipCreateBitmapFromScan0", [ci, ci, ci, ci, vp, vp]), ("GdipGetImageGraphicsContext", [vp, vp]),
                           ("GdipSetSmoothingMode", [vp, ci]), ("GdipSetPixelOffsetMode", [vp, ci]),
                           ("GdipCreateSolidFill", [W.DWORD, vp]), ("GdipFillEllipse", [vp, vp, f, f, f, f]),
                           ("GdipCreatePath", [ci, vp]), ("GdipCreateFontFamilyFromName", [W.LPCWSTR, vp, vp]),
                           ("GdipNewPrivateFontCollection", [vp]), ("GdipPrivateAddFontFile", [vp, W.LPCWSTR]),
                           ("GdipAddPathString", [vp, W.LPCWSTR, ci, vp, ci, f, vp, vp]), ("GdipFlattenPath", [vp, vp, f]),
                           ("GdipGetPathWorldBounds", [vp, vp, vp, vp]), ("GdipCreateMatrix2", [f, f, f, f, f, f, vp]),
                           ("GdipTransformPath", [vp, vp]), ("GdipFillPath", [vp, vp, vp]),
                           ("GdipCreateHICONFromBitmap", [vp, vp]), ("GdipBitmapGetPixel", [vp, ci, ci, vp]),
                           ("GdipDeleteMatrix", [vp]), ("GdipDeletePath", [vp]), ("GdipDeleteBrush", [vp]),
                           ("GdipDeleteFontFamily", [vp]), ("GdipDeleteGraphics", [vp]), ("GdipDisposeImage", [vp]),
                           ("GdiplusStartup", [vp, vp, vp])):
            fn = getattr(g, name)
            fn.argtypes, fn.restype = args, ci
        token = ctypes.c_size_t(0)
        if g.GdiplusStartup(ctypes.byref(token), ctypes.byref(Input(1, None, 0, 0)), None):
            raise OSError("GDI+ did not start")
        _gdip.dll = g
    return g


def _badge_font(g):
    """A font collection with the badge's one font in it. Asked by name alone, GDI+ first reads every font on the PC: 1.9 s with
    1,700 of them, in which the tray's thread can't end. None: Windows' own file is not there, all fonts are asked."""
    if not hasattr(_badge_font, "of"):
        some = ctypes.c_void_p()
        folder = ctypes.create_unicode_buffer(260)
        _api().k.GetWindowsDirectoryW(folder, 260)
        bad = (g.GdipNewPrivateFontCollection(ctypes.byref(some))
               or g.GdipPrivateAddFontFile(some, os.path.join(folder.value, "Fonts", "segoeuib.ttf")))  # Segoe UI, bold
        _badge_font.of = None if bad else some
    return _badge_font.of


def draw_badge(label: str, px: int, pixels: bool = False):
    """The badge as an icon handle (the caller destroys it), px by px: a red disc, the label in it as large as it stays
    readable, its box on whole pixels. pixels=True: the ARGB rows instead (for the tests)."""
    g = _gdip()
    made = []

    def ok(status):
        if status:
            raise OSError(f"GDI+ status {status}")

    def new(create, delete, *args):
        p = ctypes.c_void_p()
        ok(create(*args, ctypes.byref(p)))
        made.append((delete, p))
        return p
    try:
        bmp = new(g.GdipCreateBitmapFromScan0, g.GdipDisposeImage, px, px, 0, 0x0026200A, None)  # 32bppARGB
        gr = new(g.GdipGetImageGraphicsContext, g.GdipDeleteGraphics, bmp)
        ok(g.GdipSetSmoothingMode(gr, 4))    # AntiAlias
        ok(g.GdipSetPixelOffsetMode(gr, 4))  # Half: whole numbers are pixel edges
        red = new(g.GdipCreateSolidFill, g.GdipDeleteBrush, BADGE_RED)
        ink = new(g.GdipCreateSolidFill, g.GdipDeleteBrush, BADGE_INK)
        ok(g.GdipFillEllipse(gr, red, 0, 0, px, px))
        path = new(g.GdipCreatePath, g.GdipDeletePath, 0)
        family = new(g.GdipCreateFontFamilyFromName, g.GdipDeleteFontFamily, "Segoe UI", _badge_font(g))
        ok(g.GdipAddPathString(path, label, len(label), family, 1, 100.0, ctypes.byref(_RectF(0, 0, 0, 0)), None))  # bold
        ok(g.GdipFlattenPath(path, None, 0.1))
        b = _RectF()
        ok(g.GdipGetPathWorldBounds(path, ctypes.byref(b), None, None))
        high = max(1, round(px * 0.62))
        scale = min(high / b.h, px * 0.76 / b.w)
        high = max(1, round(b.h * scale))  # whole pixels, so the flat edges of the digits are sharp
        scale = high / b.h
        left, top = (px - b.w * scale) / 2, (px - high) // 2
        m = new(g.GdipCreateMatrix2, g.GdipDeleteMatrix, scale, 0, 0, scale, left - b.x * scale, top - b.y * scale)
        ok(g.GdipTransformPath(path, m))
        ok(g.GdipFillPath(gr, ink, path))
        if pixels:
            v, rows = W.DWORD(0), []
            for y in range(px):
                rows.append([])
                for x in range(px):
                    ok(g.GdipBitmapGetPixel(bmp, x, y, ctypes.byref(v)))
                    rows[-1].append(int(v.value))
            return rows
        icon = ctypes.c_void_p()
        ok(g.GdipCreateHICONFromBitmap(bmp, ctypes.byref(icon)))
        return icon.value
    finally:
        for delete, p in reversed(made):
            delete(p)


def set_overlay(hwnd: int, icon, alt: str) -> bool:
    """ITaskbarList3::SetOverlayIcon (icon None: no badge). Windows keeps a copy of the picture."""
    ole = ctypes.WinDLL("ole32")
    guid = ctypes.c_ubyte * 16
    clsid, iid = guid(), guid()
    ole.CLSIDFromString(ctypes.c_wchar_p("{56FDF344-FD6D-11d0-958A-006097C9A090}"), clsid)  # TaskbarList
    ole.CLSIDFromString(ctypes.c_wchar_p("{EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF}"), iid)  # ITaskbarList3
    hr0 = ole.CoInitializeEx(None, 2)
    obj = ctypes.c_void_p()
    try:
        if ole.CoCreateInstance(clsid, None, 1, iid, ctypes.byref(obj)) or not obj.value:
            return False
        vt = ctypes.cast(ctypes.cast(obj, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p))
        call = lambda i, *types: ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, *types)(vt[i])  # noqa: E731
        try:
            return (call(3)(obj) == 0  # HrInit
                    and call(18, W.HWND, ctypes.c_void_p, W.LPCWSTR)(obj, hwnd, icon, alt or None) == 0)
        finally:
            call(2)(obj)
    finally:
        if hr0 in (0, 1):
            ole.CoUninitialize()


def build_menu(mini: bool):
    a = _api()
    m = a.u.CreatePopupMenu()
    for cmd, label in MENU:
        a.u.AppendMenuW(m, 0x800 if not cmd else (0x8 if cmd == M_MINI and mini else 0), cmd, label or None)  # separator, checked
    a.u.SetMenuDefaultItem(m, M_OPEN, 0)
    return m


def read_menu(m) -> list:
    a, out = _api(), []
    for i in range(a.u.GetMenuItemCount(m)):
        buf = ctypes.create_unicode_buffer(64)
        a.u.GetMenuStringW(m, i, buf, 64, 0x400)
        out.append([int(a.u.GetMenuItemID(m, i)), buf.value, bool(a.u.GetMenuState(m, i, 0x400) & 0x8)])
    return out


class Calls:
    def notify(self, op: int, nid: NOTIFYICONDATAW) -> bool:
        return bool(_api().s.Shell_NotifyIconW(op, ctypes.byref(nid)))

    def overlay(self, hwnd: int, icon, alt: str) -> bool:
        return set_overlay(hwnd, icon, alt)

    def front(self, hwnd: int) -> bool:
        """Is the app's window (or a dialog of it) the one in use?"""
        u = _api().u
        fg = u.GetForegroundWindow()
        return bool(fg and u.GetAncestor(fg, 3) == hwnd and not u.IsIconic(hwnd))  # GA_ROOTOWNER

    def track(self, menu, host: int, x: int, y: int) -> int:
        """Show the menu and wait for the choice (0: none). The host window takes the focus, as Windows wants for a
        tray menu (it would not close on a click elsewhere); the app's window stays where it is."""
        u = _api().u
        u.SetForegroundWindow(host)
        right = 0x8 if u.GetSystemMetrics(40) else 0  # SM_MENUDROPALIGNMENT -> TPM_RIGHTALIGN
        got = u.TrackPopupMenuEx(menu, 0x100 | 0x80 | 0x2 | 0x20 | right, x, y, host, None)  # RETURNCMD NONOTIFY RIGHTBUTTON BOTTOM
        u.PostMessageW(host, 0, 0, 0)
        return int(got)


class FakeCalls(Calls):
    """The self-test's: writes down what would have been shown. overlay is real only on a hidden window, which has no
    taskbar button."""

    def __init__(self, real_overlay: bool = False):
        self.log: list = []
        self.in_front, self.choice, self.fail_adds, self.real_overlay = False, 0, 0, real_overlay
        self.icon_there = False

    def notify(self, op, nid):
        e = {"op": {0: "add", 1: "modify", 2: "delete", 4: "version"}[op], "flags": int(nid.uFlags), "tip": nid.szTip,
             "title": nid.szInfoTitle, "text": nid.szInfo, "icon": bool(nid.hIcon), "size": int(nid.cbSize)}
        if op == NIM_ADD and self.fail_adds > 0:
            self.fail_adds -= 1
            e["failed"] = True
            self.log.append(e)
            return False
        ok = not self.icon_there if op == NIM_ADD else self.icon_there  # as Explorer answers
        if op in (NIM_ADD, NIM_DELETE):
            self.icon_there = op == NIM_ADD
        self.log.append(e)
        return ok

    def overlay(self, hwnd, icon, alt):
        e = {"op": "overlay", "icon": bool(icon), "alt": alt}
        if self.real_overlay:
            e["real"] = set_overlay(hwnd, icon, alt)
        self.log.append(e)
        return True

    def front(self, hwnd):
        return self.in_front

    def track(self, menu, host, x, y):
        self.log.append({"op": "menu", "items": read_menu(menu), "at": [x, y]})
        return self.choice

    def of(self, op: str) -> list:
        return [e for e in list(self.log) if e["op"] == op]


# ---- the thread ------------------------------------------------------------------------------------------------------------
_NUMBER = itertools.count(1)  # one class name for each Shell of this process


class Shell:
    """hwnd: the app's window. act(what, session id or None): "open", "mini", "close"; is_mini(): the menu's tick.
    act runs on this thread and must not wait. Every public method may be called from any thread and never raises."""

    def __init__(self, hwnd: int, icon_file: str, act, is_mini=lambda: False, calls: Calls | None = None, log=lambda *a: None,
                 title: str = "Relay", gap: float = NOTICE_GAP):
        self.hwnd, self.icon_file, self.act, self.is_mini = hwnd, icon_file, act, is_mini
        self.calls, self.log, self.title = calls or Calls(), log, title
        self.cls, self.registered = f"ControlHubShell{next(_NUMBER)}", False
        self.notices = Notices(gap)
        self.n, self.host, self.added, self.closed = 0, 0, False, False
        self.shown_id = None      # the session of the notice shown last: a click on it opens this one
        self.badge_px = 0
        self.icons: dict = {}     # size -> icon handle
        self.tries = 0
        self.lock = threading.Lock()
        self.jobs: collections.deque = collections.deque()
        self.ready, self.gone = threading.Event(), threading.Event()
        self.created = message("TaskbarCreated")
        self.thread = threading.Thread(target=self._run, name="hub-shell", daemon=True)
        self.thread.start()
        self.handle = _api().k.OpenThread(0x00100000, False, self.thread.native_id)  # SYNCHRONIZE, for close() alone
        self.ending = threading.Lock()

    # any thread
    def badge(self, n: int) -> None:
        with self.lock:
            if n == self.n:
                return
            self.n = n
        self._do(self._badge_now)

    def again(self) -> None:
        """Windows made a new taskbar button for the window: it has no badge yet."""
        self._do(self._badge_now)

    def notice(self, sid: str, title: str, text: str) -> str:
        """"shown", "later" (within a minute of the last one) or "front" (none: the window is in front)."""
        front = self.calls.front(self.hwnd)
        with self.lock:
            why, got = self.notices.add(sid, title, text, time.monotonic(), front)
        self._do((lambda: self._show(got)) if got else self._arm)
        return why

    def seen(self) -> None:
        """The window came to the front, or its page is gone: what waits is no longer news."""
        with self.lock:
            self.notices.pending = None

    def close(self, wait: float = 2.0) -> None:
        """The icon and the badge go, then the thread; returns when Windows has ended it, so the program may end too (Python's
        own join returns a moment too early for that: kit/suitewin.py and winmotion.py wait the same way). The icon is taken down
        from here if the thread is stuck."""
        if not self.closed:
            self.closed = True
            self._do(self._end, last=True)
        if threading.current_thread() is self.thread:
            return
        k = _api().k
        with self.ending:
            if self.handle:
                if k.WaitForSingleObject(self.handle, int(wait * 1000)):
                    self._delete()
                    self.log(f"the tray's thread has not ended after {wait:g} s, it is in: {self._where()}")
                    return  # the handle stays: a later call can wait for it again
                k.CloseHandle(self.handle)
                self.handle = None

    def _where(self) -> str:
        """The functions the thread is in, the innermost last."""
        f = sys._current_frames().get(self.thread.ident)
        return " > ".join(f"{x.name}:{x.lineno}" for x in traceback.extract_stack(f)[-4:]) if f else "Windows, its Python part is over"

    def _do(self, fn, last: bool = False) -> None:
        if self.closed and not last:
            return
        self.jobs.append(fn)
        if self.host:
            _api().u.PostMessageW(self.host, WM_CALL, 0, 0)

    # the thread
    def _run(self) -> None:
        a = _api()
        try:
            a.u.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))  # per monitor: sharp icons and menu, true coordinates
            inst = a.k.GetModuleHandleW(None)
            proc = self._keep = a.WNDPROC(self._proc)
            wc = a.WNDCLASSW()
            wc.lpfnWndProc, wc.hInstance, wc.lpszClassName = proc, inst, self.cls
            if not a.u.RegisterClassW(ctypes.byref(wc)):
                raise OSError("tray window class not registered")
            self.registered = True
            self.host = int(a.u.CreateWindowExW(0x80, wc.lpszClassName, self.title, 0x80000000, 0, 0, 0, 0, None, None, inst, None) or 0)
            if not self.host:
                raise OSError("tray window not created")
            for m in (self.created, WM_TRAY):
                let_through(self.host, m)
            self._add()
            self._jobs()  # what was asked for before the window was there
            self.ready.set()
            msg = W.MSG()
            while not self.gone.is_set() and a.u.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
                a.u.TranslateMessage(ctypes.byref(msg))
                a.u.DispatchMessageW(ctypes.byref(msg))
        except Exception:
            self.log()
        finally:
            self._delete()
            self._drop_window()
            self.ready.set()
            self.gone.set()

    def _jobs(self) -> None:
        while self.jobs:
            try:
                self.jobs.popleft()()
            except Exception:
                self.log()

    def _proc(self, h, msg, wp, lp):
        u = _api().u
        try:
            if msg == WM_CALL:
                self._jobs()
                return 0
            if msg == WM_TRAY:
                ev = lp & 0xFFFF
                if ev in (NIN_SELECT, NIN_KEYSELECT):
                    self.act("open", None)
                elif ev == NIN_BALLOONUSERCLICK:
                    self.act("open", self.shown_id)
                elif ev == 0x007B:  # WM_CONTEXTMENU
                    self._menu(ctypes.c_short(wp & 0xFFFF).value, ctypes.c_short((wp >> 16) & 0xFFFF).value)
                return 0
            if msg == 0x0113:  # WM_TIMER
                u.KillTimer(h, wp)
                if wp == T_NOTICE:
                    self._due()
                elif wp == T_ADD and not self.added:
                    self._add()
                return 0
            if msg == self.created:  # Explorer started again: its icons are gone
                self.added, self.tries = False, 0
                self._add()
                self._badge_now()
            elif msg == 0x007E:  # WM_DISPLAYCHANGE: another scaling, perhaps
                if self.added:
                    self._send(NIM_MODIFY, NIF_ICON)
                if self.n and small_px(self.hwnd) != self.badge_px:
                    self._badge_now()
            elif msg == 0x0016 and wp:  # WM_ENDSESSION
                self._delete()
        except Exception:
            self.log()
        return u.DefWindowProcW(h, msg, wp, lp)

    def _icon(self, px: int):
        if px not in self.icons:
            self.icons[px] = _api().u.LoadImageW(None, self.icon_file, 1, px, px, 0x10)  # IMAGE_ICON, LR_LOADFROMFILE
        return self.icons[px]

    def _send(self, op: int, flags: int = 0, title: str = "", text: str = "") -> bool:
        d = NOTIFYICONDATAW()
        d.cbSize, d.hWnd, d.uID, d.uFlags = ctypes.sizeof(d), self.host, 1, flags
        if flags & NIF_MESSAGE:
            d.uCallbackMessage = WM_TRAY
        if flags & NIF_ICON:
            d.hIcon = self._icon(small_px())
        if flags & NIF_TIP:
            alt = badge_alt(self.n)
            d.szTip = clean(self.title + (f": {alt}" if alt else ""), TIP_MAX)
        if flags & NIF_INFO:
            d.szInfoTitle, d.szInfo = title, text
            d.dwInfoFlags = NIIF_USER | NIIF_LARGE_ICON | NIIF_RESPECT_QUIET_TIME
            d.hBalloonIcon = self._icon(2 * small_px())
        if op == NIM_SETVERSION:
            d.uVersion = 4
        return self.calls.notify(op, d)

    def _add(self) -> None:
        flags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP
        # refused, but the icon can be changed: it is still there ("TaskbarCreated" also comes when the scaling changes)
        self.added = self._send(NIM_ADD, flags) or self._send(NIM_MODIFY, flags)
        if self.added:
            self._send(NIM_SETVERSION)
        elif self.tries < 30:  # Explorer busy or not there yet: again in 2 s, for a minute (its restart asks too)
            self.tries += 1
            _api().u.SetTimer(self.host, T_ADD, 2000, None)

    def _delete(self) -> None:
        if self.added:
            self.added = False
            try:
                self._send(NIM_DELETE)
            except Exception:
                self.log()

    def _drop_window(self) -> None:
        """The thread's window, if it is still there, and its class. A class that stays keeps the address of _proc after _proc is
        freed: no later Shell may meet it, so each has a class name of its own (_NUMBER)."""
        u = _api().u
        try:
            if self.host:
                u.DestroyWindow(self.host)
                self.host = 0
            if self.registered:
                self.registered = False
                if not u.UnregisterClassW(self.cls, _api().k.GetModuleHandleW(None)):
                    self.log(f"the tray's window class {self.cls} stays registered (error {ctypes.get_last_error()})")
        except Exception:
            self.log()

    def _badge_now(self) -> None:
        with self.lock:
            n = self.n
        icon = None
        try:
            if n > 0:
                self.badge_px = small_px(self.hwnd)
                icon = draw_badge(badge_label(n), self.badge_px)
            if not self.calls.overlay(self.hwnd, icon, badge_alt(n)):
                self.log("taskbar badge refused")
        finally:
            if icon:
                _api().u.DestroyIcon(icon)
        if self.added:
            self._send(NIM_MODIFY, NIF_TIP | NIF_SHOWTIP)

    def _show(self, got: dict) -> None:
        if not self.added:
            self._add()
        self.shown_id = got["id"]
        if not self._send(NIM_MODIFY, NIF_INFO | NIF_TIP | NIF_SHOWTIP, got["title"], got["text"]):
            self.log("Windows did not take the notice")

    def _arm(self) -> None:
        with self.lock:
            left = self.notices.wait(time.monotonic()) if self.notices.pending else None
        if left is not None:
            _api().u.SetTimer(self.host, T_NOTICE, max(10, int(left * 1000) + 10), None)

    def _due(self) -> None:
        front = self.calls.front(self.hwnd)
        with self.lock:
            got = self.notices.due(time.monotonic(), front)
        if got:
            self._show(got)
        else:
            self._arm()

    def _menu(self, x: int, y: int) -> None:
        m = build_menu(bool(self.is_mini()))
        try:
            got = self.calls.track(m, self.host, x, y)
        finally:
            _api().u.DestroyMenu(m)
        what = {M_OPEN: "open", M_MINI: "mini", M_CLOSE: "close"}.get(got)
        if what and not self.closed:
            self.act(what, None)

    def _end(self) -> None:
        u = _api().u
        u.EndMenu()
        self._delete()
        if self.n:
            self.n = 0
            self.calls.overlay(self.hwnd, None, "")
        for i in self.icons.values():
            if i:
                u.DestroyIcon(i)
        self.icons.clear()
        u.DestroyWindow(self.host)
        self.host = 0
        self.gone.set()
        u.PostQuitMessage(0)
