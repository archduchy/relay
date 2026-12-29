"""Make (or refresh) the Desktop shortcut "Relay" with its icon; our own older
shortcut "Control Hub" is removed. Run: python desktop/make_shortcut.py

As Overarch's tools/make_shortcut.py: pythonw.exe runs ControlHub.pyw (no console), icon desktop/control-hub-m2.ico
(drawn by desktop/make_icon.py)."""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
ICON = HERE / "control-hub-m2.ico"
NAME = "Relay"
OLD_NAME = "Control Hub"


def desktop_folder() -> Path:
    out = subprocess.run(["powershell", "-NoProfile", "-Command", "[Environment]::GetFolderPath('Desktop')"],
                         capture_output=True, text=True, check=True).stdout.strip()
    return Path(out)


def pythonw() -> Path:
    exe = Path(sys.executable)
    w = exe.with_name("pythonw.exe")
    return w if w.is_file() else exe


def _q(p) -> str:
    """Path text safe inside a single-quoted PowerShell string."""
    return str(p).replace("'", "''")


def is_ours(lnk: Path) -> bool:
    """True for a shortcut that starts this folder's ControlHub.pyw."""
    script = f"(New-Object -ComObject WScript.Shell).CreateShortcut('{_q(lnk)}').Arguments"
    out = subprocess.run(["powershell", "-NoProfile", "-Command", script], capture_output=True, text=True, check=True).stdout
    return str(ROOT / "ControlHub.pyw").lower() in out.lower()


def make_shortcut(desktop: Path | None = None) -> Path:
    if not ICON.is_file():
        import make_icon  # draws control-hub-m2.ico next to this file
        make_icon.main()
    folder = desktop or desktop_folder()
    lnk, old = folder / f"{NAME}.lnk", folder / f"{OLD_NAME}.lnk"
    script = (f"$s=(New-Object -ComObject WScript.Shell).CreateShortcut('{_q(lnk)}');"
              f"$s.TargetPath='{_q(pythonw())}';$s.Arguments='\"{_q(ROOT / 'ControlHub.pyw')}\"';"
              f"$s.WorkingDirectory='{_q(ROOT)}';$s.IconLocation='{_q(ICON)}';"
              f"$s.Description='Every Claude session on this PC, in one window';$s.Save()")
    subprocess.run(["powershell", "-NoProfile", "-Command", script], check=True)
    if old.is_file() and is_ours(old):
        old.unlink()
    return lnk


if __name__ == "__main__":
    sys.path.insert(0, str(HERE))
    print(make_shortcut())
