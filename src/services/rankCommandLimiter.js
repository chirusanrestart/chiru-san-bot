import path from "node:path";
import { importLegacyGachaJsonOnce, readGachaRecord, transactGachaRecords } from "./gachaDatabase.js";

const statePath = path.resolve(
    process.env.RANK_COMMAND_LIMITS_FILE?.trim() || "data/rank-command-limits.json"
);
const NAMESPACE = "rank-command-limits";
const DEFAULT_LIMIT = 3;
const MAX_LIMIT = 100;
const WINDOW_MS = 60 * 60 * 1000;
let imported = false;
let writeQueue = Promise.resolve();

function ensureImported() {
    if (imported) return;
    importLegacyGachaJsonOnce("rank-command-limits-json-import-v1", statePath, value => {
        if (!value || typeof value !== "object" || Array.isArray(value)
            || !value.groups || typeof value.groups !== "object" || Array.isArray(value.groups)) {
            throw new Error("O arquivo de limites do Rank precisa conter um objeto JSON com grupos.");
        }
        return Object.entries(value.groups).map(([groupJid, groupState]) => ({
            namespace: NAMESPACE,
            key: groupJid,
            value: { ...groupState, updatedAt: value.updatedAt ?? null }
        }));
    });
    imported = true;
}

function normalizeGroupJid(value) {
    if (typeof value !== "string" || !/^\d+(?:-\d+)?@g\.us$/.test(value.trim())) {
        throw new Error("O identificador informado não é um JID de grupo.");
    }
    return value.trim();
}

function normalizeUserJid(value) {
    if (typeof value !== "string") throw new Error("Não foi possível identificar o usuário do Rank.");
    const match = /^(\d+)(?::\d+)?@(s\.whatsapp\.net|lid)$/i.exec(value.trim());
    if (!match) throw new Error("O identificador informado não é um JID de usuário válido.");
    return match[1] + "@" + match[2].toLowerCase();
}

function readLimit(groupState) {
    if (!groupState || !Object.hasOwn(groupState, "limit")) return DEFAULT_LIMIT;
    const limit = groupState.limit;
    if (limit === null) return null;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
        throw new Error("A configuração salva do limite do Rank é inválida.");
    }
    return limit;
}

function enqueueWrite(operation) {
    const pending = writeQueue.then(operation);
    writeQueue = pending.catch(() => {});
    return pending;
}

export async function getRankLimitConfig(groupJid) {
    const normalizedGroup = normalizeGroupJid(groupJid);
    ensureImported();
    await writeQueue;
    const groupState = readGachaRecord(NAMESPACE, normalizedGroup);
    return {
        limit: readLimit(groupState),
        windowMs: WINDOW_MS,
        isDefault: !groupState || !Object.hasOwn(groupState, "limit")
    };
}

export async function setRankLimit(groupJid, limit) {
    const normalizedGroup = normalizeGroupJid(groupJid);
    if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)) {
        throw new Error("O limite do Rank precisa ser um número inteiro entre 1 e 100, ou off.");
    }
    ensureImported();
    await enqueueWrite(() => transactGachaRecords(tx => {
        const current = tx.get(NAMESPACE, normalizedGroup) || {};
        tx.set(NAMESPACE, normalizedGroup, {
            ...current,
            limit,
            updatedAt: new Date().toISOString()
        });
    }));
}

export async function consumeRankUsage(groupJid, userJid, isOwner = false) {
    const normalizedGroup = normalizeGroupJid(groupJid);
    const normalizedUser = normalizeUserJid(userJid);
    ensureImported();

    return enqueueWrite(() => transactGachaRecords(tx => {
        const groupState = tx.get(NAMESPACE, normalizedGroup);
        const limit = readLimit(groupState);
        if (isOwner) {
            return { allowed: true, limit, remaining: null, resetAt: null, bypassed: true };
        }
        if (limit === null) {
            return { allowed: true, limit: null, remaining: null, resetAt: null, bypassed: false };
        }

        const now = Date.now();
        const usage = groupState?.usage && typeof groupState.usage === "object" && !Array.isArray(groupState.usage)
            ? groupState.usage
            : {};
        const cutoff = now - WINDOW_MS;
        const previousTimestamps = Array.isArray(usage[normalizedUser])
            ? usage[normalizedUser].filter(timestamp => Number.isFinite(timestamp) && timestamp > cutoff)
            : [];

        if (previousTimestamps.length >= limit) {
            return {
                allowed: false,
                limit,
                remaining: 0,
                resetAt: previousTimestamps[0] + WINDOW_MS,
                bypassed: false
            };
        }

        const timestamps = [...previousTimestamps, now];
        const cleanedUsage = {};
        for (const [jid, values] of Object.entries(usage)) {
            if (!Array.isArray(values)) continue;
            const active = values.filter(timestamp => Number.isFinite(timestamp) && timestamp > cutoff);
            if (active.length) cleanedUsage[jid] = active;
        }
        cleanedUsage[normalizedUser] = timestamps;

        tx.set(NAMESPACE, normalizedGroup, {
            ...(groupState && typeof groupState === "object" ? groupState : {}),
            usage: cleanedUsage,
            updatedAt: new Date(now).toISOString()
        });

        return {
            allowed: true,
            limit,
            remaining: Math.max(0, limit - timestamps.length),
            resetAt: timestamps[0] + WINDOW_MS,
            bypassed: false
        };
    }));
}
