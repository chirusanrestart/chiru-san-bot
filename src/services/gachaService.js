import {
    GACHA_CHARACTERS,
    findGachaCharacter,
    rollGachaRarity
} from "./gachaCatalog.js";
import { requestDatabase } from "../database/client.js";
import { normalizeSellQuantity } from "./characterSellEconomy.js";

export const GACHA_COST_SINGLE = 100;
export const GACHA_COST_TEN = 900;
export const GACHA_DAILY_REWARD = 250;
export const GACHA_DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const GACHA_TRAINING_COST_COINS = 50;
export const GACHA_TRAINING_COST_SHARDS = 10;
export const GACHA_TRAINING_XP = 100;
export const GACHA_MAX_LEVEL = 50;
export const GACHA_COLLECTION_PAGE_SIZE = 10;

function normalizeUserJid(userJid) {
    if (typeof userJid !== "string") return "";
    const match = /^(\\d+(?::\\d+)?|[A-Za-z0-9._-]+)@(s\\.whatsapp\\.net|lid)$/.exec(userJid.trim());
    if (!match) return "";
    return `${match[1].split(":")[0]}@${match[2]}`;
}

export function ensureGachaProfile(state, userJid) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) throw new Error("Identificador de jogador inválido.");
    if (!state.users[normalized]) {
        state.users[normalized] = {
            coins: 300,
            shards: 0,
            pulls: 0,
            wins: 0,
            losses: 0,
            dailyClaimAt: null,
            characters: {},
            equippedId: null
        };
    }
    return state.users[normalized];
}

export function calculateCharacterStats(character, owned) {
    if (!character || !owned) return null;
    const level = Math.min(GACHA_MAX_LEVEL, Math.max(1, Math.floor(Number(owned.level) || 1)));
    const bonusLevels = level - 1;
    return {
        ...character,
        count: Math.max(1, Math.floor(Number(owned.count) || 1)),
        level,
        xp: Math.max(0, Math.floor(Number(owned.xp) || 0)),
        hp: character.hp + bonusLevels * 3,
        atk: character.atk + bonusLevels * 2,
        def: character.def + bonusLevels
    };
}

export function awardCharacterXp(profile, characterId, amount) {
    const owned = profile.characters[characterId];
    if (!owned) return null;
    const gained = Math.max(0, Math.floor(Number(amount) || 0));
    let xp = Math.max(0, Math.floor(Number(owned.xp) || 0)) + gained;
    let level = Math.min(GACHA_MAX_LEVEL, Math.max(1, Math.floor(Number(owned.level) || 1)));
    const oldLevel = level;
    while (level < GACHA_MAX_LEVEL && xp >= 100) {
        xp -= 100;
        level++;
    }
    if (level >= GACHA_MAX_LEVEL) xp = Math.min(xp, 99);
    owned.level = level;
    owned.xp = xp;
    return { ...owned, xpGained: gained, levelsGained: level - oldLevel };
}

function selectCharacter(rarity, random) {
    const options = GACHA_CHARACTERS.filter(character => character.rarity === rarity);
    if (!options.length) throw new Error(`Não há personagens cadastrados para a raridade ${rarity}.`);
    const value = Number(random());
    if (!Number.isFinite(value) || value < 0 || value >= 1) {
        throw new RangeError("A função aleatória deve retornar um número entre 0 e 1, sem incluir 1.");
    }
    return options[Math.floor(value * options.length)];
}

export async function getGachaProfile(userJid) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) throw new Error("Identificador de jogador inválido.");
    return requestDatabase("gacha.profile.get", { userJid: normalized });
}

export async function summonGacha(userJid, count = 1, options = {}) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    if (![1, 10].includes(count)) return { ok: false, reason: "invalid_count" };

    const random = typeof options.random === "function" ? options.random : Math.random;
    const cost = count === 10 ? GACHA_COST_TEN : GACHA_COST_SINGLE;

    // Keep randomness outside the transaction. A bad RNG value cannot change stored state.
    const rolledCharacters = Array.from({ length: count }, () => {
        const rarity = rollGachaRarity(random);
        return selectCharacter(rarity, random);
    });

    return requestDatabase("gacha.summon", {
        userJid: normalized,
        count,
        cost,
        characters: rolledCharacters
    });
}

