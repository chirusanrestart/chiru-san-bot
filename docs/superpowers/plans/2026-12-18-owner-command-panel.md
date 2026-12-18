# Owner Command Panel and Rank Limit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an owner-only WhatsApp panel for per-group command toggles and a persistent per-user rolling Rank quota.

**Architecture:** Reuse `commandLimiter.js` for existing per-group on/off settings. Add `rankCommandLimiter.js` for the rolling Rank quota and its JSON persistence. Add an owner command that validates command names against the loaded registry and delegates to those services.

**Tech Stack:** Node.js 24, ESM, built-in `node:test`, filesystem JSON persistence, existing Baileys command handler.

**Spec:** `docs/superpowers/specs/2026-12-18-owner-command-panel-design.md`

## Global Constraints
- No new dependencies.
- Preserve `groupRanking.js` collection and storage format.
- Reuse `isOwnerMessage` and the existing `commandLimiter.js` storage for command toggles.
- Per-group settings; the panel only changes the current group.
- Default Rank quota: 3 successful requests per user in a rolling 60-minute window; owner bypass.
- Persist panel settings and Rank-use timestamps to JSON; apply changes immediately.

## Review Focus
- LID and phone JID variants must identify the same person when a phone JID is available; test device-suffix normalization.
- Concurrent Rank requests must not exceed the configured quota; test simultaneous calls.
- Expired timestamps must be removed before checking the quota; test the rolling-window boundary.
- Alias names must toggle the canonical command, not an unused alias key; test `ranking` → `rank`.
- A disabled bot group must still accept `.painel`; test while group state is OFF.

---

### Task 1: Persistent rolling Rank limiter

**Files:**
- Create: `src/services/rankCommandLimiter.js`
- Create: `tests/rankCommandLimiter.test.js`
- Modify: `src/commands/member/rank.js`
- Modify: `tests/groupRankCommand.test.js`
- Modify: `package.json`

**Interfaces:**
- Produces `getRankLimitConfig(groupJid)` returning `{ limit, windowMs, isDefault }`.
- Produces `setRankLimit(groupJid, limit)`, where `limit` is an integer from 1 to 100 or `null` for unlimited.
- Produces `consumeRankUsage(groupJid, userJid, isOwner)` returning `{ allowed, limit, remaining, resetAt, bypassed }`.

- [ ] **Step 1: Write failing service tests** for defaults, per-group configuration, persistence, per-user isolation, rolling expiry, owner bypass, concurrent requests, and invalid JIDs/limits.
- [ ] **Step 2: Run** `npm run test:rank`; expected: FAIL because `rankCommandLimiter.js` is not present.
- [ ] **Step 3: Implement** the JSON-backed limiter with serialized updates and atomic file replacement.
- [ ] **Step 4: Add Rank command tests** proving the fourth request is blocked and the configured owner bypasses the quota.
- [ ] **Step 5: Run** `npm run test:rank`; expected: PASS.
- [ ] **Step 6: Commit** the limiter, tests, Rank integration, and script update.

### Task 2: WhatsApp owner panel and command toggles

**Files:**
- Create: `src/commands/owner/painel.js`
- Create: `tests/ownerCommandPanel.test.js`
- Modify: `src/handlers/CommandHandler.js`
- Modify: `package.json`
- Modify: `.github/workflows/command-limiter.yml`

**Interfaces:**
- The panel consumes `msg.commandHandler.commands` to resolve loaded commands and aliases.
- The panel uses `setCommandEnabled`, `isCommandEnabled`, `getGroupCommandLimits`, `getRankLimitConfig`, and `setRankLimit`.
- The handler allows `.painel` while the group is OFF; the panel itself and essential owner controls cannot be disabled through panel commands.

- [ ] **Step 1: Write failing panel tests** for owner-only access, group-off access, status/help, Rank on/off, canonical alias resolution, media-command toggles, rank-limit configuration, protected commands, and unknown names.
- [ ] **Step 2: Run** `npm run test:owner-panel`; expected: FAIL because the panel command is not present.
- [ ] **Step 3: Implement** `painel.js` and the minimal `ALWAYS_ALLOWED_WHEN_OFF` handler change.
- [ ] **Step 4: Run** `npm run test:owner-panel`; expected: PASS.
- [ ] **Step 5: Update CI** to run `test:owner-panel` and `test:rank` alongside existing limiter tests and syntax checks.
- [ ] **Step 6: Run** `npm run test:limiter`, `npm run test:owner-panel`, `npm run test:rank`, and `npm run check:syntax`; expected: all pass.
- [ ] **Step 7: Commit** panel code, tests, and CI updates.

## Final verification
Run the complete project test set available in `package.json`, then inspect the branch diff for unintended changes. Do not merge to `main` without the owner's decision.
