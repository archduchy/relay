'Control Hub icon:'
import shutil
import subprocess
import tempfile
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
CHROME = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
PALE, BLUE, TILE_SMALL = "#F1F1F5", "#4B76FF", "#1A1A20"   # Overarch's dark theme: --ink, --blue, small tile
CY, OFF = 512, 250                                        # middle line; the outer lines start this far above and below
X_NODE, TURN, END, X_HUB = 252, 388, 706, 756             # session dots, where the bends start, line ends, the hub
f = lambda v: f"{v:.2f}".rstrip("0").rstrip(".")


def bend(x0, y0, y1):
    """Line from (x0, y0) going right, through two quarter circles to height y1, on to the hub."""
    rho = abs(y1 - y0) / 2
    down = 1 if y1 > y0 else 0
    return (f"M{x0},{y0} H{TURN} A{f(rho)} {f(rho)} 0 0 {down} {f(TURN + rho)},{f((y0 + y1) / 2)} "
            f"A{f(rho)} {f(rho)} 0 0 {1 - down} {f(TURN + 2 * rho)},{y1} H{END}")


def mark(ink=PALE, dot=BLUE, small=False):
    """The mark in its own coordinates and its box (left, top, right, bottom). Small sizes get heavier lines and dots."""
    w, node, hub = (96, 96, 126) if small else (76, 88, 116)
    ys = (CY - OFF, CY, CY + OFF)
    ds = [bend(X_NODE, ys[0], CY), bend(X_NODE, ys[2], CY), f"M{X_NODE},{CY} H{END}"]
    body = ("".join(f'<path fill="none" stroke="{ink}" stroke-width="{w}" d="{d}"/>' for d in ds)
            + "".join(f'<circle cx="{X_NODE}" cy="{y}" r="{node}" fill="{ink}"/>' for y in ys)
            + f'<circle cx="{X_HUB}" cy="{CY}" r="{hub}" fill="{dot}"/>')
    return body, (X_NODE - node, ys[0] - node, X_HUB + hub, ys[2] + node)


def glyph(scale, small, ink=PALE, dot=BLUE):
    """The mark centred on a 1024 tile."""
    body, (x0, y0, x1, y1) = mark(ink, dot, small)
    return f'<g transform="translate(512 512) scale({scale}) translate({f(-(x0 + x1) / 2)} {f(-(y0 + y1) / 2)})">{body}</g>'


def tile(bg, rx=232):
    """Overarch's tile: charcoal gradient (flat when small) and a thin light rim."""
    grad = ('<defs><linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#24242D"/>'
            '<stop offset="1" stop-color="#0E0E12"/></linearGradient></defs>') if bg == "url(#tile)" else ""
    w = 10 if bg == "url(#tile)" else 28
    rim = (f'<rect x="{w / 2}" y="{w / 2}" width="{1024 - w}" height="{1024 - w}" rx="{rx - w / 2}" fill="none" '
           f'stroke="#fff" stroke-opacity=".14" stroke-width="{w}"/>') if rx else ""
    return f'{grad}<rect width="1024" height="1024" rx="{rx}" fill="{bg}"/>{rim}'


def svg(body):
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" role="img" aria-label="Control Hub">'
            f'<title>Control Hub</title>{body}</svg>')


BIG_SCALE, SMALL_SCALE = .9, 1.04                         # the mark fills more of the tile at 16-32 px
BIG = svg(tile("url(#tile)") + glyph(BIG_SCALE, False))
SMALL = svg(tile(TILE_SMALL) + glyph(SMALL_SCALE, True))


def shoot(markup, out, tmp):
    page = tmp / "p.html"
    page.write_text(f"<!doctype html><style>*{{margin:0}}svg{{display:block;width:1024px;height:1024px}}</style>{markup}",
                    encoding="utf-8")
    subprocess.run([CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--default-background-color=00000000",
                    f"--user-data-dir={tmp / 'profile'}", "--window-size=1024,1024", f"--screenshot={out}", page.as_uri()],
                   check=True, capture_output=True, timeout=90)


def main():
    tmp = Path(tempfile.mkdtemp(prefix="control-hub-icon-"))
    try:
        shoot(BIG, tmp / "big.png", tmp)
        shoot(SMALL, tmp / "small.png", tmp)
        big = Image.open(tmp / "big.png").convert("RGBA")
        small = Image.open(tmp / "small.png").convert("RGBA")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    big.resize((512, 512), Image.LANCZOS).save(HERE / "control-hub.png")
    sizes = [16, 24, 32, 48, 64, 128, 256]
    sized = {s: (small if s <= 32 else big).resize((s, s), Image.LANCZOS) for s in sizes}
    sized[256].save(HERE / "control-hub-m2.ico", sizes=[(s, s) for s in sizes], append_images=[sized[s] for s in sizes[:-1]])
    print(HERE / "control-hub-m2.ico")


if __name__ == "__main__":
    main()
