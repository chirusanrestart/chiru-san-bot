# Chiru Whatsmeow Production Cutover Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Switch Chiru's production WhatsApp transport from Baileys to the Go Whatsmeow engine only after feature parity, real-device tests, session isolation, and rollback are proven.

**Architecture:** Keep Node.js responsible for commands and business logic. Route startup, inbound events, outbound messages, and media operations through the tested Whatsmeow socket adapter. Keep Baileys isolated as a reversible fallback until the acceptance gate passes; never run both clients on the same account/session simultaneously.

**Tech Stack:** Node.js ESM, Go Whatsmeow fork, existing Node compatibility socket, SQLite session store, node:test, GitHub Actions, PM2/Termux host runtime.

**Spec:** `docs/superpowers/specs/2026-12-23-chiru-whatsmeow-engine-design.md`

**Prerequisites:** Complete the foundation, reactions, sticker-pack, and FigSom plans. The existing `migration/whatsmeow` branch and its earlier migration specification/plan are the starting baseline.

## Global Constraints

- Do not merge into `main` or enable Whatsmeow by default until every acceptance criterion passes.
- Keep the Baileys auth store and Whatsmeow session store separate. Never convert one format into the other.
- Never connect both clients with the same WhatsApp account/session at the same time.
- Preserve `.env`, command data, SQLite databases, queues, media services, and command behavior.
- Do not remove Baileys dependency or legacy source while any command/service still imports it.
- Keep a one-step rollback path until a full production soak has completed.
- Do not claim Android/Termux support until the exact target binary and runtime have been tested on-device.

## Review Focus

- Pairing/reconnect after process restart: verify the Go client reuses its own session and does not touch Baileys auth.
- Duplicate inbound events during reconnect: preserve existing message deduplication and queue backpressure.
- Group and LID JIDs: verify participant mapping, ranking, welcome, and admin operations.
- Media download and file cleanup: verify no stale temporary files after success, failure, timeout, or process exit.
- Rollback after partial operation: restart with Baileys only after Whatsmeow has been fully disconnected and its process stopped.

---

### Task 1: Audit every remaining Baileys dependency and runtime call

**Files:**
- Read: `src/app.js`
- Read: `src/handlers/CommandHandler.js`
- Read: all files under `src/services/`, `src/commands/`, and `src/utils/`
- Modify: migration inventory document under `docs/superpowers/`

**Interfaces:**
- Produces: a complete inventory of imports and methods used from Baileys, grouped into connection, inbound events, outbound messages, media upload/download, groups, presence/privacy, reactions, and sticker-specific behavior.

- [ ] **Step 1: Search all direct Baileys imports and method calls**

Run:

```bash
git grep -nE '@whiskeysockets/baileys|waUploadToServer|relayMessage|sendMessage|groupMetadata|profilePictureUrl|sendPresenceUpdate|update.*Privacy' -- src tests package.json
```

Expected: a checked inventory with each remaining use assigned to a compatibility socket method or a temporary isolated rollback-only module.

- [ ] **Step 2: Compare the inventory to the socket contract**

For every method called by existing Chiru code, verify a corresponding test exists in `tests/whatsmeowSocket.test.js`. Add missing contract tests before changing the startup path.

- [ ] **Step 3: Run the current Node test suite**

Run the existing syntax, compatibility, state, media, and command test scripts. Record the baseline before any cut-over edits.

### Task 2: Route startup and lifecycle through the Go engine

**Files:**
- Modify: `src/app.js`
- Modify: `src/services/whatsmeowSocket.js`
- Modify: `src/services/whatsmeowCompat.js`
- Modify: `tests/whatsmeowSocket.test.js`
- Create or modify: lifecycle tests under `tests/`

**Interfaces:**
- `startWhatsmeowRuntime(options)` starts exactly one Go runtime and returns a socket implementing the tested compatibility contract.
- `stopWhatsmeowRuntime()` disconnects Whatsmeow, stops the process, and awaits resource cleanup.
- Incoming normalized messages are emitted through the same queue entry points used by the current Node command handler.

- [ ] **Step 1: Write failing lifecycle tests**

Cover successful start, already-running start, bridge startup failure, connection loss, restart, graceful shutdown, and shutdown timeout.

- [ ] **Step 2: Implement runtime start/stop in the socket service**

Use the actual process/bridge startup mechanism discovered in the foundation plan. Do not spawn duplicate Go processes on repeated start calls.

- [ ] **Step 3: Replace only the socket construction in app.js**

Keep command handler construction, caches, queue policies, CPU/RAM controls, and service initialization unchanged.

- [ ] **Step 4: Test lifecycle and restart behavior**

