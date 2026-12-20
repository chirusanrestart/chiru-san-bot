# SQLite AI Memory and Conversation Implementation Plan

> For agentic workers: use superpowers:executing-plans or superpowers:subagent-driven-development. Steps use checkbox syntax.

**Goal:** Move user memory, character memory, model preferences and conversation history to SQLite while preserving the current chat behavior and cross-process conversation serialization.

**Architecture:** Persist conversations as ordered message rows and selected characters/preferences as keyed rows. Keep memory limits and return shapes unchanged. Replace filesystem lock files with expiring database leases acquired and released atomically; never keep a database transaction open while an AI or WhatsApp request is running.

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

**Prerequisite:** Complete docs/superpowers/plans/2026-12-20-sqlite-foundation.md first.

## Review Focus

- Malformed legacy memory or conversation JSON: abort that source import without marking it complete; leave the original file untouched.
- Concurrent conversations for the same user/chat/character: only one lease holder may mutate the same conversation at a time; test two independent callers.
- Lease owner crashes or times out: expired leases must become acquirable without deleting a live lease; test expiry and owner-token checks.
- History is at or above the current limit: preserve the exact retention and ordering behavior; test boundary counts and restart.
- Unknown character/model preference values: preserve current fallback behavior rather than failing the whole chat; test invalid saved values.

---

### Task 1: AI preference and short-memory tables

**Files:**
- Create: src/database/migrations/0008-ai-preferences-memory.js
- Create: src/database/operations/aiPreferences.js
- Modify: src/database/operations/index.js
- Modify: src/ai/modelPreferences.js
- Modify: src/ai/memory.js
- Test: tests/aiModelPreferences.test.js
- Test: tests/characterMemory.test.js
- Test: tests/aiPersistence.test.js

**Interfaces:**
- Worker operations: ai.model.get, ai.model.set, ai.memory.get and ai.memory.save.
- Preserve DEFAULT_GROQ_MODEL, FREE_GROQ_MODELS, filterAvailableFreeGroqModels, createAIModelPreferences, getUserAIModel, setUserAIModel, getUserMemory and saveUserMessage.
- Tables: ai_model_preferences and ai_short_memory.

- [ ] Step 1: Add tests for preference persistence across reopen, per-user isolation, default model fallback and short-memory ordering.
- [ ] Step 2: Run the AI preference and memory tests and confirm the new database cases fail.
- [ ] Step 3: Implement the tables and import src/data/ai-model-preferences.json and src/data/memory.json transactionally.
- [ ] Step 4: Port preference and memory access to worker operations without changing model selection behavior or memory formatting.
- [ ] Step 5: Run npm run test:ai and the AI persistence tests; commit this task.

### Task 2: Character long-term memory

**Files:**
- Create: src/database/migrations/0009-character-long-term-memory.js
- Create: src/database/operations/characterLongTermMemory.js
- Create: src/database/operations/leases.js
- Modify: src/database/operations/index.js
- Modify: src/ai/characterLongTermMemory.js
- Test: tests/characterLongTermMemory.test.js

**Interfaces:**
- Worker operations: character.memory.get, character.memory.registerTurn, character.memory.merge, character.memory.clear, character.memory.clearUser, lease.acquire and lease.release.
- Create database_leases(lease_key PRIMARY KEY, owner_token, expires_at) for cross-process locks. Long-term memory uses the namespaced key character-long-term-memory, a 60-second lease and the existing 15-second acquisition timeout.
- Preserve getCharacterLongTermMemory, registerCharacterTurn, mergeCharacterLongTermMemory, clearCharacterLongTermMemory, clearUserLongTermMemory and characterMemoryLimits.
- Table: character_long_term_memory, keyed by user, chat and character with explicit memory fields and update time.

- [ ] Step 1: Add tests for import, restart persistence, merge behavior, memory limits and clearing one character versus all user memory.
- [ ] Step 2: Run node --test tests/characterLongTermMemory.test.js and verify RED for the database cases.
- [ ] Step 3: Create the memory and database_leases tables and import src/data/character-long-term-memory.json in one transaction; preserve the original.
- [ ] Step 4: Port every exported operation to the worker and preserve existing normalization, merge and cleanup rules. Replace the global .lock file with lease.acquire/lease.release; release only when the owner token matches, including on errors.
- [ ] Step 5: Run the character long-term memory tests, including two callers contending for the lease and an expired-lease recovery case; commit.

### Task 3: Conversations, history and cross-process leases

**Files:**
- Create: src/database/migrations/0010-character-conversations.js
- Create: src/database/operations/characterStore.js
- Create: src/database/operations/leases.js
- Modify: src/database/operations/index.js
- Modify: src/ai/characterStore.js
- Test: tests/characterStore.test.js
- Test: tests/characterStoreDatabase.test.js

**Interfaces:**
- Worker operations: character.selection.get/set, conversation.get, conversation.appendTurn, conversation.new, conversation.clearUser, lease.acquire and lease.release. Conversation/user-memory lock keys are namespaced and use the same database_leases table created in Task 2.
- Preserve withUserMemoryLock, withConversationLock, getSelectedCharacter, setSelectedCharacter, getConversation, appendTurn, startNewConversation, clearUserHistory and historyLimit.
- Tables: character_selections, conversations and conversation_messages. Leases use database_leases(lease_key, owner_token, expires_at), with atomic acquisition and owner-token-safe release.

- [ ] Step 1: Add tests for importing conversations, selected character persistence, invalid saved-character fallback, ordered messages, history trimming, clearing user history, exclusive lease acquisition, expired lease recovery and owner-token-safe release.
- [ ] Step 2: Run node --test tests/characterStore.test.js tests/characterStoreDatabase.test.js and verify RED.
- [ ] Step 3: Create the tables and import src/data/character-chat.json. Stream or batch message rows so a large history is not duplicated in RAM.
- [ ] Step 4: Implement conversation operations and lease operations. Use short transactions only for lease acquire/release and message row changes; do not hold a transaction while awaiting an AI response.
- [ ] Step 5: Replace .conversation-locks and user-memory filesystem coordination with database leases; retain local in-memory locks only as an optimization. The global long-term-memory .lock file was migrated in Task 2.
- [ ] Step 6: Run npm run test:memory, the new conversation database tests and npm run check:syntax; commit.

### Task 4: AI persistence regression gate

**Files:**
- Modify: package.json
- Test: tests/aiPersistence.test.js
- Test: tests/characterStoreDatabase.test.js

- [ ] Step 1: Add new AI database tests to the database test script.
- [ ] Step 2: Run parallel reads/writes across separate service instances and verify no duplicate turns or out-of-order history.
- [ ] Step 3: Run npm run test:ai and npm run test:memory.
- [ ] Step 4: Search runtime code for old AI JSON, .lock and .conversation-locks paths; only importer code and tests may reference them.
- [ ] Step 5: Commit the AI regression gate.
