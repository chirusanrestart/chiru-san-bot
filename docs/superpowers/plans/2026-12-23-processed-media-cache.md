# Shared Processed Media Cache Implementation Plan

> **For agentic workers:** Implement task-by-task with test-first changes. Keep each task independently verifiable and preserve existing fallbacks.

**Goal:** Reuse generated image, sticker, GIF, and pack artifacts when the source content and every output-affecting option are identical.

**Architecture:** One Node-side content-addressed cache returns one or more Buffer artifacts. Metadata lives in `data/media-cache.sqlite` under `processed-media:v1:`; artifact bytes live under `downloads/processed-media-cache/`. The Go bridge filters this Node-owned namespace just as it filters `download-content:v1:`.

**Tech Stack:** Node.js ESM, `node:sqlite`, SHA-256, Node filesystem APIs, existing Melissa API/FFmpeg/Whatsmeow services.

**Spec:** `docs/superpowers/specs/2026-12-23-processed-media-cache-design.md`

## Global Constraints

- Keep work on `migration/video-media-cache`; keep PR #47 draft and do not merge.
- Preserve the Whatsmeow Go upload cache and its existing `whatsmeow-media-cache:v1` records.
- Do not expose Node-owned cache records to the Go JSON/SQLite bridge.
- Default processed-cache TTL is six hours; default maximum size is 512 MiB.
- Cache errors and misses must fall through to the existing processing pipeline.
- Cache only complete, non-empty successful outputs; `.pack` requires at least five valid stickers.
- Include all output-affecting options and a pipeline version in each key.
- Keep marriage state changes, megapack history counters, message sends, and other command side effects outside cached producer callbacks.
- Do not delete existing databases, auth state, Whatsmeow session data, or current media artifacts.

## Review Focus

- Identical bytes but a different command/profile/duration/dimension must miss the cache. Test: operation/options key separation.
- The same source with different sticker author/pack metadata must not reuse incompatible EXIF. Test: metadata options produce distinct keys.
- A cache index whose file is missing, truncated, expired, or malformed must be treated as a miss. Test: invalid entry recreation.
- Multi-output operations must return a complete matching set, never a sticker without its paired audio. Test: atomic two-artifact read/write.
- Node-owned rows must remain in SQLite but must never be passed to Go. Test: bridge namespace isolation.

---

### Task 1: Shared processed-artifact cache

**Files:**
- Create: `src/services/processedMediaCache.js`
- Create: `tests/processedMediaCache.test.js`

**Interface:**
```js
getOrCreateMediaArtifacts({
  operation,
  input,             // Buffer or string
  options = {},
  produce,           // returns Buffer or Buffer[]
  ttlMs,
  maxCacheBytes,
  cacheDirectory
}) -> Promise<{ artifacts: Buffer[], cacheHit: boolean }>
```

- [ ] **Step 1: Write failing tests** for persistent hit on identical input/operation/options; cache misses when input, operation, or options differ; one producer for concurrent identical calls; persistence of multiple artifacts; and regeneration after expiry/missing/corrupt files.
- [ ] **Step 2: Run the test file and confirm the assertions fail because the cache service is not implemented.**
- [ ] **Step 3: Implement the cache service.** Hash input bytes (or UTF-8 string), operation, stable option serialization, and cache version. Use a per-key temporary directory and atomic promotion. Store artifact count/sizes/access/expiry in SQLite. Keep in-flight deduplication and LRU eviction scoped to `processed-media:v1:`.
- [ ] **Step 4: Run `node --test tests/processedMediaCache.test.js` and confirm all cases pass.**
- [ ] **Step 5: Commit** as `feat(cache): add content-addressed processed media cache`.

### Task 2: Keep Node cache namespaces isolated from Go

**Files:**
- Modify: `src/services/whatsmeowSQLiteBridge.js`
- Modify: `tests/whatsmeowSQLiteBridge.test.js`
- Create or modify: a Node-only bridge test that does not require a local Go toolchain.

- [ ] **Step 1: Write a failing bridge test** that seeds valid Go records plus Node records under `download-content:v1:` and `processed-media:v1:`, sends a `load` request, and asserts only Go records are returned while both Node records remain readable in SQLite.
- [ ] **Step 2: Run the bridge test and confirm the new processed-media record leaks before the filter change.**
- [ ] **Step 3: Replace the single-prefix exclusion with an explicit list of Node-owned prefixes, including both existing and new prefixes. Do not change save/delete semantics for Go-owned keys.**
- [ ] **Step 4: Run the Node-only bridge tests. CI remains responsible for the Go integration test; do not require installing Go in Termux.**
- [ ] **Step 5: Commit** as `fix(whatsmeow): isolate all Node media cache namespaces`.

