"""Hub helpers for the Control Hub desktop app (hub_app.py): start the hub if needed, prove the listener is our hub,
sign the window in, stop only what we started.

Standard library only. No side effects at import. Port 4317, or HUB_PORT; data folder `data`, or HUB_DATA_DIR (both as
the hub's own src/config.js reads them). No function raises into the caller. Nothing here prints, logs or stores the
sign-in code (LOG gets the type of an error, never its text), nor the sign-in itself: the window's cookie lives in memory only (login field `window`). Only `hub.pid` (a process id and port, no secret) is read from the data folder.
"""
from __future__ import annotations

import ctypes
import json
import os
import re
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

HUB_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEVICE_NAME = "Desktop app"
_NO_WINDOW, _NEW_GROUP, _BREAKAWAY = 0x08000000, 0x00000200, 0x01000000
_OURS: dict = {"proc": None}  # the hub process this module started in this run, if any
_START = threading.Lock()  # prestart and ensure_hub never start two
# how often a sign-in code was fetched / the hub was verified / a page left a script call unanswered (self-test)
_STATS: dict = {"codes": 0, "verify": 0, "timeouts": 0}
LAST: dict = {"why": ""}
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # never through a proxy


def _port() -> int:
    v = os.environ.get("HUB_PORT", "")
    return int(v) if re.fullmatch(r"\d{1,5}", v) and 0 < int(v) < 65536 else 4317


HUB_PORT = _port()
HUB_ORIGIN = f"http://127.0.0.1:{HUB_PORT}"
HUB_URL = HUB_ORIGIN + "/"
START_PAGE = "/usage.html"
HUB_LOG = ("desktop", "hub.log")  # in the data folder: what a hub started from here says on its error output
HUB_LOG_CAP = 256 * 1024
LOG = None  # hub_app sets this to its app.log writer


def _tell(message: str) -> None:
    """One line for app.log. Never given a code, a cookie or a script."""
    if LOG:
        LOG(message)


def is_hub_url(url) -> bool:
    """True only for http://127.0.0.1:<hub port>/... with no user info: the navigation lock's test."""
    try:
        u = urllib.parse.urlsplit(str(url))
        return (u.scheme == "http" and u.hostname == "127.0.0.1" and u.port == HUB_PORT
                and u.username is None and u.password is None)
    except Exception:
        return False


def _node():
    """node.exe as an absolute path, found once: PATH entries that are absolute and not the current folder, then
    Program Files. None when there is none (never a bare "node", which Windows would look up in the current folder)."""
    if "node" in _OURS:
        return _OURS["node"]
    found = None
    try:
        cwd = os.path.normcase(os.path.abspath(os.getcwd()))
    except OSError:
        cwd = None
    dirs = [d.strip().strip('"') for d in os.environ.get("PATH", "").split(os.pathsep)]
    dirs += [os.path.join(os.environ.get(b, ""), "nodejs") for b in ("ProgramFiles", "ProgramFiles(x86)") if os.environ.get(b)]
    for d in dirs:
        if not d or not os.path.isabs(d) or os.path.normcase(os.path.abspath(d)) == cwd:
            continue
        c = os.path.join(d, "node.exe")
        if os.path.isfile(c):
            found = os.path.abspath(c)
            break
    _OURS["node"] = found
    return found


def _listening() -> bool:
    pids = _listener_pids(HUB_PORT)  # 3 ms; a connect to a closed port waits out its whole 0.5 s on Windows
    if pids is not None:
        return bool(pids)
    try:
        with socket.create_connection(("127.0.0.1", HUB_PORT), 0.5):
            return True
    except OSError:
        return False


def _answers() -> bool:
    try:
        with _OPENER.open(HUB_ORIGIN + "/api/auth/state", timeout=2) as r:
            return r.status == 200
    except urllib.error.HTTPError:
        return True  # it answered
    except Exception:
        return False


# ---- is the listener our hub? ----------------------------------------------------------------------------------------
def _data_dir(env: dict | None) -> str:
    e = env if env is not None else os.environ
    return os.path.abspath(os.path.join(HUB_ROOT, e.get("HUB_DATA_DIR") or "data"))  # as path.resolve in config.js


