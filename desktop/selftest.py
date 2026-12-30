"The desktop window's own tests:"
from __future__ import annotations

import ctypes
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from ctypes import wintypes as W
from pathlib import Path

import hub_app as app
import winmotion
import winshell
from hub_app import (APP_ID, HERE, NAMES, NOHUB_PORT, ROOT, SELFTEST_PORT, _CFG, _GATE, _HIDDEN, _MINI, _MINI_MAX, _MINI_MIN, _MINI_SIZE,
                     _W, _claim_instance, _desktop_dir, _fit_monitor, _hub_side, _mini_px, _monitor_info, _monitor_rect, _normal_rect,
                     _on_screen, _open_hub, _open_session, _rects, _release_instance, _u32, _window_rect, run_app)

_HIDDEN.update(noStage=False, cloak=False)


def _win():
    return _W["win"]


class _Calls:
    """The window's calls as the page makes them, refused ones as {"ok": False}."""

    def __getattr__(self, name):
        def go(*args):
            try:
                return _win().shell.on_call(name, list(args))
            except PermissionError:
                return {"ok": False}
        return go


def Api():
    return _Calls()


def _client_size(h: int) -> tuple[int, int]:
    rc = W.RECT()
    _u32().GetClientRect(h, ctypes.byref(rc))
    return rc.right, rc.bottom


def _unseen(h: int) -> bool:
    """Is this window really nothing one could see, click or find in the taskbar?"""
    u, alpha, flags = ctypes.WinDLL("user32"), W.BYTE(255), W.DWORD()
    u.GetLayeredWindowAttributes.argtypes = [W.HWND, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]
    u.IsWindowEnabled.argtypes = [W.HWND]
    ex = _u32().GetWindowLongPtrW(h, -20) or 0
    return bool(u.GetLayeredWindowAttributes(h, None, ctypes.byref(alpha), ctypes.byref(flags)) and flags.value & 2 and alpha.value == 0
                and not u.IsWindowEnabled(h) and ex & 0x08000080 == 0x08000080)


def _watch_see(win) -> None:
    """Notes in _HIDDEN["cloak"] when the window itself is really taken off the screen and put back (the kit's "see"). It is not
    win.full.hidden: that one goes up earlier, while the stage still takes its picture of the window. Counted against us: off
    from the moment it is asked for, on only when it is done."""
    do = win.shell.do

    def seen(what, *a, **kw):
        if what != "see":
            return do(what, *a, **kw)
        if not kw["on"]:
            _HIDDEN["cloak"] = True
        got = do(what, *a, **kw)
        _HIDDEN["cloak"] = not kw["on"]
        return got
    win.shell.do = seen


def _minimize(api, h: int) -> dict:
    """win_min on the hidden window. Windows minimizes no window that is switched off, so it is on for this one moment: it stays
    unseen, clicks go through a fully transparent window, and _Front would see it become the active one."""
    u = _u32()
    if _HIDDEN["on"]:
        u.EnableWindow(h, 1)
    try:
        return {"call": api.win_min(), "iconic": bool(_wait(lambda: u.IsIconic(h), 3))}
    finally:
        if _HIDDEN["on"]:
            u.EnableWindow(h, 0)


class _Front:
    """Was one of our windows ever the active one? Looked at every 5 ms, as long as the test runs."""

    def __init__(self):
        self.hits, self.stop = [], threading.Event()
        self.t = threading.Thread(target=self._run, name="front", daemon=True)
        self.t.start()

    def _run(self):
        u, pid = _u32(), W.DWORD()
        while not self.stop.wait(0.005):
            h = u.GetForegroundWindow()
            sh = getattr(_win(), "shell", None)
            if h and sh and sh.hwnd:
                u.GetWindowThreadProcessId(h, ctypes.byref(pid))
                if pid.value in (sh.pid, os.getpid()) and len(self.hits) < 20:
                    self.hits.append([time.strftime("%I:%M:%S %p"), int(h), _HIDDEN.get("step")])

    def end(self) -> list:
        self.stop.set()
        self.t.join(2)
        return self.hits


def _log_noise(text: str, known: str) -> list:
    """What app.log says besides the one line of a first start and `known`, the entry the timer step makes on purpose (with its time):
    after a normal close, nothing."""
    return [x for x in (text.replace(known, "", 1) if known else text).splitlines() if x.strip() and not x.startswith("--- ") and not x.startswith("the page's settings moved along")]


def _logs_quiet(out: dict) -> bool:
    """Normal starts and closes write nothing; and no window program had to be stopped, except the one that is lost on purpose."""
    kids = [out.get(k) or {} for k in ("secondLaunch", "moved", "movedAgain", "restore", "restoreOffScreen", "miniClosed", "miniReopened")]
    rest = [out.get(k) or {} for k in ("noGateApi", "noGateOther", "noGateGuard", "noGateGuardYes", "noHub", "foreign", "oldHub")]
    known = ((out.get("controls") or {}).get("timer") or {}).get("logged") or ""
    return (not any(_log_noise(r.get("lastLog", "no result"), known) for r in kids) and not _log_noise(out.get("appLog") or "", known)
            and not any("had not ended" in r.get("lastLog", "had not ended") for r in rest))


def _tail(p: Path, n: int = 600) -> str:
    try:
        return p.read_text(encoding="utf-8")[-n:]
    except FileNotFoundError:
        return ""
    except OSError as e:
        return f"log unreadable: {e!r}"


def _end_page() -> int:
    """Ends the process that draws this test's own page, as a crash would. Only one that names this test's own profile folder:
    Windows uses process ids again, so a child of the window program's id alone could be somebody else's."""
    n = 0
    for p in _own_processes():
        if "--type=renderer " in p["line"]:
            n += 1
            subprocess.run(["taskkill", "/PID", str(p["pid"]), "/F"], capture_output=True, timeout=60, creationflags=0x08000000)
    return n


def _own_processes() -> list:
    """The window program's own processes, by its process id and this test's own profile folder: [{pid, line}]."""
    sh = _win().shell
    ask = (f"ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Filter 'ParentProcessId={sh.pid} OR ProcessId={sh.pid}' "
           "| Select-Object ProcessId, Name, CommandLine)")
    r = subprocess.run(["powershell", "-NoProfile", "-Command", ask], capture_output=True, text=True, timeout=60, creationflags=0x08000000)
    own = f"--user-data-dir={Path(_CFG['profile']).resolve()} ".lower()
    got = [{"pid": p["ProcessId"], "name": p["Name"].lower(), "line": (p["CommandLine"] or "").replace('"', "").lower() + " "} for p in json.loads(r.stdout or "[]")]
    return [p for p in got if p["name"] == "electron.exe" and own in p["line"]]


# ---- self-test -------------------------------------------------------------------------------------------------------
def _listening(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), 0.3):
            return True
    except OSError:
        return False


