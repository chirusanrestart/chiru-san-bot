import {
    GACHA_CHARACTERS,
    findGachaCharacter,
    getGachaRarity,
    rollGachaRarity
} from "./gachaCatalog.js";
import {
    flushGachaState as flushStore,
    mutateGachaState,
    readGachaState
} from "./gachaStore.js";
import { calculateCharacterSellPrice, normalizeSellQuantity } from "./characterSellEconomy.js";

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
    const match = /^(\d+(?::\d+)?|[A-Za-z0-9._-]+)@(s\.whatsapp\.net|lid)$/.exec(userJid.trim());
    if (!match) return "";
    return `${match[1].split(":")[0]}@${match[2]}`;
}

export function ensureGachaProfile(state, userJid) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) throw new Error("Identificador de jogador inválido.");
    if (!state.users[normalized]) {
        state.users[normalized] = {
            coins: 300, shards: 0, pulls: 0, wins: 0, losses: 0,
            dailyClaimAt: null, characters: {}, equippedId: null
        };
    }
    return state.users[normalized];
}

function cloneProfile(profile) {
    return structuredClone(profile);
}

export function consumeGachaActionLimitInProfile(profile, action, maxUses, cooldownMs, now = Date.now()) {
    if (!profile || typeof profile !== "object" || typeof action !== "string") {
        return { ok: false, reason: "invalid_input" };
    }
    const limit = Math.max(1, Math.floor(Number(maxUses) || 1));
    const duration = Math.max(1, Number(cooldownMs) || 1);
    const timestamp = Number(now);
    if (!Number.isFinite(timestamp) || timestamp < 0) return { ok: false, reason: "invalid_time" };

    if (!profile.actionLimits || typeof profile.actionLimits !== "object" || Array.isArray(profile.actionLimits)) {
        profile.actionLimits = {};
    }
    let window = profile.actionLimits[action];
    const startedAt = Number(window?.startedAt);
    const active = Number.isFinite(startedAt) && timestamp < startedAt + duration;
    if (!active) {
        window = { startedAt: timestamp, used: 0 };
        profile.actionLimits[action] = window;
    }
    const used = Math.max(0, Math.floor(Number(window.used) || 0));
    if (used >= limit) {
        return {
            ok: false, reason: "action_limit", action, limit, used,
            resetAt: window.startedAt + duration
        };
    }
    window.used = used + 1;
    return {
        ok: true, action, limit, used: window.used,
        resetAt: window.startedAt + duration
    };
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
    const existing = await readGachaState(state => state.users[normalized] || null);
    if (existing) return cloneProfile(existing);
    return mutateGachaState(state => cloneProfile(ensureGachaProfile(state, normalized)));
}

export async function consumeGachaActionLimit(userJid, action, maxUses, cooldownMs, now = Date.now()) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    return mutateGachaState(state => {
        const profile = ensureGachaProfile(state, normalized);
        return consumeGachaActionLimitInProfile(profile, action, maxUses, cooldownMs, now);
    }, { shouldPersist: result => result?.ok === true });
}

export async function summonGacha(userJid, count = 1, options = {}) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    if (![1, 10].includes(count)) return { ok: false, reason: "invalid_count" };
    const random = typeof options.random === "function" ? options.random : Math.random;
    const cost = count === 10 ? GACHA_COST_TEN : GACHA_COST_SINGLE;
    // Sorteia antes de tocar no saldo ou na coleção: uma falha não aplica meia invocação.
    const rolledCharacters = Array.from({ length: count }, () => {
        const rarity = rollGachaRarity(random);
        return selectCharacter(rarity, random);
    });

    return mutateGachaState(state => {
        const profile = ensureGachaProfile(state, normalized);
        if (profile.coins < cost) {
            return { ok: false, reason: "insufficient_coins", required: cost, profile: cloneProfile(profile) };
        }
        const pulls = [];
        for (const character of rolledCharacters) {
            const rarityInfo = getGachaRarity(character.rarity);
            const existing = profile.characters[character.id];
            if (existing) {
                existing.count = (Number(existing.count) || 1) + 1;
                profile.shards += rarityInfo.shards;
                pulls.push({ ...character, duplicate: true, shardsAwarded: rarityInfo.shards, count: existing.count });
            } else {
                profile.characters[character.id] = { count: 1, level: 1, xp: 0 };
                pulls.push({ ...character, duplicate: false, shardsAwarded: 0, count: 1 });
            }
        }
        profile.coins -= cost;
        profile.pulls += count;
        return { ok: true, pulls, spentCoins: cost, profile: cloneProfile(profile) };
    }, { shouldPersist: result => result?.ok === true });
}

