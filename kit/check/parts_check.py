"""The parts an app can ask for (shell/suiteparts.py, shell/app/parts.cjs, suite.js), with a small trial app: hidden windows,
temporary folders, stand-ins for the clipboard, the icon, the hotkey, the drag and the registry entry. Run under the lock:

    python check/parts_check.py [words sync nothing first picture text page keep size red drag tray away startup hotkey told]

RUNTIME: a copy of the window program with this kit's shell/app in it (made and removed by this file, hard links)."""
import ctypes
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import types
import winreg
from ctypes import wintypes as W
from pathlib import Path

sys.dont_write_bytecode = True
NEXT = Path(__file__).resolve().parent.parent
KIT = Path(os.environ.get("CHECK_KIT") or NEXT)  # "nothing" runs the same app with the kit of before, too
LIVE = Path(os.environ.get("OLD_KIT") or r"D:\claude\claude app\kit")
ICON = Path(r"D:\claude\claude app\logo\relay\icons\relay.ico")
SHARED = Path(r"D:\claude\overarch\shell\runtime")
pkg = types.ModuleType("kitwin")
pkg.__path__ = [str(KIT / "shell"), str(KIT)]
sys.modules["kitwin"] = pkg
from kitwin import shellwin, suitewin  # noqa: E402

u = ctypes.WinDLL("user32")
u.PostMessageW.argtypes = [W.HWND, W.UINT, W.WPARAM, W.LPARAM]
u.IsWindowVisible.argtypes = [W.HWND]
u.EnableWindow.argtypes = [W.HWND, W.BOOL]
bad, count, last = [], [0], [""]
PAGE = """<!doctype html><html class="%(cls)s"><head><meta charset=utf-8><title>Trial</title><style>%(css)s</style></head><body>
<div class=chrome><div class=tbar></div><div class=top><div></div><div class=tabs><button class=on>One</button><button>Two</button></div><div class=tright></div></div></div>
<main class=scroller><div class=shell id=home><h1>Home</h1><p><input id=q type=search value="abc"> <input id=t value="hello world"> <input id=ro readonly value="read only">
<input id=no disabled value="off"> <input id=pw type=password value="hidden"> <input id=code autocomplete=one-time-code value="123456"> <input id=check type=checkbox></p>
<textarea id=area rows=6 cols=60 %(spell)s>%(area)s</textarea><div id=rich contenteditable=true %(spell)s style="min-height:20px">walked definately home</div>
<p id=para class=copyable>Some text to select</p><p id=plain>Not selectable</p><div id=card style="height:30px">card</div><div id=file style="height:30px">a file</div></div></main>
<script>%(icons)s</script><script>%(js)s</script><script>window.log=[];Suite.init(%(init)s);</script></body></html>"""


def check(name, ok, more=""):
    last[0] = name
    count[0] += 1
    print(("ok    " if ok else "FAIL  ") + name + (f"  {more}" if more != "" and not ok else ""), flush=True)
    if not ok:
        bad.append(name)


def wait(test, seconds=15):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if test():
            return True
        time.sleep(0.03)
    return bool(test())


class App(suitewin.Window):
    def __init__(self, data, parts=None, **more):
        self.data, self.hidden, self.title, self.app_id = Path(data), True, "Trial", f"Trial.Check.{os.getpid()}.{id(self)}"
        self.logs, self.news, self.asked, self.close_does = [], [], 0, lambda: True
        if parts:
            self.parts = parts
        for k, v in more.items():
            setattr(self, k, v)
        self.look_load()

    def log(self, text):
        self.logs.append(str(text))

    def _read(self, name):
        try:
            return json.loads((self.data / name).read_text("utf-8"))
        except FileNotFoundError:
            return {}

    def _write(self, name, d):
        (self.data / name).write_text(json.dumps(d), "utf-8")

    def allowed(self, name, args):
        return self.win_allowed(name, args) is True

    def window_event(self, m):
        self.news.append(m)

    def of(self, ev):
        return [m for m in self.news if m["ev"] == ev]

    def on_close(self):
        self.asked += 1
        return self.close_does()

    def page(self, init="{}", area="", spell=""):
        read = lambda n: (KIT / n).read_text("utf-8")  # noqa: E731
        return PAGE % {"cls": self.look_class(), "css": read("suite.css"), "icons": read("icons.js"), "js": read("suite.js"), "init": init, "area": area, "spell": spell}

    def show(self, then, init="{}", area="", spell="", shown=True, **kw):
        def drive(me):
            try:
                ok = self.shell.loaded.wait(60) and (not shown or self.shell.shown.wait(30))
                if not ok:
                    check("window opens", False, self.logs)
                self.shell.do("focused")
                self.js("new Promise(r=>Suite.ready(()=>setTimeout(r,150)))")
                then(self)
            except Exception as e:  # noqa: BLE001
                check("the check itself", False, f"{e!r} after: {last[0]} {self.logs[-3:]}")
            finally:
                if not self.shell.gone.is_set():
                    self.shell.post("close")
                    if not self.shell.wait(20):
                        check("closes at the end", False)
                        self.shell.kill()
        self.show_window(suitewin.WinApi(self), profile=self.data / ".window", html=self.page(init, area, spell), origin="app://check", size=(1000, 700), then=drive, relaunch='"C:\\made up\\trial.exe" "C:\\made up\\trial.pyw"', **kw)

    # what the checks do in the page
    def js(self, code, limit=30):
        return self.shell.js(code, limit)

    def key(self, key, code="", on="document.activeElement", **mods):
        o = {"key": key, "code": code, "bubbles": True, "cancelable": True, **mods}
        return self.js(f"{on}.dispatchEvent(new KeyboardEvent('keydown',{json.dumps(o)}))")  # False: somebody used it

    def right(self, sel, at=None):
        """A right click by event; the menu's rows, a '-' before a switched-off one."""
        self.shut()
        wait(lambda: not self.js("!!document.querySelector('.menu')"), 5)
        self.js(f"(()=>{{const n=document.querySelector('{sel}'),r=n.getBoundingClientRect();n.dispatchEvent(new MouseEvent('contextmenu',{{bubbles:true,cancelable:true,button:2,clientX:{at[0] if at else 'r.left+8'},clientY:{at[1] if at else 'r.top+8'}}}))}})()")
        wait(lambda: self.js("!!document.querySelector('.menu')"), 1)
        return self.rows()

    def shut(self):
        if self.js("!!document.querySelector('.menu:not(.leaving)')"):
            self.key("Escape")

    def rows(self):
        return self.js("[...document.querySelectorAll('.menu:not(.leaving) .item')].map(r=>(r.getAttribute('aria-disabled')?'-':'')+r.textContent)")

    def choose(self, text):
        self.js(f"[...document.querySelectorAll('.menu:not(.leaving) .item')].find(r=>r.textContent==={json.dumps(text)}).click()")
        time.sleep(0.25)

    def stand(self, what, **kw):
        return self.shell.do("stand", what=what, **kw)

    def alt_f4(self):
        """What Alt+F4 and the taskbar's Close send. Windows takes it from no switched-off window, and a check's window is one."""
        u.EnableWindow(self.hwnd, True)
        u.PostMessageW(self.hwnd, 0x0112, 0xF060, 0)
        time.sleep(0.2)
        u.EnableWindow(self.hwnd, False)

    def visible(self):
        return bool(u.IsWindowVisible(self.hwnd))


def folder():
    return Path(tempfile.mkdtemp(prefix="kitparts-"))


def clean(d):
    for _ in range(50):
        shutil.rmtree(d, ignore_errors=True)
        if not Path(d).exists():
            return
        time.sleep(0.2)
    check("temporary folder removed", False, d)


def run(parts=None, then=None, data=None, app=None, **kw):
    d = data or folder()
    a = App(d, parts, **(app or {}))
    a.show(then, **kw)
    if not data:
        clean(d)
    return a


# ---- 7, without a window: right and wrong words
def words():
    from kitwin import spelling
    t = time.perf_counter()
    s = spelling.Spelling(KIT / "shell" / "words")
    took = time.perf_counter() - t
    good = ("walked unhappily chapter's chapter\u2019s don't Don\u2019t didn\u2019t WON'T can\u2019t I'm they'd O'Brien O'BRIEN CHAPTER'S rewritten well-known mother-in-law "
            "NASA iPhone Paris PARIS colored happiest unhappier running stopped churches cities 21st caf\u00e9 na\u00efve reopened walkers' Walked WALKED a I v2 _x_").split()
    check("right words are right, with endings, straight and curly signs, capitals", not [w for w in good if not s.right(w)], [w for w in good if not s.right(w)])
    wrong = "recieve teh definately seperate occured tommorow wierd alot untill paris walkked happyly childs dont unwalk chapterr's well-knwon iphone".split()
    check("wrong words are wrong", not [w for w in wrong if s.right(w)], [w for w in wrong if s.right(w)])
    first = {"recieve": "receive", "teh": "the", "definately": "definitely", "seperate": "separate", "occured": "occurred", "tommorow": "tomorrow", "Wierd": "Weird", "THIER": "THEIR", "dont": "don't",
             "didn\u2019tt": "didn\u2019t", "paris": "Paris", "untill": "until", "goverment": "government"}
    got = {w: s.near(w) for w in first}
    check("the likeliest word comes first", all(got[w][:1] == [m] for w, m in first.items()), got)
    check("five at most, and never a rude one", all(len(x) <= 5 for x in got.values()) and "fuck" not in s.near("fuk") and s.right("fuck"), s.near("fuk"))
    check("odd input does no harm", s.near("") == [] and s.near("x" * 60) == [] and s.right("''") and s.right("") and not s.right("x" * 60))
    t = time.perf_counter()
    [s.right(w + "x") for w in list(s.words)[:5000]]
    check("fast enough: list and 5,000 wrong words", took < 1.5 and time.perf_counter() - t < 1.5, (took, time.perf_counter() - t))


