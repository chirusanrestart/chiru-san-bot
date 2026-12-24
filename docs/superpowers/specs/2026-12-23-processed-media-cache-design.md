# Processed Media Cache Design

## Goal

Repeated media commands should reuse already-downloaded source bytes and already-generated output when the source identity/content and every output-affecting option are identical. A cache hit must skip expensive API/FFmpeg conversion, repeated Pinterest search/download for the same pack, and repeat downloads of the same quoted WhatsApp image where a stable message ID is available.

## Current findings

- `.s` downloads the source and runs the Melissa API or local sticker encoder on every invocation.
- `.pack` records query history, then searches/processes a new pack on every invocation. The history record is not an artifact cache.
- `.hd` and `.hd2` through `.hd6`, `.upscale`, `.upscale2`, `.toimg`, `.togif`, `.figsom`, and `.nord` perform deterministic media transformations without a shared processed-output cache.
- `.lote` processes each incoming image through the sticker API and can reuse the same per-image sticker result.
- `.casar` must still register the marriage and build its current caption/date; only the final card rendering may be reused when its complete SVG input is identical.
- `.mp4` already uses the URL-based download cache. `.mp3` currently calls the downloader without it.
- The Go Whatsmeow cache stores WhatsApp upload references, not Node's processed output files. Its SQLite bridge currently excludes only the Node download-cache prefix.

## Design

Create one Node-owned, content-addressed processed-artifact cache backed by the existing `data/media-cache.sqlite` metadata table and files under `downloads/processed-media-cache/`.

The public interface is `getOrCreateMediaArtifacts({ operation, input, options, produce, ttlMs, maxCacheBytes, cacheDirectory })`. `input` is a Buffer or string; the cache key includes the operation name, SHA-256 of the input, stable serialization of all output-affecting options, and a cache/pipeline version. `produce` returns one Buffer or an array of Buffers. The result is `{ artifacts: Buffer[], cacheHit: boolean }`.

Default TTL and total cache limit match the existing download cache: six hours and 512 MiB. Files are written to a temporary per-key directory and atomically promoted; SQLite metadata is written only after artifact writes succeed. Expired, missing, size-mismatched, or unreadable artifacts are treated as cache misses and removed safely. Eviction considers only this cache's own namespace and uses least-recently-used metadata. Concurrent identical requests share one in-flight producer. Cache read/write failures must not prevent the existing command pipeline from completing.

Add `getMessageMediaCacheIdentity(msg, mediaType)` and `downloadMediaCached(message, mediaType, identity)` for image/sticker inputs. The identity includes the chat JID, source message ID, source participant, and media type. For quoted messages, use the quoted message's stanza ID/participant; for directly attached media, use the current message key. If a stable ID is unavailable, fall back to the current download path. This allows repeated commands against the same WhatsApp message to reuse the original bytes without downloading them again. When the same photo is sent as a new message, the processing cache still hits by source-content hash after the new download.

Use the Node-owned key prefix `processed-media:v1:`. The Whatsmeow SQLite bridge must exclude both `download-content:v1:` and `processed-media:v1:` records from data returned to Go; Go-owned Whatsmeow media records remain unchanged.

## Command coverage

- Source image/sticker download reuse: `.s`, `.hd`, `.hd2` to `.hd6`, `.upscale`, `.upscale2`, `.toimg`, `.nord`, and `.lote`.
- Processed sticker: `.s` and per-image `.lote`, keyed by source content and exact sticker metadata/encoder options.
- Whole pack: `.pack`, keyed by normalized search query plus exact output metadata/requester fields. `rememberMegapack` still runs for every command. Cache only a complete pack with at least five valid stickers.
- Image transformations: `.hd`, `.hd2` to `.hd6`, `.upscale`, `.upscale2`, `.toimg`, and `.nord`. Dimensions, profile, aspect-ratio mode, and other output-affecting options are part of each key.
- Video transformations: `.togif`, keyed by video content and duration; `.figsom`, keyed by video content and encoder settings, storing sticker and audio as one artifact set.
- Wedding card: `.casar` caches only the render keyed by the complete SVG. Marriage creation, participant lookup, caption, and date calculation still run normally.
- Download: `.mp3` will use the existing `Downloader.downloadCached` path, matching `.mp4`. `.mp4` is unchanged.

No dedicated cache is added to metadata-only commands such as `.autor`, `.nomefig`, `.nomepack`, `.autorpack`, or `.metapack` in this change. No AI generation result or externally stateful action is cached.

## Safety and compatibility

- Cache metadata and artifacts are Node-owned; source and processed image files use private filesystem permissions.
- No cache database, session database, or existing media is deleted as part of rollout.
- Cache misses and cache storage failures retain the current API/local fallback behavior.
- The Go media cache and native sticker-pack transport remain responsible for WhatsApp upload reuse.
- The Baileys rollback path and production/default runtime behavior are not intentionally changed.
- Changes stay on `migration/video-media-cache`; the PR remains draft until device tests and CI verification are complete.
