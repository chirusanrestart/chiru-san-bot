# Genshin-inspired Chiru RPG

## Goal
Add an independent WhatsApp RPG mode inspired by Genshin Impact. It should be light enough for the existing Node 24 bot and must not share player data or mutate the current Undertale/ZZZ Gacha.

## User experience
Players use `.genshin` for a menu, `.genwish` and `.genwish10` to recruit characters using only earnable in-game Primogems, `.gencolecao` and `.genficha` to inspect their roster, `.genequipar NOME [SLOT]` and `.genteam` to set a four-character party, `.gendiario` to earn resources, `.gentreinar NOME` to level a character, `.genbatalha` for a solo PvE fight, and `.genrank` for a leaderboard.

## Rules
- Include the playable character roster available by version 7.3, including the seven Traveler elemental forms as separate collection entries.
- Character rarity is 4-star or 5-star. A new profile receives 1,600 Primogems and 10,000 Mora.
- A four-star recruit costs 160 Primogems and a five-star recruit costs 800. The player chooses the exact character by name; a batch may contain up to ten different unowned characters. Daily claim gives 80 Primogems and 1,000 Mora once every 24 hours. There are no random character rolls, paid currency, real-money purchases, cash-out or external economy.
- Recruitment is deterministic: the requested character is granted only after the full selection has been validated and the balance is sufficient. Duplicate recruitment is rejected without charging the player.
- Characters cannot be recruited twice. Progression comes from training and PvE battles.
- Characters begin at level 1 and cap at level 90. Each level adds 35 HP, 4 ATK, and 3 DEF. Training consumes Mora and grants XP.
- Parties have four unique character slots. Only owned characters can be equipped.
- PvE combat uses the party's HP/ATK/DEF and a simplified elemental reaction system. A battle is simulated in one command to keep chat interaction lightweight.
- Each player's data is saved in an isolated `data/genshin-gacha.json` file, configurable through `GENSHIN_GACHA_DATA_FILE` for tests.

## Architecture
A separate catalog, persistence store, game service, battle service, and thin auto-discovered member command wrappers. Use Node built-ins only, serialize mutations, and write JSON atomically. Do not edit the existing Gacha services or the core WhatsApp handler.

## Approaches considered
1. Extend existing Undertale Gacha services: rejected because it couples unrelated rosters, currency, save files and future changes.
2. Build a separate Genshin service and store: selected because the boundary is explicit, testable and keeps the other game modes unchanged.
3. Load character data from a remote API at runtime: rejected because it adds network dependency, latency and failure modes to a bot that must run on low-resource hosts.

## Balance note
HP/ATK/DEF in this minigame are bot balancing values inspired by the game's three-stat combat vocabulary, not official character sheet values. Reactions are simplified game rules, not a frame-accurate combat simulation.

## Source reference
Roster baseline: https://astghik.io/gacha-games/genshin-impact/characters/ (playable roster; page lists 7.3 additions).
Version 7.3 announcement: https://www.gamespress.com/en-US/Genshin-Impact-Version-73-No-Turning-Back-as-Teyvats-Final-Battle-Begi
