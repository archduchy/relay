"""The shared window by itself, with a tiny app of its own: what an app can't try in its own checks. Hidden windows, temporary
data folders. Run under the lock: python check/shell_check.py [plain|talk|signout|guard|killed|ending|ways|local|front|through|notes] (all of them: about two minutes).
'low' runs only when it is named: a real window that waits on the taskbar for a few seconds."""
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
from ctypes import wintypes as W
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent
RUNTIME = Path(os.environ["OVERARCH_SHELL"]) if sys.argv[1:2] == ["app"] else ROOT / f".runtime-shell-{os.getpid()}"  # the shared program with this kit's shell/app in it: made at the start, gone at the end
SHARED = Path("D:/claude/overarch/shell/runtime")
os.environ["OVERARCH_SHELL"] = str(RUNTIME)
os.environ["TESTS_SILENT"] = "1"
pkg = types.ModuleType("kitwin")
pkg.__path__ = [str(ROOT / "shell"), str(ROOT)]
sys.modules["kitwin"] = pkg
from kitwin import shellwin, suitewin  # noqa: E402
import sound_check  # noqa: E402

u, nt = ctypes.WinDLL("user32"), ctypes.WinDLL("ntdll")
u.PostMessageW.argtypes = [W.HWND, W.UINT, W.WPARAM, W.LPARAM]
u.SendMessageTimeoutW.argtypes = [W.HWND, W.UINT, W.WPARAM, W.LPARAM, W.UINT, W.UINT, ctypes.POINTER(ctypes.c_size_t)]
bad, apps, last = [], [], [""]
PAGE = ("<!doctype html><meta charset=utf-8><title>t</title><body style='margin:0'><a id=a target=_blank href='https://example.com/clicked' "
        "style='position:fixed;inset:0;display:block'>link</a><script>window.here=1;const api=()=>window.pywebview.api</script>")


def check(name, ok, more=""):
    last[0] = name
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
    def __init__(self, data):
        self.data, self.hidden, self.title = Path(data), True, "Shell check"
        self.app_id = f"Shell.Check.{os.getpid()}"
        self.logs, self.news, self.losses, self.asked, self.failed = [], [], [], 0, 0
        self.close_does = lambda: True
        self.opens = lambda: self.shell.loaded.wait(60)
        self.look_load()
        apps.append(self)

    def log(self, text):
        self.logs.append(text)

    def _read(self, name):
        try:
            return json.loads((self.data / name).read_text("utf-8"))
        except FileNotFoundError:
            return {}

    def _write(self, name, d):
        (self.data / name).write_text(json.dumps(d), "utf-8")

    def allowed(self, name, args):
        known = self.win_allowed(name, args)
        return True if known is None else known

    def in_order(self, name, args):
        return name == "save"

    def window_event(self, m):
        self.news.append(m)

    def of(self, ev):
        return [m for m in self.news if m["ev"] == ev]

    def on_close(self):
        self.asked += 1
        return self.close_does()

    def close_anyway(self):
        self.failed += 1
        return super().close_anyway()

    def signing_out(self):
        time.sleep(1)
        self.saved("signed out")

    def window_lost(self, why):
        self.losses.append((time.monotonic(), why))

    def saved(self, text):
        with open(self.data / "saved.txt", "a", encoding="utf-8") as f:
            f.write(text + "\n")

    def lines(self):
        p = self.data / "saved.txt"
        return p.read_text("utf-8").split("\n")[:-1] if p.exists() else []

    def show(self, then=None, **kw):
        kw = {"html": PAGE, "origin": "app://check", **kw}
        self.show_window(Api(self), profile=self.data / ".window", then=lambda me: self._drive(then), size=(900, 600), **kw)

    def _drive(self, then):
        try:
            check("window opens", self.opens() and self.shell.shown.wait(30))
            then()
        except Exception as e:  # noqa: BLE001
            check("the check itself", False, f"{e!r} after: {last[0]}")
            self.shell.kill()


class Api(suitewin.WinApi):
    def save(self, text, seconds=0):
        time.sleep(seconds)
        self._win.saved(text)
        return text

    def slow(self, seconds):
        time.sleep(seconds)
        return "slow"

    def quick(self):
        return "quick"

    def nan(self):
        return {"a": float("nan")}

    def infinite(self):
        return [float("inf")]


def folder():
    return Path(tempfile.mkdtemp(prefix="shellcheck-"))


def clean(d):
    if not wait(lambda: shutil.rmtree(d, ignore_errors=True) or not d.exists(), 10):
        check("temporary folder removed", False)


