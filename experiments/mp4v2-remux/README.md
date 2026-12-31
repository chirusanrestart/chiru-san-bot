# Chiru MP4 remux helper

This helper has one job: copy the first video track and the first audio track (when present) from an MP4 into a new MP4.

It uses the MP4v2 `MP4CopyTrack` API. That operation copies media samples without decoding or encoding them; samples are read and written one at a time. It is not a video decoder or encoder.

## Deliberate scope

- Copies the first video track.
- Copies the first audio track when the input has one.
- Does not copy subtitles, data tracks, chapters or global metadata.
- Does not change codecs or convert unsupported codecs.
- Rejects unreadable MP4s and incomplete output files.

Node.js still validates the input and output with `ffprobe`. If this helper is missing or fails, the Whatsmeow video service falls back to FFmpeg using `-c copy` only. It never falls back to transcoding.

## Build

The build expects the upstream MP4v2 source tree at version 2.1.3:

```sh
git clone --depth 1 --branch v2.1.3 https://github.com/enzo1982/mp4v2.git /tmp/mp4v2
cmake -S experiments/mp4v2-remux -B build/mp4v2-remux \
  -DMP4V2_SOURCE_DIR=/tmp/mp4v2 \
  -DCMAKE_BUILD_TYPE=Release
cmake --build build/mp4v2-remux --parallel
```

The GitHub Actions workflow builds Android ARMv7 and ARM64 binaries with the Android NDK. The Termux installer verifies the release checksum before installing the helper at `media-engine/dist/chiru-mp4-remux`.

## Third-party license

MP4v2 2.1.3 is distributed under the Mozilla Public License 1.1. Its license text is included as `MP4V2-LICENSE`. Upstream source: https://github.com/enzo1982/mp4v2/tree/v2.1.3

This helper does not modify MP4v2 source files.
