import { findTofSimulacrum, getTofRarity, TOF_SIMULACRA } from "./towerOfFantasyCatalog.js";
import {
    flushTofState as flushStore,
    mutateTofState,
    readTofState
} from "./towerOfFantasyStore.js";

export const TOF_STARTING_CREDITS = 1500;
export const TOF_DAILY_REWARD = 500;
export const TOF_DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const TOF_MAX_LEVEL = 50;
export const TOF_COLLECTION_PAGE_SIZE = 10;

export function normalizeTofUserJid(userJid) {
    if (typeof userJid !== "string") return "";
    const match = /^(\d+(?::\d+)?|[A-Za-z0-9._-]+)@(s\.whatsapp\.net|lid)$/.exec(userJid.trim());
    if (!match) return "";
    return `${match[1].split(":")[0]}@${match[2]}`;
}

export function ensureTofProfile(state, userJid) {
    const normalized = normalizeTofUserJid(userJid);
    if (!normalized) throw new Error("Identificador de jogador inválido.");
    if (!state.users[normalized]) {
        state.users[normalized] = {
            credits: TOF_STARTING_CREDITS,
            wins: 0,
            losses: 0,
            dailyClaimAt: null,
            simulacra: {},
            equippedId: null
        };
    }
    const profile = state.users[normalized];
    if (!profile.simulacra || typeof profile.simulacra !== "object" || Array.isArray(profile.simulacra)) profile.simulacra = {};
    if (!Number.isFinite(Number(profile.credits))) profile.credits = TOF_STARTING_CREDITS;
    if (!Number.isFinite(Number(profile.wins))) profile.wins = 0;
    if (!Number.isFinite(Number(profile.losses))) profile.losses = 0;
    if (!Object.hasOwn(profile, "dailyClaimAt")) profile.dailyClaimAt = null;
    if (!Object.hasOwn(profile, "equippedId")) profile.equippedId = null;
    return profile;
}

function cloneProfile(profile) {
    return structuredClone(profile);
}

export function calculateTofStats(character, owned) {
    if (!character || !owned) return null;
    const level = Math.min(TOF_MAX_LEVEL, Math.max(1, Math.floor(Number(owned.level) || 1)));
    const bonusLevels = level - 1;
    return {
        ...character,
        level,
        xp: Math.max(0, Math.floor(Number(owned.xp) || 0)),
        hp: character.hp + bonusLevels * 4,
        atk: character.atk + bonusLevels * 2,
        def: character.def + bonusLevels
    };
}

export function awardTofXp(profile, characterId, amount) {
    const owned = profile?.simulacra?.[characterId];
    if (!owned) return null;
    const gained = Math.max(0, Math.floor(Number(amount) || 0));
    let xp = Math.max(0, Math.floor(Number(owned.xp) || 0)) + gained;
    let level = Math.min(TOF_MAX_LEVEL, Math.max(1, Math.floor(Number(owned.level) || 1)));
    const oldLevel = level;
    while (level < TOF_MAX_LEVEL && xp >= 100) {
        xp -= 100;
        level++;
    }
    if (level >= TOF_MAX_LEVEL) xp = Math.min(xp, 99);
    owned.level = level;
    owned.xp = xp;
    return { ...owned, xpGained: gained, levelsGained: level - oldLevel };
}

export async function getTofProfile(userJid) {
    const normalized = normalizeTofUserJid(userJid);
    if (!normalized) throw new Error("Identificador de jogador inválido.");
    const existing = await readTofState(state => state.users[normalized] || null);
    if (existing) return cloneProfile(existing);
    return mutateTofState(state => cloneProfile(ensureTofProfile(state, normalized)));
}

export async function recruitTofSimulacrum(userJid, query) {
    const normalized = normalizeTofUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    const character = findTofSimulacrum(query);
    if (!character) return { ok: false, reason: "unknown_character" };
    const rarity = getTofRarity(character.rarity);
    if (!rarity) return { ok: false, reason: "invalid_catalog" };

    return mutateTofState(state => {
        const profile = ensureTofProfile(state, normalized);
        if (profile.simulacra[character.id]) {
            return { ok: false, reason: "already_owned", character, profile: cloneProfile(profile) };
        }
        if (profile.credits < rarity.cost) {
            return { ok: false, reason: "insufficient_credits", required: rarity.cost, profile: cloneProfile(profile) };
        }
        profile.credits -= rarity.cost;
        profile.simulacra[character.id] = { level: 1, xp: 0 };
        return {
            ok: true,
            character: calculateTofStats(character, profile.simulacra[character.id]),
            spentCredits: rarity.cost,
            profile: cloneProfile(profile)
        };
    }, { shouldPersist: result => result?.ok === true });
}

