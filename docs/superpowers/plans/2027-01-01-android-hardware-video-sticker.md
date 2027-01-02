# Strict Vulkan Video H.264 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Establish a verified Android Vulkan Video H.264 capability gate and ensure strict `.gpu` never decodes through MediaCodec or the Go CPU decoder.

**Architecture:** The native Vulkan helper enumerates required video extensions, queue-family codec operations, H.264 4:2:0 8-bit profiles, and sampled YUV420 decode-output formats. The Go command reports this as capability-only. Strict video decoder selection fails closed until the actual Vulkan Video decoder is implemented; the static sticker path remains operational.

**Tech Stack:** Go, C++17, Vulkan 1.1+ queue-family properties2, VK_KHR_video_queue, VK_KHR_video_decode_queue, VK_KHR_video_decode_h264, Android NDK, Node.js tests.

**Spec:** `docs/superpowers/specs/2027-01-01-android-hardware-video-sticker-design.md`

## Global Constraints

- Do not use MediaCodec or Go software decoding from strict `.gpu` mode.
- Do not change the normal `auto`, `mediacodec`, or `go` decoder paths.
- Do not change CPU/GOMAXPROCS policy or the existing bot/device settings.
- Keep static `.gpu` stickers working with Vulkan Compute resize and Go WebP encoding.
- Do not claim hardware decode is implemented from a capability-probe result.
- Do not merge or publish the experimental branch.

## Review Focus

- Vulkan loader or device reports API 1.0: do not call queue-family properties2 as though core 1.1 were available.
- Extensions exist but no queue family advertises H.264 decode: report unavailable.
- Queue advertises decode but no H.264 4:2:0 8-bit profile is accepted: report unavailable.
- Decode profile works but no sampled YUV420 output format is supported: report unavailable.
- A strict `.gpu` request arrives before the decoder is integrated: fail before invoking any alternate decoder.

---

### Task 1: Strict Vulkan Video capability probe and fail-closed decoder selection

**Files:**
- Modify: `media-engine/vulkan/main.cpp`
- Modify: `media-engine/main.go`
- Modify: `media-engine/video_decoder.go`
- Test: `media-engine/video_decoder_test.go`
- Test: `media-engine/gpu_probe_test.go`
- Modify: `docs/superpowers/specs/2027-01-01-android-hardware-video-sticker-design.md`

**Interfaces:**
- Native helper command: `chiru-media-vulkan probe`.
- Machine-readable fields: `h264_decode_queue`, `h264_baseline_420_8bit`, `h264_main_420_8bit`, `h264_high_420_8bit`, and `h264_decode_ready`.
- Strict decoder selection: `openVideoFrameDecoder(inputPath, "gpu")` returns an explicit error until Vulkan Video decode is integrated.

- [x] Replace extension-only probing with queue-family H.264 operation checks.
- [x] Query Baseline, Main, and High progressive 4:2:0 8-bit profiles.
- [x] Query sampled YUV420 decode-output formats.
- [x] Make `gpu-probe video` report capability-only and backend-not-integrated states.
- [x] Make strict `.gpu` video mode reject MediaCodec and Go CPU decode.
- [x] Add regression coverage for strict selection and report fields.
- [ ] Run `go test ./...` in `media-engine`.
- [ ] Run `go test -tags noasm ./...` in `media-engine`.
- [ ] Run `go vet ./...` in `media-engine`.
- [ ] Build Linux AMD64 and Android ARMv7/ARM64 helper binaries.
- [ ] Run the probe on the actual Samsung A10s and record its output.
- [ ] Do not begin Vulkan Video session/DPB implementation unless the real device passes the capability gate.

## Deferred work: actual Vulkan Video decoder

A follow-up plan is required after the on-device capability result. It must cover container sample extraction, H.264 access-unit and SPS/PPS parsing, Vulkan video-session creation, session parameter updates, decoded-picture-buffer/reference slots, bitstream buffers, queue synchronization, YCbCr conversion/resize on Vulkan, host readback for Go WebP encoding, and end-to-end video fixtures. This is intentionally not represented as complete by Task 1.
