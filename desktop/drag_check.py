"""Relay's own window is moved by its title bar and sized by its corners, the mini window too: the real window with a hub of its own
(spare port, temp data) on a hidden desktop, pressed with window messages. The real mouse is only looked at.
python desktop/drag_check.py   (about a minute; not beside the self-test, which uses the same port)"""
import ctypes
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from ctypes import wintypes as W
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.dont_write_bytecode = True
import hub_app  # noqa: E402
import selftest  # noqa: E402
from kit import suitewin  # noqa: E402

u, k = ctypes.WinDLL("user32", use_last_error=True), ctypes.WinDLL("kernel32", use_last_error=True)
u.OpenInputDesktop.restype = u.CreateDesktopW.restype = W.HANDLE
u.PostMessageW.argtypes = u.SendMessageW.argtypes = [W.HWND, W.UINT, W.WPARAM, W.LPARAM]
MOVE, DOWN, UP = 0x0200, 0x0201, 0x0202
bad, ANSWERS = [], []


class Gui(ctypes.Structure):
    _fields_ = [("cb", W.DWORD), ("flags", W.DWORD)] + [(n, W.HWND) for n in ("active", "focus", "capture", "menu", "moving", "caret")] + [("rc", W.RECT)]


class Startup(ctypes.Structure):
    _fields_ = [("cb", W.DWORD), ("r1", W.LPWSTR), ("desktop", W.LPWSTR), ("title", W.LPWSTR), ("n", W.DWORD * 7), ("flags", W.DWORD),
                ("show", W.WORD), ("r2", W.WORD), ("r3", ctypes.c_void_p), ("h", W.HANDLE * 3)]


class Info(ctypes.Structure):
    _fields_ = [("process", W.HANDLE), ("thread", W.HANDLE), ("pid", W.DWORD), ("tid", W.DWORD)]


def check(name, ok, more=""):
    print(("ok    " if ok else "FAIL  ") + name + (f"  {more}" if more != "" and not ok else ""), flush=True)
    if not ok:
        bad.append(name)


def pointer():
    """Where the real mouse is: only a thread on the person's own desktop may ask."""
    p = W.POINT()

    def ask():
        u.SetThreadDesktop(W.HANDLE(u.OpenInputDesktop(0, False, 0x0081)))
        u.GetCursorPos(ctypes.byref(p))
    t = threading.Thread(target=ask)
    t.start()
    t.join()
    return p.x, p.y


class Hand:
    """The left button, as the window's program and win_drag see it."""

    def __init__(self, hwnd):
        self.h, self.down, self.slip = hwnd, False, False
        u.PeekMessageW(ctypes.byref(W.MSG()), None, 0, 0, 0)  # this thread gets its message queue
        self.tid = u.GetWindowThreadProcessId(W.HWND(hwnd), None)
        if not u.AttachThreadInput(k.GetCurrentThreadId(), self.tid, True):
            raise RuntimeError("the window's key state can't be shared")
        suitewin._u.GetAsyncKeyState = lambda key: -0x8000 if self.down else 0
        suitewin._u.GetCursorPos = self.at

    def at(self, ref):
        ref._obj.x, ref._obj.y = pointer()
        if self.slip:
            self.button(False)  # let go at the last moment, and the window has heard it
            u.SendMessageW(self.h, UP, 0, 0)
        return 1

    def button(self, on):
        keys = (ctypes.c_ubyte * 256)()
        u.GetKeyboardState(keys)
        keys[1] = 0x80 if on else 0
        u.SetKeyboardState(keys)
        self.down = on

    def press(self, x, y, by=(6, 4)):
        self.button(True)
        u.PostMessageW(self.h, DOWN, 1, y << 16 | x)
        time.sleep(0.1)
        u.PostMessageW(self.h, MOVE, 1, y + by[1] << 16 | x + by[0])

    def release(self):
        self.button(False)
        u.PostMessageW(self.h, UP, 0, 0)

    def moving(self):
        """Is Windows moving or sizing the window right now?"""
        g = Gui(cb=ctypes.sizeof(Gui))
        return bool(u.GetGUIThreadInfo(self.tid, ctypes.byref(g)) and g.flags & 2)


def each(win, hand, what, places):
    """Every place starts a move or a sizing with the button held, which ends with the button."""
    for name, x, y in places:
        hand.press(x, y)
        there = "(()=>{const n=document.elementFromPoint(%d,%d);return n?n.tagName+'.'+n.className:''})()" % (x, y)
        moves = selftest._wait(hand.moving, 3)
        check(f"{what}: {name}", moves, [win.run_js(there), ANSWERS[-2:]])
        hand.release()
        check("  and ends with the button", selftest._wait(lambda: not hand.moving(), 3))


def frame(win, places):
    """Closer to the edge than the page's own grips Windows sizes the window itself: what it says is there."""
    for name, x, y, part in places:
        p = W.POINT(x, y)
        u.ClientToScreen(W.HWND(win.hwnd), ctypes.byref(p))
        got = u.SendMessageW(win.hwnd, 0x0084, 0, (p.y & 0xFFFF) << 16 | p.x & 0xFFFF)  # WM_NCHITTEST
        check(f"Windows itself sizes at {name}", got == part, got)


