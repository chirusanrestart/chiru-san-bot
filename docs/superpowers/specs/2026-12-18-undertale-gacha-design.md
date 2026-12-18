# Chiru Gacha Design

## Intent

Add a lightweight, persistent WhatsApp mini-game to Chiru-san Bot. Players collect Undertale-inspired characters through free in-game summons, build a roster, train characters, and challenge other group members in turn-based duels.

The feature should be fun to use from chat while remaining inexpensive to run on low-memory and low-CPU hosts.

## Goals

- Provide `.gacha`, `.gachainfo`, `.invocar`, `.invocar10`, `.colecao`, `.ficha`, `.equipar`, `.inventario`, `.diario`, `.treinar`, `.rankgacha`, and `.batalha`.
- Use the agreed rarity weights: Common 55%, Rare 25%, Epic 13%, Legendary 6%, Mythic 1%.
- Include a small built-in catalog with HP, ATK, DEF, rarity, and an original skill label/description for each character.
- Give new players 300 in-game coins; a single summon costs 100 and ten summons cost 900. A daily claim grants 250 coins once per rolling 24 hours.
- Convert duplicate pulls into shards based on rarity. Allow shards and coins to train an owned character.
- Track character ownership, counts, XP, levels, equipped character, coins, shards, wins, and losses per WhatsApp account.
- Support group PvP challenges with accept/reject, attack, one-use skill, defend, status, and flee actions.
- Persist state to one JSON file, with atomic writes and no new runtime dependencies.

## Non-goals

- No real-money purchases, paid currency, advertisements, loot-box purchase flows, or external economy.
- No copied Undertale dialogue, music, sound effects, artwork, or sprites. Character names and original stat/skill metadata only.
- Do not replace the existing `.personagem` command, which selects the bot's AI personality. Use `.ficha` for Gacha character details.
- No changes to the WhatsApp connection, Baileys encryption, CPU controller, AI provider system, or group ranking.

## Game Rules

### Summons and collection

| Rarity | Weight |
|---|---:|
| Common | 55% |
| Rare | 25% |
| Epic | 13% |
| Legendary | 6% |
| Mythic | 1% |

Single summon: 100 coins. Ten summons: 900 coins. A player's first profile starts with 300 coins. Repeated characters increase their owned copy count and award shards: 5 Common, 10 Rare, 20 Epic, 50 Legendary, and 100 Mythic shards.

### Progression

New characters start at level 1. Battle XP and training XP increase their level, with a maximum level of 50. Each level adds 3 HP, 2 ATK, and 1 DEF to the character's base stats. Training costs 50 coins and 10 shards for 100 XP. The equipped character is used in duels.

### Daily economy

`.diario` grants 250 coins when at least 24 hours have passed since the previous claim. Store timestamps as Unix milliseconds. Do not grant a daily reward more than once inside a rolling 24-hour window.

### Turn-based group duel

- `.batalha @pessoa` creates one pending challenge per group. The target has 5 minutes to accept or reject.
- `.batalha aceitar` starts the duel. Both players must own and equip a character.
- The challenger takes the first turn. Players can use `atacar`, `habilidade` (once per duel), or `defender` (reduces the next incoming hit by half).
- `.batalha status` shows current HP and whose turn it is.
- `.batalha fugir` forfeits the duel.
- A turn expires after 15 minutes without an action. A group can have only one pending/active duel at a time.
- Winner reward: 100 coins and 50 character XP. Other participant reward: 25 coins and 20 character XP. A forfeit awards the opponent the win.
- Damage is deterministic and bounded to at least 1: basic attack uses `max(1, attacker ATK - floor(defender DEF / 2))`; skill uses `max(1, floor(attacker ATK * 1.5) - defender DEF)`; defending halves the next incoming damage with rounding down, minimum 1.

## Persistence and Reliability

- Store data in `data/gacha.json`; support `GACHA_DATA_FILE` for isolated tests.
- Ignore the data file and its temporary write files in Git.
- Keep a single in-memory state snapshot, serialize writes, and use a temporary file plus rename for atomic persistence.
- Do not persist message text or unrelated WhatsApp metadata.
- Normalize device-suffixed phone JIDs before using them as account keys. Prefer phone JIDs when Baileys provides an alternate phone identifier; otherwise accept a normalized LID.
- Reject invalid identifiers, insufficient balances, missing equipment, self-challenges, invalid battle actions, duplicate active duels, expired challenges, and out-of-turn actions without mutating player state.
- Bound collection and leaderboard output to a small page size.

## Approaches

1. Put summon, storage, progression, and battle logic directly inside each command. This duplicates validation and makes behavior hard to test; rejected.
2. Build a standalone Gacha service and catalog, then make thin auto-discovered command wrappers call it. This matches the repository's existing service/command structure, keeps persistence and rules testable, and avoids changes to the core message handler; selected.
3. Use a remote database or external API. It adds network latency, credentials, dependencies, and host failure modes for a game that can fit in one small JSON file; rejected.

## Implementation Choices

- Node.js 24, ESM, built-in `node:test`, built-in filesystem and crypto APIs.
- No dependencies added.
- `.ficha` is the detail command because `.personagem` is already in use.
- Use a feature branch and a pull request rather than writing directly to `main`.