# ---- sync.py: who gets which file
def sync():
    d = folder()
    pack = d / "app" / "pack"
    (pack / "page").mkdir(parents=True)
    (pack / "window.py").touch()

    def go(*a):
        r = subprocess.run([sys.executable, "-B", str(NEXT / "sync.py"), *a, str(d / "app")], capture_output=True, text=True, creationflags=0x08000000)
        return r.returncode, {p.relative_to(pack).as_posix() for p in pack.rglob("*") if p.is_file()} - {"window.py"}
    page_ = {"page/suite.css", "page/suite.js", "page/icons.js", "suitewin.py", "winmotion.py"}
    check("an app gets the page's three files, the window's three and no part", go()[1] == page_ | {"shellwin.py"})
    (pack / "suiteparts.py").touch()
    check("one that asks for parts gets suiteparts.py", go()[1] == page_ | {"shellwin.py", "suiteparts.py"} and (pack / "suiteparts.py").stat().st_size > 1000)
    (pack / "spelling.py").touch()
    check("one with red lines gets the list and its licence", go()[1] == page_ | {"shellwin.py", "suiteparts.py", "spelling.py", "words/en_US.aff", "words/en_US.dic", "words/README_en_US.txt"})
    ok = go("--check")[0]
    (pack / "words" / "en_US.dic").write_text("x")
    check("--check sees a part that differs", ok == 0 and go("--check")[0] == 1)
    clean(d)


# ---- an app that asks for nothing: the same with this kit and with the one from before
def nothing():
    """Everything the parts react to is tried on an app without them; both kits have to give the same answers. So does an app
    that still has the old kit on the new window program (all apps share that one), and the other way round."""
    out = {}
    for name, kit, runtime in (("old", LIVE, SHARED), ("new", NEXT, RUNTIME), ("old kit, new program", LIVE, RUNTIME), ("new kit, old program", NEXT, SHARED)):
        r = subprocess.run([sys.executable, __file__, "--trace"], capture_output=True, text=True, encoding="utf-8", timeout=300, creationflags=0x08000000,
                           env={**os.environ, "CHECK_KIT": str(kit), "OVERARCH_SHELL": str(runtime), "PYTHONIOENCODING": "utf-8"})
        try:
            out[name] = json.loads(r.stdout.strip().split("\n")[-1])
        except (ValueError, IndexError):
            check(f"the trial app runs with the {name} kit", False, r.stdout[-600:] + r.stderr[-1200:])
            return
    old = out.pop("old")
    for name, new in out.items():
        want = old if name == "old kit, new program" else {**old, **{k: sorted({*old[k], *more}) for k, more in ADDED.items()}}
        for k in old:
            check(f"asks for nothing, {name}: {k} as before", want[k] == new[k], f"\n   before {json.dumps(want[k])[:700]}\n   now    {json.dumps(new[k])[:700]}")
    check("the comparison saw something", len(old) >= 9 and old["first message"] and old["names"], list(old))


def trace():
    out, sent = {}, []
    line = shellwin.Shell._line
    shellwin.Shell._line = staticmethod(lambda o: (sent.append(json.loads(json.dumps(o))), line(o))[1])

    def then(a):
        out["names"] = a.js("Object.keys(window.pywebview.api)")
        out["zoom"] = a.js("[devicePixelRatio,document.documentElement.spellcheck]")
        out["page"] = a.js("document.body.innerHTML.replace(/<script>[^]*?<\\/script>/g,'')")
        res = []
        for sel in ("#q", "#t", "#pw", "#area", "#rich", "#para"):
            a.js("(()=>{const r=document.createRange();r.selectNodeContents(document.querySelector('#para'));getSelection().removeAllRanges();getSelection().addRange(r)})()")
            res.append(a.js(f"(()=>{{const n=document.querySelector('{sel}'),r=n.getBoundingClientRect();return [n.dispatchEvent(new MouseEvent('contextmenu',{{bubbles:true,cancelable:true,button:2,clientX:r.left+8,clientY:r.top+8}})),!!document.querySelector('.menu')]}})()"))
        out["right click"] = res
        keys = []
        for on in ("document.body", "document.querySelector('#t')"):
            for k in ("?", "/", "f", ",", "+", "-", "0", "=", "ArrowLeft"):
                for m in ({}, {"ctrlKey": True}, {"altKey": True}):
                    keys.append([a.key(k, on=on, **m), a.js("[Suite.busy(),document.activeElement.id,devicePixelRatio,document.querySelectorAll('.dialog,.toast,.menu').length]")])
        out["keys"] = keys
        out["side button"] = a.js("document.body.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,cancelable:true,button:3}))")
        out["settings"] = a.js("(Suite.settings(true),document.querySelector('.setgrid').textContent)")
        a.js("Suite.settings(false)")
        a.js("Suite.fullscreen()")
        wait(lambda: a.full.on and a.full.log and a.full.log[-1]["ev"] == "reveal", 10)  # written when the window is shown again, a moment after hidden is off
        out["full screen"] = [a.full.on, a.full.log[-1]["why"] in ("stage", "frame")]
        a.js("Suite.fullscreen()")
        wait(lambda: not a.full.on and not a.full.hidden, 10)
        out["parts loaded"] = "parts" in a.shell.laps
        a.close_does = lambda: False
        for how in ("document.querySelector('#wclose').click()", None):
            n = a.asked
            a.js(how) if how else a.alt_f4()
            wait(lambda: a.asked > n, 10)
            time.sleep(0.3)
            out[f"X that may not close ({'page' if how else 'Alt+F4'})"] = [a.asked - n, a.visible(), a.shell.gone.is_set()]
        a.close_does = lambda: True
        a.js("void document.querySelector('#wclose').click()")
        out["X"] = [a.shell.wait(20), a.asked, a.shell.closed]
    d = folder()
    a = App(d)
    a.app_id = "Trial.Trace"
    a.show(then)
    first = next(o for o in sent if o.get("do") == "open")
    first["html"] = len(first["html"]) > 1000
    out["first message"] = first
    out["events"] = sorted({m["ev"] for m in a.news} - {"focus", "blur", "console", "lap"})
    out["kept files"] = sorted(p.name for p in d.iterdir())
    out["messages to the window"] = sorted({o["do"] for o in sent if "do" in o})
    out["python files loaded"] = sorted(m for m in sys.modules if m.startswith("kitwin."))
    clean(d)
    print(json.dumps(out))


# ---- the first size switch, asked for as soon as the page can: the picture that moves shows the whole page
def first():
    from kitwin import winmotion
    aims = []
    u.IsZoomed.argtypes, real = [W.HWND], winmotion.snapshot
    for name, big, button in (("a window that opens maximized", True, "wzoom"), ("a new window to full screen", False, "wfull"), ("a new window to maximized", False, "wzoom")):
        d, seen = folder(), []
        (d / "window.json").write_text(json.dumps({"rect": [120, 90, 1160, 840], "max": big}), "utf-8")

        def snap(h, client=True, size=None):
            pic, ms = real(h, client, size)
            if pic and client:
                px = (ctypes.c_uint32 * (pic.w * pic.h)).from_address(pic.bits)
                seen.append((pic.w, pic.h, len({v & 0xFFFFFF for v in px[:pic.w * 60]}), px[pic.w * (pic.h - 20) - 20] & 0xFFFFFF))
            return pic, ms

        def then(a):
            wait(lambda: a.full.stage and bool(u.IsZoomed(a.hwnd)) == big, 5)
            a.js(f"void document.querySelector('#{button}').click()")
            wait(lambda: a.full.log and a.full.log[-1]["ev"] == "reveal", 10)
            wait(lambda: a.full.stage.report()["runs"], 5)
            run_ = (a.full.stage.report()["runs"] or [{}])[-1]
            if not big:
                aims.append(run_.get("r1"))
            check(f"{name}: both pictures show the whole page", len(seen) == 2 and all(n > 20 and corner == 0x111115 for _, _, n, corner in seen), seen)
            check(f"{name}: the morph ends on the page's new picture", run_.get("end") == "handed" and run_.get("handWith") == "new", (run_.get("end"), run_.get("handWith"), a.full.log[-1]))
            check(f"{name}: nothing in the log", not a.logs, a.logs)
            if not big:
                time.sleep(0.5)
                ends = winmotion.client_rect(a.hwnd)
                check(f"{name}: the morph aims at the place the window keeps", aims[-1] == list(ends), (aims[-1], ends))
        winmotion.snapshot = snap
        try:
            run(None, then, data=d)
        finally:
            winmotion.snapshot = real
        clean(d)
    for name, button, whys, back in (("full screen", "wfull", ["fs-in", "fs-out"], lambda a: not a.full.on), ("maximize", "wzoom", ["max", "restore"], lambda a: not u.IsZoomed(a.hwnd))):
        d = folder()

        def twice(a):
            wait(lambda: a.full.stage, 5)
            a.js(f"(() => {{ const b = document.querySelector('#{button}'); b.click(); b.click(); }})()")
            wait(lambda: len([e for e in a.full.log if e["ev"] == "cloak"]) == 2, 10)
            wait(lambda: a.full.log[-1]["ev"] == "reveal" and not a.full.hidden, 10)
            did = [e["why"] for e in a.full.log if e["ev"] == "cloak"]
            check(f"two quick clicks on {name} in a new window: there and back", did == whys and back(a), did)
            check(f"two quick clicks on {name}: nothing in the log", not a.logs, a.logs)
        run(None, twice, data=d)
        clean(d)
    d = folder()

    def undrawn(a):
        wait(lambda: a.full.stage, 5)
        a.js("window.requestAnimationFrame = () => 0; void document.querySelector('#wzoom').click()")
        wait(lambda: a.full.log and a.full.log[-1]["ev"] == "reveal", 10)
        check("a page that draws nothing: the switch comes without a morph", u.IsZoomed(a.hwnd) and a.full.path == "cloak: page not drawn" and not a.full.stage.report()["runs"], (a.full.path, a.full.log))
        check("a page that draws nothing: the log says once why there was no morph and once who showed the window", len(a.logs) == 2 and "the page had not drawn in time" in a.logs[0] and "by the timer, not by its page" in a.logs[1], a.logs)
    run(None, undrawn, data=d)
    clean(d)


