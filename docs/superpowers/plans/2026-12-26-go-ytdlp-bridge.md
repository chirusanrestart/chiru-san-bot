# Go uTLS yt-dlp bridge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Replace the Rust/wreq yt-dlp bridge with a Go/uTLS executable and keep the downloader's existing entry point compatible.

**Architecture:** Keep yt-dlp's Python RequestHandler and its loopback POST protocol. Implement the local HTTP bridge in Go using net/http and refraction-networking/uTLS, then build separate Android ARMv7, Android ARM64, and Linux x86-64 binaries in GitHub Actions.

**Tech Stack:** Go 1.27.5, net/http, refraction-networking/uTLS v1.8.3-0.20261103004021-16cb1facd1ff, Python 3.12, yt-dlp 2026.12.12, GitHub Actions.

**Spec:** docs/superpowers/specs/2026-12-26-go-ytdlp-bridge-design.md

## Global Constraints
- Bind the bridge only to 127.0.0.1 and use a random shared token with at least 32 characters.
- Accept only absolute HTTP/HTTPS target URLs and the existing supported HTTP methods.
- Preserve a 1 MiB request-body limit and 64 KiB encoded/decoded header metadata limit.
- TLS verification must remain enabled; do not add proxy support or credential bypasses.
- Stream response bodies instead of buffering media files in memory.
- Preserve CHIRU_WREQ_YTDLP as a backward-compatible alias for CHIRU_UTLS_YTDLP.
- Keep the separate experiments/wreq-armv7 probe unchanged.
- Build architecture jobs independently with fail-fast disabled and cached Go modules.

## Review Focus
- A malformed base64url header block must return 400 without panicking.
- A Connection header that nominates another hop-by-hop header must not forward that nominated header.
- A redirect loop must stop after ten redirects.
- An upstream 4xx/5xx must preserve the remote status in X-Chiru-Remote-Status even though the local envelope is 200.
- An untrusted TLS certificate must fail; a trusted test certificate must succeed.

---

### Task 1: Go bridge protocol and transport

**Files:**
- Create: experiments/wreq-ytdlp-bridge/go.mod
- Create: experiments/wreq-ytdlp-bridge/bridge_test.go
- Create: experiments/wreq-ytdlp-bridge/bridge.go
- Create: experiments/wreq-ytdlp-bridge/main.go

**Interfaces:**
- Produces: newBridgeHandler(token string, client *http.Client) http.Handler
- Produces: newUpstreamClient(config *tls.Config) (*http.Client, error)
- Produces: run() error

- [ ] Write tests first for token validation, metadata validation, body limit, safe header forwarding, status/redirect handling, streamed response, and TLS verification.
- [ ] Run go test ./... and verify the missing implementation causes the expected build/test failure.
- [ ] Implement the bridge with strict request validation and streaming.
- [ ] Run gofmt and go test ./...; add an httptest TLS server test using a trusted in-memory root pool.
- [ ] Run go vet ./....

### Task 2: yt-dlp adapter and selector migration

**Files:**
- Create: scripts/yt-dlp-utls.py
- Create: tests/utls_bridge/test_ytdlp_utls.py
- Modify: src/services/ytdlpCommand.js
- Delete: scripts/yt-dlp-wreq.py
- Delete: tests/wreq_bridge/test_ytdlp_wreq.py

**Interfaces:**
- Consumes: new Go binary path experiments/wreq-ytdlp-bridge/dist/chiru-utls-bridge
- Consumes: existing localhost /request protocol and READY <port> line
- Preserves: CHIRU_WREQ_TOKEN and CHIRU_WREQ_BRIDGE_PORT for process compatibility

- [ ] Copy and rename the RequestHandler, update messages and executable path to uTLS.
- [ ] Support CHIRU_UTLS_YTDLP=1 and retain CHIRU_WREQ_YTDLP=1 as a compatibility alias.
- [ ] Update Python tests for registration, accepted/rejected options, TLS verification, and response streaming.
- [ ] Run Python adapter tests against yt-dlp 2026.12.12.

### Task 3: CI, integration, and Rust bridge removal

**Files:**
- Create: .github/workflows/go-ytdlp-bridge.yml
- Create: tests/utls_bridge/test_bridge_integration.py
- Delete: .github/workflows/wreq-ytdlp-bridge.yml
- Delete: experiments/wreq-ytdlp-bridge/Cargo.toml
- Delete: experiments/wreq-ytdlp-bridge/src/lib.rs
- Delete: experiments/wreq-ytdlp-bridge/src/main.rs
- Delete: experiments/wreq-ytdlp-bridge/tests/bridge_http.rs

- [ ] Add Go unit test/vet job and independent matrix builds for linux/amd64, android/arm GOARM=7, and android/arm64.
- [ ] Add a Linux integration test that starts the compiled binary and exercises the loopback protocol against a local HTTP test server.
- [ ] Upload each architecture artifact as soon as its build completes; publish the checksum-verified release only after all jobs pass.
- [ ] Remove only the Rust bridge crate and its Rust workflow; leave experiments/wreq-armv7 untouched.
- [ ] Run the full Go and Python test commands in CI and inspect the exact run results.
