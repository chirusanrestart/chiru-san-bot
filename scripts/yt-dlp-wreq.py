#!/usr/bin/env python3
"""Experimental yt-dlp HTTP backend powered by the Go + uTLS bridge."""

from __future__ import annotations

import base64
import http.client
import io
import json
import os
import pathlib
import platform
import secrets
import selectors
import subprocess
import sys
import urllib.request

try:
    import yt_dlp
    from yt_dlp.version import __version__ as YTDLP_VERSION
    from yt_dlp.networking.common import (
        RequestHandler,
        Response,
        register_preference,
        register_rh,
    )
    from yt_dlp.networking.exceptions import HTTPError, TransportError, UnsupportedRequest
except ImportError as error:
    print(f"[Chiru Go uTLS] yt-dlp Python package unavailable: {error}", file=sys.stderr)
    raise SystemExit(86)


SUPPORTED_YTDLP_VERSION = "2026.12.12"
MAX_REQUEST_BODY = 1 << 20
SUPPORTED_METHODS = frozenset({"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"})
HOP_BY_HOP_HEADERS = frozenset({
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
})
ROOT = pathlib.Path(__file__).resolve().parents[1]
_MACHINE = platform.machine().lower()
if _MACHINE in {"armv7l", "armv8l", "arm"}:
    _BRIDGE_TARGET = "android-armv7"
elif _MACHINE in {"aarch64", "arm64"}:
    _BRIDGE_TARGET = "android-arm64"
elif _MACHINE in {"x86_64", "amd64"}:
    _BRIDGE_TARGET = "linux-amd64"
else:
    _BRIDGE_TARGET = "unknown"
DEFAULT_BRIDGE_BINARY = (
    ROOT / "experiments" / "go-utls-ytdlp-bridge" / "dist"
    / f"chiru-http-bridge-{_BRIDGE_TARGET}"
)


def _encode_header_value(value: str) -> str:
    return base64.urlsafe_b64encode(value.encode("utf-8")).decode("ascii").rstrip("=")


