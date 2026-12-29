"""Keystone's page served to a headless browser: the app's own Python Api on temp copies of the demo book, over HTTP.
No window, no real appdata, no books/. Prints `PORT n`, then serves until killed. Writes nothing in the app folder."""
import json, os, re, shutil, sys, tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.dont_write_bytecode = True
APP = Path(r"D:\claude\web novel stuff")
tmp = Path(tempfile.mkdtemp(prefix="kit-keystone-"))
os.environ["NOVELKIT_LOG"] = str(tmp / "app.log")
sys.path.insert(0, str(APP))
from tools.novelkit import app, viewer  # noqa: E402
from tools.novelkit.features import store  # noqa: E402

books = []
for slug, title in (("lantern", "The Lantern Road"), ("salt", "Salt and Cinder")):
    shutil.copytree(app.DEMO, tmp / slug, ignore=shutil.ignore_patterns(".cache", "briefs", "bible.html"))
    cfg = tmp / slug / "book.yaml"
    cfg.write_text(re.sub(r"(?m)^title:.*$", f'title: "{title}"', cfg.read_text(encoding="utf-8")), encoding="utf-8")
    books.append(tmp / slug)
store.configure(appdata=tmp / "appdata", backups=tmp / "backups", books=tmp)
app.DEMO = tmp / "no-demo"
app.list_books = lambda: books
api = app.Api(dry_scrape=True)
api.win_state = lambda: {"chrome": True, "max": False, "fullscreen": False, "hidden": False}

SHIM = ("<script>window.pywebview={api:new Proxy({},{get:(t,n)=>n==='then'?undefined:(...a)=>fetch('/api/'+String(n),"
        "{method:'POST',body:JSON.stringify(a)}).then(r=>r.json())})};</script>")


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, body: bytes, kind: str):
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        theme = "light" if "light" in self.path else "dark"
        api.x("settings.set", {"values": {"theme": theme}})
        page = viewer.render_page("Keystone", None, app=True)
        if theme == "light":
            page = page.replace('<html lang="en">', '<html lang="en" class="light">', 1)
        page = page.replace("<head>", "<head>" + SHIM, 1)
        self.send(page.encode("utf-8"), "text/html; charset=utf-8")

    def do_POST(self):
        name = self.path.rsplit("/", 1)[-1]
        args = json.loads(self.rfile.read(int(self.headers["Content-Length"])) or "[]")
        try:
            fn = getattr(api, name, None)
            out = fn(*args) if fn and not name.startswith("_") else {"error": "not here"}
        except Exception as e:
            out = {"error": str(e)}
        self.send(json.dumps(out, default=str).encode("utf-8"), "application/json")


srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
print("PORT", srv.server_port, "TMP", tmp, flush=True)
srv.serve_forever()
