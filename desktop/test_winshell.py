"Unit tests for winshell.py's pure parts (texts, the timing of notices, the badge's picture, the mini window's place), the bridge's argument list and hub_side.Job."
import ctypes
import os
import subprocess
import sys
import threading
import time
import unittest
from ctypes import wintypes as W
from unittest import mock
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import hub_app  # noqa: E402
import hub_side  # noqa: E402
import winshell as ws  # noqa: E402

A, B, C = (f"{i}1111111-2222-4333-8444-555555555555" for i in "abc")


class Text(unittest.TestCase):
    def test_one_clean_line(self):
        self.assertEqual(ws.clean(" a\r\n\tb\x00c\u2028d\x1b[1m\u202ee\u200bf\ud800 ", 99), "a b c d [1mef")

    def test_cut_by_utf16(self):
        self.assertEqual(ws.clean("abcdef", 6), "abcdef")
        self.assertEqual(ws.clean("abcdefg", 6), "abcde\u2026")
        s = ws.clean("\U0001f600" * 40, ws.TITLE_MAX)
        self.assertLessEqual(ws._units(s), ws.TITLE_MAX)
        d = ws.NOTIFYICONDATAW()
        d.szInfoTitle = s  # raises when it is too long
        self.assertEqual(d.szInfoTitle, s)

    def test_structure(self):
        self.assertEqual(ctypes.sizeof(ws.NOTIFYICONDATAW), 976)  # shellapi.h, 64 bit


class When(unittest.TestCase):
    def test_one_a_minute_merged(self):
        n = ws.Notices()
        self.assertEqual(n.gap, 60)
        why, got = n.add(A, "a", "x", 100, False)
        self.assertEqual((why, got), ("shown", {"id": A, "title": "a", "text": "x"}))
        self.assertEqual(n.add(B, "b", "x", 101, False), ("later", None))
        self.assertEqual(n.add(A, "a", "y", 102, False), ("later", None))
        self.assertEqual(n.add(C, "c", "z", 103, False), ("later", None))
        self.assertIsNone(n.due(159.9, False))
        self.assertEqual(n.due(160, False), {"id": C, "title": "c", "text": "z (and 2 more sessions)"})
        self.assertIsNone(n.due(500, False))
        self.assertEqual(n.add(A, "a", "x", 219, False)[0], "later")

    def test_same_session_again_is_not_more(self):
        n = ws.Notices()
        n.add(A, "a", "1", 0, False)
        n.add(B, "b", "1", 1, False)
        n.add(B, "b", "2", 2, False)
        self.assertEqual(n.due(60, False)["text"], "2")

    def test_nothing_in_front(self):
        n = ws.Notices()
        self.assertEqual(n.add(A, "a", "x", 0, True), ("front", None))
        n.add(A, "a", "x", 0, False)
        n.add(B, "b", "x", 1, False)
        self.assertIsNone(n.due(60, True))
        self.assertIsNone(n.due(61, False))  # it was seen, so it does not come later either

    def test_never_empty_or_too_long(self):
        self.assertEqual(ws.Notices.words({"title": "t", "text": "\n", "ids": [A]}), {"title": "Relay", "text": "t"})
        w = ws.Notices.words({"title": "\u200b", "text": "x" * 500, "ids": [A, B]})
        self.assertEqual(w["title"], "Relay")
        self.assertEqual(len(w["text"]), ws.TEXT_MAX)
        self.assertTrue(w["text"].endswith("\u2026 (and 1 more session)"))


class Badge(unittest.TestCase):
    def test_words(self):
        self.assertEqual([ws.badge_label(n) for n in (0, 1, 9, 10, 500)], ["", "1", "9", "9+", "9+"])
        self.assertEqual([ws.badge_alt(n) for n in (0, 1, 12)], ["", "1 session needs you", "12 sessions need you"])

    def test_drawn_at_each_size(self):
        for px in (16, 20, 24, 28, 32, 40, 48):
            seen = set()
            for label in (*"123456789", "9+"):
                rows = ws.draw_badge(label, px, pixels=True)
                seen.add(str(rows))
                self.assertEqual((len(rows), {len(r) for r in rows}), (px, {px}))
                self.assertEqual(rows[0][0] >> 24, 0, "the corner is clear")
                white = [(x, y) for y, r in enumerate(rows) for x, v in enumerate(r) if v >> 24 == 255 and v & 0xFF > 200]
                xs, ys = [x for x, _ in white], [y for _, y in white]
                self.assertGreater(len(white), px * px * 0.03, (label, px))
                for lo, hi in ((min(xs), max(xs)), (min(ys), max(ys))):  # in the middle, clear of the edge
                    self.assertLessEqual(abs(lo + hi + 1 - px), max(2, px * 0.12), (label, px))
                    self.assertGreaterEqual(lo, px * 0.08)
                self.assertGreaterEqual(max(ys) - min(ys) + 1, px * (0.35 if "+" in label else 0.5), (label, px))
            self.assertEqual(len(seen), 10, "every number looks different")

    def test_asks_only_its_own_font(self):
        """Asked by name alone, GDI+ reads every font on the PC first, and the tray's thread can't end meanwhile."""
        g, asked = ws._gdip(), []
        real = g.GdipCreateFontFamilyFromName

        def family(name, some, out):
            asked.append(bool(some))
            return real(name, some, out)
        with mock.patch.object(g, "GdipCreateFontFamilyFromName", family):
            own = ws.draw_badge("9+", 20, pixels=True)
            self.assertEqual(asked, [True])
            with mock.patch.object(ws, "_badge_font", lambda g: None):  # Windows' own file is not there
                self.assertEqual(ws.draw_badge("9+", 20, pixels=True), own)
        self.assertEqual(asked, [True, False])

    def test_is_an_icon(self):
        h = ws.draw_badge("3", 20)
        self.assertTrue(h)
        self.assertTrue(ws._api().u.DestroyIcon(h))