def _encode_headers(headers: dict[str, str]) -> str:
    packed = json.dumps(list(headers.items()), separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(packed).decode("ascii").rstrip("=")


class BridgeResponseBody(io.RawIOBase):
    """File-like response body that keeps its local HTTP connection alive."""

    def __init__(self, response, connection):
        super().__init__()
        self._response = response
        self._connection = connection

    def readable(self):
        return True

    def read(self, size=-1):
        if self.closed:
            return b""
        try:
            data = self._response.read(size)
            if not data:
                self.close()
            return data
        except Exception:
            self.close()
            raise

    def close(self):
        if self.closed:
            return
        try:
            self._response.close()
        finally:
            self._connection.close()
            super().close()


class _CookieResponse:
    """Small urllib response view used by CookieJar.extract_cookies."""

    def __init__(self, response, url):
        self._response = response
        self._url = url

    def info(self):
        return self._response.headers

    def geturl(self):
        return self._url


@register_rh
class ChiruWreqRH(RequestHandler):
    _SUPPORTED_URL_SCHEMES = ("http", "https")
    _SUPPORTED_PROXY_SCHEMES = ()
    _SUPPORTED_FEATURES = ()
    RH_NAME = "Chiru wreq"

    def _check_extensions(self, extensions):
        super()._check_extensions(extensions)
        extensions.pop("cookiejar", None)
        extensions.pop("timeout", None)
        extensions.pop("keep_header_casing", None)
        legacy_ssl = extensions.pop("legacy_ssl", None)
        if legacy_ssl:
            raise UnsupportedRequest("Legacy SSL mode is not supported by the wreq bridge")

    def _validate(self, request):
        super()._validate(request)
        if not self.verify:
            raise UnsupportedRequest("Disabling TLS certificate verification is not supported by Chiru wreq")
        if self.legacy_ssl_support:
            raise UnsupportedRequest("Legacy SSL configuration is not supported by Chiru wreq")
        if self.source_address:
            raise UnsupportedRequest("Source-address binding is not supported by Chiru wreq")
        if self._client_cert:
            raise UnsupportedRequest("Client certificates are not supported by Chiru wreq")
        if self.prefer_system_certs:
            raise UnsupportedRequest("System certificate preference is not supported by Chiru wreq")
        if request.method not in SUPPORTED_METHODS:
            raise UnsupportedRequest(f"HTTP method is not supported by Chiru wreq: {request.method}")
        if request.data is not None and not isinstance(request.data, bytes):
            raise UnsupportedRequest("Chiru wreq currently supports byte request bodies only")
        if isinstance(request.data, bytes) and len(request.data) > MAX_REQUEST_BODY:
            raise UnsupportedRequest("Request body exceeds the 1 MiB Chiru wreq limit")

    def _send(self, request):
        port = os.environ.get("CHIRU_WREQ_BRIDGE_PORT")
        token = os.environ.get("CHIRU_WREQ_TOKEN")
        if not port or not token:
            raise TransportError(cause=RuntimeError("Chiru wreq bridge is not initialized"))

        headers = self._get_headers(request)
        cookiejar = self._get_cookiejar(request)
        cookie_request = urllib.request.Request(request.url, method=request.method)
        cookiejar.add_cookie_header(cookie_request)
        if not any(name.lower() == "cookie" for name in headers):
            cookie_value = cookie_request.get_header("Cookie")
            if cookie_value:
                headers["Cookie"] = cookie_value

        forwarded_headers = {
            name: value
            for name, value in headers.items()
            if name.lower() not in HOP_BY_HOP_HEADERS
            and name.lower() not in {"host", "content-length"}
        }
        local_headers = {
            "X-Chiru-Token": token,
            "X-Chiru-Target-URL": _encode_header_value(request.url),
            "X-Chiru-Target-Method": request.method,
            "X-Chiru-Target-Headers": _encode_headers(forwarded_headers),
            "Content-Type": "application/octet-stream",
        }
        timeout = self._calculate_timeout(request)
        connection = http.client.HTTPConnection("127.0.0.1", int(port), timeout=timeout)

        try:
            connection.request("POST", "/request", body=request.data or b"", headers=local_headers)
            local_response = connection.getresponse()
            if local_response.status != 200:
                message = local_response.read(4096).decode("utf-8", errors="replace")
                connection.close()
                raise TransportError(cause=RuntimeError(
                    f"Local wreq bridge returned HTTP {local_response.status}: {message}"
                ))

            final_url = local_response.getheader("X-Chiru-Final-URL") or request.url
            clean_headers = [
                (name, value)
                for name, value in local_response.getheaders()
                if name.lower() != "x-chiru-final-url"
            ]
            headers_message = http.client.HTTPMessage()
            for name, value in clean_headers:
                headers_message.add_header(name, value)

            cookie_response = _CookieResponse(local_response, final_url)
            cookiejar.extract_cookies(cookie_response, cookie_request)

            body = BridgeResponseBody(local_response, connection)
            response = Response(
                fp=body,
                url=final_url,
                headers=headers_message,
                status=int(local_response.getheader("X-Chiru-Remote-Status", "200")),
                reason=local_response.getheader("X-Chiru-Remote-Reason"),
            )
            if not 200 <= response.status < 300:
                raise HTTPError(response)
            return response
        except (HTTPError, TransportError):
            raise
        except (OSError, http.client.HTTPException, ValueError) as error:
            connection.close()
            raise TransportError(cause=error) from error


@register_preference(ChiruWreqRH)
def chiru_wreq_preference(handler, request):
    return 100


def _stop_bridge(process):
    if process is None or process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def main(argv=None):
    if YTDLP_VERSION != SUPPORTED_YTDLP_VERSION:
        print(
            f"[Chiru wreq] This experimental adapter is tested with yt-dlp "
            f"{SUPPORTED_YTDLP_VERSION}; found {YTDLP_VERSION}. "
            "Run yt-dlp normally or install the tested version.",
            file=sys.stderr,
        )
        return 86

    binary = pathlib.Path(
        os.environ.get("CHIRU_WREQ_BRIDGE_BIN", str(DEFAULT_BRIDGE_BINARY))
    )
    if not binary.is_file() or not os.access(binary, os.X_OK):
        print(f"[Chiru wreq] Bridge executable is missing or not executable: {binary}", file=sys.stderr)
        return 86

    token = secrets.token_urlsafe(32)
    bridge_env = os.environ.copy()
    bridge_env["CHIRU_WREQ_TOKEN"] = token
    process = None

    try:
        process = subprocess.Popen(
            [str(binary)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=None,
            text=True,
            bufsize=1,
            env=bridge_env,
        )
        with selectors.DefaultSelector() as selector:
            selector.register(process.stdout, selectors.EVENT_READ)
            if not selector.select(timeout=10):
                raise TimeoutError("Timed out waiting for the local bridge to become ready")
            ready_line = process.stdout.readline().strip()
        if not ready_line.startswith("READY "):
            raise RuntimeError(f"Bridge did not become ready: {ready_line or 'no startup message'}")
        port = int(ready_line.split(maxsplit=1)[1])
        if not 1 <= port <= 65535:
            raise RuntimeError(f"Bridge returned an invalid port: {port}")

        previous_port = os.environ.get("CHIRU_WREQ_BRIDGE_PORT")
        previous_token = os.environ.get("CHIRU_WREQ_TOKEN")
        previous_argv = sys.argv
        os.environ["CHIRU_WREQ_BRIDGE_PORT"] = str(port)
        os.environ["CHIRU_WREQ_TOKEN"] = token
        sys.argv = ["yt-dlp", *(sys.argv[1:] if argv is None else argv)]
        try:
            try:
                result = yt_dlp.main()
                return int(result or 0)
            except SystemExit as exit_error:
                return int(exit_error.code or 0)
        finally:
            sys.argv = previous_argv
            if previous_port is None:
                os.environ.pop("CHIRU_WREQ_BRIDGE_PORT", None)
            else:
                os.environ["CHIRU_WREQ_BRIDGE_PORT"] = previous_port
            if previous_token is None:
                os.environ.pop("CHIRU_WREQ_TOKEN", None)
            else:
                os.environ["CHIRU_WREQ_TOKEN"] = previous_token
    except (OSError, ValueError, RuntimeError) as error:
        print(f"[Chiru wreq] Cannot start local bridge: {error}", file=sys.stderr)
        return 1
    finally:
        _stop_bridge(process)


if __name__ == "__main__":
    raise SystemExit(main())
