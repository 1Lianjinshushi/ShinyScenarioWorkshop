"""Windows-only smoke test of the interactive source CMD's console lifetime.

All servers/consoles belong to a temporary workspace on an ephemeral port.
Only browser dispatch is intercepted; the actual production HTTP server runs.
"""
from __future__ import annotations

import ctypes
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
from urllib.request import ProxyHandler, build_opener

ROOT = Path(__file__).resolve().parents[1]


@unittest.skipUnless(os.name == "nt", "Windows console lifecycle test")
class InteractiveCmdTests(unittest.TestCase):
    def test_browser_dispatch_duplicate_launch_and_console_close(self):
        with tempfile.TemporaryDirectory(prefix="ssv-cmd-") as temp:
            root = Path(temp)
            shutil.copy2(ROOT / "start-viewer.cmd", root / "start-viewer.cmd")
            shutil.copy2(ROOT / "serve-viewer.py", root / "viewer-server.py")
            for name in ("workshop_server.py", "obs_export.py", "obs_controller.py", "offline_export_bridge.py"):
                shutil.copy2(ROOT / name, root / name)
            (root / "app.html").write_text("isolated launcher check", encoding="utf-8")
            (root / "serve-viewer.py").write_text('''import ctypes, json, os, runpy, webbrowser
from pathlib import Path
root = Path(__file__).resolve().parent
ctypes.windll.kernel32.GetConsoleWindow.restype = ctypes.c_void_p
def open_browser(url, *args, **kwargs):
    record = dict(url=url, pid=os.getpid(), cwd=os.getcwd(),
                  no_browser=os.environ.get("SSV_NO_BROWSER"),
                  hwnd=ctypes.windll.kernel32.GetConsoleWindow())
    with (root / "browser.jsonl").open("a", encoding="utf-8") as stream:
        stream.write(json.dumps(record) + "\\n")
    return True
webbrowser.open = open_browser
runpy.run_path(str(root / "viewer-server.py"), run_name="__main__")
''', encoding="utf-8")
            with socket.socket() as reservation:
                reservation.bind(("127.0.0.1", 0))
                port = reservation.getsockname()[1]
            env = dict(os.environ, SSV_PORT=str(port), SSV_NO_BROWSER="1")
            startup = subprocess.STARTUPINFO()
            startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
            startup.wShowWindow = 0  # Never show the test console to the user.
            processes = []

            def launch():
                proc = subprocess.Popen(
                    [os.environ["COMSPEC"], "/d", "/c", str(root / "start-viewer.cmd")],
                    cwd=os.environ["SystemRoot"], env=env,
                    creationflags=subprocess.CREATE_NEW_CONSOLE, startupinfo=startup,
                )
                processes.append(proc)
                return proc

            opener = build_opener(ProxyHandler({}))

            def health():
                try:
                    with opener.open(f"http://127.0.0.1:{port}/api/health", timeout=0.5) as response:
                        return json.loads(response.read())
                except OSError:
                    return None

            def records():
                try:
                    return [json.loads(line) for line in (root / "browser.jsonl").read_text(encoding="utf-8").splitlines()]
                except (OSError, ValueError):
                    return []

            def wait_for(predicate, timeout=15):
                deadline = time.monotonic() + timeout
                while time.monotonic() < deadline:
                    if predicate():
                        return
                    time.sleep(0.1)
                self.fail("Timed out waiting for isolated CMD lifecycle state")

            try:
                server_cmd = launch()
                wait_for(lambda: health() is not None and len(records()) == 1)
                first = records()[0]
                self.assertEqual(first["url"], f"http://127.0.0.1:{port}/app.html")
                self.assertEqual(first["no_browser"], "0")
                self.assertEqual(Path(first["cwd"]), root)
                self.assertEqual(health()["serverMode"], "bounded-threaded")
                self.assertIsNone(server_cmd.poll())
                # Double clicking again opens the existing workshop, without
                # taking ownership of or terminating the original server.
                duplicate = launch()
                self.assertEqual(duplicate.wait(timeout=15), 0)
                wait_for(lambda: len(records()) == 2)
                self.assertEqual(records()[1]["url"], first["url"])
                self.assertIsNone(server_cmd.poll())
                self.assertIsNotNone(health())
                # WM_CLOSE on this test's own classic console is the same
                # console-close event as its X button (not a forced PID kill).
                self.assertTrue(first["hwnd"])
                post = ctypes.windll.user32.PostMessageW
                post.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_size_t, ctypes.c_ssize_t]
                post.restype = ctypes.c_int
                self.assertTrue(post(first["hwnd"], 0x0010, 0, 0))
                wait_for(lambda: server_cmd.poll() is not None and health() is None)
                with socket.socket() as probe:
                    probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
                    probe.bind(("127.0.0.1", port))
                print("PASS: browser auto-open, same-window foreground server, duplicate launch, X-close releases port")
            finally:
                for proc in processes:
                    if proc.poll() is None:
                        # Test failure cleanup is limited to our created tree.
                        subprocess.run(
                            ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                            capture_output=True, timeout=10,
                            creationflags=subprocess.CREATE_NO_WINDOW,
                        )
                        proc.wait(timeout=10)


if __name__ == "__main__":
    unittest.main()
