import {
    GENSHIN_CHARACTERS,
    findGenshinCharacter
} from "./genshinGachaCatalog.js";
import {
    mutateGenshinState,
    readGenshinState,
    flushGenshinState as flushStore
} from "./genshinGachaStore.js";

export const GENSHIN_WISH_COST = 160;
export const GENSHIN_WISH10_COST = 1600;
export const GENSHIN_DAILY_PRIMOGEMS = 80;
export const GENSHIN_DAILY_MORA = 1000;
export const GENSHIN_DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const GENSHIN_MAX_LEVEL = 90;
export const GENSHIN_COLLECTION_PAGE_SIZE = 10;
export const GENSHIN_TRAINING_COST_MORA = 500;
export const GENSHIN_TRAINING_XP = 100;
export const GENSHIN_FIVE_STAR_CHANCE = 0.06;
export const GENSHIN_FIVE_STAR_GUARANTEE = 50;

export function normalizeGenshinUserJid(userJid) {
    if (typeof userJid !== "string") return "";
    const match = /^(\d+(?::\d+)?|[A-Za-z0-9._-]+)@(s\.whatsapp\.net|lid)$/i.exec(userJid.trim());
    if (!match) return "";
    const server = match[2].toLowerCase();
    return `${match[1].split(":")[0]}@${server}`;
}

function cloneProfile(profile) {
    return structuredClone(profile);
}

export function ensureGenshinProfile(state, userJid) {
    const normalized = normalizeGenshinUserJid(userJid);
    if (!normalized) throw new Error("Identificador de jogador inválido.");
    if (!state.users[normalized]) {
        state.users[normalized] = {
            primogems: 1600,
            mora: 10000,
            wishes: 0,
            pity5: 0,
            starglitter: 0,
            wins: 0,
            losses: 0,
            dailyClaimAt: null,
            characters: {},
            team: [null, null, null, null]
        };
    }
    const profile = state.users[normalized];
    if (!Array.isArray(profile.team)) profile.team = [null, null, null, null];
    while (profile.team.length < 4) profile.team.push(null);
    profile.team = profile.team.slice(0, 4);
    return profile;
}

function safeLevel(value) {
    return Math.min(GENSHIN_MAX_LEVEL, Math.max(1, Math.floor(Number(value) || 1)));
}

export function calculateGenshinCharacterStats(character, owned) {
    if (!character || !owned) return null;
    const level = safeLevel(owned.level);
    const bonusLevels = level - 1;
    return {
        ...character,
        copies: Math.max(1, Math.floor(Number(owned.copies) || 1)),
        constellation: Math.min(6, Math.max(0, Math.floor(Number(owned.constellation) || 0))),
        level,
        xp: Math.max(0, Math.floor(Number(owned.xp) || 0)),
        hp: character.hp + bonusLevels * 35,
        atk: character.atk + bonusLevels * 4,
        def: character.def + bonusLevels * 3
    };
}

function validRandom(random) {
    const value = Number(random());
    if (!Number.isFinite(value) || value < 0 || value >= 1) {
        throw new RangeError("A função aleatória deve retornar um número entre 0 e 1, sem incluir 1.");
    }
    return value;
}

function chooseCharacter(rarity, random) {
    const options = GENSHIN_CHARACTERS.filter(character => character.rarity === rarity);
    if (!options.length) throw new Error(`Não há personagens cadastrados para ${rarity}.`);
    return options[Math.floor(validRandom(random) * options.length)];
}

export async function getGenshinProfile(userJid) {
    const normalized = normalizeGenshinUserJid(userJid);
    if (!normalized) throw new Error("Identificador de jogador inválido.");
    const existing = await readGenshinState(state => state.users[normalized] || null);
    if (existing) return cloneProfile(existing);
    return mutateGenshinState(state => cloneProfile(ensureGenshinProfile(state, normalized)));
}

export async function wishGenshin(userJid, count = 1, options = {}) {
    const normalized = normalizeGenshinUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    if (![1, 10].includes(count)) return { ok: false, reason: "invalid_count" };
    const random = typeof options.random === "function" ? options.random : Math.random;
    const cost = count === 10 ? GENSHIN_WISH10_COST : GENSHIN_WISH_COST;

    return mutateGenshinState(state => {
        const current = ensureGenshinProfile(state, normalized);
        const profile = cloneProfile(current);
        if (profile.primogems < cost) {
            return {
                ok: false,
                reason: "insufficient_primogems",
                required: cost,
                profile: cloneProfile(profile)
            };
        }

        const pulls = [];
        for (let index = 0; index < count; index++) {
            const fiveStar = profile.pity5 + 1 >= GENSHIN_FIVE_STAR_GUARANTEE
                || validRandom(random) < GENSHIN_FIVE_STAR_CHANCE;
            const rarity = fiveStar ? "5★" : "4★";
            const character = chooseCharacter(rarity, random);
            const owned = profile.characters[character.id];
            if (!owned) {
                profile.characters[character.id] = {
                    copies: 1,
                    constellation: 0,
                    level: 1,
                    xp: 0
                };
                pulls.push({ ...character, duplicate: false, copies: 1, starglitterAwarded: 0 });
            } else {
                owned.copies = (Number(owned.copies) || 1) + 1;
                let starglitterAwarded = 0;
                if (owned.constellation < 6) {
                    owned.constellation++;
                } else {
                    starglitterAwarded = 10;
                    profile.starglitter += starglitterAwarded;
                }
                pulls.push({
                    ...character,
                    duplicate: true,
                    copies: owned.copies,
                    constellation: owned.constellation,
                    starglitterAwarded
                });
            }
            profile.pity5 = fiveStar ? 0 : profile.pity5 + 1;
        }

        profile.primogems -= cost;
        profile.wishes += count;
        state.users[normalized] = profile;
        return {
            ok: true,
            pulls,
            spentPrimogems: cost,
            profile: cloneProfile(profile)
        };
    });
}

