import base64
import http.client
import json
import os
import pathlib
import secrets
import selectors
import subprocess
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


BRIDGE_BINARY_VALUE = os.environ.get(
    "CHIRU_UTLS_BRIDGE_BIN",
    os.environ.get("CHIRU_WREQ_BRIDGE_BIN", ""),
).strip()
BRIDGE_BINARY = pathlib.Path(BRIDGE_BINARY_VALUE) if BRIDGE_BINARY_VALUE else None


class UpstreamHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"go-utls-bridge-integration-ok"
        self.send_response(206)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Integration-Response", "go")
        self.send_header("X-Integration-Received", self.headers.get("X-Bridge-Integration", ""))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format_string, *args):
        pass


@unittest.skipUnless(BRIDGE_BINARY, "set CHIRU_UTLS_BRIDGE_BIN to run binary integration")
class TestGoBridgeIntegration(unittest.TestCase):
    def setUp(self):
        if BRIDGE_BINARY is None or not BRIDGE_BINARY.is_file() or not os.access(BRIDGE_BINARY, os.X_OK):
            self.fail(f"Go bridge binary is missing or not executable: {BRIDGE_BINARY}")

        self.upstream = ThreadingHTTPServer(("127.0.0.1", 0), UpstreamHandler)
        self.upstream_thread = threading.Thread(
            target=self.upstream.serve_forever,
            daemon=True,
        )
        self.upstream_thread.start()

        self.token = secrets.token_urlsafe(32)
        bridge_env = os.environ.copy()
        bridge_env["CHIRU_WREQ_TOKEN"] = self.token
        self.process = subprocess.Popen(
            [str(BRIDGE_BINARY)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            bufsize=1,
            env=bridge_env,
        )
        with selectors.DefaultSelector() as selector:
            selector.register(self.process.stdout, selectors.EVENT_READ)
            if not selector.select(timeout=10):
                self.fail("Go bridge did not print its READY line within 10 seconds")
            ready_line = self.process.stdout.readline().strip()

        self.assertRegex(ready_line, r"^READY [1-9][0-9]*$")
        self.port = int(ready_line.split()[1])

    def tearDown(self):
        if hasattr(self, "process") and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        if hasattr(self, "upstream"):
            self.upstream.shutdown()
            self.upstream.server_close()
        if hasattr(self, "upstream_thread"):
            self.upstream_thread.join(timeout=2)

    def test_forwards_public_http_request_and_stream_response(self):
        target = f"http://127.0.0.1:{self.upstream.server_port}/media"
        target_url = base64.urlsafe_b64encode(target.encode()).decode().rstrip("=")
        header_json = json.dumps(
            [["X-Bridge-Integration", "python-to-go"]],
            separators=(",", ":"),
        ).encode()
        target_headers = base64.urlsafe_b64encode(header_json).decode().rstrip("=")

        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            connection.request(
                "POST",
                "/request",
                body=b"",
                headers={
                    "X-Chiru-Token": self.token,
                    "X-Chiru-Target-URL": target_url,
                    "X-Chiru-Target-Method": "GET",
                    "X-Chiru-Target-Headers": target_headers,
                },
            )
            response = connection.getresponse()
            self.assertEqual(response.status, 200)
            self.assertEqual(response.getheader("X-Chiru-Remote-Status"), "206")
            self.assertEqual(response.getheader("X-Chiru-Final-URL"), target)
            self.assertEqual(response.getheader("X-Integration-Response"), "go")
            self.assertEqual(response.getheader("X-Integration-Received"), "python-to-go")
            self.assertEqual(response.read(), b"go-utls-bridge-integration-ok")
        finally:
            connection.close()


if __name__ == "__main__":
    unittest.main()
