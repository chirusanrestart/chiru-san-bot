# Temporary, welcome and group marriage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add persistent group member duration tracking, repair welcome events, and support group marriage certificates.

**Architecture:** Keep persistence and event logic in focused services. Attach Baileys participant and connection listeners through CommandHandler, and keep user-facing formatting in command modules.

**Tech Stack:** Node.js ESM, node:test, Baileys event emitter, JSON persistence with atomic rename.

**Spec:** `docs/superpowers/specs/2026-12-16-temporary-welcome-marriage-design.md`

## Global Constraints
- Preserve the existing Node ESM structure and dependencies.
- Keep the two-person wedding card path unchanged.
- Persist JSON atomically and avoid per-second disk writes.
- Keep welcome settings isolated by group.

## Review Focus
- Restart with active members: preserve elapsed time since saved active timestamp.
- Restart after a participant left while offline: do not count beyond the last persisted timestamp.
- Duplicate add/remove events: do not double-count or create duplicate participants.
- Multiple mentions containing duplicates or the sender: normalize and reject invalid self-marriage.
- Group participant update for non-add actions: never send a welcome message.

---

### Task 1: Temporary duration service and command

**Files:**
- Create: `src/services/groupTemporary.js`
- Create: `src/commands/member/temporary.js`
- Test: `tests/groupTemporary.test.js`

**Interfaces:**
- `initializeGroupTemporary(sock, now?)`
- `recordGroupParticipantUpdate(update, now?)`
- `getGroupTemporary(groupJid, now?)`
- `flushGroupTemporary(now?)`

- [ ] Write tests for initial group sync, elapsed time, leave/pause, rejoin/resume and restart reconciliation.
- [ ] Verify the new tests fail because the service is absent.
- [ ] Implement persistent state with a 5-second grouped flush and atomic rename.
- [ ] Implement `.temporary` formatting and group-only validation.
- [ ] Run the targeted tests and syntax checks.

### Task 2: Repair welcome event delivery

**Files:**
- Modify: `src/services/groupWelcome.js`
- Modify: `src/handlers/CommandHandler.js`
- Test: `tests/groupWelcome.test.js`

**Interfaces:**
- `handleGroupWelcome(sock, update)`

- [ ] Add tests for enabled add events, disabled groups and non-add events.
- [ ] Verify the tests fail before implementation.
- [ ] Handle Baileys `group-participants.update` from the existing socket.
- [ ] Run welcome tests and syntax checks.

### Task 3: Group marriage certificate

**Files:**
- Modify: `src/commands/member/casar.js`
- Modify: `tests/marriageCommand.test.js`

- [ ] Add tests for multiple unique mentions and group text certificates.
- [ ] Verify the new tests fail before implementation.
- [ ] Preserve two-person image generation; use a textual certificate for 3+ participants.
- [ ] Run marriage tests and syntax checks.

### Task 4: Integration verification

- [ ] Add package scripts for the new test suite if needed.
- [ ] Run all relevant tests and repository syntax checks.
- [ ] Review the branch diff for unrelated changes.