def serve(hits, routes=lambda path: None):
    """A small server on a free port. hits: (path, cookie) of what arrives. routes(path) -> (status, headers, text), else PAGE."""
    class Web(BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append((self.path, self.headers.get("cookie") or ""))
            code, more, text = routes(self.path) or (200, {}, PAGE)
            self.send_response(code)
            for k, v in {"content-type": "text/html", **more}.items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(text.encode())
        do_POST = do_GET

        def log_message(self, *a):
            pass
    web = ThreadingHTTPServer(("127.0.0.1", 0), Web)
    threading.Thread(target=web.serve_forever, daemon=True).start()
    return web, f"http://127.0.0.1:{web.server_port}"


def suspend(pid, on=True):
    k = ctypes.WinDLL("kernel32")
    k.OpenProcess.restype = W.HANDLE
    h = W.HANDLE(k.OpenProcess(0x0800, False, pid))
    (nt.NtSuspendProcess if on else nt.NtResumeProcess)(h)
    k.CloseHandle(h)


def alive(pid):
    k = ctypes.WinDLL("kernel32")
    k.OpenProcess.restype = W.HANDLE
    h = k.OpenProcess(0x00100000, False, pid)
    if not h:
        return False
    on = k.WaitForSingleObject(W.HANDLE(h), 0) == 258
    k.CloseHandle(W.HANDLE(h))
    return on


def talk():
    """Answers, links, order, closing; then a second start on the same profile at once."""
    d = folder()
    me = App(d)
    shellwin.CLOSE_WAIT = 1.0
    left = {}

    def drive():
        js, sh = me.shell.js, me.shell
        js("window.r={};for(const n of ['nan','infinite'])api()[n]().then(()=>r[n]='ok',e=>r[n]=String(e));1")
        check("NaN and Infinity in an answer: that call fails", wait(lambda: js("r.nan&&r.infinite") and "failed" in js("r.nan+r.infinite")), js("r"))
        sh.out.put(b'{"do": "title", "title": NaN}\n')
        check("a line that can't be read is skipped and told", wait(lambda: me.of("bad-line")) and js("here") == 1)

        for go in ("window.open('file:///C:/Windows/win.ini')", "window.open('ms-settings:about')", "location.href='ms-settings:about'",
                   "window.open('search-ms:query=x')"):
            stopped = lambda: len(me.of("blocked")) + sum("Not allowed" in m["text"] for m in me.of("console"))  # Chromium stops file: itself
            n = stopped()
            js(go + ";1")
            check(f"not passed on: {go[:40]}", wait(lambda: stopped() > n, 8) and not me.of("link"), me.news[-3:])
        js("window.open('https://example.com/a');1")
        check("a web link a script opens is no click", wait(lambda: me.of("link"), 8) and me.of("link")[0]["gesture"] is False
              and me.open_link(me.of("link")[0]) is False, me.of("link"))
        at = (200 << 16) | 200
        u.PostMessageW(me.hwnd, 0x0201, 1, at)
        u.PostMessageW(me.hwnd, 0x0202, 0, at)
        clicked = wait(lambda: len(me.of("link")) == 2, 8)
        js("window.open('https://example.com/b');1")
        wait(lambda: len(me.of("link")) == 3, 8)
        got = me.of("link")
        check("a clicked link is passed on, and only that one", clicked and [m["gesture"] for m in got] == [False, True, False]
              and got[1]["url"].endswith("/clicked") and me.open_link(got[1]) is True, got)
        odd = ["file:///C:/x", "ms-settings:about", "https://", "http://a@b.com/", "https://a.com/ b", 'https://a.com/"x', "https://a.com/\n", "", None, "//a.com"]
        check("open_link refuses anything else", not any(me.open_link({"url": x, "gesture": True}) for x in odd))

        def mouse(*msgs):
            for m in msgs:
                u.PostMessageW(me.hwnd, m, {0x201: 1, 0x204: 2}.get(m, 0), at)
            time.sleep(0.5)
            return sh.do("held"), sh.do("held")
        check("the button counts as held while it is down, for one drag", mouse(0x201) == (True, False), "left down")
        check("not once it is up, not the right one", mouse(0x202) == mouse(0x201, 0x202) == mouse(0x204) == mouse(0x205) == (False, False))
        js("api().win_drag('move').then(x=>r.drag=x);1")
        check("no drag without a button held", wait(lambda: js("r.drag")) and js("r.drag") == {"ok": False}, js("r.drag"))

        js("window.t=[];const mark=n=>()=>t.push(n);api().slow(2).then(mark('slow'));api().save('one',0.8).then(mark('one'));"
           "api().save('two',0).then(mark('two'));api().quick().then(mark('quick'));1")
        check("two quick saves stay in order, slow calls hold up nobody", wait(lambda: js("t.length") == 4) and js("t.join()") == "quick,one,two,slow"
              and me.lines() == ["one", "two"], f"{js('t.join()')} {me.lines()}")

        def fails():
            raise OSError("disk full (made up)")
        me.close_does = fails
        js("api().win_close();1")
        check("an error in on_close: the owner is asked, the window stays", wait(lambda: me.failed == 1) and not sh.gone.wait(1) and js("here") == 1)
        me.close_does, n = lambda: time.sleep(1.5) or False, me.asked
        for _ in range(3):
            sh.post("close")
            time.sleep(0.2)
        time.sleep(2)
        check("three clicks on close, one question", me.asked == n + 1, me.asked - n)
        me.close_does = lambda: True

        js("addEventListener('beforeunload',e=>{e.preventDefault();e.returnValue='x'});1", gesture=True)
        js("setTimeout(()=>location.reload(),0);1")
        time.sleep(1.5)
        check("the page's beforeunload is in force", js("here") == 1 and len(me.of("loaded")) == 1)
        js("window.here=2;localStorage.setItem('k','just before closing');api().save('last',4);api().save('after it',0);1")
        left["t"] = time.monotonic()
        js("api().win_close();1")
        gone = sh.gone.wait(20)
        check("closes all the same, the running call can't hold the window", gone and sh.closed and "last" not in me.lines(), f"{gone} {me.lines()}")
    me.show(drive)
    took, first = time.monotonic() - left.get("t", 0), me.shell
    check("the app ends only when the running saves are through", me.lines()[-2:] == ["last", "after it"] and took < 20, f"{me.lines()} {took:.1f} s")
    check("the window program and its helpers have ended by then", first.proc.poll() is not None and not me.losses)
    check("nothing unexpected in the log", len(me.logs) == 4 and "disk full" in "".join(me.logs), [x[-160:] for x in me.logs])

    me = App(d)

    def again():
        check("a second start right after it has the profile whole", me.shell.js("localStorage.getItem('k')") == "just before closing")
        me.shell.post("html", html=PAGE.replace("here=1", "here=3"))
        check("a new page from the app loads", wait(lambda: me.shell.js("here") == 3))
        me.shell.post("close")
    me.show(again)
    check("and closes without a word", not me.logs and not me.losses, me.logs)
    clean(d)


def signout():
    """An app in a process of its own gets Windows' two messages, then its process is ended the hard way."""
    d = folder()
    p = subprocess.Popen([sys.executable, "-B", __file__, "app", str(d)], stdout=subprocess.PIPE, text=True, creationflags=0x08000000)
    child = 0
    try:
        up = p.stdout.readline().split()
        check("an app of its own opens", len(up) == 3, up)
        child, hwnd = int(up[1]), W.HWND(int(up[2]))
        pid, found = W.DWORD(), []

        def each(h, _l):
            name = ctypes.create_unicode_buffer(64)
            u.GetWindowThreadProcessId(W.HWND(h), ctypes.byref(pid))
            u.GetClassNameW(W.HWND(h), name, 64)
            if pid.value == p.pid and name.value == "Overarch.SignOut":
                found.append(h)
            return True
        u.EnumWindows(ctypes.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)(each), 0)
        check("it has one unseen window for Windows' sign-out", len(found) == 1 and not u.IsWindowVisible(W.HWND(found[0])), found)

        def send(msg, wp):
            r, t = ctypes.c_size_t(99), time.monotonic()
            ok = u.SendMessageTimeoutW(found[0], msg, wp, 0, 0, 15000, ctypes.byref(r))
            return bool(ok), r.value, time.monotonic() - t
        lines = lambda: (d / "saved.txt").read_text("utf-8").split("\n")[:-1] if (d / "saved.txt").exists() else []
        check("asked, it lets Windows go on", send(0x11, 0)[:2] == (True, 1))
        check("called off: nothing is ended", send(0x16, 0)[0] and lines() == [] and not (d / "window.json").exists())
        ok, _, took = send(0x16, 1)
        now = lines()  # read at once: the handler has returned, Windows would end the process here
        check("the clean-up is done when the message returns", ok and now == ["page save", "signed out"] and (d / "window.json").exists(), f"{ok} {now}")
        check("within Windows' five seconds", took < 5, f"{took:.1f} s")
        suspend(child)  # a window program that hangs
        p.kill()
        t = time.monotonic()
        check("a window that hangs goes with its app", wait(lambda: not u.IsWindow(hwnd), 4), f"{time.monotonic() - t:.1f} s")
        check("and its program ends", wait(lambda: not alive(child), 45), f"{time.monotonic() - t:.1f} s")
        print(f"      that took {time.monotonic() - t:.1f} s")
    finally:
        p.kill()
        if child and alive(child):
            subprocess.run(["taskkill", "/PID", str(child), "/T", "/F"], capture_output=True, creationflags=0x08000000)
    clean(d)


