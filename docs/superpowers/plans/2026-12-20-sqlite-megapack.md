# SQLite Megapack History Implementation Plan

> For agentic workers: use superpowers:executing-plans or superpowers:subagent-driven-development. Steps use checkbox syntax.

**Goal:** Move megapack history, scan checkpoints and pending scan batches to SQLite while preserving duplicate detection and resumable scans.

**Architecture:** Store the catalog as normalized entries with indexed normalized names and first/last timestamps. Store scanner checkpoints and pending batches in separate tables; insert pending message rows in bounded transactions so large scans do not require loading every pending JSON file into memory. Preserve all public service exports and startup behavior.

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

**Prerequisite:** Complete docs/superpowers/plans/2026-12-20-sqlite-foundation.md first. This plan can be implemented after the database client is available; it does not depend on the economy, group or AI plans.

## Review Focus

- A pending batch is large: import it in bounded chunks and avoid loading all batches together; test a batch larger than the configured chunk.
- A scan is interrupted between batches: restart must resume from the last committed checkpoint without skipping or duplicating entries; test simulated interruption and restart.
- Two spellings normalize to the same name: preserve existing duplicate detection and counters; test normalized collisions.
- A pending JSON file is malformed: fail that source cleanly and keep it available for recovery; test that the importer ledger remains unmarked.
- Scanner receives repeated or empty message text: preserve existing skip/record rules and avoid duplicate catalog entries; test exact current behavior.

---

### Task 1: Megapack schema and history operations

**Files:**
- Create: src/database/migrations/0011-megapack-history.js
- Create: src/database/operations/megapackHistory.js
- Modify: src/database/operations/index.js
- Modify: src/services/megapackHistory.js
- Test: tests/megapackHistory.test.js
- Test: tests/megapackHistoryDatabase.test.js

**Interfaces:**
- Worker operations: megapack.history.get, megapack.history.remember, megapack.scan.get, megapack.scan.save, megapack.pendingBatch.create, megapack.pendingBatch.append and megapack.pendingBatch.complete.
- Preserve rememberMegapack, scanHistoricalMessages, resumeHistoricalScan, getMegapackScanStatus and getMegapackHistory exports.
- Tables: megapack_entries, megapack_scanner_state, megapack_pending_batches and megapack_pending_messages. Index normalized name, batch status and message ordering fields.

- [ ] Step 1: Add tests for normalized duplicate names, first/last seen timestamps, counter increments, scanner status and pending-batch persistence across restart.
- [ ] Step 2: Run node --test tests/megapackHistory.test.js tests/megapackHistoryDatabase.test.js and verify RED.
- [ ] Step 3: Create the tables and transactionally import data/megapack-history.json and data/megapack-history-scan.json. Preserve originals.
- [ ] Step 4: Port history reads/writes to named operations and preserve current return shapes and duplicate rules.
- [ ] Step 5: Run the megapack tests and commit history migration.

### Task 2: Pending batch import and resumable scanner

**Files:**
- Create: src/database/migrations/0012-megapack-pending.js
- Create: src/database/operations/megapackPending.js
- Modify: src/database/operations/index.js
- Modify: src/services/megapackHistory.js
- Test: tests/megapackHistoryDatabase.test.js

**Interfaces:**
- Pending batches are keyed by stable batch ID; messages are individual rows ordered by batch and source position.
- A batch is marked complete only after its imported rows and scanner checkpoint commit successfully.
- Pending legacy files are read from data/megapack-history-pending/*.json.

- [ ] Step 1: Add tests for chunked import, malformed-file recovery, interrupted batch commit, restart resume and idempotent replay.
- [ ] Step 2: Run the new tests and verify RED.
- [ ] Step 3: Import each pending JSON file in bounded chunks inside transactions; mark its legacy_imports source only after successful commit.
- [ ] Step 4: Replace pending-file writes with insert/append/complete worker operations. Keep scanner progress updates atomic with batch completion.
- [ ] Step 5: Verify restart resumes pending work and repeated startup does not duplicate messages; commit.

### Task 3: Runtime inventory and full regression gate

**Files:**
- Modify: src/app.js
- Modify: package.json
- Test: tests/megapackHistoryDatabase.test.js

- [ ] Step 1: Confirm app startup reads the catalog through getMegapackHistory only after database initialization.
- [ ] Step 2: Add megapack database tests to the database test script.
- [ ] Step 3: Search the runtime for data/megapack-history*.json and data/megapack-history-pending; only legacy importer code and tests may reference them.
- [ ] Step 4: Run all database tests, npm run check:syntax and all existing project test scripts.
- [ ] Step 5: Run a representative history scan and a restart/resume test. Record latency and memory use without claiming a speedup until compared with the JSON baseline.
- [ ] Step 6: Commit the megapack migration and final regression gate.
