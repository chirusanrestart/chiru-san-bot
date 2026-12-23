# Chiru Whatsmeow Engine Design

Date: 2026-12-23
Status: Approved for planning
Target integration repository: `chirusanrestart/chiru-san-bot`
Implementation engine repository: the existing local Whatsmeow test project / dedicated fork; its GitHub remote is not currently visible through the connected account and must be identified before code changes.

## Intent

Make a Chiru-maintained Go fork of Whatsmeow the bot's only WhatsApp transport engine. Keep Node.js as the application and command layer. Port the useful behaviors proven in Baileys into native Go/Whatsmeow code where they are missing, and expose a stable compatibility bridge so existing Chiru commands and services do not need a wholesale rewrite.

The reason is to retain the lower-CPU Go runtime already observed in the user's Whatsmeow test while closing the feature gaps that currently make Baileys attractive, especially reactions, sticker packs, and FigSom.

## Goals

- One connected WhatsApp client at runtime: the Chiru Whatsmeow engine.
- Preserve the existing Node.js command system, services, configuration conventions, and user-facing behavior.
- Own a maintainable Whatsmeow fork with a small, documented patch surface.
- Expose the required outgoing methods and incoming events through the existing working Node/Go bridge, after that bridge is inspected.
- Port sticker-pack upload, thumbnail upload, protobuf construction, and relay behavior.
- Support sticker-with-audio (FigSom) through the generated Whatsmeow protobuf types and the Whatsmeow media upload pipeline.
- Expose ordinary message reactions and their incoming event data to Node.js.
- Verify functional behavior and resource usage on the supported Android/Termux and Linux targets.

## Non-goals

- Rewriting Chiru's command handlers or business logic in Go.
- Maintaining Baileys and Whatsmeow as two simultaneously connected clients after migration.
- Replacing existing media processing services, FFmpeg pipelines, or the Melissa API unless a measured compatibility need requires it.
- Performing broad refactors unrelated to the transport migration.
- Copying Baileys internals wholesale or depending on its private runtime APIs.

## Existing migration work discovered after the initial draft

- The repository already has a `migration/whatsmeow` branch, seven commits ahead of `main` as of this planning session.
- That branch contains `src/services/whatsmeowCompat.js` and `tests/whatsmeowCompat.test.js`. The normalizer is a reusable starting point and must be preserved and extended rather than replaced.
- It also contains `docs/superpowers/specs/whatsmeow-migration.md`, an earlier migration plan, and `.github/workflows/go-android.yml`. The existing workflow anticipates Go source under `whatsmeow/`, supports Android ARMv7 and ARM64, and currently skips the build when `whatsmeow/go.mod` is absent.
- The root of `migration/whatsmeow` does not currently list a `whatsmeow/` source directory. The separate local test checkout mentioned in the conversation was not found as a GitHub repository at `chirusanrestart/chiru-whatsmeow-test` (GitHub returned 404). Treat the migration branch as the versioned baseline and inspect/reconcile the actual local Go test project before creating or moving any Go source.
- The older migration spec already records two blockers that remain relevant: Whatsmeow's outgoing StickerPackMessage send path needs verification/fixing, and the sound-sticker schema must match the Go protobuf revision used by the runtime.
- The new fork design extends the existing migration work. It does not authorize deleting the old compatibility adapter, changing the old branch, or copying unknown local files.

## Current state observed in the Chiru repository

