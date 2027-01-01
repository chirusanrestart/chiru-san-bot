# GPU sticker resize design

## Intent
Provide a test-only `.gpu` command in Chiru that converts one still image into a 512×512 WebP sticker using an Android Vulkan compute shader when a supported physical GPU is available.

## User-visible behavior
- Accept a directly attached image or a reply to an image or static WebP sticker.
- Reject videos and animated stickers.
- Preserve aspect ratio and center the content on a transparent 512×512 canvas.
- Add existing Chiru sticker metadata and send one static sticker.
- Report physical Vulkan GPU use or Go CPU fallback.

## Architecture
Go remains responsible for decoding, EXIF orientation, input limits, WebP encoding, and CPU fallback. An Android NDK helper receives contiguous RGBA8 pixels on stdin and writes exactly 512×512 RGBA8 pixels to stdout. Its compute shader performs resize and transparent padding. Diagnostics go to stderr; Go validates the helper response before using it.

The helper is optional. If absent, Vulkan initialization fails, no physical compute GPU exists, execution times out, or output is invalid, Go performs the same fit on CPU and reports CPU. The current Go build matrix, including Android ARMv7, remains independent of this helper.

## Approaches considered
1. Add a Go WebGPU dependency. Not selected because Android 32-bit support is not established for the ARMv7 target.
2. Add an isolated Android NDK/Vulkan helper based on the existing C++17/Vulkan pattern from Melissa GPU Bridge. Selected because it keeps the Go module pure-Go and supports dedicated ARMv7 and ARM64 builds.
3. Use the current pure-Go scaler only. This is the fallback, not the feature, because it would not exercise Vulkan.

## Boundaries
Do not change `.s`, `.toimg`, animated stickers, FIGSOM, audio, video, HD/upscale, Whatsmeow transport, sticker limits, cache behavior, Go CGo settings, or Go dependencies. Do not bundle or replace Android vendor drivers. Do not call software Vulkan or CPU fallback physical GPU acceleration. Build helper only for Android ARMv7 and ARM64; other environments use CPU fallback.
