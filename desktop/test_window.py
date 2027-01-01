"The desktop window's parts without a window:"
import ast
import json
import re
import shutil
import sys
import tempfile
import threading
import types
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import carry  # noqa: E402
import hub_app  # noqa: E402
import hub_side  # noqa: E402
from kit import suitewin  # noqa: E402


def kit_folder():
    """The master copy, also from a build folder inside the project."""
    return next((p / "kit" / "shell" for p in HERE.parents if (p / "kit" / "shell" / "suitewin.py").is_file()), None)


class Files(unittest.TestCase):
    def test_kit_copies_are_the_kits(self):
        kit = kit_folder()
        self.assertIsNotNone(kit, "the kit's folder is gone")
        for name in ("shellwin.py", "suitewin.py"):
            self.assertEqual((HERE / "kit" / name).read_bytes(), (kit / name).read_bytes(),
                             f"desktop/kit/{name} differs from {kit}: copy it again, never change it here")

    def test_the_morph_is_the_kits_with_relays_page_files(self):
        """Every line but the ones that name the page's files."""
        kit = kit_folder().parent / "winmotion.py"
        theirs, ours = kit.read_text(encoding="utf-8").splitlines(), (HERE / "winmotion.py").read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(theirs), len(ours), f"desktop/winmotion.py differs from {kit}")
        for a, b in zip(theirs, ours):
            if a.startswith("PAGE = "):
                self.assertTrue(b.startswith('PAGE = _HERE.parent / "public"'), b)
                continue
            for old, new in (('page / "suite.js"', 'page / "js" / "util.js"'), ('page / "suite.css"', 'page / "css" / "app.css"'),
                             ("page/suite.js", "public/js/util.js"), ("page/suite.css", "public/css/app.css"),
                             ("suite.js", "util.js"), ("suite.css", "app.css")):
                a = a.replace(old, new)
            self.assertEqual(a, b, f"desktop/winmotion.py differs from {kit}")

    def test_a_new_start_waits_longer_than_a_closed_window_takes(self):
        from kit import shellwin
        self.assertGreater(hub_app.FIRST_LIMIT, shellwin.CALL_LIMIT + shellwin.END_LIMIT + shellwin.KILL_LIMIT)

    def test_a_forced_stop_in_the_log_is_seen(self):
        import selftest
        names = ("secondLaunch", "moved", "movedAgain", "restore", "restoreOffScreen", "miniClosed", "miniReopened",
                 "noGateApi", "noGateOther", "noGateGuard", "noGateGuardYes", "noHub", "foreign", "oldHub")
        moved = "--- 2026-01-01 10:00:00 [MainThread]\nthe page's settings moved along from the old window (3 files)\n"
        out = {k: {"lastLog": moved if k == "moved" else ""} for k in names}
        self.assertTrue(selftest._logs_quiet(out))
        for k in names:
            stopped = "--- 2026-01-01 10:00:00 [MainThread]\nwindow: its program had not ended after 30 s and was stopped\n"
            self.assertFalse(selftest._logs_quiet({**out, k: {"lastLog": stopped}}), k)
        self.assertFalse(selftest._logs_quiet({**out, "restore": {}}))
        entry = "--- 2026-12-30 08:01:43 [Thread-13]\nwindow: shown again after a size switch by the timer, not by its page\n"
        made = {**out, "controls": {"timer": {"logged": entry}}, "restore": {"lastLog": entry}}
        self.assertTrue(selftest._logs_quiet(made))  # the timer step's own entry
        for more in (entry + entry.replace(":43", ":59"), entry.replace(":43", ":59"), entry + stopped):
            self.assertFalse(selftest._logs_quiet({**made, "restore": {"lastLog": more}}), more)
        self.assertFalse(selftest._logs_quiet({**out, "restore": {"lastLog": entry}}))

    def test_the_kit_uses_relays_own_morph(self):
        import winmotion
        self.assertIs(suitewin.winmotion, winmotion)

    def test_nothing_needs_edge_any_more(self):
        """No WebView2, pywebview, WinForms or Edge in what runs. carry.py only names the old profile's folder."""
        for p in [*HERE.glob("*.py"), *(HERE / "kit").glob("*.py"), HERE.parent / "ControlHub.pyw"]:
            if p.name == Path(__file__).name:
                continue
            text = p.read_text(encoding="utf-8")
            mods = {a.name.split(".")[0] for n in ast.walk(ast.parse(text)) if isinstance(n, ast.Import) for a in n.names}
            mods |= {(n.module or "").split(".")[0] for n in ast.walk(ast.parse(text)) if isinstance(n, ast.ImportFrom)}
            self.assertFalse(mods & {"webview", "clr", "System", "clr_loader", "pythonnet"}, p.name)
            if p.parent == HERE:  # the kit's own words say what it replaces
                self.assertIsNone(re.search(r"(?i)msedge|webview2|coreweb", text), p.name)

    def test_no_code_or_token_in_any_program_argument(self):
        """hub_side starts node with fixed words only."""
        text = (HERE / "hub_side.py").read_text(encoding="utf-8")
        calls = re.findall(r"\[node, ([^\]]*)\]", text)
        self.assertEqual(sorted(calls), ['"src/cli.js", "code", "--once", "--unused"', '"src/cli.js", "start"', '"src/cli.js", "stop"'])