def app(d):
    me = App(d)

    def drive():
        me.shell.js("api().save('page save',2);1")
        time.sleep(0.3)
        print("up", me.shell.pid, me.hwnd, flush=True)
    global check
    check = lambda *a: None
    me.show(drive)


def guard():
    """A small server on a port, and a guard that says who may be asked; then a window program that takes no more messages."""
    hits, seen = [], []

    class Web(BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append(self.path)
            self.send_response(200)
            self.send_header("content-type", "text/html")
            self.end_headers()
            self.wfile.write(PAGE.encode())

        def log_message(self, *a):
            pass
    web = ThreadingHTTPServer(("127.0.0.1", 0), Web)
    threading.Thread(target=web.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{web.server_port}"
    usual = shellwin.GUARD_LIMIT, shellwin.STALL_LIMIT
    d, shellwin.GUARD_LIMIT, shellwin.STALL_LIMIT = folder(), 1.5, 2.0
    say = {"no": lambda: False, "late": lambda: time.sleep(3) or True, "error": lambda: 1 / 0, "odd": lambda: "yes"}

    def ask(url, page):
        seen.append((url[len(base):], page))
        return next((f() for k, f in say.items() if k in url), True)
    me = App(d)

    def drive():
        js, sh = me.shell.js, me.shell
        check("the guard is asked for the page and says yes", seen[0] == ("/", True) and hits[0] == "/", seen[:3])
        get = lambda p: js(f"fetch('{p}').then(r=>'through',()=>'refused')", timeout=15)
        check("a request it allows goes through", get("/api/fine") == "through" and "/api/fine" in hits and ("/api/fine", False) in seen, hits)
        for p, what in (("no", "one it refuses"), ("error", "an error in it"), ("odd", "an answer that is not True")):
            check(f"{what}: nothing reaches the port", get(f"/api/{p}") == "refused" and f"/api/{p}" not in hits, hits)
        t = time.monotonic()
        got = get("/api/late")
        check("no answer in time: refused", got == "refused" and 1.2 < time.monotonic() - t < 2.9, f"{got} {time.monotonic() - t:.1f} s")
        time.sleep(max(0, t + 3.5 - time.monotonic()))
        check("and its late yes changes nothing", "/api/late" not in hits)
        check("a socket is asked for too", js("new Promise(d=>{const w=new WebSocket(location.origin.replace('http','ws')+'/no');w.onerror=()=>d(1)})", timeout=15) == 1
              and "/no" not in hits and any(s[0].endswith("/no") for s in seen), seen[-2:])
        sh.post("load", url=base + "/no-page")
        check("a page it refuses is not loaded", wait(lambda: me.of("load-failed")) and "/no-page" not in hits, me.news[-3:])

        suspend(sh.pid)
        t = time.monotonic()
        for _ in range(3):
            sh.post("title", title="x" * 300_000)
        check("messages to a window that takes none hold up nobody", time.monotonic() - t < 1)
        try:
            sh.do("state", 0.5)
            took = 99
        except shellwin.ShellError:
            took = time.monotonic() - t
        check("a question to it ends at its own time limit", took < 1.9, f"{took:.1f} s")
        check("then it is stopped", sh.gone.wait(6), f"{time.monotonic() - t:.1f} s")
    me.show(drive, html=None, url=base + "/", origin=base, guard=ask)
    check("and the app is told", len(me.losses) == 1 and any("took no message" in x for x in me.logs), me.logs)
    shellwin.GUARD_LIMIT, shellwin.STALL_LIMIT = usual
    web.shutdown()
    web.server_close()
    clean(d)


def ways():
    """The ways a page has to reach the port or another one: redirects, workers, sockets and the rest. For each one allowed request
    (so the way itself works) and one the guard refuses. Service workers: none at all."""
    hits, far, seen = [], [], []
    away, there = serve(far)
    code = {"content-type": "text/javascript", "service-worker-allowed": "/"}
    # does what it is told: fetch, importScripts or a socket, and says when it is through
    worker = ("const go=async(how,u)=>{try{if(how=='fetch')await fetch(u);else if(how=='import')importScripts(u);else if(how=='nest')await new Promise(d=>{"
              "const c=new MessageChannel();c.port1.onmessage=d;new Worker('/w.js').postMessage(['socket',u],[c.port2])});else await new Promise(d=>{"
              "const w=new WebSocket(u.replace('http','ws'));w.onerror=w.onclose=d});return 'done'}catch(e){return 'refused'}};"
              "const hear=async e=>{const p=e.ports[0]||e.source||self;p.postMessage(await go(...e.data))};"
              "onmessage=hear;")

    def routes(path):
        if path.startswith("/hop/"):
            return 302, {"location": path[4:]}, ""
        if path == "/away":
            return 302, {"location": there + "/reached"}, ""
        if path.endswith(".js"):
            return 200, code, worker
    web, base = serve(hits, routes)

    def ask(url, page):
        path = url.split("/", 3)[3]
        seen.append("/" + path)
        return not path.startswith("no-")
    d = folder()
    me = App(d)

    def drive():
        js = me.shell.js
        came = lambda p: any(h[0] == p for h in hits)

        def both(name, code):
            """code: what the page does with PATH."""
            for p in ("/fine-" + name, "/no-" + name):
                js("(()=>{" + code.replace("PATH", f"'{p}'") + "})();1")
            ok = wait(lambda: came("/fine-" + name) and "/no-" + name in seen, 10)
            time.sleep(0.3)
            check(f"{name}: asked, and only the allowed one arrives", ok and not came("/no-" + name), [h[0] for h in hits[-4:]] + seen[-4:])
        both("redirect", "fetch('/hop'+PATH).catch(()=>0)")
        both("socket", "new WebSocket(location.origin.replace('http','ws')+PATH)")
        both("events", "new EventSource(PATH)")
        both("beacon", "navigator.sendBeacon(PATH,'x')")
        both("last-words", "fetch(PATH,{method:'POST',keepalive:true,body:'x'}).catch(()=>0)")
        both("picture", "new Image().src=PATH")
        both("frame", "const f=document.createElement('iframe');f.src=PATH;document.body.append(f)")
        both("frame-redirect", "const f=document.createElement('iframe');f.src='/hop'+PATH;document.body.append(f)")
        both("prefetch", "const l=document.createElement('link');l.rel='prefetch';l.href=PATH;document.head.append(l)")
        both("module", "import(PATH).catch(()=>0)")
        both("worker.js", "new Worker(PATH)")
        js("window.W=new Worker('/w.js');"
           "window.tell=(to,...a)=>new Promise(d=>{const c=new MessageChannel();c.port1.onmessage=e=>d(e.data);to.postMessage(a,[c.port2])});1")
        both("from-worker", "tell(W,'fetch',location.origin+PATH)")
        both("import-in-worker", "tell(W,'import',location.origin+PATH)")
        both("socket-in-worker", "tell(W,'socket',location.origin+PATH)")
        both("socket-in-nested-worker", "tell(W,'nest',location.origin+PATH)")
        both("socket-in-blob-worker", """new Worker(URL.createObjectURL(new Blob(["new WebSocket('"+location.origin.replace('http','ws')+PATH+"')"])))""")
        js("window.sw=[];for(const [u,o] of [['/sw.js',{}],['/no-sw.js',{}],['/hop/sw.js',{}],['/sw.js?m',{type:'module'}]])"
           "navigator.serviceWorker.register(u,o).then(()=>sw.push('yes'),()=>sw.push('no'));1")
        # sockets of a shared or service worker do not come past the guard, so there are none of either
        check("there are no shared workers", js("typeof SharedWorker") == "undefined")
        check("no service worker can be registered, its script is not even fetched", wait(lambda: js("sw.length") == 4, 15) and js("sw.join()") == "no,no,no,no"
              and js("navigator.serviceWorker.getRegistrations().then(r=>r.length)") == 0 and not any("sw.js" in h[0] and "/hop" not in h[0] for h in hits), f"{js('sw')} {hits[-4:]}")

        for who, how in (("a request", "fetch(U).catch(()=>0)"), ("a socket", "new WebSocket(U.replace('http','ws'))"), ("a worker", "tell(W,'fetch',U)"),
                         ("a worker's socket", "tell(W,'socket',U)"), ("a nested worker's socket", "tell(W,'nest',U)"),
                         ("a redirect", "fetch('/away').catch(()=>0)"), ("a redirect in a worker", "tell(W,'fetch',location.origin+'/away')")):
            js(f"(()=>{{const U='{there}/reached';{how}}})();1")
        wait(lambda: len([h for h in hits if h[0] == "/away"]) == 2, 10)
        time.sleep(1.5)
        check("nothing gets to another port, by any of them", len([h for h in hits if h[0] == "/away"]) == 2 and not far, far)

        for path in ("/no-page", "/hop/no-page-2"):
            n = len(me.of("load-failed")) + len(me.of("loaded"))
            me.shell.post("load", url=base + path)
            check(f"a page: {path}", wait(lambda: len(me.of("load-failed")) + len(me.of("loaded")) > n) and path[-9:] and not any("no-page" in h[0] and "/hop" not in h[0] for h in hits),
                  [h[0] for h in hits[-3:]])
        n = len(me.of("loaded"))
        me.shell.post("load", url=base + "/fine-page")
        check("a page it allows comes, redirected too", wait(lambda: len(me.of("loaded")) > n and came("/fine-page")), me.news[-3:])
        check("not one refused address has arrived", not [h for h in hits if h[0].startswith("/no-")], hits)
        me.shell.post("close")
    me.show(drive, html=None, url=base + "/", origin=base, guard=ask)
    said = [x for x in me.logs if "load-failed" not in x]  # those it made itself
    check("the log has the two frames it refused, once each, and nothing else", not me.losses and len(said) == 2 and all(sum(f"could not be loaded: {base}{p}: " in x for x in said) == 1 for p in ("/no-frame", "/no-frame-redirect")), me.logs)
    for w in (web, away):
        w.shutdown()
        w.server_close()
    clean(d)


def local():
    """An app with a web address shows its own local page first, goes to the address from there, and comes back when that fails."""
    hits, let = [], [False]
    web, base = serve(hits)
    own = lambda n: PAGE.replace("here=1", f"here={n}")
    d = folder()
    me = App(d)

    def drive():
        js, sh = me.shell.js, me.shell
        check("the local page is there, the port untouched", js("here") == 11 and js("location.href") == "app://local/" and me.of("loaded")[-1]["local"] is True and not hits)
        check("it has the two calls the app has named", js("Object.keys(pywebview.api).sort().join()") == "quick,win_state" and js("api().quick()") == "quick")
        check("no other one", js("typeof api().save") == "undefined" and not me.lines())
        js(f"fetch('{base}/from-local').catch(()=>0)")
        js(f"location.href='{base}/refused';1")
        check("the guard says no: nothing arrives", wait(lambda: me.of("load-failed")) and not hits, hits)
        sh.post("html", html=own(12))
        check("and the app shows its local page again", wait(lambda: js("window.here") == 12))
        js("location.reload();1")
        check("it may load itself again", wait(lambda: len(me.of("loaded")) == 3) and js("here") == 12, me.of("loaded"))
        js("location.href='https://example.com/';1")
        check("but goes nowhere else", wait(lambda: any("example.com" in m["url"] for m in me.of("blocked"))) and js("here") == 12)
        let[0] = True
        js(f"location.href='{base}/';1")
        check("the guard says yes: it goes to the address by itself", wait(lambda: me.of("loaded")[-1]["local"] is False) and js("location.origin") == base and js("here") == 1)
        check("which has all calls", js("typeof api().save") == "function" and js("api().save('x')") == "x" and me.lines() == ["x"])
        js("document.cookie='who=me;SameSite=Strict;path=/;max-age=600';1")
        n = len(me.of("blocked"))
        js("location.href='app://local/';1")
        check("from there no way to the local page", wait(lambda: len(me.of("blocked")) > n) and js("location.origin") == base, me.news[-3:])
        got = js("fetch('app://local/').then(()=>'read',()=>'refused')")
        js("(()=>{const f=document.createElement('iframe');f.id='f';f.src='app://local/';document.body.append(f)})();1")
        time.sleep(1)
        check("not in a frame or by reading it either", got == "refused" and js("window.frames.length") == 1 and len(me.of("blocked")) >= n + 3, me.of("blocked")[n:])
        sh.post("html", html=own(13))
        check("only the app can show it", wait(lambda: js("window.here") == 13))
        sh.post("load", url=base + "/signed")
        check("sent there by the app, the strict cookie goes along", wait(lambda: ("/signed", "who=me") in hits), hits[-2:])
        wait(lambda: js("window.here") == 1)
        sh.post("close")
    me.show(drive, html=own(11), origin=base, guard=lambda url, page: let[0], local_api=("quick", "win_state"))
    check("closes without a word", not me.losses and [x for x in me.logs if "load-failed" not in x] == [], me.logs)  # those it made itself

    me = App(d)

    def bare():
        check("without named calls it has none at all", me.shell.js("typeof window.pywebview") == "undefined" and me.shell.js("here") == 14)
        me.shell.post("close")
    me.show(bare, html=own(14), origin=base, guard=lambda url, page: False)
    try:
        me.show(bare, html=own(14), origin=base, local_api=("nonsense",))
        named = False
    except ValueError:
        named = True
    check("a call that does not exist can't be named", named)

    web.shutdown()
    web.server_close()
    for what, g in (("the guard refuses", lambda url, page: False), ("nobody answers", None)):
        n, me = len(hits), App(d)
        me.opens = lambda: wait(lambda: me.of("load-failed"), 60)

        def failed():
            check(f"a first page where {what}: the window is there all the same", me.shell.shown.is_set() and len(hits) == n and len(me.of("shown")) == 1)
            me.shell.post("html", html=own(15))
            check("and takes the app's local page", wait(lambda: me.shell.js("window.here") == 15) and len(me.of("shown")) == 1)
            me.shell.post("close")
        me.show(failed, html=None, url=base + "/", origin=base, guard=g)
    clean(d)


def killed():
    """The window program is killed on a processor core that is full: its pipe ends late, the app has to know at once."""
    d, t = folder(), []
    me = App(d)
    busy = ("import ctypes,time;k=ctypes.WinDLL('kernel32');k.GetCurrentProcess.restype=ctypes.c_void_p;"
            "k.SetProcessAffinityMask(ctypes.c_void_p(k.GetCurrentProcess()),2);t=time.time()+20\nwhile time.time()<t:pass")

    def drive():
        ctypes.WinDLL("kernel32").SetProcessAffinityMask(W.HANDLE(int(me.shell.proc._handle)), ctypes.c_size_t(2))
        t.append(subprocess.Popen([sys.executable, "-c", busy], creationflags=0x08000000))
        time.sleep(1)
        me.shell.proc.kill()
        t.append(time.monotonic())
    me.show(drive)
    took, ended = me.losses[0][0] - t[1] if me.losses else 99, time.monotonic() - t[1]
    check("a killed window program is noticed at once on a full core", took < 1.5, f"{took:.1f} s")
    check("the app goes on only when it has ended", me.shell.proc.poll() is not None and ended < 8, f"{ended:.1f} s")
    again, two = App(d), []
    t2 = time.monotonic()

    def look():
        two.append((again.shell.js("40+2"), time.monotonic() - t2))
        again.shell.kill()
    again.show(look)  # at once, on the same profile, the core still full
    check("a start right after that opens and answers", bool(two) and two[0][0] == 42 and two[0][1] < 15, two)
    t[0].kill()
    clean(d)


def ending():
    """What is left of the window program clears it away: in its last moments it has to get its turns, also on a full PC."""
    k = ctypes.WinDLL("kernel32")
    k.GetPriorityClass.argtypes = [W.HANDLE]
    d, seen, marks = folder(), [], []
    me = App(d)
    note = suitewin.StillClosing("Trial", me.app_id)

    def drive():
        h = int(me.shell.proc._handle)
        seen.append(k.GetPriorityClass(h))
        marks.append(note.closing())
        me.shell.post("close")
        me.shell.gone.wait(20)
        marks.append(note.closing())
        while me.shell.proc.poll() is None:
            seen.append(k.GetPriorityClass(h))
            time.sleep(0.005)
    me.show(drive)
    check("while it ends, a second start can tell: it is closing, not starting", marks == [False, True] and not note.closing(), marks)
    check("normal while it runs, high while it ends", seen[0] == 0x20 and 0x80 in seen, sorted(set(seen)))
    check("nothing in the log", not me.logs, me.logs)
    clean(d)


def notes():
    """What the window program can't do, or won't allow, stands in the app's log, each thing once."""
    d, hits = folder(), []
    (d / "held.png").write_bytes(b"x")
    (d / "fine.png").write_bytes(b"x")
    k = ctypes.WinDLL("kernel32")
    k.CreateFileW.restype = W.HANDLE
    held = k.CreateFileW(str(d / "held.png"), 0x80000000, 0, None, 3, 0, None)  # nobody else may open it

    def routes(path):
        if path.startswith("/cut?"):
            raise ConnectionAbortedError("on purpose")
    web, base = serve(hits, routes)
    web.handle_error = lambda *a: None
    me = App(d)

    def drive():
        js = me.shell.js
        told = lambda *words: wait(lambda: any(all(w in x for w in words) for x in me.logs), 10)
        check("an icon that isn't there", told("icon", "none.ico"), me.logs)
        get = lambda n: js(f"fetch('media://pics/{n}').then(r=>r.status,()=>0)")
        check("a picture that is there, one that isn't, one that can't be read", [get(n) for n in ("fine.png", "none.png", "%E0%A4%A.png", "held.png")] == [200, 404, 404, 500]
              and told("held.png") and not any("none.png" in x for x in me.logs), me.logs)
        js("Notification.requestPermission().then(()=>1,()=>0)")
        check("a permission the page may not have", told("may not have", "notifications"), me.logs)
        for _ in range(2):
            js("(()=>{const a=document.createElement('a');a.href='/file';a.download='x.txt';document.body.append(a);a.click();a.remove()})();1", gesture=True)
            time.sleep(0.5)
        check("a download the app does not allow, said once", told("download", "x.txt") and sum("x.txt" in x for x in me.logs) == 1, me.logs)
        js("(()=>{const f=document.createElement('iframe');f.src='/cut?key=1';document.body.append(f)})();1")
        check("a frame that fails, without what follows the ?", told("frame", "/cut") and not any("key=" in x for x in me.logs), (me.logs[4:], hits[-2:], js("(()=>{const f=document.querySelector('iframe');try{return String(f.contentDocument&&f.contentDocument.URL)}catch(e){return String(e)}})()")))
        n = len(me.logs)
        js("addEventListener('beforeunload',()=>{for(;;);});1", gesture=True)
        begun = time.monotonic()
        me.shell.post("close")
        check("a page that hangs while it closes", me.shell.wait(20) and time.monotonic() - begun < 8, (time.monotonic() - begun, me.logs[n:]))
    me.show(drive, html=None, url=base + "/", origin=base, icon=d / "none.ico", media={"pics": str(d)})
    rest = [x for x in me.logs if "'ev': 'stuck'" not in x]
    check("nothing else is in the log", len(rest) == 5 and all(sum(w in x for x in rest) == 1 for w in ("none.ico", "held.png", "notifications", "x.txt", "/cut")) and not me.losses, me.logs)
    k.CloseHandle(W.HANDLE(held))
    web.shutdown()
    web.server_close()
    clean(d)


def low():
    """Started with "Run: Minimized": on the taskbar, without the focus, and as large as it was when it is opened from there."""
    d = folder()
    (d / "window.json").write_text(json.dumps({"rect": [120, 90, 1100, 800], "max": True}))
    how = subprocess.STARTUPINFO(dwFlags=1, wShowWindow=7)
    r = subprocess.run([sys.executable, "-B", __file__, "app", str(d), "low"], startupinfo=how, capture_output=True, text=True, timeout=90, env={**os.environ, "OVERARCH_SHELL": str(RUNTIME)})
    got = json.loads(r.stdout.strip().split("\n")[-1]) if r.stdout.strip() else {}
    check("on the taskbar, never in front", got.get("low") is True and got.get("front") == 0, f"{got} {r.stderr[-300:]}")
    check("the page is there and works", got.get("here") == 1, got)
    check("an error of the page is in the log, without what follows the ?", any("page: lost" in x and "secret" not in x for x in got.get("logs", [])), got)
    check("it will be large again", json.loads((d / "window.json").read_text()) == {"rect": [120, 90, 1100, 800], "max": True}, (d / "window.json").read_text())
    clean(d)


def low_app(d):
    me, out, stop = App(d), {"front": 0}, threading.Event()
    me.hidden = False
    shellwin.runtime = lambda test=False: Path(os.environ["OVERARCH_SHELL"]) / "electron.exe"  # a real window would take the shared program

    def look():
        while not stop.wait(0.002):
            out["front"] += bool(me.hwnd and u.GetForegroundWindow() == me.hwnd)

    def drive():
        out.update(low=bool(u.IsIconic(W.HWND(me.hwnd))), here=me.shell.js("window.here"))
        me.shell.js("console.error('lost https://a.b/c?key=secret');1")
        time.sleep(1.5)
        me.shell.post("close")
    threading.Thread(target=look, daemon=True).start()
    me.show(drive)
    stop.set()
    print(json.dumps({**out, "logs": me.logs}), flush=True)


def front():
    """A check's window that starts maximized must not come to the front: it would take the keyboard away from whoever works on this PC."""
    for turn in (1, 2, 3):
        d, seen, on, stop = folder(), [], [], threading.Event()
        (d / "window.json").write_text(json.dumps({"rect": [120, 90, 1100, 800], "max": True}))
        a = App(d)

        def look():
            while not stop.wait(0.002):
                if a.hwnd and u.GetForegroundWindow() == a.hwnd:
                    seen.append(time.monotonic())
                if a.hwnd and a.of("window") and u.IsWindowEnabled(W.HWND(a.hwnd)):
                    on.append(time.monotonic())

        def then():
            check(f"starts maximized ({turn})", wait(lambda: u.IsZoomed(W.HWND(a.hwnd)), 10))
            time.sleep(1)
            a.shell.post("close")
        t = threading.Thread(target=look, daemon=True)
        t.start()
        a.show(then)
        stop.set()
        t.join()
        check(f"and never has the focus, from the start to the end ({turn})", not seen and not a.of("focus"), f"{len(seen)} looks in front, {len(a.of('focus'))} focus events")
        order = [m["ev"] for m in a.news if m["ev"] in ("shown", "maximize")]
        check(f"shown first, large afterwards, never switched on ({turn})", order == ["shown", "maximize"] and not on, f"{order} {len(on)}")
        clean(d)


def plain():
    """Without a window."""
    fake = folder()
    (fake / "electron.exe").write_bytes(b"")
    os.environ["OVERARCH_SHELL"] = str(fake)
    try:
        got = shellwin.runtime()
    except shellwin.ShellError:
        got = None
    check("OVERARCH_SHELL counts in checks only", got != fake / "electron.exe" and shellwin.runtime(True) == fake / "electron.exe", got)
    os.environ["OVERARCH_SHELL"] = str(RUNTIME)

    real, shellwin.runtime = shellwin.runtime, lambda test=False: Path(os.environ["SystemRoot"]) / "System32" / "where.exe"
    made, err = [], ""  # its own pipe only: other apps' windows make pipes too
    token = shellwin.secrets.token_hex
    shellwin.secrets.token_hex = lambda n: made.append(token(n)) or made[-1]
    try:
        shellwin.Shell(log=lambda t: None).open({"hidden": True}, fake / "p")
    except shellwin.ShellError as e:
        err = str(e)
    finally:
        shellwin.runtime, shellwin.secrets.token_hex = real, token
    left = [n for n in os.listdir("\\\\.\\pipe\\") if n.startswith("overarch-shell-") and n[15:] in made]
    check("a start that fails leaves no pipe and no thread", "did not start" in err and len(made) == 1 and not left
          and "accept" not in [t.name for t in threading.enumerate()], f"{err} {made} {left}")
    env = {**os.environ, "OVERARCH_SHELL_PIPE": "\\\\.\\pipe\\overarch-shell-" + "0" * 32}
    for s in ("--inspect-port=0", "--remote-allow-origins=*"):
        code = subprocess.run([str(RUNTIME / "electron.exe"), f"--user-data-dir={fake / 'q'}", s], env=env, timeout=40, creationflags=0x08000000,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode
        check(f"refuses to start with {s}", code == 3, code)
    clean(fake)

    d = folder()
    me, kept = App(d), {"theme": "light", "mine": 5}
    me._write("settings.json", kept)
    real, me._read = me._read, lambda name: (_ for _ in ()).throw(PermissionError("held"))
    me.look_load()
    check("settings that can't be read: starts all the same", me.theme == "dark" and me.place() is None)
    check("nothing is saved over them", me.look_save(reduce_motion=True) is False and real("settings.json") == kept and me.reduce_motion is True, real("settings.json"))
    me._read = real
    check("readable again: only the new value changes", me.look_save(reduce_motion=True) is True and real("settings.json") == {**kept, "reduce_motion": True})
    clean(d)


def through():
    'Details left out.'
    u.WindowFromPoint.argtypes, u.WindowFromPoint.restype = [W.POINT], W.HWND
    u.GetAncestor.argtypes, u.GetAncestor.restype = [W.HWND, W.UINT], W.HWND
    for start in (False, True):
        d, hits, looks, stop = folder(), [], [0], threading.Event()
        (d / "window.json").write_text(json.dumps({"rect": [120, 90, 1100, 800], "max": start}))
        a, now = App(d), ["start"]

        def look():
            r = W.RECT()
            while not stop.wait(0.004):
                if a.hwnd and u.GetWindowRect(W.HWND(a.hwnd), ctypes.byref(r)) and r.right > r.left:
                    for fx, fy in ((.5, .5), (.1, .1), (.9, .1), (.1, .9), (.9, .9), (.5, .02)):
                        h = u.WindowFromPoint(W.POINT(int(r.left + fx * (r.right - r.left)), int(r.top + fy * (r.bottom - r.top))))
                        looks[0] += 1
                        if h and u.GetAncestor(h, 2) == a.hwnd:
                            hits.append(now[0])

        def then():
            press = lambda n: getattr(suitewin.WinApi(a), n)
            large, full = (lambda: bool(u.IsZoomed(W.HWND(a.hwnd)))), (lambda: a.win_state()["fullscreen"])
            check(f"through: starts {'large' if start else 'small'}", wait(lambda: large() == start, 10))
            for name, call, test in (("large or small", press("win_zoom"), lambda: large() != start), ("back", press("win_zoom"), lambda: large() == start),
                                     ("fullscreen", press("win_fullscreen"), full), ("out of fullscreen", press("win_fullscreen"), lambda: not full())):
                now[0] = name
                call()
                check(f"through: {name}", wait(test, 10))
                time.sleep(0.8)
            style = u.GetWindowLongW(W.HWND(a.hwnd), -20)
            check("still marked as clicked through", style & 0x20, hex(style & 0xffffffff))
            a.shell.post("close")
        t = threading.Thread(target=look, daemon=True)
        t.start()
        a.show(then)
        stop.set()
        t.join()
        check(f"the mouse never finds the window, {'large' if start else 'small'} at the start", looks[0] > 500 and not hits,
              f"{len(hits)} of {looks[0]} looks, during {sorted(set(hits))}")
        clean(d)


def sound():
    'Details left out.'
    sound_check.run(App, shellwin, folder, clean, check)


def main(names):
    done = threading.Event()

    def watch():
        while not done.wait(0.1):
            front = u.GetForegroundWindow()
            if front and any(a.hwnd == front for a in apps):
                print("FAIL  took the focus, stopped at once after:", last[0], flush=True)
                os._exit(1)
    threading.Thread(target=watch, daemon=True).start()
    parts = {"plain": plain, "sound": sound, "talk": talk, "signout": signout, "guard": guard, "killed": killed, "ending": ending, "ways": ways, "local": local, "front": front, "through": through, "notes": notes, "low": low}
    for n in names or [n for n in parts if n != "low"]:
        t = time.monotonic()
        parts[n]()
        print(f"      {n}: {time.monotonic() - t:.0f} s", flush=True)
    done.set()
    print(f"{len(bad)} failed" if bad else "all ok")
    return 1 if bad else 0


if __name__ == "__main__":
    if sys.argv[1:2] == ["app"]:
        (low_app if sys.argv[3:] == ["low"] else app)(sys.argv[2])
    else:
        shutil.rmtree(RUNTIME, ignore_errors=True)
        shutil.copytree(SHARED, RUNTIME, copy_function=os.link, ignore=lambda d, names: ["app"] if Path(d).name == "resources" else [])
        shutil.copytree(ROOT / "shell" / "app", RUNTIME / "resources" / "app")
        try:
            code = main(sys.argv[1:])
        finally:
            end = time.monotonic() + 45  # the ended program's files stay locked until Windows has cleared it away
            while RUNTIME.exists():
                try:
                    shutil.rmtree(RUNTIME)
                except OSError:
                    if time.monotonic() > end:
                        raise
                    time.sleep(0.3)
        sys.exit(code)
