# Local Media Integration Design

## Goal

Use the existing Chiru Go/Vulkan media engine and existing local FFmpeg pipelines for the requested commands, without calling the Melissa external media API.

## Decisions

- Static image stickers from `.s`, `.autosticker`, and `.lote` use the existing `gpu-sticker-webp` command through `createSticker`. The Go helper remains responsible for Vulkan when available and CPU fallback otherwise; missing helper binaries retain the established FFmpeg fallback.
- Animated `.s` and `.figsom` continue through `encodeAnimatedSticker`, which already probes FFmpeg Vulkan and falls back to CPU encoding. FIGSOM audio extraction remains local FFmpeg/Opus work on CPU.
- `.lote` uses a small local Buffer-to-sticker adapter and preserves its existing FIFO pack queue, size limits, order, and transport behavior.
- Sticker-pack thumbnails for `.lote` and `.autosticker` pass an explicit `localOnly: true` option. Other pack callers keep their existing behavior.
- `.casar` uses the existing local FFmpeg card renderer. The current Vulkan helper is a still-image resize engine, not a 1080x1350 SVG/card compositor, so wedding-card rendering is not described as GPU accelerated.
- No changes to unrelated commands or to Melissa API support used elsewhere in the bot.

## Compatibility constraints

- Preserve media reference cache keys, sticker metadata, animated sticker limits, FIGSOM audio payload limits, Lote pack size/session behavior, and WhatsApp transport.
- Keep temporary files isolated and remove them on both success and error.
- Do not add dependencies or change the Go CLI contract.
