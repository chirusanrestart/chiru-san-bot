import {
    awardCharacterXp,
    calculateCharacterStats,
    ensureGachaProfile,
    normalizeUserJid
} from "./gachaService.js";
import { GACHA_CHARACTERS } from "./gachaCatalog.js";
import { mutateGachaState, readGachaState } from "./gachaStore.js";

export const GACHA_CHALLENGE_TIMEOUT_MS = 5 * 60 * 1000;
export const GACHA_TURN_TIMEOUT_MS = 15 * 60 * 1000;

function normalizeGroupJid(groupJid) {
    return typeof groupJid === "string" && /^\d+(?:-\d+)?@g\.us$/.test(groupJid) ? groupJid : "";
}

function getCharacter(profile, characterId) {
    const character = GACHA_CHARACTERS.find(item => item.id === characterId);
    const owned = character ? profile?.characters?.[character.id] : null;
    return calculateCharacterStats(character, owned);
}

function getOtherPlayer(battle, player) {
    return battle.challenger === player ? battle.target : battle.challenger;
}

function isExpired(battle, now) {
    const timeout = battle.status === "pending" ? GACHA_CHALLENGE_TIMEOUT_MS : GACHA_TURN_TIMEOUT_MS;
    return Number(now) - Number(battle.updatedAt) >= timeout;
}

function finishBattle(state, battle, winner, loser, reason) {
    const winnerProfile = ensureGachaProfile(state, winner);
    const loserProfile = ensureGachaProfile(state, loser);
    winnerProfile.coins += 100;
    winnerProfile.wins += 1;
    loserProfile.coins += 25;
    loserProfile.losses += 1;
    const winnerCharacterId = battle.challenger === winner ? battle.challengerCharacterId : battle.targetCharacterId;
    const loserCharacterId = battle.challenger === loser ? battle.challengerCharacterId : battle.targetCharacterId;
    awardCharacterXp(winnerProfile, winnerCharacterId, 50);
    awardCharacterXp(loserProfile, loserCharacterId, 20);
    delete state.battles[battle.groupId];
    return {
        ok: true, finished: true, winner, loser, reason,
        winnerReward: { coins: 100, xp: 50 },
        loserReward: { coins: 25, xp: 20 }
    };
}

export async function createGachaChallenge(groupJid, challengerJid, targetJid, now = Date.now()) {
    const group = normalizeGroupJid(groupJid);
    const challenger = normalizeUserJid(challengerJid);
    const target = normalizeUserJid(targetJid);
    if (!group || !challenger || !target || !Number.isFinite(Number(now))) return { ok: false, reason: "invalid_input" };
    if (challenger === target) return { ok: false, reason: "self_challenge" };

    return mutateGachaState(state => {
        const existing = state.battles[group];
        if (existing && isExpired(existing, Number(now))) delete state.battles[group];
        if (state.battles[group]) return { ok: false, reason: "battle_exists" };
        const challengerProfile = state.users[challenger];
        if (!challengerProfile?.equippedId || !getCharacter(challengerProfile, challengerProfile.equippedId)) {
            return { ok: false, reason: "challenger_not_equipped" };
        }
        const battle = {
            groupId: group, status: "pending", challenger, target,
            challengerCharacterId: challengerProfile.equippedId,
            targetCharacterId: null, createdAt: Number(now), updatedAt: Number(now), turn: null
        };
        state.battles[group] = battle;
        return { ok: true, battle: structuredClone(battle) };
    }, { shouldPersist: result => result?.ok === true });
}