export async function claimGenshinDaily(userJid, now = Date.now()) {
    const normalized = normalizeGenshinUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    if (!Number.isFinite(Number(now)) || Number(now) < 0) return { ok: false, reason: "invalid_time" };
    return mutateGenshinState(state => {
        const profile = ensureGenshinProfile(state, normalized);
        const previous = Number(profile.dailyClaimAt);
        if (profile.dailyClaimAt !== null
            && Number.isFinite(previous)
            && Number(now) - previous < GENSHIN_DAILY_COOLDOWN_MS) {
            return {
                ok: false,
                reason: "cooldown",
                resetAt: previous + GENSHIN_DAILY_COOLDOWN_MS,
                profile: cloneProfile(profile)
            };
        }
        profile.dailyClaimAt = Number(now);
        profile.primogems += GENSHIN_DAILY_PRIMOGEMS;
        profile.mora += GENSHIN_DAILY_MORA;
        return {
            ok: true,
            reward: {
                primogems: GENSHIN_DAILY_PRIMOGEMS,
                mora: GENSHIN_DAILY_MORA
            },
            profile: cloneProfile(profile)
        };
    }, { shouldPersist: result => result?.ok === true });
}

export async function getGenshinCollection(userJid, page = 1) {
    const normalized = normalizeGenshinUserJid(userJid);
    if (!normalized) return { totalOwned: 0, entries: [], page: 1, totalPages: 1 };
    return readGenshinState(state => {
        const profile = state.users[normalized];
        const ownedEntries = Object.entries(profile?.characters || {})
            .map(([id, owned]) => {
                const character = GENSHIN_CHARACTERS.find(item => item.id === id);
                return character ? calculateGenshinCharacterStats(character, owned) : null;
            })
            .filter(Boolean);
        const rarityOrder = ["5★", "4★"];
        ownedEntries.sort((a, b) =>
            rarityOrder.indexOf(a.rarity) - rarityOrder.indexOf(b.rarity)
            || a.name.localeCompare(b.name)
        );
        const requestedPage = Math.max(1, Math.floor(Number(page) || 1));
        const totalPages = Math.max(1, Math.ceil(ownedEntries.length / GENSHIN_COLLECTION_PAGE_SIZE));
        const safePage = Math.min(requestedPage, totalPages);
        const start = (safePage - 1) * GENSHIN_COLLECTION_PAGE_SIZE;
        return {
            totalOwned: ownedEntries.length,
            entries: ownedEntries.slice(start, start + GENSHIN_COLLECTION_PAGE_SIZE),
            page: safePage,
            totalPages
        };
    });
}

export async function getGenshinCharacter(userJid, query) {
    const normalized = normalizeGenshinUserJid(userJid);
    const character = findGenshinCharacter(query);
    if (!normalized || !character) return null;
    return readGenshinState(state => {
        const owned = state.users[normalized]?.characters?.[character.id];
        return owned
            ? calculateGenshinCharacterStats(character, owned)
            : { ...character, owned: false };
    });
}

export async function setGenshinTeamMember(userJid, query, slot = 1) {
    const normalized = normalizeGenshinUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    const position = Number(slot);
    if (!Number.isInteger(position) || position < 1 || position > 4) {
        return { ok: false, reason: "invalid_slot" };
    }
    const character = findGenshinCharacter(query);
    if (!character) return { ok: false, reason: "unknown_character" };
    return mutateGenshinState(state => {
        const profile = ensureGenshinProfile(state, normalized);
        const owned = profile.characters[character.id];
        if (!owned) return { ok: false, reason: "not_owned" };
        const existingSlot = profile.team.indexOf(character.id);
        if (existingSlot >= 0) profile.team[existingSlot] = null;
        profile.team[position - 1] = character.id;
        return {
            ok: true,
            slot: position,
            character: calculateGenshinCharacterStats(character, owned),
            team: profile.team.map(id => id ? findGenshinCharacterById(id)?.name || null : null)
        };
    }, { shouldPersist: result => result?.ok === true });
}