def _wait(pred, secs: float, step: float = 0.05):
    end, err = time.time() + secs, None
    while time.time() < end:
        try:
            v, err = pred(), None
        except Exception as e:
            v, err = None, e
        if v:
            return v
        time.sleep(step)
    if err:
        print("selftest wait: " + repr(err), file=sys.stderr)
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
    ev = list(_win().full.log)
    cl = next((e for e in ev if e["ev"] == "cloak" and e["seq"] > seq0), None)
    if not cl:
        return None, None
    rv = next((e for e in ev if e["ev"] == "reveal" and e["seq"] == cl["seq"]), None)
    return cl, rv


def _switch(api, fn, frame: bool) -> dict:
    """Run one cloaked size switch and report how its cloak was released."""
    h = _W["hwnd"]
    seq0 = _win().full.seq
    t0 = time.time()
    r = fn()
    moved = _wait(lambda: _win().full.seq > seq0 and _win().full.moved == _win().full.seq, 5)
    out = {"call": r, "cloaked": bool(moved)}
    if frame and moved and _win().full.hidden:
        cw, ch = _client_size(h)
        out["frame"] = api.win_frame(cw, ch, _win().full.on)
    _wait(lambda: not _win().full.hidden, 3)
    time.sleep(0.25)
    cl, rv = _reveal_of(seq0)
    out["revealedBy"] = rv and rv["why"]
    out["revealMs"] = rv and round(rv["t"] - t0 * 1000)
    out["stillCloaked"] = bool(_HIDDEN["cloak"])
    out["state"] = api.win_state()
    return out


# Calls that must be refused: names with dots or underscores, names of the shared kit that Relay does not hand over, and bad
# arguments for real names.
_SID = "11111111-2222-3333-4444-555555555555"
_BAD_NAMES = ["win_state.__globals__.get", "win_state.__globals__.__setitem__", "win_frame.__func__.__globals__.get", "_kit", "_w",
              "__class__", "__init__", "allowed", "show_window", "win_theme", "win_motion", "console", "WIN_STATE", "win_state ", ""]
_BAD_ARGS = [("win_frame", ["a", 1, False]), ("win_frame", [1, 2, 3, 4]), ("win_frame", [True, 1, False]), ("win_frame", [1, 999999999, False]),
             ("win_drag", ["bogus"]), ("win_drag", ["move", "x"]), ("win_state", [{"a": 1}]), ("win_close", [1]),
             ("win_badge", []), ("win_badge", ["3"]), ("win_badge", [True]), ("win_badge", [-1]), ("win_badge", [10000]),
             ("win_badge", [1.5]), ("win_badge", [3, 3]), ("win_notify", [_SID, "t"]), ("win_notify", ["../../x", "t", "x"]),
             ("win_notify", [_SID + "\n", "t", "x"]), ("win_notify", [_SID, "", "x"]), ("win_notify", [_SID, 5, "x"]),
             ("win_notify", [_SID, "t" * 121, "x"]), ("win_notify", [_SID, "t", "x" * 501]), ("win_mini", []), ("win_mini", [1]),
             ("win_mini", ["true"]), ("win_mini", [True, True])]
_PROBE_JS = """(async()=>{const r={ways:Object.keys(window.pywebview).sort(),names:[],args:[]};
r.other=['chrome.webview','require','process','module','ipcRenderer','electron'].filter(p=>{let o=window;for(const k of p.split('.'))o=o&&o[k];return o!==undefined});
for(const n of NAMES)if(pywebview.api[n]!==undefined&&!(n in Object.prototype))r.names.push(n);
for(const [n,a] of ARGS)try{r.args.push([n,JSON.stringify(await pywebview.api[n](...a))])}catch(e){r.args.push([n,'refused'])}
try{await pywebview.api.win_notify('x'.repeat(5000),'t','x');r.long='through'}catch(e){r.long='refused'}
try{pywebview.api.win_more=()=>1}catch(e){}r.frozen=pywebview.api.win_more===undefined;
r.good=await pywebview.api.win_state();return r})()"""


def _bridge_probe(win, h: int) -> dict:
    """Every refused call once from the page and once at the app's own end of the pipe, and one good call after them."""
    snap, rect0, n0 = {k: str(v) for k, v in _CFG.items() if k != "hooks"}, _window_rect(h), win.refused if hasattr(win, "refused") else 0
    got = _js(win, _PROBE_JS.replace("NAMES", json.dumps(_BAD_NAMES)).replace("ARGS", json.dumps(_BAD_ARGS)), 30) or {}
    res = {"page": got, "refusedHere": win.refused - n0, "leaks": []}
    for name, args in [(n, []) for n in _BAD_NAMES] + _BAD_ARGS:
        try:
            res["leaks"].append([name, str(win.shell.on_call(name, args))[:80]])
        except PermissionError:
            pass
    time.sleep(0.3)
    res.update(cfgSame={k: str(v) for k, v in _CFG.items() if k != "hooks"} == snap, rectSame=_window_rect(h) == rect0)
    res["ok"] = bool(got.get("ways") == ["api", "platform"] and got.get("other") == [] and got.get("names") == []
                     and len(got.get("args") or []) == len(_BAD_ARGS) and all(a[1] == "refused" for a in got["args"])
                     and res["refusedHere"] == len(_BAD_ARGS) and got.get("long") == "refused" and got.get("frozen") is True
                     and (got.get("good") or {}).get("chrome") is True and not res["leaks"] and res["cfgSame"] and res["rectSame"])
    return res


# ---- no sign-in value where another program could read it --------------------------------------------------------------
_KEPT = "Grüße, kept by the page \u2713"  # a setting of the page, looked for in the later windows


_SEEN: set = set()  # the codes and CSRF tokens this test has met, in memory only; none is ever printed


def _watch_codes(hs) -> None:
    """Every code hub_side gets from the CLI is noted here, to look for it afterwards."""
    real = hs._code

    def code(env):
        c = real(env)
        if c:
            _SEEN.add(c)
        return c
    hs._code = code


def _find_secrets(folders) -> list:
    """The files under folders that hold a sign-in value: a code or CSRF token met by this test, or the sign-in cookie by its
    name (its value is known to nobody but the window and, hashed, the hub). ASCII and UTF-16, as programs write both."""
    want = {v.encode(enc): what for v, what in [("hub_session", "cookie")] + [(s, "code or token") for s in _SEEN]
            for enc in ("utf-8", "utf-16-le")}
    hits = []
    for d in folders:
        for p in Path(d).rglob("*"):
            try:
                data = p.read_bytes() if p.is_file() else b""
            except OSError:
                hits.append([p.name, "unread"])
                continue
            hits += [[p.name, what] for v, what in want.items() if v in data]
    return hits


