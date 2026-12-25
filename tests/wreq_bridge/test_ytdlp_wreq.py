import importlib.util
import io
import pathlib
import unittest

from yt_dlp.networking.common import Request, UnsupportedRequest, _REQUEST_HANDLERS


ROOT = pathlib.Path(__file__).resolve().parents[2]
ADAPTER_PATH = ROOT / "scripts" / "yt-dlp-wreq.py"
SPEC = importlib.util.spec_from_file_location("chiru_ytdlp_wreq", ADAPTER_PATH)
ADAPTER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ADAPTER)


class FakeLogger:
    def stdout(self, message):
        pass

    def error(self, message, is_error=False):
        pass


class FakeConnection:
    def __init__(self):
        self.closed = False

    def close(self):
        self.closed = True


class TestChiruWreqRequestHandler(unittest.TestCase):
    def setUp(self):
        self.handler = ADAPTER.ChiruWreqRH(
            logger=FakeLogger(),
            headers={},
            timeout=10,
            proxies={},
        )

    def test_handler_is_registered_before_ytdlp_builds_director(self):
        self.assertIs(_REQUEST_HANDLERS["ChiruWreq"], ADAPTER.ChiruWreqRH)

    def test_accepts_http_and_https(self):
        self.handler.validate(Request("http://example.com/resource"))
        self.handler.validate(Request("https://example.com/resource"))

    def test_rejects_non_http_scheme(self):
        with self.assertRaises(UnsupportedRequest):
            self.handler.validate(Request("ftp://example.com/resource"))

    def test_rejects_unsupported_methods(self):
        with self.assertRaises(UnsupportedRequest):
            self.handler.validate(Request("https://example.com/resource", method="TRACE"))

    def test_rejects_per_request_proxy_instead_of_ignoring_it(self):
        request = Request(
            "https://example.com/resource",
            proxies={"https": "http://127.0.0.1:8080"},
        )
        with self.assertRaises(UnsupportedRequest):
            self.handler.validate(request)

    def test_rejects_request_body_larger_than_one_mib(self):
        request = Request(
            "https://example.com/resource",
            data=b"x" * (ADAPTER.MAX_REQUEST_BODY + 1),
            method="POST",
        )
        with self.assertRaises(UnsupportedRequest):
            self.handler.validate(request)

    def test_response_body_reads_incrementally_and_closes_connection(self):
        raw = io.BytesIO(b"abcdef")
        connection = FakeConnection()
        body = ADAPTER.BridgeResponseBody(raw, connection)

        self.assertEqual(body.read(2), b"ab")
        self.assertEqual(body.read(2), b"cd")
        self.assertEqual(body.read(), b"ef")
        body.close()
        self.assertTrue(raw.closed)
        self.assertTrue(connection.closed)


if __name__ == "__main__":
    unittest.main()
