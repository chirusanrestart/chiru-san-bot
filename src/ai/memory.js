import path from "node:path";
import { importLegacyGachaJsonOnce, readGachaRecord, transactGachaRecords } from "../services/gachaDatabase.js";

const file = path.resolve(process.env.USER_MEMORY_FILE?.trim() || "src/data/memory.json");
const NAMESPACE = "user-memory";
let imported = false;
let operationQueue = Promise.resolve();

function ensureImported() {
    if (imported) return;
    importLegacyGachaJsonOnce("user-memory-json-import-v1", file, parsed => {
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
        return Object.entries(parsed).map(([userId, value]) => ({ namespace: NAMESPACE, key: userId, value }));
    });
    imported = true;
}

function serialize(operation) {
    const current = operationQueue.then(operation, operation);
    operationQueue = current.catch(() => {});
    return current;
}

export async function getUserMemory(id) {
    ensureImported();
    return serialize(() => {
        const memory = readGachaRecord(NAMESPACE, String(id));
        if (!memory || typeof memory !== "object" || Array.isArray(memory)) {
            return { history: [] };
        }
        return Array.isArray(memory.history) ? memory : { ...memory, history: [] };
    });
}

export async function saveUserMessage(id, user, ai) {
    ensureImported();
    return serialize(() => transactGachaRecords(tx => {
        const key = String(id);
        const memory = tx.get(NAMESPACE, key) || { history: [] };
        if (!Array.isArray(memory.history)) memory.history = [];
        memory.history.push({ user, ai, date: Date.now() });
        memory.history = memory.history.slice(-10);
        tx.set(NAMESPACE, key, memory);
    }));
}