def _pid_file_pid(env: dict | None):
    try:
        with open(os.path.join(_data_dir(env), "hub.pid"), encoding="utf-8") as f:
            info = json.loads(f.read(4096))
        pid = info.get("pid") if isinstance(info, dict) else None
        return pid if isinstance(pid, int) and not isinstance(pid, bool) and 0 < pid < 2 ** 32 else None
    except Exception:
        return None


def _port_pids(port: int):
    """(listeners, others): the owning process ids of every TCP listener on `port` and of every connection being made or
    open whose own end is `port` (the server's side; one that is being closed can answer nothing), IPv4 and IPv6, from GetExtendedTcpTable; None on failure."""
    try:
        from ctypes import wintypes as W
        ip = ctypes.WinDLL("iphlpapi")
        ip.GetExtendedTcpTable.argtypes = [ctypes.c_void_p, ctypes.POINTER(W.DWORD), W.BOOL, W.ULONG, ctypes.c_int, W.ULONG]
        ip.GetExtendedTcpTable.restype = W.DWORD
        key = socket.htons(port)  # as the table's dwLocalPort: network order in the low 16 bits
        listeners, others = [], []
        # words per row, and where the local port, the state and the owning pid are:
        # AF_INET MIB_TCPROW_OWNER_PID, AF_INET6 MIB_TCP6ROW_OWNER_PID
        for af, n_row, i_port, i_state, i_pid in ((2, 6, 2, 0, 5), (23, 14, 5, 12, 13)):
            size = W.DWORD(0)
            buf = None
            for _ in range(5):
                buf = ctypes.create_string_buffer(max(size.value, 4))
                rc = ip.GetExtendedTcpTable(buf, ctypes.byref(size), False, af, 5, 0)  # TCP_TABLE_OWNER_PID_ALL
                if rc == 0:
                    break
                if rc != 122:  # ERROR_INSUFFICIENT_BUFFER
                    return None
                size.value += 1024  # the table may grow before the next call
            else:
                return None
            t = memoryview(buf.raw)
            t = t[:len(t) // 4 * 4].cast("I")
            for k in range(t[0]):
                r = 1 + k * n_row
                if t[r + i_port] & 0xFFFF != key:
                    continue
                if t[r + i_state] == 2:  # MIB_TCP_STATE_LISTEN
                    listeners.append(int(t[r + i_pid]))
                elif t[r + i_state] in (3, 4, 5):  # SYN_SENT, SYN_RCVD, ESTAB
                    others.append(int(t[r + i_pid]))
        return listeners, others
    except Exception:
        return None


def _listener_pids(port: int):
    got = _port_pids(port)
    return None if got is None else got[0]


def _process_image(pid: int):
    """Full image path of a running process, or None (gone, or not queryable)."""
    try:
        from ctypes import wintypes as W
        k = ctypes.WinDLL("kernel32", use_last_error=True)
        k.OpenProcess.argtypes, k.OpenProcess.restype = [W.DWORD, W.BOOL, W.DWORD], W.HANDLE
        k.QueryFullProcessImageNameW.argtypes = [W.HANDLE, W.DWORD, W.LPWSTR, ctypes.POINTER(W.DWORD)]
        k.GetExitCodeProcess.argtypes = [W.HANDLE, ctypes.POINTER(W.DWORD)]
        k.CloseHandle.argtypes = [W.HANDLE]
        h = k.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return None
        try:
            code = W.DWORD(0)
            if not k.GetExitCodeProcess(h, ctypes.byref(code)) or code.value != 259:  # STILL_ACTIVE
                return None
            buf, n = ctypes.create_unicode_buffer(1024), W.DWORD(1024)
            return buf.value if k.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(n)) else None
        finally:
            k.CloseHandle(h)
    except Exception:
        return None