function findGenshinCharacterById(id) {
    return GENSHIN_CHARACTERS.find(character => character.id === id) || null;
}

export async function getGenshinTeam(userJid) {
    const normalized = normalizeGenshinUserJid(userJid);
    if (!normalized) return { members: [], slots: [null, null, null, null] };
    return readGenshinState(state => {
        const profile = state.users[normalized];
        const slots = Array.isArray(profile?.team) ? profile.team.slice(0, 4) : [null, null, null, null];
        while (slots.length < 4) slots.push(null);
        const members = slots.map((id, index) => {
            const character = findGenshinCharacterById(id);
            const owned = character ? profile?.characters?.[id] : null;
            return character && owned
                ? { ...calculateGenshinCharacterStats(character, owned), slot: index + 1 }
                : null;
        }).filter(Boolean);
        return { members, slots };
    });
}

export function awardGenshinCharacterXp(profile, characterId, amount) {
    const owned = profile?.characters?.[characterId];
    if (!owned) return null;
    const gained = Math.max(0, Math.floor(Number(amount) || 0));
    let xp = Math.max(0, Math.floor(Number(owned.xp) || 0)) + gained;
    let level = safeLevel(owned.level);
    const oldLevel = level;
    while (level < GENSHIN_MAX_LEVEL && xp >= 100) {
        xp -= 100;
        level++;
    }
    if (level >= GENSHIN_MAX_LEVEL) xp = Math.min(xp, 99);
    owned.level = level;
    owned.xp = xp;
    return { ...owned, xpGained: gained, levelsGained: level - oldLevel };
}

export async function trainGenshinCharacter(userJid, query) {
    const normalized = normalizeGenshinUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    const character = findGenshinCharacter(query);
    if (!character) return { ok: false, reason: "unknown_character" };
    return mutateGenshinState(state => {
        const profile = ensureGenshinProfile(state, normalized);
        const owned = profile.characters[character.id];
        if (!owned) return { ok: false, reason: "not_owned" };
        if (safeLevel(owned.level) >= GENSHIN_MAX_LEVEL) return { ok: false, reason: "max_level" };
        if (profile.mora < GENSHIN_TRAINING_COST_MORA) {
            return { ok: false, reason: "insufficient_mora", profile: cloneProfile(profile) };
        }
        profile.mora -= GENSHIN_TRAINING_COST_MORA;
        const updated = awardGenshinCharacterXp(profile, character.id, GENSHIN_TRAINING_XP);
        return {
            ok: true,
            spentMora: GENSHIN_TRAINING_COST_MORA,
            character: calculateGenshinCharacterStats(character, profile.characters[character.id]),
            profile: cloneProfile(profile)
        };
    }, { shouldPersist: result => result?.ok === true });
}

export async function creditGenshinProfile(userJid, { primogems = 0, mora = 0, wins = 0, losses = 0 } = {}) {
    const normalized = normalizeGenshinUserJid(userJid);
    if (!normalized) throw new Error("Identificador de jogador inválido.");
    return mutateGenshinState(state => {
        const profile = ensureGenshinProfile(state, normalized);
        profile.primogems += Math.max(0, Math.floor(Number(primogems) || 0));
        profile.mora += Math.max(0, Math.floor(Number(mora) || 0));
        profile.wins += Math.max(0, Math.floor(Number(wins) || 0));
        profile.losses += Math.max(0, Math.floor(Number(losses) || 0));
        return cloneProfile(profile);
    });
}

export async function addGenshinCharacterXp(userJid, characterId, amount) {
    const normalized = normalizeGenshinUserJid(userJid);
    const character = findGenshinCharacter(characterId);
    if (!normalized || !character) return null;
    return mutateGenshinState(state => {
        const profile = ensureGenshinProfile(state, normalized);
        const result = awardGenshinCharacterXp(profile, character.id, amount);
        return result
            ? calculateGenshinCharacterStats(character, profile.characters[character.id])
            : null;
    }, { shouldPersist: result => result !== null });
}

export async function getGenshinLeaderboard(limit = 10) {
    return readGenshinState(state => Object.entries(state.users)
        .map(([id, profile]) => {
            const characters = Object.values(profile.characters || {});
            return {
                id,
                wins: Number(profile.wins) || 0,
                primogems: Number(profile.primogems) || 0,
                collection: characters.length,
                levels: characters.reduce((sum, character) => sum + safeLevel(character.level), 0)
            };
        })
        .sort((a, b) =>
            b.wins - a.wins
            || b.levels - a.levels
            || b.collection - a.collection
            || b.primogems - a.primogems
        )
        .slice(0, Math.min(30, Math.max(1, Math.floor(Number(limit) || 10)))));
}

export { findGenshinCharacter, flushStore as flushGenshinState };
