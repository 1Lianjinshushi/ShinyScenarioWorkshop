"""Bounded local HTTP concurrency, shared by source and portable launches."""
from __future__ import annotations

import hashlib
import json
import os
import socket
import sys
from functools import wraps
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import BoundedSemaphore
from urllib.parse import urlparse
from urllib.request import ProxyHandler, build_opener


SERVICE_ID = "shiny-scenario-workshop"
SLOW_ROUTES = frozenset({
    "/api/scenario-metadata", "/api/rebuild-scenario-library-labels",
    "/api/export-scenario-group", "/api/scenario-group-summary",
    "/api/fetch-card-resource", "/api/obs/probe",
})


def workspace_id(root: Path) -> str:
    return hashlib.sha256(os.path.normcase(str(root.resolve())).encode("utf-8")).hexdigest()


class WorkshopHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    # Do not allow two Windows servers to bind the same address via SO_REUSEADDR.
    allow_reuse_address = False
    request_queue_size = 64

    def __init__(self, address, handler, *, max_clients=24, slow_clients=4):
        self.client_slots = BoundedSemaphore(max_clients)
        self.slow_slots = BoundedSemaphore(slow_clients)
        self.max_clients = max_clients
        self.slow_clients = slow_clients
        super().__init__(address, handler)

    def server_bind(self):
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()

    def get_request(self):
        request, address = super().get_request()
        request.settimeout(30)
        return request, address

    def process_request(self, request, client_address):
        if not self.client_slots.acquire(blocking=False):
            # Never block the accept loop waiting for a busy worker.
            body = b'{"error":"Local server busy; please retry","retryable":true}\n'
            try:
                request.settimeout(0.05)
                request.sendall(
                    b"HTTP/1.0 503 Service Unavailable\r\n"
                    b"Content-Type: application/json; charset=utf-8\r\n"
                    b"Retry-After: 1\r\nConnection: close\r\nContent-Length: "
                    + str(len(body)).encode("ascii") + b"\r\n\r\n" + body
                )
            except OSError:
                pass
            finally:
                self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.client_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.client_slots.release()

    def handle_error(self, request, client_address):
        # Browser tab closes/cancelled downloads are normal, not server failures.
        if isinstance(sys.exc_info()[1], (ConnectionError, TimeoutError)):
            return
        super().handle_error(request, client_address)


def separate_slow_requests(method):
    """Reserve capacity for page files, saves and progress while upstream stalls."""
    @wraps(method)
    def dispatch(self):
        if urlparse(self.path).path not in SLOW_ROUTES:
            return method(self)
        if not self.server.slow_slots.acquire(blocking=False):
            self.close_connection = True
            self._send_json({
                "error": "远程查询繁忙，请稍后重试；本地保存与直出进度仍可使用。",
                "retryable": True,
            }, status=503)
            return
        try:
            return method(self)
        finally:
            self.server.slow_slots.release()
    return dispatch


def probe_existing_viewer(base_url: str, root: Path) -> str:
    """Identify the exact workspace, without proxying loopback or guessing by title."""
    opener = build_opener(ProxyHandler({}))
    try:
        with opener.open(base_url + "/api/health", timeout=3) as response:
            value = json.loads(response.read(8192))
        if value.get("service") != SERVICE_ID:
            return "other"
        return "same" if value.get("workspaceId") == workspace_id(root) else "different-workspace"
    except Exception:
        return "unverified"