# ---- 1: right-click in text
def picture():
    """The picture of the window before a size switch is blank: the page's frame was not through, or the window is going."""
    from kitwin import winmotion
    u.IsZoomed.argtypes = u.IsIconic.argtypes = [W.HWND]
    u.ShowWindow.argtypes = [W.HWND, ctypes.c_int]
    real = winmotion.snapshot

    def case(times, meanwhile, then):
        """times: so many pictures of the window come out blank; meanwhile(a) happens while the first one is taken."""
        taken, box = [], []

        def snap(h, client=True, size=None):
            pic, ms = real(h, client, size)
            if pic and client:
                taken.append(1)
                if len(taken) <= times:
                    ctypes.memset(pic.bits, 0, pic.w * pic.h * 4)
                if len(taken) == 1:
                    meanwhile(box[0])
            return pic, ms

        def drive(a):
            box.append(a)
            wait(lambda: a.full.stage, 5)
            winmotion.snapshot = snap
            a.js("void document.querySelector('#wzoom').click()")
            then(a, taken)
        try:
            return run(None, drive)
        finally:
            winmotion.snapshot = real

    def once(a, taken):
        wait(lambda: a.full.stage.report()["runs"] and a.full.stage.report()["runs"][-1].get("end", "blank-snapshot") != "blank-snapshot", 10)
        ends = [r.get("end") for r in a.full.stage.report()["runs"]]
        check("one blank picture: taken again, the morph runs", ends[-1:] == ["handed"] and len(taken) == 3 and u.IsZoomed(a.hwnd), (ends, len(taken), a.full.log))
        check("one blank picture: nothing in the log", not a.logs, a.logs)
    case(1, lambda a: None, once)

    def always(a, taken):
        wait(lambda: a.full.log and a.full.log[-1]["ev"] == "reveal", 10)
        check("only blank pictures: the switch comes without a morph", bool(u.IsZoomed(a.hwnd)) and a.full.path == "cloak: no picture" and not a.full.hidden, (a.full.path, a.full.log))
        check("only blank pictures: the log says it once", len(a.logs) == 1 and "old picture: it was blank (" in a.logs[0], a.logs)
    case(99, lambda a: None, always)

    def small(a, taken):
        wait(lambda: taken and not a.full.turn.locked(), 5)
        time.sleep(0.5)
        check("minimized meanwhile: it stays minimized, no switch", bool(u.IsIconic(a.hwnd)) and not a.full.log and not a.full.hidden, (a.full.log, a.full.hidden))
        check("minimized meanwhile: nothing in the log", not a.logs, a.logs)
        u.ShowWindow(a.hwnd, 9)
        wait(lambda: not u.IsIconic(a.hwnd), 5)
        a.js("void document.querySelector('#wzoom').click()")
        wait(lambda: a.full.log and a.full.log[-1]["ev"] == "reveal", 10)
        check("and the next click switches", bool(u.IsZoomed(a.hwnd)) and not a.logs, (a.full.log, a.logs))
    case(1, lambda a: (u.ShowWindow(a.hwnd, 6), wait(lambda: u.IsIconic(a.hwnd), 5)), small)

    a = case(99, lambda a: (a.shell.post("close"), wait(lambda: a.shell.leaving, 5)), lambda a, taken: a.shell.wait(20))
    check("closed meanwhile: nothing in the log", not a.logs, a.logs)


def text():
    def then(a):
        a.js("document.querySelector('#t').focus();document.querySelector('#t').setSelectionRange(0,5)")
        check("selected text in a field: all four", a.right("#t") == ["Cut", "Copy", "Paste", "Select all"], a.rows())
        a.choose("Copy")
        check("Copy takes what is selected", a.shell.do("board") == "hello", a.shell.do("board"))
        check("the field has the focus and the selection again", a.js("[document.activeElement.id,document.activeElement.selectionStart,document.activeElement.selectionEnd]") == ["t", 0, 5])
        a.right("#t")
        a.choose("Cut")
        check("Cut", a.js("document.querySelector('#t').value") == " world" and a.shell.do("board") == "hello")
        check("nothing selected: Cut and Copy are off", a.right("#t") == ["-Cut", "-Copy", "Paste", "Select all"], a.rows())
        a.choose("Paste")
        check("Paste", a.js("document.querySelector('#t').value") == "hello world")
        a.right("#t")
        a.choose("Select all")
        check("Select all", a.js("(t=>t.selectionEnd-t.selectionStart)(document.querySelector('#t'))") == 11)
        a.js("document.querySelector('#ro').focus();document.querySelector('#ro').select()")
        check("read-only: Copy and Select all", a.right("#ro") == ["Copy", "Select all"], a.rows())
        check("switched-off field: nothing", a.right("#no") == [], a.rows())
        for f in ("#pw", "#code"):
            a.js(f"document.querySelector('{f}').focus();document.querySelector('{f}').select()")
            check(f"password and sign-in code: Paste only ({f})", a.right(f) == ["Paste"], a.rows())
        check("a box to tick: nothing", a.right("#check") == [], a.rows())
        a.js("(()=>{const n=document.querySelector('#rich');n.focus();getSelection().setBaseAndExtent(n.firstChild,0,n.firstChild,6)})()")
        a.right("#rich")
        a.choose("Cut")
        check("rich text: Cut", a.js("document.querySelector('#rich').textContent").strip() == "definately home" and a.shell.do("board") == "walked", a.shell.do("board"))
        a.js("(()=>{const r=document.createRange();r.selectNodeContents(document.querySelector('#para'));getSelection().removeAllRanges();getSelection().addRange(r)})()")
        check("selected text elsewhere: Copy", a.right("#para") == ["Copy"], a.rows())
        a.choose("Copy")
        check("that copies it", a.shell.do("board") == "Some text to select", a.shell.do("board"))
        check("beside the selection: nothing", a.right("#plain") == [], a.rows())
        a.js("getSelection().removeAllRanges()")
        check("no selection: nothing", a.right("#para") == [], a.rows())
        a.js("document.querySelector('#card').addEventListener('contextmenu',e=>{e.preventDefault();Suite.menu({x:e.clientX,y:e.clientY},[{text:'My own'}])});document.querySelector('#card').innerHTML='<input id=inside>'")
        check("the app's own menu wins", a.right("#inside") == ["My own"], a.rows())
        a.shut()
        a.js("Suite.dialog({title:'D',body:(()=>{const i=Suite.el('input');i.id='ind';i.value='x';return i})()})")
        check("in a dialog too", a.right("#ind") == ["-Cut", "-Copy", "Paste", "Select all"], a.rows())
        a.js("document.querySelector('#ind').style.cssText='position:fixed;right:2px;bottom:2px'")
        a.right("#ind", ("innerWidth-4", "innerHeight-4"))
        check("at the window's edge it stays inside", a.js("(r=>r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight)(document.querySelector('.menu:not(.leaving)').getBoundingClientRect())"))
        a.key("Escape")
        check("Escape closes the menu, not the dialog", a.rows() == [] and a.js("!!document.querySelector('.dialog:not(.leaving *)')"))
        no = a.js("(async()=>{const f=window.pywebview.api.win_edit,o=[];for(const x of ['undo',5,null,'__proto__'])o.push(await f(x).then(()=>1,()=>0));return o})()")
        check("only the four words are taken", no == [0, 0, 0, 0], no)
    run({"text": True}, then)


