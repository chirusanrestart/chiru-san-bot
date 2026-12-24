# GPU Sticker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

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
- [ ] Test CLI help includes `gpu-sticker-webp`.
- [ ] Test real Go CLI conversion with missing Vulkan helper; expect WebP and CPU report.
- [ ] Test `.gpu` with a direct image; expect one static WebP and CPU report.
- [ ] Run tests and observe expected RED before production implementation.

### Task 2: Native Vulkan helper
**Files:** new `media-engine/vulkan/CMakeLists.txt`, `main.cpp`, `resize.comp`, `embed_spirv.py`; workflow.
- [ ] Compile GLSL to SPIR-V and build Android ARMv7/ARM64.
- [ ] Validate dimensions and byte count before Vulkan allocations.
- [ ] Select a compute queue from an integrated, discrete, or virtual physical GPU.
- [ ] Dispatch resize shader and return exactly 512×512 RGBA8 bytes.
- [ ] Keep diagnostics on stderr and raw pixels on stdout.

### Task 3: Go, bot command, release, and install
**Files:** Go main/image, Node media adapter, new `src/commands/member/gpu.js`, installer, workflow, tests.
- [ ] Add `gpu-sticker-webp INPUT OUTPUT [QUALITY]`.
- [ ] Invoke helper without shell, validate output size, use CPU fit on failure.
- [ ] Add .gpu for direct/quoted still images and static stickers.
- [ ] Publish helpers under the same commit-tagged release with SHA-256.
- [ ] Install architecture-matched helper only after checksum verification.
- [ ] Run Go, noasm, vet, Node, syntax, and Android build matrix checks.

## Acceptance
One 512×512 static WebP sticker is sent. Status identifies `Vulkan-GPU` only after real physical GPU execution; all other paths identify `CPU`. Existing media commands and the Go build matrix remain unchanged.
