# hwmediacodec Android experiment

This directory is an isolated compatibility probe for
`github.com/shibukawa/hwmediacodec`. It does not replace FFmpeg and is not
wired into the active sticker/video command path.

## What CI checks

- Resolves the current tagged upstream module version at workflow time.
- Builds a small `Probe` executable for Android ARMv7 and ARM64 using the
  Android NDK and API 34.
- Runs a native Linux build to catch Go API/module incompatibilities.
- Publishes build artifacts for inspection; it does not publish production
  installer assets.

## Device/runtime limitation

The upstream Android MediaCodec backend documents Android 14 (API 34) as its
supported minimum. Older Android versions may compile successfully but must
not be treated as supported at runtime. The A10s test is therefore a
compatibility check only; if its Android version is below API 34, the probe
must report no supported backend or be marked unsupported.

The library also requires Go 1.27 or newer. Android builds use
`CGO_ENABLED=1` with the NDK because purego needs the Android C runtime,
although the library itself does not contain CGo source.

## Safety of integration

- Existing FFmpeg processing remains unchanged.
- No automatic backend selection is enabled in the bot.
- No installer or production release asset is changed by this experiment.
- Integration requires successful device tests, codec capability checks,
  output validation, and RAM/CPU measurements first.