export async function claimGachaDaily(userJid, now = Date.now()) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    if (!Number.isFinite(Number(now)) || Number(now) < 0) return { ok: false, reason: "invalid_time" };
    return mutateGachaState(state => {
        const profile = ensureGachaProfile(state, normalized);
        const previous = Number(profile.dailyClaimAt);
        if (profile.dailyClaimAt !== null && Number.isFinite(previous) && Number(now) - previous < GACHA_DAILY_COOLDOWN_MS) {
            return {
                ok: false, reason: "cooldown",
                resetAt: previous + GACHA_DAILY_COOLDOWN_MS,
                profile: cloneProfile(profile)
            };
        }
        profile.dailyClaimAt = Number(now);
        profile.coins += GACHA_DAILY_REWARD;
        return { ok: true, reward: GACHA_DAILY_REWARD, profile: cloneProfile(profile) };
    }, { shouldPersist: result => result?.ok === true });
}

export async function getGachaCollection(userJid, page = 1) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) return { totalOwned: 0, entries: [], page: 1, totalPages: 1 };
    return readGachaState(state => {
        const profile = state.users[normalized];
        const ownedEntries = profile?.characters && typeof profile.characters === "object"
            ? Object.entries(profile.characters).map(([id, owned]) => {
                const character = GACHA_CHARACTERS.find(item => item.id === id);
                return character ? calculateCharacterStats(character, owned) : null;
            }).filter(Boolean)
            : [];
        const rarityOrder = ["Mythic", "Legendary", "Epic", "Rare", "Common"];
        ownedEntries.sort((a, b) => rarityOrder.indexOf(a.rarity) - rarityOrder.indexOf(b.rarity) || a.name.localeCompare(b.name));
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
    });
}

export async function getGachaCharacter(userJid, query) {
    const normalized = normalizeUserJid(userJid);
    const character = findGachaCharacter(query);
    if (!normalized || !character) return null;
    return readGachaState(state => {
        const owned = state.users[normalized]?.characters?.[character.id];
        return owned ? calculateCharacterStats(character, owned) : { ...character, owned: false };
    });
}

export async function sellGachaCharacter(userJid, query, quantity = 1) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    const character = findGachaCharacter(query);
    if (!character) return { ok: false, reason: "unknown_character" };
    const amount = normalizeSellQuantity(quantity);
    if (!amount) return { ok: false, reason: "invalid_quantity" };

    return mutateGachaState(state => {
        const profile = ensureGachaProfile(state, normalized);
        const owned = profile.characters[character.id];
        if (!owned) return { ok: false, reason: "not_owned" };

        const ownedCount = Math.max(1, Math.floor(Number(owned.count) || 1));
        if (amount > ownedCount) {
            return { ok: false, reason: "insufficient_count", available: ownedCount };
        }
        if (profile.equippedId === character.id && amount >= ownedCount) {
            return { ok: false, reason: "equipped", available: ownedCount };
        }

        const soldCharacter = calculateCharacterStats(character, owned);
        const pricePerUnit = calculateCharacterSellPrice(character, owned);
        const totalPrice = pricePerUnit * amount;
        if (!Number.isSafeInteger(totalPrice)) return { ok: false, reason: "invalid_value" };

        const saleLimit = consumeGachaActionLimitInProfile(profile, "sell", 20, 2 * 60 * 60 * 1000);
        if (!saleLimit.ok) return saleLimit;

        if (amount === ownedCount) delete profile.characters[character.id];
        else profile.characters[character.id].count = ownedCount - amount;
        profile.coins = (Number(profile.coins) || 0) + totalPrice;

        return {
            ok: true,
            character: soldCharacter,
            quantity: amount,
            pricePerUnit,
            totalPrice,
            remainingCount: ownedCount - amount,
            profile: cloneProfile(profile)
        };
    }, { shouldPersist: result => result?.ok === true });
}

export async function equipGachaCharacter(userJid, query) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    const character = findGachaCharacter(query);
    if (!character) return { ok: false, reason: "unknown_character" };
    return mutateGachaState(state => {
        const profile = ensureGachaProfile(state, normalized);
        if (!profile.characters[character.id]) return { ok: false, reason: "not_owned", character };
        profile.equippedId = character.id;
        return {
            ok: true,
            character: calculateCharacterStats(character, profile.characters[character.id]),
            profile: cloneProfile(profile)
        };
    }, { shouldPersist: result => result?.ok === true });
}

