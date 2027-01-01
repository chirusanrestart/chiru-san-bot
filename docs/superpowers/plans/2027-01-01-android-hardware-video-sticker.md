# Android Hardware Video Sticker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the opt-in Go video-sticker backend fast enough for Android by using the device media decoder, preserving Vulkan resizing, and avoiding repeated source decoding during WebP quality retries.

**Architecture:** Android-only cgo code wraps NDK MediaExtractor/MediaCodec and yields YUV 4:2:0 frames to the existing Go conversion pipeline. Vulkan continues to resize frames when available; the Go animated-WebP encoder remains the final encoder. A bounded disk-backed cache holds resized frames so the output can be retried at lower qualities without decoding the source again. Linux and unsupported Android devices use the existing Go decoder.

**Tech Stack:** Go, Node.js 24, Android NDK 27.2.12479018, NDK MediaCodec/MediaExtractor/AImageReader, existing Vulkan helper, existing Go animated-WebP encoder.

**Spec:** `docs/superpowers/specs/2027-01-01-android-hardware-video-sticker-design.md`

## Global Constraints

- Keep `CHIRU_VIDEO_STICKER_BACKEND=go` opt-in; FFmpeg remains the default backend.
- Keep `GOMAXPROCS`, CPU concurrency, memory-controller policy, and all existing device settings unchanged.
- Keep Whatsmeow transport, yt-dlp/H.264 selection, MP4 remux, audio, FIGSOM, image stickers, GIF stickers, metadata, and the 1,000,000-byte cap unchanged.
- Android MediaCodec is an optional decoder only; the Go WebP encoder remains CPU-based.
- Linux stays `CGO_ENABLED=0`; Android ARMv7 and ARM64 use the pinned NDK with cgo enabled.
- MediaCodec initialization failure may fall back in `auto`; mid-stream failures must be surfaced instead of silently mixing decoder output.
- Do not merge this stacked test work or enable it in the production bot.

## Review Focus

- Android vendor decoder returns padded or pixel-strided YUV planes: preserve the correct pixels and reject truncated plane buffers.
- MediaCodec outputs reordered or repeated timestamps: sampler must retain monotonic presentation order and avoid duplicate timestamps.
- Decoder initialization succeeds but no output image arrives: terminate with a bounded, descriptive error rather than waiting forever.
- Disk is full or the temporary frame cache is truncated: clean up temporary files and return a useful error without leaving a partial WebP.
- Vulkan is unavailable or loses the device: CPU resize fallback must still complete without changing the output cap.

---

### Task 1: Bounded decoded-frame cache and single-decode retries

**Files:**
- Create: `media-engine/video_frame_cache.go`
- Test: `media-engine/video_frame_cache_test.go`
- Modify: `media-engine/video_sticker.go`
- Modify: `media-engine/adaptive_webp.go`
- Test: `media-engine/adaptive_webp_test.go`
- Test: `media-engine/video_sticker_test.go`

**Interfaces:**
- `newVideoFrameCache(tempDir string, maxFrames int) (*videoFrameCache, error)`
- `(*videoFrameCache).Append(frame *image.NRGBA, duration time.Duration) error`
- `(*videoFrameCache).Replay(consume func(*image.NRGBA, time.Duration) error) error`
- `(*videoFrameCache).Close() error`
- `videoAdaptiveWebPQualities(requested int) []int`

- [ ] Write tests for frame/duration round-trip, fixed 512x512 packed-frame validation, frame-count limit, truncated-cache rejection, and idempotent cleanup.
- [ ] Run the focused Go tests and confirm the new cache tests fail for the expected missing implementation.
- [ ] Implement the temporary-file cache with a hard maximum of `maxVideoStickerFrames * stickerSize * stickerSize * 4` bytes and no whole-video frame allocation in RAM.
- [ ] Write tests proving the video quality ladder uses at most four attempts and leaves the existing GIF quality ladder unchanged.
- [ ] Run the adaptive-quality tests and confirm RED before implementation.
- [ ] Change video conversion to decode and resize once into the cache, then replay cached frames for each WebP quality attempt. Keep GIF conversion unchanged.
- [ ] Run `go test ./...` from `media-engine`; expected: all Go tests pass and the opt-in video integration tests still produce a valid animated WebP below the byte cap.

### Task 2: Android NDK MediaCodec decoder

**Files:**
- Create: `media-engine/android_mediacodec.h`
- Create: `media-engine/android_mediacodec.c`
- Create: `media-engine/android_mediacodec_android.go`
- Create: `media-engine/android_mediacodec_stub.go`
- Create: `media-engine/video_decoder.go`
- Test: `media-engine/video_decoder_test.go`
- Modify: `media-engine/video_sticker.go`
- Modify: `media-engine/go.mod` only if a testable helper dependency is strictly required.

**Interfaces:**
- `videoFrameDecoder` exposes backend name, time base, duration, frame iteration, and close.
- `openVideoFrameDecoder(inputPath string, selection string) (videoFrameDecoder, error)`
- Decoder selection values are `auto`, `mediacodec`, and `go`.

- [ ] Write host-side tests for decoder selection: default auto selects the portable Go decoder, forced Go never probes MediaCodec, and forced MediaCodec reports unsupported on non-Android.
- [ ] Run the focused tests and confirm RED before implementation.
- [ ] Implement the Go decoder adapter around the existing go-avkit container reader and decoder iterator.
- [ ] Implement the Android cgo adapter using NDK MediaExtractor, MediaCodec, and AImageReader YUV_420_888 planes. Copy each frame into Go-owned memory before releasing the AImage; validate plane lengths, row strides, pixel strides, dimensions, EOS, and timestamps.
- [ ] In `auto`, fall back to Go only when MediaCodec cannot initialize before emitting a frame. Do not fall back after a mid-stream decode or callback error.
- [ ] Integrate the decoder abstraction into the existing sampler/frame-cache pipeline without changing frame limits or GOMAXPROCS.
- [ ] Run `go test ./...` on Linux; expected: all tests pass and Linux continues using the Go decoder.

### Task 3: Android build, diagnostics, and regression verification

**Files:**
- Modify: `.github/workflows/chiru-media-engine.yml`
- Modify: `media-engine/main.go`
- Modify: `media-engine/video_sticker.go`
- Modify: `src/services/mediaEngine.js` only if needed for structured diagnostics; preserve the 600,000 ms video timeout unless measurements demonstrate a justified change.
- Modify: `media-engine/VIDEO_STICKER.md`
- Modify: `docs/superpowers/specs/2027-01-01-android-hardware-video-sticker-design.md` if implementation constraints differ.

- [ ] Add phase diagnostics for selected decoder, decode time, frame count, GPU/CPU resize counts, cache bytes, encode-attempt count, chosen quality, output bytes, and total duration.
- [ ] Keep the existing `GOMAXPROCS` diagnostic and do not change its value or policy.
- [ ] Enable NDK cgo linking for Android ARMv7 and ARM64 using the current pinned NDK; keep Linux targets CGO-disabled.
- [ ] Add tests that verify timeouts for unrelated media-engine commands remain unchanged.
- [ ] Run Go tests, Go vet, Node tests, and Android ARMv7/ARM64 cross-builds in GitHub Actions; expected: every required job succeeds.
- [ ] Inspect the resulting artifacts and SHA-256 checksums for the exact branch commit.
- [ ] Document that actual MediaCodec selection, playback, timing, and RAM/disk use still require testing on the Samsung A10s before considering the path ready.
