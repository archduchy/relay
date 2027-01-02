"""What goes wrong is said in the app's log, once, without what was in it, and nothing breaks over it. No window, no browser:
    python check/faults_check.py"""
import ctypes
import errno
import inspect
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import types
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent
os.environ["TESTS_SILENT"] = "1"
pkg = types.ModuleType("kitwin")
pkg.__path__ = [str(ROOT / "shell"), str(ROOT)]
sys.modules["kitwin"] = pkg
from kitwin import shellwin, suiteparts, suitewin, winmotion  # noqa: E402

bad, SECRET = [], "C:\\Users\\somebody\\secret.txt"


def check(name, ok, more=""):
    print(("ok    " if ok else "FAIL  ") + name + (f"  {more}" if more != "" and not ok else ""), flush=True)
    if not ok:
        bad.append(name)


class App(suitewin.Window):
    parts = {"words": True, "keep": {"tab": range(9)}, "size": True}

    def __init__(self, data):
        self.data, self.hidden, self.title, self.logs, self.fails = data, True, "Faults", [], None
        self.look_load()

    def log(self, text):
        self.logs.append(text)

    def _read(self, name):
        try:
            return json.loads((self.data / name).read_text("utf-8"))
        except FileNotFoundError:
            return {}

    def _write(self, name, d):
        if isinstance(self.fails, OSError):
            raise self.fails
        if self.fails is False:
            return False
        (self.data / name).write_text(json.dumps(d), "utf-8")

    def said(self):
        out, self.logs = self.logs, []
        return out


def held():
    return PermissionError(errno.EACCES, "held", SECRET)


def calls():
    logs, sent = [], []
    what = {"mine": PermissionError("not this one"), "file": held(), "broken": KeyError("x")}

    def on_call(name, args):
        raise what[name]
    sh = shellwin.Shell(log=logs.append, on_call=on_call, in_order=lambda name, args: 1 / 0)
    sh._send = lambda o: sent.append(o["value"]) or True
    for name in what:
        sh.running += 1
        sh._call({"id": 1, "name": name, "args": []})
    check("a call the app refuses: refused, no log line", sent[0] == {"err": "refused"} and not any("mine" in t for t in logs), sent)
    check("a file Windows refuses: failed, and the log says which call", sent[1] == {"err": "failed"} and logs[:1] == ["window: file failed: PermissionError 13"], logs[:1])
    check("any other error: failed, with where it happened", sent[2] == {"err": "failed"} and "KeyError" in logs[1], logs[1:])
    del logs[:]
    check("an error in in_order keeps the order and is said once", [sh._keeps_order({"name": "a", "args": []}) for _ in range(3)] == [True] * 3 and len(logs) == 1, logs)
    check("no path in the log", SECRET not in "".join(logs))


def ending():
    """A program that doesn't end by itself, in place of the window program, with short limits."""
    logs, was = [], (shellwin.END_LIMIT, shellwin.KILL_LIMIT, shellwin.ALONE_LIMIT)
    sh = shellwin.Shell(log=logs.append)
    sh.proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], creationflags=0x08000000)
    sh.job, sh.closed, sh.ended_itself = types.SimpleNamespace(active=lambda: 0, close=lambda: None), True, True
    shellwin.END_LIMIT = 0.3
    try:
        sh.finish()
        check("closed the usual way but not ended in time: stopped, and said", sh.proc.poll() is not None and sh.laps.get("stopped") == 1 and len(logs) == 1 and "was stopped" in logs[0], logs)
        del logs[:]
        sh.laps.clear()
        sh.finish()
        check("ended in time: nothing to say", not logs and "stopped" not in sh.laps, logs)
        sh.job.active, shellwin.KILL_LIMIT = lambda: 1, 0.3
        sh.finish()
        check("still there after it was stopped: said too", len(logs) == 2 and "still there" in logs[1], logs)
        begun = time.monotonic()
        sh.proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], creationflags=0x08000000)
        shellwin.END_LIMIT, shellwin.ALONE_LIMIT = 30.0, 0.5
        sh.job.active = lambda: 0 if sh.proc.returncode is not None else 2 if time.monotonic() - begun < 2 else 1
        del logs[:]
        sh.finish()
        took = time.monotonic() - begun
        check("it waits as long as helpers are there, then only a little", 2.4 < took < 8 and len(logs) == 1 and "was stopped" in logs[0], (took, logs))
    finally:
        shellwin.END_LIMIT, shellwin.KILL_LIMIT, shellwin.ALONE_LIMIT = was
        if sh.proc.poll() is None:
            sh.proc.kill()
        sh.proc.wait()


