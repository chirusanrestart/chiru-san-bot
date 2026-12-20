import path from "node:path";
import { importLegacyGachaJsonOnce, readGachaRecord, transactGachaRecords } from "./gachaDatabase.js";

const statePath = path.resolve(process.env.RELATIONSHIP_DATA_FILE?.trim() || "data/relationships.json");
const NAMESPACE = "relationships:group";
let imported = false;
let mutationQueue = Promise.resolve();

function emptyGroup() {
    return { marriages: {}, lovers: {} };
}

function normalizeJid(value) {
    if (typeof value !== "string") return null;
    const separator = value.lastIndexOf("@");
    if (separator <= 0 || separator === value.length - 1) return null;
    const user = value.slice(0, separator).split(":")[0];
    const server = value.slice(separator + 1);
    return user && server ? user + "@" + server : null;
}

function ensureImported() {
    if (imported) return;
    importLegacyGachaJsonOnce("relationships-json-import-v1", statePath, parsed => {
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("Arquivo de relacionamentos inválido.");
        }
        const groups = parsed.groups && typeof parsed.groups === "object" && !Array.isArray(parsed.groups)
            ? parsed.groups
            : {};
        return Object.entries(groups).map(([groupJid, value]) => ({
            namespace: NAMESPACE, key: groupJid, value
        }));
    });
    imported = true;
}

function normalizedGroup(value) {
    const group = value && typeof value === "object" && !Array.isArray(value)
        ? value
        : emptyGroup();
    return {
        marriages: group.marriages && typeof group.marriages === "object" && !Array.isArray(group.marriages)
            ? group.marriages
            : {},
        lovers: group.lovers && typeof group.lovers === "object" && !Array.isArray(group.lovers)
            ? group.lovers
            : {}
    };
}

function mutate(groupJid, mutator) {
    ensureImported();
    const operation = mutationQueue.then(() => transactGachaRecords(tx => {
        const group = normalizedGroup(tx.get(NAMESPACE, groupJid));
        const result = mutator(group);
        if (result?.changed) tx.set(NAMESPACE, groupJid, group);
        return structuredClone(result);
    }));
    mutationQueue = operation.catch(() => {});
    return operation;
}

export async function getRelationship(groupJid, userJid) {
    ensureImported();
    await mutationQueue;
    const group = normalizedGroup(readGachaRecord(NAMESPACE, groupJid));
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
    return mutate(groupJid, group => {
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
    return mutate(groupJid, group => {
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
    return mutate(groupJid, group => {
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