class Rig(unittest.TestCase):
    """A Relay object without its window; what it would tell the window program is written down."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="relay-window-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.said, self.logged = [], []
        keep = {k: dict(getattr(hub_app, k)) for k in ("_CFG", "_GATE", "_W", "_HIDDEN", "_MINI")}

        def back():
            for k, v in keep.items():
                getattr(hub_app, k).clear()
                getattr(hub_app, k).update(v)
        self.addCleanup(back)
        hub_app._HIDDEN["on"] = True
        hub_app._CFG.update(dir=self.tmp, log=self.tmp / "app.log")
        for k in hub_app._GATE:
            hub_app._GATE[k] = True
        hub_app._W.update(asked=hub_app.collections.Counter(), nav_blocked=[], blocked=[], new_windows=0, refused=False, failed=False,
                          loaded=threading.Event(), wake=threading.Event(), ours_at=0.0, page=None, closed=False, shell=None, shut=None)
        self.w = hub_app.Relay(hub_side)
        self.w.shell = mock.Mock()
        self.w.shell.post.side_effect = lambda do, **kw: self.said.append([do, kw]) or True

    def hub(self, why):
        p = mock.patch.object(hub_side, "verify_hub", lambda env=None, port=None: {"ok": why == "ours", "why": why, "reason": "", "pid": 1})
        p.start()
        self.addCleanup(p.stop)


class Guard(Rig):
    AT = hub_side.HUB_ORIGIN

    def test_yes_only_for_our_hub(self):
        self.hub("ours")
        for path in ("/", "/usage.html", "/api/auth/state", "/js/util.js"):
            self.assertIs(self.w.may_ask(self.AT + path, path.endswith("html")), True, path)

    def test_no_while_one_gate_is_closed(self):
        self.hub("ours")
        for k in hub_app._GATE:
            hub_app._GATE[k] = False
            for page in (True, False):
                self.assertIs(self.w.may_ask(self.AT + "/", page), False, k)
            hub_app._GATE[k] = True

    def test_no_for_a_stranger_on_the_port(self):
        for why in ("port owned by another process", "no hub.pid", "hub.pid process is not node", "hub.pid process not running",
                    "connection held by another process", "listener table unreadable"):
            with self.subTest(why):
                self.hub(why)
                hub_app._W["ours_at"] = 0.0
                for path, page in (("/usage.html", True), ("/api/auth/login", False), ("/js/util.js", False)):
                    self.assertIs(self.w.may_ask(self.AT + path, page), False, path)
                self.assertTrue(hub_app._W["refused"] and hub_app._W["wake"].is_set())

    def test_no_other_address(self):
        self.hub("ours")
        for url in ("https://example.com/", "http://127.0.0.1:1/", f"http://localhost:{hub_side.HUB_PORT}/", f"http://a@127.0.0.1:{hub_side.HUB_PORT}/",
                    f"https://127.0.0.1:{hub_side.HUB_PORT}/", f"ws://127.0.0.1:{hub_side.HUB_PORT}/", "file:///C:/x", ""):
            self.assertIs(self.w.may_ask(url, True), False, url)

    def test_the_probe_is_never_let_through(self):
        self.hub("ours")
        self.assertIs(self.w.may_ask(self.AT + hub_app.PROBE, False), False)
        self.assertIs(self.w.may_ask(self.AT + hub_app.PROBE + "?x=1", False), False)
        self.assertEqual(hub_app._W["asked"]["probe"], 2)

    def test_an_api_request_is_never_answered_from_memory(self):
        self.hub("ours")
        self.assertTrue(self.w.may_ask(self.AT + "/js/util.js", False))
        self.hub("port owned by another process")
        self.assertFalse(self.w.may_ask(self.AT + "/api/board", False))


class Links(Rig):
    def link(self, url, gesture=True):
        self.said.clear()
        n = hub_app._W["new_windows"]
        with mock.patch.object(suitewin.os, "startfile", create=True) as opened:
            self.w.window_event({"ev": "link", "url": url, "gesture": gesture})
        self.assertFalse(opened.called)  # a hidden window opens nothing
        return hub_app._W["new_windows"] - n, list(self.said)

    def test_the_hubs_own_address_stays_in_the_window(self):
        url = hub_side.HUB_ORIGIN + "/devices.html"
        self.assertEqual(self.link(url), (0, [["load", {"url": url}]]))
        hub_app._GATE["guard"] = False
        self.assertEqual(self.link(url), (1, []))

    def test_a_clicked_link_goes_to_the_browser_and_nothing_else(self):
        self.assertEqual(self.link("https://example.com/a"), (0, []))
        for url, click in (("https://example.com/a", False), ("https://user@example.com/", True), ("https://example.com/\u202e", True), ("https:///x", True)):
            self.assertEqual(self.link(url, click), (1, []), url)

    def test_the_browser_is_opened_for_a_real_window(self):
        self.w.hidden, done, got = False, threading.Event(), []
        with mock.patch.object(suitewin.os, "startfile", lambda u: (got.append(u), done.set()), create=True):
            self.w.window_event({"ev": "link", "url": "https://example.com/a", "gesture": True})
            self.assertTrue(done.wait(5))
        self.assertEqual(got, ["https://example.com/a"])


class Page(Rig):
    def test_a_failed_page_of_a_shut_window_becomes_ours_again(self):
        hub_app._W["shut"] = "<p>shut"
        with mock.patch.object(hub_app, "_show_local") as show:
            self.w.window_event({"ev": "load-failed", "code": -20})
            for _ in range(100):
                if show.called:
                    break
                threading.Event().wait(0.02)
        self.assertEqual(show.call_args[0][1], "<p>shut")

    def test_theme_and_tab_are_taken_from_a_hub_page_only(self):
        for got, theme, page in ((None, "dark", None), (["light", hub_side.HUB_ORIGIN + "/devices.html"], "light", "/devices.html"),
                                 (["pink", hub_side.HUB_ORIGIN + "/login.html"], "light", "/devices.html")):
            with mock.patch.object(hub_side, "_run", lambda *a, **k: got), mock.patch.object(self.w, "tint"):
                self.w._look()
            self.assertEqual((self.w.theme, hub_app._W["page"]), (theme, page))
        self.assertEqual(json.loads((self.tmp / "theme.json").read_text()), {"theme": "light"})
        self.assertEqual(self.said, [["back", {"color": suitewin.BACK["light"]}]])


class Tray(unittest.TestCase):
    def test_whoever_closes_second_waits_until_the_icon_is_gone(self):
        begun, go, gone = threading.Event(), threading.Event(), []

        class Slow:
            def close(self):
                begun.set()
                go.wait(5)
                gone.append(1)
        with mock.patch.dict(hub_app._W, {"shell": Slow()}):
            first = threading.Thread(target=hub_app._shell_stop, daemon=True)
            first.start()
            self.assertTrue(begun.wait(5))
            threading.Timer(0.2, go.set).start()
            hub_app._shell_stop()  # the main thread: the program ends after this
            self.assertEqual(gone, [1])
            first.join(5)


class Place(Rig):
    def put(self, d):
        (self.tmp / "window.json").write_text(d if isinstance(d, str) else json.dumps(d), encoding="utf-8")
        hub_app._W.update(state_ignored=None, state_applied=None)
        return self.w.place()

    def test_the_place_of_the_old_window_is_understood(self):
        mon = hub_app._monitor_rect(0)
        r = [mon.left + 60, mon.top + 60, mon.left + 60 + 900, mon.top + 60 + 620]
        self.assertEqual(self.put({"rect": r, "max": False}), {"rect": r, "max": False})
        self.assertEqual(self.put({"rect": r, "max": True, "mini": [1, 2, 300, 200]}), {"rect": r, "max": True})

    def test_a_bad_place_is_left_out(self):
        for d, why in (({"rect": [-40000, -40000, -39000, -39300]}, "off every monitor"), ({"rect": [0, 0, 5, 5]}, "bad size"),
                       ({"rect": "x"}, "bad size"), ({"rect": [0, 0, 900]}, "bad size"), ("{nonsense", "unreadable")):
            self.assertIsNone(self.put(d), d)
            self.assertEqual(hub_app._W["state_ignored"], why, d)
        self.assertEqual((self.tmp / "window.json.damaged").read_text(), "{nonsense")

    def test_a_file_that_cannot_be_read_is_not_saved_over(self):
        (self.tmp / "theme.json").write_text('{"theme": "light", "more": 1}', encoding="utf-8")
        with mock.patch.object(Path, "read_text", side_effect=PermissionError), mock.patch.object(hub_app.time, "sleep"):
            self.assertFalse(self.w.look_save(theme="dark"))
        self.assertEqual(json.loads((self.tmp / "theme.json").read_text()), {"theme": "light", "more": 1})

    def test_a_save_that_failed_says_so(self):
        said = []
        with mock.patch.object(self.w, "log", lambda text="": said.append(text)):
            self.assertTrue(self.w._write("theme.json", {"theme": "light"}))
            self.assertTrue(self.w.look_save(theme="light"))
            self.assertEqual(said, [])
            with mock.patch.object(hub_app.os, "replace", side_effect=PermissionError), mock.patch.object(hub_app.time, "sleep"):
                self.assertIs(self.w._write("theme.json", {"theme": "dark"}), False)
                self.assertFalse(self.w.look_save(theme="dark"))
        self.assertIn("theme not saved in theme.json", said)
        self.assertEqual(json.loads((self.tmp / "theme.json").read_text()), {"theme": "light"})

    def test_a_place_that_was_not_saved_says_so(self):
        said = []
        wp = mock.Mock(show=1, flags=0)
        wp.normal = mock.Mock(left=10, top=10, right=910, bottom=630)
        with mock.patch.object(self.w, "log", lambda text="": said.append(text)), mock.patch.object(hub_app, "_u32") as u, \
                mock.patch.object(hub_app, "_ws_offset", return_value=(0, 0)), mock.patch.object(suitewin, "_placement", return_value=wp):
            self.w.hwnd = 1
            u.return_value.IsWindow.return_value = 1
            self.w.save_place()
            self.assertEqual(said, [])
            with mock.patch.object(self.w, "_write", return_value=False):
                self.w.save_place()
            self.assertEqual(said, ["the window's place was not saved"])
            u.return_value.IsWindow.return_value = 0
            self.w.save_place()
            self.assertEqual(said[1:], ["the window's place can't be read and was not saved"])
        self.assertEqual(json.loads((self.tmp / "window.json").read_text())["rect"], [10, 10, 910, 630])


class Carry(unittest.TestCase):
    """With made-up files; that Electron really reads what Chromium has written is tried in the self-test (`moved`)."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="relay-carry-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.old, self.new, self.log = self.tmp / carry.OLD, self.tmp / ".window", []
        self.old.mkdir(parents=True)
        for name in ("CURRENT", "MANIFEST-000001", "000003.log", "LOCK", "LOG"):
            (self.old / name).write_text(name, encoding="utf-8")
        cookies = self.old.parents[1] / "Network"
        cookies.mkdir()
        (cookies / "Cookies").write_text("sign-in", encoding="utf-8")

    def go(self, limit=0.6):
        return carry.carry(self.tmp, self.new, self.log.append, limit)

    def test_only_the_settings_move_and_once(self):
        before = {str(p): p.read_bytes() for p in self.tmp.rglob("*") if p.is_file()}
        self.assertTrue(self.go()["moved"])
        self.assertEqual(sorted(p.relative_to(self.new).as_posix() for p in self.new.rglob("*") if p.is_file()),
                         [f"Local Storage/leveldb/{n}" for n in ("000003.log", "CURRENT", "MANIFEST-000001")])
        for p, data in before.items():
            self.assertEqual(Path(p).read_bytes(), data)
        (self.new / "Local Storage" / "leveldb" / "CURRENT").write_text("newer", encoding="utf-8")
        self.assertEqual(self.go()["why"], "done before")
        self.assertEqual((self.new / "Local Storage" / "leveldb" / "CURRENT").read_text(), "newer")

    def test_nothing_there_is_done_too(self):
        shutil.rmtree(self.old)
        self.assertEqual(self.go()["why"], "nothing to move")
        self.assertTrue((self.tmp / carry.MARK).is_file())

    def test_a_storage_in_use_is_tried_again(self):
        with mock.patch.object(carry, "_in_use", lambda d: True):
            got = self.go()
        self.assertFalse(got["moved"])
        self.assertFalse((self.tmp / carry.MARK).exists() or (self.new / "Local Storage").exists() or (self.new / "Local Storage.part").exists())
        self.assertIn("next start tries again", self.log[0])
        (self.new / "Local Storage" / "leveldb").mkdir(parents=True)
        (self.new / "Local Storage" / "leveldb" / "CURRENT").write_text("written meanwhile", encoding="utf-8")
        self.assertTrue(self.go()["moved"])
        kept = list(self.new.glob("Local Storage.before-*"))
        self.assertEqual((kept[0] / "leveldb" / "CURRENT").read_text(), "written meanwhile")

    def test_a_storage_that_changes_is_not_taken_half(self):
        real, n = carry._files, []

        def files(d):
            n.append(1)
            got = real(d)
            return {**got, "CURRENT": (0, len(n))} if d == self.old else got
        with mock.patch.object(carry, "_files", files):
            self.assertFalse(self.go()["moved"])
        self.assertFalse((self.new / "Local Storage").exists())

    def test_the_log_names_no_content(self):
        self.go()
        self.assertEqual(len(self.log), 1)
        self.assertNotIn("sign-in", self.log[0])


