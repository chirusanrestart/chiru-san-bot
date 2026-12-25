# Experimental Go video sticker backend

This backend decodes MP4/WebM in Go and writes one animated WebP in Go. It does not invoke FFmpeg or ffprobe.

## Enable explicitly

Set:

```sh
CHIRU_VIDEO_STICKER_BACKEND=go
```

The existing FFmpeg encoder remains the default when the variable is unset or set to `ffmpeg`. If `go` is selected but the Go media-engine binary is missing, the command fails clearly instead of silently switching to FFmpeg.

The media engine can also be called directly:

```sh
chiru-media-engine video-sticker-webp INPUT OUTPUT [QUALITY] [MAX_OUTPUT_BYTES]
```

Defaults are quality 76 and 1,000,000 output bytes. The optional byte limit is used by FIGSOM to reserve space for its audio payload and metadata.

## Pipeline

1. `go-avkit` opens the MP4/WebM container and decodes the first video track.
2. Decoded 8-bit YUV 4:2:0 frames are sampled at up to 15 FPS, retaining presentation-timestamp durations.
3. Up to 32 frames and at most 32 MiB of RGBA buffers are accumulated per batch. An individually oversized frame is handled alone.
4. The existing Vulkan helper resizes the batch when available. Go's existing `fitToSquare` is the CPU fallback.
5. `github.com/deepteams/webp/animation` produces a single animated WebP.

## Current limits

- Regular input file, 1 byte to 64 MiB.
- One video track, up to 15.1 seconds, 15 FPS and 227 output frames.
- Initial pixel format support: 8-bit YUV 4:2:0 only.
- Unsupported codecs/profiles, corrupt frames, and unsupported pixel formats return an error.
- Output is limited to 1,000,000 bytes by default, or the smaller caller-supplied budget.
- The decoder is software-only. Vulkan accelerates the frame resize step, not H.264/HEVC decoding or WebP encoding.

The Go backend is experimental and opt-in. CI compilation does not prove that real-world files decode correctly or that speed is acceptable on the Samsung A10s. The upstream decoder's own benchmarks show that its H.264/HEVC software decode can be slower than FFmpeg on some tested hardware. Do not enable this backend by default until representative MP4 and WebM files, codec profiles, output playback, memory use and A10s performance have been checked.

The static-image pipeline, GIF-to-WebP command, existing FFmpeg video path and FIGSOM audio extraction path are unchanged.
