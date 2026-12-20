const statementsByDatabase = new WeakMap();
const MAX_MEMORIES = 20;
const MAX_MEMORY_LENGTH = 240;

function statements(db) {
    let cached = statementsByDatabase.get(db);
    if (cached) return cached;
    cached = {
        getParent: db.prepare(`
            SELECT turn_count, last_extracted_turn
            FROM character_long_term_memory
            WHERE user_id = ? AND chat_id = ? AND character_id = ?
        `),
        insertParent: db.prepare(`
            INSERT OR IGNORE INTO character_long_term_memory (
                user_id, chat_id, character_id, turn_count, last_extracted_turn, updated_at
            ) VALUES (?, ?, ?, 0, 0, ?)
        `),
        updateParent: db.prepare(`
            UPDATE character_long_term_memory
            SET turn_count = ?, last_extracted_turn = ?, updated_at = ?
            WHERE user_id = ? AND chat_id = ? AND character_id = ?
        `),
        memories: db.prepare(`
            SELECT memory_text FROM character_long_term_memories
            WHERE user_id = ? AND chat_id = ? AND character_id = ?
            ORDER BY position
        `),
        clearMemories: db.prepare(`
            DELETE FROM character_long_term_memories
            WHERE user_id = ? AND chat_id = ? AND character_id = ?
        `),
        insertMemory: db.prepare(`
            INSERT INTO character_long_term_memories (
                user_id, chat_id, character_id, position, memory_text
            ) VALUES (?, ?, ?, ?, ?)
        `),
        clearOne: db.prepare(`
            DELETE FROM character_long_term_memory
            WHERE user_id = ? AND chat_id = ? AND character_id = ?
        `),
        clearUser: db.prepare(
            "DELETE FROM character_long_term_memory WHERE user_id = ?"
        )
    };
    statementsByDatabase.set(db, cached);
    return cached;
}

function transaction(db, operation) {
    db.exec("BEGIN IMMEDIATE;");
    try {
        const result = operation();
        db.exec("COMMIT;");
        return result;
    } catch (error) {
        try { db.exec("ROLLBACK;"); } catch (rollbackError) { error.rollbackError = rollbackError; }
        throw error;
    }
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

function readMemory(db, userId, chatId, characterId) {
    const s = statements(db);
    const parent = s.getParent.get(userId, chatId, characterId);
    return {
        memories: parent
            ? s.memories.all(userId, chatId, characterId).map(row => row.memory_text)
            : [],
        turnCount: parent ? Math.max(0, Number(parent.turn_count) || 0) : 0,
        lastExtractedTurn: parent ? Math.max(0, Number(parent.last_extracted_turn) || 0) : 0
    };
}

function getMemory({ db, payload }) {
    const [userId, chatId, characterId] = [payload?.userId, payload?.chatId, payload?.characterId].map(String);
    return readMemory(db, userId, chatId, characterId);
}

function registerTurn({ db, payload }) {
    const [userId, chatId, characterId] = [payload?.userId, payload?.chatId, payload?.characterId].map(String);
    return transaction(db, () => {
        const s = statements(db);
        const now = Date.now();
        s.insertParent.run(userId, chatId, characterId, now);
        const parent = s.getParent.get(userId, chatId, characterId);
        const turnCount = Math.max(0, Number(parent.turn_count) || 0) + 1;
        const lastExtractedTurn = Math.max(0, Number(parent.last_extracted_turn) || 0);
        s.updateParent.run(turnCount, lastExtractedTurn, now, userId, chatId, characterId);
        return {
            turnCount,
            shouldExtract: turnCount - lastExtractedTurn >= 4
        };
    });
}

function mergeMemory({ db, payload }) {
    const [userId, chatId, characterId] = [payload?.userId, payload?.chatId, payload?.characterId].map(String);
    return transaction(db, () => {
        const s = statements(db);
        const now = Date.now();
        s.insertParent.run(userId, chatId, characterId, now);
        const current = readMemory(db, userId, chatId, characterId);
        const merged = normalizeMemories([
            ...current.memories,
            ...(Array.isArray(payload?.memories) ? payload.memories : [])
        ]);
        s.clearMemories.run(userId, chatId, characterId);
        merged.forEach((memory, position) =>
            s.insertMemory.run(userId, chatId, characterId, position, memory)
        );
        const throughTurn = Math.max(0, Number(payload?.throughTurn) || 0);
        const lastExtractedTurn = Math.max(current.lastExtractedTurn, throughTurn);
        s.updateParent.run(
            current.turnCount,
            lastExtractedTurn,
            now,
            userId,
            chatId,
            characterId
        );
        return {
            memories: merged,
            turnCount: current.turnCount,
            lastExtractedTurn
        };
    });
}

function clearMemory({ db, payload }) {
    const [userId, chatId, characterId] = [payload?.userId, payload?.chatId, payload?.characterId].map(String);
    return transaction(db, () => Number(
        statements(db).clearOne.run(userId, chatId, characterId).changes
    ) > 0);
}

function clearUserMemory({ db, payload }) {
    const userId = String(payload?.userId);
    return transaction(db, () => Number(statements(db).clearUser.run(userId).changes) > 0);
}

export function createCharacterLongTermMemoryOperations() {
    return new Map([
        ["character.memory.get", getMemory],
        ["character.memory.registerTurn", registerTurn],
        ["character.memory.merge", mergeMemory],
        ["character.memory.clear", clearMemory],
        ["character.memory.clearUser", clearUserMemory]
    ]);
}