# ---- 2, 4 and 5: keys, back, Settings, search (nothing from Python needed)
def page():
    def then(a):
        n = lambda s: a.js(f"document.querySelectorAll('{s}').length")  # noqa: E731
        check("typing ? in a field stays typing", a.key("?", on="document.querySelector('#t')") and not n(".keys"))
        check("? opens the sheet", a.key("?", on="document.body") is False and n(".keys") == 1)
        check("the app's keys and the kit's are in it", a.js("document.querySelector('.keys').textContent.includes('Jump somewhere')&&document.querySelector('.keys').textContent.includes('Full screen')"), a.js("document.querySelector('.keys').textContent"))
        check("the list for an app's own check", a.js("Suite.keyList().map(g=>g[0])") == ["Anywhere", "Window"])
        check("behind it back and / do nothing", a.key("ArrowLeft", on="document.body", altKey=True) is False and a.key("/", on="document.body") and a.js("log.length") == 0)
        a.key("?", on="document.body")
        closing = a.js("!document.querySelector('.veil:not(.leaving)')")  # at once, before its animation
        check("? closes it again", closing and wait(lambda: n(".keys") == 0, 5), (closing, n(".keys")))
        check("/ goes to the search field", a.key("/", on="document.body") is False and a.js("[document.activeElement.id,document.activeElement.selectionEnd]") == ["q", 3])
        check("/ in a field stays typing", a.key("/", on="document.querySelector('#t')"))
        a.js("document.activeElement.blur()")
        a.key(",", on="document.querySelector('#t')", ctrlKey=True)
        check("Ctrl , opens Settings, also from a field", n(".setgrid") == 1)
        a.key("f", on="document.body", ctrlKey=True)
        check("Ctrl F leaves Settings and goes to the search field", n(".setgrid") == 0 and a.js("document.activeElement.id") == "q")
        a.js("Suite.settings(true)")
        a.key("ArrowLeft", on="document.body", altKey=True)
        check("Alt Left closes Settings first", n(".setgrid") == 0 and a.js("log.length") == 0)
        a.key("ArrowLeft", on="document.body", altKey=True)
        check("then it is the app's back()", a.js("log") == ["back"])
        check("Alt Left in a field stays with the field", a.key("ArrowLeft", on="document.querySelector('#t')", altKey=True) and a.js("log.length") == 1)
        a.key("ArrowLeft", on="document.body", altKey=True, repeat=True)
        check("held down it counts once", a.js("log.length") == 1)
        a.js("document.querySelector('#t').dispatchEvent(new MouseEvent('mouseup',{bubbles:true,cancelable:true,button:3}))")
        check("the mouse's side button does the same", a.js("log.length") == 2)
        a.js("window.d=Suite.dialog({title:'D',body:Suite.el('p','','x')})")
        a.js("document.querySelector('.dialog').dispatchEvent(new MouseEvent('mouseup',{bubbles:true,cancelable:true,button:3}))")
        a.key(",", ctrlKey=True)
        check("nothing behind an open dialog", a.js("log.length") == 2 and n(".setgrid") == 0)
        a.js("d.close();document.body.addEventListener('keydown',e=>{if(e.key==='?')e.preventDefault()},{once:true})")
        a.key("?", on="document.body")
        check("a key the app used itself is left alone", n(".keys") == 0)
        check("without parts in Python nothing of them is there", a.js("Object.keys(window.pywebview.api).filter(n=>/edit|size|keep|word|drag.|stay|startup|hotkey|parts/.test(n))") == [] and a.more is None)
    run(None, then, init="{keys:[['Anywhere',[['Ctrl K','Jump somewhere']]]],back:()=>log.push('back'),settingsKey:true,search:'#q'}")

    def slash(a):
        check("slash: false leaves / alone, Ctrl F works", a.key("/", on="document.body") and a.js("document.activeElement.id") != "q" and a.key("f", on="document.body", ctrlKey=True) is False and a.js("document.activeElement.id") == "q")
    run(None, slash, init="{search:()=>document.querySelector('#q'),slash:false}")


# ---- 3: where one left off
def keep():
    d = folder()
    spec = {"keep": {"tab": ("one", "two"), "scroll": range(0, 100000), "open": "id", "wide": bool}}

    def first(a):
        check("nothing kept yet", a.js("Suite.kept('tab')") is None)
        a.js("Suite.keep('tab','two');Suite.keep('scroll',12.4);Suite.keep('scroll',345.6);Suite.keep('open','v.17:a-b');Suite.keep('wide',true)")
        check("written a moment later", wait(lambda: (d / "left.json").exists() and a._read("left.json") == {"tab": "two", "scroll": 346, "open": "v.17:a-b", "wide": True}, 5), a.kept("left.json"))
        for k, v in (("tab", "three"), ("tab", "typed text"), ("open", "a b"), ("open", "../x"), ("open", "x" * 81), ("scroll", -5), ("scroll", True), ("other", 1), ("wide", 1)):
            no = a.js(f"window.pywebview.api.win_keep({json.dumps(k)},{json.dumps(v)}).then(()=>1,()=>0)")
            check(f"refused: {k} = {str(v)[:12]}", no == 0)
        a.js("Suite.keep('scroll',7);document.querySelector('#wclose').click()")
        check("the X keeps the last change too", a.shell.wait(20) and a._read("left.json")["scroll"] == 7, a.kept("left.json"))
    run(spec, first, data=d)

    def second(a):
        check("there at the next start", a.js("(async()=>[await Suite.kept('tab',['one','two']),await Suite.kept('scroll'),await Suite.kept('open',i=>i==='v.17:a-b'),await Suite.kept('wide')])()") == ["two", 7, "v.17:a-b", True])
        check("an id that is gone counts as nothing", a.js("(async()=>[await Suite.kept('open',new Set(['other'])),await Suite.kept('open',[])])()") in ([None, None], [{}, {}]))
    run(spec, second, data=d)
    (d / "left.json").write_text(json.dumps({"tab": "gone", "scroll": "x", "open": 5, "old": 1}), "utf-8")
    run(spec, lambda a: check("old and damaged values count as nothing", a.js("window.pywebview.api.win_kept()") == {}, a.js("window.pywebview.api.win_kept()")), data=d)
    clean(d)


# ---- 6: text size
def size():
    d = folder()

    def lined(a):
        """Title bar, buttons, drag strips and the gear are where they belong and can be pressed."""
        return a.js("""(()=>{const b=document.querySelector('.chrome').getBoundingClientRect(),o=[];
          if(b.left||b.top||Math.abs(b.right-innerWidth)>1)o.push('bar '+b.right+' of '+innerWidth);
          for(const s of ['#wmin','#wzoom','#wclose','#wfull','#gear']){const r=document.querySelector(s).getBoundingClientRect(),n=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);if(!n||!n.closest(s))o.push(s+' covered');if(r.right>innerWidth||r.bottom>b.bottom)o.push(s+' outside')}
          for(const s of ['.rz.n','.rz.nw','.rz.ne']){const r=document.querySelector(s).getBoundingClientRect();if(r.top!==0)o.push(s)}
          if(document.documentElement.scrollWidth>innerWidth)o.push('too wide');return o})()""")

    def then(a):
        z = lambda: round(a.stand("state")["zoom"], 2)  # noqa: E731
        base = a.js("devicePixelRatio")
        check("starts at 100 %", z() == 1)
        check("Ctrl + makes it larger", a.key("+", on="document.querySelector('#t')", ctrlKey=True) is False and wait(lambda: z() == 1.1, 5), z())
        a.key("=", on="document.body", ctrlKey=True)
        check("Ctrl = too, and a word says so", wait(lambda: z() == 1.2, 5) and a.js("document.querySelectorAll('.toast').length") == 1 and "120 %" in a.js("document.querySelector('.toast').textContent"))
        a.key("0", on="document.body", ctrlKey=True)
        check("Ctrl 0: normal", wait(lambda: z() == 1, 5))
        for _ in range(4):
            a.key("-", on="document.body", ctrlKey=True)
        check("80 % is the smallest", wait(lambda: z() == 0.8, 5) and not lined(a), (z(), lined(a)))
        a.js("Suite.settings(true)")
        check("a row in Settings", "Text size" in a.js("document.querySelector('.setgrid').textContent"))
        for _ in range(9):
            a.js("document.querySelector('.setgrid [title=Larger]').click()")
        check("150 % is the largest", wait(lambda: z() == 1.5, 5) and "150 %" in a.js("document.querySelector('.setgrid').textContent"), z())
        a.js("Suite.settings(false)")
        time.sleep(0.5)
        check("150 %: title bar, buttons and edges line up", lined(a) == [] and abs(a.js("devicePixelRatio") - base * 1.5) < 0.01, lined(a))
        for size_ in (150, 90, 130):
            a.js(f"window.pywebview.api.win_size({size_})")
            time.sleep(0.4)
            for what in ("full screen", "back", "large", "back from large"):
                n = len(a.full.log)
                a.js("Suite.fullscreen()" if what in ("full screen", "back") else "document.querySelector('#wzoom').click()")
                ok = wait(lambda: len(a.full.log) >= n + 2 and not a.full.hidden, 12)
                check(f"{size_} %: {what} shows by its own picture, not by the timer", ok and a.full.log[-1]["why"] in ("stage", "frame"), list(a.full.log)[-2:])
                time.sleep(0.2)
            check(f"{size_} %: lined up afterwards", lined(a) == [], lined(a))
        no = a.js("(async()=>{const o=[];for(const x of [70,160,105,'100',null,1.5])o.push(await window.pywebview.api.win_size(x).then(()=>1,()=>0));return o})()")
        check("only 80 to 150 in tens", no == [0] * 6, no)
        a.js("window.pywebview.api.win_size(120)")
    run({"size": True}, then, data=d)

    def again(a):
        check("kept until next time, from the first picture on", round(a.stand("state")["zoom"], 2) == 1.2 and a.js("Suite.settings(true)||document.querySelector('.setgrid').textContent.includes('120 %')"))
    run({"size": True}, again, data=d)
    clean(d)


