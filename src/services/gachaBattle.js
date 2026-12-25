import {
    awardCharacterXp,
    calculateCharacterStats,
    ensureGachaProfile,
    normalizeUserJid,
    consumeGachaActionLimitInProfile
} from "./gachaService.js";
import { getSansItem } from "./sansShop.js";
import { GACHA_CHARACTERS } from "./gachaCatalog.js";
import { mutateGachaState, peekGachaUser, readGachaState } from "./gachaStore.js";
import { createGachaSessionId, findGachaSession, listGachaSessions } from "./gachaSessionManager.js";

export const GACHA_CHALLENGE_TIMEOUT_MS = 5 * 60 * 1000;
export const GACHA_TURN_TIMEOUT_MS = 15 * 60 * 1000;

function normalizeGroupJid(groupJid) {
    return typeof groupJid === "string" && /^\d+(?:-\d+)?@g\.us$/.test(groupJid) ? groupJid : "";
}

function getGroupBattles(state, group) {
    return listGachaSessions(state.battles, { group, scope: "classic", groupField: "groupId" });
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

function finishBattle(state, battle, battleKey, winner, loser, reason) {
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
    delete state.battles[battleKey];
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
        let cleaned = false;
        for (const [key, existing] of getGroupBattles(state, group)) {
            if (isExpired(existing, Number(now))) {
                delete state.battles[key];
                cleaned = true;
            }
        }

        const occupied = getGroupBattles(state, group).some(([, existing]) =>
            existing.challenger === challenger || existing.target === challenger ||
            existing.challenger === target || existing.target === target
        );
        if (occupied) return { ok: false, reason: "player_busy", cleaned };

        const challengerProfile = state.users[challenger];
        if (!challengerProfile?.equippedId || !getCharacter(challengerProfile, challengerProfile.equippedId)) {
            return { ok: false, reason: "challenger_not_equipped", cleaned };
        }
        const quota = consumeGachaActionLimitInProfile(challengerProfile, "battle", 10, 4 * 60 * 60 * 1000, now);
        if (!quota.ok) return { ...quota, cleaned };

        const sessionId = createGachaSessionId("classic", group);
        const battle = {
            sessionId,
            groupId: group, status: "pending", challenger, target,
            challengerCharacterId: challengerProfile.equippedId,
            targetCharacterId: null, createdAt: Number(now), updatedAt: Number(now), turn: null
        };
        state.battles[sessionId] = battle;
        return { ok: true, battle: structuredClone(battle) };
    }, { shouldPersist: result => result?.ok === true || result?.cleaned === true });
}

export async function respondGachaChallenge(groupJid, targetJid, accept, now = Date.now()) {
    const group = normalizeGroupJid(groupJid);
    const target = normalizeUserJid(targetJid);
    if (!group || !target || !Number.isFinite(Number(now))) return { ok: false, reason: "invalid_input" };
    return mutateGachaState(state => {
        const entry = findGachaSession(state.battles, {
            group, groupField: "groupId", player: target, playerFields: ["target"], status: "pending"
        });
        if (!entry) {
            const isChallenger = findGachaSession(state.battles, {
                group, groupField: "groupId", player: target, playerFields: ["challenger"], status: "pending"
            });
            return { ok: false, reason: isChallenger ? "not_target" : "no_pending_challenge" };
        }

        const { key, session: battle } = entry;
        if (isExpired(battle, Number(now))) {
            delete state.battles[key];
            return { ok: false, reason: "expired" };
        }
        if (!accept) {
            delete state.battles[key];
            return { ok: true, rejected: true };
        }

        const challengerProfile = peekGachaUser(state, battle.challenger);
        const targetProfile = ensureGachaProfile(state, target);
        const challengerCharacter = getCharacter(challengerProfile, battle.challengerCharacterId);
        const targetCharacter = targetProfile?.equippedId ? getCharacter(targetProfile, targetProfile.equippedId) : null;
        if (!challengerCharacter) return { ok: false, reason: "challenger_not_equipped" };
        if (!targetCharacter) return { ok: false, reason: "target_not_equipped" };
        const quota = consumeGachaActionLimitInProfile(targetProfile, "battle", 10, 4 * 60 * 60 * 1000, now);
        if (!quota.ok) return quota;

        battle.status = "active";
        battle.targetCharacterId = targetProfile.equippedId;
        battle.challengerMaxHp = challengerCharacter.hp;
        battle.targetMaxHp = targetCharacter.hp;
        battle.challengerHp = challengerCharacter.hp;
        battle.targetHp = targetCharacter.hp;
        battle.turn = battle.challenger;
        battle.defending = { [battle.challenger]: false, [battle.target]: false };
        battle.skillUsed = { [battle.challenger]: false, [battle.target]: false };
        battle.healUses = { [battle.challenger]: 0, [battle.target]: 0 };
        battle.attackBonus = { [battle.challenger]: 0, [battle.target]: 0 };
        battle.updatedAt = Number(now);
        return { ok: true, battle: structuredClone(battle) };
    }, { shouldPersist: result => result?.ok === true || result?.reason === "expired" || result?.rejected === true });
}

