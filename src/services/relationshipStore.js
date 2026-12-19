import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

const statePath = path.resolve(process.env.RELATIONSHIP_DATA_FILE?.trim() || "data/relationships.json");
let statePromise = null;
let state = null;
let mutationQueue = Promise.resolve();
let persistenceQueue = Promise.resolve();

function emptyState() {
    return { version: 1, groups: {} };
}

function normalizeJid(value) {
    if (typeof value !== "string") return null;
    const separator = value.lastIndexOf("@");
    if (separator <= 0 || separator === value.length - 1) return null;
    const user = value.slice(0, separator).split(":")[0];
    const server = value.slice(separator + 1);
    return user && server ? `${user}@${server}` : null;
}

async function loadState() {
    if (state) return state;
    if (!statePromise) {
        statePromise = fs.readFile(statePath, "utf8")
            .then(raw => {
                const parsed = JSON.parse(raw);
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                    throw new Error("Arquivo de relacionamentos inválido.");
                }
                const groups = parsed.groups && typeof parsed.groups === "object" && !Array.isArray(parsed.groups)
                    ? parsed.groups
                    : {};
                state = { version: 1, groups };
                return state;
            })
            .catch(error => {
                if (error.code === "ENOENT") {
                    state = emptyState();
                    return state;
                }
                statePromise = null;
                throw error;
            });
    }
    return statePromise;
}

function ensureGroup(groupJid) {
    if (!state.groups[groupJid]) {
        state.groups[groupJid] = { marriages: {}, lovers: {} };
    }
    const group = state.groups[groupJid];
    if (!group.marriages || typeof group.marriages !== "object") group.marriages = {};
    if (!group.lovers || typeof group.lovers !== "object") group.lovers = {};
    return group;
}

async function persist() {
    const snapshot = JSON.stringify(state);
    const operation = persistenceQueue.then(async () => {
        const temporaryPath = `${statePath}.${process.pid}.${randomUUID()}.tmp`;
        try {
            await fs.mkdir(path.dirname(statePath), { recursive: true });
            await fs.writeFile(temporaryPath, snapshot + "\n", "utf8");
            await fs.rename(temporaryPath, statePath);
        } catch (error) {
            await fs.unlink(temporaryPath).catch(() => {});
            throw error;
        }
    });
    persistenceQueue = operation.catch(() => {});
    return operation;
}

async function mutate(mutator) {
    const operation = mutationQueue.then(async () => {
        await loadState();
        const result = mutator();
        if (result?.changed) await persist();
        return structuredClone(result);
    });
    mutationQueue = operation.catch(() => {});
    return operation;
}

export async function getRelationship(groupJid, userJid) {
    await loadState();
    await mutationQueue;
    const group = state.groups[groupJid] || { marriages: {}, lovers: {} };
    const user = normalizeJid(userJid);
    if (!user) return { spouse: null, lover: null };
    return {
        spouse: normalizeJid(group.marriages?.[user]?.partner),
        lover: normalizeJid(group.lovers?.[user]?.partner)
    };
}

export async function createMarriage(groupJid, firstJid, secondJid) {
    const first = normalizeJid(firstJid);
    const second = normalizeJid(secondJid);
    if (!groupJid?.endsWith("@g.us") || !first || !second || first === second) {
        return { changed: false, ok: false, reason: "invalid" };
    }
    return mutate(() => {
        const group = ensureGroup(groupJid);
        if (group.marriages[first] || group.marriages[second]) {
            return { changed: false, ok: false, reason: "already-married" };
        }
        const createdAt = Date.now();
        group.marriages[first] = { partner: second, createdAt };
        group.marriages[second] = { partner: first, createdAt };
        return { changed: true, ok: true };
    });
}

export async function setLover(groupJid, userJid, loverJid) {
    const user = normalizeJid(userJid);
    const lover = normalizeJid(loverJid);
    if (!groupJid?.endsWith("@g.us") || !user || !lover || user === lover) {
        return { changed: false, ok: false, reason: "invalid" };
    }
    return mutate(() => {
        const group = ensureGroup(groupJid);
        const marriage = group.marriages[user];
        if (!marriage) return { changed: false, ok: false, reason: "not-married" };
        if (marriage.partner === lover) return { changed: false, ok: false, reason: "spouse" };
        if (group.lovers[user]) return { changed: false, ok: false, reason: "already-has-lover" };
        group.lovers[user] = { partner: lover, createdAt: Date.now() };
        return { changed: true, ok: true };
    });
}

export async function divorce(groupJid, userJid) {
    const user = normalizeJid(userJid);
    if (!groupJid?.endsWith("@g.us") || !user) {
        return { changed: false, ok: false, reason: "invalid" };
    }
    return mutate(() => {
        const group = ensureGroup(groupJid);
        const marriage = group.marriages[user];
        if (!marriage) return { changed: false, ok: false, reason: "not-married" };
        const spouse = normalizeJid(marriage.partner);
        delete group.marriages[user];
        if (spouse) delete group.marriages[spouse];
        delete group.lovers[user];
        if (spouse) delete group.lovers[spouse];
        return { changed: true, ok: true, spouse };
    });
}

export function normalizeRelationshipJid(value) {
    return normalizeJid(value);
}
