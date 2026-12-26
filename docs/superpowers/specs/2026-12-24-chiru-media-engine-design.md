# Chiru Media Engine design

## Intent

Build a small, independently compiled Go media helper for Chiru. The first deliverable removes the FFmpeg dependency from the two static-image paths that already use it: image-to-sticker WebP and WebP-to-PNG for `.toimg`. This reduces the work and binary footprint needed for static image processing without risking animated stickers, FIGSOM, audio, or video.

## Goals

- Provide a standalone Go executable whose media code has no CGo imports or native multimedia-library dependency. Android/ARMv7 uses the Go toolchain's required NDK external linker; all other targets use `CGO_ENABLED=0`.
- Convert JPEG, PNG, GIF first frames, and WebP first frames into a 512x512 WebP sticker while preserving aspect ratio and transparent padding.
- Decode a WebP sticker into PNG for `.toimg`, preserving transparency.
- Bound input file size and decoded pixel count to avoid unbounded allocations.
- Keep existing FFmpeg behavior as a fallback only when the new executable is absent.
- Build and publish binaries for Android ARMv7/ARM64 and Linux ARMv7/ARM64/AMD64 using GitHub Actions.
- Keep the implementation isolated from the current Whatsmeow transport and its SQLite/CGo build.

## Non-goals for this PR

- Replacing FFmpeg for video, audio, animated video stickers, GIF playback, or FIGSOM.
- Replacing FFmpeg-backed HD/upscale filters.
- Changing WhatsApp sticker metadata, size limits, CDN cache keys, or transport behavior.
- Removing FFmpeg from deployment images. It remains necessary until later media modules are validated.

## Approaches considered

1. **KarpelesLab/gowebp**: a pure-Go WebP encoder with alpha and animation. It is focused on WebP, but it does not provide the same VP8/VP9 codec surface for later video work, and has a smaller public maintenance footprint.
2. **gen2brain/vpx (chosen)**: pure-Go WebP encode/decode, animation support, VP8 encode/decode and VP9 decode; no CGo or runtime dependencies. The documented `noasm` build tag provides a portable Go implementation for architectures without the package's SIMD paths, including the ARMv7 target we need to verify.
3. **Keep FFmpeg for all image work**: lowest code change, but it does not meet the goal of reducing the external media dependency for static images.

The chosen codec is pinned to `github.com/gen2brain/vpx v0.4.1`. Image scaling uses `golang.org/x/image/draw v0.49.0`, a pure-Go scaler. The build uses the current stable Go toolchain selected by Actions.

## Architecture

- A separate Go module lives in `media-engine/`; it does not share the existing `whatsmeow/go.mod`.
- CLI commands:
  - `sticker-webp INPUT OUTPUT [QUALITY]`: decode a still image, fit it inside a transparent 512x512 canvas, and encode WebP.
  - `webp-to-png INPUT OUTPUT`: decode the first still frame and encode PNG.
- Input files are limited to 64 MiB and decoded dimensions to 16 million pixels. Lossy WebP encoding uses a single worker by default to avoid creating another CPU oversubscription source.
- The Node adapter resolves `CHIRU_MEDIA_ENGINE_BIN` first and otherwise uses `media-engine/dist/chiru-media-engine`. It passes paths as separate process arguments, never through a shell string.
- Existing Node code prefers the helper for static stickers and `.toimg`. It falls back to FFmpeg only for a missing executable; conversion errors from an installed helper remain visible instead of being silently hidden.
- The Termux installer downloads the architecture-matched helper from a checksum-verified GitHub prerelease and installs it next to the Whatsmeow binary.
- A standalone workflow tests the Go module and cross-compiles Android ARMv7/ARM64 and Linux ARMv7/ARM64/AMD64. ARMv7 uses `-tags noasm` and all media-engine targets use `CGO_ENABLED=0`.

## Compatibility and safety

- GIF/WebP inputs are treated as still images in this phase; the first decoded frame is used. Animated conversion remains on the existing FFmpeg path.
- JPEG EXIF orientation is applied before resizing. WebP EXIF orientation is handled by the decoder.
- Existing animation, audio, video, sticker metadata, cache, and Whatsmeow code paths remain unchanged.
- The helper writes output through a temporary file in the destination directory and renames only after successful encoding.
- A missing helper preserves the current FFmpeg behavior. A broken helper does not silently fall back and hide the failure.

## Acceptance criteria

- Unit tests cover aspect-ratio fit, transparent padding, WebP round-trip, PNG alpha preservation, invalid inputs, pixel limits, and JPEG orientation.
- The Go test suite passes with pure-Go build tags.
- GitHub Actions produces all five target binaries. Linux targets and Android/ARM64 use CGO disabled; Android/ARMv7 uses NDK external linking only.
- Node integration tests invoke the actual built helper for both commands.
- The Termux installer validates SHA-256 before installing the media helper.
- Existing Node command tests and Go Whatsmeow tests are still green.
