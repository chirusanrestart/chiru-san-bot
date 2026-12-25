# Wreq yt-dlp Bridge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an opt-in Rust wreq transport for supported yt-dlp HTTP requests while preserving yt-dlp extraction and the current Chiru downloader defaults.

**Architecture:** A Python wrapper registers a yt-dlp RequestHandler and starts a loopback Rust bridge. The Rust process forwards validated HTTP/HTTPS requests through wreq and streams response bytes to the Python client. The main Node downloader uses this wrapper only when the opt-in environment flag is set.

**Tech Stack:** Rust stable, Tokio, Axum, wreq 0.16.5, wreq-util 0.2.1, Python 3, yt-dlp 2026.12.12, Node.js ESM, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-25-wreq-ytdlp-bridge-design.md`

## Global Constraints

- Base branch: `feat/chiru-media-engine-go`; work branch: `test/wreq-ytdlp-bridge`.
- `CHIRU_WREQ_YTDLP` defaults off; no existing provider order or output behavior changes.
- Pin `wreq = "=0.16.5"`, `wreq-util = "=0.2.1"`, and test against `yt-dlp==2026.12.12`.
- Rust bridge binds only to `127.0.0.1` and requires a per-process random bearer token.
- Only HTTP/HTTPS targets; max request body 1 MiB; no custom proxy support in this phase.
- Media response bodies must stream and must not be fully buffered.
- No changes to `src/services/youtubeDownload.js` in this phase.
- Do not merge the branch or activate the feature by default.

## Review Focus

- Local bridge requests without the per-run token must be rejected.
- Invalid schemes, malformed URLs, unsupported methods, and oversized request bodies must be rejected before outbound requests.
- Large remote response bodies must stream in bounded chunks rather than accumulate in memory.
- Redirect and HTTP error responses must preserve yt-dlp's expected response semantics.
- Missing/incompatible yt-dlp or missing bridge binary must fail clearly without silently retrying an already-started remote download.

---

### Task 1: Python RequestHandler adapter

**Files:**
- Create: `scripts/yt-dlp-wreq.py`
- Create: `tests/wreq_bridge/test_ytdlp_wreq.py`
- Create: `tests/wreq_bridge/__init__.py`
- Create: `.github/workflows/wreq-ytdlp-bridge.yml`

**Interfaces:**
- `ChiruWreqRH` implements yt-dlp's `RequestHandler` contract and supports only `http` / `https`.
- The adapter uses `CHIRU_WREQ_BRIDGE_PORT` and `CHIRU_WREQ_TOKEN` internally; it does not expose an unauthenticated local endpoint.
- The wrapper checks for the exact CI-tested yt-dlp version before launching yt-dlp.

- [ ] Write tests for handler registration, supported schemes, allowed methods, request-body size limits, and unsupported proxy settings.
- [ ] Run `python -m unittest tests.wreq_bridge.test_ytdlp_wreq -v` and confirm the new adapter tests fail because the module/handler is absent.
- [ ] Implement the Python RequestHandler and a streaming file-like response wrapper using Python's standard library.
- [ ] Run the focused unittest suite and confirm it passes.
- [ ] Commit the Python adapter, tests, and workflow test setup.

### Task 2: Rust wreq bridge

**Files:**
- Create: `experiments/wreq-ytdlp-bridge/Cargo.toml`
- Create: `experiments/wreq-ytdlp-bridge/src/main.rs`
- Create: `experiments/wreq-ytdlp-bridge/src/lib.rs`
- Create: `experiments/wreq-ytdlp-bridge/tests/bridge_http.rs`

**Interfaces:**
- The process binds an ephemeral TCP port on `127.0.0.1`, prints exactly one startup line `READY <port>`, and reads its authentication token from `CHIRU_WREQ_TOKEN`.
- The authenticated `POST /request` endpoint accepts target URL, method, headers, and at most 1 MiB of request data.
- The remote response uses a streamed Axum body backed by wreq's response byte stream.

- [ ] Write tests for missing/wrong token, invalid URL/method, status/header forwarding, redirects, and streamed response chunks.
- [ ] Run `cargo test --manifest-path experiments/wreq-ytdlp-bridge/Cargo.toml` and confirm the bridge tests fail because the crate/handlers are absent.
- [ ] Implement the authenticated local server with a reusable wreq client, `Chrome147` emulation, bounded request body, and streamed response.
- [ ] Run the Rust unit/integration tests and verify the response body is not buffered as one complete byte vector.
- [ ] Commit the Rust bridge and Cargo.lock.

### Task 3: Opt-in Chiru integration

**Files:**
- Modify: `src/services/downloader.js`
- Create: `tests/wreqYtdlpRunner.test.js`
- Modify: `.env.example` (only if the file exists on the base branch)

**Interfaces:**
- Existing behavior remains `spawn("yt-dlp", args)` unless `CHIRU_WREQ_YTDLP=1`.
- In opt-in mode, the only command change is to invoke `python3 scripts/yt-dlp-wreq.py` with the existing yt-dlp arguments.
- The existing API/TikWM fallback order, queue, URL validation, metadata parsing, and output path stay unchanged.

- [ ] Write a focused test that confirms the default launch is unchanged and the opt-in launch selects the Python wrapper.
- [ ] Run the focused Node test and confirm it fails before implementation.
- [ ] Add the opt-in command selection to the local yt-dlp launch path only.
- [ ] Run the focused Node test plus the existing syntax check.
- [ ] Commit the opt-in Node integration.

### Task 4: Android builds and Termux installation

**Files:**
- Modify: `.github/workflows/rust-android.yml`
- Modify: `scripts/install-whatsmeow-termux.sh`

**Interfaces:**
- The Rust workflow builds `chiru-wreq-bridge-android-armv7`, `chiru-wreq-bridge-android-arm64`, and a Linux host test binary from the new crate.
- Published release assets include SHA-256 checksums; the installer selects the matching Android bridge asset and installs it under `experiments/wreq-ytdlp-bridge/dist/`.
- Installation does not enable `CHIRU_WREQ_YTDLP`.

- [ ] Add the build matrix and executable architecture checks.
- [ ] Add CI integration tests that start the Linux bridge and run the Python adapter against a local mock HTTP server.
- [ ] Add checksum-verified bridge asset installation without changing existing artifact names or install destinations.
- [ ] Run the complete Python, Rust, Node syntax, and existing targeted test commands.
- [ ] Commit workflow and installer changes.

### Final verification

- [ ] Re-read the spec and compare every goal/non-goal against the branch diff.
- [ ] Run all new tests and the repository's available full test command in CI.
- [ ] Inspect the complete diff for unintended changes to provider order, default environment behavior, playlist downloads, and unrelated files.
- [ ] Perform a self-review using the Superpowers code-review checklist because no independent subagent tool is available in this session.
- [ ] Open a draft PR against `feat/chiru-media-engine-go`; do not merge it.
- [ ] Report CI status separately from the required on-device A10s test.
