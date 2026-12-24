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

- .s: key from original quoted/direct WhatsApp message identity, input media type, animation state, and sticker metadata. Lookup happens before download/conversion.
- .pack: key from normalized query, requester, and pack metadata. rememberMegapack still runs for every request. Batch pack commands bypass the alias. The full StickerPackMessage metadata is stored with the remote ZIP/thumbnail upload record.
- .togif: key from source video identity, selected duration, MIME type, GIF playback mode, and pipeline version. Lookup happens before download/conversion.
- .hd and .hd2–.hd6: shared HD profile helper keys each profile separately, including the exact processing profile and caption.
- .upscale and .upscale2: keys include dimensions and whether the aspect ratio is preserved.
- .toimg: key from the quoted sticker message and PNG output pipeline. Uses the Whatsmeow-aware download helper on a miss.
- .nord: key from source image identity and the Nord processing pipeline.
- .figsom: two separate keys, one for the animated WebP and one for OGG audio. The Go path treats the pair atomically: both must be available before it skips processing.
- .mp4: key from normalized source URL. Lookup happens before download; source bytes stay temporary and are deleted after sending.
- .mp3: probes URL-derived keys for both audio/mpeg and audio/mp4 before downloading. The selected MIME key is attached to the upload; audio bytes stay temporary and are deleted after sending.
- .lote: derives stable source-image identities and a completed-pack alias from the ordered source list and exact pack metadata. Because the collector streams images, lookup happens only after each pack is assembled; a hit skips repacking/reuploading the final pack but does not skip source download or image conversion.
- Generic Go reference lookup supports image, video, audio, document, sticker, and sticker-pack message kinds. The logical-key alias contains only WhatsApp upload metadata and expiry.

## Failure and compatibility behavior

- Missing key, missing row, expired row, or rejected WhatsApp reference is a cache miss.
- Cache lookup failures in .s/.pack are logged and fall through to the current pipeline.
- The Whatsmeow content-hash upload cache remains in place.
- Legacy Node-owned download-content rows and files from the former downloads/content-cache directory are removed during media-cache database initialization. The Go bridge retains its namespace filter as a defensive boundary.
- Baileys paths are unchanged and continue to use their current send flow.
- The work stays on migration/video-media-cache; PR #47 remains draft until CI and device verification are complete.

## Next integrations

No further command integration is currently justified. .casar is intentionally excluded: marriage creation is a one-time stateful action per pair/group, and repeated commands are rejected before rendering, so a render alias would not provide a useful repeat hit. Do not cache metadata-only commands, AI generation, or externally stateful actions. No source or processed media bytes are persisted locally.
