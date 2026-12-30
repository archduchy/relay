"""Once, at the first start of the Electron window: the page's own choices (localStorage: templates, look, settings, seen
marks) move along from the window before it (up to 1.1.2, data/desktop/.webview).

Only the folder "Local Storage/leveldb" is copied, for the same address (http://127.0.0.1:<port>). Nothing else of the old
profile is read, above all no cookies and no sign-in, and nothing in it is changed: 1.1.2 would still find it as it was.
page-moved.json says that it is done. When the old files can't be read now, the window starts without them and the next start
tries again; what the page has written by then is kept beside as "Local Storage.before-<time>"."""
from __future__ import annotations

import json
import os
import shutil
import time
from pathlib import Path

MARK = "page-moved.json"
OLD = Path(".webview") / "EBWebView" / "Default" / "Local Storage" / "leveldb"
SKIP = ("LOCK", "LOG", "LOG.old")  # the lock and the notes of the program that had it open


def _files(d: Path) -> dict:
    return {p.name: (p.stat().st_size, p.stat().st_mtime_ns) for p in sorted(d.iterdir()) if p.is_file() and p.name not in SKIP}


def _in_use(d: Path) -> bool:
    """The old window's program may need a few seconds to end; it holds this file as long as it can write."""
    try:
        with open(d / "LOCK", "r+b"):
            return False
    except FileNotFoundError:
        return False
    except OSError:
        return True


def carry(data: Path, profile: Path, log=lambda text: None, limit: float = 20.0) -> dict:
    """{"moved": bool, "why": ...}. Never raises: at worst the page starts with its standard settings, and the next start tries again."""
    data, profile = Path(data), Path(profile)
    try:
        if (data / MARK).is_file():
            return {"moved": False, "why": "done before"}
        old = data / OLD
        if not (old / "CURRENT").is_file():
            _mark(data, {"moved": False})
            return {"moved": False, "why": "nothing to move"}
        part, to, end, why = profile / "Local Storage.part", profile / "Local Storage", time.monotonic() + limit, ""
        while True:
            try:
                if _in_use(old):
                    raise OSError("still open in the old window's program")
                shutil.rmtree(part, ignore_errors=True)
                (part / "leveldb").mkdir(parents=True)
                before = _files(old)
                for name in before:
                    shutil.copyfile(old / name, part / "leveldb" / name)
                if _files(old) != before or {n: s[0] for n, s in _files(part / "leveldb").items()} != {n: s[0] for n, s in before.items()}:
                    raise OSError("the old files changed while they were copied")
                if to.exists():
                    os.replace(to, profile / f"Local Storage.before-{int(time.time())}")
                os.replace(part, to)
                break
            except OSError as e:
                why = str(e)
                if time.monotonic() > end:
                    shutil.rmtree(part, ignore_errors=True)
                    log(f"the page's settings did not move along yet, the next start tries again: {why}")
                    return {"moved": False, "why": why}
                time.sleep(0.25)
        _mark(data, {"moved": True, "files": len(before)})
        log(f"the page's settings moved along from the old window ({len(before)} files)")
        return {"moved": True, "why": "", "files": len(before)}
    except Exception as e:  # noqa: BLE001
        log(f"the page's settings did not move along, the next start tries again: {e!r}")
        return {"moved": False, "why": repr(e)}


def _mark(data: Path, d: dict) -> None:
    tmp = data / (MARK + ".tmp")
    tmp.write_text(json.dumps({**d, "at": time.strftime("%Y-%m-%d %I:%M %p")}), encoding="utf-8")
    os.replace(tmp, data / MARK)
