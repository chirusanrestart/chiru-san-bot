import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { importLegacyGachaJsonOnce, transactGachaRecords } from "../services/gachaDatabase.js";

const directory = path.resolve(process.env.CHARACTER_DATA_DIR?.trim() || "src/data");
const file = path.resolve(process.env.CHARACTER_CHAT_FILE?.trim() || path.join(directory, "character-chat.json"));
const conversationLockDirectory = path.join(directory, ".conversation-locks");
const FILE_LOCK_STALE_MS = 60_000;
const FILE_LOCK_TIMEOUT_MS = 30_000;
const MAX_HISTORY_MESSAGES = 40;
const MAX_STORED_SESSIONS = 500;
const SELECTIONS = "character:selections";
const ACTIVE_SESSIONS = "character:active-sessions";
const SESSIONS = "character:sessions";

let imported = false;
let queue = Promise.resolve();
const conversationLocks = new Map();
const userMemoryLocks = new Map();

function ensureImported() {
    if (imported) return;
    importLegacyGachaJsonOnce("character-chat-json-import-v1", file, parsed => {
        if (!parsed || parsed.version !== 1
            || typeof parsed.selections !== "object"
            || typeof parsed.activeSessions !== "object"
            || typeof parsed.sessions !== "object") {
            throw new Error("Formato inválido no arquivo de conversas.");
        }
        return [
            ...Object.entries(parsed.selections).map(([key, value]) => ({ namespace: SELECTIONS, key, value })),
            ...Object.entries(parsed.activeSessions).map(([key, value]) => ({ namespace: ACTIVE_SESSIONS, key, value })),
            ...Object.entries(parsed.sessions).map(([key, value]) => ({ namespace: SESSIONS, key, value }))
        ];
    });
    imported = true;
}

function lockState(userId) {
    let state = userMemoryLocks.get(userId);
    if (!state) {
        state = { readers: 0, writer: false, queue: [] };
        userMemoryLocks.set(userId, state);
    }
    return state;
}

function releaseFor(userId, state, mode) {
    let done = false;
    return () => {
        if (done) return;
        done = true;
        if (mode === "write") state.writer = false;
        else state.readers--;
        drain(userId, state);
        if (!state.readers && !state.writer && !state.queue.length && userMemoryLocks.get(userId) === state) {
            userMemoryLocks.delete(userId);
        }
    };
}

function drain(userId, state) {
    if (state.writer || state.readers || !state.queue.length) return;
    if (state.queue[0].mode === "write") {
        state.writer = true;
        state.queue.shift().resolve(releaseFor(userId, state, "write"));
        return;
    }
    while (state.queue.length && state.queue[0].mode === "read") {
        state.readers++;
        state.queue.shift().resolve(releaseFor(userId, state, "read"));
    }
}

async function acquire(userId, mode) {
    const state = lockState(userId);
    if (mode === "read" && !state.writer && !state.queue.some(item => item.mode === "write")) {
        state.readers++;
        return releaseFor(userId, state, "read");
    }
    if (mode === "write" && !state.writer && !state.readers && !state.queue.length) {
        state.writer = true;
        return releaseFor(userId, state, "write");
    }
    return new Promise(resolve => {
        state.queue.push({ mode, resolve });
        drain(userId, state);
    });
}

export async function withUserMemoryLock(userId, mode, operation) {
    if (mode !== "read" && mode !== "write") throw new TypeError("Invalid memory lock mode");
    const release = await acquire(userId, mode);
    try {
        return await operation();
    } finally {
        release();
    }
}

async function processIsAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error.code === "EPERM";
    }
}

// O lock por conversa permanece em arquivo para coordenar vários processos
// no mesmo host; conteúdo, seleção e sessões persistentes ficam no SQLite.
async function withNamedFileLock(lockPath, operation, timeoutMs = FILE_LOCK_TIMEOUT_MS) {
    await fs.mkdir(path.dirname(lockPath), { recursive: true, mode: 0o700 });
    const startedAt = Date.now();
    while (true) {
        let handle;
        try {
            handle = await fs.open(lockPath, "wx", 0o600);
            await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: Date.now() }));
            try {
                return await operation();
            } finally {
                await handle.close().catch(() => {});
                await fs.unlink(lockPath).catch(error => {
                    if (error.code !== "ENOENT") throw error;
                });
            }
        } catch (error) {
            if (handle) {
                await handle.close().catch(() => {});
                await fs.unlink(lockPath).catch(() => {});
                throw error;
            }
            if (error.code !== "EEXIST") throw error;
            try {
                const stat = await fs.stat(lockPath);
                if (Date.now() - stat.mtimeMs > FILE_LOCK_STALE_MS) {
                    let owner = null;
                    try { owner = JSON.parse(await fs.readFile(lockPath, "utf8")); } catch {}
                    if (!owner || !(await processIsAlive(Number(owner.pid)))) {
                        await fs.unlink(lockPath).catch(unlinkError => {
                            if (unlinkError.code !== "ENOENT") throw unlinkError;
                        });
                        continue;
                    }
                }
            } catch (statError) {
                if (statError.code === "ENOENT") continue;
                throw statError;
            }
            if (timeoutMs !== null && Date.now() - startedAt >= timeoutMs) {
                throw new Error("Tempo esgotado aguardando o bloqueio da memória de personagens.");
            }
            await new Promise(resolve => setTimeout(resolve, 25));
        }
    }
}

function conversationLockPath(key) {
    const hash = createHash("sha256").update(key).digest("hex");
    return path.join(conversationLockDirectory, hash + ".lock");
}

function serialize(operation) {
    const current = queue.then(operation, operation);
    queue = current.catch(() => {});
    return current;
}

