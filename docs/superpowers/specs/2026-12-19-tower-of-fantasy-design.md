# Chiru: Tower of Fantasy Mode

## Intent

Add a separate Tower of Fantasy-inspired Simulacra collection and turn-based group RPG to Chiru-san Bot. The goal is to let players choose which Simulacra to recruit, build a roster, develop characters, and battle friends through WhatsApp commands.

## Goals

- Provide a dedicated command family: `.tof`, `.tofinfo`, `.tofcatalogo`, `.tofdetalhe`, `.tofcontratar`, `.tofequipar`, `.tofinventario`, `.tofdiario`, and `.tofbatalha`.
- Include an initial catalog of SR and SSR Simulacra with element, combat role, original balanced HP/ATK/DEF values, and original skill names/descriptions.
- Use deterministic recruitment: the player chooses a Simulacrum by name. No random pulls, loot boxes, paid currency, or real-money purchases.
- Start new accounts with 1,500 in-game Aida Credits. SR recruitment costs 300; SSR recruitment costs 1,000. The daily claim grants 500 credits once per rolling 24 hours.
- Track owned Simulacra, levels, XP, equipped Simulacrum, credits, wins, and losses per WhatsApp account.
- Support one pending or active PvP challenge per group, with accept/reject, attack, one-use skill, defend, status, and flee actions.
- Award battle XP to the equipped Simulacrum and apply level bonuses up to level 50.
- Persist state to `data/tower-of-fantasy.json` with atomic writes, RAM fallback on read-only hosts, and `TOF_DATA_FILE` for isolated tests.
- Add no runtime dependencies.

## Non-goals and anti-goals

- Do not alter, migrate, or reuse `data/gacha.json` or the existing Undertale/Chiru Gacha economy.
- Do not change the existing `.personagem`, `.gacha`, `.invocar`, `.batalha`, or any other command.
- Do not add randomized recruitment, paid currency, purchases, odds, pity systems, or loot-box mechanics.
- Do not introduce a remote database, external API, new dependency, or additional WhatsApp connection behavior.
- Do not store message contents or unrelated WhatsApp metadata.
- Do not claim the custom combat values are official Tower of Fantasy character stats; they are balanced for this minigame.

## Game Rules

### Catalog and recruitment

- Rarity labels are SR and SSR.
- A player begins with 1,500 Aida Credits.
- SR recruitment costs 300 credits; SSR recruitment costs 1,000 credits.
- Recruitment is deterministic: `.tofcontratar NOME` unlocks the exact selected Simulacrum.
- An already-owned Simulacrum is not charged again and does not create duplicate records.
- New characters start at level 1 with 0 XP.

### Progression

- Every 100 XP increases a character by one level.
- Maximum level is 50.
- Each level above 1 adds +4 HP, +2 ATK, and +1 DEF to that character's minigame base stats.
- Battle rewards: winner gets 100 credits and 50 XP; the other participant gets 50 credits and 25 XP.
- Daily reward: 500 credits after 24 hours.

### Turn-based group battle

- `.tofbatalha @pessoa` creates one pending challenge per group; the target has 5 minutes to accept or reject.
- Both participants must own and equip a Simulacrum.
- The challenger acts first. Actions: `atacar`, `habilidade` (once per battle), `defender`, `status`, and `fugir`.
- A basic hit deals `max(1, ATK - floor(target DEF / 2))`.
- A skill hit deals `max(1, floor(ATK * 1.4) - target DEF)`.
- Defending halves the next incoming hit, rounded down and bounded to at least 1.
- A turn expires after 15 minutes without an action. One battle per group is allowed.
- A battle awards progression only once, after a verified finish.

## Persistence and Reliability

- Keep the ToF store fully separate from the existing Gacha store, under `TOF_DATA_FILE` or `data/tower-of-fantasy.json`.
- Serialize mutations and persistence; write snapshots through a temporary file and atomic rename.
- If the host denies disk access, keep the feature usable in RAM and warn that new state will not survive process restart.
- Normalize WhatsApp phone JIDs and resolve LIDs when the Baileys mapping is available.
- Invalid identifiers, unknown characters, duplicate recruitment, insufficient balances, missing equipment, self-challenges, expired actions, and out-of-turn actions must not partially mutate state.
- Bound catalog and collection output to ten entries per page.

## Approaches

1. Reuse the existing Gacha store with a separate namespace. Rejected because it couples two unrelated game economies and makes accidental state overlap easier.
2. Build an independent ToF catalog, service, store, battle service, and thin auto-discovered command wrappers. Selected because it matches the repository's current service/command pattern while isolating persistence and commands.
3. Use a remote database or external API. Rejected because it adds network failure modes, credentials, dependencies, and unnecessary resource use for a small local game.

## Implementation Choices

- Node.js ESM, existing auto-discovered `src/commands/member` command layout, built-in `node:test`, and built-in filesystem APIs.
- Keep each new command prefixed with `tof` to avoid all current command names.
- Use original minigame skill text and stat tuning; use public Simulacra names, rarity, elements, and broad combat roles for catalog identity.
- Create a feature branch and leave integration to the user's choice after verification.
- Add tests before implementation and keep unrelated production files unchanged.