- `package.json` is an ES module Node application with `src/app.js` as its entry point and Baileys `7.0.0-rc14` as a dependency.
- `src/services/stickerPack.js` already implements a working-reference flow for pack creation: ZIP creation, pack encryption and hashing, upload, thumbnail upload, StickerPackMessage construction, and relay. It currently relies on Baileys-specific helpers and mutable media maps; the Go implementation must reproduce protocol behavior, not copy those runtime dependencies.
- `src/services/stickerAudio.js` currently patches Baileys' StickerMessage encoder to append the audio-message field. The current Whatsmeow generated protobuf schema already exposes the StickerMessage audio oneof at field 26, so the Go port should use that typed field rather than a JavaScript encoder patch.
- `src/commands/member/figsom.js` separates sticker generation, audio extraction, and message sending. Keep the existing media-processing behavior and replace only the transport-specific send path.
- The separate local Whatsmeow test checkout is not exposed as a GitHub repository under `chirusanrestart/chiru-whatsmeow-test` (404). The versioned migration baseline is the `migration/whatsmeow` branch described above. Do not assume the local test checkout's remote URL, overwrite it, or recreate its state; inspect and reconcile it before modifying its code.

## Approaches considered

1. **Maintain two WhatsApp clients (Baileys + Whatsmeow).** Rejected for the production architecture because it duplicates sessions, connections, event handling, and resource usage; it would also preserve the operational complexity the migration is meant to remove. Temporary side-by-side tests may be used only in isolated test accounts or controlled test runs, never as a permanent dual-client runtime.
2. **Keep upstream Whatsmeow unchanged and implement everything in an external Go adapter.** This minimizes fork maintenance, but cannot cleanly express missing upload media mappings or protocol-level helpers without duplicating internals or relying on fragile workarounds.
3. **Maintain a small Chiru Whatsmeow fork and a Node compatibility bridge.** Chosen. It keeps protocol changes close to the Go transport, reuses upstream functionality where it already exists, and preserves the Node application layer.

## Architecture

- **Whatsmeow fork (Go):** owns login/session state, connection lifecycle, encryption, message send/receive, media upload/download, protocol protobufs, and WhatsApp events.
- **Chiru protocol extensions (Go):** adds only the missing media types, upload mappings, message-building helpers, serialization, and event normalization required by Chiru.
- **Node bridge:** reuses the already-working local bridge protocol once inspected. It provides request/response methods for sends and media operations, plus a bounded event stream for incoming messages, reactions, receipts, group updates, and connection state. Do not invent a new IPC protocol before inspecting the test project.
- **Node bot:** remains responsible for commands, permissions, menus, AI, games, media generation, business rules, and existing persistence unrelated to WhatsApp session keys.

The bridge must have explicit request IDs, bounded queues, cancellation/timeouts, structured errors, version/capability negotiation, and clean shutdown. Large media should use streaming or file references when the current bridge supports them; avoid base64 copies of large buffers unless required by the existing contract.

## Protocol and feature design

### Reactions

- First inspect the actual Whatsmeow version in the test project. Current upstream contains `Client.BuildReaction` and reaction decryption support; do not duplicate those methods without evidence they are absent in the pinned revision.
- Add or repair bridge methods for sending, removing, and receiving ordinary message reactions.
- Map Whatsmeow events to a stable Node event shape, preserving target message key, sender, chat, emoji, timestamp, and remove/update semantics where present.
- Newsletter reactions are a separate API and are not part of the first migration milestone unless Chiru already depends on them.

### Sticker packs

- Reuse the Chiru `stickerPack.js` behavior as a protocol reference: ZIP entries, unique content-based filenames, tray icon, per-sticker metadata, pack metadata, hashes, media keys, direct paths, and outgoing StickerPackMessage.
- Use Whatsmeow's `MediaStickerPack`, `UploadReader`, and generated `waE2E.StickerPackMessage` types when supported by the pinned upstream version.
- Add a dedicated sticker-pack thumbnail media type and upload-path mapping if absent. The required HKDF info is the exact WhatsApp sticker-pack-thumbnail key label; verify it against the current Baileys mapping and protocol behavior before implementation. Do not reuse the generic link-thumbnail key label.
- Preserve the two-upload relationship: pack and thumbnail use the pack's media key where required by the protocol. Confirm the exact key reuse, hashes, paths, and fields with tests and controlled WhatsApp delivery.
- Keep ZIP creation and upload streaming/bounded to avoid holding multiple full pack copies in RAM.

