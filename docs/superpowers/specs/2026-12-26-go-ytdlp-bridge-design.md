# Go uTLS bridge for yt-dlp

## Intent
Replace the Rust/wreq process that carries yt-dlp HTTP(S) requests with a Go process while retaining yt-dlp as the downloader. The immediate target is Termux Android ARMv7, with ARM64 and Linux x86-64 builds for the same protocol.

## Goals
- Keep the existing Python yt-dlp RequestHandler and local loopback protocol shape, while renaming the implementation from wreq to uTLS.
- Use Go net/http with refraction-networking/uTLS for HTTPS ClientHello compatibility and standard HTTP/2 handling.
- Keep certificate verification enabled and use the Go system trust roots by default.
- Preserve method, request-header, redirect, remote-status, final-URL, and incremental response-body behavior.
- Keep a hard 1 MiB request-body limit and 64 KiB header-metadata limit.
- Build independent binaries for Android ARMv7, Android ARM64, and Linux x86-64.
- Keep the existing CHIRU_WREQ_YTDLP environment switch working as a compatibility alias while introducing CHIRU_UTLS_YTDLP.

## Non-goals
- Do not change yt-dlp's extraction/downloading logic or add authentication bypasses.
- Do not change the separate experiments/wreq-armv7 probe; it is not the downloader bridge.
- Do not disable TLS verification, use untrusted certificates, or add proxy/fingerprint rotation.

## Approaches
1. Go net/http only: simplest and lowest dependency cost, but it changes the ClientHello behavior that the existing bridge intentionally configured.
2. Go net/http plus uTLS: preserves a browser-style ClientHello while retaining the standard Go HTTP client and streaming model. Selected because it is the closest Go replacement for the existing wreq/Chrome profile.
3. Keep Rust and only add Go build jobs: rejected because the explicit requirement is to replace the bridge implementation with Go.

## Design
The Go process binds only to 127.0.0.1 on an ephemeral port and prints READY followed by that port. Python starts it with a random 32-byte-or-longer token. The Python RequestHandler sends a POST to /request containing the token, a base64url target URL, method, and base64url JSON header pairs. The Go process validates all metadata, forwards the request with a uTLS-backed http.RoundTripper, and returns an HTTP 200 local envelope with X-Chiru-Remote-Status and X-Chiru-Final-URL headers while streaming the upstream body. Upstream transport errors become local HTTP 502 responses.

The uTLS dependency is pinned to a known v2 API revision that exposes utls.Transport and requires Go 1.27.3 or newer. The build workflow uses Go 1.27.5. Certificate verification remains enabled; redirects are limited to ten; proxies are not configured; compression is not auto-negotiated by the bridge unless explicitly requested in forwarded headers.

## Acceptance
- Go unit tests cover token checks, URL/method validation, malformed/oversized metadata, request size, header filtering/forwarding, redirects, status propagation, response streaming, and a verified TLS handshake.
- Python RequestHandler tests pass against yt-dlp 2026.12.12.
- Linux integration test starts the compiled Go binary and completes one local HTTP request through the bridge protocol.
- CI builds and verifies all three target architectures independently.
- No Rust Cargo crate or Rust bridge build/test job remains under experiments/wreq-ytdlp-bridge; the separate wreq-armv7 probe is unchanged.
