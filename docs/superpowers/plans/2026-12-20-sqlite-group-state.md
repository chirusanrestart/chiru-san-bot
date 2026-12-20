# SQLite Group State, Ranking and Limits Implementation Plan

> For agentic workers: use superpowers:executing-plans or superpowers:subagent-driven-development. Steps use checkbox syntax.

**Goal:** Move group rankings, command limits, rank quotas and mutable group settings to SQLite without changing group commands or ranking results.

**Architecture:** Message parsing remains in the main process, but only aggregate deltas are sent to named worker operations. Ranking stores counters by group/member/type and never stores message text. Rank quota check-and-consume is one transaction. Small settings are keyed rows; the metadata cache remains RAM-first with SQLite persistence behind its TTL.

**Tech Stack:** Node.js 24, node:sqlite, Worker Threads, prepared statements, node:test.

**Spec:** docs/superpowers/specs/2026-12-20-sqlite-persistence-design.md

## Global Constraints
- Node.js 24 is required; do not add an external SQLite dependency.
- The default database path is data/chiru.sqlite; CHIRU_DB_PATH overrides it.
- One Worker Thread owns one DatabaseSync connection; no synchronous SQLite calls run on the Baileys main thread.
- Use WAL, foreign_keys=ON, a bounded busy_timeout and synchronous=FULL initially.
- Services keep their current public exports and commands keep their current behavior.
- Keep original JSON files intact; never delete them during migration.
- Do not migrate Baileys auth/session files, static catalogs, protocol payload JSON or media metadata.
- Do not silently fall back to RAM for critical persistent state.
- Do not change Gacha rules, prices, odds, command limits or battle behavior.

**Prerequisite:** Complete docs/superpowers/plans/2026-12-20-sqlite-foundation.md first. The economy plan may proceed independently after foundation.

## Review Focus

- Invalid or private JIDs: reject the same invalid inputs as today and never create malformed group rows; test invalid group/user IDs.
- Rank owner bypass and rolling-hour boundaries: preserve the existing owner exemption and exact expiry boundary; test both.
- Wrapped, media and protocol messages: preserve type classification while storing counts only, never message body text; test representative Baileys payloads.
- Concurrent rank requests: enforce the limit atomically so parallel calls cannot exceed the quota; test Promise.all with a low quota.
- Expiring or unavailable metadata cache: keep RAM cache semantics and tolerate an optional cache write failure without losing the live metadata object; test expired entries and cache fallback.

---

### Task 1: Ranking schema, importer and aggregate operations

**Files:**
- Create: src/database/migrations/0005-group-ranking.js
- Create: src/database/operations/groupRanking.js
- Modify: src/database/operations/index.js
- Modify: src/services/groupRanking.js
- Modify: src/app.js
- Test: tests/groupRanking.test.js
- Test: tests/groupRankingDatabase.test.js

**Interfaces:**
- Worker operations: ranking.record, ranking.get and ranking.flush.
- Tables: ranking_groups, ranking_members and ranking_counters, keyed by group, participant and message type.
- Keep recordGroupMessage, getGroupRanking and flushGroupRankings exports.
- The main process extracts group JID, participant JID, clean display name, message type and timestamp; it sends no message text or payload to SQLite.

- [ ] Step 1: Add tests for database reopen, per-group isolation, bot counts, media type totals and absence of any stored message text.
- [ ] Step 2: Run node --test tests/groupRanking.test.js tests/groupRankingDatabase.test.js and verify RED for the new database tests.
- [ ] Step 3: Implement normalized ranking tables and transactionally import GROUP_RANKINGS_FILE or data/group-rankings.json.
- [ ] Step 4: Replace full JSON snapshots with atomic counter increments or short batched deltas. Update the app message event to handle the asynchronous recording result safely.
- [ ] Step 5: Run npm run test:rank and the new ranking database tests.
- [ ] Step 6: Commit ranking migration.