export async function trainGachaCharacter(userJid, query) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    const character = findGachaCharacter(query);
    if (!character) return { ok: false, reason: "unknown_character" };
    return mutateGachaState(state => {
        const profile = ensureGachaProfile(state, normalized);
        const owned = profile.characters[character.id];
        if (!owned) return { ok: false, reason: "not_owned" };
        if (owned.level >= GACHA_MAX_LEVEL) return { ok: false, reason: "max_level" };
        if (profile.coins < GACHA_TRAINING_COST_COINS) return { ok: false, reason: "insufficient_coins", profile: cloneProfile(profile) };
        if (profile.shards < GACHA_TRAINING_COST_SHARDS) return { ok: false, reason: "insufficient_shards", profile: cloneProfile(profile) };
        profile.coins -= GACHA_TRAINING_COST_COINS;
        profile.shards -= GACHA_TRAINING_COST_SHARDS;
        const oldLevel = owned.level;
        const updated = awardCharacterXp(profile, character.id, GACHA_TRAINING_XP);
        return {
            ok: true,
            spentCoins: GACHA_TRAINING_COST_COINS,
            spentShards: GACHA_TRAINING_COST_SHARDS,
            levelsGained: updated.level - oldLevel,
            character: calculateCharacterStats(character, owned),
            profile: cloneProfile(profile)
        };
    }, { shouldPersist: result => result?.ok === true });
}

export async function getGachaCharacterStats(userJid, characterId) {
    const normalized = normalizeUserJid(userJid);
    const character = findGachaCharacter(characterId);
    if (!normalized || !character) return null;
    return readGachaState(state => calculateCharacterStats(character, state.users[normalized]?.characters?.[character.id]));
}

export async function getGachaLeaderboard(limit = 10) {
    const maxEntries = Math.min(30, Math.max(1, Math.floor(Number(limit) || 10)));
    return readGachaState(state => {
        const leaderboard = [];

        for (const id in state.users) {
            if (!Object.hasOwn(state.users, id)) continue;
            const profile = state.users[id];
            const characters = profile.characters || {};
            let collection = 0;
            let levels = 0;

            for (const characterId in characters) {
                if (!Object.hasOwn(characters, characterId)) continue;
                collection++;
                levels += Number(characters[characterId]?.level) || 1;
            }

            const wins = Number(profile.wins) || 0;
            const pulls = Number(profile.pulls) || 0;
            let low = 0;
            let high = leaderboard.length;

            // Upper-bound insertion preserves the stable order of equal rankings.
            while (low < high) {
                const middle = (low + high) >>> 1;
                const current = leaderboard[middle];
                const comesBefore = wins > current.wins ||
                    (wins === current.wins && levels > current.levels) ||
                    (wins === current.wins && levels === current.levels && collection > current.collection) ||
                    (wins === current.wins && levels === current.levels &&
                        collection === current.collection && pulls > current.pulls);
                if (comesBefore) high = middle;
                else low = middle + 1;
            }

            if (low >= maxEntries) continue;
            leaderboard.splice(low, 0, {
                id,
                coins: Number(profile.coins) || 0,
                shards: Number(profile.shards) || 0,
                wins,
                losses: Number(profile.losses) || 0,
                pulls,
                collection,
                levels
            });
            if (leaderboard.length > maxEntries) leaderboard.pop();
        }

        return leaderboard;
    });
}

export async function creditGachaProfile(userJid, { coins = 0, wins = 0, losses = 0 } = {}) {
    const normalized = normalizeUserJid(userJid);
    if (!normalized) throw new Error("Identificador de jogador inválido.");
    return mutateGachaState(state => {
        const profile = ensureGachaProfile(state, normalized);
        profile.coins += Math.max(0, Math.floor(Number(coins) || 0));
        profile.wins += Math.max(0, Math.floor(Number(wins) || 0));
        profile.losses += Math.max(0, Math.floor(Number(losses) || 0));
        return cloneProfile(profile);
    });
}

export async function awardGachaBattleXp(userJid, characterId, amount) {
    const normalized = normalizeUserJid(userJid);
    const character = findGachaCharacter(characterId);
    if (!normalized || !character) return null;
    return mutateGachaState(state => {
        const profile = ensureGachaProfile(state, normalized);
        const updated = awardCharacterXp(profile, character.id, amount);
        return updated ? calculateCharacterStats(character, profile.characters[character.id]) : null;
    });
}

export { findGachaCharacter, flushStore as flushGachaState, normalizeUserJid };