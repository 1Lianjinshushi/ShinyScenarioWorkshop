from __future__ import annotations

import contextlib
import http.client
import importlib.util
import json
import os
import socket
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
SPEC = importlib.util.spec_from_file_location("concurrency_server", ROOT / "serve-viewer.py")
APP = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(APP)
from workshop_server import WorkshopHTTPServer, probe_existing_viewer, workspace_id


class QuietHandler(APP.ViewerRequestHandler):
    def log_message(self, *args):
        pass


class ConcurrencyTests(unittest.TestCase):
    def setUp(self):
        self.stack = contextlib.ExitStack()
        self.root = Path(self.stack.enter_context(tempfile.TemporaryDirectory()))
        (self.root / "app.html").write_text("test workshop", encoding="utf-8")
        for name, relative in {
            "PROJECT_ROOT": ".", "EXPORT_ROOT": "exports", "ASSET_ROOT": "assets", "SPEAKER_ROOT": "speaker",
            "SPEAKER_CSV": "speaker/speaker.csv", "LEGACY_SPEAKER_CSV": "absent.csv",
            "LIBRARY_GROUP_METADATA_CACHE": "metadata/groups.json",
            "CARD_IDENTITY_CACHE": "metadata/identities.json",
            "SCENARIO_METADATA_CACHE": "metadata/titles.json",
            "MONITOR_STATE": "monitor/state.json",
        }.items():
            self.stack.enter_context(mock.patch.object(APP, name, self.root / relative))
        self.server = WorkshopHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(self.root)))
        self.server.workspace_identity = workspace_id(self.root)
        self.port = self.server.server_port
        self.base = f"http://127.0.0.1:{self.port}"
        self.stack.enter_context(mock.patch.object(APP, "PORT", self.port))
        self.stack.enter_context(mock.patch.object(APP, "BASE_URL", self.base))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.stack.close()

    def request(self, path, payload=None):
        client = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            data = None if payload is None else json.dumps(payload).encode()
            client.request("GET" if payload is None else "POST", path, data,
                           {"Content-Type": "application/json"} if data else {})
            response = client.getresponse()
            return response.status, response.read()
        finally:
            client.close()

    def test_four_blocked_remote_queries_do_not_block_page_save_or_progress(self):
        barrier = threading.Barrier(5)
        release = threading.Event()

        def stalled(*args):
            barrier.wait(timeout=5)
            release.wait(timeout=5)
            return {"storyTitle": "delayed"}

        with mock.patch.object(APP, "resolve_scenario_metadata", side_effect=stalled), \
                mock.patch.object(APP, "offline_export_relay", return_value={"jobs": []}), \
                ThreadPoolExecutor(max_workers=4) as pool:
            pending = [pool.submit(self.request, "/api/scenario-metadata?eventType=x&eventId=1") for _ in range(4)]
            try:
                barrier.wait(timeout=5)
                started = time.perf_counter()
                self.assertEqual(self.request("/api/scenario-metadata?eventType=x&eventId=2")[0], 503)
                self.assertEqual(self.request("/app.html")[0], 200)
                self.assertEqual(self.request("/api/offline-export/jobs")[0], 200)
                self.assertEqual(self.request("/api/save-export", {
                    "kind": "japanese", "eventType": "test", "eventId": "1", "content": "[]"
                })[0], 200)
                self.assertEqual(probe_existing_viewer(self.base, self.root), "same")
                elapsed = time.perf_counter() - started
                self.assertLess(elapsed, 2)
                self.assertTrue(all(not task.done() for task in pending))
                print(f"Blocked upstream: page + progress + save + health + overload response = {elapsed:.3f}s")
            finally:
                release.set()
            self.assertTrue(all(task.result()[0] == 200 for task in pending))
        self.assertEqual((self.root / "exports/japanese/test/1.json").read_text(), "[]")

    def test_identity_duplicate_start_and_foreign_workspace(self):
        self.assertEqual(probe_existing_viewer(self.base, self.root), "same")
        self.assertEqual(probe_existing_viewer(self.base, self.root / "other"), "different-workspace")
        with mock.patch.dict(os.environ, {"SSV_NO_BROWSER": "1"}), \
                mock.patch.object(APP.webbrowser, "open") as browser:
            self.assertEqual(APP.main(), 0)
            browser.assert_not_called()
        with mock.patch.object(APP, "PROJECT_ROOT", self.root / "other"), \
                mock.patch.object(APP.webbrowser, "open") as browser:
            self.assertEqual(APP.main(), 1)
            browser.assert_not_called()
        self.assertEqual(self.request("/api/health")[0], 200)

    def test_clean_shutdown_can_rebind_the_same_port(self):
        self.assertEqual(self.request("/api/health")[0], 200)
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.server = WorkshopHTTPServer(("127.0.0.1", self.port), partial(QuietHandler, directory=str(self.root)))
        self.server.workspace_identity = workspace_id(self.root)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.assertEqual(self.request("/api/health")[0], 200)

    def test_truncated_upload_is_rejected_without_saving(self):
        client = socket.create_connection(("127.0.0.1", self.port), timeout=3)
        client.sendall(b"POST /api/cache-resource?path=images/test.png HTTP/1.0\r\n"
                       b"Content-Length: 100\r\n\r\nabc")
        client.shutdown(socket.SHUT_WR)
        result = client.recv(4096)
        client.close()
        self.assertIn(b"400", result)
        self.assertFalse((self.root / "assets/images/test.png").exists())
        self.assertEqual(self.request("/api/health")[0], 200)

    def test_concurrent_writes_do_not_share_temporary_files_or_lose_speakers(self):
        target = self.root / "metadata/concurrent.json"
        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(lambda n: APP.atomic_write_text(target, json.dumps({"n": n, "text": "字" * 2048})), range(40)))
            list(pool.map(lambda n: APP.write_speaker_rows([{"name": f"speaker-{n}", "trans": f"译名{n}"}]), range(30)))
        self.assertIn(json.loads(target.read_text(encoding="utf-8"))["n"], range(40))
        self.assertEqual(len(APP.read_speaker_rows()), 30)
        self.assertEqual(list(self.root.rglob("*.tmp")), [])

    def test_rebuild_preserves_official_metadata_arriving_during_remote_query(self):
        def fetch_cards(*args):
            APP.persist_card_library_metadata("200202301", "【官方新名】", "1050020010", "official-game-api")
            return {"2002023": {"cardName": "旧镜像", "source": "datasite"}}, []
        with mock.patch.object(APP, "monitor_library_groups", return_value=({"2002023"}, {})), \
                mock.patch.object(APP, "read_monitor_state", return_value={"entries": {}}), \
                mock.patch.object(APP, "build_card_library_metadata", side_effect=fetch_cards), \
                mock.patch.object(APP, "build_activity_library_metadata", return_value=({}, [])), \
                mock.patch.object(APP, "refresh_scenario_title_metadata", return_value=0):
            value = APP.rebuild_scenario_library_metadata()
        self.assertEqual(value["cards"]["2002023"]["cardName"], "【官方新名】")
        self.assertEqual(value["cards"]["2002023"]["source"], "official-game-api")

    def test_total_clients_are_bounded_and_slots_recover(self):
        # Hold all slots with partial request headers; excess connections fail fast.
        clients = []
        try:
            for _ in range(self.server.max_clients):
                client = socket.create_connection(("127.0.0.1", self.port), timeout=3)
                client.sendall(b"GET /app.html HTTP/1.0\r\n")
                clients.append(client)
            deadline = time.monotonic() + 3
            while self.server.client_slots._value and time.monotonic() < deadline:
                time.sleep(0.01)
            self.assertEqual(self.request("/api/health")[0], 503)
        finally:
            for client in clients:
                client.close()
        deadline = time.monotonic() + 3
        while self.server.client_slots._value < self.server.max_clients and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertEqual(self.request("/api/health")[0], 200)

    def test_external_fetches_share_six_slots_and_release_on_failure(self):
        lock = threading.Lock()
        six_started = threading.Event()
        release = threading.Event()
        active = peak = 0

        @contextlib.contextmanager
        def fake_open(*args, **kwargs):
            nonlocal active, peak
            with lock:
                active += 1
                peak = max(peak, active)
                if active == 6:
                    six_started.set()
            try:
                release.wait(timeout=4)
                yield mock.Mock(read=lambda size: b'{"ok":true}')
            finally:
                with lock:
                    active -= 1

        with mock.patch.object(APP, "urlopen", side_effect=fake_open), ThreadPoolExecutor(max_workers=12) as pool:
            futures = [pool.submit(APP.request_public_json, "https://unused.invalid/") for _ in range(12)]
            try:
                self.assertTrue(six_started.wait(timeout=3))
                self.assertEqual(active, 6)
            finally:
                release.set()
            self.assertTrue(all(task.result()["ok"] for task in futures))
        self.assertEqual(peak, 6)
        self.assertEqual(active, 0)
        with mock.patch.object(APP, "urlopen", side_effect=OSError("simulated timeout")):
            with self.assertRaises(OSError):
                APP.request_public_json("https://unused.invalid/")
        self.assertEqual(APP.EXTERNAL_REQUEST_SLOTS._value, 6)


if __name__ == "__main__":
    unittest.main()
