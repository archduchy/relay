'Unit tests for the pure parts of winmotion.py (no windows):'
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import winmotion as wm  # noqa: E402


class Tokens(unittest.TestCase):
    def test_reads_the_hubs_page(self):
        t = wm.motion_tokens()
        js = (wm.PAGE / "js" / "util.js").read_text(encoding="utf-8")
        css = (wm.PAGE / "css" / "app.css").read_text(encoding="utf-8")
        self.assertIn("cubic-bezier(" + ",".join(f"{x:g}".lstrip("0") if 0 < x < 1 else f"{x:g}" for x in t["ease"]) + ")", js)
        self.assertIn(f"--oa-t-warp:{t['ms']:g}ms", css.replace(" ", ""))

    def test_single_or_double_quotes_and_css_wins(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)
            (p / "js").mkdir()
            (p / "css").mkdir()
            (p / "js" / "util.js").write_text("export const EASE = 'cubic-bezier(.2,.1,.3,1)';\nconst T = { warp: 300 };",
                                              encoding="utf-8")
            (p / "css" / "app.css").write_text(":root{--oa-t-warp:500ms}", encoding="utf-8")
            self.assertEqual(wm.motion_tokens(p), {"ease": [0.2, 0.1, 0.3, 1.0], "ms": 500.0})
            (p / "js" / "util.js").write_text('const EASE = "cubic-bezier(.1,0,.2,1)"; T={warp:350}', encoding="utf-8")
            (p / "css" / "app.css").write_text("", encoding="utf-8")
            self.assertEqual(wm.motion_tokens(p), {"ease": [0.1, 0.0, 0.2, 1.0], "ms": 350.0})

    def test_missing_files_fall_back(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(wm.motion_tokens(Path(d)), {"ease": [0.35, 0.0, 0.15, 1.0], "ms": 440.0})


class Curve(unittest.TestCase):
    def test_ends_and_monotone(self):
        f = wm.bezier(0.35, 0, 0.15, 1)
        self.assertEqual(f(0), 0.0)
        self.assertEqual(f(1), 1.0)
        vals = [f(i / 100) for i in range(101)]
        self.assertTrue(all(b >= a - 1e-9 for a, b in zip(vals, vals[1:])))

    def test_linear(self):
        f = wm.bezier(0, 0, 1, 1)
        for x in (0.1, 0.33, 0.5, 0.9):
            self.assertAlmostEqual(f(x), x, places=5)

    def test_lerp_ends_exactly(self):
        r0, r1 = (10, 20, 810, 620), (0, 0, 1920, 1080)
        self.assertEqual(wm.lerp_rect(r0, r1, 0), r0)
        self.assertEqual(wm.lerp_rect(r0, r1, 1), r1)
        self.assertEqual(wm.lerp_rect(r0, r1, 0.5), (5, 10, 1365, 850))


class Plan(unittest.TestCase):
    def test_waits_for_the_page(self):
        p = wm.frame_plan(500, 440, None, False)
        self.assertEqual((p["a"], p["done"]), (0.0, False))
        self.assertEqual(p["e"], 1.0)

    def test_cross_over_in_last_40_percent(self):
        self.assertEqual(wm.frame_plan(200, 440, 50, True)["a"], 0.0)  # before 60 %
        mid = wm.frame_plan(0.8 * 440, 440, 50, True)
        self.assertTrue(0 < mid["a"] < 1 and not mid["done"])
        self.assertTrue(wm.frame_plan(440, 440, 50, True)["done"])

    def test_late_page_still_crosses_for_a_quarter(self):
        p = wm.frame_plan(440, 440, 420, True)
        self.assertFalse(p["done"])
        self.assertTrue(wm.frame_plan(420 + 0.25 * 440, 440, 420, True)["done"])

    def test_no_new_picture_holds_the_old(self):
        p = wm.frame_plan(450, 440, 100, False)
        self.assertEqual(p["a"], 0.0)
        self.assertTrue(p["done"])

    def test_animations_off_is_one_frame(self):
        self.assertEqual(wm.frame_plan(10, 440, None, True, anim=False), {"e": 0.0, "a": 0.0, "done": False})
        self.assertEqual(wm.frame_plan(10, 440, 5, True, anim=False), {"e": 1.0, "a": 1.0, "done": True})


class RunState(unittest.TestCase):
    def test_ready_then_picture_after_flushes(self):
        r = wm.Run(1, (0, 0, 100, 100), now=0.0)
        self.assertFalse(r.step(0.01)["done"])
        r.moved((0, 0, 200, 200), 0.0)
        r.ready(0.05)
        self.assertFalse(r.wants_picture())
        r.ready_flushes = wm.READY_FLUSHES
        self.assertTrue(r.wants_picture())

    def test_stuck_hold_is_late(self):
        r = wm.Run(1, (0, 0, 100, 100), now=0.0)
        self.assertTrue(r.step((wm.DUR_MS + wm.LATE_LIMIT_MS + 10) / 1000)["late"])

    def test_retarget_goes_on_from_where_it_is(self):
        r = wm.Run(1, (0, 0, 100, 100), now=0.0)
        r.moved((0, 0, 300, 300), 0.0)
        cur = r.step(0.2)["rect"]
        r.retarget(2, cur, 0.2)
        self.assertEqual((r.seq, r.r0, r.cur, r.r1, r.phase), (2, cur, cur, None, "hold"))

    def test_ends_on_the_new_rect(self):
        r = wm.Run(1, (0, 0, 100, 100), now=0.0)
        r.moved((0, 0, 300, 200), 0.0)
        r.ready_at, r.have_new = 100.0, True
        st = r.step(2.0)
        self.assertTrue(st["done"])
        self.assertEqual(st["rect"], (0, 0, 300, 200))


class Paths(unittest.TestCase):
    def test_dpi_path(self):
        self.assertEqual(wm.dpi_path(96, [96, 96]), "stage")
        self.assertEqual(wm.dpi_path(0, []), "stage")
        self.assertTrue(wm.dpi_path(96, [96, 144]).startswith("cloak: mixed dpi"))

    def test_union(self):
        self.assertEqual(wm.union_rect(None, (1, 2, 3, 4)), (1, 2, 3, 4))
        self.assertEqual(wm.union_rect((0, 5, 10, 10), (2, 0, 20, 8)), (0, 0, 20, 10))


if __name__ == "__main__":
    unittest.main()
