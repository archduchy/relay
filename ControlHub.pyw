"""Double-click launcher for the Relay desktop app (no console window). Errors go to data/desktop/app.log
(the hub's data folder, or HUB_DATA_DIR, as the app itself uses)."""
import os
import sys
import time
import traceback
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "desktop"))

try:
    from hub_app import main
    main([])
except Exception:
    try:
        log = (HERE / (os.environ.get("HUB_DATA_DIR") or "data")).resolve() / "desktop" / "app.log"
        log.parent.mkdir(parents=True, exist_ok=True)
        with open(log, "a", encoding="utf-8") as f:
            f.write(f"--- {time.strftime('%Y-%m-%d %H:%M:%S')} [launcher]\n{traceback.format_exc()}")
    except OSError as e:
        log = f"{traceback.format_exc().strip().splitlines()[-1]} (the log could not be written: {e})"
    import ctypes  # nothing else would be seen: there is no console and no window yet
    ctypes.windll.user32.MessageBoxW(None, f"Relay could not start.\n\nDetails: {log}", "Relay", 0x10010)
    sys.exit(1)