def told():
    """A setting that can't be saved is said; a menu too long for the window shows that there is more."""
    d = folder()

    def then(a):
        said = lambda: a.js("[...document.querySelectorAll('.toast')].map(n=>n.textContent).join('|')")  # noqa: E731
        away = lambda: a.js("document.querySelectorAll('.toast').forEach(n=>n.remove())")  # noqa: E731
        a.js("Suite.settings(true)")
        flip = lambda label: a.js(f"document.querySelector('.setgrid [aria-label=\"{label}\"]').click()")  # noqa: E731
        real, a._write = a._write, lambda name, v: False
        for label in ("Reduce motion", "Mark misspelled words"):
            away()
            time.sleep(0.8)  # the same text again within 0.7 s is one toast
            flip(label)
            check(f"{label}: not saved, and that is said", wait(lambda: "be saved" in said(), 5) and "Less motion" not in said(), said())
        away()
        time.sleep(0.8)
        a.js("document.querySelector('.setgrid [title=Larger]').click()")
        check("text size too", wait(lambda: "be saved" in said(), 5), said())
        a._write = real
        away()
        flip("Mark misspelled words")
        time.sleep(0.5)
        check("saved again: nothing is said", said() == "", said())
        a.js("Suite.settings(false)")
        time.sleep(0.4)

        ends = lambda: a.js("[...document.querySelectorAll('.menu:not(.leaving) .menu-edge')].map(n=>n.classList.contains('on')?1:0).join('')")  # noqa: E731
        menu = lambda n, o="{}": a.js(f"void Suite.menu({{x:20,y:60}},Array.from({{length:{n}}},(_,i)=>({{text:'Row '+i,value:i}})),{o})")  # noqa: E731
        menu(5)
        check("a short menu has no arrows", ends() == "00", ends())
        a.shut()
        time.sleep(0.4)
        for o in ("{}", "{filter:'Find a row'}"):
            menu(80, o)
            time.sleep(0.4)
            seen = lambda s: a.js(f"""(()=>{{const m=document.querySelector('.menu:not(.leaving)').getBoundingClientRect(),r=document.querySelector('.menu:not(.leaving) .menu-edge.{s} .ic').getBoundingClientRect(),
              f=document.querySelector('.menu:not(.leaving) .find');return r.top>=(f?f.getBoundingClientRect().bottom-1:m.top)&&r.bottom<=m.bottom&&r.width>10}})()""")  # noqa: E731
            check(f"a long one says there is more below {o}", ends() == "01" and seen("down"), (ends(), seen("down")))
            for _ in range(5):
                a.key("PageDown")
            check(f"in the middle both ways {o}", wait(lambda: ends() == "11", 5) and seen("up") and seen("down"), (ends(), seen("up"), seen("down")))
            a.key("PageDown", on="document.activeElement")
            for _ in range(6):
                a.key("PageDown")
            check(f"at the end only above {o}", wait(lambda: ends() == "10", 5), ends())
            a.shut()
            time.sleep(0.4)
    run({"size": True, "words": True}, then, data=d)
    clean(d)


# ---- 7: red lines
def red():
    d = folder()
    text_ = "I definately walked to the chapter\u2019s end and recieve Zorvath. " * 3

    def tools(a):
        a.js("window.raw=false;addEventListener('contextmenu',e=>{if(raw)e.stopImmediatePropagation()},true)")

        def mark(word, sel="#area"):
            """Chromium itself says whether the word is marked; for that the kit's menu must not come first. Then the menu, for its rows."""
            a.shut()
            a.js("raw=true")
            got = click(word, sel)
            a.js("raw=false")
            click(word, sel)
            return got

        def click(word, sel):
            raw = a.js("raw")
            at = a.js(f"""(()=>{{const n=document.querySelector('{sel}');n.scrollIntoView({{block:'center'}});const c=document.createElement('div'),s=getComputedStyle(n),b=n.getBoundingClientRect();let r;
              if(n.value===undefined){{r=document.createRange();const i=n.textContent.indexOf({json.dumps(word)});r.setStart(n.firstChild,i);r.setEnd(n.firstChild,i+{len(word)});r=r.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2,devicePixelRatio]}}
              for(const p of ['font','letterSpacing','padding','border','width','lineHeight','whiteSpace','overflowWrap','boxSizing'])c.style[p]=s[p];c.style.cssText+=`;position:fixed;left:${{b.left}}px;top:${{b.top}}px;visibility:hidden;white-space:pre-wrap`;
              c.textContent=n.value;document.body.append(c);r=document.createRange();const i=n.value.indexOf({json.dumps(word)});r.setStart(c.firstChild,i);r.setEnd(c.firstChild,i+{len(word)});r=r.getBoundingClientRect();c.remove();return [r.left+r.width/2,r.top+r.height/2,1]}})()""")
            n = len(a.of("marked"))
            for kind in ("mouseDown", "mouseUp"):
                a.stand("input", event={"type": kind, "button": "right", "x": round(at[0]), "y": round(at[1]), "clickCount": 1})
            if not raw:
                return wait(lambda: a.rows() != [], 3)
            return a.of("marked")[-1]["word"] if wait(lambda: len(a.of("marked")) > n, 5) else "no click"

        def shut():
            a.shut()
            time.sleep(0.4)
        return mark, shut

    def press(a, sel):
        at = a.js(f"(r=>[r.left+45,r.top+17])(document.querySelector('{sel}').getBoundingClientRect())")
        for kind in ("mouseDown", "mouseUp"):
            a.stand("input", event={"type": kind, "button": "left", "x": round(at[0]), "y": round(at[1]), "clickCount": 1})
        time.sleep(2)

    def then(a):
        mark, shut = tools(a)
        press(a, "#area")
        got = {}
        for w in ("definately", "walked", "chapter\u2019s", "Zorvath"):
            want = w if w in ("definately", "Zorvath") else ""
            wait(lambda: got.update({w: mark(w)}) or got[w] == want, 6)
            if w == "definately":
                rows = a.rows()
            shut()
        check("Chromium marks the wrong words and only those", got == {"definately": "definately", "walked": "", "chapter\u2019s": "", "Zorvath": "Zorvath"}, got)
        check("the menu begins with what was meant", rows[:1] == ["definitely"] and "Add to my words" in rows and rows[-4:] == ["Cut", "Copy", "Paste", "Select all"], rows)  # Chromium selects a marked word at a right-click
        mark("definately")
        a.choose("definitely")
        check("a click puts it in", a.js("document.querySelector('#area').value").startswith("I definitely walked"), a.js("document.querySelector('#area').value")[:40])
        a.js("document.execCommand('undo')")
        check("one undo takes it back", a.js("document.querySelector('#area').value") == text_)
        mark("Zorvath")
        at = a.js("(n=>[n.selectionStart,n.selectionEnd,true])(document.querySelector('#area'))")
        was = a.js("document.activeElement.id")
        wait(lambda: not a.js("document.querySelector('.menu').getAnimations({subtree:true}).length"), 5)  # until it stands there whole, a press goes through it
        q = a.js("(r=>[r.left+r.width/2,r.top+r.height/2])([...document.querySelectorAll('.menu:not(.leaving) .item')].find(r=>r.textContent==='Add to my words').getBoundingClientRect())")
        for kind in ("mouseDown", "mouseUp"):
            a.stand("input", event={"type": kind, "button": "left", "x": round(q[0]), "y": round(q[1]), "clickCount": 1})
        time.sleep(0.25)
        check("the text keeps the focus under the menu", was == "area" == a.js("document.activeElement.id"), was)
        check("my own word is kept", a._read("words.json") == {"words": ["Zorvath"]}, a.kept("words.json"))
        time.sleep(2.5)
        where = "(n=>[n.selectionStart,n.selectionEnd,document.activeElement===n])(document.querySelector('#area'))"
        check("the caret stays where it was", a.js(where) == at, (at, a.js(where)))
        left = mark("recieve")  # the first look: a press of the mouse would bring marks back by itself
        check("the other marks stay without a click", left == "recieve", left)
        shut()
        ok = wait(lambda: mark("Zorvath") == "" or shut(), 8)
        check("and no longer marked", ok)
        check("it can be taken out again", "Remove from my words" in a.rows(), a.rows())
        shut()
        press(a, "#rich")
        ok = wait(lambda: mark("definately", "#rich") == "definately" or shut(), 8)
        rows = a.rows()
        if rows:
            a.choose("definitely")
        check("rich text: marked and put right", ok and "definitely" in a.js("document.querySelector('#rich').textContent"), rows)
        a.js("(()=>{const t=document.querySelector('#t');t.focus();t.value='definately'})()")
        time.sleep(1)
        check("a field that doesn't ask has no red lines", mark("definately", "#t") == "")
        shut()
        a.js("Suite.settings(true);document.querySelector('[aria-label=\"Mark misspelled words\"]').click()")
        time.sleep(0.5)
        a.js("Suite.settings(false);document.querySelector('#area').focus()")
        time.sleep(1)
        check("the switch in Settings takes them away", mark("recieve") == "" and a._read("settings.json")["spelling"] is False and "Cut" in "".join(a.rows()), a.rows())
        shut()
        a.js("window.pywebview.api.win_spelling(true)")
        time.sleep(1)
        # a long chapter: 10,000 words, and the page keeps drawing
        long = " ".join(f"{w} and" for w in list(a.more.spelling().words)[2000:7000] if w.isalpha())
        file = d / "net.json"
        a.stand("netlog", file=str(file))
        slow = a.js(f"""(async()=>{{const n=document.querySelector('#area');n.value='';n.focus();let worst=0,at=performance.now(),go=true;const f=()=>{{const t=performance.now();worst=Math.max(worst,t-at);at=t;if(go)requestAnimationFrame(f)}};requestAnimationFrame(f);
          const c=new MessageChannel();await new Promise(r=>setTimeout(r,100));worst=0;document.execCommand('insertText',false,{json.dumps(long)});const typed=worst;await new Promise(r=>setTimeout(r,300));worst=0;await new Promise(r=>setTimeout(r,4000));
          for(let i=0;i<30;i++){{document.execCommand('insertText',false,i%6?'x':' ');await new Promise(r=>setTimeout(r,40))}}go=false;return worst}})()""", 60)
        words_ = len(long.split())
        check(f"a chapter of {words_:,} words: the page never stands still for 200 ms", words_ > 8000 and slow < 200, slow)
        a.stand("netlog")
        log = file.read_text("utf-8", "replace")
        import re
        hosts = set(re.findall(r'https?://([^/"\\ ]+)', log))
        check("nothing goes online", len(log) > 200 and not hosts and not [m for m in a.of("dictionary") if m["what"] != "initialized"] and not a.of("blocked"), (hosts, a.of("dictionary"), a.of("blocked"), len(log)))
        check("no word list of Chromium's own", not [p for p in (d / ".window").rglob("*") if p.name.lower() == "dictionaries" and p.is_dir() and any(p.iterdir())] and not list((d / ".window").rglob("*.bdic")))
        no = a.js("(async()=>{const p=window.pywebview.api,o=[];for(const f of [()=>p.win_word('two words','add'),()=>p.win_word('<b>','add'),()=>p.win_word('x','other'),()=>p.win_words('x'),()=>p.win_words(Array(401).fill('a'))])o.push(await f().then(()=>1,()=>0));return o})()")
        check("only words are taken", no == [0] * 5, no)
    run({"words": True}, then, data=d, area=text_, spell="spellcheck=true")
    clean(d)

    def early(a):
        """A field that had the focus before anyone pressed anything: Chromium looks at it after the first word typed."""
        a.js("document.querySelector('#area').focus()")
        time.sleep(1.5)
        def word():
            for key in ("a", "Space"):
                for kind in ("keyDown", "char", "keyUp"):
                    a.stand("input", event={"type": kind, "keyCode": key})
        word()
        time.sleep(2.5)
        mark, shut = tools(a)
        got = mark("recieve")
        check("a field the page focused by itself: marked from the first word typed on", got == "recieve", got)
        shut()
        a.js("window.pywebview.api.win_word('Zorvath','ignore').then(()=>1)")
        time.sleep(2.5)
        got = mark("recieve")
        check("there too the other marks stay after a word is ignored", got == "recieve", got)
        shut()
        a.js("document.querySelector('#area').setSelectionRange(0,0)")
        word()
        time.sleep(2.5)
        got = mark("Zorvath")
        check("and the ignored one loses its mark with the next word typed", got == "", got)
        shut()
        a.js("document.querySelector('#t').focus()")
        a.js("document.querySelector('#area').focus()")
        a.js("window.pywebview.api.win_word('recieve','ignore').then(()=>1)")
        time.sleep(2.5)
        got = mark("definately")
        check("and when the page gave the focus back: no mark is lost", got == "definately", got)
        shut()
    run({"words": True}, early, area=text_, spell="spellcheck=true")
    book = {"words": ["Zorvath"], "got": []}

    def own(a):
        r = a.js("window.pywebview.api.win_words(['Zorvath','Zorvath\u2019s','Borin','recieve'])")
        a.js("window.pywebview.api.win_word('Borin','add')")
        r2 = a.js("window.pywebview.api.win_words(['Zorvath','Borin'])")
        book["words"] = []
        a.more.new_words()
        r3 = a.js("window.pywebview.api.win_words(['Zorvath'])")
        check("an app with a list per book keeps it itself", r == ["Borin", "recieve"] and r2 == [] and r3 == ["Zorvath"] and book["got"] == [("Borin", True)] and not (a.data / "words.json").exists(), (r, r2, r3, book))
    run({"words": True}, own, app={"own_words": lambda: book["words"], "own_word": lambda w, add: (book["got"].append((w, add)), book["words"].append(w))[0]})


