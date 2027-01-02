"""Nobody hears a check: `python kit/check/shell_check.py sound` runs this (through the line, it opens hidden windows).

A page plays a tone 100 dB below full, which nobody can hear, and Windows is asked how loud the window program is. Without
--mute-audio it is not quite nothing, so the check can see a sound; with it, it is 0. (Windows lists an open sound output both times.)"""
import ctypes
import os
import subprocess
import time
from unittest import mock

import comtypes
import comtypes.client
from comtypes import COMMETHOD, GUID, HRESULT, IUnknown

TONE = ("(()=>{const c=window.__tone=new AudioContext(),g=c.createGain(),o=c.createOscillator();g.gain.value=1e-5;"
        "o.connect(g).connect(c.destination);o.start();return c.resume().then(()=>c.state)})()")
P, D = ctypes.POINTER, ctypes.c_uint32


class Session(IUnknown):  # IAudioSessionControl2
    _iid_ = GUID("{bfb7ff88-7239-4fc9-8fa2-07c950be9c6d}")
    _methods_ = [COMMETHOD([], HRESULT, "GetState", (["out"], P(D), "state")),
                 *(COMMETHOD([], HRESULT, n) for n in ("a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "b1", "b2")),
                 COMMETHOD([], HRESULT, "GetProcessId", (["out"], P(D), "pid"))]


class Meter(IUnknown):  # IAudioMeterInformation
    _iid_ = GUID("{C02216F6-8C67-4B5B-9D00-D008E73E0064}")
    _methods_ = [COMMETHOD([], HRESULT, "GetPeakValue", (["out"], P(ctypes.c_float), "peak"))]


class Sessions(IUnknown):
    _iid_ = GUID("{E2F5BB11-0570-40CA-ACDD-3AA01277DEE8}")
    _methods_ = [COMMETHOD([], HRESULT, "GetCount", (["out"], P(ctypes.c_int), "n")),
                 COMMETHOD([], HRESULT, "GetSession", (["in"], ctypes.c_int, "i"), (["out"], P(P(IUnknown)), "s"))]


class Manager(IUnknown):  # IAudioSessionManager2
    _iid_ = GUID("{77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F}")
    _methods_ = [COMMETHOD([], HRESULT, "a1"), COMMETHOD([], HRESULT, "a2"),
                 COMMETHOD([], HRESULT, "GetSessionEnumerator", (["out"], P(P(Sessions)), "e"))]


class Device(IUnknown):
    _iid_ = GUID("{D666063F-1587-4E43-81F1-B948E807363F}")
    _methods_ = [COMMETHOD([], HRESULT, "Activate", (["in"], P(GUID), "iid"), (["in"], D, "ctx"), (["in"], ctypes.c_void_p, "p"),
                           (["out"], P(P(Manager)), "m"))]


class Devices(IUnknown):
    _iid_ = GUID("{A95664D2-9614-4F35-A746-DE8DB63617E6}")
    _methods_ = [COMMETHOD([], HRESULT, "EnumAudioEndpoints", (["in"], D, "flow"), (["in"], D, "mask"), (["out"], P(P(IUnknown)), "d")),
                 COMMETHOD([], HRESULT, "GetDefaultAudioEndpoint", (["in"], D, "flow"), (["in"], D, "role"), (["out"], P(P(Device)), "d"))]


def level(pids: set) -> float:
    """How loud the processes among pids are just now: the highest sample Windows gets from them, 0 to 1."""
    dev = comtypes.client.CreateObject(GUID("{BCDE0395-E52F-467C-8E3D-C4579291692E}"), interface=Devices).GetDefaultAudioEndpoint(0, 0)
    e = dev.Activate(ctypes.byref(Manager._iid_), 23, None).GetSessionEnumerator()
    all_ = [e.GetSession(i).QueryInterface(Session) for i in range(e.GetCount())]
    return max([s.QueryInterface(Meter).GetPeakValue() for s in all_ if s.GetProcessId() in pids], default=0.0)


def family(pid: int) -> set:
    out = subprocess.run(["powershell", "-NoProfile", "-Command", "Get-CimInstance Win32_Process | % { \"$($_.ProcessId) $($_.ParentProcessId)\" }"],
                         capture_output=True, text=True, creationflags=0x08000000, check=True).stdout
    pairs, mine = [tuple(map(int, x.split())) for x in out.splitlines() if x.strip()], {pid}
    while more := {c for c, p in pairs if p in mine} - mine:
        mine |= more
    return mine


def play(App, d, mute: bool) -> tuple:
    """A hidden window plays the tone. -> (what the page says about its sound, how loud Windows gets it)"""
    real, said, got = subprocess.Popen, [], []
    me = App(d)

    def start(args, **k):
        return real(args if mute else [a for a in args if a != "--mute-audio"], **k)

    def drive():
        comtypes.CoInitialize()
        said.append(me.shell.js(TONE))
        mine, end = family(me.shell.proc.pid), time.monotonic() + 4
        while time.monotonic() < end:
            got.append(level(mine))
            time.sleep(0.2)
        said.append(me.shell.js("__tone.currentTime>0"))
        me.shell.post("close")
    with mock.patch.object(subprocess, "Popen", start):
        me.show(drive)
    return said, got


def flags(shellwin, profile, hidden: bool, silent) -> list:
    """What the window program would be started with. It is not started."""
    args = []

    def stop(a, **_k):
        args.extend(a)
        raise InterruptedError
    with mock.patch.dict(os.environ), mock.patch.object(subprocess, "Popen", stop), mock.patch.object(shellwin, "runtime", lambda test=False: profile / "none.exe"):
        os.environ.pop("TESTS_SILENT", None)
        if silent is not None:
            os.environ["TESTS_SILENT"] = silent
        try:
            shellwin.Shell(log=print).open({"hidden": hidden}, profile, "trial")
        except InterruptedError:
            return args
    raise AssertionError("the window program was not about to be started")


def run(App, shellwin, folder, clean, check) -> None:
    d = folder()
    for hidden, silent, want in ((False, None, False), (False, "0", False), (False, "1", True), (True, None, True), (True, "1", True)):
        check(f"{'a hidden' if hidden else 'a shown'} window, TESTS_SILENT={silent}: {'silent' if want else 'with its sound'}",
              ("--mute-audio" in flags(shellwin, d, hidden, silent)) == want)
    clean(d)
    for mute in (False, True):
        d = folder()
        said, got = play(App, d, mute)
        check("without the switch Windows gets the tone (so this check can tell)" if not mute else "with it Windows gets nothing but silence, and the page still runs",
              said == ["running", True] and len(got) > 5 and (max(got) > 0) != mute, (said, len(got), max(got, default=None)))
        clean(d)
