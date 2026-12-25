# Chiru Wreq bridge for yt-dlp

## Intent

Add an experimental HTTP backend for the existing yt-dlp extraction pipeline on Android ARMv7. yt-dlp keeps its extractors, format selection, metadata handling, and file download flow. A Python adapter registers a custom yt-dlp RequestHandler; a small Rust process receives requests over loopback and sends them through wreq.

The immediate goal is a reproducible, opt-in proof that the bridge can handle the HTTP request shapes used by yt-dlp while streaming response bodies. It is not a claim that curl_cffi has already been replaced or that real TikTok/Instagram extraction works on the device.

## Goals

- Build a Rust bridge for Android ARMv7 and ARM64, plus a Linux host target for integration tests.
- Use pinned `wreq = 0.16.5` with `prefix-symbols` and streaming support, and `wreq-util = 0.2.1`.
- Use the `Chrome147` emulation profile supplied by wreq-util 0.2.1 for this initial test.
- Register a Python `RequestHandler` before calling `yt_dlp.main()`, so the existing yt-dlp extractors continue to run.
- Stream remote response bytes through the local bridge; never buffer a complete media response in RAM.
- Bind the bridge only to `127.0.0.1`, use a per-process random bearer token, and accept only HTTP/HTTPS target URLs.
- Keep the feature disabled unless `CHIRU_WREQ_YTDLP=1` is set.
- Preserve the existing API/TikWM/yt-dlp provider order and current default behavior.

## Non-goals

- Do not change the default downloader behavior or activate the bridge automatically.
- Do not merge this branch into the Mega PR or `main`.
- Do not remove curl_cffi or claim full parity with it.
- Do not change extractors, scrape private resources, bypass login/access restrictions, DRM, or rate limits.
- Do not change the playlist-specific yt-dlp path in `src/services/youtubeDownload.js` in this first phase.
- Do not add proxy, WebSocket, client-certificate, or arbitrary large request-upload support until each is implemented and tested.

## Approaches considered

1. **Write a standalone Rust downloader.** Rejected for this phase because it would require replacing or reimplementing yt-dlp extractors and format selection.
2. **Register a Rust-backed Python RequestHandler inside yt-dlp.** Chosen because yt-dlp exposes a RequestHandler registry used when constructing its RequestDirector. This retains yt-dlp extraction and download orchestration while replacing the HTTP transport for supported requests.
3. **Use an HTTP CONNECT tunnel.** Rejected because CONNECT would leave TLS negotiation to yt-dlp's existing HTTP client and would not make wreq the TLS transport.

## Design

The wrapper script starts the Rust bridge with an ephemeral loopback port and a cryptographically random token. It registers `ChiruWreqRH` and a handler preference before invoking yt-dlp. The handler sends request metadata and a bounded request body to the local process. The Rust process validates the token, URL scheme, method, and request size, then creates the remote request using a reusable wreq client. Response headers/status are passed back, and the response body remains streamed.

The first version supports HTTP and HTTPS requests with no per-request proxy, no more than 1 MiB of request-body data, and the common browser-download methods. Unsupported requests must be rejected during handler validation so yt-dlp can select another registered handler. Network failures after a request is sent are surfaced as errors and must not trigger an automatic second download.

The Node downloader invokes the wrapper only when `CHIRU_WREQ_YTDLP=1`. The existing provider sequence, URL validation, download queue, output format, and metadata parsing remain unchanged. The Termux installer downloads the bridge binary only after the workflow publishes a checksum-verified artifact for the exact tested commit; it does not enable the option automatically.

## Compatibility and verification

- CI pins `yt-dlp==2026.12.12` for adapter tests. The wrapper checks the installed yt-dlp version and refuses to start the experimental path if the runtime differs from the version tested in CI.
- Rust dependencies are locked in the bridge crate.
- Tests cover registration, unsupported request validation, method/header forwarding, authentication, HTTP error statuses, redirects, and streamed response bodies.
- CI compiles Linux, Android ARMv7, and Android ARM64 binaries and checks ELF architecture and SHA-256.
- Final device acceptance still requires installing the artifact and testing on the actual Samsung A10s; CI cannot prove device runtime compatibility.
