"""Copies the suite kit into an app, or checks that the app's copies are still the kit's.

    python sync.py <app folder>...            copy
    python sync.py --check <app folder>...    say what differs; exit code 1 when anything does

An app that has shellwin.py is on the shared Electron window: it gets suitewin.py and shellwin.py from shell/. To move an
app over, put shell/shellwin.py into its package first. The window program itself (shell/app) goes to one place for all
apps: python sync.py --program.

An app that asks for parts (shell/README.md, "Parts") puts shell/suiteparts.py into its package first, and for red lines
shell/spelling.py as well: from then on both, and the word list, are kept in step too. No other app gets them.

Each app ships its own copies. The app folder is the one that holds a package with window.py and page/ in it."""
import sys
from pathlib import Path

KIT = Path(__file__).resolve().parent
PAGE, CODE = ("suite.css", "suite.js", "icons.js"), ("suitewin.py", "winmotion.py")
SHELL = ("suitewin.py", "shellwin.py")
PARTS = ("suiteparts.py", "spelling.py")  # only for an app that has the file already
PROGRAM = Path(r"D:\claude\overarch\shell\runtime\resources\app")


def places(app: Path) -> list[tuple[Path, Path]]:
    found = [w.parent for w in sorted(app.glob("*/window.py")) if (w.parent / "page").is_dir()]
    if len(found) != 1:
        raise SystemExit(f"{app}: {len(found)} folders with window.py and page/ in it, one is needed")
    code = {n: KIT / n for n in CODE}
    if (found[0] / "shellwin.py").is_file():
        code.update({n: KIT / "shell" / n for n in SHELL})
        code.update({n: KIT / "shell" / n for n in PARTS if (found[0] / n).is_file()})
        if "spelling.py" in code:
            code.update({f"words/{f.name}": f for f in sorted((KIT / "shell" / "words").iterdir())})
    return [(KIT / n, found[0] / "page" / n) for n in PAGE] + [(src, found[0] / n) for n, src in code.items()]


def main(args: list[str]) -> int:
    check = "--check" in args
    apps = [Path(a) for a in args if not a.startswith("--")]
    jobs = [pair for app in apps for pair in places(app)]
    if "--program" in args:
        jobs += [(f, PROGRAM / f.name) for f in sorted((KIT / "shell" / "app").iterdir())]
    if not jobs:
        raise SystemExit(__doc__)
    bad = 0
    for src, dst in jobs:
        if dst.is_file() and dst.read_bytes() == src.read_bytes():
            continue
        bad += 1
        if check:
            print(f"{dst}: {'differs from the kit' if dst.is_file() else 'missing'}")
        else:
            dst.parent.mkdir(exist_ok=True)
            dst.write_bytes(src.read_bytes())
            print(f"{dst}: copied")
    print("in step with the kit" if not bad else f"{bad} file(s) {'not in step' if check else 'copied'}")
    return int(check and bad > 0)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