class Menu(unittest.TestCase):
    def test_only_these(self):
        for mini in (False, True):
            m = ws.build_menu(mini)
            self.assertEqual(ws.read_menu(m), [[1, "Open", False], [2, "Mini window", mini], [0, "", False], [3, "Close window", False]])
            ws._api().u.DestroyMenu(m)


class Place(unittest.TestCase):
    def test_fit_inside(self):
        area = (0, 0, 1920, 1040)
        self.assertEqual(ws.fit_inside([100, 100, 480, 260], area), [100, 100, 480, 260])
        self.assertEqual(ws.fit_inside([-50, -9, 330, 151], area), [0, 0, 380, 160])
        self.assertEqual(ws.fit_inside([1900, 1000, 2280, 1160], area), [1540, 880, 1920, 1040])
        self.assertEqual(ws.fit_inside([0, 0, 5000, 5000], area), [0, 0, 1920, 1040])
        self.assertEqual(ws.fit_inside([-3000, 10, -2620, 170], (-1920, 0, 0, 1080)), [-1920, 10, -1540, 170])


class Arguments(unittest.TestCase):
    def test_exact(self):
        ok = hub_app._args_ok
        for name, good, bad in (
                ("win_badge", ([0], [9999]), ([], [-1], [10000], [True], [1.0], ["1"], [None], [1, 1], {"n": 1})),
                ("win_mini", ([True], [False]), ([], [1], [0], ["true"], [None], [True, True])),
                ("win_notify", ([A, "t", ""], [A.upper(), "t" * 120, "x" * 500]),
                 ([], [A, "t"], [A, "", "x"], [A, "t" * 121, "x"], [A, "t", "x" * 501], [A + "\n", "t", "x"], [A[:-1], "t", "x"],
                  ["#" + A, "t", "x"], [A, "t", None], [A, 1, "x"], [[A], "t", "x"], [A, "t", "x", "y"]))):
            for a in good:
                self.assertTrue(ok(name, a), (name, a))
            for a in bad:
                self.assertFalse(ok(name, a), (name, a))
        self.assertEqual(len(hub_app.NAMES), 10)
        self.assertFalse(ok("win_stop", []))


def class_of(hwnd: int) -> str:
    buf = ctypes.create_unicode_buffer(256)
    ctypes.windll.user32.GetClassNameW(ctypes.c_void_p(hwnd), buf, 256)
    return buf.value


class Names(unittest.TestCase):
    def start(self, log) -> ws.Shell:
        sh = ws.Shell(0, "", lambda *a: None, lambda: False, ws.FakeCalls(), log, "Test")
        self.assertTrue(sh.ready.wait(5))
        return sh

    def test_no_shell_gets_the_class_name_of_an_earlier_one(self):
        seen = []
        with mock.patch.object(ws, "id", lambda _: 7, create=True):  # id() may give a number again once its object is gone
            for _ in range(20):
                sh = self.start(self.fail)
                seen.append(class_of(sh.host))
                sh.close(wait=10)
        self.assertEqual(len(set(seen)), 20, seen)

    def test_a_class_that_stays_is_logged_and_the_next_one_works(self):
        said, u = [], ws._api().u
        sh = self.start(lambda *a: said.append(a))
        name, inst = class_of(sh.host), ws._api().k.GetModuleHandleW(None)
        other = u.CreateWindowExW(0x80, name, "Test", 0x80000000, 0, 0, 0, 0, None, None, inst, None)  # a second window keeps the class
        self.assertTrue(other)
        sh.close(wait=10)
        try:
            self.assertEqual(len(said), 1, said)
            self.assertIn(name, said[0][0])
            self.assertIn("1412", said[0][0])
            self.start(self.fail).close(wait=10)
        finally:
            self.assertTrue(u.DestroyWindow(other))
            self.assertTrue(u.UnregisterClassW(name, inst))


