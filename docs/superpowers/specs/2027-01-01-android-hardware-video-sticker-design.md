# Android hardware video sticker pipeline

## Intent

Make the opt-in Go video-to-animated-WebP path practical on low-resource Android devices, especially the Samsung A10s class of hardware, without changing the bot's CPU policy or the existing default FFmpeg route.

## Goals

- Decode supported Android video tracks with Android NDK MediaCodec so H.264/HEVC decoding can use the device's dedicated media hardware.
- Keep Vulkan as the resize accelerator and preserve the current CPU resize fallback.
- Keep animated WebP encoding in Go; the current WebP library has no hardware encoder path in this project.
- Decode and resize the source only once. If the output exceeds the WhatsApp byte budget, re-encode from cached resized frames rather than reopening and decoding the MP4 for every quality attempt.
- Emit useful stage timings and selected backend information so a future SIGTERM can be diagnosed.
- Preserve a portable Go decoder path for Linux and Android devices where MediaCodec is unavailable or unsupported.

## Non-goals and invariants

- Do not change GOMAXPROCS, CPU concurrency limits, memory-controller policy, or existing device settings.
- Do not change the default backend: FFmpeg remains the default unless CHIRU_VIDEO_STICKER_BACKEND=go is explicitly set.
- Do not change Whatsmeow transport, yt-dlp/H.264 selection, MP4 remux, audio extraction, FIGSOM, image stickers, GIF stickers, sticker metadata, or the 1,000,000-byte WhatsApp cap.
- Do not merge this experimental work into main or enable it for the production bot.
- Do not claim PowerVR performs H.264 decoding. Android MediaCodec uses the SoC's media-decoding block; Vulkan remains responsible for the resize workload; WebP encoding remains CPU work.

## Approaches considered

1. **Keep the pure-Go decoder and only raise the timeout.** Rejected: it hides the symptom, while go-avkit documents that its H.264 decoder has no hardware path and benchmarks slower than FFmpeg.
2. **Call FFmpeg with Android MediaCodec.** Rejected for this feature: it reintroduces FFmpeg as a required video-sticker conversion dependency and bypasses the isolated Go media engine.
3. **Hybrid NDK MediaCodec + Vulkan resize + Go WebP, with Go decoder fallback.** Chosen: hardware decode is used where available on Android; Linux and unsupported devices retain the portable decoder. Existing Vulkan and WebP components stay in place.

## Runtime design

- Decoder selection is controlled by CHIRU_VIDEO_STICKER_DECODER=auto|mediacodec|go. The default is auto. On Android, auto tries MediaCodec first and falls back to Go only when MediaCodec cannot be initialized before any frame has been accepted. A mid-stream decode failure is reported rather than silently mixing decoder outputs. The go value forces the pure-Go path; mediacodec requires the Android backend.
- MediaCodec obtains the first supported video track from the input container and exposes YUV 4:2:0 frames with presentation timestamps to Go. Unsupported track formats return a clear error.
- Go converts decoded frames into the existing image representation and sends batches through the existing Vulkan resize helper. Vulkan failure keeps the existing CPU fallback.
- Resized 512x512 frames and their durations are spooled to a temporary file with a hard bound derived from maxVideoStickerFrames. This keeps peak RAM bounded and lets quality retries reuse the same decoded frames. The temporary file is removed on every success and error path.
- The video WebP quality ladder is bounded to at most four attempts. GIF conversion keeps its existing quality ladder unchanged.
- Per-stage timings include decoder selection, decode/frame collection, resize, cache I/O, WebP encode attempts, final byte count, and total duration. GOMAXPROCS reporting remains unchanged.

## Platform and build constraints

- MediaCodec implementation is Android + cgo only and uses NDK media APIs available at the repository's Android API 24 floor.
- Android ARMv7 and ARM64 builds both enable cgo and use the pinned Android NDK toolchain. Linux remains CGO_ENABLED=0 and uses the Go decoder.
- MediaCodec is optional at runtime. If device/vendor codec behavior differs, the pure-Go fallback remains available.
- CI can prove native compilation and Go/Node tests; actual MediaCodec behavior, Vulkan selection, playback, latency, and memory use require a real Termux device test before the backend is considered ready.

## Acceptance criteria

- A regression test proves adaptive video quality attempts do not re-open or decode the input once per quality attempt.
- Frame-cache tests cover ordered round-trip, frame count/byte bounds, truncated/corrupt cache data, and cleanup.
- Decoder-selection tests cover auto, forced MediaCodec, and forced Go behavior.
- Linux Go tests and Node tests pass; Android ARMv7 and ARM64 native builds link successfully with the NDK.
- CI artifacts are published only for the exact branch commit and carry verified SHA-256 checksums.
- The current default FFmpeg path, GOMAXPROCS behavior, metadata, and output-byte cap remain unchanged.
- Real-device testing is reported separately and is not inferred from CI success.