# ---- 8: files dragged out
def drag():
    d = folder()
    (d / "ok").mkdir()
    (d / "secret").mkdir()
    for n in ("ok/a.wav", "ok/b.wav", "secret/c.txt"):
        (d / n).write_text("x")
    files = {"a": d / "ok/a.wav", "b": d / "ok/b.wav", "gone": d / "ok/none.wav", "out": d / "secret/c.txt", "up": d / "ok/../secret/c.txt", "dir": d / "ok"}
    app = {"drag_file": files.get, "drag_folders": lambda: [d / "ok"]}

    def then(a):
        def go(ids, down=True):
            n, t = len(a.of("dragged")), len(a.of("drag-end"))
            if down:
                a.js("document.querySelector('#file').scrollIntoView()")
                p = a.js("(r=>[r.left+20,r.top+10])(document.querySelector('#file').getBoundingClientRect())")
                a.stand("input", event={"type": "mouseDown", "button": "left", "x": round(p[0]), "y": round(p[1]), "clickCount": 1})
                time.sleep(0.1)
            r = a.js(f"window.pywebview.api.win_dragout({json.dumps(ids)}).catch(()=>'refused')")
            if r != "refused" and r["ok"]:
                wait(lambda: len(a.of("drag-end")) > t, 5)
            a.stand("input", event={"type": "mouseUp", "button": "left", "x": 5, "y": 300, "clickCount": 1})
            return r, [Path(f).name for m in a.of("dragged")[n:] for f in m["files"]]
        check("one file", go(["a"]) == ({"ok": True}, ["a.wav"]))
        check("several files", go(["a", "b", "a"]) == ({"ok": True}, ["a.wav", "b.wav"]))
        for what, ids in (("a made-up id", ["nope"]), ("a path instead of an id", [str(d / "ok/a.wav")]), ("a file that is gone", ["gone"]), ("a file outside the allowed folder", ["out"]), ("the same by a way round", ["up"]), ("a folder", ["dir"]), ("one good, one bad", ["a", "out"])):
            r = go(ids)
            check(f"not {what}", r == ({"ok": False, "why": "gone"}, []), r)
        check("odd messages are refused", [go(x)[0] for x in ([], "a", [5], ["a"] * 51)] == ["refused"] * 4)
        check("button already let go: no drag starts", go(["a"], down=False) == ({"ok": False}, []))
        a.js("Suite.dragOut(document.querySelector('#file'),()=>['a'])")
        check("the page's own drag is stopped, ours starts", a.js("document.querySelector('#file').draggable&&!document.querySelector('#file').dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true}))"))
        time.sleep(0.4)
        check("the page is told nothing about paths", "ok/a" not in json.dumps(go(["a"])[0]).replace("\\\\", "/"))
        check("free for the next one", not a.more._dragging.locked() and not a.shell.patient)
    run({"drag": True}, then, app=app, data=d)

    def held_up(a):
        a.stand("input", event={"type": "mouseDown", "button": "left", "x": 200, "y": 300, "clickCount": 1})
        time.sleep(0.1)
        big = "x" * 200_000  # more than the pipe takes while nobody reads
        a.js("window.pywebview.api.win_dragout(['a'])")
        for _ in range(3):
            a.shell.post("js", code=f"void '{big}'")
        check("a drag that lasts longer than the window may be silent does not end the app", wait(lambda: a.of("drag-end"), 20) and a.js("1+1") == 2 and not a.shell.gone.is_set())
    old, shellwin.STALL_LIMIT = shellwin.STALL_LIMIT, 1.0
    try:
        run({"drag": True}, held_up, app={**app, "check_parts": {"drag": {"lasts": 4000}}}, data=d)
    finally:
        shellwin.STALL_LIMIT = old
    clean(d)