def verify_hub(env: dict | None = None, port: int | None = None) -> dict:
    """Is whatever listens on the hub's port our hub? The pid in <data>/hub.pid must be alive, be node.exe and own
    every listening socket on the port, and no other process may hold a connection on it: the browser keeps connections
    open for later, so a page asked for now could still go to a program that has left the port. {"ok": bool, "why": short code, "reason": plain sentence}."""
    port = HUB_PORT if port is None else port
    _STATS["verify"] += 1
    other = f"Something else is using port {port}, so the window will not open it or sign in to it."

    def no(why):
        return {"ok": False, "why": why, "reason": other}
    got = _port_pids(port)
    if got is None:
        return no("listener table unreadable")
    pids, held = got
    pid = _pid_file_pid(env)
    if any(p != pid for p in held) and all(p == pid for p in pids):
        return no("connection held by another process")
    if not pids:
        return {"ok": False, "why": "nothing listening", "reason": f"Nothing is listening on port {port}."}
    if pid is None:
        return no("no hub.pid")
    image = _process_image(pid)
    if not image:
        return no("hub.pid process not running")
    if os.path.basename(image).lower() != "node.exe":
        return no("hub.pid process is not node")
    if any(p != pid for p in pids):
        return no("port owned by another process")
    return {"ok": True, "why": "ours", "reason": "", "pid": pid}


def _verify_settled(env: dict | None, secs: float = 3.0) -> dict:
    """verify_hub, retried briefly: the hub writes hub.pid just after it starts listening."""
    end = time.time() + secs
    while True:
        v = verify_hub(env)
        if v["ok"] or time.time() >= end or v["why"] in ("hub.pid process is not node", "port owned by another process"):
            return v
        time.sleep(0.2)