def saving(d):
    a = App(d)
    a.said()
    check("no window.json yet: the usual place, no log line", a.place() is None and not a.said())
    for text in ('{"rect": [1, 2]}', '{"rect": "secret"}', '[1, 2]', '{"rect": [1e400, 0, 1, 1]}', '{"rect": [99999999999, 0, 99999999999, 900]}', '{"rect'):
        (d / "window.json").write_text(text, "utf-8")
        got, lines = a.place(), a.said()
        check(f"window.json is {text[:24]}: the usual place, one line, not what is in it", got is None and len(lines) == 1 and "window.json" in lines[0] and "secret" not in lines[0], lines)
    (d / "window.json").unlink()
    more = a.more = suiteparts.Parts(a, None, "")
    more.new_words = lambda: None
    a.said()
    for how, fails in (("gives False", False), ("raises an error", held())):
        a.fails = fails
        for name, save in (("theme or motion", lambda: a.look_save(reduce_motion=True)), ("a setting of the parts", lambda: more._save(text_size=110)),
                         ("what the page keeps", lambda: more.win_keep("tab", 3)["ok"]), ("an own word", lambda: more.win_word("kitword", "add")["ok"])):
            ok, lines = save(), a.said()
            check(f"_write {how}, {name}: not saved, one line without a path", ok is False and len(lines) == 1 and SECRET not in lines[0], (ok, lines))
    a.fails = None
    check("_write gives nothing, as in every app: saved, no line", a.look_save(reduce_motion=True) and more.win_keep("tab", 3)["ok"] and not a.logs, a.logs)
    a.more = None


def drawing():
    """The stage without its thread: only how it tells."""
    def stage(log):
        s = winmotion.Stage.__new__(winmotion.Stage)
        s.tell, s.told, s.error = log, set(), None
        return s
    lines = []
    s = stage(lines.append)
    for _ in range(300):
        s._failed("frame", OSError(5, "x", SECRET))
    check("an error in every frame: one line, without a path", len(lines) == 1 and "OSError 5" in lines[0] and SECRET not in lines[0] and s.error.startswith("frame"), lines)
    s._failed("reveal", ValueError("x"))
    check("another one: a line of its own", len(lines) == 2, lines)
    quiet = stage(None)
    quiet._failed("frame", ValueError("x"))
    check("an app that gives no log: nothing breaks, report() has the error", quiet.error.startswith("frame"))
    stage(lambda t: 1 / 0)._failed("frame", ValueError("x"))
    p = inspect.signature(winmotion.Stage.__init__).parameters
    check("log comes last and may be left out", list(p)[-1] == "log" and p["log"].default is None, list(p))
    check("a log that fails ends no size switch", any("log can't be written" in t for t in winmotion._problems), winmotion._problems)
    winmotion._problems.clear()
    got = [winmotion.motion_tokens(ROOT / "check") for _ in range(2)]
    s = stage(lines.append)
    del lines[:]
    s._pass_on()
    s._pass_on()
    check("the page's files are missing: the usual curve, one line", got[0]["ms"] == 440 and len(lines) == 1 and "curve" in lines[0], lines)
    winmotion._problems.clear()
    check("an app without the kit's page: the kit's own values, no line", winmotion.motion_tokens(ROOT / "none") == winmotion.motion_tokens() and not winmotion._problems, winmotion._problems)
    check("the kit's own files have curve and times", not winmotion._problems, winmotion._problems)


