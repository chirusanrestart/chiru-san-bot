# go-avkit software decoder experiment

This is a compile-only compatibility probe for the pure-Go
`github.com/go-avkit/decode` decoder and `github.com/go-avkit/avkit/container`
demuxer. It replaces the removed Android-14-only hwmediacodec experiment.

## Why this candidate

- No Android API 34 / Android 14 runtime requirement.
- Pure Go, no CGo and no FFmpeg executable.
- Supports H.264 and HEVC/H.265, plus VP8 and VP9 through go-avkit/vpx.
- Container support is provided by go-avkit/avkit, including MP4 and WebM.
- The project toolchain is Go 1.27.5, matching this upstream module's minimum.

## Important codec limitations

The decoder documents profile limits. For example, H.264 interlaced/FMO/ASO,
High 10, 4:2:2 and 4:4:4 streams are refused; VP8/VP9 support is profile 0,
8-bit 4:2:0. Unsupported profiles must remain on the existing fallback.

## What CI checks

- Linux AMD64 compile with CGO disabled.
- Android ARMv7 and ARM64 cross-compilation with CGO disabled.
- The probe only confirms package/API compatibility and linking. It does not
  claim successful real-world decoding or acceptable performance.

## Integration policy

- Existing FFmpeg processing remains unchanged.
- No automatic backend selection is enabled in the bot.
- No production installer assets are published by this experiment.
- Before integration, test representative MP4 and WebM files, supported and
  unsupported codec profiles, output frame correctness, memory use, CPU use,
  and performance on the A10s and VPS.
