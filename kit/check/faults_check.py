"""What goes wrong is said in the app's log, once, without what was in it, and nothing breaks over it. No window, no browser:
    python check/faults_check.py"""
import errno
import inspect
import json
import subprocess
import sys
import tempfile
import threading
import time
import types
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent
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


if __name__ == "__main__":
    calls()
    ending()
    with tempfile.TemporaryDirectory(prefix="kitfaults-") as tmp:
        saving(Path(tmp))
    drawing()
    threads()
    print(f"{len(bad)} failed" if bad else "all ok")
    sys.exit(1 if bad else 0)
