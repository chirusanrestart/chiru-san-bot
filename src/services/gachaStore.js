import path from "node:path";
import {
    checkpointGachaDatabase,
    importLegacyGachaJsonOnce,
    persistGachaRecordChanges,
    readGachaRecords
} from "./gachaDatabase.js";

const statePath = path.resolve(process.env.GACHA_DATA_FILE?.trim() || "data/gacha.json");
const USER_NAMESPACE = "classic:user";
const BATTLE_NAMESPACE = "classic:battle";

let statePromise = null;
let state = null;
let mutationQueue = Promise.resolve();
const readOnlyUsersByView = new WeakMap();

function createEmptyState() {
    return { version: 1, updatedAt: null, users: {}, battles: {} };
}

function validateState(parsed) {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("O arquivo Gacha precisa conter um objeto JSON.");
    }
    const users = parsed.users && typeof parsed.users === "object" && !Array.isArray(parsed.users)
        ? parsed.users
        : {};
    const battles = parsed.battles && typeof parsed.battles === "object" && !Array.isArray(parsed.battles)
        ? parsed.battles
        : {};
    return {
        version: 1,
        updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : null,
        users,
        battles
    };
}

function createTrackedStateView(source, dirtyUsers, dirtyBattles) {
    const draft = {
        ...source,
        users: { ...source.users },
        battles: { ...source.battles }
    };
    const copiedUsers = new Set();
    const copiedBattles = new Set();

    const users = new Proxy(draft.users, {
        get(target, property, receiver) {
            if (typeof property !== "string") return Reflect.get(target, property, receiver);
            dirtyUsers.add(property);
            const value = Reflect.get(target, property, receiver);
            if (value === undefined || copiedUsers.has(property)) return value;

            const copy = structuredClone(value);
            copiedUsers.add(property);
            Reflect.set(target, property, copy, receiver);
            return copy;
        },
        set(target, property, value, receiver) {
            if (typeof property === "string") {
                dirtyUsers.add(property);
                copiedUsers.add(property);
            }
            return Reflect.set(target, property, value, receiver);
        },
        deleteProperty(target, property) {
            if (typeof property === "string") {
                dirtyUsers.add(property);
                copiedUsers.add(property);
            }
            return Reflect.deleteProperty(target, property);
        }
    });

    const battles = new Proxy(draft.battles, {
        get(target, property, receiver) {
            if (typeof property !== "string") return Reflect.get(target, property, receiver);
            dirtyBattles.add(property);
            const value = Reflect.get(target, property, receiver);
            if (value === undefined || copiedBattles.has(property)) return value;

            const copy = structuredClone(value);
            copiedBattles.add(property);
            Reflect.set(target, property, copy, receiver);
            return copy;
        },
        set(target, property, value, receiver) {
            if (typeof property === "string") {
                dirtyBattles.add(property);
                copiedBattles.add(property);
            }
            return Reflect.set(target, property, value, receiver);
        },
        deleteProperty(target, property) {
            if (typeof property === "string") {
                dirtyBattles.add(property);
                copiedBattles.add(property);
            }
            return Reflect.deleteProperty(target, property);
        }
    });

    const view = new Proxy(draft, {
        get(target, property, receiver) {
            if (property === "users") return users;
            if (property === "battles") return battles;
            return Reflect.get(target, property, receiver);
        }
    });
    readOnlyUsersByView.set(view, source.users);
    return { draft, view };
}

async function loadState() {
    if (state) return state;
    if (!statePromise) {
        statePromise = Promise.resolve().then(() => {
            const legacyRecords = importLegacyGachaJsonOnce(
                "classic-json-import-v1",
                statePath,
                parsed => {
                    const legacy = validateState(parsed);
                    return [
                        ...Object.entries(legacy.users).map(([key, value]) => ({
                            namespace: USER_NAMESPACE,
                            key,
                            value
                        })),
                        ...Object.entries(legacy.battles).map(([key, value]) => ({
                            namespace: BATTLE_NAMESPACE,
                            key,
                            value
                        }))
                    ];
                }
            );

            const legacyUsers = {};
            const legacyBattles = {};
            for (const record of legacyRecords) {
                if (record.namespace === USER_NAMESPACE) legacyUsers[record.key] = record.value;
                if (record.namespace === BATTLE_NAMESPACE) legacyBattles[record.key] = record.value;
            }

            state = {
                version: 1,
                updatedAt: null,
                users: { ...legacyUsers, ...readGachaRecords(USER_NAMESPACE) },
                battles: { ...legacyBattles, ...readGachaRecords(BATTLE_NAMESPACE) }
            };
            return state;
        }).catch(error => {
            statePromise = null;
            throw error;
        });
    }
    return statePromise;
}

export async function readGachaState(reader) {
    await loadState();
    await mutationQueue;
    if (typeof reader === "function") return structuredClone(reader(state));
    return structuredClone(state);
}

export async function mutateGachaState(mutator, options = {}) {
    if (typeof mutator !== "function") throw new TypeError("mutator precisa ser uma função.");

    const operation = mutationQueue.then(async () => {
        await loadState();

        const dirtyUsers = new Set();
        const dirtyBattles = new Set();
        const { draft, view } = createTrackedStateView(state, dirtyUsers, dirtyBattles);
        const result = mutator(view);
        const safeResult = structuredClone(result);
        const shouldPersist = typeof options.shouldPersist === "function"
            ? options.shouldPersist(result)
            : true;

        if (shouldPersist) {
            draft.updatedAt = Date.now();
            const changes = [
                ...[...dirtyUsers].map(key => ({
                    namespace: USER_NAMESPACE,
                    key,
                    value: draft.users[key]
                })),
                ...[...dirtyBattles].map(key => ({
                    namespace: BATTLE_NAMESPACE,
                    key,
                    value: draft.battles[key]
                }))
            ];
            // Só publica o novo estado em RAM depois que a transação SQLite termina.
            persistGachaRecordChanges(changes);
        }

        state = draft;
        return safeResult;
    });

    mutationQueue = operation.catch(() => {});
    return operation;
}

export async function flushGachaState() {
    await mutationQueue;
    checkpointGachaDatabase();
    return true;
}


/**
 * Returns a committed user record without marking it dirty.
 * Callers must treat the returned record as read-only; mutations must go
 * through state.users so copy-on-write and SQLite persistence stay intact.
 */
export function peekGachaUser(stateView, userJid) {
    return readOnlyUsersByView.get(stateView)?.[userJid];
}