export async function claimGachaDaily(userJid, now = Date.now()) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    if (!Number.isFinite(Number(now)) || Number(now) < 0) {
        return { ok: false, reason: "invalid_time" };
    }

    return requestDatabase("gacha.daily.claim", {
        userJid: normalized,
        now: Number(now),
        reward: GACHA_DAILY_REWARD,
        cooldownMs: GACHA_DAILY_COOLDOWN_MS
    });
}

export async function getGachaCollection(userJid, page = 1) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) return { totalOwned: 0, entries: [], page: 1, totalPages: 1 };

    const profile = await requestDatabase("gacha.profile.peek", { userJid: normalized });
    const rarityOrder = ["Mythic", "Legendary", "Epic", "Rare", "Common"];
    const ownedEntries = profile
        ? Object.entries(profile.characters).map(([id, owned]) => {
            const character = GACHA_CHARACTERS.find(item => item.id === id);
            return character ? calculateCharacterStats(character, owned) : null;
        }).filter(Boolean)
        : [];

    ownedEntries.sort((a, b) =>
        rarityOrder.indexOf(a.rarity) - rarityOrder.indexOf(b.rarity) ||
        a.name.localeCompare(b.name)
    );

    const requestedPage = Math.max(1, Math.floor(Number(page) || 1));
    const totalPages = Math.max(1, Math.ceil(ownedEntries.length / GACHA_COLLECTION_PAGE_SIZE));
    const safePage = Math.min(requestedPage, totalPages);
    const start = (safePage - 1) * GACHA_COLLECTION_PAGE_SIZE;

    return {
        totalOwned: ownedEntries.length,
        entries: ownedEntries.slice(start, start + GACHA_COLLECTION_PAGE_SIZE),
        page: safePage,
        totalPages
    };
}

export async function getGachaCharacter(userJid, query) {
    const normalized = normalizeUserJid(userJid);
    const character = findGachaCharacter(query);
    if (!normalized || !character) return null;

    const profile = await requestDatabase("gacha.profile.peek", { userJid: normalized });
    const owned = profile?.characters?.[character.id];
    return owned ? calculateCharacterStats(character, owned) : { ...character, owned: false };
}

export async function sellGachaCharacter(userJid, query, quantity = 1) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    const character = findGachaCharacter(query);
    if (!character) return { ok: false, reason: "unknown_character" };
    const amount = normalizeSellQuantity(quantity);
    if (!amount) return { ok: false, reason: "invalid_quantity" };

    return requestDatabase("gacha.character.sell", {
        userJid: normalized,
        character,
        quantity: amount
    });
}

export async function equipGachaCharacter(userJid, query) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    const character = findGachaCharacter(query);
    if (!character) return { ok: false, reason: "unknown_character" };

    return requestDatabase("gacha.character.equip", {
        userJid: normalized,
        character
    });
}

export async function trainGachaCharacter(userJid, query) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    const character = findGachaCharacter(query);
    if (!character) return { ok: false, reason: "unknown_character" };

    return requestDatabase("gacha.character.train", {
        userJid: normalized,
        character,
        coinsCost: GACHA_TRAINING_COST_COINS,
        shardsCost: GACHA_TRAINING_COST_SHARDS,
        xpGain: GACHA_TRAINING_XP,
        maxLevel: GACHA_MAX_LEVEL
    });
}

export async function getGachaCharacterStats(userJid, characterId) {
    const normalized = normalizeUserJid(userJid);
    const character = findGachaCharacter(characterId);
    if (!normalized || !character) return null;

    const profile = await requestDatabase("gacha.profile.peek", { userJid: normalized });
    return calculateCharacterStats(character, profile?.characters?.[character.id]);
}

export async function getGachaLeaderboard(limit = 10) {
    return requestDatabase("gacha.leaderboard.get", { limit });
}

export async function creditGachaProfile(userJid, { coins = 0, wins = 0, losses = 0 } = {}) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) throw new Error("Identificador de jogador inválido.");
    return requestDatabase("gacha.profile.credit", { userJid: normalized, coins, wins, losses });
}

export async function awardGachaBattleXp(userJid, characterId, amount) {
    const normalized = normalizeUserJid(userJid);
    const character = findGachaCharacter(characterId);
    if (!normalized || !character) return null;
    return requestDatabase("gacha.character.award_xp", {
        userJid: normalized,
        character,
        amount
    });
}

export async function flushGachaState() {
    return requestDatabase("database.barrier");
}

export { findGachaCharacter, normalizeUserJid };
