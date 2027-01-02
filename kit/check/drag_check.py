"""Moving and sizing the shared window by its page: a real window on a hidden desktop of its own, pressed with window messages.
The real mouse is only looked at. Run under the lock: python check/drag_check.py (about 20 seconds)."""
import ctypes
import os
import sys
import threading
import time
from ctypes import wintypes as W
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), "D:/claude/overarch/tests"]
sys.dont_write_bytecode = True
import hidden  # noqa: E402
import shell_check as sc  # noqa: E402
from shell_check import check, suitewin, wait  # noqa: E402

os.environ["OVERARCH_SHELL"] = str(sc.SHARED)
os.environ["TESTS_SILENT"] = "1"
u, k = ctypes.WinDLL("user32", use_last_error=True), ctypes.WinDLL("kernel32")
u.OpenInputDesktop.restype = W.HANDLE
u.PostMessageW.argtypes = u.SendMessageW.argtypes = [W.HWND, W.UINT, W.WPARAM, W.LPARAM]
MOVE, DOWN, UP = 0x0200, 0x0201, 0x0202
STRIPS = {"move": "left:60px;right:60px;top:0", "nw": "left:0;width:60px;top:0", "ne": "right:0;width:60px;top:0", "n": "left:0;right:0;top:60px"}
PAGE = ("<!doctype html><meta charset=utf-8><title>t</title><style>div{position:fixed;height:60px}</style><button style='position:fixed;top:200px;left:200px;width:200px;height:80px' "
        "onclick='clicks++'>b</button>" + "".join(f"<div data-e={e} style='{s}'></div>" for e, s in STRIPS.items()) + "<script>window.seen=window.clicks=0;"
        "addEventListener('mousemove',()=>seen++);for(const d of document.querySelectorAll('div'))d.onpointerdown=()=>pywebview.api.win_drag(d.dataset.e)</script>")


class Gui(ctypes.Structure):
    _fields_ = [("cb", W.DWORD), ("flags", W.DWORD)] + [(n, W.HWND) for n in ("active", "focus", "capture", "menu", "moving", "caret")] + [("rc", W.RECT)]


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
            raise SystemExit("the window's key state can't be shared")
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


def main():
    d = sc.folder()
    me = sc.App(d)
    me.hidden = False  # shown, on the hidden desktop

    def drive():
        js, hand = me.shell.js, Hand(me.hwnd)
        check("the page takes the mouse", wait(lambda: u.PostMessageW(me.hwnd, MOVE, 0, 300 << 16 | 20) and js("seen") > 0, 10))  # Chromium drops it until the page is drawn
        wide = js("innerWidth")
        for name, x, y in (("the title bar moves the window", 300, 20), ("and again", 300, 25), ("the left corner sizes it", 9, 9),
                           ("the right corner sizes it", wide - 9, 9), ("the top edge sizes it", 300, 80)):
            hand.press(x, y)
            check(name, wait(hand.moving, 3))
            hand.release()
            check("  and ends with the button", wait(lambda: not hand.moving(), 3))
        hand.slip = True
        hand.press(300, 20)
        time.sleep(1.5)
        check("let go too early: the window doesn't stick to the mouse", not hand.moving())
        hand.slip = False
        hand.release()
        me.shell.do("max")
        check("maximized", wait(lambda: u.IsZoomed(W.HWND(me.hwnd)), 5))
        hand.press(300, 20)
        check("the title bar of a maximized window moves it too", wait(hand.moving, 3))
        hand.release()
        check("  and ends with the button", wait(lambda: not hand.moving(), 3))
        hand.press(300, 240, (0, 0))
        u.PostMessageW(me.hwnd, UP, 0, 240 << 16 | 300)
        check("a button takes the next click", wait(lambda: js("clicks") == 1, 5), js("clicks"))
        hand.release()
        me.shell.post("close")
    me.show(drive, html=PAGE)
    check("nothing in the log", not me.logs, me.logs)
    sc.clean(d)
    print(f"{len(sc.bad)} failed" if sc.bad else "all ok")
    return 1 if sc.bad else 0


if __name__ == "__main__":
    sys.exit(main() if "--here" in sys.argv else hidden.run(Path(__file__).resolve(), seconds=180))