class Close(unittest.TestCase):
    def test_close_returns_when_the_thread_has_ended_and_the_icon_is_gone(self):
        for i in range(20):  # its window is never shown and the taskbar calls are the stand-in's
            fake = ws.FakeCalls()
            sh = ws.Shell(0, "", lambda *a: None, lambda: False, fake, self.fail, "Test")
            self.assertTrue(sh.ready.wait(5))
            self.assertTrue(fake.icon_there)
            host = sh.host
            self.assertTrue(ctypes.windll.user32.IsWindow(ctypes.c_void_p(host)))
            name = class_of(host)
            sh.close(wait=10)
            self.assertEqual(sh.host, 0)
            self.assertFalse(ctypes.windll.user32.IsWindow(ctypes.c_void_p(host)))
            there = ws._api().u.GetClassInfoW(ctypes.c_void_p(ws._api().k.GetModuleHandleW(None)), name, ctypes.create_string_buffer(256))
            self.assertFalse(there, "the window's class is still registered")
            self.assertFalse(sh.thread.is_alive(), i)
            self.assertFalse(fake.icon_there)
            self.assertEqual(len(fake.of("delete")), 1)


class Closing(unittest.TestCase):
    """close() returns when Windows has ended the tray's thread, not when Python has: a window of its own that is still there
    while Python shuts down calls code that was freed (the program ends with 0xC000041D)."""

    def test_the_thread_has_ended(self):
        k = ctypes.WinDLL("kernel32")
        k.OpenThread.argtypes, k.OpenThread.restype = [W.DWORD, W.BOOL, W.DWORD], W.HANDLE
        k.WaitForSingleObject.argtypes, k.CloseHandle.argtypes = [W.HANDLE, W.DWORD], [W.HANDLE]
        early = 0
        for _ in range(150):
            s = ws.Shell(0, "", lambda *a: None, calls=ws.FakeCalls())
            h = k.OpenThread(0x00100000, False, s.thread.native_id)
            s.close()
            early += k.WaitForSingleObject(h, 0) != 0
            k.CloseHandle(h)
            self.assertIsNone(s.handle)
        self.assertEqual(early, 0)

    def test_a_stuck_thread_loses_its_icon(self):
        calls, hold, said = ws.FakeCalls(), threading.Event(), []
        s = ws.Shell(0, "", lambda *a: None, calls=calls, log=said.append)
        self.assertTrue(s.ready.wait(10))
        s._do(hold.wait)
        with mock.patch.object(s, "_delete") as gone:
            s.close(0.05)
            gone.assert_called_once()
            self.assertRegex("".join(said), r"^the tray's thread has not ended after 0\.05 s, it is in: .*_jobs:\d+ > wait:\d+")
            hold.set()
            s.close(10)
        self.assertIsNone(s.handle)
        self.assertFalse(s.thread.is_alive())


class Leftovers(unittest.TestCase):
    """A self-test that is ended in the middle leaves no node process behind; one that a job does not hold is not touched."""
    CODE = ("import sys,subprocess,time;sys.path.insert(0,sys.argv[1]);import hub_side as h;j=h.Job();"
            "p=[subprocess.Popen([h._node(),'-e','setInterval(()=>{},1e3)'],creationflags=0x08000000) for _ in range(2)];"
            "print(int(j.ok),p[0].pid,p[1].pid,j.stop_nodes(keep=[p[1].pid])==[p[0].pid],flush=True);time.sleep(60)")

    def test_job(self):
        other = subprocess.Popen([hub_side._node(), "-e", "setInterval(()=>{},1e3)"], creationflags=0x08000000)
        run = subprocess.Popen([sys.executable, "-c", self.CODE, str(HERE)], stdout=subprocess.PIPE, text=True, creationflags=0x08000000)
        try:
            ok, first, kept, only = run.stdout.readline().split()
            self.assertEqual((ok, only), ("1", "True"))
            self.assertIsNone(hub_side._process_image(int(first)))
            self.assertIsNotNone(hub_side._process_image(int(kept)))
            run.kill()  # as when the test itself is ended by force
            run.wait(10)
            end = time.time() + 10
            while hub_side._process_image(int(kept)) and time.time() < end:
                time.sleep(0.05)
            self.assertIsNone(hub_side._process_image(int(kept)))
            self.assertIsNone(other.poll())
        finally:
            for p in (run, other):
                p.kill()
                p.wait(10)
            run.stdout.close()


if __name__ == "__main__":
    os.environ.setdefault("PYTHONDONTWRITEBYTECODE", "1")
    unittest.main()
