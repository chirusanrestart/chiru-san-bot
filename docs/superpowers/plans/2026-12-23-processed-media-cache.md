# WhatsApp Remote Media Reference Cache Implementation Plan

> Execute in small, independently verifiable slices. Preserve the current fallback pipeline and the existing content-hash upload cache.

**Goal:** Reuse media that WhatsApp already hosts, without retaining source or processed media files on the phone. Persist only logical keys and WhatsApp upload metadata locally.

**Storage:** Existing Go-owned namespace in data/media-cache.sqlite. No media artifacts are written to a cache directory. Short-lived temp files used by an existing cache-miss processing pipeline are not cache artifacts and must continue to be cleaned up.

**Expiry:** 24 hours maximum from upload. If WhatsApp supplies a signed CDN expiry, use the earlier of that expiry minus five minutes or upload time plus 24 hours. Cache hits never renew an existing reference. A rejected reference is invalidated and falls back to the existing pipeline.

**Branch:** migration/video-media-cache. Keep PR #47 draft; do not merge.

**Spec:** docs/superpowers/specs/2026-12-23-processed-media-cache-design.md

## Global constraints

- Keep Go-owned Whatsmeow records in the existing namespace and preserve the Node bridge exclusion for download-content:v1: as a defensive boundary. Remove legacy download-content:v1 rows and the former downloads/content-cache directory during media-cache database initialization.
- Never write source or processed media bytes to the reference cache.
- Logical keys must include operation, source/query identity, and all output-affecting options.
- Include WhatsApp account/session scope in the Go entry ID.
- Copy the upload record's original ExpiresAt to aliases. Do not extend TTL on access.
- Cache miss, lookup error, expiry, and server rejection must fall through to the current processing path.
- Keep stateful side effects (megapack history, marriage registration, message sends) outside cache-key creation and lookup.
- Keep Baileys fallback behavior unchanged.
- Do not touch unrelated local files, session state, or user data.

## Task 1: Bound WhatsApp upload references to 24 hours

**Files:** whatsmeow/internal/mediacache/cache.go, cache_test.go

- [x] Add tests for signed CDN expiry beyond 24 hours and missing signed expiry.
- [x] Cap uploadExpiry at upload time plus 24 hours while preserving earlier signed expiry and five-minute safety margin.
- [ ] Run Go mediacache tests and verify CI.

## Task 2: Add logical reference aliases to Go media cache

**Files:** whatsmeow/internal/mediacache/cache.go, media.go, node_sqlite.go, media_test.go, stickerpack_test.go

- [x] Add reference entry IDs scoped by session, media kind, and SHA-256 key.
- [x] Add SaveMediaReference and GetMediaMessageByReference. Aliases copy the existing upload metadata and expiry without media bytes.
- [x] Store sticker-pack protobuf metadata with the upload record so the pack can be reconstructed without its original ZIP or thumbnail files.
- [x] Add invalidation for WhatsApp-rejected references; remove the matching content upload record so the next send really uploads again.
- [x] Prune expired JSON and SQLite records on cache initialization.
- [x] Add tests for alias reuse, expiry, invalidation, and pack metadata reload.
- [ ] Run Go tests and build on CI; check SQLite bridge persistence.

## Task 3: Add deterministic Node-side reference keys

**Files:** src/services/mediaReferenceKey.js, tests/mediaReferenceKey.test.js, .github/workflows/whatsmeow-media-cache.yml

- [x] Add stable SHA-256 keys from operation, source identity/query, and stable-sorted options.
- [x] Resolve quoted message identity from stanza ID/participant and direct media identity from message key.
- [x] Add tests for stable serialization, source separation, quoted identity, and missing IDs.
- [x] Include the new tests in the Whatsmeow CI workflow.
- [x] Run the focused Node helper tests locally.

## Task 4: Integrate .s reference lookup

**Files:** src/commands/member/sticker.js, src/app.js, src/services/whatsmeowRuntime.js, whatsmeow/main.go

- [x] Add the send_cached_media command so Go can send a valid remote reference without receiving a media path.
- [x] Check the logical key before downloading or converting the original source.
- [x] Attach the logical key to the normal sticker send so Go saves the alias only after upload/send succeeds.
- [x] Preserve animated-sticker metadata on cache hits.
- [ ] Test direct media, quoted media, animation, missing identity, expiry, and server-rejected-reference fallback on a linked WhatsApp device.

## Task 5: Integrate .pack reference lookup

**Files:** src/commands/member/pack.js, src/services/stickerPack.js, whatsmeow/stickerpack.go, whatsmeow/internal/mediacache/cache.go, stickerpack_test.go

- [x] Key a single pack by normalized query, requester, and output metadata.
- [x] Keep rememberMegapack outside the cache so each request is recorded.
- [x] Bypass the alias for batch pack commands.
- [x] Save full pack metadata with the upload record and reconstruct it on a cache hit.
- [ ] Test repeated .pack, a different requester, an incomplete pack, and an expired/rejected CDN reference on device.

## Task 6: Extend aliases to remaining commands

**Files:** command/service files as each path is inspected, with focused tests.

- [x] .lote: derive source-image identities and a pack alias from the ordered source list and exact pack options. Lookup occurs once the streaming collector has assembled the completed pack, so it avoids re-creating/re-uploading a repeated pack but does not skip downloading or converting the photos.
- [x] .hd, .hd2–.hd6, .upscale, .upscale2, .toimg, .nord: operation-specific keys from source message identity and exact transformation options. Skip aliases when source identity cannot be established.
- [x] .togif: key from source video identity and duration/conversion options.
- [x] .figsom: separate sticker and audio aliases; both references are required for a hit and rejected pairs are invalidated together.
- [x] .casar reviewed and intentionally excluded: marriage registration permits one successful creation per pair/group, so a repeat command exits before rendering. A final-render alias would not create a useful repeat hit; registration and participant lookup stay uncached.
- [x] .mp4: derive a key from the normalized source URL, check the WhatsApp CDN before downloading, attach the key on upload, and keep the downloaded source file temporary only.
- [x] .mp3: probe normalized URL reference keys for audio/mpeg and audio/mp4 before downloading, attach the matching MIME key on upload, and keep the downloaded audio temporary only.
- [x] Remove the old persistent local source-download cache, its DB rows, and its files during database initialization.

## Task 7: Verification and review

- [x] Run the JavaScript syntax check in GitHub Actions.
- [ ] Run tests/mediaReferenceKey.test.js, tests/mp4MediaCache.test.js, tests/mp3MediaCache.test.js, tests/loteMediaCache.test.js, tests/packMediaCache.test.js, tests/stickerCommandMediaCache.test.js, tests/derivedMediaCommandCache.test.js, tests/legacyDownloadCacheCleanup.test.js, and the existing Node media/transport tests on the latest commit.
- [ ] Run go test -race ./... and go build ./... in GitHub Actions.
- [ ] Verify the Go SQLite bridge persists aliases and prunes expired records.
- [ ] Inspect the final diff and PR checks.
- [ ] Device-test cache hit and fallback behavior with repeated .s and .pack commands.
- [ ] Do not describe the implementation as production-ready until CI and device tests pass.
