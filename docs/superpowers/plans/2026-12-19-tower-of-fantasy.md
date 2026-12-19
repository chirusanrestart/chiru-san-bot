# Tower of Fantasy Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Add a standalone Tower of Fantasy Simulacra collection and turn-based group RPG to Chiru-san Bot.

**Architecture:** A dedicated ToF catalog, service, atomic JSON store, and battle service own all ToF state and rules. Thin auto-discovered command wrappers expose the feature without touching the existing Gacha system or the WhatsApp message handler.

**Tech Stack:** Node.js ESM, Node built-ins, `node:test`, JSON persistence.

**Spec:** `docs/superpowers/specs/2026-12-19-tower-of-fantasy-design.md`

## Global Constraints

- No randomized recruitment, loot boxes, paid currency, or real-money purchases.
- Do not alter or reuse `data/gacha.json`.
- No new runtime dependencies.
- Keep all public command names prefixed with `tof`.
- Keep `.personagem`, existing Gacha commands, and WhatsApp connection logic unchanged.
- Custom HP/ATK/DEF values are minigame balance, not official ToF stats.

## Review Focus

- Unknown or ambiguous character names must not create accounts or spend credits.
- Concurrent recruitment must not double-spend credits.
- Invalid timestamps and early daily claims must not award credits.
- JID device suffixes and LID mapping must resolve one player identity consistently.
- Rejected, expired, self, invalid, and out-of-turn battles must not award credits or XP.

---

### Task 1: Catalog, isolated store, economy, and progression

**Files:**
- Create: `src/services/towerOfFantasyCatalog.js`
- Create: `src/services/towerOfFantasyStore.js`
- Create: `src/services/towerOfFantasyService.js`
- Test: `tests/towerOfFantasyService.test.js`

**Interfaces:**
- Catalog: `TOF_SIMULACRA`, `TOF_RARITIES`, `findTofSimulacrum(query)`, `getTofCatalog()`.
- Service: `normalizeTofUserJid(jid)`, `ensureTofProfile(state, jid)`, `getTofProfile(jid)`, `recruitTofSimulacrum(jid, query)`, `claimTofDaily(jid, now)`, `getTofCollection(jid, page)`, `getTofCharacter(jid, query)`, `equipTofSimulacrum(jid, query)`, `calculateTofStats(character, owned)`, `awardTofXp(profile, characterId, amount)`, `getTofLeaderboard(limit)`, `flushTofState()`.
- Store: `readTofState(reader)`, `mutateTofState(mutator, options)`, `flushTofState()`.

- [ ] **Step 1: Write failing tests** for catalog uniqueness/shape, new-account balance, direct SR and SSR recruitment costs, duplicate recruitment without charge, insufficient balance immutability, concurrent recruitment, daily rolling window, equipment ownership, collection pagination, XP level bonuses/cap, and persistence round-trip.
- [ ] **Step 2: Run** `node --test tests/towerOfFantasyService.test.js`; confirm it fails because the ToF modules do not exist.
- [ ] **Step 3: Implement** catalog, independent atomic store, and deterministic economy/progression service.
- [ ] **Step 4: Run** `node --test tests/towerOfFantasyService.test.js`; confirm all service tests pass.

### Task 2: Turn-based group battles

**Files:**
- Create: `src/services/towerOfFantasyBattle.js`
- Test: `tests/towerOfFantasyBattle.test.js`

**Interfaces:**
- `createTofChallenge(groupJid, challengerJid, targetJid, now)`
- `respondTofChallenge(groupJid, targetJid, accept, now)`
- `performTofBattleAction(groupJid, actorJid, action, now)`
- `getTofBattle(groupJid, now)`

- [ ] **Step 1: Write failing tests** for challenge creation, required equipment, accept/reject, turn order, basic/skill damage, one-use skill, defense, win/forfeit rewards, pending/turn expiration, and invalid/out-of-turn state immutability.
- [ ] **Step 2: Run** `node --test tests/towerOfFantasyBattle.test.js`; confirm the expected missing-module failure.
- [ ] **Step 3: Implement** a single pending/active battle per group, with serialized state changes and one-time rewards.
- [ ] **Step 4: Run** `node --test tests/towerOfFantasyBattle.test.js`; confirm all battle tests pass.

### Task 3: WhatsApp commands and integration

**Files:**
- Create: `src/commands/member/tof.js`
- Create wrappers: `tofinfo.js`, `tofcatalogo.js`, `tofdetalhe.js`, `tofcontratar.js`, `tofequipar.js`, `tofinventario.js`, `tofdiario.js`, `tofbatalha.js`
- Test: `tests/towerOfFantasyCommands.test.js`
- Modify: `.gitignore`, `package.json`, `README.md`

**Interfaces:**
- `createTofCommand(name, action, description)` exports the same thin command-factory pattern as the existing Gacha module.
- Resolve sender and mentions through Baileys participant/alternate JIDs, preferring phone JIDs when a LID mapping is available.
- Keep each response bounded; catalog and collection use ten-entry pages.

- [ ] **Step 1: Write failing command tests** for unique command names, menu/catalog/detail, direct recruit/equip, daily/inventory, device-suffixed sender identity, LID mention resolution, and group battle accept/action flow.
- [ ] **Step 2: Run** `node --test tests/towerOfFantasyCommands.test.js`; confirm missing-module/command failures.
- [ ] **Step 3: Implement** the shared command factory and thin wrappers; add `data/tower-of-fantasy.json` and temp writes to `.gitignore`.
- [ ] **Step 4: Add** `test:tof` to `package.json`, document commands and deterministic recruitment in `README.md`.
- [ ] **Step 5: Run** focused ToF tests, all existing Gacha tests, and `npm run check:syntax`.

### Task 4: Final review and verification

- [ ] Inspect the complete feature-branch diff; confirm only ToF docs, service files, command wrappers, tests, and the three scoped integration files changed.
- [ ] Run the complete repository test scripts available in `package.json`; report every failure without hiding unrelated baseline failures.
- [ ] Request an independent review if a reviewer tool is available; fix all critical and important findings.
- [ ] Do not merge to `main` without the user's explicit integration choice.
