# Chiru Media Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a small Go media helper and use it for static sticker WebP creation and `.toimg`, while retaining FFmpeg fallback and all animated/audio/video behavior.

**Architecture:** A separate `media-engine/` Go module wraps pure-Go image decoders, `gen2brain/vpx` WebP encode/decode, and `x/image/draw` scaling. Node invokes the helper with argument-safe `execFile`; Actions builds and publishes architecture-specific binaries.

**Tech Stack:** Go 1.27 stable, `github.com/gen2brain/vpx v0.4.1`, `golang.org/x/image v0.49.0`, Node.js 24, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-24-chiru-media-engine-design.md`

## Global Constraints

- Do not modify the existing `whatsmeow/go.mod` or the Whatsmeow runtime.
- Do not remove FFmpeg or alter animated stickers, FIGSOM, audio, video, GIF playback, HD, or upscale paths.
- Do not change sticker metadata, current sticker byte limits, cache keys, or transport.
- The media module must not import C or depend on native multimedia libraries. Linux targets and Android/ARM64 use `CGO_ENABLED=0`; Android/ARMv7 uses NDK external linking with `CGO_ENABLED=1` because the Go toolchain requires it.
- ARMv7 uses `-tags noasm`; verify Android ARMv7 (NDK external link), Android ARM64, Linux ARMv7, Linux ARM64, and Linux AMD64.
- Missing helper may fall back to FFmpeg; errors from an existing helper must not be hidden.
- Use current stable Go from `actions/setup-go`; keep workflow action versions consistent with the repository's existing workflows.
- Keep all edits on `feat/chiru-media-engine-go`, based on `integrate/go-gomaxprocs-media-cache-v2`.

## Review Focus

- Image with extreme dimensions: reject before pixel allocation.
- JPEG with EXIF orientation: rotate/flip before the 512x512 fit.
- Transparent PNG/WebP: keep transparent padding and alpha through WebP/PNG round-trip.
- Input/output paths with spaces and shell metacharacters: pass as independent arguments, never shell-expand.
- Missing or invalid helper binary: only missing-binary errors fall back; actual conversion failures remain visible.

---

### Task 1: Go image engine and tests

**Files:**
- Create: `media-engine/go.mod`
- Create: `media-engine/main.go`
- Create: `media-engine/image.go`
- Create: `media-engine/image_test.go`

**Interfaces:**
- CLI: `sticker-webp INPUT OUTPUT [QUALITY]` and `webp-to-png INPUT OUTPUT`.
- `fitToSquare(src image.Image, size int) (*image.NRGBA, error)`
- `convertStickerToWebP(inputPath, outputPath string, quality int) error`
- `convertWebPToPNG(inputPath, outputPath string) error`
- `run(args []string) error`

- [x] Write tests for transparent 512x512 fit, no crop, WebP decode round-trip, PNG alpha preservation, invalid input, pixel limit, and JPEG EXIF orientation.
- [x] Add the standalone module and run `go test ./...`; record the expected RED result before production implementation.
- [x] Implement decoder limits, EXIF orientation, fit-to-square, WebP encode, PNG encode, atomic output, and CLI dispatch.
- [x] Run `go test ./...` and `go test -tags noasm ./...`; both must pass.

### Task 2: Cross-platform build and release workflow

**Files:**
- Create: `.github/workflows/chiru-media-engine.yml`

- [x] Add a workflow that runs Go tests on Linux AMD64 and builds five targets: Android ARMv7/ARM64 and Linux ARMv7/ARM64/AMD64.
- [x] Use `CGO_ENABLED=0` for Linux and Android ARM64; use the NDK external linker with `CGO_ENABLED=1` only for Android ARMv7; use `-tags noasm` for ARMv7; set `GOARM=7` for 32-bit ARM.
- [x] Upload build artifacts on PR and publish a checksum-bearing prerelease on pushes to this feature branch.
- [ ] Inspect the workflow run, build matrix, artifact names, checksums, and warnings.

### Task 3: Node adapter and safe integration

**Files:**
- Create: `src/services/mediaEngine.js`
- Create: `tests/mediaEngine.test.js`
- Modify: `src/services/sticker.js`
- Modify: `src/services/ffmpeg.js`
- Modify: `package.json`

- [x] Write Node tests that run the real Go helper for static sticker and WebP-to-PNG operations; verify safe handling of spaces in paths.
- [x] Add `test:media-engine` to `package.json` and confirm RED before adapter implementation.
- [x] Implement binary resolution and `execFile` adapter.
- [x] Route static `.s` processing and `.toimg` through the helper; keep existing FFmpeg path only for ENOENT; keep animation path unchanged.
- [x] Run Node media-engine tests, command/state tests, syntax check, and Go tests.

### Task 4: Termux installation and final verification

**Files:**
- Modify: `scripts/install-whatsmeow-termux.sh`
- Modify: `README.md` only where needed for the new optional binary.

- [x] Download the media-engine release matching the exact source commit and detected Android architecture.
- [x] Verify its SHA-256 before installing to `media-engine/dist/chiru-media-engine`.
- [x] Preserve current .env, SQLite files, and untracked user data during installer updates.
- [x] Run shell syntax checks and inspect the final installer diff.
- [ ] Confirm all GitHub Actions jobs for the feature PR have completed successfully; do not claim real-device execution unless it was actually performed.