def threads():
    logs = []
    t = threading.Thread(target=suitewin._logged, args=(logs.append, lambda me: 1 / 0, None))
    t.start()
    t.join()
    check("an error in the app's own first steps is in the log", len(logs) == 1 and "ZeroDivisionError" in logs[0], logs)
    real, suitewin.os = suitewin.os, types.SimpleNamespace(startfile=lambda url: (_ for _ in ()).throw(OSError(2, "x", url)))
    try:
        suitewin._browse(logs.append, "https://example.com/?key=secret")
    finally:
        suitewin.os = real
    check("a link that can't be opened is said, without the link", len(logs) == 2 and "secret" not in logs[1], logs[1:])


def switches():
    """A size switch Windows did not do counts as failed; one of a window that is minimized or closing had nothing to do."""
    def go(why="zoom", zoomed=(0, 1), minimized=False, leaving=False, full=None, **shell):
        w, left = App(Path(tempfile.gettempdir())), list(zoomed)
        w.hwnd, w.bar_hides = 1, True
        w.shell = types.SimpleNamespace(gone=threading.Event(), leaving=leaving, laps={}, do=lambda do, *a, **k: full if do == "state" else None, post=lambda *a, **k: True, _once=w.log, **shell)
        real = suitewin._u
        suitewin._u = types.SimpleNamespace(**{n: getattr(real, n) for n in ("GetClientRect", "GetWindowPlacement")}, IsIconic=lambda h: minimized, IsZoomed=lambda h: left.pop(0) if len(left) > 1 else left[0], ShowWindow=lambda *a: 1)
        try:
            return w._switch(why), w.said()
        finally:
            suitewin._u = real
    said = [t for t in go(zoomed=(0, 0))[1] if "did not do" in t]
    check("maximize that Windows did not do: failed, and in the log", go(zoomed=(0, 0))[0] == {"ok": False} and len(said) == 1, (go(zoomed=(0, 0)), said))
    check("maximize that worked: ok", go()[0] == {"ok": True}, go())
    check("full screen that did not come: failed", go("full", full={"full": False})[0] == {"ok": False}, go("full", full={"full": False}))
    check("full screen that came: ok", go("full", full={"full": True})[0] == {"ok": True}, go("full", full={"full": True}))
    check("a minimized window: nothing to switch", go(minimized=True)[0] == {"ok": False, "off": True}, go(minimized=True))
    check("a closing window: nothing to switch", go(leaving=True)[0] == {"ok": False, "off": True}, go(leaving=True))


def aim():
    """Chromium's first maximized size ends 2 px short for a moment: the morph aims at the size after it."""
    def go(sizes):
        w, left, seen = App(Path(tempfile.gettempdir())), list(sizes), []
        w.hwnd, w.shell = 1, types.SimpleNamespace(gone=threading.Event())
        w.full.stage = types.SimpleNamespace(engaged=lambda seq: True, moved=lambda seq, r: seen.append(r))
        w.fs_reveal = lambda *a: None
        real, rect = suitewin._u, winmotion.client_rect

        def monitor(_m, ref):
            ref._obj.rcWork = suitewin.W.RECT(0, 0, 2560, 1392)
            return 1
        suitewin._u = types.SimpleNamespace(IsZoomed=lambda h: 1, MonitorFromWindow=lambda *a: 1, GetMonitorInfoW=monitor)
        winmotion.client_rect = lambda h: left.pop(0) if len(left) > 1 else left[0]
        try:
            w._size_moved(7)
            first = len(w.logs)
            w._size_moved(8)
        finally:
            suitewin._u, winmotion.client_rect = real, rect
        return seen, first, len(w.logs)
    short, whole = (0, 0, 2560, 1390), (0, 0, 2560, 1392)
    check("the passing size is waited out, in silence", go([short] * 4 + [whole]) == ([whole, whole], 0, 0), go([short] * 4 + [whole]))
    check("a taskbar that hides itself: the 2 px stay, said once", go([short]) == ([short, short], 1, 1), go([short]))