def _hub_log(env: dict | None):
    """hub.log open for adding, cut to its newer half first when it is over the cap. None when it cannot be written."""
    path = os.path.join(_data_dir(env), *HUB_LOG)
    try:
        if os.path.isfile(path) and os.path.getsize(path) > HUB_LOG_CAP:
            with open(path, "rb") as f:
                f.seek(-HUB_LOG_CAP // 2, os.SEEK_END)
                newer = f.read().split(b"\n", 1)[-1]
            with open(path, "wb") as f:
                f.write(newer)
        f = open(path, "ab")
        f.write(f"--- {time.strftime('%Y-%m-%d %I:%M:%S %p')} hub start\n".encode())
        f.flush()
        return f
    except OSError as exc:
        _tell(f"hub.log not written, the hub's warnings of this run are lost: {type(exc).__name__}")
        return None


def _spawn(env: dict | None):
    """`node src/cli.js start`, hidden and detached. None when node is not installed."""
    node = _node()
    if not node:
        return None
    log = _hub_log(env)
    kw = dict(cwd=HUB_ROOT, env=env or os.environ.copy(), stdin=subprocess.DEVNULL,
              stdout=subprocess.DEVNULL, stderr=log or subprocess.DEVNULL, close_fds=True)
    args = [node, "src/cli.js", "start"]
    try:
        try:
            return subprocess.Popen(args, creationflags=_NO_WINDOW | _NEW_GROUP | _BREAKAWAY, **kw)
        except OSError:  # this process's job does not allow breakaway
            return subprocess.Popen(args, creationflags=_NO_WINDOW | _NEW_GROUP, **kw)
    finally:
        if log:
            log.close()  # the hub has its own handle


def prestart(env: dict | None = None) -> bool:
    """Start the hub while the window is still being built, only if nothing listens on the port. It talks to nobody and
    trusts nothing: ensure_hub later takes this process over and proves the port is ours as always. Never raises."""
    try:
        with _START:
            if _OURS.get("pre") is None and not _OURS.get("asked") and not _listening():
                _OURS["pre"] = _spawn(env)
            return _OURS.get("pre") is not None
    except Exception:
        return False


def ensure_hub(timeout: float = 20.0, env: dict | None = None) -> dict:
    """Make sure our hub answers. Starts `node src/cli.js start` hidden and detached only if nothing listens. Whatever
    listens must pass verify_hub before anything talks HTTP to it.
    Returns {"ok", "started": True if this call started it, "pid": its pid or None, "error"?, "notHub"?, "reason"?}."""
    try:
        with _START:
            p, _OURS["pre"] = _OURS.get("pre"), None
            _OURS["asked"] = True  # a prestart that comes later than this starts nothing
        if p is None and _listening():
            v = _verify_settled(env)
            if not v["ok"]:
                return {"ok": False, "started": False, "pid": None, "notHub": v["why"], "reason": v["reason"]}
            return {"ok": _wait(min(timeout, 5.0), None), "started": False, "pid": None}
        p = p or _spawn(env)
        if p is None:
            return {"ok": False, "started": False, "pid": None, "error": "NodeNotFound"}
        end = time.time() + timeout
        while time.time() < end and not _listening() and p.poll() is None:
            time.sleep(0.1)
        if p.poll() is None:  # still running, so it is the hub that holds the port
            _OURS["proc"] = p
        v = _verify_settled(env, 5.0)
        if not v["ok"]:
            return {"ok": False, "started": p.poll() is None, "pid": p.pid if p.poll() is None else None,
                    "notHub": v["why"], "reason": v["reason"]}
        ok = _wait(max(1.0, end - time.time()), p)
        if p.poll() is None:
            return {"ok": ok, "started": True, "pid": p.pid}
        return {"ok": ok, "started": False, "pid": None}  # it exited: another (verified) hub won the port
    except Exception as exc:
        return {"ok": False, "started": False, "pid": None, "error": type(exc).__name__}


def _wait(timeout: float, proc) -> bool:
    end = time.time() + timeout
    while time.time() < end:
        if _answers():
            return True
        if proc is not None and proc.poll() is not None:
            return _answers()
        time.sleep(0.2)
    return False


def stop_hub(timeout: float = 10.0, env: dict | None = None) -> dict:
    """Stop the hub only if this module started it in this run (ensure_hub, or prestart when the window never got as far
    as ensure_hub) and that process is still alive. First the hub's own `cli.js stop` (it shuts down cleanly), and only
    while our process is proven to hold the port; then, if it still runs, ends that process by its handle.
    Never touches a hub someone else started. Returns {"stopped": bool, "how": ..., "pid": ...}."""
    p = None
    try:
        with _START:
            _OURS["asked"] = True  # a prestart that comes later than this starts nothing
            pre, _OURS["pre"] = _OURS.get("pre"), None
            p = _OURS["proc"] = _OURS.get("proc") or pre
        if p is None:
            return {"stopped": False, "how": "not started by us", "pid": None}
        end = time.time() + timeout
        while p is pre and p.poll() is None and time.time() < end and verify_hub(env).get("pid") != p.pid:
            time.sleep(0.1)  # still starting (hub.pid comes just after the port), or another hub has the port: it then ends by itself
        if p.poll() is not None:
            _OURS["proc"] = None
            return {"stopped": False, "how": "already ended", "pid": p.pid}
        node, how = _node(), "cli stop"
        # ensure_hub has proved that its process holds the port, so the stop request reaches our hub and no other
        ask = node and (p is not pre or verify_hub(env).get("pid") == p.pid)
        try:
            if ask:
                subprocess.run([node, "src/cli.js", "stop"], cwd=HUB_ROOT, env=env or os.environ.copy(),
                               capture_output=True, timeout=timeout, creationflags=_NO_WINDOW)
        except Exception as exc:
            _tell(f"the stop request to the hub failed: {type(exc).__name__}")
        try:
            p.wait(timeout if ask else 0)
        except subprocess.TimeoutExpired:
            p.terminate()
            p.wait(5)
            how = "terminated"
        _OURS["proc"] = None
        return {"stopped": True, "how": how, "pid": p.pid}
    except Exception as exc:
        return {"stopped": False, "how": "error " + type(exc).__name__, "pid": getattr(p, "pid", None)}


class Job:
    'For the self-tests:'

    def __init__(self):
        from ctypes import wintypes as W
        k = self.k = ctypes.WinDLL("kernel32", use_last_error=True)
        vp = ctypes.c_void_p
        for name, args, res in (("CreateJobObjectW", [vp, W.LPCWSTR], W.HANDLE), ("GetCurrentProcess", [], W.HANDLE),
                                ("SetInformationJobObject", [W.HANDLE, ctypes.c_int, vp, W.DWORD], W.BOOL),
                                ("QueryInformationJobObject", [W.HANDLE, ctypes.c_int, vp, W.DWORD, vp], W.BOOL),
                                ("AssignProcessToJobObject", [W.HANDLE, W.HANDLE], W.BOOL),
                                ("IsProcessInJob", [W.HANDLE, W.HANDLE, vp], W.BOOL),
                                ("OpenProcess", [W.DWORD, W.BOOL, W.DWORD], W.HANDLE),
                                ("TerminateProcess", [W.HANDLE, W.UINT], W.BOOL),
                                ("WaitForSingleObject", [W.HANDLE, W.DWORD], W.DWORD), ("CloseHandle", [W.HANDLE], W.BOOL)):
            f = getattr(k, name)
            f.argtypes, f.restype = args, res

        class Limits(ctypes.Structure):  # JOBOBJECT_EXTENDED_LIMIT_INFORMATION
            _fields_ = [("times", ctypes.c_int64 * 2), ("flags", W.DWORD), ("sizes", ctypes.c_size_t * 2), ("active", W.DWORD),
                        ("affinity", ctypes.c_size_t), ("classes", W.DWORD * 2), ("io", ctypes.c_uint64 * 6),
                        ("memory", ctypes.c_size_t * 4)]
        lim = Limits()
        lim.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        self.h = k.CreateJobObjectW(None, None)
        self.ok = bool(self.h and k.SetInformationJobObject(self.h, 9, ctypes.byref(lim), ctypes.sizeof(lim))
                       and k.AssignProcessToJobObject(self.h, k.GetCurrentProcess()))

    def pids(self) -> list:
        from ctypes import wintypes as W

        class List(ctypes.Structure):  # JOBOBJECT_BASIC_PROCESS_ID_LIST
            _fields_ = [("assigned", W.DWORD), ("n", W.DWORD), ("ids", ctypes.c_size_t * 1024)]
        got = List()
        if not (self.ok and self.k.QueryInformationJobObject(self.h, 3, ctypes.byref(got), ctypes.sizeof(got), None)):
            return []
        return [int(p) for p in got.ids[:got.n]]

    def stop_nodes(self, keep=()) -> list:
        """End every node process of this job but those in keep; their process ids. The job is asked again about the
        opened process, so an id Windows has given to another program meanwhile is never hit."""
        from ctypes import wintypes as W
        out = []
        for pid in self.pids():
            if pid in keep or os.path.basename(_process_image(pid) or "").lower() != "node.exe":
                continue
            h = self.k.OpenProcess(0x1000 | 0x0001 | 0x00100000, False, pid)  # QUERY_LIMITED | TERMINATE | SYNCHRONIZE
            if not h:
                continue
            try:
                inside = W.BOOL(0)
                if (self.k.IsProcessInJob(h, self.h, ctypes.byref(inside)) and inside.value
                        and self.k.TerminateProcess(h, 1)):
                    self.k.WaitForSingleObject(h, 5000)
                    out.append(pid)
            finally:
                self.k.CloseHandle(h)
        return out


def _code(env: dict | None) -> str | None:
    """A 7-digit code nobody has used yet, from the hub's own CLI: when this step's was already used (the window was opened
    twice within 30 seconds) it waits for the next one, so the hub never counts a wrong try. Kept only in a local variable."""
    try:
        node = _node()
        if not node:
            return None
        _STATS["codes"] += 1
        r = subprocess.run([node, "src/cli.js", "code", "--once", "--unused"], cwd=HUB_ROOT, env=env or os.environ.copy(),
                           capture_output=True, text=True, timeout=95, creationflags=_NO_WINDOW)
        c = (r.stdout or "").strip()
        return c if re.fullmatch(r"\d{7}", c) else None
    except Exception:
        return None


# Each script sets window[KEY] when done; Python polls it. No eval inside, so the hub's CSP allows them.
_STATE_JS = """(async()=>{const r={};try{const a=await fetch('/api/auth/state',{credentials:'same-origin',cache:'no-store',
headers:{Accept:'application/json'}}),s=await a.json();r.knows=a.headers.get('X-Hub-Window')==='1';r.state=s.authenticated?'in':s.pending?'pending':s.lockedForSec>0?'locked':'out';
r.expired=!!s.expired;r.csrf=s.csrfToken||''}catch(e){r.state='error'}window.KEY=r})();0"""
_LOGIN_JS = """(async()=>{const r={};try{const h={Accept:'application/json','Content-Type':'application/json'};if(CSRF)h['X-CSRF-Token']=CSRF;
const res=await fetch('/api/auth/login',{method:'POST',credentials:'same-origin',cache:'no-store',headers:h,
body:JSON.stringify({code:CODE,deviceName:NAME,remember:true,window:true})});r.status=res.status}catch(e){r.status=0}window.KEY=r})();0"""


def _run(window, js: str, wait: float = 10.0):
    """The value of `js` in the page (window.run_js: no eval, so it works under the hub's CSP). Never waits longer than
    `wait` s, also when the page process dies while the call is pending."""
    fn, box = window.run_js, {}

    def go():
        try:
            box["v"] = fn(js)
        except Exception as exc:
            box["e"] = exc
    t = threading.Thread(target=go, name="hub-run-js", daemon=True)
    t.start()
    t.join(wait)
    if t.is_alive():
        _STATS["timeouts"] += 1
        raise TimeoutError("the page did not answer")
    if "e" in box:
        raise box["e"]
    return box.get("v")


def _begin(window, js: str, wait: float) -> str:
    key = "__hubSide" + str(time.time_ns())
    _run(window, f"window.{key}=0;" + js.replace("KEY", key), wait)
    return key


def _result(window, key: str, wait: float):
    """What the script begun under `key` found. None: it is still at work. {"gone": True}: another page is shown by now, and its
    requests ended with it."""
    end = time.time() + wait
    while time.time() < end:
        time.sleep(0.1)
        got = _run(window, f"(()=>{{const v=window.{key};if(v===undefined)return {{gone:true}};if(v)delete window.{key};return v||null}})()", wait)
        if got:
            return got
    return None


def _page(window, js: str, wait: float = 10.0):
    return _result(window, _begin(window, js, wait), wait)


def sign_in(window, retries: int = 2, env: dict | None = None, device_name: str = DEVICE_NAME,
            only_expired: bool = False, page: str = START_PAGE) -> bool:
    'Sign a window that shows a hub page in as device `device_name` (remember on), then show the tab `page`.'
    LAST["why"] = ""
    ok = _sign_in(window, retries, env, device_name, only_expired, page)
    if not ok:
        try:
            _run(window, "if(location.pathname==='/login.html'&&location.hash==='#window')location.hash='';0")
        except Exception as exc:
            _tell(f"the sign-in page was not told to show its form: {type(exc).__name__}")
    return ok


def _sign_in(window, retries: int, env: dict | None, device_name: str, only_expired: bool, page: str) -> bool:
    try:
        for attempt in range(retries + 1):
            if not verify_hub(env)["ok"]:
                return False
            st = _page(window, _STATE_JS, 30) or {}
            if st.get("state") == "in":
                _to_page(window, page)
                return True
            if st.get("state") != "out":  # pending, locked or unreachable: leave the page as it is
                return False
            if only_expired and not st.get("expired"):
                return False
            if st.get("knows") is not True:
                LAST["why"] = "old hub"
                return False
            if not verify_hub(env)["ok"]:
                return False
            code = _code(env)
            if not code:
                return False
            js = (_LOGIN_JS.replace("CSRF", json.dumps(st.get("csrf") or "")).replace("NAME", json.dumps(str(device_name)))
                  .replace("CODE", json.dumps(code)))
            code = None
            if not verify_hub(env)["ok"]:
                return False
            key = _begin(window, js, 30)
            js = None
            # one try at a time: while the hub still has this one, no second code goes out (the later answer of the two would
            # decide which sign-in counts). It gets the time of the tries that are left
            r = _result(window, key, 30) or _result(window, key, 30 * (retries - attempt))
            if r is None:
                LAST["why"] = "no answer"
                _tell("the hub gave no answer to the sign-in: the sign-in page stays")
                return False
            if r.get("status") == 200:
                _to_page(window, page)
                return True
            if attempt == retries:
                return False
            if not r.get("status"):  # the connection broke, or the page changed: the next round asks whether it went through
                continue
            if r.get("status") not in (401, 429):
                return False
            time.sleep(30 - time.time() % 30 + 0.5)  # a refused code: the next step brings a new one
        return False
    except Exception:
        return False


def _to_page(window, page: str) -> None:
    try:
        _run(window, f"if(location.pathname==='/login.html')location.replace({json.dumps(page)});0")
    except Exception as exc:
        _tell(f"signed in, but the page did not change: {type(exc).__name__}")
