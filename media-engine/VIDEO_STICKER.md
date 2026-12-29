# Experimental Go video sticker backend

This branch adds one isolated replacement for the video-to-animated-WebP step. It does not replace FFmpeg globally and does not change audio extraction, video downloads, H.264 selection, MP4 remuxing, still-image conversion, or GIF conversion.

## Enable for the test bot

Set this in the test bot's .env:

    CHIRU_VIDEO_STICKER_BACKEND=go

Without the variable, the current FFmpeg animated-sticker path remains the default. Set it to ffmpeg to force the previous implementation. Selecting go is explicit: unsupported input or a missing Go binary returns an error rather than silently invoking FFmpeg.

## Pipeline

1. go-avkit opens the MP4/WebM container and decodes the first video track.
2. Decoded 8-bit YUV 4:2:0 frames are sampled at up to 15 FPS, retaining presentation-timestamp durations.
3. Up to 32 frames and at most 32 MiB of RGBA buffers are accumulated per batch.
4. The existing Vulkan helper resizes the batch when available. Go's existing fitToSquare is the CPU fallback.
5. github.com/deepteams/webp/animation produces one 512x512 animated WebP. The output-byte budget reserves space for WhatsApp sticker metadata.

## Current limits

- Regular input file, 1 byte to 64 MiB.
- One video track, up to 15.1 seconds, 15 FPS and 227 output frames.
- Initial pixel-format support: 8-bit YUV 4:2:0 only.
- Unsupported codecs/profiles, corrupt frames, and unsupported pixel formats return an error.
- The decoder is software-only. Vulkan accelerates frame resizing, not H.264/HEVC decoding or WebP encoding.

The backend is experimental. CI checks do not prove acceptable runtime or compatibility with every real-world file on the Samsung A10s. Test representative MP4 and WebM files, playback, memory use and latency before considering wider enablement.

FFmpeg remains available for every existing path other than video stickers when the Go backend is explicitly selected.