export async function respondGachaChallenge(groupJid, targetJid, accept, now = Date.now()) {
    const group = normalizeGroupJid(groupJid);
    const target = normalizeUserJid(targetJid);
    if (!group || !target || !Number.isFinite(Number(now))) return { ok: false, reason: "invalid_input" };
    return mutateGachaState(state => {
        const battle = state.battles[group];
        if (!battle || battle.status !== "pending") return { ok: false, reason: "no_pending_challenge" };
        if (battle.target !== target) return { ok: false, reason: "not_target" };
        if (isExpired(battle, Number(now))) {
            delete state.battles[group];
            return { ok: false, reason: "expired" };
        }
        if (!accept) {
            delete state.battles[group];
            return { ok: true, rejected: true };
        }
        const challengerProfile = state.users[battle.challenger];
        const targetProfile = state.users[target];
        const challengerCharacter = getCharacter(challengerProfile, battle.challengerCharacterId);
        const targetCharacter = targetProfile?.equippedId ? getCharacter(targetProfile, targetProfile.equippedId) : null;
        if (!challengerCharacter) return { ok: false, reason: "challenger_not_equipped" };
        if (!targetCharacter) return { ok: false, reason: "target_not_equipped" };
        battle.status = "active";
        battle.targetCharacterId = targetProfile.equippedId;
        battle.challengerMaxHp = challengerCharacter.hp;
        battle.targetMaxHp = targetCharacter.hp;
        battle.challengerHp = challengerCharacter.hp;
        battle.targetHp = targetCharacter.hp;
        battle.turn = battle.challenger;
        battle.defending = { [battle.challenger]: false, [battle.target]: false };
        battle.skillUsed = { [battle.challenger]: false, [battle.target]: false };
        battle.updatedAt = Number(now);
        return { ok: true, battle: structuredClone(battle) };
    }, { shouldPersist: result => result?.ok === true || result?.reason === "expired" || result?.rejected === true });
}

export async function performGachaBattleAction(groupJid, actorJid, action, now = Date.now()) {
    const group = normalizeGroupJid(groupJid);
    const actor = normalizeUserJid(actorJid);
    if (!group || !actor || !Number.isFinite(Number(now))) return { ok: false, reason: "invalid_input" };
    return mutateGachaState(state => {
        const battle = state.battles[group];
        if (!battle || battle.status !== "active") return { ok: false, reason: "no_active_battle" };
        if (actor !== battle.challenger && actor !== battle.target) return { ok: false, reason: "not_participant" };
        if (isExpired(battle, Number(now))) {
            delete state.battles[group];
            return { ok: false, reason: "expired" };
        }
        if (action === "status") return { ok: true, battle: structuredClone(battle) };
        if (action === "fugir") return finishBattle(state, battle, getOtherPlayer(battle, actor), actor, "forfeit");
        if (!["atacar", "habilidade", "defender"].includes(action)) return { ok: false, reason: "invalid_action" };
        if (battle.turn !== actor) return { ok: false, reason: "not_your_turn" };

        const opponent = getOtherPlayer(battle, actor);
        const actorProfile = state.users[actor];
        const opponentProfile = state.users[opponent];
        const actorCharacterId = battle.challenger === actor ? battle.challengerCharacterId : battle.targetCharacterId;
        const opponentCharacterId = battle.challenger === opponent ? battle.challengerCharacterId : battle.targetCharacterId;
        const actorCharacter = getCharacter(actorProfile, actorCharacterId);
        const opponentCharacter = getCharacter(opponentProfile, opponentCharacterId);
        if (!actorCharacter || !opponentCharacter) return { ok: false, reason: "character_missing" };

        if (action === "defender") {
            battle.defending[actor] = true;
            battle.turn = opponent;
            battle.updatedAt = Number(now);
            return { ok: true, defended: true, battle: structuredClone(battle) };
        }
        if (action === "habilidade" && battle.skillUsed[actor]) return { ok: false, reason: "skill_used" };

        let damage = action === "habilidade"
            ? Math.max(1, Math.floor(actorCharacter.atk * 1.5) - opponentCharacter.def)
            : Math.max(1, actorCharacter.atk - Math.floor(opponentCharacter.def / 2));
        if (battle.defending[opponent]) {
            damage = Math.max(1, Math.floor(damage / 2));
            battle.defending[opponent] = false;
        }
        if (action === "habilidade") battle.skillUsed[actor] = true;
        const hpKey = battle.challenger === opponent ? "challengerHp" : "targetHp";
        battle[hpKey] = Math.max(0, battle[hpKey] - damage);
        battle.updatedAt = Number(now);
        if (battle[hpKey] <= 0) return finishBattle(state, battle, actor, opponent, action);
        battle.turn = opponent;
        return { ok: true, damage, action, battle: structuredClone(battle) };
    }, { shouldPersist: result => result?.ok === true });
}

export async function getGachaBattle(groupJid, now = Date.now()) {
    const group = normalizeGroupJid(groupJid);
    if (!group || !Number.isFinite(Number(now))) return null;
    const battle = await readGachaState(state => state.battles[group] || null);
    if (!battle) return null;
    if (isExpired(battle, Number(now))) {
        await mutateGachaState(state => {
            const current = state.battles[group];
            if (current && current.updatedAt === battle.updatedAt && current.status === battle.status) delete state.battles[group];
            return null;
        });
        return null;
    }
    return battle;
}