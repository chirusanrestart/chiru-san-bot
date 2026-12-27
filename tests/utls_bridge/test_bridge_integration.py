import http.server
import os
import pathlib
import selectors
import subprocess
import threading
import time
import unittest

from yt_dlp.networking.common import Request
from yt_dlp.networking.exceptions import HTTPError

from test_ytdlp_utls import ADAPTER, FakeLogger


TOKEN = "integration-test-token-with-at-least-32-chars"


class MockUpstreamHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        if self.path == "/redirect":
            self.send_response(302)
            self.send_header("Location", "/payload")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        if self.path == "/error":
            payload = b"rate limited"
            self.send_response(429)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return

        if self.path == "/payload":
            payload = b"payload"
            self.send_response(200)
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("X-Upstream-Marker", "response-header")
            self.end_headers()
            self.wfile.write(payload)
            return

        if self.path == "/stream":
            self.send_response(200)
            self.send_header("Content-Length", "6")
            self.end_headers()
            self.wfile.write(b"abc")
            self.wfile.flush()
            time.sleep(0.5)
            self.wfile.write(b"def")
            self.wfile.flush()
            return

        self.send_error(404)

    def log_message(self, _format, *_args):
        pass


class TestPythonGoBridgeIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        root = pathlib.Path(__file__).resolve().parents[2]
        binary = pathlib.Path(os.environ.get(
            "CHIRU_UTLS_BRIDGE_BIN",
            os.environ.get(
                "CHIRU_WREQ_BRIDGE_BIN",
                root / "experiments" / "wreq-ytdlp-bridge" / "dist" / "chiru-utls-bridge",
            ),
        ))
        if not binary.is_file() or not os.access(binary, os.X_OK):
            raise unittest.SkipTest("Go uTLS bridge binary was not built in this test environment")

        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), MockUpstreamHandler)
        cls.server_thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.server_thread.start()
        cls.base_url = f"http://127.0.0.1:{cls.server.server_port}"

        bridge_env = os.environ.copy()
        bridge_env["CHIRU_WREQ_TOKEN"] = TOKEN
        cls.bridge = subprocess.Popen(
            [str(binary)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
            env=bridge_env,
        )
        with selectors.DefaultSelector() as selector:
            selector.register(cls.bridge.stdout, selectors.EVENT_READ)
            if not selector.select(timeout=10):
                cls.bridge.kill()
                cls.bridge.wait()
                raise RuntimeError("Go uTLS bridge did not become ready within 10 seconds")
            ready_line = cls.bridge.stdout.readline().strip()

        if not ready_line.startswith("READY "):
            stderr = cls.bridge.stderr.read(4096)
            cls.bridge.kill()
            cls.bridge.wait()
            raise RuntimeError(f"Go uTLS bridge failed to start: {ready_line}; {stderr}")

        cls.port = int(ready_line.split(maxsplit=1)[1])
        cls.previous_port = os.environ.get("CHIRU_WREQ_BRIDGE_PORT")
        cls.previous_token = os.environ.get("CHIRU_WREQ_TOKEN")
        os.environ["CHIRU_WREQ_BRIDGE_PORT"] = str(cls.port)
        os.environ["CHIRU_WREQ_TOKEN"] = TOKEN

    @classmethod
    def tearDownClass(cls):
        if hasattr(cls, "previous_port"):
            if cls.previous_port is None:
                os.environ.pop("CHIRU_WREQ_BRIDGE_PORT", None)
            else:
                os.environ["CHIRU_WREQ_BRIDGE_PORT"] = cls.previous_port
            if cls.previous_token is None:
                os.environ.pop("CHIRU_WREQ_TOKEN", None)
            else:
                os.environ["CHIRU_WREQ_TOKEN"] = cls.previous_token

        if hasattr(cls, "bridge"):
            cls.bridge.terminate()
            try:
                cls.bridge.wait(timeout=5)
            except subprocess.TimeoutExpired:
                cls.bridge.kill()
                cls.bridge.wait()

        if hasattr(cls, "server"):
            cls.server.shutdown()
            cls.server.server_close()
            cls.server_thread.join(timeout=5)

    def make_handler(self):
        return ADAPTER.ChiruUTLSRH(
            logger=FakeLogger(),
            headers={},
            timeout=10,
            proxies={},
        )

    def test_forwards_response_headers_and_body(self):
        response = self.make_handler().send(Request(f"{self.base_url}/payload"))
        try:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.headers.get("X-Upstream-Marker"), "response-header")
            self.assertEqual(response.read(), b"payload")
        finally:
            response.close()

    def test_follows_redirect_and_returns_final_url(self):
        response = self.make_handler().send(Request(f"{self.base_url}/redirect"))
        try:
            self.assertEqual(response.status, 200)
            self.assertTrue(response.url.endswith("/payload"), response.url)
            self.assertEqual(response.read(), b"payload")
        finally:
            response.close()

    def test_surfaces_upstream_http_status(self):
        with self.assertRaises(HTTPError) as caught:
            self.make_handler().send(Request(f"{self.base_url}/error"))
        self.assertEqual(caught.exception.response.status, 429)
        caught.exception.close()

    def test_response_body_is_read_incrementally(self):
        response = self.make_handler().send(Request(f"{self.base_url}/stream"))
        try:
            started = time.monotonic()
            self.assertEqual(response.read(3), b"abc")
            self.assertLess(time.monotonic() - started, 0.35)
            self.assertEqual(response.read(), b"def")
        finally:
            response.close()


if __name__ == "__main__":
    unittest.main()
