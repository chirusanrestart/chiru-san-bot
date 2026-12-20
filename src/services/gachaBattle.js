import { normalizeUserJid } from "./gachaService.js";
import { requestDatabase } from "../database/client.js";

export const GACHA_CHALLENGE_TIMEOUT_MS = 5 * 60 * 1000;
export const GACHA_TURN_TIMEOUT_MS = 15 * 60 * 1000;

function normalizeGroupJid(groupJid) {
    return typeof groupJid === "string" && /^\\d+(?:-\\d+)?@g\\.us$/.test(groupJid)
        ? groupJid
        : "";
}

export async function createGachaChallenge(groupJid, challengerJid, targetJid, now = Date.now()) {
    const group = normalizeGroupJid(groupJid);
    const challenger = normalizeUserJid(challengerJid);
    const target = normalizeUserJid(targetJid);
    if (!group || !challenger || !target || !Number.isFinite(Number(now))) {
        return { ok: false, reason: "invalid_input" };
    }
    if (challenger === target) return { ok: false, reason: "self_challenge" };

    return requestDatabase("gacha.battle.create", {
        groupId: group,
        challenger,
        target,
        now: Number(now)
    });
}

export async function respondGachaChallenge(groupJid, targetJid, accept, now = Date.now()) {
    const group = normalizeGroupJid(groupJid);
    const target = normalizeUserJid(targetJid);
    if (!group || !target || !Number.isFinite(Number(now))) {
        return { ok: false, reason: "invalid_input" };
    }

    return requestDatabase("gacha.battle.respond", {
        groupId: group,
        target,
        accept: accept === true,
        now: Number(now)
    });
}

export async function performGachaBattleAction(groupJid, actorJid, action, now = Date.now()) {
    const group = normalizeGroupJid(groupJid);
    const actor = normalizeUserJid(actorJid);
    if (!group || !actor || !Number.isFinite(Number(now))) {
        return { ok: false, reason: "invalid_input" };
    }

    return requestDatabase("gacha.battle.action", {
        groupId: group,
        actor,
        action,
        now: Number(now)
    });
}

export async function getGachaBattle(groupJid, now = Date.now()) {
    const group = normalizeGroupJid(groupJid);
    if (!group || !Number.isFinite(Number(now))) return null;

    return requestDatabase("gacha.battle.get", {
        groupId: group,
        now: Number(now)
    });
}
