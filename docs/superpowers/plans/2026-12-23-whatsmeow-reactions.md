# Chiru Whatsmeow Reactions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Send, remove, and receive ordinary WhatsApp message reactions through the Go engine and expose them to the existing Node bot.

**Architecture:** Reuse the current upstream Whatsmeow reaction APIs when present. The current upstream base already has `Client.BuildReaction`, `Client.DecryptReaction`, and reaction message classification; the Chiru work should expose those capabilities through the existing bridge and normalize incoming events without duplicating protocol code.

**Tech Stack:** Go, Whatsmeow `waE2E.ReactionMessage`, Whatsmeow `types` and `events`, Node.js ESM, node:test.

**Spec:** `docs/superpowers/specs/2026-12-23-chiru-whatsmeow-engine-design.md`

**Prerequisite:** Complete `docs/superpowers/plans/2026-12-23-whatsmeow-engine-foundation.md`. Use the engine and bridge contract established there.

## Global Constraints

- Use the pinned Whatsmeow source selected by the foundation plan; verify the method signatures at that exact commit.
- Do not duplicate upstream `BuildReaction` or `DecryptReaction` if they exist in the selected source.
- An empty reaction string means remove the reaction; preserve this exact behavior.
- Keep the existing Node message shape and command handler unchanged.
- Do not add newsletter reactions to this milestone.
- Do not connect Baileys and Whatsmeow simultaneously on one account/session.

## Review Focus

- Group reaction sender identity: assert both chat JID and participant/sender JID are preserved.
- Reaction removal: assert empty text is sent as removal, not as a visible message.
- Missing target message IDs or JIDs: reject locally with a structured error and do not send malformed protocol messages.
- Encrypted incoming reaction events: exercise decryption errors and ensure they do not crash the event loop.
- Duplicate or out-of-order reaction events: preserve message identity and do not convert them into command messages.

---

### Task 1: Add a typed Go reaction request and send method

**Files:**
- Create: `whatsmeow/internal/chiru/reactions.go`
- Create: `whatsmeow/internal/chiru/reactions_test.go`
- Reuse: upstream `whatsmeow/send.go`

**Interfaces:**
- Create `type ReactionRequest struct` with fields `ChatJID string`, `SenderJID string`, `TargetMessageID string`, and `Text string`.
- Create `func (e *Engine) SendReaction(ctx context.Context, req ReactionRequest) (whatsmeow.SendResponse, error)`.
- `Engine` is the wrapper defined by the foundation plan.

- [ ] **Step 1: Write failing tests for request validation**

Test an empty chat JID, empty target message ID, empty sender JID, emoji text, and empty text for removal. Invalid requests must return a validation error before any client send call.

- [ ] **Step 2: Run the focused Go test**

Run: `go test ./internal/chiru -run TestSendReactionValidation -v`

Expected: FAIL because the request type or method is not implemented.

- [ ] **Step 3: Implement SendReaction using upstream APIs**

Parse the chat and sender JIDs using Whatsmeow's JID parser, build the message with `Client.BuildReaction(chat, sender, targetMessageID, req.Text)`, and send it with `Client.SendMessage`. Do not hand-build the protobuf if `BuildReaction` is available.

- [ ] **Step 4: Add tests for the generated protobuf**

Assert that the built reaction contains the exact target key, chat, sender and reaction text. Add a specific assertion that `Text == ""` is the removal payload.

- [ ] **Step 5: Run focused tests and commit**

Run: `go test ./internal/chiru -run TestSendReaction -v`

Expected: PASS.

### Task 2: Normalize incoming reaction events in Go

**Files:**
- Create or modify: `whatsmeow/internal/chiru/reactions.go`
- Create or modify: `whatsmeow/internal/chiru/reactions_test.go`

**Interfaces:**
- Create `type ReactionEvent struct` with reaction event ID, chat JID, sender JID, target message ID, text, timestamp, and from-me state.
- Create `func (e *Engine) NormalizeReaction(ctx context.Context, event *events.Message) (*ReactionEvent, error)`.

- [ ] **Step 1: Write tests for an ordinary incoming reaction event**

Assert target ID, chat, sender, emoji, timestamp, and from-me state.

- [ ] **Step 2: Write tests for encrypted reaction decryption failures**

Assert an absent encrypted payload or a decryption error returns an error without panicking or emitting a partial event.

- [ ] **Step 3: Implement normalization with upstream DecryptReaction**

Use `Client.DecryptReaction(ctx, event)` for encrypted reaction payloads when the pinned Whatsmeow revision requires it. Do not reimplement the encryption scheme.

- [ ] **Step 4: Run focused Go tests**

Run: `go test ./internal/chiru -run TestNormalizeReaction -v`

Expected: PASS.

### Task 3: Expose reactions through the existing Node bridge

**Files:**
- Modify: the verified existing Go bridge dispatcher under `whatsmeow/`
- Modify: `src/services/whatsmeowCompat.js`
- Modify: `src/services/whatsmeowSocket.js`
- Modify: `tests/whatsmeowCompat.test.js`
- Create or modify: `tests/whatsmeowSocket.test.js`

**Interfaces:**
- Bridge request: `send_reaction` with `chatJid`, `senderJid`, `targetMessageId`, and `text`.
- Node method: `sendReaction(chatJid, senderJid, targetMessageId, text)`.
- Node event normalizer: `normalizeWhatsmeowReaction(event)`, returning `eventId`, `chatJid`, `senderJid`, `targetMessageId`, `text`, `timestamp`, and `fromMe`, or `null` for unrelated events.

- [ ] **Step 1: Write failing bridge contract tests**

Verify one valid reaction request maps to Go once, returns the send receipt, and preserves structured errors.

- [ ] **Step 2: Write failing event normalization tests**

Cover private chats, groups, missing target IDs, empty removal text, malformed payloads, repeated event IDs, and out-of-order timestamps. Preserve the event ID and timestamp so the existing queue can deduplicate without losing updates.

- [ ] **Step 3: Implement bridge dispatch and Node normalization**

Use the exact transport discovered by the foundation plan. Do not create a second transport or encode message/media payloads as base64.

- [ ] **Step 4: Run Node compatibility tests**

Run: `node --test tests/whatsmeowCompat.test.js tests/whatsmeowSocket.test.js`

Expected: PASS.

- [ ] **Step 5: Commit the reaction bridge**

Commit only the reaction Go methods, bridge dispatch, Node mapping, and tests.

### Task 4: Verify real WhatsApp reaction behavior

**Files:**
- Create or update: controlled integration test instructions under `docs/superpowers/`
- No production socket cut-over in this task.

- [ ] **Step 1: Send an emoji reaction to a test message**

Verify it appears on the correct message in an official WhatsApp client.

- [ ] **Step 2: Remove the reaction**

Send the empty-text removal request and verify the reaction disappears.

- [ ] **Step 3: Receive reactions from a private chat and a group**

Verify Node receives the same target ID, chat, sender and emoji, including group participant identity.

- [ ] **Step 4: Verify regressions**

Verify reactions are not passed to `CommandHandler` as ordinary text commands and that malformed events do not interrupt message processing.

**Completion gate:** all unit, bridge, and controlled-device tests pass. Newsletter reactions remain out of scope.