def _secret_check(win, h: int, api) -> dict:
    """While the window is open and signed in: its files, its log, its programs' arguments and its title."""
    t = _js(win, "(async()=>(await(await fetch('/api/auth/state',{cache:'no-store'})).json()).csrfToken)()", 20)
    if isinstance(t, str) and len(t) > 15:
        _SEEN.add(t)
    title = ctypes.create_unicode_buffer(300)
    _u32().GetWindowTextW(h, title, 300)
    lines = _own_processes()
    seen = [s.lower() for s in _SEEN]
    r = {"values": len(_SEEN), "token": isinstance(t, str) and len(t) > 15, "programs": len(lines), "title": title.value,
         "argsClean": not any(s in p["line"] for p in lines for s in seen + ["hub_session"]),
         "titleClean": not any(s in title.value.lower() for s in seen),
         "cookieHidden": win.run_js("document.cookie") == "",
         # open files of the profile can't be read by anybody now; they are looked at again after the window has closed
         "files": [x for x in _find_secrets([_CFG["dir"]]) if x[1] != "unread"]}
    r["ok"] = bool(r["values"] >= 2 and r["token"] and r["programs"] >= 2 and r["argsClean"] and r["titleClean"] and r["cookieHidden"]
                   and r["files"] == [] and r["title"] == app.TITLE)
    return r


def _secrets_after() -> dict:
    """The window has closed: every file it leaves can be read now."""
    _wait(lambda: not any(x[1] == "unread" for x in _find_secrets([_CFG["dir"]])), 10, 0.5)
    files = sum(p.is_file() for p in Path(_CFG["dir"]).rglob("*"))
    r = {"files": files, "found": _find_secrets([_CFG["dir"]])}
    probe = Path(_CFG["dir"]) / "probe.bin"  # the search itself works
    probe.write_bytes(b"\0" + next(iter(_SEEN or {"none"})).encode("utf-16-le") + b"\0")
    r["finds"] = [x[0] for x in _find_secrets([_CFG["dir"]])] == ["probe.bin"]
    probe.unlink()
    r["ok"] = r["found"] == [] and r["finds"] and files > 5
    return r


def _devices(win) -> list:
    """The names of the signed-in devices."""
    got = _js(win, "(async()=>(await(await fetch('/api/devices',{cache:'no-store'})).json()))()", 20) or {}
    rows = got.get("devices") if isinstance(got, dict) else None
    return [[d.get("name"), d.get("id")] for d in rows or []]


_COVER_JS = ("(()=>{const b=document.querySelector('.login-busy'),f=document.querySelector('form'),v=n=>!!n&&n.getClientRects().length>0"
             "&&getComputedStyle(n).visibility!=='hidden';return [document.body.classList.contains('signing'),v(b),v(f),location.hash]})()")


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
        t0 = time.time()
        ours, why = hs._answers(), None
        if not ours:  # say what was in the way
            try:
                with hs._OPENER.open(hs.HUB_ORIGIN + "/api/auth/state", timeout=20) as r:
                    why = f"{r.status} on the second try"
            except Exception as exc:
                why = repr(exc)
        ms = round((time.time() - t0) * 1000)
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
    return {"defaultOpener": default, "hubSide": ours, "why": why, "ms": ms, "ok": ours is True and default != 200}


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
    o["menuMini"] = bool(_wait(lambda: _MINI["on"] and not _win().full.hidden, 5))
    explorer(0x007B)
    o["menuMiniOff"] = bool(_wait(lambda: not _MINI["on"] and n("menu") == 3 and not _win().full.hidden, 5))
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
    o["direct"] = [api.win_badge(True), api.win_badge(-1), api.win_notify("x", "t", "t"), api.win_mini(1)]  # past the page's own list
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
    o["twice"] = [api.win_mini(True), _win().full.seq]
    time.sleep(0.3)
    o["twice"].append(_win().full.seq)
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
    u.PostMessageW(h, 0x0232, 0, 0)  # the largest size is put right when the drag ends
    time.sleep(0.4)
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
        out["firstLoad"] = {"localLoads": _W["local_loads"], "mode": _W["mode"], "hub": _W["hub"], "signed": _W["signed"]}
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
        h = _W["hwnd"]
        u = _u32()
        out["bridgeProbe"] = _bridge_probe(win, h)
        out["signInRecheck"] = _signin_recheck(win, hs, tmp)
        out["noProxy"] = _proxy_probe(hs)
        out["secrets"] = _secret_check(win, h, api)
        win.run_js("localStorage.setItem('hub-moved-test'," + json.dumps(_KEPT) + ");0")
        c = {}
        # with the button held a drag really starts: wait for the release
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
        c["minimize"] = _minimize(api, h)
        c["minimize"]["state"] = api.win_state()
        _HIDDEN["step"] = "unminimize"
        if _HIDDEN["on"]:  # SC_RESTORE (a taskbar click) activates; the hidden window must not
            u.ShowWindow(h, 4)  # SW_SHOWNOACTIVATE
        else:
            u.PostMessageW(h, 0x0112, 0xF120, 0)  # SC_RESTORE, as a taskbar click does
        c["minimize"]["restored"] = bool(_wait(lambda: not u.IsIconic(h), 3))
        time.sleep(0.3)
        _HIDDEN["step"] = "timer"
        before = _tail(Path(_CFG["log"]), 100000)
        with win.full.turn:  # a switch the page never answers (no resize, no stage): the timer must show the window
            seq = win._begin("timer", morph=False)
            win._size_moved(seq)
        t0 = time.time()
        _wait(lambda: not _win().full.hidden, 3)
        ms = round((time.time() - t0) * 1000)
        # the event is written after the window program has answered that the window is shown
        rv = _wait(lambda: next((e for e in _win().full.log if e["ev"] == "reveal" and e["seq"] == seq), None), 3)
        c["timer"] = {"revealedBy": rv and rv["why"], "ms": ms, "logged": _tail(Path(_CFG["log"]), 100000)[len(before):]}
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
        win.run_js("location.href='file:///C:/Windows/win.ini';0")
        win.run_js("location.href='data:text/html,x';0")
        time.sleep(1.0)
        n = {"blocked": list(_W["nav_blocked"]), "newWindowsRefused": _W["new_windows"],
             "stillOn": win.run_js("location.origin+location.pathname")}
        n["ok"] = len(n["blocked"]) >= 1 and n["newWindowsRefused"] >= 1 and n["stillOn"] == hs.HUB_ORIGIN + hs.START_PAGE
        out["nav"] = n
        out["hiddenWindow"] = {"cloaked": _unseen(h), "activations": _W["focused"], "fgOurs": int(u.GetForegroundWindow() or 0) == h}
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
                win.shell.post("close")
        except Exception:
            out["closeError"] = traceback.format_exc()[-400:]