# ---- the icon beside the clock
def tray():
    d = folder()
    clicks = []
    app = {"tray_menu": lambda: [{"id": "one", "text": "Phone & PC", "on": True}, {"id": "two", "text": "Off", "off": True}, {"text": "More", "items": [{"id": "deep", "text": "Deep"}]}], "tray_click": clicks.append}

    def then(a):
        s = a.stand("state")
        check("the icon is there", s["tray"] and s["tip"] == "Trial", (s, a.logs))
        check("another text", a.more.put(tip="Phone connected") and a.stand("state")["tip"] == "Phone connected")
        m = a.stand("menu")
        check("its menu: Open, the app's rows, Quit", [x["text"] for x in m if x["type"] != "separator"] == ["Open Trial", "Phone && PC", "Off", "More", "Quit Trial"] and m[2]["on"] and m[3]["off"], m)
        a.stand("pick", text="Phone && PC")
        a.stand("pick", text="Deep")
        check("a click goes to the app", wait(lambda: clicks == ["one", "deep"], 5), clicks)
        a.tray_menu = lambda: 1 / 0
        check("an app that fails still has Open and Quit", [x["text"] for x in a.stand("menu") if x["type"] != "separator"] == ["Open Trial", "Quit Trial"])
        # the first X: a question, the window still there
        a.js("document.querySelector('#wclose').click()")
        check("the first X says so and offers Quit instead", wait(lambda: a.js("!!document.querySelector('.dialog')"), 5) and a.js("[...document.querySelectorAll('.dialog .btn')].map(b=>b.textContent)") == ["Close", "Quit instead", "OK"], a.js("[...document.querySelectorAll('.dialog .btn')].map(b=>b.textContent)"))
        check("the window waits for the answer", a.visible() and a.asked == 0)
        a.js("document.querySelector('.dialog .primary').click()")
        check("then it is put away and stays loaded", wait(lambda: not a.visible(), 5) and a.js("1+1") == 2 and a.asked == 0 and not a.shell.gone.is_set())
        check("the question has gone before that", not a.js("!!document.querySelector('.dialog')"))
        a.stand("real")
        check("the page knows that nobody sees it", wait(lambda: a.js("document.hidden"), 5))
        a.js("window.n=0;setInterval(()=>n++,20);const f=()=>{window.r=(window.r||0)+1;requestAnimationFrame(f)};f();1")
        time.sleep(1)
        x = a.js("[n,window.r||0]")
        time.sleep(3)
        y = a.js("[n,window.r||0]")
        check("away it draws nothing and its timers slow down", y[1] == x[1] and y[0] - x[0] <= 6, (x, y))
        a.shell.do("focused")
        a.stand("click")
        check("a click on the icon brings it back", wait(a.visible, 5) and wait(lambda: not a.js("document.hidden"), 5))
        n = a.asked
        a.js("document.querySelector('#wclose').click()")
        check("the next X asks nothing any more", wait(lambda: not a.visible(), 5) and a.asked == n and not a.js("!!document.querySelector('.dialog')"))
        u.PostMessageW(a.hwnd, suitewin.WM_BRING, 0, 0)
        check("a second start brings it back", wait(a.visible, 5))
        a.alt_f4()
        check("Alt+F4 and the taskbar's Close put it away as well", wait(lambda: not a.visible(), 5) and a.asked == n)
        check("its place is saved when it goes", (d / "window.json").exists())
        a.stand("menu")
        a.stand("pick", text="Quit Trial")
        check("Quit ends it for good", a.shell.wait(20) and a.shell.closed and a.asked == n + 1)
    run({"tray": True}, then, app=app, data=d, icon=ICON)

    def again(a):
        a.js("document.querySelector('#wclose').click()")
        check("the question comes once, not at every start", wait(lambda: not a.visible(), 5))
        t = time.monotonic()
        u.PostMessageW(a.hwnd, 0x0010, 0, 0)
        check("a close message from another program ends it, also when it is put away", a.shell.wait(20) and a.shell.closed and time.monotonic() - t < 10)
    run({"tray": True}, again, data=d, icon=ICON)

    def message(a):
        u.PostMessageW(a.hwnd, 0x0010, 0, 0)
        check("a close message ends the visible window: a restart leaves one program", a.shell.wait(20) and a.shell.closed and a.asked == 1)
    run({"tray": True}, message, data=d, icon=ICON)

    def off(a):
        a.js("Suite.settings(true);document.querySelector('[aria-label=\"Stay beside the clock when closed\"]').click()")
        check("the switch is kept", wait(lambda: a.kept("settings.json").get("stay_by_clock") is False, 5))
        a.js("document.querySelector('#wclose').click()")
        check("switched off: the X ends the app as ever", a.shell.wait(20) and a.shell.closed and a.asked == 1)
    run({"tray": True}, off, data=d, icon=ICON)
    clean(d)

    def broken(a):
        check("no picture, no icon: it is said", not a.more.tray and any("no icon" in x for x in a.logs), a.logs)
        a.js("document.querySelector('#wclose').click()")
        check("without an icon the X really closes", a.shell.wait(20) and a.shell.closed)
    run({"tray": True}, broken, icon=Path(r"C:\made up\none.ico"))


# ---- closing while put away, questions, races
def away():
    told = {"stay_told": True}

    def start(then, **kw):
        d = folder()
        (d / "settings.json").write_text(json.dumps(kw.pop("kept", told)), "utf-8")
        run({"tray": True}, then, data=d, icon=ICON, **kw)
        clean(d)

    def refuses(a):
        a.js("document.querySelector('#wclose').click()")
        wait(lambda: not a.visible(), 5)
        a.close_does = lambda: False
        a.quit()
        check("the app does not want to end: its window comes back", wait(a.visible, 5) and not a.shell.gone.is_set())
        a.js("document.querySelector('#wclose').click()")
        wait(lambda: not a.visible(), 5)
        go = threading.Event()
        a.close_does = lambda: go.wait(20)
        a.quit()
        check("the app asks something first: the window comes back so it can be seen", wait(a.visible, 6) and not a.shell.gone.is_set())
        go.set()
        check("and ends after the answer", a.shell.wait(20) and a.shell.closed)
    start(refuses)

    def first_question(a):
        a.js("document.querySelector('#wclose').click()")
        wait(lambda: a.js("!!document.querySelector('.dialog')"), 5)
        u.PostMessageW(a.hwnd, 0x0010, 0, 0)
        check("a close message during the first question ends it at once", a.shell.wait(15) and a.shell.closed)
    start(first_question, kept={})

    def instead(a):
        a.js("document.querySelector('#wclose').click()")
        wait(lambda: a.js("!!document.querySelector('.dialog')"), 5)
        a.js("void [...document.querySelectorAll('.dialog .btn')].find(b=>b.textContent==='Quit instead').click()")
        check("Quit instead quits", a.shell.wait(15) and a.shell.closed and a.asked == 1 and a.kept("settings.json").get("stay_told") is True)
    start(instead, kept={})

    def both(a):
        go = threading.Event()
        a.more.stay = False
        a.close_does = lambda: (go.wait(20), a.asked > 1)[1]  # the X is refused, the close message after it is not
        a.js("document.querySelector('#wclose').click()")
        wait(lambda: a.asked == 1, 5)
        u.PostMessageW(a.hwnd, 0x0010, 0, 0)
        time.sleep(0.5)
        go.set()
        check("a close message that comes while the X is being asked about is not lost", a.shell.wait(15) and a.shell.closed and a.asked == 2, a.asked)
    start(both)

    def full(a):
        a.js("Suite.fullscreen()")
        wait(lambda: a.full.on and not a.full.hidden, 10)
        a.js("document.querySelector('#wclose').click()")
        gone = wait(lambda: not a.visible(), 5)
        a.stand("click")
        check("put away in full screen it comes back", gone and wait(a.visible, 5) and a.js("1+1") == 2)
    start(full)

    def hangs(a):
        a.shell.post("js", code="(()=>{const t=Date.now();while(Date.now()-t<7000);})()")
        time.sleep(0.3)
        a.alt_f4()
        check("a page that hangs is put away all the same", wait(lambda: not a.visible(), 6))
        time.sleep(3)
    start(hangs, kept={})


# ---- start with Windows
def startup():
    key = rf"Software\OverarchKitCheck-{os.getpid()}"
    real = r"Software\Microsoft\Windows\CurrentVersion\Run"

    def entries(at):
        out = {}
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, at) as k:
                for i in range(winreg.QueryInfoKey(k)[1]):
                    n, v, _ = winreg.EnumValue(k, i)
                    out[n] = v
        except FileNotFoundError:
            pass  # no such key
        except OSError as e:
            if e.winerror != 259:
                raise
            return entries(at)  # an entry was taken out between the count and the reading
        return out
    before = entries(real)
    want = '"C:\\made up\\trial.exe" "C:\\made up\\trial.pyw" --quiet-start'

    def then(a):
        check("off until the owner turns it on", a.js("window.pywebview.api.win_parts()")["startup"] == {"on": False, "blocked": False} and entries(key + r"\Run") == {})
        a.js("Suite.settings(true)")
        a.js("document.querySelector('[aria-label=\"Start with Windows\"]').click()")
        check("the switch writes one entry with the app's own command", wait(lambda: entries(key + r"\Run") == {"Trial": want}, 5), entries(key + r"\Run"))
        check("read back as on", a.more.startup() == {"on": True, "blocked": False})
        check("the icon's menu shows it", [x["on"] for x in a.stand("menu") if x["text"] == "Start with Windows"] == [True])
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, key + r"\Approved") as k:
            winreg.SetValueEx(k, "Trial", 0, winreg.REG_BINARY, bytes([3] + [0] * 11))
        a.js("Suite.settings(false);Suite.settings(true)")
        check("switched off in Task Manager: off, and Settings says where", wait(lambda: "Task Manager" in a.js("document.querySelector('.setgrid').textContent"), 5) and a.js("document.querySelector('[aria-label=\"Start with Windows\"]').getAttribute('aria-checked')") == "false")
        a.more.win_startup(True)
        check("never forced back on", a.more.startup() == {"on": False, "blocked": True} and entries(key + r"\Approved")["Trial"][0] == 3)
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key + r"\Approved", 0, winreg.KEY_SET_VALUE) as k:
            winreg.SetValueEx(k, "Trial", 0, winreg.REG_BINARY, bytes([2] + [0] * 11))
        a.stand("menu")
        a.stand("pick", text="Start with Windows")
        check("switched off: the entry is gone", wait(lambda: entries(key + r"\Run") == {}, 5) and a.more.startup() == {"on": False, "blocked": False})
        a.more.win_startup(False)
        check("off twice does no harm", entries(key + r"\Run") == {})
    try:
        run({"tray": True, "startup": True}, then, app={"check_run_key": key}, icon=ICON)
        run({"tray": True, "startup": True}, lambda a: check("a check without a made-up key writes nothing", a.more.win_startup(True) == {"on": False, "blocked": False}), icon=ICON)
        quiet()
    finally:
        for sub in (r"\Run", r"\Approved", ""):
            try:
                winreg.DeleteKey(winreg.HKEY_CURRENT_USER, key + sub)
            except FileNotFoundError:
                pass  # never made
    check("the owner's real entries are untouched", entries(real) == before)
    check("the made-up key is gone", entries(key + r"\Run") == {})