### Task 2: Command limiter and rank quota operations

**Files:**
- Create: src/database/migrations/0006-command-limits.js
- Create: src/database/operations/commandLimits.js
- Modify: src/database/operations/index.js
- Modify: src/services/commandLimiter.js
- Modify: src/services/rankCommandLimiter.js
- Test: tests/commandLimiter.test.js
- Test: tests/rankCommandLimiter.test.js
- Test: tests/commandLimiterDatabase.test.js

**Interfaces:**
- Worker operations: command.enabled.get, command.enabled.set, command.limits.get, rank.limit.get, rank.limit.set and rank.usage.consume.
- Tables: group_command_settings, group_rank_limits and rank_usage_events; rank_usage_events is indexed by group JID, user JID and timestamp.
- Preserve isCommandEnabled, setCommandEnabled, getGroupCommandLimits, getRankLimitConfig, setRankLimit and consumeRankUsage exports.

- [ ] Step 1: Add tests for atomic quota consumption, rolling one-hour expiry, owner exemption, per-group settings and restart persistence.
- [ ] Step 2: Run the limiter test files and confirm the new database cases fail.
- [ ] Step 3: Implement tables and import COMMAND_LIMITS_FILE, RANK_COMMAND_LIMITS_FILE and data/rank-command-limits.json as applicable to the existing service defaults.
- [ ] Step 4: Implement rank limit check and usage insert in the same database transaction; keep command enable/disable behavior unchanged.
- [ ] Step 5: Run npm run test:limiter, npm run test:rank and the new limiter database tests.
- [ ] Step 6: Commit limiter migration.

### Task 3: Group settings and metadata cache

**Files:**
- Create: src/database/migrations/0007-group-settings-cache.js
- Create: src/database/operations/groupSettings.js
- Modify: src/database/operations/index.js
- Modify: src/services/groupState.js
- Modify: src/services/groupWelcome.js
- Modify: src/services/menuSettings.js
- Modify: src/services/autoSticker.js
- Modify: src/app.js
- Test: tests/groupWelcome.test.js
- Test: tests/groupSettingsDatabase.test.js

**Interfaces:**
- Worker operations: group.state.get/set, group.welcome.get/set, group.autosticker.get/set, menu.name.get/set and groupMetadataCache.get/set/deleteExpired.
- Keep each service's existing exports and keep the group metadata cache RAM-first.
- Tables: group_settings, menu_settings and group_metadata_cache with explicit expires_at.

- [ ] Step 1: Add tests for each setting surviving a database reopen, default values, per-group isolation, expired cache entries and optional cache persistence failure.
- [ ] Step 2: Run the new settings tests and verify RED.
- [ ] Step 3: Create the tables and import the existing JSON sources, including src/data/autosticker.json and data/group-states.json, data/group-welcome.json and data/menu-settings.json. Respect WELCOME_SETTINGS_FILE when it is configured.
- [ ] Step 4: Replace JSON reads/writes with named operations. Preserve current default values and error handling.
- [ ] Step 5: Update the bounded group metadata cache to persist only key/value/expiry data asynchronously; do not store media or message contents.
- [ ] Step 6: Run group welcome, ranking, limiter and all syntax tests; commit group state migration.

### Task 4: Group-data regression gate

**Files:**
- Modify: package.json
- Test: tests/groupRankingDatabase.test.js
- Test: tests/commandLimiterDatabase.test.js
- Test: tests/groupSettingsDatabase.test.js

- [ ] Step 1: Add the new group database tests to the database test script.
- [ ] Step 2: Run concurrent ranking and rank quota operations, then assert exact counters and quota use from a fresh database connection.
- [ ] Step 3: Run npm run test:rank, npm run test:limiter and the group settings tests.
- [ ] Step 4: Search runtime sources for old group/rank JSON paths; only importer code and tests may reference them.
- [ ] Step 5: Commit the group-data regression gate.
