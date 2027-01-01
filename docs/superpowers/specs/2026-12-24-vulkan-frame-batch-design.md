# Vulkan Frame Batch Design

## Intent
Add an isolated, reusable Vulkan frame-processing path to the Chiru Media Engine. It lets a single native helper process several already-decoded RGBA frames while keeping one Vulkan instance, physical device, buffers, shader module, pipeline, command buffer, and fence alive for the whole batch.

## User-visible behavior
The experimental CLI command is:
`gpu-frame-batch OUTPUT_DIR QUALITY INPUT_1 [INPUT_2 ...]`
It accepts 1–32 still-image files with identical decoded dimensions. It writes one WebP file per input as `frame-000001.webp`, etc. The report names either the physical Vulkan GPU or the CPU fallback.

## Architecture
Go handles file decoding, EXIF orientation, input limits, frame validation, WebP encoding, and CPU fallback. The optional Android C++17 helper receives fixed-size RGBA8 frames over stdin and writes the corresponding 512×512 RGBA8 frames over stdout. Its `resize-rgba-batch` mode receives the frame count and reuses a single Vulkan setup for the complete batch. The old `resize-rgba` command remains compatible.

The batch has a maximum of 32 frames and a combined input limit of 32 MiB. Each frame uses the existing 16-million-pixel limit. Frames must share dimensions and have tightly packed RGBA bytes. Go reads exactly one output frame at a time and validates the physical-GPU status and reported frame count. Any helper, timeout, protocol, or device failure discards partial GPU output and runs the entire batch through the existing CPU scaler.

## Approaches considered
1. **Launch the existing helper once per frame.** Rejected because every frame recreates Vulkan state and command resources.
2. **Keep one Vulkan helper alive for the whole batch.** Selected because it reuses the existing compute shader and Android build, amortizes initialization, and does not add dependencies.
3. **Integrate Vulkan into go-avkit or add a new GPU framework.** Deferred because go-avkit is a software decoder and a new framework would add unproven ARMv7/Android complexity before a reusable frame interface exists.

## Goals
- Reuse Vulkan instance/device/pipeline/buffers across each batch.
- Preserve the current single-frame `.gpu` helper contract.
- Offer an explicit experimental batch CLI for multiple still frames.
- Keep the media module dependency-free for this feature.
- Build Android ARMv7 and ARM64 helpers with the existing workflow.
- Provide deterministic CPU fallback and truthful backend reporting.

## Non-goals
- Do not decode MP4, WebM, MKV, audio, or video.
- Do not claim hardware video decoding or Vulkan Video support.
- Do not change active bot handlers, `.s`, `.figsom`, `.lote`, `.autosticker`, Whatsmeow transport, caches, or sticker metadata.
- Do not remove or change FFmpeg.
- Do not add Android API 34 requirements or bundle vendor drivers.

## Constraints
- No new Go, Rust, or C++ dependencies.
- Android helper remains Vulkan 1.0 compute and API 24 build target.
- Maximum 32 frames and 32 MiB combined RGBA input per batch.
- CPU fallback remains available on Linux/VPS, missing helper, unavailable physical GPU, invalid output, or timeout.
- GPU status is returned only after successful physical-device execution and exact frame-count validation.

## Acceptance
- Go tests cover limits, mismatched frames, helper protocol, truncated output, CPU fallback, and WebP outputs.
- C++ helper handles the original single-frame command and the new batch command.
- GitHub Actions tests Go and builds Android ARMv7/ARM64 Vulkan helpers.
- The existing FFmpeg and active Node processing paths remain unchanged.
