const statementsByDatabase = new WeakMap();

function statements(db) {
    let cached = statementsByDatabase.get(db);
    if (cached) return cached;
    cached = {
        getModel: db.prepare(
            "SELECT model_name FROM ai_model_preferences WHERE user_jid = ?"
        ),
        setModel: db.prepare(`
            INSERT INTO ai_model_preferences (user_jid, model_name, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(user_jid) DO UPDATE SET
                model_name = excluded.model_name,
                updated_at = excluded.updated_at
        `),
        memory: db.prepare(`
            SELECT role, content, created_at
            FROM ai_short_memory WHERE user_jid = ?
            ORDER BY sequence DESC LIMIT ?
        `),
        insertMemory: db.prepare(`
            INSERT INTO ai_short_memory (user_jid, sequence, role, content, created_at)
            VALUES (?, ?, ?, ?, ?)
        `),
        nextSequence: db.prepare(
            "SELECT COALESCE(MAX(sequence), -1) + 1 AS sequence FROM ai_short_memory WHERE user_jid = ?"
        ),
        trimMemory: db.prepare(`
            DELETE FROM ai_short_memory
            WHERE user_jid = ? AND id NOT IN (
                SELECT id FROM ai_short_memory
                WHERE user_jid = ?
                ORDER BY sequence DESC LIMIT ?
            )
        `)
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

function getModel({ db, payload }) {
    const userJid = String(payload?.userJid ?? "");
    if (!userJid) return null;
    return statements(db).getModel.get(userJid)?.model_name ?? null;
}

function setModel({ db, payload }) {
    const userJid = String(payload?.userJid ?? "");
    const modelName = typeof payload?.modelName === "string" ? payload.modelName.trim() : "";
    if (!userJid || !modelName) throw new Error("Invalid AI model preference.");
    statements(db).setModel.run(userJid, modelName, Date.now());
    return modelName;
}

function getMemory({ db, payload }) {
    const userJid = String(payload?.userJid ?? "");
    if (!userJid) return [];
    const limit = Math.min(100, Math.max(1, Math.floor(Number(payload?.limit) || 20)));
    return statements(db).memory.all(userJid, limit).reverse().map(row => ({
        role: row.role,
        content: row.content,
        createdAt: Number(row.created_at)
    }));
}

function saveMessage({ db, payload }) {
    const userJid = String(payload?.userJid ?? "");
    const role = typeof payload?.role === "string" ? payload.role : "";
    const content = typeof payload?.content === "string" ? payload.content : "";
    if (!userJid || !role || !content) return false;

    return transaction(db, () => {
        const s = statements(db);
        const sequence = Number(s.nextSequence.get(userJid).sequence);
        s.insertMemory.run(userJid, sequence, role, content, Date.now());
        s.trimMemory.run(userJid, userJid, Math.min(100, Math.max(1, Number(payload.limit) || 20)));
        return true;
    });
}

export function createAIPreferenceOperations() {
    return new Map([
        ["ai.model.get", getModel],
        ["ai.model.set", setModel],
        ["ai.memory.get", getMemory],
        ["ai.memory.save", saveMessage]
    ]);
}
