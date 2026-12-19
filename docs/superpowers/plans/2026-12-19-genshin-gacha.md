# Genshin-inspired Chiru RPG Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** Add a separate Genshin-inspired character collection and elemental PvE RPG to the WhatsApp bot.

**Architecture:** Own catalog, JSON store, service, battle logic and auto-discovered command wrappers. Existing Gacha code remains untouched.

**Tech Stack:** Node.js 24 ESM, node:test, node:fs/promises, node:crypto.

**Spec:** `docs/superpowers/specs/2026-12-19-genshin-gacha-design.md`

## Global Constraints
- No runtime dependencies.
- Use only earnable virtual currency; no money, cash-out or external economy.
- Store only in `data/genshin-gacha.json`; configurable in tests with `GENSHIN_GACHA_DATA_FILE`.
- Keep existing Gacha, Undertale and ZZZ files unchanged.
- Use the repository's auto-discovered `src/commands/member/*.js` command pattern.
- All production behavior must have tests written and observed failing first.

## Review Focus
- Concurrent wishes must not spend the same Primogems twice.
- A failed recruit must not partially change currency or collection.
- Character selection, duplicate rejection, level 90, and invalid inputs must remain bounded.
- Team changes must not permit duplicates, unowned characters or invalid slots.
- Empty teams, defeat, and unknown elements must not crash PvE combat.

---

### Task 1: Catalog and isolated persistence

**Files:** Create `src/services/genshinGachaCatalog.js`, `src/services/genshinGachaStore.js`, `tests/genshinGacha.test.js`.

- [ ] Test full roster shape, unique IDs, rarity/elements and character lookup.
- [ ] Test store initialization, serialization, persistence and normalized JIDs.
- [ ] Implement catalog and isolated atomic JSON store.
- [ ] Run `npm run test:genshin`.

### Task 2: Economy, wishes, collection, progression and party

**Files:** Create `src/services/genshinGachaService.js`; extend `tests/genshinGacha.test.js`.

- [ ] Test starting balances, 160/800 fixed recruit prices, exact selected characters, duplicate rejection and atomic batch selection.
- [ ] Test daily cooldown, collection paging, four unique owned team members and training level cap.
- [ ] Implement serialized economy and profile mutations.
- [ ] Run `npm run test:genshin`.

### Task 3: Elemental PvE battle

**Files:** Create `src/services/genshinGachaBattle.js`; extend `tests/genshinGacha.test.js`.

- [ ] Test reaction pairs/multipliers, deterministic damage, rewards, and no-team errors.
- [ ] Implement bounded one-command PvE simulation using the active four-character party.
- [ ] Run `npm run test:genshin`.

### Task 4: WhatsApp commands and CI

**Files:** Create `src/commands/member/genshin.js` and thin wrappers for each public command. Modify `package.json`, `.gitignore`, and create `.github/workflows/genshin-gacha.yml`.

- [ ] Test distinct exported command names, device-suffixed JID and LID resolution, menu, wishes, team, and battle messages.
- [ ] Implement command formatting and argument validation.
- [ ] Add Node 24 CI and isolated data-file ignore rules.
- [ ] Run the JavaScript syntax check and the new Genshin suite.
- [ ] Inspect the branch diff; do not merge to main without the user's choice.
