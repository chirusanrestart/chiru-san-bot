# go-avkit software decoder experiment

This isolated experiment checks real media decoding with the pure-Go
github.com/go-avkit/decode decoder and github.com/go-avkit/avkit/container
demuxer. It is not connected to production bot commands.

## Runtime probe

Build the probe for the target platform, then run:

    ./go-avkit probe /path/to/sample.mp4
    ./go-avkit probe "/path/to/video with spaces.webm" 180

The command opens the media container, lists its tracks, decodes up to 120 video
frames per video track by default, and decodes each audio track. The optional
frame count is limited to 1-300. It prints JSON with codec/track details,
decoded frame and PCM counts, elapsed time, Go heap allocation total, and the
runtime architecture/parallelism.

Safety bounds for this first probe:

- Input file: 64 MiB maximum.
- Video: 120 frames by default, 300 maximum.
- Decoded PCM: 16 MiB maximum.
- MP4 is read through the container's disk-backed reader. Matroska/WebM parsing
  walks the file as a stream, so the input size cap also bounds that path.

The probe reports decoder failures rather than silently claiming that a codec
worked. total_allocated_bytes is cumulative Go heap allocation during the
probe, not peak resident memory.

## Why this candidate

- No Android API 34 / Android 14 runtime requirement.
- The decoder and container parser are pure Go; no FFmpeg executable or
  CGo-based codec dependency is used.
- Android ARMv7 still uses the Android NDK and CGO-enabled external linking
  because the Go toolchain requires it for that target. This is a platform
  linker/runtime prerequisite, not a CGo-based decoder dependency.
- Documented video decoding includes H.264, HEVC/H.265, VP8 and VP9.
- Documented audio decoding includes AAC, MP3, FLAC and Opus; other profiles
  may be refused before decoding.
- The project toolchain is Go 1.27.5.

## Important codec limitations

The decoder documents profile limits. For example, H.264 interlaced/FMO/ASO,
High 10, 4:2:2 and 4:4:4 streams are refused; VP8/VP9 support is profile 0,
8-bit 4:2:0. Unsupported profiles must remain on the existing fallback.

## What CI checks

- Linux AMD64, Android ARM64 and Android ARMv7 compilation.
- Unit tests for safe probe argument handling.
- Linux go test ./... and go vet ./....
- The Actions build checks compile/link compatibility; it does not prove that
  real-world clips decode correctly or that performance is acceptable on the
  A10s or VPS.

## Integration policy

- Existing FFmpeg processing remains unchanged.
- No automatic backend selection is enabled in the bot.
- No production installer assets are published by this experiment.
- Before integration, test representative MP4 and WebM files, supported and
  unsupported codec profiles, output frame correctness, peak memory, CPU use,
  and performance on the A10s and VPS.
- This decoder probe produces no GIF, animated WebP, H.264 MP4 or Opus output.
  Separate encoders/muxing decisions are required before replacing those
  production paths.
