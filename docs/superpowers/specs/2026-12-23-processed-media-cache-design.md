# WhatsApp Remote Media Reference Cache

## Goal

Reuse media already uploaded to WhatsApp without retaining source or processed media files on the phone. The local cache stores only lookup keys and upload metadata. On a valid hit, Whatsmeow sends a fresh WhatsApp message using the existing remote media reference, skipping the Node download/conversion pipeline.

## Storage boundary

- WhatsApp remains the remote media host.
- The device stores only metadata in the existing data/media-cache.sqlite namespace: hashes, DirectPath/URL, MediaKey, file lengths, sidecar/thumbnail references, pack protobuf metadata, upload time, and expiry.
- No source image, processed sticker, GIF, pack ZIP, or audio bytes are persisted as cache artifacts.
- Existing command pipelines may still use short-lived temporary files while processing a cache miss; their current cleanup behavior remains responsible for removing them.
- MediaKey is decryption material. The existing SQLite file permissions and Go-owned namespace isolation must remain intact.

## Expiration

The initial local maximum is **24 hours from upload**. When WhatsApp supplies a signed CDN expiry (oe) in the upload URL or DirectPath, the usable expiry is the earlier of:
- the signed expiry minus the existing five-minute safety margin; or
- upload time plus 24 hours.

If no signed expiry is supplied, use upload time plus 24 hours. A cache hit never renews or extends the expiry. A new upload creates a new reference and a new expiry. Expired records are pruned on cache initialization and removed when looked up. If WhatsApp rejects a reference before its recorded expiry, invalidate that logical reference and the matching content-addressed upload record, then fall back to the existing download/process/upload path.

WhatsApp message timestamps identify the source message; they are not cache TTL clocks. Source identity uses the WhatsApp chat JID, message ID, participant (when available), and media type. messageTimestamp may be retained for diagnostics later, but it does not determine expiry.

## Two-level key model

1. **Content key:** the existing Go cache hashes the final processed bytes, account/session scope, and media kind. This prevents uploading the same output bytes to WhatsApp twice.
2. **Logical reference key:** a deterministic SHA-256 key maps a source operation to the upload metadata already stored under its content key. This lookup happens before Node downloads or processes the source.

The logical key includes the operation name, source identity or normalized query, and every output-affecting option. It is account-scoped again by the Go cache entry ID. Alias rows copy the original upload expiry unchanged. They contain no media bytes.

## Current integrations

- .s: key from the original quoted/direct WhatsApp message identity, source media type, animation state, and sticker author/name. It checks the reference before download/conversion and supplies the key on the normal send so Go can save the alias after a successful upload.
- .pack: key from normalized query, requester, and pack metadata. rememberMegapack still runs for every request. Batch pack commands bypass the alias to avoid re-sending the same pack for every batch item. The original complete pack metadata is kept with the remote upload record so a hit can reconstruct the StickerPackMessage without the original ZIP or thumbnail files.
- Generic Go reference lookup supports image, video, audio, document, sticker, and sticker-pack message kinds; command-level aliases should be added only where stable source identity and exact output options are known.

## Failure and compatibility behavior

- Missing key, missing row, expired row, or rejected WhatsApp reference is a cache miss.
- Cache lookup failures in .s/.pack are logged and fall through to the current pipeline.
- The Whatsmeow content-hash upload cache remains in place.
- Node-owned download-content rows remain excluded from the Go bridge; Go-owned media reference rows remain within whatsmeow-media-cache:v1.
- Baileys paths are unchanged and continue to use their current send flow.
- The work stays on migration/video-media-cache; PR #47 remains draft until CI and device verification are complete.

## Next integrations

Add the same logical-reference pattern to .lote, deterministic image conversions (.hd, .hd2–.hd6, .upscale, .upscale2, .toimg, .nord), .togif, .figsom, and .casar render output where a stable pre-processing key can be derived. Do not cache metadata-only commands, AI generation, or externally stateful actions. .mp3/.mp4 URL download caching remains a separate existing mechanism and must not be silently converted into persistent local artifact storage.