class HubLog(unittest.TestCase):
    """hub.log: what a hub started by the window says on its error output, and the faults hub_side tells app.log."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="relay-hublog-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.env = dict(hub_side.os.environ, HUB_DATA_DIR=str(self.tmp))
        self.file = self.tmp / "desktop" / "hub.log"
        self.told = []
        p = mock.patch.object(hub_side, "LOG", self.told.append)
        p.start()
        self.addCleanup(p.stop)

    def test_a_started_hubs_warnings_reach_the_file(self):
        self.file.parent.mkdir()
        real, seen = hub_side.subprocess.Popen, []

        def popen(args, **kw):  # the same start, another program: it only says one line
            seen.append(real([sys.executable, "-c", "import sys; sys.stderr.write('warning: a file was not read')"], **kw))
            return seen[-1]
        with mock.patch.object(hub_side.subprocess, "Popen", popen), mock.patch.object(hub_side, "_node", lambda: "node"):
            hub_side._spawn(self.env)
        seen[0].wait(60)
        text = self.file.read_text(encoding="utf-8")
        self.assertRegex(text, r"^--- \d{4}-\d\d-\d\d \d\d:\d\d:\d\d [AP]M hub start\nwarning: a file was not read$")
        self.assertEqual(self.told, [])

    def test_it_stays_small_and_keeps_the_newest(self):
        self.file.parent.mkdir()
        self.file.write_bytes(b"old line\n" * 40000 + b"the last line\n")
        hub_side._hub_log(self.env).close()
        text = self.file.read_text(encoding="utf-8")
        self.assertLess(len(text), hub_side.HUB_LOG_CAP)
        self.assertRegex(text, r"^old line\n[\s\S]*the last line\n--- .* hub start\n$")

    def test_no_folder_is_told_and_starts_without_it(self):
        self.assertIsNone(hub_side._hub_log(self.env))
        self.assertEqual(self.told, ["hub.log not written, the hub's warnings of this run are lost: FileNotFoundError"])

    def test_a_page_that_does_not_answer_is_told_by_type_only(self):
        win = mock.Mock()
        win.run_js.side_effect = RuntimeError("text of the page")
        hub_side._to_page(win, "/usage.html")
        self.assertEqual(self.told, ["signed in, but the page did not change: RuntimeError"])


class SecondStart(unittest.TestCase):
    def test_waiting_for_a_closing_window_is_said_and_taken_away_again(self):
        did, tries = [], iter([False, False, False, True])

        class Note:
            def __init__(self, title, app_id, quiet=False):
                did.append((title, app_id, quiet))

            def __enter__(self):
                return self

            def __exit__(self, *_a):
                did.append("gone")

            def look(self):
                did.append("look")
        with mock.patch.object(hub_app.suitewin, "StillClosing", Note), mock.patch.object(hub_app, "_take_mutex", lambda: next(tries)), \
                mock.patch.object(hub_app, "_forward", lambda: {"ok": False, "hwnd": 0}), mock.patch.dict(hub_app._HIDDEN, {"on": False}):
            self.assertTrue(hub_app._claim_instance())
        self.assertEqual(did, [(hub_app.TITLE, hub_app._CFG["app_id"], False), "look", "look", "look", "gone"])


class SignIn(unittest.TestCase):
    """hub_side.sign_in against a page that answers by a clock of its own (nothing waits)."""

    def setUp(self):
        self.now, self.logins, self.keys, self.answer, self.signed = 1000.0, 0, {}, None, False
        clock = types.SimpleNamespace(time=lambda: self.now, sleep=self.wait, time_ns=lambda: int(self.now * 1e9))
        for p in (mock.patch.object(hub_side, "time", clock), mock.patch.object(hub_side, "verify_hub", lambda env=None: {"ok": True}),
                  mock.patch.object(hub_side, "_code", lambda env: "0000000")):
            p.start()
            self.addCleanup(p.stop)

    def wait(self, secs):
        self.now += secs

    def run_js(self, js):
        key = re.search(r"window\.(__hubSide\d+)", js)
        if key is None:
            return 0
        key = key[1]
        if "/api/auth/login" in js:
            self.logins += 1
            self.keys[key] = self.answer(self.logins)  # (when, result, does it sign in)
        elif "/api/auth/state" in js:
            self.keys[key] = (self.now, {"state": "in" if self.signed else "out", "knows": True, "csrf": ""}, False)
        else:
            if key not in self.keys:
                return {"gone": True} if "gone" in js else None
            at, got, _in = self.keys[key]
            return got if got and self.now >= at else None
        return 0

    def test_a_try_the_hub_still_has_is_waited_for_and_not_sent_twice(self):
        self.answer = lambda n: (self.now + 45, {"status": 200}, True)
        self.assertTrue(hub_side.sign_in(self))
        self.assertEqual(self.logins, 1)

    def test_no_answer_at_all_ends_with_the_form_and_one_try(self):
        self.answer = lambda n: (self.now + 1e9, {"status": 200}, True)
        said = []
        with mock.patch.object(hub_side, "LOG", said.append):
            self.assertFalse(hub_side.sign_in(self))
        self.assertEqual((self.logins, hub_side.LAST["why"]), (1, "no answer"))
        self.assertEqual(said, ["the hub gave no answer to the sign-in: the sign-in page stays"])

    def test_a_broken_connection_is_tried_again(self):
        self.answer = lambda n: (self.now + 1, {"status": 0} if n == 1 else {"status": 200}, True)
        self.assertTrue(hub_side.sign_in(self))
        self.assertEqual(self.logins, 2)

    def test_a_page_that_changed_meanwhile_is_asked_how_it_stands(self):
        real = self.run_js

        def run_js(js):
            real(js)
            if "/api/auth/login" in js:  # it went through, and the window shows another page
                self.signed = True
                self.keys.clear()
                return 0
            return real(js)
        self.answer, self.run_js = lambda n: (self.now, None, True), run_js
        self.assertTrue(hub_side.sign_in(self))
        self.assertEqual(self.logins, 1)


class Switches(unittest.TestCase):
    """Relay's own size switches (the mini window) when there is no picture of the page, without a window."""
    def window(self, pictures, off=(), drawn=True):
        w = object.__new__(hub_app.Relay)
        did, off, pictures = [], list(off), list(pictures)
        w.hwnd, w.hidden, w.log, w.full = 0, True, lambda *a: did.append("log"), suitewin._Full()
        w.full.stage = types.SimpleNamespace(ok=True, begin=lambda *a: pictures.pop(0), no_picture=lambda: did.append("no picture"), cancel=lambda why: None)
        w.shell = types.SimpleNamespace(do=lambda what, **k: did.append(what))
        w._off_screen, w._drawn = lambda: off.pop(0) if off else False, lambda: drawn
        return w, did

    def begin(self, w, **k):
        with mock.patch.object(hub_app.winmotion, "monitor_dpis", lambda *a: {"system": 96, "monitors": [96]}), \
                mock.patch.object(hub_app.suitewin, "_placement", lambda h: None):
            return w._begin("mini-in", True, **k)

    def test_a_second_picture_is_taken_when_the_first_was_missing(self):
        w, did = self.window([None, True])
        self.assertEqual((self.begin(w), w.full.path, did), (1, "stage", ["see"]))
        self.assertTrue(w.full.log[-1]["stage"])

    def test_no_picture_at_all_switches_plainly_and_says_so(self):
        w, did = self.window([None, None])
        self.assertEqual((self.begin(w), w.full.path, did), (1, "cloak: no picture", ["no picture", "see"]))

    def test_a_page_not_drawn_switches_plainly(self):
        w, did = self.window([])
        self.assertEqual((self.begin(w, drawn=False), w.full.path, did), (1, "cloak: page not drawn", ["see"]))

    def test_minimized_while_its_picture_was_taken_nothing_changes(self):
        w, did = self.window([None], off=[True, True])
        self.assertEqual((self.begin(w), w.full.hidden, did, list(w.full.log)), (None, False, [], []))


if __name__ == "__main__":
    unittest.main()