Run focused lifecycle and socket tests. Expected: no leaked child process, no duplicate runtime, and structured connection-state logs.

### Task 3: Route inbound events through the existing Node queues

**Files:**
- Modify: `src/app.js`
- Modify: `src/services/whatsmeowCompat.js`
- Modify: `src/services/groupRanking.js` only if the existing normalized event contract proves a required field is missing.
- Modify: `src/services/groupWelcome.js` only if the existing normalized event contract proves a required field is missing.
- Modify: relevant tests under `tests/`.

**Interfaces:**
- Incoming message events use `normalizeWhatsmeowMessage(event)`.
- Reaction events use `normalizeWhatsmeowReaction(event)`.
- All normalized messages enter the existing bounded `incomingMessages` queue and existing deduplication path.

- [ ] **Step 1: Write event-routing tests**

Cover private chat, group chat, LID JID, bot-authored message, quoted reply, reaction event, receipt, reconnect duplicate, and malformed event.

- [ ] **Step 2: Connect message and reaction event listeners**

Map only verified Whatsmeow events. Do not treat every protocol event as a command message.

- [ ] **Step 3: Preserve group and cache behavior**

Verify group metadata refresh, ranking, welcome behavior, message cache, duplicate prevention, and history synchronization with the existing queue policies.

- [ ] **Step 4: Run focused and full Node tests**

Expected: existing command and state tests remain unchanged and pass.

### Task 4: Route outbound commands and media services through the compatibility socket

**Files:**
- Modify only as required: `src/services/whatsmeowSocket.js`
- Modify only after direct import audit: `src/utils/download.js` and services that directly call Baileys media helpers.
- Modify: focused service/bridge tests.

**Interfaces:**
- Preserve existing command-facing socket methods and return shapes.
- Sticker packs use the dedicated Go StickerPack helper from the sticker-pack plan.
- FigSom uses the dedicated Go StickerWithAudio helper from the FigSom plan.
- Ordinary media uses the verified Whatsmeow upload/download bridge.

- [ ] **Step 1: Write contract tests for every remaining outbound method**

Include text, quote, image, video, audio, document, ordinary sticker, pack, FigSom, reaction, and group operations.

- [ ] **Step 2: Replace direct transport dependencies with the socket adapter**

Do not rewrite command business logic or remove a feature to simplify the adapter.

- [ ] **Step 3: Verify temporary-file and error cleanup**

Test failures at download, encode, upload, send, timeout, and process shutdown boundaries.

- [ ] **Step 4: Run a repository-wide Baileys import scan**

Expected: only the isolated rollback implementation and the declared dependency remain. Every other direct import is replaced or justified.

### Task 5: Verify session isolation, rollback, and production readiness

**Files:**
- Modify: `src/services/whatsmeowAuth.js` only if a separate wrapper around the Go store is required.
- Modify: startup/config documentation.
- Modify: deployment workflows only as required for the verified target.
- Test: session migration/rollback and end-to-end test instructions.

**Interfaces:**
- Whatsmeow owns its separate persistent session store.
- Baileys legacy auth remains untouched and available until the rollback window ends.
- Startup selection is explicit and defaults to the currently approved production transport until the cut-over decision is made.

- [ ] **Step 1: Test first pairing and Whatsmeow reconnect**

Verify pairing, process restart, reconnect, logout, and session persistence using a controlled test account.

- [ ] **Step 2: Verify Baileys auth is unchanged**

Compare the Baileys auth database/files before and after all Whatsmeow tests. No migration or overwrite is permitted.

- [ ] **Step 3: Test rollback**

Disconnect and stop the Go engine completely, then restart using the preserved Baileys auth store. Verify commands and media still work.

- [ ] **Step 4: Run the full automated suite and CI**

Run all current npm test scripts, syntax checks, Go tests, Linux build, Android ARMv7/ARM64 builds, and bridge tests.

- [ ] **Step 5: Run the real-device acceptance matrix**

Verify QR/pairing, text/replies, reactions, media, ordinary stickers, packs, FigSom, group metadata/participants, privacy, reconnect, and shutdown.

- [ ] **Step 6: Measure the complete process pair**

Compare Node + Go CPU, RAM, message latency, media latency, and failure rate against the recorded Baileys baseline on the same device/workload.

- [ ] **Step 7: Remove Baileys only after explicit review**

Only after the complete import scan and acceptance matrix pass, remove the Baileys dependency and auth implementation. Keep the change in a separate, reversible commit. Do not merge automatically.

**Completion gate:** all automated tests, CI builds, real-device tests, session isolation, rollback, and comparable performance measurements pass. The production migration is a separate approval point from completing the code.
