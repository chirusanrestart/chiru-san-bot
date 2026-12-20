# SQLite Persistence Foundation Implementation Plan

> For agentic workers: use superpowers:executing-plans or superpowers:subagent-driven-development. Steps use checkbox syntax.

**Goal:** Add the asynchronous SQLite persistence engine, versioned migration runner and safe application startup integration used by all later domain migrations.

**Architecture:** A single Worker Thread owns the SQLite connection and dispatches a strict allowlist of named operations. The main process uses request IDs and Promises; migrations execute in the worker before the bot starts. Domain tables and legacy importers are added by the dependent plans.

**Tech Stack:** Node.js 24, node:sqlite DatabaseSync, worker_threads, node:test.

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

## Review Focus

- SQLite unavailable in the installed Node runtime: startup must fail with an actionable error; test worker initialization under the supported Node 24 runtime.
- Database directory is read-only or missing: startup must reject and must not continue with RAM-only critical state; test an invalid/unwritable CHIRU_DB_PATH.
- Worker exits or returns an operation error: the matching Promise must reject and pending requests must not hang; test worker error and exit handling.
- Multiple requests are in flight: responses must resolve to their matching request IDs and preserve worker execution order; test concurrent requests with distinct results.
- Shutdown begins with pending requests or startup fails after the database opens: drain queued work, close the worker, and exit with the appropriate status; test close-during-queue, duplicate signals and startup-failure shutdown.

---

### Task 1: SQLite worker and asynchronous client

**Files:**
- Create: src/database/client.js
- Create: src/database/worker.js
- Create: src/database/operations/index.js
- Test: tests/databaseWorker.test.js

**Interfaces:**
- Produces openDatabase(options?: { path?: string, busyTimeoutMs?: number }): Promise<void>.
- Produces requestDatabase(operation: string, payload?: object): Promise<unknown>.
- Produces closeDatabase(): Promise<void>.
- Worker messages use { type: "request", id, operation, payload } and matching { type: "response", id, result } or { type: "error", id, error }.
- The operation registry maps fixed operation names to worker-side handlers. Callers cannot submit SQL.

- [ ] Step 1: Add failing tests for opening a temporary database, successful request/response correlation, ordered concurrent requests, unknown-operation rejection, worker startup failure and clean close.
- [ ] Step 2: Run node --test tests/databaseWorker.test.js and confirm the tests fail for the missing client/worker.
- [ ] Step 3: Implement the worker-owned DatabaseSync connection and asynchronous client request map. Configure WAL, foreign_keys=ON, bounded busy_timeout and synchronous=FULL.
- [ ] Step 4: Run node --test tests/databaseWorker.test.js and confirm all tests pass, including the read-only-path failure case.
- [ ] Step 5: Commit the database client, worker, registry and tests.

### Task 2: Versioned schema and migration ledger

**Files:**
- Create: src/database/migrations/index.js
- Create: src/database/migrations/0001-core.js
- Create: tests/databaseMigrations.test.js
- Modify: src/database/worker.js
- Modify: src/database/operations/index.js

**Interfaces:**
- A migration exports { version: number, name: string, up(db: DatabaseSync): void }.
- The runner applies migrations in ascending version order exactly once.
- Create schema_migrations(version PRIMARY KEY, name, applied_at) and legacy_imports(source PRIMARY KEY, imported_at, checksum, row_count).
- Each migration runs in a transaction; a failed migration is not recorded as applied.

- [ ] Step 1: Add tests for first-run schema creation, ordered migration application, second-run idempotence, rollback on a failing migration and preservation of previously applied versions.
- [ ] Step 2: Run node --test tests/databaseMigrations.test.js and verify RED.
- [ ] Step 3: Implement the migration registry and transactional runner in the worker. Keep schema changes additive and versioned.
- [ ] Step 4: Run the migration test file and verify GREEN, then reopen the same database and verify no migration is repeated.
- [ ] Step 5: Commit the migration runner and tests.

### Task 3: Start-up, runtime requirement and operator documentation

**Files:**
- Modify: src/app.js
- Modify: package.json
- Modify: .gitignore
- Modify: .env.example
- Modify: package-lock.json
- Modify: README.md
- Modify: .github/workflows/compatibility.yml
- Modify: .github/workflows/integrity.yml
- Modify: .github/workflows/sqlite-persistence.yml
- Modify: .github/workflows/command-limiter.yml
- Modify: .github/workflows/download-queue.yml
- Modify: .github/workflows/rank-command-limiter.yml
- Test: tests/databaseStartup.test.js

**Interfaces:**
- startBotInternal initializes the database before reading or changing any migrated state and before starting Baileys.
- Reconnection reuses the already-open database; initialization is idempotent.
- Shutdown closes the worker after pending database operations drain.
- package.json declares Node.js >=24 and adds a database test script without adding a SQLite package.

- [ ] Step 1: Add tests proving database initialization happens before bot startup and a failed database open prevents Baileys startup.
- [ ] Step 2: Run node --test tests/databaseStartup.test.js and verify RED.
- [ ] Step 3: Route startBotInternal through startWithDatabase so the database opens before Megapack/cache/Baileys startup; register idempotent SIGINT/SIGTERM handlers that drain and close the worker, and close/exit with failure status if startup rejects after opening the database; declare the Node 24 engine, add test:database, expose CHIRU_DB_PATH in .env.example, and ignore data/chiru.sqlite plus its -wal and -shm files.
- [ ] Step 4: Document first-run migration, CHIRU_DB_PATH, backup and restore in README. Do not claim that the migration is complete until domain plans have imported their legacy files.
- [ ] Step 5: Update compatibility/integrity workflows to Node 24 because the runtime now requires node:sqlite. Use npm ci/npm install with --legacy-peer-deps in CI and README, matching the existing lockfile and preventing npm 11 from adding Baileys' unused Sharp peer dependency. Run npm run test:database and npm run check:syntax on Node 24; commit the startup, CI and documentation changes.

### Task 4: Foundation regression gate

**Files:**
- Modify: package.json
- Test: tests/databaseWorker.test.js
- Test: tests/databaseMigrations.test.js
- Test: tests/databaseStartup.test.js

- [ ] Step 1: Add a test that closes and reopens the database and reads a value written before close.
- [ ] Step 2: Run the new test and verify it fails before the persistence path is implemented.
- [ ] Step 3: Fix only the database lifecycle or migration code required for reopen persistence.
- [ ] Step 4: Run all foundation tests and npm run check:syntax.
- [ ] Step 5: Commit the verified foundation. Do not start domain migration until this gate passes.
