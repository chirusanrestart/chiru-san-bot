# Go Video to Animated WebP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an opt-in, pure-Go video-to-animated-WebP command using go-avkit, the existing Vulkan resize helper, and the existing animated WebP encoder.

**Architecture:** Decode MP4/WebM frames through go-avkit as a bounded stream. Convert supported 8-bit 4:2:0 frames to RGBA, resize in batches through Vulkan with the existing Go CPU fallback, and append them to the deepteams animated WebP encoder. Keep the current FFmpeg video route as the default; only use the new command when explicitly selected by environment variable.

**Tech Stack:** Go 1.27.5, go-avkit/decode v0.20.7, go-avkit/avkit/container, deepteams/webp v1.2.9, existing Vulkan helper, Node.js 24.

**Spec:** `docs/superpowers/specs/2026-12-25-go-video-webp-pipeline-design.md`

## Global Constraints

- No FFmpeg or ffprobe calls from the new Go video command.
- Input is limited to 64 MiB; output duration is limited to 15.1 seconds and 15 FPS.
- Only 8-bit YUV 4:2:0 frames are accepted initially.
- The Go backend is opt-in through `CHIRU_VIDEO_STICKER_BACKEND=go`; default behavior remains unchanged.
- Keep the static-image and existing GIF paths unchanged.
- Do not merge the test branch or enable Go video mode by default.
- Keep Android ARMv7, Android ARM64, Linux ARMv7, Linux ARM64 and Linux AMD64 build targets.

## Review Focus

- MP4/WebM with an unsupported codec or profile must fail explicitly without invoking FFmpeg.
- Odd frame dimensions must use ceil-divided chroma plane sizes and retain correct bounds.
- Duplicate, non-monotonic or very large PTS values must not create zero/negative or overflowed frame durations.
- Corrupt decoded frames must not be silently emitted.
- Oversized input, too many frames, and output over budget must leave no partial output file.

---

### Task 1: Decoder frame conversion and timing primitives

**Files:**
- Create: `media-engine/video_sticker_test.go`
- Create: `media-engine/video_sticker.go`

**Interfaces:**
- `videoFrameToNRGBA(frame *decode.Frame) (*image.NRGBA, error)`
- `videoTicksToDuration(ticks int64, timescale uint32) (time.Duration, error)`
- `videoFrameIntervalTicks(timescale uint32) (int64, error)`

- [ ] **Step 1: Write failing tests** for 8-bit 4:2:0 conversion, rejection of non-4:2:0 and non-8-bit frames, malformed plane lengths/strides, zero timescale, and safe tick-to-duration conversion.
- [ ] **Step 2: Verify tests fail** because the new helpers do not exist.
- [ ] **Step 3: Implement the conversion and timing helpers** with explicit bounds/plane validation and overflow-safe integer arithmetic.
- [ ] **Step 4: Run `go test ./...` in `media-engine`** and verify the new tests pass.

### Task 2: Streaming decoder, bounded batching and animated encoder

**Files:**
- Modify: `media-engine/video_sticker.go`
- Modify: `media-engine/go.mod`
- Test: `media-engine/video_sticker_test.go`

**Interfaces:**
- `convertVideoToAnimatedWebP(inputPath, outputPath string, quality, maxOutputBytes int) (string, error)`
- Streaming decode uses `container.OpenFile`, `decode.FirstVideoTrack`, and `decode.Frames`.
- Internal batches contain at most 32 frames and carry each frame's actual presentation duration.

- [ ] **Step 1: Add synthetic tests** for 15 FPS selection, the 15.1-second and 227-frame limits, 32-frame batch flush behavior, CPU fallback, animated output validity, and output-budget cleanup.
- [ ] **Step 2: Verify those tests fail** before adding the decoder/encoder implementation.
- [ ] **Step 3: Add the pinned go-avkit dependency** and stream supported frames; preserve PTS using the video's track timescale.
- [ ] **Step 4: Resize each batch with `resizeRGBAFramesWithVulkan`; use `fitToSquare` only when the GPU helper is unavailable or rejects the batch.**
- [ ] **Step 5: Feed resized frames and bounded durations to `animation.NewEncoder`; write output through `writeAtomically` and enforce the byte budget.**
- [ ] **Step 6: Run `go test ./...`, `go test -tags noasm ./...`, and `go vet ./...`** in `media-engine`.

### Task 3: CLI contract

**Files:**
- Modify: `media-engine/main.go`
- Modify: `media-engine/main_test.go`
- Modify: `tests/mediaEngineCli.test.js`

**Interface:**
- `video-sticker-webp INPUT OUTPUT [QUALITY] [MAX_OUTPUT_BYTES]`
- Defaults: quality 76; max output 1,000,000 bytes.

- [ ] **Step 1: Add CLI contract tests** for help output, invalid quality, invalid budget, and argument validation before file access.
- [ ] **Step 2: Verify the tests fail** before adding the command.
- [ ] **Step 3: Add the CLI command** that calls `convertVideoToAnimatedWebP` and reports the selected backend.
- [ ] **Step 4: Run Go and Node CLI tests** and verify the existing command contracts remain unchanged.

### Task 4: Opt-in Node routing and CI

**Files:**
- Modify: `src/services/mediaEngine.js`
- Modify: `src/services/sticker.js`
- Modify: `tests/mediaEngine.test.js`
- Modify: `tests/advancedStickerPresets.test.js` or a focused test file.
- Modify: `.github/workflows/chiru-media-engine.yml`
- Create: `media-engine/VIDEO_STICKER.md`

- [ ] **Step 1: Add tests** proving the Go backend is used only when `CHIRU_VIDEO_STICKER_BACKEND=go`, the output byte budget is forwarded, and a missing Go binary fails clearly instead of silently calling FFmpeg.
- [ ] **Step 2: Verify the tests fail** before adding the Node route.
- [ ] **Step 3: Add the opt-in route**; leave FFmpeg as the default and preserve all existing sticker paths.
- [ ] **Step 4: Add the branch to the push workflow**, verify the build matrix still includes all five existing targets, and document codec/profile limitations.
- [ ] **Step 5: Run the full Go/Node tests and CI workflow**; inspect the resulting Actions run before reporting status.

### Task 5: Review and handoff

- [ ] Review the final branch diff for scope creep and unintended changes to PR #56.
- [ ] Confirm no merge was performed and Go mode remains opt-in.
- [ ] Create a draft PR stacked on `test/figsom-brother-presets` only after CI reports the actual results.
- [ ] State clearly that A10s runtime speed/compatibility and CodSpeed performance results remain unverified until a device test and an accessible CodSpeed run exist.