export async function claimTofDaily(userJid, now = Date.now()) {
    const normalized = normalizeTofUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    if (!Number.isFinite(Number(now)) || Number(now) < 0) return { ok: false, reason: "invalid_time" };
    return mutateTofState(state => {
        const profile = ensureTofProfile(state, normalized);
        const previous = Number(profile.dailyClaimAt);
        if (profile.dailyClaimAt !== null && Number.isFinite(previous) && Number(now) - previous < TOF_DAILY_COOLDOWN_MS) {
            return {
                ok: false,
                reason: "cooldown",
                resetAt: previous + TOF_DAILY_COOLDOWN_MS,
                profile: cloneProfile(profile)
            };
        }
        profile.dailyClaimAt = Number(now);
        profile.credits += TOF_DAILY_REWARD;
        return { ok: true, reward: TOF_DAILY_REWARD, profile: cloneProfile(profile) };
    }, { shouldPersist: result => result?.ok === true });
}

export async function getTofCollection(userJid, page = 1) {
    const normalized = normalizeTofUserJid(userJid);
    if (!normalized) return { totalOwned: 0, entries: [], page: 1, totalPages: 1 };
    return readTofState(state => {
        const profile = state.users[normalized];
        const entries = profile?.simulacra && typeof profile.simulacra === "object"
            ? Object.entries(profile.simulacra).map(([id, owned]) => {
                const character = TOF_SIMULACRA.find(item => item.id === id);
                return character ? calculateTofStats(character, owned) : null;
            }).filter(Boolean)
            : [];
        entries.sort((a, b) =>
            (a.rarity === b.rarity ? a.name.localeCompare(b.name) : a.rarity === "SSR" ? -1 : 1)
        );
        const requestedPage = Math.max(1, Math.floor(Number(page) || 1));
        const totalPages = Math.max(1, Math.ceil(entries.length / TOF_COLLECTION_PAGE_SIZE));
        const safePage = Math.min(requestedPage, totalPages);
        const start = (safePage - 1) * TOF_COLLECTION_PAGE_SIZE;
        return {
            totalOwned: entries.length,
            entries: entries.slice(start, start + TOF_COLLECTION_PAGE_SIZE),
            page: safePage,
            totalPages
        };
    });
}

export async function getTofCharacter(userJid, query) {
    const normalized = normalizeTofUserJid(userJid);
    const character = findTofSimulacrum(query);
    if (!normalized || !character) return null;
    return readTofState(state => {
        const owned = state.users[normalized]?.simulacra?.[character.id];
        return owned ? calculateTofStats(character, owned) : { ...character, owned: false };
    });
}

export async function equipTofSimulacrum(userJid, query) {
    const normalized = normalizeTofUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    const character = findTofSimulacrum(query);
    if (!character) return { ok: false, reason: "unknown_character" };
    return mutateTofState(state => {
        const profile = ensureTofProfile(state, normalized);
        const owned = profile.simulacra[character.id];
        if (!owned) return { ok: false, reason: "not_owned", character };
        profile.equippedId = character.id;
        return {
            ok: true,
            character: calculateTofStats(character, owned),
            profile: cloneProfile(profile)
        };
    }, { shouldPersist: result => result?.ok === true });
}

export async function getTofLeaderboard(limit = 10) {
    return readTofState(state => Object.entries(state.users)
        .map(([id, profile]) => ({
            id,
            credits: Number(profile.credits) || 0,
            wins: Number(profile.wins) || 0,
            losses: Number(profile.losses) || 0,
            collection: Object.keys(profile.simulacra || {}).length,
            levels: Object.values(profile.simulacra || {}).reduce((sum, item) => sum + (Number(item.level) || 1), 0)
        }))
        .sort((a, b) => b.wins - a.wins || b.levels - a.levels || b.collection - a.collection)
        .slice(0, Math.min(30, Math.max(1, Math.floor(Number(limit) || 10)))));
}

export async function applyTofBattleRewards(winnerJid, loserJid, winnerCharacterId, loserCharacterId) {
    const winner = normalizeTofUserJid(winnerJid);
    const loser = normalizeTofUserJid(loserJid);
    if (!winner || !loser || winner === loser) throw new Error("Jogadores inválidos para a recompensa.");
    return mutateTofState(state => {
        const winnerProfile = ensureTofProfile(state, winner);
        const loserProfile = ensureTofProfile(state, loser);
        const winnerXp = awardTofXp(winnerProfile, winnerCharacterId, 50);
        const loserXp = awardTofXp(loserProfile, loserCharacterId, 25);
        winnerProfile.credits += 100;
        winnerProfile.wins += 1;
        loserProfile.credits += 50;
        loserProfile.losses += 1;
        return {
            winner,
            loser,
            winnerReward: { credits: 100, xp: 50, character: winnerXp },
            loserReward: { credits: 50, xp: 25, character: loserXp }
        };
    });
}

export async function awardTofBattleXp(userJid, characterId, amount) {
    const normalized = normalizeTofUserJid(userJid);
    const character = findTofSimulacrum(characterId);
    if (!normalized || !character) return null;
    return mutateTofState(state => {
        const profile = ensureTofProfile(state, normalized);
        const updated = awardTofXp(profile, character.id, amount);
        return updated ? calculateTofStats(character, profile.simulacra[character.id]) : null;
    }, { shouldPersist: result => result !== null });
}

export { findTofSimulacrum, flushStore as flushTofState };