export async function performGachaBattleAction(groupJid, actorJid, action, now = Date.now(), itemQuery = "") {
    const group = normalizeGroupJid(groupJid);
    const actor = normalizeUserJid(actorJid);
    if (!group || !actor || !Number.isFinite(Number(now))) return { ok: false, reason: "invalid_input" };
    return mutateGachaState(state => {
        const entry = findGachaSession(state.battles, {
            group, groupField: "groupId", player: actor,
            playerFields: ["challenger", "target"], status: "active"
        });
        if (!entry) return { ok: false, reason: "no_active_battle" };
        const { key, session: battle } = entry;
        if (actor !== battle.challenger && actor !== battle.target) return { ok: false, reason: "not_participant" };
        if (isExpired(battle, Number(now))) {
            delete state.battles[key];
            return { ok: false, reason: "expired" };
        }
        if (action === "status") return { ok: true, battle: structuredClone(battle) };
        if (action === "fugir") return finishBattle(state, battle, key, getOtherPlayer(battle, actor), actor, "forfeit");
        if (!["atacar", "habilidade", "defender", "curar", "usar"].includes(action)) return { ok: false, reason: "invalid_action" };
        if (battle.turn !== actor) return { ok: false, reason: "not_your_turn" };

        const opponent = getOtherPlayer(battle, actor);
        const actorProfile = action === "usar" ? state.users[actor] : peekGachaUser(state, actor);
        const opponentProfile = peekGachaUser(state, opponent);
        const actorCharacterId = battle.challenger === actor ? battle.challengerCharacterId : battle.targetCharacterId;
        const opponentCharacterId = battle.challenger === opponent ? battle.challengerCharacterId : battle.targetCharacterId;
        const actorCharacter = getCharacter(actorProfile, actorCharacterId);
        const opponentCharacter = getCharacter(opponentProfile, opponentCharacterId);
        if (!actorCharacter || !opponentCharacter) return { ok: false, reason: "character_missing" };

        const actorHpKey = battle.challenger === actor ? "challengerHp" : "targetHp";
        const actorMaxHpKey = battle.challenger === actor ? "challengerMaxHp" : "targetMaxHp";
        if (!battle.healUses) battle.healUses = { [battle.challenger]: 0, [battle.target]: 0 };
        if (!battle.attackBonus) battle.attackBonus = { [battle.challenger]: 0, [battle.target]: 0 };

        if (action === "defender") {
            battle.defending[actor] = true;
            battle.turn = opponent;
            battle.updatedAt = Number(now);
            return { ok: true, defended: true, battle: structuredClone(battle) };
        }

        if (action === "curar") {
            const used = Math.max(0, Number(battle.healUses[actor]) || 0);
            if (used >= 2) return { ok: false, reason: "free_heals_exhausted", used, limit: 2 };
            const currentHp = Number(battle[actorHpKey]) || 0;
            const maxHp = Number(battle[actorMaxHpKey]) || 0;
            if (currentHp >= maxHp) return { ok: false, reason: "already_full" };
            const healed = Math.min(maxHp - currentHp, Math.max(1, Math.ceil(maxHp * 0.3)));
            battle[actorHpKey] = currentHp + healed;
            battle.healUses[actor] = used + 1;
            battle.turn = opponent;
            battle.updatedAt = Number(now);
            return { ok: true, action, healed, freeHealsLeft: 2 - battle.healUses[actor], battle: structuredClone(battle) };
        }

        if (action === "usar") {
            const item = getSansItem(itemQuery);
            if (!item) return { ok: false, reason: "unknown_item" };
            const inventory = actorProfile?.inventory;
            const quantity = Math.max(0, Math.floor(Number(inventory?.[item.id]) || 0));
            if (!quantity) return { ok: false, reason: "item_not_owned", item };
            if (item.type === "heal") {
                const currentHp = Number(battle[actorHpKey]) || 0;
                const maxHp = Number(battle[actorMaxHpKey]) || 0;
                if (currentHp >= maxHp) return { ok: false, reason: "already_full" };
                const healed = Math.min(maxHp - currentHp, Math.max(1, Math.ceil(maxHp * item.value / 100)));
                battle[actorHpKey] = currentHp + healed;
                inventory[item.id] = quantity - 1;
                if (!inventory[item.id]) delete inventory[item.id];
                battle.turn = opponent;
                battle.updatedAt = Number(now);
                return { ok: true, action, item, healed, battle: structuredClone(battle) };
            }
            if (item.type === "defense") {
                battle.defending[actor] = true;
            } else if (item.type === "attack") {
                battle.attackBonus[actor] = Math.max(0, Number(battle.attackBonus[actor]) || 0) + item.value;
            } else {
                return { ok: false, reason: "invalid_item" };
            }
            inventory[item.id] = quantity - 1;
            if (!inventory[item.id]) delete inventory[item.id];
            battle.turn = opponent;
            battle.updatedAt = Number(now);
            return { ok: true, action, item, battle: structuredClone(battle) };
        }

        if (action === "habilidade" && battle.skillUsed[actor]) return { ok: false, reason: "skill_used" };

        const attackBonus = Math.max(0, Number(battle.attackBonus[actor]) || 0);
        const attackPower = actorCharacter.atk + attackBonus;
        let damage = action === "habilidade"
            ? Math.max(1, Math.floor(attackPower * 1.5) - opponentCharacter.def)
            : Math.max(1, attackPower - Math.floor(opponentCharacter.def / 2));
        if (battle.defending[opponent]) {
            damage = Math.max(1, Math.floor(damage / 2));
            battle.defending[opponent] = false;
        }
        if (action === "habilidade") battle.skillUsed[actor] = true;
        battle.attackBonus[actor] = 0;

        const critical = action === "habilidade" && actorCharacterId === "asriel";
        if (critical) damage *= 2;
        const hpKey = battle.challenger === opponent ? "challengerHp" : "targetHp";
        battle[hpKey] = Math.max(0, battle[hpKey] - damage);
        battle.updatedAt = Number(now);
        const dialogue = critical ? "☄️ Asriel usou Chuva de Meteoro, causando dano crítico!" : null;
        if (battle[hpKey] <= 0) {
            const finished = finishBattle(state, battle, key, actor, opponent, action);
            return dialogue ? { ...finished, critical, dialogue, damage } : finished;
        }
        battle.turn = opponent;
        return {
            ok: true, damage, action, critical, dialogue,
            battle: structuredClone(battle)
        };
    }, { shouldPersist: result => result?.ok === true || result?.reason === "expired" });
}

export async function getGachaBattle(groupJid, actorJidOrNow = Date.now(), suppliedNow = Date.now()) {
    const group = normalizeGroupJid(groupJid);
    const actorRequested = typeof actorJidOrNow === "string";
    const actor = actorRequested ? normalizeUserJid(actorJidOrNow) : "";
    const now = typeof actorJidOrNow === "number" ? actorJidOrNow : suppliedNow;
    if (!group || !Number.isFinite(Number(now)) || (actorRequested && !actor)) return null;

    const entry = await readGachaState(state => {
        if (actor) {
            return findGachaSession(state.battles, {
                group, groupField: "groupId", player: actor,
                playerFields: ["challenger", "target"]
            });
        }
        const sessions = getGroupBattles(state, group);
        const latest = sessions.at(-1);
        return latest ? { key: latest[0], session: latest[1] } : null;
    });
    if (!entry) return null;

    if (isExpired(entry.session, Number(now))) {
        await mutateGachaState(state => {
            const current = state.battles[entry.key];
            if (current && current.updatedAt === entry.session.updatedAt && current.status === entry.session.status) {
                delete state.battles[entry.key];
            }
            return null;
        });
        return null;
    }
    return entry.session;
}