### FigSom

- Keep the existing FFmpeg/API generation path in Node initially.
- Upload the WebP sticker with the normal sticker media type and the audio track with the appropriate audio media type.
- Build the outgoing `waE2E.StickerMessage` using the generated audio oneof (`StickerMessage_AudioMessage`) instead of patching a JavaScript protobuf encoder.
- Test both the protobuf encoding and actual delivery/playback in a controlled WhatsApp client. Schema presence alone is not proof that the server accepts the combined message.

### Other interactions

- Inventory the actual Chiru command usage and Baileys calls before porting additional features.
- Prioritize only behaviors that Chiru currently uses: text, quoted replies, mentions, media, stickers, reactions, receipts, group metadata/participant updates, and connection/pairing events.
- Keep unsupported or unverified protocol operations out of the compatibility surface until demonstrated by tests.

## Compatibility and data safety

- Do not reuse Baileys authentication keys as Whatsmeow session data. Keep Whatsmeow's store authoritative for the Go client.
- Preserve the existing `.env`, application data, and command services. Do not rename environment variables or reset sessions as part of the first implementation.
- Never allow both clients to connect with the same account/session simultaneously. Migration and rollback must be explicit.
- Maintain the existing Baileys runtime as the fallback until the Go engine passes the acceptance gates. The final production switch is a separate, reversible change.
- Preserve current Node command signatures where practical; where signatures differ, add a small adapter rather than editing many command handlers.

## Licensing and upstream policy

- Keep Whatsmeow's MPL-2.0 license notices and required source-availability obligations for distributed modifications to MPL-covered files.
- Treat Baileys (MIT) as a behavior/protocol reference. Prefer an independent Go implementation over copying Baileys source. If any Baileys code is copied or translated in a way that may be derivative, record provenance and retain the applicable copyright and license notices; review the license implications before distribution.
- Keep upstream Whatsmeow changes isolated from Chiru-specific extensions where feasible so rebasing remains manageable.

## Performance expectations

- Preserve the observed Go CPU improvement as a hypothesis to measure, not a guaranteed result.
- Use bounded concurrency, streaming media paths, and explicit backpressure. Avoid unbounded goroutines, duplicate buffer copies, or parallel uploads without a tested need.
- Record baseline CPU, RAM, message latency, pack-send latency, and failure rate before and after each major transport milestone on the same hardware and test workload.

## Acceptance criteria

1. The fork builds for each supported target and passes `go test ./...`.
2. The Node bridge starts, negotiates capabilities, reports connection state, and shuts down without leaked processes or unbounded queues.
3. Existing core Chiru commands work through the Go engine without changing their business logic.
4. Text, quoted replies, media, stickers, receipts, and group events pass controlled integration tests.
5. Ordinary reactions send, remove, and arrive as normalized Node events.
6. A sticker pack with static and animated stickers uploads, sends, and opens in an official WhatsApp client; metadata and thumbnail display correctly.
7. FigSom sends a sticker with audio and is accepted and playable in a supported WhatsApp client.
8. Session isolation, rollback to Baileys, and preservation of existing user data are verified.
9. Performance is measured against the existing baseline; no performance claim is made without comparable measurements.

## Implementation calls left to the builder

- Identify the real local Whatsmeow test project and its current branch, commit, bridge transport, pinned upstream commit, Go version, and supported Android architectures before changing code.
- Select the smallest safe upstream base and inspect current upstream APIs against the pinned test project.
- Decide whether each protocol gap belongs in a minimal upstream fork patch or a Chiru extension package.
- Define test fixtures and controlled WhatsApp integration steps without exposing session credentials.
- Keep the work incremental, test-first, and reversible. The first code milestone should establish a reproducible fork/build and bridge contract; do not combine it with a production migration.