def _child(mode: str, tmp: Path, extra_env: dict, timeout: float = 120) -> dict:
    """Run the app once more as a hidden child (`--selftest-child`) and return its result. 30 of the seconds are for the sign-in:
    a window opened twice within one 30-second step waits for the next code."""
    own = mode not in ("second", "restore")  # those two are the same app once more; the others have a folder of their own
    d = tmp / mode / "desktop" if own else tmp / "data" / "desktop"
    more = "." + mode if own else ""
    cfg = {"mode": mode, "dir": str(d), "mutex": _CFG["mutex"] + more, "app_id": _CFG["app_id"] + more, "hidden": _HIDDEN["on"],
           "result": str(tmp / f"child-{mode}-{time.time_ns()}.json"),
           "break": [mode.split("-", 1)[1]] if mode.startswith("nogate-") else ["api"] if mode == "leak" else []}
    path = tmp / f"cfg-{mode}.json"
    path.write_text(json.dumps(cfg), encoding="utf-8")
    env = dict(os.environ, **extra_env)
    t0 = time.time()
    try:
        p = subprocess.run([sys.executable, str(HERE / "hub_app.py"), "--selftest-child", str(path)], env=env,
                           capture_output=True, text=True, timeout=timeout, creationflags=0x08000000)
        rc, err = p.returncode, (p.stderr or "")[-600:]
    except subprocess.TimeoutExpired:
        rc, err = "timeout", ""
    # a child stops its own hub before it ends
    main = [q.pid for q in (_hub_side()._OURS.get("proc"), _hub_side()._OURS.get("pre")) if q]
    left = _JOB[0].stop_nodes(keep=main) if _JOB else []
    if left:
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
    _CFG.update(dir=Path(cfg["dir"]), log=Path(cfg["dir"]) / "app.log", profile=Path(cfg["dir"]) / ".window",
                mutex=cfg["mutex"], app_id=cfg["app_id"], env=os.environ.copy(),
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
                win.shell.post("close")
        except Exception:
            res["closeError"] = traceback.format_exc()[-300:]
            _u32().PostMessageW(_W["hwnd"], 0x0010, 0, 0)  # WM_CLOSE: the page side never came up
            if not _wait(lambda: _W["closed"], 15):  # nor does the window close: failed, and no longer in the way
                res["left"] = _hub_side().stop_hub(env=_CFG["env"])
                Path(cfg["result"]).write_text(json.dumps(res), encoding="utf-8")
                os._exit(1)

    def ready(win, hs):  # the sign-in page is there, before the sign-in: nothing of the last run may be left, and it is covered
        res["authBeforeSignIn"] = (hs._page(win, hs._STATE_JS) or {}).get("state")
        res["cover"] = win.run_js(_COVER_JS)
        res["kept"] = win.run_js("localStorage.getItem('hub-moved-test')")
        if cfg["mode"] == "oldhub":  # as a hub from before 1.2.0 answers
            hs._STATE_JS = hs._STATE_JS.replace("X-Hub-Window", "X-Not-There")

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

        n0 = _W["recovered"]
        res["renderers"] = _end_page()
        res["crashBack"] = bool(_wait(lambda: _W["recovered"] > n0, 120, 0.2) and _wait(lambda: win.run_js(back), 120, 0.2))
        time.sleep(2)
        n0, t0 = _W["recovered"], hs._STATS["timeouts"]
        win.run_js("setTimeout(()=>{for(;;);},0);0")  # the page answers nothing any more
        time.sleep(0.5)
        _W["wake"].set()  # the watcher asks it where it is ...
        time.sleep(1.5)
        res["hungKilled"] = _end_page()  # ... and its process dies while that call is pending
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
            # the sign-in goes first, or there would be nothing to sign in to
            (Path(env["HUB_DATA_DIR"]) / "devices.json").unlink()  # the hub is stopped; the next one knows no device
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
            res["formBack"] = win.run_js(_COVER_JS)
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

    def oldhub(win, hs):
        """A hub from before 1.2.0 would let the window's cookie be kept on the disk: no code for it, our own page says what to
        do, and the restarted hub is opened and signed in to."""
        env, codes, js = _CFG["env"], hs._STATS["codes"], hs._STATE_JS
        ours = "!!document.getElementById('nohub')&&!!document.getElementById('wclose')&&location.protocol==='app:'"
        res["oldPage"] = bool(_wait(lambda: win.run_js(ours), 60, 0.2))
        res["oldText"] = win.run_js("document.body.innerText") or ""
        time.sleep(5)
        res["oldStays"] = bool(win.run_js(ours)) and _W["mode"] == "error"
        res["oldCodes"] = hs._STATS["codes"] - codes
        hs._STATE_JS = js.replace("X-Not-There", "X-Hub-Window")
        res["stopped"] = hs.stop_hub(env=env)["stopped"]
        res["restarted"] = hs.ensure_hub(env=env)
        res["newOpens"] = bool(_wait(lambda: win.run_js("location.pathname==='/usage.html'"), 120, 0.2))
        res["newState"] = (hs._page(win, hs._STATE_JS) or {}).get("state")

    def done(win, hs):
        try:
            if cfg["mode"] in ("lost", "foreign") and _W["mode"] != "hub":
                raise RuntimeError(f"the hub was never opened, so there is nothing to test: {_GATE}")  # not minutes of waits
            if cfg["mode"] == "lost":
                lost(win, hs)
            if cfg["mode"] == "oldhub":
                oldhub(win, hs)
            if cfg["mode"] == "foreign":
                foreign(win, hs)
            h = _W["hwnd"]
            res.update(chrome=bool(_W["hwnd"]), applied=_W["state_applied"], ignored=_W["state_ignored"], mode2=_W["mode"], hub=_W["hub"],
                       signed=_W["signed"], zoomed=bool(_u32().IsZoomed(h)), rect=_window_rect(h),
                       onScreen=_on_screen(_window_rect(h)), cloakedReal=_unseen(h))
            res["normal"] = _normal_rect(h)
            if _W["mode"] == "hub":
                res["devices"] = _devices(win)
            if cfg["mode"] == "restore" and res["zoomed"]:
                res["unmaximize"] = _switch(api, api.win_zoom, frame=False)
                res["rectAfterUnmaximize"] = _window_rect(h)
            res.update(gate=dict(_GATE), codes=hs._STATS["codes"], verified=hs._STATS["verify"],
                       protocol=win.run_js("location.protocol"))
            if cfg["mode"] == "mini":  # small, and closed while it is; the place is the one from the run before
                res["miniAtStart"] = api.win_state()["mini"]
                _switch(api, lambda: api.win_mini(True), frame=False)
                res["miniRect"] = _window_rect(h)
                if not (Path(_CFG["dir"]) / "window.json").is_file():
                    _u32().SetWindowPos(h, None, res["miniRect"][0] - 90, res["miniRect"][1] - 60, 0, 0, 0x0015)
                    res["miniRect"] = _window_rect(h)
            if cfg["mode"] == "nohub" or cfg["mode"].startswith("nogate-"):
                res["text"] = win.run_js("document.body?document.body.innerText:''")
                res["hasControls"] = win.run_js("!!document.getElementById('wclose')&&!!window.pywebview")
                res["localLoads"] = _W["local_loads"]
            if cfg["mode"].startswith("nogate-") and cfg["mode"] != "nogate-guard":  # from the error page, try to reach the hub anyway
                b0, n0 = len(_W["nav_blocked"]), _W["new_windows"]
                res["tNav"] = round(time.time(), 2)
                win.run_js(f"location.href={json.dumps(hs.HUB_URL)};0")
                time.sleep(1.5)
                win.run_js(f"window.open({json.dumps(hs.HUB_URL + 'board')});0")
                time.sleep(1.0)
                res["navTry"] = {"blocked": [x for x in list(_W["nav_blocked"])[b0:] if hs.is_hub_url(x)],
                                 "newWindowsRefused": _W["new_windows"] - n0, "protocol": win.run_js("location.protocol"),
                                 "text": (win.run_js("document.body?document.body.innerText:''") or "")[:80]}
        except Exception:
            res["error"] = traceback.format_exc()[-800:]
        finish(win)

    _CFG["hooks"] = {"ready": ready, "done": done}
    try:
        rc = run_app()
        res["forwarded"], res["carried"] = _W.get("forwarded"), _W.get("carried") or {}
        res["opened"] = bool(_W["hwnd"])
        res["rc"] = rc
    except Exception:
        res["error"] = traceback.format_exc()[-800:]
    res["tray"] = _tray_left()
    res["lastLog"] = _tail(Path(_CFG["log"]))
    # whatever happened to the window: a hub this child started ends with it
    res["left"] = _hub_side().stop_hub(env=_CFG["env"])
    Path(cfg["result"]).write_text(json.dumps(res), encoding="utf-8")
    return 0 if "error" not in res else 1


class _FakeHub:
    """Something on the port that pretends to be the hub: answers every request with 200 and a signed-out auth state,
    and records each request line. The window must never send it one (no page load, no code; only the test's own question of a window without its guard)."""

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
         "nothingInDesktop": not any((HERE / n).exists() for n in (".webview", ".window", "app.log", "window.json")),
         "node": node, "nodeAbsolute": bool(node and os.path.isabs(node) and os.path.isfile(node)
                                            and os.path.normcase(os.path.dirname(node)) != os.path.normcase(os.getcwd())),
         "gate": dict(_GATE), "asked": dict(_W["asked"]), "refused": getattr(_win(), "refused", 0)}
    d["ok"] = bool(d["defaultDir"] == str(ROOT / "data" / "desktop") and d["envDir"] == str(tmp / "data" / "desktop")
                   and d["usedDir"] == d["envDir"] and (d["prep"] or {}).get("acl") is True and d["nothingInDesktop"]
                   and d["nodeAbsolute"] and all(v is True for v in d["gate"].values()) and d["asked"].get("yes", 0) > 5 and d["asked"].get("probe") == 1)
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
    front = _Front()
    try:
        hs = _hub_side()
        _JOB[:] = [hs.Job()]
        _watch_codes(hs)
        out["job"] = _JOB[0].ok
        out["hubUrl"] = hs.HUB_URL
        u = {"hub": hs.is_hub_url(hs.HUB_URL + "x"), "otherPort": hs.is_hub_url("http://127.0.0.1:4317/"),
             "localhost": hs.is_hub_url(f"http://localhost:{SELFTEST_PORT}/"),
             "userinfo": hs.is_hub_url(f"http://a@127.0.0.1:{SELFTEST_PORT}/"),
             "https": hs.is_hub_url(f"https://127.0.0.1:{SELFTEST_PORT}/"), "outside": hs.is_hub_url("https://example.com/")}
        u["ok"] = u["hub"] and not any(v for k, v in u.items() if k != "hub")
        out["isHubUrl"] = u
        _CFG["hooks"] = {"done": lambda win, h: (_watch_see(win), _drive_main(win, h, out, tmp, show))}
        t0 = time.time()
        out["mainRc"] = run_app()
        out["mainMs"] = round((time.time() - t0) * 1000)
        out["tray"] = _tray_left()
        out["secretsAfter"] = _secrets_after()
        out["static"] = _static_checks(hs, tmp)
        out["hubAfterClose"] = _listening(SELFTEST_PORT)  # closing the window never stops the hub
        try:
            out["saved"] = json.loads((Path(_CFG["dir"]) / "window.json").read_text(encoding="utf-8"))
        except Exception:
            out["saved"] = None
        old = tmp / "moved" / "desktop" / app.carry.OLD  # as if this storage were the one of the window before 1.2.0
        shutil.copytree(Path(_CFG["profile"]) / "Local Storage" / "leveldb", old)
        out["moved"] = _child("moved", tmp, {})
        out["movedAgain"] = _child("moved", tmp, {})
        out["restore"] = _child("restore", tmp, {})
        (Path(_CFG["dir"]) / "window.json").write_text(json.dumps({"rect": [-40000, -40000, -39000, -39300], "max": False}),
                                       encoding="utf-8")
        out["restoreOffScreen"] = _child("restore", tmp, {})
        out["miniClosed"] = _child("mini", tmp, {})
        try:
            out["miniSaved"] = json.loads((tmp / "mini" / "desktop" / "window.json").read_text(encoding="utf-8"))
        except Exception:
            out["miniSaved"] = None
        out["miniReopened"] = _child("mini", tmp, {})
        hub_pid = getattr(hs._OURS.get("proc"), "pid", None)
        fake = _FakeHub(NOHUB_PORT)
        # The fail-closed children point at the fake "hub", which records any request the window sends it.
        out["noGateApi"] = _child("nogate-api", tmp, {"HUB_PORT": str(NOHUB_PORT)})
        out["noGateOther"] = _child("nogate-other", tmp, {"HUB_PORT": str(NOHUB_PORT)})
        out["fakeHubRequestsClosed"] = list(fake.requests)
        out["noGateGuard"] = _child("nogate-guard", tmp, {"HUB_PORT": str(NOHUB_PORT)})
        out["noGateGuardYes"] = _child("nogate-guard-yes", tmp, {"HUB_PORT": str(NOHUB_PORT)})
        out["fakeHubRequestsNoGate"] = list(fake.requests)
        out["verifyHub"] = _verify_cases(hs, tmp, hub_pid)
        _write_pid(tmp / "data-nohub", hub_pid or 0, NOHUB_PORT)  # a live node process that does not own the port
        out["noHub"] = _child("nohub", tmp, {"HUB_PORT": str(NOHUB_PORT), "HUB_DATA_DIR": str(tmp / "data-nohub")})
        out["fakeHubRequests"] = fake.requests[len(out["fakeHubRequestsNoGate"]):]
        fake.close()
        fake = None
        out["leak"] = _leak_check(hs, tmp)
        out["lost"] = _child("lost", tmp, {"HUB_PORT": str(NOHUB_PORT), "HUB_DATA_DIR": str(tmp / "data-lost")}, 900)
        out["foreign"] = _child("foreign", tmp, {"HUB_PORT": str(NOHUB_PORT), "HUB_DATA_DIR": str(tmp / "data-foreign")}, 900)
        out["oldHub"] = _child("oldhub", tmp, {"HUB_PORT": str(NOHUB_PORT), "HUB_DATA_DIR": str(tmp / "data-oldhub")}, 300)
        out["reopen"] = _reopen_check()
        out["bigRect"] = _fit_monitor([0, 0, 15000, 9000])
    except Exception:
        out["error"] = traceback.format_exc()[-1200:]
    finally:
        out["front"] = front.end()
        if fake:
            fake.close()
        _stop_all(hs, out)
        out["portFreeAfter"] = not _listening(SELFTEST_PORT) and not _listening(NOHUB_PORT)
        try:
            out["appLog"] = Path(_CFG["log"]).read_text(encoding="utf-8")[-600:]
        except FileNotFoundError:
            pass
        except OSError as e:
            out["appLog"] = f"log unreadable: {e!r}"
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
        st = _win().full.stage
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
    """From the probe's rows: how long the app was cloaked with no stage picture (the hole), how long it was
    cloaked in all, and whether the stage was still up at the end."""
    hole = cloaked = 0.0
    longest = cur = 0.0
    for a, b in zip(rows, rows[1:]):
        dt = b[0] - a[0]
        if a[1]:
            cloaked += dt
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
    st = _win().full.stage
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


