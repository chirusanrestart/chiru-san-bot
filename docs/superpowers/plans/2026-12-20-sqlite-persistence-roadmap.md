# Chiru SQLite Persistence Roadmap

This index breaks the approved design into independently testable plans. Work stays on feat/sqlite-persistence until the complete regression gate passes.

## Execution order

1. **Foundation:** docs/superpowers/plans/2026-12-20-sqlite-foundation.md
   - Worker Thread, async client, versioned migrations, startup, runtime requirements and DB lifecycle.
2. **Economy:** docs/superpowers/plans/2026-12-20-sqlite-economy.md
   - Gacha, MultiRPG and relationship state; atomic economy operations.
3. **Group state:** docs/superpowers/plans/2026-12-20-sqlite-group-state.md
   - Ranking, command limits, rank quota, group settings and metadata cache.
4. **AI memory:** docs/superpowers/plans/2026-12-20-sqlite-ai-memory.md
   - Model preferences, short/long memory, conversation history and DB leases.
5. **Megapack:** docs/superpowers/plans/2026-12-20-sqlite-megapack.md
   - History catalog, scanner checkpoints and pending batches.

## Completion gate

- Every legacy source is imported idempotently and its original is still present.
- No runtime service continues to read or write migrated JSON files.
- Existing service exports, command text, prices, chances, cooldowns, limits and game behavior remain unchanged.
- Atomicity and concurrency tests pass for economy and quotas.
- Conversation lock semantics and megapack restart/resume behavior pass.
- npm run check:syntax and all existing tests pass.
- Performance results are measured against a JSON baseline before any speedup claim.
- The database, WAL and SHM files stay ignored by Git; no private runtime data is committed.

## Implementation boundaries

Do not migrate Baileys auth/session data, .env, static character catalogs, protocol payloads or JSON that is not mutable runtime state. Do not delete legacy JSON files as part of the rollout. Do not merge this branch into main until the full completion gate has passed.
