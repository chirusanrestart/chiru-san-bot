# Vulkan Frame Batch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Process multiple decoded image frames in one Vulkan helper session and expose an isolated batch CLI with CPU fallback.

**Architecture:** Go validates and streams tightly packed RGBA frames to an Android C++17 helper. The helper initializes Vulkan once, reuses the same compute resources for every frame, and writes one 512×512 RGBA frame per input. Go encodes each result as WebP or uses the existing CPU scaler if Vulkan fails.

**Tech Stack:** Go 1.27, C++17, Android NDK, Vulkan 1.0 compute, GLSL 450/SPIR-V, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-24-vulkan-frame-batch-design.md`

## Global Constraints
- Preserve the old `resize-rgba` helper command and existing `gpu-sticker-webp` behavior.
- Maximum 32 frames and 32 MiB combined RGBA input per batch.
- Each frame must pass the existing 16-million-pixel validation and share identical dimensions.
- Do not modify active Node handlers, Whatsmeow, sticker transport/cache, or FFmpeg.
- No new dependencies; preserve Android ARMv7/ARM64 builds and CPU fallback.

## Review Focus
- A helper that exits early or emits partial output must never be reported as GPU success.
- A helper that reports the wrong physical device status or frame count must trigger CPU fallback.
- A batch with different dimensions or a non-contiguous RGBA buffer must be rejected before process launch.
- Frame limits and byte limits must reject overflow and oversized requests.
- A valid GPU batch must preserve frame order and produce exactly one output per input.

---

### Task 1: Go batch API and CLI

**Files:**
- Create: `media-engine/gpu_batch.go`
- Create: `media-engine/gpu_batch_test.go`
- Modify: `media-engine/main.go`
- Modify: `tests/mediaEngineCli.test.js`

**Interfaces:**
- `resizeRGBAFramesWithVulkan(frames []*image.NRGBA, contentWidth, contentHeight, offsetX, offsetY int) ([]*image.NRGBA, string, error)`
- `convertGPUFrameBatchToWebP(inputPaths []string, outputDir string, quality int) (string, error)`
- CLI: `gpu-frame-batch OUTPUT_DIR QUALITY INPUT_1 [INPUT_2 ...]`

- [ ] Write tests for frame/byte/dimension validation, a two-frame fake-helper round trip, invalid helper output, missing-helper CPU fallback, and generated WebP files.
- [ ] Run the new Go tests and verify they fail because the batch API is not implemented.
- [ ] Implement bounded input streaming, exact output reads, frame-count/device validation, and CPU fallback.
- [ ] Add the batch CLI and help contract without changing existing commands.
- [ ] Run `go test ./...`, `go test -tags noasm ./...`, `go vet ./...`, and the Node CLI test.

### Task 2: Persistent native Vulkan batch helper

**Files:**
- Modify: `media-engine/vulkan/main.cpp`

- [ ] Add `resize-rgba-batch` while preserving `resize-rgba`.
- [ ] Read one RGBA frame at a time and reuse one Vulkan setup, source/output buffers, pipeline, command buffer, and fence for all frames.
- [ ] Reset the fence between submissions and write each complete frame to stdout in input order.
- [ ] Enforce frame count, pixel count, byte limits, and exact input length.
- [ ] Compile the helper through the existing Android ARMv7 and ARM64 workflow.

### Task 3: Documentation and verification

**Files:**
- Create: this spec and plan.
- Modify: `.github/workflows/chiru-media-engine.yml` only if CI path/build coverage needs adjustment.

- [ ] Document command syntax, limits, fallback, and the explicit absence of video decoding.
- [ ] Verify all Go tests, pure-Go fallback tests, vet, Node CLI test, and both Android Vulkan helper builds.
- [ ] Inspect CI logs and the complete branch diff; keep PR #53 as draft and do not merge.