def _client_at(rows, t: float, h: int):
    """The window's client rect on the screen when it was shown: its size from the sample at that moment, or None when that is
    not the size it has now."""
    now, at = winmotion.client_rect(h), next((x for x in rows if x[0] >= t), None)
    return list(now) if now and at and [at[3], at[4]] == [now[2] - now[0], now[3] - now[1]] else None


def _motion_round(api, name: str, fn) -> dict:
    """One switch through the bridge, measured: cloak-to-reveal, the hole, the stage's run, the state after."""
    h = _W["hwnd"]
    u = _u32()
    st = _win().full.stage
    staged_on = bool(st and st.ok and not _HIDDEN["noStage"])
    end = _motion_probe(h)
    time.sleep(0.05)
    seq0 = _win().full.seq
    t0 = time.time() * 1000
    call = fn()

    def settled():
        return (_win().full.seq > seq0 and _win().full.moved == _win().full.seq and not _win().full.hidden and not _HIDDEN["cloak"]
                and not (st and (st.run is not None or st.hand is not None or st.shown)))
    ok = bool(_wait(settled, 6, 0.01))
    time.sleep(0.12)
    rows = end()
    log = [e for e in list(_win().full.log) if e.get("seq", 0) > seq0]
    cl = next((e for e in log if e["ev"] == "cloak"), None)
    rv = next((e for e in reversed(log) if e["ev"] == "reveal"), None)
    seqs = {e["seq"] for e in log if e["ev"] == "cloak"}
    out = {"name": name, "call": call, "settled": ok, "stagePath": cl and cl.get("path"), "staged": bool(cl and cl.get("stage")),
           "stageOn": staged_on, "revealedBy": rv and rv["why"], "callToRevealMs": rv and round(rv["t"] - t0, 1),
           "cloakToRevealMs": (rv and cl) and round(rv["t"] - cl["t"], 1), "revealClient": rv and _client_at(rows, rv["t"], h),
           **_motion_hole(rows)}
    runs = [_motion_run_summary(r) for r in _motion_stage_runs(seqs)]
    out["runs"] = runs
    if runs:
        last = runs[-1]
        hr, rc = last.get("handRect"), out.get("revealClient")
        out["handOffPx"] = max(abs(a - b) for a, b in zip(hr, rc)) if hr and rc and len(hr) == len(rc) == 4 else None
    out["after"] = {"hidden": bool(_win().full.hidden), "cloakLogical": bool(_HIDDEN["cloak"]), "cloakedReal": _unseen(h),
                    "stageActive": bool(st and (st.run is not None or st.hand is not None)), "stageShown": bool(st and st.shown),
                    "max": bool(u.IsZoomed(h)), "fullscreen": bool(_win().full.on), "iconic": bool(u.IsIconic(h)), "mini": bool(_MINI["on"]),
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
    st = _win().full.stage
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


def _cpu_times() -> list:
    t = [ctypes.c_ulonglong() for _ in range(3)]  # idle, kernel with idle, user
    ctypes.WinDLL("kernel32").GetSystemTimes(*map(ctypes.byref, t))
    return [x.value for x in t]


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
    t0, c0 = time.time(), _cpu_times()
    res = _js(win, "window.__hubMotion.test()", _MOTION_PAGE_WAIT)
    if res is None:  # the promise did not come back through evaluate_js: the page may store it instead
        left = max(1.0, _MOTION_PAGE_WAIT - (time.time() - t0))
        got = _wait(lambda: win.run_js("window.__hubMotionResult==null?null:JSON.stringify(window.__hubMotionResult)"), left, 0.25)
        res = json.loads(got) if isinstance(got, str) else None
    out["ms"] = round((time.time() - t0) * 1000)
    idle, kernel, user = (b - a for a, b in zip(c0, _cpu_times()))
    out["pcBusy"] = round(100 * (1 - idle / max(1, kernel + user)))  # per cent, for the report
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
    """Each tab shows only its own view, opened by its address or by a tab click. Reads window.__hubMotion.views() as text."""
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


# Five accounts with mixed sources and none to four known limits, written into the self-test's temp data; every tile
# draws the same three slots whatever its account has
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
    """Every account's tile has the same size and layout whatever its source, limits or state: at rest, while one refreshes, and once
    that says nothing newer was there. `why` names every difference."""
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
    """All five account cards inside the window with no page scroll on the Usage view, at each size, and with one Details open."""
    u, h = _u32(), _W["hwnd"]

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
        # boxes take their content's height: none more than 1.3 times what its content needs; no text cut or
        # broken into three-line fragments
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
    h = _W["hwnd"]
    u = _u32()
    try:
        out["firstLoad"] = {"mode": _W["mode"], "signed": _W["signed"]}
        _wait(lambda: win.run_js("location.pathname==='/usage.html'&&document.readyState==='complete'&&!!window.pywebview"), 20)
        time.sleep(0.8)
        st = _wait(lambda: _win().full.stage if (_win().full.stage and _win().full.stage.ok) else None, 5)
        out["stage"] = {"ok": bool(st), "error": (_win().full.stage.error if _win().full.stage else "not started"),
                        "dur": winmotion.DUR_MS, "ease": winmotion._TOK["ease"], "anim": winmotion.anim_settings()}
        win.run_js("window.__selftest=true;0")
        fns = {"zoom": api.win_zoom, "fs": api.win_fullscreen}
        # before: the cloak alone (exactly the old path)
        _HIDDEN["noStage"] = True
        out["before"] = [_motion_round(api, n, fns[k]) for n, k in _MOTION_ROUNDS]
        _HIDDEN["noStage"] = False
        out["after"] = [_motion_round(api, n, fns[k]) for n, k in _MOTION_ROUNDS]
        # the mini window, from the normal and from the maximized window
        small = {"miniIn": lambda: api.win_mini(True), "miniOut": lambda: api.win_mini(False), "maximize": api.win_zoom, "restore": api.win_zoom}
        out["mini"] = [_motion_round(api, n, small[n]) for n in _MOTION_MINI]
        # a second click during the morph re-aims it (full screen in, then out after 150 ms)
        out["retarget"] = _motion_round(api, "retarget", lambda: [api.win_fullscreen(), time.sleep(0.15), api.win_fullscreen()][0])
        # minimize during a morph: the stage goes at once and the real window is shown (minimize is not morphed)
        h0 = _wait(lambda: not _win().full.hidden, 2)
        seq0 = _win().full.seq
        api.win_zoom()
        _wait(lambda: st and st.run is not None and st.run.phase == "morph", 1.0, 0.005)
        mid = {"activeBefore": bool(st and (st.run is not None or st.hand is not None)), **_minimize(api, h)}
        time.sleep(0.15)
        runs = _motion_stage_runs({s for s in range(seq0 + 1, _win().full.seq + 1)})
        mid.update(stageActive=bool(st and (st.run is not None or st.hand is not None)), stageShown=bool(st and st.shown),
                   hidden=bool(_win().full.hidden), cloakLogical=bool(_HIDDEN["cloak"]), ends=[r.get("end") for r in runs],
                   settledBefore=bool(h0))
        u.ShowWindow(h, 4)  # SW_SHOWNOACTIVATE: back without activating the hidden window
        mid["restored"] = bool(_wait(lambda: not u.IsIconic(h), 3))
        time.sleep(0.3)
        out["minimizeMid"] = mid
        if u.IsZoomed(h):
            out["restoreAfterMin"] = _motion_round(api, "restoreAfterMin", api.win_zoom)
        out["curve"] = _motion_curve(win, out["after"])
        out["hiddenWindow"] = {"cloaked": _unseen(h), "activations": _W["focused"],
                               "fgOurs": int(u.GetForegroundWindow() or 0) == h}
        out["page"] = _motion_page(win, require_page)
        out["views"] = _views_direct(win, hs)
        out["usageFit"] = _usage_fit(win, api)
        out["stageErrors"] = _win().full.stage.error if _win().full.stage else None
    except Exception:
        out["driveError"] = traceback.format_exc()[-1500:]
    finally:
        _HIDDEN["noStage"] = False
        try:
            win.run_js("pywebview.api.win_close();0")
            if not _wait(lambda: _W["closed"], 8):
                win.shell.post("close")
        except Exception:
            out["closeError"] = traceback.format_exc()[-400:]


def _selftest_paths(tmp: Path, tag: str) -> None:
    'Details left out.'
    os.environ["HUB_PORT"] = str(SELFTEST_PORT)  # hub_side reads its port at import; the hub and its CLI read both
    os.environ["HUB_DATA_DIR"] = str(tmp / "data")
    dd = _desktop_dir()  # follows HUB_DATA_DIR, as the real app does
    _CFG.update(dir=dd, log=dd / "app.log", profile=dd / ".window",
                mutex=f"Local\\ClaudeControlHub.{tag}." + tmp.name,
                app_id=APP_ID + "." + tag + "." + tmp.name, env=os.environ.copy(), shell=winshell.FakeCalls(real_overlay=_HIDDEN["on"]))


def selftest_motion(require_page: bool = False) -> int:
    """`--selftest motion`: hidden window, spare ports, temp data. Prints JSON; 0 only when every gate holds."""
    _HIDDEN["on"] = True
    for port in (SELFTEST_PORT, NOHUB_PORT):
        if _listening(port):
            print(json.dumps({"ok": False, "error": f"port {port} is in use; not touching it"}))
            return 2
    if not winmotion.enabled():
        print(json.dumps({"ok": False, "error": "SUITE_STAGE=0 is set: the motion test needs the stage"}))
        return 2
    tmp = Path(tempfile.mkdtemp(prefix="control-hub-motion-"))
    _selftest_paths(tmp, "SelfTestMotion")
    _fit_seed(tmp / "data")
    out: dict = {"mode": "motion", "hidden": True}
    hs = None
    front = _Front()
    try:
        hs = _hub_side()
        _JOB[:] = [hs.Job()]
        out["job"] = _JOB[0].ok
        _CFG["hooks"] = {"done": lambda win, h: (_watch_see(win), _drive_motion(win, h, out, require_page))}
        t0 = time.time()
        out["mainRc"] = run_app()
        out["mainMs"] = round((time.time() - t0) * 1000)
    except Exception:
        out["error"] = traceback.format_exc()[-1200:]
    finally:
        out["front"] = front.end()
        _stop_all(hs, out)
        out["portFreeAfter"] = not _listening(SELFTEST_PORT)
        try:
            out["appLog"] = Path(_CFG["log"]).read_text(encoding="utf-8")[-600:]
        except FileNotFoundError:
            pass
        except OSError as e:
            out["appLog"] = f"log unreadable: {e!r}"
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
    ck["hiddenOk"] = bool(hw.get("cloaked") and not hw.get("fgOurs") and hw.get("activations", 0) == 0 and out.get("front") == [])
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


def _closed(r, which: str, tried: bool = True) -> bool:
    """A child whose `which` safety step was made to fail: error page, hub never asked for, no code, gate shows it. tried: it was
    also told to go to the hub from there, and stayed on its page."""
    r = r or {}
    g, n, order = r.get("gate") or {}, r.get("navTry") or {}, ("api", "guard", "other")
    return bool(r.get("exit") == 0 and r.get("mode2") == "error" and r.get("hub") is None and r.get("signed") is None
                and r.get("codes") == 0 and r.get("verified") == 0 and r.get("protocol") == "app:"
                and "safety checks" in (r.get("text") or "") and r.get("hasControls") is True
                and [g.get(k) for k in order] == [k in order[:order.index(which)] for k in order]  # those after it are not even tried
                and (not tried or (len(n.get("blocked") or []) >= 1 and n.get("newWindowsRefused", 0) >= 1
                                   and n.get("protocol") == "app:" and "safety checks" in (n.get("text") or ""))))


def _verdict(out: dict, show: bool) -> dict:
    p, c = out.get("page") or {}, out.get("controls") or {}
    fl = out.get("firstLoad") or {}
    a = p.get("auth") or {}

    def sw(k, mx=None, fs=None):
        s = c.get(k) or {}
        st = s.get("state") or {}
        return bool(s.get("cloaked") and s.get("revealedBy") in ("frame", "stage") and not s.get("stillCloaked")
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
    mv, ma = out.get("moved") or {}, out.get("movedAgain") or {}
    oh, ng = out.get("oldHub") or {}, out.get("fakeHubRequestsNoGate") or []
    mc, mr, ms = out.get("miniClosed") or {}, out.get("miniReopened") or {}, out.get("miniSaved") or {}
    return {
        "isHubUrl": bool((out.get("isHubUrl") or {}).get("ok")),
        "startingPageShown": fl.get("localLoads") == 1,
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
        "dragRefusedNoButton": dn.get("buttonDownNow") is False and dn.get("move") == {"ok": False} and dn.get("n") == {"ok": False},
        "dragRefusedBadEdge": dn.get("bogus") == {"ok": False} and c.get("dragInFullscreen") == {"ok": False},
        **_shell_ok(out.get("shell") or {}),
        **_mini_ok(out.get("mini") or {}),
        "miniClosedSmall": bool(mc.get("exit") == 0 and mr.get("exit") == 0 and mc.get("miniAtStart") is False and mr.get("miniAtStart") is False
                                and ms.get("mini") == mc.get("miniRect") == mr.get("miniRect") and ms.get("max") is False
                                and ms.get("rect") == mc.get("rect") == mr.get("rect")),
        "trayGoneAfterClose": _tray_gone(out) and all(_tray_gone(out.get(k)) for k in ("restore", "restoreOffScreen", "miniClosed", "noHub", "lost", "foreign", "oldHub"))
                              and _tray_gone((out.get("leak") or {}).get("child")),
        "logQuiet": _logs_quiet(out),
        "trayCloses": rs.get("closedByMenu") is True and ro.get("closedByMenu") is True,
        "gateClosedHubStopped": (out.get("leak") or {}).get("ok") is True,
        "maximize": sw("maximize", mx=True, fs=False),
        "restore": sw("restore", mx=False, fs=False) and _near((c.get("restoreRect") or {}).get("before"), (c.get("restoreRect") or {}).get("after")),
        "fullscreen": sw("fullscreen", fs=True) and fsr.get("rect") == fsr.get("monitor"),
        "fullscreenBack": sw("fullscreenBack", fs=False) and _near((c.get("fullscreenRect") or {}).get("before"), (c.get("fullscreenRect") or {}).get("after")),
        "zoomLeavesFullscreen": sw("fullscreenAgain", fs=True) and sw("zoomLeavesFullscreen", fs=False),
        "minimize": bool(m.get("call", {}).get("ok") and m.get("iconic") and m.get("restored")),
        "cloakTimer": (c.get("timer") or {}).get("revealedBy") == "timeout" and (c.get("timer") or {}).get("logged", "").splitlines()[1:]
        == ["window: shown again after a size switch by the timer, not by its page"],
        "singleInstance": bool(sl.get("exit") == 0 and (sl.get("forwarded") or {}).get("ok") and sl.get("opened") is False
                               and sl.get("forwardSeen")),
        "nav": bool((out.get("nav") or {}).get("ok")),
        "hiddenOk": show or bool(hw.get("cloaked") and not hw.get("fgOurs") and hw.get("activations", 0) == 0 and out.get("front") == []),
        "closedHubKept": out.get("mainRc") == 0 and out.get("hubAfterClose") is True,
        "memorySaved": saved.get("max") is True and _near(saved.get("rect"), want),
        "memoryRestored": bool(rs.get("exit") == 0 and rs.get("zoomed") is True and _near(rs.get("normal"), want)
                               and _near(rs.get("rectAfterUnmaximize"), want)),
        "settingsKept": rs.get("kept") == _KEPT,
        "settingsMoved": mv.get("kept") == _KEPT and mv.get("carried", {}).get("moved") is True
                         and ma.get("kept") == _KEPT and ma.get("carried", {}).get("why") == "done before",
        # nothing of the sign-in outlives the window; the next one signs in by itself as the same device
        "signInNotKept": rs.get("authBeforeSignIn") == "out" and rs.get("signed") is True,
        "sameDeviceAgain": [d[0] for d in rs.get("devices") or []] == ["Desktop app"] and rs.get("devices") == ro.get("devices"),
        "signInCovered": rs.get("cover") == [True, True, False, "#window"] and fo.get("formBack") == [False, False, True, ""],
        "noSecretsOpen": (out.get("secrets") or {}).get("ok") is True,
        "noSecretsLeft": (out.get("secretsAfter") or {}).get("ok") is True,
        "oldHubNoCode": bool(oh.get("exit") == 0 and oh.get("oldPage") and oh.get("oldStays") and oh.get("oldCodes") == 0
                             and "old version" in oh.get("oldText", "") and "npm stop" in oh.get("oldText", "")),
        "oldHubComesBack": bool(oh.get("newOpens") and oh.get("newState") == "in"),
        "offScreenIgnored": bool(ro.get("exit") == 0 and ro.get("ignored") == "off every monitor" and ro.get("onScreen")
                                 and not ro.get("applied")),
        "noHubPage": bool(nh.get("exit") == 0 and nh.get("mode2") == "error" and (nh.get("hub") or {}).get("started") is False
                          and "npm start" in (nh.get("text") or "") and "D:\\claude\\claude app" in (nh.get("text") or "")
                          and nh.get("hasControls")),
        "fakeHubRefused": bool((nh.get("hub") or {}).get("notHub") == "port owned by another process"
                               and f"Something else is using port {NOHUB_PORT}" in (nh.get("text") or "")
                               and nh.get("codes") == 0 and nh.get("protocol") == "app:" and nh.get("signed") is None
                               and out.get("fakeHubRequests") == []),
        "verifyHub": bool((out.get("verifyHub") or {}).get("ok")),
        "bridgeRefuses": bool((out.get("bridgeProbe") or {}).get("ok")),
        "signInRechecks": bool((out.get("signInRecheck") or {}).get("ok")),
        "noProxy": bool((out.get("noProxy") or {}).get("ok")),
        "pathsNodeGate": bool((out.get("static") or {}).get("ok")),
        "failClosedApi": _closed(out.get("noGateApi"), "api"),
        "failClosedOther": _closed(out.get("noGateOther"), "other"),
        "failClosedGuard": _closed(out.get("noGateGuard"), "guard", tried=False),
        "failClosedGuardYes": _closed(out.get("noGateGuardYes"), "guard"),
        # without a guard that says no, the window's own test question goes through, without a cookie, and nothing after it
        "failClosedNoHubRequest": out.get("fakeHubRequestsClosed") == [] and len(ng) == 2
                                  and all(x.startswith("GET /__guard-probe ") and "cookie=no" in x for x in ng),
        "hubLostOwnPage": bool(lo.get("onDevices") and lo.get("stopped") and lo.get("ownPage") and lo.get("hubLeftAlone")
                               and "npm start" in lo.get("ownText", "")),
        "hubLostComesBack": bool(lo.get("backOnTab") and lo.get("stateAfter") == "in"),
        "pageCrashComesBack": bool(lo.get("renderers") and lo.get("tabSwapped") and lo.get("crashBack")),
        "hungCallComesBack": bool(lo.get("hungKilled") and lo.get("hungBack") and lo.get("watcherAlive")),
        "foreignPortRefused": bool(fo.get("onDevices") and fo.get("stopped") and "jsError" in (fo.get("pageFetch") or {}) and fo.get("ownPage") and fo.get("openRefused")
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


def main(a: list) -> int:
    if "--selftest-child" in a:
        return _selftest_child(Path(a[a.index("--selftest-child") + 1]))
    return selftest_motion("--require-page" in a) if "motion" in a else selftest("--show" in a)
