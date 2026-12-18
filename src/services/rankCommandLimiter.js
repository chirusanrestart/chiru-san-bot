import fs from "node:fs/promises";
import path from "node:path";

const statePath = path.resolve(
    process.env.RANK_COMMAND_LIMITS_FILE?.trim()
        || "data/rank-command-limits.json"
);
const DEFAULT_LIMIT = 3;
const MAX_LIMIT = 100;
const WINDOW_MS = 60 * 60 * 1000;

let statePromise = null;
let writeQueue = Promise.resolve();

function createEmptyState() {
    return {
        version: 1,
        updatedAt: null,
        groups: {}
    };
}

function validateState(value) {
    if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        !value.groups ||
        typeof value.groups !== "object" ||
        Array.isArray(value.groups)
    ) {
        throw new Error("O arquivo de limites do Rank precisa conter um objeto JSON com grupos.");
    }

    return {
        version: 1,
        updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : null,
        groups: value.groups
    };
}

function normalizeGroupJid(value) {
    if (
        typeof value !== "string"
        || !/^\d+(?:-\d+)?@g\.us$/.test(value.trim())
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

async function loadState() {
    if (!statePromise) {
        statePromise = fs.readFile(statePath, "utf8")
            .then(raw => validateState(JSON.parse(raw)))
            .catch(error => {
                if (error.code === "ENOENT") return createEmptyState();
                statePromise = null;
                throw error;
            });
    }

    return statePromise;
}

async function persistState(state) {
    await fs.mkdir(path.dirname(statePath), { recursive: true });

    const temporaryPath = statePath + "." + process.pid + ".tmp";

    try {
        await fs.writeFile(
            temporaryPath,
            JSON.stringify(state, null, 2) + "\n",
            "utf8"
        );
        await fs.rename(temporaryPath, statePath);
    } catch (error) {
        await fs.unlink(temporaryPath).catch(() => {});
        throw error;
    }
}

function enqueueWrite(operation) {
    const pending = writeQueue.then(operation);
    writeQueue = pending.catch(() => {});
    return pending;
}

function readLimit(groupState) {
    if (!groupState || !Object.hasOwn(groupState, "limit")) {
        return DEFAULT_LIMIT;
    }

    const limit = groupState.limit;
    if (limit === null) return null;

    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
        throw new Error("A configuração salva do limite do Rank é inválida.");
    }

    return limit;
}

export async function getRankLimitConfig(groupJid) {
    const normalizedGroup = normalizeGroupJid(groupJid);
    await writeQueue;

    const state = await loadState();
    const groupState = state.groups[normalizedGroup];
    const isDefault = !groupState || !Object.hasOwn(groupState, "limit");

    return {
        limit: readLimit(groupState),
        windowMs: WINDOW_MS,
        isDefault
    };
}

export async function setRankLimit(groupJid, limit) {
    const normalizedGroup = normalizeGroupJid(groupJid);

    if (
        limit !== null
        && (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)
    ) {
        throw new Error("O limite do Rank precisa ser um número inteiro entre 1 e 100, ou off.");
    }

    await enqueueWrite(async () => {
        const current = await loadState();
        const previousGroup = current.groups[normalizedGroup];
        const groupState =
            previousGroup && typeof previousGroup === "object"
                && !Array.isArray(previousGroup)
                ? previousGroup
                : {};

        const next = {
            ...current,
            updatedAt: new Date().toISOString(),
            groups: {
                ...current.groups,
                [normalizedGroup]: {
                    ...groupState,
                    limit
                }
            }
        };

        await persistState(next);
        statePromise = Promise.resolve(next);
    });
}

export async function consumeRankUsage(groupJid, userJid, isOwner = false) {
    const normalizedGroup = normalizeGroupJid(groupJid);
    const normalizedUser = normalizeUserJid(userJid);

    return enqueueWrite(async () => {
        const state = await loadState();
        const groupState = state.groups[normalizedGroup];
        const limit = readLimit(groupState);

        if (isOwner) {
            return {
                allowed: true,
                limit,
                remaining: null,
                resetAt: null,
                bypassed: true
            };
        }

        if (limit === null) {
            return {
                allowed: true,
                limit: null,
                remaining: null,
                resetAt: null,
                bypassed: false
            };
        }

        const now = Date.now();
        const usage = groupState?.usage
            && typeof groupState.usage === "object"
            && !Array.isArray(groupState.usage)
            ? groupState.usage
            : {};
        const cutoff = now - WINDOW_MS;
        const previousTimestamps = Array.isArray(usage[normalizedUser])
            ? usage[normalizedUser].filter(timestamp =>
                Number.isFinite(timestamp) && timestamp > cutoff
            )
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

            const active = values.filter(timestamp =>
                Number.isFinite(timestamp) && timestamp > cutoff
            );
            if (active.length) cleanedUsage[jid] = active;
        }

        cleanedUsage[normalizedUser] = timestamps;

        const next = {
            ...state,
            updatedAt: new Date(now).toISOString(),
            groups: {
                ...state.groups,
                [normalizedGroup]: {
                    ...(groupState && typeof groupState === "object" ? groupState : {}),
                    usage: cleanedUsage
                }
            }
        };

        await persistState(next);
        statePromise = Promise.resolve(next);

        return {
            allowed: true,
            limit,
            remaining: Math.max(0, limit - timestamps.length),
            resetAt: timestamps[0] + WINDOW_MS,
            bypassed: false
        };
    });
}