def owners():
    'Details left out.'
    me, root = shellwin._owner(Path(shellwin.__file__)), Path(Path(shellwin.__file__).anchor) / "overarch" / "shell" / "runtime"
    check("the owner of a file and of Windows' own", me.startswith("S-1-5-21-") and shellwin._owner(Path(r"C:\Windows\explorer.exe")) in shellwin.WINDOWS and shellwin._owner(Path("C:\\")) in shellwin.WINDOWS, me)
    tmp = Path(tempfile.mkdtemp(prefix="kitowner-"))
    place, real, isfile = tmp / "overarch" / "shell" / "runtime", shellwin._owner, Path.is_file
    (place / "resources" / "app").mkdir(parents=True)
    for f in ("electron.exe", "resources/app/main.cjs"):
        (place / f).touch()
    try:
        check("all of it ours: taken", shellwin._ours(place))
        strange = []
        for one in (place.parent.parent, place.parent, place, place / "electron.exe", place / "resources", place / "resources" / "app", place / "resources" / "app" / "main.cjs"):
            shellwin._owner = lambda p, one=one: "S-1-5-21-1-2-3-1002" if p == one else real(p)
            strange.append(shellwin._ours(place))
        check("one folder or file of another account in it: not taken", strange == [False] * 7, strange)
        shellwin._owner = lambda p: "S-1-5-21-1-2-3-1002" if "overarch" in p.parts and p.parts[1] == "overarch" else real(p)
        Path.is_file = lambda p: p == root / "electron.exe"
        ours, shellwin._ours = shellwin._ours, lambda p: False
        err = ""
        try:
            shellwin.runtime()
        except shellwin.ShellError as e:
            err = str(e)
        finally:
            shellwin._ours = ours
        check("one at the root of the drive that isn't ours: refused, with the reason", "another account" in err, err)
        shellwin._ours = lambda p: True
        try:
            check("one at the root that is ours: taken", shellwin.runtime() == root / "electron.exe")
        finally:
            shellwin._ours = ours
    finally:
        shellwin._owner, Path.is_file = real, isfile
        shutil.rmtree(tmp)


def closing():
    """A second start that waits for the last run says so in a box that goes by itself. The box is made on a desktop of its own,
    where nobody sees it."""
    u, k = ctypes.WinDLL("user32", use_last_error=True), ctypes.WinDLL("kernel32", use_last_error=True)
    u.CreateDesktopW.argtypes, u.CreateDesktopW.restype = [ctypes.c_wchar_p] + [ctypes.c_void_p] * 2 + [ctypes.c_ulong] * 2 + [ctypes.c_void_p], ctypes.c_void_p
    u.SetThreadDesktop.argtypes = u.CloseDesktop.argtypes = [ctypes.c_void_p]
    desk, app_id, texts = u.CreateDesktopW(f"kitfaults{os.getpid()}", None, None, 0, 0x10000000, None), f"Trial.Closing.{os.getpid()}", []
    check("a desktop nobody sees", bool(desk), ctypes.get_last_error())
    seen = ctypes.WINFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p)(lambda h, _l: texts.append(h) or 1)

    class Note(suitewin.StillClosing):
        AFTER = 0.3

        def _show(self):
            if not u.SetThreadDesktop(desk):
                raise ctypes.WinError(ctypes.get_last_error())
            super()._show()
    with Note("Trial", app_id) as n:
        time.sleep(0.4)
        n.look()
        check("the other one is only starting: no box", n.box is None)
        mark = suitewin._k.CreateEventW(None, True, False, suitewin._closing_name(app_id))
        n.look()
        box, end = n.box, time.monotonic() + 10
        while box and box.is_alive() and not texts and time.monotonic() < end:
            u.EnumThreadWindows(box.native_id, ctypes.cast(seen, ctypes.c_void_p), 0)
            time.sleep(0.05)
        check("it is closing: a box says so", bool(texts) and box.is_alive() and "still closing" in n.text())
        n.look()
        check("only one box", n.box is box)
    check("the waiting is over: the box has gone by itself", bool(box) and not box.is_alive())
    with Note("Trial", app_id) as n:
        n.look()
        check("not in the first moments", n.box is None)
    with Note("Trial", app_id, quiet=True) as n:
        time.sleep(0.4)
        n.look()
        check("a check never opens a box", n.box is None)
    k.CloseHandle.argtypes = [ctypes.c_void_p]
    k.CloseHandle(mark)
    check("the last run is over: nothing says closing any more", not suitewin.StillClosing("Trial", app_id).closing())
    u.CloseDesktop(desk)


