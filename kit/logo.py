"""Print an app's title-bar logo: its approved mark and drawn name as one line of HTML for index.html.

  python logo.py <folder of the app's svg files> <app>      e.g.  python logo.py ".../logo/checkpoint/svg" checkpoint

The drawings are taken as they are. Only what a page needs is changed: the letter colour becomes the text colour of the
theme, the round dots take the kit's blue, the ids and titles go, and the frame of the name ends at its baseline (320),
so every name stands 15 px high on the same line, with room below for letters that hang (g, p, y).
"""
import re
import sys
from pathlib import Path

INK, DOT = "#F1F1F5", "#4B76FF"  # as the files for dark grounds have them; the page sets both by theme


def drawing(path: Path) -> tuple[str, str]:
    text = path.read_text(encoding="utf-8")
    box = re.search(r'viewBox="([^"]+)"', text).group(1)
    inner = re.search(r"<svg[^>]*>(.*)</svg>", text, re.S).group(1)
    inner = re.sub(r"<title>.*?</title>", "", inner, flags=re.S).strip()
    inner = inner.replace(f'fill="{INK}"', 'fill="currentColor"').replace(f'stroke="{INK}"', 'stroke="currentColor"')
    inner = inner.replace(f'fill="{DOT}"', 'class="dot"')
    left = set(re.findall(r"#[0-9A-Fa-f]{3,8}\b", inner))
    if left or re.search(r"<(?!/?(?:g|path|circle)\b)|\bon\w+=|\bid=|href", inner):
        raise SystemExit(f"{path.name}: more in it than a plain mark or name {sorted(left)}")
    return box, inner


def lockup(folder: Path, app: str) -> str:
    mark_box, mark = drawing(folder / f"{app}-mark-bare.svg")
    name_box, name = drawing(folder / f"{app}-wordmark-on-dark.svg")
    x, y, wide, _ = name_box.split()
    return (f'<span class="wlogo"><svg class="mark" viewBox="{mark_box}" aria-hidden="true">{mark}</svg>'
            f'<svg viewBox="{x} {y} {wide} 320" aria-hidden="true">{name}</svg></span>')


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    print(lockup(Path(sys.argv[1]), sys.argv[2]))
