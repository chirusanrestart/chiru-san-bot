# Strict Vulkan Video H.264 sticker pipeline

## Intent

Move the experimental animated-video `.gpu` sticker path toward actual Vulkan Video H.264 decoding on Android, without using Android MediaCodec or silently falling back to the Go software decoder. Keep the existing working static `.gpu` sticker path.

## Current status

- Static `.gpu`: Go decodes the source image, Vulkan Compute performs the required resize, and Go encodes the WebP.
- Animated `.gpu`: deliberately disabled until a real Vulkan Video H.264 decoder is integrated. The current command must fail clearly; it must not invoke MediaCodec or the Go decoder.
- `gpu-probe video`: checks the driver's Vulkan Video extensions, an H.264 decode-capable queue, Baseline/Main/High 4:2:0 8-bit profiles, and a sampled YUV420 decode-output format. This is a capability probe only, not proof that an end-to-end decoder works.
- The normal non-`.gpu` video route and its existing decoder selection remain unchanged.

## Goals

- Use `VK_KHR_video_queue`, `VK_KHR_video_decode_queue`, and `VK_KHR_video_decode_h264` for the future strict H.264 decode path.
- Verify a queue family that advertises both `VK_QUEUE_VIDEO_DECODE_BIT_KHR` and `VK_VIDEO_CODEC_OPERATION_DECODE_H264_BIT_KHR`.
- Query real H.264 profile capabilities for progressive 4:2:0 8-bit content and a YUV420 output format that supports both video-decode destination and sampled usage.
- Keep Vulkan Compute responsible for GPU-side YCbCr conversion/resize once decoded images can be consumed by the shader path.
- Keep animated WebP encoding in Go CPU code.
- Fail closed when the Vulkan Video support or the full decoder is unavailable.

## Non-goals and invariants

- Do not use Android MediaCodec from the `.gpu` path.
- Do not fall back to Go software decoding from the `.gpu` path.
- Do not claim a capability probe is an implemented decoder.
- Do not change the normal `auto`, `mediacodec`, or `go` decoder paths used outside strict `.gpu` mode.
- Do not change `GOMAXPROCS`, CPU concurrency, memory-controller policy, or any existing device settings.
- Do not change Whatsmeow transport, yt-dlp H.264 selection, MP4 remux, audio extraction, FIGSOM, image stickers, GIF stickers, sticker metadata, or output byte limits.
- Do not merge this stacked test branch or enable it in the production bot.

## Approaches considered

1. **MediaCodec decode + Vulkan Compute resize + Go WebP:** available on more Android devices, but it does not satisfy the requested Vulkan-only video path.
2. **Vulkan Video H.264 decode + Vulkan Compute processing + Go WebP:** selected. It is the only route that genuinely performs video decoding through Vulkan. If the device driver does not expose the required queue, profile, and output format, strict animated `.gpu` mode remains unavailable rather than quietly changing backends.

## Capability gate

A device is considered a candidate for the decoder implementation only when all of the following are true:

1. The driver exposes the three required Vulkan Video extensions.
2. A queue family supports H.264 decode operations.
3. At least one progressive Baseline, Main, or High H.264 profile supports 4:2:0 8-bit content.
4. The profile exposes a YUV420 video-decode destination format with sampled-image usage, so a Vulkan shader can consume the decoded output.

Passing this gate does not mean decoding works. A complete implementation still needs container demux, H.264 access-unit parsing, SPS/PPS session parameters, DPB/reference management, bitstream buffers, Vulkan synchronization, output-image conversion/resize, and end-to-end validation against real files.

## Acceptance criteria for this phase

- The probe reports queue/profile/output-format support, not extension presence alone.
- `gpu-probe video` clearly labels the result as capability-only.
- Strict `.gpu` video selection never calls MediaCodec or the Go decoder.
- Static `.gpu` generation and ordinary video processing remain unchanged.
- CI compiles the host helper and Android ARMv7/ARM64 helpers and runs the Go/Node regression tests.
- Actual GE8320 capability and end-to-end decode status are reported only after running the helper on the phone.