### Task 3: Sticker creation and packs

**Files:**
- Modify: `src/commands/member/sticker.js`
- Modify: `src/commands/member/pack.js`
- Modify: `src/services/loteCollector.js`
- Test: focused sticker/pack cache tests under `tests/`

- [ ] **Step 1: Add failing tests** proving a repeated `.s` input skips the second conversion; `.pack` with the same query and exact metadata skips Pinterest search/download/processing; different requester metadata or query misses; `.pack` does not store incomplete results; and repeated `.lote` images reuse the per-image sticker result.
- [ ] **Step 2: Run those tests and confirm they fail because each current command invokes its producer again.**
- [ ] **Step 3: Integrate `getOrCreateMediaArtifacts`.** For `.s`, key on source bytes, animated mode, pack name, author, and encoder version. For `.pack`, key on normalized query plus exact pack/requester metadata and pipeline version; keep `rememberMegapack` outside the producer. For `.lote`, cache each image's sticker result with the current pack name/publisher options.
- [ ] **Step 4: Run the focused tests and relevant existing sticker transport tests.**
- [ ] **Step 5: Commit** as `feat(stickers): reuse processed sticker and pack artifacts`.

### Task 4: Image transformations and wedding-card rendering

**Files:**
- Modify: `src/commands/member/hd.js`
- Modify: `src/utils/hd-command.js`
- Modify: `src/services/upscale.js`
- Modify: `src/commands/member/toimg.js`
- Modify: `src/commands/member/nord.js`
- Modify: `src/services/weddingCard.js`
- Test: focused image transformation/cache tests under `tests/`

- [ ] **Step 1: Add failing tests** proving repeat hits for each operation and misses for different HD profiles, upscale dimensions/aspect settings, source bytes, and wedding SVG content.
- [ ] **Step 2: Run the focused tests and confirm the cache is not consulted.**
- [ ] **Step 3: Wrap the complete remote/local producer paths in the shared cache.** Use operation-specific keys; cache only the rendered wedding image inside `renderWeddingCard`, never the marriage record, participant lookup, caption, or current date generation.
- [ ] **Step 4: Run focused tests plus existing upscale, marriage, and syntax checks.**
- [ ] **Step 5: Commit** as `feat(media): cache deterministic image transformations`.

### Task 5: Video and paired media outputs

**Files:**
- Modify: `src/commands/member/togif.js`
- Modify: `src/commands/member/figsom.js`
- Test: focused GIF/FigSom cache tests under `tests/`

- [ ] **Step 1: Add failing tests** for repeated `.togif` with identical source/duration and repeated `.figsom` with identical source/settings; assert FigSom returns both sticker and audio from the same cache entry.
- [ ] **Step 2: Run tests and confirm the producers execute again on repeat.**
- [ ] **Step 3: Cache `.togif` output by source bytes and duration; cache `.figsom` as one two-artifact result keyed by source bytes and encoder settings.**
- [ ] **Step 4: Run focused tests and existing `tests/gifConversion.test.js` and FigSom size-limit tests.**
- [ ] **Step 5: Commit** as `feat(media): cache gif and figsom processing`.

### Task 6: Audio download cache parity

**Files:**
- Modify: `src/commands/member/mp3.js`
- Modify: `tests/downloadContentCache.test.js`

- [ ] **Step 1: Add a failing audio-cache test** proving an identical audio URL and type reuse the saved file and do not invoke the downloader twice.
- [ ] **Step 2: Run it and confirm the second request downloads again through the current `.mp3` command path.**
- [ ] **Step 3: Change `.mp3` to use the existing `Downloader.downloadCached(url, { type: "audio" })` path, matching `.mp4`. Preserve returned MIME handling and cleanup semantics.**
- [ ] **Step 4: Run audio/video download cache tests and the MP3 command tests.**
- [ ] **Step 5: Commit** as `fix(mp3): reuse cached audio downloads`.

### Task 7: Full verification

- [ ] Run `node scripts/check-syntax.mjs`.
- [ ] Run all focused cache, sticker, GIF, marriage, and media transport tests.
- [ ] Run the repository's relevant Node test groups.
- [ ] Confirm GitHub Actions runs Go tests and bridge integration tests on CI. A local Termux test must not claim Go integration passed when Go is unavailable.
- [ ] Inspect the final diff for unintended changes and confirm `git status` does not contain unrelated local user data.
- [ ] Report cache behavior and any unverified environment-dependent tests without claiming success prematurely.
