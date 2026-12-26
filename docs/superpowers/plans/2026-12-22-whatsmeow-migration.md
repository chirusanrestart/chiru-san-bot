# Whatsmeow migration implementation plan

> **For agentic workers:** Execute task-by-task with test-first changes. Do not activate the transport until every acceptance criterion in the specification is met.

**Goal:** Replace Baileys transport with Whatsmeow while preserving Chiru San's Node.js command system.

**Architecture:** Keep Node.js as the application and command runtime. Add a small compatibility socket that maps current Baileys-shaped command calls to a Go/Whatsmeow client and normalizes inbound events. Keep Baileys auth and implementation isolated for rollback until parity is proven.

**Tech Stack:** Node.js ESM, Go, whatsmeow, @whatsmeow-node/whatsmeow-node, SQLite, node:test, GitHub Actions.

**Spec:** docs/superpowers/specs/whatsmeow-migration.md

## Global Constraints

- Preserve all existing bot commands and business logic.
- Never delete or reuse the Baileys auth database for Whatsmeow.
- No unverified Android/Termux support.
- No removing .pack, .megapack, .figsom, media downloads, or other features to make the port easier.
- No merge to main until the full acceptance criteria pass.

## Review Focus

- Whatsmeow event schema and JID variants; test private chats, groups, LID and bot-authored messages.
- Media payloads and temp-file lifecycle; test large media without base64 IPC.
- Group/history events; test missing metadata and partial history sync.
- Auth and reconnection; test first pairing, existing session, logout, crash and restart.
- Protocol-specific sticker features; require end-to-end tests for audio stickers and sticker packs.

---

### Task 1: Lock down the message compatibility contract

**Files:**
- Create: src/services/whatsmeowCompat.js
- Create: tests/whatsmeowCompat.test.js
- Modify: .github/workflows/javascript-syntax.yml

**Interfaces:**
- Produces: normalizeWhatsmeowMessage(event) -> Baileys-compatible message | null

- [x] Write tests for private messages, group participants, bot-authored messages, and malformed events.
- [x] Verify the tests fail because the normalizer is missing.
- [x] Implement the normalizer against the documented Whatsmeow event payload.
- [x] Run the focused test and CI compatibility checks.

### Task 2: Prove the bridge capabilities before replacing the socket

**Files:**
- Create or modify only after capability proof: Go bridge files and transport tests.
- Test: bridge-level tests for pairing, connection lifecycle, sending, media upload/download, group operations, and protocol payloads.

**Interfaces:**
- Must expose all methods required by the compatibility socket.
- Must include a verified upload helper for sticker packs using one shared media key for ZIP and thumbnail.
- Must use a Whatsmeow proto revision that contains the sticker audio field.

- [ ] Resolve the upstream StickerPackMessage send/upload gap with a small, reviewable Go-side patch.
- [ ] Build binaries for each declared deployment platform.
- [ ] Verify sound-sticker serialization and sending against a real test device.
- [ ] Verify sticker-pack sending and receiving against a real test device.
- [ ] Record unsupported platforms instead of silently falling back.

### Task 3: Implement the compatibility socket

**Files:**
- Create: src/services/whatsmeowSocket.js
- Create: tests/whatsmeowSocket.test.js

**Interfaces:**
- Produces the subset of sock.sendMessage, group metadata, profile picture, participant update, presence, privacy, pairing, and lifecycle methods actually used by Chiru.
- Consumes the bridge API proven in Task 2.

- [ ] Add a failing contract test for each used socket method and payload type.
- [ ] Implement only the required methods.
- [ ] Test quoted messages, edits, mentions, media and group operations.

### Task 4: Replace inbound media helpers and event wiring

**Files:**
- Modify: src/app.js
- Modify: src/utils/download.js
- Modify only commands/services that import Baileys media helpers directly.
- Create: focused tests for downloads, message normalization, group events and history sync.

- [ ] Route inbound message events into the existing queues and ranking logic.
- [ ] Preserve group metadata and history behavior where Whatsmeow exposes equivalent events.
- [ ] Replace direct Baileys media helper imports with the compatibility download service.
- [ ] Verify every existing Baileys import with a repository-wide search.

### Task 5: Introduce separate Whatsmeow auth and safe startup

**Files:**
- Create: src/services/whatsmeowAuth.js only if a separate wrapper is needed.
- Modify: src/app.js
- Modify: package.json and lockfile.

- [ ] Store the Whatsmeow device session in a separate SQLite file.
- [ ] Keep ./auth and the existing Baileys SQLite session unchanged.
- [ ] Preserve pairing prompts and make reconnect ownership explicit.
- [ ] Test restart with an existing Whatsmeow session and rollback to Baileys.

### Task 6: Validate parity and prepare the cut-over

**Files:**
- Modify: CI workflows and migration documentation.
- Remove Baileys code/dependencies only after all prior tasks pass.

- [ ] Run the full test suite and every CI workflow.
- [ ] Run real-device end-to-end tests for all acceptance criteria.
- [ ] Benchmark total Node + Go CPU and RAM under the same workload used for the Baileys baseline.
- [ ] Document exact startup and rollback commands for the actual host.
- [ ] Keep the PR in draft until all checks are complete; do not merge automatically.