def quiet():
    d = folder()
    place = {"rect": [100, 100, 1100, 800], "max": False}
    (d / "window.json").write_text(json.dumps(place), "utf-8")
    calls = []

    def then(a):
        check("a quiet start shows only the icon", wait(lambda: a.of("quiet"), 10) and not a.visible() and not a.shell.shown.is_set() and a.stand("state")["tray"] and calls == [1], (a.visible(), calls))
        a.stand("real")
        time.sleep(1.5)
        a.js("const f=()=>{window.r=(window.r||0)+1;requestAnimationFrame(f)};f();1")
        time.sleep(1)
        x = a.js("window.r||0")
        time.sleep(1.5)
        check("and draws nothing", a.js("window.r||0") - x <= 2 and a.js("document.hidden"), (x, a.js("[window.r,document.hidden]")))
        a.shell.do("focused")
        a.stand("click")
        check("a click opens the window", wait(a.visible, 5) and a.shell.shown.wait(5) and wait(lambda: not a.js("document.hidden"), 5))
    run({"tray": True, "startup": True}, then, app={"check_parts": {"quiet": True}, "started_quietly": lambda: calls.append(1)}, data=d, icon=ICON, shown=False)
    (d / "window.json").write_text(json.dumps(place), "utf-8")

    def never(a):
        wait(lambda: a.of("quiet"), 10)
        a.quit()
        check("ended without ever being shown", a.shell.wait(20) and a.shell.closed and json.loads((d / "window.json").read_text()) == place)
    run({"tray": True, "startup": True}, never, app={"check_parts": {"quiet": True}}, data=d, icon=ICON, shown=False)
    run({"tray": True, "startup": True}, lambda a: check("no icon possible: a quiet start shows the window after all", a.visible()), app={"check_parts": {"quiet": True}}, data=d, icon=Path(r"C:\made up\none.ico"))
    clean(d)


# ---- the hotkey
def hotkey():
    from kitwin import suiteparts
    good, no = ("Super+Alt+O", "Ctrl+Shift+F5", "Super+Ctrl+Alt+1", "Super+Shift+Space"), ("Ctrl+Alt+O", "Ctrl+Alt+Shift+O", "Ctrl+O", "O", "Alt+Super+O", "Super+Alt+", "Super+Alt+F25", "Alt+Shift+A", "Super+Alt+o", "", None, 5, "Super+Alt+O;")
    check("which keys will do", all(map(suiteparts.key_ok, good)) and not any(map(suiteparts.key_ok, no)), [k for k in good if not suiteparts.key_ok(k)] + [k for k in no if suiteparts.key_ok(k)])
    d = folder()

    def then(a):
        check("taken at the start", a.stand("state")["keys"] == ["Super+Alt+O"])
        a.stand("press", key="Super+Alt+O")
        check("the window is in front: the key puts it away", wait(lambda: not a.visible(), 5))
        a.stand("press", key="Super+Alt+O")
        check("again: it comes, ready to search", wait(a.visible, 5) and wait(lambda: a.js("document.activeElement.id") == "q", 5))
        a.stand("press", key="Super+Alt+O")
        wait(lambda: not a.visible(), 5)
        a.check_full_screen = True
        a.stand("press", key="Super+Alt+O")
        time.sleep(0.7)
        check("nothing while a program fills the screen", not a.visible())
        a.check_full_screen = False
        a.stand("press", key="Super+Alt+O")
        wait(a.visible, 5)
        a.js("Suite.settings(true)")
        check("Settings shows the keys", "Win Alt O" in a.js("document.querySelector('.setgrid').textContent"), a.js("document.querySelector('.setgrid').textContent"))
        a.js("[...document.querySelectorAll('.setgrid .btn')].find(b=>b.textContent==='Win Alt O').click()")
        wait(lambda: a.js("!!document.querySelector('.dialog')"), 5)
        a.key("q", "KeyQ", ctrlKey=True, altKey=True)
        check("Ctrl Alt with a letter is refused: it types on many keyboards", wait(lambda: "won\u2019t do" in a.js("document.querySelector('.dialog').textContent"), 5) and a.stand("state")["keys"] == ["Super+Alt+O"])
        a.key("t", "KeyT", metaKey=True, altKey=True)
        check("one that belongs to another program is said, the old one stays", wait(lambda: "belongs to another program" in a.js("document.querySelector('.dialog').textContent"), 5) and a.stand("state")["keys"] == ["Super+Alt+O"])
        a.key("p", "KeyP", metaKey=True, altKey=True)
        check("a free one is taken, the old one given back", wait(lambda: a.stand("state")["keys"] == ["Super+Alt+P"] and a.kept("settings.json").get("hotkey") == "Super+Alt+P", 5), (a.stand("state")["keys"], a.kept("settings.json")))
        time.sleep(0.5)
        a.js("document.querySelector('[aria-label=\"Show and hide from anywhere\"]').click()")
        check("switched off in Settings", wait(lambda: a.stand("state")["keys"] == [] and a.kept("settings.json").get("hotkey") == "", 5), (a.stand("state")["keys"], a.kept("settings.json")))
    run({"tray": True, "hotkey": "Super+Alt+O"}, then, init="{search:'#q'}", data=d, icon=ICON, app={"check_parts": {"taken": ["Super+Alt+T"]}})
    run({"tray": True, "hotkey": "Super+Alt+O"}, lambda a: check("stays off at the next start", a.stand("state")["keys"] == []), data=d, icon=ICON)
    clean(d)

    def late(a):
        check("taken by the old program after an update: it is said", a.stand("state")["keys"] == [] and a.js("window.pywebview.api.win_parts()")["hotkey"]["free"] is False)
        a.stand("free")
        check("and taken as soon as it is free", wait(lambda: a.stand("state")["keys"] == ["Super+Alt+O"], 5) and a.more.key_free)
    run({"tray": True, "hotkey": "Super+Alt+O"}, late, icon=ICON, app={"check_parts": {"taken": ["Super+Alt+O"]}})
    for wrong in ({"hotkey": "Super+Alt+O"}, {"startup": True}, {"nonsense": True}, {"tray": True, "hotkey": "Ctrl+Alt+O"}):
        try:
            suiteparts.Parts(App(folder_ := folder(), wrong), None, "x")
            check(f"refused at the start: {wrong}", False)
        except ValueError:
            check(f"refused at the start: {wrong}", True)
        clean(folder_)


ADDED = {}  # {"messages to the window": [...]}: what this kit says and the live one does not yet, emptied when it goes live
RUNTIME = NEXT / f".runtime-{os.getpid()}"  # deleted at the end: never a folder named from outside
ALL = [words, sync, nothing, first, picture, text, page, keep, size, red, drag, tray, away, startup, hotkey, told]


def runtime(on):
    """The shared program's files as hard links, with this kit's shell/app beside them. The shared one is only read."""
    end = time.monotonic() + 45  # the ended program's files stay locked until Windows has cleared it away
    while RUNTIME.exists():
        try:
            shutil.rmtree(RUNTIME)
        except OSError:
            if time.monotonic() > end:
                raise
            time.sleep(0.3)
    if not on:
        return
    shutil.copytree(SHARED, RUNTIME, copy_function=os.link, ignore=lambda d, names: ["app"] if Path(d).name == "resources" else [])
    shutil.copytree(NEXT / "shell" / "app", RUNTIME / "resources" / "app")


def main(names):
    if "--trace" in names:
        return trace()
    runtime(True)
    os.environ["OVERARCH_SHELL"] = str(RUNTIME)
    try:
        for f in ALL:
            if not names or f.__name__ in names:
                print(f"-- {f.__name__}", flush=True)
                f()
    finally:
        runtime(False)
    print(f"{count[0]} checks, {len(bad)} failed" + "".join(f"\n  {b}" for b in bad))
    return int(bool(bad))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
