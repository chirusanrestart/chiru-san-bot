import { randomUUID } from "node:crypto";
import { requestDatabase } from "../database/client.js";

const MAX_MEMORIES = 20;
const MAX_MEMORY_LENGTH = 240;
const EXTRACT_EVERY_TURNS = 4;
const LOCK_TIMEOUT_MS = 15000;
const LEASE_TTL_MS = 120000;
const LEASE_RENEW_INTERVAL_MS = 40000;
const LEASE_KEY = "character-long-term-memory:global";

let queue = Promise.resolve();

export const characterMemoryLimits = Object.freeze({
    maxMemories: MAX_MEMORIES,
    maxMemoryLength: MAX_MEMORY_LENGTH,
    extractEveryTurns: EXTRACT_EVERY_TURNS
});

async function sleep(ms) {
    await new Promise(resolve => setTimeout(resolve, ms));
}

async function withDatabaseLease(operation) {
    const ownerToken = randomUUID();
    const startedAt = Date.now();

    while (Date.now() - startedAt < LOCK_TIMEOUT_MS) {
        const now = Date.now();
        const acquired = await requestDatabase("lease.acquire", {
            leaseKey: LEASE_KEY,
            ownerToken,
            now,
            expiresAt: now + LEASE_TTL_MS
        });

        if (!acquired) {
            await sleep(30);
            continue;
        }

        let stopped = false;
        let leaseLost = false;
        let renewalTimer = null;

        const renew = async () => {
            if (stopped) return;
            const renewalNow = Date.now();
            try {
                const renewed = await requestDatabase("lease.renew", {
                    leaseKey: LEASE_KEY,
                    ownerToken,
                    now: renewalNow,
                    expiresAt: renewalNow + LEASE_TTL_MS
                });
                if (!renewed) leaseLost = true;
            } catch {
                leaseLost = true;
            }
            if (!stopped) {
                renewalTimer = setTimeout(renew, LEASE_RENEW_INTERVAL_MS);
                renewalTimer.unref?.();
            }
        };

        renewalTimer = setTimeout(renew, LEASE_RENEW_INTERVAL_MS);
        renewalTimer.unref?.();

        try {
            const result = await operation();
            if (leaseLost) {
                throw new Error("O bloqueio da memória duradoura foi perdido durante a operação.");
            }
            return result;
        } finally {
            stopped = true;
            if (renewalTimer) clearTimeout(renewalTimer);
            await requestDatabase("lease.release", {
                leaseKey: LEASE_KEY,
                ownerToken
            }).catch(() => {});
        }
    }

    throw new Error("Tempo esgotado aguardando o bloqueio da memória duradoura.");
}

function serialize(operation) {
    const current = queue.then(
        () => withDatabaseLease(operation),
        () => withDatabaseLease(operation)
    );
    queue = current.catch(() => {});
    return current;
}

export async function getCharacterLongTermMemory(userId, chatId, characterId) {
    return serialize(() => requestDatabase("character.memory.get", {
        userId: String(userId),
        chatId: String(chatId),
        characterId: String(characterId)
    }));
}

export async function registerCharacterTurn(userId, chatId, characterId) {
    return serialize(() => requestDatabase("character.memory.registerTurn", {
        userId: String(userId),
        chatId: String(chatId),
        characterId: String(characterId)
    }));
}

export async function mergeCharacterLongTermMemory(
    userId,
    chatId,
    characterId,
    memories,
    throughTurn
) {
    return serialize(() => requestDatabase("character.memory.merge", {
        userId: String(userId),
        chatId: String(chatId),
        characterId: String(characterId),
        memories: Array.isArray(memories) ? memories : [],
        throughTurn
    }));
}

export async function clearCharacterLongTermMemory(userId, chatId, characterId) {
    return serialize(() => requestDatabase("character.memory.clear", {
        userId: String(userId),
        chatId: String(chatId),
        characterId: String(characterId)
    }));
}

export async function clearUserLongTermMemory(userId) {
    return serialize(() => requestDatabase("character.memory.clearUser", {
        userId: String(userId)
    }));
}
