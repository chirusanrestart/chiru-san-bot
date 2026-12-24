# GPU Sticker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax.

**Goal:** Add an isolated `.gpu` test command that creates one 512×512 WebP sticker and uses Vulkan on supported Android hardware.

**Architecture:** Go keeps decoding, limits, WebP encoding, and CPU fallback. An optional C++17/NDK sidecar executes a resize compute shader through Android Vulkan. The command is separate from `.s`.

**Tech Stack:** Go 1.27, C++17, Android NDK, Vulkan 1.0 compute, GLSL 450/SPIR-V, Node.js 24.

**Spec:** `docs/superpowers/specs/2026-12-24-gpu-sticker-design.md`

## Global Constraints
- Keep `media-engine/go.mod` and its CGo/build matrix unchanged.
- Preserve Android ARMv7 and ARM64 support.
- Only report Vulkan GPU after successful helper execution and valid 512×512 RGBA output from a physical GPU.
- Missing helper, unavailable Vulkan, unsupported GPU, timeout, or invalid output must fall back to Go CPU and report CPU.
- Do not modify existing sticker, animation, transport, cache, byte-limit, audio, video, or upscale behavior.

## Review Focus
- Direct and quoted image downloads.
- Static WebP sticker acceptance; animated sticker and video rejection.
- Invalid helper output length cannot be treated as GPU success.
- Paths with spaces remain argument-safe.
- Missing helper produces a valid WebP through CPU fallback.

---

### Task 1: Test contracts
**Files:** `tests/mediaEngineCli.test.js`, `tests/mediaEngine.test.js`, new `tests/gpuCommand.test.js`, workflow.
- [x] Test CLI help includes `gpu-sticker-webp`.
- [x] Test real Go CLI conversion with missing Vulkan helper; expect WebP and CPU report.
- [x] Test `.gpu` with a direct image; expect one static WebP and CPU report.
- [x] Run CLI, Go package, pure-Go fallback, vet, and Node integration tests in GitHub Actions.

### Task 2: Native Vulkan helper
**Files:** new `media-engine/vulkan/CMakeLists.txt`, `main.cpp`, `resize.comp`, `embed_spirv.py`; workflow.
- [x] Compile GLSL to SPIR-V and build Android ARMv7/ARM64.
- [x] Validate dimensions and byte count before Vulkan allocations.
- [x] Select a compute queue from an integrated, discrete, or virtual physical GPU.
- [x] Dispatch resize shader and return exactly 512×512 RGBA8 bytes.
- [x] Keep diagnostics on stderr and raw pixels on stdout.

### Task 3: Go, bot command, release, and install
**Files:** Go main/image, Node media adapter, new `src/commands/member/gpu.js`, installer, workflow, tests.
- [x] Add `gpu-sticker-webp INPUT OUTPUT [QUALITY]`.
- [x] Invoke helper without shell, validate output size, use CPU fit on failure.
- [x] Add .gpu for direct/quoted still images and static stickers.
- [x] Publish helpers under the same commit-tagged release with SHA-256.
- [x] Install architecture-matched helper only after checksum verification.
- [x] Run Go, noasm, vet, Node, syntax, and Android build matrix checks.

## Acceptance
One 512×512 static WebP sticker is sent. Status identifies `Vulkan-GPU` only after real physical GPU execution; all other paths identify `CPU`. Existing media commands and the Go build matrix remain unchanged.


## Verified CI result

- Commit: `685ae5b07d526e0599995ef36b3f00a470e803fd`
- Go and Node tests: passed.
- Go pure fallback build and `go vet`: passed.
- Linux ARMv7, ARM64, and AMD64: passed.
- Android ARMv7 Media Engine and Vulkan helper: built and uploaded.
- Android ARM64 Media Engine and Vulkan helper: built and uploaded.
- Checksum-verified test release: published as `chiru-media-engine-685ae5b07d526e0599995ef36b3f00a470e803fd`.

## Remaining device validation

CI confirms cross-compilation and CPU fallback behavior. It does not confirm Vulkan runtime availability or performance on a particular Android device. A physical Termux test is still required; the command must report `backend=CPU` if the device does not expose a usable Vulkan compute GPU.
