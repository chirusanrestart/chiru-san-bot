# Chiru Gacha Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a persistent Undertale-inspired collection and turn-based PvP Gacha mini-game to Chiru-san Bot.

**Architecture:** A focused Gacha catalog and service own the rules, account state, JSON persistence, progression, and battle lifecycle. Auto-discovered member commands remain thin wrappers and never alter the existing AI `.personagem` command.

**Tech Stack:** Node.js 24, ESM, built-in `node:test`, `node:fs/promises`, JSON persistence.

**Spec:** `docs/superpowers/specs/2026-12-18-undertale-gacha-design.md`

## Global Constraints

- No new runtime dependencies.
- Keep the existing `.personagem` AI command unchanged; Gacha character detail uses `.ficha`.
- Persist only Gacha game state in `data/gacha.json`, with `GACHA_DATA_FILE` for tests.
- Atomic JSON writes; no user data committed to Git.
- Keep the main WhatsApp handler and unrelated services unchanged.

## Review Focus

- Rarity roll boundaries must honor the exact 55/25/13/6/1 weights; test each boundary.
- Concurrent summons must never spend the same balance twice; test simultaneous purchases.
- Device-suffixed JIDs must resolve to one account; test normalized account identity in command cases.
- A rejected, expired, self, or out-of-turn battle action must not alter coins, XP, HP, or battle state.
- Duplicate pulls and training must update the owned character and shard balance exactly once.

---

### Task 1: Catalog, account store, economy, and progression

**Files:**
- Create: `src/services/gachaCatalog.js`
- Create: `src/services/gachaStore.js`
- Create: `src/services/gachaService.js`
- Create: `tests/gachaService.test.js`

**Interfaces:**
- `getGachaCatalog()`, `findGachaCharacter(query)`
- `getGachaProfile(userJid)`, `summonGacha(userJid, count, options)`
- `claimGachaDaily(userJid, now)`, `getGachaCollection(userJid, page)`
- `getGachaCharacter(userJid, query)`, `equipGachaCharacter(userJid, query)`
- `trainGachaCharacter(userJid, query)`, `getGachaLeaderboard(limit)`
- `getGachaCharacterStats(userJid, characterId)`, `flushGachaState()`

- [x] **Step 1: Write failing service tests** for exact rarity boundaries, starting balance, single/x10 prices, insufficient balance, duplicate shards, daily rolling window, collection pagination, equip validation, training costs/level cap, and persistence round-trip.
- [x] **Step 2: Run** `node --test tests/gachaService.test.js`; expected: FAIL because the service does not exist.
- [x] **Step 3: Implement** the catalog and single JSON-backed service with serialized mutations and atomic writes.
- [x] **Step 4: Run** `node --test tests/gachaService.test.js`; expected: PASS.
- [x] **Step 5: Commit** the catalog, service, and service tests.

### Task 2: WhatsApp command interface and account identity

**Files:**
- Create: `src/commands/member/gacha.js`
- Create wrappers: `invocar.js`, `invocar10.js`, `colecao.js`, `ficha.js`, `equipar.js`, `inventario.js`, `diario.js`, `treinar.js`, `rankgacha.js`, `gachainfo.js`
- Create: `tests/gachaCommands.test.js`
- Modify: `.gitignore`, `package.json`

**Interfaces:**
- Export a command factory from `gacha.js`; each wrapper supplies a command name and action.
- Resolve the actor from Baileys participant/alternate JIDs; strip device suffixes and resolve LIDs to phone JIDs when the mapping is available.
- Render bounded WhatsApp text responses and mention IDs without exposing or storing message contents.

- [x] **Step 1: Write failing command tests** for each public command, private chat identity, group identity, and device-suffixed/LID normalization.
- [x] **Step 2: Run** `node --test tests/gachaCommands.test.js`; expected: FAIL because the command module is absent.
- [x] **Step 3: Implement** one shared command factory plus thin auto-discovered wrappers; add `data/gacha.json` and temp files to `.gitignore`.
- [x] **Step 4: Add** `test:gacha` to `package.json`.
- [x] **Step 5: Run** `node --test tests/gachaCommands.test.js` and `npm run check:syntax`; expected: PASS.

### Task 3: Turn-based group PvP

**Files:**
- Create: `src/services/gachaBattle.js`
- Create: `src/commands/member/batalha.js`
- Create: `tests/gachaBattle.test.js`

**Interfaces:**
- `createGachaChallenge(groupJid, challengerJid, targetJid, now)`
- `respondGachaChallenge(groupJid, targetJid, accept, now)`
- `performGachaBattleAction(groupJid, actorJid, action, now)`
- `getGachaBattle(groupJid, now)`
- Battle operations use the existing profile/equipment/XP/economy APIs from Task 1.

- [x] **Step 1: Write failing battle tests** for challenge, accept/reject, equipped-character requirement, turn alternation, damage formula, one-use skill, defense reduction, win/forfeit rewards, pending expiry, turn timeout, and invalid/out-of-turn action immutability.
- [x] **Step 2: Run** `node --test tests/gachaBattle.test.js`; expected: FAIL because the battle module does not exist.
- [x] **Step 3: Implement** persisted one-duel-per-group lifecycle and the `.batalha` command.
- [x] **Step 4: Run** `node --test tests/gachaBattle.test.js`; expected: PASS.

### Task 4: Integration, documentation, and verification

**Files:**
- Create: `.github/workflows/gacha.yml`
- Modify: `README.md`, `package.json`

- [x] **Step 1: Add** a Node 24 CI workflow for the Gacha test command.
- [x] **Step 2: Document** the new commands and costs without changing unrelated README sections.
- [ ] **Step 3: Run** the complete repository test scripts. The focused Gacha suite (24 tests) and local JavaScript syntax checks passed on Node 22; Node 24 CI remains the project-environment verification.
- [x] **Step 4: Inspect** the complete branch diff for unintended changes, then create a pull request to `main`.