function pairKey(userId, chatId) {
    return JSON.stringify([userId, chatId]);
}
function activeKey(userId, chatId, characterId) {
    return JSON.stringify([userId, chatId, characterId]);
}
function sessionKey(userId, chatId, characterId, conversationId) {
    return JSON.stringify([userId, chatId, characterId, conversationId]);
}

function pruneSessions(tx) {
    const activeSessions = tx.list(ACTIVE_SESSIONS);
    const sessions = tx.list(SESSIONS);
    const activeSessionKeys = new Set();

    for (const [key, conversationId] of Object.entries(activeSessions)) {
        try {
            const [userId, chatId, characterId] = JSON.parse(key);
            activeSessionKeys.add(sessionKey(userId, chatId, characterId, conversationId));
        } catch {
            tx.delete(ACTIVE_SESSIONS, key);
        }
    }

    const entries = Object.entries(sessions).sort((a, b) => {
        const aActive = activeSessionKeys.has(a[0]) ? 1 : 0;
        const bActive = activeSessionKeys.has(b[0]) ? 1 : 0;
        if (aActive !== bActive) return bActive - aActive;
        return (Number(b[1]?.updatedAt) || 0) - (Number(a[1]?.updatedAt) || 0);
    });

    if (entries.length > MAX_STORED_SESSIONS) {
        for (const [key] of entries.slice(MAX_STORED_SESSIONS)) tx.delete(SESSIONS, key);
    }

    const retained = tx.list(SESSIONS);
    for (const [key, conversationId] of Object.entries(activeSessions)) {
        try {
            const [userId, chatId, characterId] = JSON.parse(key);
            if (!retained[sessionKey(userId, chatId, characterId, conversationId)]) {
                tx.delete(ACTIVE_SESSIONS, key);
            }
        } catch {
            tx.delete(ACTIVE_SESSIONS, key);
        }
    }
}

export async function withConversationLock(userId, chatId, characterId, operation) {
    return withUserMemoryLock(userId, "read", async () => {
        const key = activeKey(userId, chatId, characterId);
        const previous = conversationLocks.get(key) || Promise.resolve();
        let release;
        const current = new Promise(resolve => { release = resolve; });
        const tail = previous.catch(() => {}).then(() => current);
        conversationLocks.set(key, tail);
        await previous.catch(() => {});
        try {
            return await withNamedFileLock(conversationLockPath(key), operation, null);
        } finally {
            release();
            if (conversationLocks.get(key) === tail) conversationLocks.delete(key);
        }
    });
}

export async function getSelectedCharacter(userId, chatId) {
    ensureImported();
    return serialize(() => transactGachaRecords(tx => tx.get(SELECTIONS, pairKey(userId, chatId)) ?? null));
}

export async function setSelectedCharacter(userId, chatId, characterId) {
    ensureImported();
    return serialize(() => transactGachaRecords(tx => tx.set(SELECTIONS, pairKey(userId, chatId), characterId)));
}

export async function getConversation(userId, chatId, characterId) {
    ensureImported();
    return serialize(() => transactGachaRecords(tx => {
        const key = activeKey(userId, chatId, characterId);
        let conversationId = tx.get(ACTIVE_SESSIONS, key);
        let currentKey = conversationId ? sessionKey(userId, chatId, characterId, conversationId) : null;
        if (!conversationId || !tx.get(SESSIONS, currentKey)) {
            conversationId = randomUUID();
            currentKey = sessionKey(userId, chatId, characterId, conversationId);
            tx.set(ACTIVE_SESSIONS, key, conversationId);
            tx.set(SESSIONS, currentKey, { history: [], updatedAt: Date.now() });
            pruneSessions(tx);
        }
        const session = tx.get(SESSIONS, currentKey);
        return {
            conversationId,
            history: Array.isArray(session?.history) ? session.history : []
        };
    }));
}

export async function appendTurn(userId, chatId, characterId, conversationId, userText, assistantText) {
    ensureImported();
    return serialize(() => transactGachaRecords(tx => {
        if (tx.get(ACTIVE_SESSIONS, activeKey(userId, chatId, characterId)) !== conversationId) return false;
        const key = sessionKey(userId, chatId, characterId, conversationId);
        const session = tx.get(SESSIONS, key);
        if (!session) return false;
        if (!Array.isArray(session.history)) session.history = [];
        session.history.push(
            { role: "user", content: String(userText).slice(0, 2000) },
            { role: "assistant", content: String(assistantText).slice(0, 5000) }
        );
        session.history = session.history.slice(-MAX_HISTORY_MESSAGES);
        session.updatedAt = Date.now();
        tx.set(SESSIONS, key, session);
        pruneSessions(tx);
        return true;
    }));
}

export async function startNewConversation(userId, chatId, characterId) {
    ensureImported();
    return serialize(() => transactGachaRecords(tx => {
        const id = randomUUID();
        tx.set(ACTIVE_SESSIONS, activeKey(userId, chatId, characterId), id);
        tx.set(SESSIONS, sessionKey(userId, chatId, characterId, id), { history: [], updatedAt: Date.now() });
        pruneSessions(tx);
    }));
}

export async function clearUserHistory(userId) {
    ensureImported();
    return serialize(() => transactGachaRecords(tx => {
        for (const key of Object.keys(tx.list(SESSIONS))) {
            try {
                if (JSON.parse(key)[0] === userId) tx.delete(SESSIONS, key);
            } catch {
                tx.delete(SESSIONS, key);
            }
        }
        for (const key of Object.keys(tx.list(ACTIVE_SESSIONS))) {
            try {
                if (JSON.parse(key)[0] === userId) tx.delete(ACTIVE_SESSIONS, key);
            } catch {
                tx.delete(ACTIVE_SESSIONS, key);
            }
        }
    }));
}

export const historyLimit = MAX_HISTORY_MESSAGES;
