import path from "node:path";
import { importLegacyGachaJsonOnce, readGachaRecord, transactGachaRecords } from "../services/gachaDatabase.js";

const file = path.resolve(process.env.CHARACTER_LONG_TERM_MEMORY_FILE?.trim() || "src/data/character-long-term-memory.json");
const NAMESPACE = "character:long-term-memory";
const MAX_MEMORIES = 20;
const MAX_MEMORY_LENGTH = 240;
const EXTRACT_EVERY_TURNS = 4;
let imported = false;
let queue = Promise.resolve();

const keyFor = (userId, chatId, characterId) =>
    JSON.stringify([String(userId), String(chatId), String(characterId)]);

function ensureImported() {
    if (imported) return;
    importLegacyGachaJsonOnce("character-long-term-memory-json-import-v1", file, parsed => {
        if (!parsed || parsed.version !== 1 || !parsed.entries
            || typeof parsed.entries !== "object" || Array.isArray(parsed.entries)) {
            throw new Error("Formato inválido na memória duradoura dos personagens.");
        }
        return Object.entries(parsed.entries).map(([key, value]) => ({ namespace: NAMESPACE, key, value }));
    });
    imported = true;
}

function serialize(operation) {
    const current = queue.then(operation, operation);
    queue = current.catch(() => {});
    return current;
}

function normalizeMemories(values) {
    if (!Array.isArray(values)) return [];
    const seen = new Set();
    const output = [];
    for (const value of values) {
        if (typeof value !== "string") continue;
        const memory = value.replace(/\s+/g, " ").trim().slice(0, MAX_MEMORY_LENGTH);
        const normalized = memory.toLocaleLowerCase("pt-BR");
        if (!memory || seen.has(normalized)) continue;
        seen.add(normalized);
        output.push(memory);
        if (output.length >= MAX_MEMORIES) break;
    }
    return output;
}

export async function getCharacterLongTermMemory(userId, chatId, characterId) {
    ensureImported();
    return serialize(() => {
        const entry = readGachaRecord(NAMESPACE, keyFor(userId, chatId, characterId));
        return {
            memories: normalizeMemories(entry?.memories),
            turnCount: Math.max(0, Number(entry?.turnCount) || 0),
            lastExtractedTurn: Math.max(0, Number(entry?.lastExtractedTurn) || 0)
        };
    });
}

export async function registerCharacterTurn(userId, chatId, characterId) {
    ensureImported();
    return serialize(() => transactGachaRecords(tx => {
        const key = keyFor(userId, chatId, characterId);
        const entry = tx.get(NAMESPACE, key) || { memories: [], turnCount: 0, lastExtractedTurn: 0 };
        entry.turnCount = Math.max(0, Number(entry.turnCount) || 0) + 1;
        const shouldExtract = entry.turnCount - (Number(entry.lastExtractedTurn) || 0) >= EXTRACT_EVERY_TURNS;
        tx.set(NAMESPACE, key, entry);
        return { turnCount: entry.turnCount, shouldExtract };
    }));
}

export async function mergeCharacterLongTermMemory(userId, chatId, characterId, memories, throughTurn) {
    ensureImported();
    return serialize(() => transactGachaRecords(tx => {
        const key = keyFor(userId, chatId, characterId);
        const entry = tx.get(NAMESPACE, key) || { memories: [], turnCount: 0, lastExtractedTurn: 0 };
        entry.memories = normalizeMemories([...normalizeMemories(memories), ...normalizeMemories(entry.memories)]);
        entry.lastExtractedTurn = Math.max(
            Number(entry.lastExtractedTurn) || 0,
            Math.min(Number(throughTurn) || 0, Number(entry.turnCount) || 0)
        );
        tx.set(NAMESPACE, key, entry);
        return { memories: entry.memories, turnCount: entry.turnCount };
    }));
}

export async function clearCharacterLongTermMemory(userId, chatId, characterId) {
    ensureImported();
    return serialize(() => transactGachaRecords(tx => tx.delete(NAMESPACE, keyFor(userId, chatId, characterId))));
}

export async function clearUserLongTermMemory(userId) {
    ensureImported();
    return serialize(() => transactGachaRecords(tx => {
        for (const key of Object.keys(tx.list(NAMESPACE))) {
            try {
                if (JSON.parse(key)[0] === String(userId)) tx.delete(NAMESPACE, key);
            } catch {
                tx.delete(NAMESPACE, key);
            }
        }
    }));
}

export const characterMemoryLimits = Object.freeze({
    maxMemories: MAX_MEMORIES,
    maxMemoryLength: MAX_MEMORY_LENGTH,
    extractEveryTurns: EXTRACT_EVERY_TURNS
});
