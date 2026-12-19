import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

const statePath = path.resolve(process.env.TOF_DATA_FILE?.trim() || "data/tower-of-fantasy.json");
const FLUSH_DELAY_MS = 750;

let statePromise = null;
let state = null;
let stateRevision = 0;
let persistedRevision = 0;
let mutationQueue = Promise.resolve();
let persistenceQueue = Promise.resolve();
let flushTimer = null;
let persistenceEnabled = true;

function createEmptyState() {
    return { version: 1, updatedAt: null, users: {}, battles: {} };
}

function validateState(parsed) {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("O arquivo Tower of Fantasy precisa conter um objeto JSON.");
    }
    const users = parsed.users && typeof parsed.users === "object" && !Array.isArray(parsed.users) ? parsed.users : {};
    const battles = parsed.battles && typeof parsed.battles === "object" && !Array.isArray(parsed.battles) ? parsed.battles : {};
    return {
        version: 1,
        updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : null,
        users,
        battles
    };
}

async function loadState() {
    if (state) return state;
    if (!statePromise) {
        statePromise = fs.readFile(statePath, "utf8")
            .then(raw => {
                state = validateState(JSON.parse(raw));
                return state;
            })
            .catch(error => {
                if (error.code === "ENOENT") {
                    state = createEmptyState();
                    return state;
                }
                if (["EACCES", "EPERM", "EROFS"].includes(error.code)) {
                    persistenceEnabled = false;
                    state = createEmptyState();
                    console.warn("⚠️ Arquivo Tower of Fantasy sem permissão de leitura; usando apenas RAM neste processo.");
                    return state;
                }
                statePromise = null;
                throw error;
            });
    }
    return statePromise;
}

function scheduleFlush() {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
        flushTimer = null;
        flushTofState().catch(error => {
            console.error("❌ Não consegui salvar Tower of Fantasy:", error?.message || error);
        });
    }, FLUSH_DELAY_MS);
    flushTimer.unref?.();
}

async function persistSnapshot(snapshot, revision) {
    if (!persistenceEnabled) return false;
    const operation = persistenceQueue.then(async () => {
        if (!persistenceEnabled || revision <= persistedRevision) return false;
        const temporaryPath = `${statePath}.${process.pid}.${randomUUID()}.tmp`;
        try {
            await fs.mkdir(path.dirname(statePath), { recursive: true });
            await fs.writeFile(temporaryPath, `${JSON.stringify(snapshot)}\n`, "utf8");
            await fs.rename(temporaryPath, statePath);
            persistedRevision = revision;
            return true;
        } catch (error) {
            await fs.unlink(temporaryPath).catch(() => {});
            if (["EACCES", "EPERM", "EROFS", "ENOSPC"].includes(error.code)) {
                persistenceEnabled = false;
                console.warn("⚠️ Não foi possível salvar Tower of Fantasy em disco; os dados continuarão em RAM até o processo encerrar.");
                return false;
            }
            throw error;
        }
    });
    persistenceQueue = operation.catch(() => {});
    return operation;
}

export async function readTofState(reader) {
    await loadState();
    await mutationQueue;
    const snapshot = structuredClone(state);
    return typeof reader === "function" ? reader(snapshot) : snapshot;
}

export async function mutateTofState(mutator, options = {}) {
    if (typeof mutator !== "function") throw new TypeError("mutator precisa ser uma função.");
    const operation = mutationQueue.then(async () => {
        await loadState();
        const result = mutator(state);
        const shouldPersist = typeof options.shouldPersist === "function" ? options.shouldPersist(result) : true;
        if (shouldPersist) {
            state.updatedAt = Date.now();
            stateRevision++;
            scheduleFlush();
        }
        return structuredClone(result);
    });
    mutationQueue = operation.catch(() => {});
    return operation;
}

export async function flushTofState() {
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    await mutationQueue;
    await loadState();
    if (persistenceEnabled && stateRevision > persistedRevision) {
        await persistSnapshot(structuredClone(state), stateRevision);
    } else {
        await persistenceQueue;
    }
    return true;
}