def drive(win, hs):
    js, wait, api = win.run_js, selftest._wait, selftest.Api()
    try:
        check("the page is there", wait(lambda: js("location.pathname==='/usage.html'&&document.readyState==='complete'&&!!document.querySelector('.rz.nw')"), 30))
        check("the other tabs are loaded ahead", wait(lambda: js("!!window.__hubMotion&&Object.values(__hubMotion.views().ready).every(x=>x==='ready')"), 30))
        hand = Hand(win.hwnd)
        js("window.seen=0;addEventListener('mousemove',()=>seen++);0")
        check("the page takes the mouse", wait(lambda: u.PostMessageW(win.hwnd, MOVE, 0, 300 << 16 | 20) and (js("seen") or 0) > 0, 10))  # Chromium drops it until the page is drawn
        wide = js("innerWidth")
        each(win, hand, "the window", (("the title bar moves it", 120, 20), ("and again", 200, 24), ("the left corner sizes it", 7, 8),
                                       ("the right corner sizes it", wide - 7, 8)))
        frame(win, (("the top edge", 300, 1, 12), ("the left corner", 2, 2, 13), ("the right corner", wide - 2, 2, 14)))
        hand.slip = True
        hand.press(120, 20)
        time.sleep(1.5)
        check("let go too early: the window doesn't stick to the mouse", not hand.moving())
        hand.slip = False
        hand.release()
        api.win_zoom()
        check("maximized", wait(lambda: u.IsZoomed(W.HWND(win.hwnd)) and not win.full.hidden, 5))
        hand.press(120, 20)
        check("the title bar of the maximized window moves it too", wait(hand.moving, 3))
        hand.release()
        check("  and ends with the button", wait(lambda: not hand.moving(), 3))
        js("window.n=0;document.querySelector('#gear').addEventListener('click',()=>n++);0")
        x, y = json.loads(js("(()=>{const r=document.querySelector('#gear').getBoundingClientRect();return JSON.stringify([r.left+r.width/2|0,r.top+r.height/2|0])})()"))
        hand.press(x, y, (0, 0))
        u.PostMessageW(win.hwnd, UP, 0, y << 16 | x)
        check("a button takes the next click", wait(lambda: js("n") == 1, 5), js("n"))
        hand.release()
        api.win_mini(True)
        check("the mini window is there", wait(lambda: hub_app._MINI["on"] and not win.full.hidden and js("!!document.querySelector('dialog.mini[open]')"), 10))
        x, y = json.loads(js("(()=>{const r=document.querySelector('.mini-c').getBoundingClientRect();return JSON.stringify([r.left+4|0,r.top+r.height/2|0])})()"))
        each(win, hand, "the mini window", (("its head moves it", x, y), ("its left corner sizes it", 7, 8)))
        frame(win, (("the mini window's top edge", 100, 1, 12),))
    except Exception:
        check("the run itself", False, traceback.format_exc()[-1200:])
    finally:
        win.shell.post("close")


def here():
    if selftest._listening(hub_app.SELFTEST_PORT):
        print(f"port {hub_app.SELFTEST_PORT} is in use; not touching it")
        return 2
    tmp, hs, end = Path(tempfile.mkdtemp(prefix="control-hub-drag-")), None, {}
    selftest._selftest_paths(tmp, "DragCheck")
    hub_app._CFG["hooks"] = {"done": drive}
    real = suitewin.WinApi.win_drag
    suitewin.WinApi.win_drag = lambda self, edge: ANSWERS.append((edge, real(self, edge))) or ANSWERS[-1][1]
    try:
        hs = hub_app._hub_side()
        selftest._JOB[:] = [hs.Job()]
        check("ends cleanly", hub_app.run_app() in (0, None))
    finally:
        selftest._stop_all(hs, end)
        check("its hub is gone", not selftest._listening(hub_app.SELFTEST_PORT) and not end["leftOver"], end)
        log = Path(hub_app._CFG["log"])
        check("nothing in the log", not log.exists(), log.exists() and log.read_text(encoding="utf-8")[-800:])
        for _ in range(60):  # the window program lets go of its last files a moment after it ended
            shutil.rmtree(tmp, ignore_errors=True)
            if not tmp.exists():
                break
            time.sleep(0.25)
        check("the temp folder is gone", not tmp.exists())
    print(f"{len(bad)} failed" if bad else "all ok")
    return 1 if bad else 0


def on_hidden_desktop(seconds=180):
    """This file once more on a desktop of its own, so no window shows on the person's screen."""
    name = f"relay-drag-{os.getpid()}"
    out = Path(tempfile.gettempdir()) / f"{name}.txt"
    if not u.CreateDesktopW(name, None, None, 0, 0x10000000, None):
        raise SystemExit("no hidden desktop")
    line = subprocess.list2cmdline([sys.executable, "-B", "-X", "utf8", "-u", str(Path(__file__).resolve()), "--here"])
    si, pi = Startup(), Info()
    si.cb, si.desktop = ctypes.sizeof(si), "winsta0\\" + name
    if not k.CreateProcessW(None, ctypes.create_unicode_buffer(f'cmd.exe /d /s /c "{line} > "{out}" 2>&1"'), None, None, False, 0x08000000, None,
                            str(HERE), ctypes.byref(si), ctypes.byref(pi)):
        raise SystemExit(f"start failed: {ctypes.get_last_error()}")
    late = k.WaitForSingleObject(W.HANDLE(pi.process), seconds * 1000)
    if late:
        subprocess.run(["taskkill", "/PID", str(pi.pid), "/T", "/F"], capture_output=True, creationflags=0x08000000)  # started right above
    code = W.DWORD()
    k.GetExitCodeProcess(W.HANDLE(pi.process), ctypes.byref(code))
    print(out.read_text(encoding="utf-8", errors="replace"))
    out.unlink(missing_ok=True)
    return 1 if late else code.value


if __name__ == "__main__":
    sys.exit(here() if "--here" in sys.argv else on_hidden_desktop())
