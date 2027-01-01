# Experimental Go video sticker backend

This branch adds one isolated replacement for the video-to-animated-WebP step. It does not replace FFmpeg globally and does not change audio extraction, video downloads, H.264 selection, MP4 remuxing, still-image conversion, or GIF conversion.

## Enable for the test bot

Set this in the test bot's .env:

    CHIRU_VIDEO_STICKER_BACKEND=go

Without the variable, the current FFmpeg animated-sticker path remains the default. Set it to ffmpeg to force the previous implementation. Selecting go is explicit: unsupported input or a missing Go binary returns an error rather than silently invoking FFmpeg.

## Pipeline

1. Decoder selection uses CHIRU_VIDEO_STICKER_DECODER=auto|mediacodec|go. On Android, auto tries the NDK MediaCodec surface decoder first and falls back to go-avkit only if MediaCodec fails before it emits any frame; failures after the first emitted frame are returned.
2. The selected decoder returns 8-bit YUV 4:2:0 frames, sampled at up to 15 FPS with presentation-timestamp durations. MediaCodec output planes are copied using their row and pixel strides.
3. Up to 32 frames and at most 32 MiB of RGBA buffers are accumulated per batch.
4. The existing Vulkan helper resizes the batch when available. Go's existing fitToSquare is the CPU fallback.
5. github.com/deepteams/webp/animation produces one 512x512 animated WebP. The output-byte budget reserves space for WhatsApp sticker metadata.

## Current limits

- Regular input file, 1 byte to 64 MiB.
- One video track, up to 15.1 seconds, 15 FPS and 227 output frames.
- Initial pixel-format support: 8-bit YUV 4:2:0 only.
- Unsupported codecs/profiles, corrupt frames, and unsupported pixel formats return an error.
- Android MediaCodec may use a hardware video-decoding block when a device codec supports YUV_420_888 ImageReader output. Linux and unsupported Android devices use the portable Go decoder.
- Vulkan accelerates frame resizing, not H.264/HEVC decoding or WebP encoding. The Go animated-WebP encoder remains CPU work.
- A MediaCodec error after the first emitted frame is surfaced; the decoder never switches midway through a video. If initialization or the first frame fails before any frame is emitted, auto may restart the input with go-avkit.

The backend is experimental. CI checks do not prove acceptable runtime or compatibility with every real-world file on the Samsung A10s. Test representative MP4 and WebM files, playback, memory use and latency before considering wider enablement.

FFmpeg remains available for every existing path other than video stickers when the Go backend is explicitly selected.


## Decoder selection

- `CHIRU_VIDEO_STICKER_DECODER=auto` is the default for the opt-in Go backend. On Android it attempts MediaCodec first and falls back to go-avkit only when hardware initialization fails.
- `CHIRU_VIDEO_STICKER_DECODER=mediacodec` requires the Android NDK backend and returns an error when unavailable.
- `CHIRU_VIDEO_STICKER_DECODER=go` forces go-avkit and does not probe MediaCodec.
- This path still requires real-device checks for actual hardware codec selection, output compatibility, playback, elapsed time, and temporary storage use.

The default sticker backend remains FFmpeg. `CHIRU_VIDEO_STICKER_BACKEND=go` is still an explicit opt-in and is not enabled by these changes.
