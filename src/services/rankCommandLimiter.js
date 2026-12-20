import { requestDatabase } from "../database/client.js";

const DEFAULT_LIMIT = 3;
const MAX_LIMIT = 100;
const WINDOW_MS = 60 * 60 * 1000;

function normalizeGroupJid(value) {
    if (
        typeof value !== "string" ||
        !/^\d+(?:-\d+)?@g\.us$/.test(value.trim())
    ) {
        throw new Error("O identificador informado não é um JID de grupo.");
    }
    return value.trim();
}

function normalizeUserJid(value) {
    if (typeof value !== "string") {
        throw new Error("Não foi possível identificar o usuário do Rank.");
    }

    const match = /^(\d+)(?::\d+)?@(s\.whatsapp\.net|lid)$/i.exec(value.trim());
    if (!match) {
        throw new Error("O identificador informado não é um JID de usuário válido.");
    }
    return match[1] + "@" + match[2].toLowerCase();
}

export async function getRankLimitConfig(groupJid) {
    const normalizedGroup = normalizeGroupJid(groupJid);
    return requestDatabase("rank.limit.get", {
        groupJid: normalizedGroup
    });
}

export async function setRankLimit(groupJid, limit) {
    const normalizedGroup = normalizeGroupJid(groupJid);
    if (
        limit !== null &&
        (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)
    ) {
        throw new Error("O limite do Rank precisa ser um número inteiro entre 1 e 100, ou off.");
    }

    await requestDatabase("rank.limit.set", {
        groupJid: normalizedGroup,
        limit
    });
}

export async function consumeRankUsage(groupJid, userJid, isOwner = false) {
    const normalizedGroup = normalizeGroupJid(groupJid);
    const normalizedUser = normalizeUserJid(userJid);
    return requestDatabase("rank.usage.consume", {
        groupJid: normalizedGroup,
        userJid: normalizedUser,
        isOwner: isOwner === true,
        now: Date.now()
    });
}
