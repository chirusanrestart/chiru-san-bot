# Whatsmeow migration specification

## Goal

Replace Baileys as Chiru San's WhatsApp transport while keeping the existing Node.js command system and business logic working with the smallest practical set of changes.

## Fixed constraints

- Keep the project in Node.js ESM; do not rewrite commands or services in Go.
- Keep existing command names, aliases, gacha systems, databases, APIs, queues, and performance controls.
- Put transport-specific behavior behind one compatibility layer that exposes only the methods the existing bot actually uses.
- Normalize incoming Whatsmeow messages to the current message shape consumed by CommandHandler and commands.
- Do not delete, reset, overwrite, or migrate the Baileys auth database/directory in place.
- Store Whatsmeow's device session separately, in its own persistent SQLite file.
- Keep the current Baileys implementation available for rollback until parity tests pass.
- Do not remove Baileys dependencies or auth code before all remaining Baileys imports have been replaced and the transport cut-over is verified.
- Do not claim support for Android/Termux from prebuilt binaries unless a compatible build and runtime test exist.
- Do not disable a feature just because the candidate transport lacks an API.

## Required behavior

The migration must preserve:
- Text messages, replies/quotes, message edits, reactions, mentions, and deletions where the existing bot uses them.
- Image, video, audio, document, ordinary sticker, and media download paths.
- Group metadata, participant administration, profile picture lookup, presence, privacy settings, pairing, and connection lifecycle handling.
- Incoming-message handling, group ranking/welcome events, duplicate prevention, and available history synchronization.
- Sticker packs created by src/services/stickerPack.js, including the ZIP upload and separately uploaded thumbnail encrypted with the pack media key.
- Sound stickers created by src/services/stickerAudio.js and .figsom, retaining the nested audio payload.
- Existing command behavior without broad refactors.

## Platform requirements

The candidate @whatsmeow-node/whatsmeow-node package documents prebuilt binaries for macOS, Linux, and Windows x64/arm64, but not Android/Termux. If Termux remains a required execution target, the bridge needs a verified Android-compatible build before release.

## Known blockers

- The candidate package's current upstream pin is older than the upstream schema revision that added the sound-sticker audio field. Use a bridge binary built against a revision that contains the field and verify by an actual send/receive test.
- Upstream whatsmeow currently has issue #1370 open for StickerPackMessage sending: stanza classification is missing, and its public upload method cannot upload the thumbnail with the pack ZIP's existing media key. A tested Go-side fix or equivalent implementation is required before the existing sticker-pack feature can be preserved.
- The existing bot has Baileys-specific media downloads and private Baileys imports in sticker-pack code. These must be replaced behind a narrow adapter; simply swapping the connection constructor is insufficient.

## Acceptance criteria

A release candidate is not ready until:
1. Every Baileys import outside the isolated rollback implementation has been removed or replaced.
2. All current Node tests and CI workflows pass.
3. Contract tests cover every method used by the current bot.
4. End-to-end tests on a real linked WhatsApp test device cover pairing, reconnect, text/reply, media receive/send, groups, participants, privacy, sound stickers, and sticker packs.
5. The target deployment architecture is confirmed and the binary starts there.
6. A measured comparison records RAM and CPU for the complete Node + Go process pair under the same workload.
7. Rollback to the preserved Baileys session is documented and tested.

## Non-goals

- Rewriting command logic in Go.
- Renaming commands or changing user-facing command behavior.
- Broad cleanup or performance refactoring unrelated to the transport swap.
- Deleting the existing Baileys session or changing main during development.