def helpers():
    """Closing returns only when the two hidden helper windows' threads have ended, each made to end 0.3 s late here."""
    alive = lambda name: [t.name for t in threading.enumerate() if t.name == name]  # noqa: E731
    said = []

    class Late(dict):
        def pop(self, *a):
            time.sleep(0.3)
            return super().pop(*a)
    was, suitewin._out_fn = suitewin._out_fn, Late()
    out = suitewin._SignOut(lambda: None, said.append)
    out.close()
    gone = getattr(out, "gone", lambda: None)
    gone()
    check("the sign-out window's thread has ended when closing returns", not alive("sign-out"))
    gone()
    suitewin._out_fn = was

    def stage(late):
        st = winmotion.Stage(hidden=True, on_end=lambda seq: None, log=said.append)
        once = st._loop_once

        def loop(*a):
            go = once(*a)
            if not go:
                time.sleep(late)
            return go
        st._loop_once = loop
        st._call(lambda: None, 1)  # from the next message on the late loop is in use
        return st
    st = stage(0.3)
    st.close()
    check("the stage's thread has ended when closing returns", not alive("stage"))
    st.close()
    check("closing twice says nothing and waits for nothing", said == [], said)
    limit = getattr(winmotion, "THREAD_LIMIT", None)
    winmotion.THREAD_LIMIT = 0.1
    stage(0.6).close()
    check("a thread that does not end in time is said once", len(said) == 1 and "had not ended after 0.1 s" in said[0], said)
    winmotion.THREAD_LIMIT = limit
    time.sleep(0.7)

    st = stage(0)
    done = threading.Event()
    st.calls.append((lambda: (st.close(), done.set()), threading.Event(), {}))
    winmotion._api().u.PostThreadMessageW(st.tid, st.WM_CALL, 0, 0)
    check("the stage closed by its own thread does not wait for itself", done.wait(1))

    made, closed = winmotion.Stage, []

    class Slow:
        ok, error = True, ""

        def __init__(self, **_):
            time.sleep(0.3)

        def close(self):
            closed.append(1)
    for told, when in ((True, "before"), (False, "while")):
        del closed[:]
        with tempfile.TemporaryDirectory(prefix="kitfaults-") as tmp:
            w = App(Path(tmp))
            w.full, w.shell = suitewin._Full(), types.SimpleNamespace(gone=threading.Event())
            if told:
                w.shell.gone.set()
            winmotion.Stage = Slow
            w.making = threading.Thread(target=w._make_stage, name="make-stage", daemon=True)
            w.making.start()
            getattr(w, "_stage_over", lambda: None)()
            check(f"a stage that is being made when the window closes is waited for and closed (the end known {when} it is made)",
                  closed == [1] and not alive("make-stage") and w.full.stage is None and not w.logs, (closed, w.logs))
            w.making.join()
            winmotion.Stage = made

    def broken(*_):
        raise OSError("made to fail")
    was, winmotion.Stage._vscreen = winmotion.Stage.__dict__["_vscreen"], staticmethod(broken)
    with tempfile.TemporaryDirectory(prefix="kitfaults-") as tmp:
        w = App(Path(tmp))
        w.full, w.shell = suitewin._Full(), types.SimpleNamespace(gone=threading.Event())
        w._make_stage()
        check("a stage that could not start is said and leaves no thread behind",
              any("no morph" in x for x in w.logs) and w.full.stage is None and not alive("stage"), (w.logs, alive("stage")))
    winmotion.Stage._vscreen = was


if __name__ == "__main__":
    if sys.argv[1:]:
        for name in sys.argv[1:]:
            globals()[name]()
        print(f"{len(bad)} failed" if bad else "all ok")
        sys.exit(1 if bad else 0)
    calls()
    ending()
    with tempfile.TemporaryDirectory(prefix="kitfaults-") as tmp:
        saving(Path(tmp))
    drawing()
    threads()
    for f in (switches, aim, owners, closing, helpers):
        f()
    print(f"{len(bad)} failed" if bad else "all ok")
    sys.exit(1 if bad else 0)
